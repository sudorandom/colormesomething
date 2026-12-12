import type { AutoDetectedKind, VectorizeStage, VectorizeTuning } from './rasterLineArtCore';

export interface VectorizeWorkerRequest {
  jobId: number;
  kind?: 'vectorize' | 'preview-base-mask';
  rgbaBuffer: ArrayBuffer;
  width: number;
  height: number;
  isCroppedArt: boolean;
  tuning?: VectorizeTuning;
  cachedAutoKind?: AutoDetectedKind | null;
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
      type: 'preview-base-mask-done';
      baseMaskBuffer: ArrayBuffer;
      autoKind: AutoDetectedKind | null;
    }
  | {
      jobId: number;
      type: 'error';
      message: string;
    };
