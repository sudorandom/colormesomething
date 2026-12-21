import { create } from '@bufbuild/protobuf';
import {
  SavedArtworkSchema,
  SheetLayerSchema,
  type SavedArtwork,
  type SheetLayer,
} from '../gen/coloring/v1/artwork_pb';
import { getSheetById } from '../types/sheets';
import {
  migrateCustomCategoriesToBaseSheet,
  type CustomCategory,
} from './customPacks';
import { resolveSheetLayer } from './lineArt';
import { getArtworkDeleteEpoch } from './pngStore';
import { deletePaintSnapshot } from './renderCache';
import {
  computeSheetLayerFingerprint,
  isCompiledSheetUrl,
  isNonEmptySheetLayer,
} from './sheetLayer';
import {
  backfillArtworkBaseSheet,
  needsBaseSheetBackfill,
  saveArtworkPngFile,
  type SavedArtworkListItem,
} from './storage';

export const MIGRATIONS_STORAGE_KEY = 'colormesomething:migrations:v1';

export interface MigrationCompletionRecord {
  completedAtMs: number;
  migratedCount: number;
}

export type MigrationStateMap = Record<string, MigrationCompletionRecord>;

export type MigrationStepStatus = 'idle' | 'pending' | 'running' | 'completed' | 'partial';

export interface MigrationItemFailure {
  id: string;
  label: string;
  detail?: string;
  reason: string;
}

export interface MigrationStepSnapshot {
  id: string;
  description: string;
  status: MigrationStepStatus;
  pendingCount: number;
  migratedCount: number;
  sessionMigratedCount: number;
  lastCompletedAtMs: number | null;
  failures: MigrationItemFailure[];
}

export interface MigrationRunnerSnapshot {
  running: boolean;
  activeMigrationId: string | null;
  totalPending: number;
  totalMigratedSession: number;
  lastRunAtMs: number | null;
  steps: MigrationStepSnapshot[];
}

export interface MigrationProgressUpdate {
  migrated: number;
  remaining: number;
}

export interface MigrationContext {
  items: SavedArtworkListItem[];
  customCategories: CustomCategory[];
  isStillActive: () => boolean;
  getCurrentArtwork: () => SavedArtwork;
  resolveBaseSheet: (
    artwork: SavedArtwork,
    cats: CustomCategory[],
  ) => Promise<SheetLayer | undefined>;
  resolveCatalogBaseSheet?: (sheetId: string) => Promise<SheetLayer | undefined>;
  renderArtworkToEmbeddedPngBytes: (
    artwork: SavedArtwork,
    cats?: CustomCategory[],
  ) => Promise<{ artwork: SavedArtwork; pngBytes: Uint8Array }>;
  onArtworkMigrated?: (artworkId: string, baseSheet?: SheetLayer) => void;
  onCustomCategoriesUpdated?: (nextCategories: CustomCategory[]) => void;
  onRefreshSavedList?: () => Promise<SavedArtworkListItem[]>;
  onProgress?: (update: MigrationProgressUpdate) => void;
}

export interface MigrationResult {
  migrated: number;
  remaining: number;
  failures?: MigrationItemFailure[];
}

export interface BackgroundMigration {
  /** Stable unique ID persisted in localStorage once complete. */
  id: string;
  /** Short human-readable summary for diagnostics. */
  description: string;
  /** Fast O(n) count of pending items on loaded state so completed migrations incur zero I/O. */
  countPendingWork: (ctx: MigrationContext) => number;
  /** Executes the migration incrementally in the background. */
  run: (ctx: MigrationContext) => Promise<MigrationResult>;
}

export function readMigrationState(): MigrationStateMap {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(MIGRATIONS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: MigrationStateMap = {};
    for (const [id, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (val && typeof val === 'object') {
        const rec = val as Partial<MigrationCompletionRecord>;
        if (typeof rec.completedAtMs === 'number' && Number.isFinite(rec.completedAtMs)) {
          out[id] = {
            completedAtMs: rec.completedAtMs,
            migratedCount: typeof rec.migratedCount === 'number' ? rec.migratedCount : 0,
          };
        }
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function writeMigrationState(state: MigrationStateMap): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(MIGRATIONS_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore private browsing / quota errors
  }
}

function yieldDelay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Migration 1: Converts legacy `inlineSvg` custom templates in "My Pages" / custom categories
 * to compact protobuf `baseSheetB64` and removes `inlineSvg`.
 */
export const migrateCustomTemplatesToBaseSheetMigration: BackgroundMigration = {
  id: 'custom-templates-svg-to-protobuf-v1',
  description: 'Migrate custom My Pages templates from inlineSvg to protobuf baseSheetB64',
  countPendingWork(ctx) {
    let count = 0;
    for (const cat of ctx.customCategories) {
      for (const sheet of cat.sheets) {
        if (sheet.inlineSvg) count += 1;
      }
    }
    return count;
  },
  async run(ctx) {
    const { nextCategories, migratedSheets } = await migrateCustomCategoriesToBaseSheet(
      ctx.customCategories,
    );
    if (migratedSheets > 0 && ctx.isStillActive()) {
      ctx.customCategories = nextCategories;
      ctx.onCustomCategoriesUpdated?.(nextCategories);
    }
    const failures: MigrationItemFailure[] = [];
    for (const cat of nextCategories) {
      for (const sheet of cat.sheets) {
        if (sheet.inlineSvg) {
          failures.push({
            id: sheet.id,
            label: sheet.title || sheet.id,
            detail: cat.id,
            reason: 'Could not vectorize template SVG',
          });
        }
      }
    }
    const remaining = failures.length;
    ctx.onProgress?.({ migrated: migratedSheets, remaining });
    return { migrated: migratedSheets, remaining, failures };
  },
};

/**
 * Migration 2: Converts all saved drawings (IndexedDB journal + canonical PNGs) from legacy
 * `customSheetSvg` (or missing base sheet) to native protobuf `baseSheet` and clears
 * `customSheetSvg`, without re-rendering PNG pixels or modifying `updatedAtMs` / `saveCount`.
 */
export const migrateArtworksToBaseSheetMigration: BackgroundMigration = {
  id: 'artworks-svg-to-base-sheet-v1',
  description: 'Migrate saved drawings from customSheetSvg to native protobuf baseSheet',
  countPendingWork(ctx) {
    let count = 0;
    for (const item of ctx.items) {
      if (needsBaseSheetBackfill(item.artwork)) count += 1;
    }
    return count;
  },
  async run(ctx) {
    const pending = ctx.items.filter((item) => needsBaseSheetBackfill(item.artwork));
    if (pending.length === 0) return { migrated: 0, remaining: 0 };

    const sheetPromiseByKey = new Map<string, Promise<SheetLayer | undefined>>();
    const getSheetLayer = (art: SavedArtwork) => {
      const key = art.customSheetSvg ? `legacy:${art.id}` : `sheet:${art.sheetId}`;
      let p = sheetPromiseByKey.get(key);
      if (!p) {
        p = ctx.resolveBaseSheet(art, ctx.customCategories);
        sheetPromiseByKey.set(key, p);
      }
      return p;
    };

    let migrated = 0;
    let failed = 0;
    const failures: MigrationItemFailure[] = [];

    for (let i = 0; i < pending.length; i++) {
      const item = pending[i];
      if (!ctx.isStillActive()) {
        const remaining = failed + (pending.length - i);
        ctx.onProgress?.({ migrated, remaining });
        return { migrated, remaining, failures };
      }
      try {
        const baseSheet = await getSheetLayer(item.artwork);
        if (!ctx.isStillActive()) {
          const remaining = failed + (pending.length - i);
          ctx.onProgress?.({ migrated, remaining });
          return { migrated, remaining, failures };
        }
        if (isNonEmptySheetLayer(baseSheet) || (item.artwork.traceMode && item.artwork.customSheetSvg)) {
          const didWrite = await backfillArtworkBaseSheet(item.artwork.id, baseSheet);
          if (didWrite) {
            migrated += 1;
            ctx.onArtworkMigrated?.(item.artwork.id, baseSheet);
          }
        } else {
          failed += 1;
          failures.push({
            id: item.artwork.id,
            label: item.artwork.sheetTitle || item.artwork.id,
            detail: item.artwork.sheetId || undefined,
            reason: item.artwork.customSheetSvg
              ? 'Could not vectorize embedded customSheetSvg'
              : `Sheet "${item.artwork.sheetId || 'unknown'}" not found in catalog or custom templates`,
          });
        }
      } catch (err) {
        failed += 1;
        failures.push({
          id: item.artwork.id,
          label: item.artwork.sheetTitle || item.artwork.id,
          detail: item.artwork.sheetId || undefined,
          reason: err instanceof Error ? err.message : String(err),
        });
      }
      ctx.onProgress?.({ migrated, remaining: failed + (pending.length - i - 1) });
      await yieldDelay(30);
    }

    if (migrated > 0 && ctx.isStillActive() && ctx.onRefreshSavedList) {
      ctx.items = await ctx.onRefreshSavedList();
    }

    return { migrated, remaining: failed, failures };
  },
};

/**
 * Migration 3: Ensures any journal-only saved drawings (`needsPngSync` or missing canonical PNG)
 * are rendered and persisted into canonical embedded PNG files.
 */
export const migrateJournalArtworksToPngMigration: BackgroundMigration = {
  id: 'journal-artworks-to-canonical-png-v1',
  description: 'Sync journal-only drawings to canonical embedded PNG storage',
  countPendingWork(ctx) {
    let count = 0;
    for (const item of ctx.items) {
      if ((item.needsPngSync || !item.pngFilename) && item.artwork.operations.length > 0) {
        count += 1;
      }
    }
    return count;
  },
  async run(ctx) {
    const pending = ctx.items.filter(
      (item) => (item.needsPngSync || !item.pngFilename) && item.artwork.operations.length > 0,
    );
    if (pending.length === 0) return { migrated: 0, remaining: 0 };

    let migrated = 0;
    let failed = 0;
    const failures: MigrationItemFailure[] = [];

    for (let i = 0; i < pending.length; i++) {
      const item = pending[i];
      if (!ctx.isStillActive()) {
        const remaining = failed + (pending.length - i);
        ctx.onProgress?.({ migrated, remaining });
        return { migrated, remaining, failures };
      }
      const startDeleteEpoch = getArtworkDeleteEpoch(item.artwork.id);
      const current = ctx.getCurrentArtwork();
      if (
        current.id === item.artwork.id &&
        (current.operations.length > item.artwork.operations.length ||
          current.updatedAtMs > item.artwork.updatedAtMs)
      ) {
        ctx.onProgress?.({ migrated, remaining: failed + (pending.length - i - 1) });
        continue;
      }
      try {
        const { artwork: enriched, pngBytes } = await ctx.renderArtworkToEmbeddedPngBytes(
          item.artwork,
          ctx.customCategories,
        );
        if (!ctx.isStillActive()) {
          const remaining = failed + (pending.length - i);
          ctx.onProgress?.({ migrated, remaining });
          return { migrated, remaining, failures };
        }
        if (getArtworkDeleteEpoch(item.artwork.id) !== startDeleteEpoch) {
          ctx.onProgress?.({ migrated, remaining: failed + (pending.length - i - 1) });
          continue;
        }
        const latest = ctx.getCurrentArtwork();
        if (
          latest.id === item.artwork.id &&
          (latest.operations.length > item.artwork.operations.length ||
            latest.updatedAtMs > item.artwork.updatedAtMs)
        ) {
          ctx.onProgress?.({ migrated, remaining: failed + (pending.length - i - 1) });
          continue;
        }
        await saveArtworkPngFile(enriched, pngBytes);
        migrated += 1;
      } catch (err) {
        failed += 1;
        failures.push({
          id: item.artwork.id,
          label: item.artwork.sheetTitle || item.artwork.id,
          detail: item.artwork.sheetId || undefined,
          reason: err instanceof Error ? err.message : String(err),
        });
      }
      ctx.onProgress?.({ migrated, remaining: failed + (pending.length - i - 1) });
      await yieldDelay(60);
    }

    if (migrated > 0 && ctx.isStillActive() && ctx.onRefreshSavedList) {
      ctx.items = await ctx.onRefreshSavedList();
    }

    return { migrated, remaining: failed, failures };
  },
};

/**
 * Migration 4 (one-time repair): Refreshes non-square built-in drawings that embedded the
 * earlier v4 letterboxed baseSheet (from preserveAspectRatio="xMidYMid meet") so both their
 * embedded protobuf baseSheet and stored PNG pixels use the aligned v5 sheet.
 */
export const REFRESH_ALIGNED_BASE_SHEET_MIGRATION_ID = 'artworks-refresh-aligned-base-sheet-v1';

function isNonSquareBuiltInWithBaseSheet(item: SavedArtworkListItem): boolean {
  const art = item.artwork;
  if (art.traceMode || !isNonEmptySheetLayer(art.baseSheet)) return false;
  if (art.baseSheet.width === art.baseSheet.height) return false;
  const builtIn = getSheetById(art.sheetId, { includeScheduled: true });
  return Boolean(builtIn?.svgUrl && isCompiledSheetUrl(builtIn.svgUrl));
}

export const migrateRefreshAlignedBaseSheetsMigration: BackgroundMigration = {
  id: REFRESH_ALIGNED_BASE_SHEET_MIGRATION_ID,
  description: 'Refresh non-square built-in drawings to aligned v5 baseSheet and PNG pixels',
  countPendingWork(ctx) {
    if (readMigrationState()[REFRESH_ALIGNED_BASE_SHEET_MIGRATION_ID]) {
      return 0;
    }
    let count = 0;
    for (const item of ctx.items) {
      if (isNonSquareBuiltInWithBaseSheet(item)) count += 1;
    }
    return count;
  },
  async run(ctx) {
    if (readMigrationState()[REFRESH_ALIGNED_BASE_SHEET_MIGRATION_ID]) {
      return { migrated: 0, remaining: 0, failures: [] };
    }
    const candidates = ctx.items.filter(isNonSquareBuiltInWithBaseSheet);
    if (candidates.length === 0) return { migrated: 0, remaining: 0, failures: [] };

    const catalogLayerBySheetId = new Map<string, Promise<SheetLayer | undefined>>();
    const loadCatalogLayer = (sheetId: string) => {
      let p = catalogLayerBySheetId.get(sheetId);
      if (!p) {
        if (ctx.resolveCatalogBaseSheet) {
          p = ctx.resolveCatalogBaseSheet(sheetId);
        } else {
          const builtIn = getSheetById(sheetId, { includeScheduled: true });
          p =
            builtIn?.svgUrl && isCompiledSheetUrl(builtIn.svgUrl)
              ? resolveSheetLayer(builtIn.svgUrl)
              : Promise.resolve(undefined);
        }
        catalogLayerBySheetId.set(sheetId, p);
      }
      return p;
    };

    let migrated = 0;
    let failed = 0;
    const failures: MigrationItemFailure[] = [];

    for (let i = 0; i < candidates.length; i++) {
      const item = candidates[i];
      if (!ctx.isStillActive()) {
        const remaining = failed + (candidates.length - i);
        ctx.onProgress?.({ migrated, remaining });
        return { migrated, remaining, failures };
      }
      const startDeleteEpoch = getArtworkDeleteEpoch(item.artwork.id);
      const current = ctx.getCurrentArtwork();
      if (
        current.id === item.artwork.id &&
        (current.operations.length > item.artwork.operations.length ||
          current.updatedAtMs > item.artwork.updatedAtMs)
      ) {
        ctx.onProgress?.({ migrated, remaining: failed + (candidates.length - i - 1) });
        continue;
      }
      try {
        const freshLayer = await loadCatalogLayer(item.artwork.sheetId);
        if (!ctx.isStillActive()) {
          const remaining = failed + (candidates.length - i);
          ctx.onProgress?.({ migrated, remaining });
          return { migrated, remaining, failures };
        }
        if (!isNonEmptySheetLayer(freshLayer)) {
          failed += 1;
          failures.push({
            id: item.artwork.id,
            label: item.artwork.sheetTitle || item.artwork.id,
            detail: item.artwork.sheetId || undefined,
            reason: `Could not load aligned catalog sheet "${item.artwork.sheetId}"`,
          });
          ctx.onProgress?.({ migrated, remaining: failed + (candidates.length - i - 1) });
          continue;
        }

        const normalizedFresh =
          freshLayer.sheetId || !item.artwork.sheetId
            ? freshLayer
            : create(SheetLayerSchema, { ...freshLayer, sheetId: item.artwork.sheetId });
        const existingFp = item.artwork.baseSheet
          ? computeSheetLayerFingerprint(item.artwork.baseSheet)
          : '';
        const freshFp = computeSheetLayerFingerprint(normalizedFresh);

        if (existingFp !== freshFp) {
          const updatedArt = create(SavedArtworkSchema, {
            ...item.artwork,
            baseSheet: normalizedFresh,
            customSheetSvg: '',
          });
          const { artwork: enriched, pngBytes } = await ctx.renderArtworkToEmbeddedPngBytes(
            updatedArt,
            ctx.customCategories,
          );
          if (!ctx.isStillActive()) {
            const remaining = failed + (candidates.length - i);
            ctx.onProgress?.({ migrated, remaining });
            return { migrated, remaining, failures };
          }
          if (getArtworkDeleteEpoch(item.artwork.id) !== startDeleteEpoch) {
            ctx.onProgress?.({ migrated, remaining: failed + (candidates.length - i - 1) });
            continue;
          }
          const latest = ctx.getCurrentArtwork();
          if (
            latest.id === item.artwork.id &&
            (latest.operations.length > item.artwork.operations.length ||
              latest.updatedAtMs > item.artwork.updatedAtMs)
          ) {
            ctx.onProgress?.({ migrated, remaining: failed + (candidates.length - i - 1) });
            continue;
          }
          await saveArtworkPngFile(enriched, pngBytes, {
            targetFilename: item.pngFilename,
          });
          await deletePaintSnapshot(item.artwork.id).catch(() => {});
          migrated += 1;
          ctx.onArtworkMigrated?.(item.artwork.id, normalizedFresh);
        }
      } catch (err) {
        failed += 1;
        failures.push({
          id: item.artwork.id,
          label: item.artwork.sheetTitle || item.artwork.id,
          detail: item.artwork.sheetId || undefined,
          reason: err instanceof Error ? err.message : String(err),
        });
      }
      ctx.onProgress?.({ migrated, remaining: failed + (candidates.length - i - 1) });
      await yieldDelay(40);
    }

    if (migrated > 0 && ctx.isStillActive() && ctx.onRefreshSavedList) {
      ctx.items = await ctx.onRefreshSavedList();
    }

    return { migrated, remaining: failed, failures };
  },
};

/**
 * Ordered list of background migrations executed automatically on app startup.
 * Add future storage/format migrations here; remove retired ones once users have upgraded.
 */
export const BACKGROUND_MIGRATIONS: readonly BackgroundMigration[] = [
  migrateCustomTemplatesToBaseSheetMigration,
  migrateArtworksToBaseSheetMigration,
  migrateJournalArtworksToPngMigration,
  migrateRefreshAlignedBaseSheetsMigration,
];

type MigrationStatusListener = (snapshot: MigrationRunnerSnapshot) => void;

let runnerInFlight = false;
let queuedRun: { ctx: MigrationContext; options: RunMigrationsOptions } | null = null;
let currentSnapshot: MigrationRunnerSnapshot | null = null;
const statusListeners = new Set<MigrationStatusListener>();

function buildInitialSnapshot(
  migrations: readonly BackgroundMigration[] = BACKGROUND_MIGRATIONS,
  state: MigrationStateMap = readMigrationState(),
): MigrationRunnerSnapshot {
  const steps: MigrationStepSnapshot[] = migrations.map((m) => {
    const rec = state[m.id];
    return {
      id: m.id,
      description: m.description,
      status: rec ? 'completed' : 'idle',
      pendingCount: 0,
      migratedCount: rec?.migratedCount ?? 0,
      sessionMigratedCount: 0,
      lastCompletedAtMs: rec?.completedAtMs ?? null,
      failures: [],
    };
  });
  return {
    running: false,
    activeMigrationId: null,
    totalPending: 0,
    totalMigratedSession: 0,
    lastRunAtMs: null,
    steps,
  };
}

function emitSnapshot(next: MigrationRunnerSnapshot): void {
  currentSnapshot = next;
  for (const listener of statusListeners) {
    try {
      listener(next);
    } catch {
      // Isolate subscriber errors
    }
  }
}

export function getMigrationRunnerSnapshot(): MigrationRunnerSnapshot {
  if (!currentSnapshot) {
    currentSnapshot = buildInitialSnapshot();
  }
  return currentSnapshot;
}

export function subscribeMigrationStatus(listener: MigrationStatusListener): () => void {
  statusListeners.add(listener);
  return () => {
    statusListeners.delete(listener);
  };
}

export function resetMigrationSnapshotForTests(): void {
  runnerInFlight = false;
  queuedRun = null;
  currentSnapshot = null;
  statusListeners.clear();
}

export interface RunMigrationsOptions {
  /** Initial delay before starting background work so Frame 0 / first paint stays responsive. */
  settleDelayMs?: number;
  /** Override migrations list (primarily for unit testing). */
  migrations?: readonly BackgroundMigration[];
  /** If another migration run is already active, schedule a follow-up pass once it finishes. */
  queueIfBusy?: boolean;
}

export interface RunMigrationsSummary {
  ranIds: string[];
  totalMigrated: number;
  totalRemaining: number;
  queued?: boolean;
}

/**
 * Runs all registered background migrations that have pending work, sequentially and
 * non-blockingly. Re-runs automatically whenever newly imported backups or switched
 * storage folders introduce unmigrated items.
 */
export async function runBackgroundMigrations(
  ctx: MigrationContext,
  options: RunMigrationsOptions = {},
): Promise<RunMigrationsSummary> {
  const migrations = options.migrations ?? BACKGROUND_MIGRATIONS;
  const settleDelayMs = options.settleDelayMs ?? 150;

  if (runnerInFlight) {
    if (options.queueIfBusy !== false) {
      queuedRun = { ctx, options };
      return { ranIds: [], totalMigrated: 0, totalRemaining: 0, queued: true };
    }
    return { ranIds: [], totalMigrated: 0, totalRemaining: 0 };
  }

  const persistedState = readMigrationState();
  const prevStepsById = new Map(
    (currentSnapshot?.steps ?? []).map((step) => [step.id, step] as const),
  );
  const steps: MigrationStepSnapshot[] = migrations.map((m) => {
    const rec = persistedState[m.id];
    const prev = prevStepsById.get(m.id);
    const pendingCount = m.countPendingWork(ctx);
    return {
      id: m.id,
      description: m.description,
      status: pendingCount > 0 ? 'pending' : rec ? 'completed' : 'idle',
      pendingCount,
      migratedCount: rec?.migratedCount ?? prev?.migratedCount ?? 0,
      sessionMigratedCount: prev?.sessionMigratedCount ?? 0,
      lastCompletedAtMs: rec?.completedAtMs ?? prev?.lastCompletedAtMs ?? null,
      failures: pendingCount > 0 ? (prev?.failures ?? []) : [],
    };
  });

  const sumPending = () => steps.reduce((sum, s) => sum + s.pendingCount, 0);
  const sumSessionMigrated = () => steps.reduce((sum, s) => sum + s.sessionMigratedCount, 0);
  const publish = (running: boolean, activeMigrationId: string | null, lastRunAtMs: number | null) => {
    emitSnapshot({
      running,
      activeMigrationId,
      totalPending: sumPending(),
      totalMigratedSession: sumSessionMigrated(),
      lastRunAtMs,
      steps: steps.map((s) => ({ ...s, failures: s.failures.map((f) => ({ ...f })) })),
    });
  };

  const initialPending = sumPending();
  if (initialPending === 0) {
    publish(false, null, Date.now());
    return { ranIds: [], totalMigrated: 0, totalRemaining: 0 };
  }

  runnerInFlight = true;
  const ranIds: string[] = [];
  let totalMigrated = 0;
  let totalRemaining = 0;
  publish(true, null, currentSnapshot?.lastRunAtMs ?? null);

  try {
    if (settleDelayMs > 0) {
      await yieldDelay(settleDelayMs);
    }
    if (!ctx.isStillActive()) {
      publish(false, null, currentSnapshot?.lastRunAtMs ?? null);
      return { ranIds, totalMigrated, totalRemaining };
    }

    const state = readMigrationState();
    let stateDirty = false;

    for (let idx = 0; idx < migrations.length; idx++) {
      if (!ctx.isStillActive()) break;
      const migration = migrations[idx];
      const step = steps[idx];
      const pendingNow = migration.countPendingWork(ctx);
      step.pendingCount = pendingNow;
      if (pendingNow === 0) {
        step.status = state[migration.id] ? 'completed' : 'idle';
        publish(true, null, currentSnapshot?.lastRunAtMs ?? null);
        continue;
      }

      const basePersistedCount = state[migration.id]?.migratedCount ?? 0;
      const baseSessionCount = step.sessionMigratedCount;
      step.status = 'running';
      step.failures = [];
      publish(true, migration.id, currentSnapshot?.lastRunAtMs ?? null);

      ranIds.push(migration.id);
      try {
        const stepCtx: MigrationContext = {
          ...ctx,
          onProgress: ({ migrated, remaining }) => {
            step.pendingCount = remaining;
            step.migratedCount = basePersistedCount + migrated;
            step.sessionMigratedCount = baseSessionCount + migrated;
            publish(true, migration.id, currentSnapshot?.lastRunAtMs ?? null);
            ctx.onProgress?.({ migrated, remaining });
          },
        };
        const result = await migration.run(stepCtx);
        // Propagate updated lists back onto shared ctx for subsequent migrations
        ctx.items = stepCtx.items;
        ctx.customCategories = stepCtx.customCategories;

        totalMigrated += result.migrated;
        totalRemaining += result.remaining;
        step.pendingCount = result.remaining;
        step.migratedCount = basePersistedCount + result.migrated;
        step.sessionMigratedCount = baseSessionCount + result.migrated;
        step.failures = result.failures ?? [];

        if (ctx.isStillActive() && result.remaining === 0) {
          const completedAtMs = Date.now();
          state[migration.id] = {
            completedAtMs,
            migratedCount: basePersistedCount + result.migrated,
          };
          step.status = 'completed';
          step.lastCompletedAtMs = completedAtMs;
          stateDirty = true;
        } else {
          step.status = 'partial';
        }
      } catch (err) {
        totalRemaining += Math.max(1, step.pendingCount);
        step.status = 'partial';
        step.failures = [
          {
            id: migration.id,
            label: migration.id,
            reason: err instanceof Error ? err.message : String(err),
          },
        ];
      }
      publish(true, null, currentSnapshot?.lastRunAtMs ?? null);
    }

    if (stateDirty) {
      writeMigrationState(state);
    }
    publish(false, null, Date.now());
  } finally {
    runnerInFlight = false;
    const next = queuedRun;
    queuedRun = null;
    if (next && next.ctx.isStillActive()) {
      void runBackgroundMigrations(next.ctx, next.options);
    }
  }

  return { ranIds, totalMigrated, totalRemaining };
}
