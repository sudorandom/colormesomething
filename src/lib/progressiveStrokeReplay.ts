import { StrokeTool, type DrawingOperation, type StrokeOperation } from '../gen/coloring/v1/artwork_pb';
import type { ArtworkEngine } from './artworkEngine';
import {
  computeRegionClipMask,
  createRegionMaskCanvas,
  getStrokeCompositeOperation,
  maskCanvasToRegion,
  releaseMaskCanvas,
  type RenderCanvas2D,
} from './artworkOpPrimitives';
import { getBrushRuntimeSpec } from './brushes/runtimeRegistry';
import type { BrushRenderContext, BrushRuntimeSpec, BrushStrokeState } from './brushes/types';
import { hexToRgb, normalizeHex } from './color';
import { clampOpOpacity, type FloodFillResult } from './floodFill';
import {
  advanceInkSpeed,
  createSeededRng,
  INK_DEFAULT_SPEED,
  renderLiveSegmentToScratch,
  type StrokePointLike,
} from './strokeRenderer';

/** Minimum animated stroke duration (ms) below which we fast-path straight to canonical commit. */
export const MIN_PROGRESSIVE_DURATION_MS = 42;
/** Maximum recorded per-segment dtMs counted toward progressive pacing (prevents stalls on pauses). */
const MAX_RECORDED_SEGMENT_DT_MS = 90;
/** Cap on total subdivided points generated for a single progressive preview stroke. */
const MAX_SUBDIVIDED_POINTS = 3200;
/** Cap on point count for full-redraw live brushes (Watercolor / Neon) to stay 60fps during replay. */
const MAX_FULL_REDRAW_LIVE_POINTS = 1200;

export interface ProgressiveStrokePlan {
  /** Subdivided, sanitized stroke points ready for smooth incremental playback. */
  points: StrokePointLike[];
  /** Monotonic normalized progress in [0, 1] corresponding to each point (`cumProgress[0] = 0`, last = 1). */
  cumProgress: Float32Array;
  /** Natural 1x stroke drawing duration in milliseconds (divide by live speed during playback). */
  baseDurationMs: number;
  /** Brief pen-lift pause (ms) after the stroke completes before the next operation starts. */
  pauseAfterMs: number;
  /** Total normalized arc length of the stroke in canvas-width units. */
  totalLength: number;
  /** True when per-point recorded `dtMs` timing was available and blended into pacing. */
  usedRecordedTiming: boolean;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function sanitizeStrokeSize(size: number): number {
  return Number.isFinite(size) ? clamp(size, 0.001, 0.5) : 0.02;
}

function shortestAngleDiffDeg(a: number, b: number): number {
  return ((b - a + 540) % 360) - 180;
}

function lerpRadians(a: number, b: number, t: number): number {
  const diff = Math.atan2(Math.sin(b - a), Math.cos(b - a));
  return a + diff * t;
}

/**
 * Builds a progressive playback plan for `stroke` at numeric replay `speed` (1, 2, 5, 10).
 * Returns `null` when the stroke is too short/fast to benefit from frame-by-frame animation
 * (e.g. a tap dot, a tiny stroke at 10x, or an extreme full-redraw stress stroke).
 */
export function buildProgressiveStrokePlan(
  stroke: StrokeOperation,
  speed: number,
): ProgressiveStrokePlan | null {
  if (!Number.isFinite(speed) || speed <= 0) return null;

  const rawPoints = stroke.points;
  if (!rawPoints || rawPoints.length < 2) return null;

  const spec = getBrushRuntimeSpec(stroke.tool);
  if (
    (stroke.tool === StrokeTool.WATERCOLOR || stroke.tool === StrokeTool.NEON) &&
    rawPoints.length > MAX_FULL_REDRAW_LIVE_POINTS
  ) {
    return null;
  }

  // Collect finite points & measure raw arc length + recorded timing
  const clean: StrokePointLike[] = [];
  let totalLength = 0;
  let totalRecordedDtMs = 0;

  for (let i = 0; i < rawPoints.length; i++) {
    const p = rawPoints[i];
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    const pt: StrokePointLike = {
      x: p.x,
      y: p.y,
      pressure: Number.isFinite(p.pressure) ? p.pressure : 0.65,
      tilt: Number.isFinite(p.tilt) ? p.tilt : 0,
      dtMs: Number.isFinite(p.dtMs) && p.dtMs > 0 ? p.dtMs : 0,
      twist: Number.isFinite(p.twist) ? p.twist : 0,
      azimuth: Number.isFinite(p.azimuth) ? p.azimuth : 0,
    };
    if (clean.length > 0) {
      const prev = clean[clean.length - 1];
      totalLength += Math.hypot(pt.x - prev.x, pt.y - prev.y);
      if (pt.dtMs && pt.dtMs > 0) {
        totalRecordedDtMs += Math.min(MAX_RECORDED_SEGMENT_DT_MS, pt.dtMs);
      }
    }
    clean.push(pt);
  }

  if (clean.length < 2) return null;
  if (totalLength < 0.012 && clean.length < 6) return null;

  const usedRecordedTiming = totalRecordedDtMs >= 60;
  const baseDurationMs = usedRecordedTiming
    ? clamp(Math.round(totalRecordedDtMs * 0.65), 110, 3600)
    : clamp(Math.round(90 + Math.pow(Math.max(0.005, totalLength), 0.68) * 460), 100, 3600);

  if (baseDurationMs / speed < MIN_PROGRESSIVE_DURATION_MS) {
    return null;
  }

  // Subdivide sparse segments (e.g. RDP-simplified straight lines or QuickShapes) so the tip glides smoothly
  const maxSegLen = spec.preserveRawCadence ? 0.045 : 0.014;
  const points: StrokePointLike[] = [clean[0]];
  const budgetLeft = Math.max(0, MAX_SUBDIVIDED_POINTS - clean.length);
  let extraAdded = 0;

  for (let i = 1; i < clean.length; i++) {
    const a = clean[i - 1];
    const b = clean[i];
    const segLen = Math.hypot(b.x - a.x, b.y - a.y);
    if (segLen > maxSegLen && extraAdded < budgetLeft) {
      const desiredSteps = Math.min(48, Math.ceil(segLen / (maxSegLen * 0.85)));
      const steps = Math.min(desiredSteps, 1 + (budgetLeft - extraAdded));
      if (steps > 1) {
        const subDt = (b.dtMs ?? 0) / steps;
        const twA = a.twist ?? 0;
        const twB = b.twist ?? 0;
        const twDiff = shortestAngleDiffDeg(twA, twB);
        const azA = a.azimuth ?? 0;
        const azB = b.azimuth ?? 0;
        for (let s = 1; s < steps; s++) {
          const t = s / steps;
          points.push({
            x: a.x + (b.x - a.x) * t,
            y: a.y + (b.y - a.y) * t,
            pressure: a.pressure + (b.pressure - a.pressure) * t,
            tilt: a.tilt + (b.tilt - a.tilt) * t,
            dtMs: subDt,
            twist: twA + twDiff * t,
            azimuth: lerpRadians(azA, azB, t),
          });
          extraAdded += 1;
        }
        points.push({ ...b, dtMs: subDt });
        continue;
      }
    }
    points.push(b);
  }

  // Compute monotonic normalized cumulative progress in [0, 1]
  const n = points.length;
  const segLens = new Float32Array(n - 1);
  const segDts = new Float32Array(n - 1);
  let sumLen = 0;
  let sumDt = 0;

  for (let i = 0; i < n - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    segLens[i] = len;
    sumLen += len;
    const dt = b.dtMs && b.dtMs > 0 ? Math.min(MAX_RECORDED_SEGMENT_DT_MS, b.dtMs) : 0;
    segDts[i] = dt;
    sumDt += dt;
  }

  const cumProgress = new Float32Array(n);
  cumProgress[0] = 0;
  const useDtBlend = usedRecordedTiming && sumDt > 0;
  let acc = 0;
  for (let i = 0; i < n - 1; i++) {
    const lenFrac = sumLen > 1e-9 ? segLens[i] / sumLen : 1 / (n - 1);
    const weight = useDtBlend ? 0.7 * (segDts[i] / sumDt) + 0.3 * lenFrac : lenFrac;
    acc += weight;
    cumProgress[i + 1] = i === n - 2 ? 1 : Math.min(1, acc);
  }
  cumProgress[n - 1] = 1;

  const pauseAfterMs = Math.max(16, Math.round(55 / speed));

  return {
    points,
    cumProgress,
    baseDurationMs,
    pauseAfterMs,
    totalLength,
    usedRecordedTiming,
  };
}

export interface ProgressiveStrokeSessionOptions {
  /**
   * Visible `<canvas class="canvas-layer-scratch">` element for zero-copy GPU compositing
   * during interactive replay. Omit (or pass `null`) for offscreen video export so partial
   * frames are composited directly into `engine.paintCanvas` / `engine.overPaintCanvas`.
   */
  visibleScratchEl?: HTMLCanvasElement | null;
}

/**
 * Animates a single `StrokeOperation` point-by-point onto an `ArtworkEngine` using the exact
 * live-drawing brush pipeline, then cleanly reverts its preview and commits the canonical
 * deterministic operation on completion so canvas state never drifts from `applyReplayStep`.
 */
export class ProgressiveStrokeSession {
  private readonly engine: ArtworkEngine;
  private readonly op: DrawingOperation;
  private readonly stroke: StrokeOperation;
  readonly plan: ProgressiveStrokePlan;
  private readonly spec: BrushRuntimeSpec;
  private readonly visibleScratchEl: HTMLCanvasElement | null;
  private readonly isEraser: boolean;
  private readonly isDirectBlend: boolean;
  private readonly hasCustomRenderer: boolean;
  private readonly paintOverLines: boolean;
  private readonly compositeOp: GlobalCompositeOperation;
  private readonly opacity: number;
  private readonly size: number;
  private readonly drawColor: string;
  private readonly rgb: { r: number; g: number; b: number };
  private readonly baseDiameterPx: number;
  private readonly usesEngineLiveComposite: boolean;

  private clipRegion: FloodFillResult | null = null;
  private clipMaskCanvas: RenderCanvas2D | null = null;
  private brushState: BrushStrokeState | null = null;
  private rng: () => number;
  private inkSpeed: number = INK_DEFAULT_SPEED;
  private lastDrawnIndex = -1;
  private disposed = false;

  constructor(
    engine: ArtworkEngine,
    op: DrawingOperation,
    plan: ProgressiveStrokePlan,
    options?: ProgressiveStrokeSessionOptions,
  ) {
    if (op.action.case !== 'stroke') {
      throw new Error('ProgressiveStrokeSession requires a StrokeOperation');
    }
    this.engine = engine;
    this.op = op;
    this.stroke = op.action.value;
    this.plan = plan;
    this.visibleScratchEl = options?.visibleScratchEl ?? null;

    const { width, height, boundaryMask } = engine.lineArt;
    const tool = this.stroke.tool;
    this.spec = getBrushRuntimeSpec(tool);
    this.isEraser = tool === StrokeTool.ERASER;
    this.isDirectBlend = this.spec.pipeline === 'direct-blend';
    this.hasCustomRenderer = Boolean(this.spec.renderSegment);
    this.paintOverLines = Boolean(this.stroke.paintOverLines) && !this.isEraser;
    this.opacity = clampOpOpacity(this.stroke.opacity);
    this.size = sanitizeStrokeSize(this.stroke.size);
    this.drawColor = this.spec.usesColor ? normalizeHex(this.stroke.color) : '#000000';
    this.rgb = hexToRgb(this.drawColor);
    this.baseDiameterPx = Math.max(2, this.size * width);
    this.compositeOp = getStrokeCompositeOperation(tool, this.opacity, this.stroke.color);
    this.rng = createSeededRng(this.stroke.seed || 1);

    const naturallyLiveComposite =
      this.isDirectBlend ||
      this.compositeOp === 'destination-out' ||
      this.compositeOp === 'multiply';
    // Offscreen export has no visible scratch layer, so all strokes composite onto paint/over layers
    this.usesEngineLiveComposite = naturallyLiveComposite || !this.visibleScratchEl;

    // Resolve optional Stay-Inside-Lines clip mask from the original stroke start point
    if (this.stroke.clipToRegion && !this.paintOverLines && boundaryMask && plan.points.length > 0) {
      const start = plan.points[0];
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
          this.clipRegion = region;
          this.clipMaskCanvas = maskCanvas;
        }
      }
    }

    if (this.hasCustomRenderer && this.spec.createStrokeState) {
      this.brushState = this.spec.createStrokeState(
        this.stroke.seed || 1,
        this.drawColor,
        this.rgb,
        this.opacity,
        this.size,
        width,
        height,
      );
    }

    if (this.usesEngineLiveComposite) {
      if (this.visibleScratchEl) {
        this.visibleScratchEl.style.opacity = '0';
        this.visibleScratchEl.style.zIndex = '';
      }
      const target: 'under' | 'over' | 'both' = this.isEraser
        ? 'both'
        : this.paintOverLines
          ? 'over'
          : 'under';
      this.engine.beginLiveCompositeStroke(target);
      if (this.isDirectBlend && this.clipRegion && this.clipMaskCanvas) {
        this.engine.prepareLiveDirectBlendRegion(this.clipRegion);
      }
    } else {
      this.engine.scratchCtx.clearRect(0, 0, width, height);
      if (this.visibleScratchEl) {
        this.visibleScratchEl.style.zIndex = this.paintOverLines ? '5' : '';
        this.visibleScratchEl.style.opacity = String(clamp(this.opacity, 0.05, 1));
      }
    }
  }

  private makeBrushRc(
    ctx: CanvasRenderingContext2D,
    sourceCanvas: HTMLCanvasElement | null,
  ): BrushRenderContext {
    const { width, height } = this.engine.lineArt;
    return {
      ctx,
      sourceCanvas,
      width,
      height,
      color: this.drawColor,
      rgb: this.rgb,
      opacity: this.opacity,
      size: this.size,
      baseDiameterPx: this.baseDiameterPx,
      clipRegion: this.clipRegion,
      clipMaskCanvas: this.clipMaskCanvas,
    };
  }

  /**
   * Advances the progressive stroke preview monotonically to normalized `progress` in `[0, 1]`.
   * Returns `true` if any new segment was rendered.
   */
  advanceTo(progress: number): boolean {
    if (this.disposed) return false;
    const pts = this.plan.points;
    const cum = this.plan.cumProgress;
    const lastIdx = pts.length - 1;
    if (lastIdx < 0) return false;

    const clampedProgress = clamp(progress, 0, 1);
    let targetIdx = this.lastDrawnIndex < 0 ? 0 : this.lastDrawnIndex;
    if (clampedProgress >= 1) {
      targetIdx = lastIdx;
    } else {
      while (targetIdx < lastIdx && cum[targetIdx + 1] <= clampedProgress) {
        targetIdx += 1;
      }
    }

    if (targetIdx <= this.lastDrawnIndex) {
      return false;
    }

    const { width, height } = this.engine.lineArt;
    const startFrom = this.lastDrawnIndex;

    if (this.hasCustomRenderer && this.brushState && this.spec.renderSegment) {
      if (this.isDirectBlend) {
        if (this.clipRegion && this.clipMaskCanvas) {
          const rc = this.makeBrushRc(this.engine.scratchCtx, this.engine.scratchCanvas);
          if (startFrom < 0) {
            this.spec.renderSegment(this.brushState, pts[0], pts[0], rc);
            this.lastDrawnIndex = 0;
          }
          while (this.lastDrawnIndex < targetIdx) {
            this.spec.renderSegment(
              this.brushState,
              pts[this.lastDrawnIndex],
              pts[this.lastDrawnIndex + 1],
              rc,
            );
            this.lastDrawnIndex += 1;
          }
          if (this.spec.flushLiveFrame) {
            this.engine.restoreLiveDirectBlendBase();
            this.engine.prepareLiveDirectBlendRegion(this.clipRegion);
            this.spec.flushLiveFrame(this.brushState, rc);
          }
          maskCanvasToRegion(
            this.engine.scratchCtx,
            this.clipMaskCanvas,
            this.clipRegion,
            width,
            height,
          );
          this.engine.applyLiveDirectBlendRegion(this.clipRegion, this.clipMaskCanvas);
        } else {
          const targetCanvas = this.paintOverLines
            ? this.engine.overPaintCanvas
            : this.engine.paintCanvas;
          const targetCtx = this.paintOverLines
            ? this.engine.overPaintCtx
            : this.engine.paintCtx;
          const rc = this.makeBrushRc(targetCtx, targetCanvas);
          if (startFrom < 0) {
            this.spec.renderSegment(this.brushState, pts[0], pts[0], rc);
            this.lastDrawnIndex = 0;
          }
          while (this.lastDrawnIndex < targetIdx) {
            this.spec.renderSegment(
              this.brushState,
              pts[this.lastDrawnIndex],
              pts[this.lastDrawnIndex + 1],
              rc,
            );
            this.lastDrawnIndex += 1;
          }
          if (this.spec.flushLiveFrame) {
            this.engine.restoreLiveDirectBlendBase();
            this.spec.flushLiveFrame(this.brushState, rc);
          }
          if (this.paintOverLines) {
            this.engine.hasOverPaint = true;
          }
        }
        return true;
      }

      const rc = this.makeBrushRc(this.engine.scratchCtx, null);
      if (startFrom < 0) {
        this.spec.renderSegment(this.brushState, pts[0], pts[0], rc);
        this.lastDrawnIndex = 0;
      }
      while (this.lastDrawnIndex < targetIdx) {
        this.spec.renderSegment(
          this.brushState,
          pts[this.lastDrawnIndex],
          pts[this.lastDrawnIndex + 1],
          rc,
        );
        this.lastDrawnIndex += 1;
      }
      this.spec.flushLiveFrame?.(this.brushState, rc);
      if (this.clipRegion && this.clipMaskCanvas) {
        maskCanvasToRegion(
          this.engine.scratchCtx,
          this.clipMaskCanvas,
          this.clipRegion,
          width,
          height,
        );
      }
      if (this.usesEngineLiveComposite) {
        this.engine.applyLiveCompositeStroke(this.compositeOp, this.opacity);
      }
      return true;
    }

    // Built-in legacy 5 tools (Pencil, Pen, Marker, Crayon, Eraser)
    if (startFrom < 0) {
      renderLiveSegmentToScratch(
        this.engine.scratchCtx,
        pts[0],
        pts[0],
        this.stroke.tool,
        this.stroke.color,
        this.size,
        width,
        height,
        this.rng,
        this.inkSpeed,
        this.inkSpeed,
      );
      this.lastDrawnIndex = 0;
    }
    while (this.lastDrawnIndex < targetIdx) {
      const prev = pts[this.lastDrawnIndex];
      const curr = pts[this.lastDrawnIndex + 1];
      const prevSpeed = this.inkSpeed;
      const nextSpeed =
        this.stroke.tool === StrokeTool.PEN ? advanceInkSpeed(prevSpeed, prev, curr) : prevSpeed;
      this.inkSpeed = nextSpeed;
      renderLiveSegmentToScratch(
        this.engine.scratchCtx,
        prev,
        curr,
        this.stroke.tool,
        this.stroke.color,
        this.size,
        width,
        height,
        this.rng,
        prevSpeed,
        nextSpeed,
      );
      this.lastDrawnIndex += 1;
    }
    if (this.clipRegion && this.clipMaskCanvas) {
      maskCanvasToRegion(
        this.engine.scratchCtx,
        this.clipMaskCanvas,
        this.clipRegion,
        width,
        height,
      );
    }
    if (this.usesEngineLiveComposite) {
      this.engine.applyLiveCompositeStroke(this.compositeOp, this.opacity);
    }
    return true;
  }

  /** True when the live preview only writes to `scratchCanvas` and never mutates `paintCanvas`. */
  get isScratchOnlyPreview(): boolean {
    return !this.usesEngineLiveComposite;
  }

  /**
   * Releases temporary scratch/mask/brush resources without reverting `paintCanvas`
   * (used when an async worker has just blitted the canonical post-stroke result onto `paintCanvas`).
   */
  disposeWithoutRevert(): void {
    if (this.disposed) return;
    this.disposed = true;

    const { width, height } = this.engine.lineArt;
    this.engine.scratchCtx.clearRect(0, 0, width, height);
    if (this.visibleScratchEl) {
      this.visibleScratchEl.style.opacity = '0';
      this.visibleScratchEl.style.zIndex = '';
    }
    if (this.clipMaskCanvas) {
      releaseMaskCanvas(this.clipMaskCanvas);
      this.clipMaskCanvas = null;
      this.clipRegion = null;
    }
    if (this.brushState) {
      this.spec.disposeStrokeState?.(this.brushState);
      this.brushState = null;
    }
  }

  /**
   * Reverts any live preview mutations and releases all temporary GPU masks / brush state.
   * Safe to call multiple times.
   */
  cancel(): void {
    if (this.disposed) return;
    this.disposed = true;

    const { width, height } = this.engine.lineArt;
    if (this.usesEngineLiveComposite) {
      this.engine.cancelLiveCompositeStroke();
    } else {
      this.engine.scratchCtx.clearRect(0, 0, width, height);
    }
    if (this.visibleScratchEl) {
      this.visibleScratchEl.style.opacity = '0';
      this.visibleScratchEl.style.zIndex = '';
    }
    if (this.clipMaskCanvas) {
      releaseMaskCanvas(this.clipMaskCanvas);
      this.clipMaskCanvas = null;
      this.clipRegion = null;
    }
    if (this.brushState) {
      this.spec.disposeStrokeState?.(this.brushState);
      this.brushState = null;
    }
  }

  /**
   * Cleans up the live progressive preview and commits the exact canonical deterministic
   * operation onto the engine (reusing an exact `replayKeyframe` when available).
   */
  commitCanonical(operations?: readonly DrawingOperation[], stepAfter?: number): void {
    this.cancel();
    if (
      operations &&
      stepAfter !== undefined &&
      this.engine.hasReplayKeyframe(stepAfter)
    ) {
      this.engine.renderUpTo(operations, stepAfter, false);
      return;
    }
    this.engine.applyReplayStep(this.op);
  }
}
