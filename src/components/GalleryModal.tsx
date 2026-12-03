import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bone,
  BookOpen,
  Car,
  Download,
  FilePlus2,
  Fish,
  FolderHeart,
  IceCreamCone,
  Layers,
  LayoutGrid,
  PawPrint,
  Rocket,
  Search,
  Trash2,
  TreePine,
  Trees,
  Upload,
  WandSparkles,
  X,
} from 'lucide-react';
import type { SavedArtwork } from '../gen/coloring/v1/artwork_pb';
import { renderArtworkPreviewCanvas } from '../lib/artworkEngine';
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

type GalleryTab = 'sheets' | 'saved' | 'credits';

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

const CategoryIcon: React.FC<{ id: SheetCategory }> = ({ id }) => {
  switch (id) {
    case 'all':
      return <LayoutGrid size={14} aria-hidden="true" />;
    case 'christmas':
      return <TreePine size={14} aria-hidden="true" />;
    case 'pokemon':
      return <PokeballIcon size={14} />;
    case 'pokemon-cards':
      return <Layers size={14} aria-hidden="true" />;
    case 'animals':
      return <PawPrint size={14} aria-hidden="true" />;
    case 'dinosaurs':
      return <Bone size={14} aria-hidden="true" />;
    case 'ocean':
      return <Fish size={14} aria-hidden="true" />;
    case 'space':
      return <Rocket size={14} aria-hidden="true" />;
    case 'vehicles':
      return <Car size={14} aria-hidden="true" />;
    case 'magic':
      return <WandSparkles size={14} aria-hidden="true" />;
    case 'nature':
      return <Trees size={14} aria-hidden="true" />;
    case 'food':
      return <IceCreamCone size={14} aria-hidden="true" />;
  }
};

interface GalleryModalProps {
  initialTab?: GalleryTab;
  savedArtworks: SavedArtworkListItem[];
  activeArtworkId: string;
  onSelectSheet: (sheet: ColoringSheet) => void;
  onStartBlankPage: () => void;
  onSelectSaved: (artwork: SavedArtwork) => void;
  onDeleteSaved: (id: string) => void;
  onUploadCustomSheet: (title: string, svg: string) => void;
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

/**
 * Reliable lazy SVG thumbnail loader for iPadOS/iOS Safari.
 * Native <img loading="lazy"> often stalls inside fixed overflow-y modals on WebKit;
 * IntersectionObserver with generous rootMargin triggers reliably on every scroll.
 */
const SheetThumbImg: React.FC<{ src: string; alt: string }> = ({ src, alt }) => {
  const holderRef = useRef<HTMLDivElement>(null);
  const [shouldLoad, setShouldLoad] = useState(
    () => typeof IntersectionObserver === 'undefined',
  );
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    setLoaded(false);
    if (shouldLoad) return;
    const el = holderRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setShouldLoad(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setShouldLoad(true);
          observer.disconnect();
        }
      },
      { rootMargin: '500px 0px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [src, shouldLoad]);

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
      {shouldLoad && (
        <img
          src={src}
          alt={alt}
          decoding="async"
          onLoad={() => setLoaded(true)}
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
 * into view and saves the derived thumbnail back to IndexedDB so future opens are instant.
 */
const SavedArtworkThumb: React.FC<{
  artwork: SavedArtwork;
  thumbnailDataUrl?: string;
  onCacheThumbnail: (id: string, thumbnailKey: string, dataUrl: string) => void;
}> = ({ artwork, thumbnailDataUrl, onCacheThumbnail }) => {
  const holderRef = useRef<HTMLDivElement>(null);
  const [generatedUrl, setGeneratedUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === 'undefined');

  const resolvedUrl = thumbnailDataUrl ?? generatedUrl;

  useEffect(() => {
    if (resolvedUrl || visible) return;
    const el = holderRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '300px 0px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [resolvedUrl, visible]);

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
  initialTab = 'sheets',
  savedArtworks,
  activeArtworkId,
  onSelectSheet,
  onStartBlankPage,
  onSelectSaved,
  onDeleteSaved,
  onUploadCustomSheet,
  onExportArchive,
  onImportArchive,
  onCacheThumbnail,
  onClose,
}) => {
  const [tab, setTab] = useState<GalleryTab>(initialTab);
  const [category, setCategory] = useState<SheetCategory>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [uploading, setUploading] = useState(false);
  const sheetFileRef = useRef<HTMLInputElement>(null);
  const archiveFileRef = useRef<HTMLInputElement>(null);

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
        ? COLORING_SHEETS
        : COLORING_SHEETS.filter((s) => s.category === category);
    if (!normalizedQuery) return byCategory;
    return byCategory.filter((s) => {
      const catLabel =
        SHEET_CATEGORIES.find((c) => c.id === s.category)?.label.toLowerCase() ?? s.category;
      return (
        s.title.toLowerCase().includes(normalizedQuery) ||
        s.category.toLowerCase().includes(normalizedQuery) ||
        catLabel.includes(normalizedQuery) ||
        s.author.toLowerCase().includes(normalizedQuery)
      );
    });
  }, [category, normalizedQuery]);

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
                  <span>Pages ({COLORING_SHEETS.length + 1})</span>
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
              <div className="category-pills" role="group" aria-label="Filter by theme">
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
              </div>

              <div className="gallery-filter-actions">
                <div className="gallery-search-wrap">
                  <Search size={15} className="gallery-search-icon" aria-hidden="true" />
                  <input
                    type="search"
                    className="gallery-search-input"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search Eevee, dino, blank..."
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

            <div className="gallery-body">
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
                        <SheetThumbImg src={sheet.svgUrl} alt={sheet.title} />
                        <span className="difficulty-tag">{sheet.difficulty}</span>
                      </div>
                      <div className="sheet-card-info">
                        <span className="sheet-card-name">{sheet.title}</span>
                        <span className="sheet-card-sub">
                          <span>
                            {SHEET_CATEGORIES.find((c) => c.id === sheet.category)?.label ??
                              sheet.category}
                          </span>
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
            <div className="gallery-filter-bar">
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

            <div className="gallery-body">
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
              Bundled coloring sheets come from open-licensed repositories and PokéAPI Dream World
              vectors. Pastelki sheets (MIT) are converted to black-line drawings; Vector Coloring
              Pages sheets are shared under CC-BY-SA-4.0 (with individual drawings in the Public
              Domain); Pokémon sheets from PokéAPI Sprites are converted for personal,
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
                  <div className="credit-links">
                    <a
                      className="credit-link"
                      href={sheet.sourceUrl}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Source SVG
                    </a>
                    <a
                      className="credit-link"
                      href={sheet.licenseUrl}
                      target="_blank"
                      rel="noreferrer"
                    >
                      License
                    </a>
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
