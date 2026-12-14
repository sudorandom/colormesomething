import { StrokeTool } from '../../gen/coloring/v1/artwork_pb';
import type { DirtyRect, RenderCanvas2D } from '../artworkOpPrimitives';
import type { FloodFillResult } from '../floodFill';
import type { Render2DContext, StrokePointLike } from '../strokePrimitives';

export type BrushPipeline = 'scratch' | 'live-composite' | 'direct-blend';

export type BrushCategory = 'sketch' | 'ink' | 'paint' | 'fun';

export type BrushCursorKind = 'ring' | 'nib' | 'eraser' | 'smudge' | 'airbrush';

export type BrushSoundProfile =
  | 'pencil'
  | 'pen'
  | 'marker'
  | 'crayon'
  | 'eraser'
  | 'charcoal'
  | 'watercolor'
  | 'airbrush'
  | 'smudge'
  | 'glitter'
  | 'splatter';

export interface BrushRgb {
  r: number;
  g: number;
  b: number;
}

export interface OilPastelRidge {
  uLo: number;
  uHi: number;
  tier: 0 | 1 | 2 | 3;
  wobblePhase: number;
  wobbleFreq: number;
  wobbleAmp: number;
}

export interface OilPastelStrokeState {
  ridges: OilPastelRidge[];
  angle: number;
  hasAngle: boolean;
}

export interface WatercolorStrokeState {
  /** Flat tuples: [x, y, r, p, rgbR, rgbG, rgbB] */
  samples: number[];
  phaseL: number;
  phaseR: number;
  freqL: number;
  freqR: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  rSum: number;
  gSum: number;
  bSum: number;
  pSum: number;
  radSum: number;
  maskGen: number;
  drawnSamples: number;
  cumDist: number;
  lastBlitRect: DirtyRect | null;
}

export interface BrushStrokeState {
  seed: number;
  rng: () => number;
  distPx: number;
  speed: number;
  started: boolean;
  /** Loaded bristle/pastel pigment for wet or waxy blending brushes */
  loadedRgb: BrushRgb | null;
  loadedAlpha: number;
  /** Reusable offscreen stamp canvas for Smudge / Watercolor sampling */
  tipCanvas: RenderCanvas2D | null;
  tipCtx: Render2DContext | null;
  tipRadiusPx: number;
  /** Persistent normalized RGBA float buffer carried by the Smudge tip */
  smudgeTipData?: Float32Array;
  smudgeTipDim?: number;
  /** Optional pre-stroke downsampled RGBA snapshot for zero-GPU-stall pigment sampling during drag */
  sampleData?: Uint8ClampedArray | null;
  sampleWidth?: number;
  sampleHeight?: number;
  sampleCaptured?: boolean;
  /** Optional accumulated polyline points for continuous path brushes (e.g. Neon, Glitter) */
  pathPoints?: number[];
  pathDiamSum?: number;
  pathDiamCount?: number;
  /** Optional persistent stick-face state for Oil Pastel continuous ridge dragging */
  oilState?: OilPastelStrokeState;
  /** Optional persistent wet-edge state for Watercolor continuous wash */
  wcState?: WatercolorStrokeState;
  /** Accumulated bounds for optional post-stroke effects */
  lastX: number;
  lastY: number;
}

export interface BrushRenderContext {
  ctx: Render2DContext;
  /** Backing canvas for readback when `pipeline === 'direct-blend'` */
  sourceCanvas: RenderCanvas2D | null;
  width: number;
  height: number;
  color: string;
  rgb: BrushRgb;
  opacity: number;
  size: number;
  baseDiameterPx: number;
  clipRegion?: FloodFillResult | null;
  clipMaskCanvas?: RenderCanvas2D | null;
  /** Precomputed full-stroke dirty bounds during batch replay (enables 1-read/1-write direct-blend strokes). */
  strokeBounds?: DirtyRect | null;
}

export interface BrushRuntimeSpec {
  tool: StrokeTool;
  pipeline: BrushPipeline;
  category: BrushCategory | 'eraser';
  /** If this enum value is later superseded (e.g. WATERCOLOR -> WATERCOLOR_V2), point here so UI hides old versions and migrates ToolState. */
  replacedBy?: StrokeTool;
  usesColor: boolean;
  usesTilt: boolean;
  usesTiming: boolean;
  usesTwist: boolean;
  usesAzimuth: boolean;
  preserveRawCadence: boolean;
  defaultSize: number;
  defaultOpacity: number;
  minSize: number;
  maxSize: number;
  dirtyMarginMultiplier: number;
  stabilization?: {
    slowAlpha: number;
    fastAlpha: number;
  };
  cursorKind: BrushCursorKind;
  soundProfile: BrushSoundProfile;
  getCompositeOperation: (opacity: number, color?: string) => GlobalCompositeOperation;
  getPreviewDiameterPx: (
    size: number,
    canvasWidth: number,
    pressure?: number,
    tilt?: number,
  ) => number;
  createStrokeState?: (
    seed: number,
    color: string,
    rgb: BrushRgb,
    opacity: number,
    size: number,
    width: number,
    height: number,
  ) => BrushStrokeState;
  renderSegment?: (
    state: BrushStrokeState,
    prev: StrokePointLike,
    curr: StrokePointLike,
    ctx: BrushRenderContext,
  ) => void;
  /** Optional once-per-frame live flush called by ColoringCanvas after buffered `renderSegment` calls. */
  flushLiveFrame?: (state: BrushStrokeState, ctx: BrushRenderContext) => void;
  finalizeStroke?: (state: BrushStrokeState, ctx: BrushRenderContext) => void;
  disposeStrokeState?: (state: BrushStrokeState) => void;
}
