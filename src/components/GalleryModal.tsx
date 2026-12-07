import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Headphones,
  Download,
  FilePlus2,
  FolderHeart,
  FolderPlus,
  IceCreamCone,
  ImagePlus,
  Info,
  LayoutGrid,
  Library,
  Link2,
  Palette,
  PartyPopper,
  Pencil,
  Plus,
  RefreshCw,
  Rocket,
  Search,
  Shapes,
  Trash2,
  Trees,
  Upload,
  Users,
  WandSparkles,
  X,
} from 'lucide-react';
import type { SavedArtwork } from '../gen/coloring/v1/artwork_pb';
import { renderArtworkPreviewCanvas } from '../lib/artworkEngine';
import { getElementAnchor, type PopoverAnchor } from '../lib/nativeBridge';
import {
  buildSheetsFromFiles,
  CUSTOM_TEMPLATES_CATEGORY_ID,
  CUSTOM_TEMPLATES_CATEGORY_LABEL,
  customSheetToColoringSheet,
  fetchRemoteCategoryPack,
  removeSheetFromCustomCategory,
  SAMPLE_GITHUB_PACK_PRESETS,
  slugifyCategoryId,
  updateSheetInCustomCategory,
  type CustomCategory,
} from '../lib/customPacks';
import { convertUploadedFileToSvg, prepareLineArt } from '../lib/lineArt';
import { extractArtworkFromPng, isPngBytes } from '../lib/pngArtwork';
import { ArtworkInfoPopover } from './ArtworkInfoPopover';
import {
  ExportFormatPopover,
  SheetExportPopover,
  useHoldExportMenu,
  type ExportFormat,
  type SheetExportFormat,
} from './ExportFormatPopover';
import { SheetInfoPopover } from './SheetInfoPopover';
import {
  computeThumbnailKey,
  type SavedArtworkListItem,
} from '../lib/storage';
import {
  CATEGORY_ORDERED_SHEETS,
  COLORING_SHEETS,
  getSheetById,
  INCLUDE_POKEMON,
  isBlankSheetId,
  SHEET_CATEGORIES,
  type ColoringSheet,
  type SheetCategory,
} from '../types/sheets';

export type GalleryTab = 'sheets' | 'saved';

export interface GalleryViewState {
  tab: GalleryTab;
  category: SheetCategory;
  searchQuery: string;
  scrollTop: number;
}

const PokeballIcon: React.FC<{ size?: number }> = ({ size = 14 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <circle cx="12" cy="12" r="9.5" />
    <line x1="2.5" y1="12" x2="9" y2="12" />
    <line x1="15" y1="12" x2="21.5" y2="12" />
    <circle cx="12" cy="12" r="3" />
  </svg>
);

const CategoryIcon: React.FC<{ id: SheetCategory; isRemoteCustom?: boolean }> = ({
  id,
  isRemoteCustom,
}) => {
  switch (id) {
    case 'all':
      return <LayoutGrid size={14} aria-hidden="true" />;
    case 'holidays':
      return <PartyPopper size={14} aria-hidden="true" />;
    case 'nature':
      return <Trees size={14} aria-hidden="true" />;
    case 'food':
      return <IceCreamCone size={14} aria-hidden="true" />;
    case 'space':
      return <Rocket size={14} aria-hidden="true" />;
    case 'people':
      return <Users size={14} aria-hidden="true" />;
    case 'everyday':
      return <Headphones size={14} aria-hidden="true" />;
    case 'mythical':
      return <WandSparkles size={14} aria-hidden="true" />;
    case 'pokemon':
      return INCLUDE_POKEMON ? <PokeballIcon size={14} /> : <Shapes size={14} aria-hidden="true" />;
    case 'shapes':
      return <Shapes size={14} aria-hidden="true" />;
    case 'open-archive':
      return <Library size={14} aria-hidden="true" />;
    case 'pastelki':
      return <Palette size={14} aria-hidden="true" />;
    default:
      if (id === CUSTOM_TEMPLATES_CATEGORY_ID) {
        return <FilePlus2 size={14} aria-hidden="true" />;
      }
      return isRemoteCustom ? (
        <Link2 size={14} aria-hidden="true" />
      ) : (
        <FolderPlus size={14} aria-hidden="true" />
      );
  }
};

interface GalleryModalProps {
  viewState: GalleryViewState;
  onChangeViewState: (patch: Partial<GalleryViewState>) => void;
  savedArtworks: SavedArtworkListItem[];
  savedArtworksLoaded: boolean;
  savedCountHint?: number;
  customCategories: CustomCategory[];
  activeArtworkId: string;
  onSelectSheet: (sheet: ColoringSheet) => void;
  onDownloadSheet: (
    sheet: ColoringSheet,
    anchor?: PopoverAnchor,
    format?: SheetExportFormat,
  ) => Promise<void>;
  onStartBlankPage: () => void;
  onSelectSaved: (artwork: SavedArtwork) => void;
  onDownloadSaved: (
    item: SavedArtworkListItem,
    anchor?: PopoverAnchor,
    format?: ExportFormat,
  ) => Promise<void>;
  onRenameSaved: (id: string, nextTitle: string) => Promise<void>;
  onDeleteSaved: (id: string) => void;
  onUploadCustomSheet: (title: string, svg: string) => void;
  onSaveCustomCategory: (category: CustomCategory, toastMessage?: string) => Promise<void>;
  onDeleteCustomCategory: (id: string) => Promise<void>;
  onExportArchive: (anchor?: PopoverAnchor) => void;
  onImportArchive: (file: File) => void;
  onCacheThumbnail: (id: string, thumbnailKey: string, thumbnailDataUrl: string) => void;
  onClose: () => void;
}

/** Tracks thumbnail URLs already decoded during this session so revisits are instant */
const loadedThumbSrcs = new Set<string>();

type VisibilitySubscriber = (visible: boolean) => void;

/**
 * Shared scroll-container IntersectionObserver so hundreds of cards never spawn
 * hundreds of separate observers. Loads thumbnails inside the visible scroll
 * viewport plus ~1.5-2 rows below (`380px` bottom margin).
 */
function useViewportLoader(scrollRoot: HTMLElement | null) {
  const callbacksRef = useRef(new Map<Element, VisibilitySubscriber>());
  const observerRef = useRef<IntersectionObserver | null>(null);

  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;
    const obs = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            const cb = callbacksRef.current.get(entry.target);
            if (cb) {
              cb(true);
              obs.unobserve(entry.target);
              callbacksRef.current.delete(entry.target);
            }
          }
        }
      },
      {
        root: scrollRoot,
        rootMargin: '140px 0px 380px 0px',
        threshold: 0.01,
      },
    );
    observerRef.current = obs;
    for (const el of callbacksRef.current.keys()) {
      obs.observe(el);
    }
    return () => {
      obs.disconnect();
      observerRef.current = null;
    };
  }, [scrollRoot]);

  const observe = useCallback((el: Element, cb: VisibilitySubscriber) => {
    if (typeof IntersectionObserver === 'undefined') {
      cb(true);
      return () => {};
    }
    callbacksRef.current.set(el, cb);
    observerRef.current?.observe(el);
    return () => {
      callbacksRef.current.delete(el);
      observerRef.current?.unobserve(el);
    };
  }, []);

  return observe;
}

/**
 * Smart lazy thumbnail loader bound to the modal's scroll container.
 * Loads only visible thumbnails plus 1-2 rows ahead, keeping large galleries fast.
 */
const SheetThumbImg: React.FC<{
  src: string;
  alt: string;
  observeVisibility: (el: Element, cb: VisibilitySubscriber) => () => void;
}> = ({ src, alt, observeVisibility }) => {
  const holderRef = useRef<HTMLDivElement>(null);
  const alreadyCached = loadedThumbSrcs.has(src) || src.startsWith('data:');
  const [shouldLoad, setShouldLoad] = useState(
    () => alreadyCached || typeof IntersectionObserver === 'undefined',
  );
  const [loaded, setLoaded] = useState(() => alreadyCached);

  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const cached = loadedThumbSrcs.has(src) || src.startsWith('data:');
    setLoaded(cached);
    setFailed(false);
    if (cached) {
      setShouldLoad(true);
      return;
    }
    setShouldLoad(false);
    const el = holderRef.current;
    if (!el) return;
    return observeVisibility(el, () => setShouldLoad(true));
  }, [src, observeVisibility]);

  return (
    <div
      ref={holderRef}
      className={!loaded && !failed ? 'thumb-placeholder' : undefined}
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      {failed ? (
        <span className="thumb-error-label">Offline</span>
      ) : (
        shouldLoad && (
          <img
            src={src}
            alt={alt}
            decoding="async"
            draggable={false}
            onLoad={() => {
              loadedThumbSrcs.add(src);
              setLoaded(true);
            }}
            onError={() => {
              setFailed(true);
            }}
            style={{
              opacity: loaded ? 1 : 0,
              transition: 'opacity 0.16s ease',
            }}
          />
        )
      )}
    </div>
  );
};

/**
 * Displays a persisted thumbnail immediately when cached in IndexedDB.
 * On cache miss (legacy saves or freshly imported logs), lazily replays once when scrolled
 * within 1-2 rows of the visible modal viewport and caches it back to IndexedDB.
 */
const SavedArtworkThumb: React.FC<{
  artwork: SavedArtwork;
  thumbnailDataUrl?: string;
  sheetLookup: Map<string, ColoringSheet>;
  observeVisibility: (el: Element, cb: VisibilitySubscriber) => () => void;
  onCacheThumbnail: (id: string, thumbnailKey: string, dataUrl: string) => void;
}> = ({ artwork, thumbnailDataUrl, sheetLookup, observeVisibility, onCacheThumbnail }) => {
  const holderRef = useRef<HTMLDivElement>(null);
  const [generatedUrl, setGeneratedUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === 'undefined');

  const resolvedUrl = thumbnailDataUrl ?? generatedUrl;

  useEffect(() => {
    if (resolvedUrl || visible) return;
    const el = holderRef.current;
    if (!el) return;
    return observeVisibility(el, () => setVisible(true));
  }, [resolvedUrl, visible, observeVisibility]);

  useEffect(() => {
    if (resolvedUrl || !visible) return;
    let cancelled = false;
    const sheet = getSheetById(artwork.sheetId) ?? sheetLookup.get(artwork.sheetId);
    const isBlank = !artwork.customSheetSvg && isBlankSheetId(artwork.sheetId);
    const cacheKey = artwork.customSheetSvg
      ? `custom:${artwork.id}:${artwork.customSheetSvg.length}`
      : `sheet:${artwork.sheetId}`;

    prepareLineArt(cacheKey, {
      svgUrl: artwork.customSheetSvg ? undefined : sheet?.svgUrl,
      inlineSvg: artwork.customSheetSvg || undefined,
      blank: isBlank,
      cropPreset: sheet?.cropPreset,
    })
      .then((lineArt) => {
        if (cancelled) return;
        const thumbCanvas = renderArtworkPreviewCanvas(
          lineArt,
          artwork.operations,
          artwork.cursor,
          320,
          artwork.traceMode,
        );
        const dataUrl = thumbCanvas.toDataURL('image/jpeg', 0.85);
        thumbCanvas.width = 0;
        thumbCanvas.height = 0;
        setGeneratedUrl(dataUrl);
        onCacheThumbnail(artwork.id, computeThumbnailKey(artwork), dataUrl);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });

    return () => {
      cancelled = true;
    };
  }, [artwork, resolvedUrl, visible, onCacheThumbnail]);

  if (failed) {
    return <span style={{ fontSize: '0.8rem', color: 'var(--ink-subtle)' }}>Preview unavailable</span>;
  }

  return (
    <div
      ref={holderRef}
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      {resolvedUrl && (
        <img src={resolvedUrl} alt={artwork.sheetTitle} decoding="async" draggable={false} />
      )}
    </div>
  );
};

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

export const GalleryModal: React.FC<GalleryModalProps> = ({
  viewState,
  onChangeViewState,
  savedArtworks,
  savedArtworksLoaded,
  savedCountHint,
  customCategories,
  activeArtworkId,
  onSelectSheet,
  onDownloadSheet,
  onStartBlankPage,
  onSelectSaved,
  onDownloadSaved,
  onRenameSaved,
  onDeleteSaved,
  onUploadCustomSheet,
  onSaveCustomCategory,
  onDeleteCustomCategory,
  onExportArchive,
  onImportArchive,
  onCacheThumbnail,
  onClose,
}) => {
  const { tab, category, searchQuery } = viewState;
  const setTab = useCallback(
    (nextTab: GalleryTab) => onChangeViewState({ tab: nextTab }),
    [onChangeViewState],
  );
  const setCategory = useCallback(
    (nextCategory: SheetCategory) => onChangeViewState({ category: nextCategory, scrollTop: 0 }),
    [onChangeViewState],
  );
  const setSearchQuery = useCallback(
    (nextQuery: string) => onChangeViewState({ searchQuery: nextQuery, scrollTop: 0 }),
    [onChangeViewState],
  );

  const [uploading, setUploading] = useState(false);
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
      clearInfoTimers();
      const anchor = anchorFromEventOrEl(clientX, clientY, el);
      infoOpenTimerRef.current = window.setTimeout(() => {
        infoOpenTimerRef.current = null;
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
  const [savedBodyEl, setSavedBodyEl] = useState<HTMLDivElement | null>(null);
  const sheetsSentinelRef = useRef<HTMLDivElement>(null);
  const restoredScrollRef = useRef(false);
  const initialScrollTopRef = useRef(viewState.scrollTop);
  const [visibleSheetCount, setVisibleSheetCount] = useState(() =>
    Math.max(48, Math.ceil(viewState.scrollTop / 180) * 6 + 48),
  );

  const attachSheetsBody = useCallback((el: HTMLDivElement | null) => {
    if (el && !restoredScrollRef.current && initialScrollTopRef.current > 0) {
      el.scrollTop = initialScrollTopRef.current;
      restoredScrollRef.current = true;
    }
    setSheetsBodyEl(el);
  }, []);

  const observeSheetVisibility = useViewportLoader(sheetsBodyEl);
  const observeSavedVisibility = useViewportLoader(savedBodyEl);

  // Fall back to 'all' if a previously remembered custom category was deleted
  useEffect(() => {
    const builtIn =
      category === CUSTOM_TEMPLATES_CATEGORY_ID ||
      SHEET_CATEGORIES.some((c) => c.id === category);
    if (!builtIn && !customCategories.some((c) => c.id === category)) {
      onChangeViewState({ category: 'all', scrollTop: 0 });
    }
  }, [category, customCategories, onChangeViewState]);

  // Reset scroll to top & visible window when switching categories or search query inside the open modal
  const prevFilterKeyRef = useRef(`${category}::${searchQuery}`);
  useEffect(() => {
    const key = `${category}::${searchQuery}`;
    if (prevFilterKeyRef.current !== key) {
      prevFilterKeyRef.current = key;
      setVisibleSheetCount(48);
      if (sheetsBodyEl) sheetsBodyEl.scrollTop = 0;
    }
  }, [category, searchQuery, sheetsBodyEl]);

  // Custom category modal state (defaults to loading images from device files)
  const [creatorOpen, setCreatorOpen] = useState(false);
  const [creatorMode, setCreatorMode] = useState<'local' | 'url'>('local');
  const [packName, setPackName] = useState('');
  const [packUrl, setPackUrl] = useState('');
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [packBusy, setPackBusy] = useState(false);
  const [packError, setPackError] = useState<string | null>(null);
  const [refreshingPack, setRefreshingPack] = useState(false);
  const [editingTemplate, setEditingTemplate] = useState<{
    categoryId: string;
    sheetId: string;
    title: string;
    previewUrl: string;
    nextSvgUrl?: string;
    nextInlineSvg?: string;
    replacingImage: boolean;
    error: string | null;
  } | null>(null);

  const resetCreator = useCallback(() => {
    setCreatorOpen(false);
    setCreatorMode('local');
    setPackName('');
    setPackUrl('');
    setSelectedFiles([]);
    setPackError(null);
  }, []);

  // Close open sub-modals first on Escape before closing the Pages view
  useEffect(() => {
    if (!creatorOpen && !editingTemplate) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        if (editingTemplate) {
          setEditingTemplate(null);
        } else {
          resetCreator();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [creatorOpen, editingTemplate, resetCreator]);

  const sheetFileRef = useRef<HTMLInputElement>(null);
  const archiveFileRef = useRef<HTMLInputElement>(null);
  const localCatFilesRef = useRef<HTMLInputElement>(null);
  const appendCatFilesRef = useRef<HTMLInputElement>(null);
  const editTemplateFileRef = useRef<HTMLInputElement>(null);

  const customSheets = useMemo(
    () =>
      customCategories.flatMap((cat) =>
        cat.sheets.map((s) => customSheetToColoringSheet(cat, s)),
      ),
    [customCategories],
  );

  const allSheets = useMemo(
    () => [...COLORING_SHEETS, ...customSheets],
    [customSheets],
  );

  const categoryOrderedSheets = useMemo(
    () => [...CATEGORY_ORDERED_SHEETS, ...customSheets],
    [customSheets],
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

  const categoryLabelMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of SHEET_CATEGORIES) map.set(c.id, c.label);
    map.set(CUSTOM_TEMPLATES_CATEGORY_ID, CUSTOM_TEMPLATES_CATEGORY_LABEL);
    for (const c of customCategories) map.set(c.id, c.label);
    return map;
  }, [customCategories]);

  const customSheetLookup = useMemo(() => {
    const map = new Map<string, ColoringSheet>();
    for (const cat of customCategories) {
      for (const s of cat.sheets) {
        map.set(s.id, customSheetToColoringSheet(cat, s));
      }
    }
    return map;
  }, [customCategories]);

  const scrollSyncTimerRef = useRef<number | null>(null);
  const latestScrollTopRef = useRef<number>(viewState.scrollTop);
  useEffect(() => {
    return () => {
      if (scrollSyncTimerRef.current !== null) {
        window.clearTimeout(scrollSyncTimerRef.current);
        onChangeViewState({ scrollTop: latestScrollTopRef.current });
      }
    };
  }, [onChangeViewState]);

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const showBlankCard = useMemo(() => {
    if (category !== 'all') return false;
    if (!normalizedQuery) return true;
    return (
      'blank page'.includes(normalizedQuery) ||
      BLANK_SEARCH_KEYWORDS.some((kw) => kw.includes(normalizedQuery) || normalizedQuery.includes(kw))
    );
  }, [category, normalizedQuery]);

  const filteredSheets = useMemo(() => {
    const byCategory =
      category === 'all'
        ? allSheets
        : categoryOrderedSheets.filter((s) => s.category === category);
    if (!normalizedQuery) return byCategory;
    return byCategory.filter((s) => {
      const catLabel = (categoryLabelMap.get(s.category) ?? s.category).toLowerCase();
      return (
        s.title.toLowerCase().includes(normalizedQuery) ||
        s.category.toLowerCase().includes(normalizedQuery) ||
        catLabel.includes(normalizedQuery) ||
        s.author.toLowerCase().includes(normalizedQuery)
      );
    });
  }, [allSheets, categoryOrderedSheets, category, categoryLabelMap, normalizedQuery]);

  const visibleFilteredSheets = useMemo(
    () => filteredSheets.slice(0, visibleSheetCount),
    [filteredSheets, visibleSheetCount],
  );

  // Progressively append more sheet cards as the user scrolls near the bottom
  useEffect(() => {
    if (tab !== 'sheets') return;
    const root = sheetsBodyEl;
    const sentinel = sheetsSentinelRef.current;
    if (!root || !sentinel || visibleSheetCount >= filteredSheets.length) return;
    if (typeof IntersectionObserver === 'undefined') {
      setVisibleSheetCount(filteredSheets.length);
      return;
    }
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisibleSheetCount((prev) => Math.min(filteredSheets.length, prev + 48));
        }
      },
      { root, rootMargin: '0px 0px 700px 0px' },
    );
    obs.observe(sentinel);
    return () => obs.disconnect();
  }, [tab, sheetsBodyEl, visibleSheetCount, filteredSheets.length]);

  const filteredSheetsLengthRef = useRef(filteredSheets.length);
  filteredSheetsLengthRef.current = filteredSheets.length;

  // Focus the active scroll body when opening or switching tabs (never steal focus from text inputs)
  useEffect(() => {
    if (creatorOpen) return;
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
  }, [tab, sheetsBodyEl, savedBodyEl, creatorOpen]);

  // Support PageDown/PageUp/Space/Arrow/Home/End scrolling inside the active gallery body
  useEffect(() => {
    if (creatorOpen) return;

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
        if (tab === 'sheets') {
          setVisibleSheetCount(filteredSheetsLengthRef.current);
        }
        requestAnimationFrame(() => {
          scroller.scrollTo({ top: scroller.scrollHeight, behavior: 'smooth' });
        });
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [tab, sheetsBodyEl, savedBodyEl, creatorOpen]);

  const handleSheetUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploading(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (isPngBytes(bytes)) {
        const embedded = await extractArtworkFromPng(bytes);
        if (embedded) {
          onImportArchive(file);
          return;
        }
      }
      const svg = await convertUploadedFileToSvg(file);
      const cleanName = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() || 'Custom Page';
      onUploadCustomSheet(cleanName, svg);
    } catch {
      alert('Could not read that image file. Try a PNG, JPG, or SVG coloring page.');
    } finally {
      setUploading(false);
    }
  };

  const handlePickLocalFiles = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    e.target.value = '';
    if (!files || files.length === 0) return;
    setSelectedFiles(Array.from(files));
    setPackError(null);
  };

  const handleSubmitNewCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creatorMode === 'local') {
      if (selectedFiles.length === 0) {
        setPackError('Choose at least one image first.');
        return;
      }
      const label = packName.trim() || 'My Category';
      const id = slugifyCategoryId(label);
      setPackBusy(true);
      setPackError(null);
      try {
        const sheets = await buildSheetsFromFiles(id, selectedFiles);
        const now = Date.now();
        const created: CustomCategory = {
          id,
          label,
          createdAtMs: now,
          updatedAtMs: now,
          sheets,
        };
        await onSaveCustomCategory(created);
        setCategory(created.id);
        resetCreator();
      } catch {
        setPackError('Could not read one or more of those image files.');
      } finally {
        setPackBusy(false);
      }
      return;
    }

    if (!packUrl.trim()) {
      setPackError('Paste a link to a folder of images.');
      return;
    }
    setPackBusy(true);
    setPackError(null);
    try {
      const created = await fetchRemoteCategoryPack(packUrl, packName);
      await onSaveCustomCategory(created);
      setCategory(created.id);
      resetCreator();
    } catch (err) {
      setPackError(err instanceof Error ? err.message : 'Could not load images from that link.');
    } finally {
      setPackBusy(false);
    }
  };

  const handleAppendLocalFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    e.target.value = '';
    if (!files || files.length === 0 || !activeCustomCategory) return;
    setPackBusy(true);
    try {
      const added = await buildSheetsFromFiles(activeCustomCategory.id, files);
      const now = Date.now();
      const updated: CustomCategory = {
        ...activeCustomCategory,
        createdAtMs: activeCustomCategory.createdAtMs || now,
        updatedAtMs: now,
        sheets: [...activeCustomCategory.sheets, ...added],
      };
      await onSaveCustomCategory(updated);
    } catch {
      alert('Could not read one or more of those image files.');
    } finally {
      setPackBusy(false);
    }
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
      alert(err instanceof Error ? err.message : 'Could not refresh pack');
    } finally {
      setRefreshingPack(false);
    }
  };

  const handleDeleteCustomSheet = useCallback(
    async (categoryId: string, sheetId: string, sheetTitle: string) => {
      if (!window.confirm(`Remove "${sheetTitle}" from your custom pages?`)) {
        return;
      }
      const { updatedCategory } = removeSheetFromCustomCategory(
        customCategories,
        categoryId,
        sheetId,
      );
      if (updatedCategory) {
        await onSaveCustomCategory(updatedCategory, `Removed "${sheetTitle}"`);
      }
    },
    [customCategories, onSaveCustomCategory],
  );

  const handleStartEditCustomSheet = useCallback((sheet: ColoringSheet) => {
    setEditingTemplate({
      categoryId: sheet.category,
      sheetId: sheet.id,
      title: sheet.title,
      previewUrl: sheet.svgUrl,
      replacingImage: false,
      error: null,
    });
  }, []);

  const handleReplaceTemplateFile = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setEditingTemplate((prev) => (prev ? { ...prev, replacingImage: true, error: null } : null));
    try {
      const isSvg =
        file.type === 'image/svg+xml' || file.name.toLowerCase().endsWith('.svg');
      if (isSvg) {
        const svg = await convertUploadedFileToSvg(file);
        const previewUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
        setEditingTemplate((prev) =>
          prev
            ? {
                ...prev,
                previewUrl,
                nextSvgUrl: '',
                nextInlineSvg: svg,
                replacingImage: false,
                error: null,
              }
            : null,
        );
      } else {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => {
            if (typeof reader.result === 'string') resolve(reader.result);
            else reject(new Error('Could not read image'));
          };
          reader.onerror = () => reject(new Error('Could not read image'));
          reader.readAsDataURL(file);
        });
        setEditingTemplate((prev) =>
          prev
            ? {
                ...prev,
                previewUrl: dataUrl,
                nextSvgUrl: dataUrl,
                nextInlineSvg: undefined,
                replacingImage: false,
                error: null,
              }
            : null,
        );
      }
    } catch {
      setEditingTemplate((prev) =>
        prev
          ? {
              ...prev,
              replacingImage: false,
              error: 'Could not read that image file.',
            }
          : null,
      );
    }
  }, []);

  const handleSubmitEditTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingTemplate || editingTemplate.replacingImage) return;
    const trimmedTitle = editingTemplate.title.trim();
    if (!trimmedTitle) {
      setEditingTemplate((prev) => (prev ? { ...prev, error: 'Please enter a title.' } : null));
      return;
    }
    const patch: {
      title: string;
      svgUrl?: string;
      inlineSvg?: string;
    } = { title: trimmedTitle };
    if (editingTemplate.nextSvgUrl !== undefined) {
      patch.svgUrl = editingTemplate.nextSvgUrl;
      patch.inlineSvg = editingTemplate.nextInlineSvg;
    }
    const { updatedCategory } = updateSheetInCustomCategory(
      customCategories,
      editingTemplate.categoryId,
      editingTemplate.sheetId,
      patch,
    );
    if (updatedCategory) {
      await onSaveCustomCategory(updatedCategory, `Updated "${trimmedTitle}"`);
    }
    setEditingTemplate(null);
  };

  const deletableCustomCategoryIds = useMemo(() => {
    const ids = new Set<string>();
    for (const cat of customCategories) {
      if (!cat.sourceUrl) {
        ids.add(cat.id);
      }
    }
    return ids;
  }, [customCategories]);

  const canSubmitNewCategory =
    !packBusy &&
    (creatorMode === 'local' ? selectedFiles.length > 0 : packUrl.trim().length > 0);

  return (
    <div className="gallery-view" role="region" aria-label="Coloring pages and saved book">
      <header className="gallery-header">
        <div className="gallery-header-inner">
          <div className="gallery-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'sheets'}
              className={`gallery-tab ${tab === 'sheets' ? 'active' : ''}`}
              title={tab === 'sheets' ? 'Back to drawing' : 'Browse coloring pages'}
              onClick={() => (tab === 'sheets' ? onClose() : setTab('sheets'))}
            >
              <BookOpen size={15} />
              <span>Pages</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'saved'}
              className={`gallery-tab ${tab === 'saved' ? 'active' : ''}`}
              title={tab === 'saved' ? 'Back to drawing' : 'Open My Book'}
              onClick={() => (tab === 'saved' ? onClose() : setTab('saved'))}
            >
              <FolderHeart size={15} />
              <span>
                {savedArtworksLoaded
                  ? `My Book (${savedArtworks.length})`
                  : savedArtworks.length > 0
                    ? `My Book (${savedArtworks.length})`
                    : savedCountHint && savedCountHint > 0
                      ? `My Book (${savedCountHint})`
                      : 'My Book'}
              </span>
            </button>
          </div>

          {tab === 'sheets' && (
            <div className="gallery-search-wrap">
              <Search size={15} className="gallery-search-icon" aria-hidden="true" />
              <input
                type="search"
                className="gallery-search-input"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search pages..."
                aria-label="Search coloring pages"
              />
              {searchQuery && (
                <button
                  type="button"
                  className="gallery-search-clear"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear search"
                >
                  <X size={13} />
                </button>
              )}
            </div>
          )}

          <div className="gallery-header-right">
            {tab === 'sheets' && (
              <>
                <input
                  ref={sheetFileRef}
                  type="file"
                  accept=".svg,image/svg+xml,image/png,image/jpeg,image/webp"
                  style={{ display: 'none' }}
                  onChange={handleSheetUpload}
                />
                <button
                  type="button"
                  className="icon-btn gallery-import-btn"
                  disabled={uploading}
                  onClick={() => sheetFileRef.current?.click()}
                  title="Import an image from your device"
                >
                  <ImagePlus size={15} />
                  <span>{uploading ? 'Opening...' : 'Import'}</span>
                </button>
              </>
            )}

            <button
              type="button"
              className="gallery-done-btn"
              onClick={onClose}
              aria-label="Back to drawing"
            >
              Done
            </button>
          </div>
        </div>
      </header>

      {tab === 'sheets' && (
        <>
          <div className="gallery-categories-bar">
            <div className="gallery-inner">
              <div className="category-pills" role="group" aria-label="Filter by category">
                {SHEET_CATEGORIES.slice(0, 1).map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    className={`category-pill ${category === cat.id ? 'active' : ''}`}
                    onClick={() => setCategory(cat.id)}
                  >
                    <CategoryIcon id={cat.id} />
                    <span>All</span>
                  </button>
                ))}

                <button
                  type="button"
                  className={`category-pill category-pill-my-pages ${
                    category === CUSTOM_TEMPLATES_CATEGORY_ID ? 'active' : ''
                  }`}
                  onClick={() => setCategory(CUSTOM_TEMPLATES_CATEGORY_ID)}
                >
                  <CategoryIcon id={CUSTOM_TEMPLATES_CATEGORY_ID} />
                  <span>{CUSTOM_TEMPLATES_CATEGORY_LABEL}</span>
                </button>

                {SHEET_CATEGORIES.slice(1).map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    className={`category-pill ${category === cat.id ? 'active' : ''}`}
                    onClick={() => setCategory(cat.id)}
                  >
                    <CategoryIcon id={cat.id} />
                    <span>{cat.label}</span>
                  </button>
                ))}

                {customCategories
                  .filter((cat) => cat.id !== CUSTOM_TEMPLATES_CATEGORY_ID)
                  .map((cat) => (
                    <button
                      key={cat.id}
                      type="button"
                      className={`category-pill ${category === cat.id ? 'active' : ''}`}
                      onClick={() => setCategory(cat.id)}
                    >
                      <CategoryIcon id={cat.id} isRemoteCustom={Boolean(cat.sourceUrl)} />
                      <span>{cat.label}</span>
                    </button>
                  ))}

                <button
                  type="button"
                  className="category-pill category-pill-add"
                  onClick={() => {
                    setCreatorMode('local');
                    setPackError(null);
                    setCreatorOpen(true);
                  }}
                >
                  <Plus size={14} aria-hidden="true" />
                  <span>New</span>
                </button>
              </div>
            </div>
          </div>

          {activeCustomCategory && (
            <div className="custom-pack-toolbar">
              <div className="gallery-inner custom-pack-toolbar-inner">
                <div className="custom-pack-toolbar-meta">
                  <strong>{activeCustomCategory.label}</strong>
                  <span>
                    {activeCustomCategory.sheets.length} image
                    {activeCustomCategory.sheets.length === 1 ? '' : 's'}
                  </span>
                </div>
                <div className="custom-pack-toolbar-actions">
                  {activeCustomCategory.sourceUrl ? (
                    <button
                      type="button"
                      className="icon-btn"
                      disabled={refreshingPack}
                      onClick={handleRefreshRemoteCategory}
                    >
                      <RefreshCw size={14} />
                      <span>{refreshingPack ? 'Updating...' : 'Refresh'}</span>
                    </button>
                  ) : (
                    <>
                      <input
                        ref={appendCatFilesRef}
                        type="file"
                        multiple
                        accept=".svg,image/svg+xml,image/png,image/jpeg,image/webp"
                        style={{ display: 'none' }}
                        onChange={handleAppendLocalFiles}
                      />
                      <button
                        type="button"
                        className="icon-btn"
                        disabled={packBusy}
                        onClick={() => appendCatFilesRef.current?.click()}
                      >
                        <Plus size={14} />
                        <span>Add Images</span>
                      </button>
                    </>
                  )}
                  {activeCustomCategory.id !== CUSTOM_TEMPLATES_CATEGORY_ID && (
                    <button
                      type="button"
                      className="icon-btn custom-pack-delete-btn"
                      onClick={async () => {
                        if (
                          !window.confirm(
                            `Remove "${activeCustomCategory.label}"? Drawings saved in My Book will still be kept.`,
                          )
                        ) {
                          return;
                        }
                        await onDeleteCustomCategory(activeCustomCategory.id);
                        setCategory('all');
                      }}
                    >
                      <Trash2 size={14} />
                      <span>Remove</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          <div
            ref={attachSheetsBody}
            className="gallery-body"
            tabIndex={-1}
            onScroll={(e) => {
              if (sheetInfoMenu && !sheetInfoMenu.pinned) {
                clearInfoTimers();
                setSheetInfoMenu(null);
              }
              const nextTop = e.currentTarget.scrollTop;
              latestScrollTopRef.current = nextTop;
              if (scrollSyncTimerRef.current !== null) {
                window.clearTimeout(scrollSyncTimerRef.current);
              }
              scrollSyncTimerRef.current = window.setTimeout(() => {
                scrollSyncTimerRef.current = null;
                onChangeViewState({ scrollTop: latestScrollTopRef.current });
              }, 180);
            }}
          >
            <div className="gallery-inner">
              {filteredSheets.length === 0 && !showBlankCard ? (
                <div className="empty-state">
                  <h3>
                    {category === CUSTOM_TEMPLATES_CATEGORY_ID && !searchQuery.trim()
                      ? 'No saved templates yet'
                      : 'No matching pages'}
                  </h3>
                  <p>
                    {category === CUSTOM_TEMPLATES_CATEGORY_ID && !searchQuery.trim()
                      ? 'Use "Save as Template" in the menu to add any drawing here.'
                      : (
                          <>
                            No coloring pages matched &ldquo;{searchQuery.trim()}&rdquo;
                            {category !== 'all' ? ' in this category' : ''}.
                          </>
                        )}
                  </p>
                  <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                    {category !== 'all' && (
                      <button
                        type="button"
                        className="brand-pages-btn"
                        onClick={() => setCategory('all')}
                      >
                        {category === CUSTOM_TEMPLATES_CATEGORY_ID && !searchQuery.trim()
                          ? 'Browse All Pages'
                          : 'Search All Pages'}
                      </button>
                    )}
                    {searchQuery.trim() && (
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => {
                          setSearchQuery('');
                          setCategory('all');
                        }}
                      >
                        Clear Search
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <div className="sheets-grid">
                  {showBlankCard && (
                    <button
                      type="button"
                      className="sheet-card blank-sheet-card"
                      onClick={onStartBlankPage}
                    >
                      <div className="sheet-card-thumb blank-sheet-thumb">
                        <div className="blank-sheet-paper" aria-hidden="true">
                          <span className="blank-sheet-corner" />
                          <FilePlus2 size={28} strokeWidth={1.6} />
                          <span className="blank-sheet-hint">Draw anything</span>
                        </div>
                        <span className="difficulty-tag blank-tag">Free Draw</span>
                      </div>
                      <div className="sheet-card-info">
                        <span className="sheet-card-name">Blank Page</span>
                      </div>
                    </button>
                  )}
                  {visibleFilteredSheets.map((sheet) => {
                    const canEditSheet = deletableCustomCategoryIds.has(sheet.category);
                    const isDownloading = downloadingId === sheet.id;
                    const isSheetInfoOpen = sheetInfoMenu?.sheet.id === sheet.id;
                    return (
                      <div key={sheet.id} className="sheet-card-wrap">
                        <button
                          type="button"
                          className="sheet-card"
                          onClick={() => onSelectSheet(sheet)}
                        >
                          <div className="sheet-card-thumb">
                            <SheetThumbImg
                              src={sheet.svgUrl}
                              alt={sheet.title}
                              observeVisibility={observeSheetVisibility}
                            />
                          </div>
                          <div className="sheet-card-info">
                            <span className="sheet-card-name">{sheet.title}</span>
                          </div>
                        </button>
                        <div className="sheet-card-corner-actions">
                          {canEditSheet && (
                            <>
                              <button
                                type="button"
                                className="sheet-card-action-btn sheet-card-delete-btn"
                                aria-label={`Delete ${sheet.title}`}
                                title={`Delete "${sheet.title}"`}
                                onClick={() => {
                                  if (isSheetInfoOpen) {
                                    clearInfoTimers();
                                    setSheetInfoMenu(null);
                                  }
                                  void handleDeleteCustomSheet(
                                    sheet.category,
                                    sheet.id,
                                    sheet.title,
                                  );
                                }}
                              >
                                <Trash2 size={14} />
                              </button>
                              <button
                                type="button"
                                className="sheet-card-action-btn"
                                aria-label={`Edit ${sheet.title}`}
                                title={`Edit "${sheet.title}"`}
                                onClick={() => handleStartEditCustomSheet(sheet)}
                              >
                                <Pencil size={13} />
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            className="sheet-card-action-btn"
                            disabled={isDownloading}
                            aria-label={`Download ${sheet.title}`}
                            title={`Download "${sheet.title}" (hold or right-click for line art formats)`}
                            {...bindSheetDownloadHold(sheet)}
                          >
                            <Download size={13} />
                          </button>
                          <button
                            type="button"
                            className={`sheet-card-action-btn sheet-card-info-btn ${isSheetInfoOpen ? 'active' : ''}`}
                            aria-label={`Details for ${sheet.title}`}
                            aria-expanded={isSheetInfoOpen}
                            aria-haspopup="dialog"
                            onPointerEnter={(e) => {
                              if (e.pointerType !== 'mouse') return;
                              handleSheetInfoHoverStart(sheet, e.currentTarget, e.clientX, e.clientY);
                            }}
                            onPointerLeave={(e) => {
                              if (e.pointerType !== 'mouse') return;
                              scheduleInfoClose();
                            }}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleToggleSheetInfoPinned(sheet, e);
                            }}
                          >
                            <Info size={14} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
              {visibleSheetCount < filteredSheets.length && (
                <div ref={sheetsSentinelRef} style={{ height: 32 }} aria-hidden="true" />
              )}
            </div>
          </div>
        </>
      )}

      {tab === 'saved' && (
        <>
          <div className="gallery-filter-bar">
            <div className="gallery-inner gallery-saved-bar">
              <span style={{ fontSize: '0.86rem', fontWeight: 600, color: 'var(--ink-muted)' }}>
                Saved on this device. Back up or import your drawings anytime.
              </span>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  ref={archiveFileRef}
                  type="file"
                  accept=".zip,application/zip,.png,image/png,.json,.gz,.json.gz,.pb,.bin,application/json,application/gzip,application/x-gzip,application/octet-stream"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = '';
                    if (f) onImportArchive(f);
                  }}
                />
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => archiveFileRef.current?.click()}
                >
                  <Upload size={16} />
                  <span>Import</span>
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  disabled={savedArtworks.length === 0}
                  onClick={(e) => onExportArchive(getElementAnchor(e.currentTarget))}
                >
                  <Download size={16} />
                  <span>Backup (.zip)</span>
                </button>
              </div>
            </div>
          </div>

          <div
            ref={setSavedBodyEl}
            className="gallery-body"
            tabIndex={-1}
            onScroll={() => {
              if (savedInfoMenu && !savedInfoMenu.pinned) {
                clearInfoTimers();
                setSavedInfoMenu(null);
              }
            }}
          >
            <div className="gallery-inner">
              {!savedArtworksLoaded && savedArtworks.length === 0 ? (
                <div className="sheets-grid" aria-busy="true" aria-label="Loading saved drawings">
                  {Array.from({ length: 24 }).map((_, idx) => (
                    <div key={idx} className="sheet-card sheet-card-saved" aria-hidden="true">
                      <div className="sheet-card-thumb">
                        <div
                          className="thumb-placeholder"
                          style={{ width: '100%', height: '100%' }}
                        />
                      </div>
                      <div className="sheet-card-info">
                        <span className="sheet-card-name" style={{ opacity: 0 }}>
                          Loading
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              ) : savedArtworks.length === 0 ? (
                <div className="empty-state">
                  <h3>Your coloring book is empty</h3>
                  <p>
                    Start coloring any page and your progress saves automatically on this device.
                  </p>
                  <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
                    <button
                      type="button"
                      className="brand-pages-btn"
                      onClick={() => setTab('sheets')}
                    >
                      Browse Coloring Pages
                    </button>
                    <button
                      type="button"
                      className="icon-btn blank-page-btn"
                      style={{ height: 40, padding: '0 16px' }}
                      onClick={onStartBlankPage}
                    >
                      <FilePlus2 size={16} />
                      <span>Start Blank Page</span>
                    </button>
                  </div>
                </div>
              ) : (
                <div className="sheets-grid">
                  {savedArtworks.map((item) => {
                    const { artwork, thumbnailDataUrl } = item;
                    const isCurrent = artwork.id === activeArtworkId;
                    const isDownloading = downloadingId === artwork.id;
                    const isInfoOpen = savedInfoMenu?.item.artwork.id === artwork.id;
                    return (
                      <div key={artwork.id} className="sheet-card-wrap">
                        <button
                          type="button"
                          className={`sheet-card sheet-card-saved ${isCurrent ? 'sheet-card-current' : ''}`}
                          onClick={() => onSelectSaved(artwork)}
                        >
                          <div className="sheet-card-thumb">
                            <SavedArtworkThumb
                              artwork={artwork}
                              thumbnailDataUrl={thumbnailDataUrl}
                              sheetLookup={customSheetLookup}
                              observeVisibility={observeSavedVisibility}
                              onCacheThumbnail={onCacheThumbnail}
                            />
                          </div>
                          <div className="sheet-card-info">
                            <span className="sheet-card-name">{artwork.sheetTitle}</span>
                          </div>
                        </button>
                        <div className="sheet-card-corner-actions">
                          <button
                            type="button"
                            className="sheet-card-action-btn sheet-card-delete-btn"
                            aria-label={`Delete saved ${artwork.sheetTitle}`}
                            title={`Delete "${artwork.sheetTitle}"`}
                            onClick={() => {
                              if (isInfoOpen) {
                                clearInfoTimers();
                                setSavedInfoMenu(null);
                              }
                              onDeleteSaved(artwork.id);
                            }}
                          >
                            <Trash2 size={14} />
                          </button>
                          <button
                            type="button"
                            className="sheet-card-action-btn"
                            disabled={isDownloading}
                            aria-label={`Download ${artwork.sheetTitle}`}
                            title={`Download "${artwork.sheetTitle}" (hold or right-click for formats)`}
                            {...bindSavedDownloadHold(item)}
                          >
                            <Download size={13} />
                          </button>
                          <button
                            type="button"
                            className={`sheet-card-action-btn sheet-card-info-btn ${isInfoOpen ? 'active' : ''}`}
                            aria-label={`Details for ${artwork.sheetTitle}`}
                            aria-expanded={isInfoOpen}
                            aria-haspopup="dialog"
                            onPointerEnter={(e) => {
                              if (e.pointerType !== 'mouse') return;
                              handleInfoHoverStart(item, e.currentTarget, e.clientX, e.clientY);
                            }}
                            onPointerLeave={(e) => {
                              if (e.pointerType !== 'mouse') return;
                              scheduleInfoClose();
                            }}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleToggleInfoPinned(item, e);
                            }}
                          >
                            <Info size={14} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
              </div>
            )}
            </div>
          </div>
        </>
      )}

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

      {savedInfoMenu && (
        <ArtworkInfoPopover
          item={savedInfoMenu.item}
          anchor={savedInfoMenu.anchor}
          pinned={savedInfoMenu.pinned}
          onPin={() => {
            clearInfoTimers();
            setSavedInfoMenu((prev) => (prev ? { ...prev, pinned: true } : null));
          }}
          onRename={onRenameSaved}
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

      {editingTemplate && (
        <div
          className="category-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-template-title"
          onClick={() => setEditingTemplate(null)}
        >
          <form
            className="category-modal"
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleSubmitEditTemplate}
          >
            <div className="category-modal-header">
              <h2 id="edit-template-title" className="category-modal-title">
                Edit Template
              </h2>
              <button
                type="button"
                className="ios-close-circle"
                onClick={() => setEditingTemplate(null)}
                aria-label="Close"
              >
                <X size={14} />
              </button>
            </div>

            <div className="category-modal-body">
              <div className="template-edit-preview">
                <img
                  src={editingTemplate.previewUrl}
                  alt={editingTemplate.title || 'Template preview'}
                  draggable={false}
                />
              </div>

              <label className="category-modal-field">
                <span className="category-modal-label">Title</span>
                <input
                  type="text"
                  className="custom-pack-input"
                  value={editingTemplate.title}
                  onChange={(e) =>
                    setEditingTemplate((prev) =>
                      prev ? { ...prev, title: e.target.value, error: null } : null,
                    )
                  }
                  placeholder="Template title"
                  autoFocus
                />
              </label>

              <div className="category-modal-picker">
                <input
                  ref={editTemplateFileRef}
                  type="file"
                  accept=".svg,image/svg+xml,image/png,image/jpeg,image/webp"
                  style={{ display: 'none' }}
                  onChange={handleReplaceTemplateFile}
                />
                <button
                  type="button"
                  className="category-modal-file-btn"
                  disabled={editingTemplate.replacingImage}
                  onClick={() => editTemplateFileRef.current?.click()}
                >
                  <ImagePlus size={16} />
                  <span>
                    {editingTemplate.replacingImage ? 'Loading image...' : 'Replace Image'}
                  </span>
                </button>
              </div>

              {editingTemplate.error && (
                <p className="custom-pack-error" role="alert">
                  {editingTemplate.error}
                </p>
              )}
            </div>

            <div className="category-modal-footer">
              <button
                type="button"
                className="icon-btn"
                onClick={() => setEditingTemplate(null)}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="custom-pack-submit"
                disabled={editingTemplate.replacingImage || !editingTemplate.title.trim()}
              >
                Save
              </button>
            </div>
          </form>
        </div>
      )}

      {creatorOpen && (
        <div
          className="category-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="new-category-title"
          onClick={resetCreator}
        >
          <form
            className="category-modal"
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleSubmitNewCategory}
          >
            <div className="category-modal-header">
              <h2 id="new-category-title" className="category-modal-title">
                New Category
              </h2>
              <button
                type="button"
                className="ios-close-circle"
                onClick={resetCreator}
                aria-label="Close"
              >
                <X size={14} />
              </button>
            </div>

            <div className="category-modal-body">
              <label className="category-modal-field">
                <span className="category-modal-label">Name</span>
                <input
                  type="text"
                  className="custom-pack-input"
                  value={packName}
                  onChange={(e) => setPackName(e.target.value)}
                  placeholder="e.g. Dinosaurs, Family Photos"
                  autoFocus
                />
              </label>

              <div className="category-modal-field">
                <span className="category-modal-label">Images</span>
                <div className="custom-pack-mode-tabs category-modal-tabs" role="tablist">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={creatorMode === 'local'}
                    className={`custom-pack-mode-btn ${creatorMode === 'local' ? 'active' : ''}`}
                    onClick={() => {
                      setCreatorMode('local');
                      setPackError(null);
                    }}
                  >
                    <FolderPlus size={14} />
                    <span>From Files</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={creatorMode === 'url'}
                    className={`custom-pack-mode-btn ${creatorMode === 'url' ? 'active' : ''}`}
                    onClick={() => {
                      setCreatorMode('url');
                      setPackError(null);
                    }}
                  >
                    <Link2 size={14} />
                    <span>From Link</span>
                  </button>
                </div>
              </div>

              {creatorMode === 'local' ? (
                <div className="category-modal-picker">
                  <input
                    ref={localCatFilesRef}
                    type="file"
                    multiple
                    accept=".svg,image/svg+xml,image/png,image/jpeg,image/webp"
                    style={{ display: 'none' }}
                    onChange={handlePickLocalFiles}
                  />
                  <button
                    type="button"
                    className="category-modal-file-btn"
                    onClick={() => localCatFilesRef.current?.click()}
                  >
                    <Upload size={16} />
                    <span>
                      {selectedFiles.length > 0
                        ? `${selectedFiles.length} image${selectedFiles.length === 1 ? '' : 's'} chosen · Change`
                        : 'Choose Images'}
                    </span>
                  </button>
                  <span className="custom-pack-hint">
                    Pick one or more images from your device.
                  </span>
                </div>
              ) : (
                <div className="category-modal-link-box">
                  <input
                    type="url"
                    className="custom-pack-input"
                    value={packUrl}
                    onChange={(e) => setPackUrl(e.target.value)}
                    placeholder="Paste a link to a folder of images"
                    aria-label="Link to images"
                  />
                  <div className="custom-pack-presets">
                    <span className="custom-pack-hint">Examples:</span>
                    {SAMPLE_GITHUB_PACK_PRESETS.map((preset) => (
                      <button
                        key={preset.url}
                        type="button"
                        className="custom-pack-preset-chip"
                        onClick={() => {
                          if (!packName.trim()) setPackName(preset.categoryName);
                          setPackUrl(preset.url);
                          setPackError(null);
                        }}
                      >
                        <span>{preset.label}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {packError && (
                <p className="custom-pack-error" role="alert">
                  {packError}
                </p>
              )}
            </div>

            <div className="category-modal-footer">
              <button
                type="button"
                className="icon-btn"
                onClick={resetCreator}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="custom-pack-submit"
                disabled={!canSubmitNewCategory}
              >
                {packBusy ? 'Adding...' : 'Add Category'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
