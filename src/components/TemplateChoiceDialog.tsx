import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Clock, FilePlus2, Play, X } from 'lucide-react';
import type { SavedArtwork } from '../gen/coloring/v1/artwork_pb';
import { formatLocalizedNumber, useI18n } from '../lib/i18n';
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
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [previewIntent, setPreviewIntent] = useState<'continue' | 'fresh'>('continue');
  const continueBtnRef = useRef<HTMLButtonElement | null>(null);
  const previewBoxRef = useRef<HTMLDivElement | null>(null);
  const freshImgRef = useRef<HTMLImageElement | null>(null);
  // The modal backdrop is mounted outside the gallery scroll container, so a
  // scroll-rooted IntersectionObserver never fires for it; treat as immediately visible.
  const observeModalPreview = useCallback((_el: Element, cb: VisibilitySubscriber) => {
    cb('visible');
    return () => {};
  }, []);

  const selectedItem: SavedArtworkListItem = match.items[selectedIdx] ?? match.latestItem;
  const selectedState = resolveArtworkCompletionState(selectedItem.artwork);
  const { strokes, fills } = countArtworkOps(selectedItem.artwork);
  const updatedMs = selectedItem.artwork.updatedAtMs || selectedItem.artwork.createdAtMs;

  const precomputedBwUrl = resolvePrecomputedSheetThumbUrl(sheet.svgUrl, sheet.id);
  const cachedPair = getCachedSheetThumbPair(sheet.svgUrl);
  const freshLineworkUrl = precomputedBwUrl ?? cachedPair?.bwUrl ?? sheet.svgUrl;
  const freshUsesBwFilter =
    !precomputedBwUrl && !cachedPair?.bwUrl && sheet.category === 'pokemon';

  const capturePreviewOrigin = (mode: 'continue' | 'fresh'): SheetOpenOrigin | undefined => {
    const box = previewBoxRef.current;
    if (!box) return undefined;
    const r = box.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return undefined;

    if (mode === 'fresh') {
      const im = freshImgRef.current;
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
    }

    const renderedSavedImg = box.querySelector<HTMLImageElement>(
      '.template-choice-preview-layer.is-saved img',
    );
    const savedImageUrl =
      selectedItem.pngPreviewUrl ||
      selectedItem.thumbnailDataUrl ||
      renderedSavedImg?.currentSrc ||
      renderedSavedImg?.src ||
      null;
    const aspectRatio =
      selectedItem.imageWidth && selectedItem.imageHeight
        ? selectedItem.imageWidth / selectedItem.imageHeight
        : renderedSavedImg && renderedSavedImg.naturalWidth > 0 && renderedSavedImg.naturalHeight > 0
          ? renderedSavedImg.naturalWidth / renderedSavedImg.naturalHeight
          : undefined;
    return {
      rect: { left: r.left, top: r.top, width: r.width, height: r.height },
      imageUrl: savedImageUrl,
      aspectRatio,
      borderRadius: 12,
    };
  };

  useEffect(() => {
    setSelectedIdx(0);
    setPreviewIntent('continue');
  }, [sheet.id]);

  useEffect(() => {
    continueBtnRef.current?.focus();
  }, []);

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

        <div className="template-choice-body">
          <div ref={previewBoxRef} className="template-choice-preview">
            <div
              className={`template-choice-preview-layer is-saved${
                previewIntent === 'continue' ? ' is-active' : ''
              }`}
            >
              <SavedArtworkThumb
                artwork={selectedItem.artwork}
                thumbnailDataUrl={selectedItem.thumbnailDataUrl}
                sheetLookup={sheetLookup}
                observeVisibility={observeModalPreview}
                scheduler={scheduler}
                onCacheThumbnail={onCacheThumbnail}
                trimWhitespace
              />
            </div>
            {freshLineworkUrl && (
              <div
                className={`template-choice-preview-layer is-fresh${
                  previewIntent === 'fresh' ? ' is-active' : ''
                }`}
                aria-hidden={previewIntent !== 'fresh'}
              >
                <img
                  ref={freshImgRef}
                  src={freshLineworkUrl}
                  alt={sheet.title}
                  className={freshUsesBwFilter ? 'thumb-img-bw-fallback' : undefined}
                  draggable={false}
                />
              </div>
            )}
          </div>

          <div className="template-choice-meta">
            <div className="template-choice-status-row">
              <span
                className={`template-choice-status-pill ${
                  selectedState === 'completed' ? 'is-completed' : 'is-in-progress'
                }`}
              >
                {selectedState === 'completed' ? (
                  <Check size={12} strokeWidth={2.8} aria-hidden="true" />
                ) : (
                  <Clock size={12} strokeWidth={2.4} aria-hidden="true" />
                )}
                <span>
                  {selectedState === 'completed'
                    ? t('gallery.statusCompleted')
                    : t('gallery.statusInProgress')}
                </span>
              </span>
              <span className="template-choice-updated">{formatRelativeTime(updatedMs)}</span>
            </div>

            <p className="template-choice-summary">
              {t('gallery.templateChoiceBody', {
                strokes: formatLocalizedNumber(strokes, locale),
                strokesLabel: tPlural('info.stroke', strokes),
                fills: formatLocalizedNumber(fills, locale),
                fillsLabel: tPlural('info.fill', fills),
              })}
            </p>

            {match.items.length > 1 && (
              <div
                className="template-choice-versions"
                role="radiogroup"
                aria-label={t('gallery.templateChoiceVersionsAria')}
              >
                {match.items.slice(0, 5).map((item, idx) => {
                  const st = resolveArtworkCompletionState(item.artwork);
                  const active = idx === selectedIdx;
                  return (
                    <button
                      key={item.artwork.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      className={`template-choice-version-chip ${active ? 'active' : ''}`}
                      onClick={() => setSelectedIdx(idx)}
                    >
                      {st === 'completed' ? (
                        <Check size={11} strokeWidth={2.8} aria-hidden="true" />
                      ) : (
                        <Clock size={11} strokeWidth={2.3} aria-hidden="true" />
                      )}
                      <span>{item.artwork.sheetTitle || sheet.title}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        <div className="template-choice-actions">
          <button
            type="button"
            className="confirm-dialog-cancel-btn template-choice-fresh-btn"
            onPointerEnter={() => setPreviewIntent('fresh')}
            onPointerLeave={() => setPreviewIntent('continue')}
            onFocus={() => setPreviewIntent('fresh')}
            onBlur={() => setPreviewIntent('continue')}
            onClick={() => onStartFresh(capturePreviewOrigin('fresh'))}
          >
            <FilePlus2 size={15} aria-hidden="true" />
            <span>{t('gallery.startFreshCopy')}</span>
          </button>
          <button
            ref={continueBtnRef}
            type="button"
            className="confirm-dialog-confirm-btn template-choice-continue-btn"
            onPointerEnter={() => setPreviewIntent('continue')}
            onFocus={() => setPreviewIntent('continue')}
            onClick={() => onContinue(selectedItem.artwork, capturePreviewOrigin('continue'))}
          >
            <Play size={14} fill="currentColor" aria-hidden="true" />
            <span>{t('gallery.continueDrawing')}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
