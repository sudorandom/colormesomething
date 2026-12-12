import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, FilePlus2, Pencil, X } from 'lucide-react';
import type { SavedArtwork } from '../gen/coloring/v1/artwork_pb';
import { rgbToHex } from '../lib/color';
import { useI18n } from '../lib/i18n';
import {
  canStartHoldEyedropper,
  HOLD_EYEDROPPER_MS,
  isWithinHoldEyedropperTolerance,
} from '../lib/pencilInteraction';
import { MAX_ARTWORK_TITLE_LENGTH, type SavedArtworkListItem } from '../lib/storage';
import type { ColoringSheet } from '../types/sheets';
import { CanvasInfoDetails } from './CanvasInfoDetails';
import { CanvasEyedropperLoupe, type CanvasLoupeState } from './CanvasOverlays';

export interface CanvasInfoPanelProps {
  artwork: SavedArtwork;
  savedItem?: SavedArtworkListItem;
  sheet?: ColoringSheet;
  categoryLabel?: string;
  isBlankPage: boolean;
  eyedropperActive: boolean;
  onRenameArtwork: (artworkId: string, rawTitle: string) => void | Promise<void>;
  onPickColor: (hex: string, origin?: { x: number; y: number }) => void;
  onRegenerateCanvas?: () => void;
  onToast: (message: string) => void;
  onClose: () => void;
}

export const CanvasInfoPanel: React.FC<CanvasInfoPanelProps> = ({
  artwork,
  savedItem,
  sheet,
  categoryLabel,
  isBlankPage,
  eyedropperActive,
  onRenameArtwork,
  onPickColor,
  onRegenerateCanvas,
  onToast,
  onClose,
}) => {
  const { t } = useI18n();
  const [detailsExpanded, setDetailsExpanded] = useState(false);
  const [titleEditing, setTitleEditing] = useState(false);
  const [titleDraft, setTitleDraft] = useState(artwork.sheetTitle);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const [corsFallbackSrc, setCorsFallbackSrc] = useState<string | null>(null);
  const [loupe, setLoupe] = useState<CanvasLoupeState | null>(null);
  const [holdEyedropperActive, setHoldEyedropperActive] = useState(false);
  const previewBoxRef = useRef<HTMLDivElement | null>(null);
  const previewImgRef = useRef<HTMLImageElement | null>(null);
  const sampleCacheRef = useRef<{
    src: string;
    canvas: HTMLCanvasElement;
    ctx: CanvasRenderingContext2D;
  } | null>(null);
  const eyedropperPointerRef = useRef<number | null>(null);
  const holdEyedropperRef = useRef(false);
  const holdEyedropperTimerRef = useRef<number | null>(null);
  const holdEyedropperPendingRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    currentX: number;
    currentY: number;
  } | null>(null);

  const clearHoldEyedropperTimer = useCallback(() => {
    if (holdEyedropperTimerRef.current !== null) {
      window.clearTimeout(holdEyedropperTimerRef.current);
      holdEyedropperTimerRef.current = null;
    }
    holdEyedropperPendingRef.current = null;
  }, []);

  const originalPreviewSrc = useMemo(() => {
    if (isBlankPage) return null;
    if (sheet?.svgUrl) return sheet.svgUrl;
    const rawSvg = sheet?.inlineSvg || artwork.customSheetSvg;
    if (rawSvg) {
      return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(rawSvg)}`;
    }
    return null;
  }, [isBlankPage, sheet?.svgUrl, sheet?.inlineSvg, artwork.customSheetSvg]);

  useEffect(() => {
    setTitleEditing(false);
    setTitleDraft(artwork.sheetTitle);
  }, [artwork.id, artwork.sheetTitle]);

  useEffect(() => {
    if (!titleEditing) return;
    const input = titleInputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [titleEditing]);

  const previewCorsFallback = Boolean(originalPreviewSrc && corsFallbackSrc === originalPreviewSrc);

  useEffect(() => {
    if (sampleCacheRef.current) {
      sampleCacheRef.current.canvas.width = 0;
      sampleCacheRef.current.canvas.height = 0;
      sampleCacheRef.current = null;
    }
    clearHoldEyedropperTimer();
    holdEyedropperRef.current = false;
    setHoldEyedropperActive(false);
    setLoupe(null);
    eyedropperPointerRef.current = null;
    return () => {
      clearHoldEyedropperTimer();
      if (sampleCacheRef.current) {
        sampleCacheRef.current.canvas.width = 0;
        sampleCacheRef.current.canvas.height = 0;
        sampleCacheRef.current = null;
      }
    };
  }, [originalPreviewSrc, clearHoldEyedropperTimer]);

  useEffect(() => {
    if (!eyedropperActive && !holdEyedropperRef.current) {
      setLoupe(null);
      eyedropperPointerRef.current = null;
    } else if (eyedropperActive) {
      clearHoldEyedropperTimer();
    }
  }, [eyedropperActive, clearHoldEyedropperTimer]);

  const samplePreviewColor = useCallback(
    (clientX: number, clientY: number): string | null => {
      const img = previewImgRef.current;
      if (
        !img ||
        !originalPreviewSrc ||
        !img.complete ||
        img.naturalWidth === 0 ||
        img.naturalHeight === 0
      ) {
        return null;
      }
      const rect = img.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;

      let cache = sampleCacheRef.current;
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
        sampleCacheRef.current = cache;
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
      const py = Math.min(
        cache.canvas.height - 1,
        Math.max(0, Math.floor(v * cache.canvas.height)),
      );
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

  return (
    <>
      <aside
        className={`canvas-info-panel ${detailsExpanded ? 'is-expanded' : ''}`}
        aria-label={t('info.templatePreviewAria')}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className="canvas-info-header">
          {titleEditing ? (
            <form
              className="artwork-title-edit-form"
              onSubmit={(e) => {
                e.preventDefault();
                setTitleEditing(false);
                void onRenameArtwork(artwork.id, titleDraft);
              }}
            >
              <input
                ref={titleInputRef}
                type="text"
                className="artwork-title-input"
                value={titleDraft}
                maxLength={MAX_ARTWORK_TITLE_LENGTH}
                aria-label={t('info.drawingTitleAria')}
                placeholder={isBlankPage ? t('gallery.blankPage') : sheet?.title || artwork.sheetTitle}
                onChange={(e) => setTitleDraft(e.target.value)}
                onBlur={() => {
                  setTitleEditing(false);
                  void onRenameArtwork(artwork.id, titleDraft);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    setTitleEditing(false);
                    setTitleDraft(artwork.sheetTitle);
                  }
                }}
              />
              <button
                type="submit"
                className="artwork-title-save-btn"
                aria-label={t('common.saveTitle')}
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
                    setTitleDraft(artwork.sheetTitle);
                    setTitleEditing(true);
                  }}
                  title={`${artwork.sheetTitle} (${t('common.clickToRename')})`}
                >
                  <span className="canvas-info-title">{artwork.sheetTitle}</span>
                </button>
                <button
                  type="button"
                  className="artwork-title-edit-btn"
                  onClick={() => {
                    setTitleDraft(artwork.sheetTitle);
                    setTitleEditing(true);
                  }}
                  aria-label={t('info.renameDrawing')}
                  title={t('common.rename')}
                >
                  <Pencil size={12} strokeWidth={2.2} />
                </button>
              </div>
              <button
                type="button"
                className="ios-close-circle"
                onClick={onClose}
                aria-label={t('info.dismissInfo')}
              >
                <X size={13} />
              </button>
            </>
          )}
        </div>
        <div
          ref={previewBoxRef}
          className={`canvas-info-preview ${(eyedropperActive || holdEyedropperActive) && originalPreviewSrc ? 'mode-eyedropper' : ''}`}
          onContextMenu={(e) => {
            if (originalPreviewSrc) {
              e.preventDefault();
            }
          }}
          onPointerDown={(e) => {
            if (!originalPreviewSrc) return;
            if (eyedropperActive) {
              e.preventDefault();
              e.stopPropagation();
              eyedropperPointerRef.current = e.pointerId;
              try {
                e.currentTarget.setPointerCapture(e.pointerId);
              } catch {
                // Ignore unsupported capture
              }
              const hex = samplePreviewColor(e.clientX, e.clientY);
              if (hex) {
                setLoupe({ x: e.clientX, y: e.clientY, hex });
              }
              return;
            }
            if (
              canStartHoldEyedropper({
                pointerType: e.pointerType,
                button: e.button,
                insideTarget: true,
                eyedropperActive: false,
              })
            ) {
              clearHoldEyedropperTimer();
              const holdPointerId = e.pointerId;
              holdEyedropperPendingRef.current = {
                pointerId: holdPointerId,
                startX: e.clientX,
                startY: e.clientY,
                currentX: e.clientX,
                currentY: e.clientY,
              };
              holdEyedropperTimerRef.current = window.setTimeout(() => {
                holdEyedropperTimerRef.current = null;
                const pending = holdEyedropperPendingRef.current;
                holdEyedropperPendingRef.current = null;
                if (!pending || pending.pointerId !== holdPointerId) return;
                const hex = samplePreviewColor(pending.currentX, pending.currentY);
                if (!hex) {
                  onToast(t('info.remoteSampleFailed'));
                  return;
                }
                eyedropperPointerRef.current = holdPointerId;
                holdEyedropperRef.current = true;
                setHoldEyedropperActive(true);
                try {
                  previewBoxRef.current?.setPointerCapture(holdPointerId);
                } catch {
                  // Ignore unsupported capture
                }
                setLoupe({ x: pending.currentX, y: pending.currentY, hex });
              }, HOLD_EYEDROPPER_MS);
            }
          }}
          onPointerMove={(e) => {
            if (!originalPreviewSrc) return;
            if (
              holdEyedropperPendingRef.current &&
              holdEyedropperPendingRef.current.pointerId === e.pointerId
            ) {
              holdEyedropperPendingRef.current.currentX = e.clientX;
              holdEyedropperPendingRef.current.currentY = e.clientY;
              if (
                !isWithinHoldEyedropperTolerance(
                  holdEyedropperPendingRef.current.startX,
                  holdEyedropperPendingRef.current.startY,
                  e.clientX,
                  e.clientY,
                )
              ) {
                clearHoldEyedropperTimer();
              }
            }
            if (!eyedropperActive && !holdEyedropperRef.current) return;
            if (
              eyedropperPointerRef.current !== null &&
              eyedropperPointerRef.current !== e.pointerId
            ) {
              return;
            }
            if (
              eyedropperPointerRef.current !== null ||
              (eyedropperActive && (e.pointerType === 'mouse' || e.pointerType === 'pen'))
            ) {
              const hex = samplePreviewColor(e.clientX, e.clientY);
              if (hex) {
                setLoupe({ x: e.clientX, y: e.clientY, hex });
              }
            }
          }}
          onPointerUp={(e) => {
            if (holdEyedropperPendingRef.current?.pointerId === e.pointerId) {
              clearHoldEyedropperTimer();
            }
            if (eyedropperPointerRef.current !== e.pointerId) return;
            e.preventDefault();
            e.stopPropagation();
            eyedropperPointerRef.current = null;
            if (holdEyedropperRef.current) {
              holdEyedropperRef.current = false;
              setHoldEyedropperActive(false);
            }
            try {
              e.currentTarget.releasePointerCapture(e.pointerId);
            } catch {
              // Ignore if already released
            }
            const hex = samplePreviewColor(e.clientX, e.clientY) ?? loupe?.hex ?? null;
            setLoupe(null);
            if (hex) {
              onPickColor(hex, { x: e.clientX, y: e.clientY });
            } else {
              onToast(t('info.remoteSampleFailed'));
            }
          }}
          onPointerCancel={(e) => {
            if (holdEyedropperPendingRef.current?.pointerId === e.pointerId) {
              clearHoldEyedropperTimer();
            }
            if (eyedropperPointerRef.current === e.pointerId) {
              eyedropperPointerRef.current = null;
              holdEyedropperRef.current = false;
              setHoldEyedropperActive(false);
              setLoupe(null);
            }
          }}
          onLostPointerCapture={(e) => {
            if (holdEyedropperPendingRef.current?.pointerId === e.pointerId) {
              clearHoldEyedropperTimer();
            }
            if (eyedropperPointerRef.current === e.pointerId) {
              eyedropperPointerRef.current = null;
              holdEyedropperRef.current = false;
              setHoldEyedropperActive(false);
              setLoupe(null);
            }
          }}
          onPointerLeave={() => {
            if (eyedropperPointerRef.current === null) {
              clearHoldEyedropperTimer();
              setLoupe(null);
            }
          }}
        >
          {originalPreviewSrc ? (
            <img
              key={`${originalPreviewSrc}:${previewCorsFallback ? 'nocors' : 'cors'}`}
              ref={previewImgRef}
              src={originalPreviewSrc}
              alt={artwork.sheetTitle}
              crossOrigin={
                !previewCorsFallback && /^https?:\/\//i.test(originalPreviewSrc)
                  ? 'anonymous'
                  : undefined
              }
              onError={() => {
                if (!previewCorsFallback && /^https?:\/\//i.test(originalPreviewSrc)) {
                  setCorsFallbackSrc(originalPreviewSrc);
                }
              }}
              draggable={false}
            />
          ) : (
            <div className="canvas-info-blank">
              <FilePlus2 size={24} strokeWidth={1.6} aria-hidden="true" />
              <span>{t('gallery.blankPage')}</span>
            </div>
          )}
        </div>
        <CanvasInfoDetails
          artwork={artwork}
          savedItem={savedItem}
          sheet={sheet}
          categoryLabel={categoryLabel}
          isBlankPage={isBlankPage}
          expanded={detailsExpanded}
          onToggleExpanded={() => setDetailsExpanded((prev) => !prev)}
          onRegenerateCanvas={onRegenerateCanvas}
        />
      </aside>
      {loupe && <CanvasEyedropperLoupe loupe={loupe} />}
    </>
  );
};
