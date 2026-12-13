import { clamp } from '../../color';
import type { StrokePointLike } from '../../strokePrimitives';
import type { BrushRenderContext, BrushStrokeState } from '../types';
import { clampCoord, disposeBaseStrokeState, TWO_PI } from './shared';

const SPLATTER_ALPHA_BUCKETS = 6;
const SPLATTER_FLUSH_DROP_THRESHOLD = 4800;

// Shape tags stored in per-bucket numeric queues:
// 0 = circle:  [0, gx, gy, r]
// 1 = ellipse: [1, gx, gy, rx, ry, angle]
const DROP_CIRCLE = 0;
const DROP_ELLIPSE = 1;

interface SplatterBatchState {
  palette: string[];
  buckets: number[][];
  pendingDrops: number;
}

const splatterBatchStates = new WeakMap<BrushStrokeState, SplatterBatchState>();

function getOrCreateSplatterBatch(
  state: BrushStrokeState,
  rgb: { r: number; g: number; b: number },
): SplatterBatchState {
  const existing = splatterBatchStates.get(state);
  if (existing) return existing;

  const palette = new Array<string>(SPLATTER_ALPHA_BUCKETS);
  const buckets: number[][] = new Array(SPLATTER_ALPHA_BUCKETS);
  for (let i = 0; i < SPLATTER_ALPHA_BUCKETS; i++) {
    const a = clamp(0.64 + ((i + 0.5) / SPLATTER_ALPHA_BUCKETS) * 0.36, 0.58, 1);
    palette[i] = `rgba(${rgb.r},${rgb.g},${rgb.b},${a.toFixed(3)})`;
    buckets[i] = [];
  }

  const created: SplatterBatchState = {
    palette,
    buckets,
    pendingDrops: 0,
  };
  splatterBatchStates.set(state, created);
  return created;
}

function flushSplatterBatch(batch: SplatterBatchState, ctx: BrushRenderContext['ctx']): void {
  if (batch.pendingDrops <= 0) return;

  ctx.save();
  const { palette, buckets } = batch;
  for (let b = 0; b < SPLATTER_ALPHA_BUCKETS; b++) {
    const q = buckets[b];
    if (q.length === 0) continue;
    ctx.fillStyle = palette[b];
    ctx.beginPath();
    let i = 0;
    while (i < q.length) {
      const kind = q[i++];
      if (kind === DROP_ELLIPSE) {
        const gx = q[i++];
        const gy = q[i++];
        const rx = q[i++];
        const ry = q[i++];
        const ang = q[i++];
        ctx.moveTo(gx + Math.cos(ang) * rx, gy + Math.sin(ang) * rx);
        ctx.ellipse(gx, gy, rx, ry, ang, 0, TWO_PI);
      } else {
        const gx = q[i++];
        const gy = q[i++];
        const r = q[i++];
        if (r <= 1.75) {
          ctx.rect(gx - r, gy - r, r * 2, r * 2);
        } else {
          ctx.moveTo(gx + r, gy);
          ctx.arc(gx, gy, r, 0, TWO_PI);
        }
      }
    }
    ctx.fill();
    q.length = 0;
  }
  batch.pendingDrops = 0;
  ctx.restore();
}

/**
 * Frozen renderer for STROKE_TOOL_SPLATTER.
 * Organic paint droplets and fine mist speckles with physical droplet size caps and
 * velocity-responsive directional flicking along the stroke trajectory.
 *
 * Uses 6-bucket alpha batching so multi-thousand-point splatter artworks draw and replay
 * with ~50x fewer Canvas2D fill calls while preserving exact droplet placement.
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
  const rng = state.rng;
  const moveAngle = dist > 0.4 ? Math.atan2(dy, dx) : rng() * TWO_PI;
  const cosM = Math.cos(moveAngle);
  const sinM = Math.sin(moveAngle);

  const stepPx = Math.max(5, Math.min(28, Math.min(spread0, spread1) * 0.44));
  const steps = dist < 0.2 ? 1 : Math.min(240, Math.max(1, Math.ceil(dist / stepPx)));

  const batch = getOrCreateSplatterBatch(state, rgb);
  const buckets = batch.buckets;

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
      const a = rng() * TWO_PI;
      // Heavy-tailed radial distribution + forward directional fling on brisk flicks
      const rFactor = Math.pow(rng(), 0.56) * (rng() > 0.84 ? 1.5 : 1.0);
      const forwardFling = flickNorm * spread * (0.2 + rng() * 0.55);
      const gx = cx + Math.cos(a) * spread * rFactor + cosM * forwardFling;
      const gy = cy + Math.sin(a) * spread * rFactor + sinM * forwardFling;

      const isLarge = rng() > 0.8;
      const dropR = isLarge
        ? (2.2 + rng() * 4.8) * dropScale // Capped ~2.2..9.2px
        : (0.75 + rng() * 1.75) * dropScale; // Crisp fine mist ~0.75..3.3px
      const alphaBucket = Math.min(
        SPLATTER_ALPHA_BUCKETS - 1,
        Math.floor(rng() * SPLATTER_ALPHA_BUCKETS),
      );
      const q = buckets[alphaBucket];

      if (isLarge && (flickNorm > 0.2 || rng() > 0.45)) {
        // Organic paint splash elongated along the flick direction
        const elong = 1.12 + flickNorm * 0.65 + rng() * 0.35;
        const splashAngle =
          flickNorm > 0.18 ? moveAngle + (rng() - 0.5) * 0.55 : rng() * Math.PI;
        q.push(DROP_ELLIPSE, gx, gy, dropR * elong, dropR * 0.78, splashAngle);
      } else {
        q.push(DROP_CIRCLE, gx, gy, dropR);
      }
    }
    batch.pendingDrops += drops;
  }

  state.started = true;
  state.distPx += dist;

  if (batch.pendingDrops >= SPLATTER_FLUSH_DROP_THRESHOLD) {
    flushSplatterBatch(batch, ctx);
  }
}

export function flushLiveSplatterFrame(state: BrushStrokeState, rc: BrushRenderContext): void {
  const batch = splatterBatchStates.get(state);
  if (batch) {
    flushSplatterBatch(batch, rc.ctx);
  }
}

export function finalizeSplatterStroke(state: BrushStrokeState, rc: BrushRenderContext): void {
  const batch = splatterBatchStates.get(state);
  if (batch) {
    flushSplatterBatch(batch, rc.ctx);
  }
}

export function disposeSplatterState(state: BrushStrokeState): void {
  splatterBatchStates.delete(state);
  disposeBaseStrokeState(state);
}
