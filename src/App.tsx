import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { create } from '@bufbuild/protobuf';
import {
  BookOpen,
  ChevronDown,
  FlaskConical,
  Image as ImageIcon,
  MoreHorizontal,
  Palette,
  Redo2,
  Share,
  Smartphone,
  Undo2,
  X,
} from 'lucide-react';
import {
  CompletionStatus,
  SavedArtworkSchema,
  StrokeTool,
  type DrawingOperation,
  type SavedArtwork,
} from './gen/coloring/v1/artwork_pb';
import type { GalleryTab, GalleryViewState } from './components/GalleryModal';
import type { ImportStudioResult } from './components/ImportStudioModal';
import { clearAllWebAppData, isWebBrowserRuntime } from './lib/webDataReset';
import { clearRenderCache } from './lib/renderCache';
import { clearLineArtMemoryCache } from './lib/lineArt';
import {
  readRecentCategoryUsage,
  recordCategoryUsage,
  type CategoryRecencyMap,
} from './lib/categoryOrder';
import { normalizeSheetSortMode } from './lib/sheetOrder';
import { translate, translatePlural, useI18n } from './lib/i18n';
import { trackActiveSheetUsage } from './lib/analytics';
import { ColoringCanvas, type ColoringCanvasHandle } from './components/ColoringCanvas';
import { ColorPickerPopover } from './components/ColorPickerPopover';
import { AppOverflowMenu } from './components/AppOverflowMenu';
import {
  buildPagesQuickEntries,
  PagesQuickMenu,
  type PagesQuickEntry,
} from './components/PagesQuickMenu';
import { CanvasInfoPanel } from './components/CanvasInfoPanel';
import { EyedropperFlight, type EyedropperFlightEvent } from './components/EyedropperFlight';
import { ToolSwitchFlight, type ToolSwitchFlightEvent } from './components/ToolSwitchFlight';
import {
  SheetOpenFlight,
  type SheetOpenFlightEvent,
  type SheetOpenOrigin,
} from './components/SheetOpenFlight';
import { ConfirmDialog } from './components/ConfirmDialog';
import { PencilKitDock, type DockToolId } from './components/PencilKitDock';
import { CanvasRuler } from './components/CanvasRuler';
import { getColorName } from './lib/colorNames';
import {
  createDockToolSlotId,
  duplicateDockToolSlot,
  MAX_DOCK_TOOL_SLOTS,
  resolveRestoredDockPalette,
  swapDockToolSlotKind,
  type DockToolSlotItem,
} from './lib/dockTools';
import { createInitialRulerState, type RulerState } from './lib/rulerGeometry';
import { quickToolItemsEqual, type QuickToolItem } from './components/QuickToolArc';
import { BrushPickerPopover } from './components/BrushPickerPopover';
import { CanvasEdgeSliders } from './components/CanvasEdgeSliders';
import { SheetModeGlyph, SheetModePopover } from './components/SheetModePopover';
import {
  ExportFormatPopover,
  useHoldExportMenu,
  type ExportFormat,
  type SheetExportFormat,
} from './components/ExportFormatPopover';
import {
  computePopoverStyleForDock,
  computePopoverStyleForPoint,
  computeSummonedDockAnchor,
  readStoredDockAnchor,
  readViewportRect,
  writeStoredDockAnchor,
  type ClampedDockRect,
  type DockAnchor,
} from './lib/dockLayout';
import {
  applyResolvedTheme,
  readThemePreference,
  resolveTheme,
  writeThemePreference,
  type ThemePreference,
} from './lib/theme';
import {
  reportAppError,
  subscribeAppErrors,
  type AppErrorReport,
} from './lib/errorReporter';
import {
  APP_LIFECYCLE_EVENT_NAME,
  instrumentSound,
  readSoundPreference,
} from './lib/soundEffects';
import {
  exitNativeAndroidApp,
  printImageNatively,
  type NativeStorageLocation,
  type PopoverAnchor,
} from './lib/nativeBridge';
import {
  DEFAULT_SHEET,
  DEFAULT_SHEET_PALETTE,
  readLastOpened,
  readSavedCountHint,
  resolveInitialStartupState,
  TRACE_DEFAULT_COLOR,
  writeLastOpened,
  writeSavedCountHint,
  type InitialStartupState,
} from './lib/appStartup';
import {
  buildEditableArtworkPngAndThumb,
  exportArtworkArchiveZip,
  exportCanvasArtwork,
  exportSavedArtworkDownload,
  exportSheetDownload,
} from './lib/artworkExport';
import {
  invalidateCachedBookThumbnail,
  invalidateSheetThumbCache,
  resolvePrecomputedSheetThumbUrl,
} from './lib/sheetThumbCache';
import { computeAutoColorFillSeeds } from './lib/coloredPreviewCorner';
import { resolveFallbackCuratedPalette } from './lib/coloringPalettes';
import {
  parseAppRoute,
  pushAppRoute,
  resolveNativeBackAction,
  syncDocumentCanonical,
  type AppRoute,
  type DevLabSection,
} from './lib/appRoutes';

const GalleryModal = lazy(() =>
  import('./components/GalleryModal').then((m) => ({ default: m.GalleryModal })),
);
const GuideView = lazy(() =>
  import('./components/GuideView').then((m) => ({ default: m.GuideView })),
);
const AboutView = lazy(() =>
  import('./components/AboutView').then((m) => ({ default: m.AboutView })),
);
const SettingsView = lazy(() =>
  import('./components/SettingsView').then((m) => ({ default: m.SettingsView })),
);
const ImageInspectorView = lazy(() =>
  import('./components/ImageInspectorView').then((m) => ({ default: m.ImageInspectorView })),
);
const BetaInstallView = lazy(() =>
  import('./components/BetaInstallView').then((m) => ({ default: m.BetaInstallView })),
);
const ImportStudioModal = lazy(() =>
  import('./components/ImportStudioModal').then((m) => ({ default: m.ImportStudioModal })),
);
const DevLabView = import.meta.env.DEV ? lazy(() => import('./components/DevLabView')) : null;
import {
  penInteraction,
  readStoredPencilOnlyPreference,
  resolveNativePencilAction,
  shouldDismissPopoversOnOutsidePointerDown,
  shouldIgnoreControlTouch,
  writeStoredPencilOnlyPreference,
  type NativePencilAction,
} from './lib/pencilInteraction';
import { hasPaintOverLineOps, renderArtworkPreviewCanvasAsync } from './lib/artworkEngine';
import { buildAutoPaletteSwatches, buildDockRecentColors, isValidHex, normalizeHex } from './lib/color';
import {
  extractFileFromClipboardData,
  extractFilesFromTransferData,
  extractImageUrlFromTransfer,
  fileFromNativeDropPayload,
  isLikelyImportableDrag,
  resolveImportedSheetTitle,
  type NativeDropPayload,
} from './lib/clipboardImport';
import {
  ALL_APP_IMPORT_ACCEPT,
  isArtArchiveFile,
  readBlobBytes,
} from './lib/importFormats';
import {
  convertSvgTextToSheetLayer,
  ensurePreparedBaseSheet,
  fetchRemoteSheetAsLineArt,
  getCachedLineArt,
  prepareLineArt,
  resolveLineArtCacheSpec,
  resolveSheetLayer,
} from './lib/lineArt';
import {
  encodeSheetLayerToBase64,
  isCompiledSheetUrl,
  isNonEmptySheetLayer,
} from './lib/sheetLayer';
import { runBackgroundMigrations } from './lib/migrations';
import {
  cancelBackgroundSnapshotPriming,
  runBackgroundSnapshotPrimer,
} from './lib/snapshotPrimer';
import { getArtworkDeleteEpoch } from './lib/pngStore';
import {
  dataUrlToUint8Array,
  embedArtworkInPng,
  extractArtworkFromPng,
  isPngBytes,
} from './lib/pngArtwork';
import {
  extractBackupBundleFromZip,
  persistImportedArtworkEntries,
} from './lib/backupImport';
import { isZipBytes } from './lib/zipArchive';
import {
  appendTemplatesToCustomCategory,
  buildCustomTemplateTitle,
  buildTemplateSheetsFromStudioItems,
  CUSTOM_TEMPLATES_CATEGORY_ID,
  customSheetToColoringSheet,
  deleteCustomCategory,
  formatAddedTemplatesToast,
  formatSkippedImportFilesMessage,
  isImportAbortError,
  isImportableTemplateImageFile,
  listCustomCategories,
  mergeImportedCustomCategories,
  migrateCustomCategoriesToBaseSheet,
  mergeStreamedBatchIntoCustomCategory,
  resolveEditableTemplateTargetCategory,
  saveCustomCategory,
  upsertCustomTemplateInCategories,
  type CustomCategory,
  type CustomCategorySheet,
  type SkippedImportFile,
  type StudioBatchImportItem,
  type TemplateImportProgress,
} from './lib/customPacks';
import {
  copyPreviousStorageFolderPngs,
  didLastNativeListFail,
  getLastPendingCloudDownloads,
  getNativeStorageLocation,
  isNativePngStorageAvailable,
  pickNativeStorageFolder,
  resetNativeStorageFolder,
} from './lib/pngStore';
import {
  backfillArtworkBaseSheet,
  computeThumbnailKey,
  countArtworkOps,
  createFillOp,
  createNewArtwork,
  decodeBackupBytes,
  deleteArtwork,
  extractArtworkUsedColors,
  isJournalNewerThanPng,
  listArtworks,
  loadArtworkFast,
  needsBaseSheetBackfill,
  normalizeArtworkTitle,
  normalizeSavedArtworkSort,
  recordArtworkOpened,
  renameStoredArtwork,
  saveArtwork,
  saveArtworkPngFile,
  saveArtworkThumbnail,
  sortSavedArtworks,
  stampArtworkRead,
  stampArtworkWrite,
  touchArtworkRead,
  updateSavedArtworkCompletionStatus,
  withEmbeddedBaseSheet,
  type SavedArtworkListItem,
} from './lib/storage';
import {
  computeNextToggleCompletionStatus,
  encodePaintCoveragePct,
  reconcileCompletionStatusOnCoverageChange,
} from './lib/templateProgress';
import {
  getBrushRuntimeSpec,
  type ConcreteStrokeTool,
} from './lib/brushes/runtimeRegistry';
import {
  buildProtoToolState,
  colorLineModeToFlags,
  DEFAULT_GUIDE_OPACITY,
  DEFAULT_GUIDE_STROKE_DELTA,
  DEFAULT_GUIDE_VISIBLE,
  DEFAULT_PAINT_OVER_LINES,
  DEFAULT_STAY_IN_LINES,
  DEFAULT_TOOL_OPACITIES,
  deleteStoredStudioToolState,
  dockToolIdToStrokeTool,
  getStudioPrefsKey,
  isProtoToolStateEqual,
  resolveColorLineMode,
  resolveFullBrushSettings,
  resolveRestoredActiveBrush,
  pickFreshestToolState,
  pickFreshestTraceMode,
  readStoredEdgeSliderSide,
  readStoredRecentBrushes,
  readStoredRecentTools,
  readStoredStudioToolState,
  resolveRestoredToolAndColor,
  strokeToolToLegacyDockTool,
  writeStoredEdgeSliderSide,
  writeStoredRecentBrushes,
  writeStoredRecentTools,
  writeStoredStudioToolState,
  type BrushSizeOpacity,
  type EdgeSliderSide,
  type StoredStudioToolState,
} from './lib/studioPrefs';
import {
  DAILY_CATEGORY_ID,
  syncDailyCompletionsFromArtworks,
} from './lib/dailyChallenge';
import {
  ALL_RAW_COLORING_SHEETS,
  BLANK_SHEET,
  BLANK_SHEET_ID,
  getDefaultPaletteForSheet,
  getSheetById,
  inferCategoryFromSheetId,
  isBlankSheetId,
  resolveCanonicalSheetId,
  SHEET_CATEGORIES,
  type ColoringSheet,
  type SheetCategory,
} from './types/sheets';

export function App() {
  const { t, tCategory } = useI18n();
  const canvasRef = useRef<ColoringCanvasHandle>(null);
  const initialStartupRef = useRef<InitialStartupState | null>(null);
  if (!initialStartupRef.current) {
    initialStartupRef.current = resolveInitialStartupState();
  }
  const initialStartup = initialStartupRef.current;

  const [startupReady, setStartupReady] = useState<boolean>(initialStartup.ready);
  const [artwork, setArtwork] = useState<SavedArtwork>(initialStartup.artwork);
  const [savedArtworks, setSavedArtworks] = useState<SavedArtworkListItem[]>([]);
  const [savedArtworksLoaded, setSavedArtworksLoaded] = useState<boolean>(false);

  // Silently persist daily coloring sheet completions locally for future streak/history features
  useEffect(() => {
    if (!savedArtworksLoaded) return;
    syncDailyCompletionsFromArtworks(savedArtworks, ALL_RAW_COLORING_SHEETS);
  }, [savedArtworks, savedArtworksLoaded]);
  const [savedCountHint, setSavedCountHint] = useState<number | undefined>(() =>
    readSavedCountHint(),
  );
  const [storageLocation, setStorageLocation] = useState<NativeStorageLocation | null>(null);
  const storageLocationRef = useRef<NativeStorageLocation | null>(null);
  storageLocationRef.current = storageLocation;
  const [pendingFolderMigration, setPendingFolderMigration] = useState<{
    previousLabel: string;
    previousCount: number;
    targetLabel: string;
  } | null>(null);
  const [storageBusy, setStorageBusy] = useState<boolean>(false);
  const [templateImportProgress, setTemplateImportProgress] =
    useState<TemplateImportProgress | null>(null);
  const [templateImportError, setTemplateImportError] = useState<string | null>(null);
  const templateImportAbortRef = useRef<AbortController | null>(null);
  const cloudPollAttemptsRef = useRef<number>(0);
  const [customCategories, setCustomCategories] = useState<CustomCategory[]>([]);
  const [customCategoriesLoaded, setCustomCategoriesLoaded] = useState<boolean>(false);
  const navigationSeqRef = useRef<number>(0);

  // Studio modes & Apple Notes per-tool memory
  // traceMode (Color vs Trace sheet view) is independent of activeDockTool so Fill works in both modes
  const [traceMode, setTraceMode] = useState<boolean>(initialStartup.traceMode);
  const traceModeRef = useRef<boolean>(initialStartup.traceMode);
  traceModeRef.current = traceMode;
  const [activeDockTool, setActiveDockTool] = useState<DockToolId>(initialStartup.dockTool);
  const [activeBrush, setActiveBrush] = useState<ConcreteStrokeTool>(() =>
    resolveRestoredActiveBrush(
      initialStartup.storedToolState,
      initialStartup.dockTool,
      initialStartup.traceMode ? StrokeTool.PENCIL : StrokeTool.MARKER,
    ),
  );
  const [recentBrushes, setRecentBrushes] = useState<ConcreteStrokeTool[]>(() =>
    readStoredRecentBrushes(
      resolveRestoredActiveBrush(
        initialStartup.storedToolState,
        initialStartup.dockTool,
        initialStartup.traceMode ? StrokeTool.PENCIL : StrokeTool.MARKER,
      ),
    ),
  );
  const [recentTools, setRecentTools] = useState<QuickToolItem[]>(() =>
    readStoredRecentTools(
      readStoredRecentBrushes(
        resolveRestoredActiveBrush(
          initialStartup.storedToolState,
          initialStartup.dockTool,
          initialStartup.traceMode ? StrokeTool.PENCIL : StrokeTool.MARKER,
        ),
      ),
      initialStartup.dockTool === 'fill',
    ),
  );
  const [brushSettings, setBrushSettings] = useState<Record<ConcreteStrokeTool, BrushSizeOpacity>>(
    () => resolveFullBrushSettings(initialStartup.storedToolState),
  );
  const [fillOpacity, setFillOpacity] = useState<number>(
    () => initialStartup.storedToolState?.toolOpacities.fill ?? DEFAULT_TOOL_OPACITIES.fill,
  );
  const initialDockPalette = useMemo(() => {
    const startBrush = resolveRestoredActiveBrush(
      initialStartup.storedToolState,
      initialStartup.dockTool,
      initialStartup.traceMode ? StrokeTool.PENCIL : StrokeTool.MARKER,
    );
    const startPalette =
      initialStartup.artwork.paletteColors.length > 0
        ? initialStartup.artwork.paletteColors
        : getDefaultPaletteForSheet(initialStartup.artwork.sheetId);
    return resolveRestoredDockPalette({
      savedSlots: initialStartup.storedToolState?.dockSlots,
      savedActiveSlotId: initialStartup.storedToolState?.activeSlotId,
      paletteColors: startPalette,
      dockTool: initialStartup.dockTool,
      activeBrush: startBrush,
      color: initialStartup.color,
    });
  }, []);
  const [dockSlots, setDockSlots] = useState<DockToolSlotItem[]>(initialDockPalette.slots);
  const [activeSlotId, setActiveSlotId] = useState<string | null>(initialDockPalette.activeSlotId);
  const dockSlotsRef = useRef<DockToolSlotItem[]>(dockSlots);
  dockSlotsRef.current = dockSlots;
  const activeSlotIdRef = useRef<string | null>(activeSlotId);
  activeSlotIdRef.current = activeSlotId;
  const handleSelectDockSlotRef = useRef<
    ((slotId: string, options?: { preserveArcs?: boolean }) => void) | null
  >(null);
  const handleToggleRulerRef = useRef<(() => void) | null>(null);
  const [rulerState, setRulerState] = useState<RulerState>(() => {
    const vp = readViewportRect();
    return createInitialRulerState(vp.width, vp.height);
  });
  const [brushPickerMode, setBrushPickerMode] = useState<'add' | 'swap'>('add');
  const [edgeSliderSide, setEdgeSliderSide] = useState<EdgeSliderSide>(() =>
    readStoredEdgeSliderSide(),
  );
  const handleChangeEdgeSliderSide = useCallback((side: EdgeSliderSide) => {
    setEdgeSliderSide(side);
    writeStoredEdgeSliderSide(side);
  }, []);
  const toolSizes = useMemo<Record<Exclude<DockToolId, 'fill'>, number>>(
    () => ({
      pencil: brushSettings[StrokeTool.PENCIL].size,
      pen: brushSettings[StrokeTool.PEN].size,
      marker: brushSettings[StrokeTool.MARKER].size,
      crayon: brushSettings[StrokeTool.CRAYON].size,
      eraser: brushSettings[StrokeTool.ERASER].size,
    }),
    [brushSettings],
  );
  const [color, setColor] = useState<string>(initialStartup.color);
  const colorRef = useRef<string>(initialStartup.color);
  colorRef.current = color;
  const colorChangedInPickerRef = useRef<boolean>(false);
  const wasColorPickerOpenRef = useRef<boolean>(false);
  const [selectedSwatchIndex, setSelectedSwatchIndex] = useState<number | null>(
    initialStartup.selectedSwatchIndex,
  );
  const toolOpacities = useMemo<Record<DockToolId, number>>(
    () => ({
      fill: fillOpacity,
      pencil: brushSettings[StrokeTool.PENCIL].opacity,
      pen: brushSettings[StrokeTool.PEN].opacity,
      marker: brushSettings[StrokeTool.MARKER].opacity,
      crayon: brushSettings[StrokeTool.CRAYON].opacity,
      eraser: brushSettings[StrokeTool.ERASER].opacity,
    }),
    [brushSettings, fillOpacity],
  );
  const [guideOpacity, setGuideOpacity] = useState<number>(
    () => initialStartup.storedToolState?.guideOpacity ?? DEFAULT_GUIDE_OPACITY,
  );
  const [guideVisible, setGuideVisible] = useState<boolean>(
    () => initialStartup.storedToolState?.guideVisible ?? DEFAULT_GUIDE_VISIBLE,
  );
  const [guideStrokeDelta, setGuideStrokeDelta] = useState<number>(
    () => initialStartup.storedToolState?.guideStrokeDelta ?? DEFAULT_GUIDE_STROKE_DELTA,
  );
  const [stayInLines, setStayInLines] = useState<boolean>(
    () => initialStartup.storedToolState?.stayInLines ?? DEFAULT_STAY_IN_LINES,
  );
  const [paintOverLines, setPaintOverLines] = useState<boolean>(
    () => initialStartup.storedToolState?.paintOverLines ?? DEFAULT_PAINT_OVER_LINES,
  );
  const [recentColors, setRecentColors] = useState<string[]>([]);
  const dockRecentColorsRef = useRef<string[]>([]);
  const pushRecentColor = useCallback((hex: string) => {
    const norm = normalizeHex(hex);
    setRecentColors((prev) => [norm, ...prev.filter((c) => c !== norm)].slice(0, 64));
  }, []);

  // Remember coloring vs tracing defaults when toggling Color | Trace
  const savedColorModePrefs = useRef<{
    sheetId: string;
    color: string;
    tool: DockToolId;
    swatchIndex: number | null;
  }>({
    sheetId: initialStartup.ready ? initialStartup.artwork.sheetId : '',
    color: DEFAULT_SHEET_PALETTE[0],
    tool: 'fill' as DockToolId,
    swatchIndex: 0,
  });
  const savedTraceModePrefs = useRef({
    color: TRACE_DEFAULT_COLOR,
    tool: 'pencil' as DockToolId,
  });

  // Popovers & UI state
  const [eyedropperActive, setEyedropperActive] = useState(false);
  const [eyedropperFlight, setEyedropperFlight] = useState<EyedropperFlightEvent | null>(null);
  const eyedropperFlightIdRef = useRef(0);
  const pendingEyedropperFlightIdRef = useRef<number | null>(null);
  const [toolFlight, setToolFlight] = useState<ToolSwitchFlightEvent | null>(null);
  const toolFlightIdRef = useRef(0);
  const pendingToolFlightIdRef = useRef<number | null>(null);
  const [sheetOpenFlight, setSheetOpenFlight] = useState<SheetOpenFlightEvent | null>(null);
  const sheetOpenFlightRef = useRef<SheetOpenFlightEvent | null>(null);
  sheetOpenFlightRef.current = sheetOpenFlight;
  const sheetOpenFlightIdRef = useRef(0);
  const [canvasReadyArtworkId, setCanvasReadyArtworkId] = useState<string>('');
  const triggerSheetOpenFlight = useCallback((origin?: SheetOpenOrigin) => {
    if (!origin || !origin.imageUrl || origin.rect.width <= 0 || origin.rect.height <= 0) {
      return;
    }
    const nextId = sheetOpenFlightIdRef.current + 1;
    sheetOpenFlightIdRef.current = nextId;
    setSheetOpenFlight({ ...origin, id: nextId });
  }, []);
  const [colorPickerOpen, setColorPickerOpen] = useState(false);
  const [brushPickerOpen, setBrushPickerOpen] = useState(false);
  const [sheetModeOpen, setSheetModeOpen] = useState(false);
  const [dockArcDismissSeq, setDockArcDismissSeq] = useState(0);
  const sheetModeBtnRef = useRef<HTMLButtonElement | null>(null);
  const infoPanelBtnRef = useRef<HTMLButtonElement | null>(null);
  const [dockCollapsed, setDockCollapsed] = useState(false);
  const [dockAnchor, setDockAnchor] = useState<DockAnchor>(() => readStoredDockAnchor());
  const dockAnchorRef = useRef<DockAnchor>(dockAnchor);
  dockAnchorRef.current = dockAnchor;
  const [dockRect, setDockRect] = useState<ClampedDockRect | null>(null);
  const dockRectRef = useRef<ClampedDockRect | null>(null);
  dockRectRef.current = dockRect;
  const [summonedDockAnchor, setSummonedDockAnchor] = useState<DockAnchor | null>(null);
  const summonedDockAnchorRef = useRef<DockAnchor | null>(null);
  summonedDockAnchorRef.current = summonedDockAnchor;
  const lastPointerPosRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType === 'mouse' || e.pointerType === 'pen') {
        lastPointerPosRef.current = { x: e.clientX, y: e.clientY };
      }
    };
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    return () => window.removeEventListener('pointermove', onPointerMove);
  }, []);

  const returnSummonedDock = useCallback(() => {
    if (!summonedDockAnchorRef.current) return;
    summonedDockAnchorRef.current = null;
    setSummonedDockAnchor(null);
  }, []);

  const effectiveDockAnchor = summonedDockAnchor ?? dockAnchor;
  const effectiveDockCollapsed = summonedDockAnchor ? false : dockCollapsed;
  const [popoverAnchorPoint, setPopoverAnchorPoint] = useState<{ x: number; y: number } | null>(
    null,
  );
  const [canvasDisplayMetrics, setCanvasDisplayMetrics] = useState<{
    width: number;
    scale: number;
  }>({ width: 1200, scale: 0.6 });
  const [menuOpen, setMenuOpen] = useState(false);
  const [pagesQuickMenuOpen, setPagesQuickMenuOpen] = useState(false);
  const [pagesQuickHighlightIdx, setPagesQuickHighlightIdx] = useState<number | null>(null);
  const [pagesQuickAnchor, setPagesQuickAnchor] = useState<{ left: number; bottom: number } | null>(
    null,
  );
  const [recentCategoryUsage, setRecentCategoryUsage] = useState<CategoryRecencyMap>(() =>
    readRecentCategoryUsage(),
  );
  const pagesBtnRef = useRef<HTMLAnchorElement | null>(null);
  const pagesQuickMenuRef = useRef<HTMLDivElement | null>(null);
  const pagesQuickOpenRef = useRef(false);
  pagesQuickOpenRef.current = pagesQuickMenuOpen;
  const pagesQuickHighlightRef = useRef<number | null>(null);
  pagesQuickHighlightRef.current = pagesQuickHighlightIdx;
  const pagesQuickHoldTimerRef = useRef<number | null>(null);
  const pagesQuickPointerIdRef = useRef<number | null>(null);
  const pagesQuickStartPosRef = useRef<{ x: number; y: number } | null>(null);
  const pagesQuickOpenedByDragRef = useRef(false);
  const pagesQuickSuppressClickUntilRef = useRef(0);
  const pagesQuickListenersCleanupRef = useRef<(() => void) | null>(null);
  const [exportMenuAnchor, setExportMenuAnchor] = useState<PopoverAnchor | null>(null);
  const [infoPanelOpen, setInfoPanelOpen] = useState(false);
  const [infoPanelAnchorRect, setInfoPanelAnchorRect] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);

  const handleChangeDockAnchor = useCallback((next: DockAnchor) => {
    summonedDockAnchorRef.current = null;
    setSummonedDockAnchor(null);
    setDockAnchor(next);
    writeStoredDockAnchor(next);
  }, []);
  const [galleryOpen, setGalleryOpen] = useState(
    () =>
      typeof window !== 'undefined' &&
      parseAppRoute(window.location.pathname, window.location.search).view === 'pages',
  );
  const [guideOpen, setGuideOpen] = useState(
    () =>
      typeof window !== 'undefined' &&
      parseAppRoute(window.location.pathname, window.location.search).view === 'guide',
  );
  const [aboutOpen, setAboutOpen] = useState(() => {
    if (typeof window === 'undefined') return false;
    const view = parseAppRoute(window.location.pathname, window.location.search).view;
    return view === 'about' || view === 'credits';
  });
  const [aboutInitialSection, setAboutInitialSection] = useState<'credits' | undefined>(() =>
    typeof window !== 'undefined' &&
    parseAppRoute(window.location.pathname, window.location.search).view === 'credits'
      ? 'credits'
      : undefined,
  );
  const [betaOpen, setBetaOpen] = useState(
    () =>
      typeof window !== 'undefined' &&
      parseAppRoute(window.location.pathname, window.location.search).view === 'beta',
  );
  const [settingsOpen, setSettingsOpen] = useState(
    () =>
      typeof window !== 'undefined' &&
      parseAppRoute(window.location.pathname, window.location.search).view === 'settings',
  );
  const [inspectorOpen, setInspectorOpen] = useState(
    () =>
      typeof window !== 'undefined' &&
      parseAppRoute(window.location.pathname, window.location.search).view === 'inspector',
  );
  const [devLabOpen, setDevLabOpen] = useState(
    () =>
      import.meta.env.DEV &&
      typeof window !== 'undefined' &&
      parseAppRoute(window.location.pathname, window.location.search).view === 'dev',
  );
  const [devLabSection, setDevLabSection] = useState<DevLabSection>(() => {
    if (!import.meta.env.DEV || typeof window === 'undefined') return 'home';
    const route = parseAppRoute(window.location.pathname, window.location.search);
    return route.view === 'dev' ? route.section : 'home';
  });
  const [themePreference, setThemePreference] = useState<ThemePreference>(() =>
    readThemePreference(),
  );
  const isWeb = isWebBrowserRuntime();
  const galleryOpenRef = useRef(galleryOpen);
  galleryOpenRef.current = galleryOpen;
  const guideOpenRef = useRef(guideOpen);
  guideOpenRef.current = guideOpen;
  const aboutOpenRef = useRef(aboutOpen);
  aboutOpenRef.current = aboutOpen;
  const betaOpenRef = useRef(betaOpen);
  betaOpenRef.current = betaOpen;
  const settingsOpenRef = useRef(settingsOpen);
  settingsOpenRef.current = settingsOpen;
  const inspectorOpenRef = useRef(inspectorOpen);
  inspectorOpenRef.current = inspectorOpen;
  const devLabOpenRef = useRef(devLabOpen);
  devLabOpenRef.current = devLabOpen;
  const devLabPushedFromCanvasRef = useRef(false);
  const galleryPushedFromCanvasRef = useRef(false);
  const guidePushedFromCanvasRef = useRef(false);
  const aboutPushedFromCanvasRef = useRef(false);
  const betaPushedFromCanvasRef = useRef(false);
  const settingsPushedFromCanvasRef = useRef(false);
  const inspectorPushedFromCanvasRef = useRef(false);
  const artworkRef = useRef(artwork);
  artworkRef.current = artwork;
  const userInteractedRef = useRef(false);
  const customCategoriesRef = useRef(customCategories);
  customCategoriesRef.current = customCategories;
  const [galleryView, setGalleryView] = useState<GalleryViewState>(() => {
    try {
      const raw = localStorage.getItem('squirrel-coloring-gallery-view-v1');
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<GalleryViewState>;
        const tab = parsed.tab === 'saved' ? 'saved' : 'sheets';
        const savedLayout = parsed.savedLayout === 'collage' ? 'collage' : 'grid';
        const savedSort = normalizeSavedArtworkSort(parsed.savedSort);
        const sheetSort = normalizeSheetSortMode(parsed.sheetSort);
        return {
          tab,
          category: typeof parsed.category === 'string' && parsed.category ? parsed.category : 'all',
          searchQuery: typeof parsed.searchQuery === 'string' ? parsed.searchQuery : '',
          scrollTop: typeof parsed.scrollTop === 'number' && parsed.scrollTop >= 0 ? parsed.scrollTop : 0,
          savedLayout,
          savedSort,
          sheetSort,
        };
      }
    } catch {
      // Ignore storage read errors
    }
    return {
      tab: 'sheets',
      category: 'all',
      searchQuery: '',
      scrollTop: 0,
      savedLayout: 'grid',
      savedSort: 'opened',
      sheetSort: 'recent',
    };
  });
  const galleryViewRef = useRef(galleryView);
  galleryViewRef.current = galleryView;

  const updateGalleryView = useCallback((patch: Partial<GalleryViewState>) => {
    setGalleryView((prev) => {
      const next = { ...prev, ...patch };
      try {
        localStorage.setItem('squirrel-coloring-gallery-view-v1', JSON.stringify(next));
      } catch {
        // Ignore storage quota errors
      }
      if (patch.tab && galleryOpenRef.current) {
        pushAppRoute({ view: 'pages', tab: next.tab }, 'replace');
      }
      return next;
    });
  }, []);
  const [pencilOnly, setPencilOnly] = useState<boolean>(() => {
    const stored = readStoredPencilOnlyPreference();
    if (stored !== null) return stored;
    const win =
      typeof window !== 'undefined'
        ? (window as unknown as { __colorMeSystemPrefersPencilOnly?: boolean })
        : null;
    return Boolean(win?.__colorMeSystemPrefersPencilOnly);
  });
  const activeDockToolRef = useRef<DockToolId>(activeDockTool);
  activeDockToolRef.current = activeDockTool;
  const activeBrushRef = useRef<ConcreteStrokeTool>(activeBrush);
  activeBrushRef.current = activeBrush;
  const currentToolStateRef = useRef<StoredStudioToolState>({
    dockTool: activeDockTool,
    activeBrush,
    brushSettings,
    color,
    toolSizes,
    toolOpacities,
    guideOpacity,
    guideVisible,
    guideStrokeDelta,
    stayInLines,
    paintOverLines,
    dockSlots,
    activeSlotId: activeSlotId ?? undefined,
  });
  currentToolStateRef.current = {
    dockTool: activeDockTool,
    activeBrush,
    brushSettings,
    color,
    toolSizes,
    toolOpacities,
    guideOpacity,
    guideVisible,
    guideStrokeDelta,
    stayInLines,
    paintOverLines,
    dockSlots,
    activeSlotId: activeSlotId ?? undefined,
  };
  const previousDockToolRef = useRef<DockToolId>('pencil');
  const previousNonEraserToolRef = useRef<DockToolId>(
    activeDockTool === 'eraser' ? 'pencil' : activeDockTool,
  );

  // Install global Apple Pencil priority & tap-to-click bridge so resting a wrist on the
  // drawing area never suppresses Pencil taps on buttons or lets the wrist interfere with controls
  useEffect(() => penInteraction.install(), []);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(() => readSoundPreference());
  const [isReplaying, setIsReplaying] = useState(false);
  const [savingTemplate, setSavingTemplate] = useState(false);

  // Persist active tool, color, sizes, opacities, and mode onto SavedArtwork.toolState
  // (cross-device via PNG/protobuf) and keep a synchronous localStorage snapshot for instant reloads.
  useEffect(() => {
    if (!startupReady) return;
    const isBlank =
      !isNonEmptySheetLayer(artwork.baseSheet) &&
      !artwork.customSheetSvg &&
      isBlankSheetId(artwork.sheetId);
    const effectiveTrace = isBlank ? false : traceMode;
    const resolvedPalette =
      artwork.paletteColors.length > 0
        ? [...artwork.paletteColors]
        : getDefaultPaletteForSheet(artwork.sheetId);
    const nextToolState: StoredStudioToolState = {
      dockTool: activeDockTool,
      activeBrush,
      brushSettings,
      color,
      toolSizes,
      toolOpacities,
      paletteColors: resolvedPalette,
      traceMode: effectiveTrace,
      isBlankPage: isBlank,
      guideOpacity,
      guideVisible,
      guideStrokeDelta,
      stayInLines,
      paintOverLines,
      dockSlots,
      activeSlotId: activeSlotId ?? undefined,
    };
    const prefsKey = getStudioPrefsKey({
      id: artwork.id,
      sheetId: artwork.sheetId,
      hasEdits: artwork.operations.length > 0,
    });
    const needsProtoSync =
      artwork.operations.length > 0 &&
      (!isProtoToolStateEqual(artwork.toolState, nextToolState) ||
        artwork.traceMode !== effectiveTrace);

    if (needsProtoSync) {
      const nextUpdatedAtMs = Math.max(Date.now(), Number(artwork.updatedAtMs) + 1);
      writeStoredStudioToolState(prefsKey, {
        ...nextToolState,
        savedAtMs: nextUpdatedAtMs,
      });
      const withToolState = stampArtworkWrite(
        create(SavedArtworkSchema, {
          ...artwork,
          traceMode: effectiveTrace,
          toolState: buildProtoToolState(nextToolState),
          updatedAtMs: BigInt(nextUpdatedAtMs),
        }),
      );
      setArtwork(withToolState);
      persistArtworkRef.current?.(withToolState);
    } else {
      writeStoredStudioToolState(prefsKey, {
        ...nextToolState,
        savedAtMs:
          artwork.operations.length > 0 ? Number(artwork.updatedAtMs) || 0 : Date.now(),
      });
    }
  }, [
    startupReady,
    artwork,
    traceMode,
    activeDockTool,
    activeBrush,
    brushSettings,
    color,
    toolSizes,
    toolOpacities,
    guideOpacity,
    guideVisible,
    guideStrokeDelta,
    stayInLines,
    paintOverLines,
    dockSlots,
    activeSlotId,
  ]);

  const handleChangeTheme = useCallback((next: ThemePreference) => {
    setThemePreference(next);
    writeThemePreference(next);
    applyResolvedTheme(resolveTheme(next));
  }, []);

  useEffect(() => {
    applyResolvedTheme(resolveTheme(themePreference));
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mql = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => applyResolvedTheme(resolveTheme(themePreference));
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, [themePreference]);
  const [toast, setToast] = useState<{
    message: string;
    kind: 'info' | 'error';
    detail?: string;
    copied?: boolean;
  } | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<{
    title: string;
    message: string;
    confirmLabel: string;
    onConfirm: () => void;
  } | null>(null);

  const toastTimerRef = useRef<number | null>(null);
  const dismissToast = useCallback(() => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setToast(null);
  }, []);

  const showToast = useCallback((message: string, durationMs = 2200) => {
    setToast({ message, kind: 'info' });
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => setToast(null), durationMs);
  }, []);

  const showErrorToast = useCallback((report: AppErrorReport) => {
    const label = report.source === 'Error' ? report.summary : `${report.source}: ${report.summary}`;
    setToast({ message: label, kind: 'error', detail: report.detail, copied: false });
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => setToast(null), 9000);
  }, []);

  const copyErrorToastDetail = useCallback(() => {
    const detail = toast?.detail || toast?.message;
    if (!detail || typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return;
    void navigator.clipboard
      .writeText(detail)
      .then(() => {
        setToast((prev) => (prev && prev.kind === 'error' ? { ...prev, copied: true } : prev));
      })
      .catch(() => {
        // Ignore clipboard errors in restricted browsers
      });
  }, [toast]);

  useEffect(() => {
    return subscribeAppErrors(showErrorToast);
  }, [showErrorToast]);

  const refreshStorageLocation = useCallback(async () => {
    if (!isNativePngStorageAvailable()) return null;
    try {
      const loc = await getNativeStorageLocation();
      if (!loc) return null;
      const pendingDownloads = loc.pendingDownloads ?? getLastPendingCloudDownloads();
      const merged: NativeStorageLocation = {
        ...loc,
        ...(pendingDownloads > 0 ? { pendingDownloads } : {}),
      };
      setStorageLocation(merged);
      return merged;
    } catch {
      return null;
    }
  }, []);

  const refreshSavedList = useCallback(async () => {
    try {
      const items = await listArtworks();
      setSavedArtworks((prev) => {
        if (
          prev.length === items.length &&
          prev.every((p, idx) => {
            const n = items[idx];
            return (
              p.artwork.id === n.artwork.id &&
              p.artwork.updatedAtMs === n.artwork.updatedAtMs &&
              p.artwork.cursor === n.artwork.cursor &&
              p.artwork.operations.length === n.artwork.operations.length &&
              p.byteSize === n.byteSize &&
              p.pngFilename === n.pngFilename &&
              p.thumbnailDataUrl === n.thumbnailDataUrl &&
              p.needsPngSync === n.needsPngSync
            );
          })
        ) {
          return prev;
        }
        return items;
      });
      setSavedCountHint(items.length);
      writeSavedCountHint(items.length);
      if (isNativePngStorageAvailable()) {
        if (didLastNativeListFail()) {
          void refreshStorageLocation();
        } else {
          const pending = getLastPendingCloudDownloads();
          setStorageLocation((prev) => {
            if (!prev) return prev;
            const prevPending = prev.pendingDownloads ?? 0;
            if (prevPending === pending) return prev;
            return {
              isCustom: prev.isCustom,
              label: prev.label,
              available: prev.available,
              ...(pending > 0 ? { pendingDownloads: pending } : {}),
            };
          });
        }
      }
      return items;
    } catch {
      return [];
    } finally {
      setSavedArtworksLoaded(true);
    }
  }, [refreshStorageLocation]);

  const resolveBaseSheetForArtwork = useCallback(
    async (
      target: SavedArtwork,
      cats: CustomCategory[] = customCategoriesRef.current,
    ): Promise<SavedArtwork['baseSheet']> => {
      if (isNonEmptySheetLayer(target.baseSheet)) return target.baseSheet;
      const sheetId = target.sheetId;
      if (!target.customSheetSvg && isBlankSheetId(sheetId)) return undefined;

      const cached = getCachedLineArt(`sheet:${sheetId}`);
      if (cached) {
        return ensurePreparedBaseSheet(cached, sheetId);
      }

      const builtIn = getSheetById(sheetId, { includeScheduled: true });
      if (builtIn?.svgUrl) {
        try {
          if (isCompiledSheetUrl(builtIn.svgUrl)) {
            return await resolveSheetLayer(builtIn.svgUrl);
          }
          const spec = resolveLineArtCacheSpec({
            sheetId,
            sheetSvgUrl: builtIn.svgUrl,
            cropPreset: builtIn.cropPreset,
          });
          const prepared = await prepareLineArt(spec.cacheKey, spec.source);
          return ensurePreparedBaseSheet(prepared, sheetId);
        } catch {
          return undefined;
        }
      }

      if (target.customSheetSvg) {
        try {
          const spec = resolveLineArtCacheSpec({
            sheetId,
            customSheetSvg: target.customSheetSvg,
          });
          const prepared = await prepareLineArt(spec.cacheKey, spec.source);
          return ensurePreparedBaseSheet(prepared, sheetId);
        } catch {
          return undefined;
        }
      }

      for (const cat of cats) {
        const customSheet = cat.sheets.find((s) => s.id === sheetId);
        if (customSheet) {
          const asColoringSheet = customSheetToColoringSheet(cat, customSheet);
          try {
            if (isNonEmptySheetLayer(asColoringSheet.baseSheet)) {
              return asColoringSheet.baseSheet;
            }
            if (asColoringSheet.svgUrl && isCompiledSheetUrl(asColoringSheet.svgUrl)) {
              return await resolveSheetLayer(asColoringSheet.svgUrl);
            }
            const spec = resolveLineArtCacheSpec({
              sheetId,
              sheetBaseSheet: asColoringSheet.baseSheet,
              sheetSvgUrl: asColoringSheet.svgUrl,
              sheetInlineSvg: asColoringSheet.inlineSvg,
              cropPreset: asColoringSheet.cropPreset,
            });
            const prepared = await prepareLineArt(spec.cacheKey, spec.source);
            return ensurePreparedBaseSheet(prepared, sheetId);
          } catch {
            return undefined;
          }
        }
      }

      return undefined;
    },
    [],
  );

  const attachBaseSvgForPersistence = useCallback(
    async (
      target: SavedArtwork,
      cats: CustomCategory[] = customCategoriesRef.current,
    ): Promise<SavedArtwork> => {
      let next = target;
      if (!next.sheetCategory && !isBlankSheetId(next.sheetId)) {
        const canonicalId = resolveCanonicalSheetId(next.sheetId);
        let resolvedCat = getSheetById(canonicalId)?.category;
        if (!resolvedCat) {
          for (const cat of cats) {
            if (cat.sheets.some((s) => s.id === canonicalId || s.id === next.sheetId)) {
              resolvedCat = cat.id;
              break;
            }
          }
        }
        resolvedCat = resolvedCat ?? inferCategoryFromSheetId(canonicalId);
        if (resolvedCat) {
          next = create(SavedArtworkSchema, {
            ...next,
            sheetCategory: resolvedCat,
          });
        }
      }
      if (!needsBaseSheetBackfill(next)) return next;
      const baseSheet = await resolveBaseSheetForArtwork(next, cats);
      return withEmbeddedBaseSheet(next, baseSheet);
    },
    [resolveBaseSheetForArtwork],
  );

  const backfillSingleArtworkInBackground = useCallback(
    (target: SavedArtwork) => {
      if (!needsBaseSheetBackfill(target)) return;
      void resolveBaseSheetForArtwork(target)
        .then(async (baseSheet) => {
          if (!baseSheet) return false;
          const didWrite = await backfillArtworkBaseSheet(target.id, baseSheet);
          if (didWrite) {
            setArtwork((prev) =>
              prev.id === target.id && needsBaseSheetBackfill(prev)
                ? withEmbeddedBaseSheet(prev, baseSheet)
                : prev,
            );
          }
          return didWrite;
        })
        .catch(() => {
          // Ignore background backfill errors gracefully
        });
    },
    [resolveBaseSheetForArtwork],
  );

  const renderArtworkToEmbeddedPngBytes = useCallback(
    async (
      item: SavedArtwork,
      cats: CustomCategory[] = customCategoriesRef.current,
    ): Promise<{ artwork: SavedArtwork; pngBytes: Uint8Array }> => {
      let sheet = getSheetById(item.sheetId, { includeScheduled: true });
      if (!sheet) {
        for (const cat of cats) {
          const customSheet = cat.sheets.find((s) => s.id === item.sheetId);
          if (customSheet) {
            sheet = customSheetToColoringSheet(cat, customSheet);
            break;
          }
        }
      }
      const spec = resolveLineArtCacheSpec({
        sheetId: item.sheetId,
        baseSheet: item.baseSheet,
        sheetBaseSheet: sheet?.baseSheet,
        customSheetSvg: item.customSheetSvg,
        sheetSvgUrl: sheet?.svgUrl,
        sheetInlineSvg: sheet?.inlineSvg,
        cropPreset: sheet?.cropPreset,
        traceMode: item.traceMode,
      });
      const prepared = await prepareLineArt(spec.cacheKey, spec.source);
      const resolvedBaseSheet =
        !spec.isBlankPage && (!item.traceMode || Boolean(item.customSheetSvg))
          ? ensurePreparedBaseSheet(prepared, item.sheetId)
          : undefined;
      const enriched = withEmbeddedBaseSheet(item, resolvedBaseSheet);
      const snapshotSheetKey = enriched.sheetId ? `sheet:${enriched.sheetId}` : spec.cacheKey;
      const canvas = await renderArtworkPreviewCanvasAsync(
        prepared,
        enriched.operations,
        enriched.cursor,
        1600,
        enriched.traceMode,
        {
          maskKey: spec.cacheKey,
          persistSnapshot: enriched.id
            ? { artworkId: enriched.id, sheetKey: snapshotSheetKey }
            : undefined,
        },
      );
      if (!canvas) {
        throw new Error('Artwork preview render aborted');
      }
      try {
        const rawBlob = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob((b) => resolve(b), 'image/png'),
        );
        const rawPngBytes = rawBlob
          ? new Uint8Array(await rawBlob.arrayBuffer())
          : dataUrlToUint8Array(canvas.toDataURL('image/png'));
        const embeddedPng = await embedArtworkInPng(rawPngBytes, enriched);
        return { artwork: enriched, pngBytes: embeddedPng };
      } finally {
        canvas.width = 0;
        canvas.height = 0;
      }
    },
    [],
  );

  const scheduleBackgroundMigrations = useCallback(
    (
      items: SavedArtworkListItem[],
      cats: CustomCategory[],
      isStillActive: () => boolean,
    ) => {
      const migrationCtx = {
        items,
        customCategories: cats,
        isStillActive,
        getCurrentArtwork: () => artworkRef.current,
        resolveBaseSheet: resolveBaseSheetForArtwork,
        renderArtworkToEmbeddedPngBytes,
        onArtworkMigrated: (artworkId: string, baseSheet?: SavedArtwork['baseSheet']) => {
          setArtwork((prev) => {
            if (prev.id !== artworkId) return prev;
            if (needsBaseSheetBackfill(prev)) {
              return withEmbeddedBaseSheet(prev, baseSheet);
            }
            if (isNonEmptySheetLayer(baseSheet)) {
              return create(SavedArtworkSchema, {
                ...prev,
                baseSheet,
                customSheetSvg: '',
              });
            }
            return prev;
          });
        },
        onCustomCategoriesUpdated: (nextCategories: CustomCategory[]) => {
          setCustomCategories(nextCategories);
        },
        onRefreshSavedList: refreshSavedList,
      };
      void runBackgroundMigrations(migrationCtx).finally(() => {
        if (!isStillActive()) return;
        void runBackgroundSnapshotPrimer({
          items: migrationCtx.items,
          customCategories: migrationCtx.customCategories,
          isStillActive,
          getCurrentArtwork: () => artworkRef.current,
          isUserBusy: () =>
            Boolean(
              canvasRef.current?.isDrawingActive() ||
                canvasRef.current?.isRenderActive() ||
                sheetOpenFlightRef.current !== null,
            ),
        });
      });
    },
    [resolveBaseSheetForArtwork, renderArtworkToEmbeddedPngBytes, refreshSavedList],
  );

  const applyRestoredSavedArtwork = useCallback(
    (target: SavedArtwork, options?: { markOpened?: boolean }) => {
      const shouldMarkOpened = options?.markOpened ?? true;
      const latest = shouldMarkOpened ? stampArtworkRead(target) : target;
      if (shouldMarkOpened) {
        void touchArtworkRead(latest).catch(() => {
          // Ignore private browsing quota errors gracefully
        });
      }
      backfillSingleArtworkInBackground(latest);
      const resolvedPalette =
        latest.paletteColors.length > 0
          ? latest.paletteColors
          : getDefaultPaletteForSheet(latest.sheetId);
      setArtwork(latest);
      writeLastOpened({ kind: 'saved', artworkId: latest.id });
      const localStored = readStoredStudioToolState(
        getStudioPrefsKey({
          id: latest.id,
          sheetId: latest.sheetId,
          hasEdits: latest.operations.length > 0,
        }),
      );
      const stored = pickFreshestToolState(latest.toolState, latest.updatedAtMs, localStored);
      const isBlankSaved =
        !isNonEmptySheetLayer(latest.baseSheet) &&
        !latest.customSheetSvg &&
        isBlankSheetId(latest.sheetId);
      const effectiveTrace = isBlankSaved
        ? false
        : pickFreshestTraceMode(latest.traceMode, latest.updatedAtMs, localStored);
      const restored = resolveRestoredToolAndColor({
        palette: resolvedPalette,
        fallbackTool: isBlankSaved || effectiveTrace ? 'pencil' : 'fill',
        fallbackColor: effectiveTrace
          ? TRACE_DEFAULT_COLOR
          : (resolvedPalette[0] ?? DEFAULT_SHEET_PALETTE[0]),
        fallbackSwatchIndex: effectiveTrace ? null : resolvedPalette.length > 0 ? 0 : null,
        stored,
      });
      setTraceMode(effectiveTrace);
      setGuideOpacity(stored?.guideOpacity ?? DEFAULT_GUIDE_OPACITY);
      setGuideVisible(stored?.guideVisible ?? DEFAULT_GUIDE_VISIBLE);
      setGuideStrokeDelta(stored?.guideStrokeDelta ?? DEFAULT_GUIDE_STROKE_DELTA);
      setStayInLines(stored?.stayInLines ?? DEFAULT_STAY_IN_LINES);
      setPaintOverLines(stored?.paintOverLines ?? DEFAULT_PAINT_OVER_LINES);
      setActiveDockTool(restored.dockTool);
      setColor(restored.color);
      setSelectedSwatchIndex(restored.selectedSwatchIndex);
      const restoredBrush = resolveRestoredActiveBrush(
        stored,
        restored.dockTool,
        isBlankSaved || effectiveTrace ? StrokeTool.PENCIL : StrokeTool.MARKER,
      );
      setActiveBrush(restoredBrush);
      if (stored) {
        setBrushSettings(resolveFullBrushSettings(stored));
        setFillOpacity(stored.toolOpacities.fill);
      }
      const nextPalette = resolveRestoredDockPalette({
        savedSlots: stored?.dockSlots,
        savedActiveSlotId: stored?.activeSlotId,
        paletteColors: resolvedPalette,
        dockTool: restored.dockTool,
        activeBrush: restoredBrush,
        color: restored.color,
      });
      setDockSlots(nextPalette.slots);
      setActiveSlotId(nextPalette.activeSlotId);
    },
    [backfillSingleArtworkInBackground],
  );

  const applyRestoredFreshSheet = useCallback(
    (
      sheet: ColoringSheet,
      wantsTrace: boolean,
      inlineSvg?: string,
      extractedPalette?: string[],
      baseSheetOverride?: SavedArtwork['baseSheet'],
    ) => {
      const sheetPalette =
        extractedPalette && extractedPalette.length >= 2
          ? extractedPalette.slice(0, 6)
          : sheet.suggestedColors && sheet.suggestedColors.length > 0
            ? sheet.suggestedColors.slice(0, 6)
            : getDefaultPaletteForSheet(sheet.id);
      const effectiveBaseSheet = baseSheetOverride ?? sheet.baseSheet;
      const fresh = createNewArtwork({
        sheetId: sheet.id,
        sheetTitle: sheet.title,
        baseSheet: effectiveBaseSheet,
        customSheetSvg: isNonEmptySheetLayer(effectiveBaseSheet) ? undefined : inlineSvg,
        traceMode: wantsTrace,
        paletteColors: sheetPalette,
      });
      setArtwork(fresh);
      writeLastOpened({ kind: 'sheet', sheetId: sheet.id, traceMode: wantsTrace });
      const stored = readStoredStudioToolState(`sheet:${sheet.id}`);
      const restored = resolveRestoredToolAndColor({
        palette: sheetPalette,
        fallbackTool: wantsTrace ? 'pencil' : 'fill',
        fallbackColor: wantsTrace
          ? TRACE_DEFAULT_COLOR
          : (sheetPalette[0] ?? DEFAULT_SHEET_PALETTE[0]),
        fallbackSwatchIndex: wantsTrace ? null : sheetPalette.length > 0 ? 0 : null,
        stored,
      });
      setTraceMode(wantsTrace);
      setGuideOpacity(stored?.guideOpacity ?? DEFAULT_GUIDE_OPACITY);
      setGuideVisible(stored?.guideVisible ?? DEFAULT_GUIDE_VISIBLE);
      setGuideStrokeDelta(stored?.guideStrokeDelta ?? DEFAULT_GUIDE_STROKE_DELTA);
      setStayInLines(stored?.stayInLines ?? DEFAULT_STAY_IN_LINES);
      setPaintOverLines(stored?.paintOverLines ?? DEFAULT_PAINT_OVER_LINES);
      setActiveDockTool(restored.dockTool);
      setColor(restored.color);
      setSelectedSwatchIndex(restored.selectedSwatchIndex);
      const restoredBrush = resolveRestoredActiveBrush(
        stored,
        restored.dockTool,
        wantsTrace ? StrokeTool.PENCIL : StrokeTool.MARKER,
      );
      setActiveBrush(restoredBrush);
      if (stored) {
        setBrushSettings(resolveFullBrushSettings(stored));
        setFillOpacity(stored.toolOpacities.fill);
      }
      const nextPalette = resolveRestoredDockPalette({
        savedSlots: stored?.dockSlots,
        savedActiveSlotId: stored?.activeSlotId,
        paletteColors: sheetPalette,
        dockTool: restored.dockTool,
        activeBrush: restoredBrush,
        color: restored.color,
      });
      setDockSlots(nextPalette.slots);
      setActiveSlotId(nextPalette.activeSlotId);
    },
    [],
  );

  const openSheetByIdNoHistory = useCallback(
    async (
      sheetId: string,
      wantsTrace: boolean,
      cats: CustomCategory[],
      isStillActive: () => boolean,
    ): Promise<boolean> => {
      if (isBlankSheetId(sheetId)) {
        const blankPalette = getDefaultPaletteForSheet(BLANK_SHEET_ID);
        setArtwork(
          createNewArtwork({
            sheetId: BLANK_SHEET_ID,
            sheetTitle: BLANK_SHEET.title,
            traceMode: false,
            paletteColors: blankPalette,
          }),
        );
        writeLastOpened({ kind: 'sheet', sheetId: BLANK_SHEET_ID, traceMode: false });
        setTraceMode(false);
        const stored = readStoredStudioToolState(`sheet:${BLANK_SHEET_ID}`);
        const restored = resolveRestoredToolAndColor({
          palette: blankPalette,
          fallbackTool: 'pencil',
          fallbackColor: blankPalette[0] ?? DEFAULT_SHEET_PALETTE[0],
          fallbackSwatchIndex: blankPalette.length > 0 ? 0 : null,
          stored,
        });
        setActiveDockTool(restored.dockTool);
        setColor(restored.color);
        setSelectedSwatchIndex(restored.selectedSwatchIndex);
        const restoredBrush = resolveRestoredActiveBrush(stored, restored.dockTool, StrokeTool.PENCIL);
        setActiveBrush(restoredBrush);
        if (stored) {
          setBrushSettings(resolveFullBrushSettings(stored));
          setFillOpacity(stored.toolOpacities.fill);
        }
        const nextPalette = resolveRestoredDockPalette({
          savedSlots: stored?.dockSlots,
          savedActiveSlotId: stored?.activeSlotId,
          paletteColors: blankPalette,
          dockTool: restored.dockTool,
          activeBrush: restoredBrush,
          color: restored.color,
        });
        setDockSlots(nextPalette.slots);
        setActiveSlotId(nextPalette.activeSlotId);
        return true;
      }

      const builtIn = getSheetById(sheetId);
      if (builtIn) {
        if (/^https?:\/\//i.test(builtIn.svgUrl)) {
          try {
            const { svg, suggestedColors } = await fetchRemoteSheetAsLineArt(
              builtIn.svgUrl,
              builtIn.cropPreset,
            );
            if (!isStillActive()) return true;
            applyRestoredFreshSheet(builtIn, wantsTrace, svg, suggestedColors);
          } catch {
            if (isStillActive()) applyRestoredFreshSheet(builtIn, wantsTrace);
          }
        } else {
          applyRestoredFreshSheet(builtIn, wantsTrace);
        }
        return true;
      }

      for (const cat of cats) {
        const customSheet = cat.sheets.find((s) => s.id === sheetId);
        if (customSheet) {
          const asColoringSheet = customSheetToColoringSheet(cat, customSheet);
          if (isNonEmptySheetLayer(asColoringSheet.baseSheet)) {
            applyRestoredFreshSheet(
              asColoringSheet,
              wantsTrace,
              undefined,
              undefined,
              asColoringSheet.baseSheet,
            );
            return true;
          }
          if (asColoringSheet.inlineSvg) {
            applyRestoredFreshSheet(asColoringSheet, wantsTrace, asColoringSheet.inlineSvg);
            return true;
          }
          if (/^https?:\/\//i.test(asColoringSheet.svgUrl)) {
            try {
              const { svg, suggestedColors } = await fetchRemoteSheetAsLineArt(
                asColoringSheet.svgUrl,
                asColoringSheet.cropPreset,
              );
              if (!isStillActive()) return true;
              applyRestoredFreshSheet(asColoringSheet, wantsTrace, svg, suggestedColors);
            } catch {
              // Keep existing canvas state on remote fetch error
            }
            return true;
          }
        }
      }

      return false;
    },
    [applyRestoredFreshSheet],
  );

  useEffect(() => {
    let active = true;

    const hydrateStartup = async () => {
      const initialRoute = parseAppRoute(window.location.pathname, window.location.search);
      syncDocumentCanonical(initialRoute);
      const initialLastOpened = readLastOpened();

      const restoreRouteIfNotOverlay = (route: AppRoute) => {
        if (
          initialRoute.view !== 'pages' &&
          initialRoute.view !== 'guide' &&
          initialRoute.view !== 'credits' &&
          initialRoute.view !== 'about' &&
          initialRoute.view !== 'settings' &&
          initialRoute.view !== 'inspector' &&
          initialRoute.view !== 'beta' &&
          initialRoute.view !== 'dev'
        ) {
          pushAppRoute(route, 'replace');
        }
      };

      if (initialRoute.view === 'pages') {
        galleryPushedFromCanvasRef.current = false;
        setGalleryView((prev) => ({ ...prev, tab: initialRoute.tab }));
        setGalleryOpen(true);
      } else if (initialRoute.view === 'guide') {
        guidePushedFromCanvasRef.current = false;
        setGuideOpen(true);
      } else if (initialRoute.view === 'credits') {
        aboutPushedFromCanvasRef.current = false;
        setAboutInitialSection('credits');
        setAboutOpen(true);
      } else if (initialRoute.view === 'about') {
        aboutPushedFromCanvasRef.current = false;
        setAboutInitialSection(undefined);
        setAboutOpen(true);
      } else if (initialRoute.view === 'settings') {
        settingsPushedFromCanvasRef.current = false;
        setSettingsOpen(true);
      } else if (initialRoute.view === 'inspector') {
        inspectorPushedFromCanvasRef.current = false;
        setInspectorOpen(true);
      } else if (import.meta.env.DEV && initialRoute.view === 'dev') {
        devLabPushedFromCanvasRef.current = false;
        setDevLabSection(initialRoute.section);
        setDevLabOpen(true);
      }

      // Fast path 1: Local sheet was already hydrated synchronously on Frame 0.
      // Never clobber Trace toggles or strokes made while My Book loads in the background.
      const sheetLoadedSync =
        initialStartup.ready &&
        ((initialRoute.view === 'sheet' && artworkRef.current.sheetId === initialRoute.sheetId) ||
          (initialRoute.view === 'home' &&
            initialLastOpened?.kind === 'sheet' &&
            artworkRef.current.sheetId === initialLastOpened.sheetId));

      if (sheetLoadedSync) {
        const curr = artworkRef.current;
        if (curr.operations.length === 0) {
          const effectiveTrace = isBlankSheetId(curr.sheetId) ? false : curr.traceMode;
          writeLastOpened({ kind: 'sheet', sheetId: curr.sheetId, traceMode: effectiveTrace });
          restoreRouteIfNotOverlay({
            view: 'sheet',
            sheetId: curr.sheetId,
            traceMode: effectiveTrace,
          });
        }
        const [items, cats] = await Promise.all([
          refreshSavedList(),
          listCustomCategories().catch(() => [] as CustomCategory[]),
        ]);
        if (!active) return;
        setCustomCategories(cats);
        setCustomCategoriesLoaded(true);
        scheduleBackgroundMigrations(items, cats, () => active);
        return;
      }

      // Fast path 2: Load the single target saved drawing directly (O(1)) before scanning all of My Book.
      let fastOpenedArtwork: SavedArtwork | null = null;
      const fastTargetId =
        initialRoute.view === 'drawing'
          ? initialRoute.artworkId
          : initialRoute.view !== 'sheet' && initialLastOpened?.kind === 'saved'
            ? initialLastOpened.artworkId
            : null;

      if (fastTargetId) {
        const fastArt = await loadArtworkFast(fastTargetId);
        if (!active) return;
        if (fastArt && !userInteractedRef.current) {
          fastOpenedArtwork = fastArt;
          applyRestoredSavedArtwork(fastArt);
          restoreRouteIfNotOverlay({ view: 'drawing', artworkId: fastArt.id });
          setStartupReady(true);
        }
      }

      const [items, cats] = await Promise.all([
        refreshSavedList(),
        listCustomCategories().catch(() => [] as CustomCategory[]),
      ]);
      if (!active) return;
      setCustomCategories(cats);
      setCustomCategoriesLoaded(true);
      scheduleBackgroundMigrations(items, cats, () => active);

      if (fastOpenedArtwork) {
        // Reconcile only if an external disk edit (e.g. Files app / iCloud) is strictly newer
        // and the user has not interacted yet.
        if (!userInteractedRef.current && artworkRef.current.id === fastOpenedArtwork.id) {
          const match = items.find((item) => item.artwork.id === fastOpenedArtwork!.id);
          if (match && isJournalNewerThanPng(match.artwork, fastOpenedArtwork)) {
            applyRestoredSavedArtwork(match.artwork);
          }
        }
        return;
      }

      if (userInteractedRef.current) {
        return;
      }

      // Direct deep links take priority over lastOpened
      if (initialRoute.view === 'drawing') {
        const match = items.find((item) => item.artwork.id === initialRoute.artworkId);
        if (match) {
          applyRestoredSavedArtwork(match.artwork);
          pushAppRoute({ view: 'drawing', artworkId: match.artwork.id }, 'replace');
          return;
        }
      } else if (initialRoute.view === 'sheet') {
        if (
          await openSheetByIdNoHistory(
            initialRoute.sheetId,
            Boolean(initialRoute.traceMode),
            cats,
            () => active && !userInteractedRef.current,
          )
        ) {
          if (!active || userInteractedRef.current) return;
          pushAppRoute(initialRoute, 'replace');
          return;
        }
      }

      const lastOpened = readLastOpened();
      if (lastOpened?.kind === 'saved') {
        const match = items.find((item) => item.artwork.id === lastOpened.artworkId);
        if (match) {
          applyRestoredSavedArtwork(match.artwork);
          restoreRouteIfNotOverlay({ view: 'drawing', artworkId: match.artwork.id });
          return;
        }
      } else if (lastOpened?.kind === 'sheet') {
        if (
          await openSheetByIdNoHistory(
            lastOpened.sheetId,
            Boolean(lastOpened.traceMode),
            cats,
            () => active && !userInteractedRef.current,
          )
        ) {
          if (!active || userInteractedRef.current) return;
          restoreRouteIfNotOverlay({
            view: 'sheet',
            sheetId: lastOpened.sheetId,
            traceMode: lastOpened.traceMode,
          });
          return;
        }
      }

      if (items.length > 0) {
        const fallback = sortSavedArtworks(items, 'opened')[0]?.artwork ?? items[0].artwork;
        applyRestoredSavedArtwork(fallback, { markOpened: !galleryOpenRef.current });
        restoreRouteIfNotOverlay({ view: 'drawing', artworkId: fallback.id });
      } else {
        restoreRouteIfNotOverlay({ view: 'sheet', sheetId: DEFAULT_SHEET.id, traceMode: false });
      }
    };

    void hydrateStartup()
      .catch((err) => {
        reportAppError('Startup', err);
      })
      .finally(() => {
        if (active) {
          setCustomCategoriesLoaded(true);
          setStartupReady(true);
        }
      });

    return () => {
      active = false;
    };
  }, [
    refreshSavedList,
    applyRestoredSavedArtwork,
    openSheetByIdNoHistory,
    scheduleBackgroundMigrations,
    initialStartup.ready,
  ]);

  // Two-tier persistence:
  // 1) Fast IndexedDB stroke journal (420ms debounce) so 120Hz Apple Pencil drawing never stalls
  // 2) Canonical self-contained PNG file (2400ms idle debounce, page switch, gallery open, backgrounding)
  // Per-artwork-ID maps ensure rapid page switches never clobber an unawaited flush for the previous page.
  const saveTimerRef = useRef<number | null>(null);
  const pendingSavesRef = useRef<Map<string, SavedArtwork>>(new Map());
  const pngFlushTimerRef = useRef<number | null>(null);
  const pendingPngsRef = useRef<Map<string, SavedArtwork>>(new Map());

  const cancelPendingSaves = useCallback((onlyArtworkId?: string) => {
    if (onlyArtworkId) {
      pendingSavesRef.current.delete(onlyArtworkId);
      pendingPngsRef.current.delete(onlyArtworkId);
      if (pendingSavesRef.current.size === 0 && saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      if (pendingPngsRef.current.size === 0 && pngFlushTimerRef.current !== null) {
        window.clearTimeout(pngFlushTimerRef.current);
        pngFlushTimerRef.current = null;
      }
      return;
    }
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (pngFlushTimerRef.current !== null) {
      window.clearTimeout(pngFlushTimerRef.current);
      pngFlushTimerRef.current = null;
    }
    pendingSavesRef.current.clear();
    pendingPngsRef.current.clear();
  }, []);

  const lastSaveAlertAtRef = useRef(0);
  const notifySaveFailure = useCallback(
    (err: unknown) => {
      const now = Date.now();
      if (now - lastSaveAlertAtRef.current < 15_000) return;
      lastSaveAlertAtRef.current = now;
      const isQuota =
        (err instanceof DOMException &&
          (err.name === 'QuotaExceededError' || err.code === 22 || err.code === 1014)) ||
        (err instanceof Error &&
          (err.name === 'QuotaExceededError' ||
            /quota|storage.*full|no space|enospc|disk full/i.test(err.message)));
      reportAppError(isQuota ? t('toasts.storageFull') : t('toasts.saveFailed'), err);
    },
    [t],
  );

  const flushPendingPng = useCallback(
    async (options?: { force?: boolean; preCapturedLiveBlobs?: Map<string, Promise<Blob | null>> }) => {
      if (pngFlushTimerRef.current !== null) {
        window.clearTimeout(pngFlushTimerRef.current);
        pngFlushTimerRef.current = null;
      }
      if (pendingPngsRef.current.size === 0) return;
      if (
        !options?.force &&
        (canvasRef.current?.isDrawingActive() || canvasRef.current?.isRenderActive())
      ) {
        pngFlushTimerRef.current = window.setTimeout(() => {
          pngFlushTimerRef.current = null;
          void flushPendingPng();
        }, 1500);
        return;
      }
      const batch = Array.from(pendingPngsRef.current.values());
      pendingPngsRef.current.clear();

      // Start live canvas GPU capture synchronously before any await so switching artworks
      // immediately after flushPendingSave still hits the fast live-canvas path.
      const capturedEntries = batch.map((target) => {
        const startDeleteEpoch = getArtworkDeleteEpoch(target.id);
        const liveBlobPromise =
          options?.preCapturedLiveBlobs?.get(target.id) ??
          canvasRef.current?.capturePngBlob(target.id, target.cursor, {
            hideTraceGuide: target.traceMode,
          }) ??
          Promise.resolve(null);
        return { target, startDeleteEpoch, liveBlobPromise };
      });

      await Promise.all(
        capturedEntries.map(async ({ target, startDeleteEpoch, liveBlobPromise }) => {
          try {
            const [toStore, liveBlob] = await Promise.all([
              attachBaseSvgForPersistence(target),
              liveBlobPromise,
            ]);
            if (getArtworkDeleteEpoch(target.id) !== startDeleteEpoch) return;
            if (liveBlob) {
              const rawBytes = new Uint8Array(await liveBlob.arrayBuffer());
              const embedded = await embedArtworkInPng(rawBytes, toStore);
              if (getArtworkDeleteEpoch(target.id) !== startDeleteEpoch) return;
              await saveArtworkPngFile(toStore, embedded);
            } else {
              const { artwork: enriched, pngBytes } = await renderArtworkToEmbeddedPngBytes(toStore);
              if (getArtworkDeleteEpoch(target.id) !== startDeleteEpoch) return;
              await saveArtworkPngFile(enriched, pngBytes);
            }
          } catch (err) {
            // Keep the fast IndexedDB journal intact so nothing is lost; migration retries later
            notifySaveFailure(err);
            if (isNativePngStorageAvailable()) {
              void refreshStorageLocation();
            }
          }
        }),
      );
    },
    [
      attachBaseSvgForPersistence,
      notifySaveFailure,
      renderArtworkToEmbeddedPngBytes,
      refreshStorageLocation,
    ],
  );

  const flushPendingSave = useCallback(
    async (options?: { includePng?: boolean }) => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      // Capture live PNG blobs BEFORE awaiting journal writes so rapid page switches
      // still read pixels from the outgoing live canvas before setArtwork swaps it.
      const preCapturedLiveBlobs = new Map<string, Promise<Blob | null>>();
      if (options?.includePng && pendingPngsRef.current.size > 0) {
        for (const target of pendingPngsRef.current.values()) {
          const blobPromise = canvasRef.current?.capturePngBlob(target.id, target.cursor, {
            hideTraceGuide: target.traceMode,
          });
          if (blobPromise) {
            preCapturedLiveBlobs.set(target.id, blobPromise);
          }
        }
      }

      if (pendingSavesRef.current.size > 0) {
        if (!options?.includePng && canvasRef.current?.isDrawingActive()) {
          saveTimerRef.current = window.setTimeout(() => {
            saveTimerRef.current = null;
            void flushPendingSave();
          }, 500);
          return;
        }
        const batch = Array.from(pendingSavesRef.current.values());
        pendingSavesRef.current.clear();

        // Capture synchronous thumbnails & live painted coverage before awaiting async SVG backfill
        const preparedBatch = batch.map((pending) => {
          const measuredCoverage = canvasRef.current?.measurePaintCoveragePct(pending.id) ?? null;
          const encodedCoverage =
            measuredCoverage !== null ? encodePaintCoveragePct(measuredCoverage) : 0;
          const reconciledStatus =
            measuredCoverage !== null && encodedCoverage !== pending.paintCoveragePct
              ? reconcileCompletionStatusOnCoverageChange(pending, measuredCoverage)
              : pending.completionStatus;
          const coverageChanged = encodedCoverage > 0 && pending.paintCoveragePct !== encodedCoverage;
          const statusChanged = reconciledStatus !== pending.completionStatus;
          const withCoverage =
            coverageChanged || statusChanged
              ? create(SavedArtworkSchema, {
                  ...pending,
                  paintCoveragePct: coverageChanged ? encodedCoverage : pending.paintCoveragePct,
                  completionStatus: reconciledStatus,
                })
              : pending;
          if ((coverageChanged || statusChanged) && pendingPngsRef.current.has(pending.id)) {
            const queuedPng = pendingPngsRef.current.get(pending.id);
            if (queuedPng) {
              pendingPngsRef.current.set(
                pending.id,
                create(SavedArtworkSchema, {
                  ...queuedPng,
                  paintCoveragePct: coverageChanged ? encodedCoverage : queuedPng.paintCoveragePct,
                  completionStatus: statusChanged ? reconciledStatus : queuedPng.completionStatus,
                }),
              );
            }
          }
          if (
            (coverageChanged || statusChanged) &&
            artworkRef.current.id === pending.id &&
            (artworkRef.current.paintCoveragePct !== withCoverage.paintCoveragePct ||
              artworkRef.current.completionStatus !== withCoverage.completionStatus)
          ) {
            const syncedActive = create(SavedArtworkSchema, {
              ...artworkRef.current,
              paintCoveragePct: coverageChanged
                ? encodedCoverage
                : artworkRef.current.paintCoveragePct,
              completionStatus: statusChanged
                ? reconciledStatus
                : artworkRef.current.completionStatus,
            });
            artworkRef.current = syncedActive;
            setArtwork((prev) =>
              prev.id === pending.id
                ? create(SavedArtworkSchema, {
                    ...prev,
                    paintCoveragePct: coverageChanged ? encodedCoverage : prev.paintCoveragePct,
                    completionStatus: statusChanged ? reconciledStatus : prev.completionStatus,
                  })
                : prev,
            );
            setSavedArtworks((prev) =>
              prev.map((entry) =>
                entry.artwork.id === pending.id
                  ? {
                      ...entry,
                      artwork: create(SavedArtworkSchema, {
                        ...entry.artwork,
                        paintCoveragePct: coverageChanged
                          ? encodedCoverage
                          : entry.artwork.paintCoveragePct,
                        completionStatus: statusChanged
                          ? reconciledStatus
                          : entry.artwork.completionStatus,
                      }),
                    }
                  : entry,
              ),
            );
          }
          return {
            pending: withCoverage,
            startDeleteEpoch: getArtworkDeleteEpoch(pending.id),
            thumbnailDataUrl: options?.includePng
              ? (canvasRef.current?.captureThumbnailDataUrl(pending.id, 720) ?? undefined)
              : undefined,
          };
        });

        await Promise.all(
          preparedBatch.map(async ({ pending, startDeleteEpoch, thumbnailDataUrl }) => {
            try {
              const toStore = await attachBaseSvgForPersistence(pending);
              if (getArtworkDeleteEpoch(pending.id) !== startDeleteEpoch) return;
              await saveArtwork(toStore, { thumbnailDataUrl, skipWriteStamp: true });
            } catch (err) {
              notifySaveFailure(err);
            }
          }),
        );
      }
      if (options?.includePng) {
        await flushPendingPng({ force: true, preCapturedLiveBlobs });
      }
    },
    [attachBaseSvgForPersistence, flushPendingPng, notifySaveFailure],
  );

  const persistArtworkRef = useRef<((next: SavedArtwork, immediate?: boolean) => Promise<void>) | null>(
    null,
  );

  const persistArtwork = useCallback(
    (next: SavedArtwork, immediate = false): Promise<void> => {
      const currentTool = currentToolStateRef.current;
      const enrichedNext = isProtoToolStateEqual(next.toolState, currentTool)
        ? next
        : create(SavedArtworkSchema, {
            ...next,
            toolState: buildProtoToolState(currentTool),
          });
      pendingSavesRef.current.set(enrichedNext.id, enrichedNext);
      pendingPngsRef.current.set(enrichedNext.id, enrichedNext);
      recordArtworkOpened(enrichedNext.id);
      writeLastOpened({ kind: 'saved', artworkId: enrichedNext.id });
      const targetPath = `/drawing/${encodeURIComponent(enrichedNext.id)}`;
      if (
        !galleryOpenRef.current &&
        !guideOpenRef.current &&
        !aboutOpenRef.current &&
        !betaOpenRef.current &&
        !settingsOpenRef.current &&
        !inspectorOpenRef.current &&
        (typeof window === 'undefined' || window.location.pathname !== targetPath)
      ) {
        pushAppRoute({ view: 'drawing', artworkId: enrichedNext.id }, 'replace');
      }

      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      if (pngFlushTimerRef.current !== null) {
        window.clearTimeout(pngFlushTimerRef.current);
        pngFlushTimerRef.current = null;
      }

      if (immediate) {
        return flushPendingSave({ includePng: true });
      }
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        void flushPendingSave();
      }, 420);
      pngFlushTimerRef.current = window.setTimeout(() => {
        pngFlushTimerRef.current = null;
        void flushPendingPng();
      }, 2400);
      return Promise.resolve();
    },
    [flushPendingSave, flushPendingPng],
  );
  persistArtworkRef.current = persistArtwork;

  useEffect(() => {
    void refreshStorageLocation();
  }, [refreshStorageLocation]);

  useEffect(() => {
    const pending = storageLocation?.pendingDownloads ?? 0;
    if (pending <= 0) {
      cloudPollAttemptsRef.current = 0;
      return;
    }
    let cancelled = false;
    let timerId: number | null = null;
    const scheduleNext = () => {
      if (cancelled || cloudPollAttemptsRef.current >= 8) return;
      timerId = window.setTimeout(() => {
        if (cancelled) return;
        cloudPollAttemptsRef.current += 1;
        void refreshSavedList().finally(() => {
          if (!cancelled && (storageLocationRef.current?.pendingDownloads ?? 0) > 0) {
            scheduleNext();
          }
        });
      }, 2500);
    };
    scheduleNext();
    return () => {
      cancelled = true;
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [storageLocation?.pendingDownloads, refreshSavedList]);

  useEffect(() => {
    let lastResumeSyncAt = 0;
    const syncAfterResume = () => {
      const now = performance.now();
      if (now - lastResumeSyncAt < 400) return;
      lastResumeSyncAt = now;
      // Pick up any PNG files added or removed via Files app / cloud folder while backgrounded
      void (async () => {
        const loc = await refreshStorageLocation();
        const items = await refreshSavedList();
        if (loc?.available !== false) {
          scheduleBackgroundMigrations(items, customCategoriesRef.current, () => true);
        }
      })();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        void flushPendingSave({ includePng: true });
      } else if (document.visibilityState === 'visible') {
        syncAfterResume();
      }
    };
    const onNativeLifecycle = (e: Event) => {
      const detail = (e as CustomEvent<{ state?: string; afterBackground?: boolean }>).detail;
      if (detail?.state === 'background') {
        void flushPendingSave({ includePng: true });
      } else if (detail?.state === 'active' && detail.afterBackground) {
        syncAfterResume();
      }
    };
    const onPageHide = () => {
      void flushPendingSave({ includePng: true });
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener(APP_LIFECYCLE_EVENT_NAME, onNativeLifecycle);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener(APP_LIFECYCLE_EVENT_NAME, onNativeLifecycle);
    };
  }, [flushPendingSave, refreshSavedList, refreshStorageLocation, scheduleBackgroundMigrations]);

  const handlePickStorageFolder = useCallback(
    async (anchor?: PopoverAnchor) => {
      if (!isNativePngStorageAvailable() || storageBusy) return;
      setStorageBusy(true);
      try {
        await flushPendingSave({ includePng: true });
        const result = await pickNativeStorageFolder(anchor);
        if (!result || result.cancelled || !result.location) return;
        cloudPollAttemptsRef.current = 0;
        setStorageLocation(result.location);
        if (result.previousLabel && (result.previousCount ?? 0) > 0) {
          setPendingFolderMigration({
            previousLabel: result.previousLabel,
            previousCount: result.previousCount ?? 0,
            targetLabel: result.location.label,
          });
        } else {
          setPendingFolderMigration(null);
        }
        const items = await refreshSavedList();
        showToast(translate('toasts.storageFolderSet', { label: result.location.label }));
        if (result.location.available) {
          scheduleBackgroundMigrations(items, customCategoriesRef.current, () => true);
        }
      } catch (err) {
        reportAppError('Couldn\u2019t open folder picker', err);
      } finally {
        setStorageBusy(false);
      }
    },
    [storageBusy, flushPendingSave, refreshSavedList, showToast, scheduleBackgroundMigrations],
  );

  const handleResetStorageFolder = useCallback(async () => {
    if (!isNativePngStorageAvailable() || storageBusy) return;
    setStorageBusy(true);
    try {
      await flushPendingSave({ includePng: true });
      const result = await resetNativeStorageFolder();
      if (!result) return;
      cloudPollAttemptsRef.current = 0;
      setStorageLocation(result.location);
      if (result.previousLabel && (result.previousCount ?? 0) > 0) {
        setPendingFolderMigration({
          previousLabel: result.previousLabel,
          previousCount: result.previousCount ?? 0,
          targetLabel: result.location.label,
        });
      } else {
        setPendingFolderMigration(null);
      }
      const items = await refreshSavedList();
      showToast(translate('toasts.usingFolder', { label: result.location.label }));
      if (result.location.available) {
        scheduleBackgroundMigrations(items, customCategoriesRef.current, () => true);
      }
    } catch (err) {
      reportAppError('Couldn\u2019t reset storage folder', err);
    } finally {
      setStorageBusy(false);
    }
  }, [storageBusy, flushPendingSave, refreshSavedList, showToast, scheduleBackgroundMigrations]);

  const handleCopyPreviousFolder = useCallback(async () => {
    if (!isNativePngStorageAvailable() || storageBusy) return;
    setStorageBusy(true);
    try {
      const copied = await copyPreviousStorageFolderPngs();
      setPendingFolderMigration(null);
      const items = await refreshSavedList();
      if (copied > 0) {
        showToast(translatePlural('toasts.copiedDrawings', copied));
        scheduleBackgroundMigrations(items, customCategoriesRef.current, () => true);
      } else {
        showToast(translate('toasts.allDrawingsInFolder'));
      }
    } catch (err) {
      reportAppError('Couldn\u2019t copy drawings to the new folder', err);
    } finally {
      setStorageBusy(false);
    }
  }, [storageBusy, refreshSavedList, showToast, scheduleBackgroundMigrations]);

  const handleDismissFolderMigration = useCallback(() => {
    setPendingFolderMigration(null);
  }, []);

  const handleRefreshStorage = useCallback(async () => {
    if (!isNativePngStorageAvailable() || storageBusy) return;
    setStorageBusy(true);
    try {
      cloudPollAttemptsRef.current = 0;
      const loc = await refreshStorageLocation();
      const items = await refreshSavedList();
      if (loc?.available !== false) {
        scheduleBackgroundMigrations(items, customCategoriesRef.current, () => true);
      }
    } finally {
      setStorageBusy(false);
    }
  }, [storageBusy, refreshStorageLocation, refreshSavedList, scheduleBackgroundMigrations]);

  const handleCacheThumbnail = useCallback(
    (id: string, thumbnailKey: string, thumbnailDataUrl: string) => {
      setSavedArtworks((prev) =>
        prev.map((item) => (item.artwork.id === id ? { ...item, thumbnailDataUrl } : item)),
      );
      void saveArtworkThumbnail(id, thumbnailKey, thumbnailDataUrl).catch(() => {
        // Ignore quota errors gracefully
      });
    },
    [],
  );

  const handleRegenerateCanvas = useCallback(async () => {
    const targetId = artworkRef.current.id;
    const completed = await canvasRef.current?.regenerateFromScratch();
    if (!completed || artworkRef.current.id !== targetId) return;

    const currentArt = artworkRef.current;
    const isSaved =
      currentArt.operations.length > 0 ||
      isNonEmptySheetLayer(currentArt.baseSheet) ||
      Boolean(currentArt.customSheetSvg);
    if (!isSaved) return;

    const thumbKey = computeThumbnailKey(currentArt);
    await invalidateCachedBookThumbnail(currentArt.id, thumbKey);

    const measuredCoverage = canvasRef.current?.measurePaintCoveragePct(currentArt.id) ?? null;
    const encodedCoverage =
      measuredCoverage !== null ? encodePaintCoveragePct(measuredCoverage) : 0;
    const reconciledStatus =
      measuredCoverage !== null && encodedCoverage !== currentArt.paintCoveragePct
        ? reconcileCompletionStatusOnCoverageChange(currentArt, measuredCoverage)
        : currentArt.completionStatus;
    const coverageChanged =
      encodedCoverage > 0 && currentArt.paintCoveragePct !== encodedCoverage;
    const statusChanged = reconciledStatus !== currentArt.completionStatus;

    let updatedArt = currentArt;
    if (coverageChanged || statusChanged) {
      updatedArt = create(SavedArtworkSchema, {
        ...currentArt,
        paintCoveragePct: coverageChanged ? encodedCoverage : currentArt.paintCoveragePct,
        completionStatus: reconciledStatus,
      });
      artworkRef.current = updatedArt;
      setArtwork((prev) =>
        prev.id === targetId
          ? create(SavedArtworkSchema, {
              ...prev,
              paintCoveragePct: coverageChanged ? encodedCoverage : prev.paintCoveragePct,
              completionStatus: statusChanged ? reconciledStatus : prev.completionStatus,
            })
          : prev,
      );
    }

    const freshThumbDataUrl =
      canvasRef.current?.captureThumbnailDataUrl(targetId, 720) ?? undefined;
    if (freshThumbDataUrl) {
      handleCacheThumbnail(targetId, thumbKey, freshThumbDataUrl);
    }

    const startDeleteEpoch = getArtworkDeleteEpoch(targetId);
    try {
      const toStore = await attachBaseSvgForPersistence(updatedArt);
      if (getArtworkDeleteEpoch(targetId) !== startDeleteEpoch) return;
      if (coverageChanged || statusChanged) {
        await saveArtwork(toStore, { thumbnailDataUrl: freshThumbDataUrl, skipWriteStamp: true });
      }
      const liveBlob = await canvasRef.current?.capturePngBlob(targetId, updatedArt.cursor, {
        hideTraceGuide: updatedArt.traceMode,
      });
      if (liveBlob && getArtworkDeleteEpoch(targetId) === startDeleteEpoch) {
        const rawBytes = new Uint8Array(await liveBlob.arrayBuffer());
        const embedded = await embedArtworkInPng(rawBytes, toStore);
        if (getArtworkDeleteEpoch(targetId) === startDeleteEpoch) {
          await saveArtworkPngFile(toStore, embedded);
          await refreshSavedList();
        }
      }
    } catch {
      // Keep canvas re-render intact if thumbnail/PNG persistence fails
    }
  }, [attachBaseSvgForPersistence, handleCacheThumbnail, refreshSavedList]);

  const freehandTool: ConcreteStrokeTool =
    activeDockTool === 'eraser' ? StrokeTool.ERASER : activeBrush;
  const activeBrushSize =
    activeDockTool === 'fill'
      ? brushSettings[activeBrush].size
      : brushSettings[freehandTool].size;
  const activeOpacity =
    activeDockTool === 'fill'
      ? toolOpacities.fill
      : brushSettings[freehandTool].opacity;

  const handleChangeCurrentToolOpacity = useCallback(
    (nextOpacity: number) => {
      const slotId = activeSlotIdRef.current;
      if (activeDockTool !== 'eraser' && slotId) {
        setDockSlots((prev) =>
          prev.map((s) => (s.id === slotId ? { ...s, opacity: nextOpacity } : s)),
        );
      }
      if (activeDockTool === 'fill') {
        setFillOpacity(nextOpacity);
        return;
      }
      const targetTool = activeDockTool === 'eraser' ? StrokeTool.ERASER : activeBrush;
      setBrushSettings((prev) => ({
        ...prev,
        [targetTool]: { ...prev[targetTool], opacity: nextOpacity },
      }));
    },
    [activeDockTool, activeBrush],
  );

  const dismissPopoversOnly = useCallback(() => {
    setColorPickerOpen(false);
    setBrushPickerOpen(false);
    setSheetModeOpen(false);
    setMenuOpen(false);
    setPagesQuickMenuOpen(false);
    setPagesQuickHighlightIdx(null);
    setExportMenuAnchor(null);
    setPopoverAnchorPoint(null);
  }, []);

  const closeAllPopovers = useCallback(() => {
    dismissPopoversOnly();
    setDockArcDismissSeq((seq) => seq + 1);
  }, [dismissPopoversOnly]);

  const isBlankPage =
    !isNonEmptySheetLayer(artwork.baseSheet) &&
    !artwork.customSheetSvg &&
    isBlankSheetId(artwork.sheetId);

  // Toggle between Coloring (Fill/Draw under outlines) and Trace (Learn-to-Draw lightbox)
  const switchTraceMode = useCallback(
    (wantsTrace: boolean, options?: { keepPopoverOpen?: boolean }) => {
      if (isBlankPage) return;
      userInteractedRef.current = true;
      setEyedropperActive(false);
      if (options?.keepPopoverOpen) {
        setColorPickerOpen(false);
        setBrushPickerOpen(false);
        setMenuOpen(false);
        setExportMenuAnchor(null);
        setDockArcDismissSeq((seq) => seq + 1);
      } else {
        closeAllPopovers();
      }

      let nextColor = color;
      let nextTool = activeDockTool;
      let nextBrush = activeBrushRef.current;
      if (wantsTrace && !traceMode) {
        savedColorModePrefs.current = {
          sheetId: artwork.sheetId,
          color,
          tool: activeDockTool,
          swatchIndex: selectedSwatchIndex,
        };
        nextColor = savedTraceModePrefs.current.color;
        nextTool = savedTraceModePrefs.current.tool;
        if (nextTool !== 'fill' && nextTool !== 'eraser') {
          nextBrush = dockToolIdToStrokeTool(nextTool);
          setActiveBrush(nextBrush);
        }
        setColor(nextColor);
        setActiveDockTool(nextTool);
        setSelectedSwatchIndex(null);
        setGuideVisible(true);
        setTraceMode(true);
      } else if (!wantsTrace && traceMode) {
        savedTraceModePrefs.current = { color, tool: activeDockTool };
        const prefs = savedColorModePrefs.current;
        const sheetPalette =
          artwork.paletteColors.length > 0
            ? artwork.paletteColors
            : getDefaultPaletteForSheet(artwork.sheetId);
        const hasSheetPrefs = prefs.sheetId === artwork.sheetId;
        nextColor = hasSheetPrefs ? prefs.color : (sheetPalette[0] ?? prefs.color);
        const nextSwatchIdx = hasSheetPrefs
          ? prefs.swatchIndex
          : sheetPalette.length > 0
            ? 0
            : null;
        nextTool = prefs.tool;
        if (nextTool !== 'fill' && nextTool !== 'eraser') {
          nextBrush = dockToolIdToStrokeTool(nextTool);
          setActiveBrush(nextBrush);
        }
        setColor(nextColor);
        setSelectedSwatchIndex(nextSwatchIdx);
        setActiveDockTool(nextTool);
        setTraceMode(false);
      }

      const prev = artworkRef.current;
      const resolvedPalette =
        prev.paletteColors.length > 0
          ? [...prev.paletteColors]
          : getDefaultPaletteForSheet(prev.sheetId);
      const nextUpdatedAtMs = Math.max(Date.now(), Number(prev.updatedAtMs) + 1);
      const nextToolState: StoredStudioToolState = {
        dockTool: nextTool,
        activeBrush: nextBrush,
        brushSettings: currentToolStateRef.current.brushSettings,
        color: nextColor,
        toolSizes: currentToolStateRef.current.toolSizes,
        toolOpacities: currentToolStateRef.current.toolOpacities,
        paletteColors: resolvedPalette,
        traceMode: wantsTrace,
        isBlankPage: false,
        guideOpacity: currentToolStateRef.current.guideOpacity,
        guideVisible: wantsTrace && !traceMode ? true : currentToolStateRef.current.guideVisible,
        guideStrokeDelta: currentToolStateRef.current.guideStrokeDelta,
        stayInLines: currentToolStateRef.current.stayInLines,
        paintOverLines: currentToolStateRef.current.paintOverLines,
        savedAtMs: nextUpdatedAtMs,
      };
      currentToolStateRef.current = nextToolState;

      const prefsKey = getStudioPrefsKey({
        id: prev.id,
        sheetId: prev.sheetId,
        hasEdits: prev.operations.length > 0,
      });
      writeStoredStudioToolState(prefsKey, nextToolState);

      if (prev.operations.length === 0) {
        writeLastOpened({ kind: 'sheet', sheetId: prev.sheetId, traceMode: wantsTrace });
        if (
          !galleryOpenRef.current &&
          !guideOpenRef.current &&
          !aboutOpenRef.current &&
          !betaOpenRef.current &&
          !settingsOpenRef.current &&
          !inspectorOpenRef.current
        ) {
          pushAppRoute({ view: 'sheet', sheetId: prev.sheetId, traceMode: wantsTrace }, 'replace');
        }
      }

      if (prev.traceMode !== wantsTrace) {
        const updated = create(SavedArtworkSchema, {
          ...prev,
          traceMode: wantsTrace,
          toolState: buildProtoToolState(nextToolState),
          updatedAtMs: BigInt(nextUpdatedAtMs),
        });
        const next = prev.operations.length > 0 ? stampArtworkWrite(updated) : updated;
        artworkRef.current = next;
        setArtwork(next);
        if (prev.operations.length > 0) {
          persistArtwork(next);
        }
      }
    },
    [
      isBlankPage,
      traceMode,
      artwork.sheetId,
      artwork.paletteColors,
      color,
      selectedSwatchIndex,
      activeDockTool,
      closeAllPopovers,
      persistArtwork,
    ],
  );

  const handleSelectBrush = useCallback(
    (brush: ConcreteStrokeTool, options?: { preserveArcs?: boolean }) => {
      userInteractedRef.current = true;
      const legacyDock = strokeToolToLegacyDockTool(brush);
      const current = activeDockToolRef.current;
      if (current !== legacyDock) {
        previousDockToolRef.current = current;
        if (current !== 'eraser') {
          previousNonEraserToolRef.current = current;
        }
      }
      if (brush !== StrokeTool.ERASER) {
        previousNonEraserToolRef.current = legacyDock;
        setActiveBrush(brush);
        setRecentBrushes((prev) => {
          const next = [brush, ...prev.filter((b) => b !== brush)].slice(0, 8);
          writeStoredRecentBrushes(next);
          return next;
        });
        setRecentTools((prev) => {
          const item: QuickToolItem = { kind: 'brush', tool: brush };
          const next = [item, ...prev.filter((existing) => !quickToolItemsEqual(existing, item))].slice(0, 8);
          writeStoredRecentTools(next);
          return next;
        });
      }
      setEyedropperActive(false);
      if (options?.preserveArcs) {
        dismissPopoversOnly();
      } else {
        closeAllPopovers();
      }
      setActiveDockTool(legacyDock);
    const strokeToolToSound = (tool: ConcreteStrokeTool) => {
      switch (tool) {
        case StrokeTool.PENCIL:
          return 'pencil' as const;
        case StrokeTool.CHARCOAL:
          return 'charcoal' as const;
        case StrokeTool.PEN:
        case StrokeTool.BRUSH_PEN:
        case StrokeTool.MONOLINE:
          return 'pen' as const;
        case StrokeTool.CRAYON:
        case StrokeTool.OIL_PASTEL:
          return 'crayon' as const;
        case StrokeTool.WATERCOLOR:
          return 'watercolor' as const;
        case StrokeTool.AIRBRUSH:
          return 'airbrush' as const;
        case StrokeTool.SMUDGE:
          return 'smudge' as const;
        case StrokeTool.GLITTER:
          return 'glitter' as const;
        case StrokeTool.NEON:
          return 'neon' as const;
        case StrokeTool.SPLATTER:
          return 'splatter' as const;
        case StrokeTool.ERASER:
          return 'eraser' as const;
        case StrokeTool.MARKER:
        case StrokeTool.RAINBOW:
        default:
          return 'marker' as const;
      }
    };
    instrumentSound.playToolSelectSound(strokeToolToSound(brush));
  }, []);

  // Selecting an illustrated tool in the floating PencilKit dock (stays in Color or Trace mode)
  const handleSelectDockTool = useCallback(
    (tool: DockToolId, options?: { preserveArcs?: boolean }) => {
      userInteractedRef.current = true;
      const current = activeDockToolRef.current;
      if (current !== tool) {
        previousDockToolRef.current = current;
        if (current !== 'eraser') {
          previousNonEraserToolRef.current = current;
        }
      }
      if (tool !== 'eraser') {
        previousNonEraserToolRef.current = tool;
      }
      setEyedropperActive(false);
      if (options?.preserveArcs) {
        dismissPopoversOnly();
      } else {
        closeAllPopovers();
      }
      const resolvedDockTool: DockToolId =
        tool === 'marker' ? strokeToolToLegacyDockTool(activeBrushRef.current) : tool;
      setActiveDockTool(resolvedDockTool);
    if (tool === 'fill') {
      setRecentTools((prev) => {
        const item: QuickToolItem = { kind: 'fill' };
        const next = [item, ...prev.filter((existing) => !quickToolItemsEqual(existing, item))].slice(0, 8);
        writeStoredRecentTools(next);
        return next;
      });
    } else if (tool !== 'eraser' && tool !== 'marker') {
      const strokeTool = dockToolIdToStrokeTool(tool);
      setActiveBrush(strokeTool);
      setRecentBrushes((prev) => {
        const next = [strokeTool, ...prev.filter((b) => b !== strokeTool)].slice(0, 8);
        writeStoredRecentBrushes(next);
        return next;
      });
      setRecentTools((prev) => {
        const item: QuickToolItem = { kind: 'brush', tool: strokeTool };
        const next = [item, ...prev.filter((existing) => !quickToolItemsEqual(existing, item))].slice(0, 8);
        writeStoredRecentTools(next);
        return next;
      });
    }
    if (resolvedDockTool === 'fill' || resolvedDockTool === 'eraser') {
      instrumentSound.playToolSelectSound(resolvedDockTool);
    } else {
      const active = activeBrushRef.current;
      instrumentSound.playToolSelectSound(
        active === StrokeTool.PENCIL
          ? 'pencil'
          : active === StrokeTool.CHARCOAL
            ? 'charcoal'
            : active === StrokeTool.PEN || active === StrokeTool.BRUSH_PEN || active === StrokeTool.MONOLINE
              ? 'pen'
              : active === StrokeTool.CRAYON || active === StrokeTool.OIL_PASTEL
                ? 'crayon'
                : active === StrokeTool.WATERCOLOR
                  ? 'watercolor'
                  : active === StrokeTool.AIRBRUSH
                    ? 'airbrush'
                    : active === StrokeTool.SMUDGE
                      ? 'smudge'
                      : active === StrokeTool.GLITTER
                        ? 'glitter'
                        : active === StrokeTool.NEON
                          ? 'neon'
                          : active === StrokeTool.SPLATTER
                            ? 'splatter'
                            : 'marker',
      );
    }
  }, []);

  // Tapping the already-selected active tool toggles the Tools & Brushes drawer
  const handleTapActiveTool = useCallback(() => {
    setPopoverAnchorPoint(null);
    setColorPickerOpen(false);
    setSheetModeOpen(false);
    setMenuOpen(false);
    setExportMenuAnchor(null);
    setDockArcDismissSeq((seq) => seq + 1);
    setBrushPickerOpen((prev) => {
      const next = !prev;
      instrumentSound.playMenuClickSound(next ? 1.1 : 0.92);
      return next;
    });
  }, []);

  const handleOpenBrushPicker = useCallback(() => {
    userInteractedRef.current = true;
    setEyedropperActive(false);
    setPopoverAnchorPoint(null);
    setColorPickerOpen(false);
    setSheetModeOpen(false);
    setMenuOpen(false);
    setExportMenuAnchor(null);
    setDockArcDismissSeq((seq) => seq + 1);
    setBrushPickerMode('add');
    setBrushPickerOpen((prev) => {
      const next = !prev;
      instrumentSound.playMenuClickSound(next ? 1.1 : 0.92);
      return next;
    });
  }, []);

  const handleChangeCurrentToolSize = useCallback(
    (size: number) => {
      if (activeDockTool === 'fill') return;
      const slotId = activeSlotIdRef.current;
      if (activeDockTool !== 'eraser' && slotId) {
        setDockSlots((prev) => prev.map((s) => (s.id === slotId ? { ...s, size } : s)));
      }
      const targetTool = activeDockTool === 'eraser' ? StrokeTool.ERASER : activeBrush;
      setBrushSettings((prev) => ({
        ...prev,
        [targetTool]: { ...prev[targetTool], size },
      }));
    },
    [activeDockTool, activeBrush],
  );

  const handleCommitOperation = useCallback(
    (op: DrawingOperation) => {
      userInteractedRef.current = true;
      returnSummonedDock();
      if (op.action.case === 'fill' && isValidHex(op.action.value.color)) {
        pushRecentColor(op.action.value.color);
      } else if (
        op.action.case === 'stroke' &&
        op.action.value.tool !== StrokeTool.ERASER &&
        isValidHex(op.action.value.color)
      ) {
        pushRecentColor(op.action.value.color);
      }
      setArtwork((prev) => {
        const baseOps = prev.operations.slice(0, prev.cursor);
        const nextOps = [...baseOps, op];
        const currentTool = currentToolStateRef.current;
        const next = stampArtworkWrite(
          create(SavedArtworkSchema, {
            ...prev,
            operations: nextOps,
            cursor: nextOps.length,
            traceMode,
            toolState: isProtoToolStateEqual(prev.toolState, currentTool)
              ? prev.toolState
              : buildProtoToolState(currentTool),
            updatedAtMs: BigInt(Date.now()),
          }),
        );
        persistArtwork(next);
        trackActiveSheetUsage({
          artworkId: next.id,
          sheetId: next.sheetId,
          hasCustomSheet: isNonEmptySheetLayer(next.baseSheet) || Boolean(next.customSheetSvg),
          operationCount: next.cursor,
          traceMode,
        });
        return next;
      });
    },
    [traceMode, persistArtwork, returnSummonedDock, pushRecentColor],
  );

  const handleSummonDock = useCallback(
    (point: { x: number; y: number }) => {
      closeAllPopovers();
      setEyedropperActive(false);
      const baseAnchor = dockAnchorRef.current;
      const curRect = dockRectRef.current;
      const isVert = baseAnchor.orientation === 'vertical';
      const rectMatchesOrientation =
        curRect &&
        curRect.width > 0 &&
        curRect.height > 0 &&
        (isVert ? curRect.height > curRect.width : curRect.width > curRect.height);
      const estW = rectMatchesOrientation ? curRect.width : isVert ? 66 : 360;
      const estH = rectMatchesOrientation ? curRect.height : isVert ? 360 : 66;
      const nextSummoned = computeSummonedDockAnchor(
        point,
        estW,
        estH,
        baseAnchor,
        readViewportRect(),
      );
      summonedDockAnchorRef.current = nextSummoned;
      setSummonedDockAnchor(nextSummoned);
    },
    [closeAllPopovers],
  );

  const canUndo = artwork.cursor > 0 && !isReplaying;
  const canRedo = artwork.cursor < artwork.operations.length && !isReplaying;

  const handleUndo = useCallback(() => {
    if (artworkRef.current.cursor <= 0) return;
    instrumentSound.playUndoSound();
    setArtwork((prev) => {
      if (prev.cursor <= 0) return prev;
      const next = stampArtworkWrite(
        create(SavedArtworkSchema, {
          ...prev,
          cursor: prev.cursor - 1,
          updatedAtMs: BigInt(Date.now()),
        }),
      );
      artworkRef.current = next;
      persistArtwork(next);
      return next;
    });
  }, [persistArtwork]);

  const handleRedo = useCallback(() => {
    if (artworkRef.current.cursor >= artworkRef.current.operations.length) return;
    instrumentSound.playRedoSound();
    setArtwork((prev) => {
      if (prev.cursor >= prev.operations.length) return prev;
      const next = stampArtworkWrite(
        create(SavedArtworkSchema, {
          ...prev,
          cursor: prev.cursor + 1,
          updatedAtMs: BigInt(Date.now()),
        }),
      );
      artworkRef.current = next;
      persistArtwork(next);
      return next;
    });
  }, [persistArtwork]);

  const openGallery = useCallback(
    (tabOverride?: GalleryTab, categoryOverride?: SheetCategory) => {
      canvasRef.current?.stopReplay();
      closeAllPopovers();
      const targetTab = tabOverride ?? galleryViewRef.current.tab;
      const viewPatch: Partial<GalleryViewState> = {};
      if (tabOverride && tabOverride !== galleryViewRef.current.tab) {
        viewPatch.tab = tabOverride;
      }
      if (categoryOverride !== undefined) {
        viewPatch.tab = 'sheets';
        viewPatch.category = categoryOverride;
        viewPatch.scrollTop = 0;
        viewPatch.searchQuery = '';
        if (
          categoryOverride !== 'all' &&
          categoryOverride !== CUSTOM_TEMPLATES_CATEGORY_ID &&
          categoryOverride !== DAILY_CATEGORY_ID
        ) {
          setRecentCategoryUsage((prev) => recordCategoryUsage(prev, categoryOverride));
        }
      }
      if (Object.keys(viewPatch).length > 0) {
        updateGalleryView(viewPatch);
      }
      const resolvedTab = viewPatch.tab ?? targetTab;
      setGuideOpen(false);
      setAboutOpen(false);
      setBetaOpen(false);
      setSettingsOpen(false);
      guidePushedFromCanvasRef.current = false;
      aboutPushedFromCanvasRef.current = false;
      betaPushedFromCanvasRef.current = false;
      settingsPushedFromCanvasRef.current = false;
      if (!galleryOpenRef.current) {
        galleryPushedFromCanvasRef.current = true;
        pushAppRoute({ view: 'pages', tab: resolvedTab }, 'push');
      } else {
        pushAppRoute({ view: 'pages', tab: resolvedTab }, 'replace');
      }
      setDevLabOpen(false);
      devLabPushedFromCanvasRef.current = false;
      setGalleryOpen(true);
      // Defer journal/PNG flush & gallery refresh off the click frame so Pages opens instantly
      window.setTimeout(() => {
        void flushPendingSave({ includePng: true }).then(() => refreshSavedList());
      }, 0);
    },
    [closeAllPopovers, flushPendingSave, refreshSavedList, updateGalleryView],
  );

  const myTemplatesCount = useMemo(() => {
    const myPagesCat = customCategories.find((cat) => cat.id === CUSTOM_TEMPLATES_CATEGORY_ID);
    return myPagesCat ? myPagesCat.sheets.length : 0;
  }, [customCategories]);

  const pagesQuickEntries = useMemo(
    () =>
      buildPagesQuickEntries({
        savedCount: savedArtworksLoaded ? savedArtworks.length : (savedCountHint ?? 0),
        myTemplatesCount,
        customCategories,
        savedArtworks,
        recentCategoryUsage,
        activeTab: galleryView.tab,
        activeCategory: galleryView.category,
        myBookLabel: t('nav.myBook'),
        myTemplatesLabel: t('categories.myPages'),
        allPagesLabel: t('categories.all'),
        translateCategory: tCategory,
      }),
    [
      savedArtworksLoaded,
      savedArtworks,
      savedCountHint,
      myTemplatesCount,
      customCategories,
      recentCategoryUsage,
      galleryView.tab,
      galleryView.category,
      t,
      tCategory,
    ],
  );
  const pagesQuickEntriesRef = useRef<readonly PagesQuickEntry[]>(pagesQuickEntries);
  pagesQuickEntriesRef.current = pagesQuickEntries;

  const clearPagesQuickHoldTimer = useCallback(() => {
    if (pagesQuickHoldTimerRef.current !== null) {
      window.clearTimeout(pagesQuickHoldTimerRef.current);
      pagesQuickHoldTimerRef.current = null;
    }
  }, []);

  const detachPagesQuickListeners = useCallback(() => {
    pagesQuickListenersCleanupRef.current?.();
    pagesQuickListenersCleanupRef.current = null;
  }, []);

  useEffect(() => {
    return () => {
      clearPagesQuickHoldTimer();
      detachPagesQuickListeners();
    };
  }, [clearPagesQuickHoldTimer, detachPagesQuickListeners]);

  const hitTestPagesQuickItem = useCallback((clientX: number, clientY: number): number | null => {
    const menuEl = pagesQuickMenuRef.current;
    if (!menuEl) return null;
    const menuRect = menuEl.getBoundingClientRect();
    const padX = 10;
    if (
      clientX < menuRect.left - padX ||
      clientX > menuRect.right + padX ||
      clientY < menuRect.top - 4 ||
      clientY > menuRect.bottom + 8
    ) {
      return null;
    }
    const items = menuEl.querySelectorAll<HTMLElement>('[data-pages-quick-idx]');
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const r = item.getBoundingClientRect();
      if (clientY >= r.top - 2 && clientY <= r.bottom + 2) {
        const idx = Number(item.dataset.pagesQuickIdx);
        return Number.isInteger(idx) ? idx : null;
      }
    }
    return null;
  }, []);

  const handleSelectPagesQuickEntry = useCallback(
    (entry: PagesQuickEntry) => {
      setPagesQuickMenuOpen(false);
      setPagesQuickHighlightIdx(null);
      if (entry.kind === 'saved') {
        openGallery('saved');
      } else {
        openGallery('sheets', entry.category ?? 'all');
      }
    },
    [openGallery],
  );
  const handleSelectPagesQuickEntryRef = useRef(handleSelectPagesQuickEntry);
  handleSelectPagesQuickEntryRef.current = handleSelectPagesQuickEntry;

  const openPagesQuickMenu = useCallback(
    (anchorEl: HTMLElement | null, mode: 'hold' | 'drag') => {
      closeAllPopovers();
      setInfoPanelOpen(false);
      setRecentCategoryUsage(readRecentCategoryUsage());
      pagesQuickOpenedByDragRef.current = mode === 'drag';
      if (anchorEl) {
        const r = anchorEl.getBoundingClientRect();
        setPagesQuickAnchor({ left: r.left, bottom: r.bottom });
      } else {
        setPagesQuickAnchor(null);
      }
      setPagesQuickHighlightIdx(null);
      pagesQuickOpenRef.current = true;
      setPagesQuickMenuOpen(true);
    },
    [closeAllPopovers],
  );

  const handlePagesBtnPointerDown = useCallback(
    (e: React.PointerEvent<HTMLAnchorElement>) => {
      e.stopPropagation();
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (
        shouldIgnoreControlTouch({
          pencilOnly,
          pointerType: e.pointerType,
          width: e.width,
          height: e.height,
          penActive: penInteraction.isPenActive(),
          lastPenUpAt: penInteraction.getLastPenUpAt(),
          now: performance.now(),
        })
      ) {
        return;
      }

      if (pagesQuickOpenRef.current) {
        // Clicking the Pages button while the hold-opened menu is visible will close it in onClick.
        return;
      }

      detachPagesQuickListeners();
      clearPagesQuickHoldTimer();
      pagesQuickOpenedByDragRef.current = false;
      pagesQuickSuppressClickUntilRef.current = 0;
      pagesQuickPointerIdRef.current = e.pointerId;
      pagesQuickStartPosRef.current = { x: e.clientX, y: e.clientY };

      const anchorEl = e.currentTarget;
      try {
        anchorEl.setPointerCapture(e.pointerId);
      } catch {
        // Ignore synthetic pointer capture errors
      }

      const onWindowMove = (moveEvent: PointerEvent) => {
        if (pagesQuickPointerIdRef.current !== moveEvent.pointerId) return;
        if (!pagesQuickOpenRef.current) {
          const start = pagesQuickStartPosRef.current;
          if (start && Math.hypot(moveEvent.clientX - start.x, moveEvent.clientY - start.y) >= 7) {
            clearPagesQuickHoldTimer();
            openPagesQuickMenu(anchorEl, 'drag');
          }
          return;
        }
        const hitIdx = hitTestPagesQuickItem(moveEvent.clientX, moveEvent.clientY);
        if (hitIdx !== pagesQuickHighlightRef.current) {
          pagesQuickHighlightRef.current = hitIdx;
          setPagesQuickHighlightIdx(hitIdx);
        }
      };

      const finishPointer = (upEvent: PointerEvent, cancelled: boolean) => {
        if (pagesQuickPointerIdRef.current !== upEvent.pointerId) return;
        clearPagesQuickHoldTimer();
        detachPagesQuickListeners();
        pagesQuickPointerIdRef.current = null;
        pagesQuickStartPosRef.current = null;
        try {
          if (anchorEl.hasPointerCapture(upEvent.pointerId)) {
            anchorEl.releasePointerCapture(upEvent.pointerId);
          }
        } catch {
          // Ignore synthetic pointer capture errors
        }
        if (!pagesQuickOpenRef.current) return;
        pagesQuickSuppressClickUntilRef.current = performance.now() + 450;
        if (cancelled) {
          setPagesQuickMenuOpen(false);
          setPagesQuickHighlightIdx(null);
          return;
        }
        const hitAtUp = hitTestPagesQuickItem(upEvent.clientX, upEvent.clientY);
        if (hitAtUp !== null && pagesQuickEntriesRef.current[hitAtUp]) {
          handleSelectPagesQuickEntryRef.current(pagesQuickEntriesRef.current[hitAtUp]);
          return;
        }
        if (pagesQuickOpenedByDragRef.current) {
          setPagesQuickMenuOpen(false);
          setPagesQuickHighlightIdx(null);
        }
      };

      const onWindowUp = (upEvent: PointerEvent) => finishPointer(upEvent, false);
      const onWindowCancel = (cancelEvent: PointerEvent) => finishPointer(cancelEvent, true);

      window.addEventListener('pointermove', onWindowMove);
      window.addEventListener('pointerup', onWindowUp);
      window.addEventListener('pointercancel', onWindowCancel);
      pagesQuickListenersCleanupRef.current = () => {
        window.removeEventListener('pointermove', onWindowMove);
        window.removeEventListener('pointerup', onWindowUp);
        window.removeEventListener('pointercancel', onWindowCancel);
      };

      pagesQuickHoldTimerRef.current = window.setTimeout(() => {
        pagesQuickHoldTimerRef.current = null;
        if (pagesQuickPointerIdRef.current !== e.pointerId) return;
        openPagesQuickMenu(anchorEl, 'hold');
      }, 220);
    },
    [
      pencilOnly,
      detachPagesQuickListeners,
      clearPagesQuickHoldTimer,
      openPagesQuickMenu,
      hitTestPagesQuickItem,
    ],
  );

  useEffect(() => {
    if (!pagesQuickMenuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const count = pagesQuickEntriesRef.current.length;
      if (e.key === 'Escape') {
        e.preventDefault();
        setPagesQuickMenuOpen(false);
        setPagesQuickHighlightIdx(null);
        pagesBtnRef.current?.focus();
      } else if (e.key === 'ArrowDown' && count > 0) {
        e.preventDefault();
        setPagesQuickHighlightIdx((prev) => (prev === null ? 0 : (prev + 1) % count));
      } else if (e.key === 'ArrowUp' && count > 0) {
        e.preventDefault();
        setPagesQuickHighlightIdx((prev) => (prev === null ? count - 1 : (prev - 1 + count) % count));
      } else if ((e.key === 'Enter' || e.key === ' ') && pagesQuickHighlightRef.current !== null) {
        const entry = pagesQuickEntriesRef.current[pagesQuickHighlightRef.current];
        if (entry) {
          e.preventDefault();
          handleSelectPagesQuickEntryRef.current(entry);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pagesQuickMenuOpen]);

  const closeGallery = useCallback(() => {
    if (!galleryOpenRef.current) return;
    if (
      galleryPushedFromCanvasRef.current &&
      parseAppRoute(window.location.pathname, window.location.search).view === 'pages'
    ) {
      galleryPushedFromCanvasRef.current = false;
      window.history.back();
      return;
    }
    galleryPushedFromCanvasRef.current = false;
    setGalleryOpen(false);
    const curr = artworkRef.current;
    const isSaved =
      curr.operations.length > 0 ||
      isNonEmptySheetLayer(curr.baseSheet) ||
      Boolean(curr.customSheetSvg);
    pushAppRoute(
      isSaved
        ? { view: 'drawing', artworkId: curr.id }
        : { view: 'sheet', sheetId: curr.sheetId, traceMode: curr.traceMode },
      'push',
    );
  }, []);

  const openGuide = useCallback(() => {
    canvasRef.current?.stopReplay();
    setMenuOpen(false);
    setGalleryOpen(false);
    setAboutOpen(false);
    setBetaOpen(false);
    setSettingsOpen(false);
    galleryPushedFromCanvasRef.current = false;
    aboutPushedFromCanvasRef.current = false;
    betaPushedFromCanvasRef.current = false;
    settingsPushedFromCanvasRef.current = false;
    if (!guideOpenRef.current) {
      guidePushedFromCanvasRef.current = true;
      pushAppRoute({ view: 'guide' }, 'push');
    } else {
      pushAppRoute({ view: 'guide' }, 'replace');
    }
    setGuideOpen(true);
  }, []);

  const closeGuide = useCallback(() => {
    if (!guideOpenRef.current) return;
    if (
      guidePushedFromCanvasRef.current &&
      parseAppRoute(window.location.pathname, window.location.search).view === 'guide'
    ) {
      guidePushedFromCanvasRef.current = false;
      window.history.back();
      return;
    }
    guidePushedFromCanvasRef.current = false;
    setGuideOpen(false);
    const curr = artworkRef.current;
    const isSaved =
      curr.operations.length > 0 ||
      isNonEmptySheetLayer(curr.baseSheet) ||
      Boolean(curr.customSheetSvg);
    pushAppRoute(
      isSaved
        ? { view: 'drawing', artworkId: curr.id }
        : { view: 'sheet', sheetId: curr.sheetId, traceMode: curr.traceMode },
      'push',
    );
  }, []);

  const openAbout = useCallback(() => {
    canvasRef.current?.stopReplay();
    setMenuOpen(false);
    setGalleryOpen(false);
    setGuideOpen(false);
    setBetaOpen(false);
    setSettingsOpen(false);
    setAboutInitialSection(undefined);
    galleryPushedFromCanvasRef.current = false;
    guidePushedFromCanvasRef.current = false;
    betaPushedFromCanvasRef.current = false;
    settingsPushedFromCanvasRef.current = false;
    if (!aboutOpenRef.current) {
      aboutPushedFromCanvasRef.current = true;
      pushAppRoute({ view: 'about' }, 'push');
    } else {
      pushAppRoute({ view: 'about' }, 'replace');
    }
    setAboutOpen(true);
  }, []);

  const closeAbout = useCallback(() => {
    if (!aboutOpenRef.current) return;
    const currentView = parseAppRoute(window.location.pathname, window.location.search).view;
    if (
      aboutPushedFromCanvasRef.current &&
      (currentView === 'about' || currentView === 'credits')
    ) {
      aboutPushedFromCanvasRef.current = false;
      window.history.back();
      return;
    }
    aboutPushedFromCanvasRef.current = false;
    setAboutInitialSection(undefined);
    setAboutOpen(false);
    const curr = artworkRef.current;
    const isSaved =
      curr.operations.length > 0 ||
      isNonEmptySheetLayer(curr.baseSheet) ||
      Boolean(curr.customSheetSvg);
    pushAppRoute(
      isSaved
        ? { view: 'drawing', artworkId: curr.id }
        : { view: 'sheet', sheetId: curr.sheetId, traceMode: curr.traceMode },
      'push',
    );
  }, []);

  const openBeta = useCallback(() => {
    canvasRef.current?.stopReplay();
    setMenuOpen(false);
    setGalleryOpen(false);
    setGuideOpen(false);
    setAboutOpen(false);
    setSettingsOpen(false);
    galleryPushedFromCanvasRef.current = false;
    guidePushedFromCanvasRef.current = false;
    aboutPushedFromCanvasRef.current = false;
    settingsPushedFromCanvasRef.current = false;
    if (!betaOpenRef.current) {
      betaPushedFromCanvasRef.current = true;
      pushAppRoute({ view: 'beta' }, 'push');
    } else {
      pushAppRoute({ view: 'beta' }, 'replace');
    }
    setBetaOpen(true);
  }, []);

  const closeBeta = useCallback(() => {
    if (!betaOpenRef.current) return;
    if (
      betaPushedFromCanvasRef.current &&
      parseAppRoute(window.location.pathname, window.location.search).view === 'beta'
    ) {
      betaPushedFromCanvasRef.current = false;
      window.history.back();
      return;
    }
    betaPushedFromCanvasRef.current = false;
    setBetaOpen(false);
    const curr = artworkRef.current;
    const isSaved =
      curr.operations.length > 0 ||
      isNonEmptySheetLayer(curr.baseSheet) ||
      Boolean(curr.customSheetSvg);
    pushAppRoute(
      isSaved
        ? { view: 'drawing', artworkId: curr.id }
        : { view: 'sheet', sheetId: curr.sheetId, traceMode: curr.traceMode },
      'push',
    );
  }, []);

  const openSettings = useCallback(() => {
    canvasRef.current?.stopReplay();
    setMenuOpen(false);
    setGalleryOpen(false);
    setGuideOpen(false);
    setAboutOpen(false);
    setBetaOpen(false);
    setInspectorOpen(false);
    galleryPushedFromCanvasRef.current = false;
    guidePushedFromCanvasRef.current = false;
    aboutPushedFromCanvasRef.current = false;
    betaPushedFromCanvasRef.current = false;
    inspectorPushedFromCanvasRef.current = false;
    if (!settingsOpenRef.current) {
      settingsPushedFromCanvasRef.current = true;
      pushAppRoute({ view: 'settings' }, 'push');
    } else {
      pushAppRoute({ view: 'settings' }, 'replace');
    }
    setSettingsOpen(true);
    window.setTimeout(() => {
      void refreshSavedList();
    }, 0);
  }, [refreshSavedList]);

  const closeSettings = useCallback(() => {
    if (!settingsOpenRef.current) return;
    if (
      settingsPushedFromCanvasRef.current &&
      parseAppRoute(window.location.pathname, window.location.search).view === 'settings'
    ) {
      settingsPushedFromCanvasRef.current = false;
      window.history.back();
      return;
    }
    settingsPushedFromCanvasRef.current = false;
    setSettingsOpen(false);
    const curr = artworkRef.current;
    const isSaved =
      curr.operations.length > 0 ||
      isNonEmptySheetLayer(curr.baseSheet) ||
      Boolean(curr.customSheetSvg);
    pushAppRoute(
      isSaved
        ? { view: 'drawing', artworkId: curr.id }
        : { view: 'sheet', sheetId: curr.sheetId, traceMode: curr.traceMode },
      'push',
    );
  }, []);

  const openInspector = useCallback(() => {
    canvasRef.current?.stopReplay();
    setMenuOpen(false);
    setGalleryOpen(false);
    setGuideOpen(false);
    setAboutOpen(false);
    setBetaOpen(false);
    setSettingsOpen(false);
    setDevLabOpen(false);
    galleryPushedFromCanvasRef.current = false;
    guidePushedFromCanvasRef.current = false;
    aboutPushedFromCanvasRef.current = false;
    betaPushedFromCanvasRef.current = false;
    settingsPushedFromCanvasRef.current = false;
    devLabPushedFromCanvasRef.current = false;
    if (!inspectorOpenRef.current) {
      inspectorPushedFromCanvasRef.current = true;
      pushAppRoute({ view: 'inspector' }, 'push');
    } else {
      pushAppRoute({ view: 'inspector' }, 'replace');
    }
    setInspectorOpen(true);
  }, []);

  const closeInspector = useCallback(() => {
    if (!inspectorOpenRef.current) return;
    inspectorPushedFromCanvasRef.current = false;
    setInspectorOpen(false);
    const curr = artworkRef.current;
    const isSaved =
      curr.operations.length > 0 ||
      isNonEmptySheetLayer(curr.baseSheet) ||
      Boolean(curr.customSheetSvg);
    pushAppRoute(
      isSaved
        ? { view: 'drawing', artworkId: curr.id }
        : { view: 'sheet', sheetId: curr.sheetId, traceMode: curr.traceMode },
      'push',
    );
  }, []);

  const openDevLab = useCallback((section: DevLabSection = 'home') => {
    if (!import.meta.env.DEV) return;
    canvasRef.current?.stopReplay();
    setMenuOpen(false);
    setGalleryOpen(false);
    setGuideOpen(false);
    setAboutOpen(false);
    setBetaOpen(false);
    setSettingsOpen(false);
    galleryPushedFromCanvasRef.current = false;
    guidePushedFromCanvasRef.current = false;
    aboutPushedFromCanvasRef.current = false;
    betaPushedFromCanvasRef.current = false;
    settingsPushedFromCanvasRef.current = false;
    if (!devLabOpenRef.current) {
      devLabPushedFromCanvasRef.current = true;
      pushAppRoute({ view: 'dev', section }, 'push');
    } else {
      pushAppRoute({ view: 'dev', section }, 'replace');
    }
    setDevLabSection(section);
    setDevLabOpen(true);
  }, []);

  const closeDevLab = useCallback(() => {
    if (!devLabOpenRef.current) return;
    if (
      devLabPushedFromCanvasRef.current &&
      parseAppRoute(window.location.pathname, window.location.search).view === 'dev'
    ) {
      devLabPushedFromCanvasRef.current = false;
      window.history.back();
      return;
    }
    devLabPushedFromCanvasRef.current = false;
    setDevLabOpen(false);
    const curr = artworkRef.current;
    const isSaved =
      curr.operations.length > 0 ||
      isNonEmptySheetLayer(curr.baseSheet) ||
      Boolean(curr.customSheetSvg);
    pushAppRoute(
      isSaved
        ? { view: 'drawing', artworkId: curr.id }
        : { view: 'sheet', sheetId: curr.sheetId, traceMode: curr.traceMode },
      'push',
    );
  }, []);

  const handleChangeDevLabSection = useCallback((section: DevLabSection) => {
    if (!import.meta.env.DEV) return;
    setDevLabSection(section);
    pushAppRoute({ view: 'dev', section }, 'replace');
  }, []);

  const handleEraseEverything = useCallback(async () => {
    cancelPendingSaves();
    cancelBackgroundSnapshotPriming();
    if (isWebBrowserRuntime()) {
      const result = await clearAllWebAppData();
      if (result.errors.length > 0) {
        throw new Error(result.errors[0]);
      }
    } else {
      const items = await listArtworks().catch(() => savedArtworks);
      for (const item of items) {
        await deleteArtwork(item.artwork.id).catch(() => {});
      }
      const cats = await listCustomCategories().catch(() => customCategoriesRef.current);
      for (const cat of cats) {
        await deleteCustomCategory(cat.id).catch(() => {});
      }
      await resetNativeStorageFolder().catch(() => {});
      await clearRenderCache().catch(() => {});
      clearLineArtMemoryCache();
      await clearAllWebAppData().catch(() => {});
    }
    window.location.replace('/');
  }, [cancelPendingSaves, savedArtworks]);

  useEffect(() => {
    let active = true;
    const onPopState = () => {
      canvasRef.current?.stopReplay();
      closeAllPopovers();
      setEyedropperActive(false);
      void flushPendingSave({ includePng: true });

      const route = parseAppRoute(window.location.pathname, window.location.search);
      syncDocumentCanonical(route);
      if (import.meta.env.DEV && route.view === 'dev') {
        galleryPushedFromCanvasRef.current = false;
        guidePushedFromCanvasRef.current = false;
        aboutPushedFromCanvasRef.current = false;
        betaPushedFromCanvasRef.current = false;
        settingsPushedFromCanvasRef.current = false;
        devLabPushedFromCanvasRef.current = false;
        setGalleryOpen(false);
        setGuideOpen(false);
        setAboutOpen(false);
        setBetaOpen(false);
        setSettingsOpen(false);
        setDevLabSection(route.section);
        setDevLabOpen(true);
        return;
      }

      if (route.view === 'settings') {
        devLabPushedFromCanvasRef.current = false;
        setDevLabOpen(false);
        inspectorPushedFromCanvasRef.current = false;
        setInspectorOpen(false);
        galleryPushedFromCanvasRef.current = false;
        guidePushedFromCanvasRef.current = false;
        aboutPushedFromCanvasRef.current = false;
        betaPushedFromCanvasRef.current = false;
        settingsPushedFromCanvasRef.current = false;
        setGalleryOpen(false);
        setGuideOpen(false);
        setAboutOpen(false);
        setBetaOpen(false);
        setSettingsOpen(true);
        return;
      }

      if (route.view === 'inspector') {
        devLabPushedFromCanvasRef.current = false;
        setDevLabOpen(false);
        galleryPushedFromCanvasRef.current = false;
        guidePushedFromCanvasRef.current = false;
        aboutPushedFromCanvasRef.current = false;
        betaPushedFromCanvasRef.current = false;
        settingsPushedFromCanvasRef.current = false;
        inspectorPushedFromCanvasRef.current = false;
        setGalleryOpen(false);
        setGuideOpen(false);
        setAboutOpen(false);
        setBetaOpen(false);
        setSettingsOpen(false);
        setInspectorOpen(true);
        return;
      }

      if (route.view === 'guide') {
        galleryPushedFromCanvasRef.current = false;
        guidePushedFromCanvasRef.current = false;
        aboutPushedFromCanvasRef.current = false;
        betaPushedFromCanvasRef.current = false;
        settingsPushedFromCanvasRef.current = false;
        inspectorPushedFromCanvasRef.current = false;
        setGalleryOpen(false);
        setAboutOpen(false);
        setBetaOpen(false);
        setSettingsOpen(false);
        setInspectorOpen(false);
        setGuideOpen(true);
        return;
      }

      if (route.view === 'credits' || route.view === 'about') {
        galleryPushedFromCanvasRef.current = false;
        guidePushedFromCanvasRef.current = false;
        aboutPushedFromCanvasRef.current = false;
        betaPushedFromCanvasRef.current = false;
        settingsPushedFromCanvasRef.current = false;
        inspectorPushedFromCanvasRef.current = false;
        setGalleryOpen(false);
        setGuideOpen(false);
        setBetaOpen(false);
        setSettingsOpen(false);
        setInspectorOpen(false);
        setAboutInitialSection(route.view === 'credits' ? 'credits' : undefined);
        setAboutOpen(true);
        return;
      }

      if (route.view === 'beta') {
        galleryPushedFromCanvasRef.current = false;
        guidePushedFromCanvasRef.current = false;
        aboutPushedFromCanvasRef.current = false;
        betaPushedFromCanvasRef.current = false;
        settingsPushedFromCanvasRef.current = false;
        inspectorPushedFromCanvasRef.current = false;
        setGalleryOpen(false);
        setGuideOpen(false);
        setAboutOpen(false);
        setSettingsOpen(false);
        setInspectorOpen(false);
        setBetaOpen(true);
        return;
      }

      if (route.view === 'pages') {
        galleryPushedFromCanvasRef.current = false;
        guidePushedFromCanvasRef.current = false;
        aboutPushedFromCanvasRef.current = false;
        betaPushedFromCanvasRef.current = false;
        settingsPushedFromCanvasRef.current = false;
        inspectorPushedFromCanvasRef.current = false;
        setGuideOpen(false);
        setAboutOpen(false);
        setBetaOpen(false);
        setSettingsOpen(false);
        setInspectorOpen(false);
        setGalleryView((prev) => ({ ...prev, tab: route.tab }));
        setGalleryOpen(true);
        window.setTimeout(() => {
          void refreshSavedList();
        }, 0);
        return;
      }

      galleryPushedFromCanvasRef.current = false;
      guidePushedFromCanvasRef.current = false;
      aboutPushedFromCanvasRef.current = false;
      betaPushedFromCanvasRef.current = false;
      settingsPushedFromCanvasRef.current = false;
      inspectorPushedFromCanvasRef.current = false;
      devLabPushedFromCanvasRef.current = false;
      setGalleryOpen(false);
      setGuideOpen(false);
      setAboutOpen(false);
      setBetaOpen(false);
      setSettingsOpen(false);
      setInspectorOpen(false);
      setDevLabOpen(false);

      const navSeq = ++navigationSeqRef.current;
      if (route.view === 'drawing') {
        if (artworkRef.current.id === route.artworkId) return;
        void listArtworks().then((items) => {
          if (!active || navigationSeqRef.current !== navSeq) return;
          setSavedArtworks(items);
          const match = items.find((item) => item.artwork.id === route.artworkId);
          if (match) {
            applyRestoredSavedArtwork(match.artwork);
          }
        });
        return;
      }

      if (route.view === 'sheet') {
        if (
          artworkRef.current.sheetId === route.sheetId &&
          artworkRef.current.operations.length === 0 &&
          artworkRef.current.traceMode === Boolean(route.traceMode)
        ) {
          return;
        }
        void openSheetByIdNoHistory(
          route.sheetId,
          Boolean(route.traceMode),
          customCategoriesRef.current,
          () => active && navigationSeqRef.current === navSeq,
        );
      }
    };

    window.addEventListener('popstate', onPopState);
    return () => {
      active = false;
      window.removeEventListener('popstate', onPopState);
    };
  }, [
    closeAllPopovers,
    flushPendingSave,
    refreshSavedList,
    applyRestoredSavedArtwork,
    openSheetByIdNoHistory,
  ]);

  const handleRestoreCursor = useCallback(
    (targetCursor: number) => {
      navigationSeqRef.current += 1;
      void flushPendingSave({ includePng: true });
      const clamped = Math.max(0, Math.min(targetCursor, artwork.operations.length));
      const base = createNewArtwork({
        sheetId: artwork.sheetId,
        sheetTitle: artwork.sheetTitle,
        baseSheet: artwork.baseSheet,
        customSheetSvg: artwork.customSheetSvg || undefined,
        traceMode: artwork.traceMode,
        paletteColors: artwork.paletteColors.length > 0 ? [...artwork.paletteColors] : undefined,
      });
      const branched = stampArtworkWrite(
        create(SavedArtworkSchema, {
          ...base,
          operations: artwork.operations.slice(0, clamped),
          cursor: clamped,
          updatedAtMs: BigInt(Date.now()),
        }),
      );
      galleryPushedFromCanvasRef.current = false;
      pushAppRoute({ view: 'drawing', artworkId: branched.id }, 'push');
      artworkRef.current = branched;
      setArtwork(branched);
      void persistArtwork(branched, true).then(() => refreshSavedList());
      showToast(
        clamped === 0
          ? translate('toasts.copiedBlankFromStep')
          : translate('toasts.copiedFromStep', { step: clamped }),
      );
    },
    [artwork, flushPendingSave, persistArtwork, refreshSavedList, showToast],
  );

  const activePalette =
    artwork.paletteColors.length > 0
      ? artwork.paletteColors
      : getDefaultPaletteForSheet(artwork.sheetId);

  const prePickerColorRef = useRef<string | null>(null);
  useEffect(() => {
    if (colorPickerOpen) {
      colorChangedInPickerRef.current = false;
      prePickerColorRef.current = normalizeHex(colorRef.current);
    } else if (wasColorPickerOpenRef.current && colorChangedInPickerRef.current) {
      const prevHex = prePickerColorRef.current;
      const nextHex = normalizeHex(colorRef.current);
      setRecentColors((prev) => {
        const seed = prevHex && prevHex !== nextHex ? [nextHex, prevHex] : [nextHex];
        return [...seed, ...prev].filter((c, i, arr) => arr.indexOf(c) === i).slice(0, 64);
      });
      colorChangedInPickerRef.current = false;
    }
    wasColorPickerOpenRef.current = colorPickerOpen;
  }, [colorPickerOpen]);

  useEffect(() => {
    if (galleryOpen || guideOpen || aboutOpen || betaOpen || settingsOpen || devLabOpen) {
      returnSummonedDock();
    }
  }, [galleryOpen, guideOpen, aboutOpen, betaOpen, settingsOpen, devLabOpen, returnSummonedDock]);

  const selectColor = useCallback(
    (hex: string, addToRecent = false, swatchIndex?: number | null) => {
      userInteractedRef.current = true;
      pendingEyedropperFlightIdRef.current = null;
      const prevHex = normalizeHex(colorRef.current);
      const norm = normalizeHex(hex);
      setColor(norm);
      setEyedropperActive(false);
      if (swatchIndex !== undefined) {
        setSelectedSwatchIndex(swatchIndex);
      } else {
        const matchIdx = activePalette.findIndex((c) => c.toUpperCase() === norm);
        setSelectedSwatchIndex(matchIdx >= 0 ? matchIdx : null);
      }
      // Picking a color while Eraser is selected switches back to the active brush
      setActiveDockTool((prev) =>
        prev === 'eraser' ? strokeToolToLegacyDockTool(activeBrushRef.current) : prev,
      );
      // Keep all physical tool slots in sync with the shared active color
      const curSlotId = activeSlotIdRef.current ?? dockSlotsRef.current[0]?.id ?? null;
      if (curSlotId && !activeSlotIdRef.current) {
        setActiveSlotId(curSlotId);
      }
      setDockSlots((prev) =>
        prev.some((s) => s.color !== norm) ? prev.map((s) => ({ ...s, color: norm })) : prev,
      );
      if (addToRecent) {
        setRecentColors((prev) => {
          const seed = prevHex && prevHex !== norm ? [norm, prevHex] : [norm];
          return [...seed, ...prev].filter((c, i, arr) => arr.indexOf(c) === i).slice(0, 64);
        });
      }
    },
    [activePalette, traceMode],
  );

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement ||
        (e.target instanceof HTMLElement && e.target.isContentEditable)
      ) {
        return;
      }
      const mod = e.metaKey || e.ctrlKey;
      if (import.meta.env.DEV && e.shiftKey && e.altKey && e.code === 'KeyD') {
        e.preventDefault();
        if (devLabOpenRef.current) {
          closeDevLab();
        } else {
          openDevLab('home');
        }
        return;
      }
      const modalBlocking =
        galleryOpen ||
        guideOpen ||
        aboutOpen ||
        betaOpen ||
        settingsOpen ||
        inspectorOpen ||
        devLabOpen;
      if (mod && e.key.toLowerCase() === 'z') {
        if (modalBlocking || isReplaying) return;
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if (mod && e.key.toLowerCase() === 'y') {
        if (modalBlocking || isReplaying) return;
        e.preventDefault();
        handleRedo();
        return;
      }
      if (mod && e.key.toLowerCase() === 'p') {
        if (modalBlocking) return;
        e.preventDefault();
        handlePrintPageRef.current();
        return;
      }
      if (mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 's') {
        if (modalBlocking || isReplaying) return;
        e.preventDefault();
        if (!e.repeat) {
          void handleDownloadPngRef.current(traceMode);
        }
        return;
      }
      if (mod && !e.altKey && !e.shiftKey && (e.key === '[' || e.key === 'ArrowLeft')) {
        if (devLabOpenRef.current) {
          e.preventDefault();
          closeDevLab();
          return;
        }
        if (inspectorOpenRef.current) {
          e.preventDefault();
          openSettings();
          return;
        }
        if (settingsOpenRef.current) {
          e.preventDefault();
          closeSettings();
          return;
        }
        if (betaOpenRef.current) {
          e.preventDefault();
          closeBeta();
          return;
        }
        if (aboutOpenRef.current) {
          e.preventDefault();
          closeAbout();
          return;
        }
        if (guideOpenRef.current) {
          e.preventDefault();
          closeGuide();
          return;
        }
        if (galleryOpenRef.current) {
          e.preventDefault();
          closeGallery();
          return;
        }
      }
      if (!mod && !e.altKey) {
        const k = e.key.toLowerCase();
        if (k === 'escape') {
          if (handlingNativeBackRef.current) return;
          closeAllPopovers();
          returnSummonedDock();
          setEyedropperActive(false);
          if (devLabOpenRef.current) {
            closeDevLab();
          } else if (inspectorOpenRef.current) {
            closeInspector();
          } else if (settingsOpenRef.current) {
            closeSettings();
          } else if (betaOpenRef.current) {
            closeBeta();
          } else if (aboutOpenRef.current) {
            closeAbout();
          } else if (guideOpenRef.current) {
            closeGuide();
          } else if (galleryOpenRef.current) {
            closeGallery();
          }
          if (isReplaying) {
            canvasRef.current?.stopReplay();
          }
          return;
        }
        if (modalBlocking || isReplaying) return;
        const codeMatch = /^(?:Digit|Numpad)([0-9])$/.exec(e.code);
        const shiftedKeyIdx = '!@#$%^&*()'.indexOf(e.key);
        const numIdx = codeMatch
          ? codeMatch[1] === '0'
            ? 9
            : Number(codeMatch[1]) - 1
          : e.shiftKey && shiftedKeyIdx >= 0
            ? shiftedKeyIdx
            : /^[0-9]$/.test(e.key)
              ? e.key === '0'
                ? 9
                : Number(e.key) - 1
              : -1;
        if (numIdx >= 0) {
          if (e.shiftKey) {
            const slots = dockSlotsRef.current;
            if (numIdx < slots.length) {
              e.preventDefault();
              handleSelectDockSlotRef.current?.(slots[numIdx].id);
              return;
            }
            if (numIdx === slots.length) {
              e.preventDefault();
              handleSelectDockTool('eraser');
              return;
            }
            if (numIdx === slots.length + 1) {
              e.preventDefault();
              handleToggleRulerRef.current?.();
              return;
            }
            return;
          }
          if (numIdx < 4) {
            const quickColor = dockRecentColorsRef.current[numIdx];
            if (quickColor) {
              e.preventDefault();
              selectColor(quickColor, true);
              instrumentSound.playColorSelectSound(quickColor);
            }
            return;
          }
        }
        if (k === 'f') handleSelectDockTool('fill');
        else if (k === 'p') handleSelectBrush(StrokeTool.PENCIL);
        else if (k === 'n' || k === 'k') handleSelectBrush(StrokeTool.PEN);
        else if (k === 'm') handleSelectBrush(StrokeTool.MARKER);
        else if (k === 'b') {
          if (activeDockTool === 'fill' || activeDockTool === 'eraser') {
            handleSelectBrush(activeBrush);
          } else {
            handleTapActiveTool();
          }
        }
        else if (k === 'c') handleSelectBrush(StrokeTool.CRAYON);
        else if (k === 'e') handleSelectDockTool('eraser');
        else if (e.key === '[' || e.key === '{') {
          e.preventDefault();
          if (e.shiftKey) {
            handleChangeCurrentToolOpacity(Math.max(0.08, Number((activeOpacity - 0.1).toFixed(2))));
          } else if (activeDockTool !== 'fill') {
            const spec = getBrushRuntimeSpec(freehandTool);
            const delta = Math.max(0.004, activeBrushSize * 0.14);
            handleChangeCurrentToolSize(
              Math.max(spec.minSize, Number((activeBrushSize - delta).toFixed(3))),
            );
          }
        }
        else if (e.key === ']' || e.key === '}') {
          e.preventDefault();
          if (e.shiftKey) {
            handleChangeCurrentToolOpacity(Math.min(1, Number((activeOpacity + 0.1).toFixed(2))));
          } else if (activeDockTool !== 'fill') {
            const spec = getBrushRuntimeSpec(freehandTool);
            const delta = Math.max(0.004, activeBrushSize * 0.14);
            handleChangeCurrentToolSize(
              Math.min(spec.maxSize, Number((activeBrushSize + delta).toFixed(3))),
            );
          }
        }
        else if (k === 't' && !isBlankPage) {
          const nextTrace = !traceMode;
          switchTraceMode(nextTrace, { keepPopoverOpen: sheetModeOpen });
          showToast(nextTrace ? translate('toasts.traceMode') : translate('toasts.colorMode'));
        }
        else if (k === 'g' && traceMode && !isBlankPage) setGuideVisible((prev) => !prev);
        else if (k === 'i') setEyedropperActive((prev) => !prev);
        else if (k === 'd' && !e.shiftKey) {
          e.preventDefault();
          if (summonedDockAnchorRef.current) {
            returnSummonedDock();
          } else {
            const vp = readViewportRect();
            const pt = lastPointerPosRef.current ?? { x: vp.width * 0.5, y: vp.height * 0.5 };
            handleSummonDock(pt);
          }
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    handleUndo,
    handleRedo,
    handleSelectDockTool,
    handleSelectBrush,
    handleTapActiveTool,
    handleSummonDock,
    returnSummonedDock,
    handleChangeCurrentToolSize,
    handleChangeCurrentToolOpacity,
    activeDockTool,
    activeBrush,
    recentBrushes,
    freehandTool,
    activeBrushSize,
    activeOpacity,
    switchTraceMode,
    traceMode,
    sheetModeOpen,
    showToast,
    isBlankPage,
    closeAllPopovers,
    closeGallery,
    closeGuide,
    closeAbout,
    closeBeta,
    galleryOpen,
    guideOpen,
    aboutOpen,
    betaOpen,
    settingsOpen,
    closeSettings,
    devLabOpen,
    openDevLab,
    closeDevLab,
    isReplaying,
    selectColor,
  ]);

  const resolveSheetById = useCallback(
    (sheetId: string) => {
      const builtIn = getSheetById(sheetId);
      if (builtIn) return builtIn;
      for (const cat of customCategories) {
        const match = cat.sheets.find((s) => s.id === sheetId);
        if (match) return customSheetToColoringSheet(cat, match);
      }
      return undefined;
    },
    [customCategories],
  );

  const handleNewBlankPage = useCallback(() => {
    userInteractedRef.current = true;
    navigationSeqRef.current += 1;
    instrumentSound.playPageFlipSound();
    canvasRef.current?.stopReplay();
    void flushPendingSave({ includePng: true });
    const blankPalette = getDefaultPaletteForSheet(BLANK_SHEET_ID);
    const fresh = createNewArtwork({
      sheetId: BLANK_SHEET_ID,
      sheetTitle: BLANK_SHEET.title,
      traceMode: false,
      paletteColors: blankPalette,
    });
    setArtwork(fresh);
    setTraceMode(false);
    setActiveDockTool((prev) => {
      if (prev === 'fill' || prev === 'eraser') {
        return strokeToolToLegacyDockTool(activeBrushRef.current);
      }
      return prev;
    });
    if (blankPalette.length > 0) {
      setColor(blankPalette[0]);
      setSelectedSwatchIndex(0);
      savedColorModePrefs.current.color = blankPalette[0];
    }
    setEyedropperActive(false);
    closeAllPopovers();
    galleryPushedFromCanvasRef.current = false;
    setGalleryOpen(false);
    writeLastOpened({ kind: 'sheet', sheetId: BLANK_SHEET_ID, traceMode: false });
    pushAppRoute({ view: 'sheet', sheetId: BLANK_SHEET_ID, traceMode: false }, 'push');
  }, [flushPendingSave, closeAllPopovers]);

  const handleSaveCustomCategory = useCallback(
    async (category: CustomCategory, toastMessage?: string | null) => {
      await saveCustomCategory(category);
      const all = await listCustomCategories();
      setCustomCategories(all);
      if (toastMessage !== null) {
        showToast(
          toastMessage ??
            translatePlural('toasts.savedCategory', category.sheets.length, {
              label: category.label,
            }),
        );
      }
    },
    [showToast],
  );

  const handleDeleteCustomCategory = useCallback(
    async (id: string) => {
      if (id === CUSTOM_TEMPLATES_CATEGORY_ID) return;
      await deleteCustomCategory(id);
      const all = await listCustomCategories();
      setCustomCategories(all);
      showToast(translate('toasts.removedCategory'));
    },
    [showToast],
  );

  const handleSelectSheet = useCallback(
    (sheet: ColoringSheet, origin?: SheetOpenOrigin) => {
      userInteractedRef.current = true;
      navigationSeqRef.current += 1;
      if (isBlankSheetId(sheet.id)) {
        handleNewBlankPage();
        return;
      }
      triggerSheetOpenFlight(origin);
      instrumentSound.playPageFlipSound();
      canvasRef.current?.stopReplay();
      void flushPendingSave({ includePng: true });

      const applyOpenedSheet = (
        inlineSvg?: string,
        extractedPalette?: string[],
        baseSheetOverride?: SavedArtwork['baseSheet'],
      ) => {
        const sheetPalette =
          extractedPalette && extractedPalette.length >= 2
            ? extractedPalette.slice(0, 6)
            : sheet.suggestedColors && sheet.suggestedColors.length > 0
              ? sheet.suggestedColors.slice(0, 6)
              : getDefaultPaletteForSheet(sheet.id);
        const effectiveBaseSheet = baseSheetOverride ?? sheet.baseSheet;
        const fresh = createNewArtwork({
          sheetId: sheet.id,
          sheetTitle: sheet.title,
          sheetCategory: sheet.category,
          baseSheet: effectiveBaseSheet,
          customSheetSvg: isNonEmptySheetLayer(effectiveBaseSheet) ? undefined : inlineSvg,
          traceMode,
          paletteColors: sheetPalette,
        });
        setArtwork(fresh);
        writeLastOpened({ kind: 'sheet', sheetId: sheet.id, traceMode });
        galleryPushedFromCanvasRef.current = false;
        pushAppRoute({ view: 'sheet', sheetId: sheet.id, traceMode }, 'push');
        if (traceMode) {
          setGuideVisible(true);
          setGuideOpacity((prev) => (prev < 0.08 ? 0.28 : prev));
        } else if (sheetPalette.length > 0) {
          setColor(sheetPalette[0]);
          setSelectedSwatchIndex(0);
          savedColorModePrefs.current = {
            ...savedColorModePrefs.current,
            sheetId: sheet.id,
            color: sheetPalette[0],
            swatchIndex: 0,
          };
        }
        setGalleryOpen(false);
      };

      if (isNonEmptySheetLayer(sheet.baseSheet)) {
        applyOpenedSheet(undefined, undefined, sheet.baseSheet);
        return;
      }

      if (sheet.inlineSvg) {
        applyOpenedSheet(sheet.inlineSvg);
        return;
      }

      // Remote sheet or full-color custom template (data:image/png;...):
      // Switch to the canvas immediately so there is zero UI stall, then dynamically convert to outlines
      if (/^https?:\/\//i.test(sheet.svgUrl) || /^data:image\/(?!svg\+xml)/i.test(sheet.svgUrl)) {
        const initialPalette =
          sheet.suggestedColors && sheet.suggestedColors.length > 0
            ? sheet.suggestedColors.slice(0, 6)
            : getDefaultPaletteForSheet(sheet.id);
        const placeholder = createNewArtwork({
          sheetId: sheet.id,
          sheetTitle: sheet.title,
          sheetCategory: sheet.category,
          traceMode,
          paletteColors: initialPalette,
        });
        const openingId = placeholder.id;
        navigationSeqRef.current += 1;
        artworkRef.current = placeholder;
        setArtwork(placeholder);
        writeLastOpened({ kind: 'sheet', sheetId: sheet.id, traceMode });
        galleryPushedFromCanvasRef.current = false;
        pushAppRoute({ view: 'sheet', sheetId: sheet.id, traceMode }, 'push');
        if (traceMode) {
          setGuideVisible(true);
          setGuideOpacity((prev) => (prev < 0.08 ? 0.28 : prev));
        } else if (initialPalette.length > 0) {
          setColor(initialPalette[0]);
          setSelectedSwatchIndex(0);
          savedColorModePrefs.current = {
            ...savedColorModePrefs.current,
            sheetId: sheet.id,
            color: initialPalette[0],
            swatchIndex: 0,
          };
        }
        setGalleryOpen(false);

        fetchRemoteSheetAsLineArt(sheet.svgUrl, sheet.cropPreset)
          .then(({ svg, suggestedColors }) => {
            if (artworkRef.current.id !== openingId) return;
            const nextPalette =
              suggestedColors.length >= 2 ? suggestedColors.slice(0, 6) : initialPalette;
            setArtwork((prev) =>
              prev.id === openingId
                ? create(SavedArtworkSchema, {
                    ...prev,
                    customSheetSvg: svg,
                    paletteColors: nextPalette,
                  })
                : prev,
            );
            if (!traceModeRef.current && nextPalette.length > 0) {
              setColor(nextPalette[0]);
              setSelectedSwatchIndex(0);
              savedColorModePrefs.current = {
                ...savedColorModePrefs.current,
                sheetId: sheet.id,
                color: nextPalette[0],
                swatchIndex: 0,
              };
            }
          })
          .catch(() => {
            if (artworkRef.current.id === openingId) {
              showToast(translate('toasts.couldNotLoadSheet', { title: sheet.title }));
            }
          });
        return;
      }

      applyOpenedSheet();
    },
    [traceMode, flushPendingSave, handleNewBlankPage, showToast],
  );

  const handleUploadCustomSheet = useCallback(
    (title: string, svg: string) => {
      userInteractedRef.current = true;
      navigationSeqRef.current += 1;
      instrumentSound.playPageFlipSound();
      canvasRef.current?.stopReplay();
      void flushPendingSave({ includePng: true });
      const customPalette = getDefaultPaletteForSheet('custom');
      const fresh = stampArtworkWrite(
        createNewArtwork({
          sheetId: `custom-${Date.now()}`,
          sheetTitle: title,
          customSheetSvg: svg,
          traceMode,
          paletteColors: customPalette,
        }),
      );
      galleryPushedFromCanvasRef.current = false;
      pushAppRoute({ view: 'drawing', artworkId: fresh.id }, 'push');
      artworkRef.current = fresh;
      setArtwork(fresh);
      void persistArtwork(fresh, true);
      if (traceMode) {
        setGuideVisible(true);
        setGuideOpacity((prev) => (prev < 0.08 ? 0.28 : prev));
      } else if (customPalette.length > 0) {
        setColor(customPalette[0]);
        setSelectedSwatchIndex(0);
      }
      setGalleryOpen(false);
      showToast(translate('toasts.importedTitle', { title }));
    },
    [traceMode, flushPendingSave, persistArtwork, showToast],
  );

  const handleSelectSaved = useCallback(
    (saved: SavedArtwork, origin?: SheetOpenOrigin) => {
      userInteractedRef.current = true;
      navigationSeqRef.current += 1;
      triggerSheetOpenFlight(origin);
      instrumentSound.playBookOpenSound();
      canvasRef.current?.stopReplay();
      void flushPendingSave({ includePng: true });
      const opened = stampArtworkRead(saved);
      // Defer non-critical read-timestamp persistence & baseSheet backfill until after the page transition settles
      window.setTimeout(() => {
        void touchArtworkRead(opened).catch(() => {
          // Ignore private browsing quota errors gracefully
        });
        backfillSingleArtworkInBackground(opened);
      }, 450);
      galleryPushedFromCanvasRef.current = false;
      pushAppRoute({ view: 'drawing', artworkId: opened.id }, 'push');
      setArtwork(opened);
      writeLastOpened({ kind: 'saved', artworkId: opened.id });
      const savedPalette =
        saved.paletteColors.length > 0
          ? saved.paletteColors
          : getDefaultPaletteForSheet(saved.sheetId);
      const savedIsBlank =
        !isNonEmptySheetLayer(saved.baseSheet) &&
        !saved.customSheetSvg &&
        isBlankSheetId(saved.sheetId);
      const localStoredForDrawing = readStoredStudioToolState(
        getStudioPrefsKey({
          id: opened.id,
          sheetId: opened.sheetId,
          hasEdits: opened.operations.length > 0,
        }),
      );
      const storedForDrawing = pickFreshestToolState(
        opened.toolState,
        opened.updatedAtMs,
        localStoredForDrawing,
      );
      const effectiveTrace = savedIsBlank
        ? false
        : pickFreshestTraceMode(saved.traceMode, opened.updatedAtMs, localStoredForDrawing);
      if (storedForDrawing) {
        const restored = resolveRestoredToolAndColor({
          palette: savedPalette,
          fallbackTool: savedIsBlank || effectiveTrace ? 'pencil' : 'fill',
          fallbackColor: effectiveTrace
            ? TRACE_DEFAULT_COLOR
            : (savedPalette[0] ?? DEFAULT_SHEET_PALETTE[0]),
          fallbackSwatchIndex: effectiveTrace ? null : savedPalette.length > 0 ? 0 : null,
          stored: storedForDrawing,
        });
        setTraceMode(effectiveTrace);
        setGuideOpacity(storedForDrawing.guideOpacity ?? DEFAULT_GUIDE_OPACITY);
        setGuideVisible(storedForDrawing.guideVisible ?? DEFAULT_GUIDE_VISIBLE);
        setGuideStrokeDelta(storedForDrawing.guideStrokeDelta ?? DEFAULT_GUIDE_STROKE_DELTA);
        setStayInLines(storedForDrawing.stayInLines ?? DEFAULT_STAY_IN_LINES);
        setPaintOverLines(storedForDrawing.paintOverLines ?? DEFAULT_PAINT_OVER_LINES);
        setActiveDockTool(restored.dockTool);
        setColor(restored.color);
        setSelectedSwatchIndex(restored.selectedSwatchIndex);
        const restoredBrush = resolveRestoredActiveBrush(
          storedForDrawing,
          restored.dockTool,
          savedIsBlank || effectiveTrace ? StrokeTool.PENCIL : StrokeTool.MARKER,
        );
        setActiveBrush(restoredBrush);
        setBrushSettings(resolveFullBrushSettings(storedForDrawing));
        setFillOpacity(storedForDrawing.toolOpacities.fill);
        const nextPalette = resolveRestoredDockPalette({
          savedSlots: storedForDrawing.dockSlots,
          savedActiveSlotId: storedForDrawing.activeSlotId,
          paletteColors: savedPalette,
          dockTool: restored.dockTool,
          activeBrush: restoredBrush,
          color: restored.color,
        });
        setDockSlots(nextPalette.slots);
        setActiveSlotId(nextPalette.activeSlotId);
      } else if (savedIsBlank) {
        setTraceMode(false);
        const blankTool =
          activeDockToolRef.current === 'fill' || activeDockToolRef.current === 'eraser'
            ? strokeToolToLegacyDockTool(activeBrushRef.current)
            : activeDockToolRef.current;
        setActiveDockTool(blankTool);
        const blankColor = savedPalette[0] ?? colorRef.current;
        if (savedPalette.length > 0) {
          setColor(savedPalette[0]);
          setSelectedSwatchIndex(0);
        }
        const nextPalette = resolveRestoredDockPalette({
          paletteColors: savedPalette,
          dockTool: blankTool,
          activeBrush: activeBrushRef.current,
          color: blankColor,
        });
        setDockSlots(nextPalette.slots);
        setActiveSlotId(nextPalette.activeSlotId);
      } else if (saved.traceMode) {
        setGuideOpacity(DEFAULT_GUIDE_OPACITY);
        setGuideVisible(DEFAULT_GUIDE_VISIBLE);
        setGuideStrokeDelta(DEFAULT_GUIDE_STROKE_DELTA);
        setStayInLines(DEFAULT_STAY_IN_LINES);
        setPaintOverLines(DEFAULT_PAINT_OVER_LINES);
        if (!traceMode) {
          setTraceMode(true);
          setActiveDockTool('pencil');
          setActiveBrush(StrokeTool.PENCIL);
          setColor(TRACE_DEFAULT_COLOR);
          setSelectedSwatchIndex(null);
        }
        const nextPalette = resolveRestoredDockPalette({
          paletteColors: savedPalette,
          dockTool: 'pencil',
          activeBrush: StrokeTool.PENCIL,
          color: TRACE_DEFAULT_COLOR,
        });
        setDockSlots(nextPalette.slots);
        setActiveSlotId(nextPalette.activeSlotId);
      } else {
        setGuideOpacity(DEFAULT_GUIDE_OPACITY);
        setGuideVisible(DEFAULT_GUIDE_VISIBLE);
        setGuideStrokeDelta(DEFAULT_GUIDE_STROKE_DELTA);
        setStayInLines(DEFAULT_STAY_IN_LINES);
        setPaintOverLines(DEFAULT_PAINT_OVER_LINES);
        if (traceMode) {
          setTraceMode(false);
          setActiveDockTool('fill');
        }
        const colorModeColor = savedPalette[0] ?? colorRef.current;
        if (savedPalette.length > 0) {
          setColor(savedPalette[0]);
          setSelectedSwatchIndex(0);
        }
        const nextPalette = resolveRestoredDockPalette({
          paletteColors: savedPalette,
          dockTool: traceMode ? 'fill' : activeDockToolRef.current,
          activeBrush: activeBrushRef.current,
          color: colorModeColor,
        });
        setDockSlots(nextPalette.slots);
        setActiveSlotId(nextPalette.activeSlotId);
      }
      setGalleryOpen(false);
    },
    [traceMode, flushPendingSave, backfillSingleArtworkInBackground],
  );

  const executeDeleteSaved = useCallback(
    async (id: string) => {
      cancelPendingSaves(id);
      await deleteArtwork(id);
      deleteStoredStudioToolState(id);
      const remaining = await refreshSavedList();
      if (id === artwork.id) {
        if (remaining.length > 0) {
          const fallbackSort =
            galleryViewRef.current.savedSort === 'modified' ? 'modified' : 'opened';
          const fallback =
            sortSavedArtworks(remaining, fallbackSort)[0]?.artwork ?? remaining[0].artwork;
          applyRestoredSavedArtwork(fallback, { markOpened: !galleryOpenRef.current });
          if (!galleryOpenRef.current) {
            pushAppRoute({ view: 'drawing', artworkId: fallback.id }, 'replace');
          }
        } else {
          setArtwork(
            createNewArtwork({
              sheetId: DEFAULT_SHEET.id,
              sheetTitle: DEFAULT_SHEET.title,
              traceMode,
              paletteColors: DEFAULT_SHEET_PALETTE,
            }),
          );
          writeLastOpened({ kind: 'sheet', sheetId: DEFAULT_SHEET.id, traceMode });
          if (!galleryOpenRef.current) {
            pushAppRoute({ view: 'sheet', sheetId: DEFAULT_SHEET.id, traceMode }, 'replace');
          }
          if (traceMode) {
            setGuideVisible(true);
            setGuideOpacity((prev) => (prev < 0.08 ? 0.28 : prev));
          }
        }
      }
      showToast(translate('toasts.drawingDeleted'));
    },
    [
      artwork.id,
      traceMode,
      cancelPendingSaves,
      refreshSavedList,
      applyRestoredSavedArtwork,
      showToast,
    ],
  );

  const handleDeleteSaved = useCallback(
    (id: string) => {
      const target = savedArtworks.find((item) => item.artwork.id === id);
      const label =
        target?.artwork.sheetTitle || (id === artwork.id ? artwork.sheetTitle : '') || 'this drawing';
      setPendingConfirm({
        title: translate('confirm.deleteDrawingTitle'),
        message: translate('confirm.deleteDrawingMessage', { title: label }),
        confirmLabel: translate('confirm.delete'),
        onConfirm: () => {
          setPendingConfirm(null);
          void executeDeleteSaved(id);
        },
      });
    },
    [savedArtworks, artwork.id, artwork.sheetTitle, executeDeleteSaved],
  );

  const executeClearPage = useCallback(() => {
    const next = stampArtworkWrite(
      create(SavedArtworkSchema, {
        ...artwork,
        cursor: 0,
        updatedAtMs: BigInt(Date.now()),
      }),
    );
    setArtwork(next);
    persistArtwork(next, true);
    if (traceMode) {
      setGuideVisible(true);
      setGuideOpacity((prev) => (prev < 0.08 ? 0.28 : prev));
    }
    showToast(translate('toasts.pageCleared'));
  }, [artwork, traceMode, persistArtwork, showToast]);

  const handleClearPage = useCallback(() => {
    setMenuOpen(false);
    returnSummonedDock();
    if (artwork.cursor === 0) return;
    setPendingConfirm({
      title: translate('confirm.clearPageTitle'),
      message: translate('confirm.clearPageMessage'),
      confirmLabel: translate('confirm.clearPage'),
      onConfirm: () => {
        setPendingConfirm(null);
        executeClearPage();
      },
    });
  }, [artwork.cursor, executeClearPage]);

  const handleDownloadPng = useCallback(
    async (
      hideTraceGuide = false,
      anchor?: PopoverAnchor,
      format: ExportFormat = 'png-editable',
    ) => {
      setMenuOpen(false);
      setExportMenuAnchor(null);
      await exportCanvasArtwork({
        canvas: canvasRef.current,
        artwork,
        isBlankPage,
        traceMode,
        hideTraceGuide,
        anchor,
        format,
        currentTool: currentToolStateRef.current,
        attachBaseSvgForPersistence,
        onToast: showToast,
      });
    },
    [artwork, isBlankPage, traceMode, attachBaseSvgForPersistence, showToast],
  );

  const handleDownloadPngRef = useRef(handleDownloadPng);
  handleDownloadPngRef.current = handleDownloadPng;

  const bindCanvasExportHold = useHoldExportMenu<undefined>({
    pencilOnly,
    onTap: (_target, anchor) => {
      void handleDownloadPng(traceMode, anchor, 'png-editable');
    },
    onHoldOrMenu: (_target, anchor) => {
      setColorPickerOpen(false);
      setBrushPickerOpen(false);
      setSheetModeOpen(false);
      setMenuOpen(false);
      setDockArcDismissSeq((seq) => seq + 1);
      setExportMenuAnchor(anchor);
    },
  });

  const handleDownloadSheet = useCallback(
    async (
      sheet: ColoringSheet,
      anchor?: PopoverAnchor,
      format: SheetExportFormat = 'original',
    ) => {
      await exportSheetDownload({
        sheet,
        anchor,
        format,
        onToast: showToast,
      });
    },
    [showToast],
  );

  const handleDownloadSaved = useCallback(
    async (
      item: SavedArtworkListItem,
      anchor?: PopoverAnchor,
      format: ExportFormat = 'png-editable',
    ) => {
      await exportSavedArtworkDownload({
        item,
        anchor,
        format,
        customCategories: customCategoriesRef.current,
        renderArtworkToEmbeddedPngBytes,
        onToast: showToast,
      });
    },
    [renderArtworkToEmbeddedPngBytes, showToast],
  );

  const handleRenameArtwork = useCallback(
    async (artworkId: string, rawTitle: string) => {
      const targetArt =
        artworkId === artwork.id
          ? artwork
          : savedArtworks.find((entry) => entry.artwork.id === artworkId)?.artwork;
      const fallbackTitle = targetArt
        ? !isNonEmptySheetLayer(targetArt.baseSheet) &&
          !targetArt.customSheetSvg &&
          isBlankSheetId(targetArt.sheetId)
          ? 'Blank Page'
          : getSheetById(targetArt.sheetId)?.title || targetArt.sheetTitle || 'Untitled Drawing'
        : 'Untitled Drawing';
      const nextTitle = normalizeArtworkTitle(rawTitle, fallbackTitle);
      if (targetArt && nextTitle === targetArt.sheetTitle) return;
      const nowMs = BigInt(Date.now());

      setSavedArtworks((prev) =>
        prev.map((entry) =>
          entry.artwork.id === artworkId
            ? {
                ...entry,
                artwork: create(SavedArtworkSchema, {
                  ...entry.artwork,
                  sheetTitle: nextTitle,
                  updatedAtMs: nowMs,
                }),
              }
            : entry,
        ),
      );

      if (artworkId === artwork.id) {
        const updated = stampArtworkWrite(
          create(SavedArtworkSchema, {
            ...artwork,
            sheetTitle: nextTitle,
            updatedAtMs: nowMs,
          }),
        );
        setArtwork(updated);
        void persistArtwork(updated, true).then(() => refreshSavedList());
        return;
      }

      try {
        await flushPendingSave({ includePng: true });
        await renameStoredArtwork(artworkId, nextTitle, fallbackTitle);
        await refreshSavedList();
      } catch {
        showToast(translate('toasts.couldNotRename'));
      }
    },
    [artwork, savedArtworks, flushPendingSave, persistArtwork, refreshSavedList, showToast],
  );

  const handleToggleArtworkCompleted = useCallback(
    async (artworkId: string) => {
      const targetArt =
        artworkId === artwork.id
          ? artwork
          : savedArtworks.find((entry) => entry.artwork.id === artworkId)?.artwork;
      if (!targetArt) return;

      const nextStatus = computeNextToggleCompletionStatus(targetArt);

      setSavedArtworks((prev) =>
        prev.map((entry) =>
          entry.artwork.id === artworkId
            ? {
                ...entry,
                artwork: create(SavedArtworkSchema, {
                  ...entry.artwork,
                  completionStatus: nextStatus,
                }),
              }
            : entry,
        ),
      );

      if (artworkId === artwork.id) {
        const updated = stampArtworkWrite(
          create(SavedArtworkSchema, {
            ...artwork,
            completionStatus: nextStatus,
          }),
        );
        artworkRef.current = updated;
        setArtwork(updated);
        showToast(
          nextStatus === CompletionStatus.COMPLETED
            ? translate('toasts.markedCompleted')
            : translate('toasts.markedInProgress'),
        );
        void persistArtwork(updated, true).then(() => refreshSavedList());
        return;
      }

      try {
        await flushPendingSave({ includePng: true });
        await updateSavedArtworkCompletionStatus(artworkId, nextStatus);
        await refreshSavedList();
        showToast(
          nextStatus === CompletionStatus.COMPLETED
            ? translate('toasts.markedCompleted')
            : translate('toasts.markedInProgress'),
        );
      } catch {
        showToast(translate('toasts.couldNotUpdateStatus'));
      }
    },
    [artwork, savedArtworks, flushPendingSave, persistArtwork, refreshSavedList, showToast],
  );

  const handleSaveOrphanedOutlineToMyPages = useCallback(
    async (targetArt: SavedArtwork) => {
      const sheetId = targetArt.sheetId || `custom-${Date.now()}`;
      const baseSheet = isNonEmptySheetLayer(targetArt.baseSheet)
        ? targetArt.baseSheet
        : targetArt.customSheetSvg?.trim()
          ? await convertSvgTextToSheetLayer(targetArt.customSheetSvg.trim(), sheetId)
          : null;
      if (!baseSheet) return;
      const title = targetArt.sheetTitle?.trim() || translate('info.untitledDrawing');
      const existingMyPages = customCategoriesRef.current.find(
        (cat) => cat.id === CUSTOM_TEMPLATES_CATEGORY_ID,
      );
      if (existingMyPages?.sheets.some((s) => s.id === sheetId)) {
        showToast(translate('toasts.outlineAlreadyInMyPages', { title }));
        return;
      }
      const recoveredSheet: CustomCategorySheet = {
        id: sheetId,
        title,
        difficulty: 'medium',
        svgUrl: '',
        baseSheetB64: encodeSheetLayerToBase64(baseSheet),
        suggestedColors: targetArt.paletteColors.length > 0 ? [...targetArt.paletteColors] : undefined,
      };
      const { updatedCategory } = upsertCustomTemplateInCategories(
        customCategoriesRef.current,
        recoveredSheet,
      );
      await handleSaveCustomCategory(
        updatedCategory,
        translate('toasts.savedOutlineToMyPages', { title }),
      );
    },
    [handleSaveCustomCategory, showToast],
  );

  const handleSaveAsCustomTemplate = useCallback(async () => {
    setMenuOpen(false);
    if (savingTemplate) return;
    setSavingTemplate(true);
    try {
      // Preserve the original full-color drawing (omitting only the temporary blue trace guide)
      // so the app converts it to outlines dynamically with the latest algorithm when opened.
      const dataUrl = canvasRef.current?.exportPngDataUrl({ hideTraceGuide: traceMode });
      if (!dataUrl) {
        showToast(translate('toasts.couldNotReadCanvas'));
        return;
      }

      const existingTemplatesCat = customCategories.find(
        (cat) => cat.id === CUSTOM_TEMPLATES_CATEGORY_ID,
      );
      const title = buildCustomTemplateTitle(
        artwork.sheetTitle,
        isBlankPage,
        (existingTemplatesCat?.sheets ?? []).map((s) => s.title),
      );
      const usedColors = extractArtworkUsedColors(artwork);
      const palette =
        usedColors.length >= 2 ? usedColors.slice(0, 6) : artwork.paletteColors.slice(0, 6);

      const newSheet: CustomCategorySheet = {
        id: `${CUSTOM_TEMPLATES_CATEGORY_ID}:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        title,
        difficulty: 'medium',
        svgUrl: dataUrl,
        suggestedColors: palette.length > 0 ? palette : undefined,
      };

      const { updatedCategory, nextCategories } = upsertCustomTemplateInCategories(
        customCategories,
        newSheet,
      );
      await saveCustomCategory(updatedCategory);
      setCustomCategories(nextCategories);
      showToast(translate('toasts.savedTemplate'));
    } catch {
      showToast(translate('toasts.couldNotSaveTemplate'));
    } finally {
      setSavingTemplate(false);
    }
  }, [savingTemplate, traceMode, artwork, customCategories, isBlankPage, showToast]);

  const handleExportArchive = useCallback(
    async (anchor?: PopoverAnchor) => {
      await flushPendingSave({ includePng: true });
      const latestItems = await refreshSavedList();
      const sourceItems = latestItems.length > 0 ? latestItems : savedArtworks;
      await exportArtworkArchiveZip({
        sourceItems,
        customCategories,
        anchor,
        renderArtworkToEmbeddedPngBytes,
        onRefreshSavedList: refreshSavedList,
        onToast: showToast,
      });
    },
    [
      flushPendingSave,
      refreshSavedList,
      savedArtworks,
      customCategories,
      renderArtworkToEmbeddedPngBytes,
      showToast,
    ],
  );

  const handleImportArchive = useCallback(
    async (file: File) => {
      try {
        const bytes = await readBlobBytes(file);
        if (isZipBytes(bytes) && !isArtArchiveFile(file)) {
          const bundle = await extractBackupBundleFromZip(bytes);
          if (bundle.artworks.length === 0 && bundle.customCategories.length === 0) {
            showToast(translate('toasts.zipNoDrawings'));
            return;
          }
          let failedSaves = 0;
          const savedItems =
            bundle.artworks.length > 0
              ? await persistImportedArtworkEntries(
                  bundle.artworks,
                  attachBaseSvgForPersistence,
                  {
                    onEntryError: () => {
                      failedSaves += 1;
                    },
                  },
                )
              : [];
          let addedTemplates = 0;
          let latestCategories = customCategoriesRef.current;
          if (bundle.customCategories.length > 0) {
            const merged = await mergeImportedCustomCategories(
              customCategoriesRef.current,
              bundle.customCategories,
            );
            const migrated = await migrateCustomCategoriesToBaseSheet(merged.nextCategories);
            latestCategories = migrated.nextCategories;
            setCustomCategories(migrated.nextCategories);
            addedTemplates = merged.addedSheets;
          }
          const refreshedZipItems = await refreshSavedList();
          scheduleBackgroundMigrations(refreshedZipItems, latestCategories, () => true);
          const totalSkipped = bundle.skippedCount + failedSaves;
          if (savedItems.length === 1 && addedTemplates === 0) {
            handleSelectSaved(savedItems[0]);
            showToast(
              totalSkipped > 0
                ? translate('toasts.zipOpenedSingleSkipped', {
                    title: savedItems[0].sheetTitle,
                    skipped: totalSkipped,
                  })
                : translate('toasts.zipOpenedSingle', { title: savedItems[0].sheetTitle }),
            );
          } else if (savedItems.length > 0) {
            openGallery('saved');
            if (addedTemplates > 0) {
              showToast(
                totalSkipped > 0
                  ? translate('toasts.zipSavedDrawingsAndTemplatesSkipped', {
                      drawings: savedItems.length,
                      templates: addedTemplates,
                      skipped: totalSkipped,
                    })
                  : translate('toasts.zipSavedDrawingsAndTemplates', {
                      drawings: savedItems.length,
                      templates: addedTemplates,
                    }),
              );
            } else {
              showToast(
                totalSkipped > 0
                  ? translatePlural('toasts.zipSavedDrawingsSkipped', savedItems.length, {
                      skipped: totalSkipped,
                    })
                  : translatePlural('toasts.zipSavedDrawings', savedItems.length),
              );
            }
          } else {
            openGallery('sheets');
            showToast(
              totalSkipped > 0
                ? translatePlural('toasts.zipImportedTemplatesSkipped', addedTemplates, {
                    skipped: totalSkipped,
                  })
                : translatePlural('toasts.zipImportedTemplates', addedTemplates),
            );
          }
          return;
        }
        if (isPngBytes(bytes)) {
          const embedded = await extractArtworkFromPng(bytes);
          if (!embedded) {
            showToast(translate('toasts.pngNoEmbedded'));
            return;
          }
          const [stamped] = await persistImportedArtworkEntries(
            [{ artwork: embedded, pngBytes: bytes }],
            attachBaseSvgForPersistence,
          );
          handleSelectSaved(stamped);
          void refreshSavedList().then((latestItems) => {
            scheduleBackgroundMigrations(latestItems, customCategoriesRef.current, () => true);
          });
          showToast(
            translate('toasts.openedFromPng', {
              title: stamped.sheetTitle || translate('toasts.untitledDrawing'),
            }),
          );
          return;
        }
        const imported = await decodeBackupBytes(bytes);
        const savedItems = await persistImportedArtworkEntries(
          imported.map((artwork) => ({ artwork })),
          attachBaseSvgForPersistence,
        );
        const refreshedBackupItems = await refreshSavedList();
        scheduleBackgroundMigrations(refreshedBackupItems, customCategoriesRef.current, () => true);
        if (savedItems.length === 1) {
          handleSelectSaved(savedItems[0]);
          showToast(translate('toasts.openedTitle', { title: savedItems[0].sheetTitle }));
        } else {
          openGallery('saved');
          showToast(translatePlural('toasts.savedPagesToBook', savedItems.length));
        }
      } catch {
        showToast(translate('toasts.couldNotReadFile'));
      }
    },
    [
      refreshSavedList,
      scheduleBackgroundMigrations,
      handleSelectSaved,
      openGallery,
      attachBaseSvgForPersistence,
      showToast,
    ],
  );

  const handleImportDevTestdataFiles = useCallback(
    async (
      files: { filename: string; url: string }[],
      options?: { openFirst?: boolean },
    ): Promise<{ added: number; skipped: number }> => {
      if (!import.meta.env.DEV) return { added: 0, skipped: 0 };
      const entries: { artwork: SavedArtwork; pngBytes: Uint8Array }[] = [];
      let skipped = 0;
      for (const file of files) {
        try {
          const resp = await fetch(file.url, { cache: 'no-store' });
          if (!resp.ok) {
            skipped += 1;
            continue;
          }
          const bytes = new Uint8Array(await resp.arrayBuffer());
          const embedded = isPngBytes(bytes) ? await extractArtworkFromPng(bytes) : null;
          if (!embedded) {
            skipped += 1;
            continue;
          }
          entries.push({ artwork: embedded, pngBytes: bytes });
        } catch {
          skipped += 1;
        }
      }
      if (entries.length === 0) {
        // i18n-ignore-next-line
        showToast(skipped > 0 ? `Skipped ${skipped} unreadable fixture(s)` : 'No fixtures to import');
        return { added: 0, skipped };
      }
      const saved = await persistImportedArtworkEntries(entries, attachBaseSvgForPersistence);
      await refreshSavedList();
      if (options?.openFirst && saved.length > 0) {
        handleSelectSaved(saved[0]);
        // i18n-ignore-next-line
        showToast(`Opened ${saved[0].sheetTitle || files[0]?.filename || 'test page'}`);
      } else {
        showToast(
          skipped > 0
            ? `Added ${saved.length} test coloring page(s) (${skipped} skipped)` // i18n-ignore
            : `Added ${saved.length} test coloring page(s) to My Book`, // i18n-ignore
        );
      }
      return { added: saved.length, skipped };
    },
    [attachBaseSvgForPersistence, refreshSavedList, handleSelectSaved, showToast],
  );

  const handleOpenDevVectorizedSvg = useCallback(
    async (title: string, svgText: string) => {
      if (!import.meta.env.DEV) return;
      const fresh = createNewArtwork({
        sheetId: `dev-vec-${title}`,
        sheetTitle: `[DEV] ${title}`,
        customSheetSvg: svgText,
        traceMode: false,
      });
      const [stamped] = await persistImportedArtworkEntries(
        [{ artwork: fresh }],
        attachBaseSvgForPersistence,
      );
      await refreshSavedList();
      if (stamped) {
        handleSelectSaved(stamped);
        // i18n-ignore-next-line
        showToast(`Opened vectorized page: ${title}`);
      }
    },
    [attachBaseSvgForPersistence, refreshSavedList, handleSelectSaved, showToast],
  );

  const [devColoringSheetId, setDevColoringSheetId] = useState<string | null>(null);
  const [savingDevColoredPreview, setSavingDevColoredPreview] = useState(false);

  const handleOpenDevSheet = useCallback(
    async (
      sheetId: string,
      options?: { prefillAutoColor?: boolean; paletteColors?: string[] },
    ) => {
      if (!import.meta.env.DEV) return;
      const sheet = getSheetById(sheetId, { includeScheduled: true });
      if (!sheet) return;
      devLabPushedFromCanvasRef.current = false;
      setDevLabOpen(false);
      setDevColoringSheetId(sheet.id);

      if (!options?.prefillAutoColor) {
        handleSelectSheet(sheet);
        return;
      }

      try {
        let seeds: Array<{ x: number; y: number; color: string }> = [];
        let quickPalette: string[] = [];

        // Prefer semantic AI per-region fill plan if available for this sheet
        try {
          const planResp = await fetch(
            `/__dev/region-plan/${encodeURIComponent(sheet.id)}.json`,
            { cache: 'no-store' },
          );
          if (planResp.ok) {
            const planJson = (await planResp.json()) as {
              fills?: Array<{ x: number; y: number; color: string }>;
            };
            if (Array.isArray(planJson.fills) && planJson.fills.length > 0) {
              seeds = planJson.fills.filter(
                (f) => f && Number.isFinite(f.x) && Number.isFinite(f.y) && typeof f.color === 'string',
              );
              const distinctNonWhite: string[] = [];
              for (const f of seeds) {
                const hex = f.color.toUpperCase();
                if (hex === '#FFFFFF' || hex === '#FFFDF5' || hex === '#F5F8FC') continue;
                if (!distinctNonWhite.includes(hex)) distinctNonWhite.push(hex);
                if (distinctNonWhite.length >= 6) break;
              }
              if (distinctNonWhite.length >= 3) {
                quickPalette = distinctNonWhite;
              }
            }
          }
        } catch {
          // Fall back to curated graph auto-color seeds
        }

        if (seeds.length === 0) {
          const spec = resolveLineArtCacheSpec({
            sheetId: sheet.id,
            sheetBaseSheet: sheet.baseSheet,
            sheetSvgUrl: sheet.svgUrl,
            sheetInlineSvg: sheet.inlineSvg,
            cropPreset: sheet.cropPreset,
          });
          const prepared = await prepareLineArt(spec.cacheKey, spec.source);
          const paletteColors =
            options.paletteColors && options.paletteColors.length >= 3
              ? options.paletteColors
              : resolveFallbackCuratedPalette(sheet.id, sheet.category).colors;
          seeds = computeAutoColorFillSeeds(
            prepared.boundaryMask,
            prepared.width,
            prepared.height,
            paletteColors,
            sheet.id,
          );
          quickPalette = paletteColors.slice(0, 6);
        } else if (quickPalette.length === 0) {
          const paletteColors =
            options.paletteColors && options.paletteColors.length >= 3
              ? options.paletteColors
              : resolveFallbackCuratedPalette(sheet.id, sheet.category).colors;
          quickPalette = paletteColors.slice(0, 6);
        }

        if (seeds.length === 0) {
          handleSelectSheet(sheet);
          return;
        }

        userInteractedRef.current = true;
        navigationSeqRef.current += 1;
        instrumentSound.playPageFlipSound();
        canvasRef.current?.stopReplay();
        void flushPendingSave({ includePng: true });

        const ops = seeds.map((s) =>
          createFillOp({
            x: s.x,
            y: s.y,
            color: s.color,
            opacity: 1,
            dynamicBoundary: false,
          }),
        );
        const fresh = createNewArtwork({
          sheetId: sheet.id,
          sheetTitle: sheet.title,
          traceMode: false,
          paletteColors: quickPalette,
        });
        const prefilled = create(SavedArtworkSchema, {
          ...fresh,
          operations: ops,
          cursor: ops.length,
        });
        setTraceMode(false);
        setArtwork(prefilled);
        writeLastOpened({ kind: 'sheet', sheetId: sheet.id, traceMode: false });
        galleryPushedFromCanvasRef.current = false;
        pushAppRoute({ view: 'sheet', sheetId: sheet.id, traceMode: false }, 'push');
        if (quickPalette.length > 0) {
          setColor(quickPalette[0]);
          setSelectedSwatchIndex(0);
          savedColorModePrefs.current = {
            ...savedColorModePrefs.current,
            sheetId: sheet.id,
            color: quickPalette[0],
            swatchIndex: 0,
            tool: 'fill',
          };
        }
        setActiveDockTool('fill');
        // i18n-ignore-next-line
        showToast(`Loaded auto-colored baseline (${ops.length} fills)`);
      } catch {
        handleSelectSheet(sheet);
      }
    },
    [flushPendingSave, handleSelectSheet, showToast],
  );

  const activeBundledSheet = useMemo(
    () =>
      isBlankPage
        ? undefined
        : getSheetById(artwork.sheetId, { includeScheduled: import.meta.env.DEV }),
    [isBlankPage, artwork.sheetId],
  );

  const canSaveDevColoredPreview = Boolean(
    import.meta.env.DEV &&
      !isBlankPage &&
      activeBundledSheet?.svgUrl &&
      resolvePrecomputedSheetThumbUrl(activeBundledSheet.svgUrl) !== null,
  );

  const handleSaveDevColoredPreview = useCallback(async () => {
    if (!import.meta.env.DEV || savingDevColoredPreview) return;
    if (
      !activeBundledSheet?.svgUrl ||
      !resolvePrecomputedSheetThumbUrl(activeBundledSheet.svgUrl)
    ) {
      // i18n-ignore-next-line
      showToast('Only bundled sheets can be saved as repo colored previews.');
      return;
    }
    setMenuOpen(false);
    setSavingDevColoredPreview(true);
    try {
      const payload = await buildEditableArtworkPngAndThumb({
        canvas: canvasRef.current,
        artwork,
        currentTool: currentToolStateRef.current,
        attachBaseSvgForPersistence,
      });
      if (!payload) {
        // i18n-ignore-next-line
        showToast('Could not capture canvas PNG.');
        return;
      }
      const resp = await fetch('/__dev/save-colored-example', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sheetId: artwork.sheetId,
          pngBase64: payload.pngBase64,
          thumbWebpBase64: payload.thumbWebpBase64,
        }),
      });
      if (!resp.ok) {
        const errText = await resp.text().catch(() => `HTTP ${resp.status}`);
        throw new Error(errText);
      }
      const result = (await resp.json()) as {
        pngFilename?: string;
        bundled?: { covered: number; total: number };
      };
      await invalidateSheetThumbCache(activeBundledSheet.svgUrl);
      const progressNote = result.bundled
        ? ` (${result.bundled.covered}/${result.bundled.total} bundled)`
        : '';
      // i18n-ignore-next-line
      showToast(`Saved ${result.pngFilename ?? 'colored preview'} to repo${progressNote}`);
    } catch (err) {
      // i18n-ignore-next-line
      showToast(`Failed to save colored preview: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSavingDevColoredPreview(false);
    }
  }, [
    activeBundledSheet,
    artwork,
    attachBaseSvgForPersistence,
    savingDevColoredPreview,
    showToast,
  ]);

  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [importStudioSession, setImportStudioSession] = useState<{
    files: File[];
    mode: 'gallery' | 'canvas';
    targetCategoryId: string;
  } | null>(null);
  const dragDepthRef = useRef(0);
  const menuImportRef = useRef<HTMLInputElement>(null);
  const lastImportedDropRef = useRef<{ signature: string; at: number } | null>(null);

  const runTemplateImportBatch = useCallback(
    async (
      items: readonly StudioBatchImportItem[],
      targetCategoryId: string,
      openImmediately: boolean = false,
    ) => {
      if (items.length === 0) return false;
      const targetCategory = resolveEditableTemplateTargetCategory(
        customCategoriesRef.current,
        targetCategoryId,
      );
      const pendingTitles = items.map((item) => item.title || 'Custom Page');
      const controller = new AbortController();
      templateImportAbortRef.current?.abort();
      templateImportAbortRef.current = controller;

      setGuideOpen(false);
      setAboutOpen(false);
      closeAllPopovers();
      setTemplateImportError(null);
      if (!openImmediately || items.length > 1) {
        if (!galleryOpenRef.current) {
          openGallery('sheets');
        }
        if (
          galleryViewRef.current.tab !== 'sheets' ||
          galleryViewRef.current.category !== targetCategory.id
        ) {
          updateGalleryView({
            tab: 'sheets',
            category: targetCategory.id,
            searchQuery: '',
            scrollTop: 0,
          });
        }
      }
      setTemplateImportProgress({
        completed: 0,
        total: items.length,
        currentTitle: pendingTitles[0],
        stage: 'analyzing',
        pendingTitles,
        targetCategoryId: targetCategory.id,
      });
      await new Promise<void>((resolve) => window.setTimeout(resolve, 24));

      const batchSheets: CustomCategorySheet[] = [];
      const failedFiles: SkippedImportFile[] = [];
      try {
        const addedSheets = await buildTemplateSheetsFromStudioItems(
          targetCategory.id,
          items,
          (progress) => {
            if (templateImportAbortRef.current === controller) {
              setTemplateImportProgress(progress);
            }
          },
          controller.signal,
          {
            onSheetReady: async (sheet) => {
              batchSheets.push(sheet);
              const updated = mergeStreamedBatchIntoCustomCategory(
                customCategoriesRef.current,
                targetCategory,
                batchSheets,
              );
              await handleSaveCustomCategory(updated, null);
            },
            onFileError: (file, err) => {
              const detail = err instanceof Error && err.message ? err.message : 'Unsupported or unreadable file';
              failedFiles.push({ name: file.name || 'file', detail });
              reportAppError('Template Import', err);
            },
          },
        );
        if (controller.signal.aborted) return true;
        if (addedSheets.length === 0) {
          const msg = translate('gallery.errorCreatePage');
          setTemplateImportError(msg);
          showToast(msg);
          return true;
        }
        const updated = mergeStreamedBatchIntoCustomCategory(
          customCategoriesRef.current,
          targetCategory,
          addedSheets,
        );
        showToast(formatAddedTemplatesToast(addedSheets, updated.label));
        const skippedMsg = formatSkippedImportFilesMessage(failedFiles);
        if (skippedMsg) setTemplateImportError(skippedMsg);
        if (openImmediately && addedSheets.length === 1) {
          handleSelectSheet(customSheetToColoringSheet(updated, addedSheets[0]));
        }
      } catch (err) {
        if (isImportAbortError(err)) {
          if (templateImportAbortRef.current === controller) {
            showToast(
              batchSheets.length > 0
                ? translatePlural('toasts.importCancelledKept', batchSheets.length)
                : translate('toasts.importCancelled'),
            );
          }
        } else {
          const detail =
            err instanceof Error && err.message ? err.message : translate('toasts.couldNotReadFile');
          setTemplateImportError(translate('gallery.errorImportFile', { detail }));
          reportAppError('Template Import', err);
        }
      } finally {
        if (templateImportAbortRef.current === controller) {
          templateImportAbortRef.current = null;
          setTemplateImportProgress(null);
        }
      }
      return true;
    },
    [closeAllPopovers, handleSaveCustomCategory, handleSelectSheet, openGallery, showToast, updateGalleryView],
  );

  const handleConfirmImportStudio = useCallback(
    async (result: ImportStudioResult) => {
      const session = importStudioSession;
      setImportStudioSession(null);
      if (!session) return;

      if (session.mode === 'canvas') {
        if (result.vectorizedSingle) {
          handleUploadCustomSheet(result.title, result.vectorizedSingle.svg);
        }
        return;
      }

      const targetCategory = resolveEditableTemplateTargetCategory(
        customCategoriesRef.current,
        result.categoryId,
      );
      if (result.batchItems && result.batchItems.length > 0) {
        await runTemplateImportBatch(result.batchItems, targetCategory.id, result.openImmediately);
        return;
      }

      if (result.vectorizedSingle) {
        const sheetId = `${targetCategory.id}:studio-${Date.now().toString(36)}`;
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
          targetCategory,
          [sheet],
        );
        if (!result.openImmediately) {
          if (!galleryOpenRef.current) {
            openGallery('sheets');
          }
          if (
            galleryViewRef.current.tab !== 'sheets' ||
            galleryViewRef.current.category !== updated.id
          ) {
            updateGalleryView({
              tab: 'sheets',
              category: updated.id,
              searchQuery: '',
              scrollTop: 0,
            });
          }
        }
        await handleSaveCustomCategory(
          updated,
          formatAddedTemplatesToast([sheet], updated.label),
        );
        if (result.openImmediately) {
          handleSelectSheet(customSheetToColoringSheet(updated, sheet));
        }
      }
    },
    [
      importStudioSession,
      handleUploadCustomSheet,
      runTemplateImportBatch,
      openGallery,
      updateGalleryView,
      handleSaveCustomCategory,
      handleSelectSheet,
    ],
  );

  const handleFilesDrop = useCallback(
    async (files: readonly File[], source: 'drop' | 'paste' = 'drop') => {
      if (files.length === 0) return;

      const now = performance.now();
      const signature = `${files.length}:${files.map((f) => `${f.name}:${f.size}`).join('|')}`;
      const prev = lastImportedDropRef.current;
      if (source === 'drop' && prev && prev.signature === signature && now - prev.at < 450) {
        return;
      }
      lastImportedDropRef.current = { signature, at: now };

      const archiveFiles: File[] = [];
      const editablePngEntries: { artwork: SavedArtwork; pngBytes: Uint8Array }[] = [];
      const templateFiles: File[] = [];

      try {
        for (const file of files) {
          const lower = file.name.toLowerCase();
          const typeLower = (file.type || '').toLowerCase();
          const isArtZip = isArtArchiveFile(file);
          const isBackupExt =
            !isArtZip &&
            (lower.endsWith('.zip') ||
              lower.endsWith('.json') ||
              lower.endsWith('.gz') ||
              lower.endsWith('.pb') ||
              lower.endsWith('.bin'));
          const maybePngOrUnknown =
            typeLower === 'image/png' ||
            lower.endsWith('.png') ||
            (!isArtZip && !isBackupExt && (!lower.includes('.') || typeLower === ''));

          if (isBackupExt) {
            archiveFiles.push(file);
            continue;
          }

          if (maybePngOrUnknown) {
            const bytes = await readBlobBytes(file);
            if (isZipBytes(bytes) && !isArtZip) {
              archiveFiles.push(file);
              continue;
            }
            if (isPngBytes(bytes)) {
              const embedded = await extractArtworkFromPng(bytes);
              if (embedded) {
                editablePngEntries.push({ artwork: embedded, pngBytes: bytes });
                continue;
              }
              templateFiles.push(file);
              continue;
            }
          }

          if (isImportableTemplateImageFile(file)) {
            templateFiles.push(file);
          }
        }

        if (
          archiveFiles.length === 0 &&
          editablePngEntries.length === 0 &&
          templateFiles.length === 0
        ) {
          showToast(
            source === 'paste' ? translate('toasts.pasteHint') : translate('toasts.dropHint'),
          );
          return;
        }

        setGuideOpen(false);
        setAboutOpen(false);
        closeAllPopovers();

        if (editablePngEntries.length > 0) {
          const savedPngs = await persistImportedArtworkEntries(
            editablePngEntries,
            attachBaseSvgForPersistence,
          );
          void refreshSavedList();
          if (templateFiles.length === 0 && archiveFiles.length === 0) {
            if (savedPngs.length === 1) {
              handleSelectSaved(savedPngs[0]);
              showToast(
                translate('toasts.openedFromPng', {
                  title: savedPngs[0].sheetTitle || translate('toasts.untitledDrawing'),
                }),
              );
            } else if (savedPngs.length > 1) {
              openGallery('saved');
              showToast(translatePlural('toasts.savedPagesToBook', savedPngs.length));
            }
          } else if (savedPngs.length > 0) {
            showToast(translatePlural('toasts.savedPagesToBook', savedPngs.length));
          }
        }

        for (const archiveFile of archiveFiles) {
          await handleImportArchive(archiveFile);
        }

        if (templateFiles.length > 0) {
          const targetCategory = resolveEditableTemplateTargetCategory(
            customCategoriesRef.current,
            galleryOpenRef.current && galleryViewRef.current.tab === 'sheets'
              ? galleryViewRef.current.category
              : CUSTOM_TEMPLATES_CATEGORY_ID,
          );
          setTemplateImportError(null);
          setImportStudioSession({
            files: templateFiles,
            mode: 'gallery',
            targetCategoryId: targetCategory.id,
          });
        }
      } catch {
        showToast(
          source === 'paste'
            ? translate('toasts.couldNotOpenPaste')
            : translate('toasts.couldNotOpenDrop'),
        );
      }
    },
    [
      attachBaseSvgForPersistence,
      closeAllPopovers,
      handleImportArchive,
      handleSelectSaved,
      openGallery,
      refreshSavedList,
      showToast,
    ],
  );

  const handleFileDrop = useCallback(
    async (file: File, source: 'drop' | 'paste' = 'drop') => {
      await handleFilesDrop([file], source);
    },
    [handleFilesDrop],
  );

  const handleRemoteImageUrlDrop = useCallback(
    async (imageUrl: string) => {
      try {
        const { svg, suggestedColors } = await fetchRemoteSheetAsLineArt(imageUrl);
        let rawName = '';
        try {
          const parsed = new URL(imageUrl);
          rawName = decodeURIComponent(parsed.pathname.split('/').pop() || '');
        } catch {
          rawName = '';
        }
        const title = resolveImportedSheetTitle(rawName, 'drop');
        setGuideOpen(false);
        setAboutOpen(false);
        closeAllPopovers();
        const targetCategory = resolveEditableTemplateTargetCategory(
          customCategoriesRef.current,
          galleryOpenRef.current && galleryViewRef.current.tab === 'sheets'
            ? galleryViewRef.current.category
            : CUSTOM_TEMPLATES_CATEGORY_ID,
        );
        const sheetId = `${targetCategory.id}:tpl-${Date.now().toString(36)}`;
        const baseSheet = await convertSvgTextToSheetLayer(svg, sheetId);
        const newSheet: CustomCategorySheet = {
          id: sheetId,
          title,
          difficulty: 'medium',
          svgUrl: '',
          baseSheetB64: encodeSheetLayerToBase64(baseSheet),
          suggestedColors: suggestedColors.length >= 2 ? suggestedColors : undefined,
        };
        const updated = appendTemplatesToCustomCategory(targetCategory, [newSheet]);
        await handleSaveCustomCategory(updated, `Added "${title}" to ${updated.label}`);
        if (!galleryOpenRef.current) {
          openGallery('sheets');
        }
        if (
          galleryViewRef.current.tab !== 'sheets' ||
          galleryViewRef.current.category !== updated.id
        ) {
          updateGalleryView({ tab: 'sheets', category: updated.id, searchQuery: '', scrollTop: 0 });
        }
      } catch {
        showToast(translate('toasts.couldNotLoadWebImage'));
      }
    },
    [
      closeAllPopovers,
      handleSaveCustomCategory,
      openGallery,
      showToast,
      updateGalleryView,
    ],
  );

  const handleFileDropRef = useRef(handleFileDrop);
  handleFileDropRef.current = handleFileDrop;
  const handleFilesDropRef = useRef(handleFilesDrop);
  handleFilesDropRef.current = handleFilesDrop;
  const showToastRef = useRef(showToast);
  showToastRef.current = showToast;
  const nativeDropHandshakeSentRef = useRef(false);

  // Keep drag overlay from sticking on iPadOS and receive native iOS/Android shared & dropped files
  useEffect(() => {
    const clearDragState = () => {
      dragDepthRef.current = 0;
      setIsDraggingFile(false);
    };
    const onNativeDrag = (e: Event) => {
      const detail = (e as CustomEvent<{ active?: boolean }>).detail;
      const active = Boolean(detail?.active);
      dragDepthRef.current = active ? 1 : 0;
      setIsDraggingFile(active);
    };
    const deliverNativePayload = (payload: NativeDropPayload | null | undefined) => {
      clearDragState();
      const file = fileFromNativeDropPayload(payload);
      if (file) {
        void handleFileDropRef.current(file, 'drop');
      } else {
        showToastRef.current('Could not read that dropped item');
      }
    };
    const onNativeDrop = (e: Event) => {
      deliverNativePayload((e as CustomEvent<NativeDropPayload>).detail);
    };
    window.addEventListener('dragend', clearDragState);
    window.addEventListener('blur', clearDragState);
    window.addEventListener('colormesomething:nativedrag', onNativeDrag);
    window.addEventListener('colormesomething:nativedrop', onNativeDrop);

    return () => {
      window.removeEventListener('dragend', clearDragState);
      window.removeEventListener('blur', clearDragState);
      window.removeEventListener('colormesomething:nativedrag', onNativeDrag);
      window.removeEventListener('colormesomething:nativedrop', onNativeDrop);
    };
  }, []);

  // Signal native iOS/Android hosts exactly once when startup completes
  useEffect(() => {
    if (!startupReady || nativeDropHandshakeSentRef.current) return;
    nativeDropHandshakeSentRef.current = true;
    const win = window as unknown as {
      __colorMeNativeDropReady?: boolean;
      __colorMePendingNativeDrops?: NativeDropPayload[];
      webkit?: {
        messageHandlers?: {
          colorMeNative?: { postMessage?: (msg: unknown) => void };
        };
      };
      colorMeAndroidInbound?: { ready?: () => void };
    };
    win.__colorMeNativeDropReady = true;
    if (Array.isArray(win.__colorMePendingNativeDrops) && win.__colorMePendingNativeDrops.length > 0) {
      const queued = win.__colorMePendingNativeDrops.splice(0);
      const queuedFiles = queued
        .map((item) => fileFromNativeDropPayload(item))
        .filter((f): f is File => f !== null);
      if (queuedFiles.length > 0) {
        dragDepthRef.current = 0;
        setIsDraggingFile(false);
        void handleFilesDropRef.current(queuedFiles, 'drop');
      }
    }
    try {
      win.webkit?.messageHandlers?.colorMeNative?.postMessage?.({
        action: 'readyForIncomingFiles',
      });
    } catch {
      // Ignore non-iOS environments
    }
    try {
      win.colorMeAndroidInbound?.ready?.();
    } catch {
      // Ignore non-Android environments
    }
  }, [startupReady]);

  // Global clipboard paste (Cmd+V / Ctrl+V / Edit > Paste) works just like drag-and-drop
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (inspectorOpenRef.current) return;
      const target = e.target;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        (target instanceof HTMLElement && target.isContentEditable)
      ) {
        return;
      }
      const file = extractFileFromClipboardData(e.clipboardData);
      if (!file) return;
      e.preventDefault();
      void handleFileDrop(file, 'paste');
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [handleFileDrop]);

  const togglePencilOnly = useCallback(() => {
    setPencilOnly((prev) => {
      const next = !prev;
      writeStoredPencilOnlyPreference(next);
      showToast(next ? translate('toasts.pencilOnlyOn') : translate('toasts.pencilOnlyOff'));
      return next;
    });
  }, [showToast]);

  // Listen for native iPadOS UIPencilInteraction events (double-tap, squeeze, and system pencil-only setting)
  useEffect(() => {
    const onPencilPrefs = (e: Event) => {
      const detail = (e as CustomEvent<{ prefersPencilOnly?: boolean }>).detail;
      if (typeof detail?.prefersPencilOnly !== 'boolean') return;
      if (readStoredPencilOnlyPreference() === null) {
        setPencilOnly(detail.prefersPencilOnly);
      }
    };

    const onPencilAction = (e: Event) => {
      if (
        galleryOpenRef.current ||
        guideOpenRef.current ||
        aboutOpenRef.current ||
        betaOpenRef.current ||
        settingsOpenRef.current ||
        inspectorOpenRef.current ||
        isReplaying
      ) {
        return;
      }
      const detail = (
        e as CustomEvent<{ gesture?: string; action?: NativePencilAction; x?: number; y?: number }>
      ).detail;
      const action = detail?.action;
      if (!action) return;
      const hoverPoint =
        typeof detail.x === 'number' &&
        typeof detail.y === 'number' &&
        Number.isFinite(detail.x) &&
        Number.isFinite(detail.y)
          ? { x: detail.x, y: detail.y }
          : null;

      const effect = resolveNativePencilAction<DockToolId>({
        action,
        activeTool: activeDockToolRef.current,
        previousTool: previousDockToolRef.current,
        previousNonEraserTool: previousNonEraserToolRef.current,
        dockCollapsed,
        colorPickerOpen,
        toolOptionsOpen: brushPickerOpen,
      });

      switch (effect.type) {
        case 'selectTool':
          setPopoverAnchorPoint(null);
          handleSelectDockTool(effect.tool);
          break;
        case 'toggleColorPicker':
          setBrushPickerOpen(false);
          setSheetModeOpen(false);
          setMenuOpen(false);
          setExportMenuAnchor(null);
          setDockArcDismissSeq((seq) => seq + 1);
          setColorPickerOpen((prev) => {
            const next = !prev;
            setPopoverAnchorPoint(next ? hoverPoint : null);
            return next;
          });
          break;
        case 'toggleToolOptions':
          setColorPickerOpen(false);
          setSheetModeOpen(false);
          setMenuOpen(false);
          setExportMenuAnchor(null);
          setDockArcDismissSeq((seq) => seq + 1);
          setBrushPickerOpen((prev) => {
            const next = !prev;
            setPopoverAnchorPoint(next ? hoverPoint : null);
            return next;
          });
          break;
        case 'closePopovers':
          closeAllPopovers();
          break;
        case 'expandAndOpenColorPicker':
          setDockCollapsed(false);
          setBrushPickerOpen(false);
          setSheetModeOpen(false);
          setMenuOpen(false);
          setExportMenuAnchor(null);
          setDockArcDismissSeq((seq) => seq + 1);
          setPopoverAnchorPoint(hoverPoint);
          setColorPickerOpen(true);
          break;
      }
    };

    window.addEventListener('colormesomething:pencilprefs', onPencilPrefs);
    window.addEventListener('colormesomething:pencilaction', onPencilAction);
    return () => {
      window.removeEventListener('colormesomething:pencilprefs', onPencilPrefs);
      window.removeEventListener('colormesomething:pencilaction', onPencilAction);
    };
  }, [
    isReplaying,
    dockCollapsed,
    colorPickerOpen,
    brushPickerOpen,
    handleSelectDockTool,
    closeAllPopovers,
  ]);

  const toggleSoundEnabled = useCallback(() => {
    const next = !soundEnabled;
    setSoundEnabled(next);
    instrumentSound.setEnabled(next);
    if (next) {
      instrumentSound.playToolSelectSound(activeDockTool);
    }
    showToast(next ? translate('toasts.soundsOn') : translate('toasts.soundsOff'));
  }, [soundEnabled, activeDockTool, showToast]);

  const currentSheet = resolveSheetById(artwork.sheetId);
  const isOrphanedTemplate = !isBlankPage && !currentSheet && !isBlankSheetId(artwork.sheetId);
  const activeSavedItem = useMemo(
    () => savedArtworks.find((entry) => entry.artwork.id === artwork.id),
    [savedArtworks, artwork.id],
  );
  const currentSheetCategoryLabel = useMemo(() => {
    const categoryId =
      currentSheet?.category ??
      (artwork.sheetCategory || inferCategoryFromSheetId(resolveCanonicalSheetId(artwork.sheetId)));
    if (!categoryId) return undefined;
    const builtIn = SHEET_CATEGORIES.find((c) => c.id === categoryId);
    if (builtIn) return tCategory(builtIn.id, builtIn.label);
    const custom = customCategories.find((c) => c.id === categoryId);
    return custom?.label ?? categoryId;
  }, [currentSheet, artwork.sheetCategory, artwork.sheetId, customCategories, tCategory]);

  const handleSelectDockSlot = useCallback(
    (slotId: string, options?: { preserveArcs?: boolean }) => {
      const slot = dockSlotsRef.current.find((s) => s.id === slotId);
      if (!slot) return;
      userInteractedRef.current = true;
      setActiveSlotId(slot.id);
      if (slot.kind === 'fill') {
        setFillOpacity(slot.opacity);
        handleSelectDockTool('fill', options);
      } else {
        const brush = slot.brush ?? StrokeTool.MARKER;
        setBrushSettings((prev) => ({
          ...prev,
          [brush]: { size: slot.size, opacity: slot.opacity },
        }));
        handleSelectBrush(brush, options);
      }
    },
    [handleSelectDockTool, handleSelectBrush],
  );
  handleSelectDockSlotRef.current = handleSelectDockSlot;

  const handleTapActiveDockSlot = useCallback((slotId: string) => {
    if (activeSlotIdRef.current !== slotId) {
      setActiveSlotId(slotId);
    }
    setPopoverAnchorPoint(null);
    setColorPickerOpen(false);
    setSheetModeOpen(false);
    setMenuOpen(false);
    setExportMenuAnchor(null);
    setDockArcDismissSeq((seq) => seq + 1);
    setBrushPickerMode('swap');
    setBrushPickerOpen((prev) => !prev);
  }, []);

  const handleDuplicateActiveDockTool = useCallback(() => {
    const curId = activeSlotIdRef.current;
    if (!curId) return;
    const { slots: nextSlots, duplicated } = duplicateDockToolSlot(dockSlotsRef.current, curId);
    if (!duplicated) return;
    setDockSlots(nextSlots);
    setActiveSlotId(duplicated.id);
    instrumentSound.playMenuClickSound(1.16);
  }, []);

  const handleRemoveActiveDockTool = useCallback(() => {
    const slots = dockSlotsRef.current;
    const curId = activeSlotIdRef.current;
    if (!curId || slots.length <= 1) return;
    const idx = slots.findIndex((s) => s.id === curId);
    if (idx < 0) return;
    const nextSlots = slots.filter((s) => s.id !== curId);
    const fallback = nextSlots[Math.min(idx, nextSlots.length - 1)] ?? nextSlots[0];
    setDockSlots(nextSlots);
    setColorPickerOpen(false);
    if (fallback) {
      setActiveSlotId(fallback.id);
      if (fallback.kind === 'fill') {
        setFillOpacity(fallback.opacity);
        handleSelectDockTool('fill');
      } else {
        const brush = fallback.brush ?? StrokeTool.MARKER;
        setBrushSettings((prev) => ({
          ...prev,
          [brush]: { size: fallback.size, opacity: fallback.opacity },
        }));
        handleSelectBrush(brush);
      }
    }
  }, [handleSelectDockTool, handleSelectBrush]);

  const handleToggleRuler = useCallback(() => {
    instrumentSound.playMenuClickSound(1.08);
    setRulerState((prev) => {
      if (prev.visible) {
        return { ...prev, visible: false };
      }
      const vp = readViewportRect();
      return {
        ...prev,
        visible: true,
        x: Math.min(Math.max(prev.x, 80), Math.max(80, vp.width - 80)),
        y: Math.min(Math.max(prev.y, 100), Math.max(100, vp.height - 120)),
      };
    });
  }, []);
  handleToggleRulerRef.current = handleToggleRuler;

  const launchColorFlight = useCallback(
    (hex: string, origin?: { x: number; y: number }, toastMessage?: string) => {
      instrumentSound.prime();
      // Commit the color immediately so painting right after picking never uses the old color
      selectColor(hex, true);
      instrumentSound.playColorSelectSound(hex);
      if (toastMessage) {
        showToast(toastMessage);
      }
      if (origin && typeof document !== 'undefined') {
        const target =
          document.querySelector<HTMLElement>('.pk-wheel-btn') ??
          document.querySelector<HTMLElement>('.pk-minimized-btn') ??
          document.querySelector<HTMLElement>('.pk-tool-slot.selected') ??
          document.querySelector<HTMLElement>('.pk-tool-primary');
        if (target) {
          const rect = target.getBoundingClientRect();
          const toX = rect.left + rect.width * 0.5;
          const toY = rect.top + rect.height * 0.5;
          const nextId = eyedropperFlightIdRef.current + 1;
          eyedropperFlightIdRef.current = nextId;
          pendingEyedropperFlightIdRef.current = nextId;
          setEyedropperFlight({
            id: nextId,
            hex,
            fromX: origin.x,
            fromY: origin.y,
            toX,
            toY,
          });
        }
      }
    },
    [selectColor, showToast],
  );

  const handleEyedropperPick = useCallback(
    (hex: string, origin?: { x: number; y: number }) => {
      setEyedropperActive(false);
      const colorName = getColorName(hex);
      launchColorFlight(hex, origin, translate('toasts.pickedColor', { hex: `${colorName} (${hex})` }));
    },
    [launchColorFlight],
  );

  const handleEyedropperFlightArrive = useCallback((flight: EyedropperFlightEvent) => {
    if (pendingEyedropperFlightIdRef.current !== flight.id) return;
    pendingEyedropperFlightIdRef.current = null;
  }, []);

  const launchToolFlight = useCallback(
    (
      choice: { kind: 'fill' } | { kind: 'brush'; brush: ConcreteStrokeTool },
      origin?: { x: number; y: number },
    ) => {
      instrumentSound.prime();
      setBrushPickerOpen(false);
      setColorPickerOpen(false);
      setSheetModeOpen(false);
      setMenuOpen(false);

      if (origin && typeof document !== 'undefined') {
        const target = document.querySelector<HTMLElement>(
          '.pk-tool-slot.selected, .pk-tool-primary, .pk-add-tool-btn, .pk-minimized-btn',
        );
        if (target) {
          const rect = target.getBoundingClientRect();
          const toX = rect.left + rect.width * 0.5;
          const toY = rect.top + rect.height * 0.5;
          const edge = dockRect?.edge ?? effectiveDockAnchor.edge;
          const targetRotationDeg =
            edge === 'top'
              ? 180
              : edge === 'left'
                ? choice.kind === 'fill'
                  ? 0
                  : 90
                : edge === 'right'
                  ? choice.kind === 'fill'
                    ? 0
                    : -90
                  : 0;
          const nextId = toolFlightIdRef.current + 1;
          toolFlightIdRef.current = nextId;
          pendingToolFlightIdRef.current = nextId;
          instrumentSound.playMenuClickSound(1.16);
          setToolFlight({
            id: nextId,
            kind: choice.kind,
            brush: choice.kind === 'brush' ? choice.brush : undefined,
            color,
            opacity: activeOpacity,
            fromX: origin.x,
            fromY: origin.y,
            toX,
            toY,
            targetRotationDeg,
          });
          return;
        }
      }

      if (choice.kind === 'fill') {
        handleSelectDockTool('fill');
      } else {
        handleSelectBrush(choice.brush);
      }
    },
    [color, activeOpacity, dockRect?.edge, effectiveDockAnchor.edge, handleSelectDockTool, handleSelectBrush],
  );

  const handleAddDockTool = useCallback(
    (
      choice: { kind: 'fill' } | { kind: 'brush'; brush: ConcreteStrokeTool },
      origin?: { x: number; y: number },
    ) => {
      const existing = dockSlotsRef.current;
      if (existing.length >= MAX_DOCK_TOOL_SLOTS) {
        setBrushPickerOpen(false);
        return;
      }
      const nextColor = normalizeHex(colorRef.current);
      const newSlot: DockToolSlotItem =
        choice.kind === 'fill'
          ? {
              id: createDockToolSlotId('fill'),
              kind: 'fill',
              color: nextColor,
              size: getBrushRuntimeSpec(StrokeTool.MARKER).defaultSize,
              opacity: 1,
            }
          : {
              id: createDockToolSlotId('brush'),
              kind: 'brush',
              brush: choice.brush,
              color: nextColor,
              size: getBrushRuntimeSpec(choice.brush).defaultSize,
              opacity: getBrushRuntimeSpec(choice.brush).defaultOpacity,
            };

      setDockSlots((prev) => [...prev, newSlot]);
      setActiveSlotId(newSlot.id);
      setColor(newSlot.color);
      if (newSlot.kind === 'fill') {
        setFillOpacity(newSlot.opacity);
      } else if (newSlot.brush !== undefined) {
        setBrushSettings((prev) => ({
          ...prev,
          [newSlot.brush!]: { size: newSlot.size, opacity: newSlot.opacity },
        }));
      }
      launchToolFlight(choice, origin);
    },
    [launchToolFlight],
  );

  const handleSwapActiveDockTool = useCallback(
    (
      choice: { kind: 'fill' } | { kind: 'brush'; brush: ConcreteStrokeTool },
      origin?: { x: number; y: number },
    ) => {
      const curId = activeSlotIdRef.current;
      if (!curId) {
        handleAddDockTool(choice, origin);
        return;
      }
      const { slots: nextSlots, updated } = swapDockToolSlotKind(dockSlotsRef.current, curId, choice);
      if (!updated) {
        handleAddDockTool(choice, origin);
        return;
      }
      setDockSlots(nextSlots);
      if (updated.kind === 'fill') {
        setFillOpacity(updated.opacity);
      } else if (updated.brush !== undefined) {
        setBrushSettings((prev) => ({
          ...prev,
          [updated.brush!]: { size: updated.size, opacity: updated.opacity },
        }));
      }
      launchToolFlight(choice, origin);
    },
    [handleAddDockTool, launchToolFlight],
  );

  const handleToolFlightArrive = useCallback(
    (flight: ToolSwitchFlightEvent) => {
      if (pendingToolFlightIdRef.current !== flight.id) return;
      pendingToolFlightIdRef.current = null;
      if (flight.kind === 'fill') {
        handleSelectDockTool('fill');
      } else if (flight.brush !== undefined) {
        handleSelectBrush(flight.brush);
      }
    },
    [handleSelectDockTool, handleSelectBrush],
  );

  const { strokes, fills } = countArtworkOps(artwork);
  const totalSteps = strokes + fills;
  const pictureColors = useMemo(
    () => extractArtworkUsedColors(artwork),
    [artwork.operations, artwork.cursor],
  );
  const dockRecentColors = useMemo(
    () => buildDockRecentColors(color, recentColors, pictureColors, activePalette, 4),
    [color, recentColors, pictureColors, activePalette],
  );
  dockRecentColorsRef.current = dockRecentColors;
  const colorPickerRecentAtBottom = (dockRect?.edge ?? effectiveDockAnchor.edge) !== 'top';
  const colorPickerHasTwoRecentRows = useMemo(() => {
    const maxSwatches = colorPickerRecentAtBottom ? 16 : 15;
    const firstRowCapacity = colorPickerRecentAtBottom ? 8 : 7;
    return (
      buildAutoPaletteSwatches(recentColors, activePalette, pictureColors, maxSwatches).length >
      firstRowCapacity
    );
  }, [recentColors, activePalette, pictureColors, colorPickerRecentAtBottom]);

  const popoverViewport = readViewportRect();

  const makeDockedPopoverStyle = (width: number, height: number): React.CSSProperties | undefined => {
    const clampedWidth = Math.min(width, Math.max(240, popoverViewport.width - 20));
    const clampedHeight = Math.min(height, Math.max(240, popoverViewport.height - 108));
    if (popoverAnchorPoint) {
      const pos = computePopoverStyleForPoint(
        popoverAnchorPoint,
        clampedWidth,
        clampedHeight,
        popoverViewport,
      );
      return {
        left: pos.left,
        top: pos.top,
        right: 'auto',
        bottom: 'auto',
        transform: 'none',
      };
    }
    if (!dockRect) return undefined;
    const pos = computePopoverStyleForDock(
      dockRect,
      dockRect.edge,
      clampedWidth,
      clampedHeight,
      popoverViewport,
    );
    return {
      left: pos.left,
      top: pos.top,
      right: 'auto',
      bottom: 'auto',
      transform: 'none',
    };
  };

  const handlingNativeBackRef = useRef(false);
  const nativeBackStateRef = useRef({
    hasPendingConfirm: false,
    hasImportStudio: false,
    isReplaying: false,
    hasOpenPopoverOrPanel: false,
  });
  nativeBackStateRef.current = {
    hasPendingConfirm: Boolean(pendingConfirm),
    hasImportStudio: Boolean(importStudioSession),
    isReplaying,
    hasOpenPopoverOrPanel:
      colorPickerOpen ||
      brushPickerOpen ||
      sheetModeOpen ||
      menuOpen ||
      pagesQuickMenuOpen ||
      infoPanelOpen ||
      Boolean(exportMenuAnchor) ||
      eyedropperActive,
  };

  useEffect(() => {
    const win = window as Window & { __colorMeHandleNativeBack?: () => void };
    win.__colorMeHandleNativeBack = () => {
      // Let any nested capture-phase dialog/popover (TemplateChoiceDialog, ConfirmDialog,
      // CategoryCreatorModal, ImportStudioModal, info popovers, select menus) close itself first.
      handlingNativeBackRef.current = true;
      let handledByNested = false;
      try {
        const ev = new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        });
        window.dispatchEvent(ev);
        handledByNested = ev.defaultPrevented;
      } finally {
        handlingNativeBackRef.current = false;
      }
      if (handledByNested) return;

      const s = nativeBackStateRef.current;
      const action = resolveNativeBackAction({
        hasPendingConfirm: s.hasPendingConfirm,
        hasImportStudio: s.hasImportStudio,
        devLabOpen: devLabOpenRef.current,
        inspectorOpen: inspectorOpenRef.current,
        settingsOpen: settingsOpenRef.current,
        betaOpen: betaOpenRef.current,
        aboutOpen: aboutOpenRef.current,
        guideOpen: guideOpenRef.current,
        galleryOpen: galleryOpenRef.current,
        isReplaying: s.isReplaying,
        hasOpenPopoverOrPanel: s.hasOpenPopoverOrPanel,
      });

      switch (action) {
        case 'dismiss-confirm':
          setPendingConfirm(null);
          return;
        case 'dismiss-import-studio':
          setImportStudioSession(null);
          return;
        case 'close-dev-lab':
          closeDevLab();
          return;
        case 'close-inspector':
          openSettings();
          return;
        case 'close-settings':
          closeSettings();
          return;
        case 'close-beta':
          closeBeta();
          return;
        case 'close-about':
          closeAbout();
          return;
        case 'close-guide':
          closeGuide();
          return;
        case 'close-gallery':
          closeGallery();
          return;
        case 'stop-replay':
          canvasRef.current?.stopReplay();
          return;
        case 'close-popovers':
          closeAllPopovers();
          setInfoPanelOpen(false);
          setEyedropperActive(false);
          return;
        case 'exit-app': {
          let exited = false;
          const finishExit = () => {
            if (exited) return;
            exited = true;
            exitNativeAndroidApp();
          };
          window.setTimeout(finishExit, 350);
          void flushPendingSave({ includePng: true }).finally(finishExit);
          return;
        }
      }
    };
    return () => {
      delete win.__colorMeHandleNativeBack;
    };
  }, [
    closeAbout,
    closeAllPopovers,
    closeBeta,
    closeDevLab,
    closeGallery,
    closeGuide,
    closeSettings,
    flushPendingSave,
  ]);

  const makeSheetModePopoverStyle = (): React.CSSProperties | undefined => {
    const btn = sheetModeBtnRef.current;
    if (!btn) return undefined;
    const btnRect = btn.getBoundingClientRect();
    const untransformedBottom = btnRect.bottom + (btn.offsetHeight - btnRect.height) / 2;
    const width = Math.min(304, Math.max(240, popoverViewport.width - 24));
    const minLeft = 12 + (popoverViewport.safeLeft ?? 0);
    const maxLeft = Math.max(
      minLeft,
      popoverViewport.width - width - 12 - (popoverViewport.safeRight ?? 0),
    );
    const anchoredLeft = btnRect.left;
    const left = Math.round(Math.min(Math.max(anchoredLeft, minLeft), maxLeft));
    const top = Math.round(untransformedBottom + 8);
    return {
      left,
      top,
      right: 'auto',
      bottom: 'auto',
      transform: 'none',
    };
  };

  const shellRef = useRef<HTMLDivElement>(null);
  const printImgRef = useRef<HTMLImageElement>(null);
  const printInFlightRef = useRef(false);

  const preparePrintImage = useCallback((): string | null => {
    const hideGuide = traceMode && totalSteps > 0;
    const dataUrl = canvasRef.current?.exportPngDataUrl({ hideTraceGuide: hideGuide });
    const img = printImgRef.current;
    const shell = shellRef.current;
    if (dataUrl && img && shell) {
      img.src = dataUrl;
      shell.dataset.printReady = 'true';
      return dataUrl;
    }
    return null;
  }, [traceMode, totalSteps]);

  const cleanupPrintImage = useCallback(() => {
    printInFlightRef.current = false;
    const img = printImgRef.current;
    const shell = shellRef.current;
    if (img) {
      img.removeAttribute('src');
    }
    if (shell) {
      delete shell.dataset.printReady;
    }
  }, []);

  const handlePrintPage = useCallback(
    (anchor?: PopoverAnchor) => {
      setMenuOpen(false);
      const hideGuide = traceMode && totalSteps > 0;
      const directDataUrl = canvasRef.current?.exportPngDataUrl({ hideTraceGuide: hideGuide });
      if (
        directDataUrl &&
        printImageNatively(directDataUrl, artwork.sheetTitle || 'Color Me Something', anchor)
      ) {
        return;
      }

      const dataUrl = preparePrintImage();
      if (!dataUrl || !printImgRef.current) {
        window.print();
        return;
      }
      printInFlightRef.current = true;
      const img = printImgRef.current;
      const runPrint = () => {
        requestAnimationFrame(() => {
          window.print();
          window.setTimeout(() => {
            if (printInFlightRef.current) {
              cleanupPrintImage();
            }
          }, 1500);
        });
      };
      if (typeof img.decode === 'function') {
        img.decode().then(runPrint, runPrint);
      } else if (img.complete) {
        runPrint();
      } else {
        img.onload = runPrint;
        img.onerror = runPrint;
      }
    },
    [artwork.sheetTitle, traceMode, totalSteps, preparePrintImage, cleanupPrintImage],
  );

  const handlePrintPageRef = useRef(handlePrintPage);
  handlePrintPageRef.current = handlePrintPage;

  useEffect(() => {
    const onBeforePrint = () => {
      if (!printInFlightRef.current) {
        preparePrintImage();
      }
    };
    const onAfterPrint = () => {
      cleanupPrintImage();
    };
    window.addEventListener('beforeprint', onBeforePrint);
    window.addEventListener('afterprint', onAfterPrint);
    return () => {
      window.removeEventListener('beforeprint', onBeforePrint);
      window.removeEventListener('afterprint', onAfterPrint);
    };
  }, [preparePrintImage, cleanupPrintImage]);

  return (
    <div
      ref={shellRef}
      className="notes-shell"
      onDragStart={(e) => {
        // Never allow in-app UI/canvas drags to trigger the external file-drop overlay
        e.preventDefault();
      }}
      onPointerDown={(e) => {
        if (dragDepthRef.current > 0) {
          dragDepthRef.current = 0;
          setIsDraggingFile(false);
        }
        if (
          (colorPickerOpen ||
            brushPickerOpen ||
            sheetModeOpen ||
            menuOpen ||
            pagesQuickMenuOpen ||
            Boolean(exportMenuAnchor)) &&
          shouldDismissPopoversOnOutsidePointerDown({
            pencilOnly,
            pointerType: e.pointerType,
            width: e.width,
            height: e.height,
            penActive: penInteraction.isPenActive(),
          })
        ) {
          closeAllPopovers();
        }
      }}
      onDragEnter={(e) => {
        if (inspectorOpenRef.current) return;
        if (!isLikelyImportableDrag(e.dataTransfer)) return;
        e.preventDefault();
        dragDepthRef.current += 1;
        setIsDraggingFile(true);
      }}
      onDragOver={(e) => {
        if (inspectorOpenRef.current) return;
        if (!isLikelyImportableDrag(e.dataTransfer)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
      }}
      onDragLeave={(e) => {
        if (inspectorOpenRef.current) return;
        if (!isLikelyImportableDrag(e.dataTransfer)) return;
        e.preventDefault();
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) {
          setIsDraggingFile(false);
        }
      }}
      onDrop={(e) => {
        if (inspectorOpenRef.current) return;
        e.preventDefault();
        dragDepthRef.current = 0;
        setIsDraggingFile(false);
        const files = extractFilesFromTransferData(e.dataTransfer);
        if (files.length > 0) {
          void handleFilesDrop(files, 'drop');
          return;
        }
        const imageUrl = extractImageUrlFromTransfer(e.dataTransfer);
        if (imageUrl) {
          void handleRemoteImageUrlDrop(imageUrl);
        }
      }}
    >
      {/* Minimal Single-Row iOS / iPadOS Notes Top Navigation */}
      <header className="notes-nav">
        <div className="notes-nav-left">
          <div
            className="gallery-tabs notes-nav-tabs"
            role="navigation"
            aria-label={t('nav.pages')}
          >
            <a
              ref={pagesBtnRef}
              href="/pages"
              draggable={false}
              className={`gallery-tab notes-pages-btn ${pagesQuickMenuOpen ? 'is-quick-open' : ''}`}
              onPointerDown={handlePagesBtnPointerDown}
              onContextMenu={(e) => {
                if (pagesQuickMenuOpen || pagesQuickPointerIdRef.current !== null) {
                  e.preventDefault();
                }
              }}
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                e.preventDefault();
                if (performance.now() < pagesQuickSuppressClickUntilRef.current) return;
                if (pagesQuickMenuOpen) {
                  setPagesQuickMenuOpen(false);
                  setPagesQuickHighlightIdx(null);
                  return;
                }
                openGallery();
              }}
              aria-label={t('nav.openPages')}
              title={t('nav.pagesHoldHint')}
              aria-haspopup="menu"
              aria-expanded={galleryOpen || pagesQuickMenuOpen}
            >
              <BookOpen size={15} />
              <span>{t('nav.pages')}</span>
            </a>
          </div>

          <button
            ref={infoPanelBtnRef}
            type="button"
            className={`notes-circle-btn ${infoPanelOpen ? 'active' : ''}`}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => {
              if (!infoPanelOpen) {
                closeAllPopovers();
                const btn = infoPanelBtnRef.current;
                if (btn) {
                  const r = btn.getBoundingClientRect();
                  const dx = (btn.offsetWidth - r.width) / 2;
                  const dy = (btn.offsetHeight - r.height) / 2;
                  setInfoPanelAnchorRect({
                    left: r.left - dx,
                    top: r.top - dy,
                    width: btn.offsetWidth || r.width,
                    height: btn.offsetHeight || r.height,
                  });
                } else {
                  setInfoPanelAnchorRect(null);
                }
              }
              setInfoPanelOpen((prev) => !prev);
            }}
            aria-label={t('nav.templateInfo')}
            aria-expanded={infoPanelOpen}
            title={t('nav.templateInfo')}
          >
            <ImageIcon size={18} strokeWidth={2.05} />
          </button>

          {!isBlankPage && (() => {
            const colorLineMode = resolveColorLineMode(stayInLines, paintOverLines);
            const sheetModeLabel = traceMode
              ? t('sheetMode.trace')
              : colorLineMode === 'over'
                ? t('sheetMode.colorOver')
                : colorLineMode === 'inside'
                  ? t('sheetMode.colorInside')
                  : t('sheetMode.colorUnder');
            return (
            <button
              ref={sheetModeBtnRef}
              type="button"
              className={`notes-sheet-mode-btn ${traceMode ? 'is-trace' : ''} ${sheetModeOpen ? 'open' : ''}`}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => {
                setColorPickerOpen(false);
                setBrushPickerOpen(false);
                setMenuOpen(false);
                setExportMenuAnchor(null);
                setDockArcDismissSeq((seq) => seq + 1);
                setSheetModeOpen((prev) => !prev);
              }}
              aria-label={t('nav.sheetMode', {
                mode: sheetModeLabel,
              })}
              aria-haspopup="dialog"
              aria-expanded={sheetModeOpen}
              title={t('nav.sheetMode', {
                mode: sheetModeLabel,
              })}
            >
              <SheetModeGlyph traceMode={traceMode} size={17} />
              <span className="notes-sheet-mode-label">
                {sheetModeLabel}
              </span>
              <ChevronDown
                size={13}
                strokeWidth={2.3}
                className="notes-sheet-mode-caret"
                aria-hidden="true"
              />
            </button>
            );
          })()}
        </div>

        {/* Native iOS Notes Right Action Cluster */}
        <div className="notes-nav-right">
          <div className="notes-undo-pill">
            <button
              type="button"
              className="notes-icon-btn"
              disabled={!canUndo}
              onClick={handleUndo}
              aria-label={t('nav.undo')}
              title={t('nav.undoHint')}
            >
              <Undo2 size={18} strokeWidth={2.1} />
            </button>
            <span className="notes-pill-sep" aria-hidden="true" />
            <button
              type="button"
              className="notes-icon-btn"
              disabled={!canRedo}
              onClick={handleRedo}
              aria-label={t('nav.redo')}
              title={t('nav.redoHint')}
            >
              <Redo2 size={18} strokeWidth={2.1} />
            </button>
          </div>

          {isWeb && (
            <a
              href="/beta"
              className="notes-beta-pill hide-on-phone"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                e.preventDefault();
                openBeta();
              }}
              aria-label={t('nav.getAppBeta')}
              title={t('nav.getAppBeta')}
            >
              <Smartphone size={14} strokeWidth={2.1} aria-hidden="true" />
              <span>{t('nav.getApp')}</span>
              <span className="notes-beta-tag">{t('common.beta')}</span>
            </a>
          )}

          <button
            type="button"
            className={`notes-circle-btn ${exportMenuAnchor ? 'active' : ''}`}
            aria-label={t('nav.saveImage')}
            title={t('nav.saveImageHint')}
            {...bindCanvasExportHold(undefined)}
          >
            <Share size={17} strokeWidth={2} />
          </button>

          <button
            type="button"
            className={`notes-circle-btn ${menuOpen ? 'active' : ''}`}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => {
              setColorPickerOpen(false);
              setBrushPickerOpen(false);
              setSheetModeOpen(false);
              setExportMenuAnchor(null);
              setDockArcDismissSeq((seq) => seq + 1);
              setMenuOpen((prev) => !prev);
            }}
            aria-label={t('nav.moreOptions')}
            aria-expanded={menuOpen}
          >
            <MoreHorizontal size={19} strokeWidth={2.2} />
          </button>
        </div>
      </header>

      {/* Full-Bleed Paper Canvas */}
      {startupReady ? (
        <ColoringCanvas
          ref={canvasRef}
          artwork={artwork}
          sheetSvgUrl={currentSheet?.svgUrl}
          sheetCropPreset={currentSheet?.cropPreset}
          savedPreviewUrl={activeSavedItem?.thumbnailDataUrl}
          traceMode={traceMode}
          isFillTool={activeDockTool === 'fill'}
          freehandTool={freehandTool}
          color={color}
          opacity={activeOpacity}
          brushSize={activeBrushSize}
          guideOpacity={guideOpacity}
          guideVisible={guideVisible}
          guideStrokeDelta={guideStrokeDelta}
          stayInLines={stayInLines}
          paintOverLines={paintOverLines}
          eyedropperActive={eyedropperActive}
          rulerState={rulerState}
          pencilOnly={pencilOnly}
          controlsOpen={
            colorPickerOpen ||
            brushPickerOpen ||
            sheetModeOpen ||
            menuOpen ||
            pagesQuickMenuOpen ||
            Boolean(exportMenuAnchor)
          }
          suspended={
            galleryOpen ||
            guideOpen ||
            aboutOpen ||
            betaOpen ||
            settingsOpen ||
            inspectorOpen ||
            devLabOpen
          }
          suppressLoadingOverlay={Boolean(sheetOpenFlight)}
          onCommitOperation={handleCommitOperation}
          onPickColor={handleEyedropperPick}
          onUndoGesture={() => {
            if (canUndo) {
              handleUndo();
              showToast(t('toasts.undo'));
            }
          }}
          onRedoGesture={() => {
            if (canRedo) {
              handleRedo();
              showToast(t('toasts.redo'));
            }
          }}
          onPenDetected={() => {
            showToast(translate('toasts.applePencilActive'));
          }}
          onReplayStateChange={(active) => {
            setIsReplaying(active);
            if (active) {
              closeAllPopovers();
              returnSummonedDock();
              setEyedropperActive(false);
            }
          }}
          onRestoreCursor={handleRestoreCursor}
          onOpenPages={() => openGallery('sheets')}
          onDismissPopovers={closeAllPopovers}
          onCanvasDisplayMetrics={setCanvasDisplayMetrics}
          onCanvasReady={setCanvasReadyArtworkId}
          onSummonDock={handleSummonDock}
          onCanvasSurfaceTouch={returnSummonedDock}
          onToast={showToast}
        />
      ) : (
        <div className="canvas-stage" aria-busy="true" />
      )}

      {/* Persistent Template Reference & Info Panel */}
      {infoPanelOpen && startupReady && (
        <CanvasInfoPanel
          artwork={artwork}
          savedItem={activeSavedItem}
          sheet={currentSheet}
          categoryLabel={currentSheetCategoryLabel}
          isBlankPage={isBlankPage}
          isOrphanedTemplate={isOrphanedTemplate}
          eyedropperActive={eyedropperActive}
          anchorRect={infoPanelAnchorRect}
          onRenameArtwork={handleRenameArtwork}
          onToggleCompleted={handleToggleArtworkCompleted}
          onSaveOrphanedOutline={handleSaveOrphanedOutlineToMyPages}
          onPickColor={handleEyedropperPick}
          onRegenerateCanvas={() => {
            void handleRegenerateCanvas();
          }}
          onToast={showToast}
          onClose={() => setInfoPanelOpen(false)}
        />
      )}

      {/* Procreate-Style Slim Vertical Size & Opacity Edge Sliders */}
      {startupReady && !isReplaying && !dockCollapsed && (
        <CanvasEdgeSliders
          side={edgeSliderSide}
          isFillTool={activeDockTool === 'fill'}
          activeTool={freehandTool}
          color={color}
          size={activeBrushSize}
          opacity={activeOpacity}
          canvasWidth={canvasDisplayMetrics.width}
          canvasScale={canvasDisplayMetrics.scale}
          pencilOnly={pencilOnly}
          onChangeSize={handleChangeCurrentToolSize}
          onChangeOpacity={handleChangeCurrentToolOpacity}
        />
      )}

      {/* Movable & Rotatable Physical Straightedge Ruler */}
      {startupReady && !isReplaying && rulerState.visible && (
        <CanvasRuler
          ruler={rulerState}
          onChange={setRulerState}
          onClose={() => setRulerState((prev) => ({ ...prev, visible: false }))}
        />
      )}

      {/* Floating Movable Apple Notes / PencilKit Palette Dock (hidden during Replay playback or before startup settles) */}
      {startupReady && !isReplaying && (
        <PencilKitDock
          activeTool={activeDockTool}
          activeBrush={activeBrush}
          toolSlots={dockSlots}
          activeSlotId={activeSlotId}
          canAddTool={dockSlots.length < MAX_DOCK_TOOL_SLOTS}
          rulerVisible={rulerState.visible}
          color={color}
          recentColors={dockRecentColors}
          opacity={activeOpacity}
          colorPickerOpen={colorPickerOpen}
          brushPickerOpen={brushPickerOpen}
          eyedropperActive={eyedropperActive}
          collapsed={effectiveDockCollapsed}
          dockAnchor={effectiveDockAnchor}
          canUndo={canUndo}
          canRedo={canRedo}
          canClearPage={artwork.cursor > 0}
          pencilOnly={pencilOnly}
          isSummoned={Boolean(summonedDockAnchor)}
          dismissArcsSeq={dockArcDismissSeq}
          onDismissPopovers={dismissPopoversOnly}
          onDismissSummoned={returnSummonedDock}
          onChangeDockAnchor={handleChangeDockAnchor}
          onDockRectChange={setDockRect}
          onSelectTool={handleSelectDockTool}
          onSelectSlot={handleSelectDockSlot}
          onTapActiveSlot={handleTapActiveDockSlot}
          onReorderSlots={setDockSlots}
          onToggleRuler={handleToggleRuler}
          onTapActiveTool={handleTapActiveTool}
          onOpenBrushPicker={handleOpenBrushPicker}
          onOpenColorMixer={() => {
            setPopoverAnchorPoint(null);
            setBrushPickerOpen(false);
            setSheetModeOpen(false);
            setMenuOpen(false);
            setExportMenuAnchor(null);
            setDockArcDismissSeq((seq) => seq + 1);
            setColorPickerOpen((prev) => !prev);
          }}
          onQuickSelectColor={(hex) => {
            selectColor(hex, true);
            instrumentSound.playColorSelectSound(hex);
          }}
          onSelectEraserPreset={(nextSize) => {
            setBrushSettings((prev) => ({
              ...prev,
              [StrokeTool.ERASER]: {
                ...prev[StrokeTool.ERASER],
                size: nextSize,
              },
            }));
            handleSelectDockTool('eraser');
          }}
          onClearPage={handleClearPage}
          recentTools={recentTools}
          onQuickSelectTool={(item) => {
            if (item.kind === 'fill') {
              handleSelectDockTool('fill');
            } else {
              handleSelectBrush(item.tool);
            }
          }}
          onToggleCollapsed={() => {
            closeAllPopovers();
            if (summonedDockAnchorRef.current) {
              returnSummonedDock();
              return;
            }
            setDockCollapsed((prev) => !prev);
          }}
          onUndo={handleUndo}
          onRedo={handleRedo}
        />
      )}

      {/* Live Tool & Brush Picker Popover (Add a new tool or swap the active tool while keeping its color) */}
      {brushPickerOpen && (
        <BrushPickerPopover
          activeBrush={activeBrush}
          activeToolIsFill={activeDockTool === 'fill'}
          mode={brushPickerMode}
          recentBrushes={recentBrushes}
          color={color}
          opacity={activeOpacity}
          style={makeDockedPopoverStyle(412, 336)}
          onSelectBrush={(tool, origin) =>
            brushPickerMode === 'swap'
              ? handleSwapActiveDockTool({ kind: 'brush', brush: tool }, origin)
              : handleAddDockTool({ kind: 'brush', brush: tool }, origin)
          }
          onSelectFill={(origin) =>
            brushPickerMode === 'swap'
              ? handleSwapActiveDockTool({ kind: 'fill' }, origin)
              : handleAddDockTool({ kind: 'fill' }, origin)
          }
          onClose={() => setBrushPickerOpen(false)}
        />
      )}

      {/* Sheet Mode & Tracing Guide Popover (anchored below top-left Sheet Mode button) */}
      {sheetModeOpen && !isBlankPage && (
        <SheetModePopover
          traceMode={traceMode}
          colorLineMode={resolveColorLineMode(stayInLines, paintOverLines)}
          hasOverLinesPaint={hasPaintOverLineOps(artwork.operations, artwork.cursor)}
          guideVisible={guideVisible}
          guideOpacity={guideOpacity}
          guideStrokeDelta={guideStrokeDelta}
          pencilOnly={pencilOnly}
          style={makeSheetModePopoverStyle()}
          onSelectMode={(wantsTrace) => switchTraceMode(wantsTrace, { keepPopoverOpen: true })}
          onSelectColorLineMode={(mode) => {
            const flags = colorLineModeToFlags(mode);
            const leavingOverMode = paintOverLines && !flags.paintOverLines;
            setStayInLines(flags.stayInLines);
            setPaintOverLines(flags.paintOverLines);
            if (leavingOverMode && hasPaintOverLineOps(artwork.operations, artwork.cursor)) {
              showToast(translate('toasts.overLinesStayInFront'), 4600);
            }
          }}
          onToggleGuideVisible={() => setGuideVisible((prev) => !prev)}
          onChangeGuideOpacity={setGuideOpacity}
          onChangeGuideStrokeDelta={setGuideStrokeDelta}
          onClose={() => setSheetModeOpen(false)}
        />
      )}

      {/* Procreate-Style Color Disc Popover */}
      {colorPickerOpen && (
        <ColorPickerPopover
          color={color}
          paletteColors={activePalette}
          pictureColors={pictureColors}
          recentColors={recentColors}
          recentColorsAtBottom={colorPickerRecentAtBottom}
          pencilOnly={pencilOnly}
          activeBrush={activeBrush}
          activeToolIsFill={activeDockTool === 'fill'}
          canDuplicateTool={
            activeDockTool !== 'eraser' &&
            dockSlots.length < MAX_DOCK_TOOL_SLOTS &&
            Boolean(activeSlotId)
          }
          canRemoveTool={activeDockTool !== 'eraser' && dockSlots.length > 1 && Boolean(activeSlotId)}
          onSwapTool={
            activeDockTool !== 'eraser' && Boolean(activeSlotId)
              ? () => {
                  setColorPickerOpen(false);
                  setBrushPickerMode('swap');
                  setBrushPickerOpen(true);
                  instrumentSound.playMenuClickSound(1.1);
                }
              : undefined
          }
          onDuplicateTool={handleDuplicateActiveDockTool}
          onRemoveTool={handleRemoveActiveDockTool}
          style={makeDockedPopoverStyle(424, colorPickerHasTwoRecentRows ? 554 : 504)}
          onChange={(hex, commitAndClose, origin) => {
            if (commitAndClose) {
              colorChangedInPickerRef.current = false;
              setColorPickerOpen(false);
              launchColorFlight(hex, origin);
            } else {
              colorChangedInPickerRef.current = true;
              selectColor(hex, false);
            }
          }}
          onStartEyedropper={() => {
            setColorPickerOpen(false);
            setEyedropperActive(true);
            showToast(translate('toasts.eyedropperHint'));
          }}
          onClose={() => {
            setColorPickerOpen(false);
          }}
        />
      )}

      {/* Pages Button Hold/Drag Quick-Select Menu */}
      {pagesQuickMenuOpen && (
        <PagesQuickMenu
          entries={pagesQuickEntries}
          highlightedIndex={pagesQuickHighlightIdx}
          anchorLeft={pagesQuickAnchor?.left ?? null}
          anchorBottom={pagesQuickAnchor?.bottom ?? null}
          menuRef={pagesQuickMenuRef}
          onHighlightChange={setPagesQuickHighlightIdx}
          onSelect={handleSelectPagesQuickEntry}
        />
      )}

      {/* Native iOS Overflow Menu */}
      {menuOpen && (
        <AppOverflowMenu
          saveButtonBindProps={bindCanvasExportHold(undefined)}
          totalSteps={totalSteps}
          isReplaying={isReplaying}
          savingTemplate={savingTemplate}
          pencilOnly={pencilOnly}
          soundEnabled={soundEnabled}
          canDeletePage={
            !isReplaying &&
            (artwork.operations.length > 0 ||
              savedArtworks.some((item) => item.artwork.id === artwork.id))
          }
          onPrint={handlePrintPage}
          onImportImage={() => {
            setMenuOpen(false);
            menuImportRef.current?.click();
          }}
          onNewBlankPage={handleNewBlankPage}
          onToggleReplay={() => {
            setMenuOpen(false);
            if (isReplaying) canvasRef.current?.stopReplay();
            else canvasRef.current?.startReplay();
          }}
          onSaveAsTemplate={() => {
            void handleSaveAsCustomTemplate();
          }}
          onTogglePencilOnly={() => {
            setMenuOpen(false);
            togglePencilOnly();
          }}
          onToggleSound={toggleSoundEnabled}
          onOpenSettings={openSettings}
          onOpenAbout={openAbout}
          onOpenGuide={openGuide}
          onOpenBeta={isWeb ? openBeta : undefined}
          onSaveDevColoredPreview={
            canSaveDevColoredPreview ? () => void handleSaveDevColoredPreview() : undefined
          }
          savingDevColoredPreview={savingDevColoredPreview}
          onOpenDevLab={import.meta.env.DEV ? () => openDevLab('home') : undefined}
          onClearPage={handleClearPage}
          onDeletePage={() => {
            setMenuOpen(false);
            void handleDeleteSaved(artwork.id);
          }}
        />
      )}

      {/* Long-press / right-click Save Format Popover */}
      {exportMenuAnchor && (
        <ExportFormatPopover
          anchor={exportMenuAnchor}
          onSelect={(format) => {
            const anchor = exportMenuAnchor;
            setExportMenuAnchor(null);
            void handleDownloadPng(traceMode, anchor, format);
          }}
          onClose={() => setExportMenuAnchor(null)}
        />
      )}

      {/* Pages / My Book / Credits Sheet */}
      {galleryOpen && (
        <Suspense fallback={null}>
          <GalleryModal
            viewState={galleryView}
            onChangeViewState={updateGalleryView}
            savedArtworks={savedArtworks}
            savedArtworksLoaded={savedArtworksLoaded}
            savedCountHint={savedCountHint}
            customCategories={customCategories}
            customCategoriesLoaded={customCategoriesLoaded}
            activeArtworkId={artwork.id}
            onSelectSheet={handleSelectSheet}
            onDownloadSheet={handleDownloadSheet}
            onStartBlankPage={handleNewBlankPage}
            onSelectSaved={handleSelectSaved}
            onDownloadSaved={handleDownloadSaved}
            onRenameSaved={handleRenameArtwork}
            onToggleSavedCompleted={handleToggleArtworkCompleted}
            onSaveOrphanedOutline={handleSaveOrphanedOutlineToMyPages}
            onDeleteSaved={handleDeleteSaved}
            onUploadCustomSheet={handleUploadCustomSheet}
            onSaveCustomCategory={handleSaveCustomCategory}
            onDeleteCustomCategory={handleDeleteCustomCategory}
            onExportArchive={handleExportArchive}
            onImportArchive={handleImportArchive}
            onImportFiles={(files) => void handleFilesDrop(files, 'drop')}
            onCacheThumbnail={handleCacheThumbnail}
            storageLocation={storageLocation}
            pendingFolderMigration={pendingFolderMigration}
            storageBusy={storageBusy}
            externalImportProgress={templateImportProgress}
            onCancelExternalImport={() => templateImportAbortRef.current?.abort()}
            externalImportError={templateImportError}
            onDismissExternalImportError={() => setTemplateImportError(null)}
            onPickStorageFolder={handlePickStorageFolder}
            onResetStorageFolder={handleResetStorageFolder}
            onCopyPreviousFolder={handleCopyPreviousFolder}
            onDismissFolderMigration={handleDismissFolderMigration}
            onRefreshStorage={handleRefreshStorage}
            onOpenBeta={isWeb ? openBeta : undefined}
            onClose={closeGallery}
          />
        </Suspense>
      )}

      {/* Standalone Visual Guide View (/guide and /help) */}
      {guideOpen && (
        <Suspense fallback={null}>
          <GuideView
            onOpenAbout={openAbout}
            onOpenBeta={isWeb ? openBeta : undefined}
            onClose={closeGuide}
          />
        </Suspense>
      )}

      {/* Standalone About & Sheet Credits View (/about and /credits) */}
      {aboutOpen && (
        <Suspense fallback={null}>
          <AboutView
            initialSection={aboutInitialSection}
            onOpenSettings={openSettings}
            onOpenGuide={openGuide}
            onOpenBeta={isWeb ? openBeta : undefined}
            onClose={closeAbout}
          />
        </Suspense>
      )}

      {/* Standalone Settings View (/settings) */}
      {settingsOpen && (
        <Suspense fallback={null}>
          <SettingsView
            savedCount={savedArtworksLoaded ? savedArtworks.length : (savedCountHint ?? 0)}
            customTemplateCount={customCategories.reduce((sum, cat) => sum + cat.sheets.length, 0)}
            customCategoryCount={customCategories.length}
            themePreference={themePreference}
            soundEnabled={soundEnabled}
            pencilOnly={pencilOnly}
            edgeSliderSide={edgeSliderSide}
            storageLocation={storageLocation}
            onChangeTheme={handleChangeTheme}
            onToggleSound={toggleSoundEnabled}
            onTogglePencilOnly={togglePencilOnly}
            onChangeEdgeSliderSide={handleChangeEdgeSliderSide}
            onExportArchive={handleExportArchive}
            onAfterClearCache={() => {
              cancelBackgroundSnapshotPriming();
              canvasRef.current?.notifyRenderCacheCleared();
            }}
            onRunMigrations={() => {
              void refreshSavedList().then((latestItems) => {
                scheduleBackgroundMigrations(latestItems, customCategoriesRef.current, () => true);
              });
            }}
            onOpenInspector={openInspector}
            onEraseEverything={handleEraseEverything}
            onClose={closeSettings}
          />
        </Suspense>
      )}

      {/* Standalone Image Data Inspector View (/inspector, linked from Settings only) */}
      {inspectorOpen && (
        <Suspense fallback={null}>
          <ImageInspectorView onBackToSettings={openSettings} onClose={closeInspector} />
        </Suspense>
      )}

      {/* Standalone Beta App Landing View (/beta and /install) */}
      {betaOpen && (
        <Suspense fallback={null}>
          <BetaInstallView
            onOpenGuide={openGuide}
            onOpenAbout={openAbout}
            onClose={closeBeta}
          />
        </Suspense>
      )}

      {/* Local-Development-Only Secret Dev Lab (/dev, /dev/vectorization, /dev/smudge, /dev/colored) */}
      {import.meta.env.DEV &&
        !devLabOpen &&
        !galleryOpen &&
        !isReplaying &&
        canSaveDevColoredPreview &&
        devColoringSheetId === artwork.sheetId && (
          <div
            className="devlab-floating-bar"
            role="region"
            // i18n-ignore-next-line
            aria-label="Dev colored preview actions"
          >
            <button
              type="button"
              className="devlab-floating-btn primary"
              disabled={savingDevColoredPreview || totalSteps === 0}
              onClick={() => void handleSaveDevColoredPreview()}
            >
              <Palette size={14} />
              <span
                // i18n-ignore-next-line
              >
                {/* i18n-ignore-next-line */}
                {savingDevColoredPreview ? 'Saving...' : 'Save Colored Preview'}
              </span>
            </button>
            <button
              type="button"
              className="devlab-floating-btn"
              onClick={() => openDevLab('colored')}
            >
              <FlaskConical size={14} />
              {/* i18n-ignore-next-line */}
              <span>Dev Lab</span>
            </button>
            <button
              type="button"
              className="devlab-floating-dismiss"
              // i18n-ignore-next-line
              aria-label="Hide dev bar"
              onClick={() => setDevColoringSheetId(null)}
            >
              <X size={13} />
            </button>
          </div>
        )}

      {import.meta.env.DEV && devLabOpen && DevLabView && (
        <Suspense fallback={null}>
          <DevLabView
            section={devLabSection}
            onChangeSection={handleChangeDevLabSection}
            onImportTestdataFiles={handleImportDevTestdataFiles}
            onOpenVectorizedSvg={handleOpenDevVectorizedSvg}
            onOpenSheet={handleOpenDevSheet}
            onOpenMyBook={() => openGallery('saved')}
            onClose={closeDevLab}
          />
        </Suspense>
      )}

      {isDraggingFile && (
        <div className="file-drop-overlay" aria-hidden="true">
          <div className="file-drop-card">
            <strong>{t('canvas.dropCanvasTitle')}</strong>
            <span>{t('canvas.dropCanvasSub')}</span>
          </div>
        </div>
      )}

      <input
        ref={menuImportRef}
        type="file"
        multiple
        accept={ALL_APP_IMPORT_ACCEPT}
        style={{ display: 'none' }}
        onChange={(e) => {
          const picked = Array.from(e.target.files ?? []);
          e.target.value = '';
          if (picked.length > 0) {
            void handleFilesDrop(picked, 'drop');
          }
        }}
      />

      {importStudioSession && importStudioSession.files.length > 0 && (
        <Suspense fallback={null}>
          <ImportStudioModal
            files={importStudioSession.files}
            mode={importStudioSession.mode}
            customCategories={customCategories}
            initialCategoryId={importStudioSession.targetCategoryId}
            pencilOnly={pencilOnly}
            onCancel={() => setImportStudioSession(null)}
            onConfirm={(result) => void handleConfirmImportStudio(result)}
          />
        </Suspense>
      )}

      {pendingConfirm && (
        <ConfirmDialog
          title={pendingConfirm.title}
          message={pendingConfirm.message}
          confirmLabel={pendingConfirm.confirmLabel}
          onConfirm={pendingConfirm.onConfirm}
          onCancel={() => setPendingConfirm(null)}
        />
      )}

      {eyedropperFlight && (
        <EyedropperFlight
          key={eyedropperFlight.id}
          flight={eyedropperFlight}
          onArrive={handleEyedropperFlightArrive}
          onComplete={(id) =>
            setEyedropperFlight((curr) => (curr && curr.id === id ? null : curr))
          }
        />
      )}

      {toolFlight && (
        <ToolSwitchFlight
          key={toolFlight.id}
          flight={toolFlight}
          onArrive={handleToolFlightArrive}
          onComplete={(id) =>
            setToolFlight((curr) => (curr && curr.id === id ? null : curr))
          }
        />
      )}

      {sheetOpenFlight && (
        <SheetOpenFlight
          key={sheetOpenFlight.id}
          flight={sheetOpenFlight}
          canvasReady={canvasReadyArtworkId === artwork.id}
          onComplete={(id) =>
            setSheetOpenFlight((curr) => (curr && curr.id === id ? null : curr))
          }
        />
      )}

      <div className="print-sheet-stage" aria-hidden="true">
        <img ref={printImgRef} alt={artwork.sheetTitle} />
      </div>

      {toast &&
        (toast.kind === 'error' ? (
          <div className="toast toast-error" role="alert" aria-live="assertive">
            <span className="toast-error-text">{toast.message}</span>
            {toast.detail && (
              <button
                type="button"
                className="toast-action-btn"
                onClick={copyErrorToastDetail}
              >
                {toast.copied ? t('common.copied') : t('common.copy')}
              </button>
            )}
            <button
              type="button"
              className="toast-dismiss-btn"
              onClick={dismissToast}
              aria-label={t('common.dismissError')}
            >
              <X size={14} strokeWidth={2.4} />
            </button>
          </div>
        ) : (
          <div className="toast" role="status" aria-live="polite">
            {toast.message}
          </div>
        ))}
    </div>
  );
}

export default App;
