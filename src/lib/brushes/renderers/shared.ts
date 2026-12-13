import type { RenderCanvas2D } from '../../artworkOpPrimitives';
import { clamp } from '../../color';
import { createSeededRng, INK_DEFAULT_SPEED, type Render2DContext } from '../../strokePrimitives';
import type { BrushRgb, BrushStrokeState } from '../types';

export const TWO_PI = Math.PI * 2;
const PIGMENT_SAMPLE_MAX_DIM = 256;

// Reusable tiny CPU canvas for capturing a single downsampled pre-stroke pigment snapshot
let sharedSampleCanvas: RenderCanvas2D | null = null;
let sharedSampleCtx: Render2DContext | null = null;

export function createOffscreenSurface(width: number, height: number): RenderCanvas2D | null {
  const w = Math.max(1, Math.ceil(width));
  const h = Math.max(1, Math.ceil(height));
  if (typeof document !== 'undefined') {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }
  if (typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(w, h);
  }
  return null;
}

export function createBaseStrokeState(seed: number, rgb?: BrushRgb | null): BrushStrokeState {
  return {
    seed: (seed >>> 0) || 1,
    rng: createSeededRng((seed >>> 0) || 1),
    distPx: 0,
    speed: INK_DEFAULT_SPEED,
    started: false,
    loadedRgb: rgb ? { ...rgb } : null,
    loadedAlpha: 0,
    tipCanvas: null,
    tipCtx: null,
    tipRadiusPx: 0,
    sampleData: null,
    sampleWidth: 0,
    sampleHeight: 0,
    sampleCaptured: false,
    pathPoints: undefined,
    pathDiamSum: 0,
    pathDiamCount: 0,
    oilState: undefined,
    wcState: undefined,
    lastX: 0,
    lastY: 0,
  };
}

export function disposeBaseStrokeState(state: BrushStrokeState): void {
  if (state.tipCanvas) {
    state.tipCanvas.width = 0;
    state.tipCanvas.height = 0;
    state.tipCanvas = null;
    state.tipCtx = null;
    state.tipRadiusPx = 0;
  }
  state.sampleData = null;
  state.sampleWidth = 0;
  state.sampleHeight = 0;
  state.sampleCaptured = false;
  state.pathPoints = undefined;
  state.pathDiamSum = 0;
  state.pathDiamCount = 0;
  state.oilState = undefined;
  state.wcState = undefined;
}

export function clampCoord(v: number): number {
  return v < -2 ? -2 : v > 3 ? 3 : v;
}

/**
 * Captures a single tiny downsampled (<=256px) CPU copy of `sourceCanvas` once at stroke start
 * so wet/waxy blending brushes (`Oil Pastel`, `Watercolor`) perform ZERO GPU `getImageData`
 * stalls during pointer-move drawing while keeping live drawing and replay pixel-identical.
 */
export function ensureStrokePigmentSnapshot(
  state: BrushStrokeState,
  sourceCanvas: RenderCanvas2D | null,
  width: number,
  height: number,
): void {
  if (state.sampleCaptured) return;
  state.sampleCaptured = true;
  if (!sourceCanvas || width <= 0 || height <= 0) return;

  const scale = Math.min(1, PIGMENT_SAMPLE_MAX_DIM / Math.max(width, height));
  const sw = Math.max(1, Math.round(width * scale));
  const sh = Math.max(1, Math.round(height * scale));

  if (!sharedSampleCanvas) {
    sharedSampleCanvas = createOffscreenSurface(sw, sh);
    if (sharedSampleCanvas) {
      sharedSampleCtx = sharedSampleCanvas.getContext('2d', {
        willReadFrequently: true,
      }) as Render2DContext | null;
    }
  }
  if (!sharedSampleCanvas || !sharedSampleCtx) return;

  if (sharedSampleCanvas.width !== sw || sharedSampleCanvas.height !== sh) {
    sharedSampleCanvas.width = sw;
    sharedSampleCanvas.height = sh;
  }

  try {
    sharedSampleCtx.clearRect(0, 0, sw, sh);
    sharedSampleCtx.drawImage(sourceCanvas, 0, 0, width, height, 0, 0, sw, sh);
    const img = sharedSampleCtx.getImageData(0, 0, sw, sh);
    state.sampleData = img.data;
    state.sampleWidth = sw;
    state.sampleHeight = sh;
  } catch {
    state.sampleData = null;
  }
}

/**
 * Samples the average RGB color under canvas pixel `(cx, cy)` directly from the pre-stroke
 * CPU pigment snapshot in O(1) RAM lookups (zero GPU stalls).
 */
export function sampleSnapshotColor(
  state: BrushStrokeState,
  cx: number,
  cy: number,
  width: number,
  height: number,
): { rgb: BrushRgb; alpha: number } | null {
  const data = state.sampleData;
  const sw = state.sampleWidth ?? 0;
  const sh = state.sampleHeight ?? 0;
  if (!data || sw <= 0 || sh <= 0 || width <= 0 || height <= 0) return null;

  const sx = Math.max(0, Math.min(sw - 1, Math.floor((cx / width) * sw)));
  const sy = Math.max(0, Math.min(sh - 1, Math.floor((cy / height) * sh)));

  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  let aSum = 0;
  let count = 0;

  // 3x3 neighborhood around (sx, sy) in the downsampled buffer
  const xMin = Math.max(0, sx - 1);
  const xMax = Math.min(sw - 1, sx + 1);
  const yMin = Math.max(0, sy - 1);
  const yMax = Math.min(sh - 1, sy + 1);

  for (let y = yMin; y <= yMax; y++) {
    const row = y * sw;
    for (let x = xMin; x <= xMax; x++) {
      const idx = (row + x) * 4;
      const a = data[idx + 3] / 255;
      if (a > 0.03) {
        rSum += data[idx] * a;
        gSum += data[idx + 1] * a;
        bSum += data[idx + 2] * a;
        aSum += a;
      }
      count++;
    }
  }

  if (aSum < 0.04 || count === 0) return null;
  return {
    rgb: {
      r: Math.round(clamp(rSum / aSum, 0, 255)),
      g: Math.round(clamp(gSum / aSum, 0, 255)),
      b: Math.round(clamp(bSum / aSum, 0, 255)),
    },
    alpha: clamp(aSum / count, 0, 1),
  };
}

/**
 * Draws a tapered smooth capsule segment between `(x0, y0, r0)` and `(x1, y1, r1)` in `fillStyle`
 * using the exact 2-arc analytical convex hull (1-2 arcs instead of up to 480 overlapping stamps).
 */
export function drawTaperedCapsule(
  ctx: Render2DContext,
  x0: number,
  y0: number,
  r0: number,
  x1: number,
  y1: number,
  r1: number,
): void {
  const rad0 = Math.max(0.45, r0);
  const rad1 = Math.max(0.45, r1);
  const dx = x1 - x0;
  const dy = y1 - y0;
  const dist = Math.hypot(dx, dy);
  if (dist <= Math.abs(rad0 - rad1) + 0.05) {
    ctx.beginPath();
    if (rad0 >= rad1) {
      ctx.arc(x0, y0, rad0, 0, TWO_PI);
    } else {
      ctx.arc(x1, y1, rad1, 0, TWO_PI);
    }
    ctx.fill();
    return;
  }

  const baseAngle = Math.atan2(dy, dx);
  const alpha = Math.acos(clamp((rad0 - rad1) / dist, -1, 1));
  ctx.beginPath();
  ctx.arc(x0, y0, rad0, baseAngle + alpha, baseAngle - alpha, false);
  ctx.arc(x1, y1, rad1, baseAngle - alpha, baseAngle + alpha, false);
  ctx.closePath();
  ctx.fill();
}
