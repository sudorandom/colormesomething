import React, { startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  ChevronDown,
  CloudDownload,
  Headphones,
  Download,
  FilePlus2,
  FolderHeart,
  FolderOpen,
  FolderPlus,
  IceCreamCone,
  Info,
  LayoutGrid,
  Library,
  Link2,
  Loader2,
  Palette,
  PartyPopper,
  Plus,
  RefreshCw,
  Rocket,
  RotateCcw,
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
import { renderArtworkPreviewCanvasAsync } from '../lib/artworkEngine';
import {
  getElementAnchor,
  type NativeStorageLocation,
  type PopoverAnchor,
} from '../lib/nativeBridge';
import { TEMPLATE_IMPORT_ACCEPT } from '../lib/importFormats';
import {
  buildSheetsFromFiles,
  buildTemplateSheetsFromFiles,
  CUSTOM_TEMPLATES_CATEGORY_ID,
  CUSTOM_TEMPLATES_CATEGORY_LABEL,
  customSheetToColoringSheet,
  fetchRemoteCategoryPack,
  formatTemplateImportProgressLabel,
  humanizeFilename,
  isImportAbortError,
  mergeStreamedBatchIntoCustomCategory,
  removeSheetFromCustomCategory,
  resolveEditableTemplateTargetCategory,
  SAMPLE_GITHUB_PACK_PRESETS,
  slugifyCategoryId,
  updateSheetInCustomCategory,
  type CustomCategory,
  type CustomCategorySheet,
  type TemplateImportProgress,
} from '../lib/customPacks';
import { convertUploadedFileToLineArt, prepareLineArt } from '../lib/lineArt';
import { reportAppError } from '../lib/errorReporter';
import {
  decodeAndCacheSheetThumb,
  getCachedSheetThumbSrc,
  MAX_CONCURRENT_PRECOMPUTED_DECODES,
  readPersistentThumbBlob,
  resolvePrecomputedSheetThumbUrl,
  ThumbLoadScheduler,
  writePersistentThumbBlob,
} from '../lib/sheetThumbCache';
import {
  readRecentCategoryUsage,
  recordCategoryUsage,
  sortCategoriesByRecency,
  type CategoryRecencyMap,
} from '../lib/categoryOrder';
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
  countArtworkOps,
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
export type SavedBookLayout = 'grid' | 'collage';

export interface GalleryViewState {
  tab: GalleryTab;
  category: SheetCategory;
  searchQuery: string;
  scrollTop: number;
  savedLayout?: SavedBookLayout;
}

export type CollageFastenerKind = 'magnet' | 'double-magnet' | 'tape';

export interface CollagePagePose {
  rotateDeg: number;
  offsetX: number;
  offsetY: number;
  zIndex: number;
  widthPx: number;
  fastener: CollageFastenerKind;
  fastenerColor: string;
  secondaryFastenerColor: string;
  fastenerOffsetPct: number;
  tapeAngleDeg: number;
}

export const COLLAGE_MIN_WIDTH_PX = 146;
export const COLLAGE_MAX_WIDTH_PX = 276;

export interface PlacedCollagePage {
  x: number;
  y: number;
  width: number;
  estimatedHeight: number;
  pose: CollagePagePose;
}

export interface FridgeCollageLayout {
  items: PlacedCollagePage[];
  totalHeight: number;
}

/**
 * Places coloring pages across a 2D refrigerator door using a continuous left-hugging
 * skyline packer so pages pack tightly without splitting into left/right islands or
 * leaving vertical columns of empty space, while avoiding uniform horizontal rows.
 */
export function computeFridgeCollageLayout(
  entries: ReadonlyArray<{ id: string; pose: CollagePagePose; aspectRatio?: number }>,
  containerWidth: number,
): FridgeCollageLayout {
  const safeW = Math.max(280, Math.round(Number.isFinite(containerWidth) ? containerWidth : 960));
  if (entries.length === 0) return { items: [], totalHeight: 0 };

  const isCompact = safeW < 640;
  const scale = isCompact ? Math.max(0.56, Math.min(0.84, safeW / 660)) : 1;
  const edgePad = isCompact ? 8 : 12;
  const usableW = Math.max(160, safeW - edgePad * 2);

  // Fine skyline buckets initialized with a gentle wave so top-edge pages sit organically askew
  const BUCKETS = 96;
  const skyline = new Float32Array(BUCKETS);
  for (let b = 0; b < BUCKETS; b++) {
    const t = b / (BUCKETS - 1);
    skyline[b] = 16 + Math.sin(t * Math.PI * 3.1 + 0.6) * 8 + Math.cos(t * Math.PI * 5.7) * 4;
  }

  const xToBucket = (px: number) =>
    Math.max(0, Math.min(BUCKETS - 1, Math.round(((px - edgePad) / usableW) * (BUCKETS - 1))));

  const placed: PlacedCollagePage[] = [];
  const gapX = isCompact ? 5 : 8;
  const gapY = isCompact ? 6 : 8;
  const maxTuck = isCompact ? 4 : 6;

  for (let i = 0; i < entries.length; i++) {
    const { id, pose, aspectRatio } = entries[i];
    const ratio =
      aspectRatio && Number.isFinite(aspectRatio)
        ? Math.max(0.66, Math.min(1.52, aspectRatio))
        : 0.96;

    const width = Math.round(Math.min(usableW * 0.78, Math.max(96, pose.widthPx * scale)));
    const estimatedHeight = Math.round(width / ratio);

    let h = (2166136261 ^ Math.imul(i + 1, 2654435761)) >>> 0;
    for (let k = 0; k < id.length; k++) {
      h ^= id.charCodeAt(k);
      h = Math.imul(h, 16777619) >>> 0;
    }

    const maxLeft = Math.max(edgePad, safeW - edgePad - width);
    const spanX = maxLeft - edgePad;

    // Continuous left-hugging candidates (never jumping across open space to the far right wall,
    // which would split the fridge into left/right islands with an empty vertical channel).
    const candidates: number[] = [edgePad];
    if (spanX > 6) {
      const recentStart = Math.max(0, placed.length - 16);
      for (let pIdx = recentStart; pIdx < placed.length; pIdx++) {
        const p = placed[pIdx];
        const hugRight = p.x + p.width + gapX;
        if (hugRight >= edgePad && hugRight <= maxLeft) {
          candidates.push(hugRight);
        }
        // Slightly jittered alignment under an existing item breaks rigid vertical columns
        const jitter = (((h ^ Math.imul(pIdx + 3, 1597334677)) >>> 0) % 21) - 10;
        const underX = Math.max(edgePad, Math.min(maxLeft, p.x + jitter));
        candidates.push(underX);
      }
      // Fine sweep catches low interior valleys opened after a small page
      const sweepCount = 16;
      for (let c = 1; c < sweepCount; c++) {
        const cx = edgePad + (c / sweepCount) * spanX;
        candidates.push(cx);
      }
    }

    let bestX = edgePad;
    let bestPeakY = Infinity;
    let bestScore = Infinity;

    for (let c = 0; c < candidates.length; c++) {
      const cx = candidates[c];
      const coreInset = width * 0.02;
      const bStart = xToBucket(cx + coreInset);
      const bEnd = Math.max(bStart, xToBucket(cx + width - coreInset));

      let peakY = 0;
      let sumY = 0;
      for (let b = bStart; b <= bEnd; b++) {
        const sy = skyline[b];
        if (sy > peakY) peakY = sy;
        sumY += sy;
      }
      const avgY = sumY / (bEnd - bStart + 1);
      const voidPenalty = (peakY - avgY) * 0.75;

      // Measure empty horizontal canyon to the left of this candidate at the same elevation;
      // penalize strongly so pages hug their left neighbor instead of opening a middle trench.
      const wallThreshold = peakY + 24;
      const bLeftEdge = xToBucket(cx);
      let leftWallBucket = 0;
      for (let b = bLeftEdge - 1; b >= 0; b--) {
        if (skyline[b] > wallThreshold) {
          leftWallBucket = b;
          break;
        }
      }
      const leftGapPx = ((bLeftEdge - leftWallBucket) / (BUCKETS - 1)) * usableW;
      const leftCanyonPenalty = leftGapPx > 22 ? leftGapPx * 0.7 : 0;

      const hStep = Math.imul(h ^ Math.imul(c + 7, 1597334677), 1274126177) >>> 0;
      const noisePx = (((hStep >>> 10) % 1000) / 1000) * (isCompact ? 8 : 12);
      const score = peakY + voidPenalty + leftCanyonPenalty + noisePx;
      if (score < bestScore) {
        bestScore = score;
        bestX = cx;
        bestPeakY = peakY;
      }
    }

    const tuckRoll = ((h >>> 12) % 1000) / 1000;
    const tuck = bestPeakY > 55 ? Math.round(tuckRoll * maxTuck) : 0;
    const y = Math.max(12, Math.round(bestPeakY - tuck));
    const x = Math.round(bestX);

    const inset = width * 0.03;
    const bUpdateStart = xToBucket(x + inset);
    const bUpdateEnd = Math.max(bUpdateStart, xToBucket(x + width - inset));
    const nextFloor = y + estimatedHeight + gapY;
    for (let b = bUpdateStart; b <= bUpdateEnd; b++) {
      if (nextFloor > skyline[b]) skyline[b] = nextFloor;
    }

    placed.push({ x, y, width, estimatedHeight, pose });
  }

  let minLeft = Infinity;
  let maxRight = -Infinity;
  let maxBottom = 0;
  for (const p of placed) {
    if (p.x < minLeft) minLeft = p.x;
    if (p.x + p.width > maxRight) maxRight = p.x + p.width;
    if (p.y + p.estimatedHeight > maxBottom) maxBottom = p.y + p.estimatedHeight;
  }
  const groupW = maxRight - minLeft;
  if (groupW < usableW) {
    const shiftX = Math.round((safeW - groupW) * 0.5 - minLeft);
    for (const p of placed) {
      p.x += shiftX;
    }
  }

  return {
    items: placed,
    totalHeight: Math.max(240, Math.round(maxBottom + 44)),
  };
}

const FRIDGE_MAGNET_COLORS = [
  '#E63946',
  '#2563EB',
  '#F59E0B',
  '#10B981',
  '#F97316',
  '#8B5CF6',
  '#EC4899',
  '#06B6D4',
] as const;

const SKELETON_COLLAGE_OPS = [6, 48, 15, 92, 4, 34, 70, 10, 24, 58, 8, 84, 18, 40, 12, 62];

/**
 * Computes a deterministic, organic refrigerator-door pose for a coloring page in My Book's
 * Collage view. Pages with more fills and strokes grow larger, with deterministic tilt,
 * subtle placement jitter, and fridge magnets or masking tape holding them up.
 */
export function computeCollagePagePose(
  id: string,
  index: number,
  opCount = 12,
  range?: { minLogOps: number; maxLogOps: number },
): CollagePagePose {
  let h = (2166136261 ^ index) >>> 0;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  const u1 = ((h >>> 0) % 1000) / 1000;
  const h2 = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  const u2 = ((h2 >>> 0) % 1000) / 1000;
  const h3 = Math.imul(h2 ^ (h2 >>> 15), 2246822519) >>> 0;
  const u3 = ((h3 >>> 0) % 1000) / 1000;
  const h4 = Math.imul(h3 ^ (h3 >>> 11), 3266489917) >>> 0;
  const u4 = ((h4 >>> 0) % 1000) / 1000;

  const baseSign = index % 2 === 0 ? -1 : 1;
  const flipSign = (h3 & 7) === 0 ? -baseSign : baseSign;
  const magnitude = 2.4 + u1 * 7.8;
  const rotateDeg = Math.round(flipSign * magnitude * 10) / 10;
  const offsetX = Math.round((u2 * 2 - 1) * 10);
  const offsetY = Math.round((u3 * 2 - 1) * 12);
  const zIndex = 1 + ((h3 >>> 4) % 5);

  const safeOps = Number.isFinite(opCount) && opCount > 0 ? opCount : 0;
  const logOps = Math.log1p(safeOps);
  const absWeight = Math.min(1, logOps / Math.log1p(100));
  const span = range ? range.maxLogOps - range.minLogOps : 0;
  const relWeight =
    span > 0.35
      ? Math.max(0, Math.min(1, (logOps - range!.minLogOps) / span))
      : absWeight;
  const effortWeight = span > 0.35 ? absWeight * 0.52 + relWeight * 0.48 : absWeight;
  const paperVariance = (u4 * 2 - 1) * 0.04;
  const clampedWeight = Math.max(0, Math.min(1, effortWeight + paperVariance));
  const widthPx = Math.round(
    COLLAGE_MIN_WIDTH_PX + clampedWeight * (COLLAGE_MAX_WIDTH_PX - COLLAGE_MIN_WIDTH_PX),
  );

  const colorIdx = (h4 >>> 3) % FRIDGE_MAGNET_COLORS.length;
  const secondColorIdx = (colorIdx + 1 + ((h4 >>> 9) % (FRIDGE_MAGNET_COLORS.length - 1))) %
    FRIDGE_MAGNET_COLORS.length;
  const fastenerRoll = (h4 >>> 14) % 100;
  const fastener: CollageFastenerKind =
    widthPx >= 230 && fastenerRoll < 60
      ? 'double-magnet'
      : fastenerRoll < 72
        ? 'magnet'
        : 'tape';
  const fastenerOffsetPct = Math.round(((h2 >>> 10) % 21) - 10);
  const tapeAngleDeg = Math.round((((h2 >>> 16) % 15) - 7) * 10) / 10;

  return {
    rotateDeg,
    offsetX,
    offsetY,
    zIndex,
    widthPx,
    fastener,
    fastenerColor: FRIDGE_MAGNET_COLORS[colorIdx],
    secondaryFastenerColor: FRIDGE_MAGNET_COLORS[secondColorIdx],
    fastenerOffsetPct,
    tapeAngleDeg,
  };
}

const CollageIcon: React.FC<{ size?: number }> = ({ size = 14 }) => (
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
    <rect x="4" y="5" width="11" height="13" rx="1.8" transform="rotate(-9 9.5 11.5)" />
    <rect
      x="10"
      y="6.5"
      width="10.5"
      height="12.5"
      rx="1.8"
      fill="var(--saved-layout-icon-bg, var(--surface))"
      transform="rotate(9 15.25 12.75)"
    />
  </svg>
);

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
  onSaveCustomCategory: (category: CustomCategory, toastMessage?: string | null) => Promise<void>;
  onDeleteCustomCategory: (id: string) => Promise<void>;
  onExportArchive: (anchor?: PopoverAnchor) => void;
  onImportArchive: (file: File) => void;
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
  onClose: () => void;
}

type VisibilitySubscriber = (visible: boolean) => void;

/**
 * Shared scroll-container IntersectionObserver so hundreds of cards never spawn
 * hundreds of separate observers. When `continuous` is true, subscribers receive
 * both enter (`true`) and leave (`false`) notifications so fast-scrolled-past cards
 * can cancel queued decodes immediately.
 */
function useViewportLoader(
  scrollRoot: HTMLElement | null,
  options?: { continuous?: boolean; rootMargin?: string },
) {
  const continuous = Boolean(options?.continuous);
  const rootMargin = options?.rootMargin ?? '120px 0px 280px 0px';
  const callbacksRef = useRef(new Map<Element, VisibilitySubscriber>());
  const observerRef = useRef<IntersectionObserver | null>(null);

  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;
    const obs = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const cb = callbacksRef.current.get(entry.target);
          if (!cb) continue;
          if (entry.isIntersecting) {
            cb(true);
            if (!continuous) {
              obs.unobserve(entry.target);
              callbacksRef.current.delete(entry.target);
            }
          } else if (continuous) {
            cb(false);
          }
        }
      },
      {
        root: scrollRoot,
        rootMargin,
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
  }, [scrollRoot, continuous, rootMargin]);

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

const ThumbPlaceholderGraphic: React.FC = () => (
  <div className="thumb-placeholder" aria-hidden="true">
    <svg
      className="thumb-placeholder-icon"
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <rect x="9" y="7" width="46" height="50" rx="6" stroke="currentColor" strokeWidth="2.2" />
      <circle cx="24" cy="23" r="4.5" stroke="currentColor" strokeWidth="2.2" />
      <path
        d="M14 46L26 33L35 42L43 34L51 46"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  </div>
);

/**
 * Scroll-aware, concurrency-limited thumbnail loader bound to the modal's scroll container.
 * Shows a lightweight paper-sketch placeholder until decoded, cancels cards scrolled past
 * during fast flicks, and caches compact rasterized thumbnails for instant repeat passes.
 */
const SheetThumbImg: React.FC<{
  src: string;
  alt: string;
  observeVisibility: (el: Element, cb: VisibilitySubscriber) => () => void;
  scheduler: ThumbLoadScheduler;
}> = React.memo(({ src, alt, observeVisibility, scheduler }) => {
  const holderRef = useRef<HTMLDivElement>(null);
  const initialCached = getCachedSheetThumbSrc(src);
  const [resolvedSrc, setResolvedSrc] = useState<string | null>(() => initialCached);
  const [imgReady, setImgReady] = useState<boolean>(() => Boolean(initialCached));
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const cached = getCachedSheetThumbSrc(src);
    setFailed(false);
    if (cached) {
      setResolvedSrc(cached);
      setImgReady(true);
      return;
    }
    setResolvedSrc(null);
    setImgReady(false);

    const el = holderRef.current;
    if (!el) return;
    let cancelled = false;
    let done = false;
    const jobKey = `sheet:${src}`;

    const startDecode = () => {
      if (cancelled || done) return;
      const quickHit = getCachedSheetThumbSrc(src);
      if (quickHit) {
        done = true;
        setResolvedSrc(quickHit);
        setImgReady(true);
        return;
      }
      scheduler.enqueue({
        key: jobKey,
        run: async () => {
          if (cancelled || done) return;
          try {
            const readyUrl = await decodeAndCacheSheetThumb(src);
            if (!cancelled) {
              done = true;
              setResolvedSrc(readyUrl);
            }
          } catch {
            if (!cancelled) {
              done = true;
              setFailed(true);
            }
          }
        },
      });
    };

    const unobserve = observeVisibility(el, (visible) => {
      if (done) {
        unobserve();
        return;
      }
      if (visible) {
        startDecode();
      } else {
        scheduler.cancel(jobKey);
      }
    });

    return () => {
      cancelled = true;
      scheduler.cancel(jobKey);
      unobserve();
    };
  }, [src, observeVisibility, scheduler]);

  return (
    <div
      ref={holderRef}
      className="sheet-thumb-stage"
    >
      {failed ? (
        <span className="thumb-error-label">Offline</span>
      ) : (
        <>
          {!imgReady && <ThumbPlaceholderGraphic />}
          {resolvedSrc && (
            <img
              src={resolvedSrc}
              alt={alt}
              decoding="async"
              draggable={false}
              onLoad={() => setImgReady(true)}
              onError={() => setFailed(true)}
              className={imgReady ? 'thumb-img is-loaded' : 'thumb-img'}
            />
          )}
        </>
      )}
    </div>
  );
});

interface SheetCardItemProps {
  sheet: ColoringSheet;
  canEditSheet: boolean;
  isDownloading: boolean;
  isSheetInfoOpen: boolean;
  observeVisibility: (el: Element, cb: VisibilitySubscriber) => () => void;
  scheduler: ThumbLoadScheduler;
  onSelectSheet: (sheet: ColoringSheet) => void;
  onDeleteCustomSheet: (sheet: ColoringSheet) => void;
  bindDownloadHold: (sheet: ColoringSheet) => Record<string, unknown>;
  onInfoHoverStart: (sheet: ColoringSheet, el: HTMLElement, x: number, y: number) => void;
  onInfoHoverEnd: () => void;
  onInfoToggle: (sheet: ColoringSheet, e: React.MouseEvent<HTMLButtonElement>) => void;
}

const SheetCardItem: React.FC<SheetCardItemProps> = React.memo(
  ({
    sheet,
    canEditSheet,
    isDownloading,
    isSheetInfoOpen,
    observeVisibility,
    scheduler,
    onSelectSheet,
    onDeleteCustomSheet,
    bindDownloadHold,
    onInfoHoverStart,
    onInfoHoverEnd,
    onInfoToggle,
  }) => (
    <div className="sheet-card-wrap">
      <button
        type="button"
        className="sheet-card"
        onClick={() => onSelectSheet(sheet)}
      >
        <div className="sheet-card-thumb">
          <SheetThumbImg
            src={sheet.svgUrl}
            alt={sheet.title}
            observeVisibility={observeVisibility}
            scheduler={scheduler}
          />
        </div>
        <div className="sheet-card-info">
          <span className="sheet-card-name">{sheet.title}</span>
        </div>
      </button>
      <div className="sheet-card-corner-actions">
        {canEditSheet && (
          <button
            type="button"
            className="sheet-card-action-btn sheet-card-delete-btn"
            aria-label={`Delete ${sheet.title}`}
            title={`Delete "${sheet.title}"`}
            onClick={() => onDeleteCustomSheet(sheet)}
          >
            <Trash2 size={14} />
          </button>
        )}
        <button
          type="button"
          className="sheet-card-action-btn"
          disabled={isDownloading}
          aria-label={`Download ${sheet.title}`}
          title={`Download "${sheet.title}" (hold or right-click for line art formats)`}
          {...(bindDownloadHold(sheet) as React.ButtonHTMLAttributes<HTMLButtonElement>)}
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
            onInfoHoverStart(sheet, e.currentTarget, e.clientX, e.clientY);
          }}
          onPointerLeave={(e) => {
            if (e.pointerType !== 'mouse') return;
            onInfoHoverEnd();
          }}
          onClick={(e) => {
            e.stopPropagation();
            onInfoToggle(sheet, e);
          }}
        >
          <Info size={14} />
        </button>
      </div>
    </div>
  ),
);

/**
 * Displays a persisted thumbnail immediately when cached in IndexedDB.
 * On cache miss (legacy saves or freshly imported logs), lazily replays once when scrolled
 * within 1-2 rows of the visible modal viewport and caches it back to IndexedDB.
 */
export interface TrimRect {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
}

const TRIM_WHITE_THRESHOLD = 245;
const TRIM_MARGIN_RATIO = 0.045;
const TRIM_MIN_ASPECT = 0.62;
const TRIM_MAX_ASPECT = 1.55;

/**
 * Finds the tight bounding box around non-white artwork pixels in an RGBA buffer,
 * adding a slim uniform paper margin (~4.5%) and clamping extreme aspect ratios so
 * fridge collage pages show bold artwork without excessive white borders.
 * Returns `null` if the image is blank or already tightly framed.
 */
export function computeTrimmedArtworkRect(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): TrimRect | null {
  if (width <= 8 || height <= 8) return null;

  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y++) {
    const rowOff = y * width * 4;
    for (let x = 0; x < width; x++) {
      const off = rowOff + x * 4;
      const a = rgba[off + 3];
      if (a <= 10) continue;
      if (
        rgba[off] < TRIM_WHITE_THRESHOLD ||
        rgba[off + 1] < TRIM_WHITE_THRESHOLD ||
        rgba[off + 2] < TRIM_WHITE_THRESHOLD
      ) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) return null;

  const contentW = maxX - minX + 1;
  const contentH = maxY - minY + 1;
  const pad = Math.max(3, Math.round(Math.max(contentW, contentH) * TRIM_MARGIN_RATIO));

  let x0 = Math.max(0, minX - pad);
  let y0 = Math.max(0, minY - pad);
  let x1 = Math.min(width, maxX + 1 + pad);
  let y1 = Math.min(height, maxY + 1 + pad);

  let sw = x1 - x0;
  let sh = y1 - y0;

  // Gently clamp extreme aspect ratios so very thin scribbles still read as paper sheets
  const aspect = sw / Math.max(1, sh);
  if (aspect < TRIM_MIN_ASPECT) {
    const targetW = Math.min(width, Math.round(sh * TRIM_MIN_ASPECT));
    const cx = (x0 + x1) * 0.5;
    x0 = Math.max(0, Math.min(width - targetW, Math.round(cx - targetW * 0.5)));
    sw = targetW;
  } else if (aspect > TRIM_MAX_ASPECT) {
    const targetH = Math.min(height, Math.round(sw / TRIM_MAX_ASPECT));
    const cy = (y0 + y1) * 0.5;
    y0 = Math.max(0, Math.min(height - targetH, Math.round(cy - targetH * 0.5)));
    sh = targetH;
  }

  if (sw >= width * 0.94 && sh >= height * 0.94) return null;
  return { sx: x0, sy: y0, sw, sh };
}

interface TrimmedThumbEntry {
  url: string;
  isObjectUrl: boolean;
}

const trimmedThumbCache = new Map<string, TrimmedThumbEntry>();
const MAX_TRIMMED_THUMB_CACHE = 160;
const MAX_TRIM_SCAN_DIM = 360;

function getCachedTrimmedThumb(src: string): string | null {
  const hit = trimmedThumbCache.get(src);
  if (!hit) return null;
  trimmedThumbCache.delete(src);
  trimmedThumbCache.set(src, hit);
  return hit.url;
}

function setCachedTrimmedThumb(src: string, entry: TrimmedThumbEntry): void {
  const existing = trimmedThumbCache.get(src);
  if (existing) {
    if (existing.isObjectUrl && existing.url !== entry.url && typeof URL !== 'undefined') {
      URL.revokeObjectURL(existing.url);
    }
    trimmedThumbCache.delete(src);
  }
  trimmedThumbCache.set(src, entry);
  while (trimmedThumbCache.size > MAX_TRIMMED_THUMB_CACHE) {
    const oldestKey = trimmedThumbCache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldest = trimmedThumbCache.get(oldestKey);
    trimmedThumbCache.delete(oldestKey);
    if (oldest?.isObjectUrl && typeof URL !== 'undefined') {
      URL.revokeObjectURL(oldest.url);
    }
  }
}

async function canvasToThumbEntry(
  canvas: HTMLCanvasElement,
  fallbackSrc: string,
): Promise<{ entry: TrimmedThumbEntry; blob: Blob | null }> {
  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.86);
    });
    if (blob && blob.size > 0) {
      return { entry: { url: URL.createObjectURL(blob), isObjectUrl: true }, blob };
    }
  }
  try {
    return { entry: { url: canvas.toDataURL('image/jpeg', 0.86), isObjectUrl: false }, blob: null };
  } catch {
    return { entry: { url: fallbackSrc, isObjectUrl: false }, blob: null };
  }
}

async function trimImageDataUrl(src: string): Promise<string | null> {
  const cached = getCachedTrimmedThumb(src);
  if (cached) return cached;

  // Check persistent Cache Storage first so previously trimmed My Book cards load instantly across sessions
  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    const persisted = await readPersistentThumbBlob('book', src);
    if (persisted) {
      const blobUrl = URL.createObjectURL(persisted);
      setCachedTrimmedThumb(src, { url: blobUrl, isObjectUrl: true });
      return blobUrl;
    }
  }

  return new Promise((resolve) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      void (async () => {
        try {
          if (typeof img.decode === 'function') {
            await img.decode().catch(() => {});
          }
          const natW = img.naturalWidth;
          const natH = img.naturalHeight;
          if (!natW || !natH) {
            resolve(null);
            return;
          }
          // Downscale large PNGs (e.g. 1600px saved files) before pixel scanning so
          // getImageData stays ~20x smaller and main-thread work stays under a few ms.
          const scale = Math.min(1, MAX_TRIM_SCAN_DIM / Math.max(natW, natH));
          const w = Math.max(1, Math.round(natW * scale));
          const h = Math.max(1, Math.round(natH * scale));
          const scanCanvas = document.createElement('canvas');
          scanCanvas.width = w;
          scanCanvas.height = h;
          const scanCtx = scanCanvas.getContext('2d', { willReadFrequently: true });
          if (!scanCtx) {
            resolve(src);
            return;
          }
          scanCtx.fillStyle = '#FFFFFF';
          scanCtx.fillRect(0, 0, w, h);
          scanCtx.drawImage(img, 0, 0, w, h);
          const pixels = scanCtx.getImageData(0, 0, w, h).data;
          const rect = computeTrimmedArtworkRect(pixels, w, h);
          let entry: TrimmedThumbEntry = { url: src, isObjectUrl: false };
          let persistBlob: Blob | null = null;
          if (rect) {
            const outCanvas = document.createElement('canvas');
            outCanvas.width = rect.sw;
            outCanvas.height = rect.sh;
            const outCtx = outCanvas.getContext('2d', { alpha: false });
            if (outCtx) {
              outCtx.fillStyle = '#FFFFFF';
              outCtx.fillRect(0, 0, rect.sw, rect.sh);
              outCtx.drawImage(
                scanCanvas,
                rect.sx,
                rect.sy,
                rect.sw,
                rect.sh,
                0,
                0,
                rect.sw,
                rect.sh,
              );
              const res = await canvasToThumbEntry(outCanvas, src);
              entry = res.entry;
              persistBlob = res.blob;
            }
            outCanvas.width = 0;
            outCanvas.height = 0;
          } else if (Math.max(natW, natH) > MAX_TRIM_SCAN_DIM) {
            // Even without cropping, keep the compact 360px JPEG thumbnail for fast GPU scrolling
            const res = await canvasToThumbEntry(scanCanvas, src);
            entry = res.entry;
            persistBlob = res.blob;
          }
          scanCanvas.width = 0;
          scanCanvas.height = 0;
          setCachedTrimmedThumb(src, entry);
          if (persistBlob) {
            void writePersistentThumbBlob('book', src, persistBlob);
          }
          resolve(entry.url);
        } catch {
          resolve(src);
        }
      })();
    };
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

const SavedArtworkThumb: React.FC<{
  artwork: SavedArtwork;
  thumbnailDataUrl?: string;
  sheetLookup: Map<string, ColoringSheet>;
  observeVisibility: (el: Element, cb: VisibilitySubscriber) => () => void;
  scheduler: ThumbLoadScheduler;
  onCacheThumbnail: (id: string, thumbnailKey: string, dataUrl: string) => void;
  trimWhitespace?: boolean;
  fitNaturalHeight?: boolean;
  onAspectRatio?: (id: string, ratio: number) => void;
}> = React.memo(
  ({
    artwork,
    thumbnailDataUrl,
    sheetLookup,
    observeVisibility,
    scheduler,
    onCacheThumbnail,
    trimWhitespace = false,
    fitNaturalHeight = false,
    onAspectRatio,
  }) => {
    const holderRef = useRef<HTMLDivElement>(null);
    const [generatedUrl, setGeneratedUrl] = useState<string | null>(null);
    const [brokenProvidedUrl, setBrokenProvidedUrl] = useState<string | null>(null);
    const activeProvidedUrl =
      thumbnailDataUrl && thumbnailDataUrl !== brokenProvidedUrl ? thumbnailDataUrl : undefined;
    const rawSourceUrl = activeProvidedUrl ?? generatedUrl;
    const cachedTrimmed =
      trimWhitespace && rawSourceUrl ? getCachedTrimmedThumb(rawSourceUrl) : null;
    const [trimmedUrl, setTrimmedUrl] = useState<string | null>(() => cachedTrimmed);
    const [failed, setFailed] = useState(false);
    const [imgLoaded, setImgLoaded] = useState<boolean>(() => Boolean(cachedTrimmed));

    const displayUrl = trimWhitespace ? trimmedUrl : rawSourceUrl;

    useEffect(() => {
      if (trimWhitespace && rawSourceUrl) {
        const hit = getCachedTrimmedThumb(rawSourceUrl);
        if (hit) {
          setTrimmedUrl(hit);
          setImgLoaded(true);
          return;
        }
      }
      setTrimmedUrl(null);
      setImgLoaded(false);
    }, [trimWhitespace, rawSourceUrl]);

    useEffect(() => {
      // Already ready from cache (or untrimmed image already available)
      if (rawSourceUrl && (!trimWhitespace || getCachedTrimmedThumb(rawSourceUrl))) {
        return;
      }
      const el = holderRef.current;
      if (!el) return;

      let cancelled = false;
      let done = false;
      let activeAbort: AbortController | null = null;
      const jobKey = `saved:${artwork.id}:${rawSourceUrl ?? 'render'}`;

      const enqueueWork = () => {
        if (cancelled || done) return;
        if (rawSourceUrl && trimWhitespace) {
          const hit = getCachedTrimmedThumb(rawSourceUrl);
          if (hit) {
            done = true;
            setTrimmedUrl(hit);
            setImgLoaded(true);
            return;
          }
          scheduler.enqueue({
            key: jobKey,
            run: async () => {
              if (cancelled || done) return;
              const result = await trimImageDataUrl(rawSourceUrl);
              if (cancelled) return;
              if (result === null && activeProvidedUrl && rawSourceUrl === activeProvidedUrl) {
                // Provided preview URL failed to load -> fall back to stroke replay
                done = true;
                setBrokenProvidedUrl(activeProvidedUrl);
                return;
              }
              done = true;
              setTrimmedUrl(result ?? rawSourceUrl);
            },
          });
          return;
        }

        // No provided image URL yet: lazily replay artwork strokes into a 320px thumbnail
        scheduler.enqueue({
          key: jobKey,
          run: async () => {
            if (cancelled || done) return;
            const abortController = new AbortController();
            activeAbort = abortController;
            try {
              const sheet = getSheetById(artwork.sheetId) ?? sheetLookup.get(artwork.sheetId);
              const isBlank = !artwork.customSheetSvg && isBlankSheetId(artwork.sheetId);
              const cacheKey = artwork.customSheetSvg
                ? `custom:${artwork.id}:${artwork.customSheetSvg.length}`
                : `sheet:${artwork.sheetId}`;
              const lineArt = await prepareLineArt(cacheKey, {
                svgUrl: artwork.customSheetSvg ? undefined : sheet?.svgUrl,
                inlineSvg: artwork.customSheetSvg || undefined,
                blank: isBlank,
                cropPreset: sheet?.cropPreset,
              });
              if (cancelled) return;
              const thumbCanvas = await renderArtworkPreviewCanvasAsync(
                lineArt,
                artwork.operations,
                artwork.cursor,
                320,
                artwork.traceMode,
                { maskKey: cacheKey, signal: abortController.signal },
              );
              if (cancelled || !thumbCanvas) {
                if (thumbCanvas) {
                  thumbCanvas.width = 0;
                  thumbCanvas.height = 0;
                }
                return;
              }
              const dataUrl = thumbCanvas.toDataURL('image/jpeg', 0.85);
              thumbCanvas.width = 0;
              thumbCanvas.height = 0;
              done = true;
              setGeneratedUrl(dataUrl);
              onCacheThumbnail(artwork.id, computeThumbnailKey(artwork), dataUrl);
            } catch {
              if (!cancelled) {
                done = true;
                setFailed(true);
              }
            } finally {
              if (activeAbort === abortController) activeAbort = null;
            }
          },
        });
      };

      const unobserve = observeVisibility(el, (visible) => {
        if (done) {
          unobserve();
          return;
        }
        if (visible) {
          enqueueWork();
        } else {
          scheduler.cancel(jobKey);
        }
      });

      return () => {
        cancelled = true;
        scheduler.cancel(jobKey);
        activeAbort?.abort();
        unobserve();
      };
    }, [
      artwork,
      rawSourceUrl,
      activeProvidedUrl,
      trimWhitespace,
      sheetLookup,
      observeVisibility,
      scheduler,
      onCacheThumbnail,
    ]);

    if (failed) {
      return (
        <span style={{ fontSize: '0.8rem', color: 'var(--ink-subtle)' }}>Preview unavailable</span>
      );
    }

    return (
      <div
        ref={holderRef}
        className="sheet-thumb-stage"
        style={fitNaturalHeight ? { height: 'auto', minHeight: displayUrl ? undefined : 140 } : undefined}
      >
        {!imgLoaded && <ThumbPlaceholderGraphic />}
        {displayUrl && (
          <img
            src={displayUrl}
            alt={artwork.sheetTitle}
            decoding="async"
            draggable={false}
            className={imgLoaded ? 'thumb-img is-loaded' : 'thumb-img'}
            onLoad={(e) => {
              setImgLoaded(true);
              if (!onAspectRatio) return;
              const img = e.currentTarget;
              if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                onAspectRatio(artwork.id, img.naturalWidth / img.naturalHeight);
              }
            }}
            onError={() => {
              if (activeProvidedUrl && (displayUrl === activeProvidedUrl || displayUrl === trimmedUrl)) {
                setTrimmedUrl(null);
                setBrokenProvidedUrl(activeProvidedUrl);
              } else {
                setFailed(true);
              }
            }}
          />
        )}
      </div>
    );
  },
);

interface SavedGridCardItemProps {
  item: SavedArtworkListItem;
  isCurrent: boolean;
  isDownloading: boolean;
  isInfoOpen: boolean;
  sheetLookup: Map<string, ColoringSheet>;
  observeVisibility: (el: Element, cb: VisibilitySubscriber) => () => void;
  scheduler: ThumbLoadScheduler;
  onSelectSaved: (artwork: SavedArtwork) => void;
  onDeleteSavedCard: (artworkId: string) => void;
  bindDownloadHold: (item: SavedArtworkListItem) => Record<string, unknown>;
  onInfoHoverStart: (item: SavedArtworkListItem, el: HTMLElement, x: number, y: number) => void;
  onInfoHoverEnd: () => void;
  onInfoToggle: (item: SavedArtworkListItem, e: React.MouseEvent<HTMLButtonElement>) => void;
  onCacheThumbnail: (id: string, thumbnailKey: string, dataUrl: string) => void;
}

const SavedGridCardItem: React.FC<SavedGridCardItemProps> = React.memo(
  ({
    item,
    isCurrent,
    isDownloading,
    isInfoOpen,
    sheetLookup,
    observeVisibility,
    scheduler,
    onSelectSaved,
    onDeleteSavedCard,
    bindDownloadHold,
    onInfoHoverStart,
    onInfoHoverEnd,
    onInfoToggle,
    onCacheThumbnail,
  }) => {
    const { artwork, thumbnailDataUrl } = item;
    return (
      <div className="sheet-card-wrap">
        <button
          type="button"
          className={`sheet-card sheet-card-saved ${isCurrent ? 'sheet-card-current' : ''}`}
          onClick={() => onSelectSaved(artwork)}
        >
          <div className="sheet-card-thumb">
            <SavedArtworkThumb
              artwork={artwork}
              thumbnailDataUrl={thumbnailDataUrl}
              sheetLookup={sheetLookup}
              observeVisibility={observeVisibility}
              scheduler={scheduler}
              onCacheThumbnail={onCacheThumbnail}
              trimWhitespace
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
            onClick={() => onDeleteSavedCard(artwork.id)}
          >
            <Trash2 size={14} />
          </button>
          <button
            type="button"
            className="sheet-card-action-btn"
            disabled={isDownloading}
            aria-label={`Download ${artwork.sheetTitle}`}
            title={`Download "${artwork.sheetTitle}" (hold or right-click for formats)`}
            {...(bindDownloadHold(item) as React.ButtonHTMLAttributes<HTMLButtonElement>)}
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
              onInfoHoverStart(item, e.currentTarget, e.clientX, e.clientY);
            }}
            onPointerLeave={(e) => {
              if (e.pointerType !== 'mouse') return;
              onInfoHoverEnd();
            }}
            onClick={(e) => {
              e.stopPropagation();
              onInfoToggle(item, e);
            }}
          >
            <Info size={14} />
          </button>
        </div>
      </div>
    );
  },
);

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
  onSaveCustomCategory,
  onDeleteCustomCategory,
  onExportArchive,
  onImportArchive,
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
  onClose,
}) => {
  const { tab, category, searchQuery } = viewState;
  const savedLayout: SavedBookLayout = viewState.savedLayout === 'collage' ? 'collage' : 'grid';
  const setTab = useCallback(
    (nextTab: GalleryTab) => onChangeViewState({ tab: nextTab }),
    [onChangeViewState],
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
  const setCategory = useCallback(
    (nextCategory: SheetCategory) => onChangeViewState({ category: nextCategory, scrollTop: 0 }),
    [onChangeViewState],
  );
  const setSearchQuery = useCallback(
    (nextQuery: string) => onChangeViewState({ searchQuery: nextQuery, scrollTop: 0 }),
    [onChangeViewState],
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
  const [recentCategoryUsage, setRecentCategoryUsage] = useState<CategoryRecencyMap>(() =>
    readRecentCategoryUsage(),
  );
  const handleSelectSheetWithRecency = useCallback(
    (sheet: ColoringSheet) => {
      if (sheet.category && sheet.category !== 'all' && sheet.category !== CUSTOM_TEMPLATES_CATEGORY_ID) {
        setRecentCategoryUsage((prev) => recordCategoryUsage(prev, sheet.category));
      }
      onSelectSheet(sheet);
    },
    [onSelectSheet],
  );
  const [storageMenuOpen, setStorageMenuOpen] = useState(false);
  const storageMenuRef = useRef<HTMLDivElement | null>(null);
  const storageTriggerRef = useRef<HTMLButtonElement | null>(null);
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
    if (!storageMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (storageMenuRef.current?.contains(target)) return;
      setStorageMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setStorageMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [storageMenuOpen]);

  useEffect(() => {
    clearInfoTimers();
    if (tab !== 'saved') {
      setSavedInfoMenu(null);
      setSavedExportMenu(null);
      setStorageMenuOpen(false);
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

  const fastThumbScheduler = useMemo(
    () => new ThumbLoadScheduler({ maxConcurrent: MAX_CONCURRENT_PRECOMPUTED_DECODES }),
    [],
  );
  const thumbScheduler = useMemo(() => new ThumbLoadScheduler(), []);
  const savedThumbScheduler = useMemo(() => new ThumbLoadScheduler({ maxConcurrent: 4 }), []);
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
    rootMargin: '120px 0px 280px 0px',
  });
  const observeSavedVisibility = useViewportLoader(savedBodyEl, {
    continuous: true,
    rootMargin: '120px 0px 280px 0px',
  });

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
  const [replacingSheetImage, setReplacingSheetImage] = useState(false);
  const replaceSheetTargetRef = useRef<ColoringSheet | null>(null);

  const resetCreator = useCallback(() => {
    if (importAbortRef.current) {
      importAbortRef.current.abort();
      importAbortRef.current = null;
    }
    if (localCatFilesRef.current) {
      localCatFilesRef.current.value = '';
    }
    setCreatorOpen(false);
    setCreatorMode('local');
    setPackName('');
    setPackUrl('');
    setSelectedFiles([]);
    setPackError(null);
  }, []);

  // Close open sub-modals first on Escape before closing the Pages view
  useEffect(() => {
    if (!creatorOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        resetCreator();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [creatorOpen, resetCreator]);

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

  const categoryCounts = useMemo(() => {
    const counts = new Map<string, number>();
    counts.set('all', allSheets.length);
    for (const s of categoryOrderedSheets) {
      counts.set(s.category, (counts.get(s.category) ?? 0) + 1);
    }
    return counts;
  }, [allSheets.length, categoryOrderedSheets]);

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

  const effectiveCategoryRecency = useMemo(() => {
    const merged: CategoryRecencyMap = { ...recentCategoryUsage };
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
  }, [recentCategoryUsage, savedArtworks, customSheetLookup]);

  const orderedSidebarCategories = useMemo(() => {
    const items: Array<{ id: string; label: string; count: number; isRemoteCustom?: boolean }> = [
      ...SHEET_CATEGORIES.slice(1).map((cat) => ({
        id: cat.id,
        label: cat.label,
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
  }, [customCategories, categoryCounts, effectiveCategoryRecency]);

  const latestScrollTopRef = useRef<number>(viewState.scrollTop);
  const initialSyncedScrollRef = useRef<number>(viewState.scrollTop);
  useEffect(() => {
    return () => {
      if (latestScrollTopRef.current !== initialSyncedScrollRef.current) {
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
          startTransition(() => {
            setVisibleSheetCount((prev) => Math.min(filteredSheets.length, prev + 24));
          });
        }
      },
      { root, rootMargin: '0px 0px 900px 0px' },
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
    const inputEl = e.currentTarget;
    const picked = Array.from(inputEl.files ?? []);
    if (picked.length === 0) {
      inputEl.value = '';
      return;
    }
    const targetCustom = resolveEditableTemplateTargetCategory(customCategories, category);
    const pendingTitles = picked.map((f) => humanizeFilename(f.name) || 'Custom Page');
    const controller = new AbortController();
    importAbortRef.current = controller;
    setImportError(null);
    onDismissExternalImportError?.();
    setUploading(true);
    if (category !== targetCustom.id) {
      setCategory(targetCustom.id);
    }
    setImportProgress({
      completed: 0,
      total: picked.length,
      currentTitle: pendingTitles[0],
      stage: 'analyzing',
      pendingTitles,
      targetCategoryId: targetCustom.id,
    });
    // Yield one frame so iOS/iPadOS paints the loading placeholders and banner immediately after the picker closes
    await new Promise<void>((resolve) => window.setTimeout(resolve, 24));
    const batchSheets: CustomCategorySheet[] = [];
    const failedFiles: Array<{ name: string; detail: string }> = [];
    try {
      const addedSheets = await buildTemplateSheetsFromFiles(
        targetCustom.id,
        picked,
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
            const detail = err instanceof Error && err.message ? err.message : 'Unsupported or unreadable file';
            failedFiles.push({ name: file.name || 'file', detail });
            reportAppError('Template Import', err);
          },
        },
      );
      if (controller.signal.aborted) return;
      if (addedSheets.length === 0) {
        setImportError('Could not create a coloring page from those files.');
        return;
      }
      const updated = mergeStreamedBatchIntoCustomCategory(
        customCategoriesRef.current,
        targetCustom,
        addedSheets,
      );
      const toastMsg =
        addedSheets.length === 1
          ? `Added "${addedSheets[0].title}" to ${updated.label}`
          : `Added ${addedSheets.length} templates to ${updated.label}`;
      await onSaveCustomCategory(updated, toastMsg);
      if (failedFiles.length > 0) {
        const first = failedFiles[0];
        setImportError(
          failedFiles.length === 1
            ? `Skipped "${first.name}": ${first.detail}`
            : `Skipped ${failedFiles.length} files (first: "${first.name}" - ${first.detail})`,
        );
      }
    } catch (err) {
      if (isImportAbortError(err)) return;
      const detail = err instanceof Error && err.message ? err.message : 'Could not read that file.';
      setImportError(`Could not import file: ${detail}`);
      reportAppError('Template Import', err);
    } finally {
      if (importAbortRef.current === controller) {
        importAbortRef.current = null;
      }
      inputEl.value = '';
      setUploading(false);
      setImportProgress(null);
    }
  };

  const handlePickLocalFiles = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.currentTarget.files;
    if (!files || files.length === 0) return;
    // Keep input value intact until submission/reset so iOS WKWebView preserves temp file handles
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
      const pendingTitles = selectedFiles.map((f) => humanizeFilename(f.name) || 'Custom Page');
      const controller = new AbortController();
      importAbortRef.current = controller;
      setPackBusy(true);
      setPackError(null);
      setImportProgress({
        completed: 0,
        total: selectedFiles.length,
        currentTitle: pendingTitles[0],
        stage: 'analyzing',
        pendingTitles,
        targetCategoryId: id,
      });
      await new Promise<void>((resolve) => window.setTimeout(resolve, 24));
      const failedFiles: Array<{ name: string; detail: string }> = [];
      try {
        const sheets = await buildSheetsFromFiles(
          id,
          selectedFiles,
          (progress) => setImportProgress(progress),
          controller.signal,
          {
            onFileError: (file, err) => {
              const detail = err instanceof Error && err.message ? err.message : 'Unsupported or unreadable file';
              failedFiles.push({ name: file.name || 'file', detail });
              reportAppError('Category Import', err);
            },
          },
        );
        if (controller.signal.aborted) return;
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
        if (failedFiles.length > 0) {
          const first = failedFiles[0];
          setImportError(
            failedFiles.length === 1
              ? `Skipped "${first.name}": ${first.detail}`
              : `Skipped ${failedFiles.length} files (first: "${first.name}" - ${first.detail})`,
          );
        }
      } catch (err) {
        if (isImportAbortError(err)) return;
        const detail = err instanceof Error && err.message ? err.message : 'Could not read those files.';
        setPackError(`Could not import files: ${detail}`);
        reportAppError('Category Import', err);
      } finally {
        if (importAbortRef.current === controller) {
          importAbortRef.current = null;
        }
        setPackBusy(false);
        setImportProgress(null);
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
    const inputEl = e.currentTarget;
    const files = Array.from(inputEl.files ?? []);
    if (files.length === 0 || !activeCustomCategory) {
      inputEl.value = '';
      return;
    }
    const targetCategory = activeCustomCategory;
    const pendingTitles = files.map((f) => humanizeFilename(f.name) || 'Custom Page');
    const controller = new AbortController();
    importAbortRef.current = controller;
    setImportError(null);
    onDismissExternalImportError?.();
    setPackBusy(true);
    setImportProgress({
      completed: 0,
      total: files.length,
      currentTitle: pendingTitles[0],
      stage: 'analyzing',
      pendingTitles,
      targetCategoryId: targetCategory.id,
    });
    await new Promise<void>((resolve) => window.setTimeout(resolve, 24));
    const batchSheets: CustomCategorySheet[] = [];
    const failedFiles: Array<{ name: string; detail: string }> = [];
    try {
      const added = await buildTemplateSheetsFromFiles(
        targetCategory.id,
        files,
        (progress) => setImportProgress(progress),
        controller.signal,
        {
          onSheetReady: async (sheet) => {
            batchSheets.push(sheet);
            const updated = mergeStreamedBatchIntoCustomCategory(
              customCategoriesRef.current,
              targetCategory,
              batchSheets,
            );
            await onSaveCustomCategory(updated, null);
          },
          onFileError: (file, err) => {
            const detail = err instanceof Error && err.message ? err.message : 'Unsupported or unreadable file';
            failedFiles.push({ name: file.name || 'file', detail });
            reportAppError('Template Import', err);
          },
        },
      );
      if (controller.signal.aborted) return;
      if (added.length === 0) {
        setImportError('Could not create a coloring page from those files.');
        return;
      }
      const updated = mergeStreamedBatchIntoCustomCategory(
        customCategoriesRef.current,
        targetCategory,
        added,
      );
      const toastMsg =
        added.length === 1
          ? `Added "${added[0].title}" to ${updated.label}`
          : `Added ${added.length} templates to ${updated.label}`;
      await onSaveCustomCategory(updated, toastMsg);
      if (failedFiles.length > 0) {
        const first = failedFiles[0];
        setImportError(
          failedFiles.length === 1
            ? `Skipped "${first.name}": ${first.detail}`
            : `Skipped ${failedFiles.length} files (first: "${first.name}" - ${first.detail})`,
        );
      }
    } catch (err) {
      if (isImportAbortError(err)) return;
      const detail = err instanceof Error && err.message ? err.message : 'Could not read those files.';
      setImportError(`Could not import file: ${detail}`);
      reportAppError('Template Import', err);
    } finally {
      if (importAbortRef.current === controller) {
        importAbortRef.current = null;
      }
      inputEl.value = '';
      setPackBusy(false);
      setImportProgress(null);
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
        customCategories,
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
    [customCategories, onSaveCustomCategory],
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
        const previewUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
        const { updatedCategory } = updateSheetInCustomCategory(
          customCategories,
          target.category,
          target.id,
          {
            svgUrl: '',
            inlineSvg: svg,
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
                    inlineSvg: svg,
                    suggestedColors:
                      suggestedColors.length > 0 ? suggestedColors : prev.sheet.suggestedColors,
                  },
                }
              : prev,
          );
        }
      } catch (err) {
        if (isImportAbortError(err)) return;
        const detail = err instanceof Error && err.message ? err.message : 'Could not read that image file.';
        setImportError(`Could not replace image: ${detail}`);
        reportAppError('Template Replace', err);
      } finally {
        if (importAbortRef.current === controller) {
          importAbortRef.current = null;
        }
        inputEl.value = '';
        setReplacingSheetImage(false);
        setImportProgress(null);
      }
    },
    [customCategories, onSaveCustomCategory],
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

  const canSubmitNewCategory =
    !packBusy &&
    (creatorMode === 'local' ? selectedFiles.length > 0 : packUrl.trim().length > 0);

  const resolvedSavedCount = savedArtworksLoaded
    ? savedArtworks.length
    : savedArtworks.length > 0
      ? savedArtworks.length
      : savedCountHint;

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

  const savedCollageLayout = useMemo(() => {
    if (savedArtworks.length === 0) return { items: [], totalHeight: 0 };
    const opCounts = savedArtworks.map((item) => {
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
    const entries = savedArtworks.map((item, idx) => {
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
  }, [savedArtworks, collageWidth, collageAspectRatios]);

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
              <span>My Book</span>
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
            <button
              type="button"
              className="icon-btn gallery-blank-btn"
              onClick={onStartBlankPage}
              title="Start a blank drawing page (draw anything)"
              aria-label="Blank Page"
            >
              <FilePlus2 size={15} />
              <span>Blank Page</span>
            </button>
            {tab === 'sheets' ? (
              <>
                <input
                  ref={sheetFileRef}
                  type="file"
                  multiple
                  accept={TEMPLATE_IMPORT_ACCEPT}
                  style={{ display: 'none' }}
                  onChange={handleSheetUpload}
                />
                <button
                  type="button"
                  className="icon-btn gallery-import-btn"
                  disabled={uploading || Boolean(activeImportProgress)}
                  onClick={() => sheetFileRef.current?.click()}
                  title="Import coloring page templates into My Pages"
                  aria-label="Import templates"
                >
                  {uploading || activeImportProgress ? (
                    <Loader2 size={15} className="gallery-btn-spin" />
                  ) : (
                    <Upload size={15} />
                  )}
                  <span>{uploading || activeImportProgress ? 'Importing...' : 'Import'}</span>
                </button>
              </>
            ) : (
              <>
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
                  className="icon-btn gallery-import-btn"
                  onClick={() => archiveFileRef.current?.click()}
                  title="Import saved drawings or backup (.zip, .png)"
                  aria-label="Import drawings"
                >
                  <Upload size={15} />
                  <span>Import</span>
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
        <div className="gallery-sheets-shell">
          <aside className="gallery-sidebar" aria-label="Categories">
            <div className="category-pills" role="group" aria-label="Filter by category">
              {SHEET_CATEGORIES.slice(0, 1).map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  className={`category-pill ${category === cat.id ? 'active' : ''}`}
                  onClick={() => setCategory(cat.id)}
                >
                  <CategoryIcon id={cat.id} />
                  <span className="category-pill-label">All</span>
                  <span className="category-pill-count">{categoryCounts.get('all') ?? 0}</span>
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
                <span className="category-pill-label">{CUSTOM_TEMPLATES_CATEGORY_LABEL}</span>
                {(categoryCounts.get(CUSTOM_TEMPLATES_CATEGORY_ID) ?? 0) > 0 && (
                  <span className="category-pill-count">
                    {categoryCounts.get(CUSTOM_TEMPLATES_CATEGORY_ID)}
                  </span>
                )}
              </button>

              <div className="gallery-sidebar-divider" aria-hidden="true" />

              {orderedSidebarCategories.map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  className={`category-pill ${category === cat.id ? 'active' : ''}`}
                  onClick={() => setCategory(cat.id)}
                >
                  <CategoryIcon id={cat.id} isRemoteCustom={cat.isRemoteCustom} />
                  <span className="category-pill-label">{cat.label}</span>
                  <span className="category-pill-count">{cat.count}</span>
                </button>
              ))}

              <div className="gallery-sidebar-divider" aria-hidden="true" />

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
                <span className="category-pill-label">New Category</span>
              </button>
            </div>
          </aside>

          <div className="gallery-sheets-main">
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
                        <span>{packBusy ? 'Importing...' : 'Add Images'}</span>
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
                  Cancel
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
                  aria-label="Dismiss import error"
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
            onScroll={(e) => {
              const nextTop = e.currentTarget.scrollTop;
              const ts = e.timeStamp || performance.now();
              latestScrollTopRef.current = nextTop;
              fastThumbScheduler.notifyScroll(nextTop, ts);
              thumbScheduler.notifyScroll(nextTop, ts);
              if (sheetInfoMenu && !sheetInfoMenu.pinned) {
                clearInfoTimers();
                setSheetInfoMenu(null);
              }
            }}
          >
            <div className="gallery-inner">
              {(() => {
                const isViewingImportTarget =
                  !activeImportProgress?.targetCategoryId ||
                  category === 'all' ||
                  category === activeImportProgress.targetCategoryId;
                const pendingImportTitles =
                  activeImportProgress && !replacingSheetImage && isViewingImportTarget
                    ? activeImportProgress.pendingTitles ?? [
                        activeImportProgress.currentTitle || 'Importing Page',
                      ]
                    : [];
                const activeStageLabel =
                  activeImportProgress?.stage === 'reading'
                    ? 'Reading file...'
                    : activeImportProgress?.stage === 'tracing'
                      ? 'Tracing outlines...'
                      : activeImportProgress?.stage === 'vectorizing'
                        ? 'Vectorizing paths...'
                        : 'Preparing image...';

                if (filteredSheets.length === 0 && !showBlankCard && pendingImportTitles.length === 0) {
                  return (
                    <div className="empty-state">
                      <h3>
                        {category === CUSTOM_TEMPLATES_CATEGORY_ID && !searchQuery.trim()
                          ? 'No saved templates yet'
                          : 'No matching pages'}
                      </h3>
                      <p>
                        {category === CUSTOM_TEMPLATES_CATEGORY_ID && !searchQuery.trim()
                          ? 'Use "Import" above or "Save as Template" in the menu to add any page here.'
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
                  );
                }

                return (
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
                    {pendingImportTitles.map((title, idx) => (
                      <div
                        key={`importing-placeholder-${idx}-${title}`}
                        className="sheet-card-wrap sheet-card-importing"
                        aria-busy="true"
                      >
                        <div className="sheet-card sheet-card-importing-inner">
                          <div className="sheet-card-thumb sheet-card-importing-thumb">
                            <div className="sheet-card-importing-body">
                              <Loader2 size={24} className="gallery-btn-spin" />
                              <span className="sheet-card-importing-status">
                                {idx === 0 ? activeStageLabel : 'Waiting...'}
                              </span>
                              {idx === 0 && (
                                <button
                                  type="button"
                                  className="sheet-card-importing-cancel"
                                  onClick={handleCancelActiveImport}
                                >
                                  Cancel
                                </button>
                              )}
                            </div>
                          </div>
                          <div className="sheet-card-info">
                            <span className="sheet-card-name">{title}</span>
                          </div>
                        </div>
                      </div>
                    ))}
                  {visibleFilteredSheets.map((sheet) => (
                    <SheetCardItem
                      key={sheet.id}
                      sheet={sheet}
                      canEditSheet={deletableCustomCategoryIds.has(sheet.category)}
                      isDownloading={downloadingId === sheet.id}
                      isSheetInfoOpen={sheetInfoMenu?.sheet.id === sheet.id}
                      observeVisibility={observeSheetVisibility}
                      scheduler={
                        resolvePrecomputedSheetThumbUrl(sheet.svgUrl)
                          ? fastThumbScheduler
                          : thumbScheduler
                      }
                      onSelectSheet={handleSelectSheetWithRecency}
                      onDeleteCustomSheet={handleCardDeleteCustomSheet}
                      bindDownloadHold={bindSheetDownloadHold}
                      onInfoHoverStart={handleSheetInfoHoverStart}
                      onInfoHoverEnd={scheduleInfoClose}
                      onInfoToggle={handleToggleSheetInfoPinned}
                    />
                    ))}
                  </div>
                );
              })()}
              {visibleSheetCount < filteredSheets.length && (
                <div ref={sheetsSentinelRef} style={{ height: 32 }} aria-hidden="true" />
              )}
            </div>
          </div>
          </div>
        </div>
      )}

      {tab === 'saved' && (
        <>
          <div className="gallery-filter-bar">
            <div className="gallery-inner gallery-saved-bar">
              <div className="gallery-saved-meta">
                {typeof resolvedSavedCount === 'number' && (
                  <span className="gallery-saved-count">
                    {resolvedSavedCount} {resolvedSavedCount === 1 ? 'drawing' : 'drawings'}
                  </span>
                )}
                {storageLocation ? (
                  <div className="storage-folder-controls" ref={storageMenuRef}>
                    <button
                      ref={storageTriggerRef}
                      type="button"
                      className={`storage-folder-pill${!storageLocation.available ? ' is-unavailable' : ''}`}
                      disabled={storageBusy}
                      aria-expanded={storageMenuOpen}
                      aria-haspopup="menu"
                      title={`Storage folder: ${storageLocation.label}`}
                      onClick={() => setStorageMenuOpen((open) => !open)}
                    >
                      {storageLocation.available ? (
                        <FolderOpen size={14} />
                      ) : (
                        <AlertTriangle size={14} />
                      )}
                      <span className="storage-folder-pill-label">{storageLocation.label}</span>
                      <ChevronDown size={13} className="storage-folder-pill-caret" />
                    </button>
                    {storageLocation.isCustom && onRefreshStorage && (
                      <button
                        type="button"
                        className={`storage-refresh-btn${storageBusy ? ' is-spinning' : ''}`}
                        disabled={storageBusy}
                        title="Refresh folder"
                        aria-label="Refresh folder"
                        onClick={() => onRefreshStorage()}
                      >
                        <RefreshCw size={13} />
                      </button>
                    )}
                    {(storageLocation.pendingDownloads ?? 0) > 0 && (
                      <span className="storage-sync-note" role="status">
                        <CloudDownload size={13} />
                        <span>
                          Downloading {storageLocation.pendingDownloads} from iCloud...
                        </span>
                      </span>
                    )}
                    {storageMenuOpen && (
                      <div className="storage-folder-menu" role="menu">
                        <div className="storage-folder-menu-header">
                          <div className="storage-folder-menu-title">{storageLocation.label}</div>
                          <div className="storage-folder-menu-sub">
                            {storageLocation.available
                              ? 'Drawings save here as PNG files you can open or sync anywhere.'
                              : 'This folder is currently unavailable. Edits stay safe on this device.'}
                          </div>
                        </div>
                        {onPickStorageFolder && (
                          <button
                            type="button"
                            role="menuitem"
                            className="storage-folder-menu-item"
                            disabled={storageBusy}
                            onClick={() => {
                              const anchor = storageTriggerRef.current
                                ? getElementAnchor(storageTriggerRef.current)
                                : undefined;
                              setStorageMenuOpen(false);
                              onPickStorageFolder(anchor);
                            }}
                          >
                            <FolderOpen size={15} />
                            <span>Choose Folder...</span>
                          </button>
                        )}
                        {storageLocation.isCustom && onResetStorageFolder && (
                          <button
                            type="button"
                            role="menuitem"
                            className="storage-folder-menu-item"
                            disabled={storageBusy}
                            onClick={() => {
                              setStorageMenuOpen(false);
                              onResetStorageFolder();
                            }}
                          >
                            <RotateCcw size={15} />
                            <span>Use Default Storage</span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                ) : (
                  <span className="gallery-saved-note">
                    Saved on this device. Back up or import your drawings anytime.
                  </span>
                )}
              </div>
              <div className="gallery-saved-actions">
                <div
                  className="saved-layout-toggle"
                  role="radiogroup"
                  aria-label="My Book view"
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={savedLayout === 'grid'}
                    className={`saved-layout-btn ${savedLayout === 'grid' ? 'active' : ''}`}
                    title="Grid view"
                    aria-label="Grid view"
                    onClick={() => setSavedLayout('grid')}
                  >
                    <LayoutGrid size={14} />
                    <span>Grid</span>
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={savedLayout === 'collage'}
                    className={`saved-layout-btn ${savedLayout === 'collage' ? 'active' : ''}`}
                    title="Collage view"
                    aria-label="Collage view"
                    onClick={() => setSavedLayout('collage')}
                  >
                    <CollageIcon size={14} />
                    <span>Collage</span>
                  </button>
                </div>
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
            {storageLocation && !storageLocation.available && (
              <div className="gallery-inner storage-banner storage-banner-warn" role="alert">
                <div className="storage-banner-text">
                  <AlertTriangle size={16} />
                  <span>
                    Can&apos;t access <strong>{storageLocation.label}</strong>. Your latest edits
                    are safe on this device.
                  </span>
                </div>
                <div className="storage-banner-actions">
                  {onPickStorageFolder && (
                    <button
                      type="button"
                      className="storage-banner-btn primary"
                      disabled={storageBusy}
                      onClick={(e) => onPickStorageFolder(getElementAnchor(e.currentTarget))}
                    >
                      Reconnect Folder...
                    </button>
                  )}
                  {storageLocation.isCustom && onResetStorageFolder && (
                    <button
                      type="button"
                      className="storage-banner-btn"
                      disabled={storageBusy}
                      onClick={() => onResetStorageFolder()}
                    >
                      Use Default Storage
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
                    Copy {pendingFolderMigration.previousCount}{' '}
                    {pendingFolderMigration.previousCount === 1 ? 'drawing' : 'drawings'} from{' '}
                    <strong>{pendingFolderMigration.previousLabel}</strong> to{' '}
                    <strong>{pendingFolderMigration.targetLabel}</strong>?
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
                      {storageBusy ? 'Copying...' : 'Copy Drawings'}
                    </button>
                  )}
                  {onDismissFolderMigration && (
                    <button
                      type="button"
                      className="storage-banner-btn"
                      disabled={storageBusy}
                      onClick={() => onDismissFolderMigration()}
                    >
                      Keep Separate
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          <div
            ref={setSavedBodyEl}
            className={`gallery-body ${savedLayout === 'collage' ? 'gallery-body-collage' : ''}`}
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
                    aria-label="Loading saved drawings"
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
                  <div className="sheets-grid" aria-busy="true" aria-label="Loading saved drawings">
                    {Array.from({ length: 24 }).map((_, idx) => (
                      <div key={idx} className="sheet-card sheet-card-saved" aria-hidden="true">
                        <div className="sheet-card-thumb">
                          <div className="sheet-thumb-stage">
                            <ThumbPlaceholderGraphic />
                          </div>
                        </div>
                        <div className="sheet-card-info">
                          <span className="sheet-card-name" style={{ opacity: 0 }}>
                            Loading
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                )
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
              ) : savedLayout === 'collage' ? (
                <div
                  ref={setCollageContainerEl}
                  className="saved-collage"
                  style={{ height: savedCollageLayout.totalHeight }}
                  role="list"
                  aria-label="Saved coloring pages on refrigerator"
                >
                  {savedArtworks.map((item, idx) => {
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
                        aria-label={`Open ${artwork.sheetTitle}`}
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
                        onClick={() => onSelectSaved(artwork)}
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
                  {savedArtworks.map((item) => (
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
                    accept={TEMPLATE_IMPORT_ACCEPT}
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
                        ? `${selectedFiles.length} file${selectedFiles.length === 1 ? '' : 's'} chosen · Change`
                        : 'Choose Files'}
                    </span>
                  </button>
                  <span className="custom-pack-hint">
                    Supports images, SVG, PDF, PSD, Procreate, Krita, OpenRaster, and HEIC.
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
                {packBusy && <Loader2 size={14} className="gallery-btn-spin" />}
                <span>
                  {packBusy
                    ? activeImportProgress
                      ? formatTemplateImportProgressLabel(activeImportProgress)
                      : 'Adding...'
                    : 'Add Category'}
                </span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
