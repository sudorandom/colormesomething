import SheetLayerWorker from './sheetLayerWorker?worker&inline';
import type {
  SheetLayerWorkerRequest,
  SheetLayerWorkerResponse,
} from './sheetLayerWorker';

export interface OffMainThreadSheetRasterResult {
  width: number;
  height: number;
  bitmap: ImageBitmap;
  boundaryMask: Uint8Array;
  pbBytes: Uint8Array;
}

interface PendingSheetJob {
  resolve: (result: OffMainThreadSheetRasterResult | null) => void;
  timer: ReturnType<typeof setTimeout> | null;
}

const SHEET_WORKER_TIMEOUT_MS = 15_000;

let sharedWorker: Worker | null = null;
let workerFailed = false;
let nextJobId = 1;
const pendingJobs = new Map<number, PendingSheetJob>();
let workerFactoryOverride: (() => Worker) | null = null;

export function isSheetLayerWorkerSupported(): boolean {
  if (workerFailed) return false;
  if (workerFactoryOverride) return true;
  return (
    typeof Worker !== 'undefined' &&
    typeof OffscreenCanvas !== 'undefined' &&
    typeof createImageBitmap === 'function'
  );
}

export function setSheetLayerWorkerFactoryForTests(factory: (() => Worker) | null): void {
  workerFactoryOverride = factory;
  workerFailed = false;
  if (sharedWorker) {
    try {
      sharedWorker.terminate();
    } catch {
      // Ignore terminate errors
    }
    sharedWorker = null;
  }
  for (const job of pendingJobs.values()) {
    if (job.timer !== null) clearTimeout(job.timer);
    job.resolve(null);
  }
  pendingJobs.clear();
}

function failAllPendingAndDisableWorker(): void {
  workerFailed = true;
  if (sharedWorker) {
    try {
      sharedWorker.terminate();
    } catch {
      // Ignore terminate errors
    }
    sharedWorker = null;
  }
  const entries = Array.from(pendingJobs.values());
  pendingJobs.clear();
  for (const job of entries) {
    if (job.timer !== null) clearTimeout(job.timer);
    job.resolve(null);
  }
}

function getOrCreateWorker(): Worker | null {
  if (workerFailed) return null;
  if (sharedWorker) return sharedWorker;
  try {
    const worker = workerFactoryOverride ? workerFactoryOverride() : new SheetLayerWorker();
    worker.onmessage = (event: MessageEvent<SheetLayerWorkerResponse>) => {
      const msg = event.data;
      const job = pendingJobs.get(msg.jobId);
      if (!job) {
        if (msg.type === 'done') {
          msg.bitmap?.close?.();
        }
        return;
      }
      pendingJobs.delete(msg.jobId);
      if (job.timer !== null) clearTimeout(job.timer);
      if (msg.type === 'done') {
        job.resolve({
          width: msg.width,
          height: msg.height,
          bitmap: msg.bitmap,
          boundaryMask: new Uint8Array(msg.boundaryMask),
          pbBytes: new Uint8Array(msg.pbBytes),
        });
      } else {
        job.resolve(null);
      }
    };
    worker.onerror = () => {
      failAllPendingAndDisableWorker();
    };
    sharedWorker = worker;
    return worker;
  } catch {
    workerFailed = true;
    return null;
  }
}

/**
 * Decodes and rasterizes a `.pb` (CMS1-deflated or raw protobuf `SheetLayer`) payload
 * completely off the main thread in a dedicated Web Worker.
 * Returns `null` if workers / OffscreenCanvas are unavailable or fail, so callers can
 * cleanly fall back to main-thread rasterization.
 */
export function rasterizeSheetLayerOffMainThread(
  bytes: Uint8Array,
  maxDim?: number,
): Promise<OffMainThreadSheetRasterResult | null> {
  if (!isSheetLayerWorkerSupported() || bytes.byteLength === 0) {
    return Promise.resolve(null);
  }
  const worker = getOrCreateWorker();
  if (!worker) {
    return Promise.resolve(null);
  }

  // Copy into a transferable ArrayBuffer so the caller's bytes stay intact if fallback is needed
  const payload = new Uint8Array(bytes.byteLength);
  payload.set(bytes);
  const transferBuf = payload.buffer;

  const jobId = nextJobId++;
  return new Promise<OffMainThreadSheetRasterResult | null>((resolve) => {
    const timer = setTimeout(() => {
      if (!pendingJobs.has(jobId)) return;
      pendingJobs.delete(jobId);
      resolve(null);
    }, SHEET_WORKER_TIMEOUT_MS);

    pendingJobs.set(jobId, { resolve, timer });

    try {
      const req: SheetLayerWorkerRequest = {
        jobId,
        bytes: transferBuf,
        ...(maxDim ? { maxDim } : {}),
      };
      worker.postMessage(req, [transferBuf]);
    } catch {
      pendingJobs.delete(jobId);
      clearTimeout(timer);
      failAllPendingAndDisableWorker();
      resolve(null);
    }
  });
}
