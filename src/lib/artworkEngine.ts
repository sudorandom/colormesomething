import { StrokeTool, type DrawingOperation } from '../gen/coloring/v1/artwork_pb';
import { computeDynamicFloodFill, computeFloodFillRegion } from './floodFill';
import type { PreparedLineArt } from './lineArt';
import { renderStrokeToScratch } from './strokeRenderer';

const CHECKPOINT_INTERVAL = 12;

export const LOAD_REVEAL_MAX_MS = 500;

/**
 * Computes the total animation duration (in ms) for revealing a saved artwork's edits
 * when opening a coloring sheet, spreading edits cleanly across a 500ms span.
 */
export function computeLoadRevealDurationMs(opCount: number): number {
  if (opCount <= 0) return 0;
  if (opCount === 1) return 180;
  if (opCount === 2) return 360;
  return LOAD_REVEAL_MAX_MS;
}

/**
 * Computes how many operations [0..totalOps] should be visible at `elapsedMs`
 * within a `durationMs` load-reveal span. Holds the clean blank sheet briefly,
 * then spaces all edits evenly through the end of the span.
 */
export function computeLoadRevealStepCount(
  elapsedMs: number,
  durationMs: number,
  totalOps: number,
): number {
  if (totalOps <= 0) return 0;
  if (durationMs <= 0 || elapsedMs >= durationMs) return totalOps;
  if (elapsedMs <= 0) return 0;
  if (totalOps === 1) return 0;

  const leadInMs = Math.min(90, durationMs / totalOps);
  if (elapsedMs < leadInMs) return 0;

  const span = Math.max(1, durationMs - leadInMs);
  const progress = Math.min(1, (elapsedMs - leadInMs) / span);
  return Math.min(totalOps, 1 + Math.floor(progress * (totalOps - 1)));
}

/**
 * Deterministic event-sourced canvas renderer.
 * Replays ordered protobuf DrawingOperations (fills and strokes) onto a GPU-accelerated paint canvas.
 * Keeps transient GPU canvas checkpoints (no CPU getImageData stalls!) for instant undo/redo.
 */
export class ArtworkEngine {
  readonly lineArt: PreparedLineArt;
  readonly paintCanvas: HTMLCanvasElement;
  readonly paintCtx: CanvasRenderingContext2D;
  readonly scratchCanvas: HTMLCanvasElement;
  readonly scratchCtx: CanvasRenderingContext2D;
  private readonly ownsPaintCanvas: boolean;
  private readonly ownsScratchCanvas: boolean;
  private eraserBaseCanvas: HTMLCanvasElement | null = null;
  private eraserBaseCtx: CanvasRenderingContext2D | null = null;

  private checkpoints = new Map<number, HTMLCanvasElement>();
  renderedCount = 0;

  constructor(
    lineArt: PreparedLineArt,
    targetPaintCanvas?: HTMLCanvasElement,
    targetScratchCanvas?: HTMLCanvasElement,
  ) {
    this.lineArt = lineArt;

    this.ownsPaintCanvas = !targetPaintCanvas;
    this.paintCanvas = targetPaintCanvas ?? document.createElement('canvas');
    this.paintCanvas.width = lineArt.width;
    this.paintCanvas.height = lineArt.height;
    // Do NOT set willReadFrequently: true here; keeping Metal/GPU acceleration active
    // is critical for lag-free 120Hz Apple Pencil drawing on iPadOS Safari.
    const pCtx = this.paintCanvas.getContext('2d');
    if (!pCtx) throw new Error('2D context unavailable');
    this.paintCtx = pCtx;

    this.ownsScratchCanvas = !targetScratchCanvas;
    this.scratchCanvas = targetScratchCanvas ?? document.createElement('canvas');
    this.scratchCanvas.width = lineArt.width;
    this.scratchCanvas.height = lineArt.height;
    const sCtx = this.scratchCanvas.getContext('2d');
    if (!sCtx) throw new Error('2D context unavailable');
    this.scratchCtx = sCtx;
  }

  clear(): void {
    this.paintCtx.clearRect(0, 0, this.lineArt.width, this.lineArt.height);
    this.scratchCtx.clearRect(0, 0, this.lineArt.width, this.lineArt.height);
    this.releaseCheckpoints();
    this.renderedCount = 0;
  }

  dispose(): void {
    this.releaseCheckpoints();
    if (this.eraserBaseCanvas) {
      this.eraserBaseCanvas.width = 0;
      this.eraserBaseCanvas.height = 0;
      this.eraserBaseCanvas = null;
      this.eraserBaseCtx = null;
    }
    if (this.ownsPaintCanvas) {
      this.paintCanvas.width = 0;
      this.paintCanvas.height = 0;
    }
    if (this.ownsScratchCanvas) {
      this.scratchCanvas.width = 0;
      this.scratchCanvas.height = 0;
    }
  }

  private releaseCheckpoints(): void {
    for (const cp of this.checkpoints.values()) {
      cp.width = 0;
      cp.height = 0;
    }
    this.checkpoints.clear();
  }

  invalidateCheckpointsFrom(index: number): void {
    for (const [key, cp] of this.checkpoints.entries()) {
      if (key >= index) {
        cp.width = 0;
        cp.height = 0;
        this.checkpoints.delete(key);
      }
    }
  }

  /**
   * Captures a fast GPU-to-GPU snapshot of `paintCanvas` before a live Eraser stroke begins,
   * allowing true `destination-out` live erasing (so the Trace guide underneath is never covered)
   * while supporting non-compounding translucent erasing and instant cancel/restore.
   */
  beginLiveEraser(): void {
    const { width, height } = this.lineArt;
    if (!this.eraserBaseCanvas) {
      this.eraserBaseCanvas = document.createElement('canvas');
      this.eraserBaseCanvas.width = width;
      this.eraserBaseCanvas.height = height;
      this.eraserBaseCtx = this.eraserBaseCanvas.getContext('2d');
    }
    if (this.eraserBaseCtx) {
      this.eraserBaseCtx.clearRect(0, 0, width, height);
      this.eraserBaseCtx.drawImage(this.paintCanvas, 0, 0);
    }
    this.scratchCtx.clearRect(0, 0, width, height);
  }

  /**
   * Re-composites a translucent live eraser stroke cleanly from the GPU snapshot so overlapping
   * eraser passes within a single stroke do not self-compound, without ever touching the guide layer.
   */
  applyLiveTranslucentEraser(opacity: number): void {
    if (!this.eraserBaseCanvas) return;
    this.paintCtx.save();
    this.paintCtx.globalCompositeOperation = 'copy';
    this.paintCtx.globalAlpha = 1;
    this.paintCtx.drawImage(this.eraserBaseCanvas, 0, 0);
    this.paintCtx.globalCompositeOperation = 'destination-out';
    this.paintCtx.globalAlpha = Math.max(0.05, Math.min(1, opacity));
    this.paintCtx.drawImage(this.scratchCanvas, 0, 0);
    this.paintCtx.restore();
  }

  /**
   * Restores `paintCanvas` from the pre-eraser GPU snapshot when a live eraser stroke is cancelled.
   */
  cancelLiveEraser(): void {
    const { width, height } = this.lineArt;
    if (this.eraserBaseCanvas) {
      this.paintCtx.save();
      this.paintCtx.globalCompositeOperation = 'copy';
      this.paintCtx.globalAlpha = 1;
      this.paintCtx.drawImage(this.eraserBaseCanvas, 0, 0);
      this.paintCtx.restore();
    }
    this.scratchCtx.clearRect(0, 0, width, height);
  }

  /**
   * Finalizes a live Eraser stroke already rendered into `paintCanvas`.
   */
  finishLiveEraser(): void {
    const { width, height } = this.lineArt;
    this.scratchCtx.clearRect(0, 0, width, height);
    this.renderedCount += 1;
    this.maybeSaveCheckpoint(this.renderedCount);
  }

  /**
   * Commits an already-drawn live stroke on `scratchCanvas` directly onto `paintCanvas` in a
   * single GPU drawImage call (zero re-rendering on pointerup).
   */
  commitLiveScratchStroke(tool: StrokeTool, opacity: number): void {
    const { width, height } = this.lineArt;
    this.paintCtx.save();
    this.paintCtx.globalCompositeOperation =
      tool === StrokeTool.ERASER ? 'destination-out' : 'source-over';
    this.paintCtx.globalAlpha = Math.max(0.05, Math.min(1, opacity));
    this.paintCtx.drawImage(this.scratchCanvas, 0, 0);
    this.paintCtx.restore();

    this.scratchCtx.clearRect(0, 0, width, height);
    this.renderedCount += 1;
    this.maybeSaveCheckpoint(this.renderedCount);
  }

  /**
   * Applies a single FillOperation or StrokeOperation directly onto `paintCanvas`.
   */
  applyOperation(op: DrawingOperation, advanceCount = false): boolean {
    const { width, height, boundaryMask } = this.lineArt;

    if (op.action.case === 'fill') {
      const fill = op.action.value;
      const px = fill.x * width;
      const py = fill.y * height;
      const region = fill.dynamicBoundary
        ? computeDynamicFloodFill(
            this.paintCtx.getImageData(0, 0, width, height).data,
            width,
            height,
            px,
            py,
            fill.color,
          )
        : computeFloodFillRegion(boundaryMask, width, height, px, py, fill.color);
      if (!region) return false;

      // Put the region mask into scratchCanvas, then composite once at fill.opacity
      this.scratchCtx.clearRect(0, 0, width, height);
      const imgData = new ImageData(
        new Uint8ClampedArray(region.data),
        region.boxWidth,
        region.boxHeight,
      );
      this.scratchCtx.putImageData(imgData, region.minX, region.minY);

      this.paintCtx.save();
      this.paintCtx.globalCompositeOperation = region.compositeMode ?? 'source-over';
      this.paintCtx.globalAlpha = Math.max(0.05, Math.min(1, fill.opacity));
      this.paintCtx.drawImage(
        this.scratchCanvas,
        region.minX,
        region.minY,
        region.boxWidth,
        region.boxHeight,
        region.minX,
        region.minY,
        region.boxWidth,
        region.boxHeight,
      );
      this.paintCtx.restore();
      this.scratchCtx.clearRect(0, 0, width, height);

      if (advanceCount) {
        this.renderedCount += 1;
        this.maybeSaveCheckpoint(this.renderedCount);
      }
      return true;
    }

    if (op.action.case === 'stroke') {
      const stroke = op.action.value;
      this.scratchCtx.clearRect(0, 0, width, height);
      renderStrokeToScratch(this.scratchCtx, stroke, width, height);

      this.paintCtx.save();
      this.paintCtx.globalCompositeOperation =
        stroke.tool === StrokeTool.ERASER ? 'destination-out' : 'source-over';
      this.paintCtx.globalAlpha = Math.max(0.05, Math.min(1, stroke.opacity));
      this.paintCtx.drawImage(this.scratchCanvas, 0, 0);
      this.paintCtx.restore();
      this.scratchCtx.clearRect(0, 0, width, height);

      if (advanceCount) {
        this.renderedCount += 1;
        this.maybeSaveCheckpoint(this.renderedCount);
      }
      return true;
    }

    return false;
  }

  /**
   * Replays operations[0..cursor-1] deterministically, using GPU canvas checkpoints for fast undo/redo.
   */
  renderUpTo(operations: readonly DrawingOperation[], cursor: number, forceFull = false): void {
    const target = Math.max(0, Math.min(cursor, operations.length));

    if (!forceFull && target === this.renderedCount) {
      return;
    }

    if (forceFull) {
      this.releaseCheckpoints();
      this.renderedCount = 0;
    }

    // Fast path: appending strictly forward from current state
    if (!forceFull && target >= this.renderedCount && this.renderedCount > 0) {
      for (let i = this.renderedCount; i < target; i++) {
        this.applyOperation(operations[i]);
        this.maybeSaveCheckpoint(i + 1);
      }
      this.renderedCount = target;
      return;
    }

    // Find nearest GPU checkpoint <= target
    let startIdx = 0;
    let bestCheckpoint: HTMLCanvasElement | undefined;
    for (const [cpIdx, cpCanvas] of this.checkpoints.entries()) {
      if (cpIdx <= target && cpIdx > startIdx) {
        startIdx = cpIdx;
        bestCheckpoint = cpCanvas;
      }
    }

    this.paintCtx.clearRect(0, 0, this.lineArt.width, this.lineArt.height);
    if (bestCheckpoint) {
      this.paintCtx.drawImage(bestCheckpoint, 0, 0);
    } else {
      startIdx = 0;
    }

    for (let i = startIdx; i < target; i++) {
      this.applyOperation(operations[i]);
      this.maybeSaveCheckpoint(i + 1);
    }
    this.renderedCount = target;
  }

  /**
   * Composites paper white + paint + line art/trace guide onto a target canvas for PNG export.
   */
  compositeForExport(
    targetCtx: CanvasRenderingContext2D,
    options?: { traceMode?: boolean; guideOpacity?: number },
  ): void {
    const { width, height, lineOverlayCanvas, traceGuideCanvas } = this.lineArt;
    const traceMode = options?.traceMode ?? false;
    const guideOpacity = Math.max(0, Math.min(1, options?.guideOpacity ?? 0.28));

    targetCtx.save();
    targetCtx.globalCompositeOperation = 'source-over';
    targetCtx.globalAlpha = 1;
    targetCtx.fillStyle = '#FFFFFF';
    targetCtx.fillRect(0, 0, width, height);

    if (traceMode && guideOpacity > 0.005) {
      targetCtx.save();
      targetCtx.globalAlpha = guideOpacity;
      targetCtx.drawImage(traceGuideCanvas, 0, 0);
      targetCtx.restore();
    }

    targetCtx.drawImage(this.paintCanvas, 0, 0);

    if (!traceMode) {
      targetCtx.drawImage(lineOverlayCanvas, 0, 0);
    }
    targetCtx.restore();
  }

  /**
   * Captures a compact JPEG data URL thumbnail directly from the live GPU paint canvas.
   */
  captureThumbnailDataUrl(options?: {
    maxDim?: number;
    traceMode?: boolean;
    cursor?: number;
  }): string | null {
    const { width, height, lineOverlayCanvas, traceGuideCanvas } = this.lineArt;
    const maxDim = options?.maxDim ?? 320;
    const traceMode = options?.traceMode ?? false;
    const cursor = options?.cursor ?? this.renderedCount;

    const scale = Math.min(1, maxDim / Math.max(width, height));
    const tw = Math.max(1, Math.round(width * scale));
    const th = Math.max(1, Math.round(height * scale));

    const thumb = document.createElement('canvas');
    thumb.width = tw;
    thumb.height = th;
    const ctx = thumb.getContext('2d');
    if (!ctx) return null;

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, tw, th);
    if (traceMode) {
      if (cursor === 0) {
        ctx.save();
        ctx.globalAlpha = 0.25;
        ctx.drawImage(traceGuideCanvas, 0, 0, tw, th);
        ctx.restore();
      }
      ctx.drawImage(this.paintCanvas, 0, 0, tw, th);
    } else {
      ctx.drawImage(this.paintCanvas, 0, 0, tw, th);
      ctx.drawImage(lineOverlayCanvas, 0, 0, tw, th);
    }

    try {
      return thumb.toDataURL('image/jpeg', 0.85);
    } catch {
      return null;
    } finally {
      thumb.width = 0;
      thumb.height = 0;
    }
  }

  /**
   * Samples the visible composited color at canonical pixel (x, y) for the Eyedropper tool.
   */
  sampleColorAt(x: number, y: number): string {
    const px = Math.max(0, Math.min(this.lineArt.width - 1, Math.floor(x)));
    const py = Math.max(0, Math.min(this.lineArt.height - 1, Math.floor(y)));
    const data = this.paintCtx.getImageData(px, py, 1, 1).data;
    if (data[3] < 10) {
      return '#FFFFFF';
    }
    const alpha = data[3] / 255;
    const r = Math.round(data[0] * alpha + 255 * (1 - alpha));
    const g = Math.round(data[1] * alpha + 255 * (1 - alpha));
    const b = Math.round(data[2] * alpha + 255 * (1 - alpha));
    const toHex = (n: number) => n.toString(16).padStart(2, '0').toUpperCase();
    return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
  }

  private maybeSaveCheckpoint(opCount: number): void {
    if (opCount > 0 && opCount % CHECKPOINT_INTERVAL === 0 && !this.checkpoints.has(opCount)) {
      // Cap in-memory GPU checkpoint count to stay well below Safari iPadOS canvas VRAM limits
      if (this.checkpoints.size >= 5) {
        const oldestKey = this.checkpoints.keys().next().value;
        if (oldestKey !== undefined) {
          const oldest = this.checkpoints.get(oldestKey);
          if (oldest) {
            oldest.width = 0;
            oldest.height = 0;
          }
          this.checkpoints.delete(oldestKey);
        }
      }
      const cpCanvas = document.createElement('canvas');
      cpCanvas.width = this.lineArt.width;
      cpCanvas.height = this.lineArt.height;
      const cpCtx = cpCanvas.getContext('2d');
      if (cpCtx) {
        cpCtx.drawImage(this.paintCanvas, 0, 0);
        this.checkpoints.set(opCount, cpCanvas);
      }
    }
  }
}

/**
 * Renders a small preview canvas of a saved artwork by replaying its protobuf operations log.
 */
export function renderArtworkPreviewCanvas(
  lineArt: PreparedLineArt,
  operations: readonly DrawingOperation[],
  cursor: number,
  maxThumbDim = 360,
  traceMode = false,
): HTMLCanvasElement {
  const engine = new ArtworkEngine(lineArt);
  engine.renderUpTo(operations, cursor, true);

  const scale = Math.min(1, maxThumbDim / Math.max(lineArt.width, lineArt.height));
  const tw = Math.max(1, Math.round(lineArt.width * scale));
  const th = Math.max(1, Math.round(lineArt.height * scale));

  const thumb = document.createElement('canvas');
  thumb.width = tw;
  thumb.height = th;
  const ctx = thumb.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, tw, th);
    if (traceMode) {
      if (cursor === 0) {
        ctx.save();
        ctx.globalAlpha = 0.25;
        ctx.drawImage(lineArt.traceGuideCanvas, 0, 0, tw, th);
        ctx.restore();
      }
      ctx.drawImage(engine.paintCanvas, 0, 0, tw, th);
    } else {
      ctx.drawImage(engine.paintCanvas, 0, 0, tw, th);
      ctx.drawImage(lineArt.lineOverlayCanvas, 0, 0, tw, th);
    }
  }
  engine.dispose();
  return thumb;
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
 * Generates a visual filmstrip of mini snapshots across `operations[0..total-1]`
 * in a single O(N) forward pass, reusing one temporary ArtworkEngine.
 */
export function renderReplayFilmstrip(
  lineArt: PreparedLineArt,
  operations: readonly DrawingOperation[],
  total: number,
  options?: { maxFrames?: number; thumbDim?: number; traceMode?: boolean },
): ReplayFilmstripFrame[] {
  const clampedTotal = Math.max(0, Math.min(total, operations.length));
  const sampleSteps = computeFilmstripSampleSteps(clampedTotal, options?.maxFrames ?? 10);
  const thumbDim = options?.thumbDim ?? 96;
  const traceMode = options?.traceMode ?? false;

  const engine = new ArtworkEngine(lineArt);
  const scale = Math.min(1, thumbDim / Math.max(lineArt.width, lineArt.height));
  const tw = Math.max(1, Math.round(lineArt.width * scale));
  const th = Math.max(1, Math.round(lineArt.height * scale));

  const thumb = document.createElement('canvas');
  thumb.width = tw;
  thumb.height = th;
  const ctx = thumb.getContext('2d');

  const captureFrame = (step: number): string => {
    if (!ctx) return '';
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, tw, th);
    if (traceMode) {
      if (step === 0) {
        ctx.save();
        ctx.globalAlpha = 0.25;
        ctx.drawImage(lineArt.traceGuideCanvas, 0, 0, tw, th);
        ctx.restore();
      }
      ctx.drawImage(engine.paintCanvas, 0, 0, tw, th);
    } else {
      ctx.drawImage(engine.paintCanvas, 0, 0, tw, th);
      ctx.drawImage(lineArt.lineOverlayCanvas, 0, 0, tw, th);
    }
    return thumb.toDataURL('image/jpeg', 0.72);
  };

  const frames: ReplayFilmstripFrame[] = [];
  let sampleIdx = 0;

  if (sampleSteps[sampleIdx] === 0) {
    frames.push({ step: 0, dataUrl: captureFrame(0) });
    sampleIdx += 1;
  }

  for (let i = 0; i < clampedTotal && sampleIdx < sampleSteps.length; i++) {
    engine.applyOperation(operations[i], false);
    const currentStep = i + 1;
    if (currentStep === sampleSteps[sampleIdx]) {
      frames.push({ step: currentStep, dataUrl: captureFrame(currentStep) });
      sampleIdx += 1;
    }
  }

  thumb.width = 0;
  thumb.height = 0;
  engine.dispose();
  return frames;
}
