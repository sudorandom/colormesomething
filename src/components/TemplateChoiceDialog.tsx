import React, { useCallback, useEffect, useRef } from 'react';
import { Check, Clock, FilePlus2, X } from 'lucide-react';
import type { SavedArtwork } from '../gen/coloring/v1/artwork_pb';
import { formatLocalizedNumber, useI18n } from '../lib/i18n';
import { prefetchLineArt, resolveLineArtCacheSpec } from '../lib/lineArt';
import {
  getCachedSheetThumbPair,
  resolvePrecomputedSheetThumbUrl,
  type ThumbLoadScheduler,
} from '../lib/sheetThumbCache';
import { countArtworkOps, type SavedArtworkListItem } from '../lib/storage';
import {
  resolveArtworkCompletionState,
  type TemplateMatchSummary,
} from '../lib/templateProgress';
import type { ColoringSheet } from '../types/sheets';
import { formatRelativeTime } from './ArtworkInfoPopover';
import { SavedArtworkThumb, type VisibilitySubscriber } from './GalleryCards';
import type { SheetOpenOrigin } from './SheetOpenFlight';

export interface TemplateChoiceDialogProps {
  sheet: ColoringSheet;
  match: TemplateMatchSummary;
  sheetLookup: Map<string, ColoringSheet>;
  observeVisibility: (el: Element, cb: VisibilitySubscriber) => () => void;
  scheduler: ThumbLoadScheduler;
  onCacheThumbnail: (id: string, thumbnailKey: string, dataUrl: string) => void;
  onContinue: (artwork: SavedArtwork, origin?: SheetOpenOrigin) => void;
  onStartFresh: (origin?: SheetOpenOrigin) => void;
  onCancel: () => void;
}

export const TemplateChoiceDialog: React.FC<TemplateChoiceDialogProps> = ({
  sheet,
  match,
  sheetLookup,
  observeVisibility: _observeVisibility,
  scheduler,
  onCacheThumbnail,
  onContinue,
  onStartFresh,
  onCancel,
}) => {
  const { t, tPlural, locale } = useI18n();
  const latestCardRef = useRef<HTMLButtonElement | null>(null);

  // The modal backdrop is mounted outside the gallery scroll container, so a
  // scroll-rooted IntersectionObserver never fires for it; treat as immediately visible.
  const observeModalPreview = useCallback((_el: Element, cb: VisibilitySubscriber) => {
    cb('visible');
    return () => {};
  }, []);

  const precomputedBwUrl = resolvePrecomputedSheetThumbUrl(sheet.svgUrl, sheet.id);
  const cachedPair = getCachedSheetThumbPair(sheet.svgUrl);
  const freshLineworkUrl = precomputedBwUrl ?? cachedPair?.bwUrl ?? sheet.svgUrl;
  const freshUsesBwFilter =
    !precomputedBwUrl && !cachedPair?.bwUrl && sheet.category === 'pokemon';

  const captureFreshOrigin = (cardEl: HTMLButtonElement): SheetOpenOrigin | undefined => {
    const box = cardEl.querySelector<HTMLElement>('.template-choice-option-thumb');
    if (!box) return undefined;
    const r = box.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return undefined;
    const im = box.querySelector<HTMLImageElement>('img');
    const aspectRatio =
      im && im.naturalWidth > 0 && im.naturalHeight > 0
        ? im.naturalWidth / im.naturalHeight
        : undefined;
    return {
      rect: { left: r.left, top: r.top, width: r.width, height: r.height },
      imageUrl: freshLineworkUrl || null,
      aspectRatio,
      borderRadius: 12,
      isBwFallback: freshUsesBwFilter,
    };
  };

  const captureSavedOrigin = (
    cardEl: HTMLButtonElement,
    item: SavedArtworkListItem,
  ): SheetOpenOrigin | undefined => {
    const box = cardEl.querySelector<HTMLElement>('.template-choice-option-thumb');
    if (!box) return undefined;
    const r = box.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return undefined;
    const renderedImg = box.querySelector<HTMLImageElement>('img');
    const savedImageUrl =
      item.pngPreviewUrl ||
      item.thumbnailDataUrl ||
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
      imageUrl: savedImageUrl,
      aspectRatio,
      borderRadius: 12,
    };
  };

  useEffect(() => {
    latestCardRef.current?.focus();
    prefetchLineArt(
      resolveLineArtCacheSpec({
        sheetId: sheet.id,
        sheetBaseSheet: sheet.baseSheet,
        sheetSvgUrl: sheet.svgUrl,
        sheetInlineSvg: sheet.inlineSvg,
        cropPreset: sheet.cropPreset,
      }),
    );
  }, [sheet]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onCancel]);

  return (
    <div
      className="category-modal-backdrop confirm-dialog-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="template-choice-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onCancel();
        }
      }}
    >
      <div className="category-modal template-choice-card">
        <div className="category-modal-header confirm-dialog-header">
          <h3 id="template-choice-title">{sheet.title}</h3>
          <button
            type="button"
            className="icon-btn"
            aria-label={t('common.close')}
            onClick={onCancel}
          >
            <X size={18} />
          </button>
        </div>

        <div
          className="template-choice-strip"
          role="list"
          aria-label={t('gallery.templateChoiceVersionsAria')}
        >
          <button
            type="button"
            role="listitem"
            className="template-choice-option is-fresh"
            onClick={(e) => onStartFresh(captureFreshOrigin(e.currentTarget))}
          >
            <div className="template-choice-option-thumb">
              {freshLineworkUrl && (
                <img
                  src={freshLineworkUrl}
                  alt={sheet.title}
                  className={freshUsesBwFilter ? 'thumb-img-bw-fallback' : undefined}
                  draggable={false}
                />
              )}
              <span className="template-choice-option-badge is-fresh" aria-hidden="true">
                <FilePlus2 size={12} strokeWidth={2.4} />
              </span>
            </div>
            <div className="template-choice-option-copy">
              <span className="template-choice-option-label">{t('gallery.startFreshCopy')}</span>
            </div>
          </button>

          {match.items.map((item, idx) => {
            const st = resolveArtworkCompletionState(item.artwork);
            const { strokes, fills } = countArtworkOps(item.artwork);
            const updatedMs = item.artwork.updatedAtMs || item.artwork.createdAtMs;
            const customTitle =
              item.artwork.sheetTitle &&
              item.artwork.sheetTitle.trim() !== sheet.title.trim()
                ? item.artwork.sheetTitle.trim()
                : null;
            return (
              <button
                key={item.artwork.id}
                ref={idx === 0 ? latestCardRef : undefined}
                type="button"
                role="listitem"
                className="template-choice-option is-saved"
                onClick={(e) =>
                  onContinue(item.artwork, captureSavedOrigin(e.currentTarget, item))
                }
              >
                <div className="template-choice-option-thumb">
                  <SavedArtworkThumb
                    artwork={item.artwork}
                    thumbnailDataUrl={item.thumbnailDataUrl}
                    sheetLookup={sheetLookup}
                    observeVisibility={observeModalPreview}
                    scheduler={scheduler}
                    onCacheThumbnail={onCacheThumbnail}
                    trimWhitespace
                  />
                  <span
                    className={`template-choice-option-badge ${
                      st === 'completed' ? 'is-completed' : 'is-in-progress'
                    }`}
                    title={
                      st === 'completed'
                        ? t('gallery.statusCompleted')
                        : t('gallery.statusInProgress')
                    }
                    aria-label={
                      st === 'completed'
                        ? t('gallery.statusCompleted')
                        : t('gallery.statusInProgress')
                    }
                  >
                    {st === 'completed' ? (
                      <Check size={12} strokeWidth={2.9} aria-hidden="true" />
                    ) : (
                      <Clock size={12} strokeWidth={2.4} aria-hidden="true" />
                    )}
                  </span>
                </div>
                <div className="template-choice-option-copy">
                  <div className="template-choice-option-top">
                    <span className="template-choice-option-label">
                      {customTitle ??
                        (st === 'completed'
                          ? t('gallery.statusCompleted')
                          : t('gallery.statusInProgress'))}
                    </span>
                    <span className="template-choice-updated">
                      {formatRelativeTime(updatedMs)}
                    </span>
                  </div>
                  <span className="template-choice-option-sub">
                    {t('gallery.templateChoiceBody', {
                      strokes: formatLocalizedNumber(strokes, locale),
                      strokesLabel: tPlural('info.stroke', strokes),
                      fills: formatLocalizedNumber(fills, locale),
                      fillsLabel: tPlural('info.fill', fills),
                    })}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
