import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from '@bufbuild/protobuf';
import { SavedArtworkSchema, SheetLayerSchema } from '../../gen/coloring/v1/artwork_pb';
import { SettingsView } from '../../components/SettingsView';
import { I18nProvider } from '../i18n';
import { createContourOperation } from '../sheetLayer';
import {
  BACKGROUND_MIGRATIONS,
  getMigrationRunnerSnapshot,
  migrateRefreshAlignedBaseSheetsMigration,
  MIGRATIONS_STORAGE_KEY,
  readMigrationState,
  REFRESH_ALIGNED_BASE_SHEET_MIGRATION_ID,
  resetMigrationSnapshotForTests,
  runBackgroundMigrations,
  subscribeMigrationStatus,
  type BackgroundMigration,
  type MigrationContext,
  type MigrationRunnerSnapshot,
} from '../migrations';

function createMemoryLocalStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

function makeBaseContext(overrides: Partial<MigrationContext> = {}): MigrationContext {
  const blankArt = create(SavedArtworkSchema, {
    id: 'current-art',
    sheetId: 'blank',
    sheetTitle: 'Blank',
  });
  return {
    items: [],
    customCategories: [],
    isStillActive: () => true,
    getCurrentArtwork: () => blankArt,
    resolveBaseSheet: async () => undefined,
    renderArtworkToEmbeddedPngBytes: async (art) => ({
      artwork: art,
      pngBytes: new Uint8Array(),
    }),
    ...overrides,
  };
}

describe('background migration framework', () => {
  const originalLocalStorage = globalThis.localStorage;

  beforeEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: createMemoryLocalStorage(),
      configurable: true,
      writable: true,
    });
    resetMigrationSnapshotForTests();
  });

  afterEach(() => {
    resetMigrationSnapshotForTests();
    Object.defineProperty(globalThis, 'localStorage', {
      value: originalLocalStorage,
      configurable: true,
      writable: true,
    });
  });

  it('registers the built-in startup migrations in dependency order', () => {
    expect(BACKGROUND_MIGRATIONS.map((m) => m.id)).toEqual([
      'custom-templates-svg-to-protobuf-v1',
      'artworks-svg-to-base-sheet-v1',
      'journal-artworks-to-canonical-png-v1',
      'artworks-refresh-aligned-base-sheet-v1',
    ]);
  });

  it('one-time aligned baseSheet repair skips square/matching sheets and marks completed', async () => {
    const loopA = createContourOperation(
      [[{ x: 10, y: 10 }, { x: 100, y: 10 }, { x: 100, y: 100 }]],
      1200,
      796,
    );
    const alignedLayer = create(SheetLayerSchema, {
      width: 1200,
      height: 796,
      sheetId: 'nps-giant-orthocone-squid',
      operations: [loopA],
    });
    const squareLayer = create(SheetLayerSchema, {
      width: 1200,
      height: 1200,
      sheetId: 'animals-cat',
      operations: [loopA],
    });

    const nonSquareArt = create(SavedArtworkSchema, {
      id: 'art-ortho',
      sheetId: 'nps-giant-orthocone-squid',
      sheetTitle: 'Giant Orthocone Squid',
      baseSheet: alignedLayer,
    });
    const squareArt = create(SavedArtworkSchema, {
      id: 'art-square',
      sheetId: 'animals-cat',
      sheetTitle: 'Cat',
      baseSheet: squareLayer,
    });

    const ctx = makeBaseContext({
      items: [
        { artwork: nonSquareArt, byteSize: 1024, pngFilename: 'ortho.png' },
        { artwork: squareArt, byteSize: 1024, pngFilename: 'cat.png' },
      ],
      resolveCatalogBaseSheet: async () => alignedLayer,
    });

    // Only the non-square built-in sheet is counted as a candidate
    expect(migrateRefreshAlignedBaseSheetsMigration.countPendingWork(ctx)).toBe(1);

    const summary = await runBackgroundMigrations(ctx, {
      settleDelayMs: 0,
      migrations: [migrateRefreshAlignedBaseSheetsMigration],
    });
    expect(summary).toEqual({
      ranIds: [REFRESH_ALIGNED_BASE_SHEET_MIGRATION_ID],
      totalMigrated: 0,
      totalRemaining: 0,
    });
    // Completed in localStorage so subsequent startups incur zero work
    expect(readMigrationState()[REFRESH_ALIGNED_BASE_SHEET_MIGRATION_ID]).toBeDefined();
    expect(migrateRefreshAlignedBaseSheetsMigration.countPendingWork(ctx)).toBe(0);
  });

  it('skips migrations with zero pending work and refreshes snapshot cleanly', async () => {
    const runSpy = vi.fn(async () => ({ migrated: 0, remaining: 0 }));
    const m: BackgroundMigration = {
      id: 'noop-v1',
      description: 'No-op migration',
      countPendingWork: () => 0,
      run: runSpy,
    };

    const summary = await runBackgroundMigrations(makeBaseContext(), {
      settleDelayMs: 0,
      migrations: [m],
    });

    expect(summary).toEqual({ ranIds: [], totalMigrated: 0, totalRemaining: 0 });
    expect(runSpy).not.toHaveBeenCalled();
    const snap = getMigrationRunnerSnapshot();
    expect(snap.running).toBe(false);
    expect(snap.totalPending).toBe(0);
    expect(snap.steps[0]?.status).toBe('idle');
    expect(snap.lastRunAtMs).not.toBeNull();
  });

  it('runs migrations sequentially, emits live progress, and persists completion', async () => {
    const order: string[] = [];
    const seenSnapshots: MigrationRunnerSnapshot[] = [];
    const unsubscribe = subscribeMigrationStatus((snap) => {
      seenSnapshots.push(snap);
    });

    const m1: BackgroundMigration = {
      id: 'step-one-v1',
      description: 'First migration',
      countPendingWork: () => 2,
      async run(ctx) {
        order.push('m1');
        ctx.onProgress?.({ migrated: 1, remaining: 1 });
        ctx.onProgress?.({ migrated: 2, remaining: 0 });
        return { migrated: 2, remaining: 0 };
      },
    };
    const m2: BackgroundMigration = {
      id: 'step-two-v1',
      description: 'Second migration',
      countPendingWork: () => 1,
      async run(ctx) {
        order.push('m2');
        ctx.onProgress?.({ migrated: 1, remaining: 0 });
        return { migrated: 1, remaining: 0 };
      },
    };

    const summary = await runBackgroundMigrations(makeBaseContext(), {
      settleDelayMs: 0,
      migrations: [m1, m2],
    });
    unsubscribe();

    expect(order).toEqual(['m1', 'm2']);
    expect(summary).toEqual({
      ranIds: ['step-one-v1', 'step-two-v1'],
      totalMigrated: 3,
      totalRemaining: 0,
    });

    // Live mid-run progress snapshot was emitted
    expect(
      seenSnapshots.some(
        (s) =>
          s.running &&
          s.activeMigrationId === 'step-one-v1' &&
          s.steps[0]?.pendingCount === 1 &&
          s.steps[0]?.migratedCount === 1,
      ),
    ).toBe(true);

    // Persisted completion state
    const persisted = readMigrationState();
    expect(persisted['step-one-v1']?.migratedCount).toBe(2);
    expect(persisted['step-two-v1']?.migratedCount).toBe(1);
    expect(globalThis.localStorage.getItem(MIGRATIONS_STORAGE_KEY)).toBeTruthy();

    const finalSnap = getMigrationRunnerSnapshot();
    expect(finalSnap.running).toBe(false);
    expect(finalSnap.totalPending).toBe(0);
    expect(finalSnap.steps.every((s) => s.status === 'completed')).toBe(true);
  });

  it('marks incomplete migrations as partial and retries automatically when new work arrives', async () => {
    let pending = 2;
    const flaky: BackgroundMigration = {
      id: 'retryable-v1',
      description: 'Retryable migration',
      countPendingWork: () => pending,
      async run() {
        if (pending === 2) {
          pending = 1;
          return { migrated: 1, remaining: 1 };
        }
        const done = pending;
        pending = 0;
        return { migrated: done, remaining: 0 };
      },
    };

    const first = await runBackgroundMigrations(makeBaseContext(), {
      settleDelayMs: 0,
      migrations: [flaky],
    });
    expect(first).toEqual({ ranIds: ['retryable-v1'], totalMigrated: 1, totalRemaining: 1 });
    expect(readMigrationState()['retryable-v1']).toBeUndefined();
    expect(getMigrationRunnerSnapshot().steps[0]?.status).toBe('partial');
    expect(getMigrationRunnerSnapshot().totalPending).toBe(1);

    // Second pass finishes the remaining item
    const second = await runBackgroundMigrations(makeBaseContext(), {
      settleDelayMs: 0,
      migrations: [flaky],
    });
    expect(second).toEqual({ ranIds: ['retryable-v1'], totalMigrated: 1, totalRemaining: 0 });
    expect(readMigrationState()['retryable-v1']?.migratedCount).toBe(1);
    expect(getMigrationRunnerSnapshot().steps[0]?.status).toBe('completed');

    // Simulate newly imported legacy backup re-introducing pending items
    pending = 3;
    const third = await runBackgroundMigrations(makeBaseContext(), {
      settleDelayMs: 0,
      migrations: [flaky],
    });
    expect(third).toEqual({ ranIds: ['retryable-v1'], totalMigrated: 3, totalRemaining: 0 });
    expect(readMigrationState()['retryable-v1']?.migratedCount).toBe(4);
  });

  it('does not record completion when cancelled mid-run via isStillActive', async () => {
    let active = true;
    const cancelable: BackgroundMigration = {
      id: 'cancelable-v1',
      description: 'Cancelable migration',
      countPendingWork: () => 2,
      async run() {
        active = false;
        return { migrated: 1, remaining: 0 };
      },
    };

    await runBackgroundMigrations(
      makeBaseContext({ isStillActive: () => active }),
      { settleDelayMs: 0, migrations: [cancelable] },
    );

    expect(readMigrationState()['cancelable-v1']).toBeUndefined();
    expect(getMigrationRunnerSnapshot().steps[0]?.status).toBe('partial');
  });

  it('queues a follow-up migration run if triggered while already running', async () => {
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const calls: string[] = [];

    const m1: BackgroundMigration = {
      id: 'slow-v1',
      description: 'Slow first run',
      countPendingWork: () => 1,
      async run() {
        calls.push('first-start');
        await firstGate;
        calls.push('first-end');
        return { migrated: 1, remaining: 0 };
      },
    };
    const m2: BackgroundMigration = {
      id: 'queued-v1',
      description: 'Queued second run',
      countPendingWork: () => 1,
      async run() {
        calls.push('second-run');
        return { migrated: 1, remaining: 0 };
      },
    };

    const p1 = runBackgroundMigrations(makeBaseContext(), {
      settleDelayMs: 0,
      migrations: [m1],
    });
    // Wait a microtask so p1 enters runnerInFlight
    await Promise.resolve();

    const p2 = await runBackgroundMigrations(makeBaseContext(), {
      settleDelayMs: 0,
      migrations: [m2],
    });
    expect(p2.queued).toBe(true);

    releaseFirst();
    await p1;
    // Allow queued follow-up run to finish
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(calls).toEqual(['first-start', 'first-end', 'second-run']);
  });

  it('renders Background Migrations insights in SettingsView under Storage Health & Diagnostics', async () => {
    const cleanHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(SettingsView, {
          savedCount: 2,
          customTemplateCount: 0,
          customCategoryCount: 0,
          themePreference: 'system',
          soundEnabled: true,
          pencilOnly: false,
          onChangeTheme: () => {},
          onToggleSound: () => {},
          onTogglePencilOnly: () => {},
          onExportArchive: () => {},
          onRunMigrations: () => {},
          onEraseEverything: async () => {},
          onClose: () => {},
        }),
      ),
    );
    expect(cleanHtml).toContain('Background Migrations');
    expect(cleanHtml).toContain('Up to date');

    // Put runner into a partial/pending state and verify expanded detail + Run Now button render
    const partialMigration: BackgroundMigration = {
      id: 'artworks-svg-to-base-sheet-v1',
      description: 'Migrate saved drawings from customSheetSvg to native protobuf baseSheet',
      countPendingWork: () => 3,
      async run() {
        return {
          migrated: 1,
          remaining: 2,
          failures: [
            {
              id: 'art-missing',
              label: 'Old Test Page',
              detail: 'removed-testdata-sheet',
              reason: 'Sheet "removed-testdata-sheet" not found in catalog or custom templates',
            },
          ],
        };
      },
    };
    await runBackgroundMigrations(makeBaseContext(), {
      settleDelayMs: 0,
      migrations: [partialMigration],
    });

    const pendingHtml = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(SettingsView, {
          savedCount: 3,
          customTemplateCount: 0,
          customCategoryCount: 0,
          themePreference: 'system',
          soundEnabled: true,
          pencilOnly: false,
          onChangeTheme: () => {},
          onToggleSound: () => {},
          onTogglePencilOnly: () => {},
          onExportArchive: () => {},
          onRunMigrations: () => {},
          onEraseEverything: async () => {},
          onClose: () => {},
        }),
      ),
    );
    expect(pendingHtml).toContain('2 pending');
    expect(pendingHtml).toContain('artworks-svg-to-base-sheet-v1');
    expect(pendingHtml).toContain('Old Test Page (removed-testdata-sheet)');
    expect(pendingHtml).toContain('not found in catalog or custom templates');
    expect(pendingHtml).toContain('Run Now');
  });
});
