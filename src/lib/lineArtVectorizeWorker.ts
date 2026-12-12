/// <reference lib="webworker" />

import { extractBaseLineArtMask, vectorizeRasterRgbaToLineArt } from './rasterLineArtCore';
import type {
  VectorizeWorkerRequest,
  VectorizeWorkerResponse,
} from './lineArtVectorizeWorkerProtocol';

const workerScope = self as unknown as DedicatedWorkerGlobalScope;

function post(msg: VectorizeWorkerResponse, transfer?: Transferable[]): void {
  if (transfer && transfer.length > 0) {
    workerScope.postMessage(msg, transfer);
  } else {
    workerScope.postMessage(msg);
  }
}

workerScope.onmessage = (event: MessageEvent<VectorizeWorkerRequest>) => {
  const { jobId, kind, rgbaBuffer, width, height, isCroppedArt, tuning, cachedAutoKind } =
    event.data;
  try {
    const rawData = new Uint8ClampedArray(rgbaBuffer);
    if (kind === 'preview-base-mask') {
      const { baseMask, autoKind } = extractBaseLineArtMask(rawData, width, height, {
        isCroppedArt,
        tuning,
        cachedAutoKind,
      });
      const baseMaskBuffer = baseMask.slice().buffer;
      post(
        {
          jobId,
          type: 'preview-base-mask-done',
          baseMaskBuffer,
          autoKind,
        },
        [baseMaskBuffer],
      );
      return;
    }
    const { svg, suggestedColors } = vectorizeRasterRgbaToLineArt(rawData, width, height, {
      isCroppedArt,
      tuning,
      onStage: (stage) => {
        post({ jobId, type: 'progress', stage });
      },
    });
    post({ jobId, type: 'done', svg, suggestedColors });
  } catch (err) {
    post({
      jobId,
      type: 'error',
      message: err instanceof Error ? err.message : 'Line-art vectorization failed',
    });
  }
};
