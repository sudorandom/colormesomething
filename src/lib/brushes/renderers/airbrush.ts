import { clamp } from '../../color';
import type { StrokePointLike } from '../../strokeRenderer';
import type { BrushRenderContext, BrushStrokeState } from '../types';
import { clampCoord, TWO_PI } from './shared';

/**
 * Frozen renderer for STROKE_TOOL_AIRBRUSH.
 * Silky radial-gradient mist buildup for soft gradients, rosy cheeks, skies, and shading.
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

  ctx.save();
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
  ctx.restore();
  state.started = true;
  state.distPx += dist;
}
