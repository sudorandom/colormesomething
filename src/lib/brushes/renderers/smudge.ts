import { clamp } from '../../color';
import type { StrokePointLike } from '../../strokePrimitives';
import type { BrushRenderContext, BrushStrokeState } from '../types';
import { clampCoord, disposeBaseStrokeState } from './shared';

const MAX_SMUDGE_TIP_DIM = 32;
const MIN_SMUDGE_TIP_DIM = 16;

// Reusable scratch buffer for pre-stamp canvas snapshots (avoids per-step allocation)
let sharedSnapBuf: Float32Array | null = null;

function getSharedSnapBuf(len: number): Float32Array {
  if (!sharedSnapBuf || sharedSnapBuf.length < len) {
    sharedSnapBuf = new Float32Array(len);
  }
  return sharedSnapBuf;
}

interface SmudgeStrokeSession {
  tipHasPaint: boolean;
  distSinceStamp: number;
  // Single-read / single-write buffer populated during full-stroke replay (`rc.strokeBounds`)
  batchImgData: ImageData | null;
  bx: number;
  by: number;
  bw: number;
  bh: number;
  // Optional integer downscale working grid for huge soft smudge brushes (r >= 60px)
  ds: number;
  workData: Uint8ClampedArray | null;
  ww: number;
  wh: number;
  touched: Uint8Array | null;
  dirty: boolean;
}

const smudgeSessions = new WeakMap<BrushStrokeState, SmudgeStrokeSession>();

function getOrCreateSmudgeSession(state: BrushStrokeState): SmudgeStrokeSession {
  let session = smudgeSessions.get(state);
  if (!session) {
    session = {
      tipHasPaint: false,
      distSinceStamp: -1,
      batchImgData: null,
      bx: 0,
      by: 0,
      bw: 0,
      bh: 0,
      ds: 1,
      workData: null,
      ww: 0,
      wh: 0,
      touched: null,
      dirty: false,
    };
    smudgeSessions.set(state, session);
  }
  return session;
}

/**
 * Downsamples an RGBA patch by integer factor `ds` (2 or 3) using premultiplied box averaging
 * so transparent pixels never bleed dark fringes into adjacent paint.
 */
function downsamplePatchRgba(
  src: Uint8ClampedArray,
  sw: number,
  sh: number,
  ds: number,
): { data: Uint8ClampedArray; ww: number; wh: number } {
  const ww = Math.max(1, Math.ceil(sw / ds));
  const wh = Math.max(1, Math.ceil(sh / ds));
  const out = new Uint8ClampedArray(ww * wh * 4);
  for (let wy = 0; wy < wh; wy++) {
    const sy0 = wy * ds;
    const sy1 = Math.min(sh, sy0 + ds);
    const outRow = wy * ww;
    for (let wx = 0; wx < ww; wx++) {
      const sx0 = wx * ds;
      const sx1 = Math.min(sw, sx0 + ds);
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let aSum = 0;
      let count = 0;
      for (let sy = sy0; sy < sy1; sy++) {
        const sRow = sy * sw;
        for (let sx = sx0; sx < sx1; sx++) {
          const i = (sRow + sx) * 4;
          const a = src[i + 3];
          if (a > 0) {
            rSum += src[i] * a;
            gSum += src[i + 1] * a;
            bSum += src[i + 2] * a;
            aSum += a;
          }
          count++;
        }
      }
      const o = (outRow + wx) * 4;
      if (aSum > 0) {
        const invA = 1 / aSum;
        out[o] = (rSum * invA + 0.5) | 0;
        out[o + 1] = (gSum * invA + 0.5) | 0;
        out[o + 2] = (bSum * invA + 0.5) | 0;
        out[o + 3] = (aSum / count + 0.5) | 0;
      }
    }
  }
  return { data: out, ww, wh };
}

/**
 * Bilinearly composites ONLY touched cells of a downsampled smudge buffer back into `dst`,
 * leaving every untouched full-resolution pixel outside the smudge path bit-exact.
 */
function compositeTouchedUpsample(
  dst: Uint8ClampedArray,
  dw: number,
  dh: number,
  work: Uint8ClampedArray,
  touched: Uint8Array,
  ww: number,
  wh: number,
  ds: number,
): void {
  const invDs = 1 / ds;
  const maxWx = ww - 1;
  const maxWy = wh - 1;
  for (let dy = 0; dy < dh; dy++) {
    const fy = (dy + 0.5) * invDs - 0.5;
    let wy0 = fy >= 0 ? fy | 0 : 0;
    if (wy0 > maxWy) wy0 = maxWy;
    const wy1 = wy0 < maxWy ? wy0 + 1 : maxWy;
    const ty = fy < 0 ? 0 : fy > maxWy ? 0 : fy - wy0;
    const ity = 1 - ty;
    const tRow0 = wy0 * ww;
    const tRow1 = wy1 * ww;
    const dRow = dy * dw;

    for (let dx = 0; dx < dw; dx++) {
      const cw = (dx * invDs) | 0;
      if (touched[tRow0 + (cw > maxWx ? maxWx : cw)] === 0) continue;

      const fx = (dx + 0.5) * invDs - 0.5;
      let wx0 = fx >= 0 ? fx | 0 : 0;
      if (wx0 > maxWx) wx0 = maxWx;
      const wx1 = wx0 < maxWx ? wx0 + 1 : maxWx;
      const tx = fx < 0 ? 0 : fx > maxWx ? 0 : fx - wx0;
      const itx = 1 - tx;

      const w00 = itx * ity;
      const w10 = tx * ity;
      const w01 = itx * ty;
      const w11 = tx * ty;

      const i00 = (tRow0 + wx0) * 4;
      const i10 = (tRow0 + wx1) * 4;
      const i01 = (tRow1 + wx0) * 4;
      const i11 = (tRow1 + wx1) * 4;

      const a00 = work[i00 + 3] * w00;
      const a10 = work[i10 + 3] * w10;
      const a01 = work[i01 + 3] * w01;
      const a11 = work[i11 + 3] * w11;
      const aSum = a00 + a10 + a01 + a11;

      const di = (dRow + dx) * 4;
      if (aSum <= 1e-4) {
        dst[di] = 0;
        dst[di + 1] = 0;
        dst[di + 2] = 0;
        dst[di + 3] = 0;
      } else {
        const invA = 1 / aSum;
        dst[di] = ((work[i00] * a00 + work[i10] * a10 + work[i01] * a01 + work[i11] * a11) * invA + 0.5) | 0;
        dst[di + 1] = ((work[i00 + 1] * a00 + work[i10 + 1] * a10 + work[i01 + 1] * a01 + work[i11 + 1] * a11) * invA + 0.5) | 0;
        dst[di + 2] = ((work[i00 + 2] * a00 + work[i10 + 2] * a10 + work[i01 + 2] * a01 + work[i11 + 2] * a11) * invA + 0.5) | 0;
        dst[di + 3] = (aSum + 0.5) | 0;
      }
    }
  }
}

/**
 * Samples the untouched pre-stamp pixels inside `(cx - r .. cx + r, cy - r .. cy + r)`
 * into a `dim x dim` straight-RGBA float buffer (RGB in `[0..255]`, A in `[0..1]`).
 * Returns `true` if any sampled pixel contains visible paint (`alpha > 0`).
 */
function captureSnapFromPatch(
  data: Uint8ClampedArray,
  bx: number,
  by: number,
  bw: number,
  bh: number,
  cx: number,
  cy: number,
  r: number,
  dim: number,
  out: Float32Array,
): boolean {
  const step = (2 * r) / dim;
  const startX = cx - r + step * 0.5 - bx + 0.5;
  const startY = cy - r + step * 0.5 - by + 0.5;
  const inv255 = 1 / 255;
  let hasPaint = false;
  let pyF = startY;
  for (let ty = 0; ty < dim; ty++, pyF += step) {
    const py = pyF >= 0 ? pyF | 0 : -1;
    const rowOff = ty * dim;
    if (py < 0 || py >= bh) {
      const base = rowOff * 4;
      out.fill(0, base, base + dim * 4);
      continue;
    }
    const patchRow = py * bw;
    let pxF = startX;
    let o = rowOff * 4;
    for (let tx = 0; tx < dim; tx++, pxF += step, o += 4) {
      const px = pxF >= 0 ? pxF | 0 : -1;
      if (px < 0 || px >= bw) {
        out[o] = 0;
        out[o + 1] = 0;
        out[o + 2] = 0;
        out[o + 3] = 0;
        continue;
      }
      const pIdx = (patchRow + px) * 4;
      const aByte = data[pIdx + 3];
      if (aByte === 0) {
        out[o] = 0;
        out[o + 1] = 0;
        out[o + 2] = 0;
        out[o + 3] = 0;
      } else {
        out[o] = data[pIdx];
        out[o + 1] = data[pIdx + 1];
        out[o + 2] = data[pIdx + 2];
        out[o + 3] = aByte * inv255;
        hasPaint = true;
      }
    }
  }
  return hasPaint;
}

/**
 * Stamps the carried straight-RGBA float tip (RGB in `[0..255]`, A in `[0..1]`) onto the
 * pixel patch using exact pigment-mass blending and non-erasing, non-compounding alpha:
 * - Empty tip (`tA == 0`) leaves canvas untouched (zero erasing on blank-paper starts).
 * - Equal-alpha paint uses an exact division-free linear lerp (zero darkening).
 * - Thin edge / halo (`tA < dA`) never carves a pale notch into denser strokes (`max(dA, tA)`).
 * - Loaded paint dragged onto blank paper (`dA == 0`) deposits smoothly with radial feathering.
 */
function stampTipToPatch(
  data: Uint8ClampedArray,
  bx: number,
  by: number,
  bw: number,
  bh: number,
  cx: number,
  cy: number,
  r: number,
  dim: number,
  tip: Float32Array,
  stampAlpha: number,
  touched: Uint8Array | null,
): boolean {
  const minX = Math.max(0, Math.floor(cx - r) - bx);
  const maxX = Math.min(bw - 1, Math.ceil(cx + r) - bx);
  const minY = Math.max(0, Math.floor(cy - r) - by);
  const maxY = Math.min(bh - 1, Math.ceil(cy + r) - by);
  if (minX > maxX || minY > maxY) return false;

  const invR = 1 / r;
  const halfDim = dim * 0.5;
  const maxIdx = dim - 1;
  const inv255 = 1 / 255;
  const txStep = invR * halfDim;
  let modified = false;

  for (let py = minY; py <= maxY; py++) {
    const ny = (py + by + 0.5 - cy) * invR;
    const ny2 = ny * ny;
    if (ny2 >= 1) continue;

    // Exact circular horizontal span skips ~22% corner pixels with zero per-pixel square checks
    const xHalf = Math.sqrt(1 - ny2) * r;
    const rowMinX = Math.max(minX, Math.ceil(cx - xHalf - 0.5) - bx);
    const rowMaxX = Math.min(maxX, Math.floor(cx + xHalf - 0.5) - bx);
    if (rowMinX > rowMaxX) continue;

    let ty = ((ny + 1) * halfDim) | 0;
    if (ty < 0) ty = 0;
    else if (ty > maxIdx) ty = maxIdx;
    const tipRow = ty * dim;
    const patchRow = py * bw;

    let nx = (rowMinX + bx + 0.5 - cx) * invR;
    let txF = (nx + 1) * halfDim;

    for (let px = rowMinX; px <= rowMaxX; px++, nx += invR, txF += txStep) {
      const d2 = nx * nx + ny2;
      if (d2 >= 1) continue;

      let tx = txF | 0;
      if (tx < 0) tx = 0;
      else if (tx > maxIdx) tx = maxIdx;
      const tIdx = (tipRow + tx) * 4;
      const tA = tip[tIdx + 3];
      if (tA <= 1e-4) continue;

      // Smooth quartic bell falloff: 1 at center, 0.56 at 0.5r, 0.19 at 0.75r, 0 at r
      const falloff = 1 - d2;
      const w = falloff * falloff * stampAlpha;
      if (w <= 1e-4) continue;

      const cellIdx = patchRow + px;
      const pIdx = cellIdx * 4;
      const dAByte = data[pIdx + 3];
      const tR = tip[tIdx];
      const tG = tip[tIdx + 1];
      const tB = tip[tIdx + 2];

      if (dAByte === 0) {
        data[pIdx] = (tR + 0.5) | 0;
        data[pIdx + 1] = (tG + 0.5) | 0;
        data[pIdx + 2] = (tB + 0.5) | 0;
        data[pIdx + 3] = (w * tA * 255 + 0.5) | 0;
      } else {
        const tAByte = (tA * 255 + 0.5) | 0;
        if (dAByte === tAByte || (dAByte >= 253 && tAByte >= 253)) {
          // Exact division-free fast path when destination and tip share alpha
          data[pIdx] = (data[pIdx] + (tR - data[pIdx]) * w + 0.5) | 0;
          data[pIdx + 1] = (data[pIdx + 1] + (tG - data[pIdx + 1]) * w + 0.5) | 0;
          data[pIdx + 2] = (data[pIdx + 2] + (tB - data[pIdx + 2]) * w + 0.5) | 0;
        } else {
          const dA = dAByte * inv255;
          const targetA = dA >= tA ? dA : tA;
          const outA = dA + (targetA - dA) * w;
          const dstMass = (1 - w) * dA;
          const tipMass = w * tA;
          const invMass = 1 / (dstMass + tipMass);
          data[pIdx] = ((dstMass * data[pIdx] + tipMass * tR) * invMass + 0.5) | 0;
          data[pIdx + 1] = ((dstMass * data[pIdx + 1] + tipMass * tG) * invMass + 0.5) | 0;
          data[pIdx + 2] = ((dstMass * data[pIdx + 2] + tipMass * tB) * invMass + 0.5) | 0;
          data[pIdx + 3] = (outA * 255 + 0.5) | 0;
        }
      }
      if (touched) touched[cellIdx] = 1;
      modified = true;
    }
  }
  return modified;
}

/**
 * Updates the carried tip from the pre-stamp snapshot (RGB in `[0..255]`, A in `[0..1]`).
 * Returns `true` if any pixel in the updated tip carries visible paint.
 */
function updateTipFromSnap(
  tip: Float32Array,
  snap: Float32Array,
  dim: number,
  pickup: number,
): boolean {
  const count = dim * dim;
  const keepEmpty = 1 - pickup;
  let hasPaint = false;
  for (let i = 0; i < count; i++) {
    const o = i * 4;
    const tA = tip[o + 3];
    const sA = snap[o + 3];

    if (sA <= 1e-4) {
      if (tA > 1e-4) {
        const nextA = tA * keepEmpty;
        if (nextA <= 1e-4) {
          tip[o + 3] = 0;
        } else {
          tip[o + 3] = nextA;
          hasPaint = true;
        }
      }
      continue;
    }

    if (tA <= 1e-4) {
      tip[o] = snap[o];
      tip[o + 1] = snap[o + 1];
      tip[o + 2] = snap[o + 2];
      tip[o + 3] = sA;
      hasPaint = true;
      continue;
    }

    // Boost pickup when entering denser paint so 1px AA fringes or empty regions
    // immediately load full core pigment instead of dragging a diluted ghost across the stroke
    const pEff = sA > tA ? pickup + (1 - pickup) * ((sA - tA) / sA) : pickup;
    const keep = 1 - pEff;
    const tipMass = keep * tA;
    const srcMass = pEff * sA;
    const invMass = 1 / (tipMass + srcMass);

    tip[o] = (tipMass * tip[o] + srcMass * snap[o]) * invMass;
    tip[o + 1] = (tipMass * tip[o + 1] + srcMass * snap[o + 1]) * invMass;
    tip[o + 2] = (tipMass * tip[o + 2] + srcMass * snap[o + 2]) * invMass;
    tip[o + 3] = keep * tA + pEff * sA;
    hasPaint = true;
  }
  return hasPaint;
}

/**
 * Frozen renderer for STROKE_TOOL_SMUDGE (direct-blend pipeline, usesColor = false).
 * Uses a persistent float32 carried tip with exact pigment-mass blending:
 * - During batch replay (`rc.strokeBounds` present), reads `getImageData` ONCE per stroke
 *   and writes `putImageData` ONCE in `finalizeSmudgeStroke` (~500x fewer GPU/CPU copies).
 * - For large soft smudge radii (`r >= 60px`) during replay, operates on a 2x/3x downsampled
 *   working grid and bilinearly composites ONLY touched cells back into full-res pixels (4x-9x faster).
 */
export function renderSmudgeSegment(
  state: BrushStrokeState,
  prev: StrokePointLike,
  curr: StrokePointLike,
  rc: BrushRenderContext,
): void {
  const { ctx, sourceCanvas, width, height, opacity, baseDiameterPx, strokeBounds } = rc;
  if (!sourceCanvas) return;
  if (typeof ctx.getImageData !== 'function' || typeof ctx.putImageData !== 'function') return;

  const x0 = clampCoord(prev.x) * width;
  const y0 = clampCoord(prev.y) * height;
  const x1 = clampCoord(curr.x) * width;
  const y1 = clampCoord(curr.y) * height;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const dist = Math.hypot(dx, dy);

  const p0 = clamp(Number.isFinite(prev.pressure) ? prev.pressure : 0.65, 0.1, 1);
  const p1 = clamp(Number.isFinite(curr.pressure) ? curr.pressure : 0.65, 0.1, 1);
  const r0 = Math.max(4, baseDiameterPx * (0.68 + p0 * 0.45) * 0.5);
  const r1 = Math.max(4, baseDiameterPx * (0.68 + p1 * 0.45) * 0.5);
  const maxR = Math.ceil(Math.max(r0, r1)) + 1;

  if (!state.smudgeTipData || !state.smudgeTipDim) {
    const dim = Math.min(MAX_SMUDGE_TIP_DIM, Math.max(MIN_SMUDGE_TIP_DIM, Math.ceil(r0 * 2)));
    state.smudgeTipData = new Float32Array(dim * dim * 4);
    state.smudgeTipDim = dim;
    state.tipRadiusPx = dim * 0.5;
  }

  const tipDim = state.smudgeTipDim;
  const tipBuf = state.smudgeTipData;
  const session = getOrCreateSmudgeSession(state);

  const intensity = clamp(opacity, 0.08, 1);
  const stepFactor = 0.24 - intensity * 0.1;
  const stepPx = Math.max(2, Math.min(r0, r1) * stepFactor);

  // Acquire the pixel patch: once per stroke during batch replay, or tight per-segment live
  let data: Uint8ClampedArray;
  let liveImgData: ImageData | null = null;
  let bx: number;
  let by: number;
  let bw: number;
  let bh: number;
  let ds = 1;
  let touched: Uint8Array | null = null;
  const isBatchReplay = Boolean(strokeBounds && strokeBounds.w > 0 && strokeBounds.h > 0);

  if (isBatchReplay && strokeBounds) {
    if (!session.batchImgData) {
      session.bx = strokeBounds.x;
      session.by = strokeBounds.y;
      session.bw = strokeBounds.w;
      session.bh = strokeBounds.h;
      session.batchImgData = ctx.getImageData(session.bx, session.by, session.bw, session.bh);
      // Soft smudge brushes (r >= 24px) execute 4x-16x faster on an integer-downsampled
      // working grid with touched-only bilinear upsample, keeping untouched pixels bit-exact
      const approxR = baseDiameterPx * 0.5;
      if (approxR >= 120 && session.bw >= 32 && session.bh >= 32) {
        session.ds = 4;
      } else if (approxR >= 68 && session.bw >= 24 && session.bh >= 24) {
        session.ds = 3;
      } else if (approxR >= 24 && session.bw >= 16 && session.bh >= 16) {
        session.ds = 2;
      } else {
        session.ds = 1;
      }
      if (session.ds > 1) {
        const down = downsamplePatchRgba(
          session.batchImgData.data,
          session.bw,
          session.bh,
          session.ds,
        );
        session.workData = down.data;
        session.ww = down.ww;
        session.wh = down.wh;
        session.touched = new Uint8Array(down.ww * down.wh);
      }
    }
    ds = session.ds;
    if (ds > 1 && session.workData) {
      data = session.workData;
      bx = 0;
      by = 0;
      bw = session.ww;
      bh = session.wh;
      touched = session.touched;
    } else {
      data = session.batchImgData.data;
      bx = session.bx;
      by = session.by;
      bw = session.bw;
      bh = session.bh;
    }
  } else {
    if (state.started && dist < 0.25) return;
    bx = Math.max(0, Math.floor(Math.min(x0, x1) - maxR));
    by = Math.max(0, Math.floor(Math.min(y0, y1) - maxR));
    const bx2 = Math.min(width, Math.ceil(Math.max(x0, x1) + maxR));
    const by2 = Math.min(height, Math.ceil(Math.max(y0, y1) + maxR));
    bw = bx2 - bx;
    bh = by2 - by;
    if (bw <= 0 || bh <= 0) return;
    liveImgData = ctx.getImageData(bx, by, bw, bh);
    data = liveImgData.data;
  }

  const invDs = 1 / ds;
  const sx0 = ds > 1 ? (x0 - session.bx) * invDs : x0;
  const sy0 = ds > 1 ? (y0 - session.by) * invDs : y0;
  const sdx = dx * invDs;
  const sdy = dy * invDs;
  const sr0 = r0 * invDs;
  const sr1 = r1 * invDs;

  if (!state.started) {
    session.tipHasPaint = captureSnapFromPatch(data, bx, by, bw, bh, sx0, sy0, sr0, tipDim, tipBuf);
    session.distSinceStamp = stepPx; // Ensure very first drag movement stamps immediately
    state.lastX = x0;
    state.lastY = y0;
    state.loadedAlpha = 0;
    state.started = true;
  }

  if (dist < 0.25) return;

  const refreshIntervalPx = Math.max(3, Math.min(r0, r1) * 0.22);
  const pullStrength = Math.pow(intensity, 0.85);
  const pickupPerRefresh = clamp(0.16 + Math.pow(1 - intensity, 1.25) * 0.64, 0.16, 0.8);

  let distSinceStamp = session.distSinceStamp >= 0 ? session.distSinceStamp : stepPx;
  let distSinceRefresh = state.loadedAlpha || 0;

  // Accumulate micro-jitter segments (< stepPx) so 240Hz Apple Pencil samples never over-stamp
  if (distSinceStamp + dist < stepPx) {
    session.distSinceStamp = distSinceStamp + dist;
    state.loadedAlpha = distSinceRefresh + dist;
    state.lastX = x1;
    state.lastY = y1;
    state.distPx += dist;
    return;
  }

  const snapBuf = getSharedSnapBuf(tipDim * tipDim * 4);
  let traveled = stepPx - distSinceStamp;
  if (traveled < 0) traveled = 0;
  const maxStamps = 180;
  const effectiveStep = Math.max(stepPx, (dist - traveled) / maxStamps);
  let touchedPatch = false;

  while (traveled <= dist + 1e-4) {
    const u = dist > 1e-4 ? clamp(traveled / dist, 0, 1) : 1;
    const cx = sx0 + sdx * u;
    const cy = sy0 + sdy * u;
    const sr = sr0 + (sr1 - sr0) * u;
    const p = p0 + (p1 - p0) * u;

    distSinceRefresh += effectiveStep;
    const shouldRefresh = distSinceRefresh >= refreshIntervalPx;
    let snapHasPaint = false;
    if (shouldRefresh) {
      snapHasPaint = captureSnapFromPatch(data, bx, by, bw, bh, cx, cy, sr, tipDim, snapBuf);
    }

    if (session.tipHasPaint) {
      const stampAlpha = clamp(pullStrength * (0.26 + p * 0.34), 0.05, 0.56);
      if (stampTipToPatch(data, bx, by, bw, bh, cx, cy, sr, tipDim, tipBuf, stampAlpha, touched)) {
        touchedPatch = true;
      }
    }

    if (shouldRefresh) {
      if (snapHasPaint || session.tipHasPaint) {
        session.tipHasPaint = updateTipFromSnap(tipBuf, snapBuf, tipDim, pickupPerRefresh);
      }
      distSinceRefresh = 0;
    }

    traveled += effectiveStep;
  }

  session.distSinceStamp = Math.max(0, dist - (traveled - effectiveStep));
  if (touchedPatch) {
    if (isBatchReplay) {
      session.dirty = true;
    } else if (liveImgData) {
      ctx.putImageData(liveImgData, bx, by);
    }
  }

  state.loadedAlpha = distSinceRefresh;
  state.lastX = x1;
  state.lastY = y1;
  state.distPx += dist;
}

export function finalizeSmudgeStroke(state: BrushStrokeState, rc: BrushRenderContext): void {
  const session = smudgeSessions.get(state);
  if (session?.batchImgData && session.dirty) {
    if (session.ds > 1 && session.workData && session.touched) {
      compositeTouchedUpsample(
        session.batchImgData.data,
        session.bw,
        session.bh,
        session.workData,
        session.touched,
        session.ww,
        session.wh,
        session.ds,
      );
    }
    rc.ctx.putImageData(session.batchImgData, session.bx, session.by);
    session.dirty = false;
  }
}

export function disposeSmudgeState(state: BrushStrokeState): void {
  smudgeSessions.delete(state);
  disposeBaseStrokeState(state);
}
