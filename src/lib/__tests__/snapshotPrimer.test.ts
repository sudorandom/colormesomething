import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { create } from '@bufbuild/protobuf';
import {
  DrawingOperationSchema,
  FillOperationSchema,
  SavedArtworkSchema,
} from '../../gen/coloring/v1/artwork_pb';
import {
  cancelBackgroundSnapshotPriming,
  DEFAULT_RECENT_PRIMED_COUNT,
  getSnapshotPrimerSnapshot,
  resetSnapshotPrimerForTests,
  runBackgroundSnapshotPrimer,
  selectArtworksToPrime,
  subscribeSnapshotPrimerStatus,
  type SnapshotPrimerStatusSnapshot,
} from '../snapshotPrimer';
import type { SavedArtworkListItem } from '../storage';

function makeSavedItem(id: string, updatedAtMs: number, opCount = 3): SavedArtworkListItem {
  const operations = Array.from({ length: opCount }, (_, idx) =>
    create(DrawingOperationSchema, {
      id: `${id}-op-${idx}`,
      timestampMs: BigInt(updatedAtMs + idx),
      action: {
        case: 'fill',
        value: create(FillOperationSchema, {
          x: 0.5,
          y: 0.5,
          color: '#7C3AED',
          opacity: 1,
        }),
      },
    }),
  );
  const artwork = create(SavedArtworkSchema, {
    id,
    sheetId: `sheet-${id}`,
    sheetTitle: `Title ${id}`,
    updatedAtMs: BigInt(updatedAtMs),
    createdAtMs: BigInt(updatedAtMs),
    cursor: opCount,
    operations,
  });
  return {
    artwork,
    byteSize: 2048,
    pngFilename: `${id}.png`,
  };
}

describe('background recent-sheets snapshot primer', () => {
  beforeEach(() => {
    resetSnapshotPrimerForTests();
  });

  afterEach(() => {
    resetSnapshotPrimerForTests();
  });

  it('selects top 8 recent drawings plus older previously-cached drawings, skipping active and empty ones', () => {
    const items: SavedArtworkListItem[] = [];
    for (let i = 1; i <= 14; i++) {
      items.push(makeSavedItem(`art-${i}`, i * 1000, i === 12 ? 0 : 5));
    }

    // Active artwork is the newest (art-14); art-12 is empty (0 ops); art-2 and art-4 were previously cached
    const selected = selectArtworksToPrime(items, {
      activeArtworkId: 'art-14',
      previouslyCachedIds: new Set(['art-2', 'art-4', 'art-12']),
      recentCount: DEFAULT_RECENT_PRIMED_COUNT,
    });

    // Descending by updatedAtMs:
    // Top 8 non-active, non-empty: art-13, art-11, art-10, art-9, art-8, art-7, art-6, art-5
    // Plus previously cached older ones: art-4, art-2 (art-12 is empty so excluded)
    expect(selected.map((s) => s.artwork.id)).toEqual([
      'art-13',
      'art-11',
      'art-10',
      'art-9',
      'art-8',
      'art-7',
      'art-6',
      'art-5',
      'art-4',
      'art-2',
    ]);
  });

  it('primes recent and previously-cached drawings sequentially and emits live status updates', async () => {
    const items = [
      makeSavedItem('art-active', 5000),
      makeSavedItem('art-recent-1', 4000),
      makeSavedItem('art-recent-2', 3000),
      makeSavedItem('art-old-cached', 1000),
    ];

    const primedOrder: string[] = [];
    const seenSnapshots: SnapshotPrimerStatusSnapshot[] = [];
    const unsubscribe = subscribeSnapshotPrimerStatus((snap) => seenSnapshots.push(snap));

    const summary = await runBackgroundSnapshotPrimer(
      {
        items,
        customCategories: [],
        isStillActive: () => true,
        getCurrentArtwork: () => items[0].artwork,
        listPreviouslyCachedIds: async () => ['art-old-cached'],
        primeOne: async (art) => {
          primedOrder.push(art.id);
          return art.id === 'art-recent-2' ? 'already-cached' : 'primed';
        },
      },
      { settleDelayMs: 0, betweenItemsDelayMs: 0, recentCount: 2 },
    );
    unsubscribe();

    expect(primedOrder).toEqual(['art-recent-1', 'art-recent-2', 'art-old-cached']);
    expect(summary).toEqual({
      totalTargets: 3,
      primedCount: 2,
      alreadyCachedCount: 1,
      skippedCount: 0,
    });
    expect(seenSnapshots.some((s) => s.running && s.currentArtworkId === 'art-recent-1')).toBe(
      true,
    );
    const finalSnap = getSnapshotPrimerSnapshot();
    expect(finalSnap.running).toBe(false);
    expect(finalSnap.completedCount).toBe(3);
    expect(finalSnap.primedCount).toBe(2);
    expect(finalSnap.alreadyCachedCount).toBe(1);
    expect(finalSnap.lastCompletedAtMs).not.toBeNull();
  });

  it('aborts an in-flight priming pass cleanly when cancelled or superseded', async () => {
    const items = [
      makeSavedItem('art-active', 5000),
      makeSavedItem('art-1', 4000),
      makeSavedItem('art-2', 3000),
    ];

    let observedAborted = false;
    let startedFirst!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      startedFirst = resolve;
    });

    const runPromise = runBackgroundSnapshotPrimer(
      {
        items,
        customCategories: [],
        isStillActive: () => true,
        getCurrentArtwork: () => items[0].artwork,
        listPreviouslyCachedIds: async () => [],
        primeOne: (_art, _cats, signal) =>
          new Promise((resolve) => {
            startedFirst();
            signal.addEventListener(
              'abort',
              () => {
                observedAborted = true;
                resolve('aborted');
              },
              { once: true },
            );
          }),
      },
      { settleDelayMs: 0, betweenItemsDelayMs: 0 },
    );

    await firstStarted;
    cancelBackgroundSnapshotPriming();
    await runPromise;

    expect(observedAborted).toBe(true);
    expect(getSnapshotPrimerSnapshot().running).toBe(false);
  });
});
