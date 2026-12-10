import {
  vectorizeRasterRgbaToLineArt,
  type VectorizeStage,
} from './rasterLineArtCore';
import type {
  VectorizeWorkerRequest,
  VectorizeWorkerResponse,
} from './lineArtVectorizeWorkerProtocol';

interface PendingVectorizeJob {
  jobId: number;
  resolve: (result: { svg: string; suggestedColors: string[] }) => void;
  reject: (err: unknown) => void;
  onStage?: (stage: VectorizeStage) => void;
}

let sharedWorker: Worker | null = null;
let workerFailed = false;
let nextJobId = 1;
const pendingJobs = new Map<number, PendingVectorizeJob>();

export function isLineArtWorkerSupported(): boolean {
  return typeof Worker !== 'undefined';
}

function failAllPending(reason: Error): void {
  for (const job of pendingJobs.values()) {
    job.reject(reason);
  }
  pendingJobs.clear();
}

function getOrCreateWorker(): Worker | null {
  if (workerFailed || !isLineArtWorkerSupported()) return null;
  if (sharedWorker) return sharedWorker;

  try {
    const worker = new Worker(new URL('./lineArtVectorizeWorker.ts', import.meta.url), {
      type: 'module',
    });
    worker.onmessage = (event: MessageEvent<VectorizeWorkerResponse>) => {
      const msg = event.data;
      const job = pendingJobs.get(msg.jobId);
      if (!job) return;

      if (msg.type === 'progress') {
        job.onStage?.(msg.stage);
        return;
      }

      pendingJobs.delete(msg.jobId);
      if (msg.type === 'done') {
        job.resolve({ svg: msg.svg, suggestedColors: msg.suggestedColors });
      } else {
        job.reject(new Error(msg.message || 'Line-art vectorization failed'));
      }
    };
    worker.onerror = (err) => {
      workerFailed = true;
      worker.terminate();
      sharedWorker = null;
      failAllPending(new Error(err.message || 'Line-art vectorization worker failed'));
    };
    sharedWorker = worker;
    return worker;
  } catch {
    workerFailed = true;
    return null;
  }
}

/**
 * Vectorizes a decoded RGBA pixel buffer off the main UI thread via a dedicated Web Worker
 * (falling back cleanly to main-thread execution if Web Workers are unavailable).
 * Note: Transfers `rawData.buffer` when using the worker; callers must not read `rawData` afterward.
 */
export async function vectorizeRasterOffMainThread(
  rawData: Uint8ClampedArray,
  width: number,
  height: number,
  options?: {
    isCroppedArt?: boolean;
    onStage?: (stage: VectorizeStage) => void;
  },
): Promise<{ svg: string; suggestedColors: string[] }> {
  const worker = getOrCreateWorker();
  if (!worker) {
    return vectorizeRasterRgbaToLineArt(rawData, width, height, options);
  }

  // Ensure we transfer an owned tightly-sized ArrayBuffer (never a sliced view over a larger buffer)
  const ownedBuffer: ArrayBuffer =
    rawData.byteOffset === 0 &&
    rawData.byteLength === rawData.buffer.byteLength &&
    rawData.buffer instanceof ArrayBuffer
      ? rawData.buffer
      : rawData.slice().buffer;

  const jobId = nextJobId++;
  return new Promise<{ svg: string; suggestedColors: string[] }>((resolve, reject) => {
    pendingJobs.set(jobId, {
      jobId,
      resolve,
      reject,
      onStage: options?.onStage,
    });
    const req: VectorizeWorkerRequest = {
      jobId,
      rgbaBuffer: ownedBuffer,
      width,
      height,
      isCroppedArt: Boolean(options?.isCroppedArt),
    };
    try {
      worker.postMessage(req, [ownedBuffer]);
    } catch {
      pendingJobs.delete(jobId);
      workerFailed = true;
      worker.terminate();
      sharedWorker = null;
      try {
        resolve(
          vectorizeRasterRgbaToLineArt(new Uint8ClampedArray(ownedBuffer), width, height, options),
        );
      } catch (fallbackErr) {
        reject(fallbackErr);
      }
    }
  });
}
