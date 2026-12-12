import type { StrokePointLike } from './strokeRenderer';

export type QuickShapeKind =
  | 'line'
  | 'arc'
  | 'circle'
  | 'ellipse'
  | 'square'
  | 'rectangle'
  | 'triangle';

export interface PixelPoint {
  x: number;
  y: number;
}

export interface QuickShapeStyle {
  pressure: number;
  tilt: number;
  twist: number;
  azimuth: number;
}

export interface RecognizedLineShape {
  kind: 'line';
  start: PixelPoint;
  end: PixelPoint;
  style: QuickShapeStyle;
}

export interface RecognizedArcShape {
  kind: 'arc';
  start: PixelPoint;
  end: PixelPoint;
  /** Signed sagitta divided by chord length (0.5 = semicircle, negative = bends opposite side) */
  sagittaRatio: number;
  style: QuickShapeStyle;
}

export interface RecognizedCircleShape {
  kind: 'circle';
  center: PixelPoint;
  radius: number;
  startAngle: number;
  dragRefDist: number;
  style: QuickShapeStyle;
}

export interface RecognizedEllipseShape {
  kind: 'ellipse';
  center: PixelPoint;
  rx: number;
  ry: number;
  rotation: number;
  startParamAngle: number;
  dragRefDist: number;
  dragRefAngle: number;
  style: QuickShapeStyle;
}

export interface RecognizedPolygonShape {
  kind: 'square' | 'rectangle' | 'triangle';
  center: PixelPoint;
  /** Vertices in canonical pixel space relative to `center` (unclosed: 3 or 4 vertices) */
  baseOffsets: PixelPoint[];
  /** Base orientation angle in radians (used for upright/15deg/45deg magnetic snap during adjustment) */
  baseRotation: number;
  /** Half-extents along local axes for rectangles/squares so Shift/tap can constrain to a Square */
  halfWidth?: number;
  halfHeight?: number;
  dragRefDist: number;
  dragRefAngle: number;
  style: QuickShapeStyle;
}

export type RecognizedQuickShape =
  | RecognizedLineShape
  | RecognizedArcShape
  | RecognizedCircleShape
  | RecognizedEllipseShape
  | RecognizedPolygonShape;

export interface QuickShapeAdjustOptions {
  /** Procreate-style constraint: Shift on desktop, or 1-finger hold/tap on iPad/touch. */
  constrainPerfect?: boolean;
}

type QuickShapeInputPoint = Pick<StrokePointLike, 'x' | 'y'> & Partial<StrokePointLike>;

const CARDINAL_LINE_SNAP_RAD = (3.0 * Math.PI) / 180;
const STEP15_RAD = (15 * Math.PI) / 180;
const SHAPE_BASE_ROTATION_SNAP_RAD = (7.5 * Math.PI) / 180;
const SHAPE_STEP45_SNAP_RAD = (4.5 * Math.PI) / 180;
const RECT_UPRIGHT_SNAP_RAD = (8.5 * Math.PI) / 180;
const TRIANGLE_EDGE_LEVEL_SNAP_RAD = (6.0 * Math.PI) / 180;
const CIRCLE_SEGMENTS = 72;
const ARC_SEGMENTS = 48;

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function normalizeAngleRad(rad: number): number {
  let a = rad % (Math.PI * 2);
  if (a > Math.PI) a -= Math.PI * 2;
  if (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function dist(a: PixelPoint, b: PixelPoint): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function pointToSegmentDist(p: PixelPoint, a: PixelPoint, b: PixelPoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-8) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq, 0, 1);
  return Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t));
}

function rmsDistToPolygonEdges(points: readonly PixelPoint[], vertices: readonly PixelPoint[]): number {
  const m = vertices.length;
  if (m < 2 || points.length === 0) return Infinity;
  let sumSq = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    let best = Infinity;
    for (let j = 0; j < m; j++) {
      const d = pointToSegmentDist(p, vertices[j], vertices[(j + 1) % m]);
      if (d < best) best = d;
    }
    sumSq += best * best;
  }
  return Math.sqrt(sumSq / points.length);
}

function polygonSignedArea(pts: readonly PixelPoint[]): number {
  const n = pts.length;
  if (n < 3) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum * 0.5;
}

function polylineLength(pts: readonly PixelPoint[]): number {
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    total += dist(pts[i - 1], pts[i]);
  }
  return total;
}

function computeBoundingBox(pts: readonly PixelPoint[]) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const { x, y } = pts[i];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const w = Math.max(0, maxX - minX);
  const h = Math.max(0, maxY - minY);
  return { minX, maxX, minY, maxY, w, h, diag: Math.hypot(w, h) };
}

function resamplePolyline(pts: readonly PixelPoint[], count: number): PixelPoint[] {
  if (pts.length === 0 || count <= 1) return pts.slice();
  const total = polylineLength(pts);
  if (total < 1e-6) {
    return Array.from({ length: count }, () => ({ ...pts[0] }));
  }
  const step = total / (count - 1);
  const out: PixelPoint[] = [{ ...pts[0] }];
  let accum = 0;
  let prev = pts[0];
  let idx = 1;
  while (idx < pts.length && out.length < count) {
    const curr = pts[idx];
    const segLen = dist(prev, curr);
    if (segLen < 1e-6) {
      idx++;
      continue;
    }
    if (accum + segLen >= step) {
      const t = (step - accum) / segLen;
      const nextPt = {
        x: prev.x + (curr.x - prev.x) * t,
        y: prev.y + (curr.y - prev.y) * t,
      };
      out.push(nextPt);
      prev = nextPt;
      accum = 0;
    } else {
      accum += segLen;
      prev = curr;
      idx++;
    }
  }
  while (out.length < count) {
    out.push({ ...pts[pts.length - 1] });
  }
  return out;
}

function computeConvexHull(pts: readonly PixelPoint[]): PixelPoint[] {
  if (pts.length <= 3) return pts.slice();
  const sorted = pts.slice().sort((a, b) => (a.x !== b.x ? a.x - b.x : a.y - b.y));
  const cross = (o: PixelPoint, a: PixelPoint, b: PixelPoint) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

  const lower: PixelPoint[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const p = sorted[i];
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: PixelPoint[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

/**
 * Extracts a consistent stroke style (pressure/tilt/twist/azimuth) from the middle body of the
 * stroke so start/end touchdown pressure dips don't distort the snapped shape's thickness.
 */
function extractStrokeStyle(points: readonly QuickShapeInputPoint[]): QuickShapeStyle {
  if (points.length === 0) {
    return { pressure: 0.5, tilt: 0, twist: 0, azimuth: 0 };
  }
  const start = Math.floor(points.length * 0.15);
  const end = Math.max(start + 1, Math.ceil(points.length * 0.85));
  let sumP = 0;
  let sumT = 0;
  let sumCosTw = 0;
  let sumSinTw = 0;
  let sumCosAz = 0;
  let sumSinAz = 0;
  let count = 0;
  for (let i = start; i < end; i++) {
    const pt = points[i];
    sumP += pt.pressure ?? 0.5;
    sumT += pt.tilt ?? 0;
    const twRad = ((pt.twist ?? 0) * Math.PI) / 180;
    sumCosTw += Math.cos(twRad);
    sumSinTw += Math.sin(twRad);
    const az = pt.azimuth ?? 0;
    sumCosAz += Math.cos(az);
    sumSinAz += Math.sin(az);
    count++;
  }
  const inv = 1 / Math.max(1, count);
  const twistDeg = ((Math.atan2(sumSinTw, sumCosTw) * 180) / Math.PI + 360) % 360;
  return {
    pressure: clamp(sumP * inv, 0.15, 1),
    tilt: clamp(sumT * inv, 0, 1),
    twist: Math.hypot(sumCosTw, sumSinTw) > 1e-4 ? twistDeg : (points[0].twist ?? 0),
    azimuth:
      Math.hypot(sumCosAz, sumSinAz) > 1e-4 ? Math.atan2(sumSinAz, sumCosAz) : (points[0].azimuth ?? 0),
  };
}

/**
 * Snaps a line endpoint gently to exact horizontal/vertical (±3°), or to exact 15° increments
 * when `constrain15Deg` is true (Shift or secondary finger hold/tap).
 */
function snapLineEndpointPixel(
  start: PixelPoint,
  target: PixelPoint,
  constrain15Deg = false,
): PixelPoint {
  const dx = target.x - start.x;
  const dy = target.y - start.y;
  const len = Math.hypot(dx, dy);
  if (len < 0.5) return target;

  if (constrain15Deg) {
    const angle = Math.atan2(dy, dx);
    const snappedAngle = Math.round(angle / STEP15_RAD) * STEP15_RAD;
    return {
      x: start.x + Math.cos(snappedAngle) * len,
      y: start.y + Math.sin(snappedAngle) * len,
    };
  }

  const absDx = Math.abs(dx);
  const absDy = Math.abs(dy);
  if (Math.atan2(absDy, absDx) <= CARDINAL_LINE_SNAP_RAD) {
    return { x: target.x, y: start.y };
  }
  if (Math.atan2(absDx, absDy) <= CARDINAL_LINE_SNAP_RAD) {
    return { x: start.x, y: target.y };
  }
  return target;
}

/**
 * Evaluates whether an open stroke is straight enough to snap into a clean straight line.
 * Tolerant of natural hand wobble, mild bowing, and 120Hz Apple Pencil micro-jitter while
 * rejecting arcs, L-shapes, and closed loops.
 */
export function isStraightLineStroke(
  points: readonly Pick<StrokePointLike, 'x' | 'y'>[],
  width: number,
  height: number,
  minChordPx = 32,
  minStraightness = 0.62,
): boolean {
  if (points.length < 2 || width <= 0 || height <= 0) return false;
  const pxPts: PixelPoint[] = points.map((p) => ({ x: p.x * width, y: p.y * height }));
  const first = pxPts[0];
  const last = pxPts[pxPts.length - 1];
  const chordPx = dist(first, last);
  if (chordPx < minChordPx) return false;

  const rawPathPx = polylineLength(pxPts);
  if (rawPathPx <= 0) return false;

  const sampleCount = Math.min(32, Math.max(4, pxPts.length));
  const resampled = pxPts.length >= 4 ? resamplePolyline(pxPts, sampleCount) : pxPts;
  const smoothPathPx = polylineLength(resampled);
  if (smoothPathPx <= 0) return false;

  const smoothRatio = chordPx / smoothPathPx;
  const rawRatio = chordPx / rawPathPx;
  if (smoothRatio < minStraightness || rawRatio < Math.max(0.5, minStraightness - 0.1)) {
    return false;
  }

  const bbox = computeBoundingBox(resampled);
  if (chordPx < bbox.diag * 0.82) return false;

  let maxPerp = 0;
  let sumPerp = 0;
  for (let i = 1; i < resampled.length - 1; i++) {
    const d = pointToSegmentDist(resampled[i], first, last);
    if (d > maxPerp) maxPerp = d;
    sumPerp += d;
  }
  const innerCount = Math.max(1, resampled.length - 2);
  const meanPerp = sumPerp / innerCount;

  const maxAllowedPerp = Math.max(16, chordPx * 0.16);
  const meanAllowedPerp = Math.max(7, chordPx * 0.08);
  return maxPerp <= maxAllowedPerp && meanPerp <= meanAllowedPerp;
}

/**
 * Generates sample points along a circular arc from `start` to `end` with signed `sagittaRatio`.
 */
function sampleCircularArc(
  start: PixelPoint,
  end: PixelPoint,
  sagittaRatio: number,
  segments = ARC_SEGMENTS,
): PixelPoint[] {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const chord = Math.hypot(dx, dy);
  if (chord < 1e-4 || Math.abs(sagittaRatio) < 1e-4) {
    return [{ ...start }, { ...end }];
  }

  const c = chord * 0.5;
  const h = sagittaRatio * chord;
  const absH = Math.abs(h);
  const sign = h >= 0 ? 1 : -1;
  const ux = dx / chord;
  const uy = dy / chord;
  const vx = -uy;
  const vy = ux;
  const midX = (start.x + end.x) * 0.5;
  const midY = (start.y + end.y) * 0.5;

  const radius = (c * c + absH * absH) / (2 * absH);
  // Center lies at distance (radius - absH) from midpoint on the side opposite to the bulge
  const centerOffset = sign * (absH - radius);
  const cx = midX + vx * centerOffset;
  const cy = midY + vy * centerOffset;

  const peakX = midX + vx * h;
  const peakY = midY + vy * h;

  const aStart = Math.atan2(start.y - cy, start.x - cx);
  const aPeak = Math.atan2(peakY - cy, peakX - cx);
  const aEnd = Math.atan2(end.y - cy, end.x - cx);

  // Choose sweep direction (CW or CCW) that passes through `aPeak`
  const ccwToEnd = ((aEnd - aStart) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2);
  const ccwToPeak = ((aPeak - aStart) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2);
  const sweep = ccwToPeak <= ccwToEnd ? ccwToEnd : ccwToEnd - Math.PI * 2;

  const out: PixelPoint[] = [];
  for (let i = 0; i <= segments; i++) {
    const a = aStart + (sweep * i) / segments;
    out.push({
      x: cx + Math.cos(a) * radius,
      y: cy + Math.sin(a) * radius,
    });
  }
  return out;
}

/**
 * Fits a smooth single-bend circular arc to an open curved stroke (rejecting straight lines,
 * sharp 90deg L-corners, S-curves, and scribbles).
 */
function fitArcToOpenStroke(
  pxPts: readonly PixelPoint[],
  style: QuickShapeStyle,
): RecognizedArcShape | null {
  if (pxPts.length < 6) return null;
  const start = pxPts[0];
  const end = pxPts[pxPts.length - 1];
  const chord = dist(start, end);
  if (chord < 36) return null;

  const totalLen = polylineLength(pxPts);
  if (totalLen < 32) return null;
  const chordRatio = chord / totalLen;
  // Must be noticeably curved (not almost straight) and not a tangled/nearly-closed loop
  if (chordRatio > 0.965 || chordRatio < 0.36) return null;

  const resampled = resamplePolyline(pxPts, 44);
  const ux = (end.x - start.x) / chord;
  const uy = (end.y - start.y) / chord;
  const vx = -uy;
  const vy = ux;

  let maxPosH = 0;
  let minNegH = 0;
  let sumMiddleH = 0;
  let middleCount = 0;
  for (let i = 1; i < resampled.length - 1; i++) {
    const rx = resampled[i].x - start.x;
    const ry = resampled[i].y - start.y;
    const h = rx * vx + ry * vy;
    if (h > maxPosH) maxPosH = h;
    if (h < minNegH) minNegH = h;
    if (i >= 16 && i <= 28) {
      sumMiddleH += h;
      middleCount++;
    }
  }

  const sign = Math.abs(maxPosH) >= Math.abs(minNegH) ? 1 : -1;
  const peakH = sign > 0 ? maxPosH : -minNegH;
  const oppH = sign > 0 ? -minNegH : maxPosH;

  // Must bend clearly to one side with no S-curve inflection onto the opposite side
  if (peakH < Math.max(15, chord * 0.14)) return null;
  if (oppH > Math.max(10, peakH * 0.2)) return null;

  // Reject sharp L-shaped polylines by comparing circular-arc fit against a 2-segment corner polyline
  let cornerIdx = 1;
  let maxCornerH = -1;
  for (let i = 1; i < resampled.length - 1; i++) {
    const rx = resampled[i].x - start.x;
    const ry = resampled[i].y - start.y;
    const h = Math.abs(rx * vx + ry * vy);
    if (h > maxCornerH) {
      maxCornerH = h;
      cornerIdx = i;
    }
  }
  const cornerPt = resampled[cornerIdx];
  let lSumSq = 0;
  for (let i = 0; i < resampled.length; i++) {
    const d1 = pointToSegmentDist(resampled[i], start, cornerPt);
    const d2 = pointToSegmentDist(resampled[i], cornerPt, end);
    const d = d1 < d2 ? d1 : d2;
    lSumSq += d * d;
  }
  const scale = Math.max(1, chord * 0.5 + peakH);
  const cornerRms = Math.sqrt(lSumSq / resampled.length) / scale;

  // Search sagitta ratio around measured peak/middle bulge to find the lowest-RMS circular arc
  const estH = clamp(
    (peakH * 0.65 + Math.abs(sumMiddleH / Math.max(1, middleCount)) * 0.35),
    chord * 0.12,
    chord * 1.15,
  );
  let bestRatio = (sign * estH) / chord;
  let bestRms = Infinity;
  let bestMaxErr = Infinity;

  for (let k = -4; k <= 4; k++) {
    const candRatio = clamp(((sign * estH) / chord) * (1 + k * 0.08), -1.2, 1.2);
    if (Math.abs(candRatio) < 0.1) continue;
    const arcPts = sampleCircularArc(start, end, candRatio, 36);
    let sumSq = 0;
    let maxE = 0;
    for (let i = 0; i < resampled.length; i++) {
      let minD = Infinity;
      for (let j = 0; j < arcPts.length; j++) {
        const d = dist(resampled[i], arcPts[j]);
        if (d < minD) minD = d;
      }
      sumSq += minD * minD;
      if (minD > maxE) maxE = minD;
    }
    const rms = Math.sqrt(sumSq / resampled.length) / scale;
    if (rms < bestRms) {
      bestRms = rms;
      bestMaxErr = maxE / scale;
      bestRatio = candRatio;
    }
  }

  // Must fit a circular arc tightly AND fit better than a sharp 2-segment L-corner
  if (bestRms > 0.11 || bestMaxErr > 0.24) return null;
  if (cornerRms < bestRms * 0.85) return null;

  return {
    kind: 'arc',
    start,
    end,
    sagittaRatio: bestRatio,
    style,
  };
}

/**
 * Detects whether a stroke forms a closed (or nearly closed / slightly over-drawn) loop,
 * returning the trimmed loop slice if so, or null if the stroke is open.
 */
function extractClosedLoop(pxPts: readonly PixelPoint[]): PixelPoint[] | null {
  if (pxPts.length < 5) return null;
  const bbox = computeBoundingBox(pxPts);
  if (Math.max(bbox.w, bbox.h) < 30 || bbox.diag < 40) return null;

  const totalLen = polylineLength(pxPts);
  if (totalLen < Math.max(84, bbox.diag * 1.75)) return null;

  const start = pxPts[0];
  const end = pxPts[pxPts.length - 1];
  const endGap = dist(start, end);

  const cumLen = new Float64Array(pxPts.length);
  for (let i = 1; i < pxPts.length; i++) {
    cumLen[i] = cumLen[i - 1] + dist(pxPts[i - 1], pxPts[i]);
  }

  let bestIdx = pxPts.length - 1;
  let bestDist = endGap;
  for (let i = 2; i < pxPts.length; i++) {
    if (cumLen[i] < totalLen * 0.58) continue;
    const d = dist(start, pxPts[i]);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }

  const maxAllowedGap = Math.max(32, bbox.diag * 0.44);
  if (bestDist <= maxAllowedGap) {
    const loopLen = cumLen[bestIdx];
    if (loopLen >= Math.max(84, bbox.diag * 1.75)) {
      const trimmed = pxPts.slice(0, bestIdx + 1);
      const trimBox = computeBoundingBox(trimmed);
      if (Math.max(trimBox.w, trimBox.h) >= 30) {
        return trimmed;
      }
    }
  }

  return null;
}

interface FittedRectAndEllipseResult {
  center: PixelPoint;
  width: number;
  height: number;
  rotation: number;
  corners: PixelPoint[];
  rectRmsErr: number;
  ellipseRmsErr: number;
  ellipseMaxErr: number;
  fillRatio: number;
  /** Aspect-invariant normalized distance from the 4 OBB corners to the stroke (~0.414 for ellipse, ~0.08 for rect) */
  meanCornerNormDist: number;
  aspect: number;
}

function evaluateRectAndEllipseAtAngle(
  pts: readonly PixelPoint[],
  theta: number,
  area: number,
  rEq: number,
): FittedRectAndEllipseResult {
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const u = pts[i].x * cos + pts[i].y * sin;
    const v = -pts[i].x * sin + pts[i].y * cos;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }
  const w = Math.max(1, maxU - minU);
  const h = Math.max(1, maxV - minV);
  const rx = w * 0.5;
  const ry = h * 0.5;
  const cu = (minU + maxU) * 0.5;
  const cv = (minV + maxV) * 0.5;
  const center = {
    x: cu * cos - cv * sin,
    y: cu * sin + cv * cos,
  };
  const toWorld = (u: number, v: number): PixelPoint => ({
    x: u * cos - v * sin,
    y: u * sin + v * cos,
  });
  const corners = [
    toWorld(minU, minV),
    toWorld(maxU, minV),
    toWorld(maxU, maxV),
    toWorld(minU, maxV),
  ];

  const rectRmsErr = rmsDistToPolygonEdges(pts, corners) / Math.max(1, rEq);
  const fillRatio = area / Math.max(1, w * h);

  // Measure Sampson distance to the inscribed oriented ellipse + normalized corner distance
  let ellipSumSq = 0;
  let ellipMax = 0;
  const normCorners = [
    { x: -1, y: -1 },
    { x: 1, y: -1 },
    { x: 1, y: 1 },
    { x: -1, y: 1 },
  ];
  const bestCornerD = [Infinity, Infinity, Infinity, Infinity];
  const minR = Math.max(1, Math.min(rx, ry));

  for (let i = 0; i < pts.length; i++) {
    const du = pts[i].x * cos + pts[i].y * sin - cu;
    const dv = -pts[i].x * sin + pts[i].y * cos - cv;
    const nu = du / rx;
    const nv = dv / ry;
    const e = Math.hypot(nu, nv);
    const grad = Math.hypot(du / (rx * rx), dv / (ry * ry));
    const pxErr = grad > 1e-6 ? Math.abs(e - 1) / grad : minR;
    ellipSumSq += pxErr * pxErr;
    if (pxErr > ellipMax) ellipMax = pxErr;

    for (let c = 0; c < 4; c++) {
      const cd = Math.hypot(nu - normCorners[c].x, nv - normCorners[c].y);
      if (cd < bestCornerD[c]) bestCornerD[c] = cd;
    }
  }

  const ellipseRmsErr = Math.sqrt(ellipSumSq / pts.length) / Math.max(1, rEq);
  const ellipseMaxErr = ellipMax / minR;
  const meanCornerNormDist =
    (bestCornerD[0] + bestCornerD[1] + bestCornerD[2] + bestCornerD[3]) * 0.25;

  return {
    center,
    width: w,
    height: h,
    rotation: theta,
    corners,
    rectRmsErr,
    ellipseRmsErr,
    ellipseMaxErr,
    fillRatio,
    meanCornerNormDist,
    aspect: Math.min(w, h) / Math.max(w, h),
  };
}

function fitOrientedBoxAndEllipse(
  pts: readonly PixelPoint[],
  hull: readonly PixelPoint[],
  area: number,
  rEq: number,
): { rectFit: FittedRectAndEllipseResult; ellipseFit: FittedRectAndEllipseResult } {
  const angles: number[] = [0];
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    const theta = Math.atan2(b.y - a.y, b.x - a.x);
    const mod = ((theta % (Math.PI * 0.5)) + Math.PI * 0.5) % (Math.PI * 0.5);
    angles.push(mod);
  }

  // Also include the PCA principal axis angle for smooth ovals where hull edges are noisy
  let meanX = 0;
  let meanY = 0;
  for (let i = 0; i < pts.length; i++) {
    meanX += pts[i].x;
    meanY += pts[i].y;
  }
  meanX /= pts.length;
  meanY /= pts.length;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (let i = 0; i < pts.length; i++) {
    const dx = pts[i].x - meanX;
    const dy = pts[i].y - meanY;
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  }
  if (Math.abs(sxy) > 1e-6 || Math.abs(sxx - syy) > 1e-6) {
    const pcaTheta = 0.5 * Math.atan2(2 * sxy, sxx - syy);
    const mod = ((pcaTheta % (Math.PI * 0.5)) + Math.PI * 0.5) % (Math.PI * 0.5);
    angles.push(mod);
  }

  const upright = evaluateRectAndEllipseAtAngle(pts, 0, area, rEq);
  let bestRect = upright;
  let bestEllipse = upright;

  for (let i = 1; i < angles.length; i++) {
    const cand = evaluateRectAndEllipseAtAngle(pts, angles[i], area, rEq);
    if (
      cand.rectRmsErr < bestRect.rectRmsErr - 0.004 ||
      (Math.abs(cand.rectRmsErr - bestRect.rectRmsErr) <= 0.004 &&
        cand.width * cand.height < bestRect.width * bestRect.height)
    ) {
      bestRect = cand;
    }
    if (cand.ellipseRmsErr < bestEllipse.ellipseRmsErr) {
      bestEllipse = cand;
    }
  }

  // Gently snap near-upright rectangles/squares and ovals cleanly to axis-aligned 0deg
  const rectDistAxis = Math.min(bestRect.rotation, Math.PI * 0.5 - bestRect.rotation);
  if (rectDistAxis <= RECT_UPRIGHT_SNAP_RAD && upright.rectRmsErr <= bestRect.rectRmsErr + 0.03) {
    bestRect = upright;
  }
  const ellipDistAxis = Math.min(bestEllipse.rotation, Math.PI * 0.5 - bestEllipse.rotation);
  if (
    ellipDistAxis <= RECT_UPRIGHT_SNAP_RAD &&
    upright.ellipseRmsErr <= bestEllipse.ellipseRmsErr + 0.03
  ) {
    bestEllipse = upright;
  }

  return { rectFit: bestRect, ellipseFit: bestEllipse };
}

interface FittedTriangleResult {
  vertices: [PixelPoint, PixelPoint, PixelPoint];
  center: PixelPoint;
  rmsErr: number;
  areaRatio: number;
  minAngleDeg: number;
  maxAngleDeg: number;
}

function fitTriangleToLoop(
  pts: readonly PixelPoint[],
  hull: readonly PixelPoint[],
  area: number,
  rEq: number,
): FittedTriangleResult | null {
  const m = hull.length;
  if (m < 3) return null;

  const triArea = (a: PixelPoint, b: PixelPoint, c: PixelPoint) =>
    Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) * 0.5;

  let bestArea = -1;
  let bi = 0;
  let bj = 1;
  let bk = 2;
  for (let i = 0; i < m; i++) {
    let k = (i + 2) % m;
    for (let j = (i + 1) % m; j !== i; j = (j + 1) % m) {
      if (j === (i + m - 1) % m) break;
      if (k === j) k = (j + 1) % m;
      while (
        (k + 1) % m !== i &&
        triArea(hull[i], hull[j], hull[(k + 1) % m]) >= triArea(hull[i], hull[j], hull[k])
      ) {
        k = (k + 1) % m;
      }
      const a = triArea(hull[i], hull[j], hull[k]);
      if (a > bestArea) {
        bestArea = a;
        bi = i;
        bj = j;
        bk = k;
      }
    }
  }

  if (bestArea < 100) return null;

  let verts: [PixelPoint, PixelPoint, PixelPoint] = [
    { ...hull[bi] },
    { ...hull[bj] },
    { ...hull[bk] },
  ];

  const angleAt = (p: PixelPoint, a: PixelPoint, b: PixelPoint) => {
    const ux = a.x - p.x;
    const uy = a.y - p.y;
    const vx = b.x - p.x;
    const vy = b.y - p.y;
    const denom = Math.hypot(ux, uy) * Math.hypot(vx, vy);
    if (denom < 1e-6) return 0;
    const cos = clamp((ux * vx + uy * vy) / denom, -1, 1);
    return (Math.acos(cos) * 180) / Math.PI;
  };
  const a0 = angleAt(verts[0], verts[1], verts[2]);
  const a1 = angleAt(verts[1], verts[2], verts[0]);
  const a2 = angleAt(verts[2], verts[0], verts[1]);
  const minAngleDeg = Math.min(a0, a1, a2);
  const maxAngleDeg = Math.max(a0, a1, a2);

  const center = {
    x: (verts[0].x + verts[1].x + verts[2].x) / 3,
    y: (verts[0].y + verts[1].y + verts[2].y) / 3,
  };

  let levelDelta = 0;
  let bestAxisDiff = TRIANGLE_EDGE_LEVEL_SNAP_RAD + 1;
  for (let i = 0; i < 3; i++) {
    const p = verts[i];
    const q = verts[(i + 1) % 3];
    const edgeAngle = Math.atan2(q.y - p.y, q.x - p.x);
    const nearestCardinal = Math.round(edgeAngle / (Math.PI * 0.5)) * (Math.PI * 0.5);
    const diff = normalizeAngleRad(nearestCardinal - edgeAngle);
    if (Math.abs(diff) <= TRIANGLE_EDGE_LEVEL_SNAP_RAD && Math.abs(diff) < bestAxisDiff) {
      bestAxisDiff = Math.abs(diff);
      levelDelta = diff;
    }
  }
  if (levelDelta !== 0) {
    const cos = Math.cos(levelDelta);
    const sin = Math.sin(levelDelta);
    verts = verts.map((v) => {
      const dx = v.x - center.x;
      const dy = v.y - center.y;
      return {
        x: center.x + dx * cos - dy * sin,
        y: center.y + dx * sin + dy * cos,
      };
    }) as [PixelPoint, PixelPoint, PixelPoint];
  }

  const rmsErr = rmsDistToPolygonEdges(pts, verts) / Math.max(1, rEq);
  return {
    vertices: verts,
    center,
    rmsErr,
    areaRatio: area / Math.max(1, bestArea),
    minAngleDeg,
    maxAngleDeg,
  };
}

/**
 * Recognizes a hand-drawn stroke held still at the end as a clean QuickShape:
 * straight line, circular arc, circle, oval (ellipse), triangle, square, or rectangle.
 * Returns null if the stroke does not match any supported geometric shape.
 */
export function recognizeQuickShape(
  points: readonly QuickShapeInputPoint[],
  width: number,
  height: number,
): RecognizedQuickShape | null {
  if (points.length < 2 || width <= 0 || height <= 0) return null;

  const pxPts: PixelPoint[] = points.map((p) => ({ x: p.x * width, y: p.y * height }));
  const style = extractStrokeStyle(points);
  const lastPx = pxPts[pxPts.length - 1];

  // 1. Check closed-loop shapes first (Circle, Oval/Ellipse, Triangle, Square, Rectangle)
  const loop = extractClosedLoop(pxPts);
  if (loop) {
    const closedLoop =
      dist(loop[0], loop[loop.length - 1]) > 2 ? [...loop, { ...loop[0] }] : loop;
    const resampled = resamplePolyline(closedLoop, 72);
    const ringPts = resampled.slice(0, resampled.length - 1);
    const area = Math.abs(polygonSignedArea(ringPts));
    if (area >= 120) {
      const rEq = Math.sqrt(area / Math.PI);
      const hull = computeConvexHull(ringPts);

      const { rectFit, ellipseFit } = fitOrientedBoxAndEllipse(ringPts, hull, area, rEq);
      const triFit = fitTriangleToLoop(ringPts, hull, area, rEq);

      const triValid =
        triFit !== null &&
        triFit.rmsErr <= 0.165 &&
        triFit.minAngleDeg >= 18 &&
        triFit.maxAngleDeg <= 145 &&
        triFit.areaRatio >= 0.62 &&
        triFit.areaRatio <= 1.25 &&
        rectFit.fillRatio <= 0.72;

      const ellipseValid =
        ellipseFit.ellipseRmsErr <= 0.175 &&
        ellipseFit.ellipseMaxErr <= 0.42 &&
        ellipseFit.fillRatio >= 0.64 &&
        ellipseFit.fillRatio <= 0.9 &&
        ellipseFit.aspect >= 0.2;

      const rectValid =
        rectFit.rectRmsErr <= 0.17 &&
        rectFit.fillRatio >= 0.73 &&
        rectFit.meanCornerNormDist <= 0.29;

      if (
        triValid &&
        triFit &&
        (!ellipseValid || triFit.rmsErr <= ellipseFit.ellipseRmsErr * 0.92) &&
        (!rectValid || triFit.rmsErr <= rectFit.rectRmsErr * 0.92)
      ) {
        const dragRefDist = Math.max(12, dist(lastPx, triFit.center));
        const dragRefAngle = Math.atan2(lastPx.y - triFit.center.y, lastPx.x - triFit.center.x);
        return {
          kind: 'triangle',
          center: triFit.center,
          baseOffsets: triFit.vertices.map((v) => ({
            x: v.x - triFit.center.x,
            y: v.y - triFit.center.y,
          })),
          baseRotation: 0,
          dragRefDist,
          dragRefAngle,
          style,
        };
      }

      if (ellipseValid || rectValid) {
        let chooseEllipse = ellipseValid && !rectValid;
        if (ellipseValid && rectValid) {
          // Ellipses miss OBB corners by ~0.414 in normalized space and fill ~0.785;
          // Rectangles/squares hit OBB corners (~0.08) and fill ~0.94.
          const ellipseScore =
            ellipseFit.ellipseRmsErr +
            (rectFit.meanCornerNormDist < 0.23 ? 0.07 : 0) +
            (rectFit.fillRatio > 0.87 ? 0.05 : 0);
          const rectScore =
            rectFit.rectRmsErr +
            (ellipseFit.meanCornerNormDist > 0.28 ? 0.07 : 0) +
            (ellipseFit.fillRatio < 0.82 ? 0.05 : 0);
          chooseEllipse = ellipseScore <= rectScore;
        }

        if (chooseEllipse) {
          const rx = Math.max(8, ellipseFit.width * 0.5);
          const ry = Math.max(8, ellipseFit.height * 0.5);
          const isCircle = ellipseFit.aspect >= 0.86;
          if (isCircle) {
            const radius = (rx + ry) * 0.5;
            const startAngle = Math.atan2(
              lastPx.y - ellipseFit.center.y,
              lastPx.x - ellipseFit.center.x,
            );
            return {
              kind: 'circle',
              center: ellipseFit.center,
              radius: Math.max(10, radius),
              startAngle,
              dragRefDist: Math.max(8, dist(lastPx, ellipseFit.center)),
              style,
            };
          }

          const cos = Math.cos(ellipseFit.rotation);
          const sin = Math.sin(ellipseFit.rotation);
          const dx = lastPx.x - ellipseFit.center.x;
          const dy = lastPx.y - ellipseFit.center.y;
          const localU = dx * cos + dy * sin;
          const localV = -dx * sin + dy * cos;
          const startParamAngle = Math.atan2(localV / ry, localU / rx);
          return {
            kind: 'ellipse',
            center: ellipseFit.center,
            rx,
            ry,
            rotation: ellipseFit.rotation,
            startParamAngle,
            dragRefDist: Math.max(12, dist(lastPx, ellipseFit.center)),
            dragRefAngle: Math.atan2(dy, dx),
            style,
          };
        }

        const isSquare = rectFit.aspect >= 0.82;
        const halfW = isSquare ? (rectFit.width + rectFit.height) * 0.25 : rectFit.width * 0.5;
        const halfH = isSquare ? halfW : rectFit.height * 0.5;
        const cos = Math.cos(rectFit.rotation);
        const sin = Math.sin(rectFit.rotation);
        const localCorners: PixelPoint[] = [
          { x: -halfW, y: -halfH },
          { x: halfW, y: -halfH },
          { x: halfW, y: halfH },
          { x: -halfW, y: halfH },
        ];
        const baseOffsets = localCorners.map((c) => ({
          x: c.x * cos - c.y * sin,
          y: c.x * sin + c.y * cos,
        }));
        const dragRefDist = Math.max(12, dist(lastPx, rectFit.center));
        const dragRefAngle = Math.atan2(lastPx.y - rectFit.center.y, lastPx.x - rectFit.center.x);

        return {
          kind: isSquare ? 'square' : 'rectangle',
          center: rectFit.center,
          baseOffsets,
          baseRotation: rectFit.rotation,
          halfWidth: halfW,
          halfHeight: halfH,
          dragRefDist,
          dragRefAngle,
          style,
        };
      }
    }
  }

  // 2. Open stroke -> Straight Line check
  if (isStraightLineStroke(points, width, height)) {
    const start = pxPts[0];
    const snappedEnd = snapLineEndpointPixel(start, lastPx, false);
    return {
      kind: 'line',
      start,
      end: snappedEnd,
      style,
    };
  }

  // 3. Open curved stroke -> Circular Arc check
  const arc = fitArcToOpenStroke(pxPts, style);
  if (arc) return arc;

  return null;
}

function computeAdjustedRotationDelta(
  baseRotation: number,
  rawDelta: number,
  constrainPerfect: boolean,
): number {
  if (constrainPerfect) {
    const targetRot = baseRotation + rawDelta;
    const nearest15 = Math.round(targetRot / STEP15_RAD) * STEP15_RAD;
    return normalizeAngleRad(nearest15 - baseRotation);
  }
  if (Math.abs(rawDelta) <= SHAPE_BASE_ROTATION_SNAP_RAD) {
    return 0;
  }
  const targetRot = baseRotation + rawDelta;
  const nearest45 = Math.round(targetRot / (Math.PI * 0.25)) * (Math.PI * 0.25);
  const diff45 = normalizeAngleRad(nearest45 - targetRot);
  return Math.abs(diff45) <= SHAPE_STEP45_SNAP_RAD ? rawDelta + diff45 : rawDelta;
}

/**
 * Generates normalized stroke points for a recognized QuickShape, optionally adjusted live
 * by a held pointer position `(targetNormalized)` and Procreate-style `constrainPerfect`
 * (Shift on desktop or 1-finger hold/tap on iPad/touch).
 */
export function buildQuickShapeStrokePoints(
  shape: RecognizedQuickShape,
  width: number,
  height: number,
  targetNormalized?: { x: number; y: number },
  options?: QuickShapeAdjustOptions,
): StrokePointLike[] {
  const constrainPerfect = Boolean(options?.constrainPerfect);
  const invW = 1 / Math.max(1, width);
  const invH = 1 / Math.max(1, height);
  const { pressure, tilt, twist, azimuth } = shape.style;
  const makePt = (px: number, py: number, dtMs = 16): StrokePointLike => ({
    x: clamp(px * invW, -2, 3),
    y: clamp(py * invH, -2, 3),
    pressure,
    tilt,
    dtMs,
    twist,
    azimuth,
  });

  if (shape.kind === 'line') {
    const rawTarget = targetNormalized
      ? { x: targetNormalized.x * width, y: targetNormalized.y * height }
      : shape.end;
    const end = snapLineEndpointPixel(shape.start, rawTarget, constrainPerfect);
    return [makePt(shape.start.x, shape.start.y, 0), makePt(end.x, end.y, 16)];
  }

  if (shape.kind === 'arc') {
    const rawTarget = targetNormalized
      ? { x: targetNormalized.x * width, y: targetNormalized.y * height }
      : shape.end;
    const end = snapLineEndpointPixel(shape.start, rawTarget, constrainPerfect);
    const sign = shape.sagittaRatio >= 0 ? 1 : -1;
    const absSag = Math.abs(shape.sagittaRatio);
    // When constrained, snap arc bulge to a crisp semicircle (0.5) or quarter-circle (0.207)
    const sagittaRatio = constrainPerfect
      ? sign * (absSag >= 0.34 ? 0.5 : 0.2071)
      : shape.sagittaRatio;
    const arcPts = sampleCircularArc(shape.start, end, sagittaRatio, ARC_SEGMENTS);
    return arcPts.map((pt, i) => makePt(pt.x, pt.y, i === 0 ? 0 : 12));
  }

  if (shape.kind === 'circle') {
    let radius = shape.radius;
    let startAngle = shape.startAngle;
    if (targetNormalized) {
      const tx = targetNormalized.x * width;
      const ty = targetNormalized.y * height;
      const curDist = Math.hypot(tx - shape.center.x, ty - shape.center.y);
      radius = Math.max(8, shape.radius + (curDist - shape.dragRefDist));
      if (curDist >= 4) {
        startAngle = Math.atan2(ty - shape.center.y, tx - shape.center.x);
      }
    }
    const pts: StrokePointLike[] = [];
    for (let i = 0; i <= CIRCLE_SEGMENTS; i++) {
      const angle = startAngle + (i / CIRCLE_SEGMENTS) * Math.PI * 2;
      const px = shape.center.x + Math.cos(angle) * radius;
      const py = shape.center.y + Math.sin(angle) * radius;
      pts.push(makePt(px, py, i === 0 ? 0 : 12));
    }
    return pts;
  }

  if (shape.kind === 'ellipse') {
    let scale = 1;
    let deltaAngle = 0;
    if (targetNormalized) {
      const tx = targetNormalized.x * width;
      const ty = targetNormalized.y * height;
      const curDist = Math.hypot(tx - shape.center.x, ty - shape.center.y);
      scale = clamp(curDist / Math.max(12, shape.dragRefDist), 0.15, 8);
      if (curDist >= 6) {
        const curAngle = Math.atan2(ty - shape.center.y, tx - shape.center.x);
        const rawDelta = normalizeAngleRad(curAngle - shape.dragRefAngle);
        deltaAngle = computeAdjustedRotationDelta(shape.rotation, rawDelta, constrainPerfect);
      }
    }
    const rx = constrainPerfect ? (shape.rx + shape.ry) * 0.5 * scale : shape.rx * scale;
    const ry = constrainPerfect ? rx : shape.ry * scale;
    const rot = shape.rotation + deltaAngle;
    const cos = Math.cos(rot);
    const sin = Math.sin(rot);
    const pts: StrokePointLike[] = [];
    for (let i = 0; i <= CIRCLE_SEGMENTS; i++) {
      const a = shape.startParamAngle + (i / CIRCLE_SEGMENTS) * Math.PI * 2;
      const lx = Math.cos(a) * rx;
      const ly = Math.sin(a) * ry;
      const px = shape.center.x + lx * cos - ly * sin;
      const py = shape.center.y + lx * sin + ly * cos;
      pts.push(makePt(px, py, i === 0 ? 0 : 12));
    }
    return pts;
  }

  // Polygon (Square, Rectangle, Triangle)
  let scale = 1;
  let deltaAngle = 0;
  if (targetNormalized) {
    const tx = targetNormalized.x * width;
    const ty = targetNormalized.y * height;
    const curDist = Math.hypot(tx - shape.center.x, ty - shape.center.y);
    scale = clamp(curDist / Math.max(12, shape.dragRefDist), 0.15, 8);
    if (curDist >= 6) {
      const curAngle = Math.atan2(ty - shape.center.y, tx - shape.center.x);
      const rawDelta = normalizeAngleRad(curAngle - shape.dragRefAngle);
      deltaAngle = computeAdjustedRotationDelta(shape.baseRotation, rawDelta, constrainPerfect);
    }
  }

  let workingOffsets = shape.baseOffsets;
  if (constrainPerfect) {
    if (shape.kind === 'rectangle' && shape.halfWidth && shape.halfHeight) {
      const side = (shape.halfWidth + shape.halfHeight) * 0.5;
      const cosB = Math.cos(shape.baseRotation);
      const sinB = Math.sin(shape.baseRotation);
      workingOffsets = [
        { x: -side, y: -side },
        { x: side, y: -side },
        { x: side, y: side },
        { x: -side, y: side },
      ].map((c) => ({
        x: c.x * cosB - c.y * sinB,
        y: c.x * sinB + c.y * cosB,
      }));
    } else if (shape.kind === 'triangle' && shape.baseOffsets.length === 3) {
      // Constrain to an equilateral triangle oriented by the primary vertex
      const avgR =
        (Math.hypot(shape.baseOffsets[0].x, shape.baseOffsets[0].y) +
          Math.hypot(shape.baseOffsets[1].x, shape.baseOffsets[1].y) +
          Math.hypot(shape.baseOffsets[2].x, shape.baseOffsets[2].y)) /
        3;
      // Pick the vertex closest to pointing straight up (-pi/2) as the apex
      let apexAngle = -Math.PI / 2;
      let bestUpDiff = Infinity;
      for (const off of shape.baseOffsets) {
        const a = Math.atan2(off.y, off.x);
        const diff = Math.abs(normalizeAngleRad(a - -Math.PI / 2));
        if (diff < bestUpDiff) {
          bestUpDiff = diff;
          apexAngle = a;
        }
      }
      // Snap apex upright if close to vertical
      if (bestUpDiff <= RECT_UPRIGHT_SNAP_RAD) {
        apexAngle = -Math.PI / 2;
      }
      workingOffsets = [0, 1, 2].map((k) => {
        const a = apexAngle + (k * Math.PI * 2) / 3;
        return { x: Math.cos(a) * avgR, y: Math.sin(a) * avgR };
      });
    }
  }

  const cos = Math.cos(deltaAngle);
  const sin = Math.sin(deltaAngle);
  const pts: StrokePointLike[] = [];
  const count = workingOffsets.length;
  for (let i = 0; i <= count; i++) {
    const off = workingOffsets[i % count];
    const rx = (off.x * cos - off.y * sin) * scale;
    const ry = (off.x * sin + off.y * cos) * scale;
    pts.push(makePt(shape.center.x + rx, shape.center.y + ry, i === 0 ? 0 : 16));
  }
  return pts;
}

export type QuickShapeLabelKey =
  | 'quickShape.lineConstrained'
  | 'quickShape.line'
  | 'quickShape.arcConstrained'
  | 'quickShape.arc'
  | 'quickShape.circle'
  | 'quickShape.oval'
  | 'quickShape.square'
  | 'quickShape.rectangle'
  | 'quickShape.triangleConstrained'
  | 'quickShape.triangle';

export type QuickShapeHintKey =
  | 'quickShape.hintDrag'
  | 'quickShape.hintCircle'
  | 'quickShape.hintSquare'
  | 'quickShape.hintEquilateral'
  | 'quickShape.hintAngle'
  | 'quickShape.hintCircularArc';

export function getQuickShapeLabelKey(
  kind: QuickShapeKind,
  constrained = false,
): QuickShapeLabelKey {
  if (kind === 'line') return constrained ? 'quickShape.lineConstrained' : 'quickShape.line';
  if (kind === 'arc') return constrained ? 'quickShape.arcConstrained' : 'quickShape.arc';
  if (kind === 'circle') return 'quickShape.circle';
  if (kind === 'ellipse') return constrained ? 'quickShape.circle' : 'quickShape.oval';
  if (kind === 'square') return 'quickShape.square';
  if (kind === 'rectangle') return constrained ? 'quickShape.square' : 'quickShape.rectangle';
  return constrained ? 'quickShape.triangleConstrained' : 'quickShape.triangle';
}

export function getQuickShapeHintKey(
  kind: QuickShapeKind,
  constrained = false,
): QuickShapeHintKey {
  if (constrained) return 'quickShape.hintDrag';
  if (kind === 'ellipse') return 'quickShape.hintCircle';
  if (kind === 'rectangle') return 'quickShape.hintSquare';
  if (kind === 'triangle') return 'quickShape.hintEquilateral';
  if (kind === 'line') return 'quickShape.hintAngle';
  if (kind === 'arc') return 'quickShape.hintCircularArc';
  return 'quickShape.hintDrag';
}
