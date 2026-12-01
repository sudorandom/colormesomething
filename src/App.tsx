import { useCallback, useEffect, useRef, useState } from 'react';
import { create } from '@bufbuild/protobuf';
import {
  BookOpen,
  Brush,
  Download,
  Eraser,
  Eye,
  EyeOff,
  FileCode2,
  MoreHorizontal,
  PaintBucket,
  Pencil,
  PenLine,
  PenTool,
  Pipette,
  Play,
  Plus,
  Redo2,
  RotateCcw,
  Sparkles,
  Undo2,
} from 'lucide-react';
import {
  SavedArtworkSchema,
  StrokeTool,
  type DrawingOperation,
  type SavedArtwork,
} from './gen/coloring/v1/artwork_pb';
import {
  ColoringCanvas,
  type ColoringCanvasHandle,
  type ColoringMode,
} from './components/ColoringCanvas';
import { ColorPickerPopover } from './components/ColorPickerPopover';
import { GalleryModal } from './components/GalleryModal';
import { isLightColor, normalizeHex } from './lib/color';
import {
  countArtworkOps,
  createNewArtwork,
  decodeArchive,
  deleteArtwork,
  encodeArchive,
  encodeArtwork,
  listArtworks,
  saveArtwork,
} from './lib/storage';
import {
  COLORING_SHEETS,
  getDefaultPaletteForSheet,
  getSheetById,
  type ColoringSheet,
} from './types/sheets';

const DEFAULT_SHEET = COLORING_SHEETS[0];
const DEFAULT_SHEET_PALETTE = getDefaultPaletteForSheet(DEFAULT_SHEET.id);
const TRACE_DEFAULT_COLOR = '#2B2D42';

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
  const [savedArtworks, setSavedArtworks] = useState<{ artwork: SavedArtwork; byteSize: number }[]>(
    [],
  );
  const [saveBytes, setSaveBytes] = useState<number>(0);

  // Studio tool states
  const [mode, setMode] = useState<ColoringMode>('fill');
  const [freehandTool, setFreehandTool] = useState<StrokeTool>(StrokeTool.MARKER);
  const [color, setColor] = useState<string>(DEFAULT_SHEET_PALETTE[0]);
  const [selectedSwatchIndex, setSelectedSwatchIndex] = useState<number | null>(0);
  const [editingSwatchIndex, setEditingSwatchIndex] = useState<number | null>(null);
  const [opacity, setOpacity] = useState<number>(1);
  const [brushSize, setBrushSize] = useState<number>(0.028); // normalized relative to canvas width
  const [guideOpacity, setGuideOpacity] = useState<number>(0.28);
  const [guideVisible, setGuideVisible] = useState<boolean>(true);
  const [recentColors, setRecentColors] = useState<string[]>([]);

  // Remember coloring vs tracing defaults so switching modes feels effortless
  const savedColorModePrefs = useRef({
    color: DEFAULT_SHEET_PALETTE[0],
    tool: StrokeTool.MARKER as StrokeTool,
    size: 0.028,
  });
  const savedTraceModePrefs = useRef({
    color: TRACE_DEFAULT_COLOR,
    tool: StrokeTool.PENCIL as StrokeTool,
    size: 0.018,
  });
  const longPressTimerRef = useRef<number | null>(null);
  const longPressTriggeredRef = useRef(false);

  // Interactive UI states
  const [eyedropperActive, setEyedropperActive] = useState(false);
  const [colorPickerOpen, setColorPickerOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [galleryOpen, setGalleryOpen] = useState(false);
  const [galleryTab, setGalleryTab] = useState<'sheets' | 'saved' | 'credits'>('sheets');
  const [pencilOnly, setPencilOnly] = useState(false);
  const [isReplaying, setIsReplaying] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const toastTimerRef = useRef<number | null>(null);
  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2400);
  }, []);

  // Load locally saved protobuf artworks from IndexedDB on startup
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
        const latest = items[0].artwork;
        const resolvedPalette =
          latest.paletteColors.length > 0
            ? latest.paletteColors
            : getDefaultPaletteForSheet(latest.sheetId);
        setArtwork(latest);
        setSaveBytes(items[0].byteSize);
        if (latest.traceMode) {
          setMode('trace');
          setFreehandTool(StrokeTool.PENCIL);
          setColor(TRACE_DEFAULT_COLOR);
          setSelectedSwatchIndex(null);
          setBrushSize(0.018);
        } else if (resolvedPalette.length > 0) {
          setColor(resolvedPalette[0]);
          setSelectedSwatchIndex(0);
        }
      }
    });
    return () => {
      active = false;
    };
  }, [refreshSavedList]);

  // Persist artwork to IndexedDB as binary Protobuf asynchronously without blocking drawing
  const saveTimerRef = useRef<number | null>(null);
  const persistArtwork = useCallback((next: SavedArtwork, immediate = false) => {
    const runSave = async () => {
      try {
        const bytes = await saveArtwork(next);
        setSaveBytes(bytes);
      } catch {
        // Ignore private browsing quota errors gracefully
      }
    };

    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }

    if (immediate) {
      void runSave();
    } else {
      // Gentle debounce so rapid Apple Pencil sketching batches IndexedDB writes off the draw path
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        void runSave();
      }, 280);
    }
  }, []);

  // Switch cleanly between Fill, Freehand, and Trace modes
  const switchMode = useCallback(
    (nextMode: ColoringMode) => {
      setEyedropperActive(false);

      if (mode !== 'trace' && nextMode === 'trace') {
        savedColorModePrefs.current = { color, tool: freehandTool, size: brushSize };
        setColor(savedTraceModePrefs.current.color);
        setFreehandTool(savedTraceModePrefs.current.tool);
        setBrushSize(savedTraceModePrefs.current.size);
        setGuideVisible(true);
      } else if (mode === 'trace' && nextMode !== 'trace') {
        savedTraceModePrefs.current = { color, tool: freehandTool, size: brushSize };
        setColor(savedColorModePrefs.current.color);
        setFreehandTool(
          savedColorModePrefs.current.tool === StrokeTool.PENCIL
            ? StrokeTool.MARKER
            : savedColorModePrefs.current.tool,
        );
        setBrushSize(savedColorModePrefs.current.size);
      }

      setMode(nextMode);

      // Update traceMode flag on current artwork so My Book remembers how to display it
      setArtwork((prev) => {
        const wantsTrace = nextMode === 'trace';
        if (prev.traceMode === wantsTrace) return prev;
        const next = create(SavedArtworkSchema, {
          ...prev,
          traceMode: wantsTrace,
          updatedAtMs: BigInt(Date.now()),
        });
        if (prev.operations.length > 0) {
          persistArtwork(next);
        }
        return next;
      });
    },
    [mode, color, freehandTool, brushSize, persistArtwork],
  );

  // Commit a new stroke or fill operation (truncating redo branch if cursor < length)
  const handleCommitOperation = useCallback(
    (op: DrawingOperation) => {
      setArtwork((prev) => {
        const baseOps = prev.operations.slice(0, prev.cursor);
        const nextOps = [...baseOps, op];
        const next = create(SavedArtworkSchema, {
          ...prev,
          operations: nextOps,
          cursor: nextOps.length,
          traceMode: mode === 'trace',
          updatedAtMs: BigInt(Date.now()),
        });
        persistArtwork(next);
        return next;
      });
    },
    [mode, persistArtwork],
  );

  const canUndo = artwork.cursor > 0 && !isReplaying;
  const canRedo = artwork.cursor < artwork.operations.length && !isReplaying;

  const handleUndo = useCallback(() => {
    setArtwork((prev) => {
      if (prev.cursor <= 0) return prev;
      const next = create(SavedArtworkSchema, {
        ...prev,
        cursor: prev.cursor - 1,
        updatedAtMs: BigInt(Date.now()),
      });
      persistArtwork(next);
      return next;
    });
  }, [persistArtwork]);

  const handleRedo = useCallback(() => {
    setArtwork((prev) => {
      if (prev.cursor >= prev.operations.length) return prev;
      const next = create(SavedArtworkSchema, {
        ...prev,
        cursor: prev.cursor + 1,
        updatedAtMs: BigInt(Date.now()),
      });
      persistArtwork(next);
      return next;
    });
  }, [persistArtwork]);

  // Keyboard shortcuts (Cmd/Ctrl+Z, Cmd/Ctrl+Shift+Z, Cmd/Ctrl+Y, F, B, C, P, T, E, I, G)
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
        if (k === 'f') {
          switchMode('fill');
        } else if (k === 't') {
          switchMode('trace');
        } else if (k === 'b') {
          if (mode === 'fill') switchMode('freehand');
          setFreehandTool(StrokeTool.MARKER);
          setEyedropperActive(false);
        } else if (k === 'c') {
          if (mode === 'fill') switchMode('freehand');
          setFreehandTool(StrokeTool.CRAYON);
          setEyedropperActive(false);
        } else if (k === 'p') {
          if (mode === 'fill') switchMode('trace');
          setFreehandTool(StrokeTool.PENCIL);
          setEyedropperActive(false);
        } else if (k === 'e') {
          if (mode === 'fill') switchMode('freehand');
          setFreehandTool(StrokeTool.ERASER);
          setEyedropperActive(false);
        } else if (k === 'g' && mode === 'trace') {
          setGuideVisible((prev) => !prev);
        } else if (k === 'i') {
          setEyedropperActive((prev) => !prev);
        } else if (k === 'escape') {
          setColorPickerOpen(false);
          setMenuOpen(false);
          setEyedropperActive(false);
          setGalleryOpen(false);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleUndo, handleRedo, mode, switchMode]);

  const activePalette =
    artwork.paletteColors.length > 0
      ? artwork.paletteColors
      : getDefaultPaletteForSheet(artwork.sheetId);

  const updatePagePalette = useCallback(
    (nextPalette: string[]) => {
      const normalized = nextPalette.map((hex) => normalizeHex(hex));
      setArtwork((prev) => {
        const next = create(SavedArtworkSchema, {
          ...prev,
          paletteColors: normalized,
          updatedAtMs: BigInt(Date.now()),
        });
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
      setFreehandTool((prev) =>
        prev === StrokeTool.ERASER
          ? mode === 'trace'
            ? StrokeTool.PENCIL
            : StrokeTool.MARKER
          : prev,
      );
      if (addToRecent && !activePalette.some((c) => c.toUpperCase() === norm)) {
        setRecentColors((prev) => [norm, ...prev.filter((c) => c !== norm)].slice(0, 8));
      }
    },
    [activePalette, mode],
  );

  const handleReplaceSwatch = useCallback(
    (index: number, hex: string) => {
      const norm = normalizeHex(hex);
      const next = [...activePalette];
      if (index >= 0 && index < next.length) {
        next[index] = norm;
        updatePagePalette(next);
        setColor(norm);
        setSelectedSwatchIndex(index);
        showToast(`Updated quick color #${index + 1}`);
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
        showToast('Color is already in quick colors');
        return;
      }
      const next = [...activePalette, norm];
      updatePagePalette(next);
      setColor(norm);
      setSelectedSwatchIndex(next.length - 1);
      showToast('Added to quick colors for this page');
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
      showToast('Removed quick color');
    },
    [activePalette, updatePagePalette, showToast],
  );

  const handleResetPalette = useCallback(() => {
    const defaults = getDefaultPaletteForSheet(artwork.sheetId);
    updatePagePalette(defaults);
    if (defaults.length > 0 && mode !== 'trace') {
      setColor(defaults[0]);
      setSelectedSwatchIndex(0);
    }
    showToast(`Reset colors to ${artwork.sheetTitle} defaults`);
  }, [artwork.sheetId, artwork.sheetTitle, mode, updatePagePalette, showToast]);

  const handleSelectSheet = useCallback(
    (sheet: ColoringSheet) => {
      canvasRef.current?.stopReplay();
      const sheetPalette = getDefaultPaletteForSheet(sheet.id);
      const fresh = createNewArtwork({
        sheetId: sheet.id,
        sheetTitle: sheet.title,
        traceMode: mode === 'trace',
        paletteColors: sheetPalette,
      });
      setArtwork(fresh);
      setSaveBytes(0);
      if (mode !== 'trace' && sheetPalette.length > 0) {
        setColor(sheetPalette[0]);
        setSelectedSwatchIndex(0);
        savedColorModePrefs.current.color = sheetPalette[0];
      }
      setGalleryOpen(false);
      showToast(mode === 'trace' ? `Tracing ${sheet.title}` : `Opened ${sheet.title}`);
    },
    [mode, showToast],
  );

  const handleUploadCustomSheet = useCallback(
    (title: string, svg: string) => {
      canvasRef.current?.stopReplay();
      const customPalette = getDefaultPaletteForSheet('custom');
      const fresh = createNewArtwork({
        sheetId: `custom-${Date.now()}`,
        sheetTitle: title,
        customSheetSvg: svg,
        traceMode: mode === 'trace',
        paletteColors: customPalette,
      });
      setArtwork(fresh);
      persistArtwork(fresh);
      if (mode !== 'trace' && customPalette.length > 0) {
        setColor(customPalette[0]);
        setSelectedSwatchIndex(0);
      }
      setGalleryOpen(false);
      showToast(`Imported "${title}"`);
    },
    [mode, persistArtwork, showToast],
  );

  const handleSelectSaved = useCallback(
    (saved: SavedArtwork) => {
      canvasRef.current?.stopReplay();
      setArtwork(saved);
      const savedPalette =
        saved.paletteColors.length > 0
          ? saved.paletteColors
          : getDefaultPaletteForSheet(saved.sheetId);
      if (saved.traceMode && mode !== 'trace') {
        setMode('trace');
        setFreehandTool(StrokeTool.PENCIL);
        setColor(TRACE_DEFAULT_COLOR);
        setSelectedSwatchIndex(null);
        setBrushSize(0.018);
      } else if (!saved.traceMode) {
        if (mode === 'trace') setMode('fill');
        if (savedPalette.length > 0) {
          setColor(savedPalette[0]);
          setSelectedSwatchIndex(0);
        }
      }
      setGalleryOpen(false);
      showToast(`Resumed ${saved.sheetTitle}`);
    },
    [mode, showToast],
  );

  const handleDeleteSaved = useCallback(
    async (id: string) => {
      await deleteArtwork(id);
      const remaining = await refreshSavedList();
      if (id === artwork.id) {
        if (remaining.length > 0) {
          setArtwork(remaining[0].artwork);
          setSaveBytes(remaining[0].byteSize);
        } else {
          setArtwork(
            createNewArtwork({
              sheetId: DEFAULT_SHEET.id,
              sheetTitle: DEFAULT_SHEET.title,
              traceMode: mode === 'trace',
              paletteColors: DEFAULT_SHEET_PALETTE,
            }),
          );
          setSaveBytes(0);
        }
      }
      showToast('Removed saved page');
    },
    [artwork.id, mode, refreshSavedList, showToast],
  );

  const handleClearPage = useCallback(() => {
    setMenuOpen(false);
    if (artwork.cursor === 0) return;
    if (!window.confirm('Clear all marks from this page? You can still redo if needed.')) return;
    const next = create(SavedArtworkSchema, {
      ...artwork,
      cursor: 0,
      updatedAtMs: BigInt(Date.now()),
    });
    setArtwork(next);
    persistArtwork(next);
    showToast('Page cleared (tap Redo to restore)');
  }, [artwork, persistArtwork, showToast]);

  const handleDownloadPng = useCallback(
    (hideTraceGuide = false) => {
      setMenuOpen(false);
      const dataUrl = canvasRef.current?.exportPngDataUrl({ hideTraceGuide });
      if (!dataUrl) return;
      const a = document.createElement('a');
      a.href = dataUrl;
      const suffix = mode === 'trace' ? (hideTraceGuide ? 'my-drawing' : 'traced') : 'colored';
      a.download = `${artwork.sheetId}-${suffix}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      showToast(hideTraceGuide ? 'Saved your drawing without guide' : 'Saved PNG image');
    },
    [artwork.sheetId, mode, showToast],
  );

  const handleExportCurrentProtobuf = useCallback(() => {
    setMenuOpen(false);
    const bytes = encodeArtwork(artwork);
    downloadBlob(
      new Blob([new Uint8Array(bytes)], { type: 'application/x-protobuf' }),
      `${artwork.sheetId}-strokes.pb`,
    );
    showToast(`Exported Protobuf log (${bytes.byteLength} bytes)`);
  }, [artwork, showToast]);

  const handleExportArchive = useCallback(() => {
    const all = savedArtworks.map((s) => s.artwork);
    const bytes = encodeArchive(all);
    downloadBlob(
      new Blob([new Uint8Array(bytes)], { type: 'application/x-protobuf' }),
      'squirrel-coloring-book.pb',
    );
    showToast(`Backed up ${all.length} page${all.length === 1 ? '' : 's'}`);
  }, [savedArtworks, showToast]);

  const handleImportArchive = useCallback(
    async (file: File) => {
      try {
        const buf = new Uint8Array(await file.arrayBuffer());
        const imported = decodeArchive(buf);
        for (const item of imported) {
          await saveArtwork(item);
        }
        await refreshSavedList();
        showToast(`Imported ${imported.length} saved page${imported.length === 1 ? '' : 's'}`);
      } catch {
        showToast('Could not read that .pb archive file');
      }
    },
    [refreshSavedList, showToast],
  );

  const togglePencilOnly = useCallback(() => {
    setPencilOnly((prev) => {
      const next = !prev;
      showToast(
        next
          ? 'Apple Pencil mode ON: finger pans, pencil draws'
          : 'Touch & Pencil mode: draw with finger or pencil',
      );
      return next;
    });
  }, [showToast]);

  const currentSheet = getSheetById(artwork.sheetId);
  const { strokes, fills } = countArtworkOps(artwork);
  const totalSteps = strokes + fills;
  const opacityPct = Math.round(opacity * 100);
  const guidePct = Math.round(guideOpacity * 100);
  const brushPreviewPx = Math.round(5 + ((brushSize - 0.008) / (0.085 - 0.008)) * 17);
  const isDrawingMode = mode === 'freehand' || mode === 'trace';

  return (
    <div
      className="studio-shell"
      onPointerDown={() => {
        if (colorPickerOpen) setColorPickerOpen(false);
        if (menuOpen) setMenuOpen(false);
      }}
    >
      {/* Top Studio Bar (adapts cleanly to Desktop, iPad, and Mobile) */}
      <header className="top-bar">
        <div className="top-bar-left">
          <button
            type="button"
            className="brand-pages-btn"
            onClick={() => {
              void refreshSavedList();
              setGalleryTab('sheets');
              setGalleryOpen(true);
            }}
            aria-label="Open coloring pages and saved book"
          >
            <BookOpen size={18} />
            <span>Pages</span>
          </button>

          <div className="sheet-meta">
            <span className="sheet-title">{artwork.sheetTitle}</span>
            <span className="sheet-status">
              {totalSteps === 0
                ? mode === 'trace'
                  ? 'Trace guide ready'
                  : 'Blank sheet'
                : `${totalSteps} step${totalSteps === 1 ? '' : 's'} saved${
                    saveBytes > 0 ? ` · ${(saveBytes / 1024).toFixed(1)} KB` : ''
                  }`}
            </span>
          </div>
        </div>

        {/* Primary 3-Way Mode Switcher: Fill | Freehand | Trace */}
        <div className="mode-switch" role="group" aria-label="Studio mode">
          <button
            type="button"
            className={`mode-btn ${mode === 'fill' ? 'active' : ''}`}
            aria-pressed={mode === 'fill'}
            onClick={() => switchMode('fill')}
          >
            <PaintBucket size={17} />
            <span>Fill</span>
          </button>
          <button
            type="button"
            className={`mode-btn ${mode === 'freehand' ? 'active' : ''}`}
            aria-pressed={mode === 'freehand'}
            onClick={() => switchMode('freehand')}
          >
            <Brush size={17} />
            <span>Freehand</span>
          </button>
          <button
            type="button"
            className={`mode-btn ${mode === 'trace' ? 'active' : ''}`}
            aria-pressed={mode === 'trace'}
            onClick={() => switchMode('trace')}
          >
            <PenLine size={17} />
            <span>Trace</span>
          </button>
        </div>

        {/* Right Actions: Undo, Redo, Pencil Guard, Replay, Menu */}
        <div className="top-bar-right">
          <button
            type="button"
            className="icon-btn"
            disabled={!canUndo}
            onClick={handleUndo}
            aria-label="Undo"
            title="Undo (Cmd+Z or 2-finger tap)"
          >
            <Undo2 size={19} />
          </button>
          <button
            type="button"
            className="icon-btn"
            disabled={!canRedo}
            onClick={handleRedo}
            aria-label="Redo"
            title="Redo (Cmd+Shift+Z or 3-finger tap)"
          >
            <Redo2 size={19} />
          </button>

          <button
            type="button"
            className={`icon-btn hide-on-phone ${pencilOnly ? 'active' : ''}`}
            aria-pressed={pencilOnly}
            onClick={togglePencilOnly}
            title="Apple Pencil palm guard (finger pans, pencil draws)"
            aria-label="Toggle Apple Pencil only drawing mode"
          >
            <PenTool size={18} />
            <span className="btn-label-desktop">Pencil</span>
          </button>

          <button
            type="button"
            className={`icon-btn hide-on-phone ${isReplaying ? 'active' : ''}`}
            disabled={totalSteps === 0}
            onClick={() => {
              if (isReplaying) canvasRef.current?.stopReplay();
              else canvasRef.current?.startReplay();
            }}
            title="Watch strokes and fills replay in order"
            aria-label="Replay coloring steps"
          >
            <Play size={17} />
            <span className="btn-label-desktop">Replay</span>
          </button>

          <button
            type="button"
            className="icon-btn"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => setMenuOpen((prev) => !prev)}
            aria-label="More options"
            aria-expanded={menuOpen}
          >
            <MoreHorizontal size={20} />
          </button>
        </div>
      </header>

      {/* Main Coloring & Tracing Canvas Stage */}
      <ColoringCanvas
        ref={canvasRef}
        artwork={artwork}
        sheetSvgUrl={currentSheet?.svgUrl}
        mode={mode}
        freehandTool={freehandTool}
        color={color}
        opacity={opacity}
        brushSize={brushSize}
        guideOpacity={guideOpacity}
        guideVisible={guideVisible}
        eyedropperActive={eyedropperActive}
        pencilOnly={pencilOnly}
        onCommitOperation={handleCommitOperation}
        onPickColor={(hex) => {
          selectColor(hex, true);
          showToast(`Picked ${hex}`);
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
          showToast('Stylus detected: pressure and tilt active');
        }}
        onReplayStateChange={setIsReplaying}
      />

      {/* Bottom Tactile Art Dock */}
      <footer className="bottom-dock">
        <div className="dock-controls-row">
          {isDrawingMode ? (
            <>
              <div className="subtool-group" role="group" aria-label="Drawing tool">
                {mode === 'trace' && (
                  <button
                    type="button"
                    className={`subtool-btn ${freehandTool === StrokeTool.PENCIL ? 'active' : ''}`}
                    onClick={() => {
                      setFreehandTool(StrokeTool.PENCIL);
                      setEyedropperActive(false);
                    }}
                  >
                    <PenLine size={16} />
                    <span>Pencil</span>
                  </button>
                )}
                <button
                  type="button"
                  className={`subtool-btn ${freehandTool === StrokeTool.MARKER ? 'active' : ''}`}
                  onClick={() => {
                    setFreehandTool(StrokeTool.MARKER);
                    setEyedropperActive(false);
                  }}
                >
                  <Brush size={16} />
                  <span>Marker</span>
                </button>
                <button
                  type="button"
                  className={`subtool-btn ${freehandTool === StrokeTool.CRAYON ? 'active' : ''}`}
                  onClick={() => {
                    setFreehandTool(StrokeTool.CRAYON);
                    setEyedropperActive(false);
                  }}
                >
                  <Pencil size={16} />
                  <span>Crayon</span>
                </button>
                <button
                  type="button"
                  className={`subtool-btn ${freehandTool === StrokeTool.ERASER ? 'active' : ''}`}
                  onClick={() => {
                    setFreehandTool(StrokeTool.ERASER);
                    setEyedropperActive(false);
                  }}
                >
                  <Eraser size={16} />
                  <span>Eraser</span>
                </button>
              </div>

              <label className="slider-control" aria-label="Brush size">
                <span className="slider-label">Size</span>
                <span className="size-preview-dot-wrap" aria-hidden="true">
                  <span
                    className="size-preview-dot"
                    style={{
                      width: brushPreviewPx,
                      height: brushPreviewPx,
                      backgroundColor: freehandTool === StrokeTool.ERASER ? '#FFFFFF' : color,
                      opacity: freehandTool === StrokeTool.ERASER ? 1 : opacity,
                    }}
                  />
                </span>
                <input
                  type="range"
                  className="range-input"
                  min={0.008}
                  max={0.085}
                  step={0.002}
                  value={brushSize}
                  onChange={(e) => setBrushSize(parseFloat(e.target.value))}
                />
              </label>

              {/* Trace Guide Visibility & Opacity Control */}
              {mode === 'trace' && (
                <div className="slider-control trace-guide-control">
                  <button
                    type="button"
                    className={`guide-eye-btn ${guideVisible ? 'active' : ''}`}
                    onClick={() => {
                      setGuideVisible((prev) => {
                        const next = !prev;
                        showToast(next ? 'Tracing guide shown' : 'Tracing guide hidden');
                        return next;
                      });
                    }}
                    aria-pressed={guideVisible}
                    aria-label={guideVisible ? 'Hide tracing guide' : 'Show tracing guide'}
                    title="Show or hide tracing guide (G)"
                  >
                    {guideVisible ? <Eye size={16} /> : <EyeOff size={16} />}
                    <span>Guide</span>
                  </button>
                  <input
                    type="range"
                    className="range-input guide-range"
                    aria-label="Tracing guide opacity"
                    min={0.08}
                    max={0.8}
                    step={0.04}
                    value={guideOpacity}
                    disabled={!guideVisible}
                    onChange={(e) => setGuideOpacity(parseFloat(e.target.value))}
                  />
                  <span className="slider-value">{guideVisible ? `${guidePct}%` : 'Off'}</span>
                </div>
              )}
            </>
          ) : (
            <div className="fill-hint-pill">
              <Sparkles size={16} />
              <span>Tap any section to fill</span>
            </div>
          )}

          {/* Transparency (Opacity) Control: works for Fill, Freehand, and Trace */}
          <label className="slider-control" aria-label="Color opacity">
            <span className="slider-label">Opacity</span>
            <div className="opacity-slider-wrap">
              <div
                className="opacity-slider-fill"
                style={{
                  background: `linear-gradient(to right, transparent, ${color})`,
                }}
              />
              <input
                type="range"
                className="range-input opacity-range"
                min={0.1}
                max={1}
                step={0.05}
                value={opacity}
                onChange={(e) => setOpacity(parseFloat(e.target.value))}
              />
            </div>
            <span className="slider-value">{opacityPct}%</span>
          </label>

          {/* Canvas Eyedropper */}
          <button
            type="button"
            className={`icon-btn dock-icon-btn ${eyedropperActive ? 'active' : ''}`}
            aria-pressed={eyedropperActive}
            onClick={() => {
              setEyedropperActive((prev) => {
                const next = !prev;
                if (next) showToast('Tap anywhere on the page to pick a color');
                return next;
              });
            }}
            title="Pick a color from the page (I)"
            aria-label="Eyedropper color picker"
          >
            <Pipette size={18} />
            <span className="btn-label-desktop">Pick</span>
          </button>
        </div>

        {/* Crayon Box Palette Row (per-sheet matching defaults, editable & saved per page) */}
        <div className="dock-palette-row">
          <div
            className="active-color-well-wrap"
            onPointerDown={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className="active-color-well"
              onClick={() => {
                setEditingSwatchIndex(selectedSwatchIndex);
                setColorPickerOpen((prev) => !prev);
              }}
              aria-label="Open custom color mixer"
              title="Mix or edit quick colors"
            >
              <span
                className="active-color-fill"
                style={{ backgroundColor: color, opacity }}
              />
              <span className="active-color-wheel-badge" aria-hidden="true" />
            </button>
          </div>

          <div
            className="swatch-scroll"
            role="radiogroup"
            aria-label="Quick-select colors"
            onPointerDown={(e) => e.stopPropagation()}
          >
            {activePalette.map((hex, index) => {
              const selected =
                (selectedSwatchIndex === index ||
                  (selectedSwatchIndex === null && hex.toUpperCase() === color.toUpperCase())) &&
                freehandTool !== StrokeTool.ERASER;
              const light = isLightColor(hex);
              return (
                <button
                  key={`${index}-${hex}`}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  aria-label={`Quick color ${index + 1} (${hex})`}
                  title={`${hex} (hold or right-click to edit)`}
                  className={`swatch-btn ${selected ? 'selected' : ''}`}
                  style={{
                    backgroundColor: hex,
                    borderColor: light ? 'rgba(31, 42, 68, 0.28)' : undefined,
                  }}
                  onPointerDown={() => {
                    longPressTriggeredRef.current = false;
                    if (longPressTimerRef.current !== null) {
                      window.clearTimeout(longPressTimerRef.current);
                    }
                    longPressTimerRef.current = window.setTimeout(() => {
                      longPressTriggeredRef.current = true;
                      selectColor(hex, false, index);
                      setEditingSwatchIndex(index);
                      setColorPickerOpen(true);
                    }, 460);
                  }}
                  onPointerUp={() => {
                    if (longPressTimerRef.current !== null) {
                      window.clearTimeout(longPressTimerRef.current);
                      longPressTimerRef.current = null;
                    }
                  }}
                  onPointerLeave={() => {
                    if (longPressTimerRef.current !== null) {
                      window.clearTimeout(longPressTimerRef.current);
                      longPressTimerRef.current = null;
                    }
                  }}
                  onPointerCancel={() => {
                    if (longPressTimerRef.current !== null) {
                      window.clearTimeout(longPressTimerRef.current);
                      longPressTimerRef.current = null;
                    }
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    selectColor(hex, false, index);
                    setEditingSwatchIndex(index);
                    setColorPickerOpen(true);
                  }}
                  onClick={() => {
                    if (longPressTriggeredRef.current) {
                      longPressTriggeredRef.current = false;
                      return;
                    }
                    selectColor(hex, false, index);
                  }}
                />
              );
            })}

            <button
              type="button"
              className="swatch-add-btn"
              onClick={() => {
                setEditingSwatchIndex(null);
                setColorPickerOpen(true);
              }}
              aria-label="Add or customize quick-select colors"
              title="Add a quick-select color"
            >
              <Plus size={18} />
            </button>
          </div>
        </div>
      </footer>

      {/* Custom Color Picker Popover */}
      {colorPickerOpen && (
        <ColorPickerPopover
          color={color}
          recentColors={recentColors}
          editingSwatchIndex={editingSwatchIndex}
          canRemoveSwatch={activePalette.length > 3}
          sheetTitle={artwork.sheetTitle}
          onChange={(hex) => selectColor(hex, true, editingSwatchIndex)}
          onReplaceSwatch={handleReplaceSwatch}
          onAddSwatch={handleAddSwatch}
          onRemoveSwatch={handleRemoveSwatch}
          onResetPalette={handleResetPalette}
          onClose={() => setColorPickerOpen(false)}
        />
      )}

      {/* Overflow Menu Popover */}
      {menuOpen && (
        <div
          className="popover-panel menu-popover"
          role="menu"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => {
              setMenuOpen(false);
              void refreshSavedList();
              setGalleryTab('saved');
              setGalleryOpen(true);
            }}
          >
            <BookOpen size={17} />
            <span>My Saved Book ({savedArtworks.length})</span>
          </button>

          {/* Phone-only shortcuts for Pencil Guard & Replay */}
          <button
            type="button"
            className="menu-item show-on-phone"
            role="menuitem"
            onClick={() => {
              setMenuOpen(false);
              togglePencilOnly();
            }}
          >
            <PenTool size={17} />
            <span>{pencilOnly ? 'Apple Pencil Guard: ON' : 'Apple Pencil Guard: OFF'}</span>
          </button>
          <button
            type="button"
            className="menu-item show-on-phone"
            role="menuitem"
            disabled={totalSteps === 0}
            onClick={() => {
              setMenuOpen(false);
              if (isReplaying) canvasRef.current?.stopReplay();
              else canvasRef.current?.startReplay();
            }}
          >
            <Play size={17} />
            <span>{isReplaying ? 'Stop Replay' : 'Replay My Steps'}</span>
          </button>

          {mode === 'trace' ? (
            <>
              <button
                type="button"
                className="menu-item"
                role="menuitem"
                onClick={() => handleDownloadPng(true)}
              >
                <Download size={17} />
                <span>Save My Drawing (.png)</span>
              </button>
              <button
                type="button"
                className="menu-item"
                role="menuitem"
                onClick={() => handleDownloadPng(false)}
              >
                <Download size={17} />
                <span>Save With Guide (.png)</span>
              </button>
            </>
          ) : (
            <button
              type="button"
              className="menu-item"
              role="menuitem"
              onClick={() => handleDownloadPng(false)}
            >
              <Download size={17} />
              <span>Save Picture (.png)</span>
            </button>
          )}

          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={handleExportCurrentProtobuf}
          >
            <FileCode2 size={17} />
            <span>Export Stroke Log (.pb)</span>
          </button>
          <button
            type="button"
            className="menu-item"
            role="menuitem"
            onClick={() => {
              setMenuOpen(false);
              setGalleryTab('credits');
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

      {/* Pages / Saved Book / Credits Modal */}
      {galleryOpen && (
        <GalleryModal
          initialTab={galleryTab}
          savedArtworks={savedArtworks}
          activeArtworkId={artwork.id}
          onSelectSheet={handleSelectSheet}
          onSelectSaved={handleSelectSaved}
          onDeleteSaved={handleDeleteSaved}
          onUploadCustomSheet={handleUploadCustomSheet}
          onExportArchive={handleExportArchive}
          onImportArchive={handleImportArchive}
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
