import { StrokeTool, type DrawingOperation } from '../../gen/coloring/v1/artwork_pb';
import { clamp, hexToRgb, normalizeHex } from '../color';
import { createSeededRng } from '../strokePrimitives';
import { hslToRgb, rgbToHsl } from './pigmentMix';

export interface GlitterSparkleAnchor {
  x: number;
  y: number;
  radius: number;
  angle: number;
  phase: number;
  speed: number;
  r: number;
  g: number;
  b: number;
  opacity: number;
}

interface InternalSparkleCandidate extends GlitterSparkleAnchor {
  opIndex: number;
  paintOverLines: boolean;
  baseR: number;
  baseG: number;
  baseB: number;
}

interface CoverStrokeGeometry {
  opIndex: number;
  tool: StrokeTool;
  opacity: number;
  radiusPx: number;
  paintOverLines: boolean;
  clipToRegion: boolean;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  xs: Float32Array;
  ys: Float32Array;
}

interface LaterFillInfo {
  opIndex: number;
  r: number;
  g: number;
  b: number;
  opacity: number;
}

const MAX_SHIMMER_SPARKLES = 220;
const MAX_PREFILTER_SPARKLES = 660;
const TWO_PI = Math.PI * 2;

interface PixelRegionBuffer {
  ox: number;
  oy: number;
  w: number;
  h: number;
  data: Uint8ClampedArray;
}

function readRegionBuffer(
  ctx: CanvasRenderingContext2D | null,
  ox: number,
  oy: number,
  w: number,
  h: number,
): PixelRegionBuffer | null {
  if (!ctx || w <= 0 || h <= 0) return null;
  try {
    const img = ctx.getImageData(ox, oy, w, h);
    if (!img?.data || img.data.length < w * h * 4) return null;
    return { ox, oy, w, h, data: img.data };
  } catch {
    return null;
  }
}

function getStrokeCoverRadiusPx(tool: StrokeTool, size: number, width: number): number {
  const baseDiam = Math.max(2, (Number.isFinite(size) ? size : 0.032) * width);
  switch (tool) {
    case StrokeTool.SMUDGE:
      return baseDiam * 0.56;
    case StrokeTool.AIRBRUSH:
    case StrokeTool.SPLATTER:
      return baseDiam * 0.52;
    case StrokeTool.WATERCOLOR:
    case StrokeTool.OIL_PASTEL:
    case StrokeTool.CRAYON:
    case StrokeTool.CHARCOAL:
      return baseDiam * 0.52;
    case StrokeTool.ERASER:
      return baseDiam * 0.54;
    case StrokeTool.MONOLINE:
    case StrokeTool.PEN:
      return baseDiam * 0.36;
    case StrokeTool.PENCIL:
      return baseDiam * 0.4;
    default:
      return baseDiam * 0.48;
  }
}

function getStrokeEffectiveCoverOpacity(tool: StrokeTool, opacity: number): number {
  const op = clamp(Number.isFinite(opacity) ? opacity : 0.8, 0.05, 1);
  if (tool === StrokeTool.SMUDGE) return 1;
  if (tool === StrokeTool.AIRBRUSH) return op * 0.65;
  if (tool === StrokeTool.WATERCOLOR) return op * 0.72;
  if (tool === StrokeTool.PENCIL || tool === StrokeTool.CHARCOAL) return op * 0.8;
  return op;
}

function crossesBoundaryMask(
  boundaryMask: Uint8Array,
  width: number,
  height: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): boolean {
  const dist = Math.hypot(x1 - x0, y1 - y0);
  const steps = Math.max(1, Math.min(48, Math.ceil(dist / 2)));
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const px = Math.floor(x0 + (x1 - x0) * t);
    const py = Math.floor(y0 + (y1 - y0) * t);
    if (px >= 0 && px < width && py >= 0 && py < height && boundaryMask[py * width + px] !== 0) {
      return true;
    }
  }
  return false;
}

function findClosestPointOnStroke(
  stroke: CoverStrokeGeometry,
  px: number,
  py: number,
  maxRadiusPx: number,
): { distSq: number; cx: number; cy: number } {
  const { xs, ys } = stroke;
  const n = xs.length;
  if (n === 1) {
    const dx = px - xs[0];
    const dy = py - ys[0];
    return { distSq: dx * dx + dy * dy, cx: xs[0], cy: ys[0] };
  }
  let bestDistSq = Infinity;
  let bestCx = xs[0];
  let bestCy = ys[0];
  for (let i = 0; i < n - 1; i++) {
    const ax = xs[i];
    const ay = ys[i];
    const bx = xs[i + 1];
    const by = ys[i + 1];
    // Fast per-segment AABB rejection avoids projection math on distant segments
    const minSx = ax < bx ? ax : bx;
    if (px < minSx - maxRadiusPx) continue;
    const maxSx = ax > bx ? ax : bx;
    if (px > maxSx + maxRadiusPx) continue;
    const minSy = ay < by ? ay : by;
    if (py < minSy - maxRadiusPx) continue;
    const maxSy = ay > by ? ay : by;
    if (py > maxSy + maxRadiusPx) continue;

    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    let cx = ax;
    let cy = ay;
    if (lenSq > 1e-6) {
      const t = clamp(((px - ax) * dx + (py - ay) * dy) / lenSq, 0, 1);
      cx = ax + t * dx;
      cy = ay + t * dy;
    }
    const dSq = (px - cx) * (px - cx) + (py - cy) * (py - cy);
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestCx = cx;
      bestCy = cy;
    }
  }
  return { distSq: bestDistSq, cx: bestCx, cy: bestCy };
}

function isOccludedByLaterStrokes(
  sp: InternalSparkleCandidate,
  coverStrokes: readonly CoverStrokeGeometry[],
  boundaryMask: Uint8Array | null,
  width: number,
  height: number,
): boolean {
  let occludedAlpha = 0;
  for (let i = 0; i < coverStrokes.length; i++) {
    const stroke = coverStrokes[i];
    if (stroke.opIndex <= sp.opIndex) continue;
    // Under-line non-eraser strokes cannot cover paint drawn over the outlines
    if (sp.paintOverLines && !stroke.paintOverLines && stroke.tool !== StrokeTool.ERASER) {
      continue;
    }
    if (
      sp.x < stroke.minX ||
      sp.x > stroke.maxX ||
      sp.y < stroke.minY ||
      sp.y > stroke.maxY
    ) {
      continue;
    }
    const hit = findClosestPointOnStroke(stroke, sp.x, sp.y, stroke.radiusPx);
    const rSq = stroke.radiusPx * stroke.radiusPx;
    if (hit.distSq > rSq) continue;
    if (
      stroke.clipToRegion &&
      !stroke.paintOverLines &&
      boundaryMask &&
      crossesBoundaryMask(boundaryMask, width, height, hit.cx, hit.cy, sp.x, sp.y)
    ) {
      continue;
    }
    if (stroke.tool === StrokeTool.SMUDGE) {
      return true;
    }
    const coverOp = getStrokeEffectiveCoverOpacity(stroke.tool, stroke.opacity);
    occludedAlpha = 1 - (1 - occludedAlpha) * (1 - coverOp);
    if (occludedAlpha >= 0.42) {
      return true;
    }
  }
  return false;
}

function isCoveredByLaterFillOrColorMismatch(
  sp: InternalSparkleCandidate,
  buf: PixelRegionBuffer,
  laterFills: readonly LaterFillInfo[],
  width: number,
  height: number,
): boolean {
  const ix = Math.max(0, Math.min(width - 1, Math.floor(sp.x)));
  const iy = Math.max(0, Math.min(height - 1, Math.floor(sp.y)));
  const lx = ix - buf.ox;
  const ly = iy - buf.oy;
  if (lx < 0 || lx >= buf.w || ly < 0 || ly >= buf.h) return false;

  const data = buf.data;
  const cIdx = (ly * buf.w + lx) * 4;
  const alpha = data[cIdx + 3];
  if (alpha < 20) return true;

  // Check if any Fill occurred after this glitter stroke (only affects under-line layer)
  if (!sp.paintOverLines && laterFills.length > 0) {
    const cr = data[cIdx];
    const cg = data[cIdx + 1];
    const cb = data[cIdx + 2];

    const sx = Math.max(0, lx - 2);
    const sy = Math.max(0, ly - 2);
    const ex = Math.min(buf.w - 1, lx + 2);
    const ey = Math.min(buf.h - 1, ly + 2);

    let maxPatchDiff = 0;
    for (let y = sy; y <= ey; y++) {
      const rowBase = y * buf.w;
      for (let x = sx; x <= ex; x++) {
        const idx = (rowBase + x) * 4;
        const diff =
          Math.abs(data[idx] - cr) +
          Math.abs(data[idx + 1] - cg) +
          Math.abs(data[idx + 2] - cb);
        if (diff > maxPatchDiff) maxPatchDiff = diff;
      }
    }

    // A solid Fill creates a flat uniform patch matching the fill color
    if (maxPatchDiff <= 12) {
      for (let i = laterFills.length - 1; i >= 0; i--) {
        const fill = laterFills[i];
        if (fill.opIndex <= sp.opIndex) break;
        if (fill.opacity < 0.45) continue;
        const fillDiff =
          Math.abs(cr - fill.r) + Math.abs(cg - fill.g) + Math.abs(cb - fill.b);
        if (fillDiff <= 24) {
          return true;
        }
      }
    }
  }

  return false;
}

/**
 * Extracts a bounded set of deterministic sparkle anchor points from all active `GLITTER`
 * strokes in `operations[0..cursor-1]`. Skips sparkles that were erased, smudged, covered by
 * later strokes/fills, painted over on the over-lines layer, or lie on black outlines.
 */
export function extractGlitterSparkles(
  operations: readonly DrawingOperation[],
  cursor: number,
  width: number,
  height: number,
  options?: {
    paintCtx?: CanvasRenderingContext2D | null;
    overPaintCtx?: CanvasRenderingContext2D | null;
    boundaryMask?: Uint8Array | null;
  },
): GlitterSparkleAnchor[] {
  const limit = Math.max(0, Math.min(cursor, operations.length));
  if (limit === 0 || width <= 0 || height <= 0) return [];

  const glitterOps: Array<{
    opIndex: number;
    points: readonly { x: number; y: number; pressure: number }[];
    color: string;
    size: number;
    opacity: number;
    seed: number;
    paintOverLines: boolean;
  }> = [];

  let firstGlitterOpIndex = -1;
  for (let i = 0; i < limit; i++) {
    const op = operations[i];
    if (op.action.case === 'stroke' && op.action.value.tool === StrokeTool.GLITTER) {
      const s = op.action.value;
      if (s.points.length > 0) {
        if (firstGlitterOpIndex < 0) firstGlitterOpIndex = i;
        glitterOps.push({
          opIndex: i,
          points: s.points,
          color: s.color,
          size: s.size,
          opacity: s.opacity,
          seed: s.seed,
          paintOverLines: s.paintOverLines,
        });
      }
    }
  }

  if (glitterOps.length === 0) return [];

  // Collect subsequent strokes & fills that occurred after the earliest glitter stroke
  const coverStrokes: CoverStrokeGeometry[] = [];
  const laterFills: LaterFillInfo[] = [];

  for (let i = firstGlitterOpIndex + 1; i < limit; i++) {
    const op = operations[i];
    if (op.action.case === 'fill') {
      const fill = op.action.value;
      const rgb = hexToRgb(normalizeHex(fill.color || '#000000'));
      laterFills.push({
        opIndex: i,
        r: rgb.r,
        g: rgb.g,
        b: rgb.b,
        opacity: clamp(Number.isFinite(fill.opacity) ? fill.opacity : 1, 0, 1),
      });
    } else if (op.action.case === 'stroke') {
      const s = op.action.value;
      if (s.tool === StrokeTool.GLITTER || s.points.length === 0) continue;
      const radiusPx = getStrokeCoverRadiusPx(s.tool, s.size, width);
      const n = s.points.length;
      const xs = new Float32Array(n);
      const ys = new Float32Array(n);
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (let p = 0; p < n; p++) {
        const px = s.points[p].x * width;
        const py = s.points[p].y * height;
        xs[p] = px;
        ys[p] = py;
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
      }
      coverStrokes.push({
        opIndex: i,
        tool: s.tool,
        opacity: clamp(Number.isFinite(s.opacity) ? s.opacity : 0.8, 0.05, 1),
        radiusPx,
        paintOverLines: Boolean(s.paintOverLines),
        clipToRegion: Boolean(s.clipToRegion),
        minX: minX - radiusPx,
        minY: minY - radiusPx,
        maxX: maxX + radiusPx,
        maxY: maxY + radiusPx,
        xs,
        ys,
      });
    }
  }

  const raw: InternalSparkleCandidate[] = [];
  const boundaryMask = options?.boundaryMask ?? null;

  for (const stroke of glitterOps) {
    const rng = createSeededRng(((stroke.seed || 1) ^ 0x5f3759df) >>> 0);
    const baseDiam = Math.max(4, (Number.isFinite(stroke.size) ? stroke.size : 0.04) * width);
    const radius = baseDiam * 0.45;
    const rgb = hexToRgb(normalizeHex(stroke.color || '#EC4899'));
    const hsl = rgbToHsl(rgb.r, rgb.g, rgb.b);
    const opacity = clamp(Number.isFinite(stroke.opacity) ? stroke.opacity : 0.95, 0.1, 1);

    const pts = stroke.points;
    const stepSpacing = Math.max(14, radius * 1.35);
    let distSinceSparkle = stepSpacing * 0.5;
    let prevX = pts[0].x * width;
    let prevY = pts[0].y * height;

    const emitAt = (cx: number, cy: number) => {
      const angle = rng() * TWO_PI;
      const spread = Math.sqrt(rng()) * radius * 0.95;
      const sx = cx + Math.cos(angle) * spread;
      const sy = cy + Math.sin(angle) * spread;
      const ix = Math.floor(sx);
      const iy = Math.floor(sy);
      if (ix < 0 || ix >= width || iy < 0 || iy >= height) return;
      if (!stroke.paintOverLines && boundaryMask && boundaryMask[iy * width + ix] !== 0) {
        return;
      }
      const tint = hslToRgb(
        (hsl.h + (rng() - 0.5) * 32 + 360) % 360,
        clamp(hsl.s * 0.55, 0, 0.7),
        clamp(0.84 + rng() * 0.14, 0.82, 0.98),
      );
      raw.push({
        opIndex: stroke.opIndex,
        paintOverLines: stroke.paintOverLines,
        baseR: rgb.r,
        baseG: rgb.g,
        baseB: rgb.b,
        x: sx,
        y: sy,
        radius: Math.max(3.2, radius * (0.28 + rng() * 0.34)),
        angle: rng() * Math.PI,
        phase: rng() * TWO_PI,
        speed: 2.1 + rng() * 2.6,
        r: tint.r,
        g: tint.g,
        b: tint.b,
        opacity,
      });
    };

    emitAt(prevX, prevY);
    for (let i = 1; i < pts.length; i++) {
      const x = pts[i].x * width;
      const y = pts[i].y * height;
      const segDist = Math.hypot(x - prevX, y - prevY);
      if (segDist < 0.1) continue;
      distSinceSparkle += segDist;
      while (distSinceSparkle >= stepSpacing) {
        distSinceSparkle -= stepSpacing;
        const frac = clamp(1 - distSinceSparkle / segDist, 0, 1);
        emitAt(prevX + (x - prevX) * frac, prevY + (y - prevY) * frac);
      }
      prevX = x;
      prevY = y;
    }
  }

  // Bound pre-occlusion candidate count so glitter-heavy pages never perform millions of
  // redundant point-to-segment distance checks on the main thread
  let prefilter = raw;
  if (raw.length > MAX_PREFILTER_SPARKLES) {
    prefilter = [];
    const stride = raw.length / MAX_PREFILTER_SPARKLES;
    for (let i = 0; i < MAX_PREFILTER_SPARKLES; i++) {
      prefilter.push(raw[Math.floor(i * stride)]);
    }
  }

  // First filter out sparkles occluded/smudged by any subsequent stroke
  const unoccluded =
    coverStrokes.length > 0
      ? prefilter.filter(
          (sp) => !isOccludedByLaterStrokes(sp, coverStrokes, boundaryMask, width, height),
        )
      : prefilter;

  if (unoccluded.length === 0) return [];

  // Uniformly downsample if total sparkles exceed MAX_SHIMMER_SPARKLES
  let candidates = unoccluded;
  if (unoccluded.length > MAX_SHIMMER_SPARKLES) {
    candidates = [];
    const stride = unoccluded.length / MAX_SHIMMER_SPARKLES;
    for (let i = 0; i < MAX_SHIMMER_SPARKLES; i++) {
      candidates.push(unoccluded[Math.floor(i * stride)]);
    }
  }

  // Pixel verification: read at most ONE bounding-box ImageData per canvas (instead of up to
  // 440 separate GPU pipeline readbacks) to hide erased/over-painted/filled sparkles
  const paintCtx = options?.paintCtx ?? null;
  const overPaintCtx = options?.overPaintCtx ?? null;
  if (!paintCtx && !overPaintCtx) return candidates;

  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  let needsPaint = false;
  let needsOver = false;
  for (let i = 0; i < candidates.length; i++) {
    const sp = candidates[i];
    const ix = Math.max(0, Math.min(width - 1, Math.floor(sp.x)));
    const iy = Math.max(0, Math.min(height - 1, Math.floor(sp.y)));
    if (ix < minX) minX = ix;
    if (ix > maxX) maxX = ix;
    if (iy < minY) minY = iy;
    if (iy > maxY) maxY = iy;
    if (sp.paintOverLines) {
      needsOver = true;
    } else {
      needsPaint = true;
      if (overPaintCtx) needsOver = true;
    }
  }

  const rx = Math.max(0, minX - 2);
  const ry = Math.max(0, minY - 2);
  const rw = Math.min(width, maxX + 3) - rx;
  const rh = Math.min(height, maxY + 3) - ry;

  const paintBuf = needsPaint ? readRegionBuffer(paintCtx, rx, ry, rw, rh) : null;
  const overBuf = needsOver ? readRegionBuffer(overPaintCtx, rx, ry, rw, rh) : null;
  if (!paintBuf && !overBuf) return candidates;

  const visible: GlitterSparkleAnchor[] = [];
  for (const sp of candidates) {
    const ix = Math.max(0, Math.min(width - 1, Math.floor(sp.x)));
    const iy = Math.max(0, Math.min(height - 1, Math.floor(sp.y)));

    // Under-line glitter covered by opaque paint on the over-lines layer should not shimmer through
    if (!sp.paintOverLines && overBuf) {
      const lx = ix - overBuf.ox;
      const ly = iy - overBuf.oy;
      if (
        lx >= 0 &&
        lx < overBuf.w &&
        ly >= 0 &&
        ly < overBuf.h &&
        overBuf.data[(ly * overBuf.w + lx) * 4 + 3] >= 90
      ) {
        continue;
      }
    }

    const targetBuf = sp.paintOverLines ? overBuf : paintBuf;
    if (targetBuf && isCoveredByLaterFillOrColorMismatch(sp, targetBuf, laterFills, width, height)) {
      continue;
    }

    visible.push(sp);
  }
  return visible;
}

/**
 * Draws one animated frame of shimmering 4-point specular star glints onto an ephemeral overlay canvas.
 */
export function renderGlitterShimmerFrame(
  ctx: CanvasRenderingContext2D,
  sparkles: readonly GlitterSparkleAnchor[],
  timeSec: number,
  width: number,
  height: number,
): void {
  ctx.clearRect(0, 0, width, height);
  if (sparkles.length === 0) return;

  ctx.save();
  for (let i = 0; i < sparkles.length; i++) {
    const sp = sparkles[i];
    const wave = 0.5 + 0.5 * Math.sin(timeSec * sp.speed + sp.phase);
    const twinkle = Math.pow(wave, 5);
    if (twinkle < 0.06) continue;

    const alpha = clamp(twinkle * sp.opacity * 0.92, 0, 0.96);
    const outerR = sp.radius * (0.55 + twinkle * 0.85);
    const innerR = outerR * 0.22;

    // Soft tinted outer gleam
    ctx.fillStyle = `rgba(${sp.r},${sp.g},${sp.b},${(alpha * 0.42).toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(sp.x, sp.y, outerR * 0.55, 0, TWO_PI);
    ctx.fill();

    // Crisp 4-point white specular star flash
    ctx.fillStyle = `rgba(255,255,255,${alpha.toFixed(3)})`;
    ctx.beginPath();
    for (let k = 0; k < 8; k++) {
      const a = sp.angle + (k * Math.PI) / 4;
      const rad = k % 2 === 0 ? outerR : innerR;
      const px = sp.x + Math.cos(a) * rad;
      const py = sp.y + Math.sin(a) * rad;
      if (k === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}
