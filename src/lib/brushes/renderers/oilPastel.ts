import type { RenderCanvas2D } from '../../artworkOpPrimitives';
import { clamp } from '../../color';
import { samplePaperTooth, type Render2DContext, type StrokePointLike } from '../../strokePrimitives';
import { mixPigmentRgb } from '../pigmentMix';
import type {
  BrushRenderContext,
  BrushRgb,
  BrushStrokeState,
  OilPastelRidge,
  OilPastelStrokeState,
} from '../types';
import {
  clampCoord,
  createOffscreenSurface,
  ensureStrokePigmentSnapshot,
  sampleSnapshotColor,
  TWO_PI,
} from './shared';

const PASTEL_TILE_SIZE = 256;
const PASTEL_PRESSURE_TIERS = 8;
const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([0x12345678]).buffer)[0] === 0x78;

// Reusable scratch surface + 8-tier world-space cold-press pastel-paper mask patterns (created once)
let sharedOilScratchCanvas: RenderCanvas2D | null = null;
let sharedOilScratchCtx: Render2DContext | null = null;
let cachedPastelPatterns: CanvasPattern[] | null = null;
let cachedPastelPatternCtx: Render2DContext | null = null;
let cachedPastelTileCanvases: RenderCanvas2D[] | null = null;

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
 * Generates 8 smooth seamless 256x256 cold-press pastel-paper alpha mask tiles across pressure levels.
 * Tactile fine-to-medium paper tooth (~1.5-5px dimples) stays fixed at world-space scale regardless
 * of brush size, giving creamy impasto coverage in the core and crisp dry-tooth breakup on edges.
 */
function getPastelPaperTiles(): RenderCanvas2D[] | null {
  if (cachedPastelTileCanvases) return cachedPastelTileCanvases;

  const size = PASTEL_TILE_SIZE;
  const field = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const v = y / size;
    const laidWave = Math.cos(v * TWO_PI * 72) * 0.035;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      // Tactile fine cold-press pastel paper: subtle undulation + ~3px dimples + ~1.5px fiber grit
      const broad = periodicValueNoise2D(u, v, 32, 19);
      const medium = periodicValueNoise2D(u, v, 84, 53);
      const fine = periodicValueNoise2D(u, v, 176, 97);
      const raw = broad * 0.2 + medium * 0.48 + fine * 0.32 + laidWave;
      field[y * size + x] = Math.max(0, Math.min(1, (raw - 0.16) / 0.68));
    }
  }

  const tiles: RenderCanvas2D[] = [];
  for (let t = 0; t < PASTEL_PRESSURE_TIERS; t++) {
    const frac = t / (PASTEL_PRESSURE_TIERS - 1); // 0 = very light, 1 = heavy press
    const e0 = 0.36 - frac * 0.24; // 0.36 -> 0.12
    const e1 = 0.78 - frac * 0.28; // 0.78 -> 0.50
    const floorA = 0.1 + frac * frac * 0.52; // 0.10 -> 0.62 (smooth quadratic ramp)
    const maxA = 0.88 + frac * 0.12; // 0.88 -> 1.00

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

  cachedPastelTileCanvases = tiles;
  return cachedPastelTileCanvases;
}

function getOilScratchSurface(
  minW: number,
  minH: number,
): {
  canvas: RenderCanvas2D;
  ctx: Render2DContext;
  patterns: CanvasPattern[];
} | null {
  const reqW = Math.max(64, Math.ceil(minW / 64) * 64);
  const reqH = Math.max(64, Math.ceil(minH / 64) * 64);

  if (!sharedOilScratchCanvas) {
    sharedOilScratchCanvas = createOffscreenSurface(reqW, reqH);
    if (!sharedOilScratchCanvas) return null;
    sharedOilScratchCtx = sharedOilScratchCanvas.getContext('2d') as Render2DContext | null;
    if (!sharedOilScratchCtx) {
      sharedOilScratchCanvas = null;
      return null;
    }
  } else if (sharedOilScratchCanvas.width < reqW || sharedOilScratchCanvas.height < reqH) {
    sharedOilScratchCanvas.width = Math.max(sharedOilScratchCanvas.width, reqW);
    sharedOilScratchCanvas.height = Math.max(sharedOilScratchCanvas.height, reqH);
  }

  const sctx = sharedOilScratchCtx;
  if (!sctx || typeof sctx.createPattern !== 'function') return null;

  if (!cachedPastelPatterns || cachedPastelPatternCtx !== sctx) {
    const tiles = getPastelPaperTiles();
    if (!tiles) return null;
    const patterns: CanvasPattern[] = [];
    for (let i = 0; i < tiles.length; i++) {
      const pat = sctx.createPattern(tiles[i] as CanvasImageSource, 'repeat');
      if (!pat) return null;
      patterns.push(pat);
    }
    cachedPastelPatterns = patterns;
    cachedPastelPatternCtx = sctx;
  }

  return {
    canvas: sharedOilScratchCanvas,
    ctx: sctx,
    patterns: cachedPastelPatterns,
  };
}

function ensureOilStrokeState(state: BrushStrokeState): OilPastelStrokeState {
  if (state.oilState) return state.oilState;

  // Deterministic stick-face profile: 16 stratified parallel wax ridges spanning [-1, 1].
  // Core ridges overlap thickly for buttery coverage; outer ridges thin and stagger into dry-tooth edges.
  const count = 16;
  const ridges: OilPastelRidge[] = [];
  for (let i = 0; i < count; i++) {
    const t = (i + 0.5) / count;
    const center = (t * 2 - 1) * 0.9 + (state.rng() - 0.5) * 0.05;
    const absC = Math.abs(center);
    const halfW = (0.092 + state.rng() * 0.05) * (1.16 - absC * 0.32);
    const uLo = Math.max(-1.04, center - halfW);
    const uHi = Math.min(1.04, center + halfW);

    const roll = state.rng();
    const tier: 0 | 1 | 2 | 3 =
      roll < 0.22 ? 0 : roll < 0.62 ? 1 : roll < 0.84 ? 2 : 3;

    ridges.push({
      uLo,
      uHi,
      tier,
      wobblePhase: state.rng() * TWO_PI,
      wobbleFreq: 0.032 + state.rng() * 0.042,
      wobbleAmp: 0.018 + absC * 0.04,
    });
  }

  state.oilState = {
    ridges,
    angle: -0.35,
    hasAngle: false,
  };
  return state.oilState;
}

function wrapAngleDiff(delta: number): number {
  let d = delta;
  while (d > Math.PI) d -= TWO_PI;
  while (d < -Math.PI) d += TWO_PI;
  return d;
}

function shiftRgb(rgb: BrushRgb, delta: number): BrushRgb {
  return {
    r: Math.round(clamp(rgb.r + delta, 0, 255)),
    g: Math.round(clamp(rgb.g + delta, 0, 255)),
    b: Math.round(clamp(rgb.b + delta, 0, 255)),
  };
}

/**
 * Rounded forward arc offset for cross-stick position `u` in [-1, 1].
 * Keeps consecutive chunk slices interlocking seamlessly while giving the leading stick tip
 * and final stroke lift a naturally curved oil-pastel end instead of a flat razor cut.
 */
function stickTipArc(u: number, radius: number): number {
  const clampedU = Math.max(-1, Math.min(1, u));
  return Math.sqrt(Math.max(0, 1 - clampedU * clampedU)) * radius * 0.34;
}

function drawPastelStickDab(
  ctx: Render2DContext,
  cx: number,
  cy: number,
  r: number,
  angle: number,
  opacity: number,
  pressure: number,
  active: BrushRgb,
  pureRgb: BrushRgb,
  ridges: OilPastelRidge[],
): void {
  const cosA = Math.cos(angle);
  const sinA = Math.sin(angle);
  const nx = -sinA;
  const ny = cosA;

  const deepRgb = shiftRgb(active, -13);
  const lightRgb = shiftRgb(active, 14);
  const marbledRgb = mixPigmentRgb(active, pureRgb, 0.45);
  const bedAlpha = clamp(opacity * (0.44 + pressure * 0.34), 0.14, 0.84);

  // Creamy core stick imprint
  ctx.fillStyle = `rgba(${active.r},${active.g},${active.b},${bedAlpha.toFixed(3)})`;
  ctx.beginPath();
  ctx.ellipse(cx, cy, r * 0.7, r * 0.84, angle, 0, TWO_PI);
  ctx.fill();

  const tierColors: [BrushRgb, BrushRgb, BrushRgb, BrushRgb] = [
    deepRgb,
    active,
    lightRgb,
    marbledRgb,
  ];
  const tierAlphas: [number, number, number, number] = [
    clamp(opacity * (0.48 + pressure * 0.28), 0.14, 0.84),
    clamp(opacity * (0.64 + pressure * 0.28), 0.18, 0.92),
    clamp(opacity * (0.42 + pressure * 0.24), 0.12, 0.78),
    clamp(opacity * (0.5 + pressure * 0.28), 0.14, 0.86),
  ];

  for (let tier = 0; tier < 4; tier++) {
    const col = tierColors[tier];
    ctx.fillStyle = `rgba(${col.r},${col.g},${col.b},${tierAlphas[tier].toFixed(3)})`;
    ctx.beginPath();
    let hasAny = false;
    for (let i = 0; i < ridges.length; i++) {
      const rg = ridges[i];
      if (rg.tier !== tier) continue;
      const uMid = (rg.uLo + rg.uHi) * 0.5;
      const halfSpan = Math.max(0.045, (rg.uHi - rg.uLo) * 0.5);
      const px = cx + nx * (uMid * r * 0.94);
      const py = cy + ny * (uMid * r * 0.94);
      const edgeTaper = 1 - Math.min(0.62, Math.abs(uMid) * 0.6);
      const rx = Math.max(1.2, r * 0.52 * edgeTaper);
      const ry = Math.max(1.0, r * halfSpan * 1.12);
      ctx.moveTo(px + rx * cosA, py + rx * sinA);
      ctx.ellipse(px, py, rx, ry, angle, 0, TWO_PI);
      hasAny = true;
    }
    if (hasAny) ctx.fill();
  }
}

function drawPastelRidgeQuads(
  ctx: Render2DContext,
  ax: number,
  ay: number,
  ar: number,
  tx0: number,
  ty0: number,
  nx0: number,
  ny0: number,
  bx: number,
  by: number,
  br: number,
  tx1: number,
  ty1: number,
  nx1: number,
  ny1: number,
  dist0: number,
  dist1: number,
  opacity: number,
  pressure: number,
  active: BrushRgb,
  pureRgb: BrushRgb,
  ridges: OilPastelRidge[],
  seamExtendPx: number,
): void {
  const deepRgb = shiftRgb(active, -13);
  const lightRgb = shiftRgb(active, 14);
  const marbledRgb = mixPigmentRgb(active, pureRgb, 0.45);

  // Pull the trailing edge back by seamExtendPx (~0.65px) to close subpixel anti-aliasing seams between chunks
  const sax = ax - tx0 * seamExtendPx;
  const say = ay - ty0 * seamExtendPx;

  // Cohesive creamy core under-bed with curved leading/trailing stick-tip profile (narrower than outer feathered ridges)
  const bedAlpha = clamp(opacity * (0.48 + pressure * 0.34), 0.14, 0.88);
  ctx.fillStyle = `rgba(${active.r},${active.g},${active.b},${bedAlpha.toFixed(3)})`;
  ctx.beginPath();
  const bedSteps = 6;
  for (let s = 0; s <= bedSteps; s++) {
    const u = -0.76 + (s / bedSteps) * 1.52;
    const fwd = stickTipArc(u, ar);
    const px = sax + nx0 * (u * ar) + tx0 * fwd;
    const py = say + ny0 * (u * ar) + ty0 * fwd;
    if (s === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  for (let s = bedSteps; s >= 0; s--) {
    const u = -0.76 + (s / bedSteps) * 1.52;
    const fwd = stickTipArc(u, br);
    const px = bx + nx1 * (u * br) + tx1 * fwd;
    const py = by + ny1 * (u * br) + ty1 * fwd;
    ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fill();

  // 4 batched ridge-strip passes for core ridges + 1 softer pass for feathered dry-tooth outer edges
  const tierColors: [BrushRgb, BrushRgb, BrushRgb, BrushRgb] = [
    deepRgb,
    active,
    lightRgb,
    marbledRgb,
  ];
  const tierAlphas: [number, number, number, number] = [
    clamp(opacity * (0.48 + pressure * 0.3), 0.14, 0.86),
    clamp(opacity * (0.64 + pressure * 0.28), 0.18, 0.94),
    clamp(opacity * (0.42 + pressure * 0.25), 0.12, 0.78),
    clamp(opacity * (0.5 + pressure * 0.28), 0.14, 0.86),
  ];

  // Core ridges (|uMid| <= 0.72) at full creamy density; outer ridges (|uMid| > 0.72) feathered for organic broken borders
  for (let edgePass = 0; edgePass < 2; edgePass++) {
    const isOuter = edgePass === 1;
    const alphaScale = isOuter ? 0.56 : 1;
    for (let tier = 0; tier < 4; tier++) {
      const col = tierColors[tier];
      ctx.fillStyle = `rgba(${col.r},${col.g},${col.b},${(tierAlphas[tier] * alphaScale).toFixed(3)})`;
      ctx.beginPath();
      let hasAny = false;
      for (let i = 0; i < ridges.length; i++) {
        const rg = ridges[i];
        if (rg.tier !== tier) continue;
        const uMid = (rg.uLo + rg.uHi) * 0.5;
        if ((Math.abs(uMid) > 0.72) !== isOuter) continue;

        const w0 = Math.sin(dist0 * rg.wobbleFreq + rg.wobblePhase) * rg.wobbleAmp;
        const w1 = Math.sin(dist1 * rg.wobbleFreq + rg.wobblePhase) * rg.wobbleAmp;
        const uLo0 = rg.uLo + w0;
        const uHi0 = rg.uHi + w0;
        const uLo1 = rg.uLo + w1;
        const uHi1 = rg.uHi + w1;

        const fwdLo0 = stickTipArc(uLo0, ar);
        const fwdHi0 = stickTipArc(uHi0, ar);
        const fwdLo1 = stickTipArc(uLo1, br);
        const fwdHi1 = stickTipArc(uHi1, br);

        ctx.moveTo(sax + nx0 * (uLo0 * ar) + tx0 * fwdLo0, say + ny0 * (uLo0 * ar) + ty0 * fwdLo0);
        ctx.lineTo(sax + nx0 * (uHi0 * ar) + tx0 * fwdHi0, say + ny0 * (uHi0 * ar) + ty0 * fwdHi0);
        ctx.lineTo(bx + nx1 * (uHi1 * br) + tx1 * fwdHi1, by + ny1 * (uHi1 * br) + ty1 * fwdHi1);
        ctx.lineTo(bx + nx1 * (uLo1 * br) + tx1 * fwdLo1, by + ny1 * (uLo1 * br) + ty1 * fwdLo1);
        ctx.closePath();
        hasAny = true;
      }
      if (hasAny) ctx.fill();
    }
  }
}

/**
 * Frozen renderer for STROKE_TOOL_OIL_PASTEL (direct-blend pipeline).
 * Thick, buttery oil pastel stick dragging continuous marbled pigment ridges across fixed
 * world-space cold-press pastel paper tooth, with O(1) pre-stroke pigment pickup and zero
 * GPU readbacks during drag.
 */
export function renderOilPastelSegment(
  state: BrushStrokeState,
  prev: StrokePointLike,
  curr: StrokePointLike,
  rc: BrushRenderContext,
): void {
  const { ctx, sourceCanvas, width, height, rgb, opacity, baseDiameterPx } = rc;
  const x0 = clampCoord(prev.x) * width;
  const y0 = clampCoord(prev.y) * height;
  const x1 = clampCoord(curr.x) * width;
  const y1 = clampCoord(curr.y) * height;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const dist = Math.hypot(dx, dy);

  ensureStrokePigmentSnapshot(state, sourceCanvas, width, height);
  const oil = ensureOilStrokeState(state);

  const p0 = clamp(Number.isFinite(prev.pressure) ? prev.pressure : 0.65, 0.1, 1);
  const p1 = clamp(Number.isFinite(curr.pressure) ? curr.pressure : 0.65, 0.1, 1);
  const t0 = clamp(Number.isFinite(prev.tilt) ? prev.tilt : 0, 0, 1);
  const t1 = clamp(Number.isFinite(curr.tilt) ? curr.tilt : 0, 0, 1);

  const r0 = Math.max(2.6, baseDiameterPx * (0.52 + p0 * 0.44 + t0 * 0.52) * 0.5);
  const r1 = Math.max(2.6, baseDiameterPx * (0.52 + p1 * 0.44 + t1 * 0.52) * 0.5);

  const hasAzimuth =
    (typeof curr.azimuth === 'number' && Math.abs(curr.azimuth) > 1e-4) ||
    (typeof prev.azimuth === 'number' && Math.abs(prev.azimuth) > 1e-4);

  if (!state.loadedRgb) {
    state.loadedRgb = { ...rgb };
  }

  const updateLoadedColor = (sx: number, sy: number) => {
    const under = sampleSnapshotColor(state, sx, sy, width, height);
    if (under && under.alpha > 0.12) {
      const pickup = clamp(0.22 + (1 - opacity) * 0.28, 0.15, 0.48);
      const mixed = mixPigmentRgb(rgb, under.rgb, pickup * under.alpha);
      state.loadedRgb = mixPigmentRgb(state.loadedRgb ?? rgb, mixed, 0.56);
    } else {
      state.loadedRgb = mixPigmentRgb(state.loadedRgb ?? rgb, rgb, 0.42);
    }
  };

  const pressureToTier = (p: number): number =>
    Math.min(
      PASTEL_PRESSURE_TIERS - 1,
      Math.max(0, Math.round(clamp((p - 0.12) / 0.85, 0, 1) * (PASTEL_PRESSURE_TIERS - 1))),
    );

  // Single-point tap / stroke start dab
  if (dist < 0.4) {
    if (state.started) return;
    updateLoadedColor(x0, y0);
    const dabAngle = hasAzimuth ? (curr.azimuth || prev.azimuth || -0.35) : -0.35;
    oil.angle = dabAngle;
    const pad = Math.ceil(r0 * 1.4 + 8);
    const boxX = Math.max(0, Math.floor(x0 - pad));
    const boxY = Math.max(0, Math.floor(y0 - pad));
    const boxR = Math.min(width, Math.ceil(x0 + pad));
    const boxB = Math.min(height, Math.ceil(y0 + pad));
    const boxW = boxR - boxX;
    const boxH = boxB - boxY;
    if (boxW > 0 && boxH > 0) {
      // Slightly drier tooth tier on single dabs so pressed stick tips show tactile paper grain
      const paperTier = Math.max(0, pressureToTier(p0 * 0.82));
      const scratch = getOilScratchSurface(boxW, boxH);
      if (scratch) {
        const sctx = scratch.ctx;
        sctx.clearRect(0, 0, boxW, boxH);
        sctx.save();
        sctx.translate(-boxX, -boxY);
        drawPastelStickDab(sctx, x0, y0, r0, dabAngle, opacity, p0, state.loadedRgb, rgb, oil.ridges);
        sctx.globalCompositeOperation = 'destination-in';
        sctx.fillStyle = scratch.patterns[paperTier];
        sctx.fillRect(boxX, boxY, boxW, boxH);
        sctx.restore();
        ctx.drawImage(scratch.canvas as CanvasImageSource, 0, 0, boxW, boxH, boxX, boxY, boxW, boxH);
      } else {
        ctx.save();
        drawPastelStickDab(ctx, x0, y0, r0, dabAngle, opacity, p0, state.loadedRgb, rgb, oil.ridges);
        ctx.restore();
      }
    }
    state.started = true;
    return;
  }

  // Subdivide long segments so pigment pickup & curve angle track smoothly while keeping scratch boxes small
  const maxChunkLen = Math.max(24, Math.min(r0, r1) * 1.15);
  const chunks = Math.min(64, Math.max(1, Math.ceil(dist / maxChunkLen)));
  const moveAngle = hasAzimuth ? (curr.azimuth || prev.azimuth || Math.atan2(dy, dx)) : Math.atan2(dy, dx);

  let curDist = state.distPx;

  for (let c = 0; c < chunks; c++) {
    const u0 = c / chunks;
    const u1 = (c + 1) / chunks;
    const ax = x0 + dx * u0;
    const ay = y0 + dy * u0;
    const bx = x0 + dx * u1;
    const by = y0 + dy * u1;
    const ar = r0 + (r1 - r0) * u0;
    const br = r0 + (r1 - r0) * u1;
    const ap = p0 + (p1 - p0) * u0;
    const bp = p0 + (p1 - p0) * u1;
    const midP = (ap + bp) * 0.5;
    const segLen = dist / chunks;
    const nextDist = curDist + segLen;

    updateLoadedColor((ax + bx) * 0.5, (ay + by) * 0.5);
    const active = state.loadedRgb;

    let angle0 = oil.angle;
    let angle1 = moveAngle;
    let needsPivotCap = false;
    let isContinuation = oil.hasAngle;

    if (!oil.hasAngle) {
      angle0 = moveAngle;
      angle1 = moveAngle;
      oil.angle = moveAngle;
      oil.hasAngle = true;
      needsPivotCap = !state.started;
      isContinuation = false;
    } else {
      const diff = wrapAngleDiff(moveAngle - angle0);
      if (Math.abs(diff) > Math.PI * 0.58) {
        // Sharp hairpin reversal: pivot cleanly with a soft stick dab instead of twisting a bowtie quad
        needsPivotCap = true;
        angle0 = moveAngle;
        angle1 = moveAngle;
        isContinuation = false;
      } else {
        angle1 = angle0 + diff * 0.68;
      }
      oil.angle = angle1;
    }

    const tx0 = Math.cos(angle0);
    const ty0 = Math.sin(angle0);
    const nx0 = -ty0;
    const ny0 = tx0;

    const tx1 = Math.cos(angle1);
    const ty1 = Math.sin(angle1);
    const nx1 = -ty1;
    const ny1 = tx1;

    const seamExtendPx = isContinuation ? 0.65 : 0;

    const maxR = Math.max(ar, br);
    const pad = Math.ceil(maxR * 1.48 + 8);
    const boxX = Math.max(0, Math.floor(Math.min(ax, bx) - pad));
    const boxY = Math.max(0, Math.floor(Math.min(ay, by) - pad));
    const boxR = Math.min(width, Math.ceil(Math.max(ax, bx) + pad));
    const boxB = Math.min(height, Math.ceil(Math.max(ay, by) + pad));
    const boxW = boxR - boxX;
    const boxH = boxB - boxY;

    if (boxW > 0 && boxH > 0) {
      const paperTier = pressureToTier(midP);
      const scratch = getOilScratchSurface(boxW, boxH);
      if (scratch) {
        const sctx = scratch.ctx;
        sctx.clearRect(0, 0, boxW, boxH);
        sctx.save();
        sctx.translate(-boxX, -boxY);
        if (needsPivotCap) {
          drawPastelStickDab(sctx, ax, ay, ar, angle0, opacity, ap, active, rgb, oil.ridges);
        }
        drawPastelRidgeQuads(
          sctx,
          ax,
          ay,
          ar,
          tx0,
          ty0,
          nx0,
          ny0,
          bx,
          by,
          br,
          tx1,
          ty1,
          nx1,
          ny1,
          curDist,
          nextDist,
          opacity,
          midP,
          active,
          rgb,
          oil.ridges,
          seamExtendPx,
        );
        // Lock cold-press pastel paper texture strictly to world canvas coordinates
        sctx.globalCompositeOperation = 'destination-in';
        sctx.fillStyle = scratch.patterns[paperTier];
        sctx.fillRect(boxX, boxY, boxW, boxH);
        sctx.restore();
        ctx.drawImage(scratch.canvas as CanvasImageSource, 0, 0, boxW, boxH, boxX, boxY, boxW, boxH);
      } else {
        ctx.save();
        if (needsPivotCap) {
          drawPastelStickDab(ctx, ax, ay, ar, angle0, opacity, ap, active, rgb, oil.ridges);
        }
        drawPastelRidgeQuads(
          ctx,
          ax,
          ay,
          ar,
          tx0,
          ty0,
          nx0,
          ny0,
          bx,
          by,
          br,
          tx1,
          ty1,
          nx1,
          ny1,
          curDist,
          nextDist,
          opacity,
          midP,
          active,
          rgb,
          oil.ridges,
          seamExtendPx,
        );
        ctx.restore();
      }

      // Subtle micro wax flecks caught on high paper ridges near the stick border (strictly small physical scale)
      const fleckAttempts = Math.min(8, Math.max(2, Math.round(segLen * 0.28)));
      const fleckAlpha = clamp(opacity * 0.56, 0.14, 0.72);
      ctx.save();
      ctx.fillStyle = `rgba(${active.r},${active.g},${active.b},${fleckAlpha.toFixed(3)})`;
      ctx.beginPath();
      let hasFlecks = false;
      for (let f = 0; f < fleckAttempts; f++) {
        const ft = state.rng();
        const side = state.rng() < 0.5 ? -1 : 1;
        const edgeOff = side * (0.86 + state.rng() * 0.24) * (ar + (br - ar) * ft);
        const fx = ax + (bx - ax) * ft + (nx0 + (nx1 - nx0) * ft) * edgeOff;
        const fy = ay + (by - ay) * ft + (ny0 + (ny1 - ny0) * ft) * edgeOff;
        if (samplePaperTooth(fx * 0.7, fy * 0.7) < 0.68) continue;
        // Physical paper-tooth wax crumb scale: capped at ~0.9-2.4px regardless of stick radius
        const rx = 0.9 + state.rng() * 1.5;
        const ry = 0.65 + state.rng() * 1.05;
        ctx.moveTo(fx + rx * tx1, fy + rx * ty1);
        ctx.ellipse(fx, fy, rx, ry, angle1 + (state.rng() - 0.5) * 0.5, 0, TWO_PI);
        hasFlecks = true;
      }
      if (hasFlecks) ctx.fill();
      ctx.restore();
    }

    curDist = nextDist;
    state.started = true;
  }

  state.distPx += dist;
}
