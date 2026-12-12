import LineArtVectorizeWorker from './lineArtVectorizeWorker?worker&inline';
import {
  extractBaseLineArtMask,
  vectorizeRasterRgbaToLineArt,
  type AutoDetectedKind,
  type VectorizeStage,
  type VectorizeTuning,
} from './rasterLineArtCore';
import type {
  VectorizeWorkerRequest,
  VectorizeWorkerResponse,
} from './lineArtVectorizeWorkerProtocol';

interface PendingVectorizeJob {
  jobId: number;
  kind: 'vectorize';
  resolve: (result: { svg: string; suggestedColors: string[] }) => void;
  reject: (err: unknown) => void;
  onStage?: (stage: VectorizeStage) => void;
  fallbackData: Uint8ClampedArray;
  width: number;
  height: number;
  isCroppedArt: boolean;
  tuning?: VectorizeTuning;
  timer: ReturnType<typeof setTimeout> | null;
  signal?: AbortSignal;
  onAbort?: () => void;
}

interface PendingPreviewMaskJob {
  jobId: number;
  kind: 'preview-base-mask';
  resolve: (result: { baseMask: Uint8Array; autoKind: AutoDetectedKind | null }) => void;
  reject: (err: unknown) => void;
  fallbackData: Uint8ClampedArray;
  width: number;
  height: number;
  isCroppedArt: boolean;
  tuning?: VectorizeTuning;
  cachedAutoKind?: AutoDetectedKind | null;
  timer: ReturnType<typeof setTimeout> | null;
  signal?: AbortSignal;
  onAbort?: () => void;
}

type PendingJob = PendingVectorizeJob | PendingPreviewMaskJob;

const WORKER_JOB_TIMEOUT_MS = 25_000;

let sharedWorker: Worker | null = null;
let workerFailed = false;
let nextJobId = 1;
const pendingJobs = new Map<number, PendingJob>();
let workerFactoryOverride: (() => Worker) | null = null;

export function createImportAbortError(): Error {
  const err = new Error('Import cancelled');
  err.name = 'AbortError';
  return err;
}

export function isImportAbortError(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === 'AbortError' || err.message === 'Import cancelled')
  );
}

export function isLineArtWorkerSupported(): boolean {
  return workerFactoryOverride !== null || typeof Worker !== 'undefined';
}

export function setLineArtWorkerFactoryForTests(factory: (() => Worker) | null): void {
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
  pendingJobs.clear();
}

function yieldForUiPaint(signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(createImportAbortError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, 16);
    const onAbort = () => {
      clearTimeout(timer);
      reject(createImportAbortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function cleanupJobResources(job: PendingJob): void {
  if (job.timer !== null) {
    clearTimeout(job.timer);
    job.timer = null;
  }
  if (job.signal && job.onAbort) {
    job.signal.removeEventListener('abort', job.onAbort);
    job.onAbort = undefined;
  }
}

function runFallbackForJob(job: PendingJob): void {
  cleanupJobResources(job);
  if (job.signal?.aborted) {
    job.reject(createImportAbortError());
    return;
  }
  void yieldForUiPaint(job.signal).then(
    () => {
      if (job.signal?.aborted) {
        job.reject(createImportAbortError());
        return;
      }
      try {
        if (job.kind === 'preview-base-mask') {
          const result = extractBaseLineArtMask(job.fallbackData, job.width, job.height, {
            isCroppedArt: job.isCroppedArt,
            tuning: job.tuning,
            cachedAutoKind: job.cachedAutoKind,
          });
          if (job.signal?.aborted) {
            job.reject(createImportAbortError());
            return;
          }
          job.resolve(result);
          return;
        }
        const result = vectorizeRasterRgbaToLineArt(job.fallbackData, job.width, job.height, {
          isCroppedArt: job.isCroppedArt,
          tuning: job.tuning,
          onStage: job.onStage,
        });
        if (job.signal?.aborted) {
          job.reject(createImportAbortError());
          return;
        }
        job.resolve(result);
      } catch (err) {
        job.reject(err);
      }
    },
    (err) => {
      job.reject(err);
    },
  );
}

function fallbackAllPending(): void {
  const jobs = Array.from(pendingJobs.values());
  pendingJobs.clear();
  for (const job of jobs) {
    runFallbackForJob(job);
  }
}

function terminateSharedWorker(): void {
  if (!sharedWorker) return;
  try {
    sharedWorker.terminate();
  } catch {
    // Ignore terminate errors
  }
  sharedWorker = null;
}

function getOrCreateWorker(): Worker | null {
  if (workerFailed || !isLineArtWorkerSupported()) return null;
  if (sharedWorker) return sharedWorker;

  try {
    // Inline classic Blob worker avoids WebKit/WKWebView module-worker issues on capacitor://localhost
    const worker = workerFactoryOverride ? workerFactoryOverride() : new LineArtVectorizeWorker();
    worker.onmessage = (event: MessageEvent<VectorizeWorkerResponse>) => {
      const msg = event.data;
      const job = pendingJobs.get(msg.jobId);
      if (!job) return;

      if (job.signal?.aborted) {
        pendingJobs.delete(msg.jobId);
        cleanupJobResources(job);
        job.reject(createImportAbortError());
        return;
      }

      if (msg.type === 'progress') {
        if (job.kind === 'vectorize') {
          job.onStage?.(msg.stage);
        }
        return;
      }

      pendingJobs.delete(msg.jobId);
      cleanupJobResources(job);

      if (msg.type === 'done' && job.kind === 'vectorize') {
        job.resolve({ svg: msg.svg, suggestedColors: msg.suggestedColors });
      } else if (msg.type === 'preview-base-mask-done' && job.kind === 'preview-base-mask') {
        job.resolve({
          baseMask: new Uint8Array(msg.baseMaskBuffer),
          autoKind: msg.autoKind,
        });
      } else if (msg.type === 'error') {
        job.reject(new Error(msg.message || 'Line-art vectorization failed'));
      } else {
        job.reject(new Error('Unexpected line-art worker response'));
      }
    };
    const handleWorkerCrash = () => {
      try {
        worker.terminate();
      } catch {
        // Ignore terminate errors
      }
      if (sharedWorker !== worker) {
        return;
      }
      workerFailed = true;
      sharedWorker = null;
      fallbackAllPending();
    };
    worker.onerror = handleWorkerCrash;
    worker.onmessageerror = handleWorkerCrash;
    sharedWorker = worker;
    return worker;
  } catch {
    workerFailed = true;
    return null;
  }
}

/**
 * Vectorizes a decoded RGBA pixel buffer off the main UI thread via an inline Blob Web Worker,
 * automatically falling back to main-thread execution if Web Workers are unavailable or fail
 * (e.g. strict CSP or WKWebView worker restrictions). Supports AbortSignal cancellation,
 * immediately terminating the busy worker to free CPU/RAM on mobile devices.
 */
export async function vectorizeRasterOffMainThread(
  rawData: Uint8ClampedArray,
  width: number,
  height: number,
  options?: {
    isCroppedArt?: boolean;
    tuning?: VectorizeTuning;
    onStage?: (stage: VectorizeStage) => void;
    signal?: AbortSignal;
  },
): Promise<{ svg: string; suggestedColors: string[] }> {
  if (options?.signal?.aborted) {
    throw createImportAbortError();
  }

  const worker = getOrCreateWorker();
  if (!worker) {
    await yieldForUiPaint(options?.signal);
    if (options?.signal?.aborted) {
      throw createImportAbortError();
    }
    const result = vectorizeRasterRgbaToLineArt(rawData, width, height, options);
    if (options?.signal?.aborted) {
      throw createImportAbortError();
    }
    return result;
  }

  // Transfer an owned copy so `rawData` stays intact if we need to fall back to the main thread
  const transferBuffer = rawData.slice().buffer;
  const isCroppedArt = Boolean(options?.isCroppedArt);
  const jobId = nextJobId++;

  return new Promise<{ svg: string; suggestedColors: string[] }>((resolve, reject) => {
    const job: PendingVectorizeJob = {
      jobId,
      kind: 'vectorize',
      resolve,
      reject,
      onStage: options?.onStage,
      fallbackData: rawData,
      width,
      height,
      isCroppedArt,
      tuning: options?.tuning,
      timer: null,
      signal: options?.signal,
    };

    if (options?.signal) {
      const onAbort = () => {
        if (!pendingJobs.has(jobId)) return;
        pendingJobs.delete(jobId);
        cleanupJobResources(job);
        // Terminate the worker immediately so heavy image tracing stops burning iPad CPU/RAM
        if (pendingJobs.size === 0) {
          terminateSharedWorker();
        }
        reject(createImportAbortError());
      };
      job.onAbort = onAbort;
      options.signal.addEventListener('abort', onAbort, { once: true });
    }

    job.timer = setTimeout(() => {
      if (!pendingJobs.has(jobId)) return;
      // Terminate the hung worker and fall back ALL pending jobs so siblings are never stranded.
      // Do not permanently poison workerFailed for future smaller photos on a single timeout.
      terminateSharedWorker();
      fallbackAllPending();
    }, WORKER_JOB_TIMEOUT_MS);

    pendingJobs.set(jobId, job);

    const req: VectorizeWorkerRequest = {
      jobId,
      rgbaBuffer: transferBuffer,
      width,
      height,
      isCroppedArt,
      tuning: options?.tuning,
    };
    try {
      worker.postMessage(req, [transferBuffer]);
    } catch {
      workerFailed = true;
      terminateSharedWorker();
      fallbackAllPending();
    }
  });
}

/**
 * Extracts Stage 1 (base binary ink/edge mask) off the main UI thread for crisp 620px
 * Import Studio previews so adjusting Detail or Preset never stalls the slider or UI.
 */
export async function extractBaseLineArtMaskOffMainThread(
  rawData: Uint8ClampedArray,
  width: number,
  height: number,
  options?: {
    isCroppedArt?: boolean;
    tuning?: VectorizeTuning;
    cachedAutoKind?: AutoDetectedKind | null;
    signal?: AbortSignal;
  },
): Promise<{ baseMask: Uint8Array; autoKind: AutoDetectedKind | null }> {
  if (options?.signal?.aborted) {
    throw createImportAbortError();
  }

  const worker = getOrCreateWorker();
  if (!worker) {
    await yieldForUiPaint(options?.signal);
    if (options?.signal?.aborted) {
      throw createImportAbortError();
    }
    const result = extractBaseLineArtMask(rawData, width, height, {
      isCroppedArt: options?.isCroppedArt,
      tuning: options?.tuning,
      cachedAutoKind: options?.cachedAutoKind,
    });
    if (options?.signal?.aborted) {
      throw createImportAbortError();
    }
    return result;
  }

  const transferBuffer = rawData.slice().buffer;
  const isCroppedArt = Boolean(options?.isCroppedArt);
  const jobId = nextJobId++;

  return new Promise<{ baseMask: Uint8Array; autoKind: AutoDetectedKind | null }>(
    (resolve, reject) => {
      const job: PendingPreviewMaskJob = {
        jobId,
        kind: 'preview-base-mask',
        resolve,
        reject,
        fallbackData: rawData,
        width,
        height,
        isCroppedArt,
        tuning: options?.tuning,
        cachedAutoKind: options?.cachedAutoKind,
        timer: null,
        signal: options?.signal,
      };

      if (options?.signal) {
        const onAbort = () => {
          if (!pendingJobs.has(jobId)) return;
          pendingJobs.delete(jobId);
          cleanupJobResources(job);
          reject(createImportAbortError());
        };
        job.onAbort = onAbort;
        options.signal.addEventListener('abort', onAbort, { once: true });
      }

      job.timer = setTimeout(() => {
        if (!pendingJobs.has(jobId)) return;
        terminateSharedWorker();
        fallbackAllPending();
      }, WORKER_JOB_TIMEOUT_MS);

      pendingJobs.set(jobId, job);

      const req: VectorizeWorkerRequest = {
        jobId,
        kind: 'preview-base-mask',
        rgbaBuffer: transferBuffer,
        width,
        height,
        isCroppedArt,
        tuning: options?.tuning,
        cachedAutoKind: options?.cachedAutoKind,
      };
      try {
        worker.postMessage(req, [transferBuffer]);
      } catch {
        workerFailed = true;
        terminateSharedWorker();
        fallbackAllPending();
      }
    },
  );
}
