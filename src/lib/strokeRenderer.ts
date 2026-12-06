import { StrokeTool, type StrokeOperation, type StrokePoint } from '../gen/coloring/v1/artwork_pb';
import { hexToRgb } from './color';

export interface StrokePointLike {
  x: number;
  y: number;
  pressure: number;
  tilt: number;
  dtMs?: number;
  /** Apple Pencil Pro barrel roll in degrees [0, 360) (0 or omitted = default nib orientation) */
  twist?: number;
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
  const distNorm = Math.hypot(curr.x - prev.x, curr.y - prev.y);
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
    // Expressive ink pen: slower movement pools thicker ink, faster sweeps taper crisp & fine
    const speedScale = computeInkSpeedScale(inkSpeed);
    const scale = (0.28 + p * 0.85 + t * 0.25) * speedScale;
    return Math.max(0.9, (baseDiameterPx * scale) / 2);
  }

  if (tool === StrokeTool.ERASER) {
    const scale = 0.7 + p * 0.45;
    return Math.max(3, (baseDiameterPx * scale) / 2);
  }

  // Marker: broad, steady felt chisel tip with gentle pressure response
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

function makePencilStyles(r: number, g: number, b: number): [string, string, string, string] {
  return [
    `rgba(${r},${g},${b},0.24)`,
    `rgba(${r},${g},${b},0.46)`,
    `rgba(${r},${g},${b},0.72)`,
    `rgba(${r},${g},${b},0.88)`,
  ];
}

// Natural ~-35 deg shading axis when tilting an Apple Pencil onto its side
const PENCIL_SHADE_COS = Math.cos(-0.61);
const PENCIL_SHADE_SIN = Math.sin(-0.61);

/**
 * Stamps a fine graphite/colored-pencil dab modulated by world-space paper tooth.
 * Upright strokes keep a crisp sketched core; tilted strokes broaden into powdery side shading.
 */
function drawPencilDab(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  pressure: number,
  tilt: number,
  styles: [string, string, string, string],
  rng: () => number,
) {
  const p = Number.isFinite(pressure) ? Math.max(0.08, Math.min(1, pressure)) : 0.65;
  const t = Number.isFinite(tilt) ? Math.max(0, Math.min(1, tilt)) : 0;

  // Soft dry core keeps upright sketching crisp and fades out during tilted shading
  const coreWeight = (0.28 + p * 0.34) * (1 - t * 0.72);
  if (coreWeight > 0.08) {
    const coreRadius = Math.max(0.65, radius * (0.5 - t * 0.18));
    ctx.fillStyle = coreWeight > 0.42 ? styles[1] : styles[0];
    ctx.beginPath();
    ctx.arc(x, y, coreRadius, 0, Math.PI * 2);
    ctx.fill();
  }

  // Fine graphite grains modulated by deterministic paper tooth (capped for 120fps on iPad)
  const grains = Math.max(6, Math.min(26, Math.floor(radius * (1.9 + t * 0.8))));
  const aspectY = 1 - t * 0.48;
  for (let i = 0; i < grains; i++) {
    const angle = rng() * Math.PI * 2;
    const distNorm = Math.sqrt(rng());
    const lx = Math.cos(angle) * distNorm * radius;
    const ly = Math.sin(angle) * distNorm * radius * aspectY;
    const gx = x + lx * PENCIL_SHADE_COS - ly * PENCIL_SHADE_SIN;
    const gy = y + lx * PENCIL_SHADE_SIN + ly * PENCIL_SHADE_COS;

    const tooth = samplePaperTooth(gx, gy);
    const deposit = tooth * (0.58 + p * 0.56) * (1 - distNorm * 0.32) * (1 - t * 0.22);
    if (deposit < 0.23) continue;

    const grainSize = 0.85 + rng() * 0.75;
    if (deposit > 0.68) ctx.fillStyle = styles[3];
    else if (deposit > 0.46) ctx.fillStyle = styles[2];
    else if (deposit > 0.33) ctx.fillStyle = styles[1];
    else ctx.fillStyle = styles[0];

    ctx.fillRect(gx - grainSize * 0.5, gy - grainSize * 0.5, grainSize, grainSize);
  }
}

function drawPencilSegment(
  ctx: CanvasRenderingContext2D,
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
) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const dist = Math.hypot(dx, dy);
  const avgR = (r0 + r1) * 0.5;
  const step = Math.max(1.5, avgR * 0.38);
  const steps = Math.max(1, Math.ceil(dist / step));

  for (let i = 0; i <= steps; i++) {
    const f = i / steps;
    drawPencilDab(
      ctx,
      x0 + dx * f,
      y0 + dy * f,
      r0 + (r1 - r0) * f,
      p0 + (p1 - p0) * f,
      t0 + (t1 - t0) * f,
      styles,
      rng,
    );
  }
}

/**
 * Stamps a single textured waxy crayon dab onto the target context using the deterministic RNG.
 * Uses pre-built fill styles to minimize allocations during 120Hz Apple Pencil strokes.
 */
function drawCrayonDab(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  styles: [string, string, string],
  rng: () => number,
) {
  // Subtle solid core for color presence
  ctx.fillStyle = styles[0];
  ctx.beginPath();
  ctx.arc(x, y, radius * 0.56, 0, Math.PI * 2);
  ctx.fill();

  // Granular waxy speckles that mimic paper tooth (capped for silky 120fps on iPad)
  const grains = Math.max(6, Math.min(20, Math.floor(radius * 1.45)));
  const scale = Math.min(2.3, radius / 8.5);
  for (let i = 0; i < grains; i++) {
    const angle = rng() * Math.PI * 2;
    const dist = Math.sqrt(rng()) * radius;
    const gx = x + Math.cos(angle) * dist;
    const gy = y + Math.sin(angle) * dist;
    const grainSize = Math.max(1.3, (0.9 + rng() * 1.9) * scale);
    ctx.fillStyle = rng() > 0.45 ? styles[2] : styles[1];
    ctx.fillRect(gx - grainSize * 0.5, gy - grainSize * 0.5, grainSize, grainSize);
  }
}

function makeCrayonStyles(r: number, g: number, b: number): [string, string, string] {
  return [
    `rgba(${r},${g},${b},0.36)`,
    `rgba(${r},${g},${b},0.62)`,
    `rgba(${r},${g},${b},0.92)`,
  ];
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

// Angled calligraphic fountain-pen nib geometry (~-36 deg slant, ~3:1 thick/thin contrast)
export const INK_NIB_ANGLE = -0.63;
const INK_NIB_COS = Math.cos(INK_NIB_ANGLE);
const INK_NIB_SIN = Math.sin(INK_NIB_ANGLE);
export const INK_NIB_ASPECT = 0.34;

// Broad chisel-tip felt marker geometry (~-30 deg slant, flat beveled felt ribbon)
export const MARKER_CHISEL_ANGLE = -0.52;
const MARKER_CHISEL_COS = Math.cos(MARKER_CHISEL_ANGLE);
const MARKER_CHISEL_SIN = Math.sin(MARKER_CHISEL_ANGLE);
export const MARKER_CHISEL_ASPECT = 0.44;

/**
 * Resolves the effective nib angle (radians) by combining a tool's base angle with an optional
 * Apple Pencil Pro barrel roll (`twist` in degrees). A zero/omitted twist keeps the default angle.
 */
export function resolveNibAngle(baseAngle: number, twistDeg?: number): number {
  if (!Number.isFinite(twistDeg) || !twistDeg) return baseAngle;
  return baseAngle + (twistDeg * Math.PI) / 180;
}

/**
 * Computes the exact extreme corner offset of an oriented chisel-tip felt marker rectangle
 * perpendicular to stroke motion (dx, dy), producing crisp flat beveled marker ribbons.
 */
export function computeMarkerChiselOffset(
  dx: number,
  dy: number,
  majorRadius: number,
  minorRadius: number = Math.max(1.2, majorRadius * MARKER_CHISEL_ASPECT),
  angle: number = MARKER_CHISEL_ANGLE,
): { x: number; y: number } {
  const cos = angle === MARKER_CHISEL_ANGLE ? MARKER_CHISEL_COS : Math.cos(angle);
  const sin = angle === MARKER_CHISEL_ANGLE ? MARKER_CHISEL_SIN : Math.sin(angle);
  const dist = Math.hypot(dx, dy);
  if (dist < 1e-6) {
    return { x: majorRadius * cos, y: majorRadius * sin };
  }
  const nx = -dy / dist;
  const ny = dx / dist;

  // Project normal onto chisel major axis u = (cos, sin) and minor axis v = (-sin, cos)
  const dotU = nx * cos + ny * sin;
  const dotV = -nx * sin + ny * cos;
  const sU = dotU >= 0 ? majorRadius : -majorRadius;
  const sV = dotV >= 0 ? minorRadius : -minorRadius;

  return {
    x: sU * cos - sV * sin,
    y: sU * sin + sV * cos,
  };
}

function drawMarkerChiselCap(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  color: string,
  angle: number = MARKER_CHISEL_ANGLE,
) {
  const a = Math.max(1.5, radius);
  const b = Math.max(1.1, a * MARKER_CHISEL_ASPECT);
  const corner = Math.min(b * 0.42, 3.5);
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.fillStyle = color;
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(-a, -b, a * 2, b * 2, corner);
  } else {
    ctx.rect(-a, -b, a * 2, b * 2);
  }
  ctx.fill();
  ctx.restore();
}

/**
 * Sweeps a broad angled chisel felt-tip marker cleanly between two points with crisp beveled caps.
 */
function drawMarkerSegment(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  r0: number,
  x1: number,
  y1: number,
  r1: number,
  color: string,
  angle: number = MARKER_CHISEL_ANGLE,
) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const dist = Math.hypot(dx, dy);

  if (dist < 0.35) {
    drawMarkerChiselCap(ctx, x0, y0, Math.max(r0, r1), color, angle);
    return;
  }

  const a0 = Math.max(1.5, r0);
  const b0 = Math.max(1.1, a0 * MARKER_CHISEL_ASPECT);
  const a1 = Math.max(1.5, r1);
  const b1 = Math.max(1.1, a1 * MARKER_CHISEL_ASPECT);

  const o0 = computeMarkerChiselOffset(dx, dy, a0, b0, angle);
  const o1 = computeMarkerChiselOffset(dx, dy, a1, b1, angle);

  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x0 + o0.x, y0 + o0.y);
  ctx.lineTo(x1 + o1.x, y1 + o1.y);
  ctx.lineTo(x1 - o1.x, y1 - o1.y);
  ctx.lineTo(x0 - o0.x, y0 - o0.y);
  ctx.closePath();
  ctx.fill();

  drawMarkerChiselCap(ctx, x0, y0, a0, color, angle);
  drawMarkerChiselCap(ctx, x1, y1, a1, color, angle);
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
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  color: string,
  angle: number = INK_NIB_ANGLE,
) {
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
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  r0: number,
  x1: number,
  y1: number,
  r1: number,
  color: string,
  angle: number = INK_NIB_ANGLE,
) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const dist = Math.hypot(dx, dy);

  if (dist < 0.35) {
    drawInkDab(ctx, x0, y0, Math.max(r0, r1), color, angle);
    return;
  }

  const a0 = Math.max(0.9, r0);
  const b0 = Math.max(0.55, a0 * INK_NIB_ASPECT);
  const a1 = Math.max(0.9, r1);
  const b1 = Math.max(0.55, a1 * INK_NIB_ASPECT);

  const o0 = computeInkNibOffset(dx, dy, a0, b0, angle);
  const o1 = computeInkNibOffset(dx, dy, a1, b1, angle);

  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x0 + o0.x, y0 + o0.y);
  ctx.lineTo(x1 + o1.x, y1 + o1.y);
  ctx.lineTo(x1 - o1.x, y1 - o1.y);
  ctx.lineTo(x0 - o0.x, y0 - o0.y);
  ctx.closePath();
  ctx.fill();

  ctx.beginPath();
  ctx.ellipse(x0, y0, a0, b0, angle, 0, Math.PI * 2);
  ctx.fill();

  ctx.beginPath();
  ctx.ellipse(x1, y1, a1, b1, angle, 0, Math.PI * 2);
  ctx.fill();
}

/**
 * Fast GPU-friendly round-cap segment renderer for Marker, Pencil, and Eraser.
 * Uses a single `stroke()` call when width change is small (typical for 120Hz Apple Pencil events)
 * and subdivides cleanly only when pressure changes sharply over a longer jump.
 */
function drawSmoothSegment(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  r0: number,
  x1: number,
  y1: number,
  r1: number,
  color: string,
) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const dist = Math.hypot(dx, dy);

  if (dist < 0.5) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x0, y0, Math.max(r0, r1), 0, Math.PI * 2);
    ctx.fill();
    return;
  }

  ctx.strokeStyle = color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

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
 * Draws a crayon segment between two points using deterministic grain stamping.
 */
function drawCrayonSegment(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  r0: number,
  x1: number,
  y1: number,
  r1: number,
  styles: [string, string, string],
  rng: () => number,
) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const dist = Math.hypot(dx, dy);
  const avgR = (r0 + r1) * 0.5;
  const step = Math.max(2.6, avgR * 0.45);
  const steps = Math.max(1, Math.ceil(dist / step));

  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const px = x0 + dx * t;
    const py = y0 + dy * t;
    const pr = r0 + (r1 - r0) * t;
    drawCrayonDab(ctx, px, py, pr, styles, rng);
  }
}

/**
 * Renders a complete StrokeOperation onto an isolated transparent scratch canvas at full internal alpha.
 * The caller then composites that scratch canvas onto the paint canvas ONCE at `op.opacity`
 * (or with `destination-out` for Eraser) so translucent strokes never self-compound.
 */
export function renderStrokeToScratch(
  scratchCtx: CanvasRenderingContext2D,
  op: StrokeOperation,
  width: number,
  height: number,
): void {
  const points = op.points;
  if (points.length === 0) return;

  const baseDiameterPx = Math.max(2, op.size * width);
  const tool = op.tool;
  const drawColor = tool === StrokeTool.ERASER ? '#000000' : op.color;
  const rgb = hexToRgb(drawColor);
  const crayonStyles = makeCrayonStyles(rgb.r, rgb.g, rgb.b);
  const pencilStyles = makePencilStyles(rgb.r, rgb.g, rgb.b);
  const rng = createSeededRng(op.seed || 1);

  const ptX = (p: StrokePoint) => p.x * width;
  const ptY = (p: StrokePoint) => p.y * height;

  // Precompute per-point radii sequentially so velocity-sensitive Ink Pen matches live drawing exactly
  const radii = new Float32Array(points.length);
  let inkSpeed = INK_DEFAULT_SPEED;
  for (let i = 0; i < points.length; i++) {
    if (tool === StrokeTool.PEN && i > 0) {
      inkSpeed = advanceInkSpeed(inkSpeed, points[i - 1], points[i]);
    }
    radii[i] = getEffectiveRadius(baseDiameterPx, points[i].pressure, points[i].tilt, tool, inkSpeed);
  }

  if (points.length === 1) {
    const x = ptX(points[0]);
    const y = ptY(points[0]);
    const r = radii[0];
    if (tool === StrokeTool.CRAYON) {
      drawCrayonDab(scratchCtx, x, y, r, crayonStyles, rng);
    } else if (tool === StrokeTool.PENCIL) {
      drawPencilDab(scratchCtx, x, y, r, points[0].pressure, points[0].tilt, pencilStyles, rng);
    } else if (tool === StrokeTool.PEN) {
      drawInkDab(scratchCtx, x, y, r, drawColor, resolveNibAngle(INK_NIB_ANGLE, points[0].twist));
    } else if (tool === StrokeTool.MARKER) {
      drawMarkerChiselCap(
        scratchCtx,
        x,
        y,
        r,
        drawColor,
        resolveNibAngle(MARKER_CHISEL_ANGLE, points[0].twist),
      );
    } else {
      scratchCtx.fillStyle = drawColor;
      scratchCtx.beginPath();
      scratchCtx.arc(x, y, r, 0, Math.PI * 2);
      scratchCtx.fill();
    }
    return;
  }

  let prevX = ptX(points[0]);
  let prevY = ptY(points[0]);
  let prevR = radii[0];
  let prevP = points[0].pressure;
  let prevT = points[0].tilt;

  for (let i = 1; i < points.length; i++) {
    const currX = ptX(points[i]);
    const currY = ptY(points[i]);
    const currR = radii[i];
    const currP = points[i].pressure;
    const currT = points[i].tilt;

    const next = points[i + 1];
    if (next) {
      const midX = (currX + ptX(next)) * 0.5;
      const midY = (currY + ptY(next)) * 0.5;
      const midR = (currR + radii[i + 1]) * 0.5;
      const midP = (currP + next.pressure) * 0.5;
      const midT = (currT + next.tilt) * 0.5;

      const chord = Math.hypot(midX - prevX, midY - prevY);
      const maxSubSteps = tool === StrokeTool.PEN || tool === StrokeTool.MARKER ? 8 : 5;
      const stepDivisor =
        tool === StrokeTool.PEN || tool === StrokeTool.MARKER
          ? Math.max(5, currR * 0.6)
          : Math.max(8, currR * 0.85);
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

        if (tool === StrokeTool.CRAYON) {
          drawCrayonSegment(scratchCtx, sx, sy, sr, nx, ny, nr, crayonStyles, rng);
        } else if (tool === StrokeTool.PENCIL) {
          drawPencilSegment(scratchCtx, sx, sy, sr, sp, st, nx, ny, nr, np, nt, pencilStyles, rng);
        } else if (tool === StrokeTool.PEN) {
          drawInkSegment(
            scratchCtx,
            sx,
            sy,
            sr,
            nx,
            ny,
            nr,
            drawColor,
            resolveNibAngle(INK_NIB_ANGLE, points[i].twist),
          );
        } else if (tool === StrokeTool.MARKER) {
          drawMarkerSegment(
            scratchCtx,
            sx,
            sy,
            sr,
            nx,
            ny,
            nr,
            drawColor,
            resolveNibAngle(MARKER_CHISEL_ANGLE, points[i].twist),
          );
        } else {
          drawSmoothSegment(scratchCtx, sx, sy, sr, nx, ny, nr, drawColor);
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
    } else {
      if (tool === StrokeTool.CRAYON) {
        drawCrayonSegment(scratchCtx, prevX, prevY, prevR, currX, currY, currR, crayonStyles, rng);
      } else if (tool === StrokeTool.PENCIL) {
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
        drawInkSegment(
          scratchCtx,
          prevX,
          prevY,
          prevR,
          currX,
          currY,
          currR,
          drawColor,
          resolveNibAngle(INK_NIB_ANGLE, points[i].twist),
        );
      } else if (tool === StrokeTool.MARKER) {
        drawMarkerSegment(
          scratchCtx,
          prevX,
          prevY,
          prevR,
          currX,
          currY,
          currR,
          drawColor,
          resolveNibAngle(MARKER_CHISEL_ANGLE, points[i].twist),
        );
      } else {
        drawSmoothSegment(scratchCtx, prevX, prevY, prevR, currX, currY, currR, drawColor);
      }
      prevX = currX;
      prevY = currY;
      prevR = currR;
      prevP = currP;
      prevT = currT;
    }
  }
}

/**
 * Incremental live segment renderer used while the user is actively dragging a finger or Apple Pencil,
 * drawing straight to the GPU-composited scratch canvas layer with zero full-canvas redraws.
 */
export function renderLiveSegmentToScratch(
  scratchCtx: CanvasRenderingContext2D,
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
  const baseDiameterPx = Math.max(2, size * width);
  // Live eraser draws crisp white onto the scratch layer (above paintCanvas) for zero-copy preview;
  // on pointerup, scratchCanvas's alpha channel is stamped onto paintCanvas with `destination-out`.
  const drawColor = tool === StrokeTool.ERASER ? '#FFFFFF' : color;
  const x0 = prev.x * width;
  const y0 = prev.y * height;
  const r0 = getEffectiveRadius(baseDiameterPx, prev.pressure, prev.tilt, tool, prevInkSpeed);
  const x1 = curr.x * width;
  const y1 = curr.y * height;
  const r1 = getEffectiveRadius(baseDiameterPx, curr.pressure, curr.tilt, tool, currInkSpeed);

  if (tool === StrokeTool.CRAYON) {
    const rgb = hexToRgb(drawColor);
    drawCrayonSegment(scratchCtx, x0, y0, r0, x1, y1, r1, makeCrayonStyles(rgb.r, rgb.g, rgb.b), rng);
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
  } else if (tool === StrokeTool.MARKER) {
    drawMarkerSegment(
      scratchCtx,
      x0,
      y0,
      r0,
      x1,
      y1,
      r1,
      drawColor,
      resolveNibAngle(MARKER_CHISEL_ANGLE, curr.twist ?? prev.twist),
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
