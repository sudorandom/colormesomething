import type { StrokePointLike } from '../../strokeRenderer';
import type { BrushRenderContext, BrushStrokeState } from '../types';
import { clampCoord, TWO_PI } from './shared';

/**
 * Frozen renderer for STROKE_TOOL_MONOLINE.
 * Steady, uniform-width technical liner ideal for crisp outlines and tracing.
 */
export function renderMonolineSegment(
  state: BrushStrokeState,
  prev: StrokePointLike,
  curr: StrokePointLike,
  rc: BrushRenderContext,
): void {
  const { ctx, width, height, color, baseDiameterPx } = rc;
  const x0 = clampCoord(prev.x) * width;
  const y0 = clampCoord(prev.y) * height;
  const x1 = clampCoord(curr.x) * width;
  const y1 = clampCoord(curr.y) * height;
  const dist = Math.hypot(x1 - x0, y1 - y0);
  const diam = Math.max(1.4, baseDiameterPx * 0.62);

  if (dist < 0.25) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x1, y1, diam * 0.5, 0, TWO_PI);
    ctx.fill();
  } else {
    ctx.strokeStyle = color;
    ctx.lineWidth = diam;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
  }

  state.started = true;
  state.distPx += dist;
}
