import { clamp } from '../../color';
import type { RenderCanvas2D } from '../../artworkOpPrimitives';
import type { StrokePointLike } from '../../strokeRenderer';
import type { BrushRenderContext, BrushStrokeState } from '../types';
import { clampCoord, TWO_PI } from './shared';

const AIRBRUSH_STAMP_DIM = 128;
const MAX_STAMP_CACHE = 12;
const airbrushStampCache = new Map<string, RenderCanvas2D>();

function getOrCreateAirbrushStamp(rgb: { r: number; g: number; b: number }): RenderCanvas2D | null {
  const key = `${rgb.r},${rgb.g},${rgb.b}`;
  const cached = airbrushStampCache.get(key);
  if (cached) {
    airbrushStampCache.delete(key);
    airbrushStampCache.set(key, cached);
    return cached;
  }

  let canvas: RenderCanvas2D | null = null;
  if (typeof OffscreenCanvas !== 'undefined') {
    canvas = new OffscreenCanvas(AIRBRUSH_STAMP_DIM, AIRBRUSH_STAMP_DIM);
  } else if (typeof document !== 'undefined') {
    const el = document.createElement('canvas');
    el.width = AIRBRUSH_STAMP_DIM;
    el.height = AIRBRUSH_STAMP_DIM;
    canvas = el;
  }
  if (!canvas) return null;

  const sctx = canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  if (!sctx || typeof sctx.createRadialGradient !== 'function') return null;

  const half = AIRBRUSH_STAMP_DIM * 0.5;
  const grad = sctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0, `rgba(${rgb.r},${rgb.g},${rgb.b},1)`);
  grad.addColorStop(0.45, `rgba(${rgb.r},${rgb.g},${rgb.b},0.52)`);
  grad.addColorStop(0.8, `rgba(${rgb.r},${rgb.g},${rgb.b},0.14)`);
  grad.addColorStop(1, `rgba(${rgb.r},${rgb.g},${rgb.b},0)`);
  sctx.fillStyle = grad;
  sctx.fillRect(0, 0, AIRBRUSH_STAMP_DIM, AIRBRUSH_STAMP_DIM);

  airbrushStampCache.set(key, canvas);
  while (airbrushStampCache.size > MAX_STAMP_CACHE) {
    const oldest = airbrushStampCache.keys().next().value as string | undefined;
    if (!oldest) break;
    airbrushStampCache.delete(oldest);
  }
  return canvas;
}

/**
 * Frozen renderer for STROKE_TOOL_AIRBRUSH.
 * Silky radial-gradient mist buildup for soft gradients, rosy cheeks, skies, and shading.
 * Uses a cached 128x128 radial gradient stamp texture + `drawImage` to eliminate thousands
 * of per-stamp `createRadialGradient` allocations and CSS string parses.
 */
export function renderAirbrushSegment(
  state: BrushStrokeState,
  prev: StrokePointLike,
  curr: StrokePointLike,
  rc: BrushRenderContext,
): void {
  const { ctx, width, height, rgb, baseDiameterPx } = rc;
  const x0 = clampCoord(prev.x) * width;
  const y0 = clampCoord(prev.y) * height;
  const x1 = clampCoord(curr.x) * width;
  const y1 = clampCoord(curr.y) * height;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const dist = Math.hypot(dx, dy);

  const p0 = clamp(Number.isFinite(prev.pressure) ? prev.pressure : 0.55, 0.08, 1);
  const p1 = clamp(Number.isFinite(curr.pressure) ? curr.pressure : 0.55, 0.08, 1);
  const r0 = Math.max(4, baseDiameterPx * (0.85 + p0 * 0.65) * 0.5);
  const r1 = Math.max(4, baseDiameterPx * (0.85 + p1 * 0.65) * 0.5);

  const stepPx = Math.max(2.2, Math.min(r0, r1) * 0.25);
  const steps = dist < 0.2 ? 1 : Math.min(360, Math.max(1, Math.ceil(dist / stepPx)));

  const stamp = getOrCreateAirbrushStamp(rgb);

  ctx.save();
  if (stamp && typeof ctx.drawImage === 'function') {
    for (let s = 0; s <= steps; s++) {
      if (s === 0 && state.started && dist >= 0.2) continue;
      const u = steps === 0 ? 1 : s / steps;
      const cx = x0 + dx * u;
      const cy = y0 + dy * u;
      const r = r0 + (r1 - r0) * u;
      const p = p0 + (p1 - p0) * u;

      ctx.globalAlpha = clamp(0.08 + p * 0.14, 0.04, 0.28);
      ctx.drawImage(stamp, cx - r, cy - r, r * 2, r * 2);
    }
  } else {
    for (let s = 0; s <= steps; s++) {
      if (s === 0 && state.started && dist >= 0.2) continue;
      const u = steps === 0 ? 1 : s / steps;
      const cx = x0 + dx * u;
      const cy = y0 + dy * u;
      const r = r0 + (r1 - r0) * u;
      const p = p0 + (p1 - p0) * u;

      const coreAlpha = clamp(0.08 + p * 0.14, 0.04, 0.28);
      const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
      grad.addColorStop(0, `rgba(${rgb.r},${rgb.g},${rgb.b},${coreAlpha.toFixed(3)})`);
      grad.addColorStop(0.45, `rgba(${rgb.r},${rgb.g},${rgb.b},${(coreAlpha * 0.52).toFixed(3)})`);
      grad.addColorStop(0.8, `rgba(${rgb.r},${rgb.g},${rgb.b},${(coreAlpha * 0.14).toFixed(3)})`);
      grad.addColorStop(1, `rgba(${rgb.r},${rgb.g},${rgb.b},0)`);

      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, TWO_PI);
      ctx.fill();
    }
  }
  ctx.restore();
  state.started = true;
  state.distPx += dist;
}
