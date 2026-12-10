import type { VectorizeStage } from './rasterLineArtCore';

export interface VectorizeWorkerRequest {
  jobId: number;
  rgbaBuffer: ArrayBuffer;
  width: number;
  height: number;
  isCroppedArt: boolean;
}

export type VectorizeWorkerResponse =
  | {
      jobId: number;
      type: 'progress';
      stage: VectorizeStage;
    }
  | {
      jobId: number;
      type: 'done';
      svg: string;
      suggestedColors: string[];
    }
  | {
      jobId: number;
      type: 'error';
      message: string;
    };
