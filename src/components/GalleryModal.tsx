import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Car,
  Download,
  FilePlus2,
  FolderHeart,
  FolderPlus,
  IceCreamCone,
  LayoutGrid,
  Link2,
  PartyPopper,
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
import {
  buildSheetsFromFiles,
  customSheetToColoringSheet,
  fetchRemoteCategoryPack,
  SAMPLE_GITHUB_PACK_PRESETS,
  slugifyCategoryId,
  type CustomCategory,
} from '../lib/customPacks';
import { convertUploadedFileToSvg, prepareLineArt } from '../lib/lineArt';
import {
  computeThumbnailKey,
  countArtworkOps,
  type SavedArtworkListItem,
} from '../lib/storage';
import {
  COLORING_SHEETS,
  getSheetById,
  isBlankSheetId,
  SHEET_CATEGORIES,
  type ColoringSheet,
  type SheetCategory,
} from '../types/sheets';

export type GalleryTab = 'sheets' | 'saved' | 'credits';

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
    case 'mythical':
      return <WandSparkles size={14} aria-hidden="true" />;
    case 'vehicles':
      return <Car size={14} aria-hidden="true" />;
    case 'pokemon':
      return <PokeballIcon size={14} />;
    case 'shapes':
      return <Shapes size={14} aria-hidden="true" />;
    default:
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
  customCategories: CustomCategory[];
  activeArtworkId: string;
  onSelectSheet: (sheet: ColoringSheet) => void;
  onStartBlankPage: () => void;
  onSelectSaved: (artwork: SavedArtwork) => void;
  onDeleteSaved: (id: string) => void;
  onUploadCustomSheet: (title: string, svg: string) => void;
  onSaveCustomCategory: (category: CustomCategory) => Promise<void>;
  onDeleteCustomCategory: (id: string) => Promise<void>;
  onExportArchive: () => void;
  onImportArchive: (file: File) => void;
  onCacheThumbnail: (id: string, thumbnailKey: string, thumbnailDataUrl: string) => void;
  onClose: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatRelativeDate(ms: bigint): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - Number(ms)) / 1000));
  if (diffSec < 60) return 'Just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return new Date(Number(ms)).toLocaleDateString();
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

  useEffect(() => {
    const cached = loadedThumbSrcs.has(src) || src.startsWith('data:');
    setLoaded(cached);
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
      className={!loaded ? 'thumb-placeholder' : undefined}
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      {shouldLoad && (
        <img
          src={src}
          alt={alt}
          decoding="async"
          onLoad={() => {
            loadedThumbSrcs.add(src);
            setLoaded(true);
          }}
          style={{
            opacity: loaded ? 1 : 0,
            transition: 'opacity 0.16s ease',
          }}
        />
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
  observeVisibility: (el: Element, cb: VisibilitySubscriber) => () => void;
  onCacheThumbnail: (id: string, thumbnailKey: string, dataUrl: string) => void;
}> = ({ artwork, thumbnailDataUrl, observeVisibility, onCacheThumbnail }) => {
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
    const sheet = getSheetById(artwork.sheetId);
    const isBlank = !artwork.customSheetSvg && isBlankSheetId(artwork.sheetId);
    const cacheKey = artwork.customSheetSvg
      ? `custom:${artwork.id}:${artwork.customSheetSvg.length}`
      : `sheet:${artwork.sheetId}`;

    prepareLineArt(cacheKey, {
      svgUrl: artwork.customSheetSvg ? undefined : sheet?.svgUrl,
      inlineSvg: artwork.customSheetSvg || undefined,
      blank: isBlank,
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
      {resolvedUrl && <img src={resolvedUrl} alt={artwork.sheetTitle} decoding="async" />}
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
  customCategories,
  activeArtworkId,
  onSelectSheet,
  onStartBlankPage,
  onSelectSaved,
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
  const [sheetsBodyEl, setSheetsBodyEl] = useState<HTMLDivElement | null>(null);
  const [savedBodyEl, setSavedBodyEl] = useState<HTMLDivElement | null>(null);
  const restoredScrollRef = useRef(false);
  const initialScrollTopRef = useRef(viewState.scrollTop);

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
    const builtIn = SHEET_CATEGORIES.some((c) => c.id === category);
    if (!builtIn && !customCategories.some((c) => c.id === category)) {
      onChangeViewState({ category: 'all', scrollTop: 0 });
    }
  }, [category, customCategories, onChangeViewState]);

  // Reset scroll to top when switching categories or search query inside the open modal
  const prevFilterKeyRef = useRef(`${category}::${searchQuery}`);
  useEffect(() => {
    const key = `${category}::${searchQuery}`;
    if (prevFilterKeyRef.current !== key) {
      prevFilterKeyRef.current = key;
      if (sheetsBodyEl) sheetsBodyEl.scrollTop = 0;
    }
  }, [category, searchQuery, sheetsBodyEl]);

  // Custom category creator state
  const [creatorOpen, setCreatorOpen] = useState(false);
  const [creatorMode, setCreatorMode] = useState<'url' | 'local'>('url');
  const [packName, setPackName] = useState('');
  const [packUrl, setPackUrl] = useState('');
  const [packBusy, setPackBusy] = useState(false);
  const [packError, setPackError] = useState<string | null>(null);
  const [refreshingPack, setRefreshingPack] = useState(false);

  const sheetFileRef = useRef<HTMLInputElement>(null);
  const archiveFileRef = useRef<HTMLInputElement>(null);
  const localCatFilesRef = useRef<HTMLInputElement>(null);
  const appendCatFilesRef = useRef<HTMLInputElement>(null);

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

  const activeCustomCategory = useMemo(
    () => customCategories.find((c) => c.id === category) ?? null,
    [customCategories, category],
  );

  const categoryLabelMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of SHEET_CATEGORIES) map.set(c.id, c.label);
    for (const c of customCategories) map.set(c.id, c.label);
    return map;
  }, [customCategories]);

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
        : allSheets.filter((s) => s.category === category);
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
  }, [allSheets, category, categoryLabelMap, normalizedQuery]);

  const handleSheetUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploading(true);
    try {
      const svg = await convertUploadedFileToSvg(file);
      const cleanName = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() || 'Custom Page';
      onUploadCustomSheet(cleanName, svg);
    } catch {
      alert('Could not read that image file. Try a black-and-white SVG, PNG, or JPG coloring page.');
    } finally {
      setUploading(false);
    }
  };

  const handleCreateFromUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!packUrl.trim()) {
      setPackError('Paste a GitHub repo/folder URL or pack.json manifest URL');
      return;
    }
    setPackBusy(true);
    setPackError(null);
    try {
      const created = await fetchRemoteCategoryPack(packUrl, packName);
      await onSaveCustomCategory(created);
      setCategory(created.id);
      setCreatorOpen(false);
      setPackName('');
      setPackUrl('');
    } catch (err) {
      setPackError(err instanceof Error ? err.message : 'Could not load that URL');
    } finally {
      setPackBusy(false);
    }
  };

  const handleCreateFromLocalFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    e.target.value = '';
    if (!files || files.length === 0) return;
    const label = packName.trim() || 'My Category';
    const id = slugifyCategoryId(label);
    setPackBusy(true);
    setPackError(null);
    try {
      const sheets = await buildSheetsFromFiles(id, files);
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
      setCreatorOpen(false);
      setPackName('');
    } catch {
      setPackError('Could not read one or more of those image files.');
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
      const updated: CustomCategory = {
        ...activeCustomCategory,
        updatedAtMs: Date.now(),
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

  return (
    <div
      className="overlay-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Coloring pages and saved book"
      onClick={onClose}
    >
      <div className="gallery-sheet" onClick={(e) => e.stopPropagation()}>
        <header className="gallery-header">
          <div className="gallery-title-group">
            <h1 className="gallery-title">
              {tab === 'credits' ? 'Sheet Credits & Licenses' : 'Coloring'}
            </h1>
            {tab !== 'credits' && (
              <div className="gallery-tabs" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === 'sheets'}
                  className={`gallery-tab ${tab === 'sheets' ? 'active' : ''}`}
                  onClick={() => setTab('sheets')}
                >
                  <BookOpen size={16} />
                  <span>Pages ({allSheets.length + 1})</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === 'saved'}
                  className={`gallery-tab ${tab === 'saved' ? 'active' : ''}`}
                  onClick={() => setTab('saved')}
                >
                  <FolderHeart size={16} />
                  <span>My Book ({savedArtworks.length})</span>
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label="Close gallery"
          >
            <X size={20} />
          </button>
        </header>

        {tab === 'sheets' && (
          <>
            <div className="gallery-filter-bar">
              <div className="category-pills" role="group" aria-label="Filter by category">
                {SHEET_CATEGORIES.map((cat) => (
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

                {customCategories.map((cat) => (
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
                  className={`category-pill category-pill-add ${creatorOpen ? 'active' : ''}`}
                  onClick={() => {
                    setCreatorOpen((prev) => !prev);
                    setPackError(null);
                  }}
                >
                  <Plus size={14} aria-hidden="true" />
                  <span>New Category</span>
                </button>
              </div>

              <div className="gallery-filter-actions">
                <div className="gallery-search-wrap">
                  <Search size={15} className="gallery-search-icon" aria-hidden="true" />
                  <input
                    type="search"
                    className="gallery-search-input"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search dragon, ramen, space..."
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

                <button
                  type="button"
                  className="icon-btn blank-page-btn"
                  onClick={onStartBlankPage}
                >
                  <FilePlus2 size={16} />
                  <span>Blank Page</span>
                </button>

                <input
                  ref={sheetFileRef}
                  type="file"
                  accept=".svg,image/svg+xml,image/png,image/jpeg,image/webp"
                  style={{ display: 'none' }}
                  onChange={handleSheetUpload}
                />
                <button
                  type="button"
                  className="icon-btn"
                  disabled={uploading}
                  onClick={() => sheetFileRef.current?.click()}
                >
                  <Upload size={16} />
                  <span>{uploading ? 'Converting...' : 'Import Page'}</span>
                </button>
              </div>
            </div>

            {creatorOpen && (
              <div className="custom-pack-panel" role="region" aria-label="Create custom category">
                <div className="custom-pack-header">
                  <div className="custom-pack-mode-tabs" role="tablist">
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
                      <span>From GitHub / URL</span>
                    </button>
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
                      <span>From Device Files</span>
                    </button>
                  </div>
                  <button
                    type="button"
                    className="ios-close-circle"
                    onClick={() => setCreatorOpen(false)}
                    aria-label="Close new category form"
                  >
                    <X size={14} />
                  </button>
                </div>

                {creatorMode === 'url' ? (
                  <form className="custom-pack-form" onSubmit={handleCreateFromUrl}>
                    <div className="custom-pack-fields">
                      <input
                        type="text"
                        className="custom-pack-input custom-pack-name"
                        value={packName}
                        onChange={(e) => setPackName(e.target.value)}
                        placeholder="Category name (optional)"
                        aria-label="Category name"
                      />
                      <input
                        type="url"
                        className="custom-pack-input custom-pack-url"
                        value={packUrl}
                        onChange={(e) => setPackUrl(e.target.value)}
                        placeholder="GitHub folder (SVG/PNG/JPG) or pack.json URL"
                        aria-label="GitHub repository or manifest URL"
                        required
                      />
                      <button
                        type="submit"
                        className="custom-pack-submit"
                        disabled={packBusy}
                      >
                        {packBusy ? 'Loading...' : 'Add Category'}
                      </button>
                    </div>

                    <div className="custom-pack-presets">
                      <span className="custom-pack-hint">Quick fill:</span>
                      {SAMPLE_GITHUB_PACK_PRESETS.map((preset) => (
                        <button
                          key={preset.url}
                          type="button"
                          className="custom-pack-preset-chip"
                          onClick={() => {
                            setPackName(preset.categoryName);
                            setPackUrl(preset.url);
                            setPackError(null);
                          }}
                        >
                          <Link2 size={12} />
                          <span>{preset.label}</span>
                        </button>
                      ))}
                    </div>
                  </form>
                ) : (
                  <div className="custom-pack-form">
                    <div className="custom-pack-fields">
                      <input
                        type="text"
                        className="custom-pack-input custom-pack-name"
                        value={packName}
                        onChange={(e) => setPackName(e.target.value)}
                        placeholder="Category name (e.g. Family Drawings)"
                        aria-label="Category name"
                      />
                      <input
                        ref={localCatFilesRef}
                        type="file"
                        multiple
                        accept=".svg,image/svg+xml,image/png,image/jpeg,image/webp"
                        style={{ display: 'none' }}
                        onChange={handleCreateFromLocalFiles}
                      />
                      <button
                        type="button"
                        className="custom-pack-submit"
                        disabled={packBusy}
                        onClick={() => localCatFilesRef.current?.click()}
                      >
                        <Upload size={14} />
                        <span>{packBusy ? 'Adding...' : 'Choose SVG / Image Files'}</span>
                      </button>
                    </div>
                  </div>
                )}

                {packError && (
                  <p className="custom-pack-error" role="alert">
                    {packError}
                  </p>
                )}
              </div>
            )}

            {activeCustomCategory && (
              <div className="custom-pack-toolbar">
                <div className="custom-pack-toolbar-meta">
                  <strong>{activeCustomCategory.label}</strong>
                  <span>
                    {activeCustomCategory.sheets.length} page
                    {activeCustomCategory.sheets.length === 1 ? '' : 's'}
                    {activeCustomCategory.sourceUrl ? ` · ${activeCustomCategory.sourceUrl}` : ' · Saved on this device'}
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
                      <span>{refreshingPack ? 'Refreshing...' : 'Refresh'}</span>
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
                        <span>Add Pages</span>
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className="icon-btn custom-pack-delete-btn"
                    onClick={async () => {
                      if (
                        !window.confirm(
                          `Remove category "${activeCustomCategory.label}"? Any saved drawings in My Book will still be kept.`,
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
                </div>
              </div>
            )}

            <div
              ref={attachSheetsBody}
              className="gallery-body"
              onScroll={(e) => {
                onChangeViewState({ scrollTop: e.currentTarget.scrollTop });
              }}
            >
              {filteredSheets.length === 0 && !showBlankCard ? (
                <div className="empty-state">
                  <h3>No matching pages</h3>
                  <p>
                    No coloring pages matched &ldquo;{searchQuery.trim()}&rdquo;
                    {category !== 'all' ? ' in this category' : ''}.
                  </p>
                  <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                    {category !== 'all' && (
                      <button
                        type="button"
                        className="brand-pages-btn"
                        onClick={() => setCategory('all')}
                      >
                        Search All Pages
                      </button>
                    )}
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
                        <span className="sheet-card-sub">
                          <span>Free Draw</span>
                          <span>Open Canvas</span>
                        </span>
                      </div>
                    </button>
                  )}
                  {filteredSheets.map((sheet) => (
                    <button
                      key={sheet.id}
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
                        <span className="difficulty-tag">{sheet.difficulty}</span>
                      </div>
                      <div className="sheet-card-info">
                        <span className="sheet-card-name">{sheet.title}</span>
                        <span className="sheet-card-sub">
                          <span>{categoryLabelMap.get(sheet.category) ?? sheet.category}</span>
                          <span>{sheet.license.split(' ')[0]}</span>
                        </span>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </>
        )}

        {tab === 'saved' && (
          <>
            <div className="gallery-filter-bar gallery-saved-bar">
              <span style={{ fontSize: '0.86rem', fontWeight: 700, color: 'var(--ink-muted)' }}>
                Saved on this device. Back up or import your drawings anytime.
              </span>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  ref={archiveFileRef}
                  type="file"
                  accept=".json,.gz,.json.gz,.pb,.bin,application/json,application/gzip,application/x-gzip,application/octet-stream"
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
                  onClick={onExportArchive}
                >
                  <Download size={16} />
                  <span>Backup (.json.gz)</span>
                </button>
              </div>
            </div>

            <div ref={setSavedBodyEl} className="gallery-body">
              {savedArtworks.length === 0 ? (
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
                  {savedArtworks.map(({ artwork, byteSize, thumbnailDataUrl }) => {
                    const { strokes, fills } = countArtworkOps(artwork);
                    const isCurrent = artwork.id === activeArtworkId;
                    const isBlank = !artwork.customSheetSvg && isBlankSheetId(artwork.sheetId);
                    return (
                      <div
                        key={artwork.id}
                        className="sheet-card"
                        style={isCurrent ? { borderColor: 'var(--accent)' } : undefined}
                      >
                        <div
                          className="sheet-card-thumb"
                          style={{ cursor: 'pointer' }}
                          onClick={() => onSelectSaved(artwork)}
                        >
                          <SavedArtworkThumb
                            artwork={artwork}
                            thumbnailDataUrl={thumbnailDataUrl}
                            observeVisibility={observeSavedVisibility}
                            onCacheThumbnail={onCacheThumbnail}
                          />
                          <span className="difficulty-tag">
                            {isBlank
                              ? `Free Draw · ${formatBytes(byteSize)}`
                              : artwork.traceMode
                                ? `Trace · ${formatBytes(byteSize)}`
                                : formatBytes(byteSize)}
                          </span>
                        </div>
                        <div className="sheet-card-info">
                          <span className="sheet-card-name">{artwork.sheetTitle}</span>
                          <span className="sheet-card-sub">
                            <span>
                              {fills} fill{fills === 1 ? '' : 's'} · {strokes} stroke
                              {strokes === 1 ? '' : 's'}
                            </span>
                            <span>{formatRelativeDate(artwork.updatedAtMs)}</span>
                          </span>
                        </div>
                        <div className="saved-card-actions">
                          <button
                            type="button"
                            className="saved-open-btn"
                            onClick={() => onSelectSaved(artwork)}
                          >
                            {isCurrent
                              ? isBlank
                                ? 'Keep Drawing'
                                : artwork.traceMode
                                  ? 'Keep Tracing'
                                  : 'Keep Coloring'
                              : 'Open'}
                          </button>
                          <button
                            type="button"
                            className="saved-delete-btn"
                            aria-label={`Delete saved ${artwork.sheetTitle}`}
                            onClick={() => onDeleteSaved(artwork.id)}
                          >
                            <Trash2 size={15} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </>
        )}

        {tab === 'credits' && (
          <div className="gallery-body">
            <p className="credits-intro">
              Original sheets are released under CC0-1.0. Open-licensed bundled sheets include
              Pastelki Assets (MIT) converted to black-line drawings and Vector Coloring Pages
              (CC-BY-SA-4.0 / Public Domain). Pokémon sheets are included for personal,
              non-commercial coloring.
            </p>
            <div className="credits-list">
              {COLORING_SHEETS.map((sheet) => (
                <div key={sheet.id} className="credit-row">
                  <div className="credit-main">
                    <span className="credit-title">{sheet.title}</span>
                    <span className="credit-meta">
                      {sheet.author} · {sheet.sourceName} · {sheet.license}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
