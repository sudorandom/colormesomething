import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import {
  ContourOperationSchema,
  DrawingOperationSchema,
  PackedStrokePointsSchema,
  SheetLayerSchema,
  type ContourOperation,
  type DrawingOperation,
  type PackedStrokePoints,
  type SheetLayer,
} from '../gen/coloring/v1/artwork_pb';
import { normalizeHex } from './color';
import { PACKED_COORD_SCALE, unpackStrokePoints } from './strokeCompression';
import { renderStrokeToScratch } from './strokeRenderer';
import type { RenderContext2D } from './artworkOpPrimitives';
import {
  extractSimplifiedContours,
  loopToSmoothSvgPath,
  type Point2D,
  type VectorizeOptions,
} from './vectorizeLineArt';

/** Magic header framing zlib-deflated binary `SheetLayer` `.pb` sheet files (`CMS1`). */
export const SHEET_LAYER_MAGIC = new Uint8Array([0x43, 0x4d, 0x53, 0x31]);

const MAX_BEZIER_FILLET_REF_PX = 2.5;
const REF_CANONICAL_DIM = 1200;

/**
 * Computes canonical pixel dimensions for a `SheetLayer`, capping the longest edge at `maxDim`
 * while preserving aspect ratio.
 */
export function computeCanonicalSheetDimensions(
  rawWidth: number,
  rawHeight: number,
  maxDim = REF_CANONICAL_DIM,
): { width: number; height: number } {
  const rawW = Math.max(1, rawWidth || maxDim);
  const rawH = Math.max(1, rawHeight || maxDim);
  if (rawW <= maxDim && rawH <= maxDim) {
    return { width: rawW, height: rawH };
  }
  const ratio = rawW / rawH;
  if (ratio >= 1) {
    return { width: maxDim, height: Math.round(maxDim / ratio) };
  }
  return { width: Math.round(maxDim * ratio), height: maxDim };
}

function hasSheetLayerMagic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= SHEET_LAYER_MAGIC.length &&
    bytes[0] === SHEET_LAYER_MAGIC[0] &&
    bytes[1] === SHEET_LAYER_MAGIC[1] &&
    bytes[2] === SHEET_LAYER_MAGIC[2] &&
    bytes[3] === SHEET_LAYER_MAGIC[3]
  );
}

async function deflateSheetBytes(raw: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream('deflate');
  const readPromise = new Response(cs.readable).arrayBuffer();
  const writer = cs.writable.getWriter();
  await writer.write(new Uint8Array(raw));
  await writer.close();
  const buf = await readPromise;
  return new Uint8Array(buf);
}

async function inflateSheetBytes(compressed: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream('deflate');
  const readPromise = new Response(ds.readable).arrayBuffer();
  // Prevent unhandled rejection on the readable side if writer.write/close throws on corrupt zlib input
  readPromise.catch(() => {});
  const writer = ds.writable.getWriter();
  try {
    await writer.write(new Uint8Array(compressed));
    await writer.close();
  } catch (err) {
    try {
      await writer.abort(err);
    } catch {
      // ignore
    }
    throw err;
  }
  const buf = await readPromise;
  return new Uint8Array(buf);
}

/**
 * Returns true when a sheet URL points to a precompiled protobuf `.pb` base sheet.
 */
export function isCompiledSheetUrl(url?: string): boolean {
  if (!url) return false;
  const clean = url.split('?')[0].split('#')[0].toLowerCase();
  return clean.endsWith('.pb');
}

/**
 * Encodes a `SheetLayer` into a compact `CMS1`-framed zlib-deflated binary protobuf buffer.
 */
export async function encodeSheetLayerBytes(layer: SheetLayer): Promise<Uint8Array> {
  const pbBytes = toBinary(SheetLayerSchema, layer);
  const compressed = await deflateSheetBytes(pbBytes);
  const out = new Uint8Array(SHEET_LAYER_MAGIC.length + compressed.length);
  out.set(SHEET_LAYER_MAGIC, 0);
  out.set(compressed, SHEET_LAYER_MAGIC.length);
  return out;
}

/**
 * Decodes a `SheetLayer` from either a `CMS1`-framed zlib-deflated buffer or raw protobuf bytes,
 * returning both the decoded message and the raw uncompressed protobuf bytes.
 */
export async function decodeSheetLayerWithRawPbBytes(
  bytes: Uint8Array,
): Promise<{ layer: SheetLayer; pbBytes: Uint8Array }> {
  const pbBytes = hasSheetLayerMagic(bytes)
    ? await inflateSheetBytes(bytes.subarray(SHEET_LAYER_MAGIC.length))
    : bytes;
  return {
    layer: fromBinary(SheetLayerSchema, pbBytes),
    pbBytes,
  };
}

/**
 * Decodes a `SheetLayer` from either a `CMS1`-framed zlib-deflated buffer or raw protobuf bytes.
 */
export async function decodeSheetLayerBytes(bytes: Uint8Array): Promise<SheetLayer> {
  const { layer } = await decodeSheetLayerWithRawPbBytes(bytes);
  return layer;
}

export const PB_BASE64_SRC_PREFIX = 'pb-b64:';

/**
 * Synchronously encodes a `SheetLayer` into base64 raw protobuf bytes (used for compact
 * custom template storage without embedded SVG XML).
 */
export function encodeSheetLayerToBase64(layer: SheetLayer): string {
  const bytes = toBinary(SheetLayerSchema, layer);
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join(''));
}

/**
 * Synchronously decodes a `SheetLayer` from base64 raw protobuf bytes.
 * Returns `null` if invalid or empty.
 */
export function decodeSheetLayerFromBase64(base64: string): SheetLayer | null {
  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    const layer = fromBinary(SheetLayerSchema, bytes);
    return isNonEmptySheetLayer(layer) ? layer : null;
  } catch {
    return null;
  }
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * Default fixed-point grid scale for contour loops (`3600` = 0.33px sub-pixel precision on
 * canonical 1200px sheets, aligning cleanly with 3x supersampled compilation).
 */
export const CONTOUR_COORD_SCALE = 3600;

/**
 * Packs a closed contour loop of pixel-space points into `PackedStrokePoints` using
 * 2nd-order delta encoding on the shared normalized grid.
 */
export function packContourLoop(
  points: readonly Point2D[],
  width: number,
  height: number,
  coordScale = CONTOUR_COORD_SCALE,
): PackedStrokePoints {
  const safeW = Math.max(1, width);
  const safeH = Math.max(1, height);
  const n = points.length;
  const ddx: number[] = new Array(n);
  const ddy: number[] = new Array(n);

  let prevQx = 0;
  let prevQy = 0;
  let prevDx = 0;
  let prevDy = 0;

  for (let i = 0; i < n; i++) {
    const qx = Math.round(clamp01(points[i].x / safeW) * coordScale);
    const qy = Math.round(clamp01(points[i].y / safeH) * coordScale);
    if (i === 0) {
      ddx[0] = qx;
      ddy[0] = qy;
      prevDx = 0;
      prevDy = 0;
    } else {
      const dx = qx - prevQx;
      const dy = qy - prevQy;
      ddx[i] = dx - prevDx;
      ddy[i] = dy - prevDy;
      prevDx = dx;
      prevDy = dy;
    }
    prevQx = qx;
    prevQy = qy;
  }

  return create(PackedStrokePointsSchema, {
    coordScale,
    attrScale: 0,
    count: n,
    ddx,
    ddy,
  });
}

/**
 * Unpacks a `PackedStrokePoints` loop into pixel-space points for a target `(width, height)`.
 */
export function unpackContourLoop(
  packed: PackedStrokePoints,
  width: number,
  height: number,
): Point2D[] {
  const ddx = packed.ddx;
  const ddy = packed.ddy;
  const count = Math.min(packed.count || ddx.length, ddx.length, ddy.length);
  if (count <= 0) return [];

  const coordScale = packed.coordScale > 0 ? packed.coordScale : PACKED_COORD_SCALE;
  const scaleX = width / coordScale;
  const scaleY = height / coordScale;

  const out: Point2D[] = new Array(count);
  let qx = 0;
  let qy = 0;
  let prevDx = 0;
  let prevDy = 0;

  for (let i = 0; i < count; i++) {
    if (i === 0) {
      qx = ddx[0];
      qy = ddy[0];
      prevDx = 0;
      prevDy = 0;
    } else {
      const dx = prevDx + ddx[i];
      const dy = prevDy + ddy[i];
      qx += dx;
      qy += dy;
      prevDx = dx;
      prevDy = dy;
    }
    out[i] = {
      x: qx * scaleX,
      y: qy * scaleY,
    };
  }

  return out;
}

/**
 * Packs closed pixel-space contour loops into a `DrawingOperation` (`contour` arm).
 */
export function createContourOperation(
  loops: readonly (readonly Point2D[])[],
  width: number,
  height: number,
  options?: {
    id?: string;
    color?: string;
    opacity?: number;
    smoothCurves?: boolean;
  },
): DrawingOperation {
  const packedLoops: PackedStrokePoints[] = [];
  for (const loop of loops) {
    if (loop.length < 3) continue;
    packedLoops.push(packContourLoop(loop, width, height));
  }

  return create(DrawingOperationSchema, {
    id: options?.id ?? 'sheet-contour-0',
    timestampMs: 0n,
    action: {
      case: 'contour',
      value: create(ContourOperationSchema, {
        loops: packedLoops,
        color: options?.color ?? '#000000',
        opacity: options?.opacity ?? 1,
        smoothCurves: options?.smoothCurves ?? true,
      }),
    },
  });
}

/**
 * Vectorizes a normalized `[0..1]` scalar ink field directly into a native protobuf `SheetLayer`
 * without ever generating an intermediate SVG string.
 */
export function vectorizeInkFieldToSheetLayer(
  inkField: Float32Array,
  width: number,
  height: number,
  options?: VectorizeOptions,
): SheetLayer {
  const loops = extractSimplifiedContours(inkField, width, height, options);
  const ops: DrawingOperation[] = [];
  if (loops.length > 0) {
    ops.push(
      createContourOperation(loops, width, height, {
        id: 'sheet-ink-0',
        color: '#000000',
        opacity: 1,
        smoothCurves: true,
      }),
    );
  }
  return create(SheetLayerSchema, {
    width: Math.max(1, Math.round(width)),
    height: Math.max(1, Math.round(height)),
    operations: ops,
  });
}

/**
 * Extracts a native protobuf `SheetLayer` from an already-rasterized transparent black line-art
 * overlay canvas (`PreparedLineArt.lineOverlayCanvas`).
 */
export function vectorizeCanvasToSheetLayer(
  lineOverlayCanvas: HTMLCanvasElement,
  options?: VectorizeOptions,
): SheetLayer {
  const width = lineOverlayCanvas.width;
  const height = lineOverlayCanvas.height;
  const ctx = lineOverlayCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx || width <= 0 || height <= 0) {
    return create(SheetLayerSchema, {
      width: Math.max(1, width),
      height: Math.max(1, height),
      operations: [],
    });
  }
  const rgba = ctx.getImageData(0, 0, width, height).data;
  const inkField = new Float32Array(width * height);
  for (let p = 0, i = 3; p < inkField.length; p++, i += 4) {
    inkField[p] = rgba[i] / 255;
  }
  return vectorizeInkFieldToSheetLayer(inkField, width, height, {
    blurPasses: options?.blurPasses ?? 0,
    isoLevel: options?.isoLevel ?? 0.5,
    simplifyEpsilon: options?.simplifyEpsilon ?? 0.55,
    fairingPasses: options?.fairingPasses ?? 1,
    minAreaPx: options?.minAreaPx ?? 1.0,
  });
}

/**
 * Traces a closed contour loop directly from a flat `Float64Array` (`x0, y0, x1, y1, ...`)
 * using the same C1 fillet quadratic Beziers as `loopToSmoothSvgPath`, avoiding thousands of
 * temporary `{x, y}` allocations while matching SVG export pixel-for-pixel.
 */
function traceFlatContourLoop(
  ctx: RenderContext2D,
  xy: Float64Array,
  n: number,
  smoothCurves: boolean,
  maxFilletPx: number,
): void {
  if (n < 3) return;

  if (!smoothCurves) {
    ctx.moveTo(xy[0], xy[1]);
    for (let i = 1; i < n; i++) {
      ctx.lineTo(xy[i * 2], xy[i * 2 + 1]);
    }
    ctx.closePath();
    return;
  }

  let firstInX = 0;
  let firstInY = 0;

  for (let i = 0; i < n; i++) {
    const prevIdx = (i === 0 ? n - 1 : i - 1) * 2;
    const currIdx = i * 2;
    const nextIdx = (i === n - 1 ? 0 : i + 1) * 2;

    const prevX = xy[prevIdx];
    const prevY = xy[prevIdx + 1];
    const currX = xy[currIdx];
    const currY = xy[currIdx + 1];
    const nextX = xy[nextIdx];
    const nextY = xy[nextIdx + 1];

    const dxIn = prevX - currX;
    const dyIn = prevY - currY;
    const lenIn = Math.hypot(dxIn, dyIn);
    const fIn = lenIn > 1e-6 ? Math.min(0.5, maxFilletPx / lenIn) : 0.5;
    const inX = currX + dxIn * fIn;
    const inY = currY + dyIn * fIn;

    const dxOut = nextX - currX;
    const dyOut = nextY - currY;
    const lenOut = Math.hypot(dxOut, dyOut);
    const fOut = lenOut > 1e-6 ? Math.min(0.5, maxFilletPx / lenOut) : 0.5;
    const outX = currX + dxOut * fOut;
    const outY = currY + dyOut * fOut;

    if (i === 0) {
      firstInX = inX;
      firstInY = inY;
      ctx.moveTo(firstInX, firstInY);
    } else {
      ctx.lineTo(inX, inY);
    }
    ctx.quadraticCurveTo(currX, currY, outX, outY);
  }

  ctx.lineTo(firstInX, firstInY);
  ctx.closePath();
}

function renderContourOperationToCanvas(
  contour: ContourOperation,
  ctx: RenderContext2D,
  width: number,
  height: number,
): void {
  if (!contour.loops || contour.loops.length === 0) return;
  const color = normalizeHex(contour.color || '#000000');
  const opacity = contour.opacity > 0 && Number.isFinite(contour.opacity)
    ? Math.max(0.01, Math.min(1, contour.opacity))
    : 1;
  const maxFilletPx = MAX_BEZIER_FILLET_REF_PX * (Math.max(width, height) / REF_CANONICAL_DIM);

  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = opacity;
  ctx.fillStyle = color;
  ctx.beginPath();

  let scratchXY = new Float64Array(512);

  for (const packedLoop of contour.loops) {
    const ddx = packedLoop.ddx;
    const ddy = packedLoop.ddy;
    const count = Math.min(packedLoop.count || ddx.length, ddx.length, ddy.length);
    if (count < 3) continue;

    if (scratchXY.length < count * 2) {
      let nextCap = scratchXY.length;
      while (nextCap < count * 2) nextCap *= 2;
      scratchXY = new Float64Array(nextCap);
    }

    const coordScale = packedLoop.coordScale > 0 ? packedLoop.coordScale : PACKED_COORD_SCALE;
    const scaleX = width / coordScale;
    const scaleY = height / coordScale;

    let qx = ddx[0];
    let qy = ddy[0];
    let prevDx = 0;
    let prevDy = 0;
    scratchXY[0] = qx * scaleX;
    scratchXY[1] = qy * scaleY;

    for (let i = 1; i < count; i++) {
      const dx = prevDx + ddx[i];
      const dy = prevDy + ddy[i];
      qx += dx;
      qy += dy;
      prevDx = dx;
      prevDy = dy;
      scratchXY[i * 2] = qx * scaleX;
      scratchXY[i * 2 + 1] = qy * scaleY;
    }

    traceFlatContourLoop(ctx, scratchXY, count, contour.smoothCurves, maxFilletPx);
  }

  ctx.fill('evenodd');
  ctx.restore();
}

/**
 * Deterministically renders all operations in a `SheetLayer` onto a Canvas2D or OffscreenCanvas2D context.
 */
export function renderSheetLayerToCanvas(
  sheetLayer: SheetLayer,
  ctx: RenderContext2D,
  width: number,
  height: number,
): void {
  for (const op of sheetLayer.operations) {
    if (op.action.case === 'contour') {
      renderContourOperationToCanvas(op.action.value, ctx, width, height);
    } else if (op.action.case === 'stroke') {
      const stroke = op.action.value;
      const points =
        stroke.points.length > 0
          ? stroke.points
          : stroke.packedPoints
            ? unpackStrokePoints(stroke.packedPoints)
            : [];
      if (points.length > 0) {
        renderStrokeToScratch(ctx, { ...stroke, points }, width, height);
      }
    }
  }
}

/**
 * Converts a `ContourOperation` into a crisp SVG `<path fill-rule="evenodd" ... />` element.
 */
export function buildContourSvgElement(
  contour: ContourOperation,
  width: number,
  height: number,
): string | null {
  if (!contour.loops || contour.loops.length === 0) return null;
  const subpaths: string[] = [];

  for (const packedLoop of contour.loops) {
    const pts = unpackContourLoop(packedLoop, width, height);
    if (pts.length < 3) continue;
    if (contour.smoothCurves) {
      const d = loopToSmoothSvgPath(pts, width, height, 0, 0);
      if (d) subpaths.push(d);
    } else {
      const segs = pts.map(
        (p, idx) =>
          `${idx === 0 ? 'M' : 'L'}${Math.round(p.x * 10) / 10} ${Math.round(p.y * 10) / 10}`,
      );
      segs.push('Z');
      subpaths.push(segs.join(''));
    }
  }

  if (subpaths.length === 0) return null;
  const color = normalizeHex(contour.color || '#000000');
  const opacity =
    contour.opacity > 0 && Number.isFinite(contour.opacity)
      ? Math.max(0.01, Math.min(1, contour.opacity))
      : 1;
  const opacityAttr = opacity < 0.995 ? ` fill-opacity="${Math.round(opacity * 100) / 100}"` : '';
  return `<path fill="${color}"${opacityAttr} fill-rule="evenodd" d="${subpaths.join('')}" />`;
}

/**
 * Renders a native protobuf `SheetLayer` back into a clean, scalable SVG document
 * (used when the user downloads a template sheet or exports an artwork as SVG).
 */
export function renderSheetLayerToSvg(
  sheetLayer: SheetLayer,
  options?: {
    includeWhiteBackground?: boolean;
    buildStrokeSvg?: (stroke: NonNullable<Extract<DrawingOperation['action'], { case: 'stroke' }>['value']>, w: number, h: number) => string | null;
  },
): string {
  const width = Math.max(1, sheetLayer.width || REF_CANONICAL_DIM);
  const height = Math.max(1, sheetLayer.height || REF_CANONICAL_DIM);
  const elements: string[] = [];

  for (const op of sheetLayer.operations) {
    if (op.action.case === 'contour') {
      const el = buildContourSvgElement(op.action.value, width, height);
      if (el) elements.push(el);
    } else if (op.action.case === 'stroke' && options?.buildStrokeSvg) {
      const el = options.buildStrokeSvg(op.action.value, width, height);
      if (el) elements.push(el);
    }
  }

  const bg = options?.includeWhiteBackground
    ? `<rect width="${width}" height="${height}" fill="#FFFFFF" />`
    : '';

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    bg +
    elements.join('') +
    `</svg>`
  );
}

/**
 * Computes a deterministic fingerprint for a `SheetLayer` (used for cache keys and deduplication).
 */
export function computeSheetLayerFingerprint(layer: SheetLayer): string {
  const bytes = toBinary(SheetLayerSchema, layer);
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `pb:${layer.width}x${layer.height}:${bytes.length}:${hash.toString(16).padStart(8, '0')}`;
}

/**
 * Returns true if a `SheetLayer` has valid dimensions and at least one operation.
 */
export function isNonEmptySheetLayer(layer: SheetLayer | undefined): layer is SheetLayer {
  return Boolean(layer && layer.width > 0 && layer.height > 0 && layer.operations.length > 0);
}
