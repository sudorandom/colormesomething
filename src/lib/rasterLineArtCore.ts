import { extractPerceptualLineArtMask } from './photoLineArt';
import {
  extractBwInkField,
  vectorizeBinaryMaskToSvg,
  vectorizeBwRgbaToSvg,
} from './vectorizeLineArt';

export type VectorizeStage = 'analyzing' | 'tracing' | 'vectorizing';

export type VectorizePreset = 'auto' | 'photo' | 'sketch' | 'lineart';

export interface VectorizeTuning {
  preset: VectorizePreset;
  /** -100..+100 (0 = balanced). Higher picks up finer lines; lower simplifies busy backgrounds */
  detail: number;
  /** -2..+4 (0 = balanced). Negative thins heavy lines; positive bolds thin strokes */
  thickness: number;
  /** 0..100 (default 35). Higher removes more small dots, texture specks, and paper grain */
  cleanup: number;
  /** Hollows out large solid black filled areas into colorable outlines */
  hollowDarkFills: boolean;
}

export const VECTORIZE_PRESETS: Record<VectorizePreset, VectorizeTuning> = {
  auto: {
    preset: 'auto',
    detail: 0,
    thickness: 0,
    cleanup: 35,
    hollowDarkFills: false,
  },
  photo: {
    preset: 'photo',
    detail: -15,
    thickness: 1,
    cleanup: 50,
    hollowDarkFills: false,
  },
  sketch: {
    preset: 'sketch',
    detail: 18,
    thickness: 1,
    cleanup: 40,
    hollowDarkFills: false,
  },
  lineart: {
    preset: 'lineart',
    detail: 0,
    thickness: 0,
    cleanup: 20,
    hollowDarkFills: true,
  },
};

export const DEFAULT_VECTORIZE_TUNING: VectorizeTuning = VECTORIZE_PRESETS.auto;

export function isDefaultAutoTuning(tuning?: VectorizeTuning): boolean {
  if (!tuning) return true;
  return (
    tuning.preset === 'auto' &&
    tuning.detail === 0 &&
    tuning.thickness === 0 &&
    tuning.cleanup === 35 &&
    !tuning.hollowDarkFills
  );
}

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}

function rgbToHex(r: number, g: number, b: number): string {
  return `#${[r, g, b]
    .map((v) => clampByte(v).toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase()}`;
}

function rgbLuminance(r: number, g: number, b: number): number {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

function rgbSaturation(r: number, g: number, b: number): number {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max === 0) return 0;
  return (max - min) / max;
}

function pickDistinctPalette(
  entries: { rgb: [number, number, number]; weight: number }[],
  maxColors = 6,
): string[] {
  const sorted = [...entries].sort((a, b) => b.weight - a.weight);
  const picked: [number, number, number][] = [];
  for (const item of sorted) {
    if (picked.length >= maxColors) break;
    const tooClose = picked.some((p) => {
      const dr = p[0] - item.rgb[0];
      const dg = p[1] - item.rgb[1];
      const db = p[2] - item.rgb[2];
      return Math.sqrt(dr * dr + dg * dg + db * db) < 48;
    });
    if (tooClose) continue;
    picked.push(item.rgb);
  }
  return picked.map(([r, g, b]) => rgbToHex(r, g, b));
}

/**
 * Extracts a vivid palette from RGBA pixel data (used for colored PNG/JPEG imports).
 */
export function extractPaletteFromRgba(data: Uint8ClampedArray, maxColors = 6): string[] {
  const buckets = new Map<
    string,
    { rSum: number; gSum: number; bSum: number; count: number; satSum: number }
  >();
  const stride = Math.max(1, Math.floor(data.length / (4 * 36000)));

  for (let p = 0; p < data.length; p += 4 * stride) {
    const a = data[p + 3];
    if (a < 180) continue;
    const r = data[p];
    const g = data[p + 1];
    const b = data[p + 2];
    const lum = rgbLuminance(r, g, b);
    const sat = rgbSaturation(r, g, b);
    if (lum > 240 || lum < 36 || sat < 0.2) continue;

    // 4-bit quantization per channel to cluster flat color regions cleanly
    const key = `${r >> 4},${g >> 4},${b >> 4}`;
    const prev = buckets.get(key);
    if (prev) {
      prev.rSum += r;
      prev.gSum += g;
      prev.bSum += b;
      prev.count++;
      prev.satSum += sat;
    } else {
      buckets.set(key, { rSum: r, gSum: g, bSum: b, count: 1, satSum: sat });
    }
  }

  const entries = Array.from(buckets.values()).map((b) => ({
    rgb: [b.rSum / b.count, b.gSum / b.count, b.bSum / b.count] as [number, number, number],
    weight: b.count * (1 + (b.satSum / b.count) * 1.6),
  }));

  return pickDistinctPalette(entries, maxColors);
}

/**
 * Classifies whether a raster RGBA buffer is a colored/shaded photograph or illustration
 * (needs perceptual edge extraction) versus a black-and-white scan or photographed B&W drawing
 * on paper (best vectorized directly via local paper-normalized ink tracing).
 */
export function isShadedOrColoredRaster(rawData: Uint8ClampedArray): boolean {
  let opaqueCount = 0;
  let chromaticCount = 0;
  let midtoneCount = 0;
  let brightCount = 0;
  let sumChRG = 0;
  let sumChRB = 0;
  let sumChRG2 = 0;
  let sumChRB2 = 0;
  const lumBins = new Uint32Array(32);

  for (let i = 0; i < rawData.length; i += 16) {
    if (rawData[i + 3] < 128) continue;
    opaqueCount++;
    const r = rawData[i];
    const g = rawData[i + 1];
    const b = rawData[i + 2];
    const lum = rgbLuminance(r, g, b);
    const sat = rgbSaturation(r, g, b);
    if (sat > 0.22 && lum > 40 && lum < 238) {
      chromaticCount++;
    }
    if (lum >= 65 && lum <= 215) {
      midtoneCount++;
    }
    // Track luminance-invariant paper chromaticity on non-ink pixels so unevenly lit warm paper
    // has near-zero chromatic dispersion while pastel multi-colored objects have distinct hues.
    if (lum >= 70) {
      brightCount++;
      const chRG = (r - g) / lum;
      const chRB = (r - b) / lum;
      sumChRG += chRG;
      sumChRB += chRB;
      sumChRG2 += chRG * chRG;
      sumChRB2 += chRB * chRB;
    }
    const bin = Math.min(31, lum >> 3);
    lumBins[bin]++;
  }
  if (opaqueCount === 0) return false;

  const isCleanBwScan =
    chromaticCount / opaqueCount <= 0.04 && midtoneCount / opaqueCount <= 0.16;
  if (isCleanBwScan) return false;

  // Detect photographed B&W pen/pencil sketches on uniformly warm/cool or shadowed paper:
  // near-zero luminance-invariant hue variation + bright paper peak + clear dark ink minority + minimal mid-shading.
  if (brightCount > 16) {
    const meanRG = sumChRG / brightCount;
    const meanRB = sumChRB / brightCount;
    const stdChRG = Math.sqrt(Math.max(0, sumChRG2 / brightCount - meanRG * meanRG));
    const stdChRB = Math.sqrt(Math.max(0, sumChRB2 / brightCount - meanRB * meanRB));
    if (stdChRG <= 0.025 && stdChRB <= 0.032) {
      let cum = 0;
      let p50 = 0;
      let p90 = 0;
      const target50 = opaqueCount * 0.5;
      const target90 = opaqueCount * 0.9;
      for (let b = 0; b < 32; b++) {
        cum += lumBins[b];
        if (!p50 && cum >= target50) p50 = b * 8 + 4;
        if (!p90 && cum >= target90) {
          p90 = b * 8 + 4;
          break;
        }
      }

      if (p50 >= 150 && p90 >= 176) {
        let paperPixels = 0;
        let darkInkPixels = 0;
        let midShadingPixels = 0;
        const paperFloor = p50 - 38;
        const inkCeil = p50 - 72;
        for (let b = 0; b < 32; b++) {
          const binLum = b * 8 + 4;
          const count = lumBins[b];
          if (binLum >= paperFloor) paperPixels += count;
          else if (binLum <= inkCeil) darkInkPixels += count;
          else midShadingPixels += count;
        }
        const paperRatio = paperPixels / opaqueCount;
        const inkRatio = darkInkPixels / opaqueCount;
        const midRatio = midShadingPixels / opaqueCount;
        if (paperRatio >= 0.72 && inkRatio >= 0.01 && inkRatio <= 0.28 && midRatio <= 0.08) {
          return false;
        }
      }
    }
  }

  return true;
}

function dilateBinaryMask(mask: Uint8Array, w: number, h: number, passes: number): Uint8Array {
  let cur = mask;
  for (let pass = 0; pass < passes; pass++) {
    const next = new Uint8Array(cur);
    for (let y = 1; y < h - 1; y++) {
      const row = y * w;
      for (let x = 1; x < w - 1; x++) {
        const idx = row + x;
        if (cur[idx]) continue;
        // Cross neighborhood on odd passes, 8-connected on even passes for rounded stroke growth
        const hit =
          cur[idx - 1] ||
          cur[idx + 1] ||
          cur[idx - w] ||
          cur[idx + w] ||
          (pass % 2 === 1 &&
            (cur[idx - w - 1] || cur[idx - w + 1] || cur[idx + w - 1] || cur[idx + w + 1]));
        if (hit) next[idx] = 1;
      }
    }
    cur = next;
  }
  return cur;
}

/**
 * Gently thins thick strokes while preserving 1px-wide lines so thin outlines never vanish.
 */
function erodeBinaryMaskGentle(mask: Uint8Array, w: number, h: number, passes: number): Uint8Array {
  let cur = mask;
  for (let pass = 0; pass < passes; pass++) {
    const next = new Uint8Array(cur);
    for (let y = 1; y < h - 1; y++) {
      const row = y * w;
      for (let x = 1; x < w - 1; x++) {
        const idx = row + x;
        if (!cur[idx]) continue;
        const n4 = cur[idx - 1] + cur[idx + 1] + cur[idx - w] + cur[idx + w];
        const n8 =
          n4 +
          cur[idx - w - 1] +
          cur[idx - w + 1] +
          cur[idx + w - 1] +
          cur[idx + w + 1];
        // Only shave outer boundary pixels backed by a thick body (keep thin 1-2px lines intact)
        if (n4 === 3 && n8 >= 6) {
          next[idx] = 0;
        }
      }
    }
    cur = next;
  }
  return cur;
}

/**
 * Hollows out large solid dark regions (radius > wallPx from paper) into colorable outlines.
 */
function hollowBinaryMask(mask: Uint8Array, w: number, h: number): Uint8Array {
  const total = w * h;
  const dist = new Uint8Array(total);
  const maxWall = Math.max(3, Math.min(5, Math.round(Math.max(w, h) / 260)));
  // Compute approximate chessboard distance from white paper via iterative peels
  let frontier = new Uint8Array(mask);
  for (let step = 1; step <= maxWall; step++) {
    const next = new Uint8Array(total);
    for (let y = 1; y < h - 1; y++) {
      const row = y * w;
      for (let x = 1; x < w - 1; x++) {
        const idx = row + x;
        if (!frontier[idx]) continue;
        if (
          frontier[idx - 1] &&
          frontier[idx + 1] &&
          frontier[idx - w] &&
          frontier[idx + w] &&
          frontier[idx - w - 1] &&
          frontier[idx - w + 1] &&
          frontier[idx + w - 1] &&
          frontier[idx + w + 1]
        ) {
          next[idx] = 1;
          dist[idx] = step;
        }
      }
    }
    frontier = next;
  }

  const out = new Uint8Array(mask);
  for (let i = 0; i < total; i++) {
    if (dist[i] >= maxWall) {
      out[i] = 0;
    }
  }
  return out;
}

/**
 * Removes isolated ink specks and clutter islands whose connected component area falls below `minAreaPx`.
 * Uses a steep progressive curve so 15-35% gently removes dust while 65-100% aggressively strips
 * larger stray islands and background noise.
 */
function despeckleBinaryMask(mask: Uint8Array, w: number, h: number, cleanup: number): Uint8Array {
  const level = Math.max(0, Math.min(100, cleanup));
  if (level <= 0) return mask;
  const total = w * h;
  const scale = Math.max(0.45, Math.max(w, h) / 900);
  const t = level / 100;
  const t2 = t * t;
  const refArea = 24 * t + 140 * t2 + 1200 * t2 * t + 2636 * t2 * t2;
  const minAreaPx = Math.max(4, Math.round(refArea * scale * scale));
  const out = new Uint8Array(mask);
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);

  for (let start = 0; start < total; start++) {
    if (!mask[start] || visited[start]) continue;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    visited[start] = 1;
    while (head < tail) {
      const cur = queue[head++];
      const cx = cur % w;
      const cy = (cur - cx) / w;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = cy + dy;
        if (ny < 0 || ny >= h) continue;
        const nRow = ny * w;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = cx + dx;
          if (nx < 0 || nx >= w) continue;
          const nIdx = nRow + nx;
          if (mask[nIdx] && !visited[nIdx]) {
            visited[nIdx] = 1;
            queue[tail++] = nIdx;
          }
        }
      }
    }
    if (tail < minAreaPx) {
      for (let k = 0; k < tail; k++) {
        out[queue[k]] = 0;
      }
    }
  }
  return out;
}

export type AutoDetectedKind = 'bw-scan' | 'colored-lineart' | 'photo';

/**
 * Checks whether the central 76% of an image is a bright neutral paper sheet dominated by
 * thin strokes (pen, pencil, or colored markers on paper) rather than a solid 3D object or photo.
 * Solid objects on white studio backdrops (plush toys, Lego, snow) have high `solidCoreFrac` (> 0.30),
 * while thin-stroke drawings on paper have very low `solidCoreFrac` (<= 0.16).
 */
function isThinLineDrawingOnBrightPaper(
  rawData: Uint8ClampedArray,
  w: number,
  h: number,
): boolean {
  if (w < 48 || h < 48) return false;
  // Sample onto a compact ~180px grid for fast O(1)-cost morphology regardless of source size
  const scale = Math.min(1, 180 / Math.max(w, h));
  const gw = Math.max(32, Math.round(w * scale));
  const gh = Math.max(32, Math.round(h * scale));
  const lum = new Float32Array(gw * gh);
  const sat = new Float32Array(gw * gh);

  const x0 = Math.floor(gw * 0.12);
  const x1 = Math.ceil(gw * 0.88);
  const y0 = Math.floor(gh * 0.12);
  const y1 = Math.ceil(gh * 0.88);

  const lumHist = new Uint32Array(64);
  let centerOpaque = 0;
  let centerBright = 0;
  let chromaN = 0;
  let sumChRG = 0;
  let sumChRB = 0;
  let sumChRG2 = 0;
  let sumChRB2 = 0;

  for (let gy = 0; gy < gh; gy++) {
    const sy = Math.min(h - 1, Math.floor((gy / gh) * h));
    for (let gx = 0; gx < gw; gx++) {
      const sx = Math.min(w - 1, Math.floor((gx / gw) * w));
      const srcIdx = (sy * w + sx) * 4;
      const a = rawData[srcIdx + 3] / 255;
      const r = rawData[srcIdx] * a + 255 * (1 - a);
      const g = rawData[srcIdx + 1] * a + 255 * (1 - a);
      const b = rawData[srcIdx + 2] * a + 255 * (1 - a);
      const l = rgbLuminance(r, g, b);
      const s = rgbSaturation(r, g, b);
      const gIdx = gy * gw + gx;
      lum[gIdx] = l;
      sat[gIdx] = s;
      if (gx >= x0 && gx < x1 && gy >= y0 && gy < y1) {
        centerOpaque++;
        lumHist[Math.min(63, l >> 2)]++;
        if (l >= 145) centerBright++;
        if (l >= 60) {
          chromaN++;
          const chRG = (r - g) / l;
          const chRB = (r - b) / l;
          sumChRG += chRG;
          sumChRB += chRB;
          sumChRG2 += chRG * chRG;
          sumChRB2 += chRB * chRB;
        }
      }
    }
  }
  if (centerOpaque < 100) return false;

  // Estimate 80th percentile brightness of central paper region
  let cum = 0;
  let p80 = 200;
  const target80 = centerOpaque * 0.8;
  for (let b = 0; b < 64; b++) {
    cum += lumHist[b];
    if (cum >= target80) {
      p80 = b * 4 + 2;
      break;
    }
  }
  if (p80 < 182) return false;

  const nonPaper = new Uint8Array(gw * gh);
  let nonPaperCount = 0;
  let paperCount = 0;
  let strongInkCount = 0;
  for (let gy = y0; gy < y1; gy++) {
    const row = gy * gw;
    for (let gx = x0; gx < x1; gx++) {
      const idx = row + gx;
      if (lum[idx] < p80 - 65 || (sat[idx] > 0.35 && lum[idx] < p80 - 20)) {
        strongInkCount++;
      }
      if (lum[idx] < p80 - 28 || sat[idx] > 0.22) {
        nonPaper[idx] = 1;
        nonPaperCount++;
      } else {
        paperCount++;
      }
    }
  }

  // Require real ink/marker contrast against the paper; whisper-faint pencil sketches
  // trace much better through perceptual edge extraction than hard paper thresholding.
  const strongInkFrac = strongInkCount / centerOpaque;
  if (strongInkFrac < 0.02) {
    return false;
  }

  // Monochrome pen/ink sketch on bright paper photographed with a colored desk border
  // (central 76% has near-zero chromatic dispersion and mostly bright paper).
  if (chromaN > 40 && strongInkFrac >= 0.04 && centerBright / centerOpaque >= 0.55) {
    const meanRG = sumChRG / chromaN;
    const meanRB = sumChRB / chromaN;
    const stdChRG = Math.sqrt(Math.max(0, sumChRG2 / chromaN - meanRG * meanRG));
    const stdChRB = Math.sqrt(Math.max(0, sumChRB2 / chromaN - meanRB * meanRB));
    if (stdChRG <= 0.025 && stdChRB <= 0.032) {
      return true;
    }
  }

  const paperFrac = paperCount / centerOpaque;
  const nonPaperFrac = nonPaperCount / centerOpaque;
  if (paperFrac < 0.56 || nonPaperFrac < 0.012 || nonPaperFrac > 0.44) {
    return false;
  }

  const rad = Math.max(3, Math.round(Math.min(gw, gh) / 56));
  let solidInterior = 0;
  for (let gy = y0 + rad; gy < y1 - rad; gy++) {
    const row = gy * gw;
    for (let gx = x0 + rad; gx < x1 - rad; gx++) {
      const idx = row + gx;
      if (!nonPaper[idx]) continue;
      let allSolid = true;
      for (let d = 1; d <= rad; d++) {
        if (
          !nonPaper[idx - d] ||
          !nonPaper[idx + d] ||
          !nonPaper[idx - d * gw] ||
          !nonPaper[idx + d * gw]
        ) {
          allSolid = false;
          break;
        }
      }
      if (allSolid) solidInterior++;
    }
  }

  const solidCoreFrac = solidInterior / Math.max(1, nonPaperCount);
  return solidCoreFrac <= 0.16;
}

/**
 * Classifies a raster RGBA buffer for Auto mode:
 * - `'bw-scan'`: clean B&W scan or monochrome pen/pencil sketch on paper
 * - `'colored-lineart'`: colored marker/ink line drawing on bright paper (e.g. notebook doodles)
 * - `'photo'`: photograph, painted illustration, or solid 3D render needing perceptual edge extraction
 */
export function classifyRasterForAuto(
  rawData: Uint8ClampedArray,
  w?: number,
  h?: number,
): AutoDetectedKind {
  if (!isShadedOrColoredRaster(rawData)) {
    return 'bw-scan';
  }
  if (w && h && isThinLineDrawingOnBrightPaper(rawData, w, h)) {
    return 'colored-lineart';
  }
  return 'photo';
}

/**
 * Stage 1 of line-art mask extraction (depends only on source image, preset, detail, and crop).
 * Cached by the Import Studio so dragging Thickness, Cleanup, or Hollow Dark Fills updates in < 4ms.
 */
export function extractBaseLineArtMask(
  rawData: Uint8ClampedArray,
  w: number,
  h: number,
  options?: {
    isCroppedArt?: boolean;
    tuning?: Pick<VectorizeTuning, 'preset' | 'detail'>;
    cachedAutoKind?: AutoDetectedKind | null;
  },
): { baseMask: Uint8Array; autoKind: AutoDetectedKind | null } {
  const preset = options?.tuning?.preset ?? DEFAULT_VECTORIZE_TUNING.preset;
  const detail = options?.tuning?.detail ?? DEFAULT_VECTORIZE_TUNING.detail;
  const autoKind =
    preset === 'auto'
      ? (options?.cachedAutoKind ?? classifyRasterForAuto(rawData, w, h))
      : null;
  const usePerceptualEdges =
    preset === 'photo'
      ? true
      : preset === 'sketch' || preset === 'lineart'
        ? false
        : autoKind === 'photo';

  let baseMask: Uint8Array;
  if (usePerceptualEdges) {
    baseMask = extractPerceptualLineArtMask(rawData, w, h, {
      isCroppedArt: Boolean(options?.isCroppedArt) || preset === 'photo',
      detail,
    });
  } else {
    const field = extractBwInkField(rawData, w, h, detail);
    baseMask = new Uint8Array(w * h);
    const cutoff = preset === 'lineart' || autoKind === 'colored-lineart' ? 0.45 : 0.42;
    for (let i = 0; i < field.length; i++) {
      baseMask[i] = field[i] >= cutoff ? 1 : 0;
    }
  }

  return { baseMask, autoKind };
}

/**
 * Stage 2 of line-art mask extraction: fast post-processing (hollowing, despeckle, thickness).
 */
export function applyPostMaskTuning(
  baseMask: Uint8Array,
  w: number,
  h: number,
  tuning: VectorizeTuning,
  autoKind: AutoDetectedKind | null,
): Uint8Array {
  let mask = baseMask;
  const shouldHollow = tuning.hollowDarkFills || autoKind === 'colored-lineart';
  if (shouldHollow) {
    mask = hollowBinaryMask(mask, w, h);
  }
  const effectiveCleanup =
    isDefaultAutoTuning(tuning) && autoKind === 'colored-lineart'
      ? VECTORIZE_PRESETS.lineart.cleanup
      : isDefaultAutoTuning(tuning) && autoKind === 'bw-scan'
        ? 0
        : tuning.cleanup;
  if (effectiveCleanup > 0) {
    mask = despeckleBinaryMask(mask, w, h, effectiveCleanup);
  }
  const thickness = Math.max(-2, Math.min(4, Math.round(tuning.thickness)));
  if (thickness > 0) {
    mask = dilateBinaryMask(mask, w, h, thickness);
  } else if (thickness < 0) {
    mask = erodeBinaryMaskGentle(mask, w, h, -thickness);
  }
  return mask;
}

/**
 * Extracts a tuned binary ink mask (0 = paper, 1 = ink) from a raster RGBA buffer.
 * Used both for fast live preview rendering in the Import Studio and for final SVG vectorization.
 */
export function extractTunedLineArtMask(
  rawData: Uint8ClampedArray,
  w: number,
  h: number,
  options?: {
    isCroppedArt?: boolean;
    tuning?: VectorizeTuning;
  },
): Uint8Array {
  const tuning = options?.tuning ?? DEFAULT_VECTORIZE_TUNING;
  const { baseMask, autoKind } = extractBaseLineArtMask(rawData, w, h, {
    isCroppedArt: options?.isCroppedArt,
    tuning,
  });
  return applyPostMaskTuning(baseMask, w, h, tuning, autoKind);
}

/**
 * Pure worker-safe raster RGBA to coloring-page SVG vectorization pipeline.
 */
export function vectorizeRasterRgbaToLineArt(
  rawData: Uint8ClampedArray,
  w: number,
  h: number,
  options?: {
    isCroppedArt?: boolean;
    tuning?: VectorizeTuning;
    onStage?: (stage: VectorizeStage) => void;
  },
): { svg: string; suggestedColors: string[] } {
  options?.onStage?.('analyzing');
  const suggestedColors = extractPaletteFromRgba(rawData, 6);

  if (isDefaultAutoTuning(options?.tuning)) {
    const autoKind = classifyRasterForAuto(rawData, w, h);
    if (autoKind === 'bw-scan') {
      options?.onStage?.('vectorizing');
      return {
        svg: vectorizeBwRgbaToSvg(rawData, w, h),
        suggestedColors,
      };
    }

    if (autoKind === 'colored-lineart') {
      options?.onStage?.('tracing');
      const finalMask = extractTunedLineArtMask(rawData, w, h, {
        isCroppedArt: Boolean(options?.isCroppedArt),
        tuning: VECTORIZE_PRESETS.lineart,
      });
      options?.onStage?.('vectorizing');
      return {
        svg: vectorizeBinaryMaskToSvg(finalMask, w, h),
        suggestedColors,
      };
    }

    options?.onStage?.('tracing');
    const finalMask = extractPerceptualLineArtMask(rawData, w, h, {
      isCroppedArt: Boolean(options?.isCroppedArt),
    });

    options?.onStage?.('vectorizing');
    return {
      svg: vectorizeBinaryMaskToSvg(finalMask, w, h),
      suggestedColors,
    };
  }

  options?.onStage?.('tracing');
  const finalMask = extractTunedLineArtMask(rawData, w, h, {
    isCroppedArt: Boolean(options?.isCroppedArt),
    tuning: options?.tuning,
  });

  options?.onStage?.('vectorizing');
  return {
    svg: vectorizeBinaryMaskToSvg(finalMask, w, h),
    suggestedColors,
  };
}
