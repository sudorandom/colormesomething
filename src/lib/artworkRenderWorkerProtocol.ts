import { StrokeTool, type DrawingOperation } from '../gen/coloring/v1/artwork_pb';
import { getBrushRuntimeSpec } from './brushes/runtimeRegistry';
import type { StrokePointLike } from './strokeRenderer';

export const WORKER_POINT_STRIDE = 7; // x, y, pressure, tilt, dtMs, twist, azimuth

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
      clipToRegion?: boolean;
    }
  | {
      kind: 'noop';
    };

export interface PackedWorkerOperations {
  ops: WorkerOp[];
  pointsBuffer: Float32Array;
  hasBoundaryFill: boolean;
}

export type SnapshotTier = 'deep' | 'near' | 'recent';

export interface WorkerCheckpointSnapshot {
  step: number;
  bitmap: ImageBitmap;
  tier?: SnapshotTier;
  isBaseSnapshot?: boolean;
}

export interface SnapshotCapturePolicy {
  checkpointInterval: number;
  maxCheckpoints: number;
  nearCheckpointInterval?: number;
  maxNearCheckpoints?: number;
  tailSnapshotCount?: number;
  pinnedBaseStep?: number;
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
      nearCheckpointInterval?: number;
      maxNearCheckpoints?: number;
      tailSnapshotCount?: number;
      pinnedBaseStep?: number;
      allowPreviews?: boolean;
      initialHasNonPureMaskPaint?: boolean;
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
      keyframeSteps?: number[];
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
      type: 'filmstrip-chunk';
      jobId: number;
      completed: number;
      total: number;
      frames?: WorkerFilmstripSnapshot[];
      keyframes?: WorkerFilmstripSnapshot[];
    }
  | {
      type: 'filmstrip-done';
      jobId: number;
      frames: WorkerFilmstripSnapshot[];
      keyframes?: WorkerFilmstripSnapshot[];
    }
  | {
      type: 'error';
      jobId: number;
      message: string;
    };

/**
 * Shared snapshot capture policy used by both ArtworkEngine (for skip-mask barriers and sync
 * renders) and the render worker so checkpoint boundaries never drift out of sync.
 * Strictly requires `step < target` so a checkpoint slot is never wasted duplicating `paintCanvas`.
 */
export function shouldCaptureCoarseCheckpoint(
  step: number,
  target: number,
  checkpointInterval: number,
  maxCheckpoints: number,
): boolean {
  if (maxCheckpoints <= 0 || checkpointInterval <= 0 || step <= 0 || step >= target) {
    return false;
  }
  if (step % checkpointInterval !== 0) {
    return false;
  }
  const tailWindow = maxCheckpoints * checkpointInterval;
  return target - step <= tailWindow;
}

export function shouldCaptureNearCheckpoint(
  step: number,
  target: number,
  nearInterval: number,
  maxNear: number,
  deepInterval = 0,
): boolean {
  if (maxNear <= 0 || nearInterval <= 0 || step <= 0 || step >= target) {
    return false;
  }
  if (step % nearInterval !== 0) {
    return false;
  }
  if (deepInterval > 0 && step % deepInterval === 0) {
    return false;
  }
  // Allow +1 interval of slack so skipping a step that coincides with deepInterval still yields maxNear hits
  const tailWindow = (maxNear + 1) * nearInterval;
  return target - step <= tailWindow;
}

export function shouldCaptureTailSnapshot(
  step: number,
  target: number,
  tailSnapshotCount: number,
): boolean {
  return tailSnapshotCount > 0 && step > 0 && step < target && target - step <= tailSnapshotCount;
}

export function shouldCaptureBaseSnapshot(
  step: number,
  target: number,
  pinnedBaseStep = 0,
): boolean {
  return pinnedBaseStep > 0 && step === pinnedBaseStep && step < target;
}

export function classifySnapshotTier(
  step: number,
  target: number,
  policy: SnapshotCapturePolicy,
): SnapshotTier | null {
  if (
    shouldCaptureCoarseCheckpoint(
      step,
      target,
      policy.checkpointInterval,
      policy.maxCheckpoints,
    )
  ) {
    return 'deep';
  }
  if (
    shouldCaptureNearCheckpoint(
      step,
      target,
      policy.nearCheckpointInterval ?? 0,
      policy.maxNearCheckpoints ?? 0,
      policy.checkpointInterval,
    )
  ) {
    return 'near';
  }
  if (shouldCaptureTailSnapshot(step, target, policy.tailSnapshotCount ?? 0)) {
    return 'recent';
  }
  return null;
}

/**
 * Estimates whether replaying `operations[startIdx..target-1]` is heavy enough to benefit
 * from off-main-thread Web Worker rendering (vs. instant <10ms synchronous replay).
 */
export function shouldUseAsyncRender(
  operations: readonly DrawingOperation[],
  startIdx: number,
  target: number,
  skipMask?: Uint8Array | null,
): boolean {
  const clampedStart = Math.max(0, Math.min(startIdx, operations.length));
  const clampedTarget = Math.max(clampedStart, Math.min(target, operations.length));
  const count = clampedTarget - clampedStart;
  if (count <= 0) return false;

  let effectiveCount = 0;
  let fillCount = 0;
  let totalPoints = 0;
  let heavyBrushPoints = 0;

  for (let i = clampedStart; i < clampedTarget; i++) {
    if (skipMask && skipMask[i] === 1) continue;
    effectiveCount++;
    if (effectiveCount > 24) return true;

    const op = operations[i];
    if (op.action.case === 'fill') {
      fillCount++;
      if (fillCount > 2) return true;
    } else if (op.action.case === 'stroke') {
      const stroke = op.action.value;
      const pts = stroke.points.length;
      totalPoints += pts;
      const spec = getBrushRuntimeSpec(stroke.tool);
      if (
        stroke.tool === StrokeTool.CRAYON ||
        stroke.tool === StrokeTool.PENCIL ||
        spec.pipeline === 'direct-blend' ||
        spec.preserveRawCadence
      ) {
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
  skipMask?: Uint8Array | null,
): PackedWorkerOperations {
  const clampedStart = Math.max(0, Math.min(startIdx, operations.length));
  const clampedTarget = Math.max(clampedStart, Math.min(target, operations.length));

  let totalPoints = 0;
  let hasBoundaryFill = false;
  for (let i = clampedStart; i < clampedTarget; i++) {
    if (skipMask && skipMask[i] === 1) continue;
    const op = operations[i];
    if (op.action.case === 'stroke') {
      totalPoints += op.action.value.points.length;
      if (op.action.value.clipToRegion) {
        hasBoundaryFill = true;
      }
    } else if (op.action.case === 'fill' && !op.action.value.dynamicBoundary) {
      hasBoundaryFill = true;
    }
  }

  const pointsBuffer = new Float32Array(totalPoints * WORKER_POINT_STRIDE);
  const ops: WorkerOp[] = new Array(clampedTarget - clampedStart);
  let pointCursor = 0;

  for (let i = clampedStart; i < clampedTarget; i++) {
    const outIdx = i - clampedStart;
    if (skipMask && skipMask[i] === 1) {
      ops[outIdx] = { kind: 'noop' };
      continue;
    }
    const op = operations[i];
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
        pointsBuffer[base + 6] = pt.azimuth ?? 0;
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
        ...(stroke.clipToRegion ? { clipToRegion: true } : {}),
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
      azimuth: pointsBuffer[base + 6],
    };
  }
  return out;
}
