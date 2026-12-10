import type { PreparedLineArt } from './lineArt';

const EDT_INF = 1e12;
const TRACE_GUIDE_RGB: readonly [number, number, number] = [37, 99, 235];
const TRACE_MIN_HALF_WIDTH = 0.8;
const TRACE_AA_HALF = 0.75;

export interface TraceGuideSdf {
  width: number;
  height: number;
  origAlpha: Uint8Array;
  sdf: Float32Array;
  ridgeDist: Float32Array;
}

function edt1d(
  f: Float32Array,
  n: number,
  d: Float32Array,
  v: Int32Array,
  z: Float32Array,
): void {
  let k = 0;
  v[0] = 0;
  z[0] = -EDT_INF;
  z[1] = EDT_INF;
  for (let q = 1; q < n; q++) {
    let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (k > 0 && s <= z[k]) {
      k--;
      s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = EDT_INF;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    const diff = q - v[k];
    d[q] = diff * diff + f[v[k]];
  }
}

function edt2d(
  grid: Float32Array,
  width: number,
  height: number,
  temp: Float32Array,
  out: Float32Array,
  f: Float32Array,
  d: Float32Array,
  v: Int32Array,
  z: Float32Array,
): void {
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) {
      f[y] = grid[y * width + x];
    }
    edt1d(f, height, d, v, z);
    for (let y = 0; y < height; y++) {
      temp[y * width + x] = d[y];
    }
  }
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      f[x] = temp[row + x];
    }
    edt1d(f, width, d, v, z);
    for (let x = 0; x < width; x++) {
      out[row + x] = Math.sqrt(d[x]);
    }
  }
}

/**
 * Computes a signed Euclidean distance field (negative inside ink, positive outside)
 * plus a medial-axis centerline distance map so Trace guide strokes can grow smoothly
 * or shrink cleanly without ever erasing thin detail hairlines.
 */
export function computeTraceGuideSdf(
  origAlpha: Uint8Array,
  width: number,
  height: number,
): TraceGuideSdf {
  const total = width * height;
  const maxDim = Math.max(width, height);
  const f = new Float32Array(maxDim);
  const d = new Float32Array(maxDim);
  const v = new Int32Array(maxDim);
  const z = new Float32Array(maxDim + 1);
  const grid = new Float32Array(total);
  const temp = new Float32Array(total);
  const outsideDist = new Float32Array(total);
  const insideDist = new Float32Array(total);
  const sdf = new Float32Array(total);
  const ridgeDist = new Float32Array(total);

  let hasInk = false;
  for (let p = 0; p < total; p++) {
    if (origAlpha[p] >= 128) {
      grid[p] = 0;
      hasInk = true;
    } else {
      grid[p] = EDT_INF;
    }
  }

  if (!hasInk) {
    sdf.fill(EDT_INF);
    ridgeDist.fill(EDT_INF);
    return { width, height, origAlpha, sdf, ridgeDist };
  }

  // Distance outside strokes to nearest ink pixel
  edt2d(grid, width, height, temp, outsideDist, f, d, v, z);

  // Distance inside strokes to nearest background pixel
  for (let p = 0; p < total; p++) {
    grid[p] = origAlpha[p] >= 128 ? EDT_INF : 0;
  }
  edt2d(grid, width, height, temp, insideDist, f, d, v, z);

  for (let p = 0; p < total; p++) {
    sdf[p] = origAlpha[p] >= 128 ? -(insideDist[p] - 0.5) : outsideDist[p] - 0.5;
  }

  // Identify medial-axis ridge pixels across all 4 axes so shrinking never breaks thin lines
  let hasRidge = false;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const p = row + x;
      const a = origAlpha[p];
      if (a < 75) {
        grid[p] = EDT_INF;
        continue;
      }

      const c = insideDist[p];
      let ridge = false;
      if (c > 0) {
        const l = x > 0 ? insideDist[p - 1] : 0;
        const r = x + 1 < width ? insideDist[p + 1] : 0;
        const t = y > 0 ? insideDist[p - width] : 0;
        const b = y + 1 < height ? insideDist[p + width] : 0;
        const tl = x > 0 && y > 0 ? insideDist[p - width - 1] : 0;
        const br = x + 1 < width && y + 1 < height ? insideDist[p + width + 1] : 0;
        const tr = x + 1 < width && y > 0 ? insideDist[p - width + 1] : 0;
        const bl = x > 0 && y + 1 < height ? insideDist[p + width - 1] : 0;
        // True medial-axis ridge: no 8-neighbor sits meaningfully deeper inside the stroke
        const maxNeighbor = Math.max(l, r, t, b, tl, br, tr, bl);
        ridge = maxNeighbor <= c + 0.35;
      } else {
        // Ultra-thin anti-aliased hairline (75 <= alpha < 128)
        const l = x > 0 ? origAlpha[p - 1] : 0;
        const r = x + 1 < width ? origAlpha[p + 1] : 0;
        const t = y > 0 ? origAlpha[p - width] : 0;
        const b = y + 1 < height ? origAlpha[p + width] : 0;
        const tl = x > 0 && y > 0 ? origAlpha[p - width - 1] : 0;
        const br = x + 1 < width && y + 1 < height ? origAlpha[p + width + 1] : 0;
        const tr = x + 1 < width && y > 0 ? origAlpha[p - width + 1] : 0;
        const bl = x > 0 && y + 1 < height ? origAlpha[p + width - 1] : 0;
        const maxAlphaNeighbor = Math.max(l, r, t, b, tl, br, tr, bl);
        ridge = maxAlphaNeighbor <= a;
      }

      if (ridge) {
        grid[p] = 0;
        hasRidge = true;
      } else {
        grid[p] = EDT_INF;
      }
    }
  }

  if (hasRidge) {
    edt2d(grid, width, height, temp, ridgeDist, f, d, v, z);
  } else {
    ridgeDist.fill(EDT_INF);
  }

  return { width, height, origAlpha, sdf, ridgeDist };
}

/**
 * Evaluates adjusted per-pixel alpha (0..255) for a signed stroke-width delta (in canonical px).
 * Positive delta dilates strokes isotropically; negative delta erodes thick strokes while
 * preserving a crisp hairline along every stroke's medial axis.
 */
export function applyTraceGuideStrokeDelta(
  guideSdf: TraceGuideSdf,
  deltaPx: number,
  outAlpha: Uint8Array,
): void {
  const { origAlpha, sdf, ridgeDist } = guideSdf;
  const total = origAlpha.length;
  if (Math.abs(deltaPx) < 0.01) {
    outAlpha.set(origAlpha);
    return;
  }

  const aaSpan = TRACE_AA_HALF * 2;
  if (deltaPx > 0) {
    for (let p = 0; p < total; p++) {
      const dist = sdf[p] - deltaPx;
      if (dist >= TRACE_AA_HALF) {
        outAlpha[p] = 0;
      } else if (dist <= -TRACE_AA_HALF) {
        outAlpha[p] = 255;
      } else {
        const a = Math.round(((TRACE_AA_HALF - dist) / aaSpan) * 255);
        outAlpha[p] = a > origAlpha[p] ? a : origAlpha[p];
      }
    }
    return;
  }

  for (let p = 0; p < total; p++) {
    const orig = origAlpha[p];
    if (orig === 0) {
      outAlpha[p] = 0;
      continue;
    }
    const eroded = sdf[p] - deltaPx;
    const protectedSdf = ridgeDist[p] - TRACE_MIN_HALF_WIDTH;
    const dist = eroded < protectedSdf ? eroded : protectedSdf;
    if (dist >= TRACE_AA_HALF) {
      outAlpha[p] = 0;
    } else if (dist <= -TRACE_AA_HALF) {
      outAlpha[p] = orig;
    } else {
      const a = Math.round(((TRACE_AA_HALF - dist) / aaSpan) * 255);
      outAlpha[p] = a < orig ? a : orig;
    }
  }
}

interface CachedGuideAdjuster {
  sdf: TraceGuideSdf;
  alphaBuf: Uint8Array;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  imageData: ImageData;
  lastDelta: number;
}

const guideAdjusterCache = new WeakMap<HTMLCanvasElement, CachedGuideAdjuster>();

function getOrCreateGuideAdjuster(lineArt: PreparedLineArt): CachedGuideAdjuster | null {
  const existing = guideAdjusterCache.get(lineArt.traceGuideCanvas);
  if (existing) return existing;

  const srcCtx = lineArt.traceGuideCanvas.getContext('2d', { willReadFrequently: true });
  if (!srcCtx) return null;
  const { width, height } = lineArt;
  const srcRgba = srcCtx.getImageData(0, 0, width, height).data;
  const origAlpha = new Uint8Array(width * height);
  for (let p = 0; p < origAlpha.length; p++) {
    origAlpha[p] = srcRgba[p * 4 + 3];
  }

  const sdf = computeTraceGuideSdf(origAlpha, width, height);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const imageData = ctx.createImageData(width, height);
  const rgba = imageData.data;
  const [r, g, b] = TRACE_GUIDE_RGB;
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = r;
    rgba[i + 1] = g;
    rgba[i + 2] = b;
  }

  const entry: CachedGuideAdjuster = {
    sdf,
    alphaBuf: new Uint8Array(width * height),
    canvas,
    ctx,
    imageData,
    lastDelta: Number.NaN,
  };
  guideAdjusterCache.set(lineArt.traceGuideCanvas, entry);
  return entry;
}

/**
 * Returns a canvas containing the non-photo blue tracing guide with stroke lines
 * shrunk (negative delta) or grown (positive delta). At delta 0 returns the original
 * traceGuideCanvas directly with zero extra work.
 */
export function getAdjustedTraceGuideCanvas(
  lineArt: PreparedLineArt,
  deltaPx: number,
): HTMLCanvasElement {
  if (!Number.isFinite(deltaPx) || Math.abs(deltaPx) < 0.01) {
    return lineArt.traceGuideCanvas;
  }
  const adjuster = getOrCreateGuideAdjuster(lineArt);
  if (!adjuster) return lineArt.traceGuideCanvas;

  const quantized = Math.round(deltaPx * 4) / 4;
  if (adjuster.lastDelta === quantized) {
    return adjuster.canvas;
  }

  applyTraceGuideStrokeDelta(adjuster.sdf, quantized, adjuster.alphaBuf);
  const rgba = adjuster.imageData.data;
  const alphaBuf = adjuster.alphaBuf;
  for (let p = 0; p < alphaBuf.length; p++) {
    rgba[p * 4 + 3] = alphaBuf[p];
  }
  adjuster.ctx.putImageData(adjuster.imageData, 0, 0);
  adjuster.lastDelta = quantized;
  return adjuster.canvas;
}
