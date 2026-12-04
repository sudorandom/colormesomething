import { useCallback, useEffect, useRef, useState } from 'react';
import { create } from '@bufbuild/protobuf';
import {
  BookOpen,
  Download,
  Eye,
  EyeOff,
  FileCode2,
  FilePlus2,
  LayoutGrid,
  MoreHorizontal,
  PenTool,
  Play,
  Redo2,
  RotateCcw,
  Share,
  Sparkles,
  Undo2,
} from 'lucide-react';
import {
  SavedArtworkSchema,
  StrokeTool,
  type DrawingOperation,
  type SavedArtwork,
} from './gen/coloring/v1/artwork_pb';
import { ColoringCanvas, type ColoringCanvasHandle } from './components/ColoringCanvas';
import { ColorPickerPopover } from './components/ColorPickerPopover';
import { GalleryModal, type GalleryViewState } from './components/GalleryModal';
import { PencilKitDock, type DockToolId } from './components/PencilKitDock';
import { ToolOptionsPopover } from './components/ToolOptionsPopover';
import { normalizeHex } from './lib/color';
import { fetchRemoteSheetAsLineArt } from './lib/lineArt';
import {
  deleteCustomCategory,
  listCustomCategories,
  saveCustomCategory,
  type CustomCategory,
} from './lib/customPacks';
import {
  countArtworkOps,
  createNewArtwork,
  decodeBackupBytes,
  deleteArtwork,
  encodeArchiveGzippedJson,
  encodeArchiveJson,
  encodeArtworkGzippedJson,
  encodeArtworkJson,
  listArtworks,
  saveArtwork,
  saveArtworkThumbnail,
  stampArtworkRead,
  stampArtworkWrite,
  touchArtworkRead,
  type SavedArtworkListItem,
} from './lib/storage';
import {
  BLANK_SHEET,
  BLANK_SHEET_ID,
  COLORING_SHEETS,
  getDefaultPaletteForSheet,
  getSheetById,
  isBlankSheetId,
  type ColoringSheet,
} from './types/sheets';

const DEFAULT_SHEET = COLORING_SHEETS[0];
const DEFAULT_SHEET_PALETTE = getDefaultPaletteForSheet(DEFAULT_SHEET.id);
const TRACE_DEFAULT_COLOR = '#1C1C1E';

const DEFAULT_TOOL_SIZES: Record<Exclude<DockToolId, 'fill'>, number> = {
  pencil: 0.016,
  pen: 0.022,
  marker: 0.032,
  crayon: 0.04,
  eraser: 0.044,
};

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
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function App() {
  const canvasRef = useRef<ColoringCanvasHandle>(null);

  const [artwork, setArtwork] = useState<SavedArtwork>(() =>
    createNewArtwork({
      sheetId: DEFAULT_SHEET.id,
      sheetTitle: DEFAULT_SHEET.title,
      paletteColors: DEFAULT_SHEET_PALETTE,
    }),
  );
  const [savedArtworks, setSavedArtworks] = useState<SavedArtworkListItem[]>([]);
  const [customCategories, setCustomCategories] = useState<CustomCategory[]>([]);

  // Studio modes & Apple Notes per-tool memory
  // traceMode (Color vs Trace sheet view) is independent of activeDockTool so Fill works in both modes
  const [traceMode, setTraceMode] = useState<boolean>(false);
  const [activeDockTool, setActiveDockTool] = useState<DockToolId>('fill');
  const [toolSizes, setToolSizes] = useState<Record<Exclude<DockToolId, 'fill'>, number>>(
    DEFAULT_TOOL_SIZES,
  );
  const [color, setColor] = useState<string>(DEFAULT_SHEET_PALETTE[0]);
  const [selectedSwatchIndex, setSelectedSwatchIndex] = useState<number | null>(0);
  const [editingSwatchIndex, setEditingSwatchIndex] = useState<number | null>(null);
  const [opacity, setOpacity] = useState<number>(1);
  const [guideOpacity, setGuideOpacity] = useState<number>(0.28);
  const [guideVisible, setGuideVisible] = useState<boolean>(true);
  const [recentColors, setRecentColors] = useState<string[]>([]);

  // Remember coloring vs tracing defaults when toggling Color | Trace
  const savedColorModePrefs = useRef({
    color: DEFAULT_SHEET_PALETTE[0],
    tool: 'fill' as DockToolId,
  });
  const savedTraceModePrefs = useRef({
    color: TRACE_DEFAULT_COLOR,
    tool: 'pencil' as DockToolId,
  });

  // Popovers & UI state
  const [eyedropperActive, setEyedropperActive] = useState(false);
  const [colorPickerOpen, setColorPickerOpen] = useState(false);
  const [toolOptionsOpen, setToolOptionsOpen] = useState(false);
  const [dockCollapsed, setDockCollapsed] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [galleryOpen, setGalleryOpen] = useState(false);
  const [galleryView, setGalleryView] = useState<GalleryViewState>(() => {
    try {
      const raw = localStorage.getItem('squirrel-coloring-gallery-view-v1');
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<GalleryViewState>;
        const tab =
          parsed.tab === 'saved' || parsed.tab === 'credits' ? parsed.tab : 'sheets';
        return {
          tab,
          category: typeof parsed.category === 'string' && parsed.category ? parsed.category : 'all',
          searchQuery: typeof parsed.searchQuery === 'string' ? parsed.searchQuery : '',
          scrollTop: typeof parsed.scrollTop === 'number' && parsed.scrollTop >= 0 ? parsed.scrollTop : 0,
        };
      }
    } catch {
      // Ignore storage read errors
    }
    return { tab: 'sheets', category: 'all', searchQuery: '', scrollTop: 0 };
  });

  const updateGalleryView = useCallback((patch: Partial<GalleryViewState>) => {
    setGalleryView((prev) => {
      const next = { ...prev, ...patch };
      try {
        localStorage.setItem('squirrel-coloring-gallery-view-v1', JSON.stringify(next));
      } catch {
        // Ignore storage quota errors
      }
      return next;
    });
  }, []);
  const [pencilOnly, setPencilOnly] = useState(false);
  const [isReplaying, setIsReplaying] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const toastTimerRef = useRef<number | null>(null);
  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2200);
  }, []);

  const refreshSavedList = useCallback(async () => {
    try {
      const items = await listArtworks();
      setSavedArtworks(items);
      return items;
    } catch {
      return [];
    }
  }, []);

  useEffect(() => {
    let active = true;
    refreshSavedList().then((items) => {
      if (!active) return;
      if (items.length > 0) {
        const latest = stampArtworkRead(items[0].artwork);
        void touchArtworkRead(latest).catch(() => {
          // Ignore private browsing quota errors gracefully
        });
        const resolvedPalette =
          latest.paletteColors.length > 0
            ? latest.paletteColors
            : getDefaultPaletteForSheet(latest.sheetId);
        setArtwork(latest);
        if (!latest.customSheetSvg && isBlankSheetId(latest.sheetId)) {
          setTraceMode(false);
          setActiveDockTool('pencil');
          if (resolvedPalette.length > 0) {
            setColor(resolvedPalette[0]);
            setSelectedSwatchIndex(0);
          }
        } else if (latest.traceMode) {
          setTraceMode(true);
          setGuideVisible(true);
          setActiveDockTool('pencil');
          setColor(TRACE_DEFAULT_COLOR);
          setSelectedSwatchIndex(null);
        } else if (resolvedPalette.length > 0) {
          setTraceMode(false);
          setColor(resolvedPalette[0]);
          setSelectedSwatchIndex(0);
        }
      }
    });
    return () => {
      active = false;
    };
  }, [refreshSavedList]);

  useEffect(() => {
    let active = true;
    listCustomCategories()
      .then((cats) => {
        if (active) setCustomCategories(cats);
      })
      .catch(() => {
        // Ignore private browsing IndexedDB errors gracefully
      });
    return () => {
      active = false;
    };
  }, []);

  // Persist artwork to IndexedDB as binary Protobuf + cached JPEG thumbnail off the draw path
  const saveTimerRef = useRef<number | null>(null);
  const pendingSaveRef = useRef<SavedArtwork | null>(null);

  const flushPendingSave = useCallback(async () => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const pending = pendingSaveRef.current;
    if (!pending) return;
    pendingSaveRef.current = null;
    try {
      const thumbnailDataUrl =
        canvasRef.current?.captureThumbnailDataUrl(pending.id, 320) ?? undefined;
      await saveArtwork(pending, { thumbnailDataUrl, skipWriteStamp: true });
    } catch {
      // Ignore private browsing quota errors gracefully
    }
  }, []);

  const persistArtwork = useCallback(
    (next: SavedArtwork, immediate = false) => {
      pendingSaveRef.current = next;

      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }

      if (immediate) {
        void flushPendingSave();
      } else {
        saveTimerRef.current = window.setTimeout(() => {
          saveTimerRef.current = null;
          void flushPendingSave();
        }, 280);
      }
    },
    [flushPendingSave],
  );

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

  const closeAllPopovers = useCallback(() => {
    setColorPickerOpen(false);
    setToolOptionsOpen(false);
    setMenuOpen(false);
  }, []);

  const isBlankPage = !artwork.customSheetSvg && isBlankSheetId(artwork.sheetId);

  // Toggle between Coloring (Fill/Draw under outlines) and Trace (Learn-to-Draw lightbox)
  const switchTraceMode = useCallback(
    (wantsTrace: boolean) => {
      if (isBlankPage) return;
      setEyedropperActive(false);
      closeAllPopovers();

      if (wantsTrace && !traceMode) {
        savedColorModePrefs.current = {
          color,
          tool: activeDockTool,
        };
        setColor(savedTraceModePrefs.current.color);
        setActiveDockTool(savedTraceModePrefs.current.tool);
        setSelectedSwatchIndex(null);
        setGuideVisible(true);
        setTraceMode(true);
      } else if (!wantsTrace && traceMode) {
        savedTraceModePrefs.current = { color, tool: activeDockTool };
        setColor(savedColorModePrefs.current.color);
        setActiveDockTool(savedColorModePrefs.current.tool);
        setTraceMode(false);
      }

      setArtwork((prev) => {
        if (prev.traceMode === wantsTrace) return prev;
        const updated = create(SavedArtworkSchema, {
          ...prev,
          traceMode: wantsTrace,
          updatedAtMs: BigInt(Date.now()),
        });
        const next = prev.operations.length > 0 ? stampArtworkWrite(updated) : updated;
        if (prev.operations.length > 0) {
          persistArtwork(next);
        }
        return next;
      });
    },
    [isBlankPage, traceMode, color, activeDockTool, closeAllPopovers, persistArtwork],
  );

  // Selecting an illustrated tool in the floating PencilKit dock (stays in Color or Trace mode)
  const handleSelectDockTool = useCallback((tool: DockToolId) => {
    setEyedropperActive(false);
    setToolOptionsOpen(false);
    setColorPickerOpen(false);
    setMenuOpen(false);
    setActiveDockTool(tool);
  }, []);

  // Tapping the already-selected tool opens Apple Notes' thickness & opacity popover
  const handleTapActiveTool = useCallback(() => {
    setColorPickerOpen(false);
    setMenuOpen(false);
    setToolOptionsOpen((prev) => !prev);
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
      setArtwork((prev) => {
        const baseOps = prev.operations.slice(0, prev.cursor);
        const nextOps = [...baseOps, op];
        const next = stampArtworkWrite(
          create(SavedArtworkSchema, {
            ...prev,
            operations: nextOps,
            cursor: nextOps.length,
            traceMode,
            updatedAtMs: BigInt(Date.now()),
          }),
        );
        persistArtwork(next);
        return next;
      });
    },
    [traceMode, persistArtwork],
  );

  const canUndo = artwork.cursor > 0 && !isReplaying;
  const canRedo = artwork.cursor < artwork.operations.length && !isReplaying;

  const handleUndo = useCallback(() => {
    setArtwork((prev) => {
      if (prev.cursor <= 0) return prev;
      const next = stampArtworkWrite(
        create(SavedArtworkSchema, {
          ...prev,
          cursor: prev.cursor - 1,
          updatedAtMs: BigInt(Date.now()),
        }),
      );
      persistArtwork(next);
      return next;
    });
  }, [persistArtwork]);

  const handleRedo = useCallback(() => {
    setArtwork((prev) => {
      if (prev.cursor >= prev.operations.length) return prev;
      const next = stampArtworkWrite(
        create(SavedArtworkSchema, {
          ...prev,
          cursor: prev.cursor + 1,
          updatedAtMs: BigInt(Date.now()),
        }),
      );
      persistArtwork(next);
      return next;
    });
  }, [persistArtwork]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
        return;
      }
      if (!mod && !e.altKey) {
        const k = e.key.toLowerCase();
        if (k === 'f') handleSelectDockTool('fill');
        else if (k === 'p') handleSelectDockTool('pencil');
        else if (k === 'n' || k === 'k') handleSelectDockTool('pen');
        else if (k === 'b' || k === 'm') handleSelectDockTool('marker');
        else if (k === 'c') handleSelectDockTool('crayon');
        else if (k === 'e') handleSelectDockTool('eraser');
        else if (k === 't' && !isBlankPage) switchTraceMode(!traceMode);
        else if (k === 'g' && traceMode && !isBlankPage) setGuideVisible((prev) => !prev);
        else if (k === 'i') setEyedropperActive((prev) => !prev);
        else if (k === 'escape') {
          closeAllPopovers();
          setEyedropperActive(false);
          setGalleryOpen(false);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleUndo, handleRedo, handleSelectDockTool, switchTraceMode, traceMode, isBlankPage, closeAllPopovers]);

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

  const handleReplaceSwatch = useCallback(
    (index: number, hex: string, silent = false) => {
      const norm = normalizeHex(hex);
      const next = [...activePalette];
      if (index >= 0 && index < next.length) {
        next[index] = norm;
        updatePagePalette(next);
        setColor(norm);
        setSelectedSwatchIndex(index);
        if (!silent) {
          showToast(`Updated color #${index + 1}`);
        }
      }
    },
    [activePalette, updatePagePalette, showToast],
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

  const handleResetPalette = useCallback(() => {
    const defaults = getDefaultPaletteForSheet(artwork.sheetId);
    updatePagePalette(defaults);
    if (defaults.length > 0 && !traceMode) {
      setColor(defaults[0]);
      setSelectedSwatchIndex(0);
    }
    showToast(`Reset to ${artwork.sheetTitle} colors`);
  }, [artwork.sheetId, artwork.sheetTitle, traceMode, updatePagePalette, showToast]);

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
    setMenuOpen(false);
    setActiveDockTool((prev) =>
      prev === 'eraser' ? (traceMode ? 'pencil' : 'marker') : prev,
    );
    setColorPickerOpen(true);
  }, [activePalette, traceMode, updatePagePalette]);

  const handleNewBlankPage = useCallback(() => {
    canvasRef.current?.stopReplay();
    void flushPendingSave();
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
    setGalleryOpen(false);
  }, [flushPendingSave, closeAllPopovers]);

  const handleSaveCustomCategory = useCallback(
    async (category: CustomCategory) => {
      await saveCustomCategory(category);
      const all = await listCustomCategories();
      setCustomCategories(all);
      showToast(`Saved "${category.label}" (${category.sheets.length} pages)`);
    },
    [showToast],
  );

  const handleDeleteCustomCategory = useCallback(
    async (id: string) => {
      await deleteCustomCategory(id);
      const all = await listCustomCategories();
      setCustomCategories(all);
      showToast('Removed custom category');
    },
    [showToast],
  );

  const handleSelectSheet = useCallback(
    (sheet: ColoringSheet) => {
      if (isBlankSheetId(sheet.id)) {
        handleNewBlankPage();
        return;
      }
      canvasRef.current?.stopReplay();
      void flushPendingSave();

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
        if (traceMode) {
          setGuideVisible(true);
          setGuideOpacity((prev) => (prev < 0.08 ? 0.28 : prev));
        } else if (sheetPalette.length > 0) {
          setColor(sheetPalette[0]);
          setSelectedSwatchIndex(0);
          savedColorModePrefs.current.color = sheetPalette[0];
        }
        setGalleryOpen(false);
      };

      if (sheet.inlineSvg) {
        applyOpenedSheet(sheet.inlineSvg);
        return;
      }

      // Remote custom pack sheet: fetch SVG or raster image, convert colored art to B&W outlines,
      // extract its palette, and embed inside the artwork so it saves and reopens offline
      if (/^https?:\/\//i.test(sheet.svgUrl)) {
        fetchRemoteSheetAsLineArt(sheet.svgUrl)
          .then(({ svg, suggestedColors }) => applyOpenedSheet(svg, suggestedColors))
          .catch(() => {
            showToast(`Could not load "${sheet.title}" from remote pack`);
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
      canvasRef.current?.stopReplay();
      const opened = stampArtworkRead(saved);
      void touchArtworkRead(opened).catch(() => {
        // Ignore private browsing quota errors gracefully
      });
      setArtwork(opened);
      const savedPalette =
        saved.paletteColors.length > 0
          ? saved.paletteColors
          : getDefaultPaletteForSheet(saved.sheetId);
      const savedIsBlank = !saved.customSheetSvg && isBlankSheetId(saved.sheetId);
      if (savedIsBlank) {
        setTraceMode(false);
        setActiveDockTool((prev) => (prev === 'fill' || prev === 'eraser' ? 'pencil' : prev));
        if (savedPalette.length > 0) {
          setColor(savedPalette[0]);
          setSelectedSwatchIndex(0);
        }
      } else if (saved.traceMode) {
        setGuideVisible(true);
        setGuideOpacity((prev) => (prev < 0.08 ? 0.28 : prev));
        if (!traceMode) {
          setTraceMode(true);
          setActiveDockTool('pencil');
          setColor(TRACE_DEFAULT_COLOR);
          setSelectedSwatchIndex(null);
        }
      } else {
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
    [traceMode],
  );

  const handleDeleteSaved = useCallback(
    async (id: string) => {
      await deleteArtwork(id);
      const remaining = await refreshSavedList();
      if (id === artwork.id) {
        if (remaining.length > 0) {
          const fallback = stampArtworkRead(remaining[0].artwork);
          void touchArtworkRead(fallback).catch(() => {
            // Ignore private browsing quota errors gracefully
          });
          const fallbackIsBlank = !fallback.customSheetSvg && isBlankSheetId(fallback.sheetId);
          setArtwork(fallback);
          setTraceMode(fallbackIsBlank ? false : fallback.traceMode);
          if (!fallbackIsBlank && fallback.traceMode) {
            setGuideVisible(true);
            setGuideOpacity((prev) => (prev < 0.08 ? 0.28 : prev));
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
          if (traceMode) {
            setGuideVisible(true);
            setGuideOpacity((prev) => (prev < 0.08 ? 0.28 : prev));
          }
        }
      }
      showToast('Removed saved page');
    },
    [artwork.id, traceMode, refreshSavedList, showToast],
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
    (hideTraceGuide = false) => {
      setMenuOpen(false);
      const dataUrl = canvasRef.current?.exportPngDataUrl({ hideTraceGuide });
      if (!dataUrl) return;
      const a = document.createElement('a');
      a.href = dataUrl;
      const suffix = isBlankPage
        ? 'drawing'
        : traceMode
          ? hideTraceGuide
            ? 'my-drawing'
            : 'traced'
          : 'colored';
      a.download = `${artwork.sheetId}-${suffix}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      showToast(isBlankPage || hideTraceGuide ? 'Saved your drawing' : 'Saved PNG image');
    },
    [artwork.sheetId, isBlankPage, traceMode, showToast],
  );

  const handleBackupDrawing = useCallback(async () => {
    setMenuOpen(false);
    try {
      const gzBytes = await encodeArtworkGzippedJson(artwork);
      downloadBlob(
        new Blob([new Uint8Array(gzBytes)], { type: 'application/gzip' }),
        `${artwork.sheetId}-backup.json.gz`,
      );
      showToast(`Backed up "${artwork.sheetTitle}" (.json.gz)`);
    } catch {
      const json = encodeArtworkJson(artwork);
      downloadBlob(
        new Blob([json], { type: 'application/json;charset=utf-8' }),
        `${artwork.sheetId}-backup.json`,
      );
      showToast(`Backed up "${artwork.sheetTitle}" (.json)`);
    }
  }, [artwork, showToast]);

  const handleExportArchive = useCallback(async () => {
    const all = savedArtworks.map((s) => s.artwork);
    try {
      const gzBytes = await encodeArchiveGzippedJson(all);
      downloadBlob(
        new Blob([new Uint8Array(gzBytes)], { type: 'application/gzip' }),
        'coloring-book-backup.json.gz',
      );
      showToast(`Backed up ${all.length} page${all.length === 1 ? '' : 's'} (.json.gz)`);
    } catch {
      const json = encodeArchiveJson(all);
      downloadBlob(
        new Blob([json], { type: 'application/json;charset=utf-8' }),
        'coloring-book-backup.json',
      );
      showToast(`Backed up ${all.length} page${all.length === 1 ? '' : 's'} (.json)`);
    }
  }, [savedArtworks, showToast]);

  const handleImportArchive = useCallback(
    async (file: File) => {
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const imported = await decodeBackupBytes(bytes);
        for (const item of imported) {
          await saveArtwork(stampArtworkRead(item));
        }
        await refreshSavedList();
        showToast(`Imported ${imported.length} saved page${imported.length === 1 ? '' : 's'}`);
      } catch {
        showToast('Could not read that backup file');
      }
    },
    [refreshSavedList, showToast],
  );

  const togglePencilOnly = useCallback(() => {
    setPencilOnly((prev) => {
      const next = !prev;
      showToast(
        next
          ? 'Apple Pencil only: finger pans, pencil draws'
          : 'Touch & Pencil: draw with finger or pencil',
      );
      return next;
    });
  }, [showToast]);

  const currentSheet = getSheetById(artwork.sheetId);
  const { strokes, fills } = countArtworkOps(artwork);
  const totalSteps = strokes + fills;
  const guidePct = Math.round(guideOpacity * 100);

  return (
    <div
      className="notes-shell"
      onPointerDown={() => {
        if (colorPickerOpen || toolOptionsOpen || menuOpen) {
          closeAllPopovers();
        }
      }}
    >
      {/* Minimal Single-Row iOS / iPadOS Notes Top Navigation */}
      <header className="notes-nav">
        <div className="notes-nav-left">
          <button
            type="button"
            className="notes-pages-btn"
            onClick={() => {
              void flushPendingSave().then(() => refreshSavedList());
              setGalleryOpen(true);
            }}
            aria-label="Browse coloring pages"
            aria-haspopup="dialog"
            aria-expanded={galleryOpen}
          >
            <LayoutGrid size={16} strokeWidth={2.2} />
            <span>Pages</span>
          </button>

          <span className="notes-doc-title" title={artwork.sheetTitle}>
            {artwork.sheetTitle}
          </span>
        </div>

        {/* Quiet 2-way iOS Segmented Control: Color | Trace (hidden on Blank Page) */}
        {isBlankPage ? (
          <div aria-hidden="true" />
        ) : (
          <div className="notes-segmented" role="group" aria-label="Sheet mode">
            <button
              type="button"
              className={`notes-seg-btn ${!traceMode ? 'active' : ''}`}
              aria-pressed={!traceMode}
              onClick={() => switchTraceMode(false)}
            >
              Color
            </button>
            <button
              type="button"
              className={`notes-seg-btn ${traceMode ? 'active' : ''}`}
              aria-pressed={traceMode}
              onClick={() => switchTraceMode(true)}
            >
              Trace
            </button>
          </div>
        )}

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
            className={`notes-circle-btn hide-on-phone ${pencilOnly ? 'active' : ''}`}
            aria-pressed={pencilOnly}
            onClick={togglePencilOnly}
            aria-label="Apple Pencil palm guard"
            title="Apple Pencil only (finger pans, pencil draws)"
          >
            <PenTool size={17} strokeWidth={2} />
          </button>

          <button
            type="button"
            className="notes-circle-btn hide-on-phone"
            onClick={() => handleDownloadPng(traceMode)}
            aria-label="Save image"
            title={isBlankPage || traceMode ? 'Save my drawing (.png)' : 'Save picture (.png)'}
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
              setMenuOpen((prev) => !prev);
            }}
            aria-label="More options"
            aria-expanded={menuOpen}
          >
            <MoreHorizontal size={19} strokeWidth={2.2} />
          </button>
        </div>
      </header>

      {/* Floating Trace Guide Pill (only shown in Trace mode on line-art sheets) */}
      {traceMode && !isBlankPage && (
        <div
          className="trace-float-pill"
          onPointerDown={(e) => e.stopPropagation()}
          role="region"
          aria-label="Tracing guide controls"
        >
          <button
            type="button"
            className={`trace-eye-btn ${guideVisible ? 'active' : ''}`}
            aria-pressed={guideVisible}
            onClick={() => setGuideVisible((prev) => !prev)}
            title="Show or hide tracing guide (G)"
          >
            {guideVisible ? <Eye size={15} /> : <EyeOff size={15} />}
            <span>Guide</span>
          </button>
          <input
            type="range"
            className="ios-range trace-guide-slider"
            min={0.08}
            max={0.8}
            step={0.04}
            value={guideOpacity}
            disabled={!guideVisible}
            aria-label="Tracing guide opacity"
            onChange={(e) => setGuideOpacity(parseFloat(e.target.value))}
          />
          <span className="trace-guide-pct">{guideVisible ? `${guidePct}%` : 'Off'}</span>
        </div>
      )}

      {/* Full-Bleed Paper Canvas */}
      <ColoringCanvas
        ref={canvasRef}
        artwork={artwork}
        sheetSvgUrl={currentSheet?.svgUrl}
        traceMode={traceMode}
        isFillTool={activeDockTool === 'fill'}
        freehandTool={freehandTool}
        color={color}
        opacity={opacity}
        brushSize={activeBrushSize}
        guideOpacity={guideOpacity}
        guideVisible={guideVisible}
        eyedropperActive={eyedropperActive}
        pencilOnly={pencilOnly}
        onCommitOperation={handleCommitOperation}
        onPickColor={(hex) => {
          if (editingSwatchIndex !== null) {
            handleReplaceSwatch(editingSwatchIndex, hex);
            setEditingSwatchIndex(null);
          } else {
            selectColor(hex, true);
            showToast(`Picked ${hex}`);
          }
        }}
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
        onReplayStateChange={setIsReplaying}
      />

      {/* Floating Apple Notes / PencilKit Bottom Capsule */}
      <PencilKitDock
        activeTool={activeDockTool}
        color={color}
        opacity={opacity}
        brushSize={activeBrushSize}
        paletteColors={activePalette}
        selectedSwatchIndex={selectedSwatchIndex}
        eyedropperActive={eyedropperActive}
        collapsed={dockCollapsed}
        onSelectTool={handleSelectDockTool}
        onTapActiveTool={handleTapActiveTool}
        onSelectSwatch={(hex, idx) => {
          setEditingSwatchIndex(null);
          selectColor(hex, false, idx);
        }}
        onEditSwatch={(hex, idx) => {
          selectColor(hex, false, idx);
          setEditingSwatchIndex(idx);
          setToolOptionsOpen(false);
          setMenuOpen(false);
          setColorPickerOpen(true);
        }}
        onOpenColorMixer={() => {
          setEditingSwatchIndex(selectedSwatchIndex);
          setToolOptionsOpen(false);
          setMenuOpen(false);
          setColorPickerOpen((prev) => !prev);
        }}
        onAddQuickColor={handleCreateQuickSwatch}
        onToggleCollapsed={() => {
          closeAllPopovers();
          setDockCollapsed((prev) => !prev);
        }}
      />

      {/* Apple Notes Tool Thickness & Opacity Popover */}
      {toolOptionsOpen && (
        <ToolOptionsPopover
          tool={activeDockTool}
          color={color}
          brushSize={activeBrushSize}
          opacity={opacity}
          onChangeSize={handleChangeCurrentToolSize}
          onChangeOpacity={setOpacity}
          onClose={() => setToolOptionsOpen(false)}
        />
      )}

      {/* Apple Notes Colors Popover */}
      {colorPickerOpen && (
        <ColorPickerPopover
          color={color}
          recentColors={recentColors}
          editingSwatchIndex={editingSwatchIndex}
          canRemoveSwatch={activePalette.length > 3}
          sheetTitle={artwork.sheetTitle}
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
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={handleNewBlankPage}
          >
            <FilePlus2 size={17} />
            <span>New Blank Page</span>
          </button>

          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => {
              setMenuOpen(false);
              void flushPendingSave().then(() => refreshSavedList());
              updateGalleryView({ tab: 'saved' });
              setGalleryOpen(true);
            }}
          >
            <BookOpen size={17} />
            <span>My Saved Book ({savedArtworks.length})</span>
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
            <span>{isReplaying ? 'Stop Replay' : `Replay Steps (${totalSteps})`}</span>
          </button>

          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => {
              setMenuOpen(false);
              togglePencilOnly();
            }}
          >
            <PenTool size={17} />
            <span>{pencilOnly ? 'Apple Pencil Only: ON' : 'Apple Pencil Only: OFF'}</span>
          </button>

          <div className="menu-divider" />

          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => handleDownloadPng(traceMode)}
          >
            <Download size={17} />
            <span>{isBlankPage || traceMode ? 'Save My Drawing (.png)' : 'Save Picture (.png)'}</span>
          </button>

          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={handleBackupDrawing}
          >
            <FileCode2 size={17} />
            <span>Backup Drawing (.json.gz)</span>
          </button>

          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => {
              setMenuOpen(false);
              updateGalleryView({ tab: 'credits' });
              setGalleryOpen(true);
            }}
          >
            <Sparkles size={17} />
            <span>Sheet Credits &amp; Licenses</span>
          </button>

          <div className="menu-divider" />

          <button
            type="button"
            className="menu-item danger"
            role="menuitem"
            disabled={totalSteps === 0}
            onClick={handleClearPage}
          >
            <RotateCcw size={17} />
            <span>Clear This Page</span>
          </button>
        </div>
      )}

      {/* Pages / My Book / Credits Sheet */}
      {galleryOpen && (
        <GalleryModal
          viewState={galleryView}
          onChangeViewState={updateGalleryView}
          savedArtworks={savedArtworks}
          customCategories={customCategories}
          activeArtworkId={artwork.id}
          onSelectSheet={handleSelectSheet}
          onStartBlankPage={handleNewBlankPage}
          onSelectSaved={handleSelectSaved}
          onDeleteSaved={handleDeleteSaved}
          onUploadCustomSheet={handleUploadCustomSheet}
          onSaveCustomCategory={handleSaveCustomCategory}
          onDeleteCustomCategory={handleDeleteCustomCategory}
          onExportArchive={handleExportArchive}
          onImportArchive={handleImportArchive}
          onCacheThumbnail={handleCacheThumbnail}
          onClose={() => setGalleryOpen(false)}
        />
      )}

      {toast && (
        <div className="toast" role="status" aria-live="polite">
          {toast}
        </div>
      )}
    </div>
  );
}

export default App;
