import type { DrawingOperation } from '../gen/coloring/v1/artwork_pb';
import {
  computePersistedSnapshotTargetStep,
  type ArtworkEngine,
} from './artworkEngine';
import {
  canvasToPngBlob,
  computePaintSnapshotFingerprint,
  decodePngBlobToDrawable,
  readBasePaintSnapshot,
  writePaintSnapshot,
  type DecodedBasePaintSnapshot,
  type PaintSnapshotRecord,
} from './renderCache';

export interface DecodedDrawable {
  source: CanvasImageSource;
  close: () => void;
}

export interface PaintSnapshotFlowDeps {
  readBase?: (params: {
    artworkId: string;
    sheetKey: string;
    width: number;
    height: number;
    operations: readonly DrawingOperation[];
    cursor: number;
  }) => Promise<DecodedBasePaintSnapshot | null>;
  decodeBlob?: (blob: Blob) => Promise<DecodedDrawable | null>;
  encodeCanvas?: (canvas: HTMLCanvasElement) => Promise<Blob | null>;
  writeSnapshot?: (record: PaintSnapshotRecord) => Promise<void>;
  now?: () => number;
}

export interface OperationDiffResult {
  firstDiffIdx: number;
  renderedPrefixDiverged: boolean;
  opsTruncatedOrReplaced: boolean;
}

/**
 * Compares the next operation list against the previously observed one to decide whether
 * live checkpoints or the rendered paint prefix must be invalidated before replaying.
 */
export function analyzeOperationDiff(params: {
  switchedArtwork: boolean;
  prevOps: readonly DrawingOperation[];
  nextOps: readonly DrawingOperation[];
  clampedCursor: number;
  prevCursor: number;
  renderedCount: number;
}): OperationDiffResult {
  let firstDiffIdx = -1;
  if (!params.switchedArtwork) {
    const commonLen = Math.min(params.clampedCursor, params.prevOps.length);
    for (let i = 0; i < commonLen; i++) {
      if (params.nextOps[i]?.id !== params.prevOps[i]?.id) {
        firstDiffIdx = i;
        break;
      }
    }
  }
  const renderedPrefixDiverged =
    firstDiffIdx !== -1 && firstDiffIdx < Math.min(params.prevCursor, params.renderedCount);
  const opsTruncatedOrReplaced =
    params.switchedArtwork ||
    firstDiffIdx !== -1 ||
    params.nextOps.length < params.prevOps.length;
  return { firstDiffIdx, renderedPrefixDiverged, opsTruncatedOrReplaced };
}

export function computeCanvasRenderSignature(params: {
  engineId: number;
  artworkId: string;
  operations: readonly DrawingOperation[];
  clampedCursor: number;
}): string {
  const firstOpId = params.clampedCursor > 0 ? (params.operations[0]?.id ?? '') : '';
  const lastOpId =
    params.clampedCursor > 0 ? (params.operations[params.clampedCursor - 1]?.id ?? '') : '';
  return `${params.engineId}:${params.artworkId}:${params.clampedCursor}:${firstOpId}:${lastOpId}`;
}

/**
 * Decides whether the canvas open/reload path should attempt base-snapshot hydration from
 * `renderCache` before replaying the remaining tail operations.
 */
export function shouldHydrateBaseSnapshot(params: {
  clampedCursor: number;
  operations?: readonly DrawingOperation[];
  switchedArtwork: boolean;
  renderedCount: number;
  hydratingSnapshot: boolean;
  hasActiveRenderJob: boolean;
}): boolean {
  return (
    computePersistedSnapshotTargetStep(params.clampedCursor, params.operations) > 0 &&
    (params.switchedArtwork ||
      (params.renderedCount === 0 && !params.hydratingSnapshot && !params.hasActiveRenderJob))
  );
}

export interface PersistedSnapshotPlan {
  step: number;
  fingerprint: string;
  savedSnapshotKey: string;
  paint: HTMLCanvasElement;
  over: HTMLCanvasElement | null;
}

/**
 * Resolves the base snapshot candidate (`<= cursor - 50`, or step 50 fallback for 51..99 ops)
 * and its dedupe key without starting any PNG encoding yet.
 */
export function resolveBaseSnapshotPlan(params: {
  engine: ArtworkEngine;
  artworkId: string;
  sheetKey: string;
  operations: readonly DrawingOperation[];
  cursor: number;
}): PersistedSnapshotPlan | null {
  if (!params.artworkId || computePersistedSnapshotTargetStep(params.cursor, params.operations) <= 0) {
    return null;
  }
  const candidate = params.engine.getPersistedSnapshotCandidate(params.cursor, params.operations);
  if (!candidate) return null;
  const { width, height } = params.engine.lineArt;
  const fingerprint = computePaintSnapshotFingerprint({
    sheetKey: params.sheetKey,
    width,
    height,
    operations: params.operations,
    cursor: candidate.step,
  });
  return {
    step: candidate.step,
    fingerprint,
    savedSnapshotKey: `${params.artworkId}|${fingerprint}`,
    paint: candidate.paint,
    over: candidate.over,
  };
}

/**
 * Encodes and persists the engine's base snapshot candidate (`cursor - 50`) to `renderCache`,
 * deduplicating via `getLastSavedKey`/`setLastSavedKey` and rolling back on PNG encode failure.
 */
export async function persistEngineBaseSnapshot(params: {
  engine: ArtworkEngine;
  artworkId: string;
  sheetKey: string;
  operations: readonly DrawingOperation[];
  cursor: number;
  getLastSavedKey: () => string;
  setLastSavedKey: (key: string) => void;
  deps?: PaintSnapshotFlowDeps;
}): Promise<{ saved: boolean; step: number; savedSnapshotKey: string }> {
  if (params.engine.renderedCount !== params.cursor) {
    return { saved: false, step: 0, savedSnapshotKey: '' };
  }
  const plan = resolveBaseSnapshotPlan({
    engine: params.engine,
    artworkId: params.artworkId,
    sheetKey: params.sheetKey,
    operations: params.operations,
    cursor: params.cursor,
  });
  if (!plan) {
    return { saved: false, step: 0, savedSnapshotKey: '' };
  }
  if (params.getLastSavedKey() === plan.savedSnapshotKey) {
    return { saved: false, step: plan.step, savedSnapshotKey: plan.savedSnapshotKey };
  }

  const encodeCanvas = params.deps?.encodeCanvas ?? canvasToPngBlob;
  const writeSnapshot = params.deps?.writeSnapshot ?? writePaintSnapshot;
  const now = params.deps?.now ?? Date.now;
  const { width, height } = params.engine.lineArt;
  const expectsOverPaint = Boolean(plan.over);

  // Mark optimistically so duplicate flushes do not re-encode the same frame,
  // and require overPaint PNG encoding to succeed whenever overPaint is present.
  params.setLastSavedKey(plan.savedSnapshotKey);
  const [pngBlob, overPngBlob] = await Promise.all([
    encodeCanvas(plan.paint),
    plan.over ? encodeCanvas(plan.over) : Promise.resolve(null),
  ]);
  if (!pngBlob || (expectsOverPaint && !overPngBlob)) {
    if (params.getLastSavedKey() === plan.savedSnapshotKey) {
      params.setLastSavedKey('');
    }
    return { saved: false, step: 0, savedSnapshotKey: '' };
  }

  await writeSnapshot({
    artworkId: params.artworkId,
    fingerprint: plan.fingerprint,
    width,
    height,
    cursor: plan.step,
    pngBlob,
    ...(overPngBlob ? { overPngBlob } : {}),
    updatedAtMs: now(),
  });
  return { saved: true, step: plan.step, savedSnapshotKey: plan.savedSnapshotKey };
}

/**
 * Orchestrates the full artwork-open fast path:
 * 1. Reads any valid base snapshot at `0 < S < clampedCursor` from `renderCache`.
 * 2. Decodes and hydrates `engine` at step `S` (seeding `engine.baseSnapshot` for Undo),
 *    always closing decoded bitmaps even on cancellation or partial decode errors.
 * 3. Replays only the remaining tail operations (`S..clampedCursor`, or `0..clampedCursor` on miss).
 * 4. Invokes `onCompleted` so the caller can persist an updated `cursor - 50` base snapshot if needed.
 */
export async function hydrateAndRenderWithBaseSnapshot(params: {
  engine: ArtworkEngine;
  artworkId: string;
  sheetKey: string;
  operations: readonly DrawingOperation[];
  clampedCursor: number;
  isStale: () => boolean;
  onHydrationEnd: () => void;
  onHydratedSavedKey: (savedSnapshotKey: string) => void;
  runRender: (forceFull: boolean) => Promise<boolean>;
  onCompleted?: () => void | Promise<void>;
  deps?: PaintSnapshotFlowDeps;
}): Promise<{ hydratedFromStep: number; completed: boolean; cancelled: boolean }> {
  const readBase = params.deps?.readBase ?? readBasePaintSnapshot;
  const decodeBlob = params.deps?.decodeBlob ?? decodePngBlobToDrawable;
  const { width, height } = params.engine.lineArt;

  let hydratedFromStep = 0;
  try {
    const cached = await readBase({
      artworkId: params.artworkId,
      sheetKey: params.sheetKey,
      width,
      height,
      operations: params.operations,
      cursor: params.clampedCursor,
    });
    if (params.isStale()) {
      return { hydratedFromStep: 0, completed: false, cancelled: true };
    }
    if (cached) {
      const [decoded, decodedOver] = await Promise.all([
        decodeBlob(cached.pngBlob),
        cached.overPngBlob ? decodeBlob(cached.overPngBlob) : Promise.resolve(null),
      ]);
      if (decoded && (!cached.overPngBlob || decodedOver)) {
        try {
          if (params.isStale()) {
            return { hydratedFromStep: 0, completed: false, cancelled: true };
          }
          params.engine.hydrateFromPaintSnapshot(
            decoded.source,
            cached.cursor,
            params.operations,
            decodedOver?.source ?? null,
          );
          params.onHydratedSavedKey(`${params.artworkId}|${cached.fingerprint}`);
          hydratedFromStep = cached.cursor;
        } finally {
          decoded.close();
          decodedOver?.close();
        }
      } else {
        decoded?.close();
        decodedOver?.close();
      }
    }
  } catch {
    // Fall through to deterministic operation replay on any decode/IDB error
  } finally {
    params.onHydrationEnd();
  }

  if (params.isStale()) {
    return { hydratedFromStep, completed: false, cancelled: true };
  }

  const completed = await params.runRender(hydratedFromStep === 0);
  if (!completed || params.isStale()) {
    return { hydratedFromStep, completed: false, cancelled: params.isStale() };
  }

  await params.onCompleted?.();
  return { hydratedFromStep, completed: true, cancelled: false };
}
