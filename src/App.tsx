import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { create } from '@bufbuild/protobuf';
import {
  BookmarkPlus,
  BookOpen,
  Check,
  ChevronDown,
  Download,
  FilePlus2,
  FolderHeart,
  ImagePlus,
  Info,
  MoreHorizontal,
  Pencil,
  PenTool,
  Play,
  Printer,
  Redo2,
  RotateCcw,
  Share,
  Sparkles,
  Trash2,
  Undo2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  SavedArtworkSchema,
  StrokeTool,
  type DrawingOperation,
  type SavedArtwork,
} from './gen/coloring/v1/artwork_pb';
import { AboutView } from './components/AboutView';
import { trackActiveSheetUsage } from './lib/analytics';
import { ColoringCanvas, type ColoringCanvasHandle } from './components/ColoringCanvas';
import { ColorPickerPopover } from './components/ColorPickerPopover';
import { CanvasInfoDetails } from './components/CanvasInfoDetails';
import { CreditsView } from './components/CreditsView';
import { GalleryModal, type GalleryTab, type GalleryViewState } from './components/GalleryModal';
import { PencilKitDock, type DockToolId } from './components/PencilKitDock';
import { ToolOptionsPopover } from './components/ToolOptionsPopover';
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
  readStoredDockAnchor,
  readViewportRect,
  writeStoredDockAnchor,
  type ClampedDockRect,
  type DockAnchor,
} from './lib/dockLayout';
import { applyResolvedTheme, resolveTheme } from './lib/theme';
import {
  reportAppError,
  subscribeAppErrors,
  type AppErrorReport,
} from './lib/errorReporter';
import { instrumentSound, readSoundPreference } from './lib/soundEffects';
import {
  getElementAnchor,
  printImageNatively,
  shareFileIfSupported,
  sharePngIfSupported,
  type NativeStorageLocation,
  type PopoverAnchor,
} from './lib/nativeBridge';
import { parseAppRoute, pushAppRoute, type AppRoute } from './lib/appRoutes';
import {
  penInteraction,
  readStoredPencilOnlyPreference,
  resolveNativePencilAction,
  shouldDismissPopoversOnOutsidePointerDown,
  writeStoredPencilOnlyPreference,
  type NativePencilAction,
} from './lib/pencilInteraction';
import {
  renderArtworkPreviewCanvas,
  renderArtworkPreviewCanvasAsync,
} from './lib/artworkEngine';
import { normalizeHex, rgbToHex } from './lib/color';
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
  convertUploadedFileToSvg,
  fetchRemoteSheetAsLineArt,
  getCachedLineArt,
  prepareLineArt,
  resolveSheetSvgText,
} from './lib/lineArt';
import {
  dataUrlToUint8Array,
  embedArtworkInPng,
  extractArtworkFromPng,
  isPngBytes,
  stripArtworkFromPng,
} from './lib/pngArtwork';
import { exportArtworkToSvg, exportLineArtToSvg } from './lib/svgExport';
import { createZipArchive, extractZipArchive, isZipBytes, type ZipEntry } from './lib/zipArchive';
import {
  appendTemplatesToCustomCategory,
  buildCustomTemplateTitle,
  buildTemplateSheetsFromFiles,
  CUSTOM_TEMPLATES_CATEGORY_ID,
  customSheetToColoringSheet,
  deleteCustomCategory,
  humanizeFilename,
  isImportAbortError,
  isImportableTemplateImageFile,
  listCustomCategories,
  resolveEditableTemplateTargetCategory,
  saveCustomCategory,
  shouldDropCreateTemplate,
  upsertCustomTemplateInCategories,
  type CustomCategory,
  type CustomCategorySheet,
  type TemplateImportProgress,
} from './lib/customPacks';
import {
  copyPreviousStorageFolderPngs,
  didLastNativeListFail,
  exportStoredBookZipNatively,
  getLastPendingCloudDownloads,
  getNativeStorageLocation,
  isNativePngStorageAvailable,
  pickNativeStorageFolder,
  readStoredPngByFilename,
  resetNativeStorageFolder,
  shareStoredPngNatively,
} from './lib/pngStore';
import {
  backfillArtworkBaseSvg,
  countArtworkOps,
  createNewArtwork,
  decodeBackupBytes,
  deleteArtwork,
  extractArtworkUsedColors,
  isJournalNewerThanPng,
  listArtworks,
  loadArtworkFast,
  MAX_ARTWORK_TITLE_LENGTH,
  needsBaseSvgBackfill,
  normalizeArtworkTitle,
  renameStoredArtwork,
  saveArtwork,
  saveArtworkPngFile,
  saveArtworkThumbnail,
  stampArtworkRead,
  stampArtworkWrite,
  touchArtworkRead,
  withEmbeddedBaseSvg,
  type SavedArtworkListItem,
} from './lib/storage';
import {
  buildProtoToolState,
  DEFAULT_GUIDE_OPACITY,
  DEFAULT_GUIDE_STROKE_DELTA,
  DEFAULT_GUIDE_VISIBLE,
  DEFAULT_STAY_IN_LINES,
  DEFAULT_TOOL_OPACITIES,
  DEFAULT_TOOL_SIZES,
  deleteStoredStudioToolState,
  getStudioPrefsKey,
  isProtoToolStateEqual,
  pickFreshestToolState,
  pickFreshestTraceMode,
  readStoredStudioToolState,
  resolveRestoredToolAndColor,
  writeStoredStudioToolState,
  type StoredStudioToolState,
} from './lib/studioPrefs';
import {
  BLANK_SHEET,
  BLANK_SHEET_ID,
  COLORING_SHEETS,
  getDefaultPaletteForSheet,
  getSheetById,
  isBlankSheetId,
  SHEET_CATEGORIES,
  type ColoringSheet,
} from './types/sheets';

const DEFAULT_SHEET = COLORING_SHEETS[0];
const DEFAULT_SHEET_PALETTE = getDefaultPaletteForSheet(DEFAULT_SHEET.id);
const TRACE_DEFAULT_COLOR = '#1C1C1E';

type LastOpenedState =
  | { kind: 'saved'; artworkId: string }
  | { kind: 'sheet'; sheetId: string; traceMode?: boolean };

const LAST_OPENED_STORAGE_KEY = 'squirrel-coloring-last-opened-v1';
const SAVED_COUNT_HINT_KEY = 'squirrel-coloring-saved-count-v1';

function readSavedCountHint(): number | undefined {
  try {
    const raw = localStorage.getItem(SAVED_COUNT_HINT_KEY);
    if (raw === null) return undefined;
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function writeSavedCountHint(count: number): void {
  try {
    localStorage.setItem(SAVED_COUNT_HINT_KEY, String(Math.max(0, Math.floor(count))));
  } catch {
    // Ignore storage quota errors
  }
}

function readLastOpened(): LastOpenedState | null {
  try {
    const raw = localStorage.getItem(LAST_OPENED_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LastOpenedState>;
    if (parsed.kind === 'saved' && typeof parsed.artworkId === 'string' && parsed.artworkId) {
      return { kind: 'saved', artworkId: parsed.artworkId };
    }
    if (parsed.kind === 'sheet' && typeof parsed.sheetId === 'string' && parsed.sheetId) {
      return { kind: 'sheet', sheetId: parsed.sheetId, traceMode: Boolean(parsed.traceMode) };
    }
  } catch {
    // Ignore storage read errors
  }
  return null;
}

function writeLastOpened(next: LastOpenedState): void {
  try {
    localStorage.setItem(LAST_OPENED_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
}

function dockToolToStrokeTool(tool: Exclude<DockToolId, 'fill'>): StrokeTool {
  if (tool === 'pencil') return StrokeTool.PENCIL;
  if (tool === 'pen') return StrokeTool.PEN;
  if (tool === 'crayon') return StrokeTool.CRAYON;
  if (tool === 'eraser') return StrokeTool.ERASER;
  return StrokeTool.MARKER;
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Keep object URL alive for 60s so iPadOS Safari's download confirmation dialog never races revocation
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

interface InitialStartupState {
  artwork: SavedArtwork;
  traceMode: boolean;
  dockTool: DockToolId;
  color: string;
  selectedSwatchIndex: number | null;
  storedToolState: StoredStudioToolState | null;
  ready: boolean;
}

function resolveInitialStartupState(): InitialStartupState {
  const buildLocalSheetState = (sheet: ColoringSheet, wantsTrace: boolean): InitialStartupState => {
    const sheetPalette =
      sheet.suggestedColors && sheet.suggestedColors.length > 0
        ? sheet.suggestedColors.slice(0, 6)
        : getDefaultPaletteForSheet(sheet.id);
    const isBlank = isBlankSheetId(sheet.id);
    const effectiveTrace = isBlank ? false : wantsTrace;
    const storedToolState = readStoredStudioToolState(`sheet:${sheet.id}`);
    const restored = resolveRestoredToolAndColor({
      palette: sheetPalette,
      fallbackTool: isBlank || effectiveTrace ? 'pencil' : 'fill',
      fallbackColor: effectiveTrace ? TRACE_DEFAULT_COLOR : (sheetPalette[0] ?? DEFAULT_SHEET_PALETTE[0]),
      fallbackSwatchIndex: effectiveTrace ? null : 0,
      stored: storedToolState,
    });
    return {
      artwork: createNewArtwork({
        sheetId: sheet.id,
        sheetTitle: sheet.title,
        traceMode: effectiveTrace,
        paletteColors: sheetPalette,
      }),
      traceMode: effectiveTrace,
      dockTool: restored.dockTool,
      color: restored.color,
      selectedSwatchIndex: restored.selectedSwatchIndex,
      storedToolState,
      ready: true,
    };
  };

  const buildCachedSavedShellState = (artworkId: string): InitialStartupState | null => {
    const cached = readStoredStudioToolState(`art:${artworkId}`);
    if (!cached) return null;
    const isBlank = Boolean(cached.isBlankPage);
    const effectiveTrace = isBlank ? false : Boolean(cached.traceMode);
    const palette =
      cached.paletteColors && cached.paletteColors.length > 0
        ? cached.paletteColors
        : DEFAULT_SHEET_PALETTE;
    const restored = resolveRestoredToolAndColor({
      palette,
      fallbackTool: isBlank || effectiveTrace ? 'pencil' : 'fill',
      fallbackColor: effectiveTrace ? TRACE_DEFAULT_COLOR : (palette[0] ?? DEFAULT_SHEET_PALETTE[0]),
      fallbackSwatchIndex: effectiveTrace ? null : 0,
      stored: cached,
    });
    return {
      artwork: createNewArtwork({
        sheetId: isBlank ? BLANK_SHEET_ID : DEFAULT_SHEET.id,
        sheetTitle: isBlank ? BLANK_SHEET.title : DEFAULT_SHEET.title,
        traceMode: effectiveTrace,
        paletteColors: palette,
      }),
      traceMode: effectiveTrace,
      dockTool: restored.dockTool,
      color: restored.color,
      selectedSwatchIndex: restored.selectedSwatchIndex,
      storedToolState: cached,
      ready: false,
    };
  };

  if (typeof window !== 'undefined') {
    const route = parseAppRoute(window.location.pathname, window.location.search);
    if (route.view === 'drawing') {
      const cached = buildCachedSavedShellState(route.artworkId);
      if (cached) return cached;
    } else if (route.view === 'sheet') {
      if (isBlankSheetId(route.sheetId)) {
        return buildLocalSheetState(BLANK_SHEET, false);
      }
      const builtIn = getSheetById(route.sheetId);
      if (builtIn && !/^https?:\/\//i.test(builtIn.svgUrl)) {
        return buildLocalSheetState(builtIn, Boolean(route.traceMode));
      }
    } else if (route.view === 'home') {
      const lastOpened = readLastOpened();
      if (lastOpened?.kind === 'saved') {
        const cached = buildCachedSavedShellState(lastOpened.artworkId);
        if (cached) return cached;
      } else if (lastOpened?.kind === 'sheet') {
        if (isBlankSheetId(lastOpened.sheetId)) {
          return buildLocalSheetState(BLANK_SHEET, false);
        }
        const builtIn = getSheetById(lastOpened.sheetId);
        if (builtIn && !/^https?:\/\//i.test(builtIn.svgUrl)) {
          return buildLocalSheetState(builtIn, Boolean(lastOpened.traceMode));
        }
      }
    }
  }

  return {
    artwork: createNewArtwork({
      sheetId: DEFAULT_SHEET.id,
      sheetTitle: DEFAULT_SHEET.title,
      paletteColors: DEFAULT_SHEET_PALETTE,
    }),
    traceMode: false,
    dockTool: 'fill',
    color: DEFAULT_SHEET_PALETTE[0],
    selectedSwatchIndex: 0,
    storedToolState: null,
    ready: false,
  };
}

export function App() {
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
  const templateImportAbortRef = useRef<AbortController | null>(null);
  const migrationInFlightRef = useRef<boolean>(false);
  const cloudPollAttemptsRef = useRef<number>(0);
  const [customCategories, setCustomCategories] = useState<CustomCategory[]>([]);

  // Studio modes & Apple Notes per-tool memory
  // traceMode (Color vs Trace sheet view) is independent of activeDockTool so Fill works in both modes
  const [traceMode, setTraceMode] = useState<boolean>(initialStartup.traceMode);
  const [activeDockTool, setActiveDockTool] = useState<DockToolId>(initialStartup.dockTool);
  const [toolSizes, setToolSizes] = useState<Record<Exclude<DockToolId, 'fill'>, number>>(
    () => initialStartup.storedToolState?.toolSizes ?? DEFAULT_TOOL_SIZES,
  );
  const [color, setColor] = useState<string>(initialStartup.color);
  const [selectedSwatchIndex, setSelectedSwatchIndex] = useState<number | null>(
    initialStartup.selectedSwatchIndex,
  );
  const [editingSwatchIndex, setEditingSwatchIndex] = useState<number | null>(null);
  const [toolOpacities, setToolOpacities] = useState<Record<DockToolId, number>>(
    () => initialStartup.storedToolState?.toolOpacities ?? DEFAULT_TOOL_OPACITIES,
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
  const [recentColors, setRecentColors] = useState<string[]>([]);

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
  const [colorPickerOpen, setColorPickerOpen] = useState(false);
  const [toolOptionsOpen, setToolOptionsOpen] = useState(false);
  const [sheetModeOpen, setSheetModeOpen] = useState(false);
  const sheetModeBtnRef = useRef<HTMLButtonElement | null>(null);
  const [dockCollapsed, setDockCollapsed] = useState(false);
  const [dockAnchor, setDockAnchor] = useState<DockAnchor>(() => readStoredDockAnchor());
  const [dockRect, setDockRect] = useState<ClampedDockRect | null>(null);
  const [popoverAnchorPoint, setPopoverAnchorPoint] = useState<{ x: number; y: number } | null>(
    null,
  );
  const [canvasDisplayMetrics, setCanvasDisplayMetrics] = useState<{
    width: number;
    scale: number;
  }>({ width: 1200, scale: 0.6 });
  const [menuOpen, setMenuOpen] = useState(false);
  const [exportMenuAnchor, setExportMenuAnchor] = useState<PopoverAnchor | null>(null);
  const [infoPanelOpen, setInfoPanelOpen] = useState(false);
  const [infoDetailsExpanded, setInfoDetailsExpanded] = useState(false);
  const [infoTitleEditing, setInfoTitleEditing] = useState(false);
  const [infoTitleDraft, setInfoTitleDraft] = useState('');
  const infoTitleInputRef = useRef<HTMLInputElement | null>(null);
  const [infoPreviewCorsFallback, setInfoPreviewCorsFallback] = useState(false);
  const [infoLoupe, setInfoLoupe] = useState<{ x: number; y: number; hex: string } | null>(null);
  const infoPreviewImgRef = useRef<HTMLImageElement | null>(null);
  const infoSampleCacheRef = useRef<{
    src: string;
    canvas: HTMLCanvasElement;
    ctx: CanvasRenderingContext2D;
  } | null>(null);
  const infoEyedropperPointerRef = useRef<number | null>(null);

  const handleChangeDockAnchor = useCallback((next: DockAnchor) => {
    setDockAnchor(next);
    writeStoredDockAnchor(next);
  }, []);
  const [galleryOpen, setGalleryOpen] = useState(
    () =>
      typeof window !== 'undefined' &&
      parseAppRoute(window.location.pathname, window.location.search).view === 'pages',
  );
  const [creditsOpen, setCreditsOpen] = useState(
    () =>
      typeof window !== 'undefined' &&
      parseAppRoute(window.location.pathname, window.location.search).view === 'credits',
  );
  const [aboutOpen, setAboutOpen] = useState(
    () =>
      typeof window !== 'undefined' &&
      parseAppRoute(window.location.pathname, window.location.search).view === 'about',
  );
  const galleryOpenRef = useRef(galleryOpen);
  galleryOpenRef.current = galleryOpen;
  const creditsOpenRef = useRef(creditsOpen);
  creditsOpenRef.current = creditsOpen;
  const aboutOpenRef = useRef(aboutOpen);
  aboutOpenRef.current = aboutOpen;
  const galleryPushedFromCanvasRef = useRef(false);
  const creditsPushedFromCanvasRef = useRef(false);
  const aboutPushedFromCanvasRef = useRef(false);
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
        return {
          tab,
          category: typeof parsed.category === 'string' && parsed.category ? parsed.category : 'all',
          searchQuery: typeof parsed.searchQuery === 'string' ? parsed.searchQuery : '',
          scrollTop: typeof parsed.scrollTop === 'number' && parsed.scrollTop >= 0 ? parsed.scrollTop : 0,
          savedLayout,
        };
      }
    } catch {
      // Ignore storage read errors
    }
    return { tab: 'sheets', category: 'all', searchQuery: '', scrollTop: 0, savedLayout: 'grid' };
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
  const currentToolStateRef = useRef<StoredStudioToolState>({
    dockTool: activeDockTool,
    color,
    toolSizes,
    toolOpacities,
    guideOpacity,
    guideVisible,
    guideStrokeDelta,
    stayInLines,
  });
  currentToolStateRef.current = {
    dockTool: activeDockTool,
    color,
    toolSizes,
    toolOpacities,
    guideOpacity,
    guideVisible,
    guideStrokeDelta,
    stayInLines,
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
    const isBlank = !artwork.customSheetSvg && isBlankSheetId(artwork.sheetId);
    const effectiveTrace = isBlank ? false : traceMode;
    const resolvedPalette =
      artwork.paletteColors.length > 0
        ? [...artwork.paletteColors]
        : getDefaultPaletteForSheet(artwork.sheetId);
    const nextToolState: StoredStudioToolState = {
      dockTool: activeDockTool,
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
    color,
    toolSizes,
    toolOpacities,
    guideOpacity,
    guideVisible,
    guideStrokeDelta,
    stayInLines,
  ]);

  useEffect(() => {
    applyResolvedTheme(resolveTheme('system'));
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mql = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => applyResolvedTheme(resolveTheme('system'));
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, []);
  const [toast, setToast] = useState<{
    message: string;
    kind: 'info' | 'error';
    detail?: string;
    copied?: boolean;
  } | null>(null);

  const toastTimerRef = useRef<number | null>(null);
  const dismissToast = useCallback(() => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setToast(null);
  }, []);

  const showToast = useCallback((message: string) => {
    setToast({ message, kind: 'info' });
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2200);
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

  const resolveBaseSvgForSheet = useCallback(
    async (sheetId: string, cats: CustomCategory[] = customCategoriesRef.current): Promise<string | undefined> => {
      if (isBlankSheetId(sheetId)) return undefined;
      const cachedSvg = getCachedLineArt(`sheet:${sheetId}`)?.sourceSvg;
      if (cachedSvg) return cachedSvg;

      const builtIn = getSheetById(sheetId);
      if (builtIn?.svgUrl) {
        try {
          return await resolveSheetSvgText(builtIn.svgUrl, builtIn.cropPreset);
        } catch {
          return undefined;
        }
      }

      for (const cat of cats) {
        const customSheet = cat.sheets.find((s) => s.id === sheetId);
        if (customSheet) {
          const asColoringSheet = customSheetToColoringSheet(cat, customSheet);
          if (asColoringSheet.inlineSvg) return asColoringSheet.inlineSvg;
          if (asColoringSheet.svgUrl) {
            try {
              return await resolveSheetSvgText(asColoringSheet.svgUrl, asColoringSheet.cropPreset);
            } catch {
              return undefined;
            }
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
      if (!needsBaseSvgBackfill(target)) return target;
      const svg = await resolveBaseSvgForSheet(target.sheetId, cats);
      return withEmbeddedBaseSvg(target, svg);
    },
    [resolveBaseSvgForSheet],
  );

  const backfillSingleArtworkInBackground = useCallback(
    (target: SavedArtwork) => {
      if (!needsBaseSvgBackfill(target)) return;
      void resolveBaseSvgForSheet(target.sheetId)
        .then((svg) => (svg ? backfillArtworkBaseSvg(target.id, svg) : false))
        .catch(() => {
          // Ignore background backfill errors gracefully
        });
    },
    [resolveBaseSvgForSheet],
  );

  const renderArtworkToEmbeddedPngBytes = useCallback(
    async (
      item: SavedArtwork,
      cats: CustomCategory[] = customCategoriesRef.current,
    ): Promise<{ artwork: SavedArtwork; pngBytes: Uint8Array }> => {
      const isBlank = !item.customSheetSvg && isBlankSheetId(item.sheetId);
      let sheet = getSheetById(item.sheetId);
      if (!sheet) {
        for (const cat of cats) {
          const customSheet = cat.sheets.find((s) => s.id === item.sheetId);
          if (customSheet) {
            sheet = customSheetToColoringSheet(cat, customSheet);
            break;
          }
        }
      }
      const cacheKey = item.customSheetSvg
        ? `export:${item.id}:${item.customSheetSvg.length}`
        : isBlank
          ? 'blank'
          : `sheet:${item.sheetId}`;
      const prepared = await prepareLineArt(cacheKey, {
        svgUrl: item.customSheetSvg ? undefined : sheet?.svgUrl,
        inlineSvg: item.customSheetSvg || sheet?.inlineSvg || undefined,
        blank: isBlank,
        cropPreset: sheet?.cropPreset,
      });
      const enriched = withEmbeddedBaseSvg(item, prepared.sourceSvg);
      const canvas = await renderArtworkPreviewCanvasAsync(
        prepared,
        enriched.operations,
        enriched.cursor,
        1600,
        enriched.traceMode,
        { maskKey: cacheKey },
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

  const migratePendingArtworksToPng = useCallback(
    async (
      items: SavedArtworkListItem[],
      cats: CustomCategory[],
      isStillActive: () => boolean,
    ) => {
      if (migrationInFlightRef.current) return;
      const pending = items.filter((item) => item.needsPngSync);
      if (pending.length === 0) return;

      migrationInFlightRef.current = true;
      try {
        // Let startup & initial canvas reveal settle before migrating legacy/journal records to PNGs
        await new Promise((resolve) => window.setTimeout(resolve, 900));
        while (isStillActive() && canvasRef.current?.isRenderActive()) {
          await new Promise((resolve) => window.setTimeout(resolve, 400));
        }
        if (!isStillActive()) return;

        let anyMigrated = false;
        for (const item of pending) {
          if (!isStillActive()) return;
          try {
            const { artwork: enriched, pngBytes } = await renderArtworkToEmbeddedPngBytes(
              item.artwork,
              cats,
            );
            if (!isStillActive()) return;
            await saveArtworkPngFile(enriched, pngBytes);
            anyMigrated = true;
          } catch {
            // Keep journal record intact if sheet/render temporarily fails
          }
          await new Promise((resolve) => window.setTimeout(resolve, 80));
        }

        if (anyMigrated && isStillActive()) {
          await refreshSavedList();
        }
      } finally {
        migrationInFlightRef.current = false;
      }
    },
    [renderArtworkToEmbeddedPngBytes, refreshSavedList],
  );

  const backfillSavedArtworks = useCallback(
    async (
      items: SavedArtworkListItem[],
      cats: CustomCategory[],
      isStillActive: () => boolean,
    ) => {
      const pending = items.filter((item) => needsBaseSvgBackfill(item.artwork));
      if (pending.length === 0) return;

      // Let startup & initial canvas reveal settle before running background backfills
      await new Promise((resolve) => window.setTimeout(resolve, 500));
      if (!isStillActive()) return;

      const svgPromiseBySheetId = new Map<string, Promise<string | undefined>>();
      const getSheetSvg = (sheetId: string) => {
        let p = svgPromiseBySheetId.get(sheetId);
        if (!p) {
          p = resolveBaseSvgForSheet(sheetId, cats);
          svgPromiseBySheetId.set(sheetId, p);
        }
        return p;
      };

      let anyUpdated = false;
      for (const item of pending) {
        if (!isStillActive()) return;
        try {
          const svg = await getSheetSvg(item.artwork.sheetId);
          if (!isStillActive()) return;
          if (svg) {
            const didWrite = await backfillArtworkBaseSvg(item.artwork.id, svg);
            if (didWrite) anyUpdated = true;
          }
        } catch {
          // Skip unavailable sheets or storage errors; leave untouched
        }
        await new Promise((resolve) => window.setTimeout(resolve, 40));
      }

      if (anyUpdated && isStillActive()) {
        await refreshSavedList();
      }
    },
    [resolveBaseSvgForSheet, refreshSavedList],
  );

  const applyRestoredSavedArtwork = useCallback(
    (target: SavedArtwork) => {
      const latest = stampArtworkRead(target);
      void touchArtworkRead(latest).catch(() => {
        // Ignore private browsing quota errors gracefully
      });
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
      const isBlankSaved = !latest.customSheetSvg && isBlankSheetId(latest.sheetId);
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
      setActiveDockTool(restored.dockTool);
      setColor(restored.color);
      setSelectedSwatchIndex(restored.selectedSwatchIndex);
      if (stored) {
        setToolSizes(stored.toolSizes);
        setToolOpacities(stored.toolOpacities);
      }
    },
    [backfillSingleArtworkInBackground],
  );

  const applyRestoredFreshSheet = useCallback(
    (
      sheet: ColoringSheet,
      wantsTrace: boolean,
      inlineSvg?: string,
      extractedPalette?: string[],
    ) => {
      const sheetPalette =
        extractedPalette && extractedPalette.length >= 2
          ? extractedPalette.slice(0, 6)
          : sheet.suggestedColors && sheet.suggestedColors.length > 0
            ? sheet.suggestedColors.slice(0, 6)
            : getDefaultPaletteForSheet(sheet.id);
      const fresh = createNewArtwork({
        sheetId: sheet.id,
        sheetTitle: sheet.title,
        customSheetSvg: inlineSvg,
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
      setActiveDockTool(restored.dockTool);
      setColor(restored.color);
      setSelectedSwatchIndex(restored.selectedSwatchIndex);
      if (stored) {
        setToolSizes(stored.toolSizes);
        setToolOpacities(stored.toolOpacities);
      }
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
        if (stored) {
          setToolSizes(stored.toolSizes);
          setToolOpacities(stored.toolOpacities);
        }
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
      const initialLastOpened = readLastOpened();

      const restoreRouteIfNotOverlay = (route: AppRoute) => {
        if (
          initialRoute.view !== 'pages' &&
          initialRoute.view !== 'credits' &&
          initialRoute.view !== 'about'
        ) {
          pushAppRoute(route, 'replace');
        }
      };

      if (initialRoute.view === 'pages') {
        galleryPushedFromCanvasRef.current = false;
        setGalleryView((prev) => ({ ...prev, tab: initialRoute.tab }));
        setGalleryOpen(true);
      } else if (initialRoute.view === 'credits') {
        creditsPushedFromCanvasRef.current = false;
        setCreditsOpen(true);
      } else if (initialRoute.view === 'about') {
        aboutPushedFromCanvasRef.current = false;
        setAboutOpen(true);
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
        void backfillSavedArtworks(items, cats, () => active).then(() => {
          if (active) {
            void migratePendingArtworksToPng(items, cats, () => active);
          }
        });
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
      void backfillSavedArtworks(items, cats, () => active).then(() => {
        if (active) {
          void migratePendingArtworksToPng(items, cats, () => active);
        }
      });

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
            () => active,
          )
        ) {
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
            () => active,
          )
        ) {
          restoreRouteIfNotOverlay({
            view: 'sheet',
            sheetId: lastOpened.sheetId,
            traceMode: lastOpened.traceMode,
          });
          return;
        }
      }

      if (items.length > 0) {
        applyRestoredSavedArtwork(items[0].artwork);
        restoreRouteIfNotOverlay({ view: 'drawing', artworkId: items[0].artwork.id });
      } else {
        restoreRouteIfNotOverlay({ view: 'sheet', sheetId: DEFAULT_SHEET.id, traceMode: false });
      }
    };

    void hydrateStartup()
      .catch((err) => {
        reportAppError('Startup', err);
      })
      .finally(() => {
        if (active) setStartupReady(true);
      });

    return () => {
      active = false;
    };
  }, [
    refreshSavedList,
    applyRestoredSavedArtwork,
    openSheetByIdNoHistory,
    backfillSavedArtworks,
    migratePendingArtworksToPng,
    initialStartup.ready,
  ]);

  // Two-tier persistence:
  // 1) Fast IndexedDB stroke journal (280ms debounce) so 120Hz Apple Pencil drawing never stalls
  // 2) Canonical self-contained PNG file (1200ms idle debounce, page switch, gallery open, backgrounding)
  const saveTimerRef = useRef<number | null>(null);
  const pendingSaveRef = useRef<SavedArtwork | null>(null);
  const pngFlushTimerRef = useRef<number | null>(null);
  const pendingPngRef = useRef<SavedArtwork | null>(null);

  const cancelPendingSaves = useCallback(() => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (pngFlushTimerRef.current !== null) {
      window.clearTimeout(pngFlushTimerRef.current);
      pngFlushTimerRef.current = null;
    }
    pendingSaveRef.current = null;
    pendingPngRef.current = null;
  }, []);

  const flushPendingPng = useCallback(
    async (options?: { force?: boolean }) => {
      if (pngFlushTimerRef.current !== null) {
        window.clearTimeout(pngFlushTimerRef.current);
        pngFlushTimerRef.current = null;
      }
      const target = pendingPngRef.current;
      if (!target) return;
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
      pendingPngRef.current = null;
      try {
        const toStore = await attachBaseSvgForPersistence(target);
        const liveBlob = await canvasRef.current?.capturePngBlob(toStore.id, toStore.cursor, {
          hideTraceGuide: toStore.traceMode,
        });
        if (liveBlob) {
          const rawBytes = new Uint8Array(await liveBlob.arrayBuffer());
          const embedded = await embedArtworkInPng(rawBytes, toStore);
          await saveArtworkPngFile(toStore, embedded);
        } else {
          const { artwork: enriched, pngBytes } = await renderArtworkToEmbeddedPngBytes(toStore);
          await saveArtworkPngFile(enriched, pngBytes);
        }
      } catch {
        // Keep the fast IndexedDB journal intact so nothing is lost; migration retries later
        if (isNativePngStorageAvailable()) {
          void refreshStorageLocation();
        }
      }
    },
    [attachBaseSvgForPersistence, renderArtworkToEmbeddedPngBytes, refreshStorageLocation],
  );

  const flushPendingSave = useCallback(
    async (options?: { includePng?: boolean }) => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      const pending = pendingSaveRef.current;
      if (pending) {
        if (!options?.includePng && canvasRef.current?.isDrawingActive()) {
          saveTimerRef.current = window.setTimeout(() => {
            saveTimerRef.current = null;
            void flushPendingSave();
          }, 500);
          return;
        }
        pendingSaveRef.current = null;
        try {
          // Only run synchronous JPEG GPU readback on explicit/background flushes, not mid-drawing
          const thumbnailDataUrl = options?.includePng
            ? (canvasRef.current?.captureThumbnailDataUrl(pending.id, 320) ?? undefined)
            : undefined;
          const toStore = await attachBaseSvgForPersistence(pending);
          await saveArtwork(toStore, { thumbnailDataUrl, skipWriteStamp: true });
        } catch {
          // Ignore private browsing quota errors gracefully
        }
      }
      if (options?.includePng) {
        await flushPendingPng({ force: true });
      }
    },
    [attachBaseSvgForPersistence, flushPendingPng],
  );

  const persistArtworkRef = useRef<((next: SavedArtwork, immediate?: boolean) => void) | null>(
    null,
  );

  const persistArtwork = useCallback(
    (next: SavedArtwork, immediate = false) => {
      const currentTool = currentToolStateRef.current;
      const enrichedNext = isProtoToolStateEqual(next.toolState, currentTool)
        ? next
        : create(SavedArtworkSchema, {
            ...next,
            toolState: buildProtoToolState(currentTool),
          });
      pendingSaveRef.current = enrichedNext;
      pendingPngRef.current = enrichedNext;
      writeLastOpened({ kind: 'saved', artworkId: enrichedNext.id });
      const targetPath = `/drawing/${encodeURIComponent(enrichedNext.id)}`;
      if (
        !galleryOpenRef.current &&
        !creditsOpenRef.current &&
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
        void flushPendingSave({ includePng: true });
      } else {
        saveTimerRef.current = window.setTimeout(() => {
          saveTimerRef.current = null;
          void flushPendingSave();
        }, 420);
        pngFlushTimerRef.current = window.setTimeout(() => {
          pngFlushTimerRef.current = null;
          void flushPendingPng();
        }, 2400);
      }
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
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        void flushPendingSave({ includePng: true });
      } else if (document.visibilityState === 'visible') {
        // Pick up any PNG files added or removed via Files app / cloud folder while backgrounded
        void (async () => {
          const loc = await refreshStorageLocation();
          const items = await refreshSavedList();
          if (loc?.available !== false && items.some((it) => it.needsPngSync)) {
            void migratePendingArtworksToPng(items, customCategoriesRef.current, () => true);
          }
        })();
      }
    };
    const onPageHide = () => {
      void flushPendingSave({ includePng: true });
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', onPageHide);
    };
  }, [flushPendingSave, refreshSavedList, refreshStorageLocation, migratePendingArtworksToPng]);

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
        showToast(`Storage folder: ${result.location.label}`);
        if (result.location.available && items.some((it) => it.needsPngSync)) {
          void migratePendingArtworksToPng(items, customCategoriesRef.current, () => true);
        }
      } catch (err) {
        reportAppError('Couldn\u2019t open folder picker', err);
      } finally {
        setStorageBusy(false);
      }
    },
    [storageBusy, flushPendingSave, refreshSavedList, showToast, migratePendingArtworksToPng],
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
      showToast(`Using ${result.location.label}`);
      if (result.location.available && items.some((it) => it.needsPngSync)) {
        void migratePendingArtworksToPng(items, customCategoriesRef.current, () => true);
      }
    } catch (err) {
      reportAppError('Couldn\u2019t reset storage folder', err);
    } finally {
      setStorageBusy(false);
    }
  }, [storageBusy, flushPendingSave, refreshSavedList, showToast, migratePendingArtworksToPng]);

  const handleCopyPreviousFolder = useCallback(async () => {
    if (!isNativePngStorageAvailable() || storageBusy) return;
    setStorageBusy(true);
    try {
      const copied = await copyPreviousStorageFolderPngs();
      setPendingFolderMigration(null);
      await refreshSavedList();
      if (copied > 0) {
        showToast(`Copied ${copied} ${copied === 1 ? 'drawing' : 'drawings'}`);
      } else {
        showToast('All drawings are already in this folder');
      }
    } catch (err) {
      reportAppError('Couldn\u2019t copy drawings to the new folder', err);
    } finally {
      setStorageBusy(false);
    }
  }, [storageBusy, refreshSavedList, showToast]);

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
      if (loc?.available !== false && items.some((it) => it.needsPngSync)) {
        void migratePendingArtworksToPng(items, customCategoriesRef.current, () => true);
      }
    } finally {
      setStorageBusy(false);
    }
  }, [storageBusy, refreshStorageLocation, refreshSavedList, migratePendingArtworksToPng]);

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

  const freehandTool: StrokeTool =
    activeDockTool === 'fill' ? StrokeTool.MARKER : dockToolToStrokeTool(activeDockTool);
  const activeBrushSize =
    activeDockTool === 'fill' ? toolSizes.marker : toolSizes[activeDockTool];
  const activeOpacity = toolOpacities[activeDockTool];

  const handleChangeCurrentToolOpacity = useCallback(
    (nextOpacity: number) => {
      setToolOpacities((prev) => ({ ...prev, [activeDockTool]: nextOpacity }));
    },
    [activeDockTool],
  );

  const closeAllPopovers = useCallback(() => {
    setColorPickerOpen(false);
    setEditingSwatchIndex(null);
    setToolOptionsOpen(false);
    setSheetModeOpen(false);
    setMenuOpen(false);
    setExportMenuAnchor(null);
    setPopoverAnchorPoint(null);
  }, []);

  const isBlankPage = !artwork.customSheetSvg && isBlankSheetId(artwork.sheetId);

  // Toggle between Coloring (Fill/Draw under outlines) and Trace (Learn-to-Draw lightbox)
  const switchTraceMode = useCallback(
    (wantsTrace: boolean, options?: { keepPopoverOpen?: boolean }) => {
      if (isBlankPage) return;
      userInteractedRef.current = true;
      setEyedropperActive(false);
      if (options?.keepPopoverOpen) {
        setColorPickerOpen(false);
        setEditingSwatchIndex(null);
        setToolOptionsOpen(false);
        setMenuOpen(false);
      } else {
        closeAllPopovers();
      }

      let nextColor = color;
      let nextTool = activeDockTool;
      if (wantsTrace && !traceMode) {
        savedColorModePrefs.current = {
          sheetId: artwork.sheetId,
          color,
          tool: activeDockTool,
          swatchIndex: selectedSwatchIndex,
        };
        nextColor = savedTraceModePrefs.current.color;
        nextTool = savedTraceModePrefs.current.tool;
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
        if (!galleryOpenRef.current && !creditsOpenRef.current && !aboutOpenRef.current) {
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

  // Selecting an illustrated tool in the floating PencilKit dock (stays in Color or Trace mode)
  const handleSelectDockTool = useCallback((tool: DockToolId) => {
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
    setToolOptionsOpen(false);
    setColorPickerOpen(false);
    setSheetModeOpen(false);
    setMenuOpen(false);
    setActiveDockTool(tool);
    instrumentSound.playToolSelectSound(tool);
  }, []);

  // Tapping the already-selected tool toggles Apple Notes' thickness & opacity popover
  const handleTapActiveTool = useCallback(() => {
    setPopoverAnchorPoint(null);
    setColorPickerOpen(false);
    setSheetModeOpen(false);
    setMenuOpen(false);
    setToolOptionsOpen((prev) => !prev);
  }, []);

  // Holding (or right-clicking) any brush selects it and opens its options popover
  const handleOpenToolOptions = useCallback((tool: DockToolId) => {
    userInteractedRef.current = true;
    const current = activeDockToolRef.current;
    if (current !== tool) {
      previousDockToolRef.current = current;
      if (current !== 'eraser') {
        previousNonEraserToolRef.current = current;
      }
      instrumentSound.playToolSelectSound(tool);
    }
    if (tool !== 'eraser') {
      previousNonEraserToolRef.current = tool;
    }
    setEyedropperActive(false);
    setPopoverAnchorPoint(null);
    setColorPickerOpen(false);
    setSheetModeOpen(false);
    setMenuOpen(false);
    setActiveDockTool(tool);
    setToolOptionsOpen(true);
  }, []);

  const handleChangeCurrentToolSize = useCallback(
    (size: number) => {
      if (activeDockTool === 'fill') return;
      setToolSizes((prev) => ({ ...prev, [activeDockTool]: size }));
    },
    [activeDockTool],
  );

  const handleCommitOperation = useCallback(
    (op: DrawingOperation) => {
      userInteractedRef.current = true;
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
          hasCustomSheet: Boolean(next.customSheetSvg),
          operationCount: next.cursor,
          traceMode,
        });
        return next;
      });
    },
    [traceMode, persistArtwork],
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
    (tabOverride?: GalleryTab) => {
      canvasRef.current?.stopReplay();
      const targetTab = tabOverride ?? galleryView.tab;
      if (tabOverride && tabOverride !== galleryView.tab) {
        updateGalleryView({ tab: tabOverride });
      }
      setCreditsOpen(false);
      setAboutOpen(false);
      creditsPushedFromCanvasRef.current = false;
      aboutPushedFromCanvasRef.current = false;
      if (!galleryOpenRef.current) {
        galleryPushedFromCanvasRef.current = true;
        pushAppRoute({ view: 'pages', tab: targetTab }, 'push');
      } else {
        pushAppRoute({ view: 'pages', tab: targetTab }, 'replace');
      }
      setGalleryOpen(true);
      // Defer journal/PNG flush & gallery refresh off the click frame so Pages opens instantly
      window.setTimeout(() => {
        void flushPendingSave({ includePng: true }).then(() => refreshSavedList());
      }, 0);
    },
    [flushPendingSave, refreshSavedList, galleryView.tab, updateGalleryView],
  );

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
    const isSaved = curr.operations.length > 0 || Boolean(curr.customSheetSvg);
    pushAppRoute(
      isSaved
        ? { view: 'drawing', artworkId: curr.id }
        : { view: 'sheet', sheetId: curr.sheetId, traceMode: curr.traceMode },
      'push',
    );
  }, []);

  const openCredits = useCallback(() => {
    canvasRef.current?.stopReplay();
    setMenuOpen(false);
    setGalleryOpen(false);
    setAboutOpen(false);
    galleryPushedFromCanvasRef.current = false;
    aboutPushedFromCanvasRef.current = false;
    if (!creditsOpenRef.current) {
      creditsPushedFromCanvasRef.current = true;
      pushAppRoute({ view: 'credits' }, 'push');
    } else {
      pushAppRoute({ view: 'credits' }, 'replace');
    }
    setCreditsOpen(true);
  }, []);

  const closeCredits = useCallback(() => {
    if (!creditsOpenRef.current) return;
    if (
      creditsPushedFromCanvasRef.current &&
      parseAppRoute(window.location.pathname, window.location.search).view === 'credits'
    ) {
      creditsPushedFromCanvasRef.current = false;
      window.history.back();
      return;
    }
    creditsPushedFromCanvasRef.current = false;
    setCreditsOpen(false);
    const curr = artworkRef.current;
    const isSaved = curr.operations.length > 0 || Boolean(curr.customSheetSvg);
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
    setCreditsOpen(false);
    galleryPushedFromCanvasRef.current = false;
    creditsPushedFromCanvasRef.current = false;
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
    if (
      aboutPushedFromCanvasRef.current &&
      parseAppRoute(window.location.pathname, window.location.search).view === 'about'
    ) {
      aboutPushedFromCanvasRef.current = false;
      window.history.back();
      return;
    }
    aboutPushedFromCanvasRef.current = false;
    setAboutOpen(false);
    const curr = artworkRef.current;
    const isSaved = curr.operations.length > 0 || Boolean(curr.customSheetSvg);
    pushAppRoute(
      isSaved
        ? { view: 'drawing', artworkId: curr.id }
        : { view: 'sheet', sheetId: curr.sheetId, traceMode: curr.traceMode },
      'push',
    );
  }, []);

  useEffect(() => {
    let active = true;
    const onPopState = () => {
      canvasRef.current?.stopReplay();
      closeAllPopovers();
      setEyedropperActive(false);
      void flushPendingSave({ includePng: true });

      const route = parseAppRoute(window.location.pathname, window.location.search);
      if (route.view === 'credits') {
        galleryPushedFromCanvasRef.current = false;
        creditsPushedFromCanvasRef.current = false;
        aboutPushedFromCanvasRef.current = false;
        setGalleryOpen(false);
        setAboutOpen(false);
        setCreditsOpen(true);
        return;
      }

      if (route.view === 'about') {
        galleryPushedFromCanvasRef.current = false;
        creditsPushedFromCanvasRef.current = false;
        aboutPushedFromCanvasRef.current = false;
        setGalleryOpen(false);
        setCreditsOpen(false);
        setAboutOpen(true);
        return;
      }

      if (route.view === 'pages') {
        galleryPushedFromCanvasRef.current = false;
        creditsPushedFromCanvasRef.current = false;
        aboutPushedFromCanvasRef.current = false;
        setCreditsOpen(false);
        setAboutOpen(false);
        setGalleryView((prev) => ({ ...prev, tab: route.tab }));
        setGalleryOpen(true);
        window.setTimeout(() => {
          void refreshSavedList();
        }, 0);
        return;
      }

      galleryPushedFromCanvasRef.current = false;
      creditsPushedFromCanvasRef.current = false;
      aboutPushedFromCanvasRef.current = false;
      setGalleryOpen(false);
      setCreditsOpen(false);
      setAboutOpen(false);

      if (route.view === 'drawing') {
        if (artworkRef.current.id === route.artworkId) return;
        void listArtworks().then((items) => {
          if (!active) return;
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
          () => active,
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
      void flushPendingSave({ includePng: true });
      const clamped = Math.max(0, Math.min(targetCursor, artwork.operations.length));
      const base = createNewArtwork({
        sheetId: artwork.sheetId,
        sheetTitle: artwork.sheetTitle,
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
      setArtwork(branched);
      persistArtwork(branched, true);
      void refreshSavedList();
      showToast(
        clamped === 0
          ? 'Created new blank copy (original kept in My Book)'
          : `Created new copy at step ${clamped} (original kept in My Book)`,
      );
    },
    [artwork, flushPendingSave, persistArtwork, refreshSavedList, showToast],
  );

  const activePalette =
    artwork.paletteColors.length > 0
      ? artwork.paletteColors
      : getDefaultPaletteForSheet(artwork.sheetId);

  const updatePagePalette = useCallback(
    (nextPalette: string[]) => {
      const normalized = nextPalette.map((hex) => normalizeHex(hex));
      setArtwork((prev) => {
        const next = stampArtworkWrite(
          create(SavedArtworkSchema, {
            ...prev,
            paletteColors: normalized,
            updatedAtMs: BigInt(Date.now()),
          }),
        );
        persistArtwork(next);
        return next;
      });
    },
    [persistArtwork],
  );

  const selectColor = useCallback(
    (hex: string, addToRecent = false, swatchIndex?: number | null) => {
      userInteractedRef.current = true;
      const norm = normalizeHex(hex);
      setColor(norm);
      setEyedropperActive(false);
      if (swatchIndex !== undefined) {
        setSelectedSwatchIndex(swatchIndex);
      } else {
        const matchIdx = activePalette.findIndex((c) => c.toUpperCase() === norm);
        setSelectedSwatchIndex(matchIdx >= 0 ? matchIdx : null);
      }
      // Picking a color while Eraser is selected switches back to Pencil (Trace) or Marker (Color)
      setActiveDockTool((prev) =>
        prev === 'eraser' ? (traceMode ? 'pencil' : 'marker') : prev,
      );
      if (addToRecent && !activePalette.some((c) => c.toUpperCase() === norm)) {
        setRecentColors((prev) => [norm, ...prev.filter((c) => c !== norm)].slice(0, 8));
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
      const modalBlocking = galleryOpen || creditsOpen || aboutOpen;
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
      if (!mod && !e.altKey) {
        const k = e.key.toLowerCase();
        if (k === 'escape') {
          closeAllPopovers();
          setEyedropperActive(false);
          if (aboutOpenRef.current) {
            closeAbout();
          } else if (creditsOpenRef.current) {
            closeCredits();
          } else if (galleryOpenRef.current) {
            closeGallery();
          }
          if (isReplaying) {
            canvasRef.current?.stopReplay();
          }
          return;
        }
        if (modalBlocking || isReplaying) return;
        if (e.shiftKey) {
          const codeMatch = /^(?:Digit|Numpad)([1-6])$/.exec(e.code);
          const shiftedKeyIdx = '!@#$%^'.indexOf(e.key);
          const toolIdx = codeMatch
            ? Number(codeMatch[1]) - 1
            : shiftedKeyIdx >= 0
              ? shiftedKeyIdx
              : /^[1-6]$/.test(e.key)
                ? Number(e.key) - 1
                : -1;
          const dockToolOrder: DockToolId[] = [
            'fill',
            'pencil',
            'pen',
            'marker',
            'crayon',
            'eraser',
          ];
          if (toolIdx >= 0 && toolIdx < dockToolOrder.length) {
            e.preventDefault();
            handleSelectDockTool(dockToolOrder[toolIdx]);
            return;
          }
        }
        if (!e.shiftKey && /^[0-9]$/.test(e.key)) {
          const idx = e.key === '0' ? 9 : Number(e.key) - 1;
          if (idx >= 0 && idx < activePalette.length) {
            setEditingSwatchIndex(null);
            selectColor(activePalette[idx], false, idx);
          }
          return;
        }
        if (k === 'f') handleSelectDockTool('fill');
        else if (k === 'p') handleSelectDockTool('pencil');
        else if (k === 'n' || k === 'k') handleSelectDockTool('pen');
        else if (k === 'b' || k === 'm') handleSelectDockTool('marker');
        else if (k === 'c') handleSelectDockTool('crayon');
        else if (k === 'e') handleSelectDockTool('eraser');
        else if (k === 't' && !isBlankPage) {
          const nextTrace = !traceMode;
          switchTraceMode(nextTrace, { keepPopoverOpen: sheetModeOpen });
          showToast(nextTrace ? 'Trace Mode' : 'Color Mode');
        }
        else if (k === 'g' && traceMode && !isBlankPage) setGuideVisible((prev) => !prev);
        else if (k === 'i') setEyedropperActive((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    handleUndo,
    handleRedo,
    handleSelectDockTool,
    switchTraceMode,
    traceMode,
    sheetModeOpen,
    showToast,
    isBlankPage,
    closeAllPopovers,
    closeGallery,
    closeCredits,
    closeAbout,
    galleryOpen,
    creditsOpen,
    aboutOpen,
    isReplaying,
    activePalette,
    selectColor,
  ]);

  const handleReplaceSwatch = useCallback(
    (index: number, hex: string, silent = false) => {
      const norm = normalizeHex(hex);
      const next = [...activePalette];
      if (index >= 0 && index < next.length) {
        next[index] = norm;
        updatePagePalette(next);
        setColor(norm);
        setSelectedSwatchIndex(index);
        setEyedropperActive(false);
        setActiveDockTool((prev) =>
          prev === 'eraser' ? (traceMode ? 'pencil' : 'marker') : prev,
        );
        if (!silent) {
          showToast(`Updated color #${index + 1}`);
        }
      }
    },
    [activePalette, traceMode, updatePagePalette, showToast],
  );

  const handleAddSwatch = useCallback(
    (hex: string) => {
      const norm = normalizeHex(hex);
      const existingIdx = activePalette.findIndex((c) => c.toUpperCase() === norm);
      if (existingIdx >= 0) {
        setColor(norm);
        setSelectedSwatchIndex(existingIdx);
        showToast('Already in quick colors');
        return;
      }
      const next = [...activePalette, norm];
      updatePagePalette(next);
      setColor(norm);
      setSelectedSwatchIndex(next.length - 1);
      showToast('Added to quick colors');
    },
    [activePalette, updatePagePalette, showToast],
  );

  const handleRemoveSwatch = useCallback(
    (index: number) => {
      if (activePalette.length <= 3) return;
      const next = activePalette.filter((_, i) => i !== index);
      updatePagePalette(next);
      const nextIdx = Math.min(index, next.length - 1);
      setSelectedSwatchIndex(nextIdx);
      setColor(next[nextIdx]);
      showToast('Removed color');
    },
    [activePalette, updatePagePalette, showToast],
  );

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

  const handleResetPalette = useCallback(() => {
    const resolved = resolveSheetById(artwork.sheetId);
    const defaults =
      resolved?.suggestedColors && resolved.suggestedColors.length > 0
        ? resolved.suggestedColors.slice(0, 6)
        : getDefaultPaletteForSheet(artwork.sheetId);
    updatePagePalette(defaults);
    if (defaults.length > 0 && !traceMode) {
      setColor(defaults[0]);
      setSelectedSwatchIndex(0);
    }
    showToast(`Reset to ${artwork.sheetTitle} colors`);
  }, [artwork.sheetId, artwork.sheetTitle, resolveSheetById, traceMode, updatePagePalette, showToast]);

  const handleCreateQuickSwatch = useCallback(() => {
    const initialHex = '#000000';
    const next = [...activePalette, initialHex];
    const newIndex = next.length - 1;
    updatePagePalette(next);
    setColor(initialHex);
    setSelectedSwatchIndex(newIndex);
    setEditingSwatchIndex(newIndex);
    setEyedropperActive(false);
    setToolOptionsOpen(false);
    setSheetModeOpen(false);
    setMenuOpen(false);
    setActiveDockTool((prev) =>
      prev === 'eraser' ? (traceMode ? 'pencil' : 'marker') : prev,
    );
    setColorPickerOpen(true);
  }, [activePalette, traceMode, updatePagePalette]);

  const handleNewBlankPage = useCallback(() => {
    userInteractedRef.current = true;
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
    setActiveDockTool((prev) => (prev === 'fill' || prev === 'eraser' ? 'pencil' : prev));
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
    async (category: CustomCategory, toastMessage?: string) => {
      await saveCustomCategory(category);
      const all = await listCustomCategories();
      setCustomCategories(all);
      showToast(
        toastMessage ??
          `Saved "${category.label}" (${category.sheets.length} ${category.sheets.length === 1 ? 'page' : 'pages'})`,
      );
    },
    [showToast],
  );

  const handleDeleteCustomCategory = useCallback(
    async (id: string) => {
      if (id === CUSTOM_TEMPLATES_CATEGORY_ID) return;
      await deleteCustomCategory(id);
      const all = await listCustomCategories();
      setCustomCategories(all);
      showToast('Removed custom category');
    },
    [showToast],
  );

  const handleSelectSheet = useCallback(
    (sheet: ColoringSheet) => {
      userInteractedRef.current = true;
      if (isBlankSheetId(sheet.id)) {
        handleNewBlankPage();
        return;
      }
      canvasRef.current?.stopReplay();
      void flushPendingSave({ includePng: true });

      const applyOpenedSheet = (inlineSvg?: string, extractedPalette?: string[]) => {
        const sheetPalette =
          extractedPalette && extractedPalette.length >= 2
            ? extractedPalette.slice(0, 6)
            : sheet.suggestedColors && sheet.suggestedColors.length > 0
              ? sheet.suggestedColors.slice(0, 6)
              : getDefaultPaletteForSheet(sheet.id);
        const fresh = createNewArtwork({
          sheetId: sheet.id,
          sheetTitle: sheet.title,
          customSheetSvg: inlineSvg,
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
          traceMode,
          paletteColors: initialPalette,
        });
        const openingId = placeholder.id;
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
            if (!traceMode && nextPalette.length > 0) {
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
              showToast(`Could not load "${sheet.title}"`);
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
      canvasRef.current?.stopReplay();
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
      setArtwork(fresh);
      persistArtwork(fresh, true);
      if (traceMode) {
        setGuideVisible(true);
        setGuideOpacity((prev) => (prev < 0.08 ? 0.28 : prev));
      } else if (customPalette.length > 0) {
        setColor(customPalette[0]);
        setSelectedSwatchIndex(0);
      }
      setGalleryOpen(false);
      showToast(`Imported "${title}"`);
    },
    [traceMode, persistArtwork, showToast],
  );

  const handleSelectSaved = useCallback(
    (saved: SavedArtwork) => {
      userInteractedRef.current = true;
      canvasRef.current?.stopReplay();
      void flushPendingSave({ includePng: true });
      const opened = stampArtworkRead(saved);
      void touchArtworkRead(opened).catch(() => {
        // Ignore private browsing quota errors gracefully
      });
      backfillSingleArtworkInBackground(opened);
      galleryPushedFromCanvasRef.current = false;
      pushAppRoute({ view: 'drawing', artworkId: opened.id }, 'push');
      setArtwork(opened);
      writeLastOpened({ kind: 'saved', artworkId: opened.id });
      const savedPalette =
        saved.paletteColors.length > 0
          ? saved.paletteColors
          : getDefaultPaletteForSheet(saved.sheetId);
      const savedIsBlank = !saved.customSheetSvg && isBlankSheetId(saved.sheetId);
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
        setActiveDockTool(restored.dockTool);
        setColor(restored.color);
        setSelectedSwatchIndex(restored.selectedSwatchIndex);
        setToolSizes(storedForDrawing.toolSizes);
        setToolOpacities(storedForDrawing.toolOpacities);
      } else if (savedIsBlank) {
        setTraceMode(false);
        setActiveDockTool((prev) => (prev === 'fill' || prev === 'eraser' ? 'pencil' : prev));
        if (savedPalette.length > 0) {
          setColor(savedPalette[0]);
          setSelectedSwatchIndex(0);
        }
      } else if (saved.traceMode) {
        setGuideOpacity(DEFAULT_GUIDE_OPACITY);
        setGuideVisible(DEFAULT_GUIDE_VISIBLE);
        setGuideStrokeDelta(DEFAULT_GUIDE_STROKE_DELTA);
        setStayInLines(DEFAULT_STAY_IN_LINES);
        if (!traceMode) {
          setTraceMode(true);
          setActiveDockTool('pencil');
          setColor(TRACE_DEFAULT_COLOR);
          setSelectedSwatchIndex(null);
        }
      } else {
        setGuideOpacity(DEFAULT_GUIDE_OPACITY);
        setGuideVisible(DEFAULT_GUIDE_VISIBLE);
        setGuideStrokeDelta(DEFAULT_GUIDE_STROKE_DELTA);
        setStayInLines(DEFAULT_STAY_IN_LINES);
        if (traceMode) {
          setTraceMode(false);
          setActiveDockTool('fill');
        }
        if (savedPalette.length > 0) {
          setColor(savedPalette[0]);
          setSelectedSwatchIndex(0);
        }
      }
      setGalleryOpen(false);
    },
    [traceMode, flushPendingSave, backfillSingleArtworkInBackground],
  );

  const handleDeleteSaved = useCallback(
    async (id: string) => {
      const target = savedArtworks.find((item) => item.artwork.id === id);
      const label =
        target?.artwork.sheetTitle || (id === artwork.id ? artwork.sheetTitle : '') || 'this drawing';
      if (!window.confirm(`Delete "${label}" from your coloring book? This cannot be undone.`)) {
        return;
      }
      if (id === artwork.id) {
        cancelPendingSaves();
      }
      await deleteArtwork(id);
      deleteStoredStudioToolState(id);
      const remaining = await refreshSavedList();
      if (id === artwork.id) {
        if (remaining.length > 0) {
          const fallback = remaining[0].artwork;
          applyRestoredSavedArtwork(fallback);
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
      showToast('Removed saved page');
    },
    [
      savedArtworks,
      artwork.id,
      artwork.sheetTitle,
      traceMode,
      cancelPendingSaves,
      refreshSavedList,
      applyRestoredSavedArtwork,
      showToast,
    ],
  );

  const handleClearPage = useCallback(() => {
    setMenuOpen(false);
    if (artwork.cursor === 0) return;
    if (!window.confirm('Clear all marks from this page? You can still undo if needed.')) return;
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
    showToast('Page cleared (tap Redo to restore)');
  }, [artwork, traceMode, persistArtwork, showToast]);

  const handleDownloadPng = useCallback(
    async (
      hideTraceGuide = false,
      anchor?: PopoverAnchor,
      format: ExportFormat = 'png-editable',
    ) => {
      setMenuOpen(false);
      setExportMenuAnchor(null);
      const suffix = isBlankPage
        ? 'drawing'
        : traceMode
          ? hideTraceGuide
            ? 'my-drawing'
            : 'traced'
          : 'colored';

      if (format === 'svg') {
        const svgText = canvasRef.current?.exportSvgString();
        if (!svgText) return;
        const filename = `${artwork.sheetId}-${suffix}.svg`;
        const svgBlob = new Blob([svgText], { type: 'image/svg+xml' });
        const shareResult = await shareFileIfSupported(
          svgBlob,
          filename,
          artwork.sheetTitle || 'Color Me Something',
          anchor,
        );
        if (shareResult === 'shared' || shareResult === 'cancelled') {
          return;
        }
        downloadBlob(svgBlob, filename);
        showToast('Saved vector SVG');
        return;
      }

      const filename = `${artwork.sheetId}-${suffix}.png`;

      if (format === 'png-plain') {
        let plainBlob = await canvasRef.current?.exportPngBlob({ hideTraceGuide });
        if (!plainBlob) {
          const dataUrl = canvasRef.current?.exportPngDataUrl({ hideTraceGuide });
          if (!dataUrl) return;
          plainBlob = new Blob([new Uint8Array(dataUrlToUint8Array(dataUrl))], {
            type: 'image/png',
          });
        }
        const shareResult = await sharePngIfSupported(
          plainBlob,
          filename,
          artwork.sheetTitle || 'Color Me Something',
          anchor,
        );
        if (shareResult === 'shared' || shareResult === 'cancelled') {
          return;
        }
        downloadBlob(plainBlob, filename);
        showToast('Saved plain PNG');
        return;
      }

      const effectiveTrace = isBlankPage ? false : traceMode;
      const currentTool = currentToolStateRef.current;
      const artworkWithSettings =
        artwork.traceMode === effectiveTrace &&
        isProtoToolStateEqual(artwork.toolState, currentTool)
          ? artwork
          : create(SavedArtworkSchema, {
              ...artwork,
              traceMode: effectiveTrace,
              toolState: buildProtoToolState(currentTool),
            });
      const artworkToEmbed = await attachBaseSvgForPersistence(artworkWithSettings);
      if (needsBaseSvgBackfill(artwork) && artworkToEmbed.customSheetSvg) {
        void backfillArtworkBaseSvg(artwork.id, artworkToEmbed.customSheetSvg).catch(() => {
          // Ignore background backfill errors gracefully
        });
      }

      let finalBlob: Blob | null = null;
      let embeddedBytes: Uint8Array | null = null;
      const rawBlob = await canvasRef.current?.exportPngBlob({ hideTraceGuide });
      if (rawBlob) {
        try {
          const rawBytes = new Uint8Array(await rawBlob.arrayBuffer());
          embeddedBytes = await embedArtworkInPng(rawBytes, artworkToEmbed);
          finalBlob = new Blob([new Uint8Array(embeddedBytes)], { type: 'image/png' });
        } catch {
          finalBlob = rawBlob;
        }
      } else {
        const dataUrl = canvasRef.current?.exportPngDataUrl({ hideTraceGuide });
        if (!dataUrl) return;
        const rawBytes = dataUrlToUint8Array(dataUrl);
        try {
          embeddedBytes = await embedArtworkInPng(rawBytes, artworkToEmbed);
          finalBlob = new Blob([new Uint8Array(embeddedBytes)], { type: 'image/png' });
        } catch {
          finalBlob = new Blob([new Uint8Array(rawBytes)], { type: 'image/png' });
        }
      }

      // Keep canonical stored PNG fresh when exporting the standard representation
      const isCanonicalExport = !traceMode || hideTraceGuide;
      if (embeddedBytes && isCanonicalExport && artworkToEmbed.operations.length > 0) {
        try {
          const stored = await saveArtworkPngFile(artworkToEmbed, embeddedBytes);
          if (isNativePngStorageAvailable()) {
            const nativeResult = await shareStoredPngNatively(stored.filename, filename, anchor);
            if (nativeResult === 'shared' || nativeResult === 'cancelled') {
              return;
            }
          }
        } catch {
          // Fall through to standard share/download path
        }
      }

      const shareResult = await sharePngIfSupported(
        finalBlob,
        filename,
        artwork.sheetTitle || 'Color Me Something',
        anchor,
      );
      if (shareResult === 'shared' || shareResult === 'cancelled') {
        return;
      }

      downloadBlob(finalBlob, filename);
      showToast(isBlankPage || hideTraceGuide ? 'Saved drawing' : 'Saved picture');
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
      setToolOptionsOpen(false);
      setSheetModeOpen(false);
      setMenuOpen(false);
      setExportMenuAnchor(anchor);
    },
  });

  const handleDownloadSheet = useCallback(
    async (
      sheet: ColoringSheet,
      anchor?: PopoverAnchor,
      format: SheetExportFormat = 'original',
    ) => {
      try {
        const slug =
          (sheet.title || sheet.id || 'coloring-page')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '') || 'coloring-page';

        if (format === 'original') {
          let blob: Blob | null = null;
          let ext = 'svg';

          if (sheet.inlineSvg && (!sheet.svgUrl || sheet.svgUrl.startsWith('data:'))) {
            blob = new Blob([sheet.inlineSvg], { type: 'image/svg+xml;charset=utf-8' });
            ext = 'svg';
          } else if (sheet.svgUrl) {
            const urlPath = sheet.svgUrl.split('?')[0].split('#')[0].toLowerCase();
            const extMatch = urlPath.match(/\.(svg|png|jpe?g|webp)$/);
            if (extMatch) {
              ext = extMatch[1] === 'jpeg' ? 'jpg' : extMatch[1];
            }
            const res = await fetch(sheet.svgUrl);
            if (!res.ok) {
              throw new Error(`HTTP ${res.status}`);
            }
            const rawBlob = await res.blob();
            const mimeFromRes = (rawBlob.type || res.headers.get('content-type') || '')
              .split(';')[0]
              .trim()
              .toLowerCase();
            if (!extMatch) {
              if (mimeFromRes.includes('svg')) ext = 'svg';
              else if (mimeFromRes.includes('png')) ext = 'png';
              else if (mimeFromRes.includes('jpeg') || mimeFromRes.includes('jpg')) ext = 'jpg';
              else if (mimeFromRes.includes('webp')) ext = 'webp';
            }
            const resolvedMime =
              mimeFromRes && mimeFromRes !== 'application/octet-stream'
                ? mimeFromRes
                : ext === 'svg'
                  ? 'image/svg+xml'
                  : ext === 'png'
                    ? 'image/png'
                    : ext === 'jpg'
                      ? 'image/jpeg'
                      : 'image/webp';
            blob =
              rawBlob.type === resolvedMime
                ? rawBlob
                : new Blob([rawBlob], { type: resolvedMime });
          }

          if (!blob) {
            throw new Error('No source file available');
          }

          const filename = `${slug}.${ext}`;
          const shareResult = await shareFileIfSupported(blob, filename, sheet.title, anchor);
          if (shareResult === 'shared' || shareResult === 'cancelled') {
            return;
          }
          downloadBlob(blob, filename);
          showToast(`Saved "${sheet.title}"`);
          return;
        }

        const prepared = await prepareLineArt(`sheet:${sheet.id}`, {
          svgUrl: sheet.inlineSvg ? undefined : sheet.svgUrl,
          inlineSvg: sheet.inlineSvg,
          cropPreset: sheet.cropPreset,
        });

        if (format === 'lineart-svg') {
          const svgText = exportLineArtToSvg(prepared);
          const svgBlob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
          const filename = `${slug}-lineart.svg`;
          const shareResult = await shareFileIfSupported(svgBlob, filename, sheet.title, anchor);
          if (shareResult === 'shared' || shareResult === 'cancelled') {
            return;
          }
          downloadBlob(svgBlob, filename);
          showToast(`Saved "${sheet.title}" line art SVG`);
          return;
        }

        const filename = `${slug}-lineart.png`;
        const canvas = renderArtworkPreviewCanvas(prepared, [], 0, 1600, false);
        let blob: Blob | null = null;
        try {
          blob = await new Promise<Blob | null>((resolve) =>
            canvas.toBlob((b) => resolve(b), 'image/png'),
          );
          if (!blob) {
            const bytes = dataUrlToUint8Array(canvas.toDataURL('image/png'));
            blob = new Blob([new Uint8Array(bytes)], { type: 'image/png' });
          }
        } finally {
          canvas.width = 0;
          canvas.height = 0;
        }
        const shareResult = await sharePngIfSupported(blob, filename, sheet.title, anchor);
        if (shareResult === 'shared' || shareResult === 'cancelled') {
          return;
        }
        downloadBlob(blob, filename);
        showToast(`Saved "${sheet.title}" line art PNG`);
      } catch {
        showToast(`Could not download "${sheet.title}"`);
      }
    },
    [showToast],
  );

  const handleDownloadSaved = useCallback(
    async (
      item: SavedArtworkListItem,
      anchor?: PopoverAnchor,
      format: ExportFormat = 'png-editable',
    ) => {
      const title = item.artwork.sheetTitle || 'drawing';
      try {
        const slug =
          (item.artwork.sheetTitle || item.artwork.sheetId || 'drawing')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '') || 'drawing';

        if (format === 'svg') {
          const isBlank = !item.artwork.customSheetSvg && isBlankSheetId(item.artwork.sheetId);
          let sheet = getSheetById(item.artwork.sheetId);
          if (!sheet) {
            for (const cat of customCategoriesRef.current) {
              const customSheet = cat.sheets.find((s) => s.id === item.artwork.sheetId);
              if (customSheet) {
                sheet = customSheetToColoringSheet(cat, customSheet);
                break;
              }
            }
          }
          const cacheKey = item.artwork.customSheetSvg
            ? `export:${item.artwork.id}:${item.artwork.customSheetSvg.length}`
            : isBlank
              ? 'blank'
              : `sheet:${item.artwork.sheetId}`;
          const prepared = await prepareLineArt(cacheKey, {
            svgUrl: item.artwork.customSheetSvg ? undefined : sheet?.svgUrl,
            inlineSvg: item.artwork.customSheetSvg || sheet?.inlineSvg || undefined,
            blank: isBlank,
            cropPreset: sheet?.cropPreset,
          });
          const svgText = exportArtworkToSvg(
            prepared,
            item.artwork.operations,
            item.artwork.cursor,
            { traceMode: !isBlank && item.artwork.traceMode },
          );
          const filename = `${slug}.svg`;
          const svgBlob = new Blob([svgText], { type: 'image/svg+xml' });
          const shareResult = await shareFileIfSupported(svgBlob, filename, title, anchor);
          if (shareResult === 'shared' || shareResult === 'cancelled') {
            return;
          }
          downloadBlob(svgBlob, filename);
          showToast(`Saved "${title}" as SVG`);
          return;
        }

        const filename = `${slug}.png`;

        if (format === 'png-plain') {
          let rawPngBytes: Uint8Array | null = null;
          if (!item.needsPngSync && item.pngFilename) {
            rawPngBytes = await readStoredPngByFilename(item.pngFilename);
          }
          if (!rawPngBytes) {
            const { pngBytes } = await renderArtworkToEmbeddedPngBytes(
              item.artwork,
              customCategoriesRef.current,
            );
            rawPngBytes = pngBytes;
          }
          const plainBytes = stripArtworkFromPng(rawPngBytes);
          const blob = new Blob([new Uint8Array(plainBytes)], { type: 'image/png' });
          const shareResult = await sharePngIfSupported(blob, filename, title, anchor);
          if (shareResult === 'shared' || shareResult === 'cancelled') {
            return;
          }
          downloadBlob(blob, filename);
          showToast(`Saved plain PNG for "${title}"`);
          return;
        }

        if (!item.needsPngSync && item.pngFilename) {
          if (isNativePngStorageAvailable()) {
            const nativeResult = await shareStoredPngNatively(item.pngFilename, filename, anchor);
            if (nativeResult === 'shared' || nativeResult === 'cancelled') {
              return;
            }
          }
          const storedBytes = await readStoredPngByFilename(item.pngFilename);
          if (storedBytes) {
            const blob = new Blob([new Uint8Array(storedBytes)], { type: 'image/png' });
            const shareResult = await sharePngIfSupported(blob, filename, title, anchor);
            if (shareResult === 'shared' || shareResult === 'cancelled') {
              return;
            }
            downloadBlob(blob, filename);
            showToast(`Saved "${title}"`);
            return;
          }
        }

        const { artwork: enriched, pngBytes } = await renderArtworkToEmbeddedPngBytes(
          item.artwork,
          customCategoriesRef.current,
        );
        const stored = await saveArtworkPngFile(enriched, pngBytes);
        if (isNativePngStorageAvailable()) {
          const nativeResult = await shareStoredPngNatively(stored.filename, filename, anchor);
          if (nativeResult === 'shared' || nativeResult === 'cancelled') {
            return;
          }
        }
        const blob = new Blob([new Uint8Array(pngBytes)], { type: 'image/png' });
        const shareResult = await sharePngIfSupported(blob, filename, title, anchor);
        if (shareResult === 'shared' || shareResult === 'cancelled') {
          return;
        }
        downloadBlob(blob, filename);
        showToast(`Saved "${title}"`);
      } catch {
        showToast(`Could not download "${title}"`);
      }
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
        ? !targetArt.customSheetSvg && isBlankSheetId(targetArt.sheetId)
          ? 'Blank Page'
          : getSheetById(targetArt.sheetId)?.title || targetArt.sheetTitle || 'Untitled Drawing'
        : 'Untitled Drawing';
      const nextTitle = normalizeArtworkTitle(rawTitle, fallbackTitle);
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
        if (nextTitle === artwork.sheetTitle) return;
        const updated = create(SavedArtworkSchema, {
          ...artwork,
          sheetTitle: nextTitle,
          updatedAtMs: nowMs,
        });
        setArtwork(updated);
        persistArtwork(updated, true);
        void flushPendingSave({ includePng: true }).then(() => refreshSavedList());
        return;
      }

      try {
        await renameStoredArtwork(artworkId, nextTitle, fallbackTitle);
        await refreshSavedList();
      } catch {
        showToast('Could not rename drawing');
      }
    },
    [artwork, savedArtworks, flushPendingSave, persistArtwork, refreshSavedList, showToast],
  );

  useEffect(() => {
    setInfoTitleEditing(false);
    setInfoTitleDraft(artwork.sheetTitle);
  }, [artwork.id, artwork.sheetTitle, infoPanelOpen]);

  useEffect(() => {
    if (!infoTitleEditing) return;
    const input = infoTitleInputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [infoTitleEditing]);

  const handleSaveAsCustomTemplate = useCallback(async () => {
    setMenuOpen(false);
    if (savingTemplate) return;
    setSavingTemplate(true);
    try {
      // Preserve the original full-color drawing (omitting only the temporary blue trace guide)
      // so the app converts it to outlines dynamically with the latest algorithm when opened.
      const dataUrl = canvasRef.current?.exportPngDataUrl({ hideTraceGuide: traceMode });
      if (!dataUrl) {
        showToast('Could not read the current canvas');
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
      showToast(`Saved "${title}" to My Pages`);
    } catch {
      showToast('Could not save drawing as a template');
    } finally {
      setSavingTemplate(false);
    }
  }, [savingTemplate, traceMode, artwork, customCategories, isBlankPage, showToast]);

  const handleExportArchive = useCallback(
    async (anchor?: PopoverAnchor) => {
      await flushPendingSave({ includePng: true });
      const latestItems = await refreshSavedList();
      const sourceItems = latestItems.length > 0 ? latestItems : savedArtworks;
      if (sourceItems.length === 0) return;

      const needsRenderCount = sourceItems.filter(
        (item) => item.needsPngSync || !item.pngFilename,
      ).length;
      if (needsRenderCount > 0) {
        showToast(
          `Preparing ${sourceItems.length} PNG${sourceItems.length === 1 ? '' : 's'} for ZIP...`,
        );
      }

      const usedNames = new Set<string>();
      const makeUniqueFilename = (art: SavedArtwork): string => {
        const base =
          (art.sheetTitle || art.sheetId || 'drawing')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '') || 'drawing';
        let candidate = `${base}.png`;
        let n = 2;
        while (usedNames.has(candidate)) {
          candidate = `${base}-${n}.png`;
          n += 1;
        }
        usedNames.add(candidate);
        return candidate;
      };

      try {
        const readyItems: Array<{
          artwork: SavedArtwork;
          storedFilename: string;
          archiveName: string;
          bytes?: Uint8Array;
        }> = [];

        for (const item of sourceItems) {
          try {
            if (!item.needsPngSync && item.pngFilename) {
              readyItems.push({
                artwork: item.artwork,
                storedFilename: item.pngFilename,
                archiveName: makeUniqueFilename(item.artwork),
              });
              continue;
            }
            const { artwork: enriched, pngBytes } = await renderArtworkToEmbeddedPngBytes(
              item.artwork,
            );
            const stored = await saveArtworkPngFile(enriched, pngBytes);
            readyItems.push({
              artwork: enriched,
              storedFilename: stored.filename,
              archiveName: makeUniqueFilename(enriched),
              bytes: pngBytes,
            });
          } catch {
            // Skip any single broken/offline entry rather than failing the whole ZIP backup
          }
        }

        if (readyItems.length === 0) {
          showToast('Could not create ZIP backup');
          return;
        }

        if (needsRenderCount > 0) {
          void refreshSavedList();
        }

        // Native iOS/iPadOS & macOS: stream PNG files straight from Documents/ into a ZIP on disk
        if (isNativePngStorageAvailable()) {
          const nativeResult = await exportStoredBookZipNatively(
            readyItems.map((entry) => ({
              filename: entry.storedFilename,
              archiveName: entry.archiveName,
            })),
            'coloring-book.zip',
            anchor,
          );
          if (nativeResult === 'shared' || nativeResult === 'cancelled') {
            return;
          }
        }

        // Web (OPFS / IndexedDB PNG store): package already-rendered PNG bytes with zero canvas work
        const zipEntries: ZipEntry[] = [];
        for (const entry of readyItems) {
          const data = entry.bytes ?? (await readStoredPngByFilename(entry.storedFilename));
          if (!data || data.byteLength === 0) continue;
          const updatedMs = Number(entry.artwork.updatedAtMs);
          zipEntries.push({
            name: entry.archiveName,
            data,
            modifiedAt:
              Number.isFinite(updatedMs) && updatedMs > 0 ? new Date(updatedMs) : new Date(),
          });
        }

        if (zipEntries.length === 0) {
          showToast('Could not create ZIP backup');
          return;
        }

        const zipBytes = createZipArchive(zipEntries);
        const zipBlob = new Blob([new Uint8Array(zipBytes)], { type: 'application/zip' });
        const shareResult = await shareFileIfSupported(
          zipBlob,
          'coloring-book.zip',
          'Color Me Something Book',
          anchor,
        );
        if (shareResult === 'shared' || shareResult === 'cancelled') {
          return;
        }
        downloadBlob(zipBlob, 'coloring-book.zip');
        showToast(`Saved ${zipEntries.length} drawing${zipEntries.length === 1 ? '' : 's'} (.zip)`);
      } catch {
        showToast('Could not create ZIP backup');
      }
    },
    [
      flushPendingSave,
      refreshSavedList,
      savedArtworks,
      renderArtworkToEmbeddedPngBytes,
      showToast,
    ],
  );

  const handleImportArchive = useCallback(
    async (file: File) => {
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (isZipBytes(bytes)) {
          const entries = await extractZipArchive(bytes);
          const imported: Array<{ artwork: SavedArtwork; pngBytes?: Uint8Array }> = [];
          for (const entry of entries) {
            if (isPngBytes(entry.data)) {
              try {
                const embedded = await extractArtworkFromPng(entry.data);
                if (embedded) imported.push({ artwork: embedded, pngBytes: entry.data });
              } catch {
                // Skip unreadable PNG entries
              }
            } else if (/\.(json|gz|pb|bin)$/i.test(entry.name)) {
              try {
                const decoded = await decodeBackupBytes(entry.data);
                for (const item of decoded) imported.push({ artwork: item });
              } catch {
                // Skip non-backup entries
              }
            }
          }
          if (imported.length === 0) {
            showToast('No embedded drawings found in that ZIP file');
            return;
          }
          const savedItems: SavedArtwork[] = [];
          for (const { artwork: item, pngBytes } of imported) {
            const enriched = await attachBaseSvgForPersistence(stampArtworkRead(item));
            if (pngBytes) {
              const patched = await embedArtworkInPng(pngBytes, enriched);
              await saveArtworkPngFile(enriched, patched);
            } else {
              await saveArtwork(enriched, { skipWriteStamp: true });
            }
            if (enriched.toolState) deleteStoredStudioToolState(enriched.id);
            savedItems.push(enriched);
          }
          await refreshSavedList();
          if (savedItems.length === 1) {
            handleSelectSaved(savedItems[0]);
            showToast(`Opened "${savedItems[0].sheetTitle}" from ZIP`);
          } else {
            openGallery('saved');
            showToast(`Saved ${savedItems.length} drawings to My Book`);
          }
          return;
        }
        if (isPngBytes(bytes)) {
          const embedded = await extractArtworkFromPng(bytes);
          if (!embedded) {
            showToast('No embedded drawing in that PNG. Use Pages > Import to color it.');
            return;
          }
          const stamped = await attachBaseSvgForPersistence(stampArtworkRead(embedded));
          const patched = await embedArtworkInPng(bytes, stamped);
          await saveArtworkPngFile(stamped, patched);
          if (stamped.toolState) deleteStoredStudioToolState(stamped.id);
          await refreshSavedList();
          handleSelectSaved(stamped);
          showToast(`Opened "${stamped.sheetTitle || 'Untitled Drawing'}" from PNG`);
          return;
        }
        const imported = await decodeBackupBytes(bytes);
        const savedItems: SavedArtwork[] = [];
        for (const item of imported) {
          const enriched = await attachBaseSvgForPersistence(stampArtworkRead(item));
          await saveArtwork(enriched, { skipWriteStamp: true });
          savedItems.push(enriched);
        }
        await refreshSavedList();
        if (savedItems.length === 1) {
          handleSelectSaved(savedItems[0]);
          showToast(`Opened "${savedItems[0].sheetTitle}"`);
        } else {
          openGallery('saved');
          showToast(`Saved ${savedItems.length} pages to My Book`);
        }
      } catch {
        showToast('Could not read that file');
      }
    },
    [refreshSavedList, handleSelectSaved, openGallery, attachBaseSvgForPersistence, showToast],
  );

  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const dragDepthRef = useRef(0);
  const menuImportRef = useRef<HTMLInputElement>(null);
  const lastImportedDropRef = useRef<{ signature: string; at: number } | null>(null);

  const importBatchFileToMyBook = useCallback(
    async (file: File, source: 'drop' | 'paste', index: number): Promise<SavedArtwork[]> => {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (isZipBytes(bytes)) {
        const entries = await extractZipArchive(bytes);
        const saved: SavedArtwork[] = [];
        for (const entry of entries) {
          if (isPngBytes(entry.data)) {
            try {
              const embedded = await extractArtworkFromPng(entry.data);
              if (embedded) {
                const enriched = await attachBaseSvgForPersistence(stampArtworkRead(embedded));
                const patched = await embedArtworkInPng(entry.data, enriched);
                await saveArtworkPngFile(enriched, patched);
                if (enriched.toolState) deleteStoredStudioToolState(enriched.id);
                saved.push(enriched);
              }
            } catch {
              // Skip unreadable PNG entries
            }
          } else if (/\.(json|gz|pb|bin)$/i.test(entry.name)) {
            try {
              const decoded = await decodeBackupBytes(entry.data);
              for (const item of decoded) {
                const enriched = await attachBaseSvgForPersistence(stampArtworkRead(item));
                await saveArtwork(enriched, { skipWriteStamp: true });
                if (enriched.toolState) deleteStoredStudioToolState(enriched.id);
                saved.push(enriched);
              }
            } catch {
              // Skip non-backup entries
            }
          }
        }
        return saved;
      }

      if (isPngBytes(bytes)) {
        const embedded = await extractArtworkFromPng(bytes);
        if (embedded) {
          const stamped = await attachBaseSvgForPersistence(stampArtworkRead(embedded));
          const patched = await embedArtworkInPng(bytes, stamped);
          await saveArtworkPngFile(stamped, patched);
          if (stamped.toolState) deleteStoredStudioToolState(stamped.id);
          return [stamped];
        }
      }

      const lower = file.name.toLowerCase();
      if (
        lower.endsWith('.json') ||
        lower.endsWith('.gz') ||
        lower.endsWith('.pb') ||
        lower.endsWith('.bin')
      ) {
        const decoded = await decodeBackupBytes(bytes);
        const saved: SavedArtwork[] = [];
        for (const item of decoded) {
          const enriched = await attachBaseSvgForPersistence(stampArtworkRead(item));
          await saveArtwork(enriched, { skipWriteStamp: true });
          if (enriched.toolState) deleteStoredStudioToolState(enriched.id);
          saved.push(enriched);
        }
        return saved;
      }

      if (
        file.type.startsWith('image/') ||
        /\.(png|jpe?g|webp|svg|gif|heic|heif)$/i.test(lower)
      ) {
        const svg = await convertUploadedFileToSvg(file);
        const cleanName = resolveImportedSheetTitle(file.name, source);
        const customPalette = getDefaultPaletteForSheet('custom');
        const fresh = stampArtworkWrite(
          createNewArtwork({
            sheetId: `custom-${Date.now()}-${index}`,
            sheetTitle: cleanName,
            customSheetSvg: svg,
            traceMode,
            paletteColors: customPalette,
          }),
        );
        try {
          const { artwork: enriched, pngBytes } = await renderArtworkToEmbeddedPngBytes(fresh);
          await saveArtworkPngFile(enriched, pngBytes);
          return [enriched];
        } catch {
          await saveArtwork(fresh, { skipWriteStamp: true });
          return [fresh];
        }
      }

      return [];
    },
    [attachBaseSvgForPersistence, renderArtworkToEmbeddedPngBytes, traceMode],
  );

  const handleDropTemplatesOnPages = useCallback(
    async (files: readonly File[], source: 'drop' | 'paste' = 'drop') => {
      const imageFiles = files.filter(isImportableTemplateImageFile);
      if (imageFiles.length === 0) return false;

      const now = performance.now();
      const signature = `tpl:${imageFiles.length}:${imageFiles.map((f) => `${f.name}:${f.size}`).join('|')}`;
      const prev = lastImportedDropRef.current;
      if (source === 'drop' && prev && prev.signature === signature && now - prev.at < 450) {
        return true;
      }
      lastImportedDropRef.current = { signature, at: now };

      const targetCategory = resolveEditableTemplateTargetCategory(
        customCategoriesRef.current,
        galleryViewRef.current.category,
      );
      const pendingTitles = imageFiles.map((f) => humanizeFilename(f.name) || 'Custom Page');
      const controller = new AbortController();
      templateImportAbortRef.current?.abort();
      templateImportAbortRef.current = controller;

      setCreditsOpen(false);
      setAboutOpen(false);
      closeAllPopovers();
      setTemplateImportProgress({
        completed: 0,
        total: imageFiles.length,
        currentTitle: pendingTitles[0],
        stage: 'analyzing',
        pendingTitles,
        targetCategoryId: targetCategory.id,
      });
      await new Promise<void>((resolve) => window.setTimeout(resolve, 24));

      try {
        const addedSheets = await buildTemplateSheetsFromFiles(
          targetCategory.id,
          imageFiles,
          (progress) => setTemplateImportProgress(progress),
          controller.signal,
        );
        if (controller.signal.aborted) return true;
        if (addedSheets.length === 0) {
          showToast('Could not create a template from that image');
          return true;
        }
        const updated = appendTemplatesToCustomCategory(targetCategory, addedSheets);
        const toastMsg =
          addedSheets.length === 1
            ? `Added "${addedSheets[0].title}" to ${updated.label}`
            : `Added ${addedSheets.length} templates to ${updated.label}`;
        await handleSaveCustomCategory(updated, toastMsg);
        if (galleryViewRef.current.category !== updated.id) {
          updateGalleryView({ tab: 'sheets', category: updated.id, searchQuery: '', scrollTop: 0 });
        }
      } catch (err) {
        if (isImportAbortError(err)) {
          showToast('Import cancelled');
        } else {
          showToast('Could not read that image file');
        }
      } finally {
        if (templateImportAbortRef.current === controller) {
          templateImportAbortRef.current = null;
        }
        setTemplateImportProgress(null);
      }
      return true;
    },
    [closeAllPopovers, handleSaveCustomCategory, showToast, updateGalleryView],
  );

  const handleFileDrop = useCallback(
    async (file: File, source: 'drop' | 'paste' = 'drop') => {
      if (
        shouldDropCreateTemplate(galleryOpenRef.current, galleryViewRef.current.tab) &&
        isImportableTemplateImageFile(file)
      ) {
        await handleDropTemplatesOnPages([file], source);
        return;
      }

      const now = performance.now();
      const signature = `1:${file.name}:${file.size}`;
      const prev = lastImportedDropRef.current;
      if (source === 'drop' && prev && prev.signature === signature && now - prev.at < 450) {
        return;
      }
      lastImportedDropRef.current = { signature, at: now };

      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (isZipBytes(bytes)) {
          setCreditsOpen(false);
          setAboutOpen(false);
          closeAllPopovers();
          await handleImportArchive(file);
          return;
        }
        if (isPngBytes(bytes)) {
          const embedded = await extractArtworkFromPng(bytes);
          if (embedded) {
            const stamped = await attachBaseSvgForPersistence(stampArtworkRead(embedded));
            const patched = await embedArtworkInPng(bytes, stamped);
            await saveArtworkPngFile(stamped, patched);
            if (stamped.toolState) deleteStoredStudioToolState(stamped.id);
            await refreshSavedList();
            setCreditsOpen(false);
            setAboutOpen(false);
            closeAllPopovers();
            handleSelectSaved(stamped);
            showToast(`Opened "${stamped.sheetTitle || 'Untitled Drawing'}" from PNG`);
            return;
          }
        }

        const lower = file.name.toLowerCase();
        if (
          lower.endsWith('.zip') ||
          lower.endsWith('.json') ||
          lower.endsWith('.gz') ||
          lower.endsWith('.pb') ||
          lower.endsWith('.bin')
        ) {
          setCreditsOpen(false);
          setAboutOpen(false);
          closeAllPopovers();
          await handleImportArchive(file);
          return;
        }

        if (
          file.type.startsWith('image/') ||
          /\.(png|jpe?g|webp|svg|gif|heic|heif)$/i.test(lower)
        ) {
          showToast('Tracing coloring page...');
          const svg = await convertUploadedFileToSvg(file);
          const cleanName = resolveImportedSheetTitle(file.name, source);
          setCreditsOpen(false);
          setAboutOpen(false);
          closeAllPopovers();
          handleUploadCustomSheet(cleanName, svg);
          return;
        }

        showToast(
          source === 'paste'
            ? 'Copy an image or saved PNG to paste it onto a page'
            : 'Drop a saved PNG, backup file, or image to open it',
        );
      } catch {
        showToast(
          source === 'paste'
            ? 'Could not open that pasted image'
            : 'Could not open that dropped file',
        );
      }
    },
    [
      handleDropTemplatesOnPages,
      refreshSavedList,
      handleSelectSaved,
      handleImportArchive,
      handleUploadCustomSheet,
      attachBaseSvgForPersistence,
      closeAllPopovers,
      showToast,
    ],
  );

  const handleFilesDrop = useCallback(
    async (files: readonly File[], source: 'drop' | 'paste' = 'drop') => {
      if (files.length === 0) return;
      if (
        shouldDropCreateTemplate(galleryOpenRef.current, galleryViewRef.current.tab) &&
        files.some(isImportableTemplateImageFile)
      ) {
        await handleDropTemplatesOnPages(files, source);
        return;
      }
      if (files.length === 1) {
        await handleFileDrop(files[0], source);
        return;
      }

      const now = performance.now();
      const signature = `${files.length}:${files.map((f) => `${f.name}:${f.size}`).join('|')}`;
      const prev = lastImportedDropRef.current;
      if (source === 'drop' && prev && prev.signature === signature && now - prev.at < 450) {
        return;
      }
      lastImportedDropRef.current = { signature, at: now };

      setCreditsOpen(false);
      setAboutOpen(false);
      closeAllPopovers();
      showToast(`Saving ${files.length} files to My Book...`);

      const savedAll: SavedArtwork[] = [];
      let skippedCount = 0;
      for (let i = 0; i < files.length; i++) {
        try {
          const items = await importBatchFileToMyBook(files[i], source, i);
          if (items.length > 0) {
            savedAll.push(...items);
          } else {
            skippedCount++;
          }
        } catch {
          skippedCount++;
        }
      }

      if (savedAll.length === 0) {
        showToast('Could not import those dropped files');
        return;
      }

      await refreshSavedList();
      if (savedAll.length === 1 && skippedCount === 0) {
        handleSelectSaved(savedAll[0]);
        showToast(`Opened "${savedAll[0].sheetTitle || 'Untitled Drawing'}"`);
        return;
      }

      openGallery('saved');
      const pageLabel = savedAll.length === 1 ? 'page' : 'pages';
      showToast(
        skippedCount > 0
          ? `Saved ${savedAll.length} ${pageLabel} to My Book (${skippedCount} skipped)`
          : `Saved ${savedAll.length} ${pageLabel} to My Book`,
      );
    },
    [
      handleDropTemplatesOnPages,
      handleFileDrop,
      importBatchFileToMyBook,
      refreshSavedList,
      handleSelectSaved,
      openGallery,
      closeAllPopovers,
      showToast,
    ],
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
        setCreditsOpen(false);
        setAboutOpen(false);
        closeAllPopovers();
        if (shouldDropCreateTemplate(galleryOpenRef.current, galleryViewRef.current.tab)) {
          const targetCategory = resolveEditableTemplateTargetCategory(
            customCategoriesRef.current,
            galleryViewRef.current.category,
          );
          const newSheet: CustomCategorySheet = {
            id: `${targetCategory.id}:tpl-${Date.now().toString(36)}`,
            title,
            difficulty: 'medium',
            svgUrl: '',
            inlineSvg: svg,
            suggestedColors: suggestedColors.length >= 2 ? suggestedColors : undefined,
          };
          const updated = appendTemplatesToCustomCategory(targetCategory, [newSheet]);
          await handleSaveCustomCategory(updated, `Added "${title}" to ${updated.label}`);
          if (galleryViewRef.current.category !== updated.id) {
            updateGalleryView({ tab: 'sheets', category: updated.id, searchQuery: '', scrollTop: 0 });
          }
          return;
        }
        handleUploadCustomSheet(title, svg);
      } catch {
        showToast('Could not load that web image directly. Try Copy Image and Paste instead');
      }
    },
    [
      closeAllPopovers,
      handleSaveCustomCategory,
      handleUploadCustomSheet,
      showToast,
      updateGalleryView,
    ],
  );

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
        void handleFileDrop(file, 'drop');
      } else {
        showToast('Could not read that dropped item');
      }
    };
    const onNativeDrop = (e: Event) => {
      deliverNativePayload((e as CustomEvent<NativeDropPayload>).detail);
    };
    window.addEventListener('dragend', clearDragState);
    window.addEventListener('blur', clearDragState);
    window.addEventListener('colormesomething:nativedrag', onNativeDrag);
    window.addEventListener('colormesomething:nativedrop', onNativeDrop);

    if (startupReady) {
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
          clearDragState();
          void handleFilesDrop(queuedFiles, 'drop');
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
    }

    return () => {
      window.removeEventListener('dragend', clearDragState);
      window.removeEventListener('blur', clearDragState);
      window.removeEventListener('colormesomething:nativedrag', onNativeDrag);
      window.removeEventListener('colormesomething:nativedrop', onNativeDrop);
    };
  }, [startupReady, handleFileDrop, handleFilesDrop, showToast]);

  // Global clipboard paste (Cmd+V / Ctrl+V / Edit > Paste) works just like drag-and-drop
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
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
      showToast(
        next
          ? 'Apple Pencil only: finger pans, pencil draws'
          : 'Touch & Pencil: draw with finger or pencil',
      );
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
      if (galleryOpenRef.current || creditsOpenRef.current || aboutOpenRef.current || isReplaying) {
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
        toolOptionsOpen,
      });

      switch (effect.type) {
        case 'selectTool':
          setPopoverAnchorPoint(null);
          handleSelectDockTool(effect.tool);
          break;
        case 'toggleColorPicker':
          setToolOptionsOpen(false);
          setSheetModeOpen(false);
          setMenuOpen(false);
          setEditingSwatchIndex(null);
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
          setToolOptionsOpen((prev) => {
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
          setToolOptionsOpen(false);
          setSheetModeOpen(false);
          setMenuOpen(false);
          setEditingSwatchIndex(null);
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
    toolOptionsOpen,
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
    showToast(next ? 'Instrument sounds: ON' : 'Instrument sounds: OFF');
  }, [soundEnabled, activeDockTool, showToast]);

  const currentSheet = resolveSheetById(artwork.sheetId);
  const activeSavedItem = useMemo(
    () => savedArtworks.find((entry) => entry.artwork.id === artwork.id),
    [savedArtworks, artwork.id],
  );
  const currentSheetCategoryLabel = useMemo(() => {
    if (!currentSheet) return undefined;
    const builtIn = SHEET_CATEGORIES.find((c) => c.id === currentSheet.category);
    if (builtIn) return builtIn.label;
    const custom = customCategories.find((c) => c.id === currentSheet.category);
    return custom?.label ?? currentSheet.category;
  }, [currentSheet, customCategories]);
  const originalPreviewSrc = useMemo(() => {
    if (isBlankPage) return null;
    if (currentSheet?.svgUrl) return currentSheet.svgUrl;
    const rawSvg = currentSheet?.inlineSvg || artwork.customSheetSvg;
    if (rawSvg) {
      return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(rawSvg)}`;
    }
    return null;
  }, [isBlankPage, currentSheet?.svgUrl, currentSheet?.inlineSvg, artwork.customSheetSvg]);

  useEffect(() => {
    setInfoPreviewCorsFallback(false);
    infoSampleCacheRef.current = null;
    setInfoLoupe(null);
    infoEyedropperPointerRef.current = null;
  }, [originalPreviewSrc]);

  useEffect(() => {
    if (!eyedropperActive) {
      setInfoLoupe(null);
      infoEyedropperPointerRef.current = null;
    }
  }, [eyedropperActive]);

  const handleEyedropperPick = useCallback(
    (hex: string) => {
      setEyedropperActive(false);
      setInfoLoupe(null);
      infoEyedropperPointerRef.current = null;
      if (editingSwatchIndex !== null) {
        handleReplaceSwatch(editingSwatchIndex, hex);
        setEditingSwatchIndex(null);
      } else {
        selectColor(hex, true);
        showToast(`Picked ${hex}`);
      }
    },
    [editingSwatchIndex, handleReplaceSwatch, selectColor, showToast],
  );

  const sampleInfoPreviewColor = useCallback(
    (clientX: number, clientY: number): string | null => {
      const img = infoPreviewImgRef.current;
      if (!img || !originalPreviewSrc || !img.complete || img.naturalWidth === 0 || img.naturalHeight === 0) {
        return null;
      }
      const rect = img.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;

      let cache = infoSampleCacheRef.current;
      if (!cache || cache.src !== originalPreviewSrc) {
        const maxDim = 512;
        const scaleDown = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
        const w = Math.max(1, Math.round(img.naturalWidth * scaleDown));
        const h = Math.max(1, Math.round(img.naturalHeight * scaleDown));
        const off = document.createElement('canvas');
        off.width = w;
        off.height = h;
        const ctx = off.getContext('2d', { willReadFrequently: true });
        if (!ctx) return null;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
        try {
          ctx.drawImage(img, 0, 0, w, h);
          // Verify pixels are readable (not tainted by CORS)
          ctx.getImageData(0, 0, 1, 1);
        } catch {
          return null;
        }
        cache = { src: originalPreviewSrc, canvas: off, ctx };
        infoSampleCacheRef.current = cache;
      }

      // Map client coordinates onto the object-fit: contain box inside the img element
      const fitScale = Math.min(rect.width / img.naturalWidth, rect.height / img.naturalHeight);
      const drawW = img.naturalWidth * fitScale;
      const drawH = img.naturalHeight * fitScale;
      const offsetX = rect.left + (rect.width - drawW) / 2;
      const offsetY = rect.top + (rect.height - drawH) / 2;
      const u = (clientX - offsetX) / drawW;
      const v = (clientY - offsetY) / drawH;
      if (u < 0 || u > 1 || v < 0 || v > 1) {
        return '#FFFFFF';
      }
      const px = Math.min(cache.canvas.width - 1, Math.max(0, Math.floor(u * cache.canvas.width)));
      const py = Math.min(cache.canvas.height - 1, Math.max(0, Math.floor(v * cache.canvas.height)));
      try {
        const data = cache.ctx.getImageData(px, py, 1, 1).data;
        const a = data[3] / 255;
        const r = Math.round(data[0] * a + 255 * (1 - a));
        const g = Math.round(data[1] * a + 255 * (1 - a));
        const b = Math.round(data[2] * a + 255 * (1 - a));
        return rgbToHex(r, g, b);
      } catch {
        return null;
      }
    },
    [originalPreviewSrc],
  );

  const { strokes, fills } = countArtworkOps(artwork);
  const totalSteps = strokes + fills;
  const pictureColors = useMemo(
    () => extractArtworkUsedColors(artwork),
    [artwork.operations, artwork.cursor],
  );

  const popoverViewport = readViewportRect();

  const makeDockedPopoverStyle = (width: number, height: number): React.CSSProperties | undefined => {
    if (popoverAnchorPoint) {
      const pos = computePopoverStyleForPoint(popoverAnchorPoint, width, height, popoverViewport);
      return {
        left: pos.left,
        top: pos.top,
        right: 'auto',
        bottom: 'auto',
        transform: 'none',
      };
    }
    if (!dockRect) return undefined;
    const pos = computePopoverStyleForDock(dockRect, dockRect.edge, width, height, popoverViewport);
    return {
      left: pos.left,
      top: pos.top,
      right: 'auto',
      bottom: 'auto',
      transform: 'none',
    };
  };

  const makeSheetModePopoverStyle = (): React.CSSProperties | undefined => {
    const btnRect = sheetModeBtnRef.current?.getBoundingClientRect();
    if (!btnRect) return undefined;
    const width = Math.min(304, Math.max(240, popoverViewport.width - 24));
    const minLeft = 12 + (popoverViewport.safeLeft ?? 0);
    const maxLeft = Math.max(
      minLeft,
      popoverViewport.width - width - 12 - (popoverViewport.safeRight ?? 0),
    );
    const left = Math.round(Math.min(Math.max(btnRect.left, minLeft), maxLeft));
    const top = Math.round(btnRect.bottom + 8);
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
      onPointerDown={(e) => {
        if (
          (colorPickerOpen || toolOptionsOpen || sheetModeOpen || menuOpen) &&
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
        if (!isLikelyImportableDrag(e.dataTransfer)) return;
        e.preventDefault();
        dragDepthRef.current += 1;
        setIsDraggingFile(true);
      }}
      onDragOver={(e) => {
        if (!isLikelyImportableDrag(e.dataTransfer)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
      }}
      onDragLeave={(e) => {
        if (!isLikelyImportableDrag(e.dataTransfer)) return;
        e.preventDefault();
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) {
          setIsDraggingFile(false);
        }
      }}
      onDrop={(e) => {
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
            aria-label="Pages and My Book"
          >
            <button
              type="button"
              className="gallery-tab notes-pages-btn"
              onClick={() => openGallery('sheets')}
              aria-label="Browse coloring pages"
              aria-haspopup="dialog"
              aria-expanded={galleryOpen && galleryView.tab === 'sheets'}
            >
              <BookOpen size={15} />
              <span>Pages</span>
            </button>
            <button
              type="button"
              className="gallery-tab"
              onClick={() => openGallery('saved')}
              aria-label="Open My Book"
              aria-haspopup="dialog"
              aria-expanded={galleryOpen && galleryView.tab === 'saved'}
            >
              <FolderHeart size={15} />
              <span>My Book</span>
            </button>
          </div>

          <button
            type="button"
            className={`notes-circle-btn ${infoPanelOpen ? 'active' : ''}`}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => setInfoPanelOpen((prev) => !prev)}
            aria-label={infoPanelOpen ? 'Hide template info' : 'Show template info'}
            aria-expanded={infoPanelOpen}
            title="Template preview & title"
          >
            <Info size={18} strokeWidth={2.1} />
          </button>

          {!isBlankPage && (
            <button
              ref={sheetModeBtnRef}
              type="button"
              className={`notes-sheet-mode-btn ${traceMode ? 'is-trace' : ''} ${sheetModeOpen ? 'open' : ''}`}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => {
                setColorPickerOpen(false);
                setToolOptionsOpen(false);
                setMenuOpen(false);
                setSheetModeOpen((prev) => !prev);
              }}
              aria-label={traceMode ? 'Sheet mode: Trace' : 'Sheet mode: Color'}
              aria-haspopup="dialog"
              aria-expanded={sheetModeOpen}
              title={
                traceMode
                  ? 'Sheet mode: Trace (T to switch, G to toggle guide)'
                  : 'Sheet mode: Color (T to switch)'
              }
            >
              <SheetModeGlyph traceMode={traceMode} size={17} />
              <span className="notes-sheet-mode-label">{traceMode ? 'Trace' : 'Color'}</span>
              <ChevronDown
                size={13}
                strokeWidth={2.3}
                className="notes-sheet-mode-caret"
                aria-hidden="true"
              />
            </button>
          )}
        </div>

        {/* Native iOS Notes Right Action Cluster */}
        <div className="notes-nav-right">
          <div className="notes-undo-pill">
            <button
              type="button"
              className="notes-icon-btn"
              disabled={!canUndo}
              onClick={handleUndo}
              aria-label="Undo"
              title="Undo (Cmd+Z or 2-finger tap)"
            >
              <Undo2 size={18} strokeWidth={2.1} />
            </button>
            <span className="notes-pill-sep" aria-hidden="true" />
            <button
              type="button"
              className="notes-icon-btn"
              disabled={!canRedo}
              onClick={handleRedo}
              aria-label="Redo"
              title="Redo (Cmd+Shift+Z or 3-finger tap)"
            >
              <Redo2 size={18} strokeWidth={2.1} />
            </button>
          </div>

          <button
            type="button"
            className={`notes-circle-btn hide-on-phone ${exportMenuAnchor ? 'active' : ''}`}
            aria-label="Share or save image"
            title="Save or share image (Cmd+S, hold or right-click for formats)"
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
              setToolOptionsOpen(false);
              setSheetModeOpen(false);
              setMenuOpen((prev) => !prev);
            }}
            aria-label="More options"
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
          eyedropperActive={eyedropperActive}
          pencilOnly={pencilOnly}
          controlsOpen={
            colorPickerOpen || toolOptionsOpen || sheetModeOpen || menuOpen || Boolean(exportMenuAnchor)
          }
          suspended={galleryOpen || creditsOpen || aboutOpen}
          onCommitOperation={handleCommitOperation}
          onPickColor={handleEyedropperPick}
          onUndoGesture={() => {
            if (canUndo) {
              handleUndo();
              showToast('Undo');
            }
          }}
          onRedoGesture={() => {
            if (canRedo) {
              handleRedo();
              showToast('Redo');
            }
          }}
          onPenDetected={() => {
            showToast('Apple Pencil active: pressure & tilt enabled');
          }}
          onReplayStateChange={(active) => {
            setIsReplaying(active);
            if (active) {
              closeAllPopovers();
              setEyedropperActive(false);
            }
          }}
          onRestoreCursor={handleRestoreCursor}
          onOpenPages={() => openGallery('sheets')}
          onDismissPopovers={closeAllPopovers}
          onCanvasDisplayMetrics={setCanvasDisplayMetrics}
        />
      ) : (
        <div className="canvas-stage" aria-busy="true" />
      )}

      {/* Persistent Template Reference & Info Panel */}
      {infoPanelOpen && startupReady && (
        <aside
          className={`canvas-info-panel ${infoDetailsExpanded ? 'is-expanded' : ''}`}
          aria-label="Template preview and details"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="canvas-info-header">
            {infoTitleEditing ? (
              <form
                className="artwork-title-edit-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  setInfoTitleEditing(false);
                  void handleRenameArtwork(artwork.id, infoTitleDraft);
                }}
              >
                <input
                  ref={infoTitleInputRef}
                  type="text"
                  className="artwork-title-input"
                  value={infoTitleDraft}
                  maxLength={MAX_ARTWORK_TITLE_LENGTH}
                  aria-label="Drawing title"
                  placeholder={isBlankPage ? 'Blank Page' : currentSheet?.title || artwork.sheetTitle}
                  onChange={(e) => setInfoTitleDraft(e.target.value)}
                  onBlur={() => {
                    setInfoTitleEditing(false);
                    void handleRenameArtwork(artwork.id, infoTitleDraft);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.preventDefault();
                      e.stopPropagation();
                      setInfoTitleEditing(false);
                      setInfoTitleDraft(artwork.sheetTitle);
                    }
                  }}
                />
                <button
                  type="submit"
                  className="artwork-title-save-btn"
                  aria-label="Save title"
                  onMouseDown={(e) => e.preventDefault()}
                >
                  <Check size={13} strokeWidth={2.4} />
                </button>
              </form>
            ) : (
              <>
                <div className="canvas-info-title-group">
                  <button
                    type="button"
                    className="canvas-info-title-btn"
                    onClick={() => {
                      setInfoTitleDraft(artwork.sheetTitle);
                      setInfoTitleEditing(true);
                    }}
                    title={`${artwork.sheetTitle} (click to rename)`}
                  >
                    <span className="canvas-info-title">{artwork.sheetTitle}</span>
                  </button>
                  <button
                    type="button"
                    className="artwork-title-edit-btn"
                    onClick={() => {
                      setInfoTitleDraft(artwork.sheetTitle);
                      setInfoTitleEditing(true);
                    }}
                    aria-label="Rename drawing"
                    title="Rename"
                  >
                    <Pencil size={12} strokeWidth={2.2} />
                  </button>
                </div>
                <button
                  type="button"
                  className="ios-close-circle"
                  onClick={() => setInfoPanelOpen(false)}
                  aria-label="Dismiss template info"
                >
                  <X size={13} />
                </button>
              </>
            )}
          </div>
          <div
            className={`canvas-info-preview ${eyedropperActive && originalPreviewSrc ? 'mode-eyedropper' : ''}`}
            onPointerDown={(e) => {
              if (!eyedropperActive || !originalPreviewSrc) return;
              e.preventDefault();
              e.stopPropagation();
              infoEyedropperPointerRef.current = e.pointerId;
              try {
                e.currentTarget.setPointerCapture(e.pointerId);
              } catch {
                // Ignore unsupported capture
              }
              const hex = sampleInfoPreviewColor(e.clientX, e.clientY);
              if (hex) {
                setInfoLoupe({ x: e.clientX, y: e.clientY, hex });
              }
            }}
            onPointerMove={(e) => {
              if (!eyedropperActive || !originalPreviewSrc) return;
              if (
                infoEyedropperPointerRef.current !== null &&
                infoEyedropperPointerRef.current !== e.pointerId
              ) {
                return;
              }
              if (infoEyedropperPointerRef.current !== null || e.pointerType === 'mouse' || e.pointerType === 'pen') {
                const hex = sampleInfoPreviewColor(e.clientX, e.clientY);
                if (hex) {
                  setInfoLoupe({ x: e.clientX, y: e.clientY, hex });
                }
              }
            }}
            onPointerUp={(e) => {
              if (infoEyedropperPointerRef.current !== e.pointerId) return;
              e.preventDefault();
              e.stopPropagation();
              infoEyedropperPointerRef.current = null;
              try {
                e.currentTarget.releasePointerCapture(e.pointerId);
              } catch {
                // Ignore if already released
              }
              const hex = sampleInfoPreviewColor(e.clientX, e.clientY) ?? infoLoupe?.hex ?? null;
              setInfoLoupe(null);
              if (hex) {
                handleEyedropperPick(hex);
              } else {
                showToast('Could not sample color from this remote image');
              }
            }}
            onPointerCancel={(e) => {
              if (infoEyedropperPointerRef.current === e.pointerId) {
                infoEyedropperPointerRef.current = null;
                setInfoLoupe(null);
              }
            }}
            onLostPointerCapture={(e) => {
              if (infoEyedropperPointerRef.current === e.pointerId) {
                infoEyedropperPointerRef.current = null;
                setInfoLoupe(null);
              }
            }}
            onPointerLeave={() => {
              if (infoEyedropperPointerRef.current === null) {
                setInfoLoupe(null);
              }
            }}
          >
            {originalPreviewSrc ? (
              <img
                ref={infoPreviewImgRef}
                src={originalPreviewSrc}
                alt={artwork.sheetTitle}
                crossOrigin={
                  !infoPreviewCorsFallback && /^https?:\/\//i.test(originalPreviewSrc)
                    ? 'anonymous'
                    : undefined
                }
                onError={() => {
                  if (!infoPreviewCorsFallback && /^https?:\/\//i.test(originalPreviewSrc)) {
                    setInfoPreviewCorsFallback(true);
                  }
                }}
                draggable={false}
              />
            ) : (
              <div className="canvas-info-blank">
                <FilePlus2 size={24} strokeWidth={1.6} aria-hidden="true" />
                <span>Blank Page</span>
              </div>
            )}
          </div>
          <CanvasInfoDetails
            artwork={artwork}
            savedItem={activeSavedItem}
            sheet={currentSheet}
            categoryLabel={currentSheetCategoryLabel}
            isBlankPage={isBlankPage}
            expanded={infoDetailsExpanded}
            onToggleExpanded={() => setInfoDetailsExpanded((prev) => !prev)}
          />
        </aside>
      )}

      {infoLoupe && (
        <div
          className="eyedropper-loupe"
          style={{
            left: Math.max(40, infoLoupe.x),
            top: Math.max(92, infoLoupe.y),
            backgroundColor: infoLoupe.hex,
          }}
        >
          <span>{infoLoupe.hex}</span>
        </div>
      )}

      {/* Floating Movable Apple Notes / PencilKit Palette Dock (hidden during Replay playback or before startup settles) */}
      {startupReady && !isReplaying && (
        <PencilKitDock
          activeTool={activeDockTool}
          color={color}
          opacity={activeOpacity}
          paletteColors={activePalette}
          selectedSwatchIndex={selectedSwatchIndex}
          eyedropperActive={eyedropperActive}
          collapsed={dockCollapsed}
          dockAnchor={dockAnchor}
          canUndo={canUndo}
          canRedo={canRedo}
          pencilOnly={pencilOnly}
          onChangeDockAnchor={handleChangeDockAnchor}
          onDockRectChange={setDockRect}
          onSelectTool={handleSelectDockTool}
          onTapActiveTool={handleTapActiveTool}
          onOpenToolOptions={handleOpenToolOptions}
          onSelectSwatch={(hex, idx) => {
            setEditingSwatchIndex(null);
            selectColor(hex, false, idx);
          }}
          onEditSwatch={(hex, idx) => {
            setPopoverAnchorPoint(null);
            if (colorPickerOpen && editingSwatchIndex === idx) {
              setColorPickerOpen(false);
              return;
            }
            selectColor(hex, false, idx);
            setEditingSwatchIndex(idx);
            setToolOptionsOpen(false);
            setSheetModeOpen(false);
            setMenuOpen(false);
            setColorPickerOpen(true);
          }}
          onOpenColorMixer={() => {
            setPopoverAnchorPoint(null);
            setEditingSwatchIndex(selectedSwatchIndex);
            setToolOptionsOpen(false);
            setSheetModeOpen(false);
            setMenuOpen(false);
            setColorPickerOpen((prev) => !prev);
          }}
          onAddQuickColor={handleCreateQuickSwatch}
          onToggleCollapsed={() => {
            closeAllPopovers();
            setDockCollapsed((prev) => !prev);
          }}
          onUndo={handleUndo}
          onRedo={handleRedo}
        />
      )}

      {/* Apple Notes Tool Thickness & Opacity Popover */}
      {toolOptionsOpen && (
        <ToolOptionsPopover
          tool={activeDockTool}
          color={color}
          brushSize={activeBrushSize}
          opacity={activeOpacity}
          canvasWidth={canvasDisplayMetrics.width}
          canvasScale={canvasDisplayMetrics.scale}
          pencilOnly={pencilOnly}
          style={makeDockedPopoverStyle(310, activeDockTool === 'fill' ? 168 : 292)}
          onChangeSize={handleChangeCurrentToolSize}
          onChangeOpacity={handleChangeCurrentToolOpacity}
          onClose={() => setToolOptionsOpen(false)}
        />
      )}

      {/* Sheet Mode & Tracing Guide Popover (anchored below top-left Sheet Mode button) */}
      {sheetModeOpen && !isBlankPage && (
        <SheetModePopover
          traceMode={traceMode}
          stayInLines={stayInLines}
          guideVisible={guideVisible}
          guideOpacity={guideOpacity}
          guideStrokeDelta={guideStrokeDelta}
          pencilOnly={pencilOnly}
          style={makeSheetModePopoverStyle()}
          onSelectMode={(wantsTrace) => switchTraceMode(wantsTrace, { keepPopoverOpen: true })}
          onToggleStayInLines={() => setStayInLines((prev) => !prev)}
          onToggleGuideVisible={() => setGuideVisible((prev) => !prev)}
          onChangeGuideOpacity={setGuideOpacity}
          onChangeGuideStrokeDelta={setGuideStrokeDelta}
          onClose={() => setSheetModeOpen(false)}
        />
      )}

      {/* Apple Notes Colors Popover */}
      {colorPickerOpen && (
        <ColorPickerPopover
          color={color}
          paletteColors={activePalette}
          pictureColors={pictureColors}
          recentColors={recentColors}
          editingSwatchIndex={editingSwatchIndex}
          canRemoveSwatch={activePalette.length > 3}
          sheetTitle={artwork.sheetTitle}
          pencilOnly={pencilOnly}
          style={makeDockedPopoverStyle(326, recentColors.length > 0 ? 446 : 404)}
          onChange={(hex) => {
            if (editingSwatchIndex !== null) {
              handleReplaceSwatch(editingSwatchIndex, hex, true);
            } else {
              selectColor(hex, true, null);
            }
          }}
          onAddSwatch={handleAddSwatch}
          onRemoveSwatch={(idx) => {
            handleRemoveSwatch(idx);
            setEditingSwatchIndex(null);
          }}
          onResetPalette={() => {
            handleResetPalette();
            setEditingSwatchIndex(null);
          }}
          onStartEyedropper={() => {
            setColorPickerOpen(false);
            setEyedropperActive(true);
            showToast(
              editingSwatchIndex !== null
                ? `Tap page to pick new color for slot #${editingSwatchIndex + 1}`
                : 'Tap anywhere on the page to pick a color',
            );
          }}
          onClose={() => {
            setColorPickerOpen(false);
            setEditingSwatchIndex(null);
          }}
        />
      )}

      {/* Native iOS Overflow Menu */}
      {menuOpen && (
        <div
          className="ios-popover menu-popover"
          role="menu"
          onPointerDown={(e) => e.stopPropagation()}
        >
          {/* Compact icon-only quick actions row: Save, Print, Import */}
          <div className="menu-icon-row" role="group" aria-label="Quick actions">
            <button
              type="button"
              className="menu-icon-tile"
              role="menuitem"
              aria-label="Save Image"
              title="Save Image (Cmd+S, hold or right-click for formats)"
              {...bindCanvasExportHold(undefined)}
            >
              <Download size={18} />
            </button>
            <button
              type="button"
              className="menu-icon-tile"
              role="menuitem"
              aria-label="Print"
              title="Print (Cmd+P)"
              onClick={(e) => handlePrintPage(getElementAnchor(e.currentTarget))}
            >
              <Printer size={18} />
            </button>
            <button
              type="button"
              className="menu-icon-tile"
              role="menuitem"
              aria-label="Import Image"
              title="Import Image"
              onClick={() => {
                setMenuOpen(false);
                menuImportRef.current?.click();
              }}
            >
              <ImagePlus size={18} />
            </button>
          </div>

          <div className="menu-divider" />

          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={handleNewBlankPage}
          >
            <FilePlus2 size={17} />
            <span>Blank Page</span>
          </button>

          <button
            type="button"
            className="menu-item"
            role="menuitem"
            disabled={totalSteps === 0}
            onClick={() => {
              setMenuOpen(false);
              if (isReplaying) canvasRef.current?.stopReplay();
              else canvasRef.current?.startReplay();
            }}
          >
            <Play size={17} />
            <span className="menu-item-label">{isReplaying ? 'Stop Replay' : 'Replay'}</span>
            {!isReplaying && totalSteps > 0 && (
              <span className="menu-item-badge">{totalSteps}</span>
            )}
          </button>

          <button
            type="button"
            className="menu-item"
            role="menuitem"
            disabled={totalSteps === 0 || isReplaying || savingTemplate}
            onClick={() => {
              void handleSaveAsCustomTemplate();
            }}
          >
            <BookmarkPlus size={17} />
            <span>{savingTemplate ? 'Saving...' : 'Save as Template'}</span>
          </button>

          <div className="menu-divider" />

          <button
            type="button"
            className="menu-item menu-toggle-item"
            role="menuitemcheckbox"
            aria-checked={pencilOnly}
            onClick={() => {
              setMenuOpen(false);
              togglePencilOnly();
            }}
          >
            <PenTool size={17} />
            <span className="menu-item-label">Pencil Only</span>
            <span className={`menu-switch ${pencilOnly ? 'on' : ''}`} aria-hidden="true" />
          </button>

          <button
            type="button"
            className="menu-item menu-toggle-item"
            role="menuitemcheckbox"
            aria-checked={soundEnabled}
            onClick={toggleSoundEnabled}
          >
            {soundEnabled ? <Volume2 size={17} /> : <VolumeX size={17} />}
            <span className="menu-item-label">Sounds</span>
            <span className={`menu-switch ${soundEnabled ? 'on' : ''}`} aria-hidden="true" />
          </button>

          <div className="menu-divider" />

          <div className="menu-footer-row">
            <button
              type="button"
              className="menu-footer-btn"
              role="menuitem"
              onClick={openAbout}
            >
              <Info size={15} />
              <span>About</span>
            </button>
            <button
              type="button"
              className="menu-footer-btn"
              role="menuitem"
              onClick={openCredits}
            >
              <Sparkles size={15} />
              <span>Credits</span>
            </button>
          </div>

          <button
            type="button"
            className="menu-item danger"
            role="menuitem"
            disabled={totalSteps === 0 || isReplaying}
            onClick={handleClearPage}
          >
            <RotateCcw size={17} />
            <span>Clear Page</span>
          </button>

          <button
            type="button"
            className="menu-item danger"
            role="menuitem"
            disabled={
              isReplaying ||
              (artwork.operations.length === 0 &&
                !savedArtworks.some((item) => item.artwork.id === artwork.id))
            }
            onClick={() => {
              setMenuOpen(false);
              void handleDeleteSaved(artwork.id);
            }}
          >
            <Trash2 size={17} />
            <span>Delete Page</span>
          </button>
        </div>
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
        <GalleryModal
          viewState={galleryView}
          onChangeViewState={updateGalleryView}
          savedArtworks={savedArtworks}
          savedArtworksLoaded={savedArtworksLoaded}
          savedCountHint={savedCountHint}
          customCategories={customCategories}
          activeArtworkId={artwork.id}
          onSelectSheet={handleSelectSheet}
          onDownloadSheet={handleDownloadSheet}
          onStartBlankPage={handleNewBlankPage}
          onSelectSaved={handleSelectSaved}
          onDownloadSaved={handleDownloadSaved}
          onRenameSaved={handleRenameArtwork}
          onDeleteSaved={handleDeleteSaved}
          onUploadCustomSheet={handleUploadCustomSheet}
          onSaveCustomCategory={handleSaveCustomCategory}
          onDeleteCustomCategory={handleDeleteCustomCategory}
          onExportArchive={handleExportArchive}
          onImportArchive={handleImportArchive}
          onCacheThumbnail={handleCacheThumbnail}
          storageLocation={storageLocation}
          pendingFolderMigration={pendingFolderMigration}
          storageBusy={storageBusy}
          externalImportProgress={templateImportProgress}
          onCancelExternalImport={() => templateImportAbortRef.current?.abort()}
          onPickStorageFolder={handlePickStorageFolder}
          onResetStorageFolder={handleResetStorageFolder}
          onCopyPreviousFolder={handleCopyPreviousFolder}
          onDismissFolderMigration={handleDismissFolderMigration}
          onRefreshStorage={handleRefreshStorage}
          onClose={closeGallery}
        />
      )}

      {/* Standalone Sheet Credits & Licenses View (/credits) */}
      {creditsOpen && <CreditsView onClose={closeCredits} />}

      {/* Standalone About View (/about) */}
      {aboutOpen && (
        <AboutView
          savedCount={savedArtworksLoaded ? savedArtworks.length : (savedCountHint ?? 0)}
          onBeforeClearWebData={cancelPendingSaves}
          onOpenCredits={openCredits}
          onClose={closeAbout}
        />
      )}

      {isDraggingFile && (
        <div className="file-drop-overlay" aria-hidden="true">
          <div className="file-drop-card">
            {shouldDropCreateTemplate(galleryOpen, galleryView.tab) ? (
              <>
                <strong>Drop images to create coloring page templates</strong>
                <span>
                  Saves directly to{' '}
                  {
                    resolveEditableTemplateTargetCategory(customCategories, galleryView.category)
                      .label
                  }
                </span>
              </>
            ) : (
              <>
                <strong>Drop PNGs, ZIP backups, or images to open</strong>
                <span>Drop multiple files to save them all to My Book</span>
              </>
            )}
          </div>
        </div>
      )}

      <input
        ref={menuImportRef}
        type="file"
        multiple
        accept=".png,.jpg,.jpeg,.webp,.svg,.zip,.json,.gz,.json.gz,.pb,.bin,image/*,application/zip,application/json,application/gzip"
        style={{ display: 'none' }}
        onChange={(e) => {
          const picked = Array.from(e.target.files ?? []);
          e.target.value = '';
          if (picked.length > 0) {
            void handleFilesDrop(picked, 'drop');
          }
        }}
      />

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
                {toast.copied ? 'Copied' : 'Copy'}
              </button>
            )}
            <button
              type="button"
              className="toast-dismiss-btn"
              onClick={dismissToast}
              aria-label="Dismiss error"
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
