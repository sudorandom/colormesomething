import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CalendarDays,
  Check,
  Circle,
  Clock,
  Download,
  FilePlus2,
  Filter,
  FolderHeart,
  FolderOpen,
  LayoutGrid,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Shuffle,
  Smartphone,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  detectVisitorMobilePlatform,
  dismissWebBetaBanner,
  isWebBetaBannerDismissed,
} from '../lib/betaLinks';
import { isWebBrowserRuntime } from '../lib/webDataReset';
import { formatLocalizedNumber, useI18n } from '../lib/i18n';
import { BetaStoreBadges } from './BetaStoreBadges';
import type { SavedArtwork } from '../gen/coloring/v1/artwork_pb';
import {
  getElementAnchor,
  type NativeStorageLocation,
  type PopoverAnchor,
} from '../lib/nativeBridge';
import { ALL_APP_IMPORT_ACCEPT, TEMPLATE_IMPORT_ACCEPT } from '../lib/importFormats';
import {
  buildTemplateSheetsFromStudioItems,
  CUSTOM_TEMPLATES_CATEGORY_ID,
  CUSTOM_TEMPLATES_CATEGORY_LABEL,
  customSheetToColoringSheet,
  fetchRemoteCategoryPack,
  formatAddedTemplatesToast,
  formatSkippedImportFilesMessage,
  formatTemplateImportProgressLabel,
  isImportAbortError,
  mergeStreamedBatchIntoCustomCategory,
  removeSheetFromCustomCategory,
  resolveEditableTemplateTargetCategory,
  updateSheetInCustomCategory,
  type CustomCategory,
  type CustomCategorySheet,
  type SkippedImportFile,
  type StudioBatchImportItem,
  type TemplateImportProgress,
} from '../lib/customPacks';
import {
  convertSvgTextToSheetLayer,
  convertUploadedFileToLineArt,
  prefetchLineArt,
  resolveLineArtCacheSpec,
} from '../lib/lineArt';
import {
  encodeSheetLayerToBase64,
  PB_BASE64_SRC_PREFIX,
} from '../lib/sheetLayer';
import { reportAppError } from '../lib/errorReporter';
import {
  MAX_CONCURRENT_PRECOMPUTED_DECODES,
  resolvePrecomputedColoredSheetThumbUrl,
  resolvePrecomputedSheetThumbUrl,
  ThumbLoadScheduler,
} from '../lib/sheetThumbCache';
import {
  DAILY_CATEGORY_ID,
  DAILY_CHALLENGE_UI_ENABLED,
  formatDailyDateLabel,
  getDailySheetForDate,
  getLocalDateIso,
  getReleasedDailySheets,
  readDismissedDailyBannerDate,
  shouldShowDailyBanner,
  writeDismissedDailyBannerDate,
} from '../lib/dailyChallenge';
import {
  readRecentCategoryUsage,
  recordCategoryUsage,
  sortCategoriesByRecency,
  type CategoryRecencyMap,
} from '../lib/categoryOrder';
import {
  createRandomShuffleSeed,
  normalizeSheetSortMode,
  readRecentSheetUsage,
  recordSheetUsage,
  sortColoringSheets,
  type SheetRecencyMap,
  type SheetSortMode,
} from '../lib/sheetOrder';
import {
  COLLAGE_MAX_WIDTH_PX,
  COLLAGE_MIN_WIDTH_PX,
  computeCollagePagePose,
  computeFridgeCollageLayout,
  SKELETON_COLLAGE_OPS,
  type CollageFastenerKind,
  type CollagePagePose,
  type FridgeCollageLayout,
  type PlacedCollagePage,
} from '../lib/collageLayout';
import { ArtworkInfoPopover } from './ArtworkInfoPopover';
import { CategoryCreatorModal } from './CategoryCreatorModal';
import { CategoryProgressBar } from './CategoryProgressBar';
import { ConfirmDialog } from './ConfirmDialog';
import { ImportStudioModal, type ImportStudioResult } from './ImportStudioModal';
import { StorageFolderControl } from './StorageFolderControl';
import { TemplateChoiceDialog } from './TemplateChoiceDialog';
import type { SheetOpenOrigin } from './SheetOpenFlight';
import {
  ExportFormatPopover,
  SheetExportPopover,
  useHoldExportMenu,
  type ExportFormat,
  type SheetExportFormat,
} from './ExportFormatPopover';
import {
  computeTrimmedArtworkRect,
  SavedArtworkThumb,
  SavedGridCardItem,
  SheetCardItem,
  ThumbPlaceholderGraphic,
  useViewportLoader,
  type TrimRect,
} from './GalleryCards';
import { CategoryIcon, CollageIcon } from './GalleryIcons';
import { GallerySelectMenu, type GallerySelectOption } from './GallerySelectMenu';
import { SheetInfoPopover } from './SheetInfoPopover';
import {
  countArtworkOps,
  getArtworkOpenedAtMs,
  normalizeSavedArtworkSort,
  sortSavedArtworks,
  type SavedArtworkListItem,
  type SavedArtworkSort,
} from '../lib/storage';
import {
  buildTemplateProgressIndex,
  isOrphanedTemplateArtwork,
  normalizeSheetProgressFilter,
  resolveArtworkCompletionState,
  type SheetProgressFilter,
  type TemplateMatchSummary,
} from '../lib/templateProgress';
import {
  getAvailableCategoryOrderedSheets,
  getAvailableColoringSheets,
  getSheetById,
  SHEET_CATEGORIES,
  type ColoringSheet,
  type SheetCategory,
} from '../types/sheets';

export {
  COLLAGE_MAX_WIDTH_PX,
  COLLAGE_MIN_WIDTH_PX,
  computeCollagePagePose,
  computeFridgeCollageLayout,
  computeTrimmedArtworkRect,
  type CollageFastenerKind,
  type CollagePagePose,
  type FridgeCollageLayout,
  type PlacedCollagePage,
  type TrimRect,
};

export type GalleryTab = 'sheets' | 'saved';
export type SavedBookLayout = 'grid' | 'collage';

export const TOUCH_PEEK_HOLD_MS = 240;
export const TOUCH_PEEK_MOVE_CANCEL_PX = 9;
const DAILY_SPOTLIGHT_PEEK_ID = '__daily-spotlight__';

export function isTouchPeekMoveCancelled(dx: number, dy: number): boolean {
  return Math.hypot(dx, dy) > TOUCH_PEEK_MOVE_CANCEL_PX;
}

export interface GalleryViewState {
  tab: GalleryTab;
  category: SheetCategory;
  searchQuery: string;
  scrollTop: number;
  savedLayout?: SavedBookLayout;
  savedSort?: SavedArtworkSort;
  sheetSort?: SheetSortMode;
  sheetProgressFilter?: SheetProgressFilter;
}


interface GalleryModalProps {
  viewState: GalleryViewState;
  onChangeViewState: (patch: Partial<GalleryViewState>) => void;
  savedArtworks: SavedArtworkListItem[];
  savedArtworksLoaded: boolean;
  savedCountHint?: number;
  customCategories: CustomCategory[];
  customCategoriesLoaded?: boolean;
  activeArtworkId: string;
  onSelectSheet: (sheet: ColoringSheet, origin?: SheetOpenOrigin) => void;
  onDownloadSheet: (
    sheet: ColoringSheet,
    anchor?: PopoverAnchor,
    format?: SheetExportFormat,
  ) => Promise<void>;
  onStartBlankPage: () => void;
  onSelectSaved: (artwork: SavedArtwork, origin?: SheetOpenOrigin) => void;
  onDownloadSaved: (
    item: SavedArtworkListItem,
    anchor?: PopoverAnchor,
    format?: ExportFormat,
  ) => Promise<void>;
  onRenameSaved: (id: string, nextTitle: string) => Promise<void>;
  onToggleSavedCompleted?: (id: string) => void | Promise<void>;
  onSaveOrphanedOutline?: (artwork: SavedArtwork) => void | Promise<void>;
  onDeleteSaved: (id: string) => void;
  onUploadCustomSheet: (title: string, svg: string) => void;
  onSaveCustomCategory: (category: CustomCategory, toastMessage?: string | null) => Promise<void>;
  onDeleteCustomCategory: (id: string) => Promise<void>;
  onExportArchive: (anchor?: PopoverAnchor) => void;
  onImportArchive?: (file: File) => void;
  onImportFiles?: (files: readonly File[]) => void;
  onCacheThumbnail: (id: string, thumbnailKey: string, thumbnailDataUrl: string) => void;
  storageLocation?: NativeStorageLocation | null;
  pendingFolderMigration?: {
    previousLabel: string;
    previousCount: number;
    targetLabel: string;
  } | null;
  storageBusy?: boolean;
  externalImportProgress?: TemplateImportProgress | null;
  onCancelExternalImport?: () => void;
  externalImportError?: string | null;
  onDismissExternalImportError?: () => void;
  onPickStorageFolder?: (anchor?: PopoverAnchor) => void;
  onResetStorageFolder?: () => void;
  onCopyPreviousFolder?: () => void;
  onDismissFolderMigration?: () => void;
  onRefreshStorage?: () => void;
  onOpenBeta?: () => void;
  onClose: () => void;
}


export interface VirtualGridWindow {
  columns: number;
  gap: number;
  cardWidth: number;
  rowHeight: number;
  rowStride: number;
  totalRows: number;
  totalHeight: number;
  startRow: number;
  endRow: number;
  startIndex: number;
  endIndex: number;
  firstVisibleIndex: number;
  lastVisibleIndex: number;
  offsetY: number;
}

const SHEET_CARD_INFO_HEIGHT_PX = 39; // 38px fixed info footer + 1px card border
const VIRTUAL_OVERSCAN_ABOVE_ROWS = 1;
const VIRTUAL_OVERSCAN_BELOW_ROWS = 2;

/**
 * Pure fixed-height virtual grid layout calculator for the Pages browser.
 * Keeping `totalHeight` invariant across scroll positions prevents DOM-growth momentum
 * interruptions on iPadOS/Safari and desktop while keeping upcoming rows mounted for preloading.
 */
export function computeVirtualGridWindow(params: {
  totalItems: number;
  containerWidth: number;
  viewportHeight: number;
  scrollTop: number;
  isCompact?: boolean;
  overscanAbove?: number;
  overscanBelow?: number;
}): VirtualGridWindow {
  const safeWidth = Math.max(240, params.containerWidth);
  const safeViewport = Math.max(320, params.viewportHeight);
  const gap = params.isCompact ? 10 : 12;
  const columns = params.isCompact
    ? 2
    : Math.max(2, Math.floor((safeWidth + gap) / (172 + gap)));
  const cardWidth = Math.max(110, (safeWidth - gap * (columns - 1)) / columns);
  const rowHeight = Math.round(cardWidth) + SHEET_CARD_INFO_HEIGHT_PX;
  const rowStride = rowHeight + gap;
  const totalRows = Math.ceil(Math.max(0, params.totalItems) / columns);
  const totalHeight = totalRows > 0 ? totalRows * rowStride - gap : 0;

  if (totalRows === 0) {
    return {
      columns,
      gap,
      cardWidth,
      rowHeight,
      rowStride,
      totalRows: 0,
      totalHeight: 0,
      startRow: 0,
      endRow: 0,
      startIndex: 0,
      endIndex: 0,
      firstVisibleIndex: 0,
      lastVisibleIndex: 0,
      offsetY: 0,
    };
  }

  const overscanAbove = params.overscanAbove ?? VIRTUAL_OVERSCAN_ABOVE_ROWS;
  const overscanBelow = params.overscanBelow ?? VIRTUAL_OVERSCAN_BELOW_ROWS;
  const maxScroll = Math.max(0, totalHeight - safeViewport);
  const clampedScroll = Math.max(0, Math.min(params.scrollTop, maxScroll));
  const firstVisibleRow = Math.floor(clampedScroll / rowStride);
  const lastVisibleRow = Math.ceil((clampedScroll + safeViewport) / rowStride);
  const startRow = Math.max(0, firstVisibleRow - overscanAbove);
  const endRow = Math.min(totalRows, lastVisibleRow + overscanBelow);
  const startIndex = startRow * columns;
  const endIndex = Math.min(params.totalItems, endRow * columns);
  const firstVisibleIndex = firstVisibleRow * columns;
  const lastVisibleIndex = Math.min(params.totalItems, lastVisibleRow * columns);
  const offsetY = startRow * rowStride;

  return {
    columns,
    gap,
    cardWidth,
    rowHeight,
    rowStride,
    totalRows,
    totalHeight,
    startRow,
    endRow,
    startIndex,
    endIndex,
    firstVisibleIndex,
    lastVisibleIndex,
    offsetY,
  };
}

function estimateInitialSheetsLayout(): { width: number; height: number; isCompact: boolean } {
  if (typeof window === 'undefined') {
    return { width: 1024, height: 800, isCompact: false };
  }
  const vw = window.innerWidth || 1024;
  const vh = window.innerHeight || 800;
  const isCompact = vw <= 640;
  const sidebarAndPadding = isCompact ? 24 : 218 + 36;
  const width = Math.min(1240, Math.max(240, vw - sidebarAndPadding));
  return {
    width,
    height: Math.max(360, vh - 88),
    isCompact,
  };
}

const BLANK_SEARCH_KEYWORDS = [
  'blank',
  'free draw',
  'freedraw',
  'sketch',
  'canvas',
  'empty',
  'draw',
  'white',
  'paper',
];

const SKIP_REMOVE_CUSTOM_PAGE_CONFIRM_KEY = 'cms.skipConfirm.removeCustomPage';

function readSkipRemoveCustomPageConfirm(): boolean {
  try {
    return typeof sessionStorage !== 'undefined' && sessionStorage.getItem(SKIP_REMOVE_CUSTOM_PAGE_CONFIRM_KEY) === '1';
  } catch {
    return false;
  }
}

function writeSkipRemoveCustomPageConfirm(skip: boolean): void {
  try {
    if (typeof sessionStorage === 'undefined') return;
    if (skip) sessionStorage.setItem(SKIP_REMOVE_CUSTOM_PAGE_CONFIRM_KEY, '1');
    else sessionStorage.removeItem(SKIP_REMOVE_CUSTOM_PAGE_CONFIRM_KEY);
  } catch {
    // Ignore storage restriction errors
  }
}

export const GalleryModal: React.FC<GalleryModalProps> = ({
  viewState,
  onChangeViewState,
  savedArtworks,
  savedArtworksLoaded,
  savedCountHint,
  customCategories,
  customCategoriesLoaded = true,
  activeArtworkId,
  onSelectSheet,
  onDownloadSheet,
  onStartBlankPage,
  onSelectSaved,
  onDownloadSaved,
  onRenameSaved,
  onToggleSavedCompleted,
  onSaveOrphanedOutline,
  onDeleteSaved,
  onSaveCustomCategory,
  onDeleteCustomCategory,
  onExportArchive,
  onImportArchive,
  onImportFiles,
  onCacheThumbnail,
  storageLocation,
  pendingFolderMigration,
  storageBusy = false,
  externalImportProgress = null,
  onCancelExternalImport,
  externalImportError = null,
  onDismissExternalImportError,
  onPickStorageFolder,
  onResetStorageFolder,
  onCopyPreviousFolder,
  onDismissFolderMigration,
  onRefreshStorage,
  onOpenBeta,
  onClose,
}) => {
  const { t, tPlural, tCategory, locale } = useI18n();
  const isWeb = isWebBrowserRuntime();
  const visitorPlatform = useMemo(() => detectVisitorMobilePlatform(), []);
  const [betaBannerDismissed, setBetaBannerDismissed] = useState<boolean>(() =>
    isWebBetaBannerDismissed(),
  );
  const { tab, category, searchQuery } = viewState;
  const savedLayout: SavedBookLayout = viewState.savedLayout === 'collage' ? 'collage' : 'grid';
  const savedSort: SavedArtworkSort = normalizeSavedArtworkSort(viewState.savedSort);
  const sheetSort: SheetSortMode = normalizeSheetSortMode(viewState.sheetSort);
  const sheetProgressFilter: SheetProgressFilter = normalizeSheetProgressFilter(
    viewState.sheetProgressFilter,
  );
  const [templateChoice, setTemplateChoice] = useState<{
    sheet: ColoringSheet;
    match: TemplateMatchSummary;
  } | null>(null);
  const [mixedSeed, setMixedSeed] = useState<number>(() => createRandomShuffleSeed());
  const [mixedShuffleSpin, setMixedShuffleSpin] = useState(0);
  const [savedMixedSeed, setSavedMixedSeed] = useState<number>(() => createRandomShuffleSeed());
  const [savedMixedShuffleSpin, setSavedMixedShuffleSpin] = useState(0);
  const sheetsBodyElRef = useRef<HTMLDivElement | null>(null);
  const savedBodyElRef = useRef<HTMLDivElement | null>(null);
  const scrollContainerToTop = useCallback((el: HTMLDivElement | null, smooth: boolean) => {
    if (!el || el.scrollTop <= 0) return;
    const prefersReduced =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (smooth && !prefersReduced && typeof el.scrollTo === 'function') {
      el.scrollTo({ top: 0, behavior: 'smooth' });
    } else {
      el.scrollTop = 0;
    }
  }, []);
  const scrollSheetsToTop = useCallback(
    (smooth: boolean) => {
      const el = sheetsBodyElRef.current;
      latestScrollTopRef.current = 0;
      pendingVirtualScrollTopRef.current = 0;
      if (!smooth || !el || el.scrollTop <= 0) {
        setVirtualScrollTop(0);
      }
      scrollContainerToTop(el, smooth);
    },
    [scrollContainerToTop],
  );
  const scrollSavedToTop = useCallback(
    (smooth: boolean) => {
      scrollContainerToTop(savedBodyElRef.current, smooth);
    },
    [scrollContainerToTop],
  );
  const setTab = useCallback(
    (nextTab: GalleryTab) => {
      if (nextTab === 'saved' && tab === 'saved') {
        scrollSavedToTop(true);
      }
      onChangeViewState({ tab: nextTab });
    },
    [onChangeViewState, tab, scrollSavedToTop],
  );
  const setSavedLayout = useCallback(
    (nextLayout: SavedBookLayout) => {
      if (nextLayout === 'collage') {
        setSavedInfoMenu(null);
        setSavedExportMenu(null);
      }
      onChangeViewState({ savedLayout: nextLayout });
    },
    [onChangeViewState],
  );
  const setSavedSort = useCallback(
    (nextSort: SavedArtworkSort) => {
      if (nextSort === 'mixed') {
        setSavedMixedSeed(createRandomShuffleSeed());
        scrollSavedToTop(false);
      } else if (nextSort === savedSort) {
        scrollSavedToTop(true);
      }
      onChangeViewState({ savedSort: nextSort });
    },
    [onChangeViewState, savedSort, scrollSavedToTop],
  );
  const setSheetSort = useCallback(
    (nextSort: SheetSortMode) => {
      if (nextSort === 'mixed') {
        setMixedSeed(createRandomShuffleSeed());
        scrollSheetsToTop(false);
      } else if (nextSort === sheetSort) {
        scrollSheetsToTop(true);
      }
      onChangeViewState({ sheetSort: nextSort, scrollTop: 0 });
    },
    [onChangeViewState, sheetSort, scrollSheetsToTop],
  );
  const setSheetProgressFilter = useCallback(
    (nextFilter: SheetProgressFilter) => {
      scrollSheetsToTop(false);
      onChangeViewState({ sheetProgressFilter: nextFilter, scrollTop: 0 });
    },
    [onChangeViewState, scrollSheetsToTop],
  );
  const setCategory = useCallback(
    (nextCategory: SheetCategory) => {
      if (tab === 'sheets' && nextCategory === category) {
        scrollSheetsToTop(true);
      }
      if (
        nextCategory &&
        nextCategory !== 'all' &&
        nextCategory !== CUSTOM_TEMPLATES_CATEGORY_ID &&
        nextCategory !== DAILY_CATEGORY_ID
      ) {
        // Persist recency without reshuffling the sidebar mid-session; order updates on re-entering Pages
        latestCategoryUsageRef.current = recordCategoryUsage(
          latestCategoryUsageRef.current,
          nextCategory,
        );
      }
      onChangeViewState({ tab: 'sheets', category: nextCategory, scrollTop: 0 });
    },
    [onChangeViewState, tab, category, scrollSheetsToTop],
  );
  const setSearchQuery = useCallback(
    (nextQuery: string) => onChangeViewState({ searchQuery: nextQuery, scrollTop: 0 }),
    [onChangeViewState],
  );

  const sheetProgressFilterOptions = useMemo<readonly GallerySelectOption<SheetProgressFilter>[]>(
    () => [
      {
        value: 'all',
        label: t('gallery.filterAll'),
        icon: <Filter size={13} />,
      },
      {
        value: 'uncolored',
        label: t('gallery.filterUncolored'),
        icon: <Circle size={13} />,
      },
      {
        value: 'in_progress',
        label: t('gallery.statusInProgress'),
        icon: <Clock size={13} />,
      },
      {
        value: 'completed',
        label: t('gallery.statusCompleted'),
        icon: <Check size={13} />,
      },
    ],
    [t],
  );

  const sheetSortOptions = useMemo<readonly GallerySelectOption<SheetSortMode>[]>(
    () => [
      {
        value: 'recent',
        label: t('gallery.sortRecentlyAdded'),
        icon: <Sparkles size={14} />,
      },
      {
        value: 'mixed',
        label: t('gallery.sortMixed'),
        icon: <Shuffle size={14} />,
        title: t('gallery.sortMixedTitle'),
      },
      {
        value: 'used',
        label: t('gallery.sortRecentlyUsed'),
        icon: <Clock size={14} />,
      },
    ],
    [t],
  );

  const savedSortOptions = useMemo<readonly GallerySelectOption<SavedArtworkSort>[]>(
    () => [
      {
        value: 'opened',
        label: t('gallery.sortLastOpened'),
        icon: <Clock size={14} />,
      },
      {
        value: 'modified',
        label: t('gallery.sortLastModified'),
        icon: <Pencil size={14} />,
      },
      {
        value: 'mixed',
        label: t('gallery.sortMixed'),
        icon: <Shuffle size={14} />,
        title: t('gallery.sortMixedTitle'),
      },
    ],
    [t],
  );

  const [uploading, setUploading] = useState(false);
  const [importProgress, setImportProgress] = useState<TemplateImportProgress | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const importAbortRef = useRef<AbortController | null>(null);
  const customCategoriesRef = useRef(customCategories);
  customCategoriesRef.current = customCategories;
  const activeImportProgress = importProgress ?? externalImportProgress ?? null;
  const activeImportError = importError ?? externalImportError ?? null;
  const handleCancelActiveImport = useCallback(() => {
    if (importAbortRef.current) {
      importAbortRef.current.abort();
      importAbortRef.current = null;
    }
    if (externalImportProgress) {
      onCancelExternalImport?.();
    }
  }, [externalImportProgress, onCancelExternalImport]);
  // Snapshot category recency once when entering Pages so clicking categories never jumps them mid-browse
  const [initialCategoryUsage] = useState<CategoryRecencyMap>(() => readRecentCategoryUsage());
  const latestCategoryUsageRef = useRef<CategoryRecencyMap>(initialCategoryUsage);
  const [recentSheetUsage, setRecentSheetUsage] = useState<SheetRecencyMap>(() =>
    readRecentSheetUsage(),
  );
  const handleSelectSheetWithRecency = useCallback(
    (sheet: ColoringSheet, origin?: SheetOpenOrigin) => {
      if (sheet.category && sheet.category !== 'all' && sheet.category !== CUSTOM_TEMPLATES_CATEGORY_ID) {
        latestCategoryUsageRef.current = recordCategoryUsage(
          latestCategoryUsageRef.current,
          sheet.category,
        );
      }
      setRecentSheetUsage((prev) => recordSheetUsage(prev, sheet.id));
      onSelectSheet(sheet, origin);
    },
    [onSelectSheet],
  );
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [savedExportMenu, setSavedExportMenu] = useState<{
    item: SavedArtworkListItem;
    anchor: PopoverAnchor;
  } | null>(null);
  const [sheetExportMenu, setSheetExportMenu] = useState<{
    sheet: ColoringSheet;
    anchor: PopoverAnchor;
  } | null>(null);
  const [savedInfoMenu, setSavedInfoMenu] = useState<{
    item: SavedArtworkListItem;
    anchor: PopoverAnchor;
    pinned: boolean;
  } | null>(null);
  const [sheetInfoMenu, setSheetInfoMenu] = useState<{
    sheet: ColoringSheet;
    anchor: PopoverAnchor;
    pinned: boolean;
  } | null>(null);
  const infoOpenTimerRef = useRef<number | null>(null);
  const infoCloseTimerRef = useRef<number | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<{
    title: string;
    message: string;
    confirmLabel: string;
    dontAskAgainLabel?: string;
    onConfirm: (opts: { dontAskAgain: boolean }) => void;
  } | null>(null);

  const clearInfoTimers = useCallback(() => {
    if (infoOpenTimerRef.current !== null) {
      window.clearTimeout(infoOpenTimerRef.current);
      infoOpenTimerRef.current = null;
    }
    if (infoCloseTimerRef.current !== null) {
      window.clearTimeout(infoCloseTimerRef.current);
      infoCloseTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearInfoTimers, [clearInfoTimers]);

  useEffect(() => {
    clearInfoTimers();
    if (tab !== 'saved') {
      setSavedInfoMenu(null);
      setSavedExportMenu(null);
    }
    if (tab !== 'sheets') {
      setSheetInfoMenu(null);
      setSheetExportMenu(null);
    }
  }, [tab, clearInfoTimers]);

  useEffect(() => {
    setSavedInfoMenu((prev) => {
      if (!prev) return null;
      const refreshed = savedArtworks.find((entry) => entry.artwork.id === prev.item.artwork.id);
      return refreshed ? { ...prev, item: refreshed } : null;
    });
  }, [savedArtworks]);

  const anchorFromEventOrEl = useCallback(
    (clientX: number, clientY: number, el: HTMLElement): PopoverAnchor => {
      if (Number.isFinite(clientX) && Number.isFinite(clientY) && (clientX > 0 || clientY > 0)) {
        return { x: Math.round(clientX), y: Math.round(clientY) };
      }
      const fromEl = getElementAnchor(el);
      if (fromEl) return fromEl;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.bottom) };
    },
    [],
  );

  const handleInfoHoverStart = useCallback(
    (item: SavedArtworkListItem, el: HTMLElement, clientX: number, clientY: number) => {
      clearInfoTimers();
      const anchor = anchorFromEventOrEl(clientX, clientY, el);
      infoOpenTimerRef.current = window.setTimeout(() => {
        infoOpenTimerRef.current = null;
        setSavedInfoMenu((prev) => {
          if (prev?.pinned) return prev;
          return { item, anchor, pinned: false };
        });
      }, 160);
    },
    [anchorFromEventOrEl, clearInfoTimers],
  );

  const handleSheetInfoHoverStart = useCallback(
    (sheet: ColoringSheet, el: HTMLElement, clientX: number, clientY: number) => {
      if (performance.now() - lastSheetsScrollAtRef.current < 260) return;
      clearInfoTimers();
      const anchor = anchorFromEventOrEl(clientX, clientY, el);
      infoOpenTimerRef.current = window.setTimeout(() => {
        infoOpenTimerRef.current = null;
        if (performance.now() - lastSheetsScrollAtRef.current < 260) return;
        setSheetInfoMenu((prev) => {
          if (prev?.pinned) return prev;
          return { sheet, anchor, pinned: false };
        });
      }, 160);
    },
    [anchorFromEventOrEl, clearInfoTimers],
  );

  const scheduleInfoClose = useCallback(() => {
    if (infoOpenTimerRef.current !== null) {
      window.clearTimeout(infoOpenTimerRef.current);
      infoOpenTimerRef.current = null;
    }
    if (infoCloseTimerRef.current !== null) {
      window.clearTimeout(infoCloseTimerRef.current);
    }
    infoCloseTimerRef.current = window.setTimeout(() => {
      infoCloseTimerRef.current = null;
      setSavedInfoMenu((prev) => (prev && !prev.pinned ? null : prev));
      setSheetInfoMenu((prev) => (prev && !prev.pinned ? null : prev));
    }, 180);
  }, []);

  const handleToggleInfoPinned = useCallback(
    (item: SavedArtworkListItem, e: React.MouseEvent<HTMLButtonElement>) => {
      clearInfoTimers();
      setSavedExportMenu(null);
      const anchor = anchorFromEventOrEl(e.clientX, e.clientY, e.currentTarget);
      setSavedInfoMenu((prev) => {
        if (prev && prev.item.artwork.id === item.artwork.id && prev.pinned) {
          return null;
        }
        return { item, anchor, pinned: true };
      });
    },
    [anchorFromEventOrEl, clearInfoTimers],
  );

  const handleToggleSheetInfoPinned = useCallback(
    (sheet: ColoringSheet, e: React.MouseEvent<HTMLButtonElement>) => {
      clearInfoTimers();
      setSheetExportMenu(null);
      const anchor = anchorFromEventOrEl(e.clientX, e.clientY, e.currentTarget);
      setSheetInfoMenu((prev) => {
        if (prev && prev.sheet.id === sheet.id && prev.pinned) {
          return null;
        }
        return { sheet, anchor, pinned: true };
      });
    },
    [anchorFromEventOrEl, clearInfoTimers],
  );

  const runSheetDownload = useCallback(
    async (sheet: ColoringSheet, anchor: PopoverAnchor, format: SheetExportFormat) => {
      setDownloadingId(sheet.id);
      try {
        await onDownloadSheet(sheet, anchor, format);
      } finally {
        setDownloadingId((prev) => (prev === sheet.id ? null : prev));
      }
    },
    [onDownloadSheet],
  );

  const bindSheetDownloadHold = useHoldExportMenu<ColoringSheet>({
    onTap: (sheet, anchor) => {
      clearInfoTimers();
      setSheetInfoMenu(null);
      void runSheetDownload(sheet, anchor, 'original');
    },
    onHoldOrMenu: (sheet, anchor) => {
      clearInfoTimers();
      setSheetInfoMenu(null);
      setSheetExportMenu({ sheet, anchor });
    },
  });

  const runSavedDownload = useCallback(
    async (item: SavedArtworkListItem, anchor: PopoverAnchor, format: ExportFormat) => {
      setDownloadingId(item.artwork.id);
      try {
        await onDownloadSaved(item, anchor, format);
      } finally {
        setDownloadingId((prev) => (prev === item.artwork.id ? null : prev));
      }
    },
    [onDownloadSaved],
  );

  const bindSavedDownloadHold = useHoldExportMenu<SavedArtworkListItem>({
    onTap: (item, anchor) => {
      clearInfoTimers();
      setSavedInfoMenu(null);
      void runSavedDownload(item, anchor, 'png-editable');
    },
    onHoldOrMenu: (item, anchor) => {
      clearInfoTimers();
      setSavedInfoMenu(null);
      setSavedExportMenu({ item, anchor });
    },
  });
  const [sheetsBodyEl, setSheetsBodyEl] = useState<HTMLDivElement | null>(null);
  const [sheetsInnerEl, setSheetsInnerEl] = useState<HTMLDivElement | null>(null);
  const [savedBodyEl, setSavedBodyEl] = useState<HTMLDivElement | null>(null);
  sheetsBodyElRef.current = sheetsBodyEl;
  savedBodyElRef.current = savedBodyEl;
  const latestScrollTopRef = useRef<number>(Math.max(0, viewState.scrollTop));
  const initialSyncedScrollRef = useRef<number>(Math.max(0, viewState.scrollTop));
  const lastSheetsScrollAtRef = useRef(0);
  const [sheetsLayout, setSheetsLayout] = useState(estimateInitialSheetsLayout);
  const [virtualScrollTop, setVirtualScrollTop] = useState(() => Math.max(0, viewState.scrollTop));
  const pendingVirtualScrollTopRef = useRef(Math.max(0, viewState.scrollTop));
  const virtualScrollRafRef = useRef<number | null>(null);
  const virtualGridMetaRef = useRef({
    totalItems: 0,
    width: sheetsLayout.width,
    height: sheetsLayout.height,
    isCompact: sheetsLayout.isCompact,
    startRow: 0,
    endRow: 0,
  });

  const attachSheetsBody = useCallback((el: HTMLDivElement | null) => {
    if (el) {
      const targetScrollTop = Math.max(0, latestScrollTopRef.current);
      if (targetScrollTop > 0) {
        el.scrollTop = targetScrollTop;
      }
      const actualScrollTop = Math.max(0, el.scrollTop);
      pendingVirtualScrollTopRef.current = actualScrollTop;
      setVirtualScrollTop(actualScrollTop);
    }
    setSheetsBodyEl(el);
  }, []);

  useEffect(() => {
    if (tab !== 'sheets' || !sheetsBodyEl || !sheetsInnerEl) return;
    const measure = () => {
      const width = sheetsInnerEl.clientWidth || sheetsBodyEl.clientWidth;
      const height = sheetsBodyEl.clientHeight;
      const isCompact = typeof window !== 'undefined' ? window.innerWidth <= 640 : false;
      if (width <= 0 || height <= 0) return;
      setSheetsLayout((prev) =>
        Math.abs(prev.width - width) < 1 &&
        Math.abs(prev.height - height) < 1 &&
        prev.isCompact === isCompact
          ? prev
          : { width, height, isCompact },
      );
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(sheetsInnerEl);
    ro.observe(sheetsBodyEl);
    return () => ro.disconnect();
  }, [tab, sheetsBodyEl, sheetsInnerEl]);

  useEffect(
    () => () => {
      if (virtualScrollRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(virtualScrollRafRef.current);
        virtualScrollRafRef.current = null;
      }
    },
    [],
  );

  const scheduleVirtualWindowSync = useCallback((nextScrollTop: number) => {
    pendingVirtualScrollTopRef.current = nextScrollTop;
    if (virtualScrollRafRef.current !== null) return;
    const run = () => {
      virtualScrollRafRef.current = null;
      const meta = virtualGridMetaRef.current;
      const nextWin = computeVirtualGridWindow({
        totalItems: meta.totalItems,
        containerWidth: meta.width,
        viewportHeight: meta.height,
        scrollTop: pendingVirtualScrollTopRef.current,
        isCompact: meta.isCompact,
      });
      if (nextWin.startRow !== meta.startRow || nextWin.endRow !== meta.endRow) {
        setVirtualScrollTop(pendingVirtualScrollTopRef.current);
      }
    };
    if (typeof requestAnimationFrame === 'function') {
      virtualScrollRafRef.current = requestAnimationFrame(run);
    } else {
      run();
    }
  }, []);

  const fastThumbScheduler = useMemo(
    () =>
      new ThumbLoadScheduler({
        maxConcurrent: MAX_CONCURRENT_PRECOMPUTED_DECODES,
        pauseHighOnFastScroll: false,
        fastVelocityThreshold: 4.0,
        settleDelayMs: 60,
        lowPriorityDelayMs: 120,
      }),
    [],
  );
  const thumbScheduler = useMemo(
    () =>
      new ThumbLoadScheduler({
        lowPriorityDelayMs: 120,
      }),
    [],
  );
  const savedThumbScheduler = useMemo(
    () =>
      new ThumbLoadScheduler({
        maxConcurrent: 4,
        pauseHighOnFastScroll: false,
        fastVelocityThreshold: 3.0,
        settleDelayMs: 60,
        lowPriorityDelayMs: 120,
      }),
    [],
  );
  useEffect(() => {
    fastThumbScheduler.activate();
    thumbScheduler.activate();
    savedThumbScheduler.activate();
    return () => {
      fastThumbScheduler.dispose();
      thumbScheduler.dispose();
      savedThumbScheduler.dispose();
    };
  }, [fastThumbScheduler, thumbScheduler, savedThumbScheduler]);

  const observeSheetVisibility = useViewportLoader(sheetsBodyEl, {
    continuous: true,
    rootMargin: '0px 0px 40px 0px',
    prefetchRootMargin: '160px 0px 360px 0px',
  });
  const observeSavedVisibility = useViewportLoader(savedBodyEl, {
    continuous: true,
    rootMargin: '160px 0px 320px 0px',
    prefetchRootMargin: '480px 0px 1600px 0px',
  });

  // Fall back to 'all' if a previously remembered custom category was deleted
  useEffect(() => {
    if (!customCategoriesLoaded) return;
    const builtIn =
      category === CUSTOM_TEMPLATES_CATEGORY_ID ||
      (DAILY_CHALLENGE_UI_ENABLED && category === DAILY_CATEGORY_ID) ||
      SHEET_CATEGORIES.some((c) => c.id === category);
    if (!builtIn && !customCategories.some((c) => c.id === category)) {
      onChangeViewState({ category: 'all', scrollTop: 0 });
    }
  }, [category, customCategories, customCategoriesLoaded, onChangeViewState]);

  // Reset My Book scroll to top when switching sort mode or reshuffling
  const prevSavedSortKeyRef = useRef(`${savedSort}::${savedMixedSeed}`);
  useEffect(() => {
    const key = `${savedSort}::${savedMixedSeed}`;
    if (prevSavedSortKeyRef.current !== key) {
      prevSavedSortKeyRef.current = key;
      if (savedBodyEl) savedBodyEl.scrollTop = 0;
    }
  }, [savedSort, savedMixedSeed, savedBodyEl]);

  // Reset scroll to top & virtual window when switching categories, sort mode, filter, or search query
  const prevFilterKeyRef = useRef(
    `${category}::${searchQuery}::${sheetSort}::${sheetProgressFilter}::${mixedSeed}`,
  );
  useEffect(() => {
    const key = `${category}::${searchQuery}::${sheetSort}::${sheetProgressFilter}::${mixedSeed}`;
    if (prevFilterKeyRef.current !== key) {
      prevFilterKeyRef.current = key;
      latestScrollTopRef.current = 0;
      pendingVirtualScrollTopRef.current = 0;
      setVirtualScrollTop(0);
      if (sheetsBodyEl) sheetsBodyEl.scrollTop = 0;
    }
  }, [category, searchQuery, sheetSort, sheetProgressFilter, mixedSeed, sheetsBodyEl]);

  // Custom category modal, Import Studio, & pack action state
  const [creatorOpen, setCreatorOpen] = useState(false);
  const [studioSession, setStudioSession] = useState<{
    files: File[];
    targetCategoryId: string;
  } | null>(null);
  const [packBusy, setPackBusy] = useState(false);
  const [refreshingPack, setRefreshingPack] = useState(false);
  const [replacingSheetImage, setReplacingSheetImage] = useState(false);
  const replaceSheetTargetRef = useRef<ColoringSheet | null>(null);

  const importFilesRef = useRef<HTMLInputElement>(null);
  const appendCatFilesRef = useRef<HTMLInputElement>(null);
  const editTemplateFileRef = useRef<HTMLInputElement>(null);

  const [todayIso, setTodayIso] = useState<string>(() => getLocalDateIso());
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const refreshToday = () => {
      const next = getLocalDateIso();
      setTodayIso((prev) => (prev === next ? prev : next));
    };
    const onVis = () => {
      if (document.visibilityState === 'visible') refreshToday();
    };
    document.addEventListener('visibilitychange', onVis);
    const interval = window.setInterval(refreshToday, 60_000);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.clearInterval(interval);
    };
  }, []);

  const availableBuiltInSheets = useMemo(
    () => getAvailableColoringSheets(todayIso),
    [todayIso],
  );
  const availableCategoryOrderedSheets = useMemo(
    () => getAvailableCategoryOrderedSheets(todayIso),
    [todayIso],
  );
  const releasedDailySheets = useMemo(
    () => getReleasedDailySheets(availableCategoryOrderedSheets, todayIso),
    [availableCategoryOrderedSheets, todayIso],
  );
  const todayDailySheet = useMemo(
    () => getDailySheetForDate(releasedDailySheets, todayIso),
    [releasedDailySheets, todayIso],
  );

  const customSheets = useMemo(
    () =>
      customCategories.flatMap((cat) =>
        cat.sheets.map((s) => customSheetToColoringSheet(cat, s)),
      ),
    [customCategories],
  );

  const allSheets = useMemo(
    () => [...availableBuiltInSheets, ...customSheets],
    [availableBuiltInSheets, customSheets],
  );

  const categoryOrderedSheets = useMemo(
    () => [...availableCategoryOrderedSheets, ...customSheets],
    [availableCategoryOrderedSheets, customSheets],
  );

  const activeCustomCategory = useMemo(() => {
    const found = customCategories.find((c) => c.id === category);
    if (found) return found;
    if (category === CUSTOM_TEMPLATES_CATEGORY_ID) {
      return {
        id: CUSTOM_TEMPLATES_CATEGORY_ID,
        label: CUSTOM_TEMPLATES_CATEGORY_LABEL,
        createdAtMs: 0,
        updatedAtMs: 0,
        sheets: [],
      };
    }
    return null;
  }, [customCategories, category]);

  const categoryCounts = useMemo(() => {
    const counts = new Map<string, number>();
    counts.set('all', allSheets.length);
    counts.set(DAILY_CATEGORY_ID, releasedDailySheets.length);
    for (const s of categoryOrderedSheets) {
      counts.set(s.category, (counts.get(s.category) ?? 0) + 1);
    }
    return counts;
  }, [allSheets.length, releasedDailySheets.length, categoryOrderedSheets]);

  const categoryLabelMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of SHEET_CATEGORIES) map.set(c.id, tCategory(c.id, c.label));
    map.set(DAILY_CATEGORY_ID, tCategory(DAILY_CATEGORY_ID, 'Daily'));
    map.set(
      CUSTOM_TEMPLATES_CATEGORY_ID,
      tCategory(CUSTOM_TEMPLATES_CATEGORY_ID, CUSTOM_TEMPLATES_CATEGORY_LABEL),
    );
    for (const c of customCategories) map.set(c.id, tCategory(c.id, c.label));
    return map;
  }, [customCategories, tCategory]);

  const customSheetLookup = useMemo(() => {
    const map = new Map<string, ColoringSheet>();
    for (const cat of customCategories) {
      for (const s of cat.sheets) {
        map.set(s.id, customSheetToColoringSheet(cat, s));
      }
    }
    return map;
  }, [customCategories]);

  const templateProgress = useMemo(
    () => buildTemplateProgressIndex(savedArtworks, allSheets),
    [savedArtworks, allSheets],
  );

  const templateProgressRef = useRef(templateProgress);
  templateProgressRef.current = templateProgress;

  const handleCardSelectSheet = useCallback(
    (sheet: ColoringSheet, origin?: SheetOpenOrigin) => {
      const match = templateProgressRef.current.bySheetId.get(sheet.id);
      if (match && match.count > 0) {
        clearInfoTimers();
        setSheetInfoMenu(null);
        setSheetExportMenu(null);
        setTemplateChoice({ sheet, match });
        return;
      }
      handleSelectSheetWithRecency(sheet, origin);
    },
    [clearInfoTimers, handleSelectSheetWithRecency],
  );

  const activeCategoryStats = useMemo(() => {
    return (
      templateProgress.categoryStats.get(category) ?? {
        total: categoryCounts.get(category) ?? 0,
        completed: 0,
        inProgress: 0,
        uncolored: categoryCounts.get(category) ?? 0,
      }
    );
  }, [templateProgress.categoryStats, category, categoryCounts]);

  const effectiveSheetRecency = useMemo(() => {
    const merged: SheetRecencyMap = { ...recentSheetUsage };
    for (const item of savedArtworks) {
      const sheetId = item.artwork.sheetId;
      if (!sheetId) continue;
      const openedMs = getArtworkOpenedAtMs(item.artwork);
      if (Number.isFinite(openedMs) && openedMs > (merged[sheetId] ?? 0)) {
        merged[sheetId] = openedMs;
      }
    }
    return merged;
  }, [recentSheetUsage, savedArtworks]);

  const effectiveCategoryRecency = useMemo(() => {
    const merged: CategoryRecencyMap = { ...initialCategoryUsage };
    for (const item of savedArtworks) {
      const sheet = getSheetById(item.artwork.sheetId) ?? customSheetLookup.get(item.artwork.sheetId);
      const catId = sheet?.category;
      if (!catId || catId === 'all' || catId === CUSTOM_TEMPLATES_CATEGORY_ID) continue;
      const updatedMs = Number(item.artwork.updatedAtMs);
      if (Number.isFinite(updatedMs) && updatedMs > (merged[catId] ?? 0)) {
        merged[catId] = updatedMs;
      }
    }
    return merged;
  }, [initialCategoryUsage, savedArtworks, customSheetLookup]);

  const orderedSidebarCategories = useMemo(() => {
    const items: Array<{ id: string; label: string; count: number; isRemoteCustom?: boolean }> = [
      ...SHEET_CATEGORIES.slice(1).map((cat) => ({
        id: cat.id,
        label: tCategory(cat.id, cat.label),
        count: categoryCounts.get(cat.id) ?? 0,
      })),
      ...customCategories
        .filter((cat) => cat.id !== CUSTOM_TEMPLATES_CATEGORY_ID)
        .map((cat) => ({
          id: cat.id,
          label: cat.label,
          count: cat.sheets.length,
          isRemoteCustom: Boolean(cat.sourceUrl),
        })),
    ];
    return sortCategoriesByRecency(items, effectiveCategoryRecency);
  }, [customCategories, categoryCounts, effectiveCategoryRecency, tCategory]);

  useEffect(() => {
    return () => {
      if (latestScrollTopRef.current !== initialSyncedScrollRef.current) {
        onChangeViewState({ scrollTop: latestScrollTopRef.current });
      }
    };
  }, [onChangeViewState]);

  const localizedBlankKeywords = useMemo(
    () =>
      t('gallery.blankSearchKeywords')
        .split(',')
        .map((kw) => kw.trim().toLowerCase())
        .filter(Boolean),
    [t],
  );
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const showBlankCard = useMemo(() => {
    if (category !== 'all' || sheetProgressFilter !== 'all') return false;
    if (!normalizedQuery) return true;
    const localizedTitle = t('gallery.blankPage').toLowerCase();
    return (
      'blank page'.includes(normalizedQuery) ||
      localizedTitle.includes(normalizedQuery) ||
      BLANK_SEARCH_KEYWORDS.some((kw) => kw.includes(normalizedQuery) || normalizedQuery.includes(kw)) ||
      localizedBlankKeywords.some((kw) => kw.includes(normalizedQuery) || normalizedQuery.includes(kw))
    );
  }, [category, sheetProgressFilter, normalizedQuery, localizedBlankKeywords, t]);

  const filteredSheets = useMemo(() => {
    const byCategory =
      category === 'all'
        ? allSheets
        : category === DAILY_CATEGORY_ID
          ? releasedDailySheets
          : categoryOrderedSheets.filter((s) => s.category === category);
    const byProgress =
      sheetProgressFilter === 'all'
        ? byCategory
        : byCategory.filter((s) => {
            const match = templateProgress.bySheetId.get(s.id);
            if (sheetProgressFilter === 'uncolored') return !match;
            if (sheetProgressFilter === 'completed') return match?.status === 'completed';
            return match?.status === 'in_progress';
          });
    const matched = !normalizedQuery
      ? byProgress
      : byProgress.filter((s) => {
          const catLabel = (categoryLabelMap.get(s.category) ?? s.category).toLowerCase();
          return (
            s.id.toLowerCase().includes(normalizedQuery) ||
            s.title.toLowerCase().includes(normalizedQuery) ||
            s.category.toLowerCase().includes(normalizedQuery) ||
            catLabel.includes(normalizedQuery) ||
            s.author.toLowerCase().includes(normalizedQuery)
          );
        });
    if (category === DAILY_CATEGORY_ID) {
      return matched;
    }
    return sortColoringSheets(matched, sheetSort, {
      recentUsage: effectiveSheetRecency,
      shuffleSeed: mixedSeed,
    });
  }, [
    allSheets,
    releasedDailySheets,
    categoryOrderedSheets,
    category,
    sheetProgressFilter,
    templateProgress.bySheetId,
    categoryLabelMap,
    normalizedQuery,
    sheetSort,
    effectiveSheetRecency,
    mixedSeed,
  ]);

  const [dismissedDailyBannerDate, setDismissedDailyBannerDate] = useState<string | null>(() =>
    readDismissedDailyBannerDate(),
  );
  const todayDailyMatch = todayDailySheet
    ? templateProgress.bySheetId.get(todayDailySheet.id)
    : undefined;
  const todayDailyCompleted = todayDailyMatch?.status === 'completed';

  const showDailySpotlight = Boolean(
    shouldShowDailyBanner({
      enabled: DAILY_CHALLENGE_UI_ENABLED,
      hasTodaySheet: Boolean(todayDailySheet),
      todayCompleted: todayDailyCompleted,
      dismissedDate: dismissedDailyBannerDate,
      todayIso,
    }) &&
      !normalizedQuery &&
      sheetProgressFilter === 'all' &&
      (category === 'all' || category === DAILY_CATEGORY_ID),
  );
  const [dailySpotlightEl, setDailySpotlightEl] = useState<HTMLDivElement | null>(null);
  const [dailySpotlightHeight, setDailySpotlightHeight] = useState(0);
  useEffect(() => {
    if (!showDailySpotlight || !dailySpotlightEl) {
      setDailySpotlightHeight(0);
      return;
    }
    const updateHeight = () => {
      const h = Math.round(dailySpotlightEl.getBoundingClientRect().height) + 14;
      setDailySpotlightHeight((prev) => (prev === h ? prev : h));
    };
    updateHeight();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(updateHeight);
    ro.observe(dailySpotlightEl);
    return () => ro.disconnect();
  }, [showDailySpotlight, dailySpotlightEl]);

  const isViewingImportTarget =
    !activeImportProgress?.targetCategoryId ||
    category === 'all' ||
    category === activeImportProgress.targetCategoryId;
  const pendingImportTitles = useMemo(
    () =>
      activeImportProgress && !replacingSheetImage && isViewingImportTarget
        ? activeImportProgress.pendingTitles ?? [
            activeImportProgress.currentTitle || 'Importing Page',
          ]
        : [],
    [activeImportProgress, replacingSheetImage, isViewingImportTarget],
  );
  const totalVirtualSheetItems =
    (showBlankCard ? 1 : 0) + pendingImportTitles.length + filteredSheets.length;
  const virtualGrid = useMemo(
    () =>
      computeVirtualGridWindow({
        totalItems: totalVirtualSheetItems,
        containerWidth: sheetsLayout.width,
        viewportHeight: sheetsLayout.height,
        scrollTop: Math.max(0, virtualScrollTop - dailySpotlightHeight),
        isCompact: sheetsLayout.isCompact,
      }),
    [
      totalVirtualSheetItems,
      sheetsLayout.width,
      sheetsLayout.height,
      sheetsLayout.isCompact,
      virtualScrollTop,
      dailySpotlightHeight,
    ],
  );
  virtualGridMetaRef.current = {
    totalItems: totalVirtualSheetItems,
    width: sheetsLayout.width,
    height: sheetsLayout.height,
    isCompact: sheetsLayout.isCompact,
    startRow: virtualGrid.startRow,
    endRow: virtualGrid.endRow,
  };

  // Touch Press-and-Hold + Glide to Peek colored previews on iPad/iPhone
  const [touchPeekId, setTouchPeekId] = useState<string | null>(null);
  const touchPeekRef = useRef<{
    timer: number | null;
    startX: number;
    startY: number;
    active: boolean;
    suppressClickUntil: number;
  }>({
    timer: null,
    startX: 0,
    startY: 0,
    active: false,
    suppressClickUntil: 0,
  });

  const cancelTouchPeek = useCallback((markSuppressClick: boolean = false) => {
    const st = touchPeekRef.current;
    if (st.timer !== null && typeof window !== 'undefined') {
      window.clearTimeout(st.timer);
      st.timer = null;
    }
    const wasActive = st.active;
    st.active = false;
    if (markSuppressClick && wasActive) {
      st.suppressClickUntil = performance.now() + 450;
    }
    if (wasActive) {
      setTouchPeekId(null);
    }
  }, []);

  useEffect(() => {
    cancelTouchPeek(false);
    setTouchPeekId(null);
  }, [tab, category, normalizedQuery, sheetProgressFilter, sheetSort, cancelTouchPeek]);

  useEffect(() => {
    const el = sheetsBodyEl;
    if (!el || tab !== 'sheets') return;

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) {
        cancelTouchPeek(false);
        return;
      }
      const target = e.target as Element | null;
      if (
        !target ||
        target.closest('.sheet-card-corner-actions') ||
        target.closest('.daily-spotlight-dismiss')
      ) {
        return;
      }
      const peekEl = target.closest<HTMLElement>('[data-sheet-peek-id]');
      const peekId = peekEl?.getAttribute('data-sheet-peek-id');
      if (!peekId) return;

      const touch = e.touches[0];
      const st = touchPeekRef.current;
      if (st.timer !== null) {
        window.clearTimeout(st.timer);
        st.timer = null;
      }
      st.startX = touch.clientX;
      st.startY = touch.clientY;
      st.active = false;
      st.timer = window.setTimeout(() => {
        st.timer = null;
        st.active = true;
        setTouchPeekId(peekId);
      }, TOUCH_PEEK_HOLD_MS);
    };

    const onTouchMove = (e: TouchEvent) => {
      const st = touchPeekRef.current;
      if (e.touches.length !== 1) {
        cancelTouchPeek(st.active);
        return;
      }
      const touch = e.touches[0];
      if (!st.active) {
        if (
          st.timer !== null &&
          isTouchPeekMoveCancelled(touch.clientX - st.startX, touch.clientY - st.startY)
        ) {
          window.clearTimeout(st.timer);
          st.timer = null;
        }
        return;
      }

      // Lock scroll while gliding across templates in active Color Peek mode
      e.preventDefault();
      const under = document.elementFromPoint(touch.clientX, touch.clientY);
      const hitEl = under?.closest<HTMLElement>('[data-sheet-peek-id]');
      const hitId = hitEl?.getAttribute('data-sheet-peek-id') ?? null;
      if (hitId) {
        setTouchPeekId((prev) => (prev === hitId ? prev : hitId));
      } else if (!under?.closest('.sheets-grid')) {
        setTouchPeekId(null);
      }
    };

    const onTouchEndOrCancel = () => {
      cancelTouchPeek(true);
    };

    const onContextMenu = (e: MouseEvent) => {
      const st = touchPeekRef.current;
      if (st.active || st.timer !== null || performance.now() < st.suppressClickUntil) {
        e.preventDefault();
      }
    };

    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEndOrCancel, { passive: true });
    el.addEventListener('touchcancel', onTouchEndOrCancel, { passive: true });
    el.addEventListener('contextmenu', onContextMenu);
    return () => {
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEndOrCancel);
      el.removeEventListener('touchcancel', onTouchEndOrCancel);
      el.removeEventListener('contextmenu', onContextMenu);
      cancelTouchPeek(false);
    };
  }, [sheetsBodyEl, tab, cancelTouchPeek]);

  // Focus the active scroll body when opening or switching tabs (never steal focus from text inputs)
  useEffect(() => {
    if (creatorOpen || studioSession) return;
    const activeScroller = tab === 'sheets' ? sheetsBodyEl : savedBodyEl;
    if (!activeScroller) return;
    const focused = document.activeElement;
    if (
      focused instanceof HTMLInputElement ||
      focused instanceof HTMLTextAreaElement ||
      focused instanceof HTMLSelectElement ||
      (focused instanceof HTMLElement && focused.isContentEditable)
    ) {
      return;
    }
    activeScroller.focus({ preventScroll: true });
  }, [tab, sheetsBodyEl, savedBodyEl, creatorOpen, studioSession, pendingConfirm]);

  // Support PageDown/PageUp/Space/Arrow/Home/End scrolling inside the active gallery body
  useEffect(() => {
    if (creatorOpen || studioSession || pendingConfirm) return;

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        target instanceof HTMLButtonElement ||
        target instanceof HTMLAnchorElement ||
        (target instanceof HTMLElement && target.isContentEditable)
      ) {
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const scroller = tab === 'sheets' ? sheetsBodyEl : savedBodyEl;
      if (!scroller) return;

      const pageStep = Math.max(180, Math.round(scroller.clientHeight * 0.85));
      if (e.key === 'PageDown' || (e.code === 'Space' && !e.shiftKey)) {
        e.preventDefault();
        scroller.scrollBy({ top: pageStep, behavior: 'smooth' });
      } else if (e.key === 'PageUp' || (e.code === 'Space' && e.shiftKey)) {
        e.preventDefault();
        scroller.scrollBy({ top: -pageStep, behavior: 'smooth' });
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        scroller.scrollBy({ top: 80 });
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        scroller.scrollBy({ top: -80 });
      } else if (e.key === 'Home') {
        e.preventDefault();
        scroller.scrollTo({ top: 0, behavior: 'smooth' });
      } else if (e.key === 'End') {
        e.preventDefault();
        scroller.scrollTo({ top: scroller.scrollHeight, behavior: 'smooth' });
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [tab, sheetsBodyEl, savedBodyEl, creatorOpen, studioSession, pendingConfirm]);

  const runBatchTemplateImport = useCallback(
    async (
      items: readonly StudioBatchImportItem[],
      targetCategoryId: string,
      openImmediately: boolean = false,
    ) => {
      if (items.length === 0) return;
      const targetCustom = resolveEditableTemplateTargetCategory(
        customCategoriesRef.current,
        targetCategoryId,
      );
      const pendingTitles = items.map((item) => item.title || 'Custom Page');
      const controller = new AbortController();
      importAbortRef.current = controller;
      setImportError(null);
      onDismissExternalImportError?.();
      setUploading(true);
      setPackBusy(true);
      if (category !== targetCustom.id) {
        setCategory(targetCustom.id);
      }
      setImportProgress({
        completed: 0,
        total: items.length,
        currentTitle: pendingTitles[0],
        stage: 'analyzing',
        pendingTitles,
        targetCategoryId: targetCustom.id,
      });
      await new Promise<void>((resolve) => window.setTimeout(resolve, 24));
      const batchSheets: CustomCategorySheet[] = [];
      const failedFiles: SkippedImportFile[] = [];
      try {
        const addedSheets = await buildTemplateSheetsFromStudioItems(
          targetCustom.id,
          items,
          (progress) => setImportProgress(progress),
          controller.signal,
          {
            onSheetReady: async (sheet) => {
              batchSheets.push(sheet);
              const updated = mergeStreamedBatchIntoCustomCategory(
                customCategoriesRef.current,
                targetCustom,
                batchSheets,
              );
              await onSaveCustomCategory(updated, null);
            },
            onFileError: (file, err) => {
              const detail =
                err instanceof Error && err.message
                  ? err.message
                  : t('importStudio.unsupportedFile');
              failedFiles.push({ name: file.name || 'file', detail });
              reportAppError('Template Import', err);
            },
          },
        );
        if (controller.signal.aborted) return;
        if (addedSheets.length === 0) {
          setImportError(t('gallery.errorCreatePage'));
          return;
        }
        const updated = mergeStreamedBatchIntoCustomCategory(
          customCategoriesRef.current,
          targetCustom,
          addedSheets,
        );
        await onSaveCustomCategory(updated, formatAddedTemplatesToast(addedSheets, updated.label));
        const skippedMsg = formatSkippedImportFilesMessage(failedFiles);
        if (skippedMsg) setImportError(skippedMsg);
        if (openImmediately && addedSheets.length === 1) {
          handleSelectSheetWithRecency(customSheetToColoringSheet(updated, addedSheets[0]));
        }
      } catch (err) {
        if (isImportAbortError(err)) return;
        const detail =
          err instanceof Error && err.message ? err.message : t('toasts.couldNotReadFile');
        setImportError(t('gallery.errorImportFile', { detail }));
        reportAppError('Template Import', err);
      } finally {
        if (importAbortRef.current === controller) {
          importAbortRef.current = null;
          setImportProgress(null);
        }
        setUploading(false);
        setPackBusy(false);
      }
    },
    [
      category,
      handleSelectSheetWithRecency,
      onDismissExternalImportError,
      onSaveCustomCategory,
      setCategory,
    ],
  );

  const handleStudioConfirm = useCallback(
    async (result: ImportStudioResult) => {
      setStudioSession(null);
      const targetCustom = resolveEditableTemplateTargetCategory(
        customCategoriesRef.current,
        result.categoryId,
      );

      if (result.batchItems && result.batchItems.length > 0) {
        await runBatchTemplateImport(result.batchItems, targetCustom.id, result.openImmediately);
        return;
      }

      if (result.vectorizedSingle) {
        const sheetId = `${targetCustom.id}:studio-${Date.now().toString(36)}`;
        const baseSheet = await convertSvgTextToSheetLayer(result.vectorizedSingle.svg, sheetId);
        const sheet: CustomCategorySheet = {
          id: sheetId,
          title: result.title,
          difficulty: 'medium',
          svgUrl: '',
          baseSheetB64: encodeSheetLayerToBase64(baseSheet),
          suggestedColors:
            result.vectorizedSingle.suggestedColors.length >= 2
              ? result.vectorizedSingle.suggestedColors
              : undefined,
        };
        const updated = mergeStreamedBatchIntoCustomCategory(
          customCategoriesRef.current,
          targetCustom,
          [sheet],
        );
        if (category !== updated.id) {
          setCategory(updated.id);
        }
        await onSaveCustomCategory(updated, formatAddedTemplatesToast([sheet], updated.label));
        if (result.openImmediately) {
          handleSelectSheetWithRecency(customSheetToColoringSheet(updated, sheet));
        }
      }
    },
    [category, handleSelectSheetWithRecency, onSaveCustomCategory, runBatchTemplateImport, setCategory],
  );

  const handleUnifiedHeaderImport = (e: React.ChangeEvent<HTMLInputElement>) => {
    const inputEl = e.currentTarget;
    const picked = Array.from(inputEl.files ?? []);
    inputEl.value = '';
    if (picked.length === 0) return;
    if (onImportFiles) {
      onImportFiles(picked);
      return;
    }
    const targetCustom = resolveEditableTemplateTargetCategory(customCategories, category);
    setImportError(null);
    onDismissExternalImportError?.();
    if (tab === 'saved' && picked.length === 1 && onImportArchive) {
      onImportArchive(picked[0]);
      return;
    }
    setStudioSession({ files: picked, targetCategoryId: targetCustom.id });
  };

  const handleAppendLocalFiles = (e: React.ChangeEvent<HTMLInputElement>) => {
    const inputEl = e.currentTarget;
    const picked = Array.from(inputEl.files ?? []);
    inputEl.value = '';
    if (picked.length === 0 || !activeCustomCategory) return;
    setImportError(null);
    onDismissExternalImportError?.();
    setStudioSession({ files: picked, targetCategoryId: activeCustomCategory.id });
  };

  const handleRefreshRemoteCategory = async () => {
    if (!activeCustomCategory?.sourceUrl) return;
    setRefreshingPack(true);
    try {
      const refreshed = await fetchRemoteCategoryPack(
        activeCustomCategory.sourceUrl,
        activeCustomCategory.label,
        activeCustomCategory.id,
      );
      await onSaveCustomCategory({
        ...refreshed,
        createdAtMs: activeCustomCategory.createdAtMs,
      });
    } catch (err) {
      setImportError(err instanceof Error ? err.message : t('gallery.errorRefreshPack'));
    } finally {
      setRefreshingPack(false);
    }
  };

  const executeDeleteCustomSheet = useCallback(
    async (categoryId: string, sheetId: string, sheetTitle: string) => {
      const { updatedCategory } = removeSheetFromCustomCategory(
        customCategoriesRef.current,
        categoryId,
        sheetId,
      );
      if (updatedCategory) {
        await onSaveCustomCategory(updatedCategory, `Removed "${sheetTitle}"`);
      }
    },
    [onSaveCustomCategory],
  );

  const handleDeleteCustomSheet = useCallback(
    (categoryId: string, sheetId: string, sheetTitle: string) => {
      if (readSkipRemoveCustomPageConfirm()) {
        void executeDeleteCustomSheet(categoryId, sheetId, sheetTitle);
        return;
      }
      setPendingConfirm({
        title: t('confirm.removeCustomPageTitle'),
        message: t('confirm.removeCustomPageMessage', { title: sheetTitle }),
        confirmLabel: t('confirm.remove'),
        dontAskAgainLabel: t('confirm.dontAskAgain'),
        onConfirm: ({ dontAskAgain }) => {
          if (dontAskAgain) {
            writeSkipRemoveCustomPageConfirm(true);
          }
          setPendingConfirm(null);
          void executeDeleteCustomSheet(categoryId, sheetId, sheetTitle);
        },
      });
    },
    [executeDeleteCustomSheet, t],
  );

  const handleCardDeleteCustomSheet = useCallback(
    (sheet: ColoringSheet) => {
      clearInfoTimers();
      setSheetInfoMenu((prev) => (prev?.sheet.id === sheet.id ? null : prev));
      void handleDeleteCustomSheet(sheet.category, sheet.id, sheet.title);
    },
    [clearInfoTimers, handleDeleteCustomSheet],
  );

  const handleSavedCardDelete = useCallback(
    (artworkId: string) => {
      clearInfoTimers();
      setSavedInfoMenu((prev) => (prev?.item.artwork.id === artworkId ? null : prev));
      onDeleteSaved(artworkId);
    },
    [clearInfoTimers, onDeleteSaved],
  );

  const handleRenameCustomSheet = useCallback(
    async (sheet: ColoringSheet, nextTitle: string) => {
      const trimmedTitle = nextTitle.trim();
      if (!trimmedTitle || trimmedTitle === sheet.title) return;
      const { updatedCategory } = updateSheetInCustomCategory(
        customCategoriesRef.current,
        sheet.category,
        sheet.id,
        { title: trimmedTitle },
      );
      if (updatedCategory) {
        await onSaveCustomCategory(updatedCategory, `Renamed to "${trimmedTitle}"`);
        setSheetInfoMenu((prev) =>
          prev && prev.sheet.id === sheet.id
            ? { ...prev, sheet: { ...prev.sheet, title: trimmedTitle } }
            : prev,
        );
      }
    },
    [onSaveCustomCategory],
  );

  const handleStartReplaceCustomSheetImage = useCallback((sheet: ColoringSheet) => {
    replaceSheetTargetRef.current = sheet;
    editTemplateFileRef.current?.click();
  }, []);

  const handleReplaceTemplateFile = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const inputEl = e.currentTarget;
      const file = inputEl.files?.[0];
      const target = replaceSheetTargetRef.current;
      replaceSheetTargetRef.current = null;
      if (!file || !target) {
        inputEl.value = '';
        return;
      }
      const controller = new AbortController();
      importAbortRef.current = controller;
      setImportError(null);
      setReplacingSheetImage(true);
      setImportProgress({
        completed: 0,
        total: 1,
        currentTitle: target.title,
        stage: 'analyzing',
        pendingTitles: [target.title],
        targetCategoryId: target.category,
      });
      await new Promise<void>((resolve) => window.setTimeout(resolve, 24));
      try {
        const { svg, suggestedColors } = await convertUploadedFileToLineArt(file, {
          onStage: (stage) =>
            setImportProgress({
              completed: 0,
              total: 1,
              currentTitle: target.title,
              stage,
              pendingTitles: [target.title],
              targetCategoryId: target.category,
            }),
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        const baseSheet = await convertSvgTextToSheetLayer(svg, target.id);
        const baseSheetB64 = encodeSheetLayerToBase64(baseSheet);
        const previewUrl = `${PB_BASE64_SRC_PREFIX}${baseSheetB64}`;
        const { updatedCategory } = updateSheetInCustomCategory(
          customCategoriesRef.current,
          target.category,
          target.id,
          {
            svgUrl: '',
            baseSheetB64,
            suggestedColors: suggestedColors.length > 0 ? suggestedColors : undefined,
          },
        );
        if (updatedCategory) {
          await onSaveCustomCategory(updatedCategory, `Updated "${target.title}"`);
          setSheetInfoMenu((prev) =>
            prev && prev.sheet.id === target.id
              ? {
                  ...prev,
                  sheet: {
                    ...prev.sheet,
                    svgUrl: previewUrl,
                    baseSheet,
                    inlineSvg: undefined,
                    suggestedColors:
                      suggestedColors.length > 0 ? suggestedColors : prev.sheet.suggestedColors,
                  },
                }
              : prev,
          );
        }
      } catch (err) {
        if (isImportAbortError(err)) return;
        const detail =
          err instanceof Error && err.message ? err.message : t('toasts.couldNotReadFile');
        setImportError(t('gallery.errorReplaceImage', { detail }));
        reportAppError('Template Replace', err);
      } finally {
        if (importAbortRef.current === controller) {
          importAbortRef.current = null;
          setImportProgress(null);
        }
        inputEl.value = '';
        setReplacingSheetImage(false);
      }
    },
    [onSaveCustomCategory],
  );

  const deletableCustomCategoryIds = useMemo(() => {
    const ids = new Set<string>();
    for (const cat of customCategories) {
      if (!cat.sourceUrl) {
        ids.add(cat.id);
      }
    }
    return ids;
  }, [customCategories]);

  const resolvedSavedCount = savedArtworksLoaded
    ? savedArtworks.length
    : savedArtworks.length > 0
      ? savedArtworks.length
      : savedCountHint;

  const recentBookPreviewThumbs = useMemo(() => {
    const withThumbs = savedArtworks.filter((item) => Boolean(item.thumbnailDataUrl));
    if (withThumbs.length === 0) return [];
    const sorted = sortSavedArtworks(withThumbs, 'opened');
    return sorted.slice(0, 3).map((item) => ({
      id: item.artwork.id,
      src: item.thumbnailDataUrl!,
      title: item.artwork.sheetTitle,
    }));
  }, [savedArtworks]);

  const completedSavedCount = useMemo(() => {
    let count = 0;
    for (const item of savedArtworks) {
      if (resolveArtworkCompletionState(item.artwork) === 'completed') {
        count += 1;
      }
    }
    return count;
  }, [savedArtworks]);

  const [collageContainerEl, setCollageContainerEl] = useState<HTMLDivElement | null>(null);
  const [collageWidth, setCollageWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? Math.min(1120, Math.max(300, window.innerWidth - 36)) : 960,
  );
  const [collageAspectRatios, setCollageAspectRatios] = useState<Record<string, number>>({});

  useEffect(() => {
    if (!collageContainerEl) return;
    const updateWidth = () => {
      const w = Math.round(collageContainerEl.clientWidth);
      if (w > 0) setCollageWidth((prev) => (Math.abs(prev - w) >= 4 ? w : prev));
    };
    updateWidth();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(updateWidth);
    ro.observe(collageContainerEl);
    return () => ro.disconnect();
  }, [collageContainerEl]);

  const handleCollageAspectRatio = useCallback((id: string, ratio: number) => {
    setCollageAspectRatios((prev) => {
      const existing = prev[id];
      if (existing !== undefined && Math.abs(existing - ratio) < 0.05) return prev;
      return { ...prev, [id]: ratio };
    });
  }, []);

  const sortedSavedArtworks = useMemo(() => {
    const sorted = sortSavedArtworks(savedArtworks, savedSort, savedMixedSeed);
    if (!normalizedQuery) return sorted;
    return sorted.filter(
      (item) =>
        item.artwork.sheetTitle.toLowerCase().includes(normalizedQuery) ||
        item.artwork.sheetId.toLowerCase().includes(normalizedQuery),
    );
  }, [savedArtworks, savedSort, savedMixedSeed, activeArtworkId, normalizedQuery]);

  const savedCollageLayout = useMemo(() => {
    if (sortedSavedArtworks.length === 0) return { items: [], totalHeight: 0 };
    const opCounts = sortedSavedArtworks.map((item) => {
      const { strokes, fills } = countArtworkOps(item.artwork);
      return strokes + fills;
    });
    let minLogOps = Infinity;
    let maxLogOps = -Infinity;
    for (const c of opCounts) {
      const lg = Math.log1p(c);
      if (lg < minLogOps) minLogOps = lg;
      if (lg > maxLogOps) maxLogOps = lg;
    }
    const range = { minLogOps, maxLogOps };
    const entries = sortedSavedArtworks.map((item, idx) => {
      const id = item.artwork.id;
      const knownRatio =
        collageAspectRatios[id] ??
        (item.imageWidth && item.imageHeight ? item.imageWidth / item.imageHeight : undefined);
      return {
        id,
        pose: computeCollagePagePose(id, idx, opCounts[idx], range),
        aspectRatio: knownRatio,
      };
    });
    return computeFridgeCollageLayout(entries, collageWidth);
  }, [sortedSavedArtworks, collageWidth, collageAspectRatios]);

  const skeletonCollageLayout = useMemo(() => {
    const entries = SKELETON_COLLAGE_OPS.map((ops, idx) => ({
      id: `skeleton-${idx}`,
      pose: computeCollagePagePose(`skeleton-${idx}`, idx, ops, {
        minLogOps: Math.log1p(4),
        maxLogOps: Math.log1p(92),
      }),
      aspectRatio: idx % 3 === 0 ? 0.85 : idx % 3 === 1 ? 1.12 : 0.95,
    }));
    return computeFridgeCollageLayout(entries, collageWidth);
  }, [collageWidth]);

  return (
    <div className="gallery-view" role="region" aria-label={t('gallery.libraryAria')}>
      <header className="gallery-header">
        <div className="gallery-header-inner">
          <div className="gallery-tabs">
            <button
              type="button"
              className="gallery-tab active"
              title={t('gallery.backToDrawing')}
              onClick={onClose}
            >
              <BookOpen size={15} />
              <span>{t('nav.pages')}</span>
            </button>
          </div>

          <div className="gallery-search-wrap">
            <Search size={15} className="gallery-search-icon" aria-hidden="true" />
            <input
              type="search"
              className="gallery-search-input"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t('gallery.searchPlaceholder')}
              aria-label={t('gallery.searchAria')}
            />
            {searchQuery && (
              <button
                type="button"
                className="gallery-search-clear"
                onClick={() => setSearchQuery('')}
                aria-label={t('gallery.clearSearch')}
              >
                <X size={13} />
              </button>
            )}
          </div>

          <div className="gallery-header-right">
            <button
              type="button"
              className="icon-btn gallery-blank-btn"
              onClick={onStartBlankPage}
              title={t('gallery.blankPage')}
              aria-label={t('gallery.blankPage')}
            >
              <FilePlus2 size={15} />
              <span>{t('gallery.blankPage')}</span>
            </button>
            <input
              ref={importFilesRef}
              type="file"
              multiple
              accept={ALL_APP_IMPORT_ACCEPT}
              style={{ display: 'none' }}
              onChange={handleUnifiedHeaderImport}
            />
            <button
              type="button"
              className="icon-btn gallery-import-btn"
              disabled={uploading || Boolean(activeImportProgress)}
              onClick={() => importFilesRef.current?.click()}
              title={t('gallery.importTitle')}
              aria-label={t('gallery.import')}
            >
              {uploading || activeImportProgress ? (
                <Loader2 size={15} className="gallery-btn-spin" />
              ) : (
                <Upload size={15} />
              )}
              <span>
                {uploading || activeImportProgress ? t('gallery.importing') : t('gallery.import')}
              </span>
            </button>

            <button
              type="button"
              className="gallery-done-btn"
              onClick={onClose}
              aria-label={t('gallery.backToDrawing')}
            >
              {t('common.done')}
            </button>
          </div>
        </div>
      </header>

      <div className="gallery-sheets-shell">
        <aside className="gallery-sidebar" aria-label={t('gallery.categoriesAria')}>
          <div className="category-pills" role="group" aria-label={t('gallery.categoriesAria')}>
            <button
              type="button"
              className={`category-pill category-pill-my-book sidebar-my-book-card ${tab === 'saved' ? 'active' : ''}`}
              aria-current={tab === 'saved' ? 'page' : undefined}
              onClick={() => setTab('saved')}
            >
              <span className="sidebar-my-book-spine" aria-hidden="true" />
              <span className="sidebar-my-book-body">
                <span className="sidebar-my-book-heading">
                  <span className="sidebar-my-book-badge" aria-hidden="true">
                    <FolderHeart size={14} strokeWidth={2.1} className="category-pill-icon" />
                  </span>
                  <span className="category-pill-label sidebar-my-book-title">{t('nav.myBook')}</span>
                </span>
                {typeof resolvedSavedCount === 'number' && (
                  <span className="sidebar-my-book-subtitle">
                    {tPlural('gallery.drawingCount', resolvedSavedCount)}
                  </span>
                )}
              </span>
              {recentBookPreviewThumbs.length > 0 ? (
                <span className="sidebar-my-book-stack" aria-hidden="true">
                  {recentBookPreviewThumbs
                    .slice()
                    .reverse()
                    .map((thumb, idx, arr) => {
                      const depth = arr.length - 1 - idx;
                      return (
                        <span
                          key={thumb.id}
                          className={`sidebar-my-book-thumb sidebar-my-book-thumb-d${depth}`}
                        >
                          <img src={thumb.src} alt="" loading="lazy" decoding="async" />
                        </span>
                      );
                    })}
                </span>
              ) : (
                <span className="sidebar-my-book-empty-emblem" aria-hidden="true">
                  <span className="sidebar-my-book-empty-sheet back" />
                  <span className="sidebar-my-book-empty-sheet front">
                    <Sparkles size={11} strokeWidth={2} />
                  </span>
                </span>
              )}
              {typeof resolvedSavedCount === 'number' && resolvedSavedCount > 0 && (
                <span className="category-pill-count sidebar-my-book-mobile-count">
                  {formatLocalizedNumber(resolvedSavedCount, locale)}
                </span>
              )}
            </button>

            <button
              type="button"
              className={`category-pill category-pill-my-pages ${
                tab === 'sheets' && category === CUSTOM_TEMPLATES_CATEGORY_ID ? 'active' : ''
              }`}
              onClick={() => setCategory(CUSTOM_TEMPLATES_CATEGORY_ID)}
            >
              <CategoryIcon id={CUSTOM_TEMPLATES_CATEGORY_ID} />
              <span className="category-pill-label">{t('categories.myPages')}</span>
            </button>

            <div className="gallery-sidebar-divider" aria-hidden="true" />

            {SHEET_CATEGORIES.slice(0, 1).map((cat) => (
              <button
                key={cat.id}
                type="button"
                className={`category-pill ${tab === 'sheets' && category === cat.id ? 'active' : ''}`}
                onClick={() => setCategory(cat.id)}
              >
                <CategoryIcon id={cat.id} />
                <span className="category-pill-label">{t('categories.all')}</span>
              </button>
            ))}

            {DAILY_CHALLENGE_UI_ENABLED && releasedDailySheets.length > 0 && (
              <button
                type="button"
                className={`category-pill category-pill-daily ${
                  tab === 'sheets' && category === DAILY_CATEGORY_ID ? 'active' : ''
                }`}
                onClick={() => setCategory(DAILY_CATEGORY_ID)}
              >
                <CategoryIcon id={DAILY_CATEGORY_ID} />
                <span className="category-pill-label">{t('categories.daily')}</span>
              </button>
            )}

            <div className="gallery-sidebar-divider" aria-hidden="true" />

            {orderedSidebarCategories.map((cat) => (
              <button
                key={cat.id}
                type="button"
                className={`category-pill ${tab === 'sheets' && category === cat.id ? 'active' : ''}`}
                onClick={() => setCategory(cat.id)}
              >
                <CategoryIcon id={cat.id} isRemoteCustom={cat.isRemoteCustom} />
                <span className="category-pill-label">{cat.label}</span>
              </button>
            ))}

            <div className="gallery-sidebar-divider" aria-hidden="true" />

            <button
              type="button"
              className="category-pill category-pill-add"
              onClick={() => setCreatorOpen(true)}
            >
              <Plus size={14} aria-hidden="true" />
              <span className="category-pill-label">{t('gallery.newCategory')}</span>
            </button>
          </div>
        </aside>

        {tab === 'sheets' ? (
          <div className="gallery-sheets-main">
          <div className="custom-pack-toolbar gallery-sheets-toolbar">
            <div className="gallery-inner custom-pack-toolbar-inner">
              <div className="custom-pack-toolbar-meta">
                <button
                  type="button"
                  className="gallery-toolbar-title-btn"
                  onClick={() => scrollSheetsToTop(true)}
                >
                  <strong>
                    {activeCustomCategory
                      ? tCategory(activeCustomCategory.id, activeCustomCategory.label)
                      : categoryLabelMap.get(category) ?? t('categories.all')}
                  </strong>
                </button>
                <span className="gallery-count-pill">
                  {tPlural('gallery.imageCount', filteredSheets.length)}
                </span>
                {activeCategoryStats.total > 0 &&
                  (activeCategoryStats.completed > 0 || activeCategoryStats.inProgress > 0) && (
                  <CategoryProgressBar
                    stats={activeCategoryStats}
                    activeFilter={sheetProgressFilter}
                    onSelectFilter={setSheetProgressFilter}
                  />
                )}
              </div>
              <div className="custom-pack-toolbar-actions">
                <GallerySelectMenu
                  value={sheetProgressFilter}
                  options={sheetProgressFilterOptions}
                  ariaLabel={t('gallery.filterProgressAria')}
                  onChange={setSheetProgressFilter}
                />
                {category !== DAILY_CATEGORY_ID && (
                  <>
                    <GallerySelectMenu
                      value={sheetSort}
                      options={sheetSortOptions}
                      ariaLabel={t('gallery.sortPagesAria')}
                      onChange={setSheetSort}
                    />
                    {sheetSort === 'mixed' && (
                      <button
                        type="button"
                        className="gallery-reshuffle-btn"
                        onClick={() => {
                          setMixedShuffleSpin((n) => n + 1);
                          setSheetSort('mixed');
                        }}
                        aria-label={t('gallery.reshuffleMixed')}
                        title={t('gallery.reshuffleMixed')}
                      >
                        <RefreshCw
                          key={mixedShuffleSpin}
                          size={14}
                          strokeWidth={2.2}
                          className={mixedShuffleSpin > 0 ? 'gallery-reshuffle-icon is-spinning' : 'gallery-reshuffle-icon'}
                        />
                      </button>
                    )}
                  </>
                )}
                {activeCustomCategory && (
                  <>
                    {activeCustomCategory.sourceUrl ? (
                      <button
                        type="button"
                        className="icon-btn"
                        disabled={refreshingPack}
                        onClick={handleRefreshRemoteCategory}
                      >
                        <RefreshCw size={14} />
                        <span>
                          {refreshingPack ? t('gallery.refreshingPack') : t('gallery.refreshPack')}
                        </span>
                      </button>
                    ) : activeCustomCategory.id !== CUSTOM_TEMPLATES_CATEGORY_ID ? (
                      <>
                        <input
                          ref={appendCatFilesRef}
                          type="file"
                          multiple
                          accept={TEMPLATE_IMPORT_ACCEPT}
                          style={{ display: 'none' }}
                          onChange={handleAppendLocalFiles}
                        />
                        <button
                          type="button"
                          className="icon-btn"
                          disabled={packBusy}
                          onClick={() => appendCatFilesRef.current?.click()}
                        >
                          {packBusy ? (
                            <Loader2 size={14} className="gallery-btn-spin" />
                          ) : (
                            <Plus size={14} />
                          )}
                          <span>{packBusy ? t('gallery.importing') : t('gallery.addImages')}</span>
                        </button>
                      </>
                    ) : null}
                    {activeCustomCategory.id !== CUSTOM_TEMPLATES_CATEGORY_ID && (
                      <button
                        type="button"
                        className="icon-btn custom-pack-delete-btn"
                        onClick={() => {
                          const catId = activeCustomCategory.id;
                          const catLabel = activeCustomCategory.label;
                          setPendingConfirm({
                            title: t('confirm.removeCategoryTitle'),
                            message: t('confirm.removeCategoryMessage', { label: catLabel }),
                            confirmLabel: t('confirm.remove'),
                            onConfirm: () => {
                              setPendingConfirm(null);
                              void onDeleteCustomCategory(catId).then(() => setCategory('all'));
                            },
                          });
                        }}
                      >
                        <Trash2 size={14} />
                        <span>{t('gallery.remove')}</span>
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
          </div>

          {activeImportProgress && (
            <div className="gallery-import-banner" role="status" aria-live="polite">
              <div className="gallery-import-banner-row">
                <Loader2 size={16} className="gallery-btn-spin" />
                <span className="gallery-import-banner-text">
                  {formatTemplateImportProgressLabel(activeImportProgress)}
                </span>
                <button
                  type="button"
                  className="gallery-import-cancel-btn"
                  onClick={handleCancelActiveImport}
                >
                  {t('common.cancel')}
                </button>
              </div>
              <div className="gallery-import-progress-track">
                <div
                  className={`gallery-import-progress-fill${
                    activeImportProgress.total <= 1 ? ' is-indeterminate' : ''
                  }`}
                  style={
                    activeImportProgress.total > 1
                      ? {
                          width: `${Math.max(
                            8,
                            Math.min(
                              100,
                              Math.round(
                                ((activeImportProgress.completed +
                                  (activeImportProgress.stage === 'vectorizing'
                                    ? 0.8
                                    : activeImportProgress.stage === 'tracing'
                                      ? 0.45
                                      : 0.15)) /
                                  activeImportProgress.total) *
                                  100,
                              ),
                            ),
                          )}%`,
                        }
                      : undefined
                  }
                />
              </div>
            </div>
          )}

          {activeImportError && !activeImportProgress && (
            <div className="gallery-import-banner is-error" role="alert">
              <div className="gallery-import-banner-row">
                <AlertTriangle size={16} />
                <span className="gallery-import-banner-text">{activeImportError}</span>
                <button
                  type="button"
                  className="gallery-import-dismiss-btn"
                  onClick={() => {
                    setImportError(null);
                    onDismissExternalImportError?.();
                  }}
                  aria-label={t('gallery.dismissImportError')}
                >
                  <X size={14} />
                </button>
              </div>
            </div>
          )}

          {isWeb && !betaBannerDismissed && !activeImportProgress && (
            <div className="gallery-beta-banner" role="region" aria-label={t('beta.regionAria')}>
              <div className="gallery-beta-banner-copy">
                <Smartphone size={16} aria-hidden="true" className="gallery-beta-banner-icon" />
                <span>
                  <strong>{t('gallery.betaBannerLead')}</strong> {t('gallery.betaBannerBody')}
                </span>
                {onOpenBeta && (
                  <button
                    type="button"
                    className="gallery-beta-more-btn"
                    onClick={onOpenBeta}
                  >
                    {t('gallery.betaBannerMore')}
                  </button>
                )}
              </div>
              <div className="gallery-beta-banner-actions">
                <BetaStoreBadges size="compact" highlightPlatform={visitorPlatform} />
                <button
                  type="button"
                  className="gallery-beta-dismiss-btn"
                  onClick={() => {
                    dismissWebBetaBanner();
                    setBetaBannerDismissed(true);
                  }}
                  aria-label={t('gallery.dismissBanner')}
                  title={t('gallery.dismissBanner')}
                >
                  <X size={14} />
                </button>
              </div>
            </div>
          )}

          <div
            ref={attachSheetsBody}
            className="gallery-body"
            tabIndex={-1}
            onClickCapture={(e) => {
              if (performance.now() < touchPeekRef.current.suppressClickUntil) {
                e.preventDefault();
                e.stopPropagation();
              }
            }}
            onScroll={(e) => {
              const nextTop = e.currentTarget.scrollTop;
              const ts = e.timeStamp || performance.now();
              latestScrollTopRef.current = nextTop;
              lastSheetsScrollAtRef.current = performance.now();
              fastThumbScheduler.notifyScroll(nextTop, ts);
              thumbScheduler.notifyScroll(nextTop, ts);
              scheduleVirtualWindowSync(nextTop);
              if (!touchPeekRef.current.active && touchPeekRef.current.timer !== null) {
                cancelTouchPeek(false);
              }
              if (sheetInfoMenu && !sheetInfoMenu.pinned) {
                clearInfoTimers();
                setSheetInfoMenu(null);
              }
            }}
          >
            <div ref={setSheetsInnerEl} className="gallery-inner">
              {showDailySpotlight && todayDailySheet && (() => {
                const bwThumbSrc =
                  resolvePrecomputedSheetThumbUrl(todayDailySheet.svgUrl, todayDailySheet.id) ??
                  todayDailySheet.svgUrl;
                const colorThumbSrc =
                  todayDailyMatch?.bestCompletedItem?.thumbnailDataUrl ??
                  resolvePrecomputedColoredSheetThumbUrl(
                    todayDailySheet.svgUrl,
                    todayDailySheet.id,
                  );
                const dateLabel = formatDailyDateLabel(todayIso, locale, 'short');
                const catLabel =
                  categoryLabelMap.get(todayDailySheet.category) ?? todayDailySheet.category;
                const isInProgress = todayDailyMatch?.status === 'in_progress';
                return (
                  <div ref={setDailySpotlightEl} className="daily-spotlight-wrap">
                    <div className="daily-spotlight-card">
                      <button
                        type="button"
                        data-sheet-peek-id={DAILY_SPOTLIGHT_PEEK_ID}
                        className={`daily-spotlight-main${
                          touchPeekId === DAILY_SPOTLIGHT_PEEK_ID ? ' is-touch-peeking' : ''
                        }`}
                        onPointerDown={() => {
                          prefetchLineArt(
                            resolveLineArtCacheSpec({
                              sheetId: todayDailySheet.id,
                              sheetBaseSheet: todayDailySheet.baseSheet,
                              sheetSvgUrl: todayDailySheet.svgUrl,
                              sheetInlineSvg: todayDailySheet.inlineSvg,
                              cropPreset: todayDailySheet.cropPreset,
                            }),
                          );
                        }}
                        onClick={(e) => {
                          const thumbBox = e.currentTarget.querySelector<HTMLElement>(
                            '.daily-spotlight-thumb',
                          );
                          const img = thumbBox?.querySelector<HTMLImageElement>('img');
                          const isHoverReveal =
                            typeof e.currentTarget.matches === 'function' &&
                            e.currentTarget.matches(':hover');
                          const rect = thumbBox?.getBoundingClientRect();
                          const origin: SheetOpenOrigin | undefined =
                            rect && rect.width > 0 && rect.height > 0
                              ? {
                                  rect: {
                                    left: rect.left,
                                    top: rect.top,
                                    width: rect.width,
                                    height: rect.height,
                                  },
                                  imageUrl: bwThumbSrc,
                                  startImageUrl:
                                    isHoverReveal && colorThumbSrc ? colorThumbSrc : null,
                                  aspectRatio:
                                    img && img.naturalWidth > 0 && img.naturalHeight > 0
                                      ? img.naturalWidth / img.naturalHeight
                                      : 1,
                                  borderRadius: 10,
                                }
                              : undefined;
                          handleCardSelectSheet(todayDailySheet, origin);
                        }}
                      >
                        <div className="daily-spotlight-thumb">
                          <img
                            src={bwThumbSrc}
                            alt={todayDailySheet.title}
                            loading="eager"
                            className="daily-spotlight-thumb-bw"
                          />
                          {colorThumbSrc && (
                            <img
                              src={colorThumbSrc}
                              alt=""
                              aria-hidden="true"
                              loading="lazy"
                              className="daily-spotlight-thumb-color"
                            />
                          )}
                        </div>
                        <div className="daily-spotlight-body">
                          <span className="daily-spotlight-title">{todayDailySheet.title}</span>
                          <span className="daily-spotlight-meta">
                            <CalendarDays size={13} aria-hidden="true" />
                            <span>{t('gallery.dailyPageLabel')}</span>
                            <span aria-hidden="true">&middot;</span>
                            <span className="daily-spotlight-date">{dateLabel}</span>
                            <span aria-hidden="true">&middot;</span>
                            <span>{catLabel}</span>
                          </span>
                        </div>
                        <span
                          className={`daily-spotlight-cta${isInProgress ? ' is-in-progress' : ''}`}
                        >
                          {isInProgress ? (
                            <span>{t('gallery.dailyContinueCta')}</span>
                          ) : (
                            <span>{t('gallery.dailyStartCta')}</span>
                          )}
                        </span>
                      </button>
                      <button
                        type="button"
                        className="daily-spotlight-dismiss"
                        onClick={() => {
                          setDismissedDailyBannerDate(todayIso);
                          writeDismissedDailyBannerDate(todayIso);
                        }}
                        aria-label={t('gallery.dailyDismissBanner')}
                        title={t('gallery.dailyDismissBanner')}
                      >
                        <X size={15} strokeWidth={2.2} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                );
              })()}
              {(() => {
                const activeStageLabel =
                  activeImportProgress?.stage === 'reading'
                    ? t('gallery.readingFile')
                    : activeImportProgress?.stage === 'tracing'
                      ? t('gallery.tracingOutlines')
                      : activeImportProgress?.stage === 'vectorizing'
                        ? t('gallery.vectorizingPaths')
                        : t('gallery.preparingImage');

                if (totalVirtualSheetItems === 0) {
                  const isProgressFilteredEmpty = !searchQuery.trim() && sheetProgressFilter !== 'all';
                  const isEmptyCustomCategory =
                    !searchQuery.trim() &&
                    !isProgressFilteredEmpty &&
                    category !== CUSTOM_TEMPLATES_CATEGORY_ID &&
                    customCategories.some((c) => c.id === category);
                  return (
                    <div className="empty-state">
                      <h3>
                        {isProgressFilteredEmpty
                          ? sheetProgressFilter === 'uncolored'
                            ? t('gallery.emptyUncoloredTitle')
                            : sheetProgressFilter === 'completed'
                              ? t('gallery.emptyCompletedTitle')
                              : t('gallery.emptyInProgressTitle')
                          : category === CUSTOM_TEMPLATES_CATEGORY_ID && !searchQuery.trim()
                            ? t('gallery.myPagesEmptyTitle')
                            : isEmptyCustomCategory
                              ? t('gallery.customCategoryEmpty')
                              : t('gallery.noSearchMatches', { query: searchQuery.trim() })}
                      </h3>
                      <p>
                        {isProgressFilteredEmpty
                          ? sheetProgressFilter === 'uncolored'
                            ? t('gallery.emptyUncoloredBody')
                            : sheetProgressFilter === 'completed'
                              ? t('gallery.emptyCompletedBody')
                              : t('gallery.emptyInProgressBody')
                          : category === CUSTOM_TEMPLATES_CATEGORY_ID && !searchQuery.trim()
                            ? t('gallery.myPagesEmptyBody')
                            : isEmptyCustomCategory
                              ? t('gallery.myPagesEmptyBody')
                              : t('gallery.noSearchMatches', { query: searchQuery.trim() })}
                      </p>
                      <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                        {isProgressFilteredEmpty && (
                          <button
                            type="button"
                            className="brand-pages-btn"
                            onClick={() => setSheetProgressFilter('all')}
                          >
                            {t('gallery.showAllPages')}
                          </button>
                        )}
                        {!isProgressFilteredEmpty && category !== 'all' && (
                          <button
                            type="button"
                            className="brand-pages-btn"
                            onClick={() => setCategory('all')}
                          >
                            {category === CUSTOM_TEMPLATES_CATEGORY_ID && !searchQuery.trim()
                              ? t('gallery.browseAllPages')
                              : t('gallery.searchAllPages')}
                          </button>
                        )}
                        {(searchQuery.trim() || sheetProgressFilter !== 'all') && !isProgressFilteredEmpty && (
                          <button
                            type="button"
                            className="icon-btn"
                            onClick={() => {
                              setSearchQuery('');
                              setSheetProgressFilter('all');
                              setCategory('all');
                            }}
                          >
                            {t('gallery.clearFilters')}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                }

                const blankOffset = showBlankCard ? 1 : 0;
                const sheetsOffset = blankOffset + pendingImportTitles.length;
                const renderedItems: React.ReactNode[] = [];
                for (let idx = virtualGrid.startIndex; idx < virtualGrid.endIndex; idx += 1) {
                  if (showBlankCard && idx === 0) {
                    renderedItems.push(
                      <button
                        key="__blank-page__"
                        type="button"
                        className="sheet-card blank-sheet-card"
                        onClick={onStartBlankPage}
                      >
                        <div className="sheet-card-thumb blank-sheet-thumb">
                          <div className="blank-sheet-paper" aria-hidden="true">
                            <span className="blank-sheet-corner" />
                            <FilePlus2 size={28} strokeWidth={1.6} />
                            <span className="blank-sheet-hint">{t('gallery.drawAnything')}</span>
                          </div>
                          <span className="difficulty-tag blank-tag">{t('info.freeDraw')}</span>
                        </div>
                        <div className="sheet-card-info">
                          <span className="sheet-card-name">{t('gallery.blankPage')}</span>
                        </div>
                      </button>,
                    );
                  } else if (idx < sheetsOffset) {
                    const importIdx = idx - blankOffset;
                    const title = pendingImportTitles[importIdx];
                    renderedItems.push(
                      <div
                        key={`importing-placeholder-${importIdx}-${title}`}
                        className="sheet-card-wrap sheet-card-importing"
                        aria-busy="true"
                      >
                        <div className="sheet-card sheet-card-importing-inner">
                          <div className="sheet-card-thumb sheet-card-importing-thumb">
                            <div className="sheet-card-importing-body">
                              <Loader2 size={24} className="gallery-btn-spin" />
                              <span className="sheet-card-importing-status">
                                {importIdx === 0 ? activeStageLabel : t('gallery.waiting')}
                              </span>
                              {importIdx === 0 && (
                                <button
                                  type="button"
                                  className="sheet-card-importing-cancel"
                                  onClick={handleCancelActiveImport}
                                >
                                  {t('common.cancel')}
                                </button>
                              )}
                            </div>
                          </div>
                          <div className="sheet-card-info">
                            <span className="sheet-card-name">{title}</span>
                          </div>
                        </div>
                      </div>,
                    );
                  } else {
                    const sheet = filteredSheets[idx - sheetsOffset];
                    if (!sheet) continue;
                    renderedItems.push(
                      <SheetCardItem
                        key={sheet.id}
                        sheet={sheet}
                        canEditSheet={deletableCustomCategoryIds.has(sheet.category)}
                        isDownloading={downloadingId === sheet.id}
                        isSheetInfoOpen={sheetInfoMenu?.sheet.id === sheet.id}
                        isInViewport={
                          idx >= virtualGrid.firstVisibleIndex && idx < virtualGrid.lastVisibleIndex
                        }
                        isTouchPeeking={touchPeekId === sheet.id}
                        userMatch={templateProgress.bySheetId.get(sheet.id)}
                        isTodayDaily={Boolean(
                          DAILY_CHALLENGE_UI_ENABLED &&
                            todayDailySheet &&
                            sheet.id === todayDailySheet.id,
                        )}
                        dailyDateLabel={
                          category === DAILY_CATEGORY_ID && sheet.dailyDate
                            ? formatDailyDateLabel(sheet.dailyDate, locale, 'short')
                            : undefined
                        }
                        observeVisibility={observeSheetVisibility}
                        scheduler={
                          resolvePrecomputedSheetThumbUrl(sheet.svgUrl, sheet.id)
                            ? fastThumbScheduler
                            : thumbScheduler
                        }
                        onSelectSheet={handleCardSelectSheet}
                        onDeleteCustomSheet={handleCardDeleteCustomSheet}
                        bindDownloadHold={bindSheetDownloadHold}
                        onInfoHoverStart={handleSheetInfoHoverStart}
                        onInfoHoverEnd={scheduleInfoClose}
                        onInfoToggle={handleToggleSheetInfoPinned}
                      />,
                    );
                  }
                }

                return (
                  <div
                    className="sheets-grid-virtual-spacer"
                    style={{ height: virtualGrid.totalHeight }}
                  >
                    <div
                      className="sheets-grid sheets-grid-virtual-window"
                      style={{
                        top: virtualGrid.offsetY,
                        gridTemplateColumns: `repeat(${virtualGrid.columns}, minmax(0, 1fr))`,
                        gridAutoRows: `${virtualGrid.rowHeight}px`,
                        gap: `${virtualGrid.gap}px`,
                      }}
                    >
                      {renderedItems}
                    </div>
                  </div>
                );
              })()}
            </div>
          </div>
          </div>
        ) : (
          <div className="gallery-sheets-main gallery-saved-main">
          <div className="gallery-filter-bar gallery-saved-filter-bar">
            <div className="gallery-inner gallery-saved-bar">
              <div className="gallery-saved-meta">
                <button
                  type="button"
                  className="gallery-toolbar-title-btn my-book-title-btn"
                  onClick={() => scrollSavedToTop(true)}
                >
                  <span className="my-book-header-emblem" aria-hidden="true">
                    <FolderHeart size={16} strokeWidth={2.1} />
                  </span>
                  <strong className="my-book-header-title">{t('nav.myBook')}</strong>
                </button>
                {typeof resolvedSavedCount === 'number' && (
                  <span className="gallery-count-pill gallery-saved-count my-book-count-pill">
                    {tPlural('gallery.drawingCount', normalizedQuery ? sortedSavedArtworks.length : resolvedSavedCount)}
                  </span>
                )}
                {!normalizedQuery && completedSavedCount > 0 && (
                  <span className="my-book-completed-pill">
                    <Check size={12} strokeWidth={2.6} aria-hidden="true" />
                    <span>
                      {formatLocalizedNumber(completedSavedCount, locale)}{' '}
                      {t('gallery.statusCompleted')}
                    </span>
                  </span>
                )}
                {storageLocation && (
                  <StorageFolderControl
                    storageLocation={storageLocation}
                    storageBusy={storageBusy}
                    onPickStorageFolder={onPickStorageFolder}
                    onResetStorageFolder={onResetStorageFolder}
                    onRefreshStorage={onRefreshStorage}
                  />
                )}
              </div>
              <div className="gallery-saved-actions">
                <GallerySelectMenu
                  value={savedSort}
                  options={savedSortOptions}
                  ariaLabel={t('gallery.sortAria')}
                  onChange={setSavedSort}
                />
                {savedSort === 'mixed' && (
                  <button
                    type="button"
                    className="gallery-reshuffle-btn"
                    onClick={() => {
                      setSavedMixedShuffleSpin((n) => n + 1);
                      setSavedSort('mixed');
                    }}
                    aria-label={t('gallery.reshuffleMixed')}
                    title={t('gallery.reshuffleMixed')}
                  >
                    <RefreshCw
                      key={savedMixedShuffleSpin}
                      size={14}
                      strokeWidth={2.2}
                      className={
                        savedMixedShuffleSpin > 0
                          ? 'gallery-reshuffle-icon is-spinning'
                          : 'gallery-reshuffle-icon'
                      }
                    />
                  </button>
                )}
                <div
                  className="saved-layout-toggle"
                  role="group"
                  aria-label={t('gallery.layoutAria')}
                >
                  <button
                    type="button"
                    className={`saved-layout-btn ${savedLayout === 'grid' ? 'active' : ''}`}
                    aria-pressed={savedLayout === 'grid'}
                    aria-label={t('gallery.layoutGrid')}
                    title={t('gallery.layoutGrid')}
                    onClick={() => setSavedLayout('grid')}
                  >
                    <LayoutGrid size={15} />
                  </button>
                  <button
                    type="button"
                    className={`saved-layout-btn ${savedLayout === 'collage' ? 'active' : ''}`}
                    aria-pressed={savedLayout === 'collage'}
                    aria-label={t('gallery.layoutCollage')}
                    title={t('gallery.layoutCollage')}
                    onClick={() => setSavedLayout('collage')}
                  >
                    <CollageIcon size={15} />
                  </button>
                </div>
                <button
                  type="button"
                  className="icon-btn"
                  disabled={savedArtworks.length === 0}
                  onClick={(e) => onExportArchive(getElementAnchor(e.currentTarget))}
                >
                  <Download size={16} />
                  <span>{t('gallery.backupZip')}</span>
                </button>
              </div>
            </div>
            {storageLocation && !storageLocation.available && (
              <div className="gallery-inner storage-banner storage-banner-warn" role="alert">
                <div className="storage-banner-text">
                  <AlertTriangle size={16} />
                  <span>{t('gallery.cantAccessFolder', { label: storageLocation.label })}</span>
                </div>
                <div className="storage-banner-actions">
                  {onPickStorageFolder && (
                    <button
                      type="button"
                      className="storage-banner-btn primary"
                      disabled={storageBusy}
                      onClick={(e) => onPickStorageFolder(getElementAnchor(e.currentTarget))}
                    >
                      {t('gallery.reconnectFolder')}
                    </button>
                  )}
                  {storageLocation.isCustom && onResetStorageFolder && (
                    <button
                      type="button"
                      className="storage-banner-btn"
                      disabled={storageBusy}
                      onClick={() => onResetStorageFolder()}
                    >
                      {t('gallery.useDefaultStorage')}
                    </button>
                  )}
                </div>
              </div>
            )}
            {pendingFolderMigration && (
              <div className="gallery-inner storage-banner storage-banner-migrate" role="status">
                <div className="storage-banner-text">
                  <FolderOpen size={16} />
                  <span>
                    {tPlural('gallery.copyPreviousPrompt', pendingFolderMigration.previousCount, {
                      previous: pendingFolderMigration.previousLabel,
                      target: pendingFolderMigration.targetLabel,
                    })}
                  </span>
                </div>
                <div className="storage-banner-actions">
                  {onCopyPreviousFolder && (
                    <button
                      type="button"
                      className="storage-banner-btn primary"
                      disabled={storageBusy}
                      onClick={() => onCopyPreviousFolder()}
                    >
                      {storageBusy ? t('gallery.copying') : t('gallery.copyDrawings')}
                    </button>
                  )}
                  {onDismissFolderMigration && (
                    <button
                      type="button"
                      className="storage-banner-btn"
                      disabled={storageBusy}
                      onClick={() => onDismissFolderMigration()}
                    >
                      {t('gallery.keepSeparate')}
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          <div
            ref={setSavedBodyEl}
            className={`gallery-body ${
              savedLayout === 'collage' ? 'gallery-body-collage' : 'gallery-body-my-book'
            }`}
            tabIndex={-1}
            onScroll={(e) => {
              savedThumbScheduler.notifyScroll(
                e.currentTarget.scrollTop,
                e.timeStamp || performance.now(),
              );
              if (savedInfoMenu && !savedInfoMenu.pinned) {
                clearInfoTimers();
                setSavedInfoMenu(null);
              }
            }}
          >
            <div className="gallery-inner">
              {!savedArtworksLoaded && savedArtworks.length === 0 ? (
                savedLayout === 'collage' ? (
                  <div
                    ref={setCollageContainerEl}
                    className="saved-collage"
                    style={{ height: skeletonCollageLayout.totalHeight }}
                    aria-busy="true"
                    aria-label={t('gallery.loadingDrawingsAria')}
                  >
                    {skeletonCollageLayout.items.map((placed, idx) => {
                      const { pose } = placed;
                      return (
                        <div
                          key={idx}
                          className="collage-page collage-page-skeleton"
                          aria-hidden="true"
                          style={
                            {
                              '--collage-left': `${placed.x}px`,
                              '--collage-top': `${placed.y}px`,
                              '--collage-width': `${placed.width}px`,
                              '--collage-height': `${placed.estimatedHeight}px`,
                              '--collage-rot': `${pose.rotateDeg}deg`,
                              '--collage-z': pose.zIndex,
                            } as React.CSSProperties
                          }
                        >
                          <span
                            className="fridge-magnet"
                            style={{
                              left: `calc(50% + ${pose.fastenerOffsetPct}%)`,
                              backgroundColor: pose.fastenerColor,
                            }}
                          />
                          <div className="sheet-thumb-stage">
                            <ThumbPlaceholderGraphic />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="sheets-grid" aria-busy="true" aria-label={t('gallery.loadingDrawingsAria')}>
                    {Array.from({ length: 24 }).map((_, idx) => (
                      <div key={idx} className="sheet-card sheet-card-saved" aria-hidden="true">
                        <div className="sheet-card-thumb">
                          <div className="sheet-thumb-stage">
                            <ThumbPlaceholderGraphic />
                          </div>
                        </div>
                        <div className="sheet-card-info">
                          <span className="sheet-card-name" style={{ opacity: 0 }}>
                            &nbsp;
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                )
              ) : savedArtworks.length === 0 ? (
                <div className="empty-state empty-state-my-book">
                  <div className="my-book-empty-emblem" aria-hidden="true">
                    <span className="my-book-empty-page page-left" />
                    <span className="my-book-empty-page page-right" />
                    <span className="my-book-empty-cover">
                      <span className="my-book-empty-spine" />
                      <FolderHeart size={26} strokeWidth={1.9} />
                    </span>
                  </div>
                  <h3>{t('gallery.emptyBookTitle')}</h3>
                  <p>{t('gallery.emptyBookBody')}</p>
                  <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
                    <button
                      type="button"
                      className="brand-pages-btn"
                      onClick={() => setTab('sheets')}
                    >
                      {t('gallery.browsePages')}
                    </button>
                    <button
                      type="button"
                      className="icon-btn blank-page-btn"
                      style={{ height: 40, padding: '0 16px' }}
                      onClick={onStartBlankPage}
                    >
                      <FilePlus2 size={16} />
                      <span>{t('gallery.startBlankPage')}</span>
                    </button>
                  </div>
                </div>
              ) : sortedSavedArtworks.length === 0 ? (
                <div className="empty-state">
                  <h3>{t('gallery.noSearchMatches', { query: searchQuery.trim() })}</h3>
                  <button
                    type="button"
                    className="brand-pages-btn"
                    onClick={() => setSearchQuery('')}
                  >
                    {t('gallery.clearSearch')}
                  </button>
                </div>
              ) : savedLayout === 'collage' ? (
                <div
                  ref={setCollageContainerEl}
                  className="saved-collage"
                  style={{ height: savedCollageLayout.totalHeight }}
                  role="list"
                  aria-label={t('nav.myBook')}
                >
                  {sortedSavedArtworks.map((item, idx) => {
                    const { artwork, thumbnailDataUrl } = item;
                    const isCurrent = artwork.id === activeArtworkId;
                    const placed = savedCollageLayout.items[idx];
                    if (!placed) return null;
                    const { pose } = placed;
                    return (
                      <button
                        key={artwork.id}
                        type="button"
                        role="listitem"
                        aria-label={t('gallery.openItem', { title: artwork.sheetTitle })}
                        className={`collage-page ${isCurrent ? 'collage-page-current' : ''}`}
                        style={
                          {
                            '--collage-left': `${placed.x}px`,
                            '--collage-top': `${placed.y}px`,
                            '--collage-width': `${placed.width}px`,
                            '--collage-rot': `${pose.rotateDeg}deg`,
                            '--collage-z': pose.zIndex,
                          } as React.CSSProperties
                        }
                        onPointerDown={() => {
                          const sheet =
                            customSheetLookup.get(artwork.sheetId) ??
                            getSheetById(artwork.sheetId, { includeScheduled: true });
                          prefetchLineArt(
                            resolveLineArtCacheSpec({
                              sheetId: artwork.sheetId,
                              baseSheet: artwork.baseSheet,
                              sheetBaseSheet: sheet?.baseSheet,
                              customSheetSvg: artwork.customSheetSvg,
                              sheetSvgUrl: sheet?.svgUrl,
                              sheetInlineSvg: sheet?.inlineSvg,
                              cropPreset: sheet?.cropPreset,
                              traceMode: artwork.traceMode,
                            }),
                          );
                        }}
                        onClick={(e) => {
                          const rect = e.currentTarget.getBoundingClientRect();
                          const im = e.currentTarget.querySelector<HTMLImageElement>('img');
                          const imageUrl =
                            item.pngPreviewUrl ||
                            item.thumbnailDataUrl ||
                            im?.currentSrc ||
                            im?.src ||
                            null;
                          const aspectRatio =
                            item.imageWidth && item.imageHeight
                              ? item.imageWidth / item.imageHeight
                              : im && im.naturalWidth > 0 && im.naturalHeight > 0
                                ? im.naturalWidth / im.naturalHeight
                                : undefined;
                          const origin: SheetOpenOrigin | undefined =
                            rect.width > 0 && rect.height > 0 && imageUrl
                              ? {
                                  rect: {
                                    left: rect.left,
                                    top: rect.top,
                                    width: rect.width,
                                    height: rect.height,
                                  },
                                  imageUrl,
                                  aspectRatio,
                                  borderRadius: 10,
                                }
                              : undefined;
                          onSelectSaved(artwork, origin);
                        }}
                      >
                        {pose.fastener === 'tape' ? (
                          <span
                            className="fridge-tape"
                            aria-hidden="true"
                            style={{
                              left: `calc(50% + ${pose.fastenerOffsetPct}%)`,
                              transform: `translateX(-50%) rotate(${pose.tapeAngleDeg}deg)`,
                            }}
                          />
                        ) : pose.fastener === 'double-magnet' ? (
                          <>
                            <span
                              className="fridge-magnet fridge-magnet-left"
                              aria-hidden="true"
                              style={{ backgroundColor: pose.fastenerColor }}
                            />
                            <span
                              className="fridge-magnet fridge-magnet-right"
                              aria-hidden="true"
                              style={{ backgroundColor: pose.secondaryFastenerColor }}
                            />
                          </>
                        ) : (
                          <span
                            className="fridge-magnet"
                            aria-hidden="true"
                            style={{
                              left: `calc(50% + ${pose.fastenerOffsetPct}%)`,
                              backgroundColor: pose.fastenerColor,
                            }}
                          />
                        )}
                        <SavedArtworkThumb
                          artwork={artwork}
                          thumbnailDataUrl={thumbnailDataUrl}
                          sheetLookup={customSheetLookup}
                          observeVisibility={observeSavedVisibility}
                          scheduler={savedThumbScheduler}
                          onCacheThumbnail={onCacheThumbnail}
                          trimWhitespace
                          fitNaturalHeight
                          onAspectRatio={handleCollageAspectRatio}
                        />
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="sheets-grid">
                  {sortedSavedArtworks.map((item) => (
                    <SavedGridCardItem
                      key={item.artwork.id}
                      item={item}
                      isCurrent={item.artwork.id === activeArtworkId}
                      isDownloading={downloadingId === item.artwork.id}
                      isInfoOpen={savedInfoMenu?.item.artwork.id === item.artwork.id}
                      sheetLookup={customSheetLookup}
                      observeVisibility={observeSavedVisibility}
                      scheduler={savedThumbScheduler}
                      onSelectSaved={onSelectSaved}
                      onDeleteSavedCard={handleSavedCardDelete}
                      bindDownloadHold={bindSavedDownloadHold}
                      onInfoHoverStart={handleInfoHoverStart}
                      onInfoHoverEnd={scheduleInfoClose}
                      onInfoToggle={handleToggleInfoPinned}
                      onCacheThumbnail={onCacheThumbnail}
                    />
                  ))}
                </div>
            )}
            </div>
          </div>
          </div>
        )}
      </div>

      {sheetExportMenu && (
        <SheetExportPopover
          anchor={sheetExportMenu.anchor}
          onSelect={(format) => {
            const target = sheetExportMenu;
            setSheetExportMenu(null);
            void runSheetDownload(target.sheet, target.anchor, format);
          }}
          onClose={() => setSheetExportMenu(null)}
        />
      )}

      {savedExportMenu && (
        <ExportFormatPopover
          anchor={savedExportMenu.anchor}
          onSelect={(format) => {
            const target = savedExportMenu;
            setSavedExportMenu(null);
            void runSavedDownload(target.item, target.anchor, format);
          }}
          onClose={() => setSavedExportMenu(null)}
        />
      )}

      {sheetInfoMenu && (
        <SheetInfoPopover
          sheet={sheetInfoMenu.sheet}
          categories={[
            categoryLabelMap.get(sheetInfoMenu.sheet.category) ?? sheetInfoMenu.sheet.category,
          ]}
          anchor={sheetInfoMenu.anchor}
          pinned={sheetInfoMenu.pinned}
          onPin={() => {
            clearInfoTimers();
            setSheetInfoMenu((prev) => (prev ? { ...prev, pinned: true } : null));
          }}
          onRename={
            deletableCustomCategoryIds.has(sheetInfoMenu.sheet.category)
              ? handleRenameCustomSheet
              : undefined
          }
          onReplaceImage={
            deletableCustomCategoryIds.has(sheetInfoMenu.sheet.category)
              ? handleStartReplaceCustomSheetImage
              : undefined
          }
          replacingImage={replacingSheetImage}
          onClose={() => {
            clearInfoTimers();
            setSheetInfoMenu(null);
          }}
          onPointerEnterPopover={() => {
            if (infoCloseTimerRef.current !== null) {
              window.clearTimeout(infoCloseTimerRef.current);
              infoCloseTimerRef.current = null;
            }
          }}
          onPointerLeavePopover={() => {
            scheduleInfoClose();
          }}
        />
      )}

      <input
        ref={editTemplateFileRef}
        type="file"
        accept={TEMPLATE_IMPORT_ACCEPT}
        style={{ display: 'none' }}
        onChange={handleReplaceTemplateFile}
      />

      {savedInfoMenu && (
        <ArtworkInfoPopover
          item={savedInfoMenu.item}
          anchor={savedInfoMenu.anchor}
          pinned={savedInfoMenu.pinned}
          isOrphanedTemplate={isOrphanedTemplateArtwork(savedInfoMenu.item.artwork, customSheetLookup)}
          onPin={() => {
            clearInfoTimers();
            setSavedInfoMenu((prev) => (prev ? { ...prev, pinned: true } : null));
          }}
          onRename={onRenameSaved}
          onToggleCompleted={onToggleSavedCompleted}
          onSaveOrphanedOutline={onSaveOrphanedOutline}
          onClose={() => {
            clearInfoTimers();
            setSavedInfoMenu(null);
          }}
          onPointerEnterPopover={() => {
            if (infoCloseTimerRef.current !== null) {
              window.clearTimeout(infoCloseTimerRef.current);
              infoCloseTimerRef.current = null;
            }
          }}
          onPointerLeavePopover={() => {
            scheduleInfoClose();
          }}
        />
      )}

      {templateChoice && (
        <TemplateChoiceDialog
          sheet={templateChoice.sheet}
          match={templateChoice.match}
          sheetLookup={customSheetLookup}
          observeVisibility={observeSheetVisibility}
          scheduler={savedThumbScheduler}
          onCacheThumbnail={onCacheThumbnail}
          onContinue={(chosenArtwork, origin) => {
            const targetSheet = templateChoice.sheet;
            setTemplateChoice(null);
            if (
              targetSheet.category &&
              targetSheet.category !== 'all' &&
              targetSheet.category !== CUSTOM_TEMPLATES_CATEGORY_ID
            ) {
              latestCategoryUsageRef.current = recordCategoryUsage(
                latestCategoryUsageRef.current,
                targetSheet.category,
              );
            }
            setRecentSheetUsage((prev) => recordSheetUsage(prev, targetSheet.id));
            onSelectSaved(chosenArtwork, origin);
          }}
          onStartFresh={(origin) => {
            const targetSheet = templateChoice.sheet;
            setTemplateChoice(null);
            handleSelectSheetWithRecency(targetSheet, origin);
          }}
          onCancel={() => setTemplateChoice(null)}
        />
      )}

      {studioSession && studioSession.files.length > 0 && (
        <ImportStudioModal
          files={studioSession.files}
          mode="gallery"
          customCategories={customCategories}
          initialCategoryId={studioSession.targetCategoryId}
          onCancel={() => setStudioSession(null)}
          onConfirm={(result) => void handleStudioConfirm(result)}
        />
      )}

      {pendingConfirm && (
        <ConfirmDialog
          title={pendingConfirm.title}
          message={pendingConfirm.message}
          confirmLabel={pendingConfirm.confirmLabel}
          dontAskAgainLabel={pendingConfirm.dontAskAgainLabel}
          onConfirm={pendingConfirm.onConfirm}
          onCancel={() => setPendingConfirm(null)}
        />
      )}

      <CategoryCreatorModal
        open={creatorOpen}
        onClose={() => setCreatorOpen(false)}
        onSaveCustomCategory={onSaveCustomCategory}
        onCategoryCreated={(categoryId) => setCategory(categoryId)}
        onSkippedFilesMessage={(msg) => setImportError(msg)}
      />
    </div>
  );
};
