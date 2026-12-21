import {
  computeCanonicalSheetDimensions,
  decodeSheetLayerWithRawPbBytes,
  renderSheetLayerToCanvas,
} from './sheetLayer';

export interface SheetLayerWorkerRequest {
  jobId: number;
  bytes: ArrayBuffer;
  maxDim?: number;
}

export type SheetLayerWorkerResponse =
  | {
      type: 'done';
      jobId: number;
      width: number;
      height: number;
      bitmap: ImageBitmap;
      boundaryMask: ArrayBuffer;
      pbBytes: ArrayBuffer;
    }
  | {
      type: 'error';
      jobId: number;
      error: string;
    };

interface WorkerScopeLike {
  postMessage(message: SheetLayerWorkerResponse, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent<SheetLayerWorkerRequest>) => void) | null;
}

const workerScope = self as unknown as WorkerScopeLike;

function getWorkerSrgb2dContext(
  canvas: OffscreenCanvas,
): OffscreenCanvasRenderingContext2D | null {
  try {
    const ctx = canvas.getContext('2d', { willReadFrequently: true, colorSpace: 'srgb' });
    if (ctx) return ctx;
  } catch {
    // Older runtimes without colorSpace option fall back below
  }
  return canvas.getContext('2d', { willReadFrequently: true });
}

function toStandaloneArrayBuffer(view: Uint8Array): ArrayBuffer {
  if (view.byteOffset === 0 && view.byteLength === view.buffer.byteLength && view.buffer instanceof ArrayBuffer) {
    return view.buffer;
  }
  const copy = new Uint8Array(view.byteLength);
  copy.set(view);
  return copy.buffer;
}

workerScope.onmessage = (event: MessageEvent<SheetLayerWorkerRequest>) => {
  const { jobId, bytes, maxDim } = event.data;
  void (async () => {
    try {
      const { layer, pbBytes } = await decodeSheetLayerWithRawPbBytes(new Uint8Array(bytes));
      const { width, height } = computeCanonicalSheetDimensions(layer.width, layer.height, maxDim);

      const canvas = new OffscreenCanvas(width, height);
      const ctx = getWorkerSrgb2dContext(canvas);
      if (!ctx) {
        throw new Error('OffscreenCanvas 2D context unavailable');
      }

      renderSheetLayerToCanvas(layer, ctx, width, height);

      const rgba = ctx.getImageData(0, 0, width, height).data;
      const boundaryMask = new Uint8Array(width * height);
      for (let p = 0, i = 3; p < boundaryMask.length; p++, i += 4) {
        if (rgba[i] >= 128) {
          boundaryMask[p] = 1;
        }
      }

      const bitmap =
        typeof canvas.transferToImageBitmap === 'function'
          ? canvas.transferToImageBitmap()
          : await createImageBitmap(canvas);
      const pbBuffer = toStandaloneArrayBuffer(pbBytes);
      const maskBuffer = boundaryMask.buffer;

      workerScope.postMessage(
        {
          type: 'done',
          jobId,
          width,
          height,
          bitmap,
          boundaryMask: maskBuffer,
          pbBytes: pbBuffer,
        },
        [bitmap, maskBuffer, pbBuffer],
      );
    } catch (err) {
      workerScope.postMessage({
        type: 'error',
        jobId,
        error: err instanceof Error ? err.message : 'Sheet layer worker failed',
      });
    }
  })();
};
