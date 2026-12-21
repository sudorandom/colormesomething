import type { SavedArtwork } from '../gen/coloring/v1/artwork_pb';
import { getSheetById } from '../types/sheets';
import { primeArtworkPaintSnapshotAsync } from './artworkEngine';
import { customSheetToColoringSheet, type CustomCategory } from './customPacks';
import { prepareLineArt, resolveLineArtCacheSpec } from './lineArt';
import { getArtworkDeleteEpoch } from './pngStore';
import { listCachedPaintSnapshotArtworkIds } from './renderCache';
import { sortSavedArtworks, type SavedArtworkListItem } from './storage';

/** Number of most-recently-opened drawings kept primed for instant load. */
export const DEFAULT_RECENT_PRIMED_COUNT = 8;
/** Cap on total drawings primed per background sweep (recent + previously cached). */
export const MAX_PRIMED_PER_SWEEP = 20;

export interface SnapshotPrimerStatusSnapshot {
  running: boolean;
  totalTargets: number;
  completedCount: number;
  primedCount: number;
  alreadyCachedCount: number;
  currentArtworkId: string | null;
  currentArtworkTitle: string | null;
  lastCompletedAtMs: number | null;
}

export interface SnapshotPrimerContext {
  items: SavedArtworkListItem[];
  customCategories: CustomCategory[];
  isStillActive: () => boolean;
  getCurrentArtwork: () => SavedArtwork;
  isUserBusy?: () => boolean;
  /** Optional override for unit tests. */
  listPreviouslyCachedIds?: () => Promise<string[]>;
  /** Optional override for unit tests. */
  primeOne?: (
    artwork: SavedArtwork,
    cats: CustomCategory[],
    signal: AbortSignal,
  ) => Promise<'primed' | 'already-cached' | 'skipped' | 'aborted'>;
}

export interface SelectArtworksToPrimeOptions {
  activeArtworkId?: string;
  previouslyCachedIds?: ReadonlySet<string>;
  recentCount?: number;
  maxTotal?: number;
}

/**
 * Selects the ordered queue of drawings to prime in the background:
 * 1. Top `recentCount` (default 8) most-recently-opened drawings (excluding the active canvas artwork).
 * 2. Any additional drawings that were previously cached (e.g. invalidated by a schema bump or
 *    migration), up to `maxTotal` (default 20), ordered by recency.
 */
export function selectArtworksToPrime(
  items: readonly SavedArtworkListItem[],
  options: SelectArtworksToPrimeOptions = {},
): SavedArtworkListItem[] {
  const recentCount = Math.max(0, options.recentCount ?? DEFAULT_RECENT_PRIMED_COUNT);
  const maxTotal = Math.max(recentCount, options.maxTotal ?? MAX_PRIMED_PER_SWEEP);
  const activeId = options.activeArtworkId ?? '';
  const previouslyCached = options.previouslyCachedIds ?? new Set<string>();

  const sorted = sortSavedArtworks(items, 'opened');
  const selected: SavedArtworkListItem[] = [];
  const seen = new Set<string>();

  let recentAdded = 0;
  for (const item of sorted) {
    if (selected.length >= maxTotal) break;
    const art = item.artwork;
    if (!art.id || art.id === activeId || seen.has(art.id)) continue;
    const clampedCursor = Math.max(0, Math.min(art.cursor, art.operations.length));
    if (clampedCursor <= 0) continue;

    if (recentAdded < recentCount) {
      selected.push(item);
      seen.add(art.id);
      recentAdded += 1;
    } else if (previouslyCached.has(art.id)) {
      selected.push(item);
      seen.add(art.id);
    }
  }

  return selected;
}

type PrimerStatusListener = (snapshot: SnapshotPrimerStatusSnapshot) => void;

const INITIAL_SNAPSHOT: SnapshotPrimerStatusSnapshot = {
  running: false,
  totalTargets: 0,
  completedCount: 0,
  primedCount: 0,
  alreadyCachedCount: 0,
  currentArtworkId: null,
  currentArtworkTitle: null,
  lastCompletedAtMs: null,
};

let currentSnapshot: SnapshotPrimerStatusSnapshot = { ...INITIAL_SNAPSHOT };
const listeners = new Set<PrimerStatusListener>();
let activeAbortController: AbortController | null = null;
let activeRunSeq = 0;

function emitSnapshot(next: SnapshotPrimerStatusSnapshot): void {
  currentSnapshot = next;
  for (const listener of listeners) {
    try {
      listener(next);
    } catch {
      // Isolate subscriber errors
    }
  }
}

export function getSnapshotPrimerSnapshot(): SnapshotPrimerStatusSnapshot {
  return currentSnapshot;
}

export function subscribeSnapshotPrimerStatus(listener: PrimerStatusListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function cancelBackgroundSnapshotPriming(): void {
  activeRunSeq += 1;
  if (activeAbortController) {
    activeAbortController.abort();
    activeAbortController = null;
  }
  if (currentSnapshot.running) {
    emitSnapshot({
      ...currentSnapshot,
      running: false,
      currentArtworkId: null,
      currentArtworkTitle: null,
    });
  }
}

export function resetSnapshotPrimerForTests(): void {
  cancelBackgroundSnapshotPriming();
  currentSnapshot = { ...INITIAL_SNAPSHOT };
  listeners.clear();
}

function delayMs(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function waitWhileUserBusy(
  isUserBusy: (() => boolean) | undefined,
  isStillActive: () => boolean,
  signal: AbortSignal,
): Promise<boolean> {
  if (!isUserBusy) return !signal.aborted && isStillActive();
  while (!signal.aborted && isStillActive() && isUserBusy()) {
    const ok = await delayMs(250, signal);
    if (!ok) return false;
  }
  return !signal.aborted && isStillActive();
}

async function defaultPrimeSingleArtwork(
  artwork: SavedArtwork,
  cats: CustomCategory[],
  signal: AbortSignal,
): Promise<'primed' | 'already-cached' | 'skipped' | 'aborted'> {
  if (signal.aborted) return 'aborted';
  let sheet = getSheetById(artwork.sheetId, { includeScheduled: true });
  if (!sheet) {
    for (const cat of cats) {
      const customSheet = cat.sheets.find((s) => s.id === artwork.sheetId);
      if (customSheet) {
        sheet = customSheetToColoringSheet(cat, customSheet);
        break;
      }
    }
  }
  const spec = resolveLineArtCacheSpec({
    sheetId: artwork.sheetId,
    baseSheet: artwork.baseSheet,
    sheetBaseSheet: sheet?.baseSheet,
    customSheetSvg: artwork.customSheetSvg,
    sheetSvgUrl: sheet?.svgUrl,
    sheetInlineSvg: sheet?.inlineSvg,
    cropPreset: sheet?.cropPreset,
    traceMode: artwork.traceMode,
  });
  const prepared = await prepareLineArt(spec.cacheKey, spec.source);
  if (signal.aborted) return 'aborted';

  // Must match ColoringCanvas.tsx `snapshotSheetKey` exactly
  const snapshotSheetKey = artwork.sheetId ? `sheet:${artwork.sheetId}` : spec.cacheKey;
  return primeArtworkPaintSnapshotAsync({
    artworkId: artwork.id,
    sheetKey: snapshotSheetKey,
    lineArt: prepared,
    operations: artwork.operations,
    cursor: artwork.cursor,
    maskKey: spec.cacheKey,
    signal,
  });
}

export interface RunSnapshotPrimerOptions {
  /** Initial settle delay so startup / interactive canvas finishes first. */
  settleDelayMs?: number;
  /** Delay between consecutive primed artworks. */
  betweenItemsDelayMs?: number;
  recentCount?: number;
  maxTotal?: number;
}

export interface RunSnapshotPrimerSummary {
  totalTargets: number;
  primedCount: number;
  alreadyCachedCount: number;
  skippedCount: number;
}

/**
 * Ensures the most recent coloring sheets (and any previously cached sheets invalidated by a
 * migration or cache schema bump) have warm exact + base paint snapshots in `renderCache`,
 * rendering off-main-thread in the background render worker without blocking interactive drawing.
 */
export async function runBackgroundSnapshotPrimer(
  ctx: SnapshotPrimerContext,
  options: RunSnapshotPrimerOptions = {},
): Promise<RunSnapshotPrimerSummary> {
  const settleDelayMs = options.settleDelayMs ?? 450;
  const betweenItemsDelayMs = options.betweenItemsDelayMs ?? 120;

  if (activeAbortController) {
    activeAbortController.abort();
  }
  const abortController = new AbortController();
  const { signal } = abortController;
  activeAbortController = abortController;
  const runSeq = ++activeRunSeq;

  const isRunValid = () =>
    !signal.aborted && activeRunSeq === runSeq && ctx.isStillActive();

  if (settleDelayMs > 0) {
    const settled = await delayMs(settleDelayMs, signal);
    if (!settled || !isRunValid()) {
      return { totalTargets: 0, primedCount: 0, alreadyCachedCount: 0, skippedCount: 0 };
    }
  }

  const readyToStart = await waitWhileUserBusy(ctx.isUserBusy, isRunValid, signal);
  if (!readyToStart || !isRunValid()) {
    return { totalTargets: 0, primedCount: 0, alreadyCachedCount: 0, skippedCount: 0 };
  }

  const previouslyCachedList = await (
    ctx.listPreviouslyCachedIds ?? listCachedPaintSnapshotArtworkIds
  )().catch(() => []);
  if (!isRunValid()) {
    return { totalTargets: 0, primedCount: 0, alreadyCachedCount: 0, skippedCount: 0 };
  }

  const activeId = ctx.getCurrentArtwork().id;
  const targets = selectArtworksToPrime(ctx.items, {
    activeArtworkId: activeId,
    previouslyCachedIds: new Set(previouslyCachedList),
    recentCount: options.recentCount ?? DEFAULT_RECENT_PRIMED_COUNT,
    maxTotal: options.maxTotal ?? MAX_PRIMED_PER_SWEEP,
  });

  if (targets.length === 0) {
    emitSnapshot({
      running: false,
      totalTargets: 0,
      completedCount: 0,
      primedCount: 0,
      alreadyCachedCount: 0,
      currentArtworkId: null,
      currentArtworkTitle: null,
      lastCompletedAtMs: Date.now(),
    });
    return { totalTargets: 0, primedCount: 0, alreadyCachedCount: 0, skippedCount: 0 };
  }

  let completedCount = 0;
  let primedCount = 0;
  let alreadyCachedCount = 0;
  let skippedCount = 0;
  const primeOne = ctx.primeOne ?? defaultPrimeSingleArtwork;

  emitSnapshot({
    running: true,
    totalTargets: targets.length,
    completedCount: 0,
    primedCount: 0,
    alreadyCachedCount: 0,
    currentArtworkId: null,
    currentArtworkTitle: null,
    lastCompletedAtMs: currentSnapshot.lastCompletedAtMs,
  });

  try {
    for (const item of targets) {
      if (!isRunValid()) break;

      const canRun = await waitWhileUserBusy(ctx.isUserBusy, isRunValid, signal);
      if (!canRun || !isRunValid()) break;

      // Skip if the user just switched to this artwork on the foreground canvas
      if (ctx.getCurrentArtwork().id === item.artwork.id) {
        skippedCount += 1;
        completedCount += 1;
        continue;
      }

      const startDeleteEpoch = getArtworkDeleteEpoch(item.artwork.id);
      emitSnapshot({
        running: true,
        totalTargets: targets.length,
        completedCount,
        primedCount,
        alreadyCachedCount,
        currentArtworkId: item.artwork.id,
        currentArtworkTitle: item.artwork.sheetTitle || item.artwork.id,
        lastCompletedAtMs: currentSnapshot.lastCompletedAtMs,
      });

      try {
        const outcome = await primeOne(item.artwork, ctx.customCategories, signal);
        if (!isRunValid()) break;
        if (getArtworkDeleteEpoch(item.artwork.id) !== startDeleteEpoch) {
          skippedCount += 1;
        } else if (outcome === 'primed') {
          primedCount += 1;
        } else if (outcome === 'already-cached') {
          alreadyCachedCount += 1;
        } else {
          skippedCount += 1;
        }
      } catch {
        skippedCount += 1;
      }

      completedCount += 1;
      emitSnapshot({
        running: true,
        totalTargets: targets.length,
        completedCount,
        primedCount,
        alreadyCachedCount,
        currentArtworkId: null,
        currentArtworkTitle: null,
        lastCompletedAtMs: currentSnapshot.lastCompletedAtMs,
      });

      if (betweenItemsDelayMs > 0 && completedCount < targets.length) {
        const ok = await delayMs(betweenItemsDelayMs, signal);
        if (!ok) break;
      }
    }
  } finally {
    if (activeRunSeq === runSeq) {
      activeAbortController = null;
      emitSnapshot({
        running: false,
        totalTargets: targets.length,
        completedCount,
        primedCount,
        alreadyCachedCount,
        currentArtworkId: null,
        currentArtworkTitle: null,
        lastCompletedAtMs: isRunValid() ? Date.now() : currentSnapshot.lastCompletedAtMs,
      });
    }
  }

  return {
    totalTargets: targets.length,
    primedCount,
    alreadyCachedCount,
    skippedCount,
  };
}
