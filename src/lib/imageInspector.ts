import { fromBinary, toBinary, toJson, toJsonString } from '@bufbuild/protobuf';
import {
  DrawingOperationSchema,
  PackedStrokePointsSchema,
  SavedArtworkSchema,
  SheetLayerSchema,
  StrokeTool,
  type DrawingOperation,
  type SavedArtwork,
  type SheetLayer,
  type StrokePoint,
} from '../gen/coloring/v1/artwork_pb';
import {
  base64ToUint8Array,
  crc32,
  isPngBytes,
  PNG_ARTWORK_KEYWORD,
  PNG_SIGNATURE,
} from './pngArtwork';
import {
  decodeSheetLayerBytes as decodeCompiledSheetLayerBytes,
  isNonEmptySheetLayer,
  unpackContourLoop,
} from './sheetLayer';
import {
  decodeArtworkJson,
  decodeBackupBytes,
  gunzipBytes,
  inflateBytes,
} from './storage';
import { hydrateArtworkFromStorage, unpackStrokePoints } from './strokeCompression';

const ZTXT_B64_PREFIX = 'ztxtb64:';
const PBGZB64_PREFIX = 'pbgzb64:';
const PBB64_PREFIX = 'pbb64:';
const GZB64_PREFIX = 'gzb64:';
const JSONB64_PREFIX = 'jsonb64:';
const JSON_PREFIX = 'json:';
const PB2_MAGIC = new Uint8Array([0x70, 0x62, 0x32, 0x3a]); // "pb2:"

export type DetectedFileFormat =
  | 'PNG'
  | 'JPEG'
  | 'WebP'
  | 'GIF'
  | 'SVG'
  | 'PDF'
  | 'ZIP'
  | 'JSON'
  | 'Protobuf (SavedArtwork)'
  | 'Protobuf (SheetLayer)'
  | 'Unknown';

export interface PngIhdrInfo {
  width: number;
  height: number;
  bitDepth: number;
  colorType: number;
  colorTypeLabel: string;
  compressionMethod: number;
  filterMethod: number;
  interlaceMethod: number;
}

export interface PngChunkInfo {
  index: number;
  type: string;
  offset: number;
  dataLength: number;
  totalLength: number;
  crcHex: string;
  computedCrcHex: string;
  crcValid: boolean;
  keyword?: string;
  compressionMethod?: number;
  summary?: string;
  rawText?: string;
  isArtworkChunk?: boolean;
}

export interface NormalizedBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface ContourLoopInspectionDetail {
  index: number;
  vertexCount: number;
  coordScale: number;
  bounds?: NormalizedBounds;
  points: Array<{ x: number; y: number }>;
}

export interface OperationInspectionDetail {
  index: number;
  id: string;
  timestampMs: number;
  active: boolean;
  kind: 'stroke' | 'fill' | 'contour' | 'unknown';
  encodedByteSize: number;
  color: string;
  opacity: number;
  /** Optional parent operation index & loop index when a multi-loop ContourOperation is flattened */
  parentOpIndex?: number;
  loopIndex?: number;
  loopCount?: number;
  /** Non-empty when this operation or loop had corrupt/missing/out-of-range data */
  corruptError?: string;
  // Stroke-specific
  tool?: string;
  size?: number;
  seed?: number;
  layerMode?: 'under' | 'inside' | 'over';
  clipToRegion?: boolean;
  paintOverLines?: boolean;
  pointCount?: number;
  isPacked?: boolean;
  coordScale?: number;
  attrScale?: number;
  pathLength?: number;
  durationMs?: number;
  bounds?: NormalizedBounds;
  pressureMin?: number;
  pressureMax?: number;
  tiltMin?: number;
  tiltMax?: number;
  hasTwist?: boolean;
  hasAzimuth?: boolean;
  points?: StrokePoint[];
  // Fill-specific
  fillX?: number;
  fillY?: number;
  dynamicBoundary?: boolean;
  // Contour-specific
  totalVertexCount?: number;
  smoothCurves?: boolean;
  loops?: ContourLoopInspectionDetail[];
  loopPoints?: Array<{ x: number; y: number }>;
  // Raw/hydrated protobuf ops for per-operation JSON inspection
  rawOp: DrawingOperation;
  hydratedOp: DrawingOperation;
}

export interface BaseSheetInspectionSummary {
  width: number;
  height: number;
  operationCount: number;
  contourCount: number;
  strokeCount: number;
  fillCount: number;
  totalVertexCount: number;
  protobufByteSize: number;
  baseSheet: SheetLayer;
  operations: OperationInspectionDetail[];
}

export interface ArtworkInspectionSummary {
  id: string;
  sheetId: string;
  sheetTitle: string;
  cursor: number;
  createdAtMs: number;
  updatedAtMs: number;
  traceMode: boolean;
  operationCount: number;
  strokeCount: number;
  fillCount: number;
  packedStrokeCount: number;
  totalPointCount: number;
  brushBreakdown: Array<{ tool: string; count: number }>;
  paletteColors: string[];
  hasToolState: boolean;
  hasSaveMetadata: boolean;
  hasCustomSheetSvg: boolean;
  customSheetSvgLength: number;
  baseSheetSummary?: BaseSheetInspectionSummary;
}

export interface ExtractedArtworkData {
  sourceChunkType: 'zTXt' | 'tEXt' | 'standalone';
  encoding: string;
  isLegacyChunk: boolean;
  compressedChunkByteSize: number;
  uncompressedProtobufByteSize: number;
  rawProtobufBytes: Uint8Array;
  rawArtwork: SavedArtwork;
  hydratedArtwork: SavedArtwork;
  summary: ArtworkInspectionSummary;
  userOperations: OperationInspectionDetail[];
}

export interface ImageInspectionReport {
  fileName: string;
  mimeType: string;
  totalByteSize: number;
  detectedFormat: DetectedFileFormat;
  sha256Hex: string | null;
  hexPreview: string;
  ihdr?: PngIhdrInfo;
  pngChunks: PngChunkInfo[];
  truncatedChunk: boolean;
  trailingByteCount: number;
  byteBreakdown?: {
    totalByteSize: number;
    imageByteSize: number;
    metadataByteSize: number;
    artworkChunkByteSize: number;
  };
  extractedArtwork?: ExtractedArtworkData;
  /** Preserved raw decompressed protobuf bytes when chunk inflated cleanly but protobuf decoding failed */
  corruptProtobufBytes?: Uint8Array;
  standaloneSheetLayer?: BaseSheetInspectionSummary;
  rawTextContent?: string;
  warnings: string[];
}

function readAscii(bytes: Uint8Array, start: number, end: number): string {
  const chunkSize = 0x8000;
  if (end - start <= chunkSize) {
    return String.fromCharCode(...bytes.subarray(start, end));
  }
  const parts: string[] = [];
  for (let i = start; i < end; i += chunkSize) {
    parts.push(String.fromCharCode(...bytes.subarray(i, Math.min(i + chunkSize, end))));
  }
  return parts.join('');
}

function formatHex32(val: number): string {
  return `0x${(val >>> 0).toString(16).toUpperCase().padStart(8, '0')}`;
}

function buildHexPreview(bytes: Uint8Array, maxBytes = 256): string {
  const limit = Math.min(bytes.length, maxBytes);
  const lines: string[] = [];
  for (let offset = 0; offset < limit; offset += 16) {
    const slice = bytes.subarray(offset, Math.min(offset + 16, limit));
    const hex = Array.from(slice, (b) => b.toString(16).padStart(2, '0')).join(' ');
    const ascii = Array.from(slice, (b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : '.')).join('');
    lines.push(`${offset.toString(16).padStart(6, '0')}  ${hex.padEnd(47, ' ')}  ${ascii}`);
  }
  return lines.join('\n');
}

function hasPb2Magic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= PB2_MAGIC.length &&
    bytes[0] === PB2_MAGIC[0] &&
    bytes[1] === PB2_MAGIC[1] &&
    bytes[2] === PB2_MAGIC[2] &&
    bytes[3] === PB2_MAGIC[3]
  );
}

function pngColorTypeLabel(colorType: number): string {
  switch (colorType) {
    case 0:
      return 'Grayscale (0)';
    case 2:
      return 'RGB (2)';
    case 3:
      return 'Indexed-color (3)';
    case 4:
      return 'Grayscale + Alpha (4)';
    case 6:
      return 'RGBA (6)';
    default:
      return `Unknown (${colorType})`;
  }
}

function strokeToolName(tool: StrokeTool): string {
  const name = StrokeTool[tool];
  if (!name) return `TOOL_${tool}`;
  return name;
}

async function computeSha256Hex(bytes: Uint8Array): Promise<string | null> {
  try {
    if (typeof crypto === 'undefined' || !crypto.subtle) return null;
    const buf = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(buf).set(bytes);
    const digest = await crypto.subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    return null;
  }
}

function detectFileFormat(bytes: Uint8Array, fileName: string, mimeType: string): DetectedFileFormat {
  if (isPngBytes(bytes)) return 'PNG';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'JPEG';
  if (
    bytes.length >= 12 &&
    readAscii(bytes, 0, 4) === 'RIFF' &&
    readAscii(bytes, 8, 12) === 'WEBP'
  ) {
    return 'WebP';
  }
  if (bytes.length >= 6 && (readAscii(bytes, 0, 6) === 'GIF87a' || readAscii(bytes, 0, 6) === 'GIF89a')) {
    return 'GIF';
  }
  if (bytes.length >= 5 && readAscii(bytes, 0, 5) === '%PDF-') return 'PDF';
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 0x03 || bytes[2] === 0x05)) {
    return 'ZIP';
  }
  const headText = new TextDecoder('utf-8', { fatal: false })
    .decode(bytes.subarray(0, Math.min(bytes.length, 512)))
    .trimStart();
  if (headText.startsWith('<svg') || (headText.startsWith('<?xml') && headText.includes('<svg'))) {
    return 'SVG';
  }
  if (headText.startsWith('{') || headText.startsWith('[')) {
    return 'JSON';
  }
  if (mimeType === 'image/svg+xml' || fileName.toLowerCase().endsWith('.svg')) return 'SVG';
  return 'Unknown';
}

function computePointsBounds(
  pts: ReadonlyArray<{ x: number; y: number }>,
): NormalizedBounds | undefined {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let valid = 0;
  for (const p of pts) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    valid++;
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return valid > 0 ? { minX, minY, maxX, maxY } : undefined;
}

function computePathLength(pts: ReadonlyArray<{ x: number; y: number }>, closed = false): number {
  if (pts.length < 2) return 0;
  let len = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    if (Number.isFinite(a.x) && Number.isFinite(a.y) && Number.isFinite(b.x) && Number.isFinite(b.y)) {
      len += Math.hypot(b.x - a.x, b.y - a.y);
    }
  }
  if (closed && pts.length >= 3) {
    const first = pts[0];
    const last = pts[pts.length - 1];
    if (
      Number.isFinite(first.x) &&
      Number.isFinite(first.y) &&
      Number.isFinite(last.x) &&
      Number.isFinite(last.y)
    ) {
      len += Math.hypot(first.x - last.x, first.y - last.y);
    }
  }
  return len;
}

function safeEncodedOpSize(op: DrawingOperation): number {
  try {
    return toBinary(DrawingOperationSchema, op).byteLength;
  } catch {
    return 0;
  }
}

export function inspectDrawingOperations(
  rawOps: readonly DrawingOperation[],
  hydratedOps: readonly DrawingOperation[],
  activeCursor?: number,
  flattenContourLoops = false,
): OperationInspectionDetail[] {
  const details: OperationInspectionDetail[] = [];
  let rowIndex = 0;
  for (let i = 0; i < hydratedOps.length; i++) {
    const op = hydratedOps[i];
    const rawOp = rawOps[i] ?? op;
    const encodedByteSize = safeEncodedOpSize(rawOp);
    const active = activeCursor === undefined ? true : i < activeCursor;

    if (op.action.case === 'stroke') {
      const s = op.action.value;
      const rawStroke = rawOp.action.case === 'stroke' ? rawOp.action.value : undefined;
      const packed = rawStroke?.packedPoints;
      let pts = s.points;
      let corruptError: string | undefined;

      if (pts.length === 0 && packed) {
        try {
          pts = unpackStrokePoints(packed);
        } catch (err) {
          corruptError = `Failed to unpack stroke points: ${err instanceof Error ? err.message : String(err)}`;
        }
      }
      if (pts.length === 0 && !corruptError) {
        corruptError = 'Stroke has 0 points';
      }

      let pathLength = 0;
      let durationMs = 0;
      let pressureMin = Infinity;
      let pressureMax = -Infinity;
      let tiltMin = Infinity;
      let tiltMax = -Infinity;
      let hasTwist = false;
      let hasAzimuth = false;
      let nonFiniteCount = 0;

      for (let j = 0; j < pts.length; j++) {
        const pt = pts[j];
        if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) {
          nonFiniteCount++;
          continue;
        }
        if (j > 0 && Number.isFinite(pts[j - 1].x) && Number.isFinite(pts[j - 1].y)) {
          pathLength += Math.hypot(pt.x - pts[j - 1].x, pt.y - pts[j - 1].y);
        }
        if (Number.isFinite(pt.dtMs)) durationMs += pt.dtMs || 0;
        if (Number.isFinite(pt.pressure)) {
          if (pt.pressure < pressureMin) pressureMin = pt.pressure;
          if (pt.pressure > pressureMax) pressureMax = pt.pressure;
        }
        if (Number.isFinite(pt.tilt)) {
          if (pt.tilt < tiltMin) tiltMin = pt.tilt;
          if (pt.tilt > tiltMax) tiltMax = pt.tilt;
        }
        if (pt.twist !== 0 && Number.isFinite(pt.twist)) hasTwist = true;
        if (pt.azimuth !== 0 && Number.isFinite(pt.azimuth)) hasAzimuth = true;
      }

      if (nonFiniteCount > 0) {
        corruptError = `${corruptError ? `${corruptError}; ` : ''}${nonFiniteCount} point(s) contain NaN/Infinity`;
      }

      const layerMode: 'under' | 'inside' | 'over' = s.paintOverLines
        ? 'over'
        : s.clipToRegion
          ? 'inside'
          : 'under';

      details.push({
        index: rowIndex++,
        id: op.id,
        timestampMs: Number(op.timestampMs),
        active,
        kind: 'stroke',
        encodedByteSize,
        color: s.color || '#000000',
        opacity: Number.isFinite(s.opacity) ? s.opacity : 1,
        corruptError,
        tool: strokeToolName(s.tool),
        size: s.size,
        seed: s.seed,
        layerMode,
        clipToRegion: s.clipToRegion,
        paintOverLines: s.paintOverLines,
        pointCount: pts.length,
        isPacked: Boolean(packed),
        coordScale: packed?.coordScale,
        attrScale: packed?.attrScale,
        pathLength,
        durationMs,
        bounds: computePointsBounds(pts),
        pressureMin: Number.isFinite(pressureMin) ? pressureMin : undefined,
        pressureMax: Number.isFinite(pressureMax) ? pressureMax : undefined,
        tiltMin: Number.isFinite(tiltMin) ? tiltMin : undefined,
        tiltMax: Number.isFinite(tiltMax) ? tiltMax : undefined,
        hasTwist,
        hasAzimuth,
        points: pts,
        rawOp,
        hydratedOp: op,
      });
    } else if (op.action.case === 'fill') {
      const f = op.action.value;
      const coordsValid = Number.isFinite(f.x) && Number.isFinite(f.y);
      details.push({
        index: rowIndex++,
        id: op.id,
        timestampMs: Number(op.timestampMs),
        active,
        kind: 'fill',
        encodedByteSize,
        color: f.color || '#000000',
        opacity: Number.isFinite(f.opacity) ? f.opacity : 1,
        corruptError: coordsValid ? undefined : 'Fill seed coordinates contain NaN/Infinity',
        fillX: f.x,
        fillY: f.y,
        dynamicBoundary: f.dynamicBoundary,
        bounds: coordsValid ? { minX: f.x, minY: f.y, maxX: f.x, maxY: f.y } : undefined,
        rawOp,
        hydratedOp: op,
      });
    } else if (op.action.case === 'contour') {
      const c = op.action.value;
      const color = c.color || '#000000';
      const opacity = c.opacity > 0 && Number.isFinite(c.opacity) ? c.opacity : 1;

      if (flattenContourLoops && c.loops.length > 0) {
        for (let li = 0; li < c.loops.length; li++) {
          const loop = c.loops[li];
          let pts: Array<{ x: number; y: number }> = [];
          let corruptError: string | undefined;
          let loopByteSize = 0;
          try {
            loopByteSize = toBinary(PackedStrokePointsSchema, loop).byteLength;
          } catch {
            loopByteSize = 0;
          }
          try {
            pts = unpackContourLoop(loop, 1, 1);
            if (pts.length === 0) corruptError = 'Contour loop unpacked to 0 vertices';
          } catch (err) {
            corruptError = `Failed to unpack contour loop #${li}: ${err instanceof Error ? err.message : String(err)}`;
          }
          details.push({
            index: rowIndex++,
            id: c.loops.length > 1 ? `${op.id || `op-${i}`}#loop-${li}` : op.id || `op-${i}`,
            timestampMs: Number(op.timestampMs),
            active,
            kind: 'contour',
            encodedByteSize: loopByteSize,
            color,
            opacity,
            parentOpIndex: i,
            loopIndex: li,
            loopCount: c.loops.length,
            corruptError,
            pointCount: pts.length,
            totalVertexCount: pts.length,
            isPacked: true,
            coordScale: loop.coordScale,
            smoothCurves: c.smoothCurves,
            pathLength: computePathLength(pts, true),
            bounds: computePointsBounds(pts),
            loopPoints: pts,
            rawOp,
            hydratedOp: op,
          });
        }
      } else {
        const loops: ContourLoopInspectionDetail[] = [];
        let totalVertexCount = 0;
        let combinedBounds: NormalizedBounds | undefined;
        const loopErrors: string[] = [];
        for (let li = 0; li < c.loops.length; li++) {
          const loop = c.loops[li];
          let pts: Array<{ x: number; y: number }> = [];
          try {
            pts = unpackContourLoop(loop, 1, 1);
          } catch (err) {
            loopErrors.push(`loop #${li}: ${err instanceof Error ? err.message : String(err)}`);
          }
          totalVertexCount += pts.length;
          const b = computePointsBounds(pts);
          if (b) {
            combinedBounds = combinedBounds
              ? {
                  minX: Math.min(combinedBounds.minX, b.minX),
                  minY: Math.min(combinedBounds.minY, b.minY),
                  maxX: Math.max(combinedBounds.maxX, b.maxX),
                  maxY: Math.max(combinedBounds.maxY, b.maxY),
                }
              : b;
          }
          loops.push({
            index: li,
            vertexCount: pts.length,
            coordScale: loop.coordScale,
            bounds: b,
            points: pts,
          });
        }
        details.push({
          index: rowIndex++,
          id: op.id,
          timestampMs: Number(op.timestampMs),
          active,
          kind: 'contour',
          encodedByteSize,
          color,
          opacity,
          corruptError:
            c.loops.length === 0
              ? 'Contour has 0 loops'
              : loopErrors.length > 0
                ? loopErrors.join('; ')
                : undefined,
          loopCount: c.loops.length,
          totalVertexCount,
          pointCount: totalVertexCount,
          smoothCurves: c.smoothCurves,
          loops,
          bounds: combinedBounds,
          rawOp,
          hydratedOp: op,
        });
      }
    } else {
      details.push({
        index: rowIndex++,
        id: op.id,
        timestampMs: Number(op.timestampMs),
        active,
        kind: 'unknown',
        encodedByteSize,
        color: '',
        opacity: 1,
        corruptError: 'Unknown or empty DrawingOperation action oneof',
        rawOp,
        hydratedOp: op,
      });
    }
  }
  return details;
}

export function summarizeSheetLayer(layer: SheetLayer): BaseSheetInspectionSummary {
  let contourCount = 0;
  let strokeCount = 0;
  let fillCount = 0;
  let totalVertexCount = 0;
  // Flatten multi-loop contours into individual inspectable loop rows matching the User Strokes UX
  const operations = inspectDrawingOperations(layer.operations, layer.operations, undefined, true);
  for (const op of operations) {
    if (op.kind === 'contour') {
      contourCount++;
      totalVertexCount += op.totalVertexCount ?? 0;
    } else if (op.kind === 'stroke') {
      strokeCount++;
      totalVertexCount += op.pointCount ?? 0;
    } else if (op.kind === 'fill') {
      fillCount++;
    }
  }
  let protobufByteSize = 0;
  try {
    protobufByteSize = toBinary(SheetLayerSchema, layer).byteLength;
  } catch {
    protobufByteSize = 0;
  }
  return {
    width: layer.width,
    height: layer.height,
    operationCount: operations.length,
    contourCount,
    strokeCount,
    fillCount,
    totalVertexCount,
    protobufByteSize,
    baseSheet: layer,
    operations,
  };
}

function summarizeArtwork(rawArtwork: SavedArtwork, hydratedArtwork: SavedArtwork): ArtworkInspectionSummary {
  let strokeCount = 0;
  let fillCount = 0;
  let packedStrokeCount = 0;
  let totalPointCount = 0;
  const brushCounts = new Map<string, number>();

  for (let i = 0; i < hydratedArtwork.operations.length; i++) {
    const op = hydratedArtwork.operations[i];
    const rawOp = rawArtwork.operations[i];
    if (op.action.case === 'stroke') {
      strokeCount++;
      totalPointCount += op.action.value.points.length;
      const toolLabel = strokeToolName(op.action.value.tool);
      brushCounts.set(toolLabel, (brushCounts.get(toolLabel) ?? 0) + 1);
      if (rawOp?.action.case === 'stroke' && rawOp.action.value.packedPoints) {
        packedStrokeCount++;
      }
    } else if (op.action.case === 'fill') {
      fillCount++;
    }
  }

  const brushBreakdown = Array.from(brushCounts.entries())
    .map(([tool, count]) => ({ tool, count }))
    .sort((a, b) => b.count - a.count);

  const baseSheetSummary = isNonEmptySheetLayer(hydratedArtwork.baseSheet)
    ? summarizeSheetLayer(hydratedArtwork.baseSheet)
    : undefined;

  return {
    id: hydratedArtwork.id,
    sheetId: hydratedArtwork.sheetId,
    sheetTitle: hydratedArtwork.sheetTitle,
    cursor: hydratedArtwork.cursor,
    createdAtMs: Number(hydratedArtwork.createdAtMs),
    updatedAtMs: Number(hydratedArtwork.updatedAtMs),
    traceMode: hydratedArtwork.traceMode,
    operationCount: hydratedArtwork.operations.length,
    strokeCount,
    fillCount,
    packedStrokeCount,
    totalPointCount,
    brushBreakdown,
    paletteColors: [...hydratedArtwork.paletteColors],
    hasToolState: Boolean(hydratedArtwork.toolState),
    hasSaveMetadata: Boolean(hydratedArtwork.metadata),
    hasCustomSheetSvg: hydratedArtwork.customSheetSvg.length > 0,
    customSheetSvgLength: hydratedArtwork.customSheetSvg.length,
    baseSheetSummary,
  };
}

function buildExtractedArtwork(
  rawArtwork: SavedArtwork,
  rawProtobufBytes: Uint8Array,
  sourceChunkType: 'zTXt' | 'tEXt' | 'standalone',
  encoding: string,
  compressedChunkByteSize: number,
  isLegacyChunk: boolean,
  warnings?: string[],
): ExtractedArtworkData {
  let hydratedArtwork: SavedArtwork = rawArtwork;
  try {
    hydratedArtwork = hydrateArtworkFromStorage(rawArtwork);
  } catch (err) {
    warnings?.push(
      `Stroke hydration failed (showing raw unhydrated operations): ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (hydratedArtwork.cursor > hydratedArtwork.operations.length) {
    warnings?.push(
      `Undo cursor (${hydratedArtwork.cursor}) exceeds total operations (${hydratedArtwork.operations.length}).`,
    );
  }
  const userOperations = inspectDrawingOperations(
    rawArtwork.operations,
    hydratedArtwork.operations,
    hydratedArtwork.cursor,
    false,
  );
  const corruptOps = userOperations.filter((op) => op.corruptError);
  if (corruptOps.length > 0) {
    warnings?.push(
      `${corruptOps.length} user operation(s) have missing or corrupt fields (highlighted in User Strokes tab).`,
    );
  }
  const summary = summarizeArtwork(rawArtwork, hydratedArtwork);
  const corruptBaseOps = summary.baseSheetSummary?.operations.filter((op) => op.corruptError) ?? [];
  if (corruptBaseOps.length > 0) {
    warnings?.push(
      `${corruptBaseOps.length} template base loop(s)/operation(s) have missing or corrupt fields.`,
    );
  }
  return {
    sourceChunkType,
    encoding,
    isLegacyChunk,
    compressedChunkByteSize,
    uncompressedProtobufByteSize: rawProtobufBytes.byteLength,
    rawProtobufBytes,
    rawArtwork,
    hydratedArtwork,
    summary,
    userOperations,
  };
}

async function decodeArtworkFromTextPayload(
  text: string,
  sourceChunkType: 'zTXt' | 'tEXt',
  chunkTotalLength: number,
): Promise<ExtractedArtworkData | null> {
  if (text.startsWith(ZTXT_B64_PREFIX)) {
    const compressedBytes = base64ToUint8Array(text.slice(ZTXT_B64_PREFIX.length));
    const inflated = await inflateBytes(compressedBytes);
    if (hasPb2Magic(inflated)) {
      const pbBytes = inflated.subarray(PB2_MAGIC.length);
      const rawArtwork = fromBinary(SavedArtworkSchema, pbBytes);
      return buildExtractedArtwork(rawArtwork, pbBytes, sourceChunkType, 'ztxtb64-pb2', chunkTotalLength, true);
    }
    const innerText = new TextDecoder().decode(inflated);
    return decodeArtworkFromTextPayload(innerText, sourceChunkType, chunkTotalLength);
  }
  if (text.startsWith(PBGZB64_PREFIX)) {
    const gzBytes = base64ToUint8Array(text.slice(PBGZB64_PREFIX.length));
    const pbBytes = await gunzipBytes(gzBytes);
    const rawArtwork = fromBinary(SavedArtworkSchema, pbBytes);
    return buildExtractedArtwork(rawArtwork, pbBytes, sourceChunkType, 'pbgzb64', chunkTotalLength, true);
  }
  if (text.startsWith(PBB64_PREFIX)) {
    const pbBytes = base64ToUint8Array(text.slice(PBB64_PREFIX.length));
    const rawArtwork = fromBinary(SavedArtworkSchema, pbBytes);
    return buildExtractedArtwork(rawArtwork, pbBytes, sourceChunkType, 'pbb64', chunkTotalLength, true);
  }
  if (text.startsWith(GZB64_PREFIX)) {
    const gzBytes = base64ToUint8Array(text.slice(GZB64_PREFIX.length));
    const decoded = await decodeBackupBytes(gzBytes);
    const first = decoded[0];
    if (!first) return null;
    const pbBytes = toBinary(SavedArtworkSchema, first);
    return buildExtractedArtwork(first, pbBytes, sourceChunkType, 'gzb64-json', chunkTotalLength, true);
  }
  if (text.startsWith(JSONB64_PREFIX)) {
    const jsonBytes = base64ToUint8Array(text.slice(JSONB64_PREFIX.length));
    const decoded = decodeArtworkJson(new TextDecoder().decode(jsonBytes));
    const pbBytes = toBinary(SavedArtworkSchema, decoded);
    return buildExtractedArtwork(decoded, pbBytes, sourceChunkType, 'jsonb64', chunkTotalLength, true);
  }
  if (text.startsWith(JSON_PREFIX)) {
    const decoded = decodeArtworkJson(text.slice(JSON_PREFIX.length));
    const pbBytes = toBinary(SavedArtworkSchema, decoded);
    return buildExtractedArtwork(decoded, pbBytes, sourceChunkType, 'json', chunkTotalLength, true);
  }
  const decoded = decodeArtworkJson(text);
  const pbBytes = toBinary(SavedArtworkSchema, decoded);
  return buildExtractedArtwork(decoded, pbBytes, sourceChunkType, 'raw-json', chunkTotalLength, true);
}

/**
 * Inspects any uploaded file (PNG, compiled `.pb` base sheet, standalone protobuf artwork,
 * JSON, SVG, or generic image) and extracts all raw chunk, header, and protobuf metadata.
 */
export async function inspectImageBytes(
  bytes: Uint8Array,
  fileName = 'uploaded-file',
  mimeType = '',
): Promise<ImageInspectionReport> {
  const warnings: string[] = [];
  const sha256Hex = await computeSha256Hex(bytes);
  let detectedFormat = detectFileFormat(bytes, fileName, mimeType);
  const hexPreview = buildHexPreview(bytes);

  const report: ImageInspectionReport = {
    fileName,
    mimeType: mimeType || 'application/octet-stream',
    totalByteSize: bytes.byteLength,
    detectedFormat,
    sha256Hex,
    hexPreview,
    pngChunks: [],
    truncatedChunk: false,
    trailingByteCount: 0,
    warnings,
  };

  if (bytes.byteLength === 0) {
    warnings.push('File is empty (0 bytes).');
    return report;
  }

  if (detectedFormat === 'PNG') {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let offset = PNG_SIGNATURE.length;
    let index = 0;
    let metadataByteSize = 0;
    let artworkChunkByteSize = 0;
    let sawIend = false;

    while (offset + 12 <= bytes.length) {
      const dataLength = view.getUint32(offset, false);
      const totalLength = 12 + dataLength;
      const chunkEnd = offset + totalLength;
      if (chunkEnd > bytes.length) {
        report.truncatedChunk = true;
        warnings.push(
          `Truncated PNG chunk at offset ${offset} (declared ${dataLength} data bytes, only ${bytes.length - offset - 12} bytes remaining).`,
        );
        break;
      }

      const type = readAscii(bytes, offset + 4, offset + 8);
      const dataStart = offset + 8;
      const dataEnd = dataStart + dataLength;
      const storedCrc = view.getUint32(dataEnd, false);
      const computedCrc = crc32(bytes, offset + 4, dataEnd);
      const crcValid = storedCrc === computedCrc;
      if (!crcValid) {
        warnings.push(
          `Chunk #${index} (${type}) failed CRC32 check: stored ${formatHex32(storedCrc)} vs computed ${formatHex32(computedCrc)}.`,
        );
      }

      const chunkInfo: PngChunkInfo = {
        index,
        type,
        offset,
        dataLength,
        totalLength,
        crcHex: formatHex32(storedCrc),
        computedCrcHex: formatHex32(computedCrc),
        crcValid,
      };

      if (type === 'IHDR' && dataLength >= 13) {
        const width = view.getUint32(dataStart, false);
        const height = view.getUint32(dataStart + 4, false);
        const bitDepth = bytes[dataStart + 8];
        const colorType = bytes[dataStart + 9];
        const compressionMethod = bytes[dataStart + 10];
        const filterMethod = bytes[dataStart + 11];
        const interlaceMethod = bytes[dataStart + 12];
        report.ihdr = {
          width,
          height,
          bitDepth,
          colorType,
          colorTypeLabel: pngColorTypeLabel(colorType),
          compressionMethod,
          filterMethod,
          interlaceMethod,
        };
        chunkInfo.summary = `${width}×${height}, ${bitDepth}-bit ${pngColorTypeLabel(colorType)}`;
      } else if (type === 'pHYs' && dataLength >= 9) {
        const ppuX = view.getUint32(dataStart, false);
        const ppuY = view.getUint32(dataStart + 4, false);
        const unit = bytes[dataStart + 8];
        if (unit === 1) {
          const dpiX = Math.round(ppuX * 0.0254);
          const dpiY = Math.round(ppuY * 0.0254);
          chunkInfo.summary = `${ppuX}×${ppuY} px/m (~${dpiX}×${dpiY} DPI)`;
        } else {
          chunkInfo.summary = `${ppuX}×${ppuY} (aspect ratio only)`;
        }
      } else if (type === 'sRGB' && dataLength >= 1) {
        const intents = ['Perceptual', 'Relative colorimetric', 'Saturation', 'Absolute colorimetric'];
        chunkInfo.summary = `Rendering intent: ${intents[bytes[dataStart]] ?? bytes[dataStart]}`;
      } else if (type === 'gAMA' && dataLength >= 4) {
        const gamma = view.getUint32(dataStart, false) / 100000;
        chunkInfo.summary = `Gamma ${gamma.toFixed(5)}`;
      } else if (type === 'iCCP') {
        const nullIdx = bytes.indexOf(0, dataStart);
        if (nullIdx >= dataStart && nullIdx < dataEnd) {
          const profileName = readAscii(bytes, dataStart, nullIdx);
          chunkInfo.keyword = profileName;
          chunkInfo.summary = `ICC profile "${profileName}" (${dataEnd - nullIdx - 2} compressed bytes)`;
        }
      } else if (type === 'tEXt' || type === 'zTXt' || type === 'iTXt') {
        metadataByteSize += totalLength;
        const nullIdx = bytes.indexOf(0, dataStart);
        if (nullIdx >= dataStart && nullIdx < dataEnd) {
          const keyword = readAscii(bytes, dataStart, nullIdx);
          chunkInfo.keyword = keyword;

          if (type === 'tEXt') {
            const text = readAscii(bytes, nullIdx + 1, dataEnd);
            chunkInfo.rawText = text;
            chunkInfo.summary = `${keyword} (${text.length.toLocaleString()} chars)`;
            if (keyword === PNG_ARTWORK_KEYWORD) {
              chunkInfo.isArtworkChunk = true;
              artworkChunkByteSize += totalLength;
              try {
                const extracted = await decodeArtworkFromTextPayload(text, 'tEXt', totalLength);
                if (extracted) {
                  report.extractedArtwork = extracted;
                  chunkInfo.summary = `${keyword} · legacy tEXt (${extracted.encoding}, ${extracted.uncompressedProtobufByteSize.toLocaleString()} B raw pb)`;
                }
              } catch (err) {
                warnings.push(
                  `Found tEXt "${keyword}" chunk, but failed to decode artwork: ${err instanceof Error ? err.message : String(err)}`,
                );
              }
            }
          } else if (type === 'zTXt') {
            const methodIdx = nullIdx + 1;
            const method = methodIdx < dataEnd ? bytes[methodIdx] : -1;
            chunkInfo.compressionMethod = method;
            const compressed = methodIdx + 1 <= dataEnd ? bytes.subarray(methodIdx + 1, dataEnd) : new Uint8Array(0);
            if (method === 0) {
              try {
                const inflated = await inflateBytes(compressed);
                if (keyword === PNG_ARTWORK_KEYWORD) {
                  chunkInfo.isArtworkChunk = true;
                  artworkChunkByteSize += totalLength;
                  if (hasPb2Magic(inflated)) {
                    const pbBytes = inflated.subarray(PB2_MAGIC.length);
                    try {
                      const rawArtwork = fromBinary(SavedArtworkSchema, pbBytes);
                      report.extractedArtwork = buildExtractedArtwork(
                        rawArtwork,
                        pbBytes,
                        'zTXt',
                        'ztxt-pb2',
                        totalLength,
                        false,
                        warnings,
                      );
                      chunkInfo.summary = `${keyword} · ztxt-pb2 (${compressed.byteLength.toLocaleString()} B → ${pbBytes.byteLength.toLocaleString()} B protobuf)`;
                    } catch (pbErr) {
                      report.corruptProtobufBytes = pbBytes;
                      warnings.push(
                        `zTXt "${keyword}" inflated (${pbBytes.byteLength.toLocaleString()} B), but protobuf decode failed: ${pbErr instanceof Error ? pbErr.message : String(pbErr)}`,
                      );
                      chunkInfo.summary = `${keyword} · corrupt pb2 (${pbBytes.byteLength.toLocaleString()} B)`;
                    }
                  } else {
                    const innerText = new TextDecoder().decode(inflated);
                    chunkInfo.rawText = innerText;
                    const extracted = await decodeArtworkFromTextPayload(innerText, 'zTXt', totalLength);
                    if (extracted) {
                      report.extractedArtwork = extracted;
                      chunkInfo.summary = `${keyword} · zTXt (${extracted.encoding})`;
                    }
                  }
                } else {
                  const text = new TextDecoder('utf-8', { fatal: false }).decode(inflated);
                  chunkInfo.rawText = text;
                  chunkInfo.summary = `${keyword} (${compressed.byteLength.toLocaleString()} B → ${inflated.byteLength.toLocaleString()} B)`;
                }
              } catch (err) {
                warnings.push(
                  `Failed to inflate/decode zTXt "${keyword}" chunk: ${err instanceof Error ? err.message : String(err)}`,
                );
                chunkInfo.summary = `${keyword} (inflate failed)`;
              }
            } else {
              chunkInfo.summary = `${keyword} (unknown compression method ${method})`;
            }
          } else if (type === 'iTXt') {
            const compFlag = nullIdx + 1 < dataEnd ? bytes[nullIdx + 1] : 0;
            const compMethod = nullIdx + 2 < dataEnd ? bytes[nullIdx + 2] : 0;
            const langNull = bytes.indexOf(0, nullIdx + 3);
            const transNull = langNull >= 0 && langNull < dataEnd ? bytes.indexOf(0, langNull + 1) : -1;
            if (transNull >= 0 && transNull < dataEnd) {
              const payload = bytes.subarray(transNull + 1, dataEnd);
              try {
                const decodedBytes = compFlag === 1 && compMethod === 0 ? await inflateBytes(payload) : payload;
                const text = new TextDecoder('utf-8', { fatal: false }).decode(decodedBytes);
                chunkInfo.rawText = text;
                chunkInfo.summary = `${keyword} (${text.length.toLocaleString()} chars${compFlag === 1 ? ', compressed' : ''})`;
              } catch {
                chunkInfo.summary = `${keyword} (compressed iTXt decode failed)`;
              }
            }
          }
        }
      } else if (type === 'tIME' && dataLength >= 7) {
        const year = view.getUint16(dataStart, false);
        const month = bytes[dataStart + 2];
        const day = bytes[dataStart + 3];
        const hour = bytes[dataStart + 4];
        const min = bytes[dataStart + 5];
        const sec = bytes[dataStart + 6];
        chunkInfo.summary = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')} ${String(hour).padStart(2, '0')}:${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')} UTC`;
      }

      report.pngChunks.push(chunkInfo);
      index++;
      offset = chunkEnd;
      if (type === 'IEND') {
        sawIend = true;
        break;
      }
    }

    if (!report.ihdr) {
      warnings.push('PNG file is missing a valid IHDR header chunk.');
    }
    if (!sawIend && !report.truncatedChunk) {
      warnings.push('PNG file is missing an IEND terminator chunk.');
    }
    if (sawIend && offset < bytes.length) {
      report.trailingByteCount = bytes.length - offset;
      warnings.push(`Found ${report.trailingByteCount.toLocaleString()} trailing bytes after IEND.`);
    }

    report.byteBreakdown = {
      totalByteSize: bytes.byteLength,
      imageByteSize: Math.max(0, bytes.byteLength - metadataByteSize),
      metadataByteSize,
      artworkChunkByteSize,
    };

    return report;
  }

  // Non-PNG: try SVG/JSON text inspection, or standalone Protobuf (.pb) decoding
  if (detectedFormat === 'SVG' || detectedFormat === 'JSON') {
    const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    report.rawTextContent = text;
    if (detectedFormat === 'JSON') {
      try {
        const decoded = decodeArtworkJson(text);
        const pbBytes = toBinary(SavedArtworkSchema, decoded);
        report.extractedArtwork = buildExtractedArtwork(
          decoded,
          pbBytes,
          'standalone',
          'standalone-json',
          bytes.byteLength,
          false,
        );
      } catch {
        // Generic JSON, not a SavedArtwork
      }
    }
    return report;
  }

  // Try decoding standalone .pb as SavedArtwork or SheetLayer (including CMS1-framed .pb)
  if (detectedFormat === 'Unknown') {
    const hasCms1Magic =
      bytes.length >= 4 &&
      bytes[0] === 0x43 &&
      bytes[1] === 0x4d &&
      bytes[2] === 0x53 &&
      bytes[3] === 0x31; // "CMS1"

    if (hasCms1Magic) {
      try {
        const candidateLayer = await decodeCompiledSheetLayerBytes(bytes);
        if (isNonEmptySheetLayer(candidateLayer)) {
          report.detectedFormat = 'Protobuf (SheetLayer)';
          report.standaloneSheetLayer = summarizeSheetLayer(candidateLayer);
          return report;
        }
        warnings.push('File has CMS1 SheetLayer header, but decoded to an empty layer (0 operations).');
        return report;
      } catch (err) {
        report.detectedFormat = 'Protobuf (SheetLayer)';
        warnings.push(
          `Corrupt CMS1-framed SheetLayer .pb: ${err instanceof Error ? err.message : String(err)}`,
        );
        return report;
      }
    }

    try {
      const candidateArt = fromBinary(SavedArtworkSchema, bytes);
      if (candidateArt.id || candidateArt.sheetId || candidateArt.operations.length > 0) {
        report.detectedFormat = 'Protobuf (SavedArtwork)';
        report.extractedArtwork = buildExtractedArtwork(
          candidateArt,
          bytes,
          'standalone',
          'standalone-pb',
          bytes.byteLength,
          false,
          warnings,
        );
        return report;
      }
    } catch {
      // Not a SavedArtwork protobuf
    }

    try {
      const candidateLayer = await decodeCompiledSheetLayerBytes(bytes);
      if (isNonEmptySheetLayer(candidateLayer)) {
        report.detectedFormat = 'Protobuf (SheetLayer)';
        report.standaloneSheetLayer = summarizeSheetLayer(candidateLayer);
        return report;
      }
    } catch {
      // Not a SheetLayer protobuf
    }

    if (fileName.toLowerCase().endsWith('.pb')) {
      warnings.push('Could not decode .pb file as either SavedArtwork or SheetLayer protobuf.');
    }
  }

  return report;
}

export function serializeArtworkToJson(artwork: SavedArtwork, pretty = true): string {
  try {
    return toJsonString(SavedArtworkSchema, artwork, pretty ? { prettySpaces: 2 } : undefined);
  } catch (err) {
    return JSON.stringify(
      { error: `Failed to serialize SavedArtwork: ${err instanceof Error ? err.message : String(err)}` },
      null,
      2,
    );
  }
}

export function serializeSheetLayerToJson(layer: SheetLayer, pretty = true): string {
  try {
    return toJsonString(SheetLayerSchema, layer, pretty ? { prettySpaces: 2 } : undefined);
  } catch (err) {
    return JSON.stringify(
      { error: `Failed to serialize SheetLayer: ${err instanceof Error ? err.message : String(err)}` },
      null,
      2,
    );
  }
}

export function serializeOperationToJson(op: DrawingOperation, pretty = true): string {
  try {
    return toJsonString(DrawingOperationSchema, op, pretty ? { prettySpaces: 2 } : undefined);
  } catch (err) {
    return JSON.stringify(
      { error: `Failed to serialize DrawingOperation: ${err instanceof Error ? err.message : String(err)}` },
      null,
      2,
    );
  }
}

export async function decodeSheetLayerSummary(
  bytes: Uint8Array,
): Promise<BaseSheetInspectionSummary | null> {
  try {
    const layer = await decodeCompiledSheetLayerBytes(bytes);
    if (!isNonEmptySheetLayer(layer)) return null;
    return summarizeSheetLayer(layer);
  } catch {
    return null;
  }
}

export function buildFullInspectionReportJson(
  report: ImageInspectionReport,
  includeRawPackedPoints = false,
): string {
  const payload = {
    file: {
      name: report.fileName,
      mimeType: report.mimeType,
      totalByteSize: report.totalByteSize,
      detectedFormat: report.detectedFormat,
      sha256: report.sha256Hex,
    },
    ihdr: report.ihdr ?? null,
    byteBreakdown: report.byteBreakdown ?? null,
    warnings: report.warnings,
    pngChunks: report.pngChunks.map((c) => ({
      index: c.index,
      type: c.type,
      offset: c.offset,
      dataLength: c.dataLength,
      totalLength: c.totalLength,
      crcHex: c.crcHex,
      crcValid: c.crcValid,
      keyword: c.keyword,
      summary: c.summary,
      ...(c.rawText !== undefined && !c.isArtworkChunk ? { rawText: c.rawText } : {}),
    })),
    extractedArtwork: report.extractedArtwork
      ? {
          sourceChunkType: report.extractedArtwork.sourceChunkType,
          encoding: report.extractedArtwork.encoding,
          isLegacyChunk: report.extractedArtwork.isLegacyChunk,
          compressedChunkByteSize: report.extractedArtwork.compressedChunkByteSize,
          uncompressedProtobufByteSize: report.extractedArtwork.uncompressedProtobufByteSize,
          summary: {
            ...report.extractedArtwork.summary,
            baseSheetSummary: report.extractedArtwork.summary.baseSheetSummary
              ? {
                  width: report.extractedArtwork.summary.baseSheetSummary.width,
                  height: report.extractedArtwork.summary.baseSheetSummary.height,
                  operationCount: report.extractedArtwork.summary.baseSheetSummary.operationCount,
                  contourCount: report.extractedArtwork.summary.baseSheetSummary.contourCount,
                  strokeCount: report.extractedArtwork.summary.baseSheetSummary.strokeCount,
                  fillCount: report.extractedArtwork.summary.baseSheetSummary.fillCount,
                  protobufByteSize: report.extractedArtwork.summary.baseSheetSummary.protobufByteSize,
                }
              : null,
          },
          artwork: toJson(
            SavedArtworkSchema,
            includeRawPackedPoints
              ? report.extractedArtwork.rawArtwork
              : report.extractedArtwork.hydratedArtwork,
          ),
        }
      : null,
    standaloneSheetLayer: report.standaloneSheetLayer
      ? toJson(SheetLayerSchema, report.standaloneSheetLayer.baseSheet)
      : null,
  };
  return JSON.stringify(payload, null, 2);
}
