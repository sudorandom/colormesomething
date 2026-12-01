import { create, fromBinary, fromJsonString, toBinary, toJsonString } from '@bufbuild/protobuf';
import {
  ColoringBookArchiveSchema,
  DrawingOperationSchema,
  FillOperationSchema,
  SavedArtworkSchema,
  StrokeOperationSchema,
  StrokePointSchema,
  StrokeTool,
  type DrawingOperation,
  type SavedArtwork,
} from '../gen/coloring/v1/artwork_pb';

const DB_NAME = 'squirrel-coloring-db';
const DB_VERSION = 1;
const STORE_NAME = 'artworks';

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
  thumbnailDataUrl?: string;
}

export function computeThumbnailKey(artwork: SavedArtwork): string {
  const activeCount = Math.min(artwork.cursor, artwork.operations.length);
  const lastOpId = activeCount > 0 ? artwork.operations[activeCount - 1]?.id ?? '' : '';
  return `${artwork.sheetId}:${activeCount}:${lastOpId}:${artwork.traceMode ? 1 : 0}`;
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

export function createNewArtwork(params: {
  sheetId: string;
  sheetTitle: string;
  customSheetSvg?: string;
  traceMode?: boolean;
  paletteColors?: string[];
}): SavedArtwork {
  const now = BigInt(Date.now());
  return create(SavedArtworkSchema, {
    id: generateId(),
    sheetId: params.sheetId,
    sheetTitle: params.sheetTitle,
    customSheetSvg: params.customSheetSvg ?? '',
    operations: [],
    cursor: 0,
    createdAtMs: now,
    updatedAtMs: now,
    traceMode: params.traceMode ?? false,
    paletteColors: params.paletteColors ? [...params.paletteColors] : [],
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
  points: { x: number; y: number; pressure: number; tilt: number }[];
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
        points: params.points.map((pt) =>
          create(StrokePointSchema, {
            x: pt.x,
            y: pt.y,
            pressure: pt.pressure,
            tilt: pt.tilt,
          }),
        ),
      }),
    },
  });
}

export function encodeArtwork(artwork: SavedArtwork): Uint8Array {
  return toBinary(SavedArtworkSchema, artwork);
}

export function decodeArtwork(bytes: Uint8Array): SavedArtwork {
  return fromBinary(SavedArtworkSchema, bytes);
}

export function encodeArtworkJson(artwork: SavedArtwork): string {
  return toJsonString(SavedArtworkSchema, artwork, { prettySpaces: 2 });
}

export function decodeArtworkJson(json: string): SavedArtwork {
  return fromJsonString(SavedArtworkSchema, json, { ignoreUnknownFields: true });
}

export function encodeArchive(artworks: SavedArtwork[]): Uint8Array {
  const archive = create(ColoringBookArchiveSchema, {
    schemaVersion: 1,
    artworks,
  });
  return toBinary(ColoringBookArchiveSchema, archive);
}

export function decodeArchive(bytes: Uint8Array): SavedArtwork[] {
  const archive = fromBinary(ColoringBookArchiveSchema, bytes);
  return archive.artworks;
}

export function encodeArchiveJson(artworks: SavedArtwork[]): string {
  const archive = create(ColoringBookArchiveSchema, {
    schemaVersion: 1,
    artworks,
  });
  return toJsonString(ColoringBookArchiveSchema, archive, { prettySpaces: 2 });
}

export function decodeArchiveOrArtworkJson(json: string): SavedArtwork[] {
  const parsed = JSON.parse(json) as Record<string, unknown>;
  if (Array.isArray(parsed.artworks)) {
    const archive = fromJsonString(ColoringBookArchiveSchema, json, { ignoreUnknownFields: true });
    return archive.artworks;
  }
  return [decodeArtworkJson(json)];
}

export function isGzipBytes(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

export async function gzipText(text: string): Promise<Uint8Array> {
  const input = new TextEncoder().encode(text);
  const stream = new Blob([input]).stream().pipeThrough(new CompressionStream('gzip'));
  const ab = await new Response(stream).arrayBuffer();
  return new Uint8Array(ab);
}

export async function gunzipToText(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).text();
}

export async function encodeArtworkGzippedJson(artwork: SavedArtwork): Promise<Uint8Array> {
  return gzipText(encodeArtworkJson(artwork));
}

export async function encodeArchiveGzippedJson(artworks: SavedArtwork[]): Promise<Uint8Array> {
  return gzipText(encodeArchiveJson(artworks));
}

export async function decodeBackupBytes(bytes: Uint8Array): Promise<SavedArtwork[]> {
  if (isGzipBytes(bytes)) {
    const text = await gunzipToText(bytes);
    return decodeArchiveOrArtworkJson(text);
  }
  const text = new TextDecoder().decode(bytes);
  if (text.trimStart().startsWith('{')) {
    return decodeArchiveOrArtworkJson(text);
  }
  return decodeArchive(bytes);
}

export async function saveArtwork(
  artwork: SavedArtwork,
  options?: { thumbnailDataUrl?: string },
): Promise<number> {
  const db = await openDb();
  const payload = encodeArtwork(artwork);
  const nextThumbKey = computeThumbnailKey(artwork);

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
        id: artwork.id,
        sheetId: artwork.sheetId,
        updatedAtMs: Number(artwork.updatedAtMs),
        payload,
        ...(thumbnailDataUrl && thumbnailKey ? { thumbnailDataUrl, thumbnailKey } : {}),
      };
      store.put(record);
    };

    if (options?.thumbnailDataUrl) {
      writeRecord();
    } else {
      const getReq = store.get(artwork.id);
      getReq.onsuccess = () => writeRecord(getReq.result as StoredRecord | undefined);
      getReq.onerror = () => writeRecord();
    }

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Failed to save artwork'));
  });

  db.close();
  return payload.byteLength;
}

export async function saveArtworkThumbnail(
  id: string,
  thumbnailKey: string,
  thumbnailDataUrl: string,
): Promise<void> {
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

export async function loadArtwork(id: string): Promise<SavedArtwork | null> {
  const db = await openDb();
  const record = await new Promise<StoredRecord | undefined>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(id);
    req.onsuccess = () => resolve(req.result as StoredRecord | undefined);
    req.onerror = () => reject(req.error ?? new Error('Failed to load artwork'));
  });
  db.close();

  if (!record?.payload) return null;
  const bytes = record.payload instanceof Uint8Array ? record.payload : new Uint8Array(record.payload);
  return decodeArtwork(bytes);
}

export async function listArtworks(): Promise<SavedArtworkListItem[]> {
  const db = await openDb();
  const records = await new Promise<StoredRecord[]>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).getAll();
    req.onsuccess = () => resolve((req.result as StoredRecord[]) ?? []);
    req.onerror = () => reject(req.error ?? new Error('Failed to list artworks'));
  });
  db.close();

  const decoded: SavedArtworkListItem[] = [];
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
      });
    } catch {
      // Skip corrupted entries gracefully
    }
  }

  decoded.sort((a, b) => Number(b.artwork.updatedAtMs - a.artwork.updatedAtMs));
  return decoded;
}

export async function deleteArtwork(id: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Failed to delete artwork'));
  });
  db.close();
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

function generateId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `op_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}
