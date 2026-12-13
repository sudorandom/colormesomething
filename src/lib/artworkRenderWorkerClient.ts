import type { DrawingOperation } from '../gen/coloring/v1/artwork_pb';
import ArtworkRenderWorker from './artworkRenderWorker?worker&inline';
import {
  packWorkerOperations,
  type RenderWorkerRequest,
  type RenderWorkerResponse,
  type WorkerCheckpointSnapshot,
  type WorkerFilmstripSnapshot,
} from './artworkRenderWorkerProtocol';

export interface RenderProgressUpdate {
  completed: number;
  total: number;
  previewBitmap?: ImageBitmap;
}

export interface WorkerRenderParams {
  width: number;
  height: number;
  operations: readonly DrawingOperation[];
  startIdx: number;
  target: number;
  checkpointInterval: number;
  maxCheckpoints: number;
  nearCheckpointInterval?: number;
  maxNearCheckpoints?: number;
  tailSnapshotCount?: number;
  pinnedBaseStep?: number;
  allowPreviews?: boolean;
  initialHasNonPureMaskPaint?: boolean;
  skipMask?: Uint8Array | null;
  initialCanvas?: HTMLCanvasElement;
  maskKey?: string;
  boundaryMask?: Uint8Array;
  onProgress?: (update: RenderProgressUpdate) => void;
}

export interface WorkerRenderResult {
  bitmap: ImageBitmap;
  checkpoints: WorkerCheckpointSnapshot[];
}

export interface WorkerFilmstripChunk {
  completed: number;
  total: number;
  frames: WorkerFilmstripSnapshot[];
  keyframes: WorkerFilmstripSnapshot[];
}

export interface WorkerFilmstripParams {
  width: number;
  height: number;
  thumbWidth: number;
  thumbHeight: number;
  operations: readonly DrawingOperation[];
  total: number;
  sampleSteps: number[];
  keyframeSteps?: number[];
  maskKey?: string;
  boundaryMask?: Uint8Array;
  onProgress?: (update: { completed: number; total: number }) => void;
  onChunk?: (chunk: WorkerFilmstripChunk) => void;
}

export interface WorkerFilmstripResult {
  frames: WorkerFilmstripSnapshot[];
  keyframes: WorkerFilmstripSnapshot[];
}

export interface ActiveWorkerJob<T> {
  promise: Promise<T | null>;
  cancel: (hard?: boolean) => void;
}

export function isRenderWorkerSupported(): boolean {
  return (
    typeof Worker !== 'undefined' &&
    typeof OffscreenCanvas !== 'undefined' &&
    typeof createImageBitmap === 'function'
  );
}

interface PendingJob {
  jobId: number;
  kind: 'render' | 'filmstrip';
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  onProgress?: (update: RenderProgressUpdate) => void;
  onFilmstripChunk?: (chunk: WorkerFilmstripChunk) => void;
}

const WORKER_INACTIVITY_TIMEOUT_MS = 45_000;

export class ArtworkRenderWorkerClient {
  private worker: Worker | null = null;
  private workerFailed = false;
  private nextJobId = 1;
  private pending: PendingJob | null = null;
  private sentMaskRef: Uint8Array | null = null;
  private watchdogTimer: ReturnType<typeof setTimeout> | null = null;

  private clearWatchdog(): void {
    if (this.watchdogTimer !== null) {
      clearTimeout(this.watchdogTimer);
      this.watchdogTimer = null;
    }
  }

  private armWatchdog(jobId: number): void {
    this.clearWatchdog();
    this.watchdogTimer = setTimeout(() => {
      this.watchdogTimer = null;
      if (this.pending?.jobId !== jobId) return;
      const pending = this.pending;
      this.pending = null;
      this.sentMaskRef = null;
      if (this.worker) {
        this.worker.terminate();
        this.worker = null;
      }
      pending.reject(new Error('Render worker timed out'));
    }, WORKER_INACTIVITY_TIMEOUT_MS);
  }

  private ensureWorker(): Worker | null {
    if (this.workerFailed || !isRenderWorkerSupported()) return null;
    if (this.worker) return this.worker;

    try {
      // Inline classic Blob worker avoids WebKit/WKWebView module-worker issues on capacitor://localhost
      const worker = new ArtworkRenderWorker();
      worker.onmessage = (event: MessageEvent<RenderWorkerResponse>) => {
        this.handleMessage(event.data);
      };
      worker.onmessageerror = () => {
        this.clearWatchdog();
        const pending = this.pending;
        this.pending = null;
        this.workerFailed = true;
        this.sentMaskRef = null;
        worker.terminate();
        this.worker = null;
        pending?.reject(new Error('Render worker message deserialization failed'));
      };
      worker.onerror = (err) => {
        this.clearWatchdog();
        const pending = this.pending;
        this.pending = null;
        this.workerFailed = true;
        this.sentMaskRef = null;
        worker.terminate();
        this.worker = null;
        pending?.reject(new Error(err.message || 'Render worker failed'));
      };
      this.worker = worker;
      return worker;
    } catch {
      this.workerFailed = true;
      return null;
    }
  }

  private handleMessage(msg: RenderWorkerResponse): void {
    const pending = this.pending;
    if (!pending || pending.jobId !== msg.jobId) {
      // Stale job response: immediately release any transferred ImageBitmaps
      if (msg.type === 'progress') {
        msg.previewBitmap?.close();
      } else if (msg.type === 'done') {
        msg.bitmap.close();
        for (const cp of msg.checkpoints) cp.bitmap.close();
      } else if (msg.type === 'filmstrip-chunk') {
        if (msg.frames) {
          for (const f of msg.frames) f.bitmap.close();
        }
        if (msg.keyframes) {
          for (const kf of msg.keyframes) kf.bitmap.close();
        }
      } else if (msg.type === 'filmstrip-done') {
        for (const f of msg.frames) f.bitmap.close();
        if (msg.keyframes) {
          for (const kf of msg.keyframes) kf.bitmap.close();
        }
      }
      return;
    }

    if (msg.type === 'progress') {
      this.armWatchdog(pending.jobId);
      const hasPreview = Boolean(msg.previewBitmap);
      pending.onProgress?.({
        completed: msg.completed,
        total: msg.total,
        previewBitmap: msg.previewBitmap,
      });
      if (hasPreview && this.worker) {
        const jobId = msg.jobId;
        const sendAck = () => {
          if (this.worker && this.pending?.jobId === jobId) {
            this.worker.postMessage({ type: 'preview-ack', jobId } satisfies RenderWorkerRequest);
          }
        };
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(sendAck);
        } else {
          sendAck();
        }
      }
      return;
    }

    if (msg.type === 'filmstrip-chunk' && pending.kind === 'filmstrip') {
      this.armWatchdog(pending.jobId);
      const frames = msg.frames ?? [];
      const keyframes = msg.keyframes ?? [];
      if (pending.onFilmstripChunk) {
        pending.onFilmstripChunk({
          completed: msg.completed,
          total: msg.total,
          frames,
          keyframes,
        });
      } else {
        for (const f of frames) f.bitmap.close();
        for (const kf of keyframes) kf.bitmap.close();
      }
      pending.onProgress?.({ completed: msg.completed, total: msg.total });
      return;
    }

    this.clearWatchdog();
    this.pending = null;

    if (msg.type === 'error') {
      pending.reject(new Error(msg.message));
      return;
    }

    if (msg.type === 'done' && pending.kind === 'render') {
      pending.resolve({
        bitmap: msg.bitmap,
        checkpoints: msg.checkpoints,
      } satisfies WorkerRenderResult);
      return;
    }

    if (msg.type === 'filmstrip-done' && pending.kind === 'filmstrip') {
      pending.resolve({
        frames: msg.frames,
        keyframes: msg.keyframes ?? [],
      } satisfies WorkerFilmstripResult);
    }
  }

  cancelCurrent(hard = false): void {
    this.clearWatchdog();
    const prev = this.pending;
    this.pending = null;
    if (hard && this.worker) {
      this.worker.terminate();
      this.worker = null;
      this.sentMaskRef = null;
    } else if (prev && this.worker) {
      const cancelMsg: RenderWorkerRequest = { type: 'cancel', jobId: prev.jobId };
      this.worker.postMessage(cancelMsg);
    }
    if (prev) {
      prev.resolve(null);
    }
  }

  startRender(params: WorkerRenderParams): ActiveWorkerJob<WorkerRenderResult> | null {
    const worker = this.ensureWorker();
    if (!worker) return null;

    this.cancelCurrent();
    const jobId = this.nextJobId++;
    let cancelled = false;

    const promise = new Promise<WorkerRenderResult | null>((resolve, reject) => {
      this.pending = {
        jobId,
        kind: 'render',
        resolve: resolve as (value: unknown) => void,
        reject,
        onProgress: params.onProgress,
      };

      const dispatch = async () => {
        try {
          let initialBitmap: ImageBitmap | undefined;
          if (params.initialCanvas && params.startIdx > 0) {
            try {
              initialBitmap = await createImageBitmap(params.initialCanvas, {
                colorSpaceConversion: 'none',
              });
            } catch {
              initialBitmap = await createImageBitmap(params.initialCanvas);
            }
            if (cancelled || this.pending?.jobId !== jobId) {
              initialBitmap.close();
              return;
            }
          }

          const packed = packWorkerOperations(
            params.operations,
            params.startIdx,
            params.target,
            params.skipMask,
          );
          const transferables: Transferable[] = [packed.pointsBuffer.buffer];
          if (initialBitmap) transferables.push(initialBitmap);

          let maskToSend: Uint8Array | undefined;
          let sentMaskNow = false;
          if (packed.hasBoundaryFill && params.boundaryMask) {
            if (params.boundaryMask !== this.sentMaskRef) {
              maskToSend = params.boundaryMask.slice();
              transferables.push(maskToSend.buffer);
              sentMaskNow = true;
            }
          }

          const request: RenderWorkerRequest = {
            type: 'render',
            jobId,
            width: params.width,
            height: params.height,
            startIdx: params.startIdx,
            target: params.target,
            checkpointInterval: params.checkpointInterval,
            maxCheckpoints: params.maxCheckpoints,
            nearCheckpointInterval: params.nearCheckpointInterval,
            maxNearCheckpoints: params.maxNearCheckpoints,
            tailSnapshotCount: params.tailSnapshotCount,
            pinnedBaseStep: params.pinnedBaseStep,
            allowPreviews: params.allowPreviews,
            initialHasNonPureMaskPaint: params.initialHasNonPureMaskPaint,
            ops: packed.ops,
            pointsBuffer: packed.pointsBuffer,
            initialBitmap,
            maskKey: params.maskKey,
            boundaryMask: maskToSend,
          };

          worker.postMessage(request, transferables);
          this.armWatchdog(jobId);
          if (sentMaskNow && params.boundaryMask) {
            this.sentMaskRef = params.boundaryMask;
          }
        } catch (err) {
          if (this.pending?.jobId === jobId) {
            this.clearWatchdog();
            this.pending = null;
            reject(err);
          }
        }
      };

      void dispatch();
    });

    return {
      promise,
      cancel: (hard = false) => {
        cancelled = true;
        if (this.pending?.jobId === jobId) {
          this.cancelCurrent(hard);
        }
      },
    };
  }

  startFilmstrip(params: WorkerFilmstripParams): ActiveWorkerJob<WorkerFilmstripResult> | null {
    const worker = this.ensureWorker();
    if (!worker) return null;

    this.cancelCurrent();
    const jobId = this.nextJobId++;

    const promise = new Promise<WorkerFilmstripResult | null>((resolve, reject) => {
      this.pending = {
        jobId,
        kind: 'filmstrip',
        resolve: resolve as (value: unknown) => void,
        reject,
        onProgress: params.onProgress
          ? (u) => params.onProgress?.({ completed: u.completed, total: u.total })
          : undefined,
        onFilmstripChunk: params.onChunk,
      };

      try {
        const packed = packWorkerOperations(params.operations, 0, params.total);
        const transferables: Transferable[] = [packed.pointsBuffer.buffer];

        let maskToSend: Uint8Array | undefined;
        let sentMaskNow = false;
        if (packed.hasBoundaryFill && params.boundaryMask) {
          if (params.boundaryMask !== this.sentMaskRef) {
            maskToSend = params.boundaryMask.slice();
            transferables.push(maskToSend.buffer);
            sentMaskNow = true;
          }
        }

        const request: RenderWorkerRequest = {
          type: 'filmstrip',
          jobId,
          width: params.width,
          height: params.height,
          thumbWidth: params.thumbWidth,
          thumbHeight: params.thumbHeight,
          total: params.total,
          sampleSteps: params.sampleSteps,
          ...(params.keyframeSteps && params.keyframeSteps.length > 0
            ? { keyframeSteps: params.keyframeSteps }
            : {}),
          ops: packed.ops,
          pointsBuffer: packed.pointsBuffer,
          maskKey: params.maskKey,
          boundaryMask: maskToSend,
        };

        worker.postMessage(request, transferables);
        this.armWatchdog(jobId);
        if (sentMaskNow && params.boundaryMask) {
          this.sentMaskRef = params.boundaryMask;
        }
      } catch (err) {
        if (this.pending?.jobId === jobId) {
          this.clearWatchdog();
          this.pending = null;
          reject(err);
        }
      }
    });

    return {
      promise,
      cancel: (hard = false) => {
        if (this.pending?.jobId === jobId) {
          this.cancelCurrent(hard);
        }
      },
    };
  }
}

export const artworkRenderWorker = new ArtworkRenderWorkerClient();
export const replayFilmstripWorker = new ArtworkRenderWorkerClient();
