import { Capacitor } from '@capacitor/core';
import { create } from '@bufbuild/protobuf';
import { SavedArtworkSchema, type SavedArtwork } from '../gen/coloring/v1/artwork_pb';
import { translate } from './i18n';
import {
  getAndroidNativeStoragePlugin,
  type NativeStorageListEntry,
  type NativeStorageLocation,
  type NativeStorageReadResult,
  type NativeStorageWriteResult,
  type PickStorageFolderResult,
  type PopoverAnchor,
  type ResetStorageFolderResult,
} from './nativeBridge';
import {
  base64ToUint8Array,
  crc32,
  decodeEmbeddedArtworkText,
  decodeEmbeddedArtworkZtxt,
  estimateEmbeddedChunkBytesFromText,
  extractArtworkFromPng,
  hasLegacyArtworkChunk,
  inspectPngSizeBreakdown,
  uint8ArrayToBase64,
  upgradeLegacyPngBytes,
} from './pngArtwork';

export interface StoredPngArtwork {
  filename: string;
  artwork: SavedArtwork;
  byteSize: number;
  /** Pure PNG image bytes (excluding text/artwork metadata chunks) */
  imageByteSize?: number;
  /** Compressed embedded metadata chunk bytes (zTXt/tEXt) */
  metadataByteSize?: number;
  /** Pixel dimensions read from the PNG IHDR chunk */
  imageWidth?: number;
  imageHeight?: number;
  modifiedAtMs: number;
  previewUrl?: string;
  /** True when the PNG on disk still uses the legacy `tEXt` chunk instead of compact `zTXt`. */
  isLegacyChunk?: boolean;
}

interface NativeStorageReplyHandler {
  postMessage: (body: unknown) => Promise<unknown>;
}

interface WebKitStorageWindow extends Window {
  webkit?: {
    messageHandlers?: {
      colorMeStorage?: NativeStorageReplyHandler;
    };
  };
}

type NativeListEntry = NativeStorageListEntry;
type NativeWriteResult = NativeStorageWriteResult;
type NativeReadResult = NativeStorageReadResult;

interface OpfsFileWritable {
  write: (data: BufferSource | Blob | string) => Promise<void>;
  close: () => Promise<void>;
}

interface OpfsFileHandle {
  kind: 'file';
  name: string;
  getFile: () => Promise<File>;
  createWritable: () => Promise<OpfsFileWritable>;
}

interface OpfsDirectoryHandle {
  kind: 'directory';
  name: string;
  getDirectoryHandle: (name: string, options?: { create?: boolean }) => Promise<OpfsDirectoryHandle>;
  getFileHandle: (name: string, options?: { create?: boolean }) => Promise<OpfsFileHandle>;
  removeEntry: (name: string) => Promise<void>;
  values?: () => AsyncIterableIterator<OpfsFileHandle | OpfsDirectoryHandle>;
  entries?: () => AsyncIterableIterator<[string, OpfsFileHandle | OpfsDirectoryHandle]>;
}

interface IdbPngRecord {
  filename: string;
  artworkId: string;
  byteSize: number;
  modifiedAtMs: number;
  pngBytes: Uint8Array;
}

const PNG_DB_NAME = 'squirrel-coloring-pngs';
const PNG_DB_VERSION = 1;
const PNG_STORE_NAME = 'png-files';
const OPFS_DIR_NAME = 'artworks';
const PNG_FILENAME_INDEX_KEY = 'squirrel-coloring-png-filenames-v1';
const MAX_CACHED_PNG_FILENAMES = 256;

export interface UnreadablePngItem {
  source: 'opfs' | 'idb-png' | 'native';
  filename: string;
  byteSize: number;
  reason: string;
}

const knownFilenameByArtworkId = new Map<string, string>();
let knownFilenameIndexHydrated = false;
let lastPendingCloudDownloads = 0;
let lastNativeListFailed = false;
let lastUnreadablePngItems: UnreadablePngItem[] = [];
const objectUrlCache = new Map<string, { modifiedAtMs: number; byteSize: number; url: string }>();
const artworkPngLockChains = new Map<string, Promise<void>>();
const artworkDeleteEpochs = new Map<string, number>();

/**
 * Serializes all read-modify-write, write, and delete operations for a given artwork ID so
 * concurrent flushes, background migrations/backfills, and deletes can never interleave.
 */
export function withArtworkPngLock<T>(artworkId: string, task: () => Promise<T>): Promise<T> {
  const key = artworkId || '__default__';
  const prev = artworkPngLockChains.get(key) ?? Promise.resolve();
  const run = prev.catch(() => {}).then(task);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  artworkPngLockChains.set(key, tail);
  void tail.finally(() => {
    if (artworkPngLockChains.get(key) === tail) {
      artworkPngLockChains.delete(key);
    }
  });
  return run;
}

export function getArtworkDeleteEpoch(artworkId: string): number {
  return artworkDeleteEpochs.get(artworkId) ?? 0;
}

export function bumpArtworkDeleteEpoch(artworkId: string): number {
  const next = (artworkDeleteEpochs.get(artworkId) ?? 0) + 1;
  artworkDeleteEpochs.set(artworkId, next);
  return next;
}
const decodedPngCache = new Map<
  string,
  {
    modifiedAtMs: number;
    byteSize: number;
    artwork: SavedArtwork;
    isLegacyChunk: boolean;
    imageByteSize?: number;
    metadataByteSize?: number;
    imageWidth?: number;
    imageHeight?: number;
  }
>();
const attemptedLegacyMigrationFilenames = new Set<string>();
let legacyMigrationRunning = false;

let opfsDirPromise: Promise<OpfsDirectoryHandle | null> | null = null;

function hydrateKnownFilenameIndex(): void {
  if (knownFilenameIndexHydrated) return;
  knownFilenameIndexHydrated = true;
  if (typeof localStorage === 'undefined') return;
  try {
    const raw = localStorage.getItem(PNG_FILENAME_INDEX_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return;
    for (const [id, name] of Object.entries(parsed)) {
      if (id && typeof name === 'string' && name.endsWith('.png') && !knownFilenameByArtworkId.has(id)) {
        knownFilenameByArtworkId.set(id, name);
      }
    }
  } catch {
    // Ignore storage read errors
  }
}

function flushKnownFilenameIndex(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const entries = Array.from(knownFilenameByArtworkId.entries()).slice(-MAX_CACHED_PNG_FILENAMES);
    const obj: Record<string, string> = {};
    for (const [id, name] of entries) {
      obj[id] = name;
    }
    localStorage.setItem(PNG_FILENAME_INDEX_KEY, JSON.stringify(obj));
  } catch {
    // Ignore storage quota errors
  }
}

function rememberKnownPngFilename(artworkId: string, filename: string, persist = true): void {
  if (!artworkId || !filename) return;
  hydrateKnownFilenameIndex();
  const prev = knownFilenameByArtworkId.get(artworkId);
  if (prev === filename) return;
  knownFilenameByArtworkId.delete(artworkId);
  knownFilenameByArtworkId.set(artworkId, filename);
  if (persist) {
    flushKnownFilenameIndex();
  }
}

function forgetKnownPngFilename(artworkId: string): void {
  if (!artworkId) return;
  hydrateKnownFilenameIndex();
  if (!knownFilenameByArtworkId.delete(artworkId)) return;
  flushKnownFilenameIndex();
}

export function clearKnownPngFilenameIndex(): void {
  knownFilenameByArtworkId.clear();
  knownFilenameIndexHydrated = true;
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(PNG_FILENAME_INDEX_KEY);
  } catch {
    // Ignore storage removal errors
  }
}

export function getLastPendingCloudDownloads(): number {
  return lastPendingCloudDownloads;
}

export function didLastNativeListFail(): boolean {
  return lastNativeListFailed;
}

export function getLastUnreadablePngItems(): UnreadablePngItem[] {
  return [...lastUnreadablePngItems];
}

export async function deleteUnreadablePngItem(item: UnreadablePngItem): Promise<void> {
  revokeCachedObjectUrl(item.filename);

  if (item.source === 'native') {
    const native = getNativeStorageHandler();
    if (native) {
      await native.postMessage({ action: 'deletePng', filename: item.filename });
    } else {
      const androidPlugin = getAndroidNativeStoragePlugin();
      if (androidPlugin) {
        await androidPlugin.deletePng({ filename: item.filename });
      }
    }
  } else if (item.source === 'opfs') {
    await withOpfsDirRetry(async (opfsDir) => {
      await opfsDir.removeEntry(item.filename);
      return true;
    });
  } else if (item.source === 'idb-png' && typeof indexedDB !== 'undefined') {
    const db = await openPngFallbackDb();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(PNG_STORE_NAME, 'readwrite');
        tx.objectStore(PNG_STORE_NAME).delete(item.filename);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('Failed to delete PNG fallback record'));
      });
    } finally {
      db.close();
    }
  }

  lastUnreadablePngItems = lastUnreadablePngItems.filter(
    (entry) => !(entry.source === item.source && entry.filename === item.filename),
  );
}

/**
 * When two distinct PNG files in the same folder embed the same `artwork.id`
 * (for example an iCloud Drive offline conflict copy or a file duplicated in Files),
 * keep the primary file on the original ID and assign a deterministic copy ID to
 * the secondary file so both drawings stay visible and editable independently.
 */
export function disambiguateDuplicateArtworkIds(
  items: readonly StoredPngArtwork[],
): StoredPngArtwork[] {
  const byId = new Map<string, StoredPngArtwork[]>();
  for (const item of items) {
    const list = byId.get(item.artwork.id);
    if (list) list.push(item);
    else byId.set(item.artwork.id, [item]);
  }

  let hasDuplicates = false;
  for (const group of byId.values()) {
    if (group.length > 1) {
      hasDuplicates = true;
      break;
    }
  }
  if (!hasDuplicates) return [...items];

  const isCopyName = (name: string) => /-copy-[0-9a-f]{4,}\.png$/i.test(name);
  const usedIds = new Set<string>();
  const out: StoredPngArtwork[] = [];

  for (const group of byId.values()) {
    if (group.length === 1) {
      usedIds.add(group[0].artwork.id);
      out.push(group[0]);
      continue;
    }
    const sorted = [...group].sort((a, b) => {
      const aCopy = isCopyName(a.filename) ? 1 : 0;
      const bCopy = isCopyName(b.filename) ? 1 : 0;
      if (aCopy !== bCopy) return aCopy - bCopy;
      if (a.artwork.updatedAtMs !== b.artwork.updatedAtMs) {
        return a.artwork.updatedAtMs > b.artwork.updatedAtMs ? -1 : 1;
      }
      return a.filename.localeCompare(b.filename);
    });

    sorted.forEach((item, index) => {
      if (index === 0 && !usedIds.has(item.artwork.id)) {
        usedIds.add(item.artwork.id);
        out.push(item);
        return;
      }
      const hashHex = crc32(new TextEncoder().encode(item.filename))
        .toString(16)
        .padStart(8, '0');
      let nextId = `${item.artwork.id}-copy-${hashHex}`;
      let suffix = 2;
      while (usedIds.has(nextId)) {
        nextId = `${item.artwork.id}-copy-${hashHex}-${suffix}`;
        suffix += 1;
      }
      usedIds.add(nextId);
      const baseTitle = item.artwork.sheetTitle || 'Drawing';
      const nextTitle = /\(Copy\)$/i.test(baseTitle) ? baseTitle : `${baseTitle} (Copy)`;
      const disambiguatedArtwork = create(SavedArtworkSchema, {
        ...item.artwork,
        id: nextId,
        sheetTitle: nextTitle,
      });
      out.push({
        ...item,
        artwork: disambiguatedArtwork,
      });
    });
  }

  return out;
}

export function normalizeNativeStorageLocation(raw: unknown): NativeStorageLocation {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const isCustom = Boolean(obj.isCustom);
  const label =
    typeof obj.label === 'string' && obj.label.trim().length > 0
      ? obj.label.trim()
      : isCustom
        ? translate('gallery.storageCustomFolder')
        : translate('gallery.storageOnDevice');
  const available = typeof obj.available === 'boolean' ? obj.available : true;
  const pendingDownloads =
    typeof obj.pendingDownloads === 'number' && Number.isFinite(obj.pendingDownloads) && obj.pendingDownloads > 0
      ? Math.floor(obj.pendingDownloads)
      : 0;
  return {
    isCustom,
    label,
    available,
    ...(pendingDownloads > 0 ? { pendingDownloads } : {}),
  };
}

export async function getNativeStorageLocation(): Promise<NativeStorageLocation | null> {
  const native = getNativeStorageHandler();
  if (native) {
    const reply = (await native.postMessage({ action: 'getStorageLocation' })) as {
      location?: unknown;
    };
    return normalizeNativeStorageLocation(reply?.location);
  }

  const androidPlugin = getAndroidNativeStoragePlugin();
  if (androidPlugin) {
    const reply = await androidPlugin.getStorageLocation();
    return normalizeNativeStorageLocation(reply?.location);
  }

  return null;
}

export async function pickNativeStorageFolder(anchor?: PopoverAnchor): Promise<PickStorageFolderResult | null> {
  const native = getNativeStorageHandler();
  if (native) {
    const reply = (await native.postMessage({
      action: 'pickStorageFolder',
      anchorX: anchor?.x,
      anchorY: anchor?.y,
    })) as {
      cancelled?: boolean;
      location?: unknown;
      previousLabel?: string;
      previousCount?: number;
    };
    if (reply?.cancelled) {
      return { cancelled: true };
    }
    clearKnownPngFilenameIndex();
    return {
      cancelled: false,
      location: normalizeNativeStorageLocation(reply?.location),
      previousLabel: typeof reply?.previousLabel === 'string' ? reply.previousLabel : undefined,
      previousCount: typeof reply?.previousCount === 'number' ? reply.previousCount : 0,
    };
  }

  const androidPlugin = getAndroidNativeStoragePlugin();
  if (androidPlugin) {
    const reply = await androidPlugin.pickStorageFolder();
    if (reply?.cancelled) {
      return { cancelled: true };
    }
    clearKnownPngFilenameIndex();
    return {
      cancelled: false,
      location: normalizeNativeStorageLocation(reply?.location),
      previousLabel: typeof reply?.previousLabel === 'string' ? reply.previousLabel : undefined,
      previousCount: typeof reply?.previousCount === 'number' ? reply.previousCount : 0,
    };
  }

  return null;
}

export async function resetNativeStorageFolder(): Promise<ResetStorageFolderResult | null> {
  const native = getNativeStorageHandler();
  if (native) {
    const reply = (await native.postMessage({ action: 'resetStorageFolder' })) as {
      location?: unknown;
      previousLabel?: string;
      previousCount?: number;
    };
    clearKnownPngFilenameIndex();
    return {
      location: normalizeNativeStorageLocation(reply?.location),
      previousLabel: typeof reply?.previousLabel === 'string' ? reply.previousLabel : undefined,
      previousCount: typeof reply?.previousCount === 'number' ? reply.previousCount : 0,
    };
  }

  const androidPlugin = getAndroidNativeStoragePlugin();
  if (androidPlugin) {
    const reply = await androidPlugin.resetStorageFolder();
    clearKnownPngFilenameIndex();
    return {
      location: normalizeNativeStorageLocation(reply?.location),
      previousLabel: typeof reply?.previousLabel === 'string' ? reply.previousLabel : undefined,
      previousCount: typeof reply?.previousCount === 'number' ? reply.previousCount : 0,
    };
  }

  return null;
}

export async function copyPreviousStorageFolderPngs(): Promise<number> {
  const native = getNativeStorageHandler();
  if (native) {
    const reply = (await native.postMessage({ action: 'copyPreviousFolderPngs' })) as {
      copied?: number;
    };
    return typeof reply?.copied === 'number' && Number.isFinite(reply.copied) ? Math.max(0, Math.floor(reply.copied)) : 0;
  }

  const androidPlugin = getAndroidNativeStoragePlugin();
  if (androidPlugin) {
    const reply = await androidPlugin.copyPreviousFolderPngs();
    return typeof reply?.copied === 'number' && Number.isFinite(reply.copied) ? Math.max(0, Math.floor(reply.copied)) : 0;
  }

  return 0;
}

function getNativeStorageHandler(): NativeStorageReplyHandler | null {
  if (typeof window === 'undefined') return null;
  const handler = (window as WebKitStorageWindow).webkit?.messageHandlers?.colorMeStorage;
  return handler && typeof handler.postMessage === 'function' ? handler : null;
}

export function isNativePngStorageAvailable(): boolean {
  return getNativeStorageHandler() !== null || getAndroidNativeStoragePlugin() !== null;
}

export function buildCanonicalPngFilename(artwork: SavedArtwork): string {
  const rawTitle = artwork.sheetTitle || artwork.sheetId || 'drawing';
  const slug =
    rawTitle
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 42) || 'drawing';

  const idChars = (artwork.id || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const shortId = (idChars.slice(-8) || 'art').padStart(4, '0');
  return `${slug}-${shortId}.png`;
}

export function getKnownPngFilename(artworkId: string): string | undefined {
  hydrateKnownFilenameIndex();
  return knownFilenameByArtworkId.get(artworkId);
}

function resolveNativePreviewUrl(entry: {
  filePath?: string;
  previewUrl?: string;
  modifiedAtMs: number;
}): string | undefined {
  if (entry.previewUrl) {
    return entry.previewUrl;
  }
  if (entry.filePath) {
    try {
      const converted = Capacitor.convertFileSrc(entry.filePath);
      const sep = converted.includes('?') ? '&' : '?';
      return `${converted}${sep}v=${entry.modifiedAtMs}`;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function getOrCreateObjectUrl(
  filename: string,
  modifiedAtMs: number,
  byteSize: number,
  blobOrBytes: Blob | Uint8Array,
): string | undefined {
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return undefined;
  }
  const existing = objectUrlCache.get(filename);
  if (existing && existing.modifiedAtMs === modifiedAtMs && existing.byteSize === byteSize) {
    return existing.url;
  }
  if (existing) {
    URL.revokeObjectURL(existing.url);
  }
  let blob: Blob;
  if (blobOrBytes instanceof Blob) {
    blob = blobOrBytes;
  } else {
    const copy = new Uint8Array(blobOrBytes.byteLength);
    copy.set(blobOrBytes);
    blob = new Blob([copy], { type: 'image/png' });
  }
  const url = URL.createObjectURL(blob);
  objectUrlCache.set(filename, { modifiedAtMs, byteSize, url });
  return url;
}

function revokeCachedObjectUrl(filename: string): void {
  const existing = objectUrlCache.get(filename);
  if (existing && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    URL.revokeObjectURL(existing.url);
  }
  objectUrlCache.delete(filename);
  decodedPngCache.delete(filename);
}

/**
 * Extracts only the `squirrel-coloring-v1` `zTXt` or legacy `tEXt` chunk (plus `IHDR` dimensions
 * and metadata chunk sizes) from a browser `File` by skipping `IDAT` pixel payloads via
 * `File.slice()`, avoiding reading full raster image bytes on cold loads.
 */
async function extractArtworkFromPngFile(file: File): Promise<{
  artwork: SavedArtwork;
  isLegacyChunk: boolean;
  imageByteSize?: number;
  metadataByteSize?: number;
  imageWidth?: number;
  imageHeight?: number;
} | null> {
  if (file.size <= 131_072) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const artwork = await extractArtworkFromPng(bytes);
    if (!artwork) return null;
    const breakdown = inspectPngSizeBreakdown(bytes);
    return {
      artwork,
      isLegacyChunk: hasLegacyArtworkChunk(bytes),
      imageByteSize: breakdown?.imageByteSize,
      metadataByteSize: breakdown?.metadataByteSize,
      imageWidth: breakdown?.width,
      imageHeight: breakdown?.height,
    };
  }
  const sigBytes = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  if (
    sigBytes.length < 8 ||
    sigBytes[0] !== 0x89 ||
    sigBytes[1] !== 0x50 ||
    sigBytes[2] !== 0x4e ||
    sigBytes[3] !== 0x47
  ) {
    return null;
  }

  let offset = 8;
  let imageWidth: number | undefined;
  let imageHeight: number | undefined;
  let metadataByteSize = 0;
  let decoded: { artwork: SavedArtwork; isLegacyChunk: boolean } | null = null;

  while (offset + 12 <= file.size) {
    const headerBuf = await file.slice(offset, offset + 8).arrayBuffer();
    if (headerBuf.byteLength < 8) break;
    const view = new DataView(headerBuf);
    const length = view.getUint32(0, false);
    const headerBytes = new Uint8Array(headerBuf);
    const type = String.fromCharCode(
      headerBytes[4],
      headerBytes[5],
      headerBytes[6],
      headerBytes[7],
    );

    if (type === 'IHDR' && length >= 8 && offset + 16 <= file.size) {
      const ihdrBuf = await file.slice(offset + 8, offset + 16).arrayBuffer();
      if (ihdrBuf.byteLength >= 8) {
        const ihdrView = new DataView(ihdrBuf);
        imageWidth = ihdrView.getUint32(0, false);
        imageHeight = ihdrView.getUint32(4, false);
      }
    } else if (type === 'tEXt' || type === 'zTXt' || type === 'iTXt') {
      metadataByteSize += 12 + length;
      if (
        !decoded &&
        (type === 'zTXt' || type === 'tEXt') &&
        length > 0 &&
        offset + 12 + length <= file.size
      ) {
        const payload = new Uint8Array(
          await file.slice(offset + 8, offset + 8 + length).arrayBuffer(),
        );
        const nullIdx = payload.indexOf(0);
        if (nullIdx > 0) {
          const keyword = String.fromCharCode(...payload.subarray(0, nullIdx));
          if (keyword === 'squirrel-coloring-v1') {
            if (type === 'zTXt') {
              if (nullIdx + 1 < payload.length && payload[nullIdx + 1] === 0) {
                const artwork = await decodeEmbeddedArtworkZtxt(payload.subarray(nullIdx + 2));
                if (artwork) decoded = { artwork, isLegacyChunk: false };
              }
            } else {
              const textBytes = payload.subarray(nullIdx + 1);
              const chunkSize = 0x8000;
              const parts: string[] = [];
              for (let i = 0; i < textBytes.length; i += chunkSize) {
                parts.push(
                  String.fromCharCode(
                    ...textBytes.subarray(i, Math.min(i + chunkSize, textBytes.length)),
                  ),
                );
              }
              const artwork = await decodeEmbeddedArtworkText(parts.join(''));
              if (artwork) decoded = { artwork, isLegacyChunk: true };
            }
          }
        }
      }
    }

    if (type === 'IEND') break;
    offset += 12 + length;
  }

  if (!decoded) return null;
  return {
    ...decoded,
    imageByteSize: Math.max(0, file.size - metadataByteSize),
    metadataByteSize,
    imageWidth,
    imageHeight,
  };
}

function isOpfsFeatureSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    Boolean(navigator.storage) &&
    typeof navigator.storage.getDirectory === 'function' &&
    typeof FileSystemFileHandle !== 'undefined' &&
    typeof FileSystemFileHandle.prototype.createWritable === 'function'
  );
}

function isOpfsNotFoundError(err: unknown): boolean {
  return err instanceof Error && err.name === 'NotFoundError';
}

function resetOpfsArtworksDirCache(): void {
  opfsDirPromise = null;
}

async function getOpfsArtworksDir(): Promise<OpfsDirectoryHandle | null> {
  if (!isOpfsFeatureSupported()) {
    return null;
  }
  if (opfsDirPromise) return opfsDirPromise;
  let pending: Promise<OpfsDirectoryHandle | null> | null = null;
  pending = (async () => {
    try {
      const root = (await navigator.storage.getDirectory()) as unknown as OpfsDirectoryHandle;
      if (typeof root.getDirectoryHandle !== 'function') {
        if (opfsDirPromise === pending) opfsDirPromise = null;
        return null;
      }
      const dir = await root.getDirectoryHandle(OPFS_DIR_NAME, { create: true });
      if (typeof dir.values !== 'function' && typeof dir.entries !== 'function') {
        if (opfsDirPromise === pending) opfsDirPromise = null;
        return null;
      }
      return dir;
    } catch {
      // Do not permanently cache transient OPFS failures across sleep/wake
      if (opfsDirPromise === pending) opfsDirPromise = null;
      return null;
    }
  })();
  opfsDirPromise = pending;
  return pending;
}

async function withOpfsDirRetry<T>(
  operation: (dir: OpfsDirectoryHandle) => Promise<T>,
): Promise<{ ok: true; value: T } | { ok: false }> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const dir = await getOpfsArtworksDir();
    if (!dir) return { ok: false };
    try {
      return { ok: true, value: await operation(dir) };
    } catch (err) {
      if (isOpfsNotFoundError(err)) {
        throw err;
      }
      // Handle may have gone stale across sleep/storage pressure; re-acquire once
      resetOpfsArtworksDirCache();
      if (attempt === 1) throw err;
    }
  }
  return { ok: false };
}

function openPngFallbackDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(PNG_DB_NAME, PNG_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(PNG_STORE_NAME)) {
        const store = db.createObjectStore(PNG_STORE_NAME, { keyPath: 'filename' });
        store.createIndex('artworkId', 'artworkId', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open PNG IndexedDB store'));
  });
}

function pruneObjectUrlCache(activeFilenames: ReadonlySet<string>): void {
  for (const cachedName of Array.from(objectUrlCache.keys())) {
    if (!activeFilenames.has(cachedName)) {
      revokeCachedObjectUrl(cachedName);
    }
  }
}

export function resetPngStoreCachesForTests(): void {
  for (const cachedName of Array.from(objectUrlCache.keys())) {
    revokeCachedObjectUrl(cachedName);
  }
  decodedPngCache.clear();
  knownFilenameByArtworkId.clear();
  knownFilenameIndexHydrated = false;
  opfsDirPromise = null;
  lastUnreadablePngItems = [];
}

async function listOpfsPngFiles(
  dir: OpfsDirectoryHandle,
  unreadable: UnreadablePngItem[],
): Promise<StoredPngArtwork[]> {
  const fileHandles: OpfsFileHandle[] = [];
  const iter =
    typeof dir.values === 'function'
      ? dir.values()
      : (async function* () {
          if (typeof dir.entries === 'function') {
            for await (const [, handle] of dir.entries()) {
              yield handle;
            }
          }
        })();

  for await (const handle of iter) {
    if (handle.kind === 'file' && handle.name.toLowerCase().endsWith('.png')) {
      fileHandles.push(handle);
    }
  }

  const decodedList = await Promise.all(
    fileHandles.map(async (handle): Promise<StoredPngArtwork | null> => {
      try {
        const file = await handle.getFile();
        const byteSize = file.size;
        const modifiedAtMs = file.lastModified || 0;
        const cached = decodedPngCache.get(handle.name);
        let artwork: SavedArtwork | null = null;
        let isLegacyChunk = false;
        let imageByteSize: number | undefined;
        let metadataByteSize: number | undefined;
        let imageWidth: number | undefined;
        let imageHeight: number | undefined;
        if (cached && cached.modifiedAtMs === modifiedAtMs && cached.byteSize === byteSize) {
          artwork = cached.artwork;
          isLegacyChunk = cached.isLegacyChunk;
          imageByteSize = cached.imageByteSize;
          metadataByteSize = cached.metadataByteSize;
          imageWidth = cached.imageWidth;
          imageHeight = cached.imageHeight;
        } else {
          const extracted = await extractArtworkFromPngFile(file);
          if (extracted) {
            artwork = extracted.artwork;
            isLegacyChunk = extracted.isLegacyChunk;
            imageByteSize = extracted.imageByteSize;
            metadataByteSize = extracted.metadataByteSize;
            imageWidth = extracted.imageWidth;
            imageHeight = extracted.imageHeight;
            decodedPngCache.set(handle.name, {
              modifiedAtMs,
              byteSize,
              artwork,
              isLegacyChunk,
              imageByteSize,
              metadataByteSize,
              imageWidth,
              imageHeight,
            });
          }
        }
        if (!artwork) {
          unreadable.push({
            source: 'opfs',
            filename: handle.name,
            byteSize,
            reason: 'Missing or unreadable embedded drawing data',
          });
          return null;
        }
        rememberKnownPngFilename(artwork.id, handle.name, false);
        const effectiveModMs = modifiedAtMs || Number(artwork.updatedAtMs) || Date.now();
        return {
          filename: handle.name,
          artwork,
          byteSize,
          imageByteSize,
          metadataByteSize,
          imageWidth,
          imageHeight,
          modifiedAtMs: effectiveModMs,
          previewUrl: getOrCreateObjectUrl(handle.name, effectiveModMs, byteSize, file),
          isLegacyChunk,
        };
      } catch (err) {
        unreadable.push({
          source: 'opfs',
          filename: handle.name,
          byteSize: 0,
          reason: err instanceof Error ? err.message : 'Failed to decode PNG file',
        });
        return null;
      }
    }),
  );

  return decodedList.filter((item): item is StoredPngArtwork => item !== null);
}

async function listIdbPngFiles(
  excludeFilenames?: ReadonlySet<string>,
  unreadable?: UnreadablePngItem[],
): Promise<StoredPngArtwork[]> {
  if (typeof indexedDB === 'undefined') return [];
  const db = await openPngFallbackDb();
  const records = await new Promise<IdbPngRecord[]>((resolve, reject) => {
    const tx = db.transaction(PNG_STORE_NAME, 'readonly');
    const req = tx.objectStore(PNG_STORE_NAME).getAll();
    req.onsuccess = () => resolve((req.result as IdbPngRecord[]) ?? []);
    req.onerror = () => reject(req.error ?? new Error('Failed to list PNG fallback store'));
  });
  db.close();

  const filteredRecords = excludeFilenames
    ? records.filter((rec) => !excludeFilenames.has(rec.filename))
    : records;

  const decodedList = await Promise.all(
    filteredRecords.map(async (rec): Promise<StoredPngArtwork | null> => {
      try {
        const bytes =
          rec.pngBytes instanceof Uint8Array ? rec.pngBytes : new Uint8Array(rec.pngBytes);
        const cached = decodedPngCache.get(rec.filename);
        let artwork: SavedArtwork | null;
        let isLegacyChunk = false;
        let imageByteSize: number | undefined;
        let metadataByteSize: number | undefined;
        let imageWidth: number | undefined;
        let imageHeight: number | undefined;
        if (
          cached &&
          cached.modifiedAtMs === rec.modifiedAtMs &&
          cached.byteSize === bytes.byteLength
        ) {
          artwork = cached.artwork;
          isLegacyChunk = cached.isLegacyChunk;
          imageByteSize = cached.imageByteSize;
          metadataByteSize = cached.metadataByteSize;
          imageWidth = cached.imageWidth;
          imageHeight = cached.imageHeight;
        } else {
          artwork = await extractArtworkFromPng(bytes);
          isLegacyChunk = artwork ? hasLegacyArtworkChunk(bytes) : false;
          const breakdown = artwork ? inspectPngSizeBreakdown(bytes) : null;
          imageByteSize = breakdown?.imageByteSize;
          metadataByteSize = breakdown?.metadataByteSize;
          imageWidth = breakdown?.width;
          imageHeight = breakdown?.height;
          if (artwork) {
            decodedPngCache.set(rec.filename, {
              modifiedAtMs: rec.modifiedAtMs,
              byteSize: bytes.byteLength,
              artwork,
              isLegacyChunk,
              imageByteSize,
              metadataByteSize,
              imageWidth,
              imageHeight,
            });
          }
        }
        if (!artwork) {
          unreadable?.push({
            source: 'idb-png',
            filename: rec.filename,
            byteSize: bytes.byteLength,
            reason: 'Missing or unreadable embedded drawing data',
          });
          return null;
        }
        rememberKnownPngFilename(artwork.id, rec.filename, false);
        return {
          filename: rec.filename,
          artwork,
          byteSize: bytes.byteLength,
          imageByteSize,
          metadataByteSize,
          imageWidth,
          imageHeight,
          modifiedAtMs: rec.modifiedAtMs,
          previewUrl: getOrCreateObjectUrl(rec.filename, rec.modifiedAtMs, bytes.byteLength, bytes),
          isLegacyChunk,
        };
      } catch (err) {
        unreadable?.push({
          source: 'idb-png',
          filename: rec.filename,
          byteSize: rec.byteSize || 0,
          reason: err instanceof Error ? err.message : 'Failed to decode PNG record',
        });
        return null;
      }
    }),
  );

  return decodedList.filter((item): item is StoredPngArtwork => item !== null);
}

/**
 * Lists all self-contained PNG artworks in app-specific storage
 * (iOS/iPadOS Documents, macOS Documents, Android Pictures/ColorMeSomething, Web OPFS, or IDB fallback).
 */
export async function listStoredPngArtworks(): Promise<StoredPngArtwork[]> {
  const native = getNativeStorageHandler();
  const androidPlugin = !native ? getAndroidNativeStoragePlugin() : null;
  if (native || androidPlugin) {
    let reply: { entries?: NativeListEntry[]; pendingDownloads?: number };
    try {
      reply = native
        ? ((await native.postMessage({ action: 'listPngs' })) as {
            entries?: NativeListEntry[];
            pendingDownloads?: number;
          })
        : await androidPlugin!.listPngs();
      lastNativeListFailed = false;
    } catch (err) {
      lastNativeListFailed = true;
      throw err;
    }
    lastPendingCloudDownloads =
      typeof reply?.pendingDownloads === 'number' && Number.isFinite(reply.pendingDownloads) && reply.pendingDownloads > 0
        ? Math.floor(reply.pendingDownloads)
        : 0;
    const rawEntries = Array.isArray(reply?.entries) ? reply.entries : [];
    const decoded: StoredPngArtwork[] = [];
    const unreadable: UnreadablePngItem[] = [];
    for (const entry of rawEntries) {
      if (!entry.embeddedText) continue;
      try {
        const artwork = await decodeEmbeddedArtworkText(entry.embeddedText);
        if (!artwork) {
          unreadable.push({
            source: 'native',
            filename: entry.filename,
            byteSize: entry.byteSize,
            reason: 'Corrupt or unrecognized embedded drawing data',
          });
          continue;
        }
        const metadataByteSize = estimateEmbeddedChunkBytesFromText(entry.embeddedText);
        const imageByteSize = Math.max(0, entry.byteSize - metadataByteSize);
        decoded.push({
          filename: entry.filename,
          artwork,
          byteSize: entry.byteSize,
          imageByteSize,
          metadataByteSize,
          modifiedAtMs: entry.modifiedAtMs,
          previewUrl: resolveNativePreviewUrl(entry),
          isLegacyChunk: !entry.embeddedText.startsWith('ztxtb64:'),
        });
      } catch (err) {
        unreadable.push({
          source: 'native',
          filename: entry.filename,
          byteSize: entry.byteSize,
          reason: err instanceof Error ? err.message : 'Failed to decode PNG metadata',
        });
      }
    }
    lastUnreadablePngItems = unreadable;
    const results = disambiguateDuplicateArtworkIds(decoded);
    for (const item of results) {
      rememberKnownPngFilename(item.artwork.id, item.filename, false);
    }
    flushKnownFilenameIndex();
    return results;
  }

  // Collect entries from all active web storage tiers before pruning objectUrlCache once
  // so no tier reader can ever revoke live blob: URLs belonging to another tier.
  const unreadable: UnreadablePngItem[] = [];
  const opfsList = await withOpfsDirRetry((dir) => listOpfsPngFiles(dir, unreadable));
  let merged: StoredPngArtwork[];
  if (opfsList.ok) {
    const opfsFilenames = new Set(opfsList.value.map((item) => item.filename));
    const idbFallback = await listIdbPngFiles(opfsFilenames, unreadable).catch(
      () => [] as StoredPngArtwork[],
    );
    merged = idbFallback.length === 0 ? opfsList.value : [...opfsList.value, ...idbFallback];
  } else {
    merged = await listIdbPngFiles(undefined, unreadable);
  }
  lastUnreadablePngItems = unreadable;

  const activeFilenames = new Set(merged.map((item) => item.filename));
  pruneObjectUrlCache(activeFilenames);
  flushKnownFilenameIndex();
  return merged;
}

/**
 * Writes a self-contained PNG (with embedded `squirrel-coloring-v1` stroke history)
 * into app-specific storage, keeping existing user-chosen filenames when present.
 */
export async function writeStoredPngArtwork(
  artwork: SavedArtwork,
  pngBytes: Uint8Array,
  options?: { targetFilename?: string; artworkIdOverride?: string },
): Promise<StoredPngArtwork> {
  const targetId = options?.artworkIdOverride || artwork.id;
  const existingFilename = options?.targetFilename ?? getKnownPngFilename(targetId);
  const filename = existingFilename ?? buildCanonicalPngFilename(artwork);
  const breakdown = inspectPngSizeBreakdown(pngBytes);

  const native = getNativeStorageHandler();
  const androidPlugin = !native ? getAndroidNativeStoragePlugin() : null;
  if (native || androidPlugin) {
    const base64 = uint8ArrayToBase64(pngBytes);
    const replaceFilename =
      existingFilename && existingFilename !== filename ? existingFilename : undefined;
    const reply = native
      ? ((await native.postMessage({
          action: 'writePng',
          filename,
          base64,
          ...(replaceFilename ? { replaceFilename } : {}),
        })) as NativeWriteResult)
      : await androidPlugin!.writePng({
          filename,
          base64,
          ...(replaceFilename ? { replaceFilename } : {}),
        });
    const savedName = reply?.filename || filename;
    const modifiedAtMs = reply?.modifiedAtMs ?? Date.now();
    rememberKnownPngFilename(targetId, savedName);
    return {
      filename: savedName,
      artwork,
      byteSize: reply?.byteSize ?? pngBytes.byteLength,
      imageByteSize: breakdown?.imageByteSize,
      metadataByteSize: breakdown?.metadataByteSize,
      imageWidth: breakdown?.width,
      imageHeight: breakdown?.height,
      modifiedAtMs,
      previewUrl: resolveNativePreviewUrl({
        filePath: reply?.filePath,
        previewUrl: reply?.previewUrl,
        modifiedAtMs,
      }),
    };
  }

  try {
    const opfsWritten = await withOpfsDirRetry(async (opfsDir) => {
      const fileHandle = await opfsDir.getFileHandle(filename, { create: true });
      const writable = await fileHandle.createWritable();
      const copy = new Uint8Array(pngBytes.byteLength);
      copy.set(pngBytes);
      await writable.write(copy);
      await writable.close();
      const savedFile = await fileHandle.getFile();
      const actualModifiedAtMs = savedFile.lastModified || Date.now();
      if (existingFilename && existingFilename !== filename) {
        await opfsDir.removeEntry(existingFilename).catch(() => {});
        revokeCachedObjectUrl(existingFilename);
      }
      return { bytes: copy, modifiedAtMs: actualModifiedAtMs };
    });
    if (opfsWritten.ok) {
      const { bytes, modifiedAtMs } = opfsWritten.value;
      rememberKnownPngFilename(targetId, filename);
      decodedPngCache.set(filename, {
        modifiedAtMs,
        byteSize: bytes.byteLength,
        artwork,
        isLegacyChunk: hasLegacyArtworkChunk(bytes),
        imageByteSize: breakdown?.imageByteSize,
        metadataByteSize: breakdown?.metadataByteSize,
        imageWidth: breakdown?.width,
        imageHeight: breakdown?.height,
      });
      return {
        filename,
        artwork,
        byteSize: bytes.byteLength,
        imageByteSize: breakdown?.imageByteSize,
        metadataByteSize: breakdown?.metadataByteSize,
        imageWidth: breakdown?.width,
        imageHeight: breakdown?.height,
        modifiedAtMs,
        previewUrl: getOrCreateObjectUrl(filename, modifiedAtMs, bytes.byteLength, bytes),
      };
    }
  } catch {
    // Fall through to IndexedDB fallback store on transient OPFS write errors
  }

  const db = await openPngFallbackDb();
  const modifiedAtMs = Date.now();
  const copy = new Uint8Array(pngBytes.byteLength);
  copy.set(pngBytes);
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(PNG_STORE_NAME, 'readwrite');
    const store = tx.objectStore(PNG_STORE_NAME);
    store.put({
      filename,
      artworkId: targetId,
      byteSize: copy.byteLength,
      modifiedAtMs,
      pngBytes: copy,
    } satisfies IdbPngRecord);
    if (existingFilename && existingFilename !== filename) {
      store.delete(existingFilename);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Failed to write PNG fallback store'));
  });
  db.close();
  if (existingFilename && existingFilename !== filename) {
    revokeCachedObjectUrl(existingFilename);
  }
  rememberKnownPngFilename(targetId, filename);
  decodedPngCache.set(filename, {
    modifiedAtMs,
    byteSize: copy.byteLength,
    artwork,
    isLegacyChunk: hasLegacyArtworkChunk(copy),
    imageByteSize: breakdown?.imageByteSize,
    metadataByteSize: breakdown?.metadataByteSize,
    imageWidth: breakdown?.width,
    imageHeight: breakdown?.height,
  });
  return {
    filename,
    artwork,
    byteSize: copy.byteLength,
    imageByteSize: breakdown?.imageByteSize,
    metadataByteSize: breakdown?.metadataByteSize,
    imageWidth: breakdown?.width,
    imageHeight: breakdown?.height,
    modifiedAtMs,
    previewUrl: getOrCreateObjectUrl(filename, modifiedAtMs, copy.byteLength, copy),
  };
}

export async function readStoredPngByFilename(filename: string): Promise<Uint8Array | null> {
  const native = getNativeStorageHandler();
  const androidPlugin = !native ? getAndroidNativeStoragePlugin() : null;
  if (native || androidPlugin) {
    try {
      const reply = native
        ? ((await native.postMessage({
            action: 'readPng',
            filename,
          })) as NativeReadResult)
        : await androidPlugin!.readPng({ filename });
      if (!reply?.base64) return null;
      return base64ToUint8Array(reply.base64);
    } catch {
      return null;
    }
  }

  try {
    const opfsBytes = await withOpfsDirRetry(async (opfsDir) => {
      const handle = await opfsDir.getFileHandle(filename);
      const file = await handle.getFile();
      return new Uint8Array(await file.arrayBuffer());
    });
    if (opfsBytes.ok) {
      return opfsBytes.value;
    }
  } catch {
    // Fall through to IndexedDB fallback store if missing in OPFS
  }

  if (typeof indexedDB === 'undefined') return null;
  const db = await openPngFallbackDb();
  const record = await new Promise<IdbPngRecord | undefined>((resolve, reject) => {
    const tx = db.transaction(PNG_STORE_NAME, 'readonly');
    const req = tx.objectStore(PNG_STORE_NAME).get(filename);
    req.onsuccess = () => resolve(req.result as IdbPngRecord | undefined);
    req.onerror = () => reject(req.error ?? new Error('Failed to read PNG fallback store'));
  });
  db.close();
  if (!record?.pngBytes) return null;
  return record.pngBytes instanceof Uint8Array
    ? record.pngBytes
    : new Uint8Array(record.pngBytes);
}

export async function readStoredPngById(
  artworkId: string,
): Promise<{ filename: string; bytes: Uint8Array } | null> {
  let filename = getKnownPngFilename(artworkId);
  if (!filename) {
    const all = await listStoredPngArtworks();
    const match = all.find((item) => item.artwork.id === artworkId);
    filename = match?.filename;
  }
  if (!filename) return null;
  const bytes = await readStoredPngByFilename(filename);
  if (!bytes) return null;
  return { filename, bytes };
}

/**
 * O(1) startup lookup for a single stored PNG's embedded `SavedArtwork` without scanning
 * or decoding every other drawing in My Book. Returns `null` on cache miss so callers
 * can fall back to the full directory scan.
 */
export async function readStoredPngArtworkByIdFast(
  artworkId: string,
): Promise<SavedArtwork | null> {
  if (!artworkId) return null;

  const native = getNativeStorageHandler();
  const androidPlugin = !native ? getAndroidNativeStoragePlugin() : null;
  if (native || androidPlugin) {
    const filename = getKnownPngFilename(artworkId);
    if (!filename) return null;
    const bytes = await readStoredPngByFilename(filename);
    if (!bytes) return null;
    const artwork = await extractArtworkFromPng(bytes);
    if (!artwork || artwork.id !== artworkId) return null;
    rememberKnownPngFilename(artwork.id, filename);
    return artwork;
  }

  if (isOpfsFeatureSupported()) {
    const filename = getKnownPngFilename(artworkId);
    if (filename) {
      try {
        const opfsArtwork = await withOpfsDirRetry(async (opfsDir) => {
          const handle = await opfsDir.getFileHandle(filename);
          const file = await handle.getFile();
          const byteSize = file.size;
          const modifiedAtMs = file.lastModified || 0;
          const cached = decodedPngCache.get(filename);
          if (
            cached &&
            cached.modifiedAtMs === modifiedAtMs &&
            cached.byteSize === byteSize &&
            cached.artwork.id === artworkId
          ) {
            return cached.artwork;
          }
          const extracted = await extractArtworkFromPngFile(file);
          if (!extracted || extracted.artwork.id !== artworkId) return null;
          decodedPngCache.set(filename, {
            modifiedAtMs,
            byteSize,
            artwork: extracted.artwork,
            isLegacyChunk: extracted.isLegacyChunk,
            imageByteSize: extracted.imageByteSize,
            metadataByteSize: extracted.metadataByteSize,
            imageWidth: extracted.imageWidth,
            imageHeight: extracted.imageHeight,
          });
          rememberKnownPngFilename(extracted.artwork.id, filename);
          return extracted.artwork;
        });
        if (opfsArtwork.ok && opfsArtwork.value) {
          return opfsArtwork.value;
        }
      } catch {
        // Fall through to IndexedDB fallback store if missing in OPFS
      }
    }
  }

  if (typeof indexedDB === 'undefined') return null;
  try {
    const db = await openPngFallbackDb();
    const records = await new Promise<IdbPngRecord[]>((resolve, reject) => {
      const tx = db.transaction(PNG_STORE_NAME, 'readonly');
      const store = tx.objectStore(PNG_STORE_NAME);
      const req = store.index('artworkId').getAll(artworkId);
      req.onsuccess = () => resolve((req.result as IdbPngRecord[]) ?? []);
      req.onerror = () => reject(req.error ?? new Error('Failed to query PNG fallback store'));
    });
    db.close();
    if (records.length === 0) return null;
    records.sort((a, b) => b.modifiedAtMs - a.modifiedAtMs);
    for (const rec of records) {
      const bytes =
        rec.pngBytes instanceof Uint8Array ? rec.pngBytes : new Uint8Array(rec.pngBytes);
      const cached = decodedPngCache.get(rec.filename);
      if (
        cached &&
        cached.modifiedAtMs === rec.modifiedAtMs &&
        cached.byteSize === bytes.byteLength &&
        cached.artwork.id === artworkId
      ) {
        rememberKnownPngFilename(cached.artwork.id, rec.filename);
        return cached.artwork;
      }
      const artwork = await extractArtworkFromPng(bytes);
      if (!artwork || artwork.id !== artworkId) continue;
      const breakdown = inspectPngSizeBreakdown(bytes);
      decodedPngCache.set(rec.filename, {
        modifiedAtMs: rec.modifiedAtMs,
        byteSize: bytes.byteLength,
        artwork,
        isLegacyChunk: hasLegacyArtworkChunk(bytes),
        imageByteSize: breakdown?.imageByteSize,
        metadataByteSize: breakdown?.metadataByteSize,
        imageWidth: breakdown?.width,
        imageHeight: breakdown?.height,
      });
      rememberKnownPngFilename(artwork.id, rec.filename);
      return artwork;
    }
    return null;
  } catch {
    return null;
  }
}

export async function deleteStoredPngById(artworkId: string): Promise<void> {
  let filename = getKnownPngFilename(artworkId);
  if (!filename) {
    const all = await listStoredPngArtworks();
    const match = all.find((item) => item.artwork.id === artworkId);
    filename = match?.filename;
  }
  if (!filename) return;
  forgetKnownPngFilename(artworkId);
  revokeCachedObjectUrl(filename);

  const native = getNativeStorageHandler();
  if (native) {
    await native.postMessage({ action: 'deletePng', filename }).catch(() => {});
    return;
  }

  const androidPlugin = getAndroidNativeStoragePlugin();
  if (androidPlugin) {
    await androidPlugin.deletePng({ filename }).catch(() => {});
    return;
  }

  try {
    await withOpfsDirRetry(async (opfsDir) => {
      await opfsDir.removeEntry(filename).catch(() => {});
      return true;
    });
  } catch {
    // Also clean up any fallback copy in IndexedDB
  }

  if (typeof indexedDB === 'undefined') return;
  try {
    const db = await openPngFallbackDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(PNG_STORE_NAME, 'readwrite');
      tx.objectStore(PNG_STORE_NAME).delete(filename);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to delete PNG fallback store'));
    });
    db.close();
  } catch {
    // Ignore IDB fallback delete errors
  }
}

/**
 * Shares a PNG already stored on disk via native shell (iOS/iPadOS Share Sheet, macOS NSSavePanel,
 * or Android Share Sheet) without sending base64 image payloads over WebView IPC.
 */
export async function shareStoredPngNatively(
  filename: string,
  exportName: string,
  anchor?: PopoverAnchor,
): Promise<'shared' | 'cancelled' | 'unsupported'> {
  const native = getNativeStorageHandler();
  if (native) {
    const reply = (await native.postMessage({
      action: 'shareStoredPng',
      filename,
      exportName,
      anchorX: anchor?.x,
      anchorY: anchor?.y,
    })) as { status?: string };
    if (reply?.status === 'cancelled') return 'cancelled';
    return 'shared';
  }

  const androidPlugin = getAndroidNativeStoragePlugin();
  if (androidPlugin) {
    const reply = await androidPlugin.shareStoredPng({ filename, exportName });
    if (reply?.status === 'cancelled') return 'cancelled';
    return 'shared';
  }

  return 'unsupported';
}

/**
 * Builds and shares/saves a STORE ZIP archive directly on disk from stored PNGs via native shell
 * (iOS/iPadOS Share Sheet, macOS NSSavePanel, or Android Share Sheet), avoiding JS canvas VRAM
 * limits and base64 IPC.
 */
export async function exportStoredBookZipNatively(
  entries: Array<{ filename: string; archiveName: string }>,
  zipFilename: string,
  anchor?: PopoverAnchor,
): Promise<'shared' | 'cancelled' | 'unsupported'> {
  const native = getNativeStorageHandler();
  if (native) {
    const reply = (await native.postMessage({
      action: 'exportZip',
      zipFilename,
      entries,
      anchorX: anchor?.x,
      anchorY: anchor?.y,
    })) as { status?: string; count?: number };
    if (reply?.status === 'cancelled') return 'cancelled';
    return 'shared';
  }

  const androidPlugin = getAndroidNativeStoragePlugin();
  if (androidPlugin) {
    const reply = await androidPlugin.exportZip({ zipFilename, entries });
    if (reply?.status === 'cancelled') return 'cancelled';
    return 'shared';
  }

  return 'unsupported';
}

/**
 * Quietly upgrades any stored legacy `tEXt` PNGs in place to compact `zTXt` (`PackedStrokePoints`)
 * one file at a time without touching `IDAT` pixels or re-rendering any canvases.
 */
export function scheduleLegacyPngMigration(entries: readonly StoredPngArtwork[]): void {
  if (legacyMigrationRunning) return;
  const candidates = entries.filter(
    (entry) => entry.isLegacyChunk && !attemptedLegacyMigrationFilenames.has(entry.filename),
  );
  if (candidates.length === 0) return;

  legacyMigrationRunning = true;
  const yieldTick = () =>
    new Promise<void>((resolve) => {
      setTimeout(resolve, 60);
    });

  void (async () => {
    try {
      await yieldTick();
      for (const entry of candidates) {
        if (attemptedLegacyMigrationFilenames.has(entry.filename)) continue;
        attemptedLegacyMigrationFilenames.add(entry.filename);
        const targetId = entry.artwork.id;
        const startDeleteEpoch = getArtworkDeleteEpoch(targetId);
        try {
          await withArtworkPngLock(targetId, async () => {
            if (getArtworkDeleteEpoch(targetId) !== startDeleteEpoch) return;
            const rawBytes = await readStoredPngByFilename(entry.filename);
            if (!rawBytes || !hasLegacyArtworkChunk(rawBytes)) return;
            const latestArtwork = await extractArtworkFromPng(rawBytes);
            if (!latestArtwork) return;
            const upgradedBytes = await upgradeLegacyPngBytes(rawBytes);
            if (!upgradedBytes) return;
            if (getArtworkDeleteEpoch(targetId) !== startDeleteEpoch) return;
            await writeStoredPngArtwork(latestArtwork, upgradedBytes, {
              targetFilename: entry.filename,
              artworkIdOverride: targetId,
            });
          });
        } catch {
          // Non-fatal: legacy PNG remains readable and will upgrade on next edit
        }
        await yieldTick();
      }
    } finally {
      legacyMigrationRunning = false;
    }
  })();
}
