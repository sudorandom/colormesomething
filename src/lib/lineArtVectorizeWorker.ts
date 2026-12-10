/// <reference lib="webworker" />

import { vectorizeRasterRgbaToLineArt } from './rasterLineArtCore';
import type {
  VectorizeWorkerRequest,
  VectorizeWorkerResponse,
} from './lineArtVectorizeWorkerProtocol';

const workerScope = self as unknown as DedicatedWorkerGlobalScope;

function post(msg: VectorizeWorkerResponse): void {
  workerScope.postMessage(msg);
}

workerScope.onmessage = (event: MessageEvent<VectorizeWorkerRequest>) => {
  const { jobId, rgbaBuffer, width, height, isCroppedArt } = event.data;
  try {
    const rawData = new Uint8ClampedArray(rgbaBuffer);
    const { svg, suggestedColors } = vectorizeRasterRgbaToLineArt(rawData, width, height, {
      isCroppedArt,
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
