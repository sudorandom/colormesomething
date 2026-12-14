import type { DirtyRect, RenderCanvas2D } from '../../artworkOpPrimitives';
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

// Reusable offscreen surfaces:
// - `mask` lives in world coordinates and accumulates capsules incrementally (O(1) per frame)
// - `scratch` holds the composited puddle for the active stroke bounding box
// - `halfMask`, `erode1`, `erode2`, `edge` run capillary rim extraction at downsampled resolution
let sharedWcScratchCanvas: RenderCanvas2D | null = null;
let sharedWcScratchCtx: Render2DContext | null = null;
let sharedWcMaskCanvas: RenderCanvas2D | null = null;
let sharedWcMaskCtx: Render2DContext | null = null;
let sharedWcMaskGen = 0;
let sharedWcMaskDirty: DirtyRect | null = null;

let sharedWcHalfMaskCanvas: RenderCanvas2D | null = null;
let sharedWcHalfMaskCtx: Render2DContext | null = null;
let sharedWcErode1Canvas: RenderCanvas2D | null = null;
let sharedWcErode1Ctx: Render2DContext | null = null;
let sharedWcErode2Canvas: RenderCanvas2D | null = null;
let sharedWcErode2Ctx: Render2DContext | null = null;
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
): { canvas: RenderCanvas2D; ctx: Render2DContext; resized: boolean } | null {
  if (!existing || !existingCtx) {
    const c = createOffscreenSurface(reqW, reqH);
    if (!c) return null;
    const ctx = c.getContext('2d') as Render2DContext | null;
    if (!ctx) return null;
    return { canvas: c, ctx, resized: true };
  }
  if (existing.width < reqW || existing.height < reqH) {
    existing.width = Math.max(existing.width, reqW);
    existing.height = Math.max(existing.height, reqH);
    return { canvas: existing, ctx: existingCtx, resized: true };
  }
  return { canvas: existing, ctx: existingCtx, resized: false };
}

function getWcSurfaces(
  canvasW: number,
  canvasH: number,
  boxW: number,
  boxH: number,
  edgeW: number,
  edgeH: number,
): {
  scratch: RenderCanvas2D;
  scratchCtx: Render2DContext;
  mask: RenderCanvas2D;
  maskCtx: Render2DContext;
  maskResized: boolean;
  halfMask: RenderCanvas2D;
  halfMaskCtx: Render2DContext;
  erode1: RenderCanvas2D;
  erode1Ctx: Render2DContext;
  erode2: RenderCanvas2D;
  erode2Ctx: Render2DContext;
  edge: RenderCanvas2D;
  edgeCtx: Render2DContext;
  pattern: CanvasPattern;
} | null {
  const reqMaskW = Math.max(64, Math.ceil(canvasW / 64) * 64);
  const reqMaskH = Math.max(64, Math.ceil(canvasH / 64) * 64);
  const reqScratchW = Math.max(64, Math.ceil(boxW / 64) * 64);
  const reqScratchH = Math.max(64, Math.ceil(boxH / 64) * 64);
  const reqEdgeW = Math.max(32, Math.ceil(edgeW / 32) * 32);
  const reqEdgeH = Math.max(32, Math.ceil(edgeH / 32) * 32);

  const s = ensureSizedSurface(sharedWcScratchCanvas, sharedWcScratchCtx, reqScratchW, reqScratchH);
  if (!s) return null;
  sharedWcScratchCanvas = s.canvas;
  sharedWcScratchCtx = s.ctx;

  const m = ensureSizedSurface(sharedWcMaskCanvas, sharedWcMaskCtx, reqMaskW, reqMaskH);
  if (!m) return null;
  sharedWcMaskCanvas = m.canvas;
  sharedWcMaskCtx = m.ctx;

  const hm = ensureSizedSurface(sharedWcHalfMaskCanvas, sharedWcHalfMaskCtx, reqEdgeW, reqEdgeH);
  if (!hm) return null;
  sharedWcHalfMaskCanvas = hm.canvas;
  sharedWcHalfMaskCtx = hm.ctx;

  const e1 = ensureSizedSurface(sharedWcErode1Canvas, sharedWcErode1Ctx, reqEdgeW, reqEdgeH);
  if (!e1) return null;
  sharedWcErode1Canvas = e1.canvas;
  sharedWcErode1Ctx = e1.ctx;

  const e2 = ensureSizedSurface(sharedWcErode2Canvas, sharedWcErode2Ctx, reqEdgeW, reqEdgeH);
  if (!e2) return null;
  sharedWcErode2Canvas = e2.canvas;
  sharedWcErode2Ctx = e2.ctx;

  const g = ensureSizedSurface(sharedWcEdgeCanvas, sharedWcEdgeCtx, reqEdgeW, reqEdgeH);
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
    maskResized: m.resized,
    halfMask: hm.canvas,
    halfMaskCtx: hm.ctx,
    erode1: e1.canvas,
    erode1Ctx: e1.ctx,
    erode2: e2.canvas,
    erode2Ctx: e2.ctx,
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
    minX: Infinity,
    minY: Infinity,
    maxX: -Infinity,
    maxY: -Infinity,
    rSum: 0,
    gSum: 0,
    bSum: 0,
    pSum: 0,
    radSum: 0,
    maskGen: 0,
    drawnSamples: 0,
    cumDist: 0,
    lastBlitRect: null,
  };
  return state.wcState;
}

const ERODE_DIRS_8: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [0.707, 0.707],
  [-0.707, 0.707],
  [0.707, -0.707],
  [-0.707, -0.707],
];

const ERODE_DIRS_4: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

/**
 * Computes both capillary rim tiers (`outerRim` + `softRim`) on a compact downsampled surface
 * using chained erosion (`erode2 = erode(erode1, soft - outer)`) and merges both disjoint bands
 * into `edge` so the caller composites them onto `scratch` in one single upscaled drawImage.
 */
function buildTwoTierCapillaryOverlay(
  mask: RenderCanvas2D,
  boxX: number,
  boxY: number,
  boxW: number,
  boxH: number,
  halfMask: RenderCanvas2D,
  halfMaskCtx: Render2DContext,
  erode1: RenderCanvas2D,
  erode1Ctx: Render2DContext,
  erode2: RenderCanvas2D,
  erode2Ctx: Render2DContext,
  edgeCtx: Render2DContext,
  ew: number,
  eh: number,
  outerRimScaled: number,
  deltaRimScaled: number,
  dr: number,
  dg: number,
  db: number,
  alphaSoft: number,
  alphaOuter: number,
): void {
  // 1. Downscale world-space mask sub-rect into compact halfMask
  halfMaskCtx.save();
  halfMaskCtx.globalCompositeOperation = 'source-over';
  halfMaskCtx.globalAlpha = 1;
  halfMaskCtx.clearRect(0, 0, ew, eh);
  halfMaskCtx.drawImage(mask as CanvasImageSource, boxX, boxY, boxW, boxH, 0, 0, ew, eh);
  halfMaskCtx.restore();

  // 2. Erode halfMask inward by outerRimScaled (8-directional for crisp uniform outer rim)
  erode1Ctx.save();
  erode1Ctx.globalCompositeOperation = 'source-over';
  erode1Ctx.globalAlpha = 1;
  erode1Ctx.clearRect(0, 0, ew, eh);
  erode1Ctx.drawImage(halfMask as CanvasImageSource, 0, 0, ew, eh, 0, 0, ew, eh);
  erode1Ctx.globalCompositeOperation = 'destination-in';
  for (let i = 0; i < ERODE_DIRS_8.length; i++) {
    const ox = ERODE_DIRS_8[i][0] * outerRimScaled;
    const oy = ERODE_DIRS_8[i][1] * outerRimScaled;
    erode1Ctx.drawImage(halfMask as CanvasImageSource, 0, 0, ew, eh, ox, oy, ew, eh);
  }
  erode1Ctx.restore();

  // 3. Chain second erosion from erode1 by deltaRimScaled for the softer inner halo
  erode2Ctx.save();
  erode2Ctx.globalCompositeOperation = 'source-over';
  erode2Ctx.globalAlpha = 1;
  erode2Ctx.clearRect(0, 0, ew, eh);
  erode2Ctx.drawImage(erode1 as CanvasImageSource, 0, 0, ew, eh, 0, 0, ew, eh);
  erode2Ctx.globalCompositeOperation = 'destination-in';
  for (let i = 0; i < ERODE_DIRS_4.length; i++) {
    const ox = ERODE_DIRS_4[i][0] * deltaRimScaled;
    const oy = ERODE_DIRS_4[i][1] * deltaRimScaled;
    erode2Ctx.drawImage(erode1 as CanvasImageSource, 0, 0, ew, eh, ox, oy, ew, eh);
  }
  erode2Ctx.restore();

  // 4. Build disjoint outer band (M \ erode1) with combined overlap opacity in `edge`
  const alphaOuterCombined = alphaOuter + alphaSoft * (1 - alphaOuter);
  edgeCtx.save();
  edgeCtx.globalCompositeOperation = 'source-over';
  edgeCtx.globalAlpha = 1;
  edgeCtx.clearRect(0, 0, ew, eh);
  edgeCtx.drawImage(halfMask as CanvasImageSource, 0, 0, ew, eh, 0, 0, ew, eh);
  edgeCtx.globalCompositeOperation = 'destination-out';
  edgeCtx.drawImage(erode1 as CanvasImageSource, 0, 0, ew, eh, 0, 0, ew, eh);
  edgeCtx.globalCompositeOperation = 'source-in';
  edgeCtx.fillStyle = `rgba(${dr},${dg},${db},${alphaOuterCombined.toFixed(3)})`;
  edgeCtx.fillRect(0, 0, ew, eh);

  // 5. Build disjoint inner soft halo (erode1 \ erode2) in-place inside `erode1` and merge into `edge`
  erode1Ctx.save();
  erode1Ctx.globalCompositeOperation = 'destination-out';
  erode1Ctx.globalAlpha = 1;
  erode1Ctx.drawImage(erode2 as CanvasImageSource, 0, 0, ew, eh, 0, 0, ew, eh);
  erode1Ctx.globalCompositeOperation = 'source-in';
  erode1Ctx.fillStyle = `rgba(${dr},${dg},${db},${alphaSoft.toFixed(3)})`;
  erode1Ctx.fillRect(0, 0, ew, eh);
  erode1Ctx.restore();

  edgeCtx.globalCompositeOperation = 'source-over';
  edgeCtx.globalAlpha = 1;
  edgeCtx.drawImage(erode1 as CanvasImageSource, 0, 0, ew, eh, 0, 0, ew, eh);
  edgeCtx.restore();
}

function clearRectOrFull(ctx: Render2DContext, canvas: RenderCanvas2D, rect: DirtyRect | null): void {
  if (rect && rect.w > 0 && rect.h > 0) {
    ctx.clearRect(rect.x, rect.y, rect.w, rect.h);
  } else {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }
}

function unionDirtyRect(a: DirtyRect | null, b: DirtyRect): DirtyRect {
  if (!a) return { x: b.x, y: b.y, w: b.w, h: b.h };
  const x0 = Math.min(a.x, b.x);
  const y0 = Math.min(a.y, b.y);
  const x1 = Math.max(a.x + a.w, b.x + b.w);
  const y1 = Math.max(a.y + a.h, b.y + b.h);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/**
 * Returns the last composited canvas rect for an active watercolor stroke so live direct-blend
 * restore only repaints the stroke bounding box instead of copying the entire 2048x2048 canvas.
 */
export function getWatercolorLastBlitRect(state: BrushStrokeState | null | undefined): DirtyRect | null {
  return state?.wcState?.lastBlitRect ?? null;
}

/**
 * Renders the ENTIRE accumulated watercolor stroke as ONE seamlessly merged translucent puddle
 * with world-space cotton granulation and a true outer-boundary-only soft capillary edge
 * (zero interior crossing lines, zero hairpin bowties, zero overlap ribs).
 */
function drawUnifiedWatercolorPuddle(state: BrushStrokeState, rc: BrushRenderContext): void {
  const wc = state.wcState;
  if (!wc || wc.samples.length < WC_SAMPLE_STRIDE) return;

  const { ctx, width, height, opacity, clipRegion } = rc;
  const samples = wc.samples;
  const count = samples.length / WC_SAMPLE_STRIDE;

  const fullBoxX = Math.max(0, Math.floor(wc.minX));
  const fullBoxY = Math.max(0, Math.floor(wc.minY));
  const fullBoxR = Math.min(width, Math.ceil(wc.maxX));
  const fullBoxB = Math.min(height, Math.ceil(wc.maxY));
  const fullBoxW = fullBoxR - fullBoxX;
  const fullBoxH = fullBoxB - fullBoxY;
  if (fullBoxW <= 0 || fullBoxH <= 0) return;

  const avgRgb: BrushRgb = {
    r: Math.round(wc.rSum / count),
    g: Math.round(wc.gSum / count),
    b: Math.round(wc.bSum / count),
  };
  const avgP = wc.pSum / count;
  const avgR = wc.radSum / count;

  const bodyAlpha = clamp(opacity * (0.34 + avgP * 0.26), 0.1, 0.68);
  const dr = Math.round(avgRgb.r * 0.72);
  const dg = Math.round(avgRgb.g * 0.72);
  const db = Math.round(avgRgb.b * 0.72);

  const outerRimPx = clamp(avgR * 0.08, 1.5, 4.5);
  const softRimPx = clamp(avgR * 0.17, 3.0, 9.0);

  // When Stay Inside Lines is active, clamp working compositing rect to clipRegion + rim margin
  // so strokes outside a small region stay pixel-identical inside the region at O(region) cost.
  let boxX = fullBoxX;
  let boxY = fullBoxY;
  let boxR = fullBoxR;
  let boxB = fullBoxB;
  if (clipRegion) {
    const rimPad = Math.ceil(softRimPx) + 4;
    boxX = Math.max(fullBoxX, Math.max(0, clipRegion.minX - rimPad));
    boxY = Math.max(fullBoxY, Math.max(0, clipRegion.minY - rimPad));
    boxR = Math.min(fullBoxR, Math.min(width, clipRegion.minX + clipRegion.boxWidth + rimPad));
    boxB = Math.min(fullBoxB, Math.min(height, clipRegion.minY + clipRegion.boxHeight + rimPad));
  }
  const boxW = boxR - boxX;
  const boxH = boxB - boxY;
  if (boxW <= 0 || boxH <= 0) return;

  const maxBoxDim = Math.max(boxW, boxH);
  const edgeScale = maxBoxDim > 900 ? 0.35 : maxBoxDim > 256 ? 0.5 : 1;
  const ew = Math.max(2, Math.ceil(boxW * edgeScale));
  const eh = Math.max(2, Math.ceil(boxH * edgeScale));

  const surfaces = getWcSurfaces(width, height, boxW, boxH, ew, eh);
  if (!surfaces) {
    // Headless Node mock fallback
    ctx.save();
    ctx.fillStyle = `rgba(${avgRgb.r},${avgRgb.g},${avgRgb.b},${bodyAlpha.toFixed(3)})`;
    if (count === 1) {
      ctx.beginPath();
      ctx.arc(samples[0], samples[1], samples[2], 0, TWO_PI);
      ctx.fill();
    } else {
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
        drawTaperedCapsule(ctx, ax, ay, samples[b0 + 2] * wob0, bx, by, samples[b1 + 2] * wob1);
        cumDist += segD;
      }
    }
    ctx.restore();
    wc.lastBlitRect = { x: boxX, y: boxY, w: boxW, h: boxH };
    return;
  }

  const {
    scratch,
    scratchCtx,
    mask,
    maskCtx,
    maskResized,
    halfMask,
    halfMaskCtx,
    erode1,
    erode1Ctx,
    erode2,
    erode2Ctx,
    edge,
    edgeCtx,
    pattern,
  } = surfaces;

  if (maskResized) {
    sharedWcMaskGen += 1;
    sharedWcMaskDirty = null;
  }

  // 1. Incrementally update 100% opaque merged puddle silhouette `mask` in world coordinates.
  // Rebuilds from 0 only when starting a new stroke, transitioning from a 1-point tap to a
  // multi-point stroke (for exact live-vs-replay parity), or after another caller used the mask.
  const needsReset =
    wc.maskGen !== sharedWcMaskGen || (wc.drawnSamples === 1 && count > 1);
  if (needsReset) {
    sharedWcMaskGen += 1;
    wc.maskGen = sharedWcMaskGen;
    if (!maskResized) {
      clearRectOrFull(maskCtx, mask, sharedWcMaskDirty);
    }
    sharedWcMaskDirty = null;
    wc.drawnSamples = 0;
    wc.cumDist = 0;
  }

  if (wc.drawnSamples < count) {
    maskCtx.save();
    maskCtx.globalCompositeOperation = 'source-over';
    maskCtx.globalAlpha = 1;
    maskCtx.fillStyle = '#000000';
    if (count === 1) {
      maskCtx.beginPath();
      maskCtx.arc(samples[0], samples[1], samples[2], 0, TWO_PI);
      maskCtx.fill();
      wc.drawnSamples = 1;
    } else {
      let cumDist = wc.cumDist;
      const startSeg = Math.max(0, wc.drawnSamples - 1);
      for (let i = startSeg; i < count - 1; i++) {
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
        drawTaperedCapsule(maskCtx, ax, ay, ar, bx, by, br);
        cumDist += segD;
      }
      wc.cumDist = cumDist;
      wc.drawnSamples = count;
    }
    maskCtx.restore();
    sharedWcMaskDirty = unionDirtyRect(sharedWcMaskDirty, {
      x: fullBoxX,
      y: fullBoxY,
      w: fullBoxW,
      h: fullBoxH,
    });
  }

  // 2. Fill unified translucent pigment body into `scratch`, clipped strictly to `mask`
  scratchCtx.save();
  scratchCtx.globalCompositeOperation = 'source-over';
  scratchCtx.globalAlpha = 1;
  scratchCtx.clearRect(0, 0, boxW, boxH);
  scratchCtx.drawImage(mask as CanvasImageSource, boxX, boxY, boxW, boxH, 0, 0, boxW, boxH);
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

  // 3. Soft 2-tier outer capillary pigment pooling computed on downsampled surfaces
  const alphaSoft = clamp(bodyAlpha * 0.28, 0.05, 0.24);
  const alphaOuter = clamp(bodyAlpha * 0.44, 0.08, 0.36);
  const outerRimScaled = Math.max(0.75, outerRimPx * edgeScale);
  const deltaRimScaled = Math.max(0.75, (softRimPx - outerRimPx) * edgeScale);

  buildTwoTierCapillaryOverlay(
    mask,
    boxX,
    boxY,
    boxW,
    boxH,
    halfMask,
    halfMaskCtx,
    erode1,
    erode1Ctx,
    erode2,
    erode2Ctx,
    edgeCtx,
    ew,
    eh,
    outerRimScaled,
    deltaRimScaled,
    dr,
    dg,
    db,
    alphaSoft,
    alphaOuter,
  );
  scratchCtx.globalCompositeOperation = 'source-over';
  scratchCtx.globalAlpha = 1;
  scratchCtx.drawImage(edge as CanvasImageSource, 0, 0, ew, eh, 0, 0, boxW, boxH);

  // 4. Lock cold-press cotton watercolor granulation to world canvas coordinates
  scratchCtx.globalCompositeOperation = 'destination-in';
  scratchCtx.globalAlpha = 1;
  scratchCtx.translate(-boxX, -boxY);
  scratchCtx.fillStyle = pattern;
  scratchCtx.fillRect(boxX, boxY, boxW, boxH);
  scratchCtx.restore();

  // 5. Blit final puddle onto target canvas (strictly within clipRegion when present)
  if (clipRegion) {
    const dx0 = Math.max(boxX, clipRegion.minX);
    const dy0 = Math.max(boxY, clipRegion.minY);
    const dx1 = Math.min(boxR, clipRegion.minX + clipRegion.boxWidth);
    const dy1 = Math.min(boxB, clipRegion.minY + clipRegion.boxHeight);
    const dw = dx1 - dx0;
    const dh = dy1 - dy0;
    if (dw > 0 && dh > 0) {
      ctx.drawImage(
        scratch as CanvasImageSource,
        dx0 - boxX,
        dy0 - boxY,
        dw,
        dh,
        dx0,
        dy0,
        dw,
        dh,
      );
      wc.lastBlitRect = { x: dx0, y: dy0, w: dw, h: dh };
    }
  } else {
    ctx.drawImage(scratch as CanvasImageSource, 0, 0, boxW, boxH, boxX, boxY, boxW, boxH);
    wc.lastBlitRect = { x: boxX, y: boxY, w: boxW, h: boxH };
  }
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
    const pad = r * 1.25 + 10;
    if (x - pad < wc.minX) wc.minX = x - pad;
    if (y - pad < wc.minY) wc.minY = y - pad;
    if (x + pad > wc.maxX) wc.maxX = x + pad;
    if (y + pad > wc.maxY) wc.maxY = y + pad;
    wc.pSum += p;
    wc.rSum += c.r;
    wc.gSum += c.g;
    wc.bSum += c.b;
    wc.radSum += r;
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
