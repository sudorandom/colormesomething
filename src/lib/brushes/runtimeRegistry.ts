import { StrokeTool } from '../../gen/coloring/v1/artwork_pb';
import type { DirtyRect, RenderCanvas2D } from '../artworkOpPrimitives';
import { clamp, hexToRgb, normalizeHex } from '../color';
import { clampOpOpacity, type FloodFillResult } from '../floodFill';
import type { Render2DContext, StrokePointLike } from '../strokePrimitives';
import { renderAirbrushSegment } from './renderers/airbrush';
import { renderBrushPenSegment } from './renderers/brushPen';
import { renderCharcoalSegment } from './renderers/charcoal';
import {
  disposeGlitterState,
  finalizeGlitterStroke,
  flushLiveGlitterFrame,
  renderGlitterSegment,
} from './renderers/glitter';
import { renderMonolineSegment } from './renderers/monoline';
import {
  finalizeNeonStroke,
  flushLiveNeonFrame,
  renderNeonSegment,
} from './renderers/neon';
import { renderOilPastelSegment } from './renderers/oilPastel';
import { finalizeRainbowStroke, renderRainbowSegment } from './renderers/rainbow';
import {
  clampCoord,
  createBaseStrokeState,
  disposeBaseStrokeState,
} from './renderers/shared';
import {
  disposeSmudgeState,
  finalizeSmudgeStroke,
  renderSmudgeSegment,
} from './renderers/smudge';
import {
  disposeSplatterState,
  finalizeSplatterStroke,
  flushLiveSplatterFrame,
  renderSplatterSegment,
} from './renderers/splatter';
import {
  finalizeWatercolorStroke,
  flushLiveWatercolorFrame,
  renderWatercolorSegment,
} from './renderers/watercolor';
import type { BrushCategory, BrushRenderContext, BrushRuntimeSpec, BrushStrokeState } from './types';

export type ConcreteStrokeTool = Exclude<StrokeTool, StrokeTool.UNSPECIFIED>;

const MARKER_MULTIPLY_MAX_OPACITY = 0.95;
const MARKER_MULTIPLY_NEAR_WHITE_MIN_RGB = 228;

function markerCompositeOp(opacity: number, color?: string): GlobalCompositeOperation {
  if (clampOpOpacity(opacity) < MARKER_MULTIPLY_MAX_OPACITY) {
    if (color) {
      const { r, g, b } = hexToRgb(color);
      if (Math.min(r, g, b) >= MARKER_MULTIPLY_NEAR_WHITE_MIN_RGB) {
        return 'source-over';
      }
    }
    return 'multiply';
  }
  return 'source-over';
}

function sourceOverOp(): GlobalCompositeOperation {
  return 'source-over';
}

function destinationOutOp(): GlobalCompositeOperation {
  return 'destination-out';
}

function sanitizeSize(size: number): number {
  return Number.isFinite(size) ? Math.max(0.001, Math.min(0.5, size)) : 0.02;
}

/**
 * Exhaustive 1-to-1 registry mapping every concrete `StrokeTool` enum value to its immutable
 * runtime specification. When a brush is visually reworked in a future release, add a new enum
 * value (e.g. `STROKE_TOOL_WATERCOLOR_V2`), freeze the old entry here, and point `replacedBy`
 * from the old tool to the new one.
 */
export const BRUSH_RUNTIME_SPECS: Record<ConcreteStrokeTool, BrushRuntimeSpec> = {
  // ---- Existing frozen 5 tools ----
  [StrokeTool.PENCIL]: {
    tool: StrokeTool.PENCIL,
    pipeline: 'scratch',
    category: 'sketch',
    usesColor: true,
    usesTilt: true,
    usesTiming: false,
    usesTwist: false,
    usesAzimuth: true,
    preserveRawCadence: false,
    defaultSize: 0.016,
    defaultOpacity: 0.75,
    minSize: 0.006,
    maxSize: 0.18,
    dirtyMarginMultiplier: 1.45,
    stabilization: { slowAlpha: 0.62, fastAlpha: 0.92 },
    cursorKind: 'ring',
    soundProfile: 'pencil',
    getCompositeOperation: sourceOverOp,
    getPreviewDiameterPx: (size, canvasWidth, pressure = 0.65, tilt = 0) =>
      Math.max(2.2, Math.max(2, sanitizeSize(size) * canvasWidth) * (0.24 + pressure * 0.44 + tilt * 1.15)),
  },
  [StrokeTool.PEN]: {
    tool: StrokeTool.PEN,
    pipeline: 'scratch',
    category: 'ink',
    usesColor: true,
    usesTilt: true,
    usesTiming: true,
    usesTwist: true,
    usesAzimuth: false,
    preserveRawCadence: false,
    defaultSize: 0.014,
    defaultOpacity: 0.75,
    minSize: 0.006,
    maxSize: 0.16,
    dirtyMarginMultiplier: 1.45,
    stabilization: { slowAlpha: 0.46, fastAlpha: 0.88 },
    cursorKind: 'nib',
    soundProfile: 'pen',
    getCompositeOperation: sourceOverOp,
    getPreviewDiameterPx: (size, canvasWidth, pressure = 0.65, tilt = 0) =>
      Math.max(1.5, Math.max(2, sanitizeSize(size) * canvasWidth) * (0.18 + pressure * 0.48 + tilt * 0.14)),
  },
  [StrokeTool.MARKER]: {
    tool: StrokeTool.MARKER,
    pipeline: 'live-composite',
    category: 'ink',
    usesColor: true,
    usesTilt: false,
    usesTiming: false,
    usesTwist: false,
    usesAzimuth: false,
    preserveRawCadence: false,
    defaultSize: 0.032,
    defaultOpacity: 0.75,
    minSize: 0.008,
    maxSize: 0.24,
    dirtyMarginMultiplier: 1.35,
    cursorKind: 'ring',
    soundProfile: 'marker',
    getCompositeOperation: markerCompositeOp,
    getPreviewDiameterPx: (size, canvasWidth, pressure = 0.65) =>
      Math.max(4, Math.max(2, sanitizeSize(size) * canvasWidth) * (0.72 + pressure * 0.3)),
  },
  [StrokeTool.CRAYON]: {
    tool: StrokeTool.CRAYON,
    pipeline: 'scratch',
    category: 'sketch',
    usesColor: true,
    usesTilt: true,
    usesTiming: false,
    usesTwist: false,
    usesAzimuth: false,
    preserveRawCadence: true,
    defaultSize: 0.04,
    defaultOpacity: 0.75,
    minSize: 0.008,
    maxSize: 0.24,
    dirtyMarginMultiplier: 1.5,
    cursorKind: 'ring',
    soundProfile: 'crayon',
    getCompositeOperation: sourceOverOp,
    getPreviewDiameterPx: (size, canvasWidth, pressure = 0.65, tilt = 0) =>
      Math.max(4, Math.max(2, sanitizeSize(size) * canvasWidth) * (0.55 + pressure * 0.55 + tilt * 0.75)),
  },
  [StrokeTool.ERASER]: {
    tool: StrokeTool.ERASER,
    pipeline: 'live-composite',
    category: 'eraser',
    usesColor: false,
    usesTilt: false,
    usesTiming: false,
    usesTwist: false,
    usesAzimuth: false,
    preserveRawCadence: false,
    defaultSize: 0.044,
    defaultOpacity: 1,
    minSize: 0.008,
    maxSize: 0.32,
    dirtyMarginMultiplier: 1.35,
    cursorKind: 'eraser',
    soundProfile: 'eraser',
    getCompositeOperation: destinationOutOp,
    getPreviewDiameterPx: (size, canvasWidth, pressure = 0.65) =>
      Math.max(6, Math.max(2, sanitizeSize(size) * canvasWidth) * (0.7 + pressure * 0.45)),
  },

  // ---- Wave 1 new brushes ----
  [StrokeTool.CHARCOAL]: {
    tool: StrokeTool.CHARCOAL,
    pipeline: 'scratch',
    category: 'sketch',
    usesColor: true,
    usesTilt: true,
    usesTiming: false,
    usesTwist: false,
    usesAzimuth: true,
    preserveRawCadence: true,
    defaultSize: 0.044,
    defaultOpacity: 0.92,
    minSize: 0.01,
    maxSize: 0.26,
    dirtyMarginMultiplier: 2.1,
    cursorKind: 'ring',
    soundProfile: 'charcoal',
    getCompositeOperation: sourceOverOp,
    getPreviewDiameterPx: (size, canvasWidth, pressure = 0.65, tilt = 0) =>
      Math.max(6, Math.max(2, sanitizeSize(size) * canvasWidth) * (0.62 + pressure * 0.44 + tilt * 0.85)),
    createStrokeState: (seed, _color, rgb) => createBaseStrokeState(seed, rgb),
    renderSegment: renderCharcoalSegment,
    disposeStrokeState: disposeBaseStrokeState,
  },
  [StrokeTool.OIL_PASTEL]: {
    tool: StrokeTool.OIL_PASTEL,
    pipeline: 'direct-blend',
    category: 'sketch',
    usesColor: true,
    usesTilt: true,
    usesTiming: false,
    usesTwist: false,
    usesAzimuth: true,
    preserveRawCadence: true,
    defaultSize: 0.042,
    defaultOpacity: 0.88,
    minSize: 0.01,
    maxSize: 0.24,
    dirtyMarginMultiplier: 1.65,
    cursorKind: 'ring',
    soundProfile: 'crayon',
    getCompositeOperation: sourceOverOp,
    getPreviewDiameterPx: (size, canvasWidth, pressure = 0.65, tilt = 0) =>
      Math.max(5, Math.max(2, sanitizeSize(size) * canvasWidth) * (0.52 + pressure * 0.44 + tilt * 0.52)),
    createStrokeState: (seed, _color, rgb) => createBaseStrokeState(seed, rgb),
    renderSegment: renderOilPastelSegment,
    disposeStrokeState: disposeBaseStrokeState,
  },
  [StrokeTool.BRUSH_PEN]: {
    tool: StrokeTool.BRUSH_PEN,
    pipeline: 'scratch',
    category: 'ink',
    usesColor: true,
    usesTilt: false,
    usesTiming: true,
    usesTwist: false,
    usesAzimuth: false,
    preserveRawCadence: false,
    defaultSize: 0.026,
    defaultOpacity: 0.95,
    minSize: 0.006,
    maxSize: 0.2,
    dirtyMarginMultiplier: 1.6,
    stabilization: { slowAlpha: 0.42, fastAlpha: 0.86 },
    cursorKind: 'ring',
    soundProfile: 'pen',
    getCompositeOperation: sourceOverOp,
    getPreviewDiameterPx: (size, canvasWidth, pressure = 0.65) =>
      Math.max(2, Math.max(2, sanitizeSize(size) * canvasWidth) * (0.1 + Math.pow(pressure, 1.32) * 0.96) * 0.72),
    createStrokeState: (seed, _color, rgb) => createBaseStrokeState(seed, rgb),
    renderSegment: renderBrushPenSegment,
    disposeStrokeState: disposeBaseStrokeState,
  },
  [StrokeTool.MONOLINE]: {
    tool: StrokeTool.MONOLINE,
    pipeline: 'scratch',
    category: 'ink',
    usesColor: true,
    usesTilt: false,
    usesTiming: false,
    usesTwist: false,
    usesAzimuth: false,
    preserveRawCadence: false,
    defaultSize: 0.014,
    defaultOpacity: 1,
    minSize: 0.005,
    maxSize: 0.15,
    dirtyMarginMultiplier: 1.35,
    stabilization: { slowAlpha: 0.36, fastAlpha: 0.84 },
    cursorKind: 'ring',
    soundProfile: 'pen',
    getCompositeOperation: sourceOverOp,
    getPreviewDiameterPx: (size, canvasWidth) =>
      Math.max(2, Math.max(2, sanitizeSize(size) * canvasWidth) * 0.62),
    createStrokeState: (seed, _color, rgb) => createBaseStrokeState(seed, rgb),
    renderSegment: renderMonolineSegment,
    disposeStrokeState: disposeBaseStrokeState,
  },
  [StrokeTool.WATERCOLOR]: {
    tool: StrokeTool.WATERCOLOR,
    pipeline: 'direct-blend',
    category: 'paint',
    usesColor: true,
    usesTilt: false,
    usesTiming: false,
    usesTwist: false,
    usesAzimuth: false,
    preserveRawCadence: true,
    defaultSize: 0.048,
    defaultOpacity: 0.68,
    minSize: 0.012,
    maxSize: 0.3,
    dirtyMarginMultiplier: 1.65,
    cursorKind: 'ring',
    soundProfile: 'watercolor',
    getCompositeOperation: sourceOverOp,
    getPreviewDiameterPx: (size, canvasWidth, pressure = 0.65) =>
      Math.max(6, Math.max(2, sanitizeSize(size) * canvasWidth) * (0.64 + pressure * 0.56)),
    createStrokeState: (seed, _color, rgb) => createBaseStrokeState(seed, rgb),
    renderSegment: renderWatercolorSegment,
    flushLiveFrame: flushLiveWatercolorFrame,
    finalizeStroke: finalizeWatercolorStroke,
    disposeStrokeState: disposeBaseStrokeState,
  },
  [StrokeTool.AIRBRUSH]: {
    tool: StrokeTool.AIRBRUSH,
    pipeline: 'scratch',
    category: 'paint',
    usesColor: true,
    usesTilt: false,
    usesTiming: false,
    usesTwist: false,
    usesAzimuth: false,
    preserveRawCadence: true,
    defaultSize: 0.058,
    defaultOpacity: 0.72,
    minSize: 0.012,
    maxSize: 0.34,
    dirtyMarginMultiplier: 1.8,
    cursorKind: 'airbrush',
    soundProfile: 'airbrush',
    getCompositeOperation: sourceOverOp,
    getPreviewDiameterPx: (size, canvasWidth, pressure = 0.65) =>
      Math.max(8, Math.max(2, sanitizeSize(size) * canvasWidth) * (0.85 + pressure * 0.65)),
    createStrokeState: (seed, _color, rgb) => createBaseStrokeState(seed, rgb),
    renderSegment: renderAirbrushSegment,
    disposeStrokeState: disposeBaseStrokeState,
  },
  [StrokeTool.SMUDGE]: {
    tool: StrokeTool.SMUDGE,
    pipeline: 'direct-blend',
    category: 'paint',
    usesColor: false,
    usesTilt: false,
    usesTiming: false,
    usesTwist: false,
    usesAzimuth: false,
    preserveRawCadence: true,
    defaultSize: 0.048,
    defaultOpacity: 0.75,
    minSize: 0.012,
    maxSize: 0.28,
    dirtyMarginMultiplier: 1.5,
    cursorKind: 'smudge',
    soundProfile: 'smudge',
    getCompositeOperation: sourceOverOp,
    getPreviewDiameterPx: (size, canvasWidth, pressure = 0.65) =>
      Math.max(8, Math.max(2, sanitizeSize(size) * canvasWidth) * (0.68 + pressure * 0.45)),
    createStrokeState: (seed) => createBaseStrokeState(seed, null),
    renderSegment: renderSmudgeSegment,
    finalizeStroke: finalizeSmudgeStroke,
    disposeStrokeState: disposeSmudgeState,
  },
  [StrokeTool.GLITTER]: {
    tool: StrokeTool.GLITTER,
    pipeline: 'scratch',
    category: 'fun',
    usesColor: true,
    usesTilt: false,
    usesTiming: false,
    usesTwist: false,
    usesAzimuth: false,
    preserveRawCadence: true,
    defaultSize: 0.04,
    defaultOpacity: 0.95,
    minSize: 0.012,
    maxSize: 0.24,
    dirtyMarginMultiplier: 1.85,
    cursorKind: 'ring',
    soundProfile: 'glitter',
    getCompositeOperation: sourceOverOp,
    getPreviewDiameterPx: (size, canvasWidth, pressure = 0.65) =>
      Math.max(6, Math.max(2, sanitizeSize(size) * canvasWidth) * (0.62 + pressure * 0.4)),
    createStrokeState: (seed, _color, rgb) => createBaseStrokeState(seed, rgb),
    renderSegment: renderGlitterSegment,
    flushLiveFrame: flushLiveGlitterFrame,
    finalizeStroke: finalizeGlitterStroke,
    disposeStrokeState: disposeGlitterState,
  },
  [StrokeTool.NEON]: {
    tool: StrokeTool.NEON,
    pipeline: 'scratch',
    category: 'fun',
    usesColor: true,
    usesTilt: false,
    usesTiming: false,
    usesTwist: false,
    usesAzimuth: false,
    preserveRawCadence: false,
    defaultSize: 0.03,
    defaultOpacity: 1,
    minSize: 0.008,
    maxSize: 0.2,
    dirtyMarginMultiplier: 2.35,
    stabilization: { slowAlpha: 0.5, fastAlpha: 0.88 },
    cursorKind: 'ring',
    soundProfile: 'marker',
    getCompositeOperation: sourceOverOp,
    getPreviewDiameterPx: (size, canvasWidth, pressure = 0.65) =>
      Math.max(4, Math.max(2, sanitizeSize(size) * canvasWidth) * (0.34 + pressure * 0.16) * 2.1),
    createStrokeState: (seed, _color, rgb) => createBaseStrokeState(seed, rgb),
    renderSegment: renderNeonSegment,
    flushLiveFrame: flushLiveNeonFrame,
    finalizeStroke: finalizeNeonStroke,
    disposeStrokeState: disposeBaseStrokeState,
  },
  [StrokeTool.RAINBOW]: {
    tool: StrokeTool.RAINBOW,
    pipeline: 'scratch',
    category: 'fun',
    usesColor: true,
    usesTilt: false,
    usesTiming: false,
    usesTwist: false,
    usesAzimuth: false,
    preserveRawCadence: false,
    defaultSize: 0.034,
    defaultOpacity: 0.92,
    minSize: 0.008,
    maxSize: 0.24,
    dirtyMarginMultiplier: 1.4,
    cursorKind: 'ring',
    soundProfile: 'marker',
    getCompositeOperation: sourceOverOp,
    getPreviewDiameterPx: (size, canvasWidth, pressure = 0.65) =>
      Math.max(4, Math.max(2, sanitizeSize(size) * canvasWidth) * (0.64 + pressure * 0.36)),
    createStrokeState: (seed, _color, rgb) => createBaseStrokeState(seed, rgb),
    renderSegment: renderRainbowSegment,
    finalizeStroke: finalizeRainbowStroke,
    disposeStrokeState: disposeBaseStrokeState,
  },
  [StrokeTool.SPLATTER]: {
    tool: StrokeTool.SPLATTER,
    pipeline: 'scratch',
    category: 'fun',
    usesColor: true,
    usesTilt: false,
    usesTiming: false,
    usesTwist: false,
    usesAzimuth: false,
    preserveRawCadence: true,
    defaultSize: 0.052,
    defaultOpacity: 0.9,
    minSize: 0.014,
    maxSize: 0.28,
    dirtyMarginMultiplier: 2.4,
    cursorKind: 'airbrush',
    soundProfile: 'splatter',
    getCompositeOperation: sourceOverOp,
    getPreviewDiameterPx: (size, canvasWidth, pressure = 0.65) =>
      Math.max(8, Math.max(2, sanitizeSize(size) * canvasWidth) * (0.95 + pressure * 0.75)),
    createStrokeState: (seed, _color, rgb) => createBaseStrokeState(seed, rgb),
    renderSegment: renderSplatterSegment,
    flushLiveFrame: flushLiveSplatterFrame,
    finalizeStroke: finalizeSplatterStroke,
    disposeStrokeState: disposeSplatterState,
  },
};

export const ALL_CONCRETE_STROKE_TOOLS: readonly ConcreteStrokeTool[] = [
  StrokeTool.PENCIL,
  StrokeTool.CHARCOAL,
  StrokeTool.CRAYON,
  StrokeTool.OIL_PASTEL,
  StrokeTool.PEN,
  StrokeTool.BRUSH_PEN,
  StrokeTool.MONOLINE,
  StrokeTool.MARKER,
  StrokeTool.WATERCOLOR,
  StrokeTool.AIRBRUSH,
  StrokeTool.SMUDGE,
  StrokeTool.GLITTER,
  StrokeTool.NEON,
  StrokeTool.RAINBOW,
  StrokeTool.SPLATTER,
  StrokeTool.ERASER,
];

export const PICKABLE_BRUSH_TOOLS: readonly ConcreteStrokeTool[] = ALL_CONCRETE_STROKE_TOOLS.filter(
  (tool) => tool !== StrokeTool.ERASER && !BRUSH_RUNTIME_SPECS[tool].replacedBy,
);

export const BRUSH_CATEGORIES: readonly BrushCategory[] = ['sketch', 'ink', 'paint', 'fun'];

export function isKnownConcreteStrokeTool(tool: number): tool is ConcreteStrokeTool {
  return tool !== StrokeTool.UNSPECIFIED && Object.prototype.hasOwnProperty.call(BRUSH_RUNTIME_SPECS, tool);
}

/**
 * Returns the immutable `BrushRuntimeSpec` for `tool`, falling back gracefully to Marker
 * if an older build opens a save created by a newer release with an unknown enum value.
 */
export function getBrushRuntimeSpec(tool: StrokeTool | number): BrushRuntimeSpec {
  if (isKnownConcreteStrokeTool(tool)) {
    return BRUSH_RUNTIME_SPECS[tool];
  }
  return BRUSH_RUNTIME_SPECS[StrokeTool.MARKER];
}

/**
 * Resolves any deprecated tool enum to its active replacement (`replacedBy` chain) for UI/ToolState.
 * Never call this when replaying saved `DrawingOperation` strokes!
 */
export function resolveActiveStrokeTool(tool: StrokeTool | number): ConcreteStrokeTool {
  let curr: ConcreteStrokeTool = isKnownConcreteStrokeTool(tool) ? tool : StrokeTool.MARKER;
  for (let hop = 0; hop < 8; hop++) {
    const next = BRUSH_RUNTIME_SPECS[curr].replacedBy;
    if (!next || !isKnownConcreteStrokeTool(next)) break;
    curr = next;
  }
  return curr;
}

export function isDirectBlendStrokeTool(tool: StrokeTool | number): boolean {
  return getBrushRuntimeSpec(tool).pipeline === 'direct-blend';
}

export function hasCustomBrushRenderer(tool: StrokeTool | number): boolean {
  return Boolean(getBrushRuntimeSpec(tool).renderSegment);
}

/**
 * Renders a complete stroke for any brush that implements `BrushRuntimeSpec.renderSegment`
 * onto `targetCtx` (either isolated scratch canvas or direct-blend working paint canvas).
 */
export function renderCustomBrushStroke(
  targetCtx: Render2DContext,
  sourceCanvas: RenderCanvas2D | null,
  op: {
    tool: StrokeTool;
    color: string;
    opacity: number;
    size: number;
    seed: number;
    points: readonly StrokePointLike[];
  },
  width: number,
  height: number,
  clip?: { region: FloodFillResult | null; maskCanvas: RenderCanvas2D | null },
): DirtyRect | null {
  const spec = getBrushRuntimeSpec(op.tool);
  if (!spec.renderSegment || op.points.length === 0) return null;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let validCount = 0;

  for (let i = 0; i < op.points.length; i++) {
    const pt = op.points[i];
    if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) continue;
    const px = clampCoord(pt.x) * width;
    const py = clampCoord(pt.y) * height;
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
    validCount++;
  }
  if (validCount === 0) return null;

  const baseDiameterPx = Math.max(2, sanitizeSize(op.size) * width);
  const pad = Math.ceil(baseDiameterPx * spec.dirtyMarginMultiplier) + 8;
  const x0 = Math.max(0, Math.floor(minX - pad));
  const y0 = Math.max(0, Math.floor(minY - pad));
  const x1 = Math.min(width, Math.ceil(maxX + pad));
  const y1 = Math.min(height, Math.ceil(maxY + pad));
  const w = x1 - x0;
  const h = y1 - y0;
  if (w <= 0 || h <= 0) return null;

  const drawColor = spec.usesColor ? normalizeHex(op.color) : '#000000';
  const rgb = hexToRgb(drawColor);
  const opacity = clamp(Number.isFinite(op.opacity) ? op.opacity : spec.defaultOpacity, 0.05, 1);
  const state: BrushStrokeState = spec.createStrokeState
    ? spec.createStrokeState(op.seed || 1, drawColor, rgb, opacity, op.size, width, height)
    : createBaseStrokeState(op.seed || 1, rgb);

  const strokeBounds: DirtyRect = { x: x0, y: y0, w, h };
  const rc: BrushRenderContext = {
    ctx: targetCtx,
    sourceCanvas,
    width,
    height,
    color: drawColor,
    rgb,
    opacity,
    size: op.size,
    baseDiameterPx,
    clipRegion: clip?.region ?? null,
    clipMaskCanvas: clip?.maskCanvas ?? null,
    strokeBounds,
  };

  try {
    let prevPt: StrokePointLike | null = null;
    for (let i = 0; i < op.points.length; i++) {
      const pt = op.points[i];
      if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) continue;
      if (!prevPt) {
        spec.renderSegment(state, pt, pt, rc);
        prevPt = pt;
      } else {
        spec.renderSegment(state, prevPt, pt, rc);
        prevPt = pt;
      }
    }
    spec.finalizeStroke?.(state, rc);
  } finally {
    spec.disposeStrokeState?.(state);
  }

  return { x: x0, y: y0, w, h };
}

/**
 * Unpacks a packed `Float32Array` stroke (stride 7: `[x, y, pressure, tilt, dtMs, twist, azimuth]`)
 * and renders via `renderCustomBrushStroke`.
 */
export function renderPackedCustomBrushStroke(
  targetCtx: Render2DContext,
  sourceCanvas: RenderCanvas2D | null,
  op: { tool: StrokeTool; color: string; opacity: number; size: number; seed: number },
  pointsBuffer: Float32Array,
  pointOffset: number,
  pointCount: number,
  pointStride: number,
  width: number,
  height: number,
  clip?: { region: FloodFillResult | null; maskCanvas: RenderCanvas2D | null },
): DirtyRect | null {
  if (pointCount <= 0) return null;
  const pts: StrokePointLike[] = new Array(pointCount);
  for (let i = 0; i < pointCount; i++) {
    const b = (pointOffset + i) * pointStride;
    pts[i] = {
      x: pointsBuffer[b],
      y: pointsBuffer[b + 1],
      pressure: pointsBuffer[b + 2],
      tilt: pointsBuffer[b + 3],
      dtMs: pointsBuffer[b + 4],
      twist: pointsBuffer[b + 5],
      azimuth: pointStride >= 7 ? pointsBuffer[b + 6] : 0,
    };
  }
  return renderCustomBrushStroke(targetCtx, sourceCanvas, { ...op, points: pts }, width, height, clip);
}
