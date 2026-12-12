import { clamp } from '../../color';
import type { StrokePointLike } from '../../strokePrimitives';
import type { BrushRenderContext, BrushStrokeState } from '../types';
import { clampCoord, TWO_PI } from './shared';

/**
 * Frozen renderer for STROKE_TOOL_SPLATTER.
 * Organic paint droplets and fine mist speckles with physical droplet size caps and
 * velocity-responsive directional flicking along the stroke trajectory.
 */
export function renderSplatterSegment(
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

  const p0 = clamp(Number.isFinite(prev.pressure) ? prev.pressure : 0.6, 0.1, 1);
  const p1 = clamp(Number.isFinite(curr.pressure) ? curr.pressure : 0.6, 0.1, 1);
  const spread0 = Math.max(6, baseDiameterPx * (0.95 + p0 * 0.75) * 0.5);
  const spread1 = Math.max(6, baseDiameterPx * (0.95 + p1 * 0.75) * 0.5);

  // Estimate stroke flick speed (px/sec) to drive directional fling & droplet elongation
  const dtMs = clamp(Number.isFinite(curr.dtMs) && (curr.dtMs ?? 0) > 0 ? curr.dtMs! : 16, 4, 80);
  const speedPxPerSec = dist > 0.3 ? (dist / dtMs) * 1000 : 0;
  const flickNorm = clamp((speedPxPerSec - 180) / 1400, 0, 1);
  const moveAngle = dist > 0.4 ? Math.atan2(dy, dx) : state.rng() * TWO_PI;
  const cosM = Math.cos(moveAngle);
  const sinM = Math.sin(moveAngle);

  const stepPx = Math.max(5, Math.min(28, Math.min(spread0, spread1) * 0.44));
  const steps = dist < 0.2 ? 1 : Math.min(240, Math.max(1, Math.ceil(dist / stepPx)));

  ctx.save();
  for (let s = 0; s <= steps; s++) {
    if (s === 0 && state.started && dist >= 0.2) continue;
    const u = steps === 0 ? 1 : s / steps;
    const cx = x0 + dx * u;
    const cy = y0 + dy * u;
    const spread = spread0 + (spread1 - spread0) * u;
    const p = p0 + (p1 - p0) * u;

    // Physical paint-drop scale: grows gently from fine to medium brush, then caps cleanly
    // while increasing droplet density across wide spray swaths
    const dropScale = clamp(0.55 + Math.min(spread, 44) / 56, 0.55, 1.32);
    const drops = Math.min(22, Math.max(5, Math.round(4 + spread * 0.16 + p * 6 + flickNorm * 4)));

    for (let d = 0; d < drops; d++) {
      const a = state.rng() * TWO_PI;
      // Heavy-tailed radial distribution + forward directional fling on brisk flicks
      const rFactor = Math.pow(state.rng(), 0.56) * (state.rng() > 0.84 ? 1.5 : 1.0);
      const forwardFling = flickNorm * spread * (0.2 + state.rng() * 0.55);
      const gx = cx + Math.cos(a) * spread * rFactor + cosM * forwardFling;
      const gy = cy + Math.sin(a) * spread * rFactor + sinM * forwardFling;

      const isLarge = state.rng() > 0.8;
      const dropR = isLarge
        ? (2.2 + state.rng() * 4.8) * dropScale // Capped ~2.2..9.2px
        : (0.75 + state.rng() * 1.75) * dropScale; // Crisp fine mist ~0.75..3.3px
      const alpha = clamp(0.64 + state.rng() * 0.36, 0.58, 1);
      ctx.fillStyle = `rgba(${rgb.r},${rgb.g},${rgb.b},${alpha.toFixed(3)})`;

      ctx.beginPath();
      if (isLarge && (flickNorm > 0.2 || state.rng() > 0.45)) {
        // Organic paint splash elongated along the flick direction
        const elong = 1.12 + flickNorm * 0.65 + state.rng() * 0.35;
        const splashAngle =
          flickNorm > 0.18 ? moveAngle + (state.rng() - 0.5) * 0.55 : state.rng() * Math.PI;
        ctx.ellipse(gx, gy, dropR * elong, dropR * 0.78, splashAngle, 0, TWO_PI);
      } else {
        ctx.arc(gx, gy, dropR, 0, TWO_PI);
      }
      ctx.fill();
    }
  }
  ctx.restore();

  state.started = true;
  state.distPx += dist;
}
