import { colornames } from 'color-name-list/bestof';
import { hexToRgb, normalizeHex } from './color';

function srgbToLinear(c: number): number {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

/**
 * Converts sRGB [0..255] to OKLab perceptual coordinates (Björn Ottosson, 2020).
 * Euclidean distance in OKLab correlates closely with human color perception.
 */
function rgbToOklab(r: number, g: number, b: number): { L: number; a: number; b: number } {
  const lr = srgbToLinear(r);
  const lg = srgbToLinear(g);
  const lb = srgbToLinear(b);

  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);

  return {
    L: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  };
}

interface ColorNameIndex {
  exact: Map<string, string>;
  byLowerName: Map<string, { name: string; hex: string }>;
  entries: Array<{ name: string; lower: string; hex: string }>;
  names: string[];
  L: Float32Array;
  a: Float32Array;
  b: Float32Array;
}

let indexCache: ColorNameIndex | null = null;

function getColorNameIndex(): ColorNameIndex {
  if (indexCache) return indexCache;

  const count = colornames.length;
  const exact = new Map<string, string>();
  const byLowerName = new Map<string, { name: string; hex: string }>();
  const entries = new Array<{ name: string; lower: string; hex: string }>(count);
  const names = new Array<string>(count);
  const L = new Float32Array(count);
  const a = new Float32Array(count);
  const b = new Float32Array(count);

  for (let i = 0; i < count; i++) {
    const entry = colornames[i];
    const norm = entry.hex.toUpperCase();
    const lower = entry.name.toLowerCase();
    exact.set(norm, entry.name);
    if (!byLowerName.has(lower)) {
      byLowerName.set(lower, { name: entry.name, hex: norm });
    }
    entries[i] = { name: entry.name, lower, hex: norm };
    names[i] = entry.name;
    const rgb = hexToRgb(norm);
    const lab = rgbToOklab(rgb.r, rgb.g, rgb.b);
    L[i] = lab.L;
    a[i] = lab.a;
    b[i] = lab.b;
  }

  indexCache = { exact, byLowerName, entries, names, L, a, b };
  return indexCache;
}

const LOOKUP_CACHE = new Map<string, string>();

/**
 * Returns the closest curated color name from `color-name-list/bestof` for any hex string,
 * using O(1) exact matching and perceptual OKLab nearest-neighbor lookup.
 */
export function getColorName(hex: string): string {
  const norm = normalizeHex(hex);
  const cached = LOOKUP_CACHE.get(norm);
  if (cached) return cached;

  const idx = getColorNameIndex();
  const exactMatch = idx.exact.get(norm);
  if (exactMatch) {
    LOOKUP_CACHE.set(norm, exactMatch);
    return exactMatch;
  }

  const { r, g, b } = hexToRgb(norm);
  const target = rgbToOklab(r, g, b);
  const { names, L, a, b: labB } = idx;

  let bestIdx = 0;
  let bestDistSq = Infinity;

  for (let i = 0; i < names.length; i++) {
    const dL = target.L - L[i];
    const da = target.a - a[i];
    const db = target.b - labB[i];
    const distSq = dL * dL + da * da + db * db;
    if (distSq < bestDistSq) {
      bestDistSq = distSq;
      bestIdx = i;
    }
  }

  const resolved = names[bestIdx] ?? norm;
  if (LOOKUP_CACHE.size > 1024) {
    LOOKUP_CACHE.clear();
  }
  LOOKUP_CACHE.set(norm, resolved);
  return resolved;
}

/**
 * Reverse color lookup: resolves a typed color name (exact, prefix, word-start,
 * or substring match) against `color-name-list/bestof`.
 */
export function findColorByName(query: string): { name: string; hex: string } | null {
  const q = query.trim().toLowerCase().replace(/\s+/g, ' ');
  if (q.length < 2 || q.startsWith('#')) return null;

  const idx = getColorNameIndex();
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
