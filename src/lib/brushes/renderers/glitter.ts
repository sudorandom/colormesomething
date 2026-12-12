import { clamp } from '../../color';
import type { StrokePointLike } from '../../strokePrimitives';
import { hslToRgb, rgbToHsl } from '../pigmentMix';
import type { BrushRenderContext, BrushStrokeState } from '../types';
import { clampCoord, TWO_PI } from './shared';

function drawFourPointStar(
  ctx: BrushRenderContext['ctx'],
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
  angle: number,
): void {
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const a = angle + (i * Math.PI) / 4;
    const rad = i % 2 === 0 ? outerR : innerR;
    const px = cx + Math.cos(a) * rad;
    const py = cy + Math.sin(a) * rad;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fill();
}

function wrapAngleDiff(delta: number): number {
  let d = delta;
  while (d > Math.PI) d -= TWO_PI;
  while (d < -Math.PI) d += TWO_PI;
  return d;
}

/**
 * Frozen renderer for STROKE_TOOL_GLITTER.
 * Seamless non-compounding tinted gel ribbon scattered with dense, physically capped
 * star, diamond, and glint glitter flakes (large brush sizes spread denser fine glitter
 * dust rather than oversized cartoon stickers).
 */
export function renderGlitterSegment(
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
  const r0 = Math.max(3, baseDiameterPx * (0.62 + p0 * 0.4) * 0.5);
  const r1 = Math.max(3, baseDiameterPx * (0.62 + p1 * 0.4) * 0.5);

  const baseHsl = rgbToHsl(rgb.r, rgb.g, rgb.b);
  const stepPx = Math.max(4.0, Math.min(22, Math.min(r0, r1) * 0.42));
  const steps = dist < 0.2 ? 1 : Math.min(240, Math.max(1, Math.ceil(dist / stepPx)));

  ctx.save();
  // Seamless translucent tinted gel ribbon underneath the sparkles (abutting mitered quad = zero round-cap joint beads)
  ctx.fillStyle = `rgba(${rgb.r},${rgb.g},${rgb.b},0.20)`;
  const gr0 = r0 * 0.85;
  const gr1 = r1 * 0.85;
  if (dist < 0.25) {
    if (!state.started) {
      ctx.beginPath();
      ctx.arc(x1, y1, gr1, 0, TWO_PI);
      ctx.fill();
    }
  } else {
    const moveAngle = Math.atan2(dy, dx);
    let angle0 = moveAngle;
    let angle1 = moveAngle;
    if (state.started && Number.isFinite(state.loadedAlpha) && state.loadedAlpha > 0) {
      // Reuse state.lastX to store smoothed prior ribbon angle while loadedAlpha === 1 marks initialized
      const prevAngle = state.lastX;
      const diff = wrapAngleDiff(moveAngle - prevAngle);
      if (Math.abs(diff) <= Math.PI * 0.55) {
        angle0 = prevAngle;
        angle1 = prevAngle + diff * 0.72;
      }
    } else if (!state.started) {
      // Soft rounded entry cap only on stroke start
      ctx.beginPath();
      ctx.arc(x0, y0, gr0, moveAngle + Math.PI * 0.5, moveAngle + Math.PI * 1.5);
      ctx.fill();
    }
    state.lastX = angle1;
    state.loadedAlpha = 1;

    const nx0 = -Math.sin(angle0);
    const ny0 = Math.cos(angle0);
    const nx1 = -Math.sin(angle1);
    const ny1 = Math.cos(angle1);

    ctx.beginPath();
    ctx.moveTo(x0 + nx0 * gr0, y0 + ny0 * gr0);
    ctx.lineTo(x1 + nx1 * gr1, y1 + ny1 * gr1);
    ctx.lineTo(x1 - nx1 * gr1, y1 - ny1 * gr1);
    ctx.lineTo(x0 - nx0 * gr0, y0 - ny0 * gr0);
    ctx.closePath();
    ctx.fill();
  }

  for (let s = 0; s <= steps; s++) {
    if (s === 0 && state.started && dist >= 0.2) continue;
    const u = steps === 0 ? 1 : s / steps;
    const cx = x0 + dx * u;
    const cy = y0 + dy * u;
    const r = r0 + (r1 - r0) * u;

    // Physical glitter flake scale: grows gently at tiny sizes, caps cleanly so wide swaths
    // scatter dense sparkling craft glitter dust instead of giant sticker stars
    const flakeScale = clamp(0.45 + Math.min(r, 28) / 36, 0.5, 1.22);
    const count = Math.min(24, Math.max(4, Math.round(3 + r * 0.42)));

    for (let k = 0; k < count; k++) {
      const angle = state.rng() * TWO_PI;
      const spread = Math.pow(state.rng(), 0.68) * r * 1.12;
      const gx = cx + Math.cos(angle) * spread;
      const gy = cy + Math.sin(angle) * spread;

      const hueShift = (state.rng() - 0.5) * 34;
      const isHighlight = state.rng() > 0.65;
      const light = isHighlight
        ? clamp(0.86 + state.rng() * 0.13, 0.85, 0.99)
        : clamp(baseHsl.l + (state.rng() - 0.35) * 0.36, 0.28, 0.92);
      const sat = isHighlight ? clamp(baseHsl.s * 0.45, 0, 0.5) : clamp(baseHsl.s + 0.14, 0.12, 1);
      const c = hslToRgb(baseHsl.h + hueShift, sat, light);
      const alpha = clamp(0.68 + state.rng() * 0.32, 0.65, 1);
      ctx.fillStyle = `rgba(${c.r},${c.g},${c.b},${alpha.toFixed(3)})`;

      const roll = state.rng();
      const rot = state.rng() * Math.PI;
      if (roll > 0.78) {
        // Crisp 4-point star glint (physically capped ~2.4..8.4px radius)
        const starR = (2.4 + state.rng() * 4.5) * flakeScale;
        drawFourPointStar(ctx, gx, gy, starR, starR * 0.26, rot);
      } else if (roll > 0.36) {
        // Faceted rotated diamond craft flake (~1.6..4.8px radius)
        const flakeR = (1.5 + state.rng() * 2.5) * flakeScale;
        const cr = Math.cos(rot) * flakeR * 0.92;
        const sr = Math.sin(rot) * flakeR * 0.92;
        ctx.beginPath();
        ctx.moveTo(gx + cr, gy + sr);
        ctx.lineTo(gx - sr, gy + cr);
        ctx.lineTo(gx - cr, gy - sr);
        ctx.lineTo(gx + sr, gy - cr);
        ctx.closePath();
        ctx.fill();
      } else {
        // Fine bright glitter dust speck (~0.9..2.2px radius)
        const dotR = (0.85 + state.rng() * 1.05) * flakeScale;
        ctx.beginPath();
        ctx.arc(gx, gy, dotR, 0, TWO_PI);
        ctx.fill();
      }
    }
  }
  ctx.restore();
  state.started = true;
  state.distPx += dist;
}
