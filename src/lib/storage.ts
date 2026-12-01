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

export function decodeArchiveOrArtworkJson(json: string): SavedArtwork[] {
  const parsed = JSON.parse(json) as Record<string, unknown>;
  if (Array.isArray(parsed.artworks)) {
    const archive = fromJsonString(ColoringBookArchiveSchema, json, { ignoreUnknownFields: true });
    return archive.artworks;
  }
  return [decodeArtworkJson(json)];
}

export async function saveArtwork(artwork: SavedArtwork): Promise<number> {
  const db = await openDb();
  const payload = encodeArtwork(artwork);
  const record: StoredRecord = {
    id: artwork.id,
    sheetId: artwork.sheetId,
    updatedAtMs: Number(artwork.updatedAtMs),
    payload,
  };

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Failed to save artwork'));
  });

  db.close();
  return payload.byteLength;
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

export async function listArtworks(): Promise<{ artwork: SavedArtwork; byteSize: number }[]> {
  const db = await openDb();
  const records = await new Promise<StoredRecord[]>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).getAll();
    req.onsuccess = () => resolve((req.result as StoredRecord[]) ?? []);
    req.onerror = () => reject(req.error ?? new Error('Failed to list artworks'));
  });
  db.close();

  const decoded: { artwork: SavedArtwork; byteSize: number }[] = [];
  for (const rec of records) {
    try {
      const bytes = rec.payload instanceof Uint8Array ? rec.payload : new Uint8Array(rec.payload);
      decoded.push({
        artwork: decodeArtwork(bytes),
        byteSize: bytes.byteLength,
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
