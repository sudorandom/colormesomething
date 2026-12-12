import type { RenderCanvas2D } from '../../artworkOpPrimitives';
import { clamp } from '../../color';
import { samplePaperTooth, type Render2DContext, type StrokePointLike } from '../../strokePrimitives';
import type { BrushRenderContext, BrushStrokeState } from '../types';
import { clampCoord, createOffscreenSurface, TWO_PI } from './shared';

const CHARCOAL_TILE_SIZE = 256;
const CHARCOAL_TIERS = 6;
const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([0x12345678]).buffer)[0] === 0x78;

let sharedCharcoalScratch: RenderCanvas2D | null = null;
let sharedCharcoalScratchCtx: Render2DContext | null = null;
let cachedCharcoalPatterns: CanvasPattern[] | null = null;
let cachedCharcoalPatternCtx: Render2DContext | null = null;
let cachedCharcoalTiles: RenderCanvas2D[] | null = null;

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function hashPeriodic2D(ix: number, iy: number, period: number, seed: number): number {
  const x = ((ix % period) + period) % period;
  const y = ((iy % period) + period) % period;
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function periodicValueNoise2D(u: number, v: number, period: number, seed: number): number {
  const fx = u * period;
  const fy = v * period;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;
  const sx = tx * tx * (3 - 2 * tx);
  const sy = ty * ty * (3 - 2 * ty);

  const n00 = hashPeriodic2D(x0, y0, period, seed);
  const n10 = hashPeriodic2D(x0 + 1, y0, period, seed);
  const n01 = hashPeriodic2D(x0, y0 + 1, period, seed);
  const n11 = hashPeriodic2D(x0 + 1, y0 + 1, period, seed);

  const nx0 = n00 + (n10 - n00) * sx;
  const nx1 = n01 + (n11 - n01) * sx;
  return nx0 + (nx1 - nx0) * sy;
}

/**
 * Generates 6 high-contrast coarse cold-press charcoal paper alpha tiles (light dusty dry
 * drag -> rich velvety pressed matte charcoal) locked to fixed physical world-space tooth.
 */
function getCharcoalPaperTiles(): RenderCanvas2D[] | null {
  if (cachedCharcoalTiles) return cachedCharcoalTiles;

  const size = CHARCOAL_TILE_SIZE;
  const field = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const v = y / size;
    // Subtle Ingres / laid charcoal paper parallel tooth ribs
    const laidRibs = Math.cos(uWave(v)) * 0.06;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      // Coarse, gritty dry charcoal tooth: rough ridges (~6px) + toothy dimples (~2.5px) + powdery grit (~1.2px)
      const coarse = periodicValueNoise2D(u, v, 38, 17);
      const medium = periodicValueNoise2D(u, v, 104, 61);
      const grit = periodicValueNoise2D(u, v, 208, 113);
      const raw = coarse * 0.34 + medium * 0.38 + grit * 0.28 + laidRibs;
      field[y * size + x] = Math.max(0, Math.min(1, (raw - 0.14) / 0.7));
    }
  }

  const tiles: RenderCanvas2D[] = [];
  for (let t = 0; t < CHARCOAL_TIERS; t++) {
    const frac = t / (CHARCOAL_TIERS - 1);
    const e0 = 0.44 - frac * 0.28; // High-contrast dry skip threshold
    const e1 = 0.84 - frac * 0.28;
    const floorA = frac * frac * 0.34; // Truly open dry skips at light pressure, velvety pack at heavy pressure
    const maxA = 0.84 + frac * 0.16;

    const canvas = createOffscreenSurface(size, size);
    if (!canvas) return null;
    const tctx = canvas.getContext('2d') as Render2DContext | null;
    if (!tctx) return null;
    const img = tctx.createImageData(size, size);
    const data32 = new Uint32Array(img.data.buffer);
    for (let i = 0; i < field.length; i++) {
      const a = Math.round((floorA + smoothstep(e0, e1, field[i]) * (maxA - floorA)) * 255);
      data32[i] = IS_LITTLE_ENDIAN
        ? ((a << 24) | 0x00ffffff) >>> 0
        : (0xffffff00 | a) >>> 0;
    }
    tctx.putImageData(img, 0, 0);
    tiles.push(canvas);
  }

  cachedCharcoalTiles = tiles;
  return tiles;
}

function uWave(v: number): number {
  return v * TWO_PI * 56;
}

function getCharcoalScratchSurface(
  minW: number,
  minH: number,
): { canvas: RenderCanvas2D; ctx: Render2DContext; patterns: CanvasPattern[] } | null {
  const reqW = Math.max(64, Math.ceil(minW / 64) * 64);
  const reqH = Math.max(64, Math.ceil(minH / 64) * 64);

  if (!sharedCharcoalScratch) {
    sharedCharcoalScratch = createOffscreenSurface(reqW, reqH);
    if (!sharedCharcoalScratch) return null;
    sharedCharcoalScratchCtx = sharedCharcoalScratch.getContext('2d') as Render2DContext | null;
    if (!sharedCharcoalScratchCtx) {
      sharedCharcoalScratch = null;
      return null;
    }
  } else if (sharedCharcoalScratch.width < reqW || sharedCharcoalScratch.height < reqH) {
    sharedCharcoalScratch.width = Math.max(sharedCharcoalScratch.width, reqW);
    sharedCharcoalScratch.height = Math.max(sharedCharcoalScratch.height, reqH);
  }

  const sctx = sharedCharcoalScratchCtx;
  if (!sctx || typeof sctx.createPattern !== 'function') return null;

  if (!cachedCharcoalPatterns || cachedCharcoalPatternCtx !== sctx) {
    const tiles = getCharcoalPaperTiles();
    if (!tiles) return null;
    const patterns: CanvasPattern[] = [];
    for (let i = 0; i < tiles.length; i++) {
      const pat = sctx.createPattern(tiles[i] as CanvasImageSource, 'repeat');
      if (!pat) return null;
      patterns.push(pat);
    }
    cachedCharcoalPatterns = patterns;
    cachedCharcoalPatternCtx = sctx;
  }

  return {
    canvas: sharedCharcoalScratch,
    ctx: sctx,
    patterns: cachedCharcoalPatterns,
  };
}

function drawChiselBody(
  ctx: Render2DContext,
  cx: number,
  cy: number,
  major: number,
  minor: number,
  angle: number,
  rgb: BrushRenderContext['rgb'],
  pressure: number,
  rng: () => number,
): void {
  const cosA = Math.cos(angle);
  const sinA = Math.sin(angle);
  const coreAlpha = clamp(0.42 + pressure * 0.44, 0.2, 0.9);
  const rimAlpha = clamp(0.18 + pressure * 0.22, 0.08, 0.46);

  // Soft outer powdery charcoal halo
  ctx.fillStyle = `rgba(${rgb.r},${rgb.g},${rgb.b},${rimAlpha.toFixed(3)})`;
  ctx.beginPath();
  ctx.ellipse(cx, cy, major * 1.12, minor * 1.16, angle, 0, TWO_PI);
  ctx.fill();

  // Velvety chisel body with slight organic jitter along the flat stick edge
  ctx.fillStyle = `rgba(${rgb.r},${rgb.g},${rgb.b},${coreAlpha.toFixed(3)})`;
  ctx.beginPath();
  const subStamps = 3;
  for (let i = 0; i < subStamps; i++) {
    const offAlong = ((i - 1) * 0.42 + (rng() - 0.5) * 0.16) * major;
    const offAcross = (rng() - 0.5) * 0.24 * minor;
    const sx = cx + offAlong * cosA - offAcross * sinA;
    const sy = cy + offAlong * sinA + offAcross * cosA;
    const rx = major * (0.48 + rng() * 0.16);
    const ry = minor * (0.76 + rng() * 0.22);
    ctx.moveTo(sx + rx * cosA, sy + rx * sinA);
    ctx.ellipse(sx, sy, rx, ry, angle + (rng() - 0.5) * 0.12, 0, TWO_PI);
  }
  ctx.fill();
}

/**
 * Frozen renderer for STROKE_TOOL_CHARCOAL.
 * Bold, velvety compressed charcoal stick: broad chisel dry drag masked by fixed world-space
 * coarse cold-press paper grain (zero pebbly scaling artifacts at huge sizes) plus fine
 * physical-scale powdery charcoal dust along ragged borders.
 */
export function renderCharcoalSegment(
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

  const p0 = clamp(Number.isFinite(prev.pressure) ? prev.pressure : 0.62, 0.08, 1);
  const p1 = clamp(Number.isFinite(curr.pressure) ? curr.pressure : 0.62, 0.08, 1);
  const t0 = clamp(Number.isFinite(prev.tilt) ? prev.tilt : 0, 0, 1);
  const t1 = clamp(Number.isFinite(curr.tilt) ? curr.tilt : 0, 0, 1);

  const r0 = Math.max(3.2, baseDiameterPx * (0.62 + p0 * 0.44 + t0 * 0.85) * 0.5);
  const r1 = Math.max(3.2, baseDiameterPx * (0.62 + p1 * 0.44 + t1 * 0.85) * 0.5);

  const hasAzimuth =
    (typeof curr.azimuth === 'number' && Math.abs(curr.azimuth) > 1e-4) ||
    (typeof prev.azimuth === 'number' && Math.abs(prev.azimuth) > 1e-4);
  const angle = hasAzimuth ? (curr.azimuth || prev.azimuth || -0.62) : -0.62;
  const cosA = Math.cos(angle);
  const sinA = Math.sin(angle);

  const maxR = Math.max(r0, r1);
  const maxMajor = maxR * (1.35 + Math.max(t0, t1) * 0.9);
  const stepPx = Math.max(2.6, Math.min(r0, r1) * 0.34);
  const steps = dist < 0.2 ? 1 : Math.min(260, Math.max(1, Math.ceil(dist / stepPx)));

  const pad = Math.ceil(maxMajor * 1.35 + 10);
  const boxX = Math.max(0, Math.floor(Math.min(x0, x1) - pad));
  const boxY = Math.max(0, Math.floor(Math.min(y0, y1) - pad));
  const boxR = Math.min(width, Math.ceil(Math.max(x0, x1) + pad));
  const boxB = Math.min(height, Math.ceil(Math.max(y0, y1) + pad));
  const boxW = boxR - boxX;
  const boxH = boxB - boxY;

  const dustRects: number[] = [];

  if (boxW > 0 && boxH > 0) {
    const avgP = (p0 + p1) * 0.5;
    const tier = Math.min(
      CHARCOAL_TIERS - 1,
      Math.max(0, Math.round(clamp((avgP - 0.1) / 0.86, 0, 1) * (CHARCOAL_TIERS - 1))),
    );
    const scratch = getCharcoalScratchSurface(boxW, boxH);

    const drawStamps = (targetCtx: Render2DContext) => {
      for (let s = 0; s <= steps; s++) {
        if (s === 0 && state.started && dist >= 0.2) continue;
        const u = steps === 0 ? 1 : s / steps;
        const cx = x0 + dx * u;
        const cy = y0 + dy * u;
        const r = r0 + (r1 - r0) * u;
        const p = p0 + (p1 - p0) * u;
        const tilt = t0 + (t1 - t0) * u;

        const major = r * (1.32 + tilt * 0.88);
        const minor = r * (0.58 - tilt * 0.14);

        drawChiselBody(targetCtx, cx, cy, major, minor, angle, rgb, p, state.rng);

        // Fine physical-scale powdery charcoal dust along ragged borders (capped at 0.9-2.4px)
        const dustCount = Math.min(8, Math.max(2, Math.round(r * 0.22)));
        for (let d = 0; d < dustCount; d++) {
          const a = state.rng() * TWO_PI;
          const rad = 0.82 + Math.pow(state.rng(), 0.72) * 0.58;
          const lx = Math.cos(a) * major * rad;
          const ly = Math.sin(a) * minor * (rad * 1.18);
          const dxPos = cx + lx * cosA - ly * sinA;
          const dyPos = cy + lx * sinA + ly * cosA;
          if (samplePaperTooth(dxPos * 0.52, dyPos * 0.52) < 0.48) continue;
          const dustSize = 0.9 + state.rng() * 1.5;
          dustRects.push(dxPos - dustSize * 0.5, dyPos - dustSize * 0.5, dustSize, dustSize);
        }
      }
    };

    if (scratch) {
      const sctx = scratch.ctx;
      sctx.clearRect(0, 0, boxW, boxH);
      sctx.save();
      sctx.translate(-boxX, -boxY);
      drawStamps(sctx);
      sctx.globalCompositeOperation = 'destination-in';
      sctx.fillStyle = scratch.patterns[tier];
      sctx.fillRect(boxX, boxY, boxW, boxH);
      sctx.restore();
      ctx.drawImage(scratch.canvas as CanvasImageSource, 0, 0, boxW, boxH, boxX, boxY, boxW, boxH);
    } else {
      ctx.save();
      drawStamps(ctx);
      ctx.restore();
    }
  }

  if (dustRects.length > 0) {
    ctx.save();
    ctx.fillStyle = `rgba(${rgb.r},${rgb.g},${rgb.b},0.26)`;
    ctx.beginPath();
    for (let i = 0; i < dustRects.length; i += 4) {
      ctx.rect(dustRects[i], dustRects[i + 1], dustRects[i + 2], dustRects[i + 3]);
    }
    ctx.fill();
    ctx.restore();
  }

  state.started = true;
  state.distPx += dist;
}
