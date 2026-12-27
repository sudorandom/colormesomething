import { colornames as bestofColornames } from 'color-name-list/bestof';
import { hexToRgb, normalizeHex } from './color';

type ColorNameEntry = { name: string; hex: string };

const SRGB_TO_LINEAR = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const s = i / 255;
  SRGB_TO_LINEAR[i] = s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

/**
 * Converts sRGB [0..255] to OKLab perceptual coordinates (Björn Ottosson, 2020).
 * Euclidean distance in OKLab correlates closely with human color perception.
 */
function rgbToOklab(r: number, g: number, b: number): { L: number; a: number; b: number } {
  const lr = SRGB_TO_LINEAR[r & 255];
  const lg = SRGB_TO_LINEAR[g & 255];
  const lb = SRGB_TO_LINEAR[b & 255];

  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);

  return {
    L: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  };
}

// Uniform 3D OKLab spatial grid covering the full sRGB gamut (16^3 = 4,096 cells)
const GRID_BINS = 16;
const L_MIN = 0.0;
const L_MAX = 1.0;
const A_MIN = -0.25;
const A_MAX = 0.3;
const B_MIN = -0.33;
const B_MAX = 0.22;
const L_STEP = (L_MAX - L_MIN) / GRID_BINS;
const A_STEP = (A_MAX - A_MIN) / GRID_BINS;
const B_STEP = (B_MAX - B_MIN) / GRID_BINS;

function clampBin(value: number, min: number, step: number): number {
  const bin = Math.floor((value - min) / step);
  if (bin < 0) return 0;
  if (bin >= GRID_BINS) return GRID_BINS - 1;
  return bin;
}

interface ColorNameIndex {
  exact: Map<string, string>;
  names: string[];
  L: Float32Array;
  a: Float32Array;
  b: Float32Array;
  /** Flat array of 4,096 cells; each cell holds indices into names/L/a/b */
  cells: Array<Int32Array | null>;
}

interface ReverseNameIndex {
  byLowerName: Map<string, { name: string; hex: string }>;
  entries: Array<{ name: string; lower: string; hex: string }>;
}

let activeSource: readonly ColorNameEntry[] = bestofColornames;
let fullLoaded = false;
let fullLoadPromise: Promise<boolean> | null = null;
let indexCache: ColorNameIndex | null = null;
let reverseIndexCache: ReverseNameIndex | null = null;
const upgradeListeners = new Set<() => void>();

function buildColorNameIndex(source: readonly ColorNameEntry[]): ColorNameIndex {
  const count = source.length;
  const exact = new Map<string, string>();
  const names = new Array<string>(count);
  const L = new Float32Array(count);
  const a = new Float32Array(count);
  const b = new Float32Array(count);
  const buckets = new Array<number[] | null>(GRID_BINS * GRID_BINS * GRID_BINS).fill(null);

  for (let i = 0; i < count; i++) {
    const entry = source[i];
    const norm = entry.hex.toUpperCase();
    exact.set(norm, entry.name);
    names[i] = entry.name;
    const rgb = hexToRgb(norm);
    const lab = rgbToOklab(rgb.r, rgb.g, rgb.b);
    L[i] = lab.L;
    a[i] = lab.a;
    b[i] = lab.b;

    const bL = clampBin(lab.L, L_MIN, L_STEP);
    const bA = clampBin(lab.a, A_MIN, A_STEP);
    const bB = clampBin(lab.b, B_MIN, B_STEP);
    const cellIdx = (bL * GRID_BINS + bA) * GRID_BINS + bB;
    let bucket = buckets[cellIdx];
    if (!bucket) {
      bucket = [];
      buckets[cellIdx] = bucket;
    }
    bucket.push(i);
  }

  const cells = buckets.map((bucket) => (bucket ? Int32Array.from(bucket) : null));
  return { exact, names, L, a, b, cells };
}

function getColorNameIndex(): ColorNameIndex {
  if (indexCache) return indexCache;
  indexCache = buildColorNameIndex(activeSource);
  return indexCache;
}

function getReverseNameIndex(): ReverseNameIndex {
  if (reverseIndexCache) return reverseIndexCache;

  const source = activeSource;
  const count = source.length;
  const byLowerName = new Map<string, { name: string; hex: string }>();
  const entries = new Array<{ name: string; lower: string; hex: string }>(count);

  for (let i = 0; i < count; i++) {
    const entry = source[i];
    const norm = entry.hex.toUpperCase();
    const lower = entry.name.toLowerCase();
    if (!byLowerName.has(lower)) {
      byLowerName.set(lower, { name: entry.name, hex: norm });
    }
    entries[i] = { name: entry.name, lower, hex: norm };
  }

  reverseIndexCache = { byLowerName, entries };
  return reverseIndexCache;
}

const LOOKUP_CACHE = new Map<string, string>();
const MAX_LOOKUP_CACHE = 2048;

function cacheLookup(norm: string, resolved: string): void {
  if (LOOKUP_CACHE.size >= MAX_LOOKUP_CACHE) {
    // Evict oldest quarter to preserve hot entries without a full cache wipe
    let evictCount = MAX_LOOKUP_CACHE >> 2;
    for (const key of LOOKUP_CACHE.keys()) {
      LOOKUP_CACHE.delete(key);
      if (--evictCount <= 0) break;
    }
  }
  LOOKUP_CACHE.set(norm, resolved);
}

/**
 * Returns whether the full 32,000+ color-name database has finished lazy-loading.
 */
export function isFullColorNamesLoaded(): boolean {
  return fullLoaded;
}

/**
 * Returns the number of entries in the currently active color-name database.
 */
export function getColorNameDatabaseSize(): number {
  return activeSource.length;
}

/**
 * Subscribes to be notified once the full 32,000+ color-name database finishes loading.
 */
export function subscribeColorNamesUpgrade(listener: () => void): () => void {
  upgradeListeners.add(listener);
  return () => {
    upgradeListeners.delete(listener);
  };
}

/**
 * Lazily loads the full ~32,000-entry `color-name-list` database in a separate chunk
 * (falling back seamlessly to the 5,000-entry `bestof` list until loaded).
 */
export function ensureFullColorNames(): Promise<boolean> {
  if (fullLoaded) return Promise.resolve(true);
  if (fullLoadPromise) return fullLoadPromise;

  fullLoadPromise = import('color-name-list')
    .then((mod) => {
      if (Array.isArray(mod.colornames) && mod.colornames.length > activeSource.length) {
        activeSource = mod.colornames;
        indexCache = null;
        reverseIndexCache = null;
        LOOKUP_CACHE.clear();
        fullLoaded = true;
        for (const listener of upgradeListeners) {
          listener();
        }
      }
      return fullLoaded;
    })
    .catch(() => {
      fullLoadPromise = null;
      return false;
    });

  return fullLoadPromise;
}

/**
 * Returns a color name immediately in O(1) if already cached (or exact-matched in a warm index),
 * without building the perceptual index or running nearest-neighbor search.
 */
export function peekColorName(hex: string): string | null {
  const norm = normalizeHex(hex);
  const cached = LOOKUP_CACHE.get(norm);
  if (cached) return cached;
  if (indexCache) {
    const exactMatch = indexCache.exact.get(norm);
    if (exactMatch) {
      cacheLookup(norm, exactMatch);
      return exactMatch;
    }
  }
  return null;
}

/**
 * Returns the closest curated color name (from the full ~32,000-entry `color-name-list`
 * once loaded, or `color-name-list/bestof` initially) using O(1) exact matching and
 * exact 3D OKLab spatial-grid nearest-neighbor lookup.
 */
export function getColorName(hex: string): string {
  const norm = normalizeHex(hex);
  const cached = LOOKUP_CACHE.get(norm);
  if (cached) return cached;

  const idx = getColorNameIndex();
  const exactMatch = idx.exact.get(norm);
  if (exactMatch) {
    cacheLookup(norm, exactMatch);
    return exactMatch;
  }

  const { r, g, b } = hexToRgb(norm);
  const target = rgbToOklab(r, g, b);
  const { names, L, a, b: labB, cells } = idx;

  const cL = clampBin(target.L, L_MIN, L_STEP);
  const cA = clampBin(target.a, A_MIN, A_STEP);
  const cB = clampBin(target.b, B_MIN, B_STEP);

  let bestIdx = 0;
  let bestDistSq = Infinity;

  const scanCell = (bL: number, bA: number, bB: number) => {
    const cell = cells[(bL * GRID_BINS + bA) * GRID_BINS + bB];
    if (!cell) return;
    for (let j = 0; j < cell.length; j++) {
      const i = cell[j];
      const dL = target.L - L[i];
      const da = target.a - a[i];
      const db = target.b - labB[i];
      const distSq = dL * dL + da * da + db * db;
      if (distSq < bestDistSq || (distSq === bestDistSq && i < bestIdx)) {
        bestDistSq = distSq;
        bestIdx = i;
      }
    }
  };

  for (let radius = 0; radius < GRID_BINS; radius++) {
    const lMin = Math.max(0, cL - radius);
    const lMax = Math.min(GRID_BINS - 1, cL + radius);
    const aMin = Math.max(0, cA - radius);
    const aMax = Math.min(GRID_BINS - 1, cA + radius);
    const bMin = Math.max(0, cB - radius);
    const bMax = Math.min(GRID_BINS - 1, cB + radius);

    for (let bL = lMin; bL <= lMax; bL++) {
      const onL = bL === cL - radius || bL === cL + radius;
      for (let bA = aMin; bA <= aMax; bA++) {
        const onA = bA === cA - radius || bA === cA + radius;
        for (let bB = bMin; bB <= bMax; bB++) {
          if (radius > 0 && !onL && !onA && bB !== cB - radius && bB !== cB + radius) {
            continue;
          }
          scanCell(bL, bA, bB);
        }
      }
    }

    if (bestDistSq < Infinity) {
      // Minimum possible distance from target to any cell outside the scanned box
      let minOutsideDist = Infinity;
      if (lMin > 0) minOutsideDist = Math.min(minOutsideDist, target.L - (L_MIN + lMin * L_STEP));
      if (lMax < GRID_BINS - 1) {
        minOutsideDist = Math.min(minOutsideDist, L_MIN + (lMax + 1) * L_STEP - target.L);
      }
      if (aMin > 0) minOutsideDist = Math.min(minOutsideDist, target.a - (A_MIN + aMin * A_STEP));
      if (aMax < GRID_BINS - 1) {
        minOutsideDist = Math.min(minOutsideDist, A_MIN + (aMax + 1) * A_STEP - target.a);
      }
      if (bMin > 0) minOutsideDist = Math.min(minOutsideDist, target.b - (B_MIN + bMin * B_STEP));
      if (bMax < GRID_BINS - 1) {
        minOutsideDist = Math.min(minOutsideDist, B_MIN + (bMax + 1) * B_STEP - target.b);
      }
      if (minOutsideDist === Infinity || (minOutsideDist > 0 && bestDistSq <= minOutsideDist * minOutsideDist)) {
        break;
      }
    }
  }

  const resolved = names[bestIdx] ?? norm;
  cacheLookup(norm, resolved);
  return resolved;
}

/**
 * Reverse color lookup: resolves a typed color name (exact, prefix, word-start,
 * or substring match) against the active color-name database.
 */
export function findColorByName(query: string): { name: string; hex: string } | null {
  const q = query.trim().toLowerCase().replace(/\s+/g, ' ');
  if (q.length < 2 || q.startsWith('#')) return null;

  const idx = getReverseNameIndex();
  const exact = idx.byLowerName.get(q);
  if (exact) return exact;

  let bestPrefix: { name: string; hex: string } | null = null;
  let bestWord: { name: string; hex: string } | null = null;
  let bestSub: { name: string; hex: string } | null = null;
  const wordNeedle = ` ${q}`;

  for (let i = 0; i < idx.entries.length; i++) {
    const entry = idx.entries[i];
    if (entry.lower.startsWith(q)) {
      if (!bestPrefix || entry.name.length < bestPrefix.name.length) {
        bestPrefix = { name: entry.name, hex: entry.hex };
      }
    } else if (entry.lower.includes(wordNeedle)) {
      if (!bestWord || entry.name.length < bestWord.name.length) {
        bestWord = { name: entry.name, hex: entry.hex };
      }
    } else if (entry.lower.includes(q)) {
      if (!bestSub || entry.name.length < bestSub.name.length) {
        bestSub = { name: entry.name, hex: entry.hex };
      }
    }
  }

  return bestPrefix ?? bestWord ?? bestSub;
}
