import { clamp } from '../../color';
import type { StrokePointLike } from '../../strokePrimitives';
import { hslToRgb, rgbToHsl } from '../pigmentMix';
import type { BrushRenderContext, BrushStrokeState } from '../types';
import { clampCoord, TWO_PI } from './shared';

function wrapAngleDiff(delta: number): number {
  let d = delta;
  while (d > Math.PI) d -= TWO_PI;
  while (d < -Math.PI) d += TWO_PI;
  return d;
}

/**
 * Frozen renderer for STROKE_TOOL_RAINBOW.
 * Seamless mitered spectral-gradient ribbon whose HSL hue cycles continuously along
 * cumulative stroke length, with zero overlapping interior discs or hue banding at any size.
 */
export function renderRainbowSegment(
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

  const p0 = clamp(Number.isFinite(prev.pressure) ? prev.pressure : 0.65, 0.1, 1);
  const p1 = clamp(Number.isFinite(curr.pressure) ? curr.pressure : 0.65, 0.1, 1);
  const r0 = Math.max(2, baseDiameterPx * (0.64 + p0 * 0.36) * 0.5);
  const r1 = Math.max(2, baseDiameterPx * (0.64 + p1 * 0.36) * 0.5);

  const baseHsl = rgbToHsl(rgb.r, rgb.g, rgb.b);
  const sat = clamp(Math.max(baseHsl.s, 0.78), 0.72, 0.96);
  const light = clamp(baseHsl.l, 0.44, 0.64);
  const degPerPx = 360 / Math.max(180, width * 0.42);

  const colorAtDist = (dPx: number): string => {
    const hue = (baseHsl.h + dPx * degPerPx) % 360;
    const c = hslToRgb(hue, sat, light);
    return `rgb(${c.r},${c.g},${c.b})`;
  };

  ctx.save();
  if (dist < 0.25) {
    if (!state.started) {
      ctx.fillStyle = colorAtDist(state.distPx);
      ctx.beginPath();
      ctx.arc(x1, y1, r1, 0, TWO_PI);
      ctx.fill();
    }
    ctx.restore();
    state.started = true;
    return;
  }

  // Short mitered gradient slices (<= 14px) where gradient endpoints match exact slice endpoints
  // (ax, ay) -> (bx, by), producing a 100% seamless continuous spectral transition with zero bands
  const chunks = Math.min(96, Math.max(1, Math.ceil(dist / 14)));
  const moveAngle = Math.atan2(dy, dx);
  const canLinearGrad = typeof ctx.createLinearGradient === 'function';

  for (let c = 0; c < chunks; c++) {
    const u0 = c / chunks;
    const u1 = (c + 1) / chunks;
    const ax = x0 + dx * u0;
    const ay = y0 + dy * u0;
    const bx = x0 + dx * u1;
    const by = y0 + dy * u1;
    const ar = r0 + (r1 - r0) * u0;
    const br = r0 + (r1 - r0) * u1;
    const d0 = state.distPx + dist * u0;
    const d1 = state.distPx + dist * u1;

    let angle0 = moveAngle;
    let angle1 = moveAngle;
    let isContinuation = state.loadedAlpha > 0;

    if (!isContinuation) {
      // Rounded start semicircle cap behind stroke entry
      ctx.fillStyle = colorAtDist(d0);
      ctx.beginPath();
      ctx.arc(ax, ay, ar, moveAngle + Math.PI * 0.5, moveAngle + Math.PI * 1.5, false);
      ctx.closePath();
      ctx.fill();
      state.lastX = moveAngle;
      state.loadedAlpha = 1;
    } else {
      const prevAngle = state.lastX;
      const diff = wrapAngleDiff(moveAngle - prevAngle);
      if (Math.abs(diff) > Math.PI * 0.56) {
        ctx.fillStyle = colorAtDist(d0);
        ctx.beginPath();
        ctx.arc(ax, ay, ar, 0, TWO_PI);
        ctx.fill();
        isContinuation = false;
      } else {
        angle0 = prevAngle;
        angle1 = prevAngle + diff * 0.72;
      }
      state.lastX = angle1;
    }

    const tx0 = Math.cos(angle0);
    const ty0 = Math.sin(angle0);
    const nx0 = -ty0;
    const ny0 = tx0;
    const nx1 = -Math.sin(angle1);
    const ny1 = Math.cos(angle1);

    // Tiny 0.5px trailing overlap closes subpixel anti-aliasing seams between abutting quads
    const sax = isContinuation ? ax - tx0 * 0.5 : ax;
    const say = isContinuation ? ay - ty0 * 0.5 : ay;

    const col0 = colorAtDist(d0);
    const colMid = colorAtDist((d0 + d1) * 0.5);
    const col1 = colorAtDist(d1);

    if (canLinearGrad && Math.hypot(bx - ax, by - ay) >= 0.5) {
      const grad = ctx.createLinearGradient(ax, ay, bx, by);
      grad.addColorStop(0, col0);
      grad.addColorStop(0.5, colMid);
      grad.addColorStop(1, col1);
      ctx.fillStyle = grad;
    } else {
      ctx.fillStyle = colMid;
    }

    ctx.beginPath();
    ctx.moveTo(sax + nx0 * ar, say + ny0 * ar);
    ctx.lineTo(bx + nx1 * br, by + ny1 * br);
    ctx.lineTo(bx - nx1 * br, by - ny1 * br);
    ctx.lineTo(sax - nx0 * ar, say - ny0 * ar);
    ctx.closePath();
    ctx.fill();
  }

  // Record final tip position/radius in pathPoints for clean rounded end cap on finalizeStroke
  state.pathPoints = [x1, y1, r1, state.lastX];

  ctx.restore();
  state.started = true;
  state.distPx += dist;
}

export function finalizeRainbowStroke(state: BrushStrokeState, rc: BrushRenderContext): void {
  const tip = state.pathPoints;
  if (!tip || tip.length < 4) return;
  const { ctx, width, rgb } = rc;
  const [x1, y1, r1, angle] = tip;
  const baseHsl = rgbToHsl(rgb.r, rgb.g, rgb.b);
  const sat = clamp(Math.max(baseHsl.s, 0.78), 0.72, 0.96);
  const light = clamp(baseHsl.l, 0.44, 0.64);
  const degPerPx = 360 / Math.max(180, width * 0.42);
  const hue0 = (baseHsl.h + state.distPx * degPerPx) % 360;
  const hue1 = (baseHsl.h + (state.distPx + r1) * degPerPx) % 360;
  const c0 = hslToRgb(hue0, sat, light);
  const c1 = hslToRgb(hue1, sat, light);
  const tx = Math.cos(angle);
  const ty = Math.sin(angle);

  ctx.save();
  if (typeof ctx.createLinearGradient === 'function') {
    const grad = ctx.createLinearGradient(x1, y1, x1 + tx * r1, y1 + ty * r1);
    grad.addColorStop(0, `rgb(${c0.r},${c0.g},${c0.b})`);
    grad.addColorStop(1, `rgb(${c1.r},${c1.g},${c1.b})`);
    ctx.fillStyle = grad;
  } else {
    ctx.fillStyle = `rgb(${c0.r},${c0.g},${c0.b})`;
  }
  ctx.beginPath();
  ctx.arc(x1, y1, r1, angle - Math.PI * 0.5, angle + Math.PI * 0.5, false);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}
