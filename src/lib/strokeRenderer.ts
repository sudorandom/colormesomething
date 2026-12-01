import { StrokeTool, type StrokeOperation, type StrokePoint } from '../gen/coloring/v1/artwork_pb';
import { hexToRgb } from './color';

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
): number {
  const p = Number.isFinite(pressure) ? Math.max(0.08, Math.min(1, pressure)) : 0.65;
  const t = Number.isFinite(tilt) ? Math.max(0, Math.min(1, tilt)) : 0;

  if (tool === StrokeTool.CRAYON) {
    // Tilting an Apple Pencil widens a crayon just like shading with the side of real wax
    const scale = 0.55 + p * 0.55 + t * 0.75;
    return Math.max(2, (baseDiameterPx * scale) / 2);
  }

  if (tool === StrokeTool.PENCIL) {
    // Crisp, fine sketching pencil for Trace mode: narrow responsive tip, slightly wider when tilted
    const scale = 0.22 + p * 0.48 + t * 0.35;
    return Math.max(1.1, (baseDiameterPx * scale) / 2);
  }

  if (tool === StrokeTool.ERASER) {
    const scale = 0.7 + p * 0.45;
    return Math.max(3, (baseDiameterPx * scale) / 2);
  }

  // Marker: gentle pressure variation for expressive Apple Pencil strokes
  const scale = 0.5 + p * 0.65;
  return Math.max(1.5, (baseDiameterPx * scale) / 2);
}

/**
 * Stamps a single textured waxy crayon dab onto the target context using the deterministic RNG.
 */
function drawCrayonDab(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  r: number,
  g: number,
  b: number,
  rng: () => number,
) {
  // Subtle solid core for color presence
  ctx.fillStyle = `rgba(${r},${g},${b},0.35)`;
  ctx.beginPath();
  ctx.arc(x, y, radius * 0.58, 0, Math.PI * 2);
  ctx.fill();

  // Granular waxy speckles that mimic paper tooth
  const grains = Math.max(8, Math.min(36, Math.floor(radius * 2.2)));
  for (let i = 0; i < grains; i++) {
    const angle = rng() * Math.PI * 2;
    const dist = Math.sqrt(rng()) * radius;
    const gx = x + Math.cos(angle) * dist;
    const gy = y + Math.sin(angle) * dist;
    const grainSize = Math.max(1.2, (0.8 + rng() * 1.9) * Math.min(2.2, radius / 9));
    const grainAlpha = 0.35 + rng() * 0.65;
    ctx.fillStyle = `rgba(${r},${g},${b},${grainAlpha.toFixed(2)})`;
    ctx.fillRect(gx - grainSize * 0.5, gy - grainSize * 0.5, grainSize, grainSize);
  }
}

/**
 * Draws a smooth marker/eraser dab segment between two points with interpolated radius.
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
  const avgR = (r0 + r1) * 0.5;
  const step = Math.max(1.2, avgR * 0.25);
  const steps = Math.max(1, Math.ceil(dist / step));

  ctx.fillStyle = color;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const px = x0 + dx * t;
    const py = y0 + dy * t;
    const pr = r0 + (r1 - r0) * t;
    ctx.beginPath();
    ctx.arc(px, py, pr, 0, Math.PI * 2);
    ctx.fill();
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
  rgb: { r: number; g: number; b: number },
  rng: () => number,
) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const dist = Math.hypot(dx, dy);
  const avgR = (r0 + r1) * 0.5;
  const step = Math.max(2.0, avgR * 0.36);
  const steps = Math.max(1, Math.ceil(dist / step));

  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const px = x0 + dx * t;
    const py = y0 + dy * t;
    const pr = r0 + (r1 - r0) * t;
    drawCrayonDab(ctx, px, py, pr, rgb.r, rgb.g, rgb.b, rng);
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
  const rng = createSeededRng(op.seed || 1);

  const ptX = (p: StrokePoint) => p.x * width;
  const ptY = (p: StrokePoint) => p.y * height;
  const ptR = (p: StrokePoint) => getEffectiveRadius(baseDiameterPx, p.pressure, p.tilt, tool);

  if (points.length === 1) {
    const x = ptX(points[0]);
    const y = ptY(points[0]);
    const r = ptR(points[0]);
    if (tool === StrokeTool.CRAYON) {
      drawCrayonDab(scratchCtx, x, y, r, rgb.r, rgb.g, rgb.b, rng);
    } else {
      scratchCtx.fillStyle = drawColor;
      scratchCtx.beginPath();
      scratchCtx.arc(x, y, r, 0, Math.PI * 2);
      scratchCtx.fill();
    }
    return;
  }

  // Quadratic midpoint smoothing across stroke points for silky Apple Pencil & finger curves
  let prevX = ptX(points[0]);
  let prevY = ptY(points[0]);
  let prevR = ptR(points[0]);

  for (let i = 1; i < points.length; i++) {
    const currX = ptX(points[i]);
    const currY = ptY(points[i]);
    const currR = ptR(points[i]);

    const next = points[i + 1];
    if (next) {
      const midX = (currX + ptX(next)) * 0.5;
      const midY = (currY + ptY(next)) * 0.5;
      const midR = (currR + ptR(next)) * 0.5;

      // Subdivide quadratic curve (prev -> curr control -> mid) into small linear steps
      const chord = Math.hypot(midX - prevX, midY - prevY);
      const subSteps = Math.max(1, Math.min(8, Math.ceil(chord / Math.max(4, currR * 0.5))));

      let sx = prevX;
      let sy = prevY;
      let sr = prevR;

      for (let s = 1; s <= subSteps; s++) {
        const t = s / subSteps;
        const inv = 1 - t;
        const nx = inv * inv * prevX + 2 * inv * t * currX + t * t * midX;
        const ny = inv * inv * prevY + 2 * inv * t * currY + t * t * midY;
        const nr = inv * prevR + t * midR;

        if (tool === StrokeTool.CRAYON) {
          drawCrayonSegment(scratchCtx, sx, sy, sr, nx, ny, nr, rgb, rng);
        } else {
          drawSmoothSegment(scratchCtx, sx, sy, sr, nx, ny, nr, drawColor);
        }

        sx = nx;
        sy = ny;
        sr = nr;
      }

      prevX = midX;
      prevY = midY;
      prevR = midR;
    } else {
      if (tool === StrokeTool.CRAYON) {
        drawCrayonSegment(scratchCtx, prevX, prevY, prevR, currX, currY, currR, rgb, rng);
      } else {
        drawSmoothSegment(scratchCtx, prevX, prevY, prevR, currX, currY, currR, drawColor);
      }
      prevX = currX;
      prevY = currY;
      prevR = currR;
    }
  }
}

export interface StrokePointLike {
  x: number;
  y: number;
  pressure: number;
  tilt: number;
}

/**
 * Incremental live segment renderer used while the user is actively dragging a finger or Apple Pencil,
 * keeping 60-120fps responsiveness without re-rendering the entire stroke from point 0 on every move.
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
): void {
  const baseDiameterPx = Math.max(2, size * width);
  const drawColor = tool === StrokeTool.ERASER ? '#000000' : color;
  const x0 = prev.x * width;
  const y0 = prev.y * height;
  const r0 = getEffectiveRadius(baseDiameterPx, prev.pressure, prev.tilt, tool);
  const x1 = curr.x * width;
  const y1 = curr.y * height;
  const r1 = getEffectiveRadius(baseDiameterPx, curr.pressure, curr.tilt, tool);

  if (tool === StrokeTool.CRAYON) {
    const rgb = hexToRgb(drawColor);
    drawCrayonSegment(scratchCtx, x0, y0, r0, x1, y1, r1, rgb, rng);
  } else {
    drawSmoothSegment(scratchCtx, x0, y0, r0, x1, y1, r1, drawColor);
  }
}
