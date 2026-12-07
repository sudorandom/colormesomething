import { StrokeTool, type DrawingOperation } from '../gen/coloring/v1/artwork_pb';
import type { StrokePointLike } from './strokeRenderer';

export const WORKER_POINT_STRIDE = 6; // x, y, pressure, tilt, dtMs, twist

export type WorkerOp =
  | {
      kind: 'fill';
      x: number;
      y: number;
      color: string;
      opacity: number;
      dynamicBoundary: boolean;
    }
  | {
      kind: 'stroke';
      tool: StrokeTool;
      color: string;
      opacity: number;
      size: number;
      seed: number;
      pointOffset: number;
      pointCount: number;
    }
  | {
      kind: 'noop';
    };

export interface PackedWorkerOperations {
  ops: WorkerOp[];
  pointsBuffer: Float32Array;
  hasBoundaryFill: boolean;
}

export interface WorkerCheckpointSnapshot {
  step: number;
  bitmap: ImageBitmap;
}

export interface WorkerFilmstripSnapshot {
  step: number;
  bitmap: ImageBitmap;
}

export type RenderWorkerRequest =
  | {
      type: 'render';
      jobId: number;
      width: number;
      height: number;
      startIdx: number;
      target: number;
      checkpointInterval: number;
      maxCheckpoints: number;
      ops: WorkerOp[];
      pointsBuffer: Float32Array;
      initialBitmap?: ImageBitmap;
      maskKey?: string;
      boundaryMask?: Uint8Array;
    }
  | {
      type: 'filmstrip';
      jobId: number;
      width: number;
      height: number;
      thumbWidth: number;
      thumbHeight: number;
      total: number;
      sampleSteps: number[];
      ops: WorkerOp[];
      pointsBuffer: Float32Array;
      maskKey?: string;
      boundaryMask?: Uint8Array;
    }
  | {
      type: 'preview-ack';
      jobId: number;
    }
  | {
      type: 'cancel';
      jobId: number;
    };

export type RenderWorkerResponse =
  | {
      type: 'progress';
      jobId: number;
      completed: number;
      total: number;
      previewBitmap?: ImageBitmap;
    }
  | {
      type: 'done';
      jobId: number;
      bitmap: ImageBitmap;
      checkpoints: WorkerCheckpointSnapshot[];
    }
  | {
      type: 'filmstrip-done';
      jobId: number;
      frames: WorkerFilmstripSnapshot[];
    }
  | {
      type: 'error';
      jobId: number;
      message: string;
    };

/**
 * Estimates whether replaying `operations[startIdx..target-1]` is heavy enough to benefit
 * from off-main-thread Web Worker rendering (vs. instant <10ms synchronous replay).
 */
export function shouldUseAsyncRender(
  operations: readonly DrawingOperation[],
  startIdx: number,
  target: number,
): boolean {
  const clampedStart = Math.max(0, Math.min(startIdx, operations.length));
  const clampedTarget = Math.max(clampedStart, Math.min(target, operations.length));
  const count = clampedTarget - clampedStart;
  if (count <= 0) return false;
  if (count > 24) return true;

  let fillCount = 0;
  let totalPoints = 0;
  let heavyBrushPoints = 0;

  for (let i = clampedStart; i < clampedTarget; i++) {
    const op = operations[i];
    if (op.action.case === 'fill') {
      fillCount++;
      if (fillCount > 2) return true;
    } else if (op.action.case === 'stroke') {
      const stroke = op.action.value;
      const pts = stroke.points.length;
      totalPoints += pts;
      if (stroke.tool === StrokeTool.CRAYON || stroke.tool === StrokeTool.PENCIL) {
        heavyBrushPoints += pts;
        if (heavyBrushPoints > 600) return true;
      }
      if (totalPoints > 2000) return true;
    }
  }

  return false;
}

/**
 * Packs `operations[startIdx..target-1]` into lightweight descriptors plus a single
 * contiguous `Float32Array` so stroke points transfer to the Web Worker zero-copy.
 */
export function packWorkerOperations(
  operations: readonly DrawingOperation[],
  startIdx: number,
  target: number,
): PackedWorkerOperations {
  const clampedStart = Math.max(0, Math.min(startIdx, operations.length));
  const clampedTarget = Math.max(clampedStart, Math.min(target, operations.length));

  let totalPoints = 0;
  let hasBoundaryFill = false;
  for (let i = clampedStart; i < clampedTarget; i++) {
    const op = operations[i];
    if (op.action.case === 'stroke') {
      totalPoints += op.action.value.points.length;
    } else if (op.action.case === 'fill' && !op.action.value.dynamicBoundary) {
      hasBoundaryFill = true;
    }
  }

  const pointsBuffer = new Float32Array(totalPoints * WORKER_POINT_STRIDE);
  const ops: WorkerOp[] = new Array(clampedTarget - clampedStart);
  let pointCursor = 0;

  for (let i = clampedStart; i < clampedTarget; i++) {
    const op = operations[i];
    const outIdx = i - clampedStart;
    if (op.action.case === 'fill') {
      const fill = op.action.value;
      ops[outIdx] = {
        kind: 'fill',
        x: fill.x,
        y: fill.y,
        color: fill.color,
        opacity: fill.opacity,
        dynamicBoundary: fill.dynamicBoundary,
      };
    } else if (op.action.case === 'stroke') {
      const stroke = op.action.value;
      const pts = stroke.points;
      const offset = pointCursor;
      for (let p = 0; p < pts.length; p++) {
        const base = (pointCursor + p) * WORKER_POINT_STRIDE;
        const pt = pts[p];
        pointsBuffer[base] = pt.x;
        pointsBuffer[base + 1] = pt.y;
        pointsBuffer[base + 2] = pt.pressure;
        pointsBuffer[base + 3] = pt.tilt;
        pointsBuffer[base + 4] = pt.dtMs;
        pointsBuffer[base + 5] = pt.twist;
      }
      pointCursor += pts.length;
      ops[outIdx] = {
        kind: 'stroke',
        tool: stroke.tool,
        color: stroke.color,
        opacity: stroke.opacity,
        size: stroke.size,
        seed: stroke.seed,
        pointOffset: offset,
        pointCount: pts.length,
      };
    } else {
      ops[outIdx] = { kind: 'noop' };
    }
  }

  return { ops, pointsBuffer, hasBoundaryFill };
}

/**
 * Unpacks a stroke's slice from the shared `Float32Array` buffer into `StrokePointLike[]`.
 */
export function unpackWorkerStrokePoints(
  pointsBuffer: Float32Array,
  pointOffset: number,
  pointCount: number,
): StrokePointLike[] {
  const out: StrokePointLike[] = new Array(pointCount);
  for (let i = 0; i < pointCount; i++) {
    const base = (pointOffset + i) * WORKER_POINT_STRIDE;
    out[i] = {
      x: pointsBuffer[base],
      y: pointsBuffer[base + 1],
      pressure: pointsBuffer[base + 2],
      tilt: pointsBuffer[base + 3],
      dtMs: pointsBuffer[base + 4],
      twist: pointsBuffer[base + 5],
    };
  }
  return out;
}
