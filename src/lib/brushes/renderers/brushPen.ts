import { clamp } from '../../color';
import { advanceInkSpeed, computeInkSpeedScale, type StrokePointLike } from '../../strokePrimitives';
import type { BrushRenderContext, BrushStrokeState } from '../types';
import { clampCoord, drawTaperedCapsule } from './shared';

/**
 * Frozen renderer for STROKE_TOOL_BRUSH_PEN.
 * Expressive calligraphy brush pen: responds to Apple Pencil pressure AND drawing velocity
 * (slow curves swell thick, fast flicks taper to a crisp hairline) so both stylus and mouse/trackpad
 * produce natural thick-and-thin brush lettering.
 */
export function renderBrushPenSegment(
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

  const prevSpeed = state.speed;
  const nextSpeed = state.started ? advanceInkSpeed(prevSpeed, prev, curr) : prevSpeed;
  state.speed = nextSpeed;

  const p0 = clamp(Number.isFinite(prev.pressure) ? prev.pressure : 0.55, 0.04, 1);
  const p1 = clamp(Number.isFinite(curr.pressure) ? curr.pressure : 0.55, 0.04, 1);

  // Velocity-responsive capillary scale (~0.32x on fast flicks -> ~1.68x on slow deliberate strokes)
  // gives expressive width variation on desktop mouse/trackpad while harmonizing with Apple Pencil pressure.
  const vel0 = computeInkSpeedScale(prevSpeed);
  const vel1 = computeInkSpeedScale(nextSpeed);

  // Subtle lead-in taper over the first ~14px so strokes enter cleanly instead of starting as a blunt blob
  const leadLen = Math.max(10, baseDiameterPx * 0.75);
  const entry0 = clamp(0.42 + (state.distPx / leadLen) * 0.58, 0.42, 1);
  const entry1 = clamp(0.42 + ((state.distPx + dist) / leadLen) * 0.58, 0.42, 1);

  const r0 = Math.max(0.7, baseDiameterPx * (0.1 + Math.pow(p0, 1.32) * 0.96) * vel0 * entry0 * 0.5);
  const r1 = Math.max(0.7, baseDiameterPx * (0.1 + Math.pow(p1, 1.32) * 0.96) * vel1 * entry1 * 0.5);

  ctx.fillStyle = color;
  drawTaperedCapsule(ctx, x0, y0, r0, x1, y1, r1);

  state.started = true;
  state.distPx += dist;
}
