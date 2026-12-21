import { create, fromBinary, fromJsonString, toBinary, toJsonString } from '@bufbuild/protobuf';
import {
  ColoringBookArchiveSchema,
  CompletionStatus,
  DrawingOperationSchema,
  FillOperationSchema,
  SavedArtworkSchema,
  SaveMetadataSchema,
  SheetLayerSchema,
  StrokeOperationSchema,
  StrokePointSchema,
  StrokeTool,
  type DrawingOperation,
  type SavedArtwork,
  type SaveMetadata,
  type SheetLayer,
} from '../gen/coloring/v1/artwork_pb';
import { isNonEmptySheetLayer } from './sheetLayer';
import {
  getSheetById,
  inferCategoryFromSheetId,
  isBlankSheetId,
  resolveCanonicalSheetId,
} from '../types/sheets';
import { getAppVersion } from './appVersion';
import { isValidHex, normalizeHex } from './color';
import { embedArtworkInPng, extractArtworkFromPng } from './pngArtwork';
import {
  bumpArtworkDeleteEpoch,
  deleteStoredPngById,
  getArtworkDeleteEpoch,
  listStoredPngArtworks,
  readStoredPngArtworkByIdFast,
  readStoredPngById,
  scheduleLegacyPngMigration,
  withArtworkPngLock,
  writeStoredPngArtwork,
  type StoredPngArtwork,
} from './pngStore';
import { deletePaintSnapshot } from './renderCache';
import { compactArtworkForStorage, hydrateArtworkFromStorage } from './strokeCompression';

const DB_NAME = 'squirrel-coloring-db';
const DB_VERSION = 1;
const STORE_NAME = 'artworks';
const MAX_SEEN_VERSIONS = 16;

function mergeSeenVersions(existing: readonly string[] | undefined, version: string): string[] {
  const list = existing ? existing.filter((v) => v.length > 0 && v !== version) : [];
  if (version.length > 0) {
    list.push(version);
  }
  return list.slice(-MAX_SEEN_VERSIONS);
}

export function detectPlatformSummary(): string {
  if (typeof navigator === 'undefined') return 'non-browser';
  const ua = navigator.userAgent || '';
  const isTouchMac = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
  let os = 'Unknown';
  if (/iPad/i.test(ua) || isTouchMac) os = 'iPadOS';
  else if (/iPhone|iPod/i.test(ua)) os = 'iOS';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/Mac OS X|Macintosh/i.test(ua)) os = 'macOS';
  else if (/Windows/i.test(ua)) os = 'Windows';
  else if (/Linux/i.test(ua)) os = 'Linux';

  let browser = 'Browser';
  if (/CriOS|Chrome/i.test(ua) && !/Edg/i.test(ua)) browser = 'Chrome';
  else if (/FxiOS|Firefox/i.test(ua)) browser = 'Firefox';
  else if (/Edg/i.test(ua)) browser = 'Edge';
  else if (/Safari/i.test(ua)) browser = 'Safari';

  if (typeof window !== 'undefined' && window.innerWidth > 0) {
    const dpr = window.devicePixelRatio
      ? ` @${Math.round(window.devicePixelRatio * 10) / 10}x`
      : '';
    return `${os} / ${browser} (${window.innerWidth}x${window.innerHeight}${dpr})`;
  }
  return `${os} / ${browser}`;
}

function buildMetadata(
  prev: SaveMetadata | undefined,
  overrides: Partial<{
    createdByVersion: string;
    lastWrittenByVersion: string;
    lastReadByVersion: string;
    lastReadAtMs: bigint;
    saveCount: number;
    lastWrittenPlatform: string;
    seenVersions: string[];
  }>,
): SaveMetadata {
  return create(SaveMetadataSchema, {
    createdByVersion: overrides.createdByVersion ?? prev?.createdByVersion ?? '',
    lastWrittenByVersion: overrides.lastWrittenByVersion ?? prev?.lastWrittenByVersion ?? '',
    lastReadByVersion: overrides.lastReadByVersion ?? prev?.lastReadByVersion ?? '',
    lastReadAtMs: overrides.lastReadAtMs ?? prev?.lastReadAtMs ?? 0n,
    saveCount: overrides.saveCount ?? prev?.saveCount ?? 0,
    lastWrittenPlatform: overrides.lastWrittenPlatform ?? prev?.lastWrittenPlatform ?? '',
    seenVersions: overrides.seenVersions ?? (prev?.seenVersions ? [...prev.seenVersions] : []),
  });
}

/**
 * Stamps read-access debugging metadata onto an artwork without altering edit timestamps
 * or write provenance.
 */
export function stampArtworkRead(
  artwork: SavedArtwork,
  options?: { version?: string; nowMs?: number },
): SavedArtwork {
  const version = options?.version ?? getAppVersion();
  const nowMs = BigInt(options?.nowMs ?? Date.now());
  const prev = artwork.metadata;
  return create(SavedArtworkSchema, {
    ...artwork,
    metadata: buildMetadata(prev, {
      lastReadByVersion: version,
      lastReadAtMs: nowMs,
      seenVersions: mergeSeenVersions(prev?.seenVersions, version),
    }),
  });
}

/**
 * Stamps write-access debugging metadata onto an artwork (last writer version, platform,
 * incremented save count, and seen version history).
 */
export function stampArtworkWrite(
  artwork: SavedArtwork,
  options?: { version?: string; platform?: string; incrementSaveCount?: boolean },
): SavedArtwork {
  const version = options?.version ?? getAppVersion();
  const platform = options?.platform ?? detectPlatformSummary();
  const prev = artwork.metadata;
  const shouldIncrement = options?.incrementSaveCount ?? true;
  return create(SavedArtworkSchema, {
    ...artwork,
    metadata: buildMetadata(prev, {
      createdByVersion: prev?.createdByVersion || version,
      lastWrittenByVersion: version,
      lastReadByVersion: prev?.lastReadByVersion || version,
      saveCount: Math.min(0xffffffff, (prev?.saveCount ?? 0) + (shouldIncrement ? 1 : 0)),
      lastWrittenPlatform: platform,
      seenVersions: mergeSeenVersions(prev?.seenVersions, version),
    }),
  });
}

interface StoredRecord {
  id: string;
  sheetId: string;
  updatedAtMs: number;
  /** Binary protobuf bytes of coloring.v1.SavedArtwork (ordered strokes & fills only, no raster image) */
  payload: Uint8Array;
  /** Derived local thumbnail cache (JPEG data URL) for instant My Book display; regenerable from payload */
  thumbnailDataUrl?: string;
  /** Fingerprint matching computeThumbnailKey(artwork) so stale thumbnails auto-invalidate */
  thumbnailKey?: string;
}

export interface SavedArtworkListItem {
  artwork: SavedArtwork;
  byteSize: number;
  /** Pure PNG image bytes (excluding embedded metadata chunks), when a PNG exists */
  imageByteSize?: number;
  /** Compressed embedded artwork metadata chunk bytes (zTXt/tEXt), when known */
  metadataByteSize?: number;
  /** Pixel dimensions of the stored PNG, when known */
  imageWidth?: number;
  imageHeight?: number;
  thumbnailDataUrl?: string;
  /** Canonical PNG filename in app-specific storage when synced */
  pngFilename?: string;
  /** Direct preview URL for the canonical stored PNG image */
  pngPreviewUrl?: string;
  /** True when the IndexedDB stroke journal has edits not yet flushed into a canonical PNG */
  needsPngSync?: boolean;
}

export function isJournalNewerThanPng(journal: SavedArtwork, png: SavedArtwork): boolean {
  if (journal.updatedAtMs > png.updatedAtMs) return true;
  if (journal.updatedAtMs < png.updatedAtMs) return false;
  const journalSaves = journal.metadata?.saveCount ?? 0;
  const pngSaves = png.metadata?.saveCount ?? 0;
  if (journalSaves > pngSaves) return true;
  if (journalSaves < pngSaves) return false;
  return (
    journal.cursor !== png.cursor ||
    journal.operations.length !== png.operations.length ||
    journal.traceMode !== png.traceMode ||
    journal.toolState?.activeTool !== png.toolState?.activeTool ||
    journal.toolState?.color !== png.toolState?.color
  );
}

/**
 * Merges canonical PNG files stored on disk with any dirty/unflushed IndexedDB journal records
 * (or legacy pre-migration records). Newer edits in the journal always win so zero strokes are lost.
 */
export function mergeStoredPngsAndJournal(
  pngEntries: readonly StoredPngArtwork[],
  journalEntries: readonly SavedArtworkListItem[],
): SavedArtworkListItem[] {
  const merged = new Map<string, SavedArtworkListItem>();

  for (const png of pngEntries) {
    const existing = merged.get(png.artwork.id);
    if (!existing || png.artwork.updatedAtMs >= existing.artwork.updatedAtMs) {
      merged.set(png.artwork.id, {
        artwork: png.artwork,
        byteSize: png.byteSize,
        imageByteSize: png.imageByteSize,
        metadataByteSize: png.metadataByteSize,
        imageWidth: png.imageWidth,
        imageHeight: png.imageHeight,
        thumbnailDataUrl: png.previewUrl,
        pngFilename: png.filename,
        pngPreviewUrl: png.previewUrl,
        needsPngSync: false,
      });
    }
  }

  for (const journal of journalEntries) {
    const existing = merged.get(journal.artwork.id);
    if (!existing) {
      merged.set(journal.artwork.id, {
        ...journal,
        needsPngSync: true,
      });
      continue;
    }

    if (isJournalNewerThanPng(journal.artwork, existing.artwork)) {
      merged.set(journal.artwork.id, {
        artwork: journal.artwork,
        byteSize: existing.byteSize || journal.byteSize,
        imageByteSize: existing.imageByteSize,
        metadataByteSize: existing.metadataByteSize,
        imageWidth: existing.imageWidth,
        imageHeight: existing.imageHeight,
        thumbnailDataUrl: journal.thumbnailDataUrl ?? existing.pngPreviewUrl,
        pngFilename: existing.pngFilename,
        pngPreviewUrl: existing.pngPreviewUrl,
        needsPngSync: true,
      });
    }
  }

  const list = Array.from(merged.values());
  list.sort((a, b) => Number(b.artwork.updatedAtMs - a.artwork.updatedAtMs));
  return list;
}

export type SavedArtworkSort = 'opened' | 'modified' | 'mixed';

export function normalizeSavedArtworkSort(raw: unknown): SavedArtworkSort {
  if (raw === 'modified' || raw === 'mixed' || raw === 'opened') return raw;
  return 'opened';
}

const OPENED_AT_STORAGE_KEY = 'colormesomething:artwork-opened-at:v1';
const MAX_OPENED_AT_ENTRIES = 500;
let openedAtCache: Map<string, number> | null = null;

function ensureOpenedAtCache(): Map<string, number> {
  if (openedAtCache) return openedAtCache;
  openedAtCache = new Map<string, number>();
  if (typeof localStorage === 'undefined') return openedAtCache;
  try {
    const raw = localStorage.getItem(OPENED_AT_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object') {
        for (const [id, val] of Object.entries(parsed)) {
          if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
            openedAtCache.set(id, val);
          }
        }
      }
    }
  } catch {
    // Ignore storage read errors in private/restricted environments
  }
  return openedAtCache;
}

function flushOpenedAtCache(): void {
  if (!openedAtCache || typeof localStorage === 'undefined') return;
  try {
    if (openedAtCache.size > MAX_OPENED_AT_ENTRIES) {
      const sorted = Array.from(openedAtCache.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, MAX_OPENED_AT_ENTRIES);
      openedAtCache = new Map(sorted);
    }
    const obj: Record<string, number> = {};
    for (const [id, ts] of openedAtCache.entries()) {
      obj[id] = ts;
    }
    localStorage.setItem(OPENED_AT_STORAGE_KEY, JSON.stringify(obj));
  } catch {
    // Ignore storage quota errors
  }
}

export function recordArtworkOpened(id: string, openedAtMs = Date.now()): void {
  if (!id || !Number.isFinite(openedAtMs) || openedAtMs <= 0) return;
  const cache = ensureOpenedAtCache();
  const prev = cache.get(id) ?? 0;
  if (openedAtMs >= prev) {
    cache.set(id, openedAtMs);
    flushOpenedAtCache();
  }
}

export function deleteArtworkOpenedRecord(id: string): void {
  if (!id) return;
  const cache = ensureOpenedAtCache();
  if (cache.delete(id)) {
    flushOpenedAtCache();
  }
}

export function clearArtworkOpenedRecordsForTests(): void {
  openedAtCache = new Map<string, number>();
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.removeItem(OPENED_AT_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
  }
}

export function getArtworkModifiedAtMs(artwork: SavedArtwork): number {
  return Number(artwork.updatedAtMs) || Number(artwork.createdAtMs) || 0;
}

export function getArtworkOpenedAtMs(artwork: SavedArtwork): number {
  const localMs = ensureOpenedAtCache().get(artwork.id) ?? 0;
  const metaReadMs = Number(artwork.metadata?.lastReadAtMs ?? 0n) || 0;
  const modifiedMs = getArtworkModifiedAtMs(artwork);
  return Math.max(localMs, metaReadMs, modifiedMs);
}

function shuffleSavedWithSeed<T>(items: readonly T[], seed: number): T[] {
  const out = items.slice();
  let state = (seed >>> 0) || 1;
  const nextRand = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(nextRand() * (i + 1));
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

export function sortSavedArtworks(
  items: readonly SavedArtworkListItem[],
  sortBy: SavedArtworkSort = 'opened',
  shuffleSeed: number = 0x9e3779b9,
): SavedArtworkListItem[] {
  if (sortBy === 'mixed') {
    return shuffleSavedWithSeed(items, shuffleSeed);
  }
  const copy = [...items];
  copy.sort((a, b) => {
    if (sortBy === 'modified') {
      const modDiff = getArtworkModifiedAtMs(b.artwork) - getArtworkModifiedAtMs(a.artwork);
      if (modDiff !== 0) return modDiff;
      const openDiff = getArtworkOpenedAtMs(b.artwork) - getArtworkOpenedAtMs(a.artwork);
      if (openDiff !== 0) return openDiff;
      return a.artwork.id.localeCompare(b.artwork.id);
    }
    const openDiff = getArtworkOpenedAtMs(b.artwork) - getArtworkOpenedAtMs(a.artwork);
    if (openDiff !== 0) return openDiff;
    const modDiff = getArtworkModifiedAtMs(b.artwork) - getArtworkModifiedAtMs(a.artwork);
    if (modDiff !== 0) return modDiff;
    return a.artwork.id.localeCompare(b.artwork.id);
  });
  return copy;
}

export function computeThumbnailKey(artwork: SavedArtwork): string {
  const activeCount = Math.min(artwork.cursor, artwork.operations.length);
  const lastOpId = activeCount > 0 ? artwork.operations[activeCount - 1]?.id ?? '' : '';
  return `${artwork.sheetId}:${activeCount}:${lastOpId}:${artwork.traceMode ? 1 : 0}:v2`;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        store.createIndex('updatedAtMs', 'updatedAtMs', { unique: false });
        store.createIndex('sheetId', 'sheetId', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB'));
  });
}

/**
 * Returns true when an artwork carries a native protobuf `baseSheet` or legacy `customSheetSvg`.
 */
export function hasEmbeddedBaseSheet(artwork: SavedArtwork): boolean {
  return isNonEmptySheetLayer(artwork.baseSheet);
}

/**
 * Returns true when an artwork should be migrated to a native protobuf `SheetLayer`
 * (`baseSheet`) — including ANY legacy drawing that still carries `customSheetSvg`.
 */
export function needsBaseSheetBackfill(artwork: SavedArtwork): boolean {
  if (artwork.customSheetSvg) return true;
  return !artwork.traceMode && !isNonEmptySheetLayer(artwork.baseSheet) && !isBlankSheetId(artwork.sheetId);
}

/**
 * Embeds a native protobuf `SheetLayer` inside `SavedArtwork.baseSheet` and clears legacy
 * `customSheetSvg` so saved protobufs and exported PNGs never embed raw SVG XML.
 */
export function withEmbeddedBaseSheet(
  artwork: SavedArtwork,
  baseSheet?: SheetLayer,
): SavedArtwork {
  if (!needsBaseSheetBackfill(artwork)) {
    return artwork;
  }
  if (isNonEmptySheetLayer(baseSheet)) {
    const normalizedBaseSheet =
      baseSheet.sheetId || !artwork.sheetId
        ? baseSheet
        : create(SheetLayerSchema, {
            ...baseSheet,
            sheetId: artwork.sheetId,
          });
    return create(SavedArtworkSchema, {
      ...artwork,
      baseSheet: normalizedBaseSheet,
      customSheetSvg: '',
    });
  }
  if (artwork.customSheetSvg && (isNonEmptySheetLayer(artwork.baseSheet) || artwork.traceMode)) {
    return create(SavedArtworkSchema, {
      ...artwork,
      customSheetSvg: '',
    });
  }
  return artwork;
}

/**
 * Legacy helper: returns true when an artwork should have its base sheet's SVG markup embedded into
 * `customSheetSvg` (non-tracing, non-blank drawings that carry neither `baseSheet` nor `customSheetSvg`).
 */
export function needsBaseSvgBackfill(artwork: SavedArtwork): boolean {
  return (
    !artwork.traceMode &&
    !isNonEmptySheetLayer(artwork.baseSheet) &&
    !artwork.customSheetSvg &&
    !isBlankSheetId(artwork.sheetId)
  );
}

/**
 * Legacy helper: embeds the base sheet's SVG markup inside `SavedArtwork.customSheetSvg` when not in
 * tracing mode (and not a blank page).
 */
export function withEmbeddedBaseSvg(artwork: SavedArtwork, baseSvg?: string): SavedArtwork {
  if (!baseSvg || !needsBaseSvgBackfill(artwork)) {
    return artwork;
  }
  return create(SavedArtworkSchema, {
    ...artwork,
    customSheetSvg: baseSvg,
  });
}

export function createNewArtwork(params: {
  sheetId: string;
  sheetTitle: string;
  sheetCategory?: string;
  baseSheet?: SheetLayer;
  customSheetSvg?: string;
  traceMode?: boolean;
  paletteColors?: string[];
  completionStatus?: CompletionStatus;
  paintCoveragePct?: number;
}): SavedArtwork {
  const now = BigInt(Date.now());
  const version = getAppVersion();
  const canonicalId = resolveCanonicalSheetId(params.sheetId);
  const resolvedCategory =
    params.sheetCategory ??
    (isBlankSheetId(canonicalId)
      ? ''
      : (getSheetById(canonicalId)?.category ?? inferCategoryFromSheetId(canonicalId) ?? ''));
  return create(SavedArtworkSchema, {
    id: generateId(),
    sheetId: params.sheetId,
    sheetTitle: params.sheetTitle,
    sheetCategory: resolvedCategory,
    baseSheet: isNonEmptySheetLayer(params.baseSheet) ? params.baseSheet : undefined,
    customSheetSvg: isNonEmptySheetLayer(params.baseSheet) ? '' : (params.customSheetSvg ?? ''),
    operations: [],
    cursor: 0,
    createdAtMs: now,
    updatedAtMs: now,
    traceMode: params.traceMode ?? false,
    paletteColors: params.paletteColors ? [...params.paletteColors] : [],
    completionStatus: params.completionStatus ?? CompletionStatus.UNSPECIFIED,
    paintCoveragePct: params.paintCoveragePct ?? 0,
    metadata: create(SaveMetadataSchema, {
      createdByVersion: version,
      lastWrittenByVersion: version,
      lastReadByVersion: version,
      lastReadAtMs: now,
      saveCount: 0,
      lastWrittenPlatform: detectPlatformSummary(),
      seenVersions: [version],
    }),
  });
}

export function createFillOp(params: {
  x: number;
  y: number;
  color: string;
  opacity: number;
  dynamicBoundary?: boolean;
}): DrawingOperation {
  return create(DrawingOperationSchema, {
    id: generateId(),
    timestampMs: BigInt(Date.now()),
    action: {
      case: 'fill',
      value: create(FillOperationSchema, {
        x: params.x,
        y: params.y,
        color: params.color,
        opacity: params.opacity,
        dynamicBoundary: params.dynamicBoundary ?? false,
      }),
    },
  });
}

export function createStrokeOp(params: {
  tool: StrokeTool;
  color: string;
  opacity: number;
  size: number;
  seed: number;
  points: {
    x: number;
    y: number;
    pressure: number;
    tilt: number;
    dtMs?: number;
    twist?: number;
    azimuth?: number;
  }[];
  clipToRegion?: boolean;
  paintOverLines?: boolean;
}): DrawingOperation {
  return create(DrawingOperationSchema, {
    id: generateId(),
    timestampMs: BigInt(Date.now()),
    action: {
      case: 'stroke',
      value: create(StrokeOperationSchema, {
        tool: params.tool,
        color: params.color,
        opacity: params.opacity,
        size: params.size,
        seed: params.seed >>> 0,
        clipToRegion: params.paintOverLines ? false : Boolean(params.clipToRegion),
        paintOverLines: Boolean(params.paintOverLines),
        points: params.points.map((pt) =>
          create(StrokePointSchema, {
            x: Math.fround(pt.x),
            y: Math.fround(pt.y),
            pressure: Math.fround(pt.pressure),
            tilt: Math.fround(pt.tilt),
            dtMs: Math.fround(pt.dtMs ?? 0),
            twist: Math.fround(pt.twist ?? 0),
            azimuth: Math.fround(pt.azimuth ?? 0),
          }),
        ),
      }),
    },
  });
}

export function encodeArtwork(artwork: SavedArtwork): Uint8Array {
  return toBinary(SavedArtworkSchema, compactArtworkForStorage(artwork));
}

export function decodeArtwork(bytes: Uint8Array): SavedArtwork {
  return hydrateArtworkFromStorage(fromBinary(SavedArtworkSchema, bytes));
}

export function encodeArtworkJson(artwork: SavedArtwork): string {
  return toJsonString(SavedArtworkSchema, artwork, { prettySpaces: 2 });
}

export function decodeArtworkJson(json: string): SavedArtwork {
  return hydrateArtworkFromStorage(
    fromJsonString(SavedArtworkSchema, json, { ignoreUnknownFields: true }),
  );
}

export function encodeArchive(artworks: SavedArtwork[]): Uint8Array {
  const archive = create(ColoringBookArchiveSchema, {
    schemaVersion: 1,
    artworks: artworks.map((art) => compactArtworkForStorage(art)),
    exportedByVersion: getAppVersion(),
    exportedAtMs: BigInt(Date.now()),
  });
  return toBinary(ColoringBookArchiveSchema, archive);
}

export function decodeArchive(bytes: Uint8Array): SavedArtwork[] {
  const archive = fromBinary(ColoringBookArchiveSchema, bytes);
  return archive.artworks.map((art) => hydrateArtworkFromStorage(art));
}

export function encodeArchiveJson(artworks: SavedArtwork[]): string {
  const archive = create(ColoringBookArchiveSchema, {
    schemaVersion: 1,
    artworks,
    exportedByVersion: getAppVersion(),
    exportedAtMs: BigInt(Date.now()),
  });
  return toJsonString(ColoringBookArchiveSchema, archive, { prettySpaces: 2 });
}

export function decodeArchiveOrArtworkJson(json: string): SavedArtwork[] {
  const parsed = JSON.parse(json) as Record<string, unknown>;
  if (Array.isArray(parsed.artworks)) {
    const archive = fromJsonString(ColoringBookArchiveSchema, json, { ignoreUnknownFields: true });
    return archive.artworks.map((art) => hydrateArtworkFromStorage(art));
  }
  return [decodeArtworkJson(json)];
}

export function isGzipBytes(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

export async function gzipBytes(bytes: Uint8Array): Promise<Uint8Array> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const stream = new Blob([copy]).stream().pipeThrough(new CompressionStream('gzip'));
  const ab = await new Response(stream).arrayBuffer();
  return new Uint8Array(ab);
}

const MAX_DECOMPRESSED_ARTWORK_BYTES = 32 * 1024 * 1024;

async function readDecompressedStreamBounded(
  stream: ReadableStream<Uint8Array>,
  maxBytes = MAX_DECOMPRESSED_ARTWORK_BYTES,
): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error('Decompressed artwork data exceeds safe size limit');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export async function gunzipBytes(bytes: Uint8Array): Promise<Uint8Array> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream('gzip'));
  return readDecompressedStreamBounded(stream as ReadableStream<Uint8Array>);
}

export async function deflateBytes(bytes: Uint8Array): Promise<Uint8Array> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const stream = new Blob([copy]).stream().pipeThrough(new CompressionStream('deflate'));
  const ab = await new Response(stream).arrayBuffer();
  return new Uint8Array(ab);
}

export async function inflateBytes(bytes: Uint8Array): Promise<Uint8Array> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream('deflate'));
  return readDecompressedStreamBounded(stream as ReadableStream<Uint8Array>);
}

export async function gzipText(text: string): Promise<Uint8Array> {
  return gzipBytes(new TextEncoder().encode(text));
}

export async function gunzipToText(bytes: Uint8Array): Promise<string> {
  const raw = await gunzipBytes(bytes);
  return new TextDecoder().decode(raw);
}

export async function encodeArtworkGzippedJson(artwork: SavedArtwork): Promise<Uint8Array> {
  return gzipText(encodeArtworkJson(artwork));
}

export async function encodeArchiveGzippedJson(artworks: SavedArtwork[]): Promise<Uint8Array> {
  return gzipText(encodeArchiveJson(artworks));
}

export async function decodeBackupBytes(bytes: Uint8Array): Promise<SavedArtwork[]> {
  if (isGzipBytes(bytes)) {
    const raw = await gunzipBytes(bytes);
    const text = new TextDecoder().decode(raw);
    if (text.trimStart().startsWith('{')) {
      return decodeArchiveOrArtworkJson(text);
    }
    return decodeArchive(raw);
  }
  const text = new TextDecoder().decode(bytes);
  if (text.trimStart().startsWith('{')) {
    return decodeArchiveOrArtworkJson(text);
  }
  return decodeArchive(bytes);
}

export async function saveArtwork(
  artwork: SavedArtwork,
  options?: { thumbnailDataUrl?: string; skipWriteStamp?: boolean },
): Promise<number> {
  const db = await openDb();
  const stamped = options?.skipWriteStamp ? artwork : stampArtworkWrite(artwork);
  const payload = encodeArtwork(stamped);
  const nextThumbKey = computeThumbnailKey(stamped);

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);

    const writeRecord = (existing?: StoredRecord) => {
      let thumbnailDataUrl = options?.thumbnailDataUrl;
      let thumbnailKey = thumbnailDataUrl ? nextThumbKey : undefined;

      // Preserve an already-cached thumbnail if the visual state hasn't changed (e.g. palette edit)
      if (!thumbnailDataUrl && existing?.thumbnailDataUrl && existing.thumbnailKey === nextThumbKey) {
        thumbnailDataUrl = existing.thumbnailDataUrl;
        thumbnailKey = existing.thumbnailKey;
      }

      const record: StoredRecord = {
        id: stamped.id,
        sheetId: stamped.sheetId,
        updatedAtMs: Number(stamped.updatedAtMs),
        payload,
        ...(thumbnailDataUrl && thumbnailKey ? { thumbnailDataUrl, thumbnailKey } : {}),
      };
      store.put(record);
    };

    if (options?.thumbnailDataUrl) {
      writeRecord();
    } else {
      const getReq = store.get(stamped.id);
      getReq.onsuccess = () => writeRecord(getReq.result as StoredRecord | undefined);
      getReq.onerror = () => writeRecord();
    }

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Failed to save artwork'));
  });

  db.close();
  return payload.byteLength;
}

export async function clearJournalIfSynced(syncedArtwork: SavedArtwork): Promise<boolean> {
  if (typeof indexedDB === 'undefined') return false;
  const db = await openDb();
  let deleted = false;
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const getReq = store.get(syncedArtwork.id);
    getReq.onsuccess = () => {
      const existing = getReq.result as StoredRecord | undefined;
      if (!existing?.payload) return;
      try {
        const bytes =
          existing.payload instanceof Uint8Array
            ? existing.payload
            : new Uint8Array(existing.payload);
        const latestJournal = decodeArtwork(bytes);
        if (!isJournalNewerThanPng(latestJournal, syncedArtwork)) {
          store.delete(syncedArtwork.id);
          deleted = true;
        }
      } catch {
        store.delete(syncedArtwork.id);
        deleted = true;
      }
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Failed to clear synced journal entry'));
  });
  db.close();
  return deleted;
}

/**
 * Persists the canonical self-contained PNG file (pixels + embedded stroke history)
 * to app-specific storage and clears the temporary IndexedDB stroke journal if no newer
 * strokes arrived while the PNG was being written.
 */
async function deleteJournalEntryUnconditionally(id: string): Promise<void> {
  if (typeof indexedDB === 'undefined' || !id) return;
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Failed to clear journal entry'));
  });
  db.close();
}

export async function saveArtworkPngFile(
  artwork: SavedArtwork,
  pngBytes: Uint8Array,
  options?: {
    targetFilename?: string;
    artworkIdOverride?: string;
    forceClearJournal?: boolean;
  },
): Promise<StoredPngArtwork> {
  const lockId = options?.artworkIdOverride || artwork.id;
  return withArtworkPngLock(lockId, async () => {
    const stored = await writeStoredPngArtwork(artwork, pngBytes, {
      targetFilename: options?.targetFilename,
      artworkIdOverride: options?.artworkIdOverride,
    });
    if (options?.forceClearJournal) {
      await deleteJournalEntryUnconditionally(lockId).catch(() => {});
    } else {
      await clearJournalIfSynced(artwork).catch(() => {
        // Journal cleanup is best-effort; newer writes remain preserved
      });
    }
    return stored;
  });
}

/**
 * Updates `lastReadByVersion` and `lastReadAtMs` for an already-saved artwork in IndexedDB
 * without altering `updatedAtMs`, `saveCount`, or invalidating its cached thumbnail.
 * Reads the latest stored payload inside the transaction so concurrent background
 * backfills (such as `customSheetSvg`) are preserved.
 */
export async function touchArtworkRead(artwork: SavedArtwork): Promise<void> {
  const nowMs = Date.now();
  recordArtworkOpened(artwork.id, nowMs);
  if (typeof indexedDB === 'undefined') return;
  const db = await openDb();
  const fallbackPayload = encodeArtwork(stampArtworkRead(artwork, { nowMs }));

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const getReq = store.get(artwork.id);
    getReq.onsuccess = () => {
      const existing = getReq.result as StoredRecord | undefined;
      if (!existing) return;
      let nextPayload = fallbackPayload;
      if (existing.payload) {
        try {
          const bytes =
            existing.payload instanceof Uint8Array
              ? existing.payload
              : new Uint8Array(existing.payload);
          nextPayload = encodeArtwork(stampArtworkRead(decodeArtwork(bytes)));
        } catch {
          nextPayload = fallbackPayload;
        }
      }
      store.put({
        ...existing,
        payload: nextPayload,
      });
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Failed to record artwork read metadata'));
  });
  db.close();
}

export const MAX_ARTWORK_TITLE_LENGTH = 80;
export const MAX_BLANK_ARTWORK_TITLE_LENGTH = MAX_ARTWORK_TITLE_LENGTH;

export function normalizeArtworkTitle(
  rawTitle: string,
  fallbackTitle: string = 'Blank Page',
): string {
  const cleaned = rawTitle.trim().replace(/\s+/g, ' ').slice(0, MAX_ARTWORK_TITLE_LENGTH).trim();
  if (cleaned) return cleaned;
  const fallback = fallbackTitle.trim().replace(/\s+/g, ' ').slice(0, MAX_ARTWORK_TITLE_LENGTH).trim();
  return fallback || 'Untitled Drawing';
}

export function normalizeBlankArtworkTitle(rawTitle: string): string {
  return normalizeArtworkTitle(rawTitle, 'Blank Page');
}

/**
 * Updates `sheetTitle` (and `updatedAtMs`) for a persisted artwork in both the IndexedDB
 * journal (when present) and its canonical stored PNG `zTXt` chunk without re-rendering pixels.
 */
export async function renameStoredArtwork(
  id: string,
  rawTitle: string,
  fallbackTitle?: string,
): Promise<SavedArtwork | null> {
  if (!id) return null;
  const nowMs = BigInt(Date.now());
  let updatedArtwork: SavedArtwork | null = null;

  if (typeof indexedDB !== 'undefined') {
    try {
      const db = await openDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        const getReq = store.get(id);
        getReq.onsuccess = () => {
          const existing = getReq.result as StoredRecord | undefined;
          if (!existing?.payload) return;
          try {
            const bytes =
              existing.payload instanceof Uint8Array
                ? existing.payload
                : new Uint8Array(existing.payload);
            const latest = decodeArtwork(bytes);
            const nextTitle = normalizeArtworkTitle(
              rawTitle,
              fallbackTitle ?? (latest.sheetTitle || 'Blank Page'),
            );
            const renamed = stampArtworkWrite(
              create(SavedArtworkSchema, {
                ...latest,
                sheetTitle: nextTitle,
                updatedAtMs: nowMs,
              }),
            );
            store.put({
              ...existing,
              updatedAtMs: Number(nowMs),
              payload: encodeArtwork(renamed),
            });
            updatedArtwork = renamed;
          } catch {
            // Ignore corrupt legacy records
          }
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('Failed to rename journal artwork'));
      });
      db.close();
    } catch {
      // Fall through to PNG rename if IndexedDB is unavailable
    }
  }

  try {
    await withArtworkPngLock(id, async () => {
      const stored = await readStoredPngById(id);
      if (!stored) return;
      const existingArt = await extractArtworkFromPng(stored.bytes);
      if (!existingArt) return;
      const nextTitle = normalizeArtworkTitle(
        rawTitle,
        fallbackTitle ?? (existingArt.sheetTitle || 'Blank Page'),
      );
      const renamed =
        updatedArtwork ??
        stampArtworkWrite(
          create(SavedArtworkSchema, {
            ...existingArt,
            id,
            sheetTitle: nextTitle,
            updatedAtMs: nowMs,
          }),
        );
      const patched = await embedArtworkInPng(stored.bytes, renamed);
      await writeStoredPngArtwork(renamed, patched, {
        targetFilename: stored.filename,
        artworkIdOverride: id,
      });
      await clearJournalIfSynced(renamed).catch(() => {});
      updatedArtwork = renamed;
    });
  } catch {
    // Keep journal update intact if PNG rewrite fails
  }

  return updatedArtwork;
}

/**
 * Updates a saved artwork's manual completion status across IndexedDB and its
 * embedded PNG metadata without re-rendering PNG pixels.
 */
export async function updateSavedArtworkCompletionStatus(
  id: string,
  completionStatus: CompletionStatus,
): Promise<SavedArtwork | null> {
  if (!id) return null;
  let updatedArtwork: SavedArtwork | null = null;

  if (typeof indexedDB !== 'undefined') {
    try {
      const db = await openDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        const getReq = store.get(id);
        getReq.onsuccess = () => {
          const existing = getReq.result as StoredRecord | undefined;
          if (!existing?.payload) return;
          try {
            const bytes =
              existing.payload instanceof Uint8Array
                ? existing.payload
                : new Uint8Array(existing.payload);
            const latest = decodeArtwork(bytes);
            const nextArt = stampArtworkWrite(
              create(SavedArtworkSchema, {
                ...latest,
                completionStatus,
              }),
            );
            store.put({
              ...existing,
              payload: encodeArtwork(nextArt),
            });
            updatedArtwork = nextArt;
          } catch {
            // Ignore corrupt legacy records
          }
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('Failed to update artwork completion status'));
      });
      db.close();
    } catch {
      // Fall through to PNG metadata update if IndexedDB is unavailable
    }
  }

  try {
    await withArtworkPngLock(id, async () => {
      const stored = await readStoredPngById(id);
      if (!stored) return;
      const existingArt = await extractArtworkFromPng(stored.bytes);
      if (!existingArt) return;
      const nextArt =
        updatedArtwork ??
        stampArtworkWrite(
          create(SavedArtworkSchema, {
            ...existingArt,
            id,
            completionStatus,
          }),
        );
      const patched = await embedArtworkInPng(stored.bytes, nextArt);
      await writeStoredPngArtwork(nextArt, patched, {
        targetFilename: stored.filename,
        artworkIdOverride: id,
      });
      await clearJournalIfSynced(nextArt).catch(() => {});
      updatedArtwork = nextArt;
    });
  } catch {
    // Keep journal update intact if PNG rewrite fails
  }

  return updatedArtwork;
}

/**
 * Quietly backfills native protobuf `baseSheet` (clearing legacy `customSheetSvg`) into an
 * already-saved artwork (journal and/or canonical PNG) without altering `updatedAtMs`,
 * `saveCount`, or re-rendering the PNG pixels.
 */
export async function backfillArtworkBaseSheet(
  id: string,
  baseSheet?: SheetLayer,
): Promise<boolean> {
  let updated = false;

  if (typeof indexedDB !== 'undefined') {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const getReq = store.get(id);
      getReq.onsuccess = () => {
        const existing = getReq.result as StoredRecord | undefined;
        if (!existing?.payload) return;
        const bytes =
          existing.payload instanceof Uint8Array
            ? existing.payload
            : new Uint8Array(existing.payload);
        try {
          const latest = decodeArtwork(bytes);
          if (!needsBaseSheetBackfill(latest)) return;
          const withBase = withEmbeddedBaseSheet(latest, baseSheet);
          if (withBase === latest) return;
          store.put({
            ...existing,
            payload: encodeArtwork(withBase),
          });
          updated = true;
        } catch {
          // Ignore corrupt legacy records
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to backfill artwork base sheet'));
    });
    db.close();
  }

  const startDeleteEpoch = getArtworkDeleteEpoch(id);
  try {
    await withArtworkPngLock(id, async () => {
      if (getArtworkDeleteEpoch(id) !== startDeleteEpoch) return;
      const stored = await readStoredPngById(id);
      if (!stored) return;
      const existingArt = await extractArtworkFromPng(stored.bytes);
      if (!existingArt || !needsBaseSheetBackfill(existingArt)) return;
      const withBase = withEmbeddedBaseSheet(existingArt, baseSheet);
      if (withBase === existingArt) return;
      const patched = await embedArtworkInPng(stored.bytes, withBase);
      if (getArtworkDeleteEpoch(id) !== startDeleteEpoch) return;
      await writeStoredPngArtwork(withBase, patched, {
        targetFilename: stored.filename,
        artworkIdOverride: id,
      });
      updated = true;
    });
  } catch {
    // Ignore background PNG backfill errors gracefully
  }

  return updated;
}

/**
 * Legacy helper: quietly backfills `customSheetSvg` into an already-saved artwork.
 */
export async function backfillArtworkBaseSvg(id: string, baseSvg: string): Promise<boolean> {
  if (!baseSvg) return false;
  let updated = false;

  if (typeof indexedDB !== 'undefined') {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const getReq = store.get(id);
      getReq.onsuccess = () => {
        const existing = getReq.result as StoredRecord | undefined;
        if (!existing?.payload) return;
        const bytes =
          existing.payload instanceof Uint8Array
            ? existing.payload
            : new Uint8Array(existing.payload);
        try {
          const latest = decodeArtwork(bytes);
          if (!needsBaseSvgBackfill(latest)) return;
          const withBase = withEmbeddedBaseSvg(latest, baseSvg);
          if (withBase === latest) return;
          store.put({
            ...existing,
            payload: encodeArtwork(withBase),
          });
          updated = true;
        } catch {
          // Ignore corrupt legacy records
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to backfill artwork base SVG'));
    });
    db.close();
  }

  const startDeleteEpoch = getArtworkDeleteEpoch(id);
  try {
    await withArtworkPngLock(id, async () => {
      if (getArtworkDeleteEpoch(id) !== startDeleteEpoch) return;
      const stored = await readStoredPngById(id);
      if (!stored) return;
      const existingArt = await extractArtworkFromPng(stored.bytes);
      if (!existingArt || !needsBaseSvgBackfill(existingArt)) return;
      const withBase = withEmbeddedBaseSvg(existingArt, baseSvg);
      if (withBase === existingArt) return;
      const patched = await embedArtworkInPng(stored.bytes, withBase);
      if (getArtworkDeleteEpoch(id) !== startDeleteEpoch) return;
      await writeStoredPngArtwork(withBase, patched, {
        targetFilename: stored.filename,
        artworkIdOverride: id,
      });
      updated = true;
    });
  } catch {
    // Ignore background PNG backfill errors gracefully
  }

  return updated;
}

export async function saveArtworkThumbnail(
  id: string,
  thumbnailKey: string,
  thumbnailDataUrl: string,
): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const getReq = store.get(id);
    getReq.onsuccess = () => {
      const existing = getReq.result as StoredRecord | undefined;
      if (!existing) return;
      store.put({
        ...existing,
        thumbnailDataUrl,
        thumbnailKey,
      });
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Failed to save artwork thumbnail'));
  });
  db.close();
}

export interface UnreadableJournalItem {
  id: string;
  reason: string;
}

let lastUnreadableJournalItems: UnreadableJournalItem[] = [];

export function getLastUnreadableJournalItems(): UnreadableJournalItem[] {
  return [...lastUnreadableJournalItems];
}

export async function deleteCorruptJournalRecord(id: string): Promise<void> {
  if (!id || typeof indexedDB === 'undefined') return;
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Failed to delete journal record'));
  });
  db.close();
  lastUnreadableJournalItems = lastUnreadableJournalItems.filter((item) => item.id !== id);
}

async function listJournalArtworks(): Promise<SavedArtworkListItem[]> {
  if (typeof indexedDB === 'undefined') return [];
  const db = await openDb();
  const records = await new Promise<StoredRecord[]>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).getAll();
    req.onsuccess = () => resolve((req.result as StoredRecord[]) ?? []);
    req.onerror = () => reject(req.error ?? new Error('Failed to list artworks'));
  });
  db.close();

  const decoded: SavedArtworkListItem[] = [];
  const unreadable: Array<{ id: string; reason: string }> = [];
  for (const rec of records) {
    try {
      const bytes = rec.payload instanceof Uint8Array ? rec.payload : new Uint8Array(rec.payload);
      const artwork = decodeArtwork(bytes);
      const expectedKey = computeThumbnailKey(artwork);
      decoded.push({
        artwork,
        byteSize: bytes.byteLength,
        thumbnailDataUrl:
          rec.thumbnailDataUrl && rec.thumbnailKey === expectedKey
            ? rec.thumbnailDataUrl
            : undefined,
        needsPngSync: true,
      });
    } catch (err) {
      // Skip corrupted entries gracefully while recording them for Settings diagnostics
      if (rec && typeof rec.id === 'string' && rec.id) {
        unreadable.push({
          id: rec.id,
          reason: err instanceof Error ? err.message : 'Corrupt journal record',
        });
      }
    }
  }
  lastUnreadableJournalItems = unreadable;
  return decoded;
}

async function loadJournalArtworkById(id: string): Promise<SavedArtwork | null> {
  if (typeof indexedDB === 'undefined' || !id) return null;
  try {
    const db = await openDb();
    const record = await new Promise<StoredRecord | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(id);
      req.onsuccess = () => resolve(req.result as StoredRecord | undefined);
      req.onerror = () => reject(req.error ?? new Error('Failed to load artwork'));
    });
    db.close();
    if (!record?.payload) return null;
    const bytes =
      record.payload instanceof Uint8Array ? record.payload : new Uint8Array(record.payload);
    return decodeArtwork(bytes);
  } catch {
    return null;
  }
}

/**
 * Fast O(1) single-artwork load for cold startup: reads only the target IndexedDB journal
 * record and its single PNG file without scanning or decoding the rest of My Book.
 */
export async function loadArtworkFast(id: string): Promise<SavedArtwork | null> {
  if (!id) return null;
  const [journalArt, pngArt] = await Promise.all([
    loadJournalArtworkById(id),
    readStoredPngArtworkByIdFast(id).catch(() => null),
  ]);
  if (journalArt && pngArt) {
    return isJournalNewerThanPng(journalArt, pngArt) ? journalArt : pngArt;
  }
  return journalArt ?? pngArt;
}

export async function loadArtwork(id: string): Promise<SavedArtwork | null> {
  if (!id) return null;
  const [journalArt, fastPngArt] = await Promise.all([
    loadJournalArtworkById(id),
    readStoredPngArtworkByIdFast(id).catch(() => null),
  ]);
  if (fastPngArt) {
    if (journalArt) {
      return isJournalNewerThanPng(journalArt, fastPngArt) ? journalArt : fastPngArt;
    }
    return fastPngArt;
  }

  let scannedPngArt: SavedArtwork | null = null;
  try {
    const pngs = await listStoredPngArtworks();
    scannedPngArt = pngs.find((item) => item.artwork.id === id)?.artwork ?? null;
  } catch {
    scannedPngArt = null;
  }
  if (journalArt && scannedPngArt) {
    return isJournalNewerThanPng(journalArt, scannedPngArt) ? journalArt : scannedPngArt;
  }
  return journalArt ?? scannedPngArt;
}

export async function listPendingJournalArtworks(): Promise<SavedArtworkListItem[]> {
  return listJournalArtworks().catch(() => []);
}

export async function listArtworks(): Promise<SavedArtworkListItem[]> {
  const [pngEntries, journalEntries] = await Promise.all([
    listStoredPngArtworks().catch(() => [] as StoredPngArtwork[]),
    listJournalArtworks().catch(() => [] as SavedArtworkListItem[]),
  ]);
  scheduleLegacyPngMigration(pngEntries);
  return mergeStoredPngsAndJournal(pngEntries, journalEntries);
}

export async function deleteArtwork(id: string): Promise<void> {
  bumpArtworkDeleteEpoch(id);
  deleteArtworkOpenedRecord(id);
  await withArtworkPngLock(id, async () => {
    await deleteStoredPngById(id).catch(() => {
      // Continue cleaning up any journal entry
    });
    void deletePaintSnapshot(id);
    if (typeof indexedDB === 'undefined') return;
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to delete artwork'));
    });
    db.close();
  });
}

export function countArtworkOps(artwork: SavedArtwork): { strokes: number; fills: number } {
  let strokes = 0;
  let fills = 0;
  const activeCount = Math.min(artwork.cursor, artwork.operations.length);
  for (let i = 0; i < activeCount; i++) {
    const action = artwork.operations[i].action.case;
    if (action === 'stroke') strokes++;
    else if (action === 'fill') fills++;
  }
  return { strokes, fills };
}

/**
 * Extracts the distinct normalized hex colors currently painted on the picture (up to the undo cursor,
 * ignoring eraser strokes), ordered from most-used to least-used with fills weighted more heavily.
 */
export function extractArtworkUsedColors(artwork: SavedArtwork): string[] {
  const weights = new Map<string, number>();
  const lastSeen = new Map<string, number>();
  const activeCount = Math.min(artwork.cursor, artwork.operations.length);
  for (let i = 0; i < activeCount; i++) {
    const op = artwork.operations[i];
    if (op.action.case === 'fill') {
      const raw = op.action.value.color;
      if (isValidHex(raw)) {
        const hex = normalizeHex(raw);
        weights.set(hex, (weights.get(hex) ?? 0) + 2);
        lastSeen.set(hex, i);
      }
    } else if (op.action.case === 'stroke' && op.action.value.tool !== StrokeTool.ERASER) {
      const raw = op.action.value.color;
      if (isValidHex(raw)) {
        const hex = normalizeHex(raw);
        weights.set(hex, (weights.get(hex) ?? 0) + 1);
        lastSeen.set(hex, i);
      }
    }
  }
  return Array.from(weights.entries())
    .sort((a, b) => b[1] - a[1] || (lastSeen.get(b[0]) ?? 0) - (lastSeen.get(a[0]) ?? 0))
    .map(([hex]) => hex);
}

function generateId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `op_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}
