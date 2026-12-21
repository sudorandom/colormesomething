import type { DrawingOperation, SheetLayer } from '../gen/coloring/v1/artwork_pb';
import { computeSheetLayerFingerprint, isNonEmptySheetLayer } from './sheetLayer';
import { SVG_LINE_ART_VERSION } from './svgLineArt';

export const RENDER_CACHE_DB_NAME = 'squirrel-coloring-render-cache-db';
const RENDER_CACHE_DB_VERSION = 1;
const PAINT_SNAPSHOT_STORE = 'paintSnapshots';
const LINE_ART_CACHE_STORE = 'lineArtCache';

const RENDER_CACHE_SCHEMA_VERSION = 'v3';
const PAINT_SNAPSHOT_SCHEMA_VERSION = 'v5';
const MAX_PAINT_SNAPSHOTS = 80;
const MAX_LINE_ART_ENTRIES = 10;
const MAX_IN_MEMORY_PAINT_SNAPSHOTS = 12;

export interface PaintSnapshotRecord {
  artworkId: string;
  fingerprint: string;
  width: number;
  height: number;
  cursor: number;
  pngBlob?: Blob;
  overPngBlob?: Blob;
  exactCursor?: number;
  exactFingerprint?: string;
  exactPngBlob?: Blob;
  exactOverPngBlob?: Blob;
  updatedAtMs: number;
}

interface StoredPaintSnapshotRecord {
  artworkId: string;
  fingerprint: string;
  width: number;
  height: number;
  cursor: number;
  pngBytes?: Uint8Array | ArrayBuffer;
  overPngBytes?: Uint8Array | ArrayBuffer;
  pngBlob?: Blob;
  overPngBlob?: Blob;
  exactCursor?: number;
  exactFingerprint?: string;
  exactPngBytes?: Uint8Array | ArrayBuffer;
  exactOverPngBytes?: Uint8Array | ArrayBuffer;
  updatedAtMs: number;
}

export interface DecodedPaintSnapshot {
  pngBlob: Blob;
  overPngBlob?: Blob;
}

export interface DecodedBasePaintSnapshot extends DecodedPaintSnapshot {
  cursor: number;
  fingerprint: string;
  baseCursor?: number;
  baseFingerprint?: string;
  basePngBlob?: Blob;
  baseOverPngBlob?: Blob;
}

export interface CachedLineArtRecord {
  cacheKey: string;
  sourceFingerprint: string;
  width: number;
  height: number;
  overlayPngBytes?: Uint8Array | ArrayBuffer;
  overlayPngBlob?: Blob;
  packedBoundaryMask: Uint8Array;
  sourceSvg?: string;
  updatedAtMs: number;
}

export interface DecodedCachedLineArt {
  width: number;
  height: number;
  overlayPngBlob: Blob;
  boundaryMask: Uint8Array;
  sourceSvg?: string;
}

interface MemoryPaintSnapshotEntry {
  fingerprint: string;
  cursor: number;
  pngBlob?: Blob;
  overPngBlob?: Blob;
  exactCursor?: number;
  exactFingerprint?: string;
  exactPngBlob?: Blob;
  exactOverPngBlob?: Blob;
}

let dbPromise: Promise<IDBDatabase | null> | null = null;
const memoryPaintSnapshots = new Map<string, MemoryPaintSnapshotEntry>();
const paintSnapshotWriteGen = new Map<string, number>();
const paintSnapshotQueue = new Map<string, Promise<void>>();

function enqueuePaintSnapshotMutation(artworkId: string, task: () => Promise<void>): Promise<void> {
  const prev = paintSnapshotQueue.get(artworkId) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(task);
  paintSnapshotQueue.set(artworkId, next);
  void next.finally(() => {
    if (paintSnapshotQueue.get(artworkId) === next) {
      paintSnapshotQueue.delete(artworkId);
    }
  });
  return next;
}

function setMemoryPaintSnapshot(
  artworkId: string,
  entry: MemoryPaintSnapshotEntry,
): void {
  memoryPaintSnapshots.delete(artworkId);
  memoryPaintSnapshots.set(artworkId, entry);
  while (memoryPaintSnapshots.size > MAX_IN_MEMORY_PAINT_SNAPSHOTS) {
    const oldest = memoryPaintSnapshots.keys().next().value as string | undefined;
    if (!oldest) break;
    memoryPaintSnapshots.delete(oldest);
  }
}

async function blobToUint8Array(blob: Blob): Promise<Uint8Array | null> {
  try {
    if (typeof blob.arrayBuffer === 'function') {
      const buf = await blob.arrayBuffer();
      return buf.byteLength > 0 ? new Uint8Array(buf) : null;
    }
    if (typeof Response !== 'undefined') {
      const buf = await new Response(blob).arrayBuffer();
      return buf.byteLength > 0 ? new Uint8Array(buf) : null;
    }
    return null;
  } catch {
    return null;
  }
}

function storedPngToBlob(
  bytes?: Uint8Array | ArrayBuffer,
  legacyBlob?: Blob,
): Blob | null {
  if (bytes instanceof Uint8Array && bytes.byteLength > 0) {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return new Blob([copy], { type: 'image/png' });
  }
  if (bytes instanceof ArrayBuffer && bytes.byteLength > 0) {
    return new Blob([new Uint8Array(bytes)], { type: 'image/png' });
  }
  if (legacyBlob instanceof Blob && legacyBlob.size > 0) {
    return legacyBlob;
  }
  return null;
}

/**
 * Clears the in-memory paint snapshot LRU (primarily for cold-start unit tests).
 */
export function clearRenderCacheMemoryForTests(): void {
  memoryPaintSnapshots.clear();
}

/**
 * Drops the cached IndexedDB connection handle (e.g. after iOS/iPadOS closes it during sleep)
 * so the next read or write opens a fresh connection cleanly.
 */
export function resetRenderCacheDb(): void {
  dbPromise = null;
}

function openRenderCacheDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  if (dbPromise) return dbPromise;

  const pending = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = indexedDB.open(RENDER_CACHE_DB_NAME, RENDER_CACHE_DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(PAINT_SNAPSHOT_STORE)) {
          const store = db.createObjectStore(PAINT_SNAPSHOT_STORE, { keyPath: 'artworkId' });
          store.createIndex('updatedAtMs', 'updatedAtMs', { unique: false });
        }
        if (!db.objectStoreNames.contains(LINE_ART_CACHE_STORE)) {
          const store = db.createObjectStore(LINE_ART_CACHE_STORE, { keyPath: 'cacheKey' });
          store.createIndex('updatedAtMs', 'updatedAtMs', { unique: false });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        const clearIfCurrent = () => {
          if (dbPromise === pending) {
            dbPromise = null;
          }
        };
        db.onversionchange = () => {
          db.close();
          clearIfCurrent();
        };
        // iOS/iPadOS Safari and WKWebView close idle IDB connections while sleeping
        db.onclose = clearIfCurrent;
        db.onabort = clearIfCurrent;
        resolve(db);
      };
      req.onerror = () => {
        if (dbPromise === pending) dbPromise = null;
        resolve(null);
      };
      req.onblocked = () => {
        if (dbPromise === pending) dbPromise = null;
        resolve(null);
      };
    } catch {
      if (dbPromise === pending) dbPromise = null;
      resolve(null);
    }
  });
  dbPromise = pending;
  return pending;
}

async function withRenderCacheDb<T>(
  operation: (db: IDBDatabase) => Promise<T>,
  fallback: T,
): Promise<T> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const db = await openRenderCacheDb();
    if (!db) return fallback;
    try {
      return await operation(db);
    } catch {
      // Connection may have been closed silently by iOS/Safari across sleep; reopen once
      resetRenderCacheDb();
      try {
        db.close();
      } catch {
        // already closed
      }
    }
  }
  return fallback;
}

/**
 * Fast 32-bit FNV-1a hash for fingerprinting inline SVG text without storing full SVG strings.
 */
export function fnv1a32(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

/**
 * Packs a binary 0/1 pixel mask into 1 bit per pixel (8x smaller for IndexedDB storage).
 */
export function packBinaryMask(mask: Uint8Array): Uint8Array {
  const byteLen = (mask.length + 7) >>> 3;
  const packed = new Uint8Array(byteLen);
  for (let i = 0; i < mask.length; i++) {
    if (mask[i]) {
      packed[i >>> 3] |= 1 << (i & 7);
    }
  }
  return packed;
}

/**
 * Unpacks a 1-bit-per-pixel packed mask back into a Uint8Array of 0/1 values.
 */
export function unpackBinaryMask(packed: Uint8Array, pixelCount: number): Uint8Array {
  const mask = new Uint8Array(pixelCount);
  const fullBytes = Math.min(packed.length, pixelCount >>> 3);
  let p = 0;
  for (let b = 0; b < fullBytes; b++) {
    const byte = packed[b];
    if (byte === 0) {
      p += 8;
      continue;
    }
    mask[p] = byte & 1;
    mask[p + 1] = (byte >>> 1) & 1;
    mask[p + 2] = (byte >>> 2) & 1;
    mask[p + 3] = (byte >>> 3) & 1;
    mask[p + 4] = (byte >>> 4) & 1;
    mask[p + 5] = (byte >>> 5) & 1;
    mask[p + 6] = (byte >>> 6) & 1;
    mask[p + 7] = (byte >>> 7) & 1;
    p += 8;
  }
  for (; p < pixelCount; p++) {
    const byteIdx = p >>> 3;
    if (byteIdx < packed.length) {
      mask[p] = (packed[byteIdx] >>> (p & 7)) & 1;
    }
  }
  return mask;
}

export function computePaintSnapshotFingerprint(params: {
  sheetKey: string;
  width: number;
  height: number;
  operations: readonly DrawingOperation[];
  cursor: number;
}): string {
  const clamped = Math.max(0, Math.min(params.cursor, params.operations.length));
  const firstOpId = clamped > 0 ? (params.operations[0]?.id ?? '') : '';
  const midOpId = clamped > 2 ? (params.operations[clamped >>> 1]?.id ?? '') : '';
  const lastOpId = clamped > 0 ? (params.operations[clamped - 1]?.id ?? '') : '';
  return `${PAINT_SNAPSHOT_SCHEMA_VERSION}|${params.sheetKey}|${params.width}x${params.height}|${clamped}|${firstOpId}|${midOpId}|${lastOpId}`;
}

export function computeLineArtSourceFingerprint(source: {
  svgUrl?: string;
  inlineSvg?: string;
  fallbackInlineSvg?: string;
  baseSheet?: SheetLayer;
  fallbackBaseSheet?: SheetLayer;
  blank?: boolean;
  cropPreset?: string;
}): string {
  const versionTag = `${RENDER_CACHE_SCHEMA_VERSION}:la${SVG_LINE_ART_VERSION}`;
  if (source.blank) {
    return `${versionTag}|blank`;
  }
  if (isNonEmptySheetLayer(source.baseSheet)) {
    return `${versionTag}|${computeSheetLayerFingerprint(source.baseSheet)}`;
  }
  if (source.inlineSvg) {
    return `${versionTag}|svg:${source.inlineSvg.length}:${fnv1a32(source.inlineSvg)}`;
  }
  if (source.svgUrl) {
    return `${versionTag}|url:${source.svgUrl}|crop:${source.cropPreset ?? ''}`;
  }
  if (isNonEmptySheetLayer(source.fallbackBaseSheet)) {
    return `${versionTag}|${computeSheetLayerFingerprint(source.fallbackBaseSheet)}`;
  }
  if (source.fallbackInlineSvg) {
    return `${versionTag}|svg:${source.fallbackInlineSvg.length}:${fnv1a32(source.fallbackInlineSvg)}`;
  }
  return `${versionTag}|url:|crop:${source.cropPreset ?? ''}`;
}

function pruneOldestByIndex(
  db: IDBDatabase,
  storeName: string,
  maxEntries: number,
): Promise<void> {
  return new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      const countReq = store.count();
      countReq.onsuccess = () => {
        const excess = countReq.result - maxEntries;
        if (excess <= 0) return;
        let removed = 0;
        const idx = store.index('updatedAtMs');
        const cursorReq = idx.openCursor(null, 'next');
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (!cursor || removed >= excess) return;
          cursor.delete();
          removed += 1;
          cursor.continue();
        };
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function readPaintSnapshot(
  artworkId: string,
  expectedFingerprint: string,
): Promise<DecodedPaintSnapshot | null> {
  if (!artworkId || !expectedFingerprint) return null;

  const memHit = memoryPaintSnapshots.get(artworkId);
  if (memHit) {
    if (memHit.fingerprint === expectedFingerprint && memHit.pngBlob) {
      // Refresh LRU recency
      memoryPaintSnapshots.delete(artworkId);
      memoryPaintSnapshots.set(artworkId, memHit);
      return {
        pngBlob: memHit.pngBlob,
        ...(memHit.overPngBlob ? { overPngBlob: memHit.overPngBlob } : {}),
      };
    }
    if (memHit.exactFingerprint === expectedFingerprint && memHit.exactPngBlob) {
      memoryPaintSnapshots.delete(artworkId);
      memoryPaintSnapshots.set(artworkId, memHit);
      return {
        pngBlob: memHit.exactPngBlob,
        ...(memHit.exactOverPngBlob ? { overPngBlob: memHit.exactOverPngBlob } : {}),
      };
    }
  }

  return withRenderCacheDb<DecodedPaintSnapshot | null>(
    (db) =>
      new Promise<DecodedPaintSnapshot | null>((resolve, reject) => {
        const tx = db.transaction(PAINT_SNAPSHOT_STORE, 'readonly');
        const req = tx.objectStore(PAINT_SNAPSHOT_STORE).get(artworkId);
        req.onsuccess = () => {
          const rec = req.result as StoredPaintSnapshotRecord | undefined;
          if (!rec || rec.fingerprint !== expectedFingerprint) {
            resolve(null);
            return;
          }
          const pngBlob = storedPngToBlob(rec.pngBytes, rec.pngBlob);
          if (!pngBlob) {
            resolve(null);
            return;
          }
          const overPngBlob = storedPngToBlob(rec.overPngBytes, rec.overPngBlob) ?? undefined;
          setMemoryPaintSnapshot(artworkId, {
            fingerprint: expectedFingerprint,
            cursor: rec.cursor,
            pngBlob,
            ...(overPngBlob ? { overPngBlob } : {}),
          });
          resolve({
            pngBlob,
            ...(overPngBlob ? { overPngBlob } : {}),
          });
        };
        req.onerror = () => reject(req.error ?? new Error('Paint snapshot read failed'));
        tx.onabort = () => reject(tx.error ?? new Error('Paint snapshot read aborted'));
      }),
    null,
  );
}

/**
 * Reads a cached paint snapshot for an artwork:
 * 1. Prefers an exact-cursor snapshot (`exactCursor === targetCursor`) when present and matching,
 *    allowing 0-op instant load on heavy Glitter/Splatter/blending artworks (plus optional base seed).
 * 2. Otherwise falls back to any valid base snapshot at `0 < S < targetCursor` matching
 *    `operations[0..S-1]` so opening replays only the final tail while keeping Undo fast.
 */
export async function readBasePaintSnapshot(params: {
  artworkId: string;
  sheetKey: string;
  width: number;
  height: number;
  operations: readonly DrawingOperation[];
  cursor: number;
}): Promise<DecodedBasePaintSnapshot | null> {
  const targetCursor = Math.max(0, Math.min(params.cursor, params.operations.length));
  if (!params.artworkId || targetCursor <= 0) return null;

  const matchesStep = (step: number | undefined, fingerprint: string | undefined, allowExact: boolean): boolean => {
    if (!step || !fingerprint || !Number.isInteger(step) || step <= 0) return false;
    if (allowExact ? step !== targetCursor : step >= targetCursor) return false;
    const expected = computePaintSnapshotFingerprint({
      sheetKey: params.sheetKey,
      width: params.width,
      height: params.height,
      operations: params.operations,
      cursor: step,
    });
    return fingerprint === expected;
  };

  const resolveCandidate = (entry: MemoryPaintSnapshotEntry): DecodedBasePaintSnapshot | null => {
    if (entry.exactPngBlob && matchesStep(entry.exactCursor, entry.exactFingerprint, true)) {
      const hasValidBase =
        Boolean(entry.pngBlob) && matchesStep(entry.cursor, entry.fingerprint, false);
      return {
        cursor: entry.exactCursor!,
        fingerprint: entry.exactFingerprint!,
        pngBlob: entry.exactPngBlob,
        ...(entry.exactOverPngBlob ? { overPngBlob: entry.exactOverPngBlob } : {}),
        ...(hasValidBase && entry.pngBlob
          ? {
              baseCursor: entry.cursor,
              baseFingerprint: entry.fingerprint,
              basePngBlob: entry.pngBlob,
              ...(entry.overPngBlob ? { baseOverPngBlob: entry.overPngBlob } : {}),
            }
          : {}),
      };
    }
    if (targetCursor > 1 && entry.pngBlob && matchesStep(entry.cursor, entry.fingerprint, false)) {
      return {
        cursor: entry.cursor,
        fingerprint: entry.fingerprint,
        pngBlob: entry.pngBlob,
        ...(entry.overPngBlob ? { overPngBlob: entry.overPngBlob } : {}),
      };
    }
    return null;
  };

  const memHit = memoryPaintSnapshots.get(params.artworkId);
  if (memHit) {
    const resolved = resolveCandidate(memHit);
    if (resolved) {
      memoryPaintSnapshots.delete(params.artworkId);
      memoryPaintSnapshots.set(params.artworkId, memHit);
      return resolved;
    }
  }

  return withRenderCacheDb<DecodedBasePaintSnapshot | null>(
    (db) =>
      new Promise<DecodedBasePaintSnapshot | null>((resolve, reject) => {
        const tx = db.transaction(PAINT_SNAPSHOT_STORE, 'readonly');
        const req = tx.objectStore(PAINT_SNAPSHOT_STORE).get(params.artworkId);
        req.onsuccess = () => {
          const rec = req.result as StoredPaintSnapshotRecord | undefined;
          if (!rec) {
            resolve(null);
            return;
          }
          const pngBlob = storedPngToBlob(rec.pngBytes, rec.pngBlob) ?? undefined;
          const overPngBlob = storedPngToBlob(rec.overPngBytes, rec.overPngBlob) ?? undefined;
          const exactPngBlob = storedPngToBlob(rec.exactPngBytes) ?? undefined;
          const exactOverPngBlob = storedPngToBlob(rec.exactOverPngBytes) ?? undefined;
          const entry: MemoryPaintSnapshotEntry = {
            fingerprint: rec.fingerprint,
            cursor: rec.cursor,
            ...(pngBlob ? { pngBlob } : {}),
            ...(overPngBlob ? { overPngBlob } : {}),
            ...(rec.exactCursor ? { exactCursor: rec.exactCursor } : {}),
            ...(rec.exactFingerprint ? { exactFingerprint: rec.exactFingerprint } : {}),
            ...(exactPngBlob ? { exactPngBlob } : {}),
            ...(exactOverPngBlob ? { exactOverPngBlob } : {}),
          };
          const resolved = resolveCandidate(entry);
          if (!resolved) {
            resolve(null);
            return;
          }
          setMemoryPaintSnapshot(params.artworkId, entry);
          resolve(resolved);
        };
        req.onerror = () => reject(req.error ?? new Error('Base paint snapshot read failed'));
        tx.onabort = () => reject(tx.error ?? new Error('Base paint snapshot read aborted'));
      }),
    null,
  );
}

export async function writePaintSnapshot(record: PaintSnapshotRecord): Promise<void> {
  const hasBase = Boolean(record.cursor > 0 && record.pngBlob && record.pngBlob.size > 0);
  const hasExact = Boolean(
    record.exactCursor &&
      record.exactCursor > 0 &&
      record.exactFingerprint &&
      record.exactPngBlob &&
      record.exactPngBlob.size > 0,
  );
  if (!record.artworkId || (!hasBase && !hasExact)) return;

  const gen = (paintSnapshotWriteGen.get(record.artworkId) ?? 0) + 1;
  paintSnapshotWriteGen.set(record.artworkId, gen);
  const expectsOver = Boolean(hasBase && record.overPngBlob && record.overPngBlob.size > 0);
  const expectsExactOver = Boolean(
    hasExact && record.exactOverPngBlob && record.exactOverPngBlob.size > 0,
  );

  // Store plain Uint8Array bytes instead of raw Blobs to avoid iOS/iPadOS WKWebView IDB Blob bugs
  const [pngBytes, overPngBytes, exactPngBytes, exactOverPngBytes] = await Promise.all([
    hasBase && record.pngBlob ? blobToUint8Array(record.pngBlob) : Promise.resolve(null),
    expectsOver && record.overPngBlob ? blobToUint8Array(record.overPngBlob) : Promise.resolve(null),
    hasExact && record.exactPngBlob ? blobToUint8Array(record.exactPngBlob) : Promise.resolve(null),
    expectsExactOver && record.exactOverPngBlob
      ? blobToUint8Array(record.exactOverPngBlob)
      : Promise.resolve(null),
  ]);
  if (
    (hasBase && (!pngBytes || (expectsOver && !overPngBytes))) ||
    (hasExact && (!exactPngBytes || (expectsExactOver && !exactOverPngBytes)))
  ) {
    return;
  }
  if (paintSnapshotWriteGen.get(record.artworkId) !== gen) return;

  // Populate in-memory LRU once validated so switching pages and returning is instant
  setMemoryPaintSnapshot(record.artworkId, {
    fingerprint: hasBase ? record.fingerprint : '',
    cursor: hasBase ? record.cursor : 0,
    ...(hasBase && record.pngBlob ? { pngBlob: record.pngBlob } : {}),
    ...(expectsOver && record.overPngBlob ? { overPngBlob: record.overPngBlob } : {}),
    ...(hasExact && record.exactCursor ? { exactCursor: record.exactCursor } : {}),
    ...(hasExact && record.exactFingerprint ? { exactFingerprint: record.exactFingerprint } : {}),
    ...(hasExact && record.exactPngBlob ? { exactPngBlob: record.exactPngBlob } : {}),
    ...(expectsExactOver && record.exactOverPngBlob
      ? { exactOverPngBlob: record.exactOverPngBlob }
      : {}),
  });

  const storedRecord: StoredPaintSnapshotRecord = {
    artworkId: record.artworkId,
    fingerprint: hasBase ? record.fingerprint : '',
    width: record.width,
    height: record.height,
    cursor: hasBase ? record.cursor : 0,
    ...(pngBytes ? { pngBytes } : {}),
    ...(overPngBytes ? { overPngBytes } : {}),
    ...(hasExact && record.exactCursor ? { exactCursor: record.exactCursor } : {}),
    ...(hasExact && record.exactFingerprint ? { exactFingerprint: record.exactFingerprint } : {}),
    ...(exactPngBytes ? { exactPngBytes } : {}),
    ...(exactOverPngBytes ? { exactOverPngBytes } : {}),
    updatedAtMs: record.updatedAtMs,
  };

  await enqueuePaintSnapshotMutation(record.artworkId, async () => {
    if (paintSnapshotWriteGen.get(record.artworkId) !== gen) return;
    await withRenderCacheDb<void>(async (db) => {
      if (paintSnapshotWriteGen.get(record.artworkId) !== gen) return;
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(PAINT_SNAPSHOT_STORE, 'readwrite');
        tx.objectStore(PAINT_SNAPSHOT_STORE).put(storedRecord);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('Paint snapshot write failed'));
        tx.onabort = () => reject(tx.error ?? new Error('Paint snapshot write aborted'));
      });
      await pruneOldestByIndex(db, PAINT_SNAPSHOT_STORE, MAX_PAINT_SNAPSHOTS);
    }, undefined);
  });
}

export async function deletePaintSnapshot(artworkId: string): Promise<void> {
  if (!artworkId) return;
  const gen = (paintSnapshotWriteGen.get(artworkId) ?? 0) + 1;
  paintSnapshotWriteGen.set(artworkId, gen);
  memoryPaintSnapshots.delete(artworkId);
  await enqueuePaintSnapshotMutation(artworkId, async () => {
    if (paintSnapshotWriteGen.get(artworkId) !== gen) return;
    await withRenderCacheDb<void>(
      (db) =>
        new Promise<void>((resolve, reject) => {
          const tx = db.transaction(PAINT_SNAPSHOT_STORE, 'readwrite');
          tx.objectStore(PAINT_SNAPSHOT_STORE).delete(artworkId);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error ?? new Error('Paint snapshot delete failed'));
          tx.onabort = () => reject(tx.error ?? new Error('Paint snapshot delete aborted'));
        }),
      undefined,
    );
  });
}

export async function readCachedLineArt(
  cacheKey: string,
  expectedSourceFingerprint: string,
): Promise<DecodedCachedLineArt | null> {
  if (!cacheKey || !expectedSourceFingerprint) return null;
  return withRenderCacheDb<DecodedCachedLineArt | null>(
    (db) =>
      new Promise<DecodedCachedLineArt | null>((resolve, reject) => {
        const tx = db.transaction(LINE_ART_CACHE_STORE, 'readonly');
        const req = tx.objectStore(LINE_ART_CACHE_STORE).get(cacheKey);
        req.onsuccess = () => {
          const rec = req.result as CachedLineArtRecord | undefined;
          if (
            !rec ||
            rec.sourceFingerprint !== expectedSourceFingerprint ||
            rec.width <= 0 ||
            rec.height <= 0 ||
            !(rec.packedBoundaryMask instanceof Uint8Array)
          ) {
            resolve(null);
            return;
          }
          const overlayPngBlob = storedPngToBlob(rec.overlayPngBytes, rec.overlayPngBlob);
          if (!overlayPngBlob) {
            resolve(null);
            return;
          }
          const expectedBytes = (rec.width * rec.height + 7) >>> 3;
          if (rec.packedBoundaryMask.length !== expectedBytes) {
            resolve(null);
            return;
          }
          resolve({
            width: rec.width,
            height: rec.height,
            overlayPngBlob,
            boundaryMask: unpackBinaryMask(rec.packedBoundaryMask, rec.width * rec.height),
            ...(rec.sourceSvg ? { sourceSvg: rec.sourceSvg } : {}),
          });
        };
        req.onerror = () => reject(req.error ?? new Error('Line art cache read failed'));
        tx.onabort = () => reject(tx.error ?? new Error('Line art cache read aborted'));
      }),
    null,
  );
}

export async function writeCachedLineArt(params: {
  cacheKey: string;
  sourceFingerprint: string;
  width: number;
  height: number;
  overlayPngBlob: Blob;
  boundaryMask: Uint8Array;
  sourceSvg?: string;
}): Promise<void> {
  if (!params.cacheKey || params.overlayPngBlob.size === 0) return;

  const overlayPngBytes = await blobToUint8Array(params.overlayPngBlob);
  if (!overlayPngBytes) return;

  const record: CachedLineArtRecord = {
    cacheKey: params.cacheKey,
    sourceFingerprint: params.sourceFingerprint,
    width: params.width,
    height: params.height,
    overlayPngBytes,
    packedBoundaryMask: packBinaryMask(params.boundaryMask),
    ...(params.sourceSvg ? { sourceSvg: params.sourceSvg } : {}),
    updatedAtMs: Date.now(),
  };

  await withRenderCacheDb<void>(async (db) => {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(LINE_ART_CACHE_STORE, 'readwrite');
      tx.objectStore(LINE_ART_CACHE_STORE).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Line art cache write failed'));
      tx.onabort = () => reject(tx.error ?? new Error('Line art cache write aborted'));
    });
    await pruneOldestByIndex(db, LINE_ART_CACHE_STORE, MAX_LINE_ART_ENTRIES);
  }, undefined);
}

export async function deleteCachedLineArtRecord(cacheKey: string): Promise<void> {
  if (!cacheKey) return;
  await withRenderCacheDb<void>(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const tx = db.transaction(LINE_ART_CACHE_STORE, 'readwrite');
        tx.objectStore(LINE_ART_CACHE_STORE).delete(cacheKey);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('Line art cache delete failed'));
        tx.onabort = () => reject(tx.error ?? new Error('Line art cache delete aborted'));
      }),
    undefined,
  );
}

export interface RenderCacheStats {
  paintSnapshotCount: number;
  paintSnapshotBytes: number;
  lineArtCount: number;
  lineArtBytes: number;
  totalBytes: number;
}

function measureBinaryPayloadBytes(value: Uint8Array | ArrayBuffer | Blob | undefined): number {
  if (!value) return 0;
  if (value instanceof Uint8Array) return value.byteLength;
  if (value instanceof ArrayBuffer) return value.byteLength;
  if (typeof Blob !== 'undefined' && value instanceof Blob) return value.size;
  return 0;
}

/**
 * Computes entry counts and approximate byte footprint of the persistent render cache
 * (paint snapshots + pre-rasterized line-art masks).
 */
export async function inspectRenderCacheStats(): Promise<RenderCacheStats> {
  const empty: RenderCacheStats = {
    paintSnapshotCount: 0,
    paintSnapshotBytes: 0,
    lineArtCount: 0,
    lineArtBytes: 0,
    totalBytes: 0,
  };
  return withRenderCacheDb<RenderCacheStats>(
    (db) =>
      new Promise<RenderCacheStats>((resolve, reject) => {
        const tx = db.transaction([PAINT_SNAPSHOT_STORE, LINE_ART_CACHE_STORE], 'readonly');
        const paintReq = tx.objectStore(PAINT_SNAPSHOT_STORE).getAll();
        const lineReq = tx.objectStore(LINE_ART_CACHE_STORE).getAll();
        let paintRows: StoredPaintSnapshotRecord[] = [];
        let lineRows: CachedLineArtRecord[] = [];
        paintReq.onsuccess = () => {
          paintRows = Array.isArray(paintReq.result)
            ? (paintReq.result as StoredPaintSnapshotRecord[])
            : [];
        };
        lineReq.onsuccess = () => {
          lineRows = Array.isArray(lineReq.result)
            ? (lineReq.result as CachedLineArtRecord[])
            : [];
        };
        tx.oncomplete = () => {
          let paintSnapshotBytes = 0;
          for (const rec of paintRows) {
            paintSnapshotBytes +=
              measureBinaryPayloadBytes(rec.pngBytes ?? rec.pngBlob) +
              measureBinaryPayloadBytes(rec.overPngBytes ?? rec.overPngBlob) +
              measureBinaryPayloadBytes(rec.exactPngBytes) +
              measureBinaryPayloadBytes(rec.exactOverPngBytes);
          }
          let lineArtBytes = 0;
          for (const rec of lineRows) {
            lineArtBytes +=
              measureBinaryPayloadBytes(rec.overlayPngBytes ?? rec.overlayPngBlob) +
              measureBinaryPayloadBytes(rec.packedBoundaryMask) +
              (rec.sourceSvg ? rec.sourceSvg.length : 0);
          }
          resolve({
            paintSnapshotCount: paintRows.length,
            paintSnapshotBytes,
            lineArtCount: lineRows.length,
            lineArtBytes,
            totalBytes: paintSnapshotBytes + lineArtBytes,
          });
        };
        tx.onerror = () => reject(tx.error ?? new Error('Render cache stats read failed'));
        tx.onabort = () => reject(tx.error ?? new Error('Render cache stats read aborted'));
      }),
    empty,
  );
}

/**
 * Clears all temporary render caches (paint snapshots, line-art mask cache, in-memory LRU,
 * and browser Cache Storage) without touching saved drawings, custom templates, or settings.
 */
export async function clearRenderCache(): Promise<{
  paintSnapshotCount: number;
  lineArtCount: number;
  freedBytes: number;
}> {
  const before = await inspectRenderCacheStats();

  // Invalidate any in-flight paint snapshot writes so they cannot repopulate after clear
  for (const [artworkId, gen] of paintSnapshotWriteGen.entries()) {
    paintSnapshotWriteGen.set(artworkId, gen + 1);
  }
  for (const artworkId of memoryPaintSnapshots.keys()) {
    paintSnapshotWriteGen.set(artworkId, (paintSnapshotWriteGen.get(artworkId) ?? 0) + 1);
  }
  memoryPaintSnapshots.clear();

  await withRenderCacheDb<void>(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const tx = db.transaction([PAINT_SNAPSHOT_STORE, LINE_ART_CACHE_STORE], 'readwrite');
        tx.objectStore(PAINT_SNAPSHOT_STORE).clear();
        tx.objectStore(LINE_ART_CACHE_STORE).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('Render cache clear failed'));
        tx.onabort = () => reject(tx.error ?? new Error('Render cache clear aborted'));
      }),
    undefined,
  );

  if (typeof caches !== 'undefined' && typeof caches.keys === 'function') {
    try {
      const keys = await caches.keys();
      await Promise.all(keys.map((key) => caches.delete(key)));
    } catch {
      // Ignore restricted CacheStorage contexts
    }
  }

  return {
    paintSnapshotCount: before.paintSnapshotCount,
    lineArtCount: before.lineArtCount,
    freedBytes: before.totalBytes,
  };
}

/**
 * Lists all artwork IDs currently present in the paint snapshot store (including records from
 * older schema versions) so background cache priming can automatically re-warm artworks that
 * were cached prior to an app upgrade or migration.
 */
export async function listCachedPaintSnapshotArtworkIds(): Promise<string[]> {
  const ids = new Set<string>(memoryPaintSnapshots.keys());
  const dbIds = await withRenderCacheDb<string[]>(
    (db) =>
      new Promise<string[]>((resolve) => {
        try {
          const tx = db.transaction(PAINT_SNAPSHOT_STORE, 'readonly');
          const req = tx.objectStore(PAINT_SNAPSHOT_STORE).getAllKeys();
          req.onsuccess = () => {
            const keys = Array.isArray(req.result) ? req.result : [];
            resolve(keys.filter((k): k is string => typeof k === 'string' && k.length > 0));
          };
          req.onerror = () => resolve([]);
          tx.onabort = () => resolve([]);
        } catch {
          resolve([]);
        }
      }),
    [],
  );
  for (const id of dbIds) ids.add(id);
  return Array.from(ids);
}

/**
 * Encodes a canvas to a lossless PNG Blob asynchronously without blocking the main thread.
 */
export function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
  if (typeof canvas.toBlob !== 'function' || canvas.width <= 0 || canvas.height <= 0) {
    return Promise.resolve(null);
  }
  return new Promise<Blob | null>((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob && blob.size > 0 ? blob : null), 'image/png');
    } catch {
      resolve(null);
    }
  });
}

/**
 * Encodes a transferred worker `ImageBitmap` to a lossless PNG Blob, preferring
 * `OffscreenCanvas.convertToBlob` when supported.
 */
export async function imageBitmapToPngBlob(bitmap: ImageBitmap): Promise<Blob | null> {
  if (bitmap.width <= 0 || bitmap.height <= 0) return null;
  if (typeof OffscreenCanvas !== 'undefined') {
    try {
      const oc = new OffscreenCanvas(bitmap.width, bitmap.height);
      const ctx = oc.getContext('2d');
      if (ctx) {
        ctx.drawImage(bitmap, 0, 0);
        if (typeof oc.convertToBlob === 'function') {
          const blob = await oc.convertToBlob({ type: 'image/png' });
          if (blob && blob.size > 0) return blob;
        }
      }
    } catch {
      // Fall through to HTMLCanvasElement fallback
    }
  }
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0);
    return await canvasToPngBlob(canvas);
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

/**
 * Decodes a cached PNG Blob into a GPU-drawable source (`ImageBitmap` when available,
 * falling back to an `HTMLImageElement` via object URL). Always call `close()` after drawing.
 */
export async function decodePngBlobToDrawable(
  blob: Blob,
): Promise<{ source: CanvasImageSource; close: () => void } | null> {
  if (typeof createImageBitmap === 'function') {
    try {
      let bitmap: ImageBitmap;
      try {
        bitmap = await createImageBitmap(blob, { colorSpaceConversion: 'none' });
      } catch {
        bitmap = await createImageBitmap(blob);
      }
      if (bitmap.width > 0 && bitmap.height > 0) {
        return { source: bitmap, close: () => bitmap.close() };
      }
      bitmap.close();
    } catch {
      // Fall through to HTMLImageElement fallback
    }
  }
  if (typeof Image === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL) {
    return null;
  }
  const url = URL.createObjectURL(blob);
  return new Promise<{ source: CanvasImageSource; close: () => void } | null>((resolve) => {
    const img = new Image();
    img.onload = () => {
      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
        resolve({ source: img, close: () => URL.revokeObjectURL(url) });
      } else {
        URL.revokeObjectURL(url);
        resolve(null);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    img.src = url;
  });
}

/**
 * Decodes a local blob:/data: image URL (such as a saved artwork PNG) into a GPU-drawable source
 * so an artwork can be displayed and drawn on immediately while authoritative history rebuilds offscreen.
 */
export async function decodeImageUrlToDrawable(
  url: string,
): Promise<{ source: CanvasImageSource; close: () => void } | null> {
  if (!url) return null;
  if (typeof fetch === 'function' && (url.startsWith('blob:') || url.startsWith('data:'))) {
    try {
      const resp = await fetch(url);
      if (resp.ok) {
        const blob = await resp.blob();
        if (blob.size > 0) {
          const decoded = await decodePngBlobToDrawable(blob);
          if (decoded) return decoded;
        }
      }
    } catch {
      // Fall through to HTMLImageElement fallback
    }
  }
  if (typeof Image === 'undefined') return null;
  return new Promise<{ source: CanvasImageSource; close: () => void } | null>((resolve) => {
    const img = new Image();
    img.onload = () => {
      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
        resolve({ source: img, close: () => {} });
      } else {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = url;
  });
}
