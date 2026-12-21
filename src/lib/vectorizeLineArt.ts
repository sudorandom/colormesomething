/**
 * Converts a binary or grayscale raster ink field into smooth, resolution-independent
 * SVG quadratic Bezier vector contours using:
 *   1. Selective 1px-stroke reinforcement (keeps hairlines unbroken without bloating thick ink)
 *   2. Separable 3x3 Gaussian scalar-field smoothing (melts 90-degree pixel stairsteps)
 *   3. Exact Marching Squares iso-contour extraction with saddle disambiguation
 *   4. Closed-loop fairing + symmetric Ramer-Douglas-Peucker simplification
 *   5. C1-continuous midpoint quadratic Bezier (`Q`) path emission with `fill-rule="evenodd"`
 */

export interface Point2D {
  x: number;
  y: number;
}

/**
 * Gently reinforces 1px-thin pixels in a binary mask (pixels where an opposite neighbor pair
 * is empty) so thin strokes survive Gaussian smoothing cleanly without thickening 2px+ strokes.
 */
export function reinforceThinBinaryStrokes(
  mask: Uint8Array,
  w: number,
  h: number,
): Uint8Array {
  const out = new Uint8Array(mask);
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const idx = row + x;
      if (!mask[idx]) continue;
      const l = mask[idx - 1];
      const r = mask[idx + 1];
      const u = mask[idx - w];
      const d = mask[idx + w];
      const ul = mask[idx - w - 1];
      const dr = mask[idx + w + 1];
      const ur = mask[idx - w + 1];
      const dl = mask[idx + w - 1];
      if ((!l && !r) || (!u && !d) || (!ul && !dr) || (!ur && !dl)) {
        out[idx - 1] = 1;
        out[idx + 1] = 1;
        out[idx - w] = 1;
        out[idx + w] = 1;
      }
    }
  }
  return out;
}

/**
 * Builds a 1px zero-padded float scalar field `(w + 2) x (h + 2)` and runs `blurPasses`
 * of separable `[1, 2, 1] / 4` Gaussian smoothing while keeping the 1px outer border at 0
 * so every iso-contour is guaranteed to form a closed loop.
 */
function buildSmoothedPaddedField(
  source: Float32Array,
  w: number,
  h: number,
  blurPasses: number,
): { field: Float32Array; pw: number; ph: number } {
  const pw = w + 2;
  const ph = h + 2;
  const total = pw * ph;
  let field = new Float32Array(total);
  const tmp = new Float32Array(total);
  let next = new Float32Array(total);

  for (let y = 0; y < h; y++) {
    const srcRow = y * w;
    const dstRow = (y + 1) * pw + 1;
    for (let x = 0; x < w; x++) {
      field[dstRow + x] = source[srcRow + x];
    }
  }

  for (let pass = 0; pass < blurPasses; pass++) {
    // Horizontal [1, 2, 1] / 4 across interior rows
    for (let y = 1; y < ph - 1; y++) {
      const row = y * pw;
      for (let x = 1; x < pw - 1; x++) {
        const idx = row + x;
        tmp[idx] = (field[idx - 1] + 2 * field[idx] + field[idx + 1]) * 0.25;
      }
    }
    // Vertical [1, 2, 1] / 4 across interior rows (border stays strictly 0)
    next.fill(0);
    for (let y = 1; y < ph - 1; y++) {
      const row = y * pw;
      const up = row - pw;
      const dn = row + pw;
      for (let x = 1; x < pw - 1; x++) {
        next[row + x] = (tmp[up + x] + 2 * tmp[row + x] + tmp[dn + x]) * 0.25;
      }
    }
    const swap = field;
    field = next;
    next = swap;
  }

  return { field, pw, ph };
}

function interpEdge(a: number, b: number, iso: number): number {
  const denom = b - a;
  if (Math.abs(denom) < 1e-6) return 0.5;
  const t = (iso - a) / denom;
  return t < 0.02 ? 0.02 : t > 0.98 ? 0.98 : t;
}

/**
 * Extracts closed sub-pixel iso-contour loops from a 1px zero-padded scalar field using
 * Marching Squares with consistent orientation (ink on the right of each directed segment)
 * and center-average saddle disambiguation.
 */
export function extractMarchingSquaresLoops(
  field: Float32Array,
  pw: number,
  ph: number,
  iso = 0.48,
): Point2D[][] {
  // Unique integer key per grid edge:
  // Horizontal edge (x, y) -> (y * pw + x) * 2
  // Vertical edge   (x, y) -> (y * pw + x) * 2 + 1
  const nextEdge = new Map<number, number>();
  const edgeX = new Map<number, number>();
  const edgeY = new Map<number, number>();

  const recordEdgePoint = (key: number, px: number, py: number) => {
    if (!edgeX.has(key)) {
      edgeX.set(key, px);
      edgeY.set(key, py);
    }
  };

  for (let y = 0; y < ph - 1; y++) {
    const row0 = y * pw;
    const row1 = row0 + pw;
    for (let x = 0; x < pw - 1; x++) {
      const v0 = field[row0 + x]; // TL
      const v1 = field[row0 + x + 1]; // TR
      const v2 = field[row1 + x + 1]; // BR
      const v3 = field[row1 + x]; // BL

      const code =
        (v0 >= iso ? 8 : 0) |
        (v1 >= iso ? 4 : 0) |
        (v2 >= iso ? 2 : 0) |
        (v3 >= iso ? 1 : 0);

      if (code === 0 || code === 15) continue;

      const topKey = (row0 + x) * 2;
      const rightKey = (row0 + x + 1) * 2 + 1;
      const bottomKey = (row1 + x) * 2;
      const leftKey = (row0 + x) * 2 + 1;

      const ensureEdge = (edgeIdx: number): number => {
        if (edgeIdx === 0) {
          recordEdgePoint(topKey, x + interpEdge(v0, v1, iso) - 0.5, y - 0.5);
          return topKey;
        }
        if (edgeIdx === 1) {
          recordEdgePoint(rightKey, x + 0.5, y + interpEdge(v1, v2, iso) - 0.5);
          return rightKey;
        }
        if (edgeIdx === 2) {
          recordEdgePoint(bottomKey, x + interpEdge(v3, v2, iso) - 0.5, y + 0.5);
          return bottomKey;
        }
        recordEdgePoint(leftKey, x - 0.5, y + interpEdge(v0, v3, iso) - 0.5);
        return leftKey;
      };

      const addSegment = (fromIdx: number, toIdx: number) => {
        const fromKey = ensureEdge(fromIdx);
        const toKey = ensureEdge(toIdx);
        nextEdge.set(fromKey, toKey);
      };

      switch (code) {
        case 1:
          addSegment(3, 2);
          break;
        case 2:
          addSegment(2, 1);
          break;
        case 3:
          addSegment(3, 1);
          break;
        case 4:
          addSegment(1, 0);
          break;
        case 5: {
          const center = (v0 + v1 + v2 + v3) * 0.25;
          if (center >= iso) {
            addSegment(3, 0);
            addSegment(1, 2);
          } else {
            addSegment(1, 0);
            addSegment(3, 2);
          }
          break;
        }
        case 6:
          addSegment(2, 0);
          break;
        case 7:
          addSegment(3, 0);
          break;
        case 8:
          addSegment(0, 3);
          break;
        case 9:
          addSegment(0, 2);
          break;
        case 10: {
          const center = (v0 + v1 + v2 + v3) * 0.25;
          if (center >= iso) {
            addSegment(0, 1);
            addSegment(2, 3);
          } else {
            addSegment(0, 3);
            addSegment(2, 1);
          }
          break;
        }
        case 11:
          addSegment(0, 1);
          break;
        case 12:
          addSegment(1, 3);
          break;
        case 13:
          addSegment(1, 2);
          break;
        case 14:
          addSegment(2, 3);
          break;
      }
    }
  }

  // Follow edge links to stitch closed loops
  const visited = new Set<number>();
  const loops: Point2D[][] = [];

  for (const startKey of nextEdge.keys()) {
    if (visited.has(startKey)) continue;
    const loop: Point2D[] = [];
    let cur: number | undefined = startKey;
    while (cur !== undefined && !visited.has(cur)) {
      visited.add(cur);
      const px = edgeX.get(cur);
      const py = edgeY.get(cur);
      if (px !== undefined && py !== undefined) {
        loop.push({ x: px, y: py });
      }
      cur = nextEdge.get(cur);
    }
    if (loop.length >= 3) {
      loops.push(loop);
    }
  }

  return loops;
}

export function polygonAreaAbs(pts: readonly Point2D[]): number {
  let sum = 0;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) * 0.5;
}

function smoothClosedLoop(pts: readonly Point2D[], passes = 2): Point2D[] {
  let cur = pts.slice();
  const n = cur.length;
  if (n < 4) return cur;
  for (let p = 0; p < passes; p++) {
    const next: Point2D[] = new Array(n);
    for (let i = 0; i < n; i++) {
      const prev = cur[(i - 1 + n) % n];
      const self = cur[i];
      const succ = cur[(i + 1) % n];
      next[i] = {
        x: prev.x * 0.22 + self.x * 0.56 + succ.x * 0.22,
        y: prev.y * 0.22 + self.y * 0.56 + succ.y * 0.22,
      };
    }
    cur = next;
  }
  return cur;
}

function pointToSegmentDistSq(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-8) {
    return (p.x - a.x) * (p.x - a.x) + (p.y - a.y) * (p.y - a.y);
  }
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const projX = a.x + t * dx;
  const projY = a.y + t * dy;
  return (p.x - projX) * (p.x - projX) + (p.y - projY) * (p.y - projY);
}

/**
 * Iterative Ramer-Douglas-Peucker simplification (non-recursive so huge contours never overflow stack).
 */
function simplifyOpenPolyline(pts: readonly Point2D[], epsilon: number): Point2D[] {
  const n = pts.length;
  if (n <= 2) return pts.slice();

  const epsSq = epsilon * epsilon;
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;

  const stack: number[] = [0, n - 1];
  while (stack.length > 0) {
    const end = stack.pop()!;
    const start = stack.pop()!;
    if (end <= start + 1) continue;

    let maxDistSq = -1;
    let maxIdx = start;
    const a = pts[start];
    const b = pts[end];

    for (let i = start + 1; i < end; i++) {
      const dSq = pointToSegmentDistSq(pts[i], a, b);
      if (dSq > maxDistSq) {
        maxDistSq = dSq;
        maxIdx = i;
      }
    }

    if (maxDistSq > epsSq) {
      keep[maxIdx] = 1;
      stack.push(start, maxIdx, maxIdx, end);
    }
  }

  const out: Point2D[] = [];
  for (let i = 0; i < n; i++) {
    if (keep[i]) out.push(pts[i]);
  }
  return out;
}

export function simplifyClosedLoop(pts: readonly Point2D[], epsilon: number): Point2D[] {
  const n = pts.length;
  if (n <= 4) return pts.slice();

  // Split symmetrically at two opposite extreme vertices so simplification has no seam bias
  const p0 = pts[0];
  let farIdx = Math.floor(n / 2);
  let maxDistSq = -1;
  for (let i = 1; i < n; i++) {
    const dx = pts[i].x - p0.x;
    const dy = pts[i].y - p0.y;
    const dSq = dx * dx + dy * dy;
    if (dSq > maxDistSq) {
      maxDistSq = dSq;
      farIdx = i;
    }
  }

  const halfA = pts.slice(0, farIdx + 1);
  const halfB = [...pts.slice(farIdx), pts[0]];

  const simpA = simplifyOpenPolyline(halfA, epsilon);
  const simpB = simplifyOpenPolyline(halfB, epsilon);

  // Concatenate without duplicating the shared split endpoints
  const merged = [...simpA.slice(0, -1), ...simpB.slice(0, -1)];
  return merged.length >= 3 ? merged : pts.slice();
}

function roundTenth(v: number): number {
  const r = Math.round(v * 10) / 10;
  return Object.is(r, -0) ? 0 : r;
}

function roundInt(v: number): number {
  const r = Math.round(v);
  return Object.is(r, -0) ? 0 : r;
}

function fmtCoord(v: number, integerMode = false): string {
  if (integerMode) return String(roundInt(v));
  const r = roundTenth(v);
  if (r === 0) return '0';
  if (Number.isInteger(r)) return String(r);
  const s = r.toFixed(1);
  if (s.startsWith('0.')) return s.slice(1);
  if (s.startsWith('-0.')) return '-' + s.slice(2);
  return s;
}

function joinCoord(next: string, prevHadDecimal = false): string {
  const first = next.charCodeAt(0);
  if (first === 45) return next; // '-'
  if (first === 46 && prevHadDecimal) return next; // '.' right after a decimal number
  return ` ${next}`;
}

const MAX_BEZIER_FILLET_PX = 2.5;
const INT_QUANTIZE_MIN_DIM = 300;
const FLAT_QUADRATIC_BULGE_INT_PX = 0.45;
const FLAT_QUADRATIC_BULGE_DEC_PX = 0.08;

/**
 * Emits a compact C1-smooth closed SVG subpath (`M ... q/l/h/v ... Z`) from a closed loop using
 * implicit relative commands and an exact quantized running cursor (zero cumulative drift).
 * Short edges (`<= 2 * MAX_BEZIER_FILLET_PX`) join seamlessly at their midpoints as pure C1
 * quadratic Beziers; longer straight edges keep crisp corners (`<= 2.5px` fillet) connected by
 * straight `l`/`h`/`v` segments so rectangular frames and geometric edges never bow into huge arches.
 * For full-size canvases (`max(maxW, maxH) >= 300`), coordinates quantize to integers and flat
 * fillets (`bulge < 0.45px`) collapse into straight lines for ~50%+ smaller raw and gzipped SVGs.
 */
export function loopToSmoothSvgPath(
  pts: readonly Point2D[],
  maxW: number,
  maxH: number,
  offsetX = 0,
  offsetY = 0,
): string {
  const n = pts.length;
  if (n < 3) return '';
  const integerMode = Math.max(maxW, maxH) >= INT_QUANTIZE_MIN_DIM;
  const roundCoord = integerMode ? roundInt : roundTenth;
  const flatBulgeThreshold = integerMode
    ? FLAT_QUADRATIC_BULGE_INT_PX
    : FLAT_QUADRATIC_BULGE_DEC_PX;
  const clampX = (x: number) => offsetX + (x < 0 ? 0 : x > maxW ? maxW : x);
  const clampY = (y: number) => offsetY + (y < 0 ? 0 : y > maxH ? maxH : y);

  const cornerInX = new Float64Array(n);
  const cornerInY = new Float64Array(n);
  const cornerOutX = new Float64Array(n);
  const cornerOutY = new Float64Array(n);
  const vertexX = new Float64Array(n);
  const vertexY = new Float64Array(n);

  for (let i = 0; i < n; i++) {
    const prev = pts[(i - 1 + n) % n];
    const curr = pts[i];
    const next = pts[(i + 1) % n];

    const px = clampX(prev.x);
    const py = clampY(prev.y);
    const x = clampX(curr.x);
    const y = clampY(curr.y);
    const nx = clampX(next.x);
    const ny = clampY(next.y);

    vertexX[i] = roundCoord(x);
    vertexY[i] = roundCoord(y);

    const lenIn = Math.hypot(px - x, py - y);
    const fIn = lenIn > 1e-6 ? Math.min(0.5, MAX_BEZIER_FILLET_PX / lenIn) : 0.5;
    cornerInX[i] = roundCoord(x + (px - x) * fIn);
    cornerInY[i] = roundCoord(y + (py - y) * fIn);

    const lenOut = Math.hypot(nx - x, ny - y);
    const fOut = lenOut > 1e-6 ? Math.min(0.5, MAX_BEZIER_FILLET_PX / lenOut) : 0.5;
    cornerOutX[i] = roundCoord(x + (nx - x) * fOut);
    cornerOutY[i] = roundCoord(y + (ny - y) * fOut);
  }

  let cx = cornerInX[0];
  let cy = cornerInY[0];
  const sMx = fmtCoord(cx, integerMode);
  const sMy = fmtCoord(cy, integerMode);
  const parts: string[] = [`M${sMx}${joinCoord(sMy, sMx.includes('.'))}`];
  let activeCmd: '' | 'q' | 'l' | 'h' | 'v' = '';
  let lastHadDecimal = sMy.includes('.');
  let emittedAny = false;

  const emitLine = (ldx: number, ldy: number) => {
    if (ldx === 0 && ldy === 0) return;
    emittedAny = true;
    if (ldy === 0) {
      const sDx = fmtCoord(ldx, integerMode);
      parts.push(activeCmd === 'h' ? joinCoord(sDx, lastHadDecimal) : `h${sDx}`);
      activeCmd = 'h';
      lastHadDecimal = sDx.includes('.');
      cx = roundCoord(cx + ldx);
    } else if (ldx === 0) {
      const sDy = fmtCoord(ldy, integerMode);
      parts.push(activeCmd === 'v' ? joinCoord(sDy, lastHadDecimal) : `v${sDy}`);
      activeCmd = 'v';
      lastHadDecimal = sDy.includes('.');
      cy = roundCoord(cy + ldy);
    } else {
      const sDx = fmtCoord(ldx, integerMode);
      const sDy = fmtCoord(ldy, integerMode);
      const head = activeCmd === 'l' ? joinCoord(sDx, lastHadDecimal) : `l${sDx}`;
      parts.push(`${head}${joinCoord(sDy, sDx.includes('.'))}`);
      activeCmd = 'l';
      lastHadDecimal = sDy.includes('.');
      cx = roundCoord(cx + ldx);
      cy = roundCoord(cy + ldy);
    }
  };

  for (let i = 0; i < n; i++) {
    const inX = cornerInX[i];
    const inY = cornerInY[i];
    if (inX !== cx || inY !== cy) {
      emitLine(roundCoord(inX - cx), roundCoord(inY - cy));
    }

    const qx = vertexX[i];
    const qy = vertexY[i];
    const outX = cornerOutX[i];
    const outY = cornerOutY[i];

    const dx1 = roundCoord(qx - cx);
    const dy1 = roundCoord(qy - cy);
    const dx = roundCoord(outX - cx);
    const dy = roundCoord(outY - cy);

    if (dx !== 0 || dy !== 0) {
      const chord = Math.hypot(dx, dy);
      const bulge = chord > 1e-6 ? (0.5 * Math.abs(dx1 * dy - dy1 * dx)) / chord : 0;
      if (bulge < flatBulgeThreshold) {
        emitLine(dx, dy);
      } else {
        emittedAny = true;
        const sDx1 = fmtCoord(dx1, integerMode);
        const sDy1 = fmtCoord(dy1, integerMode);
        const sDx = fmtCoord(dx, integerMode);
        const sDy = fmtCoord(dy, integerMode);
        const head = activeCmd === 'q' ? joinCoord(sDx1, lastHadDecimal) : `q${sDx1}`;
        parts.push(
          `${head}${joinCoord(sDy1, sDx1.includes('.'))}${joinCoord(sDx, sDy1.includes('.'))}${joinCoord(sDy, sDx.includes('.'))}`,
        );
        activeCmd = 'q';
        lastHadDecimal = sDy.includes('.');
        cx = roundCoord(cx + dx);
        cy = roundCoord(cy + dy);
      }
    }
  }
  if (!emittedAny) return '';
  parts.push('Z');
  return parts.join('');
}

export interface VectorizeOptions {
  /** Number of 3x3 Gaussian passes before Marching Squares (default 2) */
  blurPasses?: number;
  /** Iso-contour threshold in [0..1] (default 0.47) */
  isoLevel?: number;
  /** Ramer-Douglas-Peucker simplification tolerance in px (default 0.6) */
  simplifyEpsilon?: number;
  /** Closed-loop fairing passes before Bezier emission (default 2) */
  fairingPasses?: number;
  /** Minimum contour area in px^2 to keep (default 2.0) */
  minAreaPx?: number;
  /** Optional X translation added to emitted SVG coordinates (default 0) */
  offsetX?: number;
  /** Optional Y translation added to emitted SVG coordinates (default 0) */
  offsetY?: number;
}

/**
 * Vectorizes a normalized `[0..1]` scalar ink field into smoothed, simplified closed
 * contour loops suitable for `fill-rule="evenodd"` rendering or protobuf packing.
 */
export function extractSimplifiedContours(
  inkField: Float32Array,
  w: number,
  h: number,
  options?: VectorizeOptions,
): Point2D[][] {
  const blurPasses = options?.blurPasses ?? 2;
  const isoLevel = options?.isoLevel ?? 0.47;
  const simplifyEpsilon = options?.simplifyEpsilon ?? 0.6;
  const fairingPasses = options?.fairingPasses ?? 2;
  const minAreaPx = options?.minAreaPx ?? 2.0;

  const { field, pw, ph } = buildSmoothedPaddedField(inkField, w, h, blurPasses);
  const loops = extractMarchingSquaresLoops(field, pw, ph, isoLevel);

  const simplifiedLoops: Point2D[][] = [];
  for (const rawLoop of loops) {
    if (polygonAreaAbs(rawLoop) < minAreaPx) continue;
    const faired = smoothClosedLoop(rawLoop, fairingPasses);
    const simplified = simplifyClosedLoop(faired, simplifyEpsilon);
    if (simplified.length < 3) continue;
    simplifiedLoops.push(simplified);
  }

  return simplifiedLoops;
}

/**
 * Vectorizes a normalized `[0..1]` scalar ink field into a compound SVG path `d` string
 * using smooth C1 quadratic Bezier curves suitable for `fill-rule="evenodd"`.
 */
export function vectorizeInkFieldToPathD(
  inkField: Float32Array,
  w: number,
  h: number,
  options?: VectorizeOptions,
): string {
  const offsetX = options?.offsetX ?? 0;
  const offsetY = options?.offsetY ?? 0;
  const simplifiedLoops = extractSimplifiedContours(inkField, w, h, options);

  const subpaths: string[] = [];
  for (const simplified of simplifiedLoops) {
    const d = loopToSmoothSvgPath(simplified, w, h, offsetX, offsetY);
    if (d) subpaths.push(d);
  }

  return subpaths.join('');
}

/**
 * Vectorizes a normalized `[0..1]` scalar ink field into a crisp black-on-transparent
 * SVG document using smooth C1 quadratic Bezier curves and `fill-rule="evenodd"`.
 */
export function vectorizeInkFieldToSvg(
  inkField: Float32Array,
  w: number,
  h: number,
  options?: VectorizeOptions,
): string {
  const pathD = vectorizeInkFieldToPathD(inkField, w, h, options);
  if (!pathD) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"></svg>`;
  }

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
    `<path fill="#18181B" fill-rule="evenodd" d="${pathD}" />` +
    `</svg>`
  );
}

/**
 * Vectorizes a binary mask (0 = empty, 1 = filled) into a compound SVG path `d` string.
 */
export function vectorizeBinaryMaskToPathD(
  mask: Uint8Array,
  w: number,
  h: number,
  options?: VectorizeOptions,
): string {
  const floatField = new Float32Array(w * h);
  for (let i = 0; i < floatField.length; i++) {
    floatField[i] = mask[i] ? 1 : 0;
  }
  return vectorizeInkFieldToPathD(floatField, w, h, {
    blurPasses: options?.blurPasses ?? 1,
    isoLevel: options?.isoLevel ?? 0.45,
    simplifyEpsilon: options?.simplifyEpsilon ?? 0.65,
    fairingPasses: options?.fairingPasses ?? 1,
    minAreaPx: options?.minAreaPx ?? 1.5,
    offsetX: options?.offsetX ?? 0,
    offsetY: options?.offsetY ?? 0,
  });
}

/**
 * Vectorizes a binary line-art mask (0 = paper, 1 = ink) into smooth Bezier SVG curves,
 * selectively reinforcing 1px hairlines so thin strokes stay unbroken through smoothing.
 */
export function vectorizeBinaryMaskToSvg(
  mask: Uint8Array,
  w: number,
  h: number,
  options?: VectorizeOptions,
): string {
  const reinforced = reinforceThinBinaryStrokes(mask, w, h);
  const floatField = new Float32Array(w * h);
  for (let i = 0; i < floatField.length; i++) {
    floatField[i] = reinforced[i] ? 1 : 0;
  }
  return vectorizeInkFieldToSvg(floatField, w, h, {
    blurPasses: options?.blurPasses ?? 2,
    isoLevel: options?.isoLevel ?? 0.47,
    simplifyEpsilon: options?.simplifyEpsilon ?? 0.65,
    fairingPasses: options?.fairingPasses ?? 2,
    minAreaPx: options?.minAreaPx ?? 2.0,
  });
}

/**
 * Estimates local paper brightness across unevenly lit B&W drawings/photos using
 * small-radius morphological dilation (erases thin strokes) followed by a weighted
 * O(W*H) separable box blur (ignores thick solid black fills).
 */
function estimateLocalPaperLuminance(
  lum: Float32Array,
  w: number,
  h: number,
): Float32Array {
  const total = w * h;
  const maxR = Math.min(4, Math.floor(Math.min(w, h) / 4));
  const dilTmp = new Float32Array(total);
  const dilated = new Float32Array(total);

  if (maxR >= 1) {
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const x0 = x - maxR < 0 ? 0 : x - maxR;
        const x1 = x + maxR >= w ? w - 1 : x + maxR;
        let m = 0;
        for (let nx = x0; nx <= x1; nx++) {
          const v = lum[row + nx];
          if (v > m) m = v;
        }
        dilTmp[row + x] = m;
      }
    }
    for (let y = 0; y < h; y++) {
      const y0 = y - maxR < 0 ? 0 : y - maxR;
      const y1 = y + maxR >= h ? h - 1 : y + maxR;
      const row = y * w;
      for (let x = 0; x < w; x++) {
        let m = 0;
        for (let ny = y0; ny <= y1; ny++) {
          const v = dilTmp[ny * w + x];
          if (v > m) m = v;
        }
        dilated[row + x] = m;
      }
    }
  } else {
    dilated.set(lum);
  }

  const blurR = Math.max(12, Math.min(Math.floor(Math.max(w, h) / 2), Math.round(Math.max(w, h) / 24)));
  const hVal = new Float32Array(total);
  const hWt = new Float32Array(total);
  const prefVal = new Float32Array(Math.max(w, h) + 1);
  const prefWt = new Float32Array(Math.max(w, h) + 1);

  for (let y = 0; y < h; y++) {
    const row = y * w;
    prefVal[0] = 0;
    prefWt[0] = 0;
    for (let x = 0; x < w; x++) {
      const v = dilated[row + x];
      const wt = v >= 115 ? 1 : 0;
      prefVal[x + 1] = prefVal[x] + (wt ? v : 0);
      prefWt[x + 1] = prefWt[x] + wt;
    }
    for (let x = 0; x < w; x++) {
      const x0 = x - blurR < 0 ? 0 : x - blurR;
      const x1 = x + blurR >= w ? w - 1 : x + blurR;
      hVal[row + x] = prefVal[x1 + 1] - prefVal[x0];
      hWt[row + x] = prefWt[x1 + 1] - prefWt[x0];
    }
  }

  const localPaper = new Float32Array(total);
  for (let x = 0; x < w; x++) {
    prefVal[0] = 0;
    prefWt[0] = 0;
    for (let y = 0; y < h; y++) {
      const idx = y * w + x;
      prefVal[y + 1] = prefVal[y] + hVal[idx];
      prefWt[y + 1] = prefWt[y] + hWt[idx];
    }
    for (let y = 0; y < h; y++) {
      const y0 = y - blurR < 0 ? 0 : y - blurR;
      const y1 = y + blurR >= h ? h - 1 : y + blurR;
      const sumWt = prefWt[y1 + 1] - prefWt[y0];
      localPaper[y * w + x] = sumWt > 0 ? (prefVal[y1 + 1] - prefVal[y0]) / sumWt : 240;
    }
  }

  return localPaper;
}

/**
 * Computes a local paper-normalized continuous ink field (0..1) from an RGBA scan/sketch.
 * `detail` (-100..+100) shifts sensitivity: positive picks up lighter pencil marks,
 * negative rejects faint paper shadows and bleed-through.
 */
export function extractBwInkField(
  rawData: Uint8ClampedArray,
  w: number,
  h: number,
  detail: number = 0,
): Float32Array {
  const total = w * h;
  const lumArr = new Float32Array(total);
  for (let p = 0, i = 0; p < total; p++, i += 4) {
    const a = rawData[i + 3] / 255;
    const r = rawData[i] * a + 255 * (1 - a);
    const g = rawData[i + 1] * a + 255 * (1 - a);
    const b = rawData[i + 2] * a + 255 * (1 - a);
    lumArr[p] = 0.299 * r + 0.587 * g + 0.114 * b;
  }

  const localPaper = estimateLocalPaperLuminance(lumArr, w, h);
  const detailClamped = Math.max(-100, Math.min(100, detail));
  // Shift paper cutoff margin: detail +100 -> -14 (captures faint pencil), detail -100 -> +34 (strict dark ink only)
  const cutoffOffset = detailClamped >= 0 ? -detailClamped * 0.14 : -detailClamped * 0.34;
  const ink = new Float32Array(total);
  for (let p = 0; p < total; p++) {
    const paperWhite = Math.max(140, Math.min(255, localPaper[p]));
    const paperCutoff = Math.max(95, Math.min(246, Math.min(225, paperWhite - 22) - cutoffOffset));
    const inkBlack = Math.min(75, paperCutoff - 65);
    const range = Math.max(40, paperCutoff - inkBlack);
    const strength = (paperCutoff - lumArr[p]) / range;
    ink[p] = strength <= 0 ? 0 : strength >= 1 ? 1 : strength;
  }

  // Gently reinforce 1px hairlines in B&W scans without bloating normal anti-aliased strokes
  const boosted = new Float32Array(ink);
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const idx = row + x;
      const v = ink[idx];
      if (v < 0.48) continue;
      const l = ink[idx - 1] >= 0.35;
      const r = ink[idx + 1] >= 0.35;
      const u = ink[idx - w] >= 0.35;
      const d = ink[idx + w] >= 0.35;
      if ((!l && !r) || (!u && !d)) {
        const boost = v * 0.72;
        if (boosted[idx - 1] < boost) boosted[idx - 1] = boost;
        if (boosted[idx + 1] < boost) boosted[idx + 1] = boost;
        if (boosted[idx - w] < boost) boosted[idx - w] = boost;
        if (boosted[idx + w] < boost) boosted[idx + w] = boost;
      }
    }
  }

  return boosted;
}

/**
 * Vectorizes an anti-aliased black-and-white raster scan or photographed sketch (RGBA buffer)
 * into smooth Bezier SVG curves while normalizing uneven paper shadows and preserving 1px hairlines.
 */
export function vectorizeBwRgbaToSvg(
  rawData: Uint8ClampedArray,
  w: number,
  h: number,
  options?: VectorizeOptions,
): string {
  const boosted = extractBwInkField(rawData, w, h, 0);

  return vectorizeInkFieldToSvg(boosted, w, h, {
    blurPasses: options?.blurPasses ?? 1,
    isoLevel: options?.isoLevel ?? 0.45,
    simplifyEpsilon: options?.simplifyEpsilon ?? 0.55,
    fairingPasses: options?.fairingPasses ?? 2,
    minAreaPx: options?.minAreaPx ?? 2.0,
  });
}
