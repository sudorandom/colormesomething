export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

export interface HsvColor {
  h: number; // 0..360
  s: number; // 0..100
  v: number; // 0..100
}

export interface HslColor {
  h: number; // 0..360
  s: number; // 0..100
  l: number; // 0..100
}

export type ColorHarmonyRelationKey =
  | 'warmCoralAccent'
  | 'complementaryTeal'
  | 'warmApricot'
  | 'complementaryCobalt'
  | 'goldenHighlight'
  | 'complementaryViolet'
  | 'freshSage'
  | 'roseAccent'
  | 'complementary180'
  | 'directComplement180'
  | 'splitCompPlus'
  | 'splitCompMinus'
  | 'hueWheelBalance'
  | 'triadicPlus'
  | 'triadicMinus'
  | 'tetradicPlus'
  | 'tetradicMinus'
  | 'analogousPlus'
  | 'analogousMinus'
  | 'lightCompTint'
  | 'deepCompShade'
  | 'softBalanceTint'
  | 'richBalanceShade'
  | 'deepComplementShade'
  | 'lightComplementTint';

export interface ColorSuggestion {
  hex: string;
  relation: string;
  relationKey?: ColorHarmonyRelationKey;
}

export function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export function normalizeHex(hex: string): string {
  const clean = hex.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(clean)) {
    const r = clean[0] + clean[0];
    const g = clean[1] + clean[1];
    const b = clean[2] + clean[2];
    return `#${(r + g + b).toUpperCase()}`;
  }
  if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    return `#${clean.toUpperCase()}`;
  }
  return '#E63946';
}

export function isValidHex(hex: string): boolean {
  return /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(hex.trim());
}

export function hexToRgb(hex: string): RgbColor {
  const normalized = normalizeHex(hex).slice(1);
  return {
    r: parseInt(normalized.slice(0, 2), 16),
    g: parseInt(normalized.slice(2, 4), 16),
    b: parseInt(normalized.slice(4, 6), 16),
  };
}

export function rgbToHex(r: number, g: number, b: number): string {
  const toByte = (n: number) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');
  return `#${toByte(r)}${toByte(g)}${toByte(b)}`.toUpperCase();
}

export function rgbToHsv(r: number, g: number, b: number): HsvColor {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;

  let h = 0;
  if (d !== 0) {
    if (max === rn) {
      h = 60 * (((gn - bn) / d) % 6);
    } else if (max === gn) {
      h = 60 * ((bn - rn) / d + 2);
    } else {
      h = 60 * ((rn - gn) / d + 4);
    }
  }
  if (h < 0) h += 360;

  const s = max === 0 ? 0 : (d / max) * 100;
  const v = max * 100;
  return { h, s, v };
}

export function hsvToRgb(h: number, s: number, v: number): RgbColor {
  const hn = ((h % 360) + 360) % 360;
  const sn = clamp(s, 0, 100) / 100;
  const vn = clamp(v, 0, 100) / 100;

  const c = vn * sn;
  const x = c * (1 - Math.abs(((hn / 60) % 2) - 1));
  const m = vn - c;

  let rp = 0;
  let gp = 0;
  let bp = 0;

  if (hn < 60) [rp, gp, bp] = [c, x, 0];
  else if (hn < 120) [rp, gp, bp] = [x, c, 0];
  else if (hn < 180) [rp, gp, bp] = [0, c, x];
  else if (hn < 240) [rp, gp, bp] = [0, x, c];
  else if (hn < 300) [rp, gp, bp] = [x, 0, c];
  else [rp, gp, bp] = [c, 0, x];

  return {
    r: Math.round((rp + m) * 255),
    g: Math.round((gp + m) * 255),
    b: Math.round((bp + m) * 255),
  };
}

export function rgbToHsl(r: number, g: number, b: number): HslColor {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  const l = (max + min) / 2;

  let h = 0;
  let s = 0;
  if (d !== 0) {
    s = d / (1 - Math.abs(2 * l - 1));
    if (max === rn) {
      h = 60 * (((gn - bn) / d) % 6);
    } else if (max === gn) {
      h = 60 * ((bn - rn) / d + 2);
    } else {
      h = 60 * ((rn - gn) / d + 4);
    }
  }
  if (h < 0) h += 360;

  return { h, s: s * 100, l: l * 100 };
}

export function hslToRgb(h: number, s: number, l: number): RgbColor {
  const hn = ((h % 360) + 360) % 360;
  const sn = clamp(s, 0, 100) / 100;
  const ln = clamp(l, 0, 100) / 100;

  const c = (1 - Math.abs(2 * ln - 1)) * sn;
  const x = c * (1 - Math.abs(((hn / 60) % 2) - 1));
  const m = ln - c / 2;

  let rp = 0;
  let gp = 0;
  let bp = 0;

  if (hn < 60) [rp, gp, bp] = [c, x, 0];
  else if (hn < 120) [rp, gp, bp] = [x, c, 0];
  else if (hn < 180) [rp, gp, bp] = [0, c, x];
  else if (hn < 240) [rp, gp, bp] = [0, x, c];
  else if (hn < 300) [rp, gp, bp] = [x, 0, c];
  else [rp, gp, bp] = [c, 0, x];

  return {
    r: Math.round((rp + m) * 255),
    g: Math.round((gp + m) * 255),
    b: Math.round((bp + m) * 255),
  };
}

export function hexToHsv(hex: string): HsvColor {
  const { r, g, b } = hexToRgb(hex);
  return rgbToHsv(r, g, b);
}

export function hsvToHex(h: number, s: number, v: number): string {
  const { r, g, b } = hsvToRgb(h, s, v);
  return rgbToHex(r, g, b);
}

export function hexToHsl(hex: string): HslColor {
  const { r, g, b } = hexToRgb(hex);
  return rgbToHsl(r, g, b);
}

export function hslToHex(h: number, s: number, l: number): string {
  const { r, g, b } = hslToRgb(h, s, l);
  return rgbToHex(r, g, b);
}

export function isLightColor(hex: string): boolean {
  const { r, g, b } = hexToRgb(hex);
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum > 0.72;
}

/**
 * Redmean perceptual RGB distance in [0, ~765].
 */
export function colorDistance(hexA: string, hexB: string): number {
  const a = hexToRgb(hexA);
  const b = hexToRgb(hexB);
  const rMean = (a.r + b.r) / 2;
  const dr = a.r - b.r;
  const dg = a.g - b.g;
  const db = a.b - b.b;
  return Math.sqrt(
    (2 + rMean / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rMean) / 256) * db * db,
  );
}

function wrapHue(h: number): number {
  return ((h % 360) + 360) % 360;
}

/**
 * Finds the midpoint of the largest empty angular gap around the 360-degree hue circle.
 */
function findLargestHueGapMidpoint(hues: number[]): number {
  if (hues.length === 0) return 180;
  const sorted = [...hues].map(wrapHue).sort((a, b) => a - b);
  let bestGap = -1;
  let bestMid = wrapHue(sorted[0] + 180);
  for (let i = 0; i < sorted.length; i++) {
    const curr = sorted[i];
    const next = i + 1 < sorted.length ? sorted[i + 1] : sorted[0] + 360;
    const gap = next - curr;
    if (gap > bestGap) {
      bestGap = gap;
      bestMid = wrapHue(curr + gap / 2);
    }
  }
  return bestMid;
}

const NEUTRAL_FALLBACK_SUGGESTIONS: ColorSuggestion[] = [
  { hex: '#E63946', relation: 'Warm coral accent', relationKey: 'warmCoralAccent' },
  { hex: '#2A9D8F', relation: 'Complementary teal', relationKey: 'complementaryTeal' },
  { hex: '#F4A261', relation: 'Warm apricot', relationKey: 'warmApricot' },
  { hex: '#3A86FF', relation: 'Complementary cobalt', relationKey: 'complementaryCobalt' },
  { hex: '#E9C46A', relation: 'Golden highlight', relationKey: 'goldenHighlight' },
  { hex: '#8338EC', relation: 'Complementary violet', relationKey: 'complementaryViolet' },
  { hex: '#52B788', relation: 'Fresh sage', relationKey: 'freshSage' },
  { hex: '#FF6B9D', relation: 'Rose accent', relationKey: 'roseAccent' },
];

/**
 * Computes mathematically complementary new color suggestions derived from a set of source colors
 * (e.g., the existing palette, colors painted on the picture, or both combined).
 *
 * Uses circular-mean hue opposition (180°), per-color direct complements, split-complements (±150°),
 * triadic (±120°), largest hue-gap bisection, and contrasting tints/shades, then filters by
 * perceptual distance so every suggestion is distinct from `excludeColors` and each other.
 */
export function suggestComplementaryColors(
  sourceColors: readonly string[],
  options?: {
    excludeColors?: readonly string[];
    count?: number;
  },
): ColorSuggestion[] {
  const count = Math.max(1, options?.count ?? 8);
  const normalizedSources = Array.from(
    new Set(sourceColors.filter((c) => isValidHex(c)).map((c) => normalizeHex(c))),
  );
  const excludeSet = Array.from(
    new Set(
      [...(options?.excludeColors ?? normalizedSources)]
        .filter((c) => isValidHex(c))
        .map((c) => normalizeHex(c)),
    ),
  );

  const chromatic = normalizedSources
    .map((hex) => ({ hex, hsl: hexToHsl(hex) }))
    .filter(({ hsl }) => hsl.s >= 12 && hsl.l >= 8 && hsl.l <= 94);

  const candidates: ColorSuggestion[] = [];

  if (chromatic.length === 0) {
    candidates.push(...NEUTRAL_FALLBACK_SUGGESTIONS);
  } else {
    // Chroma-weighted circular mean hue of the source colors
    let sumCos = 0;
    let sumSin = 0;
    let sumS = 0;
    let sumL = 0;
    let totalW = 0;

    for (let i = 0; i < chromatic.length; i++) {
      const { hsl } = chromatic[i];
      // Earlier entries (e.g. most-used colors on the picture) get slightly higher weight
      const orderWeight = 1 / (1 + i * 0.18);
      const chromaWeight = (hsl.s / 100) * (1 - Math.abs(2 * (hsl.l / 100) - 1) * 0.6);
      const w = Math.max(0.15, chromaWeight) * orderWeight;
      const rad = (hsl.h * Math.PI) / 180;
      sumCos += Math.cos(rad) * w;
      sumSin += Math.sin(rad) * w;
      sumS += hsl.s * w;
      sumL += hsl.l * w;
      totalW += w;
    }

    const meanHue =
      Math.hypot(sumCos, sumSin) > 0.05
        ? wrapHue((Math.atan2(sumSin, sumCos) * 180) / Math.PI)
        : chromatic[0].hsl.h;
    const baseS = clamp(sumS / Math.max(0.01, totalW), 48, 86);
    const baseL = clamp(sumL / Math.max(0.01, totalW), 38, 66);

    const pushCandidate = (
      h: number,
      s: number,
      l: number,
      relation: string,
      relationKey: ColorHarmonyRelationKey,
    ) => {
      candidates.push({
        hex: hslToHex(wrapHue(h), clamp(s, 22, 92), clamp(l, 22, 84)),
        relation,
        relationKey,
      });
    };

    // 1. Direct mathematical opposite of the overall color balance (180°)
    pushCandidate(meanHue + 180, baseS, baseL, 'Complementary (180°)', 'complementary180');

    // 2. Direct complements (180°) of the top individual colors
    for (let i = 0; i < Math.min(3, chromatic.length); i++) {
      const { hsl } = chromatic[i];
      const compS = clamp(hsl.s, 45, 88);
      const compL = clamp(hsl.l, 34, 68);
      pushCandidate(hsl.h + 180, compS, compL, 'Direct complement (180°)', 'directComplement180');
    }

    // 3. Split-complementary pair (±150° from mean hue)
    pushCandidate(meanHue + 150, baseS, clamp(baseL + 4, 38, 70), 'Split-complementary (+150°)', 'splitCompPlus');
    pushCandidate(meanHue + 210, baseS, clamp(baseL - 4, 34, 66), 'Split-complementary (−150°)', 'splitCompMinus');

    // 4. Largest hue-wheel gap midpoint (fills the missing chromatic region)
    const gapMid = findLargestHueGapMidpoint(chromatic.map((c) => c.hsl.h));
    pushCandidate(gapMid, clamp(baseS + 4, 52, 88), baseL, 'Hue-wheel balance', 'hueWheelBalance');

    // 5. Triadic pair (±120°)
    pushCandidate(meanHue + 120, baseS, baseL, 'Triadic (+120°)', 'triadicPlus');
    pushCandidate(meanHue + 240, baseS, baseL, 'Triadic (−120°)', 'triadicMinus');

    // 6. Tetradic orthogonal accents (±90°)
    pushCandidate(meanHue + 90, clamp(baseS - 4, 44, 82), clamp(baseL + 6, 40, 72), 'Tetradic (+90°)', 'tetradicPlus');
    pushCandidate(meanHue + 270, clamp(baseS - 4, 44, 82), clamp(baseL - 6, 32, 64), 'Tetradic (−90°)', 'tetradicMinus');

    // 7. Value-contrasting tint & shade of the complement and split-complements
    pushCandidate(meanHue + 180, clamp(baseS - 12, 36, 76), clamp(baseL + 22, 68, 84), 'Light complementary tint', 'lightCompTint');
    pushCandidate(meanHue + 180, clamp(baseS + 6, 46, 86), clamp(baseL - 20, 22, 36), 'Deep complementary shade', 'deepCompShade');
    pushCandidate(gapMid, clamp(baseS - 10, 38, 78), clamp(baseL + 20, 66, 82), 'Soft balance tint', 'softBalanceTint');
    pushCandidate(gapMid, clamp(baseS + 4, 48, 86), clamp(baseL - 18, 24, 38), 'Rich balance shade', 'richBalanceShade');
  }

  // Pick distinct suggestions using staged perceptual distance thresholds
  const picked: ColorSuggestion[] = [];
  const thresholds = [
    { fromExisting: 58, fromPicked: 54 },
    { fromExisting: 36, fromPicked: 38 },
    { fromExisting: 16, fromPicked: 22 },
  ];

  for (const { fromExisting, fromPicked } of thresholds) {
    for (const cand of candidates) {
      if (picked.length >= count) break;
      if (picked.some((p) => p.hex === cand.hex)) continue;
      if (excludeSet.some((ex) => colorDistance(ex, cand.hex) < fromExisting)) continue;
      if (picked.some((p) => colorDistance(p.hex, cand.hex) < fromPicked)) continue;
      picked.push(cand);
    }
    if (picked.length >= count) break;
  }

  return picked;
}

/**
 * Generates live mathematical harmonies for a single active color (complementary,
 * split-complementary, triadic, analogous, plus contrasting tint & shade).
 */
export function getHarmoniesForColor(hex: string): ColorSuggestion[] {
  const norm = normalizeHex(hex);
  const { h, s, l } = hexToHsl(norm);

  if (s < 10) {
    return NEUTRAL_FALLBACK_SUGGESTIONS;
  }

  const baseS = clamp(s, 35, 92);
  const baseL = clamp(l, 28, 72);

  const raw: ColorSuggestion[] = [
    { hex: hslToHex(wrapHue(h + 180), baseS, baseL), relation: 'Complementary (180°)', relationKey: 'complementary180' },
    { hex: hslToHex(wrapHue(h + 150), baseS, baseL), relation: 'Split-complementary (+150°)', relationKey: 'splitCompPlus' },
    { hex: hslToHex(wrapHue(h + 210), baseS, baseL), relation: 'Split-complementary (−150°)', relationKey: 'splitCompMinus' },
    { hex: hslToHex(wrapHue(h + 120), baseS, baseL), relation: 'Triadic (+120°)', relationKey: 'triadicPlus' },
    { hex: hslToHex(wrapHue(h + 240), baseS, baseL), relation: 'Triadic (−120°)', relationKey: 'triadicMinus' },
    { hex: hslToHex(wrapHue(h + 30), baseS, baseL), relation: 'Analogous (+30°)', relationKey: 'analogousPlus' },
    { hex: hslToHex(wrapHue(h - 30), baseS, baseL), relation: 'Analogous (−30°)', relationKey: 'analogousMinus' },
    {
      hex: hslToHex(wrapHue(h + 180), clamp(baseS - 12, 30, 80), l > 52 ? clamp(l - 24, 22, 42) : clamp(l + 24, 66, 84)),
      relation: l > 52 ? 'Deep complement shade' : 'Light complement tint',
      relationKey: l > 52 ? 'deepComplementShade' : 'lightComplementTint',
    },
  ];

  const seen = new Set<string>();
  return raw.filter((item) => {
    if (seen.has(item.hex)) return false;
    seen.add(item.hex);
    return true;
  });
}

/**
 * Curated 10-column x 7-row iPadOS-style quick swatch grid (neutral ramp + 6 lightness rows across 10 hues).
 */
export const COLOR_PICKER_GRID: readonly string[] = (() => {
  const neutrals = [
    '#FFFFFF',
    '#E5E5EA',
    '#C7C7CC',
    '#AEAEB2',
    '#8E8E93',
    '#636366',
    '#48484A',
    '#3A3A3C',
    '#2C2C2E',
    '#1C1C1E',
  ];
  const hues = [0, 26, 48, 86, 142, 184, 212, 246, 286, 330];
  const rows: Array<{ s: number; l: number }> = [
    { s: 88, l: 84 },
    { s: 88, l: 70 },
    { s: 86, l: 56 },
    { s: 80, l: 44 },
    { s: 72, l: 33 },
    { s: 58, l: 23 },
  ];
  const grid = [...neutrals];
  for (const row of rows) {
    for (const h of hues) {
      grid.push(hslToHex(h, row.s, row.l));
    }
  }
  return grid;
})();

export type ColorPickerMode = 'spectrum' | 'grid' | 'sliders' | 'suggested';
export type ColorSuggestionSource = 'auto' | 'palette' | 'page' | 'color';

export interface ColorPickerPrefs {
  mode: ColorPickerMode;
  suggestionSource: ColorSuggestionSource;
}

export const COLOR_PICKER_PREFS_STORAGE_KEY = 'color-me-something-color-picker-v1';

export const DEFAULT_COLOR_PICKER_PREFS: ColorPickerPrefs = {
  mode: 'grid',
  suggestionSource: 'auto',
};

let lastColorPickerPrefs: ColorPickerPrefs = { ...DEFAULT_COLOR_PICKER_PREFS };

export function parseColorPickerPrefs(raw: string | null | undefined): ColorPickerPrefs {
  if (!raw) return { ...DEFAULT_COLOR_PICKER_PREFS };
  try {
    const parsed = JSON.parse(raw) as Partial<ColorPickerPrefs>;
    const mode: ColorPickerMode =
      parsed.mode === 'spectrum' ||
      parsed.mode === 'grid' ||
      parsed.mode === 'sliders' ||
      parsed.mode === 'suggested'
        ? parsed.mode
        : DEFAULT_COLOR_PICKER_PREFS.mode;
    const suggestionSource: ColorSuggestionSource =
      parsed.suggestionSource === 'auto' ||
      parsed.suggestionSource === 'palette' ||
      parsed.suggestionSource === 'page' ||
      parsed.suggestionSource === 'color'
        ? parsed.suggestionSource
        : DEFAULT_COLOR_PICKER_PREFS.suggestionSource;
    return { mode, suggestionSource };
  } catch {
    return { ...DEFAULT_COLOR_PICKER_PREFS };
  }
}

export function readStoredColorPickerPrefs(): ColorPickerPrefs {
  if (typeof window === 'undefined') return { ...lastColorPickerPrefs };
  try {
    const raw = window.localStorage.getItem(COLOR_PICKER_PREFS_STORAGE_KEY);
    if (raw) {
      const parsed = parseColorPickerPrefs(raw);
      lastColorPickerPrefs = parsed;
      return parsed;
    }
  } catch {
    // Ignore storage read errors and fall back to in-memory session prefs
  }
  return { ...lastColorPickerPrefs };
}

export function writeStoredColorPickerPrefs(prefs: ColorPickerPrefs): void {
  lastColorPickerPrefs = { ...prefs };
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(COLOR_PICKER_PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota errors
  }
}

/**
 * Elliptical-grid bijection from HSV saturation/brightness (0..100) into the unit disc (u^2 + v^2 <= 1).
 * Keeps pure white at top-left, pure vivid hue at top-right, and pure black along the bottom rim.
 */
export function svToDisc(s: number, v: number): { u: number; v: number } {
  const sx = clamp(s / 50 - 1, -1, 1);
  const sy = clamp((1 - v / 100) * 2 - 1, -1, 1);
  return {
    u: sx * Math.sqrt(Math.max(0, 1 - 0.5 * sy * sy)),
    v: sy * Math.sqrt(Math.max(0, 1 - 0.5 * sx * sx)),
  };
}

/**
 * Exact inverse of svToDisc: maps any unit-disc coordinate (clamped to radius 1) back to HSV (0..100).
 */
export function discToSv(rawU: number, rawV: number): { s: number; v: number } {
  let u = rawU;
  let v = rawV;
  const r2 = u * u + v * v;
  if (r2 > 1) {
    const invR = 1 / Math.sqrt(r2);
    u *= invR;
    v *= invR;
  }
  const u2 = u * u;
  const v2 = v * v;
  const twoSqrt2 = 2 * Math.SQRT2;
  const sx =
    0.5 *
    (Math.sqrt(Math.max(0, 2 + u2 - v2 + twoSqrt2 * u)) -
      Math.sqrt(Math.max(0, 2 + u2 - v2 - twoSqrt2 * u)));
  const sy =
    0.5 *
    (Math.sqrt(Math.max(0, 2 - u2 + v2 + twoSqrt2 * v)) -
      Math.sqrt(Math.max(0, 2 - u2 + v2 - twoSqrt2 * v)));
  return {
    s: clamp((sx + 1) * 50, 0, 100),
    v: clamp((1 - (sy + 1) * 0.5) * 100, 0, 100),
  };
}

/**
 * Maps a hue angle in degrees (0 = red at 12 o'clock, clockwise) onto a circle of given radius.
 */
export function hueToRingPoint(hueDeg: number, radius: number): { x: number; y: number } {
  const rad = ((hueDeg - 90) * Math.PI) / 180;
  return {
    x: Math.cos(rad) * radius,
    y: Math.sin(rad) * radius,
  };
}

/**
 * Maps a pointer offset (dx, dy) from disc center to hue angle in degrees (0..360, red at 12 o'clock).
 */
export function ringPointToHue(dx: number, dy: number): number {
  const deg = (Math.atan2(dy, dx) * 180) / Math.PI + 90;
  return ((deg % 360) + 360) % 360;
}

export interface OklchColor {
  L: number; // 0..1 perceptual lightness
  C: number; // ~0..0.37 perceptual chroma
  h: number; // 0..360 perceptual hue angle
}

function srgbByteToLinear(channel: number): number {
  const c = clamp(channel, 0, 255) / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/**
 * Converts sRGB bytes to OKLCH (Björn Ottosson's perceptually uniform color space),
 * where hue angles are evenly spaced (e.g. Orange vs Yellow is ~28 deg instead of
 * HSL's compressed ~13 deg).
 */
export function rgbToOklch(r: number, g: number, b: number): OklchColor {
  const lr = srgbByteToLinear(r);
  const lg = srgbByteToLinear(g);
  const lb = srgbByteToLinear(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  const L = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
  const bb = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
  const C = Math.hypot(a, bb);
  const h = ((Math.atan2(bb, a) * 180) / Math.PI + 360) % 360;
  return { L, C, h };
}

export function hexToOklch(hex: string): OklchColor {
  const { r, g, b } = hexToRgb(hex);
  return rgbToOklch(r, g, b);
}

/**
 * Thresholds defining when two colors count as "similar shades of the same color":
 * - Chromatic colors: OKLCH perceptual hue within 22 deg and HSL saturation within 32 pts
 *   (covers the full brightness radial arc while keeping neighboring hues like red/orange,
 *   orange/yellow, cyan/blue, and muted vs vivid tones distinct).
 * - Neutral / achromatic colors (HSL saturation < 12%, OKLCH chroma < 0.025, or extreme
 *   near-black/near-white OKLCH L <= 0.08 / >= 0.97): OKLCH lightness within 0.22 (so
 *   near-identical grays collapse while black, mid-gray, and white remain distinct).
 */
export const SIMILAR_SHADE_HUE_THRESHOLD_DEG = 22;
export const SIMILAR_SHADE_SAT_THRESHOLD = 32;
export const SIMILAR_SHADE_NEUTRAL_SAT_MAX = 12;
export const SIMILAR_SHADE_NEUTRAL_CHROMA_MAX = 0.025;
export const SIMILAR_SHADE_NEUTRAL_LIGHTNESS_THRESHOLD = 0.22;

export const DOCK_RECENT_SIMILAR_SHADE_CAP = 1;
export const FULL_PICKER_RECENT_SIMILAR_SHADE_CAP = 3;

export function areSimilarColorShades(hexA: string, hexB: string): boolean {
  const normA = normalizeHex(hexA);
  const normB = normalizeHex(hexB);
  if (normA === normB) return true;

  const hslA = hexToHsl(normA);
  const hslB = hexToHsl(normB);
  const okA = hexToOklch(normA);
  const okB = hexToOklch(normB);

  const aNeutral =
    hslA.s < SIMILAR_SHADE_NEUTRAL_SAT_MAX ||
    okA.C < SIMILAR_SHADE_NEUTRAL_CHROMA_MAX ||
    okA.L <= 0.08 ||
    okA.L >= 0.97;
  const bNeutral =
    hslB.s < SIMILAR_SHADE_NEUTRAL_SAT_MAX ||
    okB.C < SIMILAR_SHADE_NEUTRAL_CHROMA_MAX ||
    okB.L <= 0.08 ||
    okB.L >= 0.97;

  if (aNeutral || bNeutral) {
    if (!aNeutral || !bNeutral) return false;
    return Math.abs(okA.L - okB.L) <= SIMILAR_SHADE_NEUTRAL_LIGHTNESS_THRESHOLD;
  }

  const rawHueDiff = Math.abs(okA.h - okB.h);
  const hueDiff = Math.min(rawHueDiff, 360 - rawHueDiff);
  if (hueDiff > SIMILAR_SHADE_HUE_THRESHOLD_DEG) return false;

  return Math.abs(hslA.s - hslB.s) <= SIMILAR_SHADE_SAT_THRESHOLD;
}

function countSimilarShades(list: readonly string[], candidate: string): number {
  let count = 0;
  for (let i = 0; i < list.length; i++) {
    if (areSimilarColorShades(list[i], candidate)) {
      count += 1;
    }
  }
  return count;
}

/**
 * Builds an auto-populated, deduplicated swatch tray combining recent colors,
 * colors already used on the page, and the sheet's curated palette, capping how many
 * similar shades of the same color can appear (defaults to 3 for the full color picker).
 */
export function buildAutoPaletteSwatches(
  recentColors: readonly string[],
  sheetPalette: readonly string[],
  pictureColors: readonly string[] = [],
  maxCount = 12,
  maxSimilarShades = FULL_PICKER_RECENT_SIMILAR_SHADE_CAP,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (list: readonly string[]) => {
    for (const raw of list) {
      if (out.length >= maxCount) return;
      if (!raw || !isValidHex(raw)) continue;
      const norm = normalizeHex(raw);
      if (seen.has(norm)) continue;
      if (maxSimilarShades > 0 && countSimilarShades(out, norm) >= maxSimilarShades) {
        continue;
      }
      seen.add(norm);
      out.push(norm);
    }
  };
  push(recentColors);
  push(pictureColors);
  push(sheetPalette);
  return out;
}

/**
 * Builds up to `maxCount` deduplicated recent color swatches for the floating dock,
 * excluding the currently active color (which is already shown in the Color Wheel)
 * and capping similar shades of the same color (defaults to 1 across the quick palette,
 * including the active color in the wheel).
 */
export function buildDockRecentColors(
  activeColor: string,
  recentColors: readonly string[],
  pictureColors: readonly string[] = [],
  sheetPalette: readonly string[] = [],
  maxCount = 4,
  maxSimilarShades = DOCK_RECENT_SIMILAR_SHADE_CAP,
): string[] {
  const seen = new Set<string>();
  const accepted: string[] = [];
  if (activeColor && isValidHex(activeColor)) {
    const normActive = normalizeHex(activeColor);
    seen.add(normActive);
    accepted.push(normActive);
  }
  const out: string[] = [];
  const push = (list: readonly string[]) => {
    for (const raw of list) {
      if (out.length >= maxCount) return;
      if (!raw || !isValidHex(raw)) continue;
      const norm = normalizeHex(raw);
      if (seen.has(norm)) continue;
      if (maxSimilarShades > 0 && countSimilarShades(accepted, norm) >= maxSimilarShades) {
        continue;
      }
      seen.add(norm);
      accepted.push(norm);
      out.push(norm);
    }
  };
  push(recentColors);
  push(pictureColors);
  push(sheetPalette);
  return out;
}
