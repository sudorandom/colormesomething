import type { ColoringSheet } from '../types/sheets';

export type SheetSortMode = 'recent' | 'mixed' | 'used';

const RECENT_SHEETS_STORAGE_KEY = 'squirrel-coloring-recent-sheets-v1';

export type SheetRecencyMap = Record<string, number>;

export function normalizeSheetSortMode(raw: unknown): SheetSortMode {
  if (raw === 'mixed' || raw === 'used' || raw === 'recent') return raw;
  return 'recent';
}

export function readRecentSheetUsage(): SheetRecencyMap {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(RECENT_SHEETS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: SheetRecencyMap = {};
    for (const [key, val] of Object.entries(parsed)) {
      if (key && typeof val === 'number' && Number.isFinite(val) && val > 0) {
        out[key] = val;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function writeRecentSheetUsage(map: SheetRecencyMap): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(RECENT_SHEETS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors
  }
}

export function recordSheetUsage(
  prev: SheetRecencyMap,
  sheetId: string,
  nowMs: number = Date.now(),
): SheetRecencyMap {
  if (!sheetId) return prev;
  const maxExisting = Object.values(prev).reduce((acc, v) => (v > acc ? v : acc), 0);
  const stamp = Math.max(nowMs, maxExisting + 1);
  const next: SheetRecencyMap = { ...prev, [sheetId]: stamp };
  writeRecentSheetUsage(next);
  return next;
}

export function createRandomShuffleSeed(): number {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    return buf[0] || 1;
  }
  return ((Math.random() * 0xffffffff) >>> 0) || 1;
}

function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleWithSeed<T>(items: readonly T[], seed: number): T[] {
  const out = items.slice();
  const rng = createMulberry32(seed);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

function parseAddedAtMs(addedAt?: string): number {
  if (!addedAt) return 0;
  const ms = Date.parse(addedAt);
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

/**
 * Interleaves sheets that share the exact same `addedAt` date across source+category
 * buckets so a batch added on the same day shows rich variety instead of a long wall
 * from one collection.
 */
function interleaveSameDateBatch(items: ColoringSheet[]): ColoringSheet[] {
  if (items.length <= 2) return items;
  const buckets = new Map<string, ColoringSheet[]>();
  for (const sheet of items) {
    const key = `${sheet.sourceName || 'other'}::${sheet.category}`;
    const list = buckets.get(key);
    if (list) list.push(sheet);
    else buckets.set(key, [sheet]);
  }
  if (buckets.size <= 1) return items;

  const keys = Array.from(buckets.keys());
  const cursors = new Map<string, number>(keys.map((k) => [k, 0]));
  const result: ColoringSheet[] = [];
  let remaining = items.length;
  while (remaining > 0) {
    for (const key of keys) {
      const list = buckets.get(key)!;
      const idx = cursors.get(key)!;
      if (idx < list.length) {
        result.push(list[idx]);
        cursors.set(key, idx + 1);
        remaining--;
      }
    }
  }
  return result;
}

export interface SortColoringSheetsOptions {
  recentUsage?: SheetRecencyMap;
  shuffleSeed?: number;
}

/**
 * Sorts a category's coloring sheets by the selected Pages sort mode:
 * - `recent` (default): Newest `addedAt` dates first (interleaving sources/categories
 *   within the same day), followed by undated sheets in their natural curated order.
 * - `mixed`: Real randomized shuffle driven by `shuffleSeed` (so scrolling stays stable
 *   while tapping Mixed again produces a fresh shuffle).
 * - `used`: Most recently opened/drawn sheets first, followed by unused sheets in their
 *   natural curated order.
 */
export function sortColoringSheets(
  sheets: readonly ColoringSheet[],
  mode: SheetSortMode,
  options: SortColoringSheetsOptions = {},
): ColoringSheet[] {
  if (sheets.length <= 1) return sheets.slice();

  if (mode === 'mixed') {
    const seed = options.shuffleSeed ?? 0x9e3779b9;
    return shuffleWithSeed(sheets, seed);
  }

  if (mode === 'used') {
    const recency = options.recentUsage ?? {};
    return sheets
      .map((sheet, index) => ({
        sheet,
        index,
        lastUsed: recency[sheet.id] ?? 0,
      }))
      .sort((a, b) => {
        if (a.lastUsed !== b.lastUsed) return b.lastUsed - a.lastUsed;
        return a.index - b.index;
      })
      .map((entry) => entry.sheet);
  }

  // `recent`: Group by addedAt timestamp descending; interleave within each dated bucket
  // so newly imported batches show immediate variety, then append undated sheets in order.
  const datedGroups = new Map<number, ColoringSheet[]>();
  const undated: ColoringSheet[] = [];
  for (const sheet of sheets) {
    const ts = parseAddedAtMs(sheet.addedAt);
    if (ts > 0) {
      const list = datedGroups.get(ts);
      if (list) list.push(sheet);
      else datedGroups.set(ts, [sheet]);
    } else {
      undated.push(sheet);
    }
  }

  if (datedGroups.size === 0) return sheets.slice();

  const sortedTimestamps = Array.from(datedGroups.keys()).sort((a, b) => b - a);
  const out: ColoringSheet[] = [];
  for (const ts of sortedTimestamps) {
    out.push(...interleaveSameDateBatch(datedGroups.get(ts)!));
  }
  out.push(...undated);
  return out;
}
