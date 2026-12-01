import { StrokeTool, type DrawingOperation } from '../gen/coloring/v1/artwork_pb';
import { computeFloodFillRegion } from './floodFill';
import type { PreparedLineArt } from './lineArt';
import { renderStrokeToScratch } from './strokeRenderer';

const CHECKPOINT_INTERVAL = 12;

/**
 * Deterministic event-sourced canvas renderer.
 * Replays ordered protobuf DrawingOperations (fills and strokes) onto a paint canvas.
 * Keeps transient in-memory checkpoints for sub-16ms undo/redo; nothing raster is persisted.
 */
export class ArtworkEngine {
  readonly lineArt: PreparedLineArt;
  readonly paintCanvas: HTMLCanvasElement;
  readonly paintCtx: CanvasRenderingContext2D;
  readonly scratchCanvas: HTMLCanvasElement;
  readonly scratchCtx: CanvasRenderingContext2D;
  private readonly previewCanvas: HTMLCanvasElement;
  private readonly previewCtx: CanvasRenderingContext2D;

  private checkpoints = new Map<number, ImageData>();
  private renderedCount = 0;

  constructor(lineArt: PreparedLineArt) {
    this.lineArt = lineArt;

    this.paintCanvas = document.createElement('canvas');
    this.paintCanvas.width = lineArt.width;
    this.paintCanvas.height = lineArt.height;
    const pCtx = this.paintCanvas.getContext('2d', { willReadFrequently: true });
    if (!pCtx) throw new Error('2D context unavailable');
    this.paintCtx = pCtx;

    this.scratchCanvas = document.createElement('canvas');
    this.scratchCanvas.width = lineArt.width;
    this.scratchCanvas.height = lineArt.height;
    const sCtx = this.scratchCanvas.getContext('2d');
    if (!sCtx) throw new Error('2D context unavailable');
    this.scratchCtx = sCtx;

    this.previewCanvas = document.createElement('canvas');
    this.previewCanvas.width = lineArt.width;
    this.previewCanvas.height = lineArt.height;
    const prCtx = this.previewCanvas.getContext('2d');
    if (!prCtx) throw new Error('2D context unavailable');
    this.previewCtx = prCtx;
  }

  clear(): void {
    this.paintCtx.clearRect(0, 0, this.lineArt.width, this.lineArt.height);
    this.checkpoints.clear();
    this.renderedCount = 0;
  }

  invalidateCheckpointsFrom(index: number): void {
    for (const key of this.checkpoints.keys()) {
      if (key >= index) {
        this.checkpoints.delete(key);
      }
    }
  }

  /**
   * Applies a single FillOperation or StrokeOperation directly onto `paintCanvas`.
   */
  applyOperation(op: DrawingOperation): boolean {
    const { width, height, boundaryMask } = this.lineArt;

    if (op.action.case === 'fill') {
      const fill = op.action.value;
      const px = fill.x * width;
      const py = fill.y * height;
      const region = computeFloodFillRegion(boundaryMask, width, height, px, py, fill.color);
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
      this.paintCtx.globalCompositeOperation = 'source-over';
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
      return true;
    }

    return false;
  }

  /**
   * Replays operations[0..cursor-1] deterministically, using transient checkpoints for fast undo/redo.
   */
  renderUpTo(operations: readonly DrawingOperation[], cursor: number, forceFull = false): void {
    const target = Math.max(0, Math.min(cursor, operations.length));

    if (forceFull) {
      this.checkpoints.clear();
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

    // Find nearest checkpoint <= target
    let startIdx = 0;
    let bestCheckpoint: ImageData | undefined;
    for (const [cpIdx, cpData] of this.checkpoints.entries()) {
      if (cpIdx <= target && cpIdx > startIdx) {
        startIdx = cpIdx;
        bestCheckpoint = cpData;
      }
    }

    if (bestCheckpoint) {
      this.paintCtx.putImageData(bestCheckpoint, 0, 0);
    } else {
      this.paintCtx.clearRect(0, 0, this.lineArt.width, this.lineArt.height);
      startIdx = 0;
    }

    for (let i = startIdx; i < target; i++) {
      this.applyOperation(operations[i]);
      this.maybeSaveCheckpoint(i + 1);
    }
    this.renderedCount = target;
  }

  /**
   * Composites paper white + committed paint + optional active scratch stroke + line art
   * onto the visible target canvas.
   *
   * In Trace mode, the sheet renders as a translucent animator-blue guide UNDER the user's strokes
   * so traced ink lines clearly cover the guide.
   */
  compositeTo(
    displayCtx: CanvasRenderingContext2D,
    activeStroke?: { opacity: number; tool: StrokeTool } | null,
    options?: { traceMode?: boolean; guideOpacity?: number },
  ): void {
    const { width, height, lineOverlayCanvas, traceGuideCanvas } = this.lineArt;
    const traceMode = options?.traceMode ?? false;
    const guideOpacity = Math.max(0, Math.min(1, options?.guideOpacity ?? 0.28));

    displayCtx.save();
    displayCtx.globalCompositeOperation = 'source-over';
    displayCtx.globalAlpha = 1;

    // 1. Crisp paper white background
    displayCtx.fillStyle = '#FFFFFF';
    displayCtx.fillRect(0, 0, width, height);

    // 1b. In Trace mode, draw the translucent blueprint guide UNDER the user's drawing
    if (traceMode && guideOpacity > 0.005) {
      displayCtx.save();
      displayCtx.globalAlpha = guideOpacity;
      displayCtx.drawImage(traceGuideCanvas, 0, 0);
      displayCtx.restore();
    }

    if (activeStroke && activeStroke.tool === StrokeTool.ERASER) {
      // Live eraser preview: composite paintCanvas minus scratchCanvas onto white paper
      this.previewCtx.save();
      this.previewCtx.clearRect(0, 0, width, height);
      this.previewCtx.globalCompositeOperation = 'source-over';
      this.previewCtx.globalAlpha = 1;
      this.previewCtx.drawImage(this.paintCanvas, 0, 0);
      this.previewCtx.globalCompositeOperation = 'destination-out';
      this.previewCtx.globalAlpha = Math.max(0.05, Math.min(1, activeStroke.opacity));
      this.previewCtx.drawImage(this.scratchCanvas, 0, 0);
      this.previewCtx.restore();

      displayCtx.drawImage(this.previewCanvas, 0, 0);
    } else {
      // 2. Committed paint layer
      displayCtx.drawImage(this.paintCanvas, 0, 0);

      // 3. Active in-progress stroke at its single uniform opacity (no self-compounding!)
      if (activeStroke) {
        displayCtx.globalAlpha = Math.max(0.05, Math.min(1, activeStroke.opacity));
        displayCtx.drawImage(this.scratchCanvas, 0, 0);
        displayCtx.globalAlpha = 1;
      }
    }

    // 4. In Fill/Freehand modes, crisp black line art sits ON TOP like a real coloring book
    if (!traceMode) {
      displayCtx.drawImage(lineOverlayCanvas, 0, 0);
    }
    displayCtx.restore();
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
    // Blend semi-transparent paint over white paper so picked color matches what the user sees
    const alpha = data[3] / 255;
    const r = Math.round(data[0] * alpha + 255 * (1 - alpha));
    const g = Math.round(data[1] * alpha + 255 * (1 - alpha));
    const b = Math.round(data[2] * alpha + 255 * (1 - alpha));
    const toHex = (n: number) => n.toString(16).padStart(2, '0').toUpperCase();
    return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
  }

  private maybeSaveCheckpoint(opCount: number): void {
    if (opCount > 0 && opCount % CHECKPOINT_INTERVAL === 0 && !this.checkpoints.has(opCount)) {
      // Cap in-memory checkpoint count to keep memory lean on iPads
      if (this.checkpoints.size >= 16) {
        const oldestKey = this.checkpoints.keys().next().value;
        if (oldestKey !== undefined) {
          this.checkpoints.delete(oldestKey);
        }
      }
      this.checkpoints.set(
        opCount,
        this.paintCtx.getImageData(0, 0, this.lineArt.width, this.lineArt.height),
      );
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
      // Show a faint blueprint whisper only if blank; otherwise celebrate the user's own traced drawing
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
  return thumb;
}
