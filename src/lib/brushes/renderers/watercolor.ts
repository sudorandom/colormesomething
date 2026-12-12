import type { RenderCanvas2D } from '../../artworkOpPrimitives';
import { clamp } from '../../color';
import type { Render2DContext, StrokePointLike } from '../../strokePrimitives';
import { mixPigmentRgb } from '../pigmentMix';
import type {
  BrushRenderContext,
  BrushRgb,
  BrushStrokeState,
  WatercolorStrokeState,
} from '../types';
import {
  clampCoord,
  createOffscreenSurface,
  drawTaperedCapsule,
  ensureStrokePigmentSnapshot,
  sampleSnapshotColor,
  TWO_PI,
} from './shared';

const WC_TILE_SIZE = 256;
const WC_SAMPLE_STRIDE = 7; // x, y, r, p, rgbR, rgbG, rgbB
const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([0x12345678]).buffer)[0] === 0x78;

// Reusable offscreen surfaces for exact merged-puddle silhouette & true outer capillary edge extraction
let sharedWcScratchCanvas: RenderCanvas2D | null = null;
let sharedWcScratchCtx: Render2DContext | null = null;
let sharedWcMaskCanvas: RenderCanvas2D | null = null;
let sharedWcMaskCtx: Render2DContext | null = null;
let sharedWcErodeCanvas: RenderCanvas2D | null = null;
let sharedWcErodeCtx: Render2DContext | null = null;
let sharedWcEdgeCanvas: RenderCanvas2D | null = null;
let sharedWcEdgeCtx: Render2DContext | null = null;

let cachedWcGranulationPattern: CanvasPattern | null = null;
let cachedWcPatternCtx: Render2DContext | null = null;
let cachedWcTileCanvas: RenderCanvas2D | null = null;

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
 * Generates a single seamless 256x256 cold-press cotton watercolor paper granulation mask.
 */
function getWcGranulationTile(): RenderCanvas2D | null {
  if (cachedWcTileCanvas) return cachedWcTileCanvas;
  const size = WC_TILE_SIZE;
  const canvas = createOffscreenSurface(size, size);
  if (!canvas) return null;
  const tctx = canvas.getContext('2d') as Render2DContext | null;
  if (!tctx) return null;

  const img = tctx.createImageData(size, size);
  const data32 = new Uint32Array(img.data.buffer);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const bloom = periodicValueNoise2D(u, v, 14, 31);
      const cotton = periodicValueNoise2D(u, v, 44, 71);
      const grain = periodicValueNoise2D(u, v, 112, 131);
      const raw = bloom * 0.36 + cotton * 0.42 + grain * 0.22;
      const norm = Math.max(0, Math.min(1, (raw - 0.16) / 0.66));
      const alpha = Math.round((0.58 + norm * 0.42) * 255);
      data32[y * size + x] = IS_LITTLE_ENDIAN
        ? ((alpha << 24) | 0x00ffffff) >>> 0
        : (0xffffff00 | alpha) >>> 0;
    }
  }
  tctx.putImageData(img, 0, 0);
  cachedWcTileCanvas = canvas;
  return canvas;
}

function ensureSizedSurface(
  existing: RenderCanvas2D | null,
  existingCtx: Render2DContext | null,
  reqW: number,
  reqH: number,
): { canvas: RenderCanvas2D; ctx: Render2DContext } | null {
  if (!existing || !existingCtx) {
    const c = createOffscreenSurface(reqW, reqH);
    if (!c) return null;
    const ctx = c.getContext('2d') as Render2DContext | null;
    if (!ctx) return null;
    return { canvas: c, ctx };
  }
  if (existing.width < reqW || existing.height < reqH) {
    existing.width = Math.max(existing.width, reqW);
    existing.height = Math.max(existing.height, reqH);
  }
  return { canvas: existing, ctx: existingCtx };
}

function getWcSurfaces(
  minW: number,
  minH: number,
): {
  scratch: RenderCanvas2D;
  scratchCtx: Render2DContext;
  mask: RenderCanvas2D;
  maskCtx: Render2DContext;
  erode: RenderCanvas2D;
  erodeCtx: Render2DContext;
  edge: RenderCanvas2D;
  edgeCtx: Render2DContext;
  pattern: CanvasPattern;
} | null {
  const reqW = Math.max(64, Math.ceil(minW / 64) * 64);
  const reqH = Math.max(64, Math.ceil(minH / 64) * 64);

  const s = ensureSizedSurface(sharedWcScratchCanvas, sharedWcScratchCtx, reqW, reqH);
  if (!s) return null;
  sharedWcScratchCanvas = s.canvas;
  sharedWcScratchCtx = s.ctx;

  const m = ensureSizedSurface(sharedWcMaskCanvas, sharedWcMaskCtx, reqW, reqH);
  if (!m) return null;
  sharedWcMaskCanvas = m.canvas;
  sharedWcMaskCtx = m.ctx;

  const e = ensureSizedSurface(sharedWcErodeCanvas, sharedWcErodeCtx, reqW, reqH);
  if (!e) return null;
  sharedWcErodeCanvas = e.canvas;
  sharedWcErodeCtx = e.ctx;

  const g = ensureSizedSurface(sharedWcEdgeCanvas, sharedWcEdgeCtx, reqW, reqH);
  if (!g) return null;
  sharedWcEdgeCanvas = g.canvas;
  sharedWcEdgeCtx = g.ctx;

  if (typeof s.ctx.createPattern !== 'function') return null;
  if (!cachedWcGranulationPattern || cachedWcPatternCtx !== s.ctx) {
    const tile = getWcGranulationTile();
    if (!tile) return null;
    const pat = s.ctx.createPattern(tile as CanvasImageSource, 'repeat');
    if (!pat) return null;
    cachedWcGranulationPattern = pat;
    cachedWcPatternCtx = s.ctx;
  }

  return {
    scratch: s.canvas,
    scratchCtx: s.ctx,
    mask: m.canvas,
    maskCtx: m.ctx,
    erode: e.canvas,
    erodeCtx: e.ctx,
    edge: g.canvas,
    edgeCtx: g.ctx,
    pattern: cachedWcGranulationPattern,
  };
}

function ensureWcState(state: BrushStrokeState): WatercolorStrokeState {
  if (state.wcState) return state.wcState;
  state.wcState = {
    samples: [],
    phaseL: state.rng() * TWO_PI,
    phaseR: state.rng() * TWO_PI,
    freqL: 0.02 + state.rng() * 0.022,
    freqR: 0.022 + state.rng() * 0.025,
  };
  return state.wcState;
}

const ERODE_DIRS: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [0.707, 0.707],
  [-0.707, 0.707],
  [0.707, -0.707],
  [-0.707, -0.707],
];

/**
 * Extracts a true outer-boundary-only capillary rim (`M \ erode(M, dist)`) from an arbitrary
 * merged puddle silhouette `mask` so self-intersections, loops, and hairpin turns merge into
 * one seamless wet pool with zero interior crossing lines.
 */
function buildErodedCapillaryBand(
  mask: RenderCanvas2D,
  erode: RenderCanvas2D,
  erodeCtx: Render2DContext,
  edgeCtx: Render2DContext,
  boxW: number,
  boxH: number,
  erodeDistPx: number,
  edgeColor: string,
): void {
  // 1. Erode mask inward by `erodeDistPx` using 8-directional destination-in intersection
  erodeCtx.save();
  erodeCtx.globalCompositeOperation = 'source-over';
  erodeCtx.globalAlpha = 1;
  erodeCtx.clearRect(0, 0, boxW, boxH);
  erodeCtx.drawImage(mask as CanvasImageSource, 0, 0, boxW, boxH, 0, 0, boxW, boxH);
  erodeCtx.globalCompositeOperation = 'destination-in';
  for (let i = 0; i < ERODE_DIRS.length; i++) {
    const ox = ERODE_DIRS[i][0] * erodeDistPx;
    const oy = ERODE_DIRS[i][1] * erodeDistPx;
    erodeCtx.drawImage(mask as CanvasImageSource, 0, 0, boxW, boxH, ox, oy, boxW, boxH);
  }
  erodeCtx.restore();

  // 2. Subtract eroded interior from full mask and tint to capillary pigment color
  edgeCtx.save();
  edgeCtx.globalCompositeOperation = 'source-over';
  edgeCtx.globalAlpha = 1;
  edgeCtx.clearRect(0, 0, boxW, boxH);
  edgeCtx.drawImage(mask as CanvasImageSource, 0, 0, boxW, boxH, 0, 0, boxW, boxH);
  edgeCtx.globalCompositeOperation = 'destination-out';
  edgeCtx.drawImage(erode as CanvasImageSource, 0, 0, boxW, boxH, 0, 0, boxW, boxH);
  edgeCtx.globalCompositeOperation = 'source-in';
  edgeCtx.fillStyle = edgeColor;
  edgeCtx.fillRect(0, 0, boxW, boxH);
  edgeCtx.restore();
}

/**
 * Renders the ENTIRE accumulated watercolor stroke as ONE seamlessly merged translucent puddle
 * with world-space cotton granulation and a true outer-boundary-only soft capillary edge
 * (zero interior crossing lines, zero hairpin bowties, zero overlap ribs).
 */
function drawUnifiedWatercolorPuddle(state: BrushStrokeState, rc: BrushRenderContext): void {
  const wc = state.wcState;
  if (!wc || wc.samples.length < WC_SAMPLE_STRIDE) return;

  const { ctx, width, height, opacity } = rc;
  const samples = wc.samples;
  const count = samples.length / WC_SAMPLE_STRIDE;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  let pSum = 0;
  let radSum = 0;
  for (let i = 0; i < count; i++) {
    const base = i * WC_SAMPLE_STRIDE;
    const x = samples[base];
    const y = samples[base + 1];
    const r = samples[base + 2];
    const pad = r * 1.25 + 10;
    if (x - pad < minX) minX = x - pad;
    if (y - pad < minY) minY = y - pad;
    if (x + pad > maxX) maxX = x + pad;
    if (y + pad > maxY) maxY = y + pad;
    pSum += samples[base + 3];
    rSum += samples[base + 4];
    gSum += samples[base + 5];
    bSum += samples[base + 6];
    radSum += r;
  }

  const boxX = Math.max(0, Math.floor(minX));
  const boxY = Math.max(0, Math.floor(minY));
  const boxR = Math.min(width, Math.ceil(maxX));
  const boxB = Math.min(height, Math.ceil(maxY));
  const boxW = boxR - boxX;
  const boxH = boxB - boxY;
  if (boxW <= 0 || boxH <= 0) return;

  const avgRgb: BrushRgb = {
    r: Math.round(rSum / count),
    g: Math.round(gSum / count),
    b: Math.round(bSum / count),
  };
  const avgP = pSum / count;
  const avgR = radSum / count;

  const bodyAlpha = clamp(opacity * (0.34 + avgP * 0.26), 0.1, 0.68);
  const dr = Math.round(avgRgb.r * 0.72);
  const dg = Math.round(avgRgb.g * 0.72);
  const db = Math.round(avgRgb.b * 0.72);

  // Paint the unified opaque puddle union silhouette (every crossing, loop, and hairpin merges cleanly)
  const paintMergedSilhouette = (target: Render2DContext, fillStyle: string) => {
    target.fillStyle = fillStyle;
    if (count === 1) {
      target.beginPath();
      target.arc(samples[0], samples[1], samples[2], 0, TWO_PI);
      target.fill();
      return;
    }
    let cumDist = 0;
    for (let i = 0; i < count - 1; i++) {
      const b0 = i * WC_SAMPLE_STRIDE;
      const b1 = (i + 1) * WC_SAMPLE_STRIDE;
      const ax = samples[b0];
      const ay = samples[b0 + 1];
      const bx = samples[b1];
      const by = samples[b1 + 1];
      const segD = Math.hypot(bx - ax, by - ay);
      const wob0 = 1 + Math.sin(cumDist * wc.freqL + wc.phaseL) * 0.065;
      const wob1 = 1 + Math.sin((cumDist + segD) * wc.freqL + wc.phaseL) * 0.065;
      const ar = samples[b0 + 2] * wob0;
      const br = samples[b1 + 2] * wob1;
      drawTaperedCapsule(target, ax, ay, ar, bx, by, br);
      cumDist += segD;
    }
  };

  const surfaces = getWcSurfaces(boxW, boxH);
  if (!surfaces) {
    // Headless Node mock fallback
    ctx.save();
    paintMergedSilhouette(ctx, `rgba(${avgRgb.r},${avgRgb.g},${avgRgb.b},${bodyAlpha.toFixed(3)})`);
    ctx.restore();
    return;
  }

  const { scratch, scratchCtx, mask, maskCtx, erode, erodeCtx, edge, edgeCtx, pattern } = surfaces;

  // 1. Build 100% opaque merged puddle silhouette `mask` in local box coordinates
  maskCtx.save();
  maskCtx.globalCompositeOperation = 'source-over';
  maskCtx.globalAlpha = 1;
  maskCtx.clearRect(0, 0, boxW, boxH);
  maskCtx.translate(-boxX, -boxY);
  paintMergedSilhouette(maskCtx, '#000000');
  maskCtx.restore();

  // 2. Fill unified translucent pigment body into `scratch`, clipped strictly to `mask`
  scratchCtx.save();
  scratchCtx.globalCompositeOperation = 'source-over';
  scratchCtx.globalAlpha = 1;
  scratchCtx.clearRect(0, 0, boxW, boxH);
  scratchCtx.drawImage(mask as CanvasImageSource, 0, 0, boxW, boxH, 0, 0, boxW, boxH);
  scratchCtx.globalCompositeOperation = 'source-in';

  const endBase = (count - 1) * WC_SAMPLE_STRIDE;
  if (
    count > 1 &&
    typeof scratchCtx.createLinearGradient === 'function' &&
    Math.hypot(samples[endBase] - samples[0], samples[endBase + 1] - samples[1]) > 8
  ) {
    const startRgb: BrushRgb = { r: samples[4], g: samples[5], b: samples[6] };
    const midBase = Math.floor(count / 2) * WC_SAMPLE_STRIDE;
    const midRgb: BrushRgb = {
      r: samples[midBase + 4],
      g: samples[midBase + 5],
      b: samples[midBase + 6],
    };
    const endRgb: BrushRgb = {
      r: samples[endBase + 4],
      g: samples[endBase + 5],
      b: samples[endBase + 6],
    };
    const grad = scratchCtx.createLinearGradient(
      samples[0] - boxX,
      samples[1] - boxY,
      samples[endBase] - boxX,
      samples[endBase + 1] - boxY,
    );
    grad.addColorStop(0, `rgba(${startRgb.r},${startRgb.g},${startRgb.b},${bodyAlpha.toFixed(3)})`);
    grad.addColorStop(0.5, `rgba(${midRgb.r},${midRgb.g},${midRgb.b},${bodyAlpha.toFixed(3)})`);
    grad.addColorStop(1, `rgba(${endRgb.r},${endRgb.g},${endRgb.b},${bodyAlpha.toFixed(3)})`);
    scratchCtx.fillStyle = grad;
  } else {
    scratchCtx.fillStyle = `rgba(${avgRgb.r},${avgRgb.g},${avgRgb.b},${bodyAlpha.toFixed(3)})`;
  }
  scratchCtx.fillRect(0, 0, boxW, boxH);

  // 3. Soft 2-tier outer capillary pigment pooling strictly along the TRUE merged outer boundary
  const outerRimPx = clamp(avgR * 0.08, 1.5, 4.5);
  const softRimPx = clamp(avgR * 0.17, 3.0, 9.0);
  const edgeRgbStr = `rgb(${dr},${dg},${db})`;

  scratchCtx.globalCompositeOperation = 'source-over';
  buildErodedCapillaryBand(mask, erode, erodeCtx, edgeCtx, boxW, boxH, softRimPx, edgeRgbStr);
  scratchCtx.globalAlpha = clamp(bodyAlpha * 0.28, 0.05, 0.24);
  scratchCtx.drawImage(edge as CanvasImageSource, 0, 0, boxW, boxH, 0, 0, boxW, boxH);

  buildErodedCapillaryBand(mask, erode, erodeCtx, edgeCtx, boxW, boxH, outerRimPx, edgeRgbStr);
  scratchCtx.globalAlpha = clamp(bodyAlpha * 0.44, 0.08, 0.36);
  scratchCtx.drawImage(edge as CanvasImageSource, 0, 0, boxW, boxH, 0, 0, boxW, boxH);

  // 4. Lock cold-press cotton watercolor granulation to world canvas coordinates
  scratchCtx.globalCompositeOperation = 'destination-in';
  scratchCtx.globalAlpha = 1;
  scratchCtx.translate(-boxX, -boxY);
  scratchCtx.fillStyle = pattern;
  scratchCtx.fillRect(boxX, boxY, boxW, boxH);
  scratchCtx.restore();

  ctx.drawImage(scratch as CanvasImageSource, 0, 0, boxW, boxH, boxX, boxY, boxW, boxH);
}

/**
 * Frozen renderer for STROKE_TOOL_WATERCOLOR (direct-blend pipeline).
 * Accumulates wet-on-wet pigment samples along the stroke and renders one seamlessly merged
 * translucent wash with world-space cotton granulation and a true outer-boundary capillary edge
 * in `flushLiveFrame` (live drawing) and `finalizeStroke` (replay).
 */
export function renderWatercolorSegment(
  state: BrushStrokeState,
  prev: StrokePointLike,
  curr: StrokePointLike,
  rc: BrushRenderContext,
): void {
  const { sourceCanvas, width, height, rgb, baseDiameterPx } = rc;
  const x0 = clampCoord(prev.x) * width;
  const y0 = clampCoord(prev.y) * height;
  const x1 = clampCoord(curr.x) * width;
  const y1 = clampCoord(curr.y) * height;
  const dist = Math.hypot(x1 - x0, y1 - y0);

  ensureStrokePigmentSnapshot(state, sourceCanvas, width, height);
  const wc = ensureWcState(state);

  const p0 = clamp(Number.isFinite(prev.pressure) ? prev.pressure : 0.6, 0.1, 1);
  const p1 = clamp(Number.isFinite(curr.pressure) ? curr.pressure : 0.6, 0.1, 1);
  const r0 = Math.max(3, baseDiameterPx * (0.64 + p0 * 0.56) * 0.5);
  const r1 = Math.max(3, baseDiameterPx * (0.64 + p1 * 0.56) * 0.5);

  if (!state.loadedRgb) {
    state.loadedRgb = { ...rgb };
  }

  const sampleAndPush = (x: number, y: number, r: number, p: number) => {
    const under = sampleSnapshotColor(state, x, y, width, height);
    if (under && under.alpha > 0.08) {
      const wetMix = mixPigmentRgb(rgb, under.rgb, clamp(0.42 * under.alpha, 0.1, 0.48));
      state.loadedRgb = mixPigmentRgb(state.loadedRgb ?? rgb, wetMix, 0.55);
    } else {
      state.loadedRgb = mixPigmentRgb(state.loadedRgb ?? rgb, rgb, 0.35);
    }
    const c = state.loadedRgb;
    wc.samples.push(x, y, r, p, c.r, c.g, c.b);
  };

  if (wc.samples.length === 0) {
    sampleAndPush(x0, y0, r0, p0);
  }

  if (dist >= 1.5) {
    const lastBase = wc.samples.length - WC_SAMPLE_STRIDE;
    const lx = wc.samples[lastBase];
    const ly = wc.samples[lastBase + 1];
    const segDist = Math.hypot(x1 - lx, y1 - ly);
    const minSpacing = Math.max(3.5, Math.min(12, r1 * 0.22));
    if (segDist >= minSpacing) {
      sampleAndPush(x1, y1, r1, p1);
    }
  }

  state.started = true;
  state.distPx += dist;
}

export function flushLiveWatercolorFrame(state: BrushStrokeState, rc: BrushRenderContext): void {
  drawUnifiedWatercolorPuddle(state, rc);
}

export function finalizeWatercolorStroke(state: BrushStrokeState, rc: BrushRenderContext): void {
  drawUnifiedWatercolorPuddle(state, rc);
}
