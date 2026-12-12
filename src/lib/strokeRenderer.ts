import { StrokeTool, type StrokeOperation } from '../gen/coloring/v1/artwork_pb';
import type { DirtyRect } from './artworkOpPrimitives';
import { hexToRgb, normalizeHex } from './color';
import { isStraightLineStroke } from './quickShape';

const MAX_PENCIL_SEGMENT_STEPS = 2048;
const PENCIL_FLUSH_INTERVAL = 64;
const TWO_PI = Math.PI * 2;
const WORKER_POINT_STRIDE = 6;
const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([0x01020304]).buffer)[0] === 0x04;

// Reusable scratch buffer for per-point radii in renderStrokeToScratch / renderPackedStrokeToScratch
let scratchRadii = new Float32Array(256);

function acquireRadiiBuffer(len: number): Float32Array {
  if (scratchRadii.length < len) {
    let nextLen = scratchRadii.length;
    while (nextLen < len) nextLen *= 2;
    scratchRadii = new Float32Array(nextLen);
  }
  return scratchRadii;
}

function sanitizeStrokeSize(size: number): number {
  return Number.isFinite(size) ? Math.max(0.001, Math.min(0.5, size)) : 0.02;
}

function clampNormalizedCoord(v: number): number {
  return v < -2 ? -2 : v > 3 ? 3 : v;
}

// Reusable scalar outputs for zero-allocation Liang-Barsky segment clipping
let clipOutT0 = 0;
let clipOutT1 = 1;

/**
 * Zero-allocation Liang-Barsky line segment clipping against [minX, maxX] x [minY, maxY].
 * Writes the visible interval into `clipOutT0`/`clipOutT1` and returns `true`, or `false` if outside.
 */
function clipSegmentToRectInline(
  x0: number,
  y0: number,
  dx: number,
  dy: number,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
): boolean {
  let t0 = 0;
  let t1 = 1;

  // Left: -dx * t <= x0 - minX
  if (dx === 0) {
    if (x0 < minX || x0 > maxX) return false;
  } else {
    const rLeft = (minX - x0) / dx;
    const rRight = (maxX - x0) / dx;
    if (dx > 0) {
      if (rLeft > t1 || rRight < t0) return false;
      if (rLeft > t0) t0 = rLeft;
      if (rRight < t1) t1 = rRight;
    } else {
      if (rRight > t1 || rLeft < t0) return false;
      if (rRight > t0) t0 = rRight;
      if (rLeft < t1) t1 = rLeft;
    }
  }

  // Top / Bottom
  if (dy === 0) {
    if (y0 < minY || y0 > maxY) return false;
  } else {
    const rTop = (minY - y0) / dy;
    const rBottom = (maxY - y0) / dy;
    if (dy > 0) {
      if (rTop > t1 || rBottom < t0) return false;
      if (rTop > t0) t0 = rTop;
      if (rBottom < t1) t1 = rBottom;
    } else {
      if (rBottom > t1 || rTop < t0) return false;
      if (rBottom > t0) t0 = rBottom;
      if (rTop < t1) t1 = rTop;
    }
  }

  clipOutT0 = t0;
  clipOutT1 = t1;
  return true;
}

export type Render2DContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type TileCanvas = HTMLCanvasElement | OffscreenCanvas;

function createTileCanvas(size: number): TileCanvas | null {
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    return canvas;
  }
  if (typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(size, size);
  }
  return null;
}

export interface StrokePointLike {
  x: number;
  y: number;
  pressure: number;
  tilt: number;
  dtMs?: number;
  /** Apple Pencil Pro barrel roll in degrees [0, 360) (0 or omitted = default nib orientation) */
  twist?: number;
  /** Optional stylus tilt azimuth angle (radians in canvas space) for physical Pencil side-shading */
  azimuth?: number;
}

export const INK_DEFAULT_SPEED = 0.35; // normalized canvas-widths per second (1.0x baseline)
const INK_SPEED_SMOOTHING = 0.28;

/**
 * Smooth capillary ink-flow multiplier based on drawing speed (canvas-widths / sec).
 * Slower movement pools wider ink (~1.68x); brisk/fast motion pulls thinner (~0.32x).
 */
export function computeInkSpeedScale(speedWidthsPerSec: number): number {
  const s = Number.isFinite(speedWidthsPerSec) ? Math.max(0, speedWidthsPerSec) : INK_DEFAULT_SPEED;
  return 0.32 + 1.36 / (1 + s / INK_DEFAULT_SPEED);
}

/**
 * Advances the smoothed ink speed (EMA) deterministically from consecutive stroke points.
 * Returns the previous speed unchanged if timing metadata is absent (first point or legacy stroke).
 */
export function advanceInkSpeed(
  prevSpeed: number,
  prev: StrokePointLike,
  curr: StrokePointLike,
): number {
  const dtMs = curr.dtMs ?? 0;
  if (!Number.isFinite(dtMs) || dtMs <= 0) {
    return prevSpeed;
  }
  const dx = curr.x - prev.x;
  const dy = curr.y - prev.y;
  const distNorm = Math.sqrt(dx * dx + dy * dy);
  const instSpeed = Math.min(8, distNorm / (Math.max(1, dtMs) / 1000));
  return prevSpeed * (1 - INK_SPEED_SMOOTHING) + instSpeed * INK_SPEED_SMOOTHING;
}

function advanceInkSpeedCoords(
  prevSpeed: number,
  px: number,
  py: number,
  cx: number,
  cy: number,
  dtMs: number,
): number {
  if (!Number.isFinite(dtMs) || dtMs <= 0) {
    return prevSpeed;
  }
  const dx = cx - px;
  const dy = cy - py;
  const distNorm = Math.sqrt(dx * dx + dy * dy);
  const instSpeed = Math.min(8, distNorm / (Math.max(1, dtMs) / 1000));
  return prevSpeed * (1 - INK_SPEED_SMOOTHING) + instSpeed * INK_SPEED_SMOOTHING;
}

/**
 * Fast, deterministic 32-bit PRNG (Mulberry32) so textured strokes like Crayon
 * replay pixel-for-pixel identically across sessions and devices.
 */
export function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function getEffectiveRadius(
  baseDiameterPx: number,
  pressure: number,
  tilt: number,
  tool: StrokeTool,
  inkSpeed: number = INK_DEFAULT_SPEED,
): number {
  const p = Number.isFinite(pressure) ? Math.max(0.08, Math.min(1, pressure)) : 0.65;
  const t = Number.isFinite(tilt) ? Math.max(0, Math.min(1, tilt)) : 0;

  if (tool === StrokeTool.CRAYON) {
    // Tilting an Apple Pencil widens a crayon just like shading with the side of real wax
    const scale = 0.55 + p * 0.55 + t * 0.75;
    return Math.max(2, (baseDiameterPx * scale) / 2);
  }

  if (tool === StrokeTool.PENCIL) {
    // Crisp, dry graphite pencil: fine point upright, widens into soft shading when tilted
    const scale = 0.24 + p * 0.44 + t * 1.15;
    return Math.max(1.1, (baseDiameterPx * scale) / 2);
  }

  if (tool === StrokeTool.PEN) {
    // Expressive fountain ink pen: fine crisp nib; slower strokes pool wider, fast sweeps taper fine
    const speedScale = computeInkSpeedScale(inkSpeed);
    const scale = (0.18 + p * 0.48 + t * 0.14) * speedScale;
    return Math.max(0.75, (baseDiameterPx * scale) / 2);
  }

  if (tool === StrokeTool.ERASER) {
    const scale = 0.7 + p * 0.45;
    return Math.max(3, (baseDiameterPx * scale) / 2);
  }

  // Marker: broad, steady round felt tip with gentle pressure response
  const scale = 0.72 + p * 0.3;
  return Math.max(2, (baseDiameterPx * scale) / 2);
}

/**
 * Deterministic world-space paper-tooth height in [0, 1] at canvas pixel (x, y).
 * Overlapping pencil strokes catch the same underlying paper grain ridges.
 */
export function samplePaperTooth(x: number, y: number): number {
  const gx = Math.floor(x * 0.65);
  const gy = Math.floor(y * 0.65);
  let h = Math.imul(gx, 374761393) + Math.imul(gy, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  const fine = ((h ^ (h >>> 16)) >>> 0) / 4294967296;

  const wx = Math.floor(x * 0.22);
  const wy = Math.floor(y * 0.22);
  let w = Math.imul(wx, 2246822519) + Math.imul(wy, 3266489917);
  w = Math.imul(w ^ (w >>> 15), 668265263);
  const weave = ((w ^ (w >>> 13)) >>> 0) / 4294967296;

  return fine * 0.72 + weave * 0.28;
}

const pencilStylesCache = new Map<string, [string, string, string, string]>();

function makePencilStyles(r: number, g: number, b: number): [string, string, string, string] {
  const key = `${r},${g},${b}`;
  const cached = pencilStylesCache.get(key);
  if (cached) return cached;
  const styles: [string, string, string, string] = [
    `rgba(${r},${g},${b},0.26)`,
    `rgba(${r},${g},${b},0.48)`,
    `rgba(${r},${g},${b},0.74)`,
    `rgba(${r},${g},${b},0.92)`,
  ];
  if (pencilStylesCache.size >= 32) {
    const oldest = pencilStylesCache.keys().next().value;
    if (oldest !== undefined) pencilStylesCache.delete(oldest);
  }
  pencilStylesCache.set(key, styles);
  return styles;
}

// Natural ~-35 deg shading axis when tilting an Apple Pencil onto its side
const PENCIL_SHADE_COS = Math.cos(-0.61);
const PENCIL_SHADE_SIN = Math.sin(-0.61);

// Reusable flat coordinate buckets [x, y, size, ...] for batching graphite grains by opacity tier
const pencilGrainBuckets: [number[], number[], number[], number[]] = [[], [], [], []];

function flushPencilGrainBuckets(
  ctx: Render2DContext,
  styles: [string, string, string, string],
) {
  const hasRect = typeof ctx.rect === 'function';
  for (let b = 0; b < 4; b++) {
    const arr = pencilGrainBuckets[b];
    if (arr.length === 0) continue;
    ctx.fillStyle = styles[b];
    if (hasRect) {
      ctx.beginPath();
      for (let i = 0; i < arr.length; i += 3) {
        const s = arr[i + 2];
        ctx.rect(arr[i], arr[i + 1], s, s);
      }
      ctx.fill();
    } else {
      for (let i = 0; i < arr.length; i += 3) {
        const s = arr[i + 2];
        ctx.fillRect(arr[i], arr[i + 1], s, s);
      }
    }
    arr.length = 0;
  }
}

function collectPencilDabGrains(
  x: number,
  y: number,
  radius: number,
  p: number,
  t: number,
  rng: () => number,
  shadeCos: number,
  shadeSin: number,
) {
  // Pure paper-tooth graphite texture: cohesive inner core + textured dry-paper rim.
  // Avoids any flat translucent stroke tube (no round-cap vertex beads, no butt-cap bend notches).
  const grains = Math.max(9, Math.min(28, Math.floor(radius * (2.9 + t * 0.9))));
  const radiusY = radius * (1 - t * 0.45);
  const maxReach = 0.94;
  const pFactor = 0.7 + p * 0.48;
  const tFactor = 1 - t * 0.16;
  const sizeScale = Math.min(1.4, 0.78 + radius * 0.05);
  const invEdgeRange = 0.32 / (maxReach - 0.55);

  for (let i = 0; i < grains; i++) {
    const angle = rng() * TWO_PI;
    const distNorm = Math.pow(rng(), 0.62) * maxReach;
    const lx = Math.cos(angle) * distNorm * radius;
    const ly = Math.sin(angle) * distNorm * radiusY;
    const gx = x + lx * shadeCos - ly * shadeSin;
    const gy = y + lx * shadeSin + ly * shadeCos;

    // Inline samplePaperTooth(gx, gy) for zero call overhead in hot grain loop
    const tgx = Math.floor(gx * 0.65);
    const tgy = Math.floor(gy * 0.65);
    let h = Math.imul(tgx, 374761393) + Math.imul(tgy, 668265263);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    const fine = ((h ^ (h >>> 16)) >>> 0) / 4294967296;

    const wx = Math.floor(gx * 0.22);
    const wy = Math.floor(gy * 0.22);
    let w = Math.imul(wx, 2246822519) + Math.imul(wy, 3266489917);
    w = Math.imul(w ^ (w >>> 15), 668265263);
    const weave = ((w ^ (w >>> 13)) >>> 0) / 4294967296;

    const tooth = fine * 0.72 + weave * 0.28;
    const inCore = distNorm < 0.55;
    const edgeFade = inCore ? 1 : 1 - (distNorm - 0.55) * invEdgeRange;
    const deposit = tooth * pFactor * edgeFade * tFactor;
    if (deposit < (inCore ? 0.14 : 0.24)) continue;

    const rawSize = (0.92 + rng() * 0.72) * sizeScale;
    const grainSize = rawSize < 0.92 ? 0.92 : rawSize > 2.2 ? 2.2 : rawSize;
    const bucketIdx = deposit > 0.64 ? 3 : deposit > 0.42 ? 2 : deposit > 0.26 ? 1 : 0;
    const half = grainSize * 0.5;
    pencilGrainBuckets[bucketIdx].push(gx - half, gy - half, grainSize);
  }
}

/**
 * Stamps a tight graphite pencil dab with subtle paper-tooth texture strictly contained
 * inside the stroke body (no loose outer splatter). Upright strokes keep a cohesive,
 * crisp sketched core; tilted strokes broaden into soft side shading.
 */
function drawPencilDab(
  ctx: Render2DContext,
  x: number,
  y: number,
  radius: number,
  pressure: number,
  tilt: number,
  styles: [string, string, string, string],
  rng: () => number,
  azimuthRad?: number,
) {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(radius) || radius <= 0) {
    return;
  }
  const p = Number.isFinite(pressure) ? Math.max(0.08, Math.min(1, pressure)) : 0.65;
  const t = Number.isFinite(tilt) ? Math.max(0, Math.min(1, tilt)) : 0;
  const hasAzimuth = typeof azimuthRad === 'number' && Number.isFinite(azimuthRad);
  const shadeCos = hasAzimuth ? Math.cos(azimuthRad) : PENCIL_SHADE_COS;
  const shadeSin = hasAzimuth ? Math.sin(azimuthRad) : PENCIL_SHADE_SIN;

  collectPencilDabGrains(x, y, radius, p, t, rng, shadeCos, shadeSin);
  collectPencilDabGrains(x, y, radius * 0.78, p, t, rng, shadeCos, shadeSin);
  flushPencilGrainBuckets(ctx, styles);
}

function drawPencilSegment(
  ctx: Render2DContext,
  x0: number,
  y0: number,
  r0: number,
  p0: number,
  t0: number,
  x1: number,
  y1: number,
  r1: number,
  p1: number,
  t1: number,
  styles: [string, string, string, string],
  rng: () => number,
  azimuthRad?: number,
) {
  if (
    !Number.isFinite(x0) ||
    !Number.isFinite(y0) ||
    !Number.isFinite(x1) ||
    !Number.isFinite(y1) ||
    !Number.isFinite(r0) ||
    !Number.isFinite(r1)
  ) {
    return;
  }

  let sx0 = x0;
  let sy0 = y0;
  let sr0 = r0;
  let sp0 = p0;
  let st0 = t0;
  let sx1 = x1;
  let sy1 = y1;
  let sr1 = r1;
  let sp1 = p1;
  let st1 = t1;

  // Clip off-canvas spans against the canvas bounds with zero-alloc fast trivial accept
  const cw = ctx.canvas?.width;
  const ch = ctx.canvas?.height;
  if (cw > 0 && ch > 0) {
    const margin = (r0 > r1 ? r0 : r1) + 4;
    const minBound = -margin;
    const maxBoundX = cw + margin;
    const maxBoundY = ch + margin;
    if (
      x0 < minBound ||
      x0 > maxBoundX ||
      y0 < minBound ||
      y0 > maxBoundY ||
      x1 < minBound ||
      x1 > maxBoundX ||
      y1 < minBound ||
      y1 > maxBoundY
    ) {
      if (!clipSegmentToRectInline(x0, y0, x1 - x0, y1 - y0, minBound, minBound, maxBoundX, maxBoundY)) {
        return;
      }
      const c0 = clipOutT0;
      const c1 = clipOutT1;
      if (c0 > 0 || c1 < 1) {
        sx0 = x0 + (x1 - x0) * c0;
        sy0 = y0 + (y1 - y0) * c0;
        sr0 = r0 + (r1 - r0) * c0;
        sp0 = p0 + (p1 - p0) * c0;
        st0 = t0 + (t1 - t0) * c0;
        sx1 = x0 + (x1 - x0) * c1;
        sy1 = y0 + (y1 - y0) * c1;
        sr1 = r0 + (r1 - r0) * c1;
        sp1 = p0 + (p1 - p0) * c1;
        st1 = t0 + (t1 - t0) * c1;
      }
    }
  }

  const dx = sx1 - sx0;
  const dy = sy1 - sy0;
  const dist = Math.sqrt(dx * dx + dy * dy);
  if (!Number.isFinite(dist)) return;
  const avgR = (sr0 + sr1) * 0.5;
  const step = Math.max(1.0, avgR * 0.28);
  const steps = Math.max(1, Math.min(MAX_PENCIL_SEGMENT_STEPS, Math.ceil(dist / step)));

  if (dist < 0.35) {
    drawPencilDab(ctx, sx0, sy0, Math.max(sr0, sr1), sp0, st0, styles, rng, azimuthRad);
    return;
  }

  const hasAzimuth = typeof azimuthRad === 'number' && Number.isFinite(azimuthRad);
  const shadeCos = hasAzimuth ? Math.cos(azimuthRad) : PENCIL_SHADE_COS;
  const shadeSin = hasAzimuth ? Math.sin(azimuthRad) : PENCIL_SHADE_SIN;
  const dr = sr1 - sr0;
  const dp = sp1 - sp0;
  const dt = st1 - st0;
  const invSteps = 1 / steps;

  // Pure midpoint-jittered graphite grains along the segment: seamless bends + zero vertex beads
  for (let i = 0; i < steps; i++) {
    const f = (i + 0.2 + rng() * 0.6) * invSteps;
    const pRaw = sp0 + dp * f;
    const tRaw = st0 + dt * f;
    const p = Number.isFinite(pRaw) ? (pRaw < 0.08 ? 0.08 : pRaw > 1 ? 1 : pRaw) : 0.65;
    const t = Number.isFinite(tRaw) ? (tRaw < 0 ? 0 : tRaw > 1 ? 1 : tRaw) : 0;
    collectPencilDabGrains(
      sx0 + dx * f,
      sy0 + dy * f,
      sr0 + dr * f,
      p,
      t,
      rng,
      shadeCos,
      shadeSin,
    );
    if ((i + 1) % PENCIL_FLUSH_INTERVAL === 0) {
      flushPencilGrainBuckets(ctx, styles);
    }
  }
  flushPencilGrainBuckets(ctx, styles);
}

const CRAYON_TILE_SIZE = 256;
let cachedCrayonHeightfield: Float32Array | null = null;

function periodicHash2D(ix: number, iy: number, period: number, salt: number): number {
  const x = ((ix % period) + period) % period;
  const y = ((iy % period) + period) % period;
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(salt, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function periodicValueNoise2D(u: number, v: number, period: number, salt: number): number {
  const gx = u * period;
  const gy = v * period;
  const x0 = Math.floor(gx);
  const y0 = Math.floor(gy);
  const fx = gx - x0;
  const fy = gy - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);

  const n00 = periodicHash2D(x0, y0, period, salt);
  const n10 = periodicHash2D(x0 + 1, y0, period, salt);
  const n01 = periodicHash2D(x0, y0 + 1, period, salt);
  const n11 = periodicHash2D(x0 + 1, y0 + 1, period, salt);

  const nx0 = n00 + (n10 - n00) * sx;
  const nx1 = n01 + (n11 - n01) * sx;
  return nx0 + (nx1 - nx0) * sy;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function getCrayonPaperHeightfield(): Float32Array {
  if (cachedCrayonHeightfield) return cachedCrayonHeightfield;
  const size = CRAYON_TILE_SIZE;
  const field = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      // Seamless 3-octave fine cold-press drawing paper tooth:
      // gentle paper undulation + fine cold-press dimples (~2.6px) + crisp micro-fiber grit (~1.3px)
      const coarse = periodicValueNoise2D(u, v, 24, 11);
      const medium = periodicValueNoise2D(u, v, 96, 37);
      const fine = periodicValueNoise2D(u, v, 192, 73);
      const raw = coarse * 0.24 + medium * 0.44 + fine * 0.32;
      field[y * size + x] = Math.max(0, Math.min(1, (raw - 0.16) / 0.68));
    }
  }
  cachedCrayonHeightfield = field;
  return field;
}

/**
 * Deterministic world-space cold-press paper height in [0, 1] at canvas pixel (x, y)
 * shared by the waxy Crayon renderer so overlapping strokes build on the exact same paper tooth.
 */
export function sampleCrayonPaperTooth(x: number, y: number): number {
  const field = getCrayonPaperHeightfield();
  const ix = Math.floor(x) & 255;
  const iy = Math.floor(y) & 255;
  return field[(iy << 8) | ix];
}

type CrayonTier = 0 | 1 | 2 | 3;

interface CrayonBrushStyles {
  /** World-space cold-press paper patterns for [dry-edge, soft-wash, medium-rib, heavy-core] wax */
  patterns: [
    CanvasPattern | string,
    CanvasPattern | string,
    CanvasPattern | string,
    CanvasPattern | string,
  ];
  /** Solid rgba fallbacks for subtle wax rim crumbs & headless tests */
  solids: [string, string, string, string];
}

const crayonTileCache = new Map<
  string,
  [TileCanvas, TileCanvas, TileCanvas, TileCanvas]
>();
const MAX_CRAYON_CACHE_COLORS = 48;
let cachedCrayonTierAlphas: [Uint8Array, Uint8Array, Uint8Array, Uint8Array] | null = null;

// [edge0, edge1, floorAlpha, maxAlpha] per crayon density tier:
// 0: dry feathered outer edge (still deposits light wax so repeated passes fill in)
// 1: soft velvety inner wax wash (visible paper tooth on 1 pass, builds up solid over 3-5 passes)
// 2: medium directional wax ridge
// 3: rich pressed core wax ridge (packs quickly into paper valleys)
export const CRAYON_TIER_SPECS: ReadonlyArray<readonly [number, number, number, number]> = [
  [0.34, 0.82, 0.04, 0.46],
  [0.2, 0.72, 0.1, 0.6],
  [0.16, 0.62, 0.16, 0.78],
  [0.08, 0.48, 0.28, 0.92],
];

/**
 * Computes normalized wax deposit alpha in [0, 1] for a crayon tier at paper height `height` in [0, 1].
 */
export function computeCrayonTileAlpha(tier: CrayonTier, height: number): number {
  const [edge0, edge1, floorAlpha, maxAlpha] = CRAYON_TIER_SPECS[tier];
  return floorAlpha + smoothstep(edge0, edge1, height) * (maxAlpha - floorAlpha);
}

function getCrayonTierAlphas(): [Uint8Array, Uint8Array, Uint8Array, Uint8Array] {
  if (cachedCrayonTierAlphas) return cachedCrayonTierAlphas;
  const field = getCrayonPaperHeightfield();
  const tables: Uint8Array[] = [];
  for (let tierIdx = 0; tierIdx < CRAYON_TIER_SPECS.length; tierIdx++) {
    const tier = tierIdx as CrayonTier;
    const table = new Uint8Array(field.length);
    for (let i = 0; i < field.length; i++) {
      table[i] = Math.round(computeCrayonTileAlpha(tier, field[i]) * 255);
    }
    tables.push(table);
  }
  cachedCrayonTierAlphas = tables as [Uint8Array, Uint8Array, Uint8Array, Uint8Array];
  return cachedCrayonTierAlphas;
}

function getCrayonPatternTiles(
  r: number,
  g: number,
  b: number,
): [TileCanvas, TileCanvas, TileCanvas, TileCanvas] | null {
  const key = `${r},${g},${b}`;
  const existing = crayonTileCache.get(key);
  if (existing) {
    crayonTileCache.delete(key);
    crayonTileCache.set(key, existing);
    return existing;
  }

  const size = CRAYON_TILE_SIZE;
  const alphaTables = getCrayonTierAlphas();
  const rgbBase = IS_LITTLE_ENDIAN
    ? ((b << 16) | (g << 8) | r) >>> 0
    : ((r << 24) | (g << 16) | (b << 8)) >>> 0;

  const tiles: TileCanvas[] = [];
  for (let tierIdx = 0; tierIdx < CRAYON_TIER_SPECS.length; tierIdx++) {
    const alphas = alphaTables[tierIdx];
    const canvas = createTileCanvas(size);
    if (!canvas) return null;
    const tctx = canvas.getContext(
      '2d',
      typeof document === 'undefined' ? { willReadFrequently: true } : undefined,
    ) as Render2DContext | null;
    if (!tctx) return null;
    const img = tctx.createImageData(size, size);
    const data32 = new Uint32Array(img.data.buffer);
    if (IS_LITTLE_ENDIAN) {
      for (let i = 0; i < alphas.length; i++) {
        data32[i] = (rgbBase | (alphas[i] << 24)) >>> 0;
      }
    } else {
      for (let i = 0; i < alphas.length; i++) {
        data32[i] = (rgbBase | alphas[i]) >>> 0;
      }
    }
    tctx.putImageData(img, 0, 0);
    tiles.push(canvas);
  }

  if (crayonTileCache.size >= MAX_CRAYON_CACHE_COLORS) {
    const oldest = crayonTileCache.keys().next().value;
    if (oldest !== undefined) crayonTileCache.delete(oldest);
  }
  const quad = tiles as [TileCanvas, TileCanvas, TileCanvas, TileCanvas];
  crayonTileCache.set(key, quad);
  return quad;
}

const crayonPatternCacheByCtx = new WeakMap<Render2DContext, Map<string, CrayonBrushStyles>>();

function makeCrayonStyles(
  ctx: Render2DContext,
  r: number,
  g: number,
  b: number,
): CrayonBrushStyles {
  const key = `${r},${g},${b}`;
  let ctxCache = crayonPatternCacheByCtx.get(ctx);
  if (ctxCache) {
    const cached = ctxCache.get(key);
    if (cached) return cached;
  }

  const solids: [string, string, string, string] = [
    `rgba(${r},${g},${b},0.28)`,
    `rgba(${r},${g},${b},0.46)`,
    `rgba(${r},${g},${b},0.68)`,
    `rgba(${r},${g},${b},0.88)`,
  ];
  let result: CrayonBrushStyles = { patterns: solids, solids };
  const tiles = getCrayonPatternTiles(r, g, b);
  if (tiles && typeof ctx.createPattern === 'function') {
    const p0 = ctx.createPattern(tiles[0], 'repeat');
    const p1 = ctx.createPattern(tiles[1], 'repeat');
    const p2 = ctx.createPattern(tiles[2], 'repeat');
    const p3 = ctx.createPattern(tiles[3], 'repeat');
    if (p0 && p1 && p2 && p3) {
      result = { patterns: [p0, p1, p2, p3], solids };
    }
  }

  if (!ctxCache) {
    ctxCache = new Map();
    crayonPatternCacheByCtx.set(ctx, ctxCache);
  }
  if (ctxCache.size >= MAX_CRAYON_CACHE_COLORS) {
    const oldest = ctxCache.keys().next().value;
    if (oldest !== undefined) ctxCache.delete(oldest);
  }
  ctxCache.set(key, result);
  return result;
}

// 8 directional worn-crayon ribs across [-0.84r .. +0.84r] with lighter grooves between wax ridges
// Produces velvety directional striations and soft feathered waxy borders along strokes.
const CRAYON_WAX_RIBS: ReadonlyArray<{
  offset: number;
  width: number;
  tier: CrayonTier;
  skipBias: number;
}> = [
  { offset: -0.84, width: 0.22, tier: 0, skipBias: 0.3 },
  { offset: -0.6, width: 0.26, tier: 1, skipBias: 0.14 },
  { offset: -0.38, width: 0.28, tier: 2, skipBias: 0.04 },
  { offset: -0.14, width: 0.3, tier: 3, skipBias: 0.0 },
  { offset: 0.1, width: 0.26, tier: 2, skipBias: 0.02 },
  { offset: 0.34, width: 0.3, tier: 3, skipBias: 0.03 },
  { offset: 0.6, width: 0.26, tier: 1, skipBias: 0.14 },
  { offset: 0.84, width: 0.2, tier: 0, skipBias: 0.32 },
];

/**
 * Stamps a single textured cold-press wax crayon dab (used for single taps).
 */
function drawCrayonDab(
  ctx: Render2DContext,
  x: number,
  y: number,
  radius: number,
  pressure: number,
  tilt: number,
  styles: CrayonBrushStyles,
  rng: () => number,
) {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(radius) || radius <= 0) {
    return;
  }
  const p = Number.isFinite(pressure) ? Math.max(0.08, Math.min(1, pressure)) : 0.65;
  const t = Number.isFinite(tilt) ? Math.max(0, Math.min(1, tilt)) : 0;

  // Soft outer dry-tooth rim + velvety wax core locked to world-space paper tooth
  const outerTier: CrayonTier = p > 0.72 && t < 0.35 ? 1 : 0;
  ctx.fillStyle = styles.patterns[outerTier];
  ctx.beginPath();
  ctx.arc(x, y, radius * 0.94, 0, Math.PI * 2);
  ctx.fill();

  const coreTier: CrayonTier = p > 0.78 && t < 0.35 ? 3 : p > 0.38 && t < 0.55 ? 2 : 1;
  ctx.fillStyle = styles.patterns[coreTier];
  ctx.beginPath();
  ctx.arc(x, y, radius * 0.68, 0, Math.PI * 2);
  ctx.fill();

  // Tight organic wax-edge micro-tooth (strictly contained inside 1.0r, zero stray splatter)
  const crumbs = Math.max(4, Math.min(10, Math.floor(radius * 0.55)));
  for (let i = 0; i < crumbs; i++) {
    const angle = rng() * Math.PI * 2;
    const dist = (0.72 + rng() * 0.28) * radius;
    const gx = x + Math.cos(angle) * dist;
    const gy = y + Math.sin(angle) * dist;
    const tooth = sampleCrayonPaperTooth(gx, gy);
    if (tooth < 0.54) continue;
    const s = Math.max(1.1, Math.min(2.6, radius * (0.08 + rng() * 0.06)));
    ctx.fillStyle = tooth > 0.76 ? styles.solids[3] : styles.solids[2];
    ctx.fillRect(gx - s * 0.5, gy - s * 0.5, s, s);
  }
}

export function getStrokePreviewDiameterPx(
  size: number,
  canvasWidth: number,
  tool: StrokeTool,
  pressure = 0.65,
  tilt = 0,
): number {
  const baseDiameterPx = Math.max(2, size * canvasWidth);
  return getEffectiveRadius(baseDiameterPx, pressure, tilt, tool, INK_DEFAULT_SPEED) * 2;
}

/**
 * Renders a single authentic textured dab preview (cold-press wax Crayon or dry graphite Pencil)
 * onto a 2D canvas context centered at (cx, cy) using the exact same textures as live strokes.
 */
export function renderToolDabPreview(
  ctx: Render2DContext,
  tool: StrokeTool,
  cx: number,
  cy: number,
  radius: number,
  rgb: { r: number; g: number; b: number },
  seed = 1337,
): void {
  if (!Number.isFinite(radius) || radius <= 0) return;
  const rng = createSeededRng(seed);
  if (tool === StrokeTool.CRAYON) {
    const styles = makeCrayonStyles(ctx, rgb.r, rgb.g, rgb.b);
    drawCrayonDab(ctx, cx, cy, radius, 0.72, 0, styles, rng);
    drawCrayonDab(ctx, cx + radius * 0.06, cy - radius * 0.04, radius * 0.94, 0.65, 0, styles, rng);
    return;
  }
  if (tool === StrokeTool.PENCIL) {
    const styles = makePencilStyles(rgb.r, rgb.g, rgb.b);
    drawPencilDab(ctx, cx, cy, radius, 0.72, 0, styles, rng);
    drawPencilDab(ctx, cx, cy, radius * 0.92, 0.65, 0, styles, rng);
  }
}

// Angled calligraphic fountain-pen nib geometry (~-36 deg slant, ~3:1 thick/thin contrast)
export const INK_NIB_ANGLE = -0.63;
const INK_NIB_COS = Math.cos(INK_NIB_ANGLE);
const INK_NIB_SIN = Math.sin(INK_NIB_ANGLE);
export const INK_NIB_ASPECT = 0.34;

/**
 * Resolves the effective nib angle (radians) by combining a tool's base angle with an optional
 * Apple Pencil Pro barrel roll (`twist` in degrees). A zero/omitted twist keeps the default angle.
 */
export function resolveNibAngle(baseAngle: number, twistDeg?: number): number {
  if (!Number.isFinite(twistDeg) || !twistDeg) return baseAngle;
  return baseAngle + (twistDeg * Math.PI) / 180;
}

/**
 * Computes the exact tangent support offset on an oriented calligraphic nib ellipse
 * perpendicular to stroke motion (dx, dy), producing crisp thick downstrokes and fine hairlines.
 */
export function computeInkNibOffset(
  dx: number,
  dy: number,
  majorRadius: number,
  minorRadius: number = Math.max(0.75, majorRadius * INK_NIB_ASPECT),
  angle: number = INK_NIB_ANGLE,
): { x: number; y: number } {
  const cos = angle === INK_NIB_ANGLE ? INK_NIB_COS : Math.cos(angle);
  const sin = angle === INK_NIB_ANGLE ? INK_NIB_SIN : Math.sin(angle);
  const dist = Math.hypot(dx, dy);
  if (dist < 1e-6) {
    return { x: majorRadius * cos, y: majorRadius * sin };
  }
  // Unit normal to stroke direction
  const nx = -dy / dist;
  const ny = dx / dist;

  // Transform normal into nib-local coordinates (rotate by -angle)
  const lnx = nx * cos + ny * sin;
  const lny = -nx * sin + ny * cos;

  const denom = Math.hypot(majorRadius * lnx, minorRadius * lny);
  if (denom < 1e-6) {
    return { x: 0, y: 0 };
  }

  const ltx = (majorRadius * majorRadius * lnx) / denom;
  const lty = (minorRadius * minorRadius * lny) / denom;

  // Rotate tangent offset back into canvas coordinates (rotate by +angle)
  return {
    x: ltx * cos - lty * sin,
    y: ltx * sin + lty * cos,
  };
}

function drawInkDab(
  ctx: Render2DContext,
  x: number,
  y: number,
  radius: number,
  color: string,
  angle: number = INK_NIB_ANGLE,
) {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(radius) || radius <= 0) {
    return;
  }
  const a = Math.max(0.9, radius);
  const b = Math.max(0.55, a * INK_NIB_ASPECT);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, a, b, angle, 0, Math.PI * 2);
  ctx.fill();
}

/**
 * Sweeps an angled calligraphic ink nib cleanly between two points with exact tangent edges
 * and elliptical end caps for fluid thick-and-thin fountain-pen shapes at 120fps.
 */
function drawInkSegment(
  ctx: Render2DContext,
  x0: number,
  y0: number,
  r0: number,
  x1: number,
  y1: number,
  r1: number,
  color: string,
  angle: number = INK_NIB_ANGLE,
  skipStyleSetup = false,
) {
  if (
    !Number.isFinite(x0) ||
    !Number.isFinite(y0) ||
    !Number.isFinite(x1) ||
    !Number.isFinite(y1) ||
    !Number.isFinite(r0) ||
    !Number.isFinite(r1)
  ) {
    return;
  }
  const dx = x1 - x0;
  const dy = y1 - y0;
  const dist = Math.sqrt(dx * dx + dy * dy);

  if (dist < 0.35) {
    drawInkDab(ctx, x0, y0, Math.max(r0, r1), color, angle);
    return;
  }

  const a0 = r0 > 0.9 ? r0 : 0.9;
  const b0Raw = a0 * INK_NIB_ASPECT;
  const b0 = b0Raw > 0.55 ? b0Raw : 0.55;
  const a1 = r1 > 0.9 ? r1 : 0.9;
  const b1Raw = a1 * INK_NIB_ASPECT;
  const b1 = b1Raw > 0.55 ? b1Raw : 0.55;

  // Inline computeInkNibOffset for both endpoints with zero object allocations
  const cos = angle === INK_NIB_ANGLE ? INK_NIB_COS : Math.cos(angle);
  const sin = angle === INK_NIB_ANGLE ? INK_NIB_SIN : Math.sin(angle);
  const nx = -dy / dist;
  const ny = dx / dist;
  const lnx = nx * cos + ny * sin;
  const lny = -nx * sin + ny * cos;

  const a0Lnx = a0 * lnx;
  const b0Lny = b0 * lny;
  const denom0 = Math.sqrt(a0Lnx * a0Lnx + b0Lny * b0Lny);
  let o0x = 0;
  let o0y = 0;
  if (denom0 >= 1e-6) {
    const ltx0 = (a0 * a0Lnx) / denom0;
    const lty0 = (b0 * b0Lny) / denom0;
    o0x = ltx0 * cos - lty0 * sin;
    o0y = ltx0 * sin + lty0 * cos;
  }

  const a1Lnx = a1 * lnx;
  const b1Lny = b1 * lny;
  const denom1 = Math.sqrt(a1Lnx * a1Lnx + b1Lny * b1Lny);
  let o1x = 0;
  let o1y = 0;
  if (denom1 >= 1e-6) {
    const ltx1 = (a1 * a1Lnx) / denom1;
    const lty1 = (b1 * b1Lny) / denom1;
    o1x = ltx1 * cos - lty1 * sin;
    o1y = ltx1 * sin + lty1 * cos;
  }

  if (!skipStyleSetup) {
    ctx.fillStyle = color;
  }
  ctx.beginPath();
  ctx.moveTo(x0 + o0x, y0 + o0y);
  ctx.lineTo(x1 + o1x, y1 + o1y);
  ctx.lineTo(x1 - o1x, y1 - o1y);
  ctx.lineTo(x0 - o0x, y0 - o0y);
  ctx.closePath();
  ctx.fill();

  ctx.beginPath();
  ctx.ellipse(x0, y0, a0, b0, angle, 0, TWO_PI);
  ctx.fill();

  ctx.beginPath();
  ctx.ellipse(x1, y1, a1, b1, angle, 0, TWO_PI);
  ctx.fill();
}

/**
 * Fast GPU-friendly round-cap segment renderer for Marker, Pencil, and Eraser.
 * Uses a single `stroke()` call when width change is small (typical for 120Hz Apple Pencil events)
 * and subdivides cleanly only when pressure changes sharply over a longer jump.
 */
function drawSmoothSegment(
  ctx: Render2DContext,
  x0: number,
  y0: number,
  r0: number,
  x1: number,
  y1: number,
  r1: number,
  color: string,
  skipStyleSetup = false,
) {
  if (
    !Number.isFinite(x0) ||
    !Number.isFinite(y0) ||
    !Number.isFinite(x1) ||
    !Number.isFinite(y1) ||
    !Number.isFinite(r0) ||
    !Number.isFinite(r1)
  ) {
    return;
  }
  const dx = x1 - x0;
  const dy = y1 - y0;
  const dist = Math.sqrt(dx * dx + dy * dy);

  if (dist < 0.5) {
    if (!skipStyleSetup) {
      ctx.fillStyle = color;
    }
    ctx.beginPath();
    ctx.arc(x0, y0, r0 > r1 ? r0 : r1, 0, TWO_PI);
    ctx.fill();
    return;
  }

  if (!skipStyleSetup) {
    ctx.strokeStyle = color;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
  }

  const dr = Math.abs(r1 - r0);
  if (dr <= 1.2 || dist <= 4) {
    ctx.lineWidth = r0 + r1;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
    return;
  }

  // Smooth pressure taper over longer strokes with minimal draw calls
  const steps = Math.max(2, Math.min(8, Math.ceil(dr / 1.2)));
  let px = x0;
  let py = y0;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const nx = x0 + dx * t;
    const ny = y0 + dy * t;
    const r = r0 + (r1 - r0) * ((i - 0.5) / steps);
    ctx.lineWidth = r * 2;
    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.lineTo(nx, ny);
    ctx.stroke();
    px = nx;
    py = ny;
  }
}

/**
 * Draws a rich cold-press wax crayon segment using a world-space paper-tooth pattern
 * combined with directional wax-tip bristle striations along the stroke path.
 */
function drawCrayonSegment(
  ctx: Render2DContext,
  x0: number,
  y0: number,
  r0: number,
  p0: number,
  t0: number,
  x1: number,
  y1: number,
  r1: number,
  p1: number,
  t1: number,
  styles: CrayonBrushStyles,
  rng: () => number,
  skipCapSetup = false,
) {
  if (
    !Number.isFinite(x0) ||
    !Number.isFinite(y0) ||
    !Number.isFinite(x1) ||
    !Number.isFinite(y1) ||
    !Number.isFinite(r0) ||
    !Number.isFinite(r1)
  ) {
    return;
  }
  const dx = x1 - x0;
  const dy = y1 - y0;
  const dist = Math.sqrt(dx * dx + dy * dy);
  const avgR = (r0 + r1) * 0.5;
  const avgP = Number.isFinite(p0 + p1) ? Math.max(0.08, Math.min(1, (p0 + p1) * 0.5)) : 0.65;
  const avgT = Number.isFinite(t0 + t1) ? Math.max(0, Math.min(1, (t0 + t1) * 0.5)) : 0;

  if (dist < 0.4) {
    drawCrayonDab(ctx, x0, y0, r0 > r1 ? r0 : r1, avgP, avgT, styles, rng);
    return;
  }

  // Unit perpendicular vector for parallel directional wax striations
  const nx = -dy / dist;
  const ny = dx / dist;

  if (!skipCapSetup) {
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
  }

  // 1. Soft velvety inner wax wash so the interior feels creamy without hard tube borders
  const baseTier: CrayonTier = avgP > 0.78 && avgT < 0.35 ? 2 : avgP > 0.38 && avgT < 0.55 ? 1 : 0;
  let lastTier: CrayonTier = baseTier;
  ctx.strokeStyle = styles.patterns[baseTier];
  ctx.lineWidth = Math.max(2, avgR * (1.16 - avgT * 0.16));
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.stroke();

  // 2. Continuous directional wax-tip ribs creating parallel waxy grain streaks and feathered edges
  const tiltDrop = avgT > 0.45 ? 1 : 0;
  const pressureBoost = avgP > 0.78 && avgT < 0.3 ? 1 : avgP < 0.35 ? -1 : 0;
  const skipScale = 1 - avgP * 0.7;
  const jitterScale = avgR * 0.06;
  for (let i = 0; i < CRAYON_WAX_RIBS.length; i++) {
    const rib = CRAYON_WAX_RIBS[i];
    if (rib.skipBias > 0 && avgP < 0.8 && rng() < rib.skipBias * skipScale) {
      continue;
    }
    const jitter = (rng() - 0.5) * jitterScale;
    const off0 = rib.offset * r0 + jitter;
    const off1 = rib.offset * r1 + jitter;
    const rawTier = rib.tier + pressureBoost - tiltDrop;
    const tier = (rawTier < 0 ? 0 : rawTier > 3 ? 3 : rawTier) as CrayonTier;
    if (tier !== lastTier) {
      ctx.strokeStyle = styles.patterns[tier];
      lastTier = tier;
    }
    ctx.lineWidth = Math.max(1.2, avgR * rib.width);
    ctx.beginPath();
    ctx.moveTo(x0 + nx * off0, y0 + ny * off0);
    ctx.lineTo(x1 + nx * off1, y1 + ny * off1);
    ctx.stroke();
  }

  // 3. Subtle tooth-gated waxy edge texture hugging the stroke rim (<= 1.0r, zero stray splatter)
  const crumbSteps = Math.max(1, Math.min(6, Math.ceil(dist / Math.max(7, avgR * 0.85))));
  const heightField = getCrayonPaperHeightfield();
  let lastSolidIdx = -1;
  for (let i = 0; i < crumbSteps; i++) {
    const f = (i + rng()) / crumbSteps;
    const side = rng() < 0.5 ? -1 : 1;
    const r = r0 + (r1 - r0) * f;
    const reach = (0.76 + rng() * 0.24) * r * side;
    const gx = x0 + dx * f + nx * reach;
    const gy = y0 + dy * f + ny * reach;
    const tooth = heightField[((Math.floor(gy) & 255) << 8) | (Math.floor(gx) & 255)];
    if (tooth < 0.54) continue;
    const s = Math.max(1.1, Math.min(2.6, r * (0.075 + rng() * 0.06)));
    const solidIdx = tooth > 0.76 ? 3 : 2;
    if (solidIdx !== lastSolidIdx) {
      ctx.fillStyle = styles.solids[solidIdx];
      lastSolidIdx = solidIdx;
    }
    ctx.fillRect(gx - s * 0.5, gy - s * 0.5, s, s);
  }
}

function finalizeStrokeDirtyRect(
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
  maxRadius: number,
  width: number,
  height: number,
): DirtyRect | null {
  const pad = Math.ceil(maxRadius * 1.35) + 6;
  const x0 = Math.max(0, Math.floor(minX - pad));
  const y0 = Math.max(0, Math.floor(minY - pad));
  const x1 = Math.min(width, Math.ceil(maxX + pad));
  const y1 = Math.min(height, Math.ceil(maxY + pad));
  const w = x1 - x0;
  const h = y1 - y0;
  return w > 0 && h > 0 ? { x: x0, y: y0, w, h } : null;
}

/**
 * Renders a complete StrokeOperation onto an isolated transparent scratch canvas at full internal alpha.
 * Returns the tight integer-aligned bounding box written on `scratchCtx` (or `null` if off-canvas/empty)
 * so callers can composite and clear only the dirty region instead of the full canvas.
 */
export function renderStrokeToScratch(
  scratchCtx: Render2DContext,
  op: Pick<StrokeOperation, 'tool' | 'color' | 'size' | 'seed'> & {
    points: readonly StrokePointLike[];
  },
  width: number,
  height: number,
): DirtyRect | null {
  const rawPoints = op.points;
  if (rawPoints.length === 0) return null;

  // Fast scan so normal strokes incur zero allocation, while NaN/Infinity points are stripped safely
  let hasNonFinite = false;
  for (let i = 0; i < rawPoints.length; i++) {
    if (!Number.isFinite(rawPoints[i].x) || !Number.isFinite(rawPoints[i].y)) {
      hasNonFinite = true;
      break;
    }
  }
  const points = hasNonFinite
    ? rawPoints.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y))
    : rawPoints;
  const len = points.length;
  if (len === 0) return null;

  const baseDiameterPx = Math.max(2, sanitizeStrokeSize(op.size) * width);
  const tool = op.tool;
  const drawColor = tool === StrokeTool.ERASER ? '#000000' : normalizeHex(op.color);
  const rgb = tool === StrokeTool.CRAYON || tool === StrokeTool.PENCIL ? hexToRgb(drawColor) : null;
  const crayonStyles =
    tool === StrokeTool.CRAYON && rgb ? makeCrayonStyles(scratchCtx, rgb.r, rgb.g, rgb.b) : null;
  const pencilStyles = tool === StrokeTool.PENCIL && rgb ? makePencilStyles(rgb.r, rgb.g, rgb.b) : null;
  const rng =
    tool === StrokeTool.CRAYON || tool === StrokeTool.PENCIL ? createSeededRng(op.seed || 1) : null;

  // Precompute per-point radii sequentially and gather stroke bounds in one pass
  const radii = acquireRadiiBuffer(len);
  let inkSpeed = INK_DEFAULT_SPEED;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxR = 0;
  for (let i = 0; i < len; i++) {
    const pt = points[i];
    if (tool === StrokeTool.PEN && i > 0) {
      inkSpeed = advanceInkSpeed(inkSpeed, points[i - 1], pt);
    }
    const r = getEffectiveRadius(baseDiameterPx, pt.pressure, pt.tilt, tool, inkSpeed);
    radii[i] = r;
    if (r > maxR) maxR = r;
    const px = clampNormalizedCoord(pt.x) * width;
    const py = clampNormalizedCoord(pt.y) * height;
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
  }

  const dirtyRect = finalizeStrokeDirtyRect(minX, minY, maxX, maxY, maxR, width, height);
  if (!dirtyRect) return null;

  if (len === 1) {
    const x = clampNormalizedCoord(points[0].x) * width;
    const y = clampNormalizedCoord(points[0].y) * height;
    const r = radii[0];
    if (tool === StrokeTool.CRAYON && crayonStyles && rng) {
      drawCrayonDab(scratchCtx, x, y, r, points[0].pressure, points[0].tilt, crayonStyles, rng);
    } else if (tool === StrokeTool.PENCIL && pencilStyles && rng) {
      drawPencilDab(scratchCtx, x, y, r, points[0].pressure, points[0].tilt, pencilStyles, rng);
    } else if (tool === StrokeTool.PEN) {
      drawInkDab(scratchCtx, x, y, r, drawColor, resolveNibAngle(INK_NIB_ANGLE, points[0].twist));
    } else {
      scratchCtx.fillStyle = drawColor;
      scratchCtx.beginPath();
      scratchCtx.arc(x, y, r, 0, TWO_PI);
      scratchCtx.fill();
    }
    return dirtyRect;
  }

  // Hoist invariant canvas styles once per stroke instead of repeating per segment
  if (tool === StrokeTool.PEN) {
    scratchCtx.fillStyle = drawColor;
  } else if (tool === StrokeTool.CRAYON) {
    scratchCtx.lineCap = 'round';
    scratchCtx.lineJoin = 'round';
  } else if (tool !== StrokeTool.PENCIL) {
    scratchCtx.fillStyle = drawColor;
    scratchCtx.strokeStyle = drawColor;
    scratchCtx.lineCap = 'round';
    scratchCtx.lineJoin = 'round';
  }

  let prevX = clampNormalizedCoord(points[0].x) * width;
  let prevY = clampNormalizedCoord(points[0].y) * height;
  let prevR = radii[0];
  let prevP = points[0].pressure;
  let prevT = points[0].tilt;

  let currX = clampNormalizedCoord(points[1].x) * width;
  let currY = clampNormalizedCoord(points[1].y) * height;

  for (let i = 1; i < len; i++) {
    const currPt = points[i];
    const currR = radii[i];
    const currP = currPt.pressure;
    const currT = currPt.tilt;
    const nibAngle =
      tool === StrokeTool.PEN ? resolveNibAngle(INK_NIB_ANGLE, currPt.twist) : INK_NIB_ANGLE;

    const next = points[i + 1];
    if (next) {
      const nextX = clampNormalizedCoord(next.x) * width;
      const nextY = clampNormalizedCoord(next.y) * height;
      const midX = (currX + nextX) * 0.5;
      const midY = (currY + nextY) * 0.5;
      const midR = (currR + radii[i + 1]) * 0.5;
      const midP = (currP + next.pressure) * 0.5;
      const midT = (currT + next.tilt) * 0.5;

      const cdx = midX - prevX;
      const cdy = midY - prevY;
      const chord = Math.sqrt(cdx * cdx + cdy * cdy);
      const maxSubSteps = tool === StrokeTool.PEN ? 8 : 5;
      const stepDivisor =
        tool === StrokeTool.PEN ? Math.max(5, currR * 0.6) : Math.max(8, currR * 0.85);
      const subSteps = Math.max(1, Math.min(maxSubSteps, Math.ceil(chord / stepDivisor)));

      let sx = prevX;
      let sy = prevY;
      let sr = prevR;
      let sp = prevP;
      let st = prevT;

      for (let s = 1; s <= subSteps; s++) {
        const t = s / subSteps;
        const inv = 1 - t;
        const nx = inv * inv * prevX + 2 * inv * t * currX + t * t * midX;
        const ny = inv * inv * prevY + 2 * inv * t * currY + t * t * midY;
        const nr = inv * prevR + t * midR;
        const np = inv * prevP + t * midP;
        const nt = inv * prevT + t * midT;

        if (tool === StrokeTool.CRAYON && crayonStyles && rng) {
          drawCrayonSegment(scratchCtx, sx, sy, sr, sp, st, nx, ny, nr, np, nt, crayonStyles, rng, true);
        } else if (tool === StrokeTool.PENCIL && pencilStyles && rng) {
          drawPencilSegment(scratchCtx, sx, sy, sr, sp, st, nx, ny, nr, np, nt, pencilStyles, rng);
        } else if (tool === StrokeTool.PEN) {
          drawInkSegment(scratchCtx, sx, sy, sr, nx, ny, nr, drawColor, nibAngle, true);
        } else {
          drawSmoothSegment(scratchCtx, sx, sy, sr, nx, ny, nr, drawColor, true);
        }

        sx = nx;
        sy = ny;
        sr = nr;
        sp = np;
        st = nt;
      }

      prevX = midX;
      prevY = midY;
      prevR = midR;
      prevP = midP;
      prevT = midT;
      currX = nextX;
      currY = nextY;
    } else {
      if (tool === StrokeTool.CRAYON && crayonStyles && rng) {
        drawCrayonSegment(
          scratchCtx,
          prevX,
          prevY,
          prevR,
          prevP,
          prevT,
          currX,
          currY,
          currR,
          currP,
          currT,
          crayonStyles,
          rng,
          true,
        );
      } else if (tool === StrokeTool.PENCIL && pencilStyles && rng) {
        drawPencilSegment(
          scratchCtx,
          prevX,
          prevY,
          prevR,
          prevP,
          prevT,
          currX,
          currY,
          currR,
          currP,
          currT,
          pencilStyles,
          rng,
        );
      } else if (tool === StrokeTool.PEN) {
        drawInkSegment(scratchCtx, prevX, prevY, prevR, currX, currY, currR, drawColor, nibAngle, true);
      } else {
        drawSmoothSegment(scratchCtx, prevX, prevY, prevR, currX, currY, currR, drawColor, true);
      }
      prevX = currX;
      prevY = currY;
      prevR = currR;
      prevP = currP;
      prevT = currT;
    }
  }

  return dirtyRect;
}

/**
 * Zero-allocation variant of `renderStrokeToScratch` for the render worker's packed `Float32Array`
 * stroke point buffer (stride 6: `[x, y, pressure, tilt, dtMs, twist]`). Produces bit-identical
 * output to `unpackWorkerStrokePoints` + `renderStrokeToScratch` without allocating per-point objects.
 */
export function renderPackedStrokeToScratch(
  scratchCtx: Render2DContext,
  op: { tool: StrokeTool; color: string; size: number; seed: number },
  pointsBuffer: Float32Array,
  pointOffset: number,
  pointCount: number,
  width: number,
  height: number,
): DirtyRect | null {
  if (pointCount <= 0) return null;

  // Fast scan for NaN/Infinity; fall back to filtered object array only on corrupt inputs
  for (let i = 0; i < pointCount; i++) {
    const base = (pointOffset + i) * WORKER_POINT_STRIDE;
    if (!Number.isFinite(pointsBuffer[base]) || !Number.isFinite(pointsBuffer[base + 1])) {
      const filtered: StrokePointLike[] = [];
      for (let j = 0; j < pointCount; j++) {
        const b = (pointOffset + j) * WORKER_POINT_STRIDE;
        const x = pointsBuffer[b];
        const y = pointsBuffer[b + 1];
        if (Number.isFinite(x) && Number.isFinite(y)) {
          filtered.push({
            x,
            y,
            pressure: pointsBuffer[b + 2],
            tilt: pointsBuffer[b + 3],
            dtMs: pointsBuffer[b + 4],
            twist: pointsBuffer[b + 5],
          });
        }
      }
      return renderStrokeToScratch(scratchCtx, { ...op, points: filtered }, width, height);
    }
  }

  const baseDiameterPx = Math.max(2, sanitizeStrokeSize(op.size) * width);
  const tool = op.tool;
  const drawColor = tool === StrokeTool.ERASER ? '#000000' : normalizeHex(op.color);
  const rgb = tool === StrokeTool.CRAYON || tool === StrokeTool.PENCIL ? hexToRgb(drawColor) : null;
  const crayonStyles =
    tool === StrokeTool.CRAYON && rgb ? makeCrayonStyles(scratchCtx, rgb.r, rgb.g, rgb.b) : null;
  const pencilStyles = tool === StrokeTool.PENCIL && rgb ? makePencilStyles(rgb.r, rgb.g, rgb.b) : null;
  const rng =
    tool === StrokeTool.CRAYON || tool === StrokeTool.PENCIL ? createSeededRng(op.seed || 1) : null;

  const radii = acquireRadiiBuffer(pointCount);
  let inkSpeed = INK_DEFAULT_SPEED;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxR = 0;

  let prevRawX = 0;
  let prevRawY = 0;
  for (let i = 0; i < pointCount; i++) {
    const base = (pointOffset + i) * WORKER_POINT_STRIDE;
    const rawX = pointsBuffer[base];
    const rawY = pointsBuffer[base + 1];
    const pressure = pointsBuffer[base + 2];
    const tilt = pointsBuffer[base + 3];
    if (tool === StrokeTool.PEN && i > 0) {
      inkSpeed = advanceInkSpeedCoords(inkSpeed, prevRawX, prevRawY, rawX, rawY, pointsBuffer[base + 4]);
    }
    prevRawX = rawX;
    prevRawY = rawY;
    const r = getEffectiveRadius(baseDiameterPx, pressure, tilt, tool, inkSpeed);
    radii[i] = r;
    if (r > maxR) maxR = r;
    const px = clampNormalizedCoord(rawX) * width;
    const py = clampNormalizedCoord(rawY) * height;
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
  }

  const dirtyRect = finalizeStrokeDirtyRect(minX, minY, maxX, maxY, maxR, width, height);
  if (!dirtyRect) return null;
  const base0 = pointOffset * WORKER_POINT_STRIDE;

  if (pointCount === 1) {
    const x = clampNormalizedCoord(pointsBuffer[base0]) * width;
    const y = clampNormalizedCoord(pointsBuffer[base0 + 1]) * height;
    const r = radii[0];
    if (tool === StrokeTool.CRAYON && crayonStyles && rng) {
      drawCrayonDab(scratchCtx, x, y, r, pointsBuffer[base0 + 2], pointsBuffer[base0 + 3], crayonStyles, rng);
    } else if (tool === StrokeTool.PENCIL && pencilStyles && rng) {
      drawPencilDab(scratchCtx, x, y, r, pointsBuffer[base0 + 2], pointsBuffer[base0 + 3], pencilStyles, rng);
    } else if (tool === StrokeTool.PEN) {
      drawInkDab(scratchCtx, x, y, r, drawColor, resolveNibAngle(INK_NIB_ANGLE, pointsBuffer[base0 + 5]));
    } else {
      scratchCtx.fillStyle = drawColor;
      scratchCtx.beginPath();
      scratchCtx.arc(x, y, r, 0, TWO_PI);
      scratchCtx.fill();
    }
    return dirtyRect;
  }

  if (tool === StrokeTool.PEN) {
    scratchCtx.fillStyle = drawColor;
  } else if (tool === StrokeTool.CRAYON) {
    scratchCtx.lineCap = 'round';
    scratchCtx.lineJoin = 'round';
  } else if (tool !== StrokeTool.PENCIL) {
    scratchCtx.fillStyle = drawColor;
    scratchCtx.strokeStyle = drawColor;
    scratchCtx.lineCap = 'round';
    scratchCtx.lineJoin = 'round';
  }

  let prevX = clampNormalizedCoord(pointsBuffer[base0]) * width;
  let prevY = clampNormalizedCoord(pointsBuffer[base0 + 1]) * height;
  let prevR = radii[0];
  let prevP = pointsBuffer[base0 + 2];
  let prevT = pointsBuffer[base0 + 3];

  const base1 = (pointOffset + 1) * WORKER_POINT_STRIDE;
  let currX = clampNormalizedCoord(pointsBuffer[base1]) * width;
  let currY = clampNormalizedCoord(pointsBuffer[base1 + 1]) * height;

  for (let i = 1; i < pointCount; i++) {
    const currBase = (pointOffset + i) * WORKER_POINT_STRIDE;
    const currR = radii[i];
    const currP = pointsBuffer[currBase + 2];
    const currT = pointsBuffer[currBase + 3];
    const nibAngle =
      tool === StrokeTool.PEN
        ? resolveNibAngle(INK_NIB_ANGLE, pointsBuffer[currBase + 5])
        : INK_NIB_ANGLE;

    if (i + 1 < pointCount) {
      const nextBase = currBase + WORKER_POINT_STRIDE;
      const nextX = clampNormalizedCoord(pointsBuffer[nextBase]) * width;
      const nextY = clampNormalizedCoord(pointsBuffer[nextBase + 1]) * height;
      const midX = (currX + nextX) * 0.5;
      const midY = (currY + nextY) * 0.5;
      const midR = (currR + radii[i + 1]) * 0.5;
      const midP = (currP + pointsBuffer[nextBase + 2]) * 0.5;
      const midT = (currT + pointsBuffer[nextBase + 3]) * 0.5;

      const cdx = midX - prevX;
      const cdy = midY - prevY;
      const chord = Math.sqrt(cdx * cdx + cdy * cdy);
      const maxSubSteps = tool === StrokeTool.PEN ? 8 : 5;
      const stepDivisor =
        tool === StrokeTool.PEN ? Math.max(5, currR * 0.6) : Math.max(8, currR * 0.85);
      const subSteps = Math.max(1, Math.min(maxSubSteps, Math.ceil(chord / stepDivisor)));

      let sx = prevX;
      let sy = prevY;
      let sr = prevR;
      let sp = prevP;
      let st = prevT;

      for (let s = 1; s <= subSteps; s++) {
        const t = s / subSteps;
        const inv = 1 - t;
        const nx = inv * inv * prevX + 2 * inv * t * currX + t * t * midX;
        const ny = inv * inv * prevY + 2 * inv * t * currY + t * t * midY;
        const nr = inv * prevR + t * midR;
        const np = inv * prevP + t * midP;
        const nt = inv * prevT + t * midT;

        if (tool === StrokeTool.CRAYON && crayonStyles && rng) {
          drawCrayonSegment(scratchCtx, sx, sy, sr, sp, st, nx, ny, nr, np, nt, crayonStyles, rng, true);
        } else if (tool === StrokeTool.PENCIL && pencilStyles && rng) {
          drawPencilSegment(scratchCtx, sx, sy, sr, sp, st, nx, ny, nr, np, nt, pencilStyles, rng);
        } else if (tool === StrokeTool.PEN) {
          drawInkSegment(scratchCtx, sx, sy, sr, nx, ny, nr, drawColor, nibAngle, true);
        } else {
          drawSmoothSegment(scratchCtx, sx, sy, sr, nx, ny, nr, drawColor, true);
        }

        sx = nx;
        sy = ny;
        sr = nr;
        sp = np;
        st = nt;
      }

      prevX = midX;
      prevY = midY;
      prevR = midR;
      prevP = midP;
      prevT = midT;
      currX = nextX;
      currY = nextY;
    } else {
      if (tool === StrokeTool.CRAYON && crayonStyles && rng) {
        drawCrayonSegment(
          scratchCtx,
          prevX,
          prevY,
          prevR,
          prevP,
          prevT,
          currX,
          currY,
          currR,
          currP,
          currT,
          crayonStyles,
          rng,
          true,
        );
      } else if (tool === StrokeTool.PENCIL && pencilStyles && rng) {
        drawPencilSegment(
          scratchCtx,
          prevX,
          prevY,
          prevR,
          prevP,
          prevT,
          currX,
          currY,
          currR,
          currP,
          currT,
          pencilStyles,
          rng,
        );
      } else if (tool === StrokeTool.PEN) {
        drawInkSegment(scratchCtx, prevX, prevY, prevR, currX, currY, currR, drawColor, nibAngle, true);
      } else {
        drawSmoothSegment(scratchCtx, prevX, prevY, prevR, currX, currY, currR, drawColor, true);
      }
      prevX = currX;
      prevY = currY;
      prevR = currR;
      prevP = currP;
      prevT = currT;
    }
  }

  return dirtyRect;
}

/**
 * Incremental live segment renderer used while the user is actively dragging a finger or Apple Pencil,
 * drawing straight to the GPU-composited scratch canvas layer with zero full-canvas redraws.
 */
export function renderLiveSegmentToScratch(
  scratchCtx: Render2DContext,
  prev: StrokePointLike,
  curr: StrokePointLike,
  tool: StrokeTool,
  color: string,
  size: number,
  width: number,
  height: number,
  rng: () => number,
  prevInkSpeed: number = INK_DEFAULT_SPEED,
  currInkSpeed: number = prevInkSpeed,
): void {
  if (
    !Number.isFinite(prev.x) ||
    !Number.isFinite(prev.y) ||
    !Number.isFinite(curr.x) ||
    !Number.isFinite(curr.y)
  ) {
    return;
  }
  const baseDiameterPx = Math.max(2, sanitizeStrokeSize(size) * width);
  // Live eraser draws crisp white onto the scratch layer (above paintCanvas) for zero-copy preview;
  // on pointerup, scratchCanvas's alpha channel is stamped onto paintCanvas with `destination-out`.
  const drawColor = tool === StrokeTool.ERASER ? '#FFFFFF' : normalizeHex(color);
  const x0 = clampNormalizedCoord(prev.x) * width;
  const y0 = clampNormalizedCoord(prev.y) * height;
  const r0 = getEffectiveRadius(baseDiameterPx, prev.pressure, prev.tilt, tool, prevInkSpeed);
  const x1 = clampNormalizedCoord(curr.x) * width;
  const y1 = clampNormalizedCoord(curr.y) * height;
  const r1 = getEffectiveRadius(baseDiameterPx, curr.pressure, curr.tilt, tool, currInkSpeed);

  if (tool === StrokeTool.CRAYON) {
    const rgb = hexToRgb(drawColor);
    drawCrayonSegment(
      scratchCtx,
      x0,
      y0,
      r0,
      prev.pressure,
      prev.tilt,
      x1,
      y1,
      r1,
      curr.pressure,
      curr.tilt,
      makeCrayonStyles(scratchCtx, rgb.r, rgb.g, rgb.b),
      rng,
    );
  } else if (tool === StrokeTool.PENCIL) {
    const rgb = hexToRgb(drawColor);
    drawPencilSegment(
      scratchCtx,
      x0,
      y0,
      r0,
      prev.pressure,
      prev.tilt,
      x1,
      y1,
      r1,
      curr.pressure,
      curr.tilt,
      makePencilStyles(rgb.r, rgb.g, rgb.b),
      rng,
      curr.azimuth ?? prev.azimuth,
    );
  } else if (tool === StrokeTool.PEN) {
    drawInkSegment(
      scratchCtx,
      x0,
      y0,
      r0,
      x1,
      y1,
      r1,
      drawColor,
      resolveNibAngle(INK_NIB_ANGLE, curr.twist ?? prev.twist),
    );
  } else {
    drawSmoothSegment(scratchCtx, x0, y0, r0, x1, y1, r1, drawColor);
  }
}

const STRAIGHT_CARDINAL_SNAP_RAD = (2.0 * Math.PI) / 180;

/**
 * Computes the normalized endpoint for a Shift-constrained straight stroke from `anchor`
 * to `(targetX, targetY)`, gently snapping within ±2° of exact horizontal or vertical in
 * canvas pixel space while allowing arbitrary straight angles otherwise.
 */
export function computeStraightLineEndpoint(
  anchor: Pick<StrokePointLike, 'x' | 'y'>,
  targetX: number,
  targetY: number,
  width: number,
  height: number,
): { x: number; y: number } {
  const dxPx = (targetX - anchor.x) * width;
  const dyPx = (targetY - anchor.y) * height;
  const distPx = Math.hypot(dxPx, dyPx);
  if (distPx < 0.5) {
    return { x: targetX, y: targetY };
  }
  const absDx = Math.abs(dxPx);
  const absDy = Math.abs(dyPx);
  if (Math.atan2(absDy, absDx) <= STRAIGHT_CARDINAL_SNAP_RAD) {
    return { x: targetX, y: anchor.y };
  }
  if (Math.atan2(absDx, absDy) <= STRAIGHT_CARDINAL_SNAP_RAD) {
    return { x: anchor.x, y: targetY };
  }
  return { x: targetX, y: targetY };
}

/**
 * Determines whether a completed or paused stroke is straight enough (and long enough)
 * to snap into a clean QuickShape straight line when the user holds still at the end.
 */
export function shouldSnapStrokeToLine(
  points: readonly Pick<StrokePointLike, 'x' | 'y'>[],
  width: number,
  height: number,
  minChordPx = 32,
  minStraightness = 0.62,
): boolean {
  return isStraightLineStroke(points, width, height, minChordPx, minStraightness);
}

/**
 * Velocity-adaptive exponential moving average (StreamLine-style) stabilization for Ink Pen
 * and Pencil strokes. Dampens hand tremor on slow curves while ramping quickly toward raw
 * input on fast sweeps so 120Hz responsiveness stays sharp.
 */
export function stabilizeStrokePoint(
  prev: Pick<StrokePointLike, 'x' | 'y'>,
  rawX: number,
  rawY: number,
  tool: StrokeTool,
  width: number,
  height: number,
  dtMs: number,
): { x: number; y: number } {
  if (tool !== StrokeTool.PEN && tool !== StrokeTool.PENCIL) {
    return { x: rawX, y: rawY };
  }
  if (!Number.isFinite(rawX) || !Number.isFinite(rawY) || width <= 0 || height <= 0) {
    return { x: rawX, y: rawY };
  }

  const distPx = Math.hypot((rawX - prev.x) * width, (rawY - prev.y) * height);
  const safeDtSec = Math.max(0.004, (Number.isFinite(dtMs) && dtMs > 0 ? dtMs : 8) / 1000);
  const speedPxPerSec = distPx / safeDtSec;
  const speedT = Math.max(0, Math.min(1, (speedPxPerSec - 80) / 700));

  const alpha =
    tool === StrokeTool.PEN
      ? 0.46 + 0.42 * speedT
      : 0.62 + 0.30 * speedT;

  return {
    x: prev.x + (rawX - prev.x) * alpha,
    y: prev.y + (rawY - prev.y) * alpha,
  };
}
