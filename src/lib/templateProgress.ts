import { CompletionStatus, type SavedArtwork } from '../gen/coloring/v1/artwork_pb';
import {
  getSheetById,
  inferCategoryFromSheetId,
  isBlankSheetId,
  resolveCanonicalSheetId,
  type ColoringSheet,
} from '../types/sheets';
import { isNonEmptySheetLayer } from './sheetLayer';
import type { SavedArtworkListItem } from './storage';

export type ArtworkCompletionState = 'none' | 'in_progress' | 'completed';
export type SheetProgressFilter = 'all' | 'uncolored' | 'in_progress' | 'completed';

/**
 * Interior subject coverage threshold (%) that automatically marks a colored
 * page as completed when the user has not explicitly overridden its status.
 */
export const AUTO_COMPLETE_COVERAGE_PCT = 75;

/**
 * Fallback active operation threshold for older saved artworks that do not yet
 * have a stored `paintCoveragePct` (or Trace Mode drawings without enclosed fills).
 */
export const LEGACY_AUTO_COMPLETE_OPS = 12;

const COVERAGE_GRID_MAX_DIM = 128;
const MIN_INTERIOR_FRACTION = 0.12;
const PAINTED_ALPHA_THRESHOLD = 24;

export function encodePaintCoveragePct(pct: number): number {
  if (!Number.isFinite(pct)) return 0;
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  return clamped + 1;
}

export function decodePaintCoveragePct(encoded: number | undefined): number | null {
  if (!encoded || !Number.isFinite(encoded) || encoded < 1) return null;
  return Math.max(0, Math.min(100, Math.round(encoded - 1)));
}

/**
 * Computes painted coverage percentage [0, 100] from raw RGBA paint buffer(s)
 * and a binary line-art boundary mask of matching dimensions `(w x h)`.
 *
 * Excludes the outer border-connected paper margin when the sheet has enclosed
 * interior shapes (>= 12% of fillable pixels) so leaving a white background
 * around a fully colored character still registers ~100% completion.
 */
export function computePaintCoverageFromBuffers(
  paintRgba: Uint8ClampedArray,
  boundaryMask: Uint8Array,
  width: number,
  height: number,
  overPaintRgba?: Uint8ClampedArray | null,
): number {
  const total = width * height;
  if (width <= 0 || height <= 0 || paintRgba.length < total * 4 || boundaryMask.length < total) {
    return 0;
  }

  // BFS from border pixels to tag the outer paper margin
  const outerVisited = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const enqueueIfFillable = (idx: number) => {
    if (outerVisited[idx] || boundaryMask[idx]) return;
    outerVisited[idx] = 1;
    queue[tail++] = idx;
  };

  for (let x = 0; x < width; x++) {
    enqueueIfFillable(x);
    enqueueIfFillable((height - 1) * width + x);
  }
  for (let y = 1; y < height - 1; y++) {
    enqueueIfFillable(y * width);
    enqueueIfFillable(y * width + (width - 1));
  }

  while (head < tail) {
    const idx = queue[head++];
    const x = idx % width;
    const y = (idx - x) / width;
    if (x > 0) enqueueIfFillable(idx - 1);
    if (x + 1 < width) enqueueIfFillable(idx + 1);
    if (y > 0) enqueueIfFillable(idx - width);
    if (y + 1 < height) enqueueIfFillable(idx + width);
  }

  let fillableTotal = 0;
  let fillablePainted = 0;
  let interiorTotal = 0;
  let interiorPainted = 0;

  for (let i = 0; i < total; i++) {
    if (boundaryMask[i]) continue;
    fillableTotal++;
    const aOffset = i * 4 + 3;
    const painted =
      paintRgba[aOffset] >= PAINTED_ALPHA_THRESHOLD ||
      Boolean(overPaintRgba && overPaintRgba[aOffset] >= PAINTED_ALPHA_THRESHOLD);
    if (painted) fillablePainted++;
    if (!outerVisited[i]) {
      interiorTotal++;
      if (painted) interiorPainted++;
    }
  }

  if (fillableTotal === 0) return 0;

  const useInterior = interiorTotal >= fillableTotal * MIN_INTERIOR_FRACTION;
  const ratio = useInterior ? interiorPainted / interiorTotal : fillablePainted / fillableTotal;
  return Math.max(0, Math.min(100, Math.round(ratio * 100)));
}

/**
 * Fast downsampled coverage calculation directly from live/rendered 2D canvases
 * and the prepared line-art boundary mask. Runs on a <=128px grid in <0.5ms.
 */
export function computePaintCoveragePctFromCanvas(
  paintCanvas: HTMLCanvasElement,
  boundaryMask: Uint8Array,
  maskWidth: number,
  maskHeight: number,
  overPaintCanvas?: HTMLCanvasElement | null,
): number | null {
  if (
    typeof document === 'undefined' ||
    maskWidth <= 0 ||
    maskHeight <= 0 ||
    boundaryMask.length < maskWidth * maskHeight
  ) {
    return null;
  }

  const scale = Math.min(1, COVERAGE_GRID_MAX_DIM / Math.max(maskWidth, maskHeight));
  const sw = Math.max(1, Math.round(maskWidth * scale));
  const sh = Math.max(1, Math.round(maskHeight * scale));

  const paintSample = document.createElement('canvas');
  paintSample.width = sw;
  paintSample.height = sh;
  const paintCtx = paintSample.getContext('2d', { willReadFrequently: true });
  if (!paintCtx) return null;

  let paintRgba: Uint8ClampedArray;
  let overRgba: Uint8ClampedArray | null = null;
  try {
    paintCtx.clearRect(0, 0, sw, sh);
    paintCtx.drawImage(paintCanvas, 0, 0, sw, sh);
    paintRgba = paintCtx.getImageData(0, 0, sw, sh).data;

    if (overPaintCanvas && overPaintCanvas.width > 0 && overPaintCanvas.height > 0) {
      paintCtx.clearRect(0, 0, sw, sh);
      paintCtx.drawImage(overPaintCanvas, 0, 0, sw, sh);
      overRgba = paintCtx.getImageData(0, 0, sw, sh).data;
    }
  } catch {
    return null;
  } finally {
    paintSample.width = 0;
    paintSample.height = 0;
  }

  // Downsample boundaryMask using nearest-center sampling (preserving thin outlines
  // by checking a 2x2 neighborhood when downscaling > 2x)
  const smallMask = new Uint8Array(sw * sh);
  const stepX = maskWidth / sw;
  const stepY = maskHeight / sh;
  for (let y = 0; y < sh; y++) {
    const sy0 = Math.min(maskHeight - 1, Math.floor(y * stepY));
    const syMid = Math.min(maskHeight - 1, Math.floor((y + 0.5) * stepY));
    const row0 = sy0 * maskWidth;
    const rowMid = syMid * maskWidth;
    const dstRow = y * sw;
    for (let x = 0; x < sw; x++) {
      const sx0 = Math.min(maskWidth - 1, Math.floor(x * stepX));
      const sxMid = Math.min(maskWidth - 1, Math.floor((x + 0.5) * stepX));
      if (boundaryMask[rowMid + sxMid] || boundaryMask[row0 + sx0]) {
        smallMask[dstRow + x] = 1;
      }
    }
  }

  return computePaintCoverageFromBuffers(paintRgba, smallMask, sw, sh, overRgba);
}

export function getActiveArtworkOpCount(artwork: SavedArtwork): number {
  return Math.max(0, Math.min(artwork.cursor, artwork.operations.length));
}

export function resolveArtworkCompletionState(artwork: SavedArtwork): ArtworkCompletionState {
  if (artwork.completionStatus === CompletionStatus.COMPLETED) {
    return 'completed';
  }
  if (artwork.completionStatus === CompletionStatus.IN_PROGRESS) {
    return 'in_progress';
  }

  const activeOps = getActiveArtworkOpCount(artwork);
  if (activeOps === 0) {
    return 'none';
  }

  const coverage = decodePaintCoveragePct(artwork.paintCoveragePct);
  if (coverage !== null && !artwork.traceMode) {
    return coverage >= AUTO_COMPLETE_COVERAGE_PCT ? 'completed' : 'in_progress';
  }

  return activeOps >= LEGACY_AUTO_COMPLETE_OPS ? 'completed' : 'in_progress';
}

/**
 * Coverage threshold (%) at which a new paint edit clears a manual IN_PROGRESS
 * override back to automatic mode so finishing a sheet still auto-completes.
 */
export const REAUTO_COMPLETE_COVERAGE_PCT = 95;

/**
 * Computes the next `CompletionStatus` when the user clicks the Completed toggle.
 * Unmarking a drawing that would not currently auto-complete returns to UNSPECIFIED
 * (auto mode) instead of locking out future auto-completion.
 */
export function computeNextToggleCompletionStatus(artwork: SavedArtwork): CompletionStatus {
  const currentState = resolveArtworkCompletionState(artwork);
  if (currentState !== 'completed') {
    return CompletionStatus.COMPLETED;
  }
  const activeOps = getActiveArtworkOpCount(artwork);
  const coverage = decodePaintCoveragePct(artwork.paintCoveragePct);
  const wouldAutoComplete =
    activeOps > 0 &&
    (coverage !== null && !artwork.traceMode
      ? coverage >= AUTO_COMPLETE_COVERAGE_PCT
      : activeOps >= LEGACY_AUTO_COMPLETE_OPS);
  return wouldAutoComplete ? CompletionStatus.IN_PROGRESS : CompletionStatus.UNSPECIFIED;
}

/**
 * Reconciles `completionStatus` when a new drawing edit updates `paintCoveragePct`.
 * Clears a temporary `IN_PROGRESS` override back to `UNSPECIFIED` (auto mode) if:
 * - coverage dropped below the auto-complete threshold (e.g. undo/erase), or
 * - coverage increased and reached >= 95% (the user finished painting the page).
 */
export function reconcileCompletionStatusOnCoverageChange(
  artwork: SavedArtwork,
  nextCoveragePct: number,
): CompletionStatus {
  if (artwork.completionStatus !== CompletionStatus.IN_PROGRESS) {
    return artwork.completionStatus;
  }
  const prevCoveragePct = decodePaintCoveragePct(artwork.paintCoveragePct);
  if (nextCoveragePct < AUTO_COMPLETE_COVERAGE_PCT) {
    return CompletionStatus.UNSPECIFIED;
  }
  if (
    nextCoveragePct >= REAUTO_COMPLETE_COVERAGE_PCT &&
    (prevCoveragePct === null || nextCoveragePct > prevCoveragePct)
  ) {
    return CompletionStatus.UNSPECIFIED;
  }
  return artwork.completionStatus;
}

export function isOrphanedTemplateArtwork(
  artwork: SavedArtwork,
  customSheetLookup?: ReadonlyMap<string, ColoringSheet>,
): boolean {
  if (!isNonEmptySheetLayer(artwork.baseSheet) && !artwork.customSheetSvg && isBlankSheetId(artwork.sheetId)) {
    return false;
  }
  if (isBlankSheetId(artwork.sheetId)) {
    return false;
  }
  const canonicalId = resolveCanonicalSheetId(artwork.sheetId);
  if (getSheetById(canonicalId)) return false;
  if (customSheetLookup?.has(canonicalId)) return false;
  return true;
}

export function resolveArtworkCategory(
  artwork: SavedArtwork,
  customSheetLookup?: ReadonlyMap<string, ColoringSheet>,
): string | undefined {
  if (isBlankSheetId(artwork.sheetId) && !artwork.customSheetSvg) return undefined;
  const canonicalId = resolveCanonicalSheetId(artwork.sheetId);
  const catalogSheet = getSheetById(canonicalId) ?? customSheetLookup?.get(canonicalId);
  if (catalogSheet) return catalogSheet.category;
  if (artwork.sheetCategory) return artwork.sheetCategory;
  return inferCategoryFromSheetId(canonicalId);
}

export interface TemplateMatchSummary {
  sheetId: string;
  status: 'in_progress' | 'completed';
  /** Most recently updated matching drawing (used for "Continue Drawing") */
  latestItem: SavedArtworkListItem;
  /** Most recently updated completed drawing (used to replace generated card preview) */
  bestCompletedItem: SavedArtworkListItem | null;
  /** All matching saved drawings ordered most-recent first */
  items: SavedArtworkListItem[];
  count: number;
  completedCount: number;
}

export interface CategoryCompletionStats {
  total: number;
  completed: number;
  inProgress: number;
  uncolored: number;
}

export interface TemplateProgressIndex {
  bySheetId: Map<string, TemplateMatchSummary>;
  categoryStats: Map<string, CategoryCompletionStats>;
  orphanedItems: SavedArtworkListItem[];
}

export function normalizeSheetProgressFilter(value: unknown): SheetProgressFilter {
  if (value === 'uncolored' || value === 'in_progress' || value === 'completed') {
    return value;
  }
  return 'all';
}

function compareSavedRecencyDesc(a: SavedArtworkListItem, b: SavedArtworkListItem): number {
  const aTime = Number(a.artwork.updatedAtMs || a.artwork.createdAtMs || 0n);
  const bTime = Number(b.artwork.updatedAtMs || b.artwork.createdAtMs || 0n);
  if (bTime !== aTime) return bTime - aTime;
  return getActiveArtworkOpCount(b.artwork) - getActiveArtworkOpCount(a.artwork);
}

/**
 * Indexes all saved artworks against the active template catalog (built-in + custom packs),
 * resolving legacy IDs/aliases and computing per-category completion statistics without
 * letting orphaned artworks inflate active-catalog counts.
 */
export function buildTemplateProgressIndex(
  savedArtworks: readonly SavedArtworkListItem[],
  catalogSheets: readonly ColoringSheet[],
): TemplateProgressIndex {
  const activeSheetIds = new Set<string>();
  for (const sheet of catalogSheets) {
    activeSheetIds.add(sheet.id);
  }

  const grouped = new Map<string, Array<{ item: SavedArtworkListItem; state: 'in_progress' | 'completed' }>>();
  const orphanedItems: SavedArtworkListItem[] = [];

  for (const item of savedArtworks) {
    const art = item.artwork;
    if (isBlankSheetId(art.sheetId) && !art.customSheetSvg) continue;
    if (isBlankSheetId(art.sheetId)) continue;

    const state = resolveArtworkCompletionState(art);
    const canonicalId = resolveCanonicalSheetId(art.sheetId);

    if (!activeSheetIds.has(canonicalId)) {
      orphanedItems.push(item);
      continue;
    }

    if (state === 'none') {
      continue;
    }

    let list = grouped.get(canonicalId);
    if (!list) {
      list = [];
      grouped.set(canonicalId, list);
    }
    list.push({ item, state });
  }

  const bySheetId = new Map<string, TemplateMatchSummary>();
  for (const [sheetId, entries] of grouped.entries()) {
    entries.sort((a, b) => compareSavedRecencyDesc(a.item, b.item));
    const completedEntries = entries.filter((e) => e.state === 'completed');
    const items = entries.map((e) => e.item);
    bySheetId.set(sheetId, {
      sheetId,
      status: completedEntries.length > 0 ? 'completed' : 'in_progress',
      latestItem: items[0],
      bestCompletedItem: completedEntries.length > 0 ? completedEntries[0].item : null,
      items,
      count: items.length,
      completedCount: completedEntries.length,
    });
  }

  const categoryStats = new Map<string, CategoryCompletionStats>();
  const allStats: CategoryCompletionStats = {
    total: 0,
    completed: 0,
    inProgress: 0,
    uncolored: 0,
  };
  categoryStats.set('all', allStats);

  const dailyStats: CategoryCompletionStats = {
    total: 0,
    completed: 0,
    inProgress: 0,
    uncolored: 0,
  };

  for (const sheet of catalogSheets) {
    let catStats = categoryStats.get(sheet.category);
    if (!catStats) {
      catStats = { total: 0, completed: 0, inProgress: 0, uncolored: 0 };
      categoryStats.set(sheet.category, catStats);
    }
    const match = bySheetId.get(sheet.id);
    const isDaily = Boolean(sheet.dailyDate);
    allStats.total++;
    catStats.total++;
    if (isDaily) dailyStats.total++;
    if (match?.status === 'completed') {
      allStats.completed++;
      catStats.completed++;
      if (isDaily) dailyStats.completed++;
    } else if (match?.status === 'in_progress') {
      allStats.inProgress++;
      catStats.inProgress++;
      if (isDaily) dailyStats.inProgress++;
    } else {
      allStats.uncolored++;
      catStats.uncolored++;
      if (isDaily) dailyStats.uncolored++;
    }
  }

  if (dailyStats.total > 0) {
    categoryStats.set('daily', dailyStats);
  }

  return { bySheetId, categoryStats, orphanedItems };
}
