import { StrokeTool } from '../gen/coloring/v1/artwork_pb';
import {
  unpackWorkerStrokePoints,
  type RenderWorkerRequest,
  type RenderWorkerResponse,
  type WorkerCheckpointSnapshot,
  type WorkerFilmstripSnapshot,
  type WorkerOp,
} from './artworkRenderWorkerProtocol';
import { computeDynamicFloodFill, computeFloodFillRegion } from './floodFill';
import { renderStrokeToScratch } from './strokeRenderer';

const SLICE_BUDGET_MS = 22;
const PROGRESS_INTERVAL_MS = 55;
const PREVIEW_INTERVAL_MS = 320;

interface WorkerScopeLike {
  postMessage(message: RenderWorkerResponse, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent<RenderWorkerRequest>) => void) | null;
}

const workerScope = self as unknown as WorkerScopeLike;

let paintCanvas: OffscreenCanvas | null = null;
let paintCtx: OffscreenCanvasRenderingContext2D | null = null;
let scratchCanvas: OffscreenCanvas | null = null;
let scratchCtx: OffscreenCanvasRenderingContext2D | null = null;
let previewCanvas: OffscreenCanvas | null = null;
let previewCtx: OffscreenCanvasRenderingContext2D | null = null;

let cachedMaskKey = '';
let cachedBoundaryMask: Uint8Array | null = null;

let activeJobId = 0;
let sliceTimer: ReturnType<typeof setTimeout> | null = null;
let activeCleanup: (() => void) | null = null;
let previewInFlight = false;

function ensureCanvases(width: number, height: number): {
  paintCanvas: OffscreenCanvas;
  paintCtx: OffscreenCanvasRenderingContext2D;
  scratchCanvas: OffscreenCanvas;
  scratchCtx: OffscreenCanvasRenderingContext2D;
  previewCanvas: OffscreenCanvas;
  previewCtx: OffscreenCanvasRenderingContext2D;
} {
  // Use CPU-backed 2D contexts inside the worker so heavy batch rendering never floods
  // the browser's shared GPU process (which would freeze the main thread compositor)
  // and so flood-fill getImageData calls avoid GPU readback stalls.
  const ctxOpts: CanvasRenderingContext2DSettings = { willReadFrequently: true };
  if (!paintCanvas || paintCanvas.width !== width || paintCanvas.height !== height) {
    paintCanvas = new OffscreenCanvas(width, height);
    paintCtx = paintCanvas.getContext('2d', ctxOpts);
  }
  if (!scratchCanvas || scratchCanvas.width !== width || scratchCanvas.height !== height) {
    scratchCanvas = new OffscreenCanvas(width, height);
    scratchCtx = scratchCanvas.getContext('2d', ctxOpts);
  }
  if (!previewCanvas || previewCanvas.width !== width || previewCanvas.height !== height) {
    previewCanvas = new OffscreenCanvas(width, height);
    previewCtx = previewCanvas.getContext('2d', ctxOpts);
  }
  if (!paintCtx || !scratchCtx || !previewCtx) {
    throw new Error('OffscreenCanvas 2D context unavailable in render worker');
  }
  return { paintCanvas, paintCtx, scratchCanvas, scratchCtx, previewCanvas, previewCtx };
}

function cancelActiveJob(): void {
  previewInFlight = false;
  if (sliceTimer !== null) {
    clearTimeout(sliceTimer);
    sliceTimer = null;
  }
  if (activeCleanup) {
    activeCleanup();
    activeCleanup = null;
  }
}

function applyWorkerOperation(
  op: WorkerOp,
  pointsBuffer: Float32Array,
  pCtx: OffscreenCanvasRenderingContext2D,
  sCanvas: OffscreenCanvas,
  sCtx: OffscreenCanvasRenderingContext2D,
  width: number,
  height: number,
  renderedCount: number,
  boundaryMask: Uint8Array | undefined,
): void {
  if (op.kind === 'fill') {
    const px = op.x * width;
    const py = op.y * height;
    if (
      !Number.isFinite(px) ||
      !Number.isFinite(py) ||
      px < 0 ||
      px >= width ||
      py < 0 ||
      py >= height
    ) {
      return;
    }

    const maskForColorMode = op.dynamicBoundary ? undefined : boundaryMask;
    const region =
      !op.dynamicBoundary && renderedCount === 0 && maskForColorMode
        ? computeFloodFillRegion(maskForColorMode, width, height, px, py, op.color)
        : computeDynamicFloodFill(
            pCtx.getImageData(0, 0, width, height).data,
            width,
            height,
            px,
            py,
            op.color,
            48,
            maskForColorMode,
          );
    if (!region) return;

    sCtx.clearRect(0, 0, width, height);
    const imgData = new ImageData(
      new Uint8ClampedArray(region.data),
      region.boxWidth,
      region.boxHeight,
    );
    sCtx.putImageData(imgData, region.minX, region.minY);

    pCtx.save();
    pCtx.globalCompositeOperation = region.compositeMode ?? 'source-over';
    pCtx.globalAlpha = Number.isFinite(op.opacity) ? Math.max(0.05, Math.min(1, op.opacity)) : 1;
    pCtx.drawImage(
      sCanvas,
      region.minX,
      region.minY,
      region.boxWidth,
      region.boxHeight,
      region.minX,
      region.minY,
      region.boxWidth,
      region.boxHeight,
    );
    pCtx.restore();
    sCtx.clearRect(0, 0, width, height);
    return;
  }

  if (op.kind === 'stroke') {
    if (op.pointCount === 0) return;
    const points = unpackWorkerStrokePoints(pointsBuffer, op.pointOffset, op.pointCount);
    sCtx.clearRect(0, 0, width, height);
    renderStrokeToScratch(
      sCtx,
      {
        tool: op.tool,
        color: op.color,
        size: op.size,
        seed: op.seed,
        points,
      },
      width,
      height,
    );

    pCtx.save();
    pCtx.globalCompositeOperation =
      op.tool === StrokeTool.ERASER ? 'destination-out' : 'source-over';
    pCtx.globalAlpha = Number.isFinite(op.opacity) ? Math.max(0.05, Math.min(1, op.opacity)) : 1;
    pCtx.drawImage(sCanvas, 0, 0);
    pCtx.restore();
    sCtx.clearRect(0, 0, width, height);
  }
}

function startRenderJob(msg: Extract<RenderWorkerRequest, { type: 'render' }>): void {
  cancelActiveJob();
  activeJobId = msg.jobId;
  const jobId = msg.jobId;

  if (msg.boundaryMask && msg.maskKey) {
    cachedMaskKey = msg.maskKey;
    cachedBoundaryMask = msg.boundaryMask;
  }
  const boundaryMask =
    msg.boundaryMask ?? (msg.maskKey && msg.maskKey === cachedMaskKey ? cachedBoundaryMask ?? undefined : undefined);

  let canvases: ReturnType<typeof ensureCanvases>;
  try {
    canvases = ensureCanvases(msg.width, msg.height);
  } catch (err) {
    msg.initialBitmap?.close();
    workerScope.postMessage({
      type: 'error',
      jobId,
      message: err instanceof Error ? err.message : String(err),
    });
    return;
  }

  const {
    paintCanvas: pCanvas,
    paintCtx: pCtx,
    scratchCanvas: sCanvas,
    scratchCtx: sCtx,
    previewCanvas: prCanvas,
    previewCtx: prCtx,
  } = canvases;

  pCtx.clearRect(0, 0, msg.width, msg.height);
  if (msg.initialBitmap) {
    pCtx.save();
    pCtx.globalCompositeOperation = 'copy';
    pCtx.globalAlpha = 1;
    pCtx.drawImage(msg.initialBitmap, 0, 0);
    pCtx.restore();
    msg.initialBitmap.close();
  }
  sCtx.clearRect(0, 0, msg.width, msg.height);

  const ops = msg.ops;
  const totalOps = ops.length;
  const target = msg.target;
  const startIdx = msg.startIdx;
  const checkpointInterval = Math.max(1, msg.checkpointInterval);
  const maxCheckpoints = Math.max(0, msg.maxCheckpoints);
  const tailWindow = maxCheckpoints * checkpointInterval;

  const checkpoints = new Map<number, ImageBitmap>();
  activeCleanup = () => {
    for (const bmp of checkpoints.values()) {
      bmp.close();
    }
    checkpoints.clear();
  };

  let opIdx = 0;
  let lastProgressAt = performance.now();
  let lastPreviewAt = lastProgressAt;
  previewInFlight = false;

  const captureSnapshotBitmap = (): ImageBitmap => {
    prCtx.clearRect(0, 0, msg.width, msg.height);
    prCtx.drawImage(pCanvas, 0, 0);
    return prCanvas.transferToImageBitmap();
  };

  const runSlice = () => {
    sliceTimer = null;
    if (jobId !== activeJobId) return;

    const sliceStart = performance.now();
    try {
      while (opIdx < totalOps) {
        const renderedCount = startIdx + opIdx;
        applyWorkerOperation(
          ops[opIdx],
          msg.pointsBuffer,
          pCtx,
          sCanvas,
          sCtx,
          msg.width,
          msg.height,
          renderedCount,
          boundaryMask,
        );
        opIdx++;

        const step = startIdx + opIdx;
        if (
          maxCheckpoints > 0 &&
          step > 0 &&
          step % checkpointInterval === 0 &&
          target - step <= tailWindow &&
          !checkpoints.has(step)
        ) {
          if (checkpoints.size >= maxCheckpoints) {
            const oldestKey = checkpoints.keys().next().value;
            if (oldestKey !== undefined) {
              checkpoints.get(oldestKey)?.close();
              checkpoints.delete(oldestKey);
            }
          }
          checkpoints.set(step, captureSnapshotBitmap());
        }

        if (performance.now() - sliceStart >= SLICE_BUDGET_MS) {
          break;
        }
      }

      if (jobId !== activeJobId) return;

      const now = performance.now();
      if (opIdx < totalOps) {
        if (now - lastProgressAt >= PROGRESS_INTERVAL_MS) {
          lastProgressAt = now;
          if (!previewInFlight && now - lastPreviewAt >= PREVIEW_INTERVAL_MS) {
            lastPreviewAt = now;
            previewInFlight = true;
            const previewBitmap = captureSnapshotBitmap();
            workerScope.postMessage(
              {
                type: 'progress',
                jobId,
                completed: startIdx + opIdx,
                total: target,
                previewBitmap,
              },
              [previewBitmap],
            );
          } else {
            workerScope.postMessage({
              type: 'progress',
              jobId,
              completed: startIdx + opIdx,
              total: target,
            });
          }
        }
        sliceTimer = setTimeout(runSlice, 0);
        return;
      }

      const finalBitmap = captureSnapshotBitmap();
      const checkpointList: WorkerCheckpointSnapshot[] = [];
      const transferables: Transferable[] = [finalBitmap];
      for (const [step, bmp] of checkpoints.entries()) {
        checkpointList.push({ step, bitmap: bmp });
        transferables.push(bmp);
      }
      checkpoints.clear();
      activeCleanup = null;

      workerScope.postMessage(
        {
          type: 'done',
          jobId,
          bitmap: finalBitmap,
          checkpoints: checkpointList,
        },
        transferables,
      );
    } catch (err) {
      cancelActiveJob();
      workerScope.postMessage({
        type: 'error',
        jobId,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  runSlice();
}

function startFilmstripJob(msg: Extract<RenderWorkerRequest, { type: 'filmstrip' }>): void {
  cancelActiveJob();
  activeJobId = msg.jobId;
  const jobId = msg.jobId;

  if (msg.boundaryMask && msg.maskKey) {
    cachedMaskKey = msg.maskKey;
    cachedBoundaryMask = msg.boundaryMask;
  }
  const boundaryMask =
    msg.boundaryMask ?? (msg.maskKey && msg.maskKey === cachedMaskKey ? cachedBoundaryMask ?? undefined : undefined);

  let canvases: ReturnType<typeof ensureCanvases>;
  try {
    canvases = ensureCanvases(msg.width, msg.height);
  } catch (err) {
    workerScope.postMessage({
      type: 'error',
      jobId,
      message: err instanceof Error ? err.message : String(err),
    });
    return;
  }

  const { paintCanvas: pCanvas, paintCtx: pCtx, scratchCanvas: sCanvas, scratchCtx: sCtx } = canvases;
  const thumbCanvas = new OffscreenCanvas(msg.thumbWidth, msg.thumbHeight);
  const thumbCtx = thumbCanvas.getContext('2d', { willReadFrequently: true });
  if (!thumbCtx) {
    workerScope.postMessage({
      type: 'error',
      jobId,
      message: 'OffscreenCanvas thumbnail 2D context unavailable',
    });
    return;
  }

  pCtx.clearRect(0, 0, msg.width, msg.height);
  sCtx.clearRect(0, 0, msg.width, msg.height);

  const frames: WorkerFilmstripSnapshot[] = [];
  activeCleanup = () => {
    for (const f of frames) {
      f.bitmap.close();
    }
    frames.length = 0;
  };

  const captureThumb = (): ImageBitmap => {
    thumbCtx.clearRect(0, 0, msg.thumbWidth, msg.thumbHeight);
    thumbCtx.drawImage(pCanvas, 0, 0, msg.thumbWidth, msg.thumbHeight);
    return thumbCanvas.transferToImageBitmap();
  };

  const sampleSteps = msg.sampleSteps;
  let sampleIdx = 0;
  if (sampleSteps[sampleIdx] === 0) {
    frames.push({ step: 0, bitmap: captureThumb() });
    sampleIdx++;
  }

  const ops = msg.ops;
  const totalOps = ops.length;
  let opIdx = 0;
  let lastProgressAt = performance.now();

  const runSlice = () => {
    sliceTimer = null;
    if (jobId !== activeJobId) return;

    const sliceStart = performance.now();
    try {
      while (opIdx < totalOps && sampleIdx < sampleSteps.length) {
        applyWorkerOperation(
          ops[opIdx],
          msg.pointsBuffer,
          pCtx,
          sCanvas,
          sCtx,
          msg.width,
          msg.height,
          opIdx,
          boundaryMask,
        );
        opIdx++;

        if (opIdx === sampleSteps[sampleIdx]) {
          frames.push({ step: opIdx, bitmap: captureThumb() });
          sampleIdx++;
        }

        if (performance.now() - sliceStart >= SLICE_BUDGET_MS) {
          break;
        }
      }

      if (jobId !== activeJobId) return;

      const now = performance.now();
      if (opIdx < totalOps && sampleIdx < sampleSteps.length) {
        if (now - lastProgressAt >= PROGRESS_INTERVAL_MS) {
          lastProgressAt = now;
          workerScope.postMessage({
            type: 'progress',
            jobId,
            completed: opIdx,
            total: msg.total,
          });
        }
        sliceTimer = setTimeout(runSlice, 0);
        return;
      }

      const outFrames = frames.slice();
      frames.length = 0;
      activeCleanup = null;
      const transferables: Transferable[] = outFrames.map((f) => f.bitmap);
      workerScope.postMessage(
        {
          type: 'filmstrip-done',
          jobId,
          frames: outFrames,
        },
        transferables,
      );
    } catch (err) {
      cancelActiveJob();
      workerScope.postMessage({
        type: 'error',
        jobId,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  runSlice();
}

workerScope.onmessage = (event: MessageEvent<RenderWorkerRequest>) => {
  const msg = event.data;
  if (msg.type === 'preview-ack') {
    if (msg.jobId === activeJobId) {
      previewInFlight = false;
    }
    return;
  }
  if (msg.type === 'cancel') {
    if (msg.jobId === activeJobId) {
      activeJobId++;
      cancelActiveJob();
    }
    return;
  }
  if (msg.type === 'render') {
    startRenderJob(msg);
    return;
  }
  if (msg.type === 'filmstrip') {
    startFilmstripJob(msg);
  }
};
