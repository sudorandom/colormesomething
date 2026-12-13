import { clamp } from '../../color';
import type { StrokePointLike } from '../../strokePrimitives';
import { hslToRgb, rgbToHsl } from '../pigmentMix';
import type { BrushRenderContext, BrushStrokeState } from '../types';
import { clampCoord, disposeBaseStrokeState, TWO_PI } from './shared';

const GLITTER_PALETTE_SIZE = 24;
const GLITTER_FLUSH_FLAKE_THRESHOLD = 1200;
const SQRT1_2 = Math.SQRT1_2;

// Shape tags stored in per-bucket numeric queues:
// 0 = 4-point star: [0, gx, gy, outerR, cosR, sinR]
// 1 = diamond:      [1, gx, gy, cr, sr]
// 2 = dot:          [2, gx, gy, dotR]
const SHAPE_STAR = 0;
const SHAPE_DIAMOND = 1;
const SHAPE_DOT = 2;

// Ribbon tags stored in ribbonQueue:
// 0 = full circle cap: [0, cx, cy, r]
// 1 = half arc cap:    [1, cx, cy, r, startAngle, endAngle]
// 2 = mitered quad:    [2, x0, y0, x1, y1, x2, y2, x3, y3]
const RIBBON_CIRCLE = 0;
const RIBBON_HALF_ARC = 1;
const RIBBON_QUAD = 2;

interface GlitterBatchState {
  gelFillStyle: string;
  palette: string[];
  ribbonQueue: number[];
  buckets: number[][];
  pendingFlakes: number;
}

const glitterBatchStates = new WeakMap<BrushStrokeState, GlitterBatchState>();

function getOrCreateGlitterBatch(
  state: BrushStrokeState,
  rgb: { r: number; g: number; b: number },
): GlitterBatchState {
  const existing = glitterBatchStates.get(state);
  if (existing) return existing;

  const baseHsl = rgbToHsl(rgb.r, rgb.g, rgb.b);
  const hueOffsets = [-11.3, 0, 11.3];
  const baseLightSamples = [0.17, 0.5, 0.83];
  const baseAlphas = [0.76, 0.94];
  const baseSat = clamp(baseHsl.s + 0.14, 0.12, 1);
  const hiSat = clamp(baseHsl.s * 0.45, 0, 0.5);

  const palette = new Array<string>(GLITTER_PALETTE_SIZE);
  // 0..17: 3 hue x 3 lightness x 2 alpha buckets
  let idx = 0;
  for (let h = 0; h < 3; h++) {
    for (let l = 0; l < 3; l++) {
      const light = clamp(baseHsl.l + (baseLightSamples[l] - 0.35) * 0.36, 0.28, 0.92);
      const c = hslToRgb(baseHsl.h + hueOffsets[h], baseSat, light);
      for (let a = 0; a < 2; a++) {
        palette[idx++] = `rgba(${c.r},${c.g},${c.b},${baseAlphas[a]})`;
      }
    }
  }
  // 18..23: 3 hue x 2 highlight buckets
  const hiLights = [0.89, 0.96];
  const hiAlphas = [0.82, 0.96];
  for (let h = 0; h < 3; h++) {
    for (let l = 0; l < 2; l++) {
      const c = hslToRgb(baseHsl.h + hueOffsets[h], hiSat, hiLights[l]);
      palette[idx++] = `rgba(${c.r},${c.g},${c.b},${hiAlphas[l]})`;
    }
  }

  const buckets: number[][] = new Array(GLITTER_PALETTE_SIZE);
  for (let i = 0; i < GLITTER_PALETTE_SIZE; i++) {
    buckets[i] = [];
  }

  const created: GlitterBatchState = {
    gelFillStyle: `rgba(${rgb.r},${rgb.g},${rgb.b},0.20)`,
    palette,
    ribbonQueue: [],
    buckets,
    pendingFlakes: 0,
  };
  glitterBatchStates.set(state, created);
  return created;
}

function flushGlitterBatch(batch: GlitterBatchState, ctx: BrushRenderContext['ctx']): void {
  const ribbon = batch.ribbonQueue;
  const hasRibbon = ribbon.length > 0;
  const hasFlakes = batch.pendingFlakes > 0;
  if (!hasRibbon && !hasFlakes) return;

  ctx.save();
  if (hasRibbon) {
    ctx.fillStyle = batch.gelFillStyle;
    ctx.beginPath();
    let i = 0;
    while (i < ribbon.length) {
      const kind = ribbon[i++];
      if (kind === RIBBON_QUAD) {
        const x0 = ribbon[i++];
        const y0 = ribbon[i++];
        const x1 = ribbon[i++];
        const y1 = ribbon[i++];
        const x2 = ribbon[i++];
        const y2 = ribbon[i++];
        const x3 = ribbon[i++];
        const y3 = ribbon[i++];
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.lineTo(x3, y3);
        ctx.closePath();
      } else if (kind === RIBBON_HALF_ARC) {
        const cx = ribbon[i++];
        const cy = ribbon[i++];
        const r = ribbon[i++];
        const a0 = ribbon[i++];
        const a1 = ribbon[i++];
        ctx.moveTo(cx + Math.cos(a0) * r, cy + Math.sin(a0) * r);
        ctx.arc(cx, cy, r, a0, a1);
        ctx.closePath();
      } else {
        const cx = ribbon[i++];
        const cy = ribbon[i++];
        const r = ribbon[i++];
        ctx.moveTo(cx + r, cy);
        ctx.arc(cx, cy, r, 0, TWO_PI);
      }
    }
    ctx.fill();
    ribbon.length = 0;
  }

  if (hasFlakes) {
    const { palette, buckets } = batch;
    for (let b = 0; b < GLITTER_PALETTE_SIZE; b++) {
      const q = buckets[b];
      if (q.length === 0) continue;
      ctx.fillStyle = palette[b];
      ctx.beginPath();
      let i = 0;
      while (i < q.length) {
        const kind = q[i++];
        if (kind === SHAPE_STAR) {
          const gx = q[i++];
          const gy = q[i++];
          const outerR = q[i++];
          const cosR = q[i++];
          const sinR = q[i++];
          const innerD = outerR * 0.26 * SQRT1_2;
          const oc = cosR * outerR;
          const os = sinR * outerR;
          const icm = (cosR - sinR) * innerD;
          const icp = (cosR + sinR) * innerD;
          ctx.moveTo(gx + oc, gy + os);
          ctx.lineTo(gx + icm, gy + icp);
          ctx.lineTo(gx - os, gy + oc);
          ctx.lineTo(gx - icp, gy + icm);
          ctx.lineTo(gx - oc, gy - os);
          ctx.lineTo(gx - icm, gy - icp);
          ctx.lineTo(gx + os, gy - oc);
          ctx.lineTo(gx + icp, gy - icm);
          ctx.closePath();
        } else if (kind === SHAPE_DIAMOND) {
          const gx = q[i++];
          const gy = q[i++];
          const cr = q[i++];
          const sr = q[i++];
          ctx.moveTo(gx + cr, gy + sr);
          ctx.lineTo(gx - sr, gy + cr);
          ctx.lineTo(gx - cr, gy - sr);
          ctx.lineTo(gx + sr, gy - cr);
          ctx.closePath();
        } else {
          const gx = q[i++];
          const gy = q[i++];
          const dotR = q[i++];
          ctx.moveTo(gx + dotR, gy);
          ctx.arc(gx, gy, dotR, 0, TWO_PI);
        }
      }
      ctx.fill();
      q.length = 0;
    }
    batch.pendingFlakes = 0;
  }
  ctx.restore();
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
 *
 * Uses per-stroke palette bucketing and batched path submission so multi-thousand-point
 * glitter artworks replay and draw interactively with ~50x fewer Canvas2D draw calls.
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

  const stepPx = Math.max(4.0, Math.min(22, Math.min(r0, r1) * 0.42));
  const steps = dist < 0.2 ? 1 : Math.min(240, Math.max(1, Math.ceil(dist / stepPx)));

  const batch = getOrCreateGlitterBatch(state, rgb);
  const ribbon = batch.ribbonQueue;
  const gr0 = r0 * 0.85;
  const gr1 = r1 * 0.85;

  // Seamless translucent tinted gel ribbon underneath the sparkles (abutting mitered quad = zero round-cap joint beads)
  if (dist < 0.25) {
    if (!state.started) {
      ribbon.push(RIBBON_CIRCLE, x1, y1, gr1);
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
      ribbon.push(RIBBON_HALF_ARC, x0, y0, gr0, moveAngle + Math.PI * 0.5, moveAngle + Math.PI * 1.5);
    }
    state.lastX = angle1;
    state.loadedAlpha = 1;

    const nx0 = -Math.sin(angle0);
    const ny0 = Math.cos(angle0);
    const nx1 = -Math.sin(angle1);
    const ny1 = Math.cos(angle1);

    ribbon.push(
      RIBBON_QUAD,
      x0 + nx0 * gr0,
      y0 + ny0 * gr0,
      x1 + nx1 * gr1,
      y1 + ny1 * gr1,
      x1 - nx1 * gr1,
      y1 - ny1 * gr1,
      x0 - nx0 * gr0,
      y0 - ny0 * gr0,
    );
  }

  const rng = state.rng;
  const buckets = batch.buckets;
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
      const angle = rng() * TWO_PI;
      const spread = Math.pow(rng(), 0.68) * r * 1.12;
      const gx = cx + Math.cos(angle) * spread;
      const gy = cy + Math.sin(angle) * spread;

      // Consume the exact same RNG sequence as the unbatched renderer so every flake lands identically
      const hueRand = rng();
      const isHighlight = rng() > 0.65;
      const lightRand = rng();
      const alphaRand = rng();

      const hIdx = hueRand < 0.3333 ? 0 : hueRand > 0.6667 ? 2 : 1;
      let bucketIdx: number;
      if (isHighlight) {
        const hiTier = lightRand > 0.5 || alphaRand > 0.65 ? 1 : 0;
        bucketIdx = 18 + hIdx * 2 + hiTier;
      } else {
        const lIdx = lightRand < 0.3333 ? 0 : lightRand > 0.6667 ? 2 : 1;
        const aIdx = alphaRand < 0.5 ? 0 : 1;
        bucketIdx = (hIdx * 3 + lIdx) * 2 + aIdx;
      }

      const q = buckets[bucketIdx];
      const roll = rng();
      const rot = rng() * Math.PI;
      if (roll > 0.78) {
        // Crisp 4-point star glint (physically capped ~2.4..8.4px radius)
        const starR = (2.4 + rng() * 4.5) * flakeScale;
        q.push(SHAPE_STAR, gx, gy, starR, Math.cos(rot), Math.sin(rot));
      } else if (roll > 0.36) {
        // Faceted rotated diamond craft flake (~1.6..4.8px radius)
        const flakeR = (1.5 + rng() * 2.5) * flakeScale;
        const cr = Math.cos(rot) * flakeR * 0.92;
        const sr = Math.sin(rot) * flakeR * 0.92;
        q.push(SHAPE_DIAMOND, gx, gy, cr, sr);
      } else {
        // Fine bright glitter dust speck (~0.9..2.2px radius)
        const dotR = (0.85 + rng() * 1.05) * flakeScale;
        q.push(SHAPE_DOT, gx, gy, dotR);
      }
    }
    batch.pendingFlakes += count;
  }

  state.started = true;
  state.distPx += dist;

  if (batch.pendingFlakes >= GLITTER_FLUSH_FLAKE_THRESHOLD) {
    flushGlitterBatch(batch, ctx);
  }
}

export function flushLiveGlitterFrame(state: BrushStrokeState, rc: BrushRenderContext): void {
  const batch = glitterBatchStates.get(state);
  if (batch) {
    flushGlitterBatch(batch, rc.ctx);
  }
}

export function finalizeGlitterStroke(state: BrushStrokeState, rc: BrushRenderContext): void {
  const batch = glitterBatchStates.get(state);
  if (batch) {
    flushGlitterBatch(batch, rc.ctx);
  }
}

export function disposeGlitterState(state: BrushStrokeState): void {
  glitterBatchStates.delete(state);
  disposeBaseStrokeState(state);
}
