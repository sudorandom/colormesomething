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

export interface WorkerFilmstripParams {
  width: number;
  height: number;
  thumbWidth: number;
  thumbHeight: number;
  operations: readonly DrawingOperation[];
  total: number;
  sampleSteps: number[];
  maskKey?: string;
  boundaryMask?: Uint8Array;
  onProgress?: (update: { completed: number; total: number }) => void;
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
}

export class ArtworkRenderWorkerClient {
  private worker: Worker | null = null;
  private workerFailed = false;
  private nextJobId = 1;
  private pending: PendingJob | null = null;
  private sentMaskKey = '';

  private ensureWorker(): Worker | null {
    if (this.workerFailed || !isRenderWorkerSupported()) return null;
    if (this.worker) return this.worker;

    try {
      // Inline classic Blob worker avoids WebKit/WKWebView module-worker issues on capacitor://localhost
      const worker = new ArtworkRenderWorker();
      worker.onmessage = (event: MessageEvent<RenderWorkerResponse>) => {
        this.handleMessage(event.data);
      };
      worker.onerror = (err) => {
        const pending = this.pending;
        this.pending = null;
        this.workerFailed = true;
        this.sentMaskKey = '';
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
      } else if (msg.type === 'filmstrip-done') {
        for (const f of msg.frames) f.bitmap.close();
      }
      return;
    }

    if (msg.type === 'progress') {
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
      pending.resolve(msg.frames);
    }
  }

  cancelCurrent(hard = false): void {
    const prev = this.pending;
    this.pending = null;
    if (hard && this.worker) {
      this.worker.terminate();
      this.worker = null;
      this.sentMaskKey = '';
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
            initialBitmap = await createImageBitmap(params.initialCanvas);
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
          if (packed.hasBoundaryFill && params.boundaryMask && params.maskKey) {
            if (params.maskKey !== this.sentMaskKey) {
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
            allowPreviews: params.allowPreviews,
            initialHasNonPureMaskPaint: params.initialHasNonPureMaskPaint,
            ops: packed.ops,
            pointsBuffer: packed.pointsBuffer,
            initialBitmap,
            maskKey: params.maskKey,
            boundaryMask: maskToSend,
          };

          worker.postMessage(request, transferables);
          if (sentMaskNow && params.maskKey) {
            this.sentMaskKey = params.maskKey;
          }
        } catch (err) {
          if (this.pending?.jobId === jobId) {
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

  startFilmstrip(params: WorkerFilmstripParams): ActiveWorkerJob<WorkerFilmstripSnapshot[]> | null {
    const worker = this.ensureWorker();
    if (!worker) return null;

    this.cancelCurrent();
    const jobId = this.nextJobId++;

    const promise = new Promise<WorkerFilmstripSnapshot[] | null>((resolve, reject) => {
      this.pending = {
        jobId,
        kind: 'filmstrip',
        resolve: resolve as (value: unknown) => void,
        reject,
        onProgress: params.onProgress
          ? (u) => params.onProgress?.({ completed: u.completed, total: u.total })
          : undefined,
      };

      try {
        const packed = packWorkerOperations(params.operations, 0, params.total);
        const transferables: Transferable[] = [packed.pointsBuffer.buffer];

        let maskToSend: Uint8Array | undefined;
        let sentMaskNow = false;
        if (packed.hasBoundaryFill && params.boundaryMask && params.maskKey) {
          if (params.maskKey !== this.sentMaskKey) {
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
          ops: packed.ops,
          pointsBuffer: packed.pointsBuffer,
          maskKey: params.maskKey,
          boundaryMask: maskToSend,
        };

        worker.postMessage(request, transferables);
        if (sentMaskNow && params.maskKey) {
          this.sentMaskKey = params.maskKey;
        }
      } catch (err) {
        if (this.pending?.jobId === jobId) {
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
