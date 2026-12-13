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
  classifySnapshotTier,
  shouldCaptureBaseSnapshot,
  WORKER_POINT_STRIDE,
  type RenderWorkerRequest,
  type RenderWorkerResponse,
  type SnapshotCapturePolicy,
  type WorkerCheckpointSnapshot,
  type WorkerFilmstripSnapshot,
  type WorkerOp,
} from './artworkRenderWorkerProtocol';
import { MIN_SOURCE_OVER_FILL_OPACITY } from './floodFill';
import {
  isDirectBlendStrokeTool,
  renderPackedCustomBrushStroke,
} from './brushes/runtimeRegistry';
import { renderPackedStrokeToScratch } from './strokeRenderer';

const SLICE_BUDGET_MS = 16;
const PROGRESS_INTERVAL_MS = 55;
const PREVIEW_INTERVAL_MS = 900;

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

let cachedBoundaryMask: Uint8Array | null = null;

type QueuedJobRequest =
  | Extract<RenderWorkerRequest, { type: 'render' }>
  | Extract<RenderWorkerRequest, { type: 'filmstrip' }>;

let activeJobId = 0;
let sliceTimer: ReturnType<typeof setTimeout> | null = null;
let sliceScheduled = false;
let pendingSliceCallback: (() => void) | null = null;
let queuedStartRequest: QueuedJobRequest | null = null;
let activeCleanup: (() => void) | null = null;
let previewInFlight = false;

// Zero-clamp macrotask yield using MessageChannel (avoids HTML5 4ms setTimeout nesting clamp
// while still yielding to process incoming cancel / preview-ack messages promptly).
const sliceChannel = typeof MessageChannel !== 'undefined' ? new MessageChannel() : null;
if (sliceChannel) {
  sliceChannel.port1.onmessage = () => {
    sliceScheduled = false;
    const cb = pendingSliceCallback;
    pendingSliceCallback = null;
    cb?.();
  };
}

function scheduleNextSlice(cb: () => void): void {
  pendingSliceCallback = cb;
  if (sliceChannel) {
    if (!sliceScheduled) {
      sliceScheduled = true;
      sliceChannel.port2.postMessage(null);
    }
  } else {
    if (sliceTimer !== null) {
      clearTimeout(sliceTimer);
    }
    sliceTimer = setTimeout(() => {
      sliceTimer = null;
      const next = pendingSliceCallback;
      pendingSliceCallback = null;
      next?.();
    }, 0);
  }
}

function discardQueuedStartRequest(): void {
  if (!queuedStartRequest) return;
  if (queuedStartRequest.type === 'render') {
    queuedStartRequest.initialBitmap?.close();
  }
  queuedStartRequest = null;
}

function getWorker2dContext(
  canvas: OffscreenCanvas,
  willReadFrequently = false,
): OffscreenCanvasRenderingContext2D | null {
  try {
    const ctx = canvas.getContext('2d', {
      ...(willReadFrequently ? { willReadFrequently: true } : {}),
      colorSpace: 'srgb',
    });
    if (ctx) return ctx;
  } catch {
    // Older browsers that reject colorSpace option fall back below
  }
  return willReadFrequently
    ? canvas.getContext('2d', { willReadFrequently: true })
    : canvas.getContext('2d');
}

function ensureCanvases(width: number, height: number): {
  paintCanvas: OffscreenCanvas;
  paintCtx: OffscreenCanvasRenderingContext2D;
  scratchCanvas: OffscreenCanvas;
  scratchCtx: OffscreenCanvasRenderingContext2D;
  previewCanvas: OffscreenCanvas;
  previewCtx: OffscreenCanvasRenderingContext2D;
} {
  // Use CPU-backed 2D context for paintCanvas (flood-fill & smudge readbacks), while keeping
  // scratchCanvas & previewCanvas GPU-eligible so dense vector brushes (Glitter, Splatter,
  // Brush Pen, Crayon) rasterize on hardware instead of single-threaded software Skia.
  if (!paintCanvas || paintCanvas.width !== width || paintCanvas.height !== height) {
    paintCanvas = new OffscreenCanvas(width, height);
    paintCtx = getWorker2dContext(paintCanvas, true);
  }
  if (!scratchCanvas || scratchCanvas.width !== width || scratchCanvas.height !== height) {
    scratchCanvas = new OffscreenCanvas(width, height);
    scratchCtx = getWorker2dContext(scratchCanvas, false);
  }
  if (!previewCanvas || previewCanvas.width !== width || previewCanvas.height !== height) {
    previewCanvas = new OffscreenCanvas(width, height);
    previewCtx = getWorker2dContext(previewCanvas, false);
  }
  if (!paintCtx || !scratchCtx || !previewCtx) {
    throw new Error('OffscreenCanvas 2D context unavailable in render worker');
  }
  return { paintCanvas, paintCtx, scratchCanvas, scratchCtx, previewCanvas, previewCtx };
}

function cancelActiveJob(): void {
  previewInFlight = false;
  pendingSliceCallback = null;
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
  hasNonPureMaskPaint: boolean,
  boundaryMask: Uint8Array | undefined,
): boolean {
  if (op.kind === 'fill') {
    const px = op.x * width;
    const py = op.y * height;
    if (!isWithinCanvasBounds(px, py, width, height)) {
      return hasNonPureMaskPaint;
    }

    const region = computeArtworkFillRegion(
      pCtx,
      width,
      height,
      px,
      py,
      op.color,
      op.dynamicBoundary,
      hasNonPureMaskPaint,
      boundaryMask,
      true,
    );
    if (!region) return hasNonPureMaskPaint;

    const alpha = clampOpOpacity(op.opacity);
    compositeFloodFillRegion(pCtx, sCanvas, sCtx, region, alpha, width, height);
    return hasNonPureMaskPaint || op.dynamicBoundary || alpha < MIN_SOURCE_OVER_FILL_OPACITY;
  }

  if (op.kind === 'stroke') {
    if (op.pointCount === 0) return true;
    if (isDirectBlendStrokeTool(op.tool)) {
      if (op.clipToRegion && boundaryMask) {
        const startBase = op.pointOffset * WORKER_POINT_STRIDE;
        const startX = pointsBuffer[startBase];
        const startY = pointsBuffer[startBase + 1];
        const region = computeRegionClipMask(
          boundaryMask,
          width,
          height,
          startX * width,
          startY * height,
        );
        if (region) {
          const maskCanvas = createRegionMaskCanvas(region);
          if (maskCanvas) {
            try {
              const { minX, minY, boxWidth, boxHeight } = region;
              sCtx.drawImage(
                pCtx.canvas,
                minX,
                minY,
                boxWidth,
                boxHeight,
                minX,
                minY,
                boxWidth,
                boxHeight,
              );
              renderPackedCustomBrushStroke(
                sCtx,
                sCanvas,
                {
                  tool: op.tool,
                  color: op.color,
                  opacity: op.opacity,
                  size: op.size,
                  seed: op.seed,
                },
                pointsBuffer,
                op.pointOffset,
                op.pointCount,
                WORKER_POINT_STRIDE,
                width,
                height,
              );
              maskCanvasToRegion(sCtx, maskCanvas, region, width, height);
              pCtx.save();
              pCtx.globalCompositeOperation = 'destination-out';
              pCtx.drawImage(maskCanvas, minX, minY);
              pCtx.globalCompositeOperation = 'source-over';
              pCtx.drawImage(sCanvas, minX, minY, boxWidth, boxHeight, minX, minY, boxWidth, boxHeight);
              pCtx.restore();
              sCtx.clearRect(minX, minY, boxWidth, boxHeight);
            } finally {
              releaseMaskCanvas(maskCanvas);
            }
            return true;
          }
        }
      }
      renderPackedCustomBrushStroke(
        pCtx,
        pCtx.canvas,
        {
          tool: op.tool,
          color: op.color,
          opacity: op.opacity,
          size: op.size,
          seed: op.seed,
        },
        pointsBuffer,
        op.pointOffset,
        op.pointCount,
        WORKER_POINT_STRIDE,
        width,
        height,
      );
      return true;
    }

    let bounds = renderPackedStrokeToScratch(
      sCtx,
      {
        tool: op.tool,
        color: op.color,
        opacity: op.opacity,
        size: op.size,
        seed: op.seed,
      },
      pointsBuffer,
      op.pointOffset,
      op.pointCount,
      width,
      height,
    );
    if (!bounds) return true;
    if (op.clipToRegion && boundaryMask) {
      const startBase = op.pointOffset * WORKER_POINT_STRIDE;
      const startX = pointsBuffer[startBase];
      const startY = pointsBuffer[startBase + 1];
      const region = computeRegionClipMask(
        boundaryMask,
        width,
        height,
        startX * width,
        startY * height,
      );
      if (region) {
        const maskCanvas = createRegionMaskCanvas(region);
        if (maskCanvas) {
          try {
            maskCanvasToRegion(sCtx, maskCanvas, region, width, height);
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
      compositeScratchStroke(pCtx, sCanvas, sCtx, op.tool, op.opacity, width, height, op.color, bounds);
    }
    return true;
  }

  return hasNonPureMaskPaint;
}

function startRenderJob(msg: Extract<RenderWorkerRequest, { type: 'render' }>): void {
  cancelActiveJob();
  activeJobId = msg.jobId;
  const jobId = msg.jobId;

  if (msg.boundaryMask) {
    cachedBoundaryMask = msg.boundaryMask;
  }
  const boundaryMask = msg.boundaryMask ?? cachedBoundaryMask ?? undefined;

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
    blitCopy(pCtx, msg.initialBitmap);
    msg.initialBitmap.close();
  }
  sCtx.clearRect(0, 0, msg.width, msg.height);

  const ops = msg.ops;
  const totalOps = ops.length;
  const target = msg.target;
  const startIdx = msg.startIdx;
  const checkpointInterval = Math.max(1, msg.checkpointInterval);
  const maxCheckpoints = Math.max(0, msg.maxCheckpoints);
  const nearCheckpointInterval = Math.max(0, msg.nearCheckpointInterval ?? 0);
  const maxNearCheckpoints = Math.max(0, msg.maxNearCheckpoints ?? 0);
  const tailSnapshotCount = Math.max(0, msg.tailSnapshotCount ?? 0);
  const pinnedBaseStep = Math.max(0, msg.pinnedBaseStep ?? 0);
  const snapshotPolicy: SnapshotCapturePolicy = {
    checkpointInterval,
    maxCheckpoints,
    nearCheckpointInterval,
    maxNearCheckpoints,
    tailSnapshotCount,
    pinnedBaseStep,
  };
  const allowPreviews = msg.allowPreviews ?? true;
  let hasNonPureMaskPaint = msg.initialHasNonPureMaskPaint ?? startIdx > 0;

  const deepCheckpoints = new Map<number, ImageBitmap>();
  const nearCheckpoints = new Map<number, ImageBitmap>();
  const tailSnapshots = new Map<number, ImageBitmap>();
  let baseSnapshotBitmap: ImageBitmap | null = null;
  let baseSnapshotStep = 0;
  activeCleanup = () => {
    for (const bmp of deepCheckpoints.values()) {
      bmp.close();
    }
    deepCheckpoints.clear();
    for (const bmp of nearCheckpoints.values()) {
      bmp.close();
    }
    nearCheckpoints.clear();
    for (const bmp of tailSnapshots.values()) {
      bmp.close();
    }
    tailSnapshots.clear();
    if (baseSnapshotBitmap) {
      baseSnapshotBitmap.close();
      baseSnapshotBitmap = null;
    }
    baseSnapshotStep = 0;
  };

  const storeBoundedBitmap = (
    map: Map<number, ImageBitmap>,
    limit: number,
    step: number,
    bitmap: ImageBitmap,
  ) => {
    if (limit <= 0) {
      bitmap.close();
      return;
    }
    if (map.has(step)) {
      bitmap.close();
      return;
    }
    if (map.size >= limit) {
      const oldestKey = map.keys().next().value;
      if (oldestKey !== undefined) {
        map.get(oldestKey)?.close();
        map.delete(oldestKey);
      }
    }
    map.set(step, bitmap);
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
        hasNonPureMaskPaint = applyWorkerOperation(
          ops[opIdx],
          msg.pointsBuffer,
          pCtx,
          sCanvas,
          sCtx,
          msg.width,
          msg.height,
          hasNonPureMaskPaint,
          boundaryMask,
        );
        opIdx++;

        const step = startIdx + opIdx;
        if (
          maxCheckpoints > 0 ||
          maxNearCheckpoints > 0 ||
          tailSnapshotCount > 0 ||
          pinnedBaseStep > 0
        ) {
          const tier = classifySnapshotTier(step, target, snapshotPolicy);
          const isBase = shouldCaptureBaseSnapshot(step, target, pinnedBaseStep);
          if (tier === 'deep' && maxCheckpoints > 0 && !deepCheckpoints.has(step)) {
            storeBoundedBitmap(deepCheckpoints, maxCheckpoints, step, captureSnapshotBitmap());
          } else if (tier === 'near' && maxNearCheckpoints > 0 && !nearCheckpoints.has(step)) {
            storeBoundedBitmap(nearCheckpoints, maxNearCheckpoints, step, captureSnapshotBitmap());
          } else if (tier === 'recent' && tailSnapshotCount > 0 && !tailSnapshots.has(step)) {
            storeBoundedBitmap(tailSnapshots, tailSnapshotCount, step, captureSnapshotBitmap());
          }
          if (isBase && (tier !== 'deep' || maxCheckpoints === 0)) {
            baseSnapshotBitmap?.close();
            baseSnapshotBitmap = captureSnapshotBitmap();
            baseSnapshotStep = step;
          }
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
          if (allowPreviews && !previewInFlight && now - lastPreviewAt >= PREVIEW_INTERVAL_MS) {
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
        scheduleNextSlice(runSlice);
        return;
      }

      const finalBitmap = captureSnapshotBitmap();
      const checkpointList: WorkerCheckpointSnapshot[] = [];
      const transferables: Transferable[] = [finalBitmap];
      for (const [step, bmp] of deepCheckpoints.entries()) {
        checkpointList.push({
          step,
          bitmap: bmp,
          tier: 'deep',
          ...(step === pinnedBaseStep ? { isBaseSnapshot: true } : {}),
        });
        transferables.push(bmp);
      }
      deepCheckpoints.clear();
      for (const [step, bmp] of nearCheckpoints.entries()) {
        checkpointList.push({ step, bitmap: bmp, tier: 'near' });
        transferables.push(bmp);
      }
      nearCheckpoints.clear();
      for (const [step, bmp] of tailSnapshots.entries()) {
        checkpointList.push({ step, bitmap: bmp, tier: 'recent' });
        transferables.push(bmp);
      }
      tailSnapshots.clear();
      if (baseSnapshotBitmap && baseSnapshotStep > 0) {
        checkpointList.push({
          step: baseSnapshotStep,
          bitmap: baseSnapshotBitmap,
          isBaseSnapshot: true,
        });
        transferables.push(baseSnapshotBitmap);
        baseSnapshotBitmap = null;
        baseSnapshotStep = 0;
      }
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

  if (msg.boundaryMask) {
    cachedBoundaryMask = msg.boundaryMask;
  }
  const boundaryMask = msg.boundaryMask ?? cachedBoundaryMask ?? undefined;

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

  const {
    paintCanvas: pCanvas,
    paintCtx: pCtx,
    scratchCanvas: sCanvas,
    scratchCtx: sCtx,
    previewCanvas: prCanvas,
    previewCtx: prCtx,
  } = canvases;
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
  const keyframes: WorkerFilmstripSnapshot[] = [];
  activeCleanup = () => {
    for (const f of frames) {
      f.bitmap.close();
    }
    frames.length = 0;
    for (const kf of keyframes) {
      kf.bitmap.close();
    }
    keyframes.length = 0;
  };

  const captureThumb = (): ImageBitmap => {
    thumbCtx.clearRect(0, 0, msg.thumbWidth, msg.thumbHeight);
    thumbCtx.drawImage(pCanvas, 0, 0, msg.thumbWidth, msg.thumbHeight);
    return thumbCanvas.transferToImageBitmap();
  };

  const captureFullKeyframe = (): ImageBitmap => {
    prCtx.clearRect(0, 0, msg.width, msg.height);
    prCtx.drawImage(pCanvas, 0, 0);
    return prCanvas.transferToImageBitmap();
  };

  const sampleSteps = msg.sampleSteps;
  const keyframeSteps = msg.keyframeSteps ?? [];
  let sampleIdx = 0;
  let keyframeIdx = 0;
  if (sampleSteps[sampleIdx] === 0) {
    frames.push({ step: 0, bitmap: captureThumb() });
    sampleIdx++;
  }
  while (keyframeIdx < keyframeSteps.length && keyframeSteps[keyframeIdx] <= 0) {
    keyframeIdx++;
  }

  const ops = msg.ops;
  const totalOps = ops.length;
  let opIdx = 0;
  let hasNonPureMaskPaint = false;
  let lastProgressAt = performance.now();

  const runSlice = () => {
    sliceTimer = null;
    if (jobId !== activeJobId) return;

    const sliceStart = performance.now();
    try {
      while (
        opIdx < totalOps &&
        (sampleIdx < sampleSteps.length || keyframeIdx < keyframeSteps.length)
      ) {
        hasNonPureMaskPaint = applyWorkerOperation(
          ops[opIdx],
          msg.pointsBuffer,
          pCtx,
          sCanvas,
          sCtx,
          msg.width,
          msg.height,
          hasNonPureMaskPaint,
          boundaryMask,
        );
        opIdx++;

        if (sampleIdx < sampleSteps.length && opIdx === sampleSteps[sampleIdx]) {
          frames.push({ step: opIdx, bitmap: captureThumb() });
          sampleIdx++;
        }
        if (keyframeIdx < keyframeSteps.length && opIdx === keyframeSteps[keyframeIdx]) {
          keyframes.push({ step: opIdx, bitmap: captureFullKeyframe() });
          keyframeIdx++;
        }

        if (performance.now() - sliceStart >= SLICE_BUDGET_MS) {
          break;
        }
      }

      if (jobId !== activeJobId) return;

      const now = performance.now();
      if (
        opIdx < totalOps &&
        (sampleIdx < sampleSteps.length || keyframeIdx < keyframeSteps.length)
      ) {
        if (frames.length > 0 || keyframes.length > 0) {
          lastProgressAt = now;
          const chunkFrames = frames.slice();
          frames.length = 0;
          const chunkKeyframes = keyframes.slice();
          keyframes.length = 0;
          const transferables: Transferable[] = [
            ...chunkFrames.map((f) => f.bitmap),
            ...chunkKeyframes.map((kf) => kf.bitmap),
          ];
          workerScope.postMessage(
            {
              type: 'filmstrip-chunk',
              jobId,
              completed: opIdx,
              total: msg.total,
              ...(chunkFrames.length > 0 ? { frames: chunkFrames } : {}),
              ...(chunkKeyframes.length > 0 ? { keyframes: chunkKeyframes } : {}),
            },
            transferables,
          );
        } else if (now - lastProgressAt >= PROGRESS_INTERVAL_MS) {
          lastProgressAt = now;
          workerScope.postMessage({
            type: 'progress',
            jobId,
            completed: opIdx,
            total: msg.total,
          });
        }
        scheduleNextSlice(runSlice);
        return;
      }

      const outFrames = frames.slice();
      frames.length = 0;
      const outKeyframes = keyframes.slice();
      keyframes.length = 0;
      activeCleanup = null;
      const transferables: Transferable[] = [
        ...outFrames.map((f) => f.bitmap),
        ...outKeyframes.map((kf) => kf.bitmap),
      ];
      workerScope.postMessage(
        {
          type: 'filmstrip-done',
          jobId,
          frames: outFrames,
          ...(outKeyframes.length > 0 ? { keyframes: outKeyframes } : {}),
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

function flushQueuedStartRequest(): void {
  const req = queuedStartRequest;
  queuedStartRequest = null;
  if (!req || req.jobId !== activeJobId) {
    if (req && req.type === 'render') {
      req.initialBitmap?.close();
    }
    return;
  }
  if (req.type === 'render') {
    startRenderJob(req);
  } else {
    startFilmstripJob(req);
  }
}

function enqueueJobRequest(msg: QueuedJobRequest): void {
  // Always retain the latest boundary mask even if this request gets superseded before running
  if (msg.boundaryMask) {
    cachedBoundaryMask = msg.boundaryMask;
  }
  discardQueuedStartRequest();
  cancelActiveJob();
  activeJobId = msg.jobId;
  queuedStartRequest = msg;
  // Defer execution by one macrotask turn so any already-queued cancel/render messages
  // in the worker's FIFO mailbox drain first and superseded scrub jobs cost 0ms.
  scheduleNextSlice(flushQueuedStartRequest);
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
    if (queuedStartRequest?.jobId === msg.jobId) {
      discardQueuedStartRequest();
    }
    if (msg.jobId === activeJobId) {
      activeJobId++;
      cancelActiveJob();
    }
    return;
  }
  if (msg.type === 'render' || msg.type === 'filmstrip') {
    enqueueJobRequest(msg);
  }
};
