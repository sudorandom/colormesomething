import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, Clock, Download, Info, Trash2 } from 'lucide-react';
import type { SavedArtwork } from '../gen/coloring/v1/artwork_pb';
import { renderArtworkPreviewCanvasAsync } from '../lib/artworkEngine';
import { translate, useI18n } from '../lib/i18n';
import { prefetchLineArt, prepareLineArt, resolveLineArtCacheSpec } from '../lib/lineArt';
import {
  decodeAndCacheSheetThumbPair,
  getCachedSheetThumbPair,
  isThumbUrlLoaded,
  markThumbUrlLoaded,
  readPersistentThumbBlob,
  resolvePrecomputedColoredSheetThumbUrl,
  resolvePrecomputedSheetThumbUrl,
  subscribeBookThumbInvalidation,
  writePersistentThumbBlob,
  type SheetThumbPair,
  type ThumbLoadScheduler,
  type ThumbPriority,
} from '../lib/sheetThumbCache';
import {
  computeThumbnailKey,
  type SavedArtworkListItem,
} from '../lib/storage';
import type { TemplateMatchSummary } from '../lib/templateProgress';
import {
  getSheetById,
  type ColoringSheet,
} from '../types/sheets';
import type { SheetOpenOrigin } from './SheetOpenFlight';

export type VisibilityState = 'visible' | 'prefetch' | 'hidden';
export type VisibilitySubscriber = (state: VisibilityState) => void;

/**
 * Shared two-band scroll-container IntersectionObserver so hundreds of cards never spawn
 * hundreds of separate observers:
 * - Near band (`rootMargin`) marks cards `'visible'` for immediate high-priority decoding.
 * - Lookahead band (`prefetchRootMargin`) marks upcoming cards `'prefetch'` so rows further
 *   down the page warm up in the background without blocking visible thumbnails.
 */
export function useViewportLoader(
  scrollRoot: HTMLElement | null,
  options?: { continuous?: boolean; rootMargin?: string; prefetchRootMargin?: string },
) {
  const continuous = Boolean(options?.continuous);
  const rootMargin = options?.rootMargin ?? '160px 0px 320px 0px';
  const prefetchRootMargin = options?.prefetchRootMargin ?? '480px 0px 1600px 0px';
  const callbacksRef = useRef(new Map<Element, VisibilitySubscriber>());
  const visibleObserverRef = useRef<IntersectionObserver | null>(null);
  const prefetchObserverRef = useRef<IntersectionObserver | null>(null);
  const visibleSetRef = useRef(new Set<Element>());
  const prefetchSetRef = useRef(new Set<Element>());
  const lastStateRef = useRef(new Map<Element, VisibilityState>());

  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;
    const visibleSet = visibleSetRef.current;
    const prefetchSet = prefetchSetRef.current;
    const lastState = lastStateRef.current;
    visibleSet.clear();
    prefetchSet.clear();
    lastState.clear();

    const notify = (el: Element) => {
      const cb = callbacksRef.current.get(el);
      if (!cb) return;
      const next: VisibilityState = visibleSet.has(el)
        ? 'visible'
        : prefetchSet.has(el)
          ? 'prefetch'
          : 'hidden';
      if (lastState.get(el) === next) return;
      lastState.set(el, next);
      if (next !== 'hidden' || continuous) {
        cb(next);
      }
      if (!continuous && next === 'visible') {
        visibleObs.unobserve(el);
        prefetchObs.unobserve(el);
        callbacksRef.current.delete(el);
        visibleSet.delete(el);
        prefetchSet.delete(el);
        lastState.delete(el);
      }
    };

    const visibleObs = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) visibleSet.add(entry.target);
          else visibleSet.delete(entry.target);
          notify(entry.target);
        }
      },
      {
        root: scrollRoot,
        rootMargin,
        threshold: 0.01,
      },
    );

    const prefetchObs = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) prefetchSet.add(entry.target);
          else prefetchSet.delete(entry.target);
          notify(entry.target);
        }
      },
      {
        root: scrollRoot,
        rootMargin: prefetchRootMargin,
        threshold: 0.01,
      },
    );

    visibleObserverRef.current = visibleObs;
    prefetchObserverRef.current = prefetchObs;
    for (const el of callbacksRef.current.keys()) {
      visibleObs.observe(el);
      prefetchObs.observe(el);
    }
    return () => {
      visibleObs.disconnect();
      prefetchObs.disconnect();
      visibleObserverRef.current = null;
      prefetchObserverRef.current = null;
      visibleSet.clear();
      prefetchSet.clear();
      lastState.clear();
    };
  }, [scrollRoot, continuous, rootMargin, prefetchRootMargin]);

  const observe = useCallback((el: Element, cb: VisibilitySubscriber) => {
    if (typeof IntersectionObserver === 'undefined') {
      cb('visible');
      return () => {};
    }
    callbacksRef.current.set(el, cb);
    visibleObserverRef.current?.observe(el);
    prefetchObserverRef.current?.observe(el);
    return () => {
      callbacksRef.current.delete(el);
      visibleSetRef.current.delete(el);
      prefetchSetRef.current.delete(el);
      lastStateRef.current.delete(el);
      visibleObserverRef.current?.unobserve(el);
      prefetchObserverRef.current?.unobserve(el);
    };
  }, []);

  return observe;
}

export const ThumbPlaceholderGraphic: React.FC = () => (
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
const FULL_COLOR_CLIP =
  'polygon(-2% 102%, -2% 76%, -2% 50%, -2% 24%, -2% -2%, -2% -2%, 24% -2%, 50% -2%, 76% -2%, 102% -2%, 102% -2%, 102% 102%)';
const FULL_BW_CLIP =
  'polygon(102% 102%, 102% 102%, 102% 102%, 102% 102%, 102% 102%, 102% 102%, 102% 102%, 102% 102%, 102% 102%, 102% 102%, 102% 102%, 102% 102%)';

const ORGANIC_BLOOM_KEYFRAMES: Keyframe[] = [
  { clipPath: FULL_BW_CLIP, offset: 0 },
  {
    clipPath:
      'polygon(42% 102%, 38% 84%, 56% 82%, 52% 66%, 70% 62%, 66% 44%, 82% 48%, 84% 32%, 94% 30%, 96% 20%, 102% 36%, 102% 102%)',
    offset: 0.28,
  },
  {
    clipPath:
      'polygon(4% 102%, 2% 72%, 16% 56%, 8% 36%, 28% 34%, 24% 14%, 44% 18%, 56% 6%, 74% 10%, 86% -2%, 102% 4%, 102% 102%)',
    offset: 0.64,
  },
  { clipPath: FULL_COLOR_CLIP, offset: 1 },
];

const ORGANIC_RECEDE_KEYFRAMES: Keyframe[] = [
  { clipPath: FULL_COLOR_CLIP, offset: 0 },
  {
    clipPath:
      'polygon(14% 102%, 22% 82%, 8% 60%, 28% 54%, 22% 32%, 44% 38%, 48% 18%, 66% 24%, 76% 8%, 94% 16%, 102% 12%, 102% 102%)',
    offset: 0.34,
  },
  {
    clipPath:
      'polygon(56% 102%, 54% 86%, 72% 88%, 68% 72%, 76% 62%, 86% 68%, 90% 54%, 88% 44%, 96% 48%, 98% 60%, 102% 58%, 102% 102%)',
    offset: 0.68,
  },
  { clipPath: FULL_BW_CLIP, offset: 1 },
];

export const SheetThumbImg: React.FC<{
  src: string;
  alt: string;
  suggestedColors?: readonly string[];
  seedKey?: string;
  isColoredSourceFallback?: boolean;
  skipAutoColorize?: boolean;
  overrideColoredUrl?: string | null;
  showColoredPreviews?: boolean;
  isInViewport?: boolean;
  observeVisibility: (el: Element, cb: VisibilitySubscriber) => () => void;
  scheduler: ThumbLoadScheduler;
}> = React.memo(
  ({
    src,
    alt,
    suggestedColors,
    seedKey,
    isColoredSourceFallback = false,
    skipAutoColorize = false,
    overrideColoredUrl = null,
    showColoredPreviews = false,
    isInViewport = true,
    observeVisibility,
    scheduler,
  }) => {
    const holderRef = useRef<HTMLDivElement>(null);
    const bwImgRef = useRef<HTMLImageElement>(null);
    const colorImgRef = useRef<HTMLImageElement>(null);
    const colorLayerRef = useRef<HTMLDivElement>(null);
    const activeAnimRef = useRef<{ anim: Animation; forwardTarget: boolean; delayMs: number } | null>(
      null,
    );
    const { t } = useI18n();
    const precomputedBwUrl = resolvePrecomputedSheetThumbUrl(src, seedKey);
    const precomputedColorUrl = resolvePrecomputedColoredSheetThumbUrl(src, seedKey);
    const [precomputedFailedForSrc, setPrecomputedFailedForSrc] = useState<string | null>(null);
    const directPrecomputedPair: SheetThumbPair | null =
      precomputedBwUrl && precomputedColorUrl && precomputedFailedForSrc !== src
        ? { bwUrl: precomputedBwUrl, coloredUrl: precomputedColorUrl, isCssFallback: false }
        : null;

    const initialCached = directPrecomputedPair ?? getCachedSheetThumbPair(src);
    const [resolvedPair, setResolvedPair] = useState<SheetThumbPair | null>(() => initialCached);
    const directColoredRemotePair: SheetThumbPair | null =
      !directPrecomputedPair && !resolvedPair && isColoredSourceFallback && showColoredPreviews
        ? { bwUrl: '', coloredUrl: src, isCssFallback: true }
        : null;
    const effectivePair = directPrecomputedPair ?? resolvedPair ?? directColoredRemotePair;

    const [loadedBwUrl, setLoadedBwUrl] = useState<string | null>(() =>
      initialCached && isThumbUrlLoaded(initialCached.bwUrl) ? initialCached.bwUrl : null,
    );
    const [loadedColorUrl, setLoadedColorUrl] = useState<string | null>(() => {
      const initColor = overrideColoredUrl || initialCached?.coloredUrl || null;
      return initColor && isThumbUrlLoaded(initColor) ? initColor : null;
    });
    const [fitMode, setFitMode] = useState<'landscape' | 'portrait' | null>(null);
    const [failed, setFailed] = useState(false);
    const [failedOverrideUrl, setFailedOverrideUrl] = useState<string | null>(null);
    const [offscreenPrefetchReady, setOffscreenPrefetchReady] = useState<boolean>(isInViewport);
    const prevShowColoredRef = useRef(showColoredPreviews);

    // Keep off-screen overscan cards from firing <img> requests ahead of visible cards.
    // Visible cards mount immediately; off-screen cards wait briefly so visible cards finish first.
    useEffect(() => {
      if (isInViewport) {
        setOffscreenPrefetchReady(true);
        return;
      }
      setOffscreenPrefetchReady(false);
      const timer = setTimeout(() => {
        setOffscreenPrefetchReady(true);
      }, 150);
      return () => clearTimeout(timer);
    }, [isInViewport, src]);

    const activeOverride =
      overrideColoredUrl && overrideColoredUrl !== failedOverrideUrl ? overrideColoredUrl : null;
    const resolvedColorSrc = activeOverride || effectivePair?.coloredUrl || null;

    const bwLoaded = Boolean(
      effectivePair?.bwUrl &&
        (loadedBwUrl === effectivePair.bwUrl || isThumbUrlLoaded(effectivePair.bwUrl)),
    );
    const colorLoaded = Boolean(
      resolvedColorSrc &&
        (loadedColorUrl === resolvedColorSrc || isThumbUrlLoaded(resolvedColorSrc)),
    );

    const syncFitFromImg = useCallback((im: HTMLImageElement | null) => {
      if (!im || im.naturalWidth <= 0 || im.naturalHeight <= 0) return;
      const next = im.naturalWidth >= im.naturalHeight ? 'landscape' : 'portrait';
      setFitMode((prev) => (prev === next ? prev : next));
    }, []);

    useLayoutEffect(() => {
      const colorIm = colorImgRef.current;
      if (colorIm && colorIm.complete && colorIm.naturalWidth > 0 && colorIm.naturalHeight > 0) {
        syncFitFromImg(colorIm);
        if (resolvedColorSrc) {
          markThumbUrlLoaded(resolvedColorSrc);
          setLoadedColorUrl(resolvedColorSrc);
        }
      }
      const bwIm = bwImgRef.current;
      if (bwIm && bwIm.complete && bwIm.naturalWidth > 0 && bwIm.naturalHeight > 0) {
        syncFitFromImg(bwIm);
        if (effectivePair?.bwUrl) {
          markThumbUrlLoaded(effectivePair.bwUrl);
          setLoadedBwUrl(effectivePair.bwUrl);
        }
      }
    }, [effectivePair?.bwUrl, resolvedColorSrc, syncFitFromImg]);

    // Interruptible mid-flight Web Animation: hovering and unhovering smoothly blooms or
    // reverses the organic watercolor wave in mid-air from its exact current frame without snapping.
    useLayoutEffect(() => {
      if (showColoredPreviews === prevShowColoredRef.current) return;
      prevShowColoredRef.current = showColoredPreviews;

      const layer = colorLayerRef.current;
      if (!layer || typeof layer.animate !== 'function') return;
      if (
        typeof window !== 'undefined' &&
        window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
      ) {
        activeAnimRef.current?.anim.cancel();
        activeAnimRef.current = null;
        return;
      }

      const active = activeAnimRef.current;
      if (active && active.anim.playState === 'running') {
        const desiredRate = showColoredPreviews === active.forwardTarget ? 1 : -1;
        if (Math.sign(active.anim.playbackRate) !== desiredRate) {
          active.anim.playbackRate = desiredRate;
        }
        return;
      }

      active?.anim.cancel();
      const anim = layer.animate(
        showColoredPreviews ? ORGANIC_BLOOM_KEYFRAMES : ORGANIC_RECEDE_KEYFRAMES,
        {
          duration: showColoredPreviews ? 340 : 280,
          delay: 0,
          easing: 'cubic-bezier(0.25, 0.8, 0.3, 1)',
          fill: 'both',
        },
      );
      activeAnimRef.current = { anim, forwardTarget: showColoredPreviews, delayMs: 0 };
      anim.onfinish = () => {
        if (activeAnimRef.current?.anim === anim) {
          activeAnimRef.current = null;
          anim.cancel();
        }
      };
    }, [showColoredPreviews]);

    const deferRemoteColoredDecode = false;

    useEffect(() => {
      setFailed(false);
      setFitMode(null);
      prevShowColoredRef.current = showColoredPreviews;
      activeAnimRef.current?.anim.cancel();
      activeAnimRef.current = null;
      return () => {
        activeAnimRef.current?.anim.cancel();
        activeAnimRef.current = null;
      };
    }, [src]);

    useEffect(() => {
      // Fast direct path: precomputed local WebP pairs (all bundled, Pastelki, and Open Archive
      // sheets) render straight into DOM <img> elements without JS scheduler or off-DOM double-decode.
      if (precomputedBwUrl && precomputedColorUrl && precomputedFailedForSrc !== src) {
        return;
      }

      // Web-only colored remote sheets (e.g. Pokemon) render their colored image directly in
      // Colored preview mode without throttling or main-thread SVG/canvas rasterization; B&W
      // outlines are generated on demand only if the user switches to Outlines mode.
      if (deferRemoteColoredDecode) {
        return;
      }

      const cached = getCachedSheetThumbPair(src);
      if (cached) {
        setResolvedPair(cached);
        return;
      }
      setResolvedPair(null);

      const el = holderRef.current;
      if (!el) return;
      let cancelled = false;
      let done = false;
      const jobKey = `sheet:${src}`;

      const startDecode = (priority: ThumbPriority) => {
        if (cancelled || done) return;
        const quickHit = getCachedSheetThumbPair(src);
        if (quickHit) {
          done = true;
          setResolvedPair(quickHit);
          return;
        }
        scheduler.enqueue({
          key: jobKey,
          priority,
          run: async () => {
            if (cancelled || done) return;
            try {
              const pair = await decodeAndCacheSheetThumbPair(src, {
                suggestedColors,
                seedKey,
                isColoredSourceFallback,
                skipAutoColorize,
              });
              if (!cancelled) {
                done = true;
                setResolvedPair(pair);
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

      if (isInViewport) {
        startDecode('high');
      }

      const unobserve = observeVisibility(el, (state) => {
        if (done) {
          unobserve();
          return;
        }
        if (state === 'visible' && isInViewport) {
          startDecode('high');
        } else if (state === 'visible' || state === 'prefetch') {
          startDecode('low');
        } else {
          scheduler.cancel(jobKey);
        }
      });

      return () => {
        cancelled = true;
        scheduler.cancel(jobKey);
        unobserve();
      };
    }, [
      src,
      precomputedBwUrl,
      precomputedColorUrl,
      precomputedFailedForSrc,
      deferRemoteColoredDecode,
      isInViewport,
      suggestedColors,
      seedKey,
      isColoredSourceFallback,
      skipAutoColorize,
      observeVisibility,
      scheduler,
    ]);

    const useCssBwFallback = Boolean(effectivePair?.isCssFallback);
    const revealClass = showColoredPreviews ? 'is-reveal-color' : 'is-reveal-bw';
    const fitClass = fitMode === 'portrait' ? 'is-portrait' : fitMode === 'landscape' ? 'is-landscape' : '';
    const isPrimaryReady =
      showColoredPreviews && resolvedColorSrc ? colorLoaded : bwLoaded;

    const primaryUrl = showColoredPreviews && resolvedColorSrc ? resolvedColorSrc : effectivePair?.bwUrl;
    const allowImgMount =
      isInViewport || offscreenPrefetchReady || isThumbUrlLoaded(primaryUrl);

    // Decode the B&W outline layer first; mount the colored hover layer as soon as the
    // outline finishes painting (or immediately on hover) so scrolling stays fast while
    // hovering a settled card blooms instantly.
    const shouldMountColor = Boolean(
      allowImgMount &&
        resolvedColorSrc &&
        (showColoredPreviews || bwLoaded || colorLoaded),
    );
    const shouldMountBw = Boolean(
      allowImgMount &&
        effectivePair?.bwUrl &&
        (!showColoredPreviews ||
          !resolvedColorSrc ||
          colorLoaded ||
          bwLoaded),
    );
    const imgFetchPriority = isInViewport ? 'high' : 'low';
    const imgLoading = isInViewport ? 'eager' : 'lazy';

    const bwImgClass = [
      'thumb-img',
      fitClass,
      useCssBwFallback ? 'thumb-img-bw-fallback' : '',
      bwLoaded ? 'is-loaded' : '',
    ]
      .filter(Boolean)
      .join(' ');
    const colorImgClass = ['thumb-img', fitClass, colorLoaded ? 'is-loaded' : '']
      .filter(Boolean)
      .join(' ');

    return (
      <div ref={holderRef} className={`sheet-thumb-stage ${revealClass}`}>
        {failed ? (
          <span className="thumb-error-label">{t('gallery.offline')}</span>
        ) : (
          <>
            {!isPrimaryReady && <ThumbPlaceholderGraphic />}
            {effectivePair && (
              <>
                {shouldMountBw && (
                  <div className="thumb-layer thumb-layer-bw">
                    <img
                      ref={bwImgRef}
                      src={effectivePair.bwUrl}
                      alt={alt}
                      loading={imgLoading}
                      fetchPriority={showColoredPreviews ? 'low' : imgFetchPriority}
                      decoding="async"
                      draggable={false}
                      onLoad={(e) => {
                        syncFitFromImg(e.currentTarget);
                        markThumbUrlLoaded(effectivePair.bwUrl);
                        setLoadedBwUrl(effectivePair.bwUrl);
                      }}
                      onError={() => {
                        if (directPrecomputedPair) {
                          setPrecomputedFailedForSrc(src);
                        } else {
                          setFailed(true);
                        }
                      }}
                      className={bwImgClass}
                    />
                  </div>
                )}
                {shouldMountColor && resolvedColorSrc && (
                  <div ref={colorLayerRef} className="thumb-layer thumb-layer-color">
                    <img
                      ref={colorImgRef}
                      src={resolvedColorSrc}
                      alt={shouldMountBw ? '' : alt}
                      aria-hidden={shouldMountBw ? 'true' : undefined}
                      loading={imgLoading}
                      fetchPriority={showColoredPreviews ? imgFetchPriority : 'low'}
                      decoding="async"
                      draggable={false}
                      onLoad={(e) => {
                        syncFitFromImg(e.currentTarget);
                        markThumbUrlLoaded(resolvedColorSrc);
                        setLoadedColorUrl(resolvedColorSrc);
                      }}
                      onError={() => {
                        if (activeOverride) {
                          setFailedOverrideUrl(activeOverride);
                        } else if (directPrecomputedPair) {
                          setPrecomputedFailedForSrc(src);
                        } else if (directColoredRemotePair) {
                          setFailed(true);
                        }
                      }}
                      className={colorImgClass}
                    />
                  </div>
                )}
              </>
            )}
          </>
        )}
      </div>
    );
  },
);

interface SheetCardItemProps {
  sheet: ColoringSheet;
  canEditSheet: boolean;
  isDownloading: boolean;
  isSheetInfoOpen: boolean;
  isInViewport: boolean;
  isTouchPeeking?: boolean;
  userMatch?: TemplateMatchSummary;
  dailyDateLabel?: string;
  isTodayDaily?: boolean;
  observeVisibility: (el: Element, cb: VisibilitySubscriber) => () => void;
  scheduler: ThumbLoadScheduler;
  onSelectSheet: (sheet: ColoringSheet, origin?: SheetOpenOrigin) => void;
  onDeleteCustomSheet: (sheet: ColoringSheet) => void;
  bindDownloadHold: (sheet: ColoringSheet) => Record<string, unknown>;
  onInfoHoverStart: (sheet: ColoringSheet, el: HTMLElement, x: number, y: number) => void;
  onInfoHoverEnd: () => void;
  onInfoToggle: (sheet: ColoringSheet, e: React.MouseEvent<HTMLButtonElement>) => void;
}

export const SheetCardItem: React.FC<SheetCardItemProps> = React.memo(
  ({
    sheet,
    canEditSheet,
    isDownloading,
    isSheetInfoOpen,
    isInViewport,
    isTouchPeeking = false,
    userMatch,
    dailyDateLabel,
    isTodayDaily,
    observeVisibility,
    scheduler,
    onSelectSheet,
    onDeleteCustomSheet,
    bindDownloadHold,
    onInfoHoverStart,
    onInfoHoverEnd,
    onInfoToggle,
  }) => {
    const { t } = useI18n();
    const thumbBoxRef = useRef<HTMLDivElement>(null);
    const [isHovered, setIsHovered] = useState(false);
    const isColorRevealed = isHovered || isTouchPeeking;
    const isPublicCatalogSheet = !canEditSheet && !sheet.baseSheet && !sheet.inlineSvg;
    const completedThumbUrl = userMatch?.bestCompletedItem?.thumbnailDataUrl ?? null;

    const captureCardOrigin = (): SheetOpenOrigin | undefined => {
      const box = thumbBoxRef.current;
      if (!box) return undefined;
      const r = box.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return undefined;

      const precomputedBw = resolvePrecomputedSheetThumbUrl(sheet.svgUrl, sheet.id);
      const precomputedColor = resolvePrecomputedColoredSheetThumbUrl(sheet.svgUrl, sheet.id);
      const cachedPair = getCachedSheetThumbPair(sheet.svgUrl);
      const bwImg = box.querySelector<HTMLImageElement>('.thumb-layer-bw img');
      const colorImg = box.querySelector<HTMLImageElement>('.thumb-layer-color img');

      const bwUrl =
        precomputedBw ??
        cachedPair?.bwUrl ??
        bwImg?.currentSrc ??
        bwImg?.src ??
        sheet.svgUrl ??
        null;
      const visibleColorUrl = isColorRevealed
        ? completedThumbUrl ??
          precomputedColor ??
          cachedPair?.coloredUrl ??
          colorImg?.currentSrc ??
          colorImg?.src ??
          null
        : null;
      const refImg = bwImg?.naturalWidth ? bwImg : colorImg?.naturalWidth ? colorImg : null;
      const aspectRatio =
        refImg && refImg.naturalWidth > 0 && refImg.naturalHeight > 0
          ? refImg.naturalWidth / refImg.naturalHeight
          : undefined;
      const isBwFallback = !precomputedBw && !cachedPair?.bwUrl && sheet.category === 'pokemon';

      return {
        rect: { left: r.left, top: r.top, width: r.width, height: r.height },
        imageUrl: bwUrl,
        startImageUrl: visibleColorUrl,
        aspectRatio,
        borderRadius: 12,
        isBwFallback,
      };
    };

    const warmUpSheet = () => {
      prefetchLineArt(
        resolveLineArtCacheSpec({
          sheetId: sheet.id,
          sheetBaseSheet: sheet.baseSheet,
          sheetSvgUrl: sheet.svgUrl,
          sheetInlineSvg: sheet.inlineSvg,
          cropPreset: sheet.cropPreset,
        }),
      );
    };

    const cardBody = (
      <>
        <div ref={thumbBoxRef} className="sheet-card-thumb">
          <SheetThumbImg
            src={sheet.svgUrl}
            alt={sheet.title}
            suggestedColors={sheet.suggestedColors}
            seedKey={sheet.id}
            isColoredSourceFallback={sheet.category === 'pokemon'}
            skipAutoColorize={!isPublicCatalogSheet}
            overrideColoredUrl={completedThumbUrl}
            showColoredPreviews={isColorRevealed}
            isInViewport={isInViewport}
            observeVisibility={observeVisibility}
            scheduler={scheduler}
          />
          {userMatch && (
            <span
              className={`sheet-card-status-badge ${
                userMatch.status === 'completed' ? 'is-completed' : 'is-in-progress'
              }`}
              title={
                userMatch.status === 'completed'
                  ? userMatch.completedCount > 1
                    ? t('gallery.badgeCompletedCount', { count: userMatch.completedCount })
                    : t('gallery.statusCompleted')
                  : t('gallery.statusInProgress')
              }
              aria-label={
                userMatch.status === 'completed'
                  ? t('gallery.statusCompleted')
                  : t('gallery.statusInProgress')
              }
            >
              {userMatch.status === 'completed' ? (
                <>
                  <Check size={12} strokeWidth={3} aria-hidden="true" />
                  {userMatch.completedCount > 1 && (
                    <span className="sheet-card-status-count">&times;{userMatch.completedCount}</span>
                  )}
                </>
              ) : (
                <Clock size={12} strokeWidth={2.5} aria-hidden="true" />
              )}
            </span>
          )}
          {(dailyDateLabel || isTodayDaily) && (
            <span className={`sheet-card-daily-tag${isTodayDaily ? ' is-today' : ''}`}>
              {isTodayDaily ? t('gallery.dailyTodayBadge') : dailyDateLabel}
            </span>
          )}
        </div>
        <div className="sheet-card-info">
          <span className="sheet-card-name">{sheet.title}</span>
        </div>
      </>
    );
    return (
    <div
      data-sheet-peek-id={sheet.id}
      className={`sheet-card-wrap${isTodayDaily ? ' is-today-daily' : ''}${
        isTouchPeeking ? ' is-touch-peeking' : ''
      }`}
      onPointerEnter={(e) => {
        if (e.pointerType !== 'touch') setIsHovered(true);
      }}
      onPointerLeave={() => setIsHovered(false)}
      onFocus={(e) => {
        if (e.target.matches(':focus-visible')) setIsHovered(true);
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setIsHovered(false);
        }
      }}
    >
      {isPublicCatalogSheet ? (
        <a
          href={`/sheet/${encodeURIComponent(sheet.id)}`}
          className={`sheet-card${isTodayDaily ? ' is-today-daily' : ''}`}
          onPointerDown={warmUpSheet}
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
            e.preventDefault();
            onSelectSheet(sheet, captureCardOrigin());
          }}
        >
          {cardBody}
        </a>
      ) : (
        <button
          type="button"
          className={`sheet-card${isTodayDaily ? ' is-today-daily' : ''}`}
          onPointerDown={warmUpSheet}
          onClick={() => onSelectSheet(sheet, captureCardOrigin())}
        >
          {cardBody}
        </button>
      )}
      <div className="sheet-card-corner-actions">
        {canEditSheet && (
          <button
            type="button"
            className="sheet-card-action-btn sheet-card-delete-btn"
            aria-label={t('gallery.deleteItem', { title: sheet.title })}
            title={t('gallery.deleteItem', { title: sheet.title })}
            onClick={() => onDeleteCustomSheet(sheet)}
          >
            <Trash2 size={14} />
          </button>
        )}
        <button
          type="button"
          className="sheet-card-action-btn"
          disabled={isDownloading}
          aria-label={t('gallery.downloadItem', { title: sheet.title })}
          title={t('gallery.downloadHint')}
          {...(bindDownloadHold(sheet) as React.ButtonHTMLAttributes<HTMLButtonElement>)}
        >
          <Download size={13} />
        </button>
        <button
          type="button"
          className={`sheet-card-action-btn sheet-card-info-btn ${isSheetInfoOpen ? 'active' : ''}`}
          aria-label={t('gallery.detailsItem', { title: sheet.title })}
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
    );
  },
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
const inFlightTrimLoads = new Map<string, Promise<string | null>>();
const mountedThumbUrlRefs = new Map<string, number>();
const deferredRevokeUrls = new Set<string>();
const MAX_TRIMMED_THUMB_CACHE = 160;
const MAX_TRIM_SCAN_DIM = 256;
const MAX_BOOK_THUMB_DIM = 720;

subscribeBookThumbInvalidation((artworkId) => {
  const prefix = `${artworkId}:`;
  for (const [key, entry] of Array.from(trimmedThumbCache.entries())) {
    if (key === artworkId || key.startsWith(prefix)) {
      trimmedThumbCache.delete(key);
      if (entry.isObjectUrl && typeof URL !== 'undefined') {
        if ((mountedThumbUrlRefs.get(entry.url) ?? 0) > 0) {
          deferredRevokeUrls.add(entry.url);
        } else {
          URL.revokeObjectURL(entry.url);
        }
      }
    }
  }
  for (const key of Array.from(inFlightTrimLoads.keys())) {
    if (key === artworkId || key.startsWith(prefix)) {
      inFlightTrimLoads.delete(key);
    }
  }
});

function acquireMountedThumbUrl(url: string | null): void {
  if (!url || !url.startsWith('blob:')) return;
  mountedThumbUrlRefs.set(url, (mountedThumbUrlRefs.get(url) ?? 0) + 1);
}

function releaseMountedThumbUrl(url: string | null): void {
  if (!url || !url.startsWith('blob:')) return;
  const next = (mountedThumbUrlRefs.get(url) ?? 0) - 1;
  if (next > 0) {
    mountedThumbUrlRefs.set(url, next);
    return;
  }
  mountedThumbUrlRefs.delete(url);
  if (deferredRevokeUrls.delete(url) && typeof URL !== 'undefined') {
    URL.revokeObjectURL(url);
  }
}

function getCachedTrimmedThumb(cacheKey: string): string | null {
  const hit = trimmedThumbCache.get(cacheKey);
  if (!hit) return null;
  trimmedThumbCache.delete(cacheKey);
  trimmedThumbCache.set(cacheKey, hit);
  return hit.url;
}

function setCachedTrimmedThumb(cacheKey: string, entry: TrimmedThumbEntry): string {
  const existing = trimmedThumbCache.get(cacheKey);
  if (existing) {
    // Never revoke an existing live object URL that an <img> may already be rendering
    if (entry.isObjectUrl && entry.url !== existing.url && typeof URL !== 'undefined') {
      URL.revokeObjectURL(entry.url);
    }
    trimmedThumbCache.delete(cacheKey);
    trimmedThumbCache.set(cacheKey, existing);
    return existing.url;
  }
  trimmedThumbCache.set(cacheKey, entry);
  while (trimmedThumbCache.size > MAX_TRIMMED_THUMB_CACHE) {
    const oldestKey = trimmedThumbCache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldest = trimmedThumbCache.get(oldestKey);
    trimmedThumbCache.delete(oldestKey);
    if (oldest?.isObjectUrl && typeof URL !== 'undefined') {
      if ((mountedThumbUrlRefs.get(oldest.url) ?? 0) > 0) {
        // Still bound to a mounted <img>; defer revocation until the last card unmounts
        deferredRevokeUrls.add(oldest.url);
      } else {
        URL.revokeObjectURL(oldest.url);
      }
    }
  }
  return entry.url;
}

async function canvasToThumbEntry(
  canvas: HTMLCanvasElement,
  fallbackSrc: string,
): Promise<{ entry: TrimmedThumbEntry; blob: Blob | null }> {
  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.9);
    });
    if (blob && blob.size > 0) {
      return { entry: { url: URL.createObjectURL(blob), isObjectUrl: true }, blob };
    }
  }
  try {
    return { entry: { url: canvas.toDataURL('image/jpeg', 0.9), isObjectUrl: false }, blob: null };
  } catch {
    return { entry: { url: fallbackSrc, isObjectUrl: false }, blob: null };
  }
}

async function trimImageDataUrl(src: string, persistentKey: string): Promise<string | null> {
  const cacheKey = persistentKey || src;
  const cached = getCachedTrimmedThumb(cacheKey);
  if (cached) return cached;

  const existingFlight = inFlightTrimLoads.get(cacheKey);
  if (existingFlight) return existingFlight;

  const task = (async (): Promise<string | null> => {
    // Check persistent Cache Storage using stable content key (not ephemeral blob: UUIDs)
    if (persistentKey && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      const persisted = await readPersistentThumbBlob('book', persistentKey);
      if (persisted) {
        const blobUrl = URL.createObjectURL(persisted);
        return setCachedTrimmedThumb(cacheKey, { url: blobUrl, isObjectUrl: true });
      }
    }

    return new Promise<string | null>((resolve) => {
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
              // Project the detected crop box onto the full-resolution source image so Retina iPad
              // My Book cards stay sharp instead of cropping from the tiny 256px scan canvas.
              const srcX = Math.max(0, Math.min(natW - 1, Math.round((rect.sx / w) * natW)));
              const srcY = Math.max(0, Math.min(natH - 1, Math.round((rect.sy / h) * natH)));
              const srcW = Math.max(1, Math.min(natW - srcX, Math.round((rect.sw / w) * natW)));
              const srcH = Math.max(1, Math.min(natH - srcY, Math.round((rect.sh / h) * natH)));
              const outScale = Math.min(1, MAX_BOOK_THUMB_DIM / Math.max(srcW, srcH));
              const outW = Math.max(1, Math.round(srcW * outScale));
              const outH = Math.max(1, Math.round(srcH * outScale));

              const outCanvas = document.createElement('canvas');
              outCanvas.width = outW;
              outCanvas.height = outH;
              const outCtx = outCanvas.getContext('2d', { alpha: false });
              if (outCtx) {
                outCtx.fillStyle = '#FFFFFF';
                outCtx.fillRect(0, 0, outW, outH);
                outCtx.imageSmoothingEnabled = true;
                outCtx.imageSmoothingQuality = 'high';
                outCtx.drawImage(img, srcX, srcY, srcW, srcH, 0, 0, outW, outH);
                const res = await canvasToThumbEntry(outCanvas, src);
                entry = res.entry;
                persistBlob = res.blob;
              }
              outCanvas.width = 0;
              outCanvas.height = 0;
            } else if (Math.max(natW, natH) > MAX_BOOK_THUMB_DIM) {
              // Even without cropping, cap large PNGs to a Retina-sharp 720px JPEG for fast GPU scrolling
              const outScale = MAX_BOOK_THUMB_DIM / Math.max(natW, natH);
              const outW = Math.max(1, Math.round(natW * outScale));
              const outH = Math.max(1, Math.round(natH * outScale));
              const outCanvas = document.createElement('canvas');
              outCanvas.width = outW;
              outCanvas.height = outH;
              const outCtx = outCanvas.getContext('2d', { alpha: false });
              if (outCtx) {
                outCtx.fillStyle = '#FFFFFF';
                outCtx.fillRect(0, 0, outW, outH);
                outCtx.imageSmoothingEnabled = true;
                outCtx.imageSmoothingQuality = 'high';
                outCtx.drawImage(img, 0, 0, outW, outH);
                const res = await canvasToThumbEntry(outCanvas, src);
                entry = res.entry;
                persistBlob = res.blob;
              }
              outCanvas.width = 0;
              outCanvas.height = 0;
            }
            scanCanvas.width = 0;
            scanCanvas.height = 0;
            // Never cache an unowned external blob: URL under a stable content key;
            // if pngStore later revokes it, returning it from cache would break <img>.
            const isUnownedBlob = !entry.isObjectUrl && entry.url.startsWith('blob:');
            const resolvedUrl = isUnownedBlob
              ? entry.url
              : setCachedTrimmedThumb(cacheKey, entry);
            if (persistBlob && persistentKey) {
              void writePersistentThumbBlob('book', persistentKey, persistBlob);
            }
            resolve(resolvedUrl);
          } catch {
            resolve(src);
          }
        })();
      };
      img.onerror = () => resolve(null);
      img.src = src;
    });
  })();

  inFlightTrimLoads.set(cacheKey, task);
  void task.finally(() => {
    if (inFlightTrimLoads.get(cacheKey) === task) {
      inFlightTrimLoads.delete(cacheKey);
    }
  });
  return task;
}

export const SavedArtworkThumb: React.FC<{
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
    const artworkRef = useRef(artwork);
    artworkRef.current = artwork;
    const artworkThumbKey = `${artwork.id}:${computeThumbnailKey(artwork)}`;
    const [generatedUrl, setGeneratedUrl] = useState<string | null>(null);
    const [brokenProvidedUrl, setBrokenProvidedUrl] = useState<string | null>(null);
    const activeProvidedUrl =
      thumbnailDataUrl && thumbnailDataUrl !== brokenProvidedUrl ? thumbnailDataUrl : undefined;
    const rawSourceUrl = activeProvidedUrl ?? generatedUrl;
    const trimCacheKey = rawSourceUrl ? artworkThumbKey : '';
    const cachedTrimmed =
      trimWhitespace && trimCacheKey ? getCachedTrimmedThumb(trimCacheKey) : null;
    const [trimmedUrl, setTrimmedUrl] = useState<string | null>(() => cachedTrimmed);
    const [failed, setFailed] = useState(false);
    const [imgLoaded, setImgLoaded] = useState<boolean>(() => Boolean(cachedTrimmed));

    const displayUrl = trimWhitespace ? trimmedUrl : rawSourceUrl;

    useEffect(() => {
      setGeneratedUrl(null);
      setFailed(false);
    }, [artwork.id, artworkThumbKey]);

    useEffect(() => {
      if (rawSourceUrl) {
        setFailed(false);
      }
      if (trimWhitespace && trimCacheKey) {
        const hit = getCachedTrimmedThumb(trimCacheKey);
        if (hit) {
          setTrimmedUrl(hit);
          setImgLoaded(true);
          return;
        }
      }
      setTrimmedUrl(null);
      setImgLoaded(false);
    }, [trimWhitespace, trimCacheKey, rawSourceUrl]);

    useEffect(() => {
      acquireMountedThumbUrl(trimmedUrl);
      return () => releaseMountedThumbUrl(trimmedUrl);
    }, [trimmedUrl]);

    useEffect(() => {
      // Already ready from cache (or untrimmed image already available)
      if (rawSourceUrl && (!trimWhitespace || getCachedTrimmedThumb(trimCacheKey))) {
        return;
      }
      const el = holderRef.current;
      if (!el) return;

      let cancelled = false;
      let done = false;
      let activeAbort: AbortController | null = null;
      const jobKey = `saved:${artwork.id}:${artworkThumbKey}:${rawSourceUrl ? 'trim' : 'render'}`;

      const enqueueWork = (priority: ThumbPriority) => {
        if (cancelled || done) return;
        if (rawSourceUrl && trimWhitespace) {
          const hit = getCachedTrimmedThumb(trimCacheKey);
          if (hit) {
            done = true;
            setTrimmedUrl(hit);
            setImgLoaded(true);
            return;
          }
          scheduler.enqueue({
            key: jobKey,
            priority,
            run: async () => {
              if (cancelled || done) return;
              const result = await trimImageDataUrl(rawSourceUrl, artworkThumbKey);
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

        // No provided image URL yet: lazily replay artwork strokes into a Retina-sharp 720px thumbnail
        scheduler.enqueue({
          key: jobKey,
          priority,
          run: async () => {
            if (cancelled || done) return;
            const currentArtwork = artworkRef.current;
            const abortController = new AbortController();
            activeAbort = abortController;
            try {
              const sheet =
                getSheetById(currentArtwork.sheetId) ?? sheetLookup.get(currentArtwork.sheetId);
              const spec = resolveLineArtCacheSpec({
                sheetId: currentArtwork.sheetId,
                baseSheet: currentArtwork.baseSheet,
                sheetBaseSheet: sheet?.baseSheet,
                customSheetSvg: currentArtwork.customSheetSvg,
                sheetSvgUrl: sheet?.svgUrl,
                sheetInlineSvg: sheet?.inlineSvg,
                cropPreset: sheet?.cropPreset,
                traceMode: currentArtwork.traceMode,
              });
              const lineArt = await prepareLineArt(spec.cacheKey, spec.source);
              if (cancelled) return;
              const thumbCanvas = await renderArtworkPreviewCanvasAsync(
                lineArt,
                currentArtwork.operations,
                currentArtwork.cursor,
                MAX_BOOK_THUMB_DIM,
                currentArtwork.traceMode,
                {
                  maskKey: spec.cacheKey,
                  signal: abortController.signal,
                },
              );
              if (cancelled || !thumbCanvas) {
                if (thumbCanvas) {
                  thumbCanvas.width = 0;
                  thumbCanvas.height = 0;
                }
                return;
              }
              const dataUrl = thumbCanvas.toDataURL('image/jpeg', 0.9);
              thumbCanvas.width = 0;
              thumbCanvas.height = 0;
              done = true;
              setGeneratedUrl(dataUrl);
              onCacheThumbnail(currentArtwork.id, computeThumbnailKey(currentArtwork), dataUrl);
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

      const unobserve = observeVisibility(el, (state) => {
        if (done) {
          unobserve();
          return;
        }
        if (state === 'visible') {
          enqueueWork('high');
        } else if (state === 'prefetch') {
          enqueueWork('low');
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
      artwork.id,
      artwork.sheetId,
      artwork.baseSheet,
      artwork.customSheetSvg,
      artworkThumbKey,
      trimCacheKey,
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
        <span style={{ fontSize: '0.8rem', color: 'var(--ink-subtle)' }}>
          {translate('gallery.previewUnavailable')}
        </span>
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
  onSelectSaved: (artwork: SavedArtwork, origin?: SheetOpenOrigin) => void;
  onDeleteSavedCard: (artworkId: string) => void;
  bindDownloadHold: (item: SavedArtworkListItem) => Record<string, unknown>;
  onInfoHoverStart: (item: SavedArtworkListItem, el: HTMLElement, x: number, y: number) => void;
  onInfoHoverEnd: () => void;
  onInfoToggle: (item: SavedArtworkListItem, e: React.MouseEvent<HTMLButtonElement>) => void;
  onCacheThumbnail: (id: string, thumbnailKey: string, dataUrl: string) => void;
}

export const SavedGridCardItem: React.FC<SavedGridCardItemProps> = React.memo(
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
    const { t } = useI18n();
    const thumbBoxRef = useRef<HTMLDivElement>(null);
    const { artwork, thumbnailDataUrl } = item;

    const captureSavedOrigin = (): SheetOpenOrigin | undefined => {
      const box = thumbBoxRef.current;
      if (!box) return undefined;
      const r = box.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return undefined;
      const renderedImg = box.querySelector<HTMLImageElement>('img');
      const imageUrl =
        item.pngPreviewUrl ||
        thumbnailDataUrl ||
        renderedImg?.currentSrc ||
        renderedImg?.src ||
        null;
      const aspectRatio =
        item.imageWidth && item.imageHeight
          ? item.imageWidth / item.imageHeight
          : renderedImg && renderedImg.naturalWidth > 0 && renderedImg.naturalHeight > 0
            ? renderedImg.naturalWidth / renderedImg.naturalHeight
            : undefined;
      return {
        rect: { left: r.left, top: r.top, width: r.width, height: r.height },
        imageUrl,
        aspectRatio,
        borderRadius: 12,
      };
    };

    const warmUpSavedSheet = () => {
      const sheet = sheetLookup.get(artwork.sheetId) ?? getSheetById(artwork.sheetId, { includeScheduled: true });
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
    };

    return (
      <div className="sheet-card-wrap">
        <button
          type="button"
          className={`sheet-card sheet-card-saved ${isCurrent ? 'sheet-card-current' : ''}`}
          onPointerDown={warmUpSavedSheet}
          onClick={() => onSelectSaved(artwork, captureSavedOrigin())}
        >
          <div ref={thumbBoxRef} className="sheet-card-thumb">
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
            aria-label={t('gallery.deleteItem', { title: artwork.sheetTitle })}
            title={t('gallery.deleteItem', { title: artwork.sheetTitle })}
            onClick={() => onDeleteSavedCard(artwork.id)}
          >
            <Trash2 size={14} />
          </button>
          <button
            type="button"
            className="sheet-card-action-btn"
            disabled={isDownloading}
            aria-label={t('gallery.downloadItem', { title: artwork.sheetTitle })}
            title={t('gallery.downloadHint')}
            {...(bindDownloadHold(item) as React.ButtonHTMLAttributes<HTMLButtonElement>)}
          >
            <Download size={13} />
          </button>
          <button
            type="button"
            className={`sheet-card-action-btn sheet-card-info-btn ${isInfoOpen ? 'active' : ''}`}
            aria-label={t('gallery.detailsItem', { title: artwork.sheetTitle })}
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
