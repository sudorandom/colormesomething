import { StrokeTool, type DrawingOperation } from '../gen/coloring/v1/artwork_pb';
import { reportAppError } from './errorReporter';
import {
  blitCopy,
  clampOpOpacity,
  compositeFloodFillRegion,
  compositeScratchStroke,
  computeArtworkFillRegion,
  computeRegionClipMask,
  createRegionMaskCanvas,
  isWithinCanvasBounds,
  maskCanvasToRegion,
  releaseMaskCanvas,
} from './artworkOpPrimitives';
import {
  artworkRenderWorker,
  ArtworkRenderWorkerClient,
  replayFilmstripWorker,
} from './artworkRenderWorkerClient';
import {
  classifySnapshotTier,
  shouldCaptureBaseSnapshot,
  shouldUseAsyncRender,
  type SnapshotCapturePolicy,
  type WorkerCheckpointSnapshot,
} from './artworkRenderWorkerProtocol';
import {
  isDirectBlendStrokeTool,
  renderCustomBrushStroke,
} from './brushes/runtimeRegistry';
import {
  computeRedundantFillSkipMask,
  hasNonPureMaskOps,
  MIN_SOURCE_OVER_FILL_OPACITY,
} from './floodFill';
import { getAdjustedTraceGuideCanvas, type PreparedLineArt } from './lineArt';
import {
  canvasToPngBlob,
  computePaintSnapshotFingerprint,
  imageBitmapToPngBlob,
  readBasePaintSnapshot,
  writePaintSnapshot,
} from './renderCache';
import { renderStrokeToScratch } from './strokeRenderer';
import type { RenderCanvas2D } from './artworkOpPrimitives';
import type { FloodFillResult } from './floodFill';

export const CHECKPOINT_INTERVAL = 50;
export const PERSISTED_SNAPSHOT_OFFSET = 100;
export const MAX_CHECKPOINTS = 4;
export const NEAR_CHECKPOINT_INTERVAL = 15;
export const MAX_NEAR_CHECKPOINTS = 2;
export const MAX_RECENT_SNAPSHOTS = 6;
export const MAX_REPLAY_KEYFRAMES = 12;
const RENDER_TAIL_SNAPSHOT_COUNT = 3;
const FALLBACK_SLICE_BUDGET_MS = 16;

/**
 * Lightweight render-cost estimate for a single operation in "simple-op equivalents":
 * - Fills and normal strokes cost 1 unit (preserving the exact `cursor - 100` rule).
 * - Colossal multi-thousand-point strokes and heavy procedural/particle/blending brushes
 *   (Glitter, Splatter, Smudge, Oil Pastel, Watercolor, Charcoal, Airbrush, Crayon, Pencil)
 *   scale with point count (and size for heavy particle/blend tools) so even 10-30 giant
 *   Glitter/Splatter strokes get a persisted IndexedDB base snapshot while keeping the
 *   final strokes in the tail for instant Undo.
 */
export function estimateOperationRenderCost(op: DrawingOperation): number {
  if (op.action.case === 'stroke') {
    const stroke = op.action.value;
    const pts = stroke.points.length;
    const tool = stroke.tool;
    if (
      tool === StrokeTool.GLITTER ||
      tool === StrokeTool.SPLATTER ||
      tool === StrokeTool.SMUDGE
    ) {
      const sizeScale = Math.max(1, (Number.isFinite(stroke.size) ? stroke.size : 0.04) / 0.04);
      return 1 + Math.floor((pts * sizeScale) / 80);
    }
    if (
      tool === StrokeTool.OIL_PASTEL ||
      tool === StrokeTool.WATERCOLOR ||
      tool === StrokeTool.CHARCOAL ||
      tool === StrokeTool.AIRBRUSH
    ) {
      const sizeScale = Math.max(1, (Number.isFinite(stroke.size) ? stroke.size : 0.04) / 0.05);
      return 1 + Math.floor((pts * sizeScale) / 240);
    }
    const ptsPerUnit = tool === StrokeTool.CRAYON || tool === StrokeTool.PENCIL ? 800 : 1800;
    return 1 + Math.floor(pts / ptsPerUnit);
  }
  return 1;
}

/**
 * Target step for the persisted base paint snapshot.
 * Walks backward from `cursor` accumulating `estimateOperationRenderCost` (each op costs >= 1)
 * until `PERSISTED_SNAPSHOT_OFFSET` units are reached, returning `0` when the whole artwork
 * fits inside that budget. Always leaves at least 1 op in the tail (`<= cursor - 1`) so Undo
 * right after opening stays instant.
 */
export function computePersistedSnapshotTargetStep(
  cursor: number,
  operations?: readonly DrawingOperation[],
): number {
  if (cursor <= 1) return 0;
  if (!operations || operations.length === 0) {
    return cursor > PERSISTED_SNAPSHOT_OFFSET ? cursor - PERSISTED_SNAPSHOT_OFFSET : 0;
  }
  const clamped = Math.min(cursor, operations.length);
  if (clamped <= 1) return 0;
  let tailCost = 0;
  for (let i = clamped - 1; i >= 0; i--) {
    const opCost = estimateOperationRenderCost(operations[i]);
    if (tailCost + opCost > PERSISTED_SNAPSHOT_OFFSET) {
      return Math.min(i + 1, clamped - 1);
    }
    tailCost += opCost;
  }
  return 0;
}

/**
 * Returns true when an artwork contains heavy procedural/particle/blending strokes
 * (e.g. Glitter, Splatter, Watercolor, Oil Pastel, Smudge, Charcoal, Airbrush, or mega-point strokes)
 * where persisting an exact-cursor snapshot eliminates multi-second replay on every open.
 */
export function shouldPersistExactCursorSnapshot(
  cursor: number,
  operations?: readonly DrawingOperation[],
): boolean {
  if (cursor <= 0 || !operations || operations.length === 0) return false;
  const clamped = Math.min(cursor, operations.length);
  let heavyCost = 0;
  for (let i = 0; i < clamped; i++) {
    const op = operations[i];
    if (op.action.case !== 'stroke') continue;
    const cost = estimateOperationRenderCost(op);
    if (cost >= 2) {
      heavyCost += cost;
      if (heavyCost >= 8) return true;
    }
  }
  return false;
}

export type RenderRestoreSource = 'none' | 'paint' | 'recent' | 'near' | 'deep';

export interface RenderStats {
  startIdx: number;
  target: number;
  replayedOps: number;
  restoredFrom: RenderRestoreSource;
}

export interface CheckpointStateSnapshot {
  deep: number[];
  near: number[];
  recent: number[];
  renderedCount: number;
}

export interface AsyncRenderHandle<T> {
  promise: Promise<T>;
  cancel: (hard?: boolean) => void;
  /** True when the operation is running asynchronously (worker or time-sliced fallback). */
  isAsync: boolean;
  /** Operation index from which replay begins (e.g. hydrated base snapshot or checkpoint step). */
  startIdx?: number;
}

function releaseCanvas(canvas: HTMLCanvasElement): void {
  canvas.width = 0;
  canvas.height = 0;
}

function computeThumbDimensions(
  width: number,
  height: number,
  maxDim: number,
): { tw: number; th: number } {
  const scale = Math.min(1, maxDim / Math.max(width, height));
  return {
    tw: Math.max(1, Math.round(width * scale)),
    th: Math.max(1, Math.round(height * scale)),
  };
}

export function hasPaintOverLineOps(
  operations: readonly DrawingOperation[],
  endExclusive: number = operations.length,
): boolean {
  const limit = Math.max(0, Math.min(endExclusive, operations.length));
  for (let i = 0; i < limit; i++) {
    const op = operations[i];
    if (
      op.action.case === 'stroke' &&
      op.action.value.paintOverLines &&
      op.action.value.tool !== StrokeTool.ERASER
    ) {
      return true;
    }
  }
  return false;
}

function compositeThumbnail(
  ctx: CanvasRenderingContext2D,
  lineArt: PreparedLineArt,
  paintSource: CanvasImageSource,
  tw: number,
  th: number,
  traceMode: boolean,
  step: number,
  overPaintSource?: CanvasImageSource | null,
): void {
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, tw, th);
  if (traceMode) {
    if (step === 0) {
      ctx.save();
      ctx.globalAlpha = 0.25;
      ctx.drawImage(lineArt.traceGuideCanvas, 0, 0, tw, th);
      ctx.restore();
    }
    ctx.drawImage(paintSource, 0, 0, tw, th);
    if (overPaintSource) {
      ctx.drawImage(overPaintSource, 0, 0, tw, th);
    }
  } else {
    ctx.drawImage(paintSource, 0, 0, tw, th);
    ctx.drawImage(lineArt.lineOverlayCanvas, 0, 0, tw, th);
    if (overPaintSource) {
      ctx.drawImage(overPaintSource, 0, 0, tw, th);
    }
  }
}

interface SnapshotEntry {
  paint: HTMLCanvasElement;
  over: HTMLCanvasElement | null;
}

function releaseSnapshotEntry(entry: SnapshotEntry): void {
  releaseCanvas(entry.paint);
  if (entry.over) {
    releaseCanvas(entry.over);
  }
}

/**
 * Bounded cache of GPU-backed HTMLCanvasElement snapshots indexed by operation count.
 * Uses distance-aware eviction relative to the active cursor so snapshots closest to
 * the user's current working step are preserved, and recycles evicted canvases of
 * matching dimensions to stay well below Safari iPadOS VRAM limits.
 */
class CanvasSnapshotCache {
  private readonly entriesMap = new Map<number, SnapshotEntry>();
  private readonly width: number;
  private readonly height: number;
  private readonly maxEntries: number;

  constructor(width: number, height: number, maxEntries: number) {
    this.width = width;
    this.height = height;
    this.maxEntries = maxEntries;
  }

  get size(): number {
    return this.entriesMap.size;
  }

  steps(): number[] {
    return Array.from(this.entriesMap.keys()).sort((a, b) => a - b);
  }

  has(step: number): boolean {
    return this.entriesMap.has(step);
  }

  delete(step: number): void {
    const existing = this.entriesMap.get(step);
    if (existing) {
      releaseSnapshotEntry(existing);
      this.entriesMap.delete(step);
    }
  }

  save(
    step: number,
    paintSource: CanvasImageSource,
    targetStep: number = step,
    overSource?: CanvasImageSource | null,
  ): void {
    if (typeof document === 'undefined' || step <= 0 || this.maxEntries <= 0) return;

    let entry = this.entriesMap.get(step);
    if (entry) {
      this.entriesMap.delete(step);
      this.entriesMap.set(step, entry);
    } else {
      let recycledPaint: HTMLCanvasElement | undefined;
      let recycledOver: HTMLCanvasElement | null = null;
      if (this.entriesMap.size >= this.maxEntries) {
        let evictKey: number | undefined;
        let maxDist = -1;
        for (const key of this.entriesMap.keys()) {
          const dist = Math.abs(key - targetStep);
          const preferEvict =
            evictKey === undefined ||
            dist > maxDist ||
            (dist === maxDist && key > targetStep && evictKey <= targetStep);
          if (preferEvict) {
            maxDist = dist;
            evictKey = key;
          }
        }
        if (evictKey !== undefined) {
          const evicted = this.entriesMap.get(evictKey);
          this.entriesMap.delete(evictKey);
          if (evicted) {
            if (evicted.paint.width === this.width && evicted.paint.height === this.height) {
              recycledPaint = evicted.paint;
            } else {
              releaseCanvas(evicted.paint);
            }
            if (evicted.over) {
              if (
                overSource &&
                evicted.over.width === this.width &&
                evicted.over.height === this.height
              ) {
                recycledOver = evicted.over;
              } else {
                releaseCanvas(evicted.over);
              }
            }
          }
        }
      }
      if (!recycledPaint) {
        recycledPaint = document.createElement('canvas');
        recycledPaint.width = this.width;
        recycledPaint.height = this.height;
      }
      entry = { paint: recycledPaint, over: recycledOver };
      this.entriesMap.set(step, entry);
    }

    const pCtx = entry.paint.getContext('2d');
    if (!pCtx) {
      this.entriesMap.delete(step);
      releaseSnapshotEntry(entry);
      return;
    }
    blitCopy(pCtx, paintSource);

    if (overSource) {
      if (!entry.over) {
        entry.over = document.createElement('canvas');
        entry.over.width = this.width;
        entry.over.height = this.height;
      }
      const oCtx = entry.over.getContext('2d');
      if (oCtx) {
        blitCopy(oCtx, overSource);
      }
    } else if (entry.over) {
      releaseCanvas(entry.over);
      entry.over = null;
    }
  }

  findBest(
    target: number,
    minExclusive: number,
  ): { step: number; paint: HTMLCanvasElement; over: HTMLCanvasElement | null } | null {
    let bestStep = minExclusive;
    let bestEntry: SnapshotEntry | undefined;
    for (const [step, entry] of this.entriesMap.entries()) {
      if (step <= target && step > bestStep) {
        bestStep = step;
        bestEntry = entry;
      }
    }
    return bestEntry ? { step: bestStep, paint: bestEntry.paint, over: bestEntry.over } : null;
  }

  invalidateFrom(index: number): void {
    for (const [key, entry] of this.entriesMap.entries()) {
      if (key >= index) {
        releaseSnapshotEntry(entry);
        this.entriesMap.delete(key);
      }
    }
  }

  releaseAll(): void {
    for (const entry of this.entriesMap.values()) {
      releaseSnapshotEntry(entry);
    }
    this.entriesMap.clear();
  }

  adoptFrom(other: CanvasSnapshotCache): void {
    this.releaseAll();
    for (const [key, entry] of other.entriesMap.entries()) {
      this.entriesMap.set(key, entry);
    }
    other.entriesMap.clear();
  }
}

/**
 * Deterministic event-sourced canvas renderer.
 * Replays ordered protobuf DrawingOperations (fills and strokes) onto a GPU-accelerated paint canvas.
 * Keeps transient GPU canvas checkpoints (no CPU getImageData stalls!) for instant undo/redo.
 */
function shouldCaptureRenderTailSnapshots(
  operations: readonly DrawingOperation[],
  startIdx: number,
  target: number,
): boolean {
  const span = target - startIdx;
  if (span >= 4) return true;
  if (span < 2) return false;
  for (let i = startIdx; i < target; i++) {
    if (operations[i] && estimateOperationRenderCost(operations[i]) >= 2) {
      return true;
    }
  }
  return false;
}

export class ArtworkEngine {
  readonly lineArt: PreparedLineArt;
  readonly paintCanvas: HTMLCanvasElement;
  readonly paintCtx: CanvasRenderingContext2D;
  private _overPaintCanvas: HTMLCanvasElement | null = null;
  private _overPaintCtx: CanvasRenderingContext2D | null = null;
  readonly scratchCanvas: HTMLCanvasElement;
  readonly scratchCtx: CanvasRenderingContext2D;
  private readonly ownsPaintCanvas: boolean;
  private readonly ownsOverPaintCanvas: boolean;
  private readonly ownsScratchCanvas: boolean;
  private eraserBaseCanvas: HTMLCanvasElement | null = null;
  private eraserBaseCtx: CanvasRenderingContext2D | null = null;
  private overEraserBaseCanvas: HTMLCanvasElement | null = null;
  private overEraserBaseCtx: CanvasRenderingContext2D | null = null;
  private liveCompositeTarget: 'under' | 'over' | 'both' = 'under';
  private liveCompositeHadOver = false;

  private readonly checkpoints: CanvasSnapshotCache;
  private readonly nearCheckpoints: CanvasSnapshotCache;
  private readonly recentSnapshots: CanvasSnapshotCache;
  private readonly replayKeyframes: CanvasSnapshotCache;
  private baseSnapshot: (SnapshotEntry & { step: number }) | null = null;
  private hasNonPureMaskPaint = false;
  private hasPartialPreview = false;
  hasOverPaint = false;
  renderedCount = 0;
  lastRenderStats: RenderStats = {
    startIdx: 0,
    target: 0,
    replayedOps: 0,
    restoredFrom: 'none',
  };

  constructor(
    lineArt: PreparedLineArt,
    targetPaintCanvas?: HTMLCanvasElement,
    targetScratchCanvas?: HTMLCanvasElement,
    targetOverPaintCanvas?: HTMLCanvasElement,
  ) {
    this.lineArt = lineArt;
    this.checkpoints = new CanvasSnapshotCache(lineArt.width, lineArt.height, MAX_CHECKPOINTS);
    this.nearCheckpoints = new CanvasSnapshotCache(
      lineArt.width,
      lineArt.height,
      MAX_NEAR_CHECKPOINTS,
    );
    this.recentSnapshots = new CanvasSnapshotCache(
      lineArt.width,
      lineArt.height,
      MAX_RECENT_SNAPSHOTS,
    );
    this.replayKeyframes = new CanvasSnapshotCache(
      lineArt.width,
      lineArt.height,
      MAX_REPLAY_KEYFRAMES,
    );

    const getEngine2dCtx = (canvas: HTMLCanvasElement): CanvasRenderingContext2D => {
      try {
        const srgbCtx = canvas.getContext('2d', { colorSpace: 'srgb' });
        if (srgbCtx) return srgbCtx;
      } catch {
        // Fall back for browsers without colorSpace support
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('2D context unavailable');
      return ctx;
    };

    this.ownsPaintCanvas = !targetPaintCanvas;
    this.paintCanvas = targetPaintCanvas ?? document.createElement('canvas');
    this.paintCanvas.width = lineArt.width;
    this.paintCanvas.height = lineArt.height;
    // Do NOT set willReadFrequently: true here; keeping Metal/GPU acceleration active
    // is critical for lag-free 120Hz Apple Pencil drawing on iPadOS Safari.
    this.paintCtx = getEngine2dCtx(this.paintCanvas);

    this.ownsOverPaintCanvas = !targetOverPaintCanvas;
    if (targetOverPaintCanvas) {
      this._overPaintCanvas = targetOverPaintCanvas;
      this._overPaintCanvas.width = lineArt.width;
      this._overPaintCanvas.height = lineArt.height;
      this._overPaintCtx = getEngine2dCtx(this._overPaintCanvas);
    }

    this.ownsScratchCanvas = !targetScratchCanvas;
    this.scratchCanvas = targetScratchCanvas ?? document.createElement('canvas');
    this.scratchCanvas.width = lineArt.width;
    this.scratchCanvas.height = lineArt.height;
    this.scratchCtx = getEngine2dCtx(this.scratchCanvas);
  }

  private ensureOverPaintLayer(): {
    canvas: HTMLCanvasElement;
    ctx: CanvasRenderingContext2D;
  } {
    if (this._overPaintCanvas && this._overPaintCtx) {
      return { canvas: this._overPaintCanvas, ctx: this._overPaintCtx };
    }
    const canvas = document.createElement('canvas');
    canvas.width = this.lineArt.width;
    canvas.height = this.lineArt.height;
    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = canvas.getContext('2d', { colorSpace: 'srgb' });
    } catch {
      // Fall back below
    }
    if (!ctx) ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2D context unavailable');
    this._overPaintCanvas = canvas;
    this._overPaintCtx = ctx;
    return { canvas, ctx };
  }

  get overPaintCanvas(): HTMLCanvasElement {
    return this.ensureOverPaintLayer().canvas;
  }

  get overPaintCtx(): CanvasRenderingContext2D {
    return this.ensureOverPaintLayer().ctx;
  }

  get isPartialPreview(): boolean {
    return this.hasPartialPreview;
  }

  clear(): void {
    this.paintCtx.clearRect(0, 0, this.lineArt.width, this.lineArt.height);
    if (this._overPaintCtx) {
      this._overPaintCtx.clearRect(0, 0, this.lineArt.width, this.lineArt.height);
    }
    this.scratchCtx.clearRect(0, 0, this.lineArt.width, this.lineArt.height);
    this.releaseCheckpoints();
    this.hasNonPureMaskPaint = false;
    this.hasPartialPreview = false;
    this.hasOverPaint = false;
    this.renderedCount = 0;
  }

  /**
   * Resets visible paint canvases back to step 0 for Replay playback while retaining
   * precomputed `replayKeyframes` (for fast scrubbing) and `baseSnapshot` (so Undo right
   * after exiting Replay never replays from step 0).
   */
  clearPaintForReplay(): void {
    this.paintCtx.clearRect(0, 0, this.lineArt.width, this.lineArt.height);
    if (this._overPaintCtx) {
      this._overPaintCtx.clearRect(0, 0, this.lineArt.width, this.lineArt.height);
    }
    this.scratchCtx.clearRect(0, 0, this.lineArt.width, this.lineArt.height);
    this.checkpoints.releaseAll();
    this.nearCheckpoints.releaseAll();
    this.recentSnapshots.releaseAll();
    this.hasNonPureMaskPaint = false;
    this.hasPartialPreview = false;
    this.hasOverPaint = false;
    this.renderedCount = 0;
  }

  getReplayKeyframeSteps(): number[] {
    return this.replayKeyframes.steps();
  }

  hasReplayKeyframe(step: number): boolean {
    return this.replayKeyframes.has(step);
  }

  hasExactSnapshotAt(step: number): boolean {
    if (step <= 0) return true;
    if (!this.hasPartialPreview && step === this.renderedCount) return true;
    return (
      this.replayKeyframes.has(step) ||
      this.baseSnapshot?.step === step ||
      this.checkpoints.has(step) ||
      this.nearCheckpoints.has(step) ||
      this.recentSnapshots.has(step)
    );
  }

  /**
   * Returns the highest precomputed replay keyframe canvas pair at or below `step`, or `null`.
   * Used by replay video/GIF export so pre-rendered steps (e.g. mega-strokes) never re-render.
   */
  findBestReplayKeyframe(
    step: number,
  ): { step: number; paint: HTMLCanvasElement; over: HTMLCanvasElement | null } | null {
    return this.replayKeyframes.findBest(step, 0);
  }

  saveReplayKeyframe(
    step: number,
    paintSource: CanvasImageSource,
    overSource?: CanvasImageSource | null,
  ): void {
    this.replayKeyframes.save(step, paintSource, step, overSource);
  }

  loadReplayKeyframes(keyframes: readonly { step: number; bitmap: ImageBitmap }[]): void {
    this.replayKeyframes.releaseAll();
    for (const kf of keyframes) {
      try {
        if (kf.step > 0) {
          this.replayKeyframes.save(kf.step, kf.bitmap, kf.step, null);
        }
      } finally {
        kf.bitmap.close();
      }
    }
  }

  clearReplayKeyframes(): void {
    this.replayKeyframes.releaseAll();
  }

  dispose(): void {
    this.releaseCheckpoints();
    if (this.eraserBaseCanvas) {
      releaseCanvas(this.eraserBaseCanvas);
      this.eraserBaseCanvas = null;
      this.eraserBaseCtx = null;
    }
    if (this.overEraserBaseCanvas) {
      releaseCanvas(this.overEraserBaseCanvas);
      this.overEraserBaseCanvas = null;
      this.overEraserBaseCtx = null;
    }
    if (this.ownsPaintCanvas) {
      releaseCanvas(this.paintCanvas);
    }
    if (this.ownsOverPaintCanvas && this._overPaintCanvas) {
      releaseCanvas(this._overPaintCanvas);
      this._overPaintCanvas = null;
      this._overPaintCtx = null;
    }
    if (this.ownsScratchCanvas) {
      releaseCanvas(this.scratchCanvas);
    }
  }

  getCheckpointState(): CheckpointStateSnapshot {
    return {
      deep: this.checkpoints.steps(),
      near: this.nearCheckpoints.steps(),
      recent: this.recentSnapshots.steps(),
      renderedCount: this.renderedCount,
    };
  }

  getBaseSnapshotStep(): number {
    return this.baseSnapshot?.step ?? 0;
  }

  /**
   * Returns the best in-memory snapshot canvas pair to persist for fast reload + instant Undo.
   * Prefers the highest snapshot at or below `cursor - PERSISTED_SNAPSHOT_OFFSET` (typically exact
   * `cursor - 50` after render, or the latest multiple-of-50 deep checkpoint <= `cursor - 50`
   * during interactive drawing). For 51..99 interactive ops where no snapshot <= `cursor - 50`
   * is retained, falls back to a deep checkpoint <= 50 (step 50) so both reload and undo remain
   * under 50 replayed operations across the entire range.
   */
  getPersistedSnapshotCandidate(
    cursor: number,
    operations?: readonly DrawingOperation[],
  ): { step: number; paint: HTMLCanvasElement; over: HTMLCanvasElement | null } | null {
    const idealStep = computePersistedSnapshotTargetStep(cursor, operations);
    if (idealStep <= 0) return null;

    let best: { step: number; paint: HTMLCanvasElement; over: HTMLCanvasElement | null } | null =
      null;
    const consider = (
      cand: { step: number; paint: HTMLCanvasElement; over: HTMLCanvasElement | null } | null,
    ) => {
      if (cand && cand.step > 0 && cand.step <= idealStep && (!best || cand.step > best.step)) {
        best = cand;
      }
    };

    if (this.baseSnapshot) {
      consider(this.baseSnapshot);
    }
    consider(this.checkpoints.findBest(idealStep, 0));
    consider(this.nearCheckpoints.findBest(idealStep, 0));
    consider(this.recentSnapshots.findBest(idealStep, 0));

    if (best) return best;

    const maxSmallFallback = Math.min(CHECKPOINT_INTERVAL, cursor - 1);
    const fallbackDeep = this.checkpoints.findBest(maxSmallFallback, 0);
    if (fallbackDeep) {
      return fallbackDeep;
    }

    return null;
  }

  private saveBaseSnapshot(
    step: number,
    paintSource: CanvasImageSource,
    overSource?: CanvasImageSource | null,
  ): void {
    if (typeof document === 'undefined' || step <= 0) return;
    const { width, height } = this.lineArt;
    let entry = this.baseSnapshot;
    if (entry && (entry.paint.width !== width || entry.paint.height !== height)) {
      releaseSnapshotEntry(entry);
      entry = null;
      this.baseSnapshot = null;
    }
    if (!entry) {
      const paint = document.createElement('canvas');
      paint.width = width;
      paint.height = height;
      entry = { step, paint, over: null };
      this.baseSnapshot = entry;
    } else {
      entry.step = step;
    }

    const pCtx = entry.paint.getContext('2d');
    if (!pCtx) {
      releaseSnapshotEntry(entry);
      this.baseSnapshot = null;
      return;
    }
    blitCopy(pCtx, paintSource);

    if (overSource) {
      if (!entry.over || entry.over.width !== width || entry.over.height !== height) {
        if (entry.over) releaseCanvas(entry.over);
        entry.over = document.createElement('canvas');
        entry.over.width = width;
        entry.over.height = height;
      }
      const oCtx = entry.over.getContext('2d');
      if (oCtx) {
        blitCopy(oCtx, overSource);
      }
    } else if (entry.over) {
      releaseCanvas(entry.over);
      entry.over = null;
    }
  }

  private releaseBaseSnapshot(): void {
    if (this.baseSnapshot) {
      releaseSnapshotEntry(this.baseSnapshot);
      this.baseSnapshot = null;
    }
  }

  private releaseCheckpoints(): void {
    this.checkpoints.releaseAll();
    this.nearCheckpoints.releaseAll();
    this.recentSnapshots.releaseAll();
    this.replayKeyframes.releaseAll();
    this.releaseBaseSnapshot();
  }

  invalidateCheckpointsFrom(index: number): void {
    this.checkpoints.invalidateFrom(index);
    this.nearCheckpoints.invalidateFrom(index);
    this.recentSnapshots.invalidateFrom(index);
    this.replayKeyframes.invalidateFrom(index);
    if (this.baseSnapshot && this.baseSnapshot.step >= index) {
      this.releaseBaseSnapshot();
    }
  }

  /**
   * Marks the live paint canvas as out-of-sync with the current operation list (e.g. when
   * an already-rendered prefix of operations was replaced under the same artwork ID) so the
   * next render rewinds to a valid checkpoint <= `validPrefixLength` or step 0.
   */
  invalidateRenderedPrefixFrom(validPrefixLength: number): void {
    this.invalidateCheckpointsFrom(Math.max(0, validPrefixLength) + 1);
    if (this.renderedCount > validPrefixLength) {
      this.hasPartialPreview = true;
    }
  }

  private buildSnapshotPolicy(tailSnapshotCount = 0): SnapshotCapturePolicy {
    return {
      checkpointInterval: CHECKPOINT_INTERVAL,
      maxCheckpoints: MAX_CHECKPOINTS,
      nearCheckpointInterval: NEAR_CHECKPOINT_INTERVAL,
      maxNearCheckpoints: MAX_NEAR_CHECKPOINTS,
      tailSnapshotCount,
    };
  }

  private prepareInteractiveCommit(
    preCommitPaintSource: HTMLCanvasElement = this.paintCanvas,
    preCommitOverSource: HTMLCanvasElement | null = this.hasOverPaint ? this.overPaintCanvas : null,
  ): void {
    const prevStep = this.renderedCount;
    const nextStep = prevStep + 1;
    this.invalidateCheckpointsFrom(nextStep);
    if (prevStep <= 0) return;

    // Promote pre-commit step into its canonical checkpoint tier without duplicating across pools
    if (prevStep % CHECKPOINT_INTERVAL === 0) {
      this.nearCheckpoints.delete(prevStep);
      this.recentSnapshots.delete(prevStep);
      this.checkpoints.save(prevStep, preCommitPaintSource, nextStep, preCommitOverSource);
    } else if (prevStep % NEAR_CHECKPOINT_INTERVAL === 0) {
      this.recentSnapshots.delete(prevStep);
      if (!this.checkpoints.has(prevStep)) {
        this.nearCheckpoints.save(prevStep, preCommitPaintSource, nextStep, preCommitOverSource);
      }
    } else if (!this.checkpoints.has(prevStep) && !this.nearCheckpoints.has(prevStep)) {
      this.recentSnapshots.save(prevStep, preCommitPaintSource, nextStep, preCommitOverSource);
    }
  }

  private finishInteractiveCommit(): void {
    this.renderedCount += 1;
    this.lastRenderStats = {
      startIdx: this.renderedCount - 1,
      target: this.renderedCount,
      replayedOps: 1,
      restoredFrom: 'paint',
    };
  }

  saveStepSnapshots(
    step: number,
    target: number,
    tailSnapshotCount = 0,
    pinnedBaseStep = 0,
  ): void {
    const tier = classifySnapshotTier(step, target, this.buildSnapshotPolicy(tailSnapshotCount));
    const overSource = this.hasOverPaint ? this.overPaintCanvas : null;
    if (tier === 'deep') {
      if (!this.checkpoints.has(step)) {
        this.nearCheckpoints.delete(step);
        this.recentSnapshots.delete(step);
        this.checkpoints.save(step, this.paintCanvas, target, overSource);
      }
    } else if (tier === 'near') {
      if (!this.checkpoints.has(step) && !this.nearCheckpoints.has(step)) {
        this.recentSnapshots.delete(step);
        this.nearCheckpoints.save(step, this.paintCanvas, target, overSource);
      }
    } else if (tier === 'recent') {
      if (!this.checkpoints.has(step) && !this.nearCheckpoints.has(step)) {
        this.recentSnapshots.save(step, this.paintCanvas, target, overSource);
      }
    }
    if (shouldCaptureBaseSnapshot(step, target, pinnedBaseStep)) {
      if (this.checkpoints.has(step)) {
        if (this.baseSnapshot && this.baseSnapshot.step < step) {
          this.releaseBaseSnapshot();
        }
      } else {
        this.saveBaseSnapshot(step, this.paintCanvas, overSource);
      }
    }
  }

  /**
   * Captures a fast GPU-to-GPU snapshot of the target paint layer(s) before a live composite
   * stroke begins (Eraser `destination-out` or translucent Marker `multiply`), allowing true
   * Canvas 2D GPU blending without CSS `mix-blend-mode`/`isolation` bugs while supporting cancel.
   */
  beginLiveCompositeStroke(target: 'under' | 'over' | 'both' = 'under'): void {
    const { width, height } = this.lineArt;
    this.liveCompositeTarget = target;
    this.liveCompositeHadOver = this.hasOverPaint;
    if (target !== 'over') {
      if (!this.eraserBaseCanvas) {
        this.eraserBaseCanvas = document.createElement('canvas');
        this.eraserBaseCanvas.width = width;
        this.eraserBaseCanvas.height = height;
        this.eraserBaseCtx = this.eraserBaseCanvas.getContext('2d');
      }
      if (this.eraserBaseCtx) {
        blitCopy(this.eraserBaseCtx, this.paintCanvas);
      }
    }
    if (target === 'over' || (target === 'both' && this.hasOverPaint)) {
      if (!this.overEraserBaseCanvas) {
        this.overEraserBaseCanvas = document.createElement('canvas');
        this.overEraserBaseCanvas.width = width;
        this.overEraserBaseCanvas.height = height;
        this.overEraserBaseCtx = this.overEraserBaseCanvas.getContext('2d');
      }
      if (this.overEraserBaseCtx) {
        blitCopy(this.overEraserBaseCtx, this.overPaintCanvas);
      }
    }
    this.scratchCtx.clearRect(0, 0, width, height);
  }

  /**
   * Re-composites an active `scratchCanvas` stroke cleanly from the pre-stroke GPU snapshot
   * using `compositeOp` (e.g. `destination-out` or `multiply`) so overlapping passes within
   * a single stroke never self-compound.
   */
  applyLiveCompositeStroke(
    compositeOp: GlobalCompositeOperation,
    opacity: number,
  ): void {
    const alpha = clampOpOpacity(opacity);
    if (this.liveCompositeTarget !== 'over' && this.eraserBaseCanvas) {
      this.paintCtx.save();
      this.paintCtx.globalCompositeOperation = 'copy';
      this.paintCtx.globalAlpha = 1;
      this.paintCtx.drawImage(this.eraserBaseCanvas, 0, 0);
      this.paintCtx.globalCompositeOperation = compositeOp;
      this.paintCtx.globalAlpha = alpha;
      this.paintCtx.drawImage(this.scratchCanvas, 0, 0);
      this.paintCtx.restore();
    }
    if (
      (this.liveCompositeTarget === 'over' ||
        (this.liveCompositeTarget === 'both' && this.liveCompositeHadOver)) &&
      this.overEraserBaseCanvas
    ) {
      this.overPaintCtx.save();
      this.overPaintCtx.globalCompositeOperation = 'copy';
      this.overPaintCtx.globalAlpha = 1;
      this.overPaintCtx.drawImage(this.overEraserBaseCanvas, 0, 0);
      this.overPaintCtx.globalCompositeOperation = compositeOp;
      this.overPaintCtx.globalAlpha = alpha;
      this.overPaintCtx.drawImage(this.scratchCanvas, 0, 0);
      this.overPaintCtx.restore();
      if (this.liveCompositeTarget === 'over') {
        this.hasOverPaint = true;
      }
    }
  }

  /**
   * Restores the active direct-blend target layer from its pre-stroke GPU snapshot so
   * continuous full-stroke direct-blend brushes (e.g. unified Watercolor wash) can repaint
   * cleanly each animation frame without compounding previous frames.
   * When `dirtyRect` is provided, only that sub-rect is restored instead of the full canvas.
   */
  restoreLiveDirectBlendBase(dirtyRect?: { x: number; y: number; w: number; h: number } | null): void {
    const restoreLayer = (
      targetCtx: CanvasRenderingContext2D,
      base: HTMLCanvasElement,
    ) => {
      if (dirtyRect && dirtyRect.w > 0 && dirtyRect.h > 0) {
        const { width, height } = this.lineArt;
        const x = Math.max(0, Math.floor(dirtyRect.x));
        const y = Math.max(0, Math.floor(dirtyRect.y));
        const r = Math.min(width, Math.ceil(dirtyRect.x + dirtyRect.w));
        const b = Math.min(height, Math.ceil(dirtyRect.y + dirtyRect.h));
        const w = r - x;
        const h = b - y;
        if (w <= 0 || h <= 0) return;
        targetCtx.save();
        targetCtx.clearRect(x, y, w, h);
        targetCtx.globalCompositeOperation = 'source-over';
        targetCtx.globalAlpha = 1;
        targetCtx.drawImage(base, x, y, w, h, x, y, w, h);
        targetCtx.restore();
      } else {
        blitCopy(targetCtx, base);
      }
    };
    if (this.liveCompositeTarget !== 'over' && this.eraserBaseCanvas) {
      restoreLayer(this.paintCtx, this.eraserBaseCanvas);
    }
    if (this.liveCompositeTarget === 'over' && this.overEraserBaseCanvas) {
      restoreLayer(this.overPaintCtx, this.overEraserBaseCanvas);
    }
  }

  /**
   * Copies the current `paintCanvas` (or pre-stroke `eraserBaseCanvas` when `fromBase` is true)
   * region into `scratchCanvas` so a live direct-blend stroke with Stay Inside Lines enabled
   * can composite cleanly inside the clipped region without full-canvas clears or copies.
   */
  prepareLiveDirectBlendRegion(
    region: {
      minX: number;
      minY: number;
      boxWidth: number;
      boxHeight: number;
    },
    fromBase = false,
  ): void {
    const source = fromBase && this.eraserBaseCanvas ? this.eraserBaseCanvas : this.paintCanvas;
    if (!fromBase) {
      const { width, height } = this.lineArt;
      this.scratchCtx.clearRect(0, 0, width, height);
    } else {
      this.scratchCtx.clearRect(region.minX, region.minY, region.boxWidth, region.boxHeight);
    }
    this.scratchCtx.drawImage(
      source,
      region.minX,
      region.minY,
      region.boxWidth,
      region.boxHeight,
      region.minX,
      region.minY,
      region.boxWidth,
      region.boxHeight,
    );
  }

  /**
   * Stamps the region-masked `scratchCanvas` back into `paintCanvas` over the pre-stroke snapshot
   * so direct-blend brushes stay strictly inside `region` without corrupting outside pixels.
   */
  applyLiveDirectBlendRegion(
    region: { minX: number; minY: number; boxWidth: number; boxHeight: number },
    maskCanvas: RenderCanvas2D,
  ): void {
    const { minX, minY, boxWidth, boxHeight } = region;
    this.paintCtx.save();
    this.paintCtx.globalCompositeOperation = 'destination-out';
    this.paintCtx.drawImage(maskCanvas, minX, minY);
    this.paintCtx.globalCompositeOperation = 'source-over';
    this.paintCtx.drawImage(
      this.scratchCanvas,
      minX,
      minY,
      boxWidth,
      boxHeight,
      minX,
      minY,
      boxWidth,
      boxHeight,
    );
    this.paintCtx.restore();
  }

  /**
   * Restores target paint layer(s) from the pre-stroke GPU snapshot when a live composite stroke is cancelled.
   */
  cancelLiveCompositeStroke(): void {
    const { width, height } = this.lineArt;
    if (this.liveCompositeTarget !== 'over' && this.eraserBaseCanvas) {
      blitCopy(this.paintCtx, this.eraserBaseCanvas);
    }
    if (
      (this.liveCompositeTarget === 'over' ||
        (this.liveCompositeTarget === 'both' && this.liveCompositeHadOver)) &&
      this.overEraserBaseCanvas
    ) {
      blitCopy(this.overPaintCtx, this.overEraserBaseCanvas);
    }
    this.hasOverPaint = this.liveCompositeHadOver;
    this.scratchCtx.clearRect(0, 0, width, height);
  }

  /**
   * Finalizes a live composite stroke already rendered into the target paint layer(s).
   */
  finishLiveCompositeStroke(): void {
    const { width, height } = this.lineArt;
    const prePaint =
      this.liveCompositeTarget === 'over' ? this.paintCanvas : this.eraserBaseCanvas;
    const preOver = this.liveCompositeHadOver
      ? this.liveCompositeTarget === 'under'
        ? this.overPaintCanvas
        : this.overEraserBaseCanvas
      : null;
    if (prePaint) {
      this.prepareInteractiveCommit(prePaint, preOver);
    } else {
      this.invalidateCheckpointsFrom(this.renderedCount + 1);
    }
    if (this.liveCompositeTarget === 'over') {
      this.hasOverPaint = true;
    }
    this.scratchCtx.clearRect(0, 0, width, height);
    this.hasNonPureMaskPaint = true;
    this.finishInteractiveCommit();
  }

  beginLiveEraser(): void {
    this.beginLiveCompositeStroke('both');
  }

  applyLiveTranslucentEraser(opacity: number): void {
    this.applyLiveCompositeStroke('destination-out', opacity);
  }

  cancelLiveEraser(): void {
    this.cancelLiveCompositeStroke();
  }

  finishLiveEraser(): void {
    this.finishLiveCompositeStroke();
  }

  /**
   * Commits an already-drawn live stroke on `scratchCanvas` directly onto `paintCanvas`
   * (or `overPaintCanvas` when `paintOverLines` is true) in a single GPU drawImage call.
   */
  commitLiveScratchStroke(
    tool: StrokeTool,
    opacity: number,
    color?: string,
    paintOverLines = false,
  ): void {
    const { width, height } = this.lineArt;
    this.prepareInteractiveCommit(
      this.paintCanvas,
      this.hasOverPaint ? this.overPaintCanvas : null,
    );
    if (tool === StrokeTool.ERASER) {
      if (this.hasOverPaint) {
        this.overPaintCtx.save();
        this.overPaintCtx.globalCompositeOperation = 'destination-out';
        this.overPaintCtx.globalAlpha = clampOpOpacity(opacity);
        this.overPaintCtx.drawImage(this.scratchCanvas, 0, 0);
        this.overPaintCtx.restore();
      }
      compositeScratchStroke(
        this.paintCtx,
        this.scratchCanvas,
        this.scratchCtx,
        tool,
        opacity,
        width,
        height,
        color,
      );
    } else if (paintOverLines) {
      compositeScratchStroke(
        this.overPaintCtx,
        this.scratchCanvas,
        this.scratchCtx,
        tool,
        opacity,
        width,
        height,
        color,
      );
      this.hasOverPaint = true;
    } else {
      compositeScratchStroke(
        this.paintCtx,
        this.scratchCanvas,
        this.scratchCtx,
        tool,
        opacity,
        width,
        height,
        color,
      );
    }
    this.hasNonPureMaskPaint = true;
    this.finishInteractiveCommit();
  }

  /**
   * Advances a single replay playback step on `paintCanvas` without allocating/copying rolling
   * per-step recent snapshots (saving only coarse `CHECKPOINT_INTERVAL` checkpoints for fast
   * backward scrubbing) and reusing an already-clean `scratchCanvas`.
   */
  applyReplayStep(op: DrawingOperation): boolean {
    const prevStep = this.renderedCount;
    const nextStep = prevStep + 1;
    if (prevStep > 0 && prevStep % CHECKPOINT_INTERVAL === 0 && !this.checkpoints.has(prevStep)) {
      this.checkpoints.save(
        prevStep,
        this.paintCanvas,
        nextStep,
        this.hasOverPaint ? this.overPaintCanvas : null,
      );
    }
    const applied = this.applyOperation(op, false, true);
    this.renderedCount = nextStep;
    this.lastRenderStats = {
      startIdx: prevStep,
      target: nextStep,
      replayedOps: applied ? 1 : 0,
      restoredFrom: 'paint',
    };
    return applied;
  }

  /**
   * Bounding-box region of the most recent successful fill (alpha > 0 marks filled pixels).
   * Lets interactive drag-to-fill skip regions it already painted during the same gesture.
   */
  lastAppliedFillRegion: FloodFillResult | null = null;

  /**
   * Applies a single FillOperation or StrokeOperation directly onto `paintCanvas`.
   */
  applyOperation(op: DrawingOperation, advanceCount = false, scratchClean = false): boolean {
    const { width, height, boundaryMask } = this.lineArt;

    if (op.action.case === 'fill') {
      const fill = op.action.value;
      const px = fill.x * width;
      const py = fill.y * height;
      if (!isWithinCanvasBounds(px, py, width, height)) {
        return false;
      }
      const region = computeArtworkFillRegion(
        this.paintCtx,
        width,
        height,
        px,
        py,
        fill.color,
        fill.dynamicBoundary,
        this.hasNonPureMaskPaint,
        boundaryMask,
        !advanceCount,
      );
      if (!region) return false;

      if (advanceCount) {
        this.prepareInteractiveCommit(this.paintCanvas);
      }

      const alpha = clampOpOpacity(fill.opacity);
      compositeFloodFillRegion(
        this.paintCtx,
        this.scratchCanvas,
        this.scratchCtx,
        region,
        alpha,
        width,
        height,
      );

      if (fill.dynamicBoundary || alpha < MIN_SOURCE_OVER_FILL_OPACITY) {
        this.hasNonPureMaskPaint = true;
      }

      if (advanceCount) {
        this.finishInteractiveCommit();
      }
      this.lastAppliedFillRegion = region;
      return true;
    }

    if (op.action.case === 'stroke') {
      const stroke = op.action.value;
      if (advanceCount) {
        this.prepareInteractiveCommit(this.paintCanvas);
      }

      if (!scratchClean) {
        this.scratchCtx.clearRect(0, 0, width, height);
      }

      if (isDirectBlendStrokeTool(stroke.tool)) {
        const useOver = Boolean(stroke.paintOverLines);
        const targetCanvas = useOver ? this.overPaintCanvas : this.paintCanvas;
        const targetCtx = useOver ? this.overPaintCtx : this.paintCtx;

        if (stroke.clipToRegion && !useOver && boundaryMask && stroke.points.length > 0) {
          const start = stroke.points[0];
          const region = computeRegionClipMask(
            boundaryMask,
            width,
            height,
            start.x * width,
            start.y * height,
          );
          if (region) {
            const maskCanvas = createRegionMaskCanvas(region);
            if (maskCanvas) {
              try {
                const { minX, minY, boxWidth, boxHeight } = region;
                this.scratchCtx.drawImage(
                  this.paintCanvas,
                  minX,
                  minY,
                  boxWidth,
                  boxHeight,
                  minX,
                  minY,
                  boxWidth,
                  boxHeight,
                );
                renderCustomBrushStroke(this.scratchCtx, this.scratchCanvas, stroke, width, height);
                maskCanvasToRegion(this.scratchCtx, maskCanvas, region, width, height);
                this.paintCtx.save();
                this.paintCtx.globalCompositeOperation = 'destination-out';
                this.paintCtx.drawImage(maskCanvas, minX, minY);
                this.paintCtx.globalCompositeOperation = 'source-over';
                this.paintCtx.drawImage(
                  this.scratchCanvas,
                  minX,
                  minY,
                  boxWidth,
                  boxHeight,
                  minX,
                  minY,
                  boxWidth,
                  boxHeight,
                );
                this.paintCtx.restore();
                this.scratchCtx.clearRect(minX, minY, boxWidth, boxHeight);
              } finally {
                releaseMaskCanvas(maskCanvas);
              }
            } else {
              renderCustomBrushStroke(targetCtx, targetCanvas, stroke, width, height);
            }
          } else {
            renderCustomBrushStroke(targetCtx, targetCanvas, stroke, width, height);
          }
        } else {
          renderCustomBrushStroke(targetCtx, targetCanvas, stroke, width, height);
          if (useOver) {
            this.hasOverPaint = true;
          }
        }

        this.hasNonPureMaskPaint = true;
        if (advanceCount) {
          this.finishInteractiveCommit();
        }
        return true;
      }

      let bounds = renderStrokeToScratch(this.scratchCtx, stroke, width, height);
      if (bounds) {
        if (stroke.clipToRegion && !stroke.paintOverLines && boundaryMask && stroke.points.length > 0) {
          const start = stroke.points[0];
          const region = computeRegionClipMask(
            boundaryMask,
            width,
            height,
            start.x * width,
            start.y * height,
          );
          if (region) {
            const maskCanvas = createRegionMaskCanvas(region);
            if (maskCanvas) {
              try {
                maskCanvasToRegion(this.scratchCtx, maskCanvas, region, width, height);
                const ix0 = Math.max(bounds.x, region.minX);
                const iy0 = Math.max(bounds.y, region.minY);
                const ix1 = Math.min(bounds.x + bounds.w, region.minX + region.boxWidth);
                const iy1 = Math.min(bounds.y + bounds.h, region.minY + region.boxHeight);
                bounds = ix1 > ix0 && iy1 > iy0 ? { x: ix0, y: iy0, w: ix1 - ix0, h: iy1 - iy0 } : null;
              } finally {
                releaseMaskCanvas(maskCanvas);
              }
            }
          }
        }
        if (bounds) {
          if (stroke.tool === StrokeTool.ERASER) {
            if (this.hasOverPaint) {
              this.overPaintCtx.save();
              this.overPaintCtx.globalCompositeOperation = 'destination-out';
              this.overPaintCtx.globalAlpha = clampOpOpacity(stroke.opacity);
              this.overPaintCtx.drawImage(
                this.scratchCanvas,
                bounds.x,
                bounds.y,
                bounds.w,
                bounds.h,
                bounds.x,
                bounds.y,
                bounds.w,
                bounds.h,
              );
              this.overPaintCtx.restore();
            }
            compositeScratchStroke(
              this.paintCtx,
              this.scratchCanvas,
              this.scratchCtx,
              stroke.tool,
              stroke.opacity,
              width,
              height,
              stroke.color,
              bounds,
            );
          } else if (stroke.paintOverLines) {
            compositeScratchStroke(
              this.overPaintCtx,
              this.scratchCanvas,
              this.scratchCtx,
              stroke.tool,
              stroke.opacity,
              width,
              height,
              stroke.color,
              bounds,
            );
            this.hasOverPaint = true;
          } else {
            compositeScratchStroke(
              this.paintCtx,
              this.scratchCanvas,
              this.scratchCtx,
              stroke.tool,
              stroke.opacity,
              width,
              height,
              stroke.color,
              bounds,
            );
          }
        }
      }

      this.hasNonPureMaskPaint = true;

      if (advanceCount) {
        this.finishInteractiveCommit();
      }
      return true;
    }

    return false;
  }

  /**
   * Draws an intermediate progressive preview frame from the render worker onto `paintCanvas`
   * without mutating `renderedCount` or checkpoints. Closes `bitmap` immediately.
   */
  applyPreviewBitmap(bitmap: ImageBitmap): void {
    try {
      blitCopy(this.paintCtx, bitmap);
      this.hasPartialPreview = true;
    } finally {
      bitmap.close();
    }
  }

  /**
   * Commits a finished off-main-thread render bitmap onto `paintCanvas`, updates `renderedCount`,
   * and populates tail GPU checkpoints and recent snapshots so immediate Undo/Redo stays instant.
   * Closes all bitmaps.
   */
  applyRenderedBitmap(
    bitmap: ImageBitmap,
    target: number,
    checkpoints?: readonly WorkerCheckpointSnapshot[],
    operations?: readonly DrawingOperation[],
  ): void {
    try {
      blitCopy(this.paintCtx, bitmap);
    } finally {
      bitmap.close();
    }
    if (this._overPaintCtx) {
      this._overPaintCtx.clearRect(0, 0, this.lineArt.width, this.lineArt.height);
    }
    this.hasOverPaint = false;

    if (checkpoints && checkpoints.length > 0) {
      for (const cp of checkpoints) {
        try {
          if (cp.step > 0 && cp.step < target) {
            if (cp.isBaseSnapshot && !cp.tier) {
              if (!this.checkpoints.has(cp.step)) {
                this.saveBaseSnapshot(cp.step, cp.bitmap, null);
              }
              continue;
            }
            const tier =
              cp.tier ??
              (cp.step % CHECKPOINT_INTERVAL === 0
                ? 'deep'
                : cp.step % NEAR_CHECKPOINT_INTERVAL === 0
                  ? 'near'
                  : 'recent');
            if (tier === 'deep') {
              if (!this.checkpoints.has(cp.step)) {
                this.nearCheckpoints.delete(cp.step);
                this.recentSnapshots.delete(cp.step);
                this.checkpoints.save(cp.step, cp.bitmap, target);
              }
              if (cp.isBaseSnapshot && this.baseSnapshot && this.baseSnapshot.step < cp.step) {
                this.releaseBaseSnapshot();
              }
            } else if (tier === 'near') {
              if (!this.checkpoints.has(cp.step) && !this.nearCheckpoints.has(cp.step)) {
                this.recentSnapshots.delete(cp.step);
                this.nearCheckpoints.save(cp.step, cp.bitmap, target);
              }
            } else if (!this.checkpoints.has(cp.step) && !this.nearCheckpoints.has(cp.step)) {
              this.recentSnapshots.save(cp.step, cp.bitmap, target);
            }
          }
        } finally {
          cp.bitmap.close();
        }
      }
    }

    this.renderedCount = target;
    this.hasPartialPreview = false;
    this.hasNonPureMaskPaint = operations ? hasNonPureMaskOps(operations, target) : true;
  }

  /**
   * Hydrates `paintCanvas` directly from a cached lossless paint-layer snapshot
   * (stored in IndexedDB), skipping full operation replay on open while keeping
   * Undo/Redo and subsequent interactive strokes deterministic.
   */
  hydrateFromPaintSnapshot(
    source: CanvasImageSource,
    target: number,
    operations: readonly DrawingOperation[],
    overSource?: CanvasImageSource | null,
    baseSeed?: {
      source: CanvasImageSource;
      step: number;
      overSource?: CanvasImageSource | null;
    } | null,
  ): void {
    this.releaseCheckpoints();
    this.paintCtx.save();
    this.paintCtx.globalCompositeOperation = 'copy';
    this.paintCtx.globalAlpha = 1;
    this.paintCtx.drawImage(source, 0, 0, this.lineArt.width, this.lineArt.height);
    this.paintCtx.restore();
    if (overSource) {
      const { ctx: oCtx } = this.ensureOverPaintLayer();
      oCtx.save();
      oCtx.globalCompositeOperation = 'copy';
      oCtx.globalAlpha = 1;
      oCtx.drawImage(overSource, 0, 0, this.lineArt.width, this.lineArt.height);
      oCtx.restore();
      this.hasOverPaint = true;
    } else {
      if (this._overPaintCtx) {
        this._overPaintCtx.clearRect(0, 0, this.lineArt.width, this.lineArt.height);
      }
      this.hasOverPaint = false;
    }
    this.renderedCount = target;
    this.hasPartialPreview = false;
    this.hasNonPureMaskPaint = hasNonPureMaskOps(operations, target);
    if (baseSeed && baseSeed.step > 0 && baseSeed.step < target) {
      this.saveBaseSnapshot(baseSeed.step, baseSeed.source, baseSeed.overSource ?? null);
    } else if (target > 0) {
      this.saveBaseSnapshot(
        target,
        this.paintCanvas,
        this.hasOverPaint ? this.overPaintCanvas : null,
      );
    }
    this.lastRenderStats = {
      startIdx: target,
      target,
      replayedOps: 0,
      restoredFrom: 'paint',
    };
  }

  /**
   * Displays a provisional last-saved snapshot image (e.g. the saved PNG file or cached snapshot)
   * at `cursor` so the user can view and continue drawing immediately while an offscreen shadow
   * engine reconstructs the authoritative layers and undo checkpoints in the background.
   * Deliberately leaves `baseSnapshot` empty so provisional pixels are never persisted to renderCache.
   */
  seedProvisionalSnapshot(
    source: CanvasImageSource,
    cursor: number,
    operations: readonly DrawingOperation[],
    overSource?: CanvasImageSource | null,
  ): void {
    this.releaseCheckpoints();
    this.paintCtx.save();
    this.paintCtx.globalCompositeOperation = 'copy';
    this.paintCtx.globalAlpha = 1;
    this.paintCtx.drawImage(source, 0, 0, this.lineArt.width, this.lineArt.height);
    this.paintCtx.restore();
    if (overSource) {
      const { ctx: oCtx } = this.ensureOverPaintLayer();
      oCtx.save();
      oCtx.globalCompositeOperation = 'copy';
      oCtx.globalAlpha = 1;
      oCtx.drawImage(overSource, 0, 0, this.lineArt.width, this.lineArt.height);
      oCtx.restore();
      this.hasOverPaint = true;
    } else {
      if (this._overPaintCtx) {
        this._overPaintCtx.clearRect(0, 0, this.lineArt.width, this.lineArt.height);
      }
      this.hasOverPaint = false;
    }
    this.renderedCount = cursor;
    this.hasPartialPreview = true;
    this.hasNonPureMaskPaint = hasNonPureMaskOps(operations, cursor);
    this.lastRenderStats = {
      startIdx: cursor,
      target: cursor,
      replayedOps: 0,
      restoredFrom: 'paint',
    };
  }

  /**
   * Atomically swaps the visible paint layers and all checkpoint/base caches from a finished
   * offscreen shadow `ArtworkEngine`, then disposes the shadow engine's remaining shell canvases.
   */
  adoptAuthoritativeStateFrom(shadow: ArtworkEngine): void {
    blitCopy(this.paintCtx, shadow.paintCanvas);
    if (shadow.hasOverPaint && shadow._overPaintCanvas) {
      const { ctx: oCtx } = this.ensureOverPaintLayer();
      blitCopy(oCtx, shadow._overPaintCanvas);
      this.hasOverPaint = true;
    } else {
      if (this._overPaintCtx) {
        this._overPaintCtx.clearRect(0, 0, this.lineArt.width, this.lineArt.height);
      }
      this.hasOverPaint = false;
    }
    this.checkpoints.adoptFrom(shadow.checkpoints);
    this.nearCheckpoints.adoptFrom(shadow.nearCheckpoints);
    this.recentSnapshots.adoptFrom(shadow.recentSnapshots);
    this.releaseBaseSnapshot();
    this.baseSnapshot = shadow.baseSnapshot;
    shadow.baseSnapshot = null;
    this.renderedCount = shadow.renderedCount;
    this.hasPartialPreview = shadow.hasPartialPreview;
    this.hasNonPureMaskPaint = shadow.hasNonPureMaskPaint;
    this.lastRenderStats = { ...shadow.lastRenderStats };
    shadow.dispose();
  }

  private planRenderStart(
    operationsLength: number,
    cursor: number,
    forceFull: boolean,
    preserveCurrentOnBackward = true,
  ): {
    target: number;
    startIdx: number;
    initialCanvas?: HTMLCanvasElement;
    initialOverCanvas?: HTMLCanvasElement | null;
    restoredFrom: RenderRestoreSource;
    isNoOp: boolean;
  } {
    const target = Math.max(0, Math.min(cursor, operationsLength));

    if (!forceFull && !this.hasPartialPreview && target === this.renderedCount) {
      this.lastRenderStats = {
        startIdx: target,
        target,
        replayedOps: 0,
        restoredFrom: 'paint',
      };
      return { target, startIdx: target, restoredFrom: 'paint', isNoOp: true };
    }

    if (forceFull) {
      this.releaseCheckpoints();
      this.hasNonPureMaskPaint = false;
      this.hasOverPaint = false;
      this.renderedCount = 0;
    } else if (
      preserveCurrentOnBackward &&
      !this.hasPartialPreview &&
      this.renderedCount > 0 &&
      target < this.renderedCount
    ) {
      // Preserve current state in recentSnapshots before stepping backward so immediate Redo is O(1)
      // without ever evicting older deep/near checkpoints.
      if (
        !this.checkpoints.has(this.renderedCount) &&
        !this.nearCheckpoints.has(this.renderedCount)
      ) {
        this.recentSnapshots.save(
          this.renderedCount,
          this.paintCanvas,
          target,
          this.hasOverPaint ? this.overPaintCanvas : null,
        );
      }
    }

    let startIdx = 0;
    let bestCanvas: HTMLCanvasElement | undefined;
    let bestOverCanvas: HTMLCanvasElement | null = null;
    let restoredFrom: RenderRestoreSource = 'none';
    if (!forceFull && !this.hasPartialPreview && target >= this.renderedCount && this.renderedCount > 0) {
      startIdx = this.renderedCount;
      bestCanvas = this.paintCanvas;
      bestOverCanvas = this.hasOverPaint ? this.overPaintCanvas : null;
      restoredFrom = 'paint';
    }

    const bestDeep = this.checkpoints.findBest(target, startIdx);
    if (bestDeep) {
      startIdx = bestDeep.step;
      bestCanvas = bestDeep.paint;
      bestOverCanvas = bestDeep.over;
      restoredFrom = 'deep';
    }
    const bestNear = this.nearCheckpoints.findBest(target, startIdx);
    if (bestNear) {
      startIdx = bestNear.step;
      bestCanvas = bestNear.paint;
      bestOverCanvas = bestNear.over;
      restoredFrom = 'near';
    }
    const bestRecent = this.recentSnapshots.findBest(target, startIdx);
    if (bestRecent) {
      startIdx = bestRecent.step;
      bestCanvas = bestRecent.paint;
      bestOverCanvas = bestRecent.over;
      restoredFrom = 'recent';
    }
    if (
      this.baseSnapshot &&
      this.baseSnapshot.step <= target &&
      this.baseSnapshot.step > startIdx
    ) {
      startIdx = this.baseSnapshot.step;
      bestCanvas = this.baseSnapshot.paint;
      bestOverCanvas = this.baseSnapshot.over;
      restoredFrom = 'deep';
    }
    const bestReplay = this.replayKeyframes.findBest(target, startIdx);
    if (bestReplay) {
      startIdx = bestReplay.step;
      bestCanvas = bestReplay.paint;
      bestOverCanvas = bestReplay.over;
      restoredFrom = 'deep';
    }

    return {
      target,
      startIdx,
      initialCanvas: bestCanvas,
      initialOverCanvas: bestOverCanvas,
      restoredFrom,
      isNoOp: false,
    };
  }

  private computePlannedCheckpointSteps(
    startIdx: number,
    target: number,
    tailSnapshotCount = 0,
    pinnedBaseStep = 0,
  ): Set<number> {
    const steps = new Set<number>();
    const policy = this.buildSnapshotPolicy(tailSnapshotCount);
    for (let step = startIdx + 1; step < target; step++) {
      const tier = classifySnapshotTier(step, target, policy);
      if (tier === 'deep' && !this.checkpoints.has(step)) {
        steps.add(step);
      } else if (tier === 'near' && !this.checkpoints.has(step) && !this.nearCheckpoints.has(step)) {
        steps.add(step);
      } else if (tier === 'recent' && !this.checkpoints.has(step) && !this.nearCheckpoints.has(step)) {
        steps.add(step);
      } else if (
        shouldCaptureBaseSnapshot(step, target, pinnedBaseStep) &&
        !this.checkpoints.has(step) &&
        this.baseSnapshot?.step !== step
      ) {
        steps.add(step);
      }
    }
    return steps;
  }

  private renderUpToFromPlan(
    operations: readonly DrawingOperation[],
    plan: {
      target: number;
      startIdx: number;
      initialCanvas?: HTMLCanvasElement;
      initialOverCanvas?: HTMLCanvasElement | null;
      restoredFrom: RenderRestoreSource;
    },
    skipMask: Uint8Array | null,
    captureCheckpoints = true,
    tailSnapshotCount = 0,
    pinnedBaseStep = 0,
  ): void {
    if (plan.initialCanvas !== this.paintCanvas) {
      this.paintCtx.clearRect(0, 0, this.lineArt.width, this.lineArt.height);
      if (plan.initialCanvas) {
        this.paintCtx.drawImage(plan.initialCanvas, 0, 0);
      }
    }
    if (plan.initialOverCanvas !== this._overPaintCanvas) {
      if (plan.initialOverCanvas) {
        const { ctx: oCtx } = this.ensureOverPaintLayer();
        oCtx.clearRect(0, 0, this.lineArt.width, this.lineArt.height);
        oCtx.drawImage(plan.initialOverCanvas, 0, 0);
      } else if (this._overPaintCtx) {
        this._overPaintCtx.clearRect(0, 0, this.lineArt.width, this.lineArt.height);
      }
    }
    this.hasOverPaint = Boolean(plan.initialOverCanvas);
    this.renderedCount = plan.startIdx;
    this.hasPartialPreview = false;
    this.hasNonPureMaskPaint = hasNonPureMaskOps(operations, plan.startIdx);

    this.scratchCtx.clearRect(0, 0, this.lineArt.width, this.lineArt.height);
    let replayedOps = 0;
    for (let i = plan.startIdx; i < plan.target; i++) {
      if (!skipMask || skipMask[i] !== 1) {
        this.applyOperation(operations[i], false, true);
        replayedOps++;
      }
      const step = i + 1;
      this.renderedCount = step;
      if (captureCheckpoints) {
        this.saveStepSnapshots(step, plan.target, tailSnapshotCount, pinnedBaseStep);
      }
    }
    this.lastRenderStats = {
      startIdx: plan.startIdx,
      target: plan.target,
      replayedOps,
      restoredFrom: plan.restoredFrom,
    };
  }

  /**
   * Replays operations[0..cursor-1] deterministically, using 3-tier GPU canvas checkpoints
   * (deep every 50, near every 15, and rolling recent snapshots) for fast undo/redo.
   */
  renderUpTo(
    operations: readonly DrawingOperation[],
    cursor: number,
    forceFull = false,
    captureCheckpoints = true,
  ): void {
    const plan = this.planRenderStart(operations.length, cursor, forceFull);
    if (plan.isNoOp) {
      return;
    }

    const plannedTailSnapshots =
      captureCheckpoints && shouldCaptureRenderTailSnapshots(operations, plan.startIdx, plan.target)
        ? RENDER_TAIL_SNAPSHOT_COUNT
        : 0;
    const pinnedBaseStep = captureCheckpoints
      ? computePersistedSnapshotTargetStep(plan.target, operations)
      : 0;
    const checkpointSteps = captureCheckpoints
      ? this.computePlannedCheckpointSteps(
          plan.startIdx,
          plan.target,
          plannedTailSnapshots,
          pinnedBaseStep,
        )
      : undefined;
    const skipMask = computeRedundantFillSkipMask(
      operations,
      plan.startIdx,
      plan.target,
      this.lineArt.boundaryMask,
      this.lineArt.width,
      this.lineArt.height,
      checkpointSteps,
    );
    this.renderUpToFromPlan(
      operations,
      plan,
      skipMask,
      captureCheckpoints,
      plannedTailSnapshots,
      pinnedBaseStep,
    );
  }

  /**
   * Replays operations[0..cursor-1] without blocking the main thread on heavy artworks:
   * - Tiny updates and recent snapshot hits run synchronously in <10ms for zero-flicker undo/redo.
   * - Heavy updates run off-main-thread in a Web Worker (`OffscreenCanvas`), falling back to
   *   time-sliced async chunks if Workers or OffscreenCanvas are unavailable.
   * - On same-artwork Undo/Redo (`forceFull: false`), keeps the current canvas visible until the
   *   finished target bitmap swaps in atomically (no blank flash or partial-frame strobing).
   * Resolves to `true` when completed, or `false` if cancelled.
   */
  renderUpToAsync(
    operations: readonly DrawingOperation[],
    cursor: number,
    options?: {
      forceFull?: boolean;
      captureCheckpoints?: boolean;
      allowPreviews?: boolean;
      maskKey?: string;
      onProgress?: (completed: number, total: number) => void;
    },
  ): AsyncRenderHandle<boolean> {
    const forceFull = options?.forceFull ?? false;
    const captureCheckpoints = options?.captureCheckpoints ?? true;
    const allowPreviews = options?.allowPreviews ?? captureCheckpoints;
    const plan = this.planRenderStart(operations.length, cursor, forceFull, captureCheckpoints);
    if (plan.isNoOp) {
      return {
        promise: Promise.resolve(true),
        cancel: () => {},
        isAsync: false,
        startIdx: plan.startIdx,
      };
    }

    const plannedTailSnapshots =
      captureCheckpoints && shouldCaptureRenderTailSnapshots(operations, plan.startIdx, plan.target)
        ? RENDER_TAIL_SNAPSHOT_COUNT
        : 0;
    const pinnedBaseStep = captureCheckpoints
      ? computePersistedSnapshotTargetStep(plan.target, operations)
      : 0;
    const checkpointSteps = captureCheckpoints
      ? this.computePlannedCheckpointSteps(
          plan.startIdx,
          plan.target,
          plannedTailSnapshots,
          pinnedBaseStep,
        )
      : undefined;
    const skipMask = computeRedundantFillSkipMask(
      operations,
      plan.startIdx,
      plan.target,
      this.lineArt.boundaryMask,
      this.lineArt.width,
      this.lineArt.height,
      checkpointSteps,
    );

    if (
      plan.target === 0 ||
      plan.startIdx === plan.target ||
      !shouldUseAsyncRender(operations, plan.startIdx, plan.target, skipMask)
    ) {
      this.renderUpToFromPlan(
        operations,
        plan,
        skipMask,
        captureCheckpoints,
        plannedTailSnapshots,
        pinnedBaseStep,
      );
      return {
        promise: Promise.resolve(true),
        cancel: () => {},
        isAsync: false,
        startIdx: plan.startIdx,
      };
    }

    let cancelled = false;
    let activeCancel: (hard?: boolean) => void = () => {
      cancelled = true;
    };

    const runTimeSlicedFallback = (
      startIdx: number,
      target: number,
      initialCanvas?: HTMLCanvasElement,
      initialOverCanvas?: HTMLCanvasElement | null,
      restoredFrom: RenderRestoreSource = plan.restoredFrom,
    ): Promise<boolean> =>
      new Promise<boolean>((resolve) => {
        if (cancelled) {
          resolve(false);
          return;
        }
        if (initialCanvas !== this.paintCanvas) {
          this.paintCtx.clearRect(0, 0, this.lineArt.width, this.lineArt.height);
          if (initialCanvas) {
            this.paintCtx.drawImage(initialCanvas, 0, 0);
          }
        }
        if (initialOverCanvas !== this._overPaintCanvas) {
          if (initialOverCanvas) {
            const { ctx: oCtx } = this.ensureOverPaintLayer();
            oCtx.clearRect(0, 0, this.lineArt.width, this.lineArt.height);
            oCtx.drawImage(initialOverCanvas, 0, 0);
          } else if (this._overPaintCtx) {
            this._overPaintCtx.clearRect(0, 0, this.lineArt.width, this.lineArt.height);
          }
        }
        this.hasOverPaint = Boolean(initialOverCanvas);
        this.renderedCount = startIdx;
        this.hasPartialPreview = true;
        this.hasNonPureMaskPaint = hasNonPureMaskOps(operations, startIdx);

        this.scratchCtx.clearRect(0, 0, this.lineArt.width, this.lineArt.height);
        let i = startIdx;
        let replayedOps = 0;
        let timer: ReturnType<typeof setTimeout> | null = null;
        activeCancel = () => {
          cancelled = true;
          if (timer !== null) {
            clearTimeout(timer);
            timer = null;
          }
          resolve(false);
        };

        const step = () => {
          timer = null;
          if (cancelled) {
            resolve(false);
            return;
          }
          try {
            const sliceStart = performance.now();
            while (i < target) {
              if (!skipMask || skipMask[i] !== 1) {
                this.applyOperation(operations[i], false, true);
                replayedOps++;
              }
              i++;
              this.renderedCount = i;
              if (captureCheckpoints) {
                this.saveStepSnapshots(i, target, plannedTailSnapshots, pinnedBaseStep);
              }
              if (performance.now() - sliceStart >= FALLBACK_SLICE_BUDGET_MS) {
                break;
              }
            }
            options?.onProgress?.(i, target);
            if (i < target) {
              timer = setTimeout(step, 0);
            } else {
              this.hasPartialPreview = false;
              this.lastRenderStats = {
                startIdx,
                target,
                replayedOps,
                restoredFrom,
              };
              resolve(true);
            }
          } catch (err) {
            reportAppError('Canvas render', err);
            // Keep hasPartialPreview = true: paintCanvas only reached step `i` with skipMask applied
            this.hasPartialPreview = true;
            resolve(false);
          }
        };

        // Defer initial progress callback past handle creation so callers referencing `handle`
        // inside `onProgress` never hit a temporal dead zone (TDZ) ReferenceError.
        timer = setTimeout(() => {
          if (cancelled) {
            resolve(false);
            return;
          }
          options?.onProgress?.(startIdx, target);
          step();
        }, 0);
      });

    // Clear stale canvas immediately only when loading a new artwork so old artwork never lingers.
    // On same-artwork Undo/Redo, keep the current canvas visible until either a long-running
    // render emits a periodic preview frame (~900ms) or the final bitmap swaps in atomically.
    if (forceFull && plan.startIdx === 0) {
      this.paintCtx.clearRect(0, 0, this.lineArt.width, this.lineArt.height);
      if (this._overPaintCtx) {
        this._overPaintCtx.clearRect(0, 0, this.lineArt.width, this.lineArt.height);
      }
      this.hasOverPaint = false;
      this.hasPartialPreview = true;
    }

    const needsOverLayer =
      Boolean(plan.initialOverCanvas) ||
      this.hasOverPaint ||
      hasPaintOverLineOps(operations, plan.target);

    let previewApplied = false;
    const workerJob = needsOverLayer
      ? null
      : artworkRenderWorker.startRender({
          width: this.lineArt.width,
          height: this.lineArt.height,
          operations,
          startIdx: plan.startIdx,
          target: plan.target,
          checkpointInterval: CHECKPOINT_INTERVAL,
          maxCheckpoints: captureCheckpoints ? MAX_CHECKPOINTS : 0,
          nearCheckpointInterval: NEAR_CHECKPOINT_INTERVAL,
          maxNearCheckpoints: captureCheckpoints ? MAX_NEAR_CHECKPOINTS : 0,
          tailSnapshotCount: plannedTailSnapshots,
          pinnedBaseStep,
          allowPreviews,
          initialHasNonPureMaskPaint: hasNonPureMaskOps(operations, plan.startIdx),
          skipMask,
          initialCanvas: plan.initialCanvas,
          maskKey: options?.maskKey,
          boundaryMask: this.lineArt.boundaryMask,
          onProgress: (update) => {
            if (cancelled) {
              update.previewBitmap?.close();
              return;
            }
            if (update.previewBitmap) {
              previewApplied = true;
              this.applyPreviewBitmap(update.previewBitmap);
            }
            options?.onProgress?.(update.completed, update.total);
          },
        });

    if (!workerJob) {
      const promise = runTimeSlicedFallback(
        plan.startIdx,
        plan.target,
        plan.initialCanvas,
        plan.initialOverCanvas,
      );
      return {
        promise,
        cancel: (hard?: boolean) => activeCancel(hard),
        isAsync: true,
        startIdx: plan.startIdx,
      };
    }

    activeCancel = (hard?: boolean) => {
      cancelled = true;
      workerJob.cancel(hard);
    };

    const promise = workerJob.promise
      .then((result) => {
        if (cancelled || !result) {
          if (result) {
            result.bitmap.close();
            for (const cp of result.checkpoints) cp.bitmap.close();
          }
          return false;
        }
        let replayedOps = 0;
        for (let idx = plan.startIdx; idx < plan.target; idx++) {
          if (!skipMask || skipMask[idx] !== 1) replayedOps++;
        }
        this.applyRenderedBitmap(result.bitmap, plan.target, result.checkpoints, operations);
        this.lastRenderStats = {
          startIdx: plan.startIdx,
          target: plan.target,
          replayedOps,
          restoredFrom: plan.restoredFrom,
        };
        options?.onProgress?.(plan.target, plan.target);
        return true;
      })
      .catch(() => {
        if (cancelled) return false;
        // If a progressive preview overwrote `paintCanvas` in place, re-plan from an unmodified
        // checkpoint (or step 0) instead of replaying `[startIdx..target)` on top of preview pixels.
        if (previewApplied && plan.initialCanvas === this.paintCanvas) {
          this.hasPartialPreview = true;
          const safePlan = this.planRenderStart(operations.length, cursor, false);
          return runTimeSlicedFallback(
            safePlan.startIdx,
            safePlan.target,
            safePlan.initialCanvas,
            safePlan.initialOverCanvas,
            safePlan.restoredFrom,
          );
        }
        return runTimeSlicedFallback(
          plan.startIdx,
          plan.target,
          plan.initialCanvas,
          plan.initialOverCanvas,
          plan.restoredFrom,
        );
      });

    return {
      promise,
      cancel: (hard?: boolean) => activeCancel(hard),
      isAsync: true,
      startIdx: plan.startIdx,
    };
  }

  /**
   * Composites paper white + under-lines paint + line art/trace guide + over-lines paint
   * onto a target canvas for PNG export.
   */
  compositeForExport(
    targetCtx: CanvasRenderingContext2D,
    options?: {
      traceMode?: boolean;
      guideOpacity?: number;
      guideStrokeDelta?: number;
    },
  ): void {
    const { width, height, lineOverlayCanvas } = this.lineArt;
    const traceMode = options?.traceMode ?? false;
    const guideOpacity = Math.max(0, Math.min(1, options?.guideOpacity ?? 0.28));
    const guideStrokeDelta = options?.guideStrokeDelta ?? 0;

    targetCtx.save();
    targetCtx.globalCompositeOperation = 'source-over';
    targetCtx.globalAlpha = 1;
    targetCtx.fillStyle = '#FFFFFF';
    targetCtx.fillRect(0, 0, width, height);

    if (traceMode && guideOpacity > 0.005) {
      targetCtx.save();
      targetCtx.globalAlpha = guideOpacity;
      targetCtx.drawImage(getAdjustedTraceGuideCanvas(this.lineArt, guideStrokeDelta), 0, 0);
      targetCtx.restore();
    }

    targetCtx.drawImage(this.paintCanvas, 0, 0);

    if (!traceMode) {
      targetCtx.drawImage(lineOverlayCanvas, 0, 0);
    }

    if (this.hasOverPaint) {
      targetCtx.drawImage(this.overPaintCanvas, 0, 0);
    }
    targetCtx.restore();
  }

  /**
   * Captures a compact JPEG data URL thumbnail directly from the live GPU paint layers.
   */
  captureThumbnailDataUrl(options?: {
    maxDim?: number;
    traceMode?: boolean;
    cursor?: number;
  }): string | null {
    const { width, height } = this.lineArt;
    const maxDim = options?.maxDim ?? 720;
    const traceMode = options?.traceMode ?? false;
    const cursor = options?.cursor ?? this.renderedCount;
    const { tw, th } = computeThumbDimensions(width, height, maxDim);

    const thumb = document.createElement('canvas');
    thumb.width = tw;
    thumb.height = th;
    const ctx = thumb.getContext('2d');
    if (!ctx) return null;

    compositeThumbnail(
      ctx,
      this.lineArt,
      this.paintCanvas,
      tw,
      th,
      traceMode,
      cursor,
      this.hasOverPaint ? this.overPaintCanvas : null,
    );

    try {
      return thumb.toDataURL('image/jpeg', 0.9);
    } catch {
      return null;
    } finally {
      releaseCanvas(thumb);
    }
  }

  /**
   * Samples the visible composited color at canonical pixel (x, y) for the Eyedropper tool.
   */
  sampleColorAt(x: number, y: number): string {
    const px = Math.max(0, Math.min(this.lineArt.width - 1, Math.floor(x)));
    const py = Math.max(0, Math.min(this.lineArt.height - 1, Math.floor(y)));
    const baseData = this.paintCtx.getImageData(px, py, 1, 1).data;
    let r = 255;
    let g = 255;
    let b = 255;
    if (baseData[3] >= 10) {
      const a = baseData[3] / 255;
      r = baseData[0] * a + r * (1 - a);
      g = baseData[1] * a + g * (1 - a);
      b = baseData[2] * a + b * (1 - a);
    }
    if (this.hasOverPaint) {
      const overData = this.overPaintCtx.getImageData(px, py, 1, 1).data;
      if (overData[3] >= 10) {
        const a = overData[3] / 255;
        r = overData[0] * a + r * (1 - a);
        g = overData[1] * a + g * (1 - a);
        b = overData[2] * a + b * (1 - a);
      }
    }
    const toHex = (n: number) => Math.round(n).toString(16).padStart(2, '0').toUpperCase();
    return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
  }
}

/**
 * Renders a small preview canvas of a saved artwork by replaying its protobuf operations log.
 */
export function renderArtworkPreviewCanvas(
  lineArt: PreparedLineArt,
  operations: readonly DrawingOperation[],
  cursor: number,
  maxThumbDim = 720,
  traceMode = false,
): HTMLCanvasElement {
  const engine = new ArtworkEngine(lineArt);
  engine.renderUpTo(operations, cursor, true, false);

  const { tw, th } = computeThumbDimensions(lineArt.width, lineArt.height, maxThumbDim);
  const thumb = document.createElement('canvas');
  thumb.width = tw;
  thumb.height = th;
  const ctx = thumb.getContext('2d');
  if (ctx) {
    compositeThumbnail(
      ctx,
      lineArt,
      engine.paintCanvas,
      tw,
      th,
      traceMode,
      cursor,
      engine.hasOverPaint ? engine.overPaintCanvas : null,
    );
  }
  engine.dispose();
  return thumb;
}

const backgroundPreviewWorker = new ArtworkRenderWorkerClient();
let backgroundPreviewQueue: Promise<void> = Promise.resolve();

function enqueueBackgroundPreview<T>(task: () => Promise<T>): Promise<T> {
  const run = backgroundPreviewQueue.then(task, task);
  backgroundPreviewQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export interface BackgroundSnapshotPersistTarget {
  artworkId: string;
  sheetKey: string;
}

function isHtmlCanvasElement(source: ImageBitmap | HTMLCanvasElement): source is HTMLCanvasElement {
  return typeof HTMLCanvasElement !== 'undefined' && source instanceof HTMLCanvasElement;
}

async function encodeSnapshotSourceToPngBlob(
  source: ImageBitmap | HTMLCanvasElement | null | undefined,
): Promise<Blob | null> {
  if (!source) return null;
  if (isHtmlCanvasElement(source)) {
    return canvasToPngBlob(source);
  }
  return imageBitmapToPngBlob(source);
}

async function persistBackgroundRenderSnapshots(params: {
  target: BackgroundSnapshotPersistTarget;
  width: number;
  height: number;
  operations: readonly DrawingOperation[];
  cursor: number;
  baseStep: number;
  exactPaint: ImageBitmap | HTMLCanvasElement;
  exactOver?: HTMLCanvasElement | null;
  basePaint?: ImageBitmap | HTMLCanvasElement | null;
  baseOver?: HTMLCanvasElement | null;
}): Promise<boolean> {
  const { target, width, height, operations, cursor, baseStep } = params;
  if (!target.artworkId || cursor <= 0 || width <= 0 || height <= 0) return false;

  const hasBase = Boolean(baseStep > 0 && baseStep < cursor && params.basePaint);
  const expectsBaseOver = Boolean(hasBase && params.baseOver);
  const expectsExactOver = Boolean(params.exactOver);

  const [basePngBlob, baseOverPngBlob, exactPngBlob, exactOverPngBlob] = await Promise.all([
    hasBase ? encodeSnapshotSourceToPngBlob(params.basePaint) : Promise.resolve(null),
    expectsBaseOver ? encodeSnapshotSourceToPngBlob(params.baseOver) : Promise.resolve(null),
    encodeSnapshotSourceToPngBlob(params.exactPaint),
    expectsExactOver ? encodeSnapshotSourceToPngBlob(params.exactOver) : Promise.resolve(null),
  ]);

  if (!exactPngBlob || (expectsExactOver && !exactOverPngBlob)) {
    return false;
  }
  const validBase = Boolean(hasBase && basePngBlob && (!expectsBaseOver || baseOverPngBlob));
  const baseFingerprint = validBase
    ? computePaintSnapshotFingerprint({
        sheetKey: target.sheetKey,
        width,
        height,
        operations,
        cursor: baseStep,
      })
    : '';
  const exactFingerprint = computePaintSnapshotFingerprint({
    sheetKey: target.sheetKey,
    width,
    height,
    operations,
    cursor,
  });

  await writePaintSnapshot({
    artworkId: target.artworkId,
    fingerprint: baseFingerprint,
    width,
    height,
    cursor: validBase ? baseStep : 0,
    ...(validBase && basePngBlob ? { pngBlob: basePngBlob } : {}),
    ...(validBase && baseOverPngBlob ? { overPngBlob: baseOverPngBlob } : {}),
    exactCursor: cursor,
    exactFingerprint,
    exactPngBlob,
    ...(exactOverPngBlob ? { exactOverPngBlob } : {}),
    updatedAtMs: Date.now(),
  });
  return true;
}

/**
 * Non-blocking preview/export canvas renderer for heavy artworks (e.g., 1,000-stroke files).
 * - Light artworks run synchronously in <10ms.
 * - Heavy artworks run off-main-thread in a dedicated background render worker (never cancelling
 *   the interactive canvas worker), falling back to time-sliced async chunks if Workers are unavailable.
 * Returns `null` if aborted via `options.signal`.
 */
export function renderArtworkPreviewCanvasAsync(
  lineArt: PreparedLineArt,
  operations: readonly DrawingOperation[],
  cursor: number,
  maxThumbDim = 360,
  traceMode = false,
  options?: {
    maskKey?: string;
    signal?: AbortSignal;
    persistSnapshot?: BackgroundSnapshotPersistTarget;
  },
): Promise<HTMLCanvasElement | null> {
  const clampedCursor = Math.max(0, Math.min(cursor, operations.length));
  if (options?.signal?.aborted) {
    return Promise.resolve(null);
  }

  const skipMask = computeRedundantFillSkipMask(
    operations,
    0,
    clampedCursor,
    lineArt.boundaryMask,
    lineArt.width,
    lineArt.height,
  );

  if (clampedCursor === 0 || !shouldUseAsyncRender(operations, 0, clampedCursor, skipMask)) {
    return Promise.resolve(
      renderArtworkPreviewCanvas(lineArt, operations, clampedCursor, maxThumbDim, traceMode),
    );
  }

  return enqueueBackgroundPreview(async () => {
    const signal = options?.signal;
    if (signal?.aborted) return null;

    const snapshotTarget = options?.persistSnapshot;
    const baseTargetStep = snapshotTarget
      ? computePersistedSnapshotTargetStep(clampedCursor, operations)
      : 0;

    const { tw, th } = computeThumbDimensions(lineArt.width, lineArt.height, maxThumbDim);
    const buildThumbFromSource = (
      source: CanvasImageSource,
      overSource?: CanvasImageSource | null,
    ): HTMLCanvasElement => {
      const thumb = document.createElement('canvas');
      thumb.width = tw;
      thumb.height = th;
      const ctx = thumb.getContext('2d');
      if (ctx) {
        compositeThumbnail(ctx, lineArt, source, tw, th, traceMode, clampedCursor, overSource);
      }
      return thumb;
    };

    const runTimeSlicedFallback = (): Promise<HTMLCanvasElement | null> =>
      new Promise((resolve) => {
        if (signal?.aborted) {
          resolve(null);
          return;
        }
        const engine = new ArtworkEngine(lineArt);
        let i = 0;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const finishAborted = () => {
          if (timer !== null) {
            clearTimeout(timer);
            timer = null;
          }
          engine.dispose();
          resolve(null);
        };
        const onAbort = () => finishAborted();
        signal?.addEventListener('abort', onAbort, { once: true });

        const step = () => {
          timer = null;
          if (signal?.aborted) {
            finishAborted();
            return;
          }
          try {
            const sliceStart = performance.now();
            while (i < clampedCursor) {
              if (!skipMask || skipMask[i] !== 1) {
                engine.applyOperation(operations[i], false);
              }
              i++;
              engine.renderedCount = i;
              if (baseTargetStep > 0 && i === baseTargetStep) {
                engine.saveStepSnapshots(i, clampedCursor, 0, baseTargetStep);
              }
              if (performance.now() - sliceStart >= FALLBACK_SLICE_BUDGET_MS) {
                break;
              }
            }
            if (i < clampedCursor) {
              timer = setTimeout(step, 0);
            } else {
              signal?.removeEventListener('abort', onAbort);
              const thumb = buildThumbFromSource(
                engine.paintCanvas,
                engine.hasOverPaint ? engine.overPaintCanvas : null,
              );
              const persistPromise = snapshotTarget
                ? (() => {
                    const baseCandidate =
                      baseTargetStep > 0
                        ? engine.getPersistedSnapshotCandidate(clampedCursor, operations)
                        : null;
                    return persistBackgroundRenderSnapshots({
                      target: snapshotTarget,
                      width: lineArt.width,
                      height: lineArt.height,
                      operations,
                      cursor: clampedCursor,
                      baseStep: baseCandidate?.step ?? 0,
                      exactPaint: engine.paintCanvas,
                      exactOver: engine.hasOverPaint ? engine.overPaintCanvas : null,
                      basePaint: baseCandidate?.paint ?? null,
                      baseOver: baseCandidate?.over ?? null,
                    }).catch(() => false);
                  })()
                : Promise.resolve(false);
              void persistPromise.finally(() => {
                engine.dispose();
                resolve(thumb);
              });
            }
          } catch {
            signal?.removeEventListener('abort', onAbort);
            engine.dispose();
            resolve(null);
          }
        };

        timer = setTimeout(step, 0);
      });

    const workerJob = hasPaintOverLineOps(operations, clampedCursor)
      ? null
      : backgroundPreviewWorker.startRender({
          width: lineArt.width,
          height: lineArt.height,
          operations,
          startIdx: 0,
          target: clampedCursor,
          checkpointInterval: CHECKPOINT_INTERVAL,
          maxCheckpoints: 0,
          pinnedBaseStep: baseTargetStep,
          tailSnapshotCount: 0,
          allowPreviews: false,
          initialHasNonPureMaskPaint: false,
          skipMask,
          maskKey: options?.maskKey,
          boundaryMask: lineArt.boundaryMask,
        });

    if (!workerJob) {
      return runTimeSlicedFallback();
    }

    const onAbort = () => workerJob.cancel(false);
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const result = await workerJob.promise;
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted || !result) {
        if (result) {
          result.bitmap.close();
          for (const cp of result.checkpoints) cp.bitmap.close();
        }
        return null;
      }
      try {
        if (snapshotTarget) {
          const baseCp =
            baseTargetStep > 0
              ? result.checkpoints.find((cp) => cp.step === baseTargetStep) ?? null
              : null;
          await persistBackgroundRenderSnapshots({
            target: snapshotTarget,
            width: lineArt.width,
            height: lineArt.height,
            operations,
            cursor: clampedCursor,
            baseStep: baseCp?.step ?? 0,
            exactPaint: result.bitmap,
            basePaint: baseCp?.bitmap ?? null,
          }).catch(() => {});
        }
        return buildThumbFromSource(result.bitmap);
      } finally {
        result.bitmap.close();
        for (const cp of result.checkpoints) cp.bitmap.close();
      }
    } catch {
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) return null;
      return runTimeSlicedFallback();
    }
  });
}

/**
 * Off-main-thread background snapshot primer for an artwork.
 * Checks `renderCache` first so already-primed artworks incur zero rendering work;
 * otherwise renders via the dedicated background render worker (never interfering with
 * the interactive canvas worker) and persists both exact-cursor and base undo snapshots.
 */
export async function primeArtworkPaintSnapshotAsync(params: {
  artworkId: string;
  sheetKey: string;
  lineArt: PreparedLineArt;
  operations: readonly DrawingOperation[];
  cursor: number;
  maskKey?: string;
  signal?: AbortSignal;
}): Promise<'primed' | 'already-cached' | 'skipped' | 'aborted'> {
  const { artworkId, sheetKey, lineArt, operations, maskKey, signal } = params;
  const clampedCursor = Math.max(0, Math.min(params.cursor, operations.length));
  if (signal?.aborted) return 'aborted';
  if (!artworkId || clampedCursor <= 0) return 'skipped';

  const skipMask = computeRedundantFillSkipMask(
    operations,
    0,
    clampedCursor,
    lineArt.boundaryMask,
    lineArt.width,
    lineArt.height,
  );
  const baseTargetStep = computePersistedSnapshotTargetStep(clampedCursor, operations);
  const needsAsync = shouldUseAsyncRender(operations, 0, clampedCursor, skipMask);
  if (!needsAsync && baseTargetStep === 0) {
    return 'skipped';
  }

  const existing = await readBasePaintSnapshot({
    artworkId,
    sheetKey,
    width: lineArt.width,
    height: lineArt.height,
    operations,
    cursor: clampedCursor,
  }).catch(() => null);
  if (signal?.aborted) return 'aborted';
  if (
    existing &&
    existing.cursor === clampedCursor &&
    (baseTargetStep === 0 || (existing.baseCursor ?? 0) > 0)
  ) {
    return 'already-cached';
  }

  return enqueueBackgroundPreview(async () => {
    if (signal?.aborted) return 'aborted';

    const target: BackgroundSnapshotPersistTarget = { artworkId, sheetKey };

    const runTimeSlicedFallback = (): Promise<'primed' | 'skipped' | 'aborted'> =>
      new Promise((resolve) => {
        if (signal?.aborted) {
          resolve('aborted');
          return;
        }
        const engine = new ArtworkEngine(lineArt);
        let i = 0;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const finishAborted = () => {
          if (timer !== null) {
            clearTimeout(timer);
            timer = null;
          }
          engine.dispose();
          resolve('aborted');
        };
        const onAbort = () => finishAborted();
        signal?.addEventListener('abort', onAbort, { once: true });

        const step = () => {
          timer = null;
          if (signal?.aborted) {
            finishAborted();
            return;
          }
          try {
            const sliceStart = performance.now();
            while (i < clampedCursor) {
              if (!skipMask || skipMask[i] !== 1) {
                engine.applyOperation(operations[i], false);
              }
              i++;
              engine.renderedCount = i;
              if (baseTargetStep > 0 && i === baseTargetStep) {
                engine.saveStepSnapshots(i, clampedCursor, 0, baseTargetStep);
              }
              if (performance.now() - sliceStart >= FALLBACK_SLICE_BUDGET_MS) {
                break;
              }
            }
            if (i < clampedCursor) {
              timer = setTimeout(step, 0);
            } else {
              signal?.removeEventListener('abort', onAbort);
              const baseCandidate =
                baseTargetStep > 0
                  ? engine.getPersistedSnapshotCandidate(clampedCursor, operations)
                  : null;
              void persistBackgroundRenderSnapshots({
                target,
                width: lineArt.width,
                height: lineArt.height,
                operations,
                cursor: clampedCursor,
                baseStep: baseCandidate?.step ?? 0,
                exactPaint: engine.paintCanvas,
                exactOver: engine.hasOverPaint ? engine.overPaintCanvas : null,
                basePaint: baseCandidate?.paint ?? null,
                baseOver: baseCandidate?.over ?? null,
              })
                .then((ok) => resolve(ok ? 'primed' : 'skipped'))
                .catch(() => resolve('skipped'))
                .finally(() => {
                  engine.dispose();
                });
            }
          } catch {
            signal?.removeEventListener('abort', onAbort);
            engine.dispose();
            resolve('skipped');
          }
        };

        timer = setTimeout(step, 0);
      });

    const workerJob = hasPaintOverLineOps(operations, clampedCursor)
      ? null
      : backgroundPreviewWorker.startRender({
          width: lineArt.width,
          height: lineArt.height,
          operations,
          startIdx: 0,
          target: clampedCursor,
          checkpointInterval: CHECKPOINT_INTERVAL,
          maxCheckpoints: 0,
          pinnedBaseStep: baseTargetStep,
          tailSnapshotCount: 0,
          allowPreviews: false,
          initialHasNonPureMaskPaint: false,
          skipMask,
          maskKey,
          boundaryMask: lineArt.boundaryMask,
        });

    if (!workerJob) {
      return runTimeSlicedFallback();
    }

    const onAbort = () => workerJob.cancel(false);
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const result = await workerJob.promise;
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted || !result) {
        if (result) {
          result.bitmap.close();
          for (const cp of result.checkpoints) cp.bitmap.close();
        }
        return 'aborted';
      }
      try {
        const baseCp =
          baseTargetStep > 0
            ? result.checkpoints.find((cp) => cp.step === baseTargetStep) ?? null
            : null;
        const ok = await persistBackgroundRenderSnapshots({
          target,
          width: lineArt.width,
          height: lineArt.height,
          operations,
          cursor: clampedCursor,
          baseStep: baseCp?.step ?? 0,
          exactPaint: result.bitmap,
          basePaint: baseCp?.bitmap ?? null,
        });
        return ok ? 'primed' : 'skipped';
      } finally {
        result.bitmap.close();
        for (const cp of result.checkpoints) cp.bitmap.close();
      }
    } catch {
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) return 'aborted';
      return runTimeSlicedFallback();
    }
  });
}

export interface ReplayFilmstripFrame {
  step: number;
  dataUrl: string;
}

/**
 * Computes evenly spaced operation step indices from 0 to `total` (inclusive)
 * for generating a compact visual replay filmstrip.
 */
export function computeFilmstripSampleSteps(total: number, maxFrames = 10): number[] {
  const clampedTotal = Math.max(0, Math.floor(total));
  if (clampedTotal === 0) return [0];
  const targetCount = Math.max(2, Math.min(maxFrames, clampedTotal + 1));
  const steps: number[] = [];
  for (let i = 0; i < targetCount; i++) {
    const step = Math.round((i / (targetCount - 1)) * clampedTotal);
    if (steps.length === 0 || steps[steps.length - 1] !== step) {
      steps.push(step);
    }
  }
  if (steps[steps.length - 1] !== clampedTotal) {
    steps.push(clampedTotal);
  }
  return steps;
}

/**
 * Computes evenly spaced full-resolution replay keyframe steps in `1..total` (always including
 * `total` when `total > 0`) so scrubbing anywhere along the Replay timeline or exiting Replay
 * starts from a nearby precomputed snapshot.
 */
export function computeReplayKeyframeSteps(
  total: number,
  maxKeyframes = MAX_REPLAY_KEYFRAMES,
): number[] {
  const clampedTotal = Math.max(0, Math.floor(total));
  if (clampedTotal <= 0 || maxKeyframes <= 0) return [];
  if (clampedTotal <= maxKeyframes) {
    const all: number[] = [];
    for (let s = 1; s <= clampedTotal; s++) all.push(s);
    return all;
  }
  const steps: number[] = [];
  for (let i = 1; i <= maxKeyframes; i++) {
    const step = Math.max(1, Math.min(clampedTotal, Math.round((i / maxKeyframes) * clampedTotal)));
    if (steps.length === 0 || steps[steps.length - 1] !== step) {
      steps.push(step);
    }
  }
  if (steps[steps.length - 1] !== clampedTotal) {
    steps.push(clampedTotal);
  }
  return steps;
}

/**
 * Generates a visual filmstrip of mini snapshots across `operations[0..total-1]`
 * in a single O(N) forward pass, reusing one temporary ArtworkEngine.
 * When `options.targetEngine` is supplied, also populates full-resolution replay keyframes
 * along `1..total` in the same pass for fast scrubbing.
 */
export function renderReplayFilmstrip(
  lineArt: PreparedLineArt,
  operations: readonly DrawingOperation[],
  total: number,
  options?: {
    maxFrames?: number;
    maxKeyframes?: number;
    thumbDim?: number;
    traceMode?: boolean;
    targetEngine?: ArtworkEngine;
  },
): ReplayFilmstripFrame[] {
  const clampedTotal = Math.max(0, Math.min(total, operations.length));
  const sampleSteps = computeFilmstripSampleSteps(clampedTotal, options?.maxFrames ?? 10);
  const keyframeSteps = options?.targetEngine
    ? computeReplayKeyframeSteps(clampedTotal, options.maxKeyframes ?? MAX_REPLAY_KEYFRAMES)
    : [];
  const thumbDim = options?.thumbDim ?? 96;
  const traceMode = options?.traceMode ?? false;

  const engine = new ArtworkEngine(lineArt);
  options?.targetEngine?.clearReplayKeyframes();
  const { tw, th } = computeThumbDimensions(lineArt.width, lineArt.height, thumbDim);

  const thumb = document.createElement('canvas');
  thumb.width = tw;
  thumb.height = th;
  const ctx = thumb.getContext('2d');

  const captureFrame = (step: number): string => {
    if (!ctx) return '';
    compositeThumbnail(
      ctx,
      lineArt,
      engine.paintCanvas,
      tw,
      th,
      traceMode,
      step,
      engine.hasOverPaint ? engine.overPaintCanvas : null,
    );
    return thumb.toDataURL('image/jpeg', 0.72);
  };

  const frames: ReplayFilmstripFrame[] = [];
  let sampleIdx = 0;
  let keyframeIdx = 0;

  if (sampleSteps[sampleIdx] === 0) {
    frames.push({ step: 0, dataUrl: captureFrame(0) });
    sampleIdx += 1;
  }

  for (
    let i = 0;
    i < clampedTotal && (sampleIdx < sampleSteps.length || keyframeIdx < keyframeSteps.length);
    i++
  ) {
    engine.applyOperation(operations[i], false, true);
    const currentStep = i + 1;
    engine.renderedCount = currentStep;
    if (sampleIdx < sampleSteps.length && currentStep === sampleSteps[sampleIdx]) {
      frames.push({ step: currentStep, dataUrl: captureFrame(currentStep) });
      sampleIdx += 1;
    }
    if (keyframeIdx < keyframeSteps.length && currentStep === keyframeSteps[keyframeIdx]) {
      options?.targetEngine?.saveReplayKeyframe(
        currentStep,
        engine.paintCanvas,
        engine.hasOverPaint ? engine.overPaintCanvas : null,
      );
      keyframeIdx += 1;
    }
  }

  releaseCanvas(thumb);
  engine.dispose();
  return frames;
}

/**
 * Generates a visual replay filmstrip off the main thread in the render worker (falling back
 * to time-sliced async rendering when Workers or OffscreenCanvas are unavailable).
 * When `options.targetEngine` is provided, also captures full-resolution replay keyframes
 * during the same pass so scrubbing across the timeline stays fast.
 * Resolves to `null` if cancelled.
 */
export function renderReplayFilmstripAsync(
  lineArt: PreparedLineArt,
  operations: readonly DrawingOperation[],
  total: number,
  options?: {
    maxFrames?: number;
    maxKeyframes?: number;
    thumbDim?: number;
    traceMode?: boolean;
    maskKey?: string;
    targetEngine?: ArtworkEngine;
    onFrame?: (frame: ReplayFilmstripFrame) => void;
    onProgress?: (completed: number, total: number) => void;
  },
): AsyncRenderHandle<ReplayFilmstripFrame[] | null> {
  const clampedTotal = Math.max(0, Math.min(total, operations.length));
  if (!shouldUseAsyncRender(operations, 0, clampedTotal)) {
    const frames = renderReplayFilmstrip(lineArt, operations, clampedTotal, options);
    for (const frame of frames) {
      options?.onFrame?.(frame);
    }
    return {
      promise: Promise.resolve(frames),
      cancel: () => {},
      isAsync: false,
    };
  }

  const sampleSteps = computeFilmstripSampleSteps(clampedTotal, options?.maxFrames ?? 10);
  const targetEngine = options?.targetEngine;
  const keyframeSteps = targetEngine
    ? computeReplayKeyframeSteps(clampedTotal, options?.maxKeyframes ?? MAX_REPLAY_KEYFRAMES)
    : [];
  const thumbDim = options?.thumbDim ?? 96;
  const traceMode = options?.traceMode ?? false;
  const { tw, th } = computeThumbDimensions(lineArt.width, lineArt.height, thumbDim);

  // Clear stale replay keyframes up front so incremental keyframes populate cleanly as they arrive
  targetEngine?.clearReplayKeyframes();

  let cancelled = false;
  let activeCancel: (hard?: boolean) => void = () => {
    cancelled = true;
  };

  const compositePaintThumb = (
    source: CanvasImageSource,
    step: number,
    thumb: HTMLCanvasElement,
    ctx: CanvasRenderingContext2D | null,
    overSource?: CanvasImageSource | null,
  ): string => {
    if (!ctx) return '';
    compositeThumbnail(ctx, lineArt, source, tw, th, traceMode, step, overSource);
    return thumb.toDataURL('image/jpeg', 0.72);
  };

  const runFallback = (): Promise<ReplayFilmstripFrame[] | null> =>
    new Promise((resolve) => {
      if (cancelled) {
        resolve(null);
        return;
      }
      const engine = new ArtworkEngine(lineArt);
      const thumb = document.createElement('canvas');
      thumb.width = tw;
      thumb.height = th;
      const ctx = thumb.getContext('2d');
      const frames: ReplayFilmstripFrame[] = [];
      let sampleIdx = 0;
      let keyframeIdx = 0;

      if (sampleSteps[sampleIdx] === 0) {
        const frame0: ReplayFilmstripFrame = {
          step: 0,
          dataUrl: compositePaintThumb(engine.paintCanvas, 0, thumb, ctx, null),
        };
        frames.push(frame0);
        options?.onFrame?.(frame0);
        sampleIdx++;
      }

      let i = 0;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const cleanup = () => {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        thumb.width = 0;
        thumb.height = 0;
        engine.dispose();
      };

      activeCancel = () => {
        cancelled = true;
        cleanup();
        resolve(null);
      };

      const step = () => {
        timer = null;
        if (cancelled) {
          cleanup();
          resolve(null);
          return;
        }
        const sliceStart = performance.now();
        while (
          i < clampedTotal &&
          (sampleIdx < sampleSteps.length || keyframeIdx < keyframeSteps.length)
        ) {
          engine.applyOperation(operations[i], false, true);
          i++;
          engine.renderedCount = i;
          if (sampleIdx < sampleSteps.length && i === sampleSteps[sampleIdx]) {
            const frame: ReplayFilmstripFrame = {
              step: i,
              dataUrl: compositePaintThumb(
                engine.paintCanvas,
                i,
                thumb,
                ctx,
                engine.hasOverPaint ? engine.overPaintCanvas : null,
              ),
            };
            frames.push(frame);
            options?.onFrame?.(frame);
            sampleIdx++;
          }
          if (keyframeIdx < keyframeSteps.length && i === keyframeSteps[keyframeIdx]) {
            if (targetEngine && !cancelled) {
              targetEngine.saveReplayKeyframe(
                i,
                engine.paintCanvas,
                engine.hasOverPaint ? engine.overPaintCanvas : null,
              );
            }
            keyframeIdx++;
          }
          if (performance.now() - sliceStart >= FALLBACK_SLICE_BUDGET_MS) {
            break;
          }
        }
        options?.onProgress?.(i, clampedTotal);
        if (
          i < clampedTotal &&
          (sampleIdx < sampleSteps.length || keyframeIdx < keyframeSteps.length)
        ) {
          timer = setTimeout(step, 0);
        } else {
          cleanup();
          resolve(frames);
        }
      };

      // Defer initial progress callback past handle creation to avoid caller TDZ ReferenceError.
      timer = setTimeout(() => {
        if (cancelled) {
          cleanup();
          resolve(null);
          return;
        }
        options?.onProgress?.(0, clampedTotal);
        step();
      }, 0);
    });

  let workerThumbCanvas: HTMLCanvasElement | null = null;
  let workerThumbCtx: CanvasRenderingContext2D | null = null;
  const collectedFrames: ReplayFilmstripFrame[] = [];

  const ensureWorkerThumb = (): {
    canvas: HTMLCanvasElement;
    ctx: CanvasRenderingContext2D | null;
  } => {
    if (!workerThumbCanvas) {
      workerThumbCanvas = document.createElement('canvas');
      workerThumbCanvas.width = tw;
      workerThumbCanvas.height = th;
      workerThumbCtx = workerThumbCanvas.getContext('2d');
    }
    return { canvas: workerThumbCanvas, ctx: workerThumbCtx };
  };

  const releaseWorkerThumb = () => {
    if (workerThumbCanvas) {
      releaseCanvas(workerThumbCanvas);
      workerThumbCanvas = null;
      workerThumbCtx = null;
    }
  };

  const ingestWorkerSnapshots = (
    chunkFrames: readonly { step: number; bitmap: ImageBitmap }[],
    chunkKeyframes: readonly { step: number; bitmap: ImageBitmap }[],
  ) => {
    if (cancelled) {
      for (const f of chunkFrames) f.bitmap.close();
      for (const kf of chunkKeyframes) kf.bitmap.close();
      return;
    }
    for (const kf of chunkKeyframes) {
      try {
        if (targetEngine && kf.step > 0) {
          targetEngine.saveReplayKeyframe(kf.step, kf.bitmap, null);
        }
      } finally {
        kf.bitmap.close();
      }
    }
    if (chunkFrames.length > 0) {
      const { canvas, ctx } = ensureWorkerThumb();
      for (const f of chunkFrames) {
        try {
          const frame: ReplayFilmstripFrame = {
            step: f.step,
            dataUrl: compositePaintThumb(f.bitmap, f.step, canvas, ctx),
          };
          collectedFrames.push(frame);
          options?.onFrame?.(frame);
        } finally {
          f.bitmap.close();
        }
      }
    }
  };

  const workerJob = hasPaintOverLineOps(operations, clampedTotal)
    ? null
    : replayFilmstripWorker.startFilmstrip({
        width: lineArt.width,
        height: lineArt.height,
        thumbWidth: tw,
        thumbHeight: th,
        operations,
        total: clampedTotal,
        sampleSteps,
        keyframeSteps,
        maskKey: options?.maskKey,
        boundaryMask: lineArt.boundaryMask,
        onChunk: (chunk) => {
          ingestWorkerSnapshots(chunk.frames, chunk.keyframes);
        },
        onProgress: (u) => {
          if (!cancelled) options?.onProgress?.(u.completed, u.total);
        },
      });

  if (!workerJob) {
    return {
      promise: runFallback(),
      cancel: (hard?: boolean) => activeCancel(hard),
      isAsync: true,
    };
  }

  activeCancel = (hard?: boolean) => {
    cancelled = true;
    workerJob.cancel(hard);
    releaseWorkerThumb();
  };

  const promise = workerJob.promise
    .then((result) => {
      if (cancelled || !result) {
        if (result) {
          for (const f of result.frames) f.bitmap.close();
          for (const kf of result.keyframes) kf.bitmap.close();
        }
        releaseWorkerThumb();
        return null;
      }
      ingestWorkerSnapshots(result.frames, result.keyframes);
      releaseWorkerThumb();
      options?.onProgress?.(clampedTotal, clampedTotal);
      return collectedFrames;
    })
    .catch(() => {
      releaseWorkerThumb();
      if (cancelled) return null;
      return runFallback();
    });

  return {
    promise,
    cancel: (hard?: boolean) => activeCancel(hard),
    isAsync: true,
  };
}
