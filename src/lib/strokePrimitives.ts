export type Render2DContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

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

/**
 * Fast, deterministic 32-bit PRNG (Mulberry32) so textured strokes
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

/**
 * Deterministic cold-press paper tooth sampler combining fine grain and broader weave.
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
