import { clamp } from '../../color';
import type { StrokePointLike } from '../../strokePrimitives';
import type { BrushRenderContext, BrushStrokeState } from '../types';
import { clampCoord } from './shared';

const MAX_SMUDGE_TIP_DIM = 64;
const MIN_SMUDGE_TIP_DIM = 20;

// Reusable scratch buffer for pre-stamp canvas snapshots (avoids per-step allocation)
let sharedSnapBuf: Float32Array | null = null;

function getSharedSnapBuf(len: number): Float32Array {
  if (!sharedSnapBuf || sharedSnapBuf.length < len) {
    sharedSnapBuf = new Float32Array(len);
  }
  return sharedSnapBuf;
}

/**
 * Samples the untouched pre-stamp pixels inside `(cx - r .. cx + r, cy - r .. cy + r)`
 * into a normalized `dim x dim` straight-RGBA float buffer `[0..1]`.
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
): void {
  const invDim = 2 / dim;
  const inv255 = 1 / 255;
  for (let ty = 0; ty < dim; ty++) {
    const ny = (ty + 0.5) * invDim - 1;
    const py = Math.round(cy + ny * r) - by;
    const rowOff = ty * dim;
    if (py < 0 || py >= bh) {
      for (let tx = 0; tx < dim; tx++) {
        const o = (rowOff + tx) * 4;
        out[o] = 0;
        out[o + 1] = 0;
        out[o + 2] = 0;
        out[o + 3] = 0;
      }
      continue;
    }
    const patchRow = py * bw;
    for (let tx = 0; tx < dim; tx++) {
      const nx = (tx + 0.5) * invDim - 1;
      const px = Math.round(cx + nx * r) - bx;
      const o = (rowOff + tx) * 4;
      if (px < 0 || px >= bw) {
        out[o] = 0;
        out[o + 1] = 0;
        out[o + 2] = 0;
        out[o + 3] = 0;
        continue;
      }
      const pIdx = (patchRow + px) * 4;
      const a = data[pIdx + 3] * inv255;
      if (a <= 0) {
        out[o] = 0;
        out[o + 1] = 0;
        out[o + 2] = 0;
        out[o + 3] = 0;
      } else {
        out[o] = data[pIdx] * inv255;
        out[o + 1] = data[pIdx + 1] * inv255;
        out[o + 2] = data[pIdx + 2] * inv255;
        out[o + 3] = a;
      }
    }
  }
}

/**
 * Stamps the carried straight-RGBA float tip onto the `ImageData` patch using exact
 * pigment-mass blending and non-erasing, non-compounding alpha:
 * - Empty tip (`tA == 0`) leaves canvas untouched (zero erasing on blank-paper starts).
 * - Equal-alpha paint (e.g. 25% Watercolor on 25% Watercolor) keeps exact alpha (zero darkening).
 * - Thin edge / halo (`tA < dA`) never carves a pale notch into denser strokes (`max(dA, tA)`).
 * - Opaque wet paint (`tA = dA = 1`, e.g. Light on Dark) performs exact linear RGB color mixing.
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
): void {
  const minX = Math.max(0, Math.floor(cx - r) - bx);
  const maxX = Math.min(bw - 1, Math.ceil(cx + r) - bx);
  const minY = Math.max(0, Math.floor(cy - r) - by);
  const maxY = Math.min(bh - 1, Math.ceil(cy + r) - by);
  const invR = 1 / r;
  const halfDim = dim * 0.5;
  const maxIdx = dim - 1;
  const inv255 = 1 / 255;

  for (let py = minY; py <= maxY; py++) {
    const ny = (py + by + 0.5 - cy) * invR;
    const ny2 = ny * ny;
    if (ny2 >= 1) continue;
    const ty = Math.min(maxIdx, Math.max(0, Math.floor((ny + 1) * halfDim)));
    const tipRow = ty * dim;
    const patchRow = py * bw;

    for (let px = minX; px <= maxX; px++) {
      const nx = (px + bx + 0.5 - cx) * invR;
      const d2 = nx * nx + ny2;
      if (d2 >= 1) continue;

      const tx = Math.min(maxIdx, Math.max(0, Math.floor((nx + 1) * halfDim)));
      const tIdx = (tipRow + tx) * 4;
      const tA = tip[tIdx + 3];
      if (tA <= 1e-4) continue;

      // Smooth quartic bell falloff: 1 at center, 0.56 at 0.5r, 0.19 at 0.75r, 0 at r
      const falloff = 1 - d2;
      const w = falloff * falloff * stampAlpha;
      if (w <= 1e-4) continue;

      const pIdx = (patchRow + px) * 4;
      const dA = data[pIdx + 3] * inv255;
      const tR = tip[tIdx];
      const tG = tip[tIdx + 1];
      const tB = tip[tIdx + 2];

      if (dA <= 1e-4) {
        const outA = w * tA;
        data[pIdx] = Math.round(tR * 255);
        data[pIdx + 1] = Math.round(tG * 255);
        data[pIdx + 2] = Math.round(tB * 255);
        data[pIdx + 3] = Math.round(outA * 255);
      } else {
        const targetA = dA >= tA ? dA : tA;
        const outA = dA + (targetA - dA) * w;
        const dstMass = (1 - w) * dA;
        const tipMass = w * tA;
        const invMass = 1 / (dstMass + tipMass);
        const dR = data[pIdx] * inv255;
        const dG = data[pIdx + 1] * inv255;
        const dB = data[pIdx + 2] * inv255;
        data[pIdx] = Math.round((dstMass * dR + tipMass * tR) * invMass * 255);
        data[pIdx + 1] = Math.round((dstMass * dG + tipMass * tG) * invMass * 255);
        data[pIdx + 2] = Math.round((dstMass * dB + tipMass * tB) * invMass * 255);
        data[pIdx + 3] = Math.round(outA * 255);
      }
    }
  }
}

/**
 * Updates the carried tip from the pre-stamp snapshot:
 * - Entering denser paint (`sA > tA`, e.g. empty paper -> AA edge -> solid stroke):
 *   rapidly loads the denser pigment without diluting it with empty air.
 * - Matching density (`sA == tA`, e.g. Watercolor or opaque fills):
 *   exact linear pigment lerp at `pickup`.
 * - Exiting onto blank paper (`sA == 0`):
 *   retains pure pigment hue while alpha fades smoothly by `(1 - pickup)`.
 */
function updateTipFromSnap(
  tip: Float32Array,
  snap: Float32Array,
  dim: number,
  pickup: number,
): void {
  const count = dim * dim;
  for (let i = 0; i < count; i++) {
    const o = i * 4;
    const tA = tip[o + 3];
    const sA = snap[o + 3];

    if (sA <= 1e-4) {
      if (tA > 1e-4) {
        const nextA = tA * (1 - pickup);
        tip[o + 3] = nextA <= 1e-4 ? 0 : nextA;
      }
      continue;
    }

    if (tA <= 1e-4) {
      tip[o] = snap[o];
      tip[o + 1] = snap[o + 1];
      tip[o + 2] = snap[o + 2];
      tip[o + 3] = sA;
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
  }
}

/**
 * Frozen renderer for STROKE_TOOL_SMUDGE (direct-blend pipeline, usesColor = false).
 * Uses a single per-segment ImageData read/write with a persistent float32 carried tip
 * so pigment blends accurately across every tool (opaque, translucent Watercolor, Neon glow,
 * and both Light-on-Dark and Dark-on-Light canvases) with zero alpha compounding or erasing.
 */
export function renderSmudgeSegment(
  state: BrushStrokeState,
  prev: StrokePointLike,
  curr: StrokePointLike,
  rc: BrushRenderContext,
): void {
  const { ctx, sourceCanvas, width, height, opacity, baseDiameterPx } = rc;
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

  // Tight bounding box covering the entire segment + brush radius
  const bx = Math.max(0, Math.floor(Math.min(x0, x1) - maxR));
  const by = Math.max(0, Math.floor(Math.min(y0, y1) - maxR));
  const bx2 = Math.min(width, Math.ceil(Math.max(x0, x1) + maxR));
  const by2 = Math.min(height, Math.ceil(Math.max(y0, y1) + maxR));
  const bw = bx2 - bx;
  const bh = by2 - by;
  if (bw <= 0 || bh <= 0) return;

  if (!state.smudgeTipData || !state.smudgeTipDim) {
    const dim = Math.min(MAX_SMUDGE_TIP_DIM, Math.max(MIN_SMUDGE_TIP_DIM, Math.ceil(r0 * 2)));
    state.smudgeTipData = new Float32Array(dim * dim * 4);
    state.smudgeTipDim = dim;
    state.tipRadiusPx = dim * 0.5;
  }

  const tipDim = state.smudgeTipDim;
  const tipBuf = state.smudgeTipData;

  const imgData = ctx.getImageData(bx, by, bw, bh);
  const data = imgData.data;

  if (!state.started) {
    captureSnapFromPatch(data, bx, by, bw, bh, x0, y0, r0, tipDim, tipBuf);
    state.lastX = x0;
    state.lastY = y0;
    state.loadedAlpha = 0;
    state.started = true;
  }

  if (dist < 0.25) return;

  const intensity = clamp(opacity, 0.08, 1);
  const stepFactor = 0.24 - intensity * 0.1;
  const stepPx = Math.max(2, Math.min(r0, r1) * stepFactor);
  const steps = Math.min(180, Math.max(1, Math.ceil(dist / stepPx)));
  const segStepLen = dist / steps;

  const refreshIntervalPx = Math.max(3, Math.min(r0, r1) * 0.22);
  const pullStrength = Math.pow(intensity, 0.85);
  const pickupPerRefresh = clamp(0.16 + Math.pow(1 - intensity, 1.25) * 0.64, 0.16, 0.8);

  const snapBuf = getSharedSnapBuf(tipDim * tipDim * 4);
  let distSinceRefresh = state.loadedAlpha || 0;

  for (let s = 1; s <= steps; s++) {
    const u = s / steps;
    const cx = x0 + dx * u;
    const cy = y0 + dy * u;
    const r = r0 + (r1 - r0) * u;
    const p = p0 + (p1 - p0) * u;

    distSinceRefresh += segStepLen;
    const shouldRefresh = distSinceRefresh >= refreshIntervalPx;
    if (shouldRefresh) {
      captureSnapFromPatch(data, bx, by, bw, bh, cx, cy, r, tipDim, snapBuf);
    }

    const stampAlpha = clamp(pullStrength * (0.26 + p * 0.34), 0.05, 0.56);
    stampTipToPatch(data, bx, by, bw, bh, cx, cy, r, tipDim, tipBuf, stampAlpha);

    if (shouldRefresh) {
      updateTipFromSnap(tipBuf, snapBuf, tipDim, pickupPerRefresh);
      distSinceRefresh = 0;
    }
  }

  ctx.putImageData(imgData, bx, by);

  state.loadedAlpha = distSinceRefresh;
  state.lastX = x1;
  state.lastY = y1;
  state.distPx += dist;
}
