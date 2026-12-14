import type { DrawingOperation } from '../gen/coloring/v1/artwork_pb';
import {
  computePersistedSnapshotTargetStep,
  shouldPersistExactCursorSnapshot,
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
  const needsSnapshot =
    computePersistedSnapshotTargetStep(params.clampedCursor, params.operations) > 0 ||
    shouldPersistExactCursorSnapshot(params.clampedCursor, params.operations);
  return (
    needsSnapshot &&
    (params.switchedArtwork ||
      (params.renderedCount === 0 && !params.hydratingSnapshot && !params.hasActiveRenderJob))
  );
}

export interface PersistedSnapshotPlan {
  step: number;
  fingerprint: string;
  savedSnapshotKey: string;
  paint: HTMLCanvasElement | null;
  over: HTMLCanvasElement | null;
  exactCursor?: number;
  exactFingerprint?: string;
  exactPaint?: HTMLCanvasElement | null;
  exactOver?: HTMLCanvasElement | null;
}

/**
 * Resolves the persisted snapshot plan:
 * - Base snapshot candidate (`<= cursor - 100` cost units) for fast Undo + tail reload
 * - Exact-cursor snapshot (`cursor`) for heavy Glitter/Splatter/blending artworks so
 *   re-opening hydrates with 0 replayed operations (~15ms).
 */
export function resolveBaseSnapshotPlan(params: {
  engine: ArtworkEngine;
  artworkId: string;
  sheetKey: string;
  operations: readonly DrawingOperation[];
  cursor: number;
  includeExact?: boolean;
}): PersistedSnapshotPlan | null {
  if (!params.artworkId) return null;
  const wantsBase = computePersistedSnapshotTargetStep(params.cursor, params.operations) > 0;
  const wantsExact =
    Boolean(params.includeExact && params.cursor > 0) ||
    shouldPersistExactCursorSnapshot(params.cursor, params.operations);
  if (!wantsBase && !wantsExact) {
    return null;
  }

  const candidate = wantsBase
    ? params.engine.getPersistedSnapshotCandidate(params.cursor, params.operations)
    : null;
  const canPersistExact = wantsExact && params.engine.renderedCount === params.cursor && params.cursor > 0;
  if (!candidate && !canPersistExact) return null;

  const { width, height } = params.engine.lineArt;
  const fingerprint = candidate
    ? computePaintSnapshotFingerprint({
        sheetKey: params.sheetKey,
        width,
        height,
        operations: params.operations,
        cursor: candidate.step,
      })
    : '';
  const exactFingerprint = canPersistExact
    ? computePaintSnapshotFingerprint({
        sheetKey: params.sheetKey,
        width,
        height,
        operations: params.operations,
        cursor: params.cursor,
      })
    : undefined;
  const savedSnapshotKey = exactFingerprint
    ? `${params.artworkId}|${fingerprint}|exact:${exactFingerprint}`
    : `${params.artworkId}|${fingerprint}`;

  return {
    step: candidate?.step ?? 0,
    fingerprint,
    savedSnapshotKey,
    paint: candidate?.paint ?? null,
    over: candidate?.over ?? null,
    ...(canPersistExact && exactFingerprint
      ? {
          exactCursor: params.cursor,
          exactFingerprint,
          exactPaint: params.engine.paintCanvas,
          exactOver: params.engine.hasOverPaint ? params.engine.overPaintCanvas : null,
        }
      : {}),
  };
}

/**
 * Encodes and persists the engine's base snapshot candidate (and exact-cursor snapshot for
 * heavy brush artworks) to `renderCache`, deduplicating via `getLastSavedKey`/`setLastSavedKey`
 * and rolling back on PNG encode failure.
 */
export async function persistEngineBaseSnapshot(params: {
  engine: ArtworkEngine;
  artworkId: string;
  sheetKey: string;
  operations: readonly DrawingOperation[];
  cursor: number;
  includeExact?: boolean;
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
    includeExact: params.includeExact,
  });
  if (!plan) {
    return { saved: false, step: 0, savedSnapshotKey: '' };
  }
  if (params.getLastSavedKey() === plan.savedSnapshotKey) {
    return {
      saved: false,
      step: plan.exactCursor ?? plan.step,
      savedSnapshotKey: plan.savedSnapshotKey,
    };
  }

  const encodeCanvas = params.deps?.encodeCanvas ?? canvasToPngBlob;
  const writeSnapshot = params.deps?.writeSnapshot ?? writePaintSnapshot;
  const now = params.deps?.now ?? Date.now;
  const { width, height } = params.engine.lineArt;
  const hasBase = Boolean(plan.step > 0 && plan.paint);
  const expectsOverPaint = Boolean(hasBase && plan.over);
  const hasExact = Boolean(plan.exactCursor && plan.exactCursor > 0 && plan.exactPaint);
  const expectsExactOver = Boolean(hasExact && plan.exactOver);

  // Mark optimistically so duplicate flushes do not re-encode the same frame,
  // and require overPaint PNG encoding to succeed whenever overPaint is present.
  params.setLastSavedKey(plan.savedSnapshotKey);
  const [pngBlob, overPngBlob, exactPngBlob, exactOverPngBlob] = await Promise.all([
    hasBase && plan.paint ? encodeCanvas(plan.paint) : Promise.resolve(null),
    expectsOverPaint && plan.over ? encodeCanvas(plan.over) : Promise.resolve(null),
    hasExact && plan.exactPaint ? encodeCanvas(plan.exactPaint) : Promise.resolve(null),
    expectsExactOver && plan.exactOver ? encodeCanvas(plan.exactOver) : Promise.resolve(null),
  ]);
  if (
    (hasBase && (!pngBlob || (expectsOverPaint && !overPngBlob))) ||
    (hasExact && (!exactPngBlob || (expectsExactOver && !exactOverPngBlob)))
  ) {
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
    ...(pngBlob ? { pngBlob } : {}),
    ...(overPngBlob ? { overPngBlob } : {}),
    ...(hasExact && plan.exactCursor && plan.exactFingerprint && exactPngBlob
      ? {
          exactCursor: plan.exactCursor,
          exactFingerprint: plan.exactFingerprint,
          exactPngBlob,
          ...(exactOverPngBlob ? { exactOverPngBlob } : {}),
        }
      : {}),
    updatedAtMs: now(),
  });
  return {
    saved: true,
    step: plan.step > 0 ? plan.step : (plan.exactCursor ?? 0),
    savedSnapshotKey: plan.savedSnapshotKey,
  };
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
      const [decoded, decodedOver, decodedBase, decodedBaseOver] = await Promise.all([
        decodeBlob(cached.pngBlob),
        cached.overPngBlob ? decodeBlob(cached.overPngBlob) : Promise.resolve(null),
        cached.basePngBlob ? decodeBlob(cached.basePngBlob) : Promise.resolve(null),
        cached.baseOverPngBlob ? decodeBlob(cached.baseOverPngBlob) : Promise.resolve(null),
      ]);
      if (decoded && (!cached.overPngBlob || decodedOver)) {
        try {
          if (params.isStale()) {
            return { hydratedFromStep: 0, completed: false, cancelled: true };
          }
          const baseSeed =
            cached.baseCursor &&
            cached.baseCursor > 0 &&
            cached.baseCursor < cached.cursor &&
            decodedBase &&
            (!cached.baseOverPngBlob || decodedBaseOver)
              ? {
                  source: decodedBase.source,
                  step: cached.baseCursor,
                  overSource: decodedBaseOver?.source ?? null,
                }
              : null;
          params.engine.hydrateFromPaintSnapshot(
            decoded.source,
            cached.cursor,
            params.operations,
            decodedOver?.source ?? null,
            baseSeed,
          );
          const hydratedKey =
            cached.cursor === params.clampedCursor
              ? `${params.artworkId}|${cached.baseFingerprint ?? ''}|exact:${cached.fingerprint}`
              : `${params.artworkId}|${cached.fingerprint}`;
          params.onHydratedSavedKey(hydratedKey);
          hydratedFromStep = cached.cursor;
        } finally {
          decoded.close();
          decodedOver?.close();
          decodedBase?.close();
          decodedBaseOver?.close();
        }
      } else {
        decoded?.close();
        decodedOver?.close();
        decodedBase?.close();
        decodedBaseOver?.close();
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
