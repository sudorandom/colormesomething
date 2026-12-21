import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Archive, Check, Circle, FilePlus2, FolderPlus, GripVertical, Pencil, X } from 'lucide-react';
import type { SavedArtwork } from '../gen/coloring/v1/artwork_pb';
import { rgbToHex } from '../lib/color';
import { formatLocalizedNumber, useI18n } from '../lib/i18n';
import {
  canStartHoldEyedropper,
  HOLD_EYEDROPPER_MS,
  isWithinHoldEyedropperTolerance,
} from '../lib/pencilInteraction';
import { isNonEmptySheetLayer, renderSheetLayerToSvg } from '../lib/sheetLayer';
import {
  decodeAndCacheSheetThumbPair,
  getCachedSheetThumbPair,
  resolvePrecomputedColoredSheetThumbUrl,
  resolvePrecomputedSheetThumbUrl,
  type SheetThumbPair,
} from '../lib/sheetThumbCache';
import { MAX_ARTWORK_TITLE_LENGTH, type SavedArtworkListItem } from '../lib/storage';
import {
  decodePaintCoveragePct,
  resolveArtworkCompletionState,
} from '../lib/templateProgress';
import type { ColoringSheet } from '../types/sheets';
import { CanvasInfoDetails } from './CanvasInfoDetails';
import { CanvasEyedropperLoupe, type CanvasLoupeState } from './CanvasOverlays';

export interface CanvasInfoPanelProps {
  artwork: SavedArtwork;
  savedItem?: SavedArtworkListItem;
  sheet?: ColoringSheet;
  categoryLabel?: string;
  isBlankPage: boolean;
  isOrphanedTemplate?: boolean;
  eyedropperActive: boolean;
  anchorRect?: { left: number; top: number; width: number; height: number } | null;
  onRenameArtwork: (artworkId: string, rawTitle: string) => void | Promise<void>;
  onToggleCompleted?: (artworkId: string) => void | Promise<void>;
  onSaveOrphanedOutline?: (artwork: SavedArtwork) => void | Promise<void>;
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
  isOrphanedTemplate = false,
  eyedropperActive,
  anchorRect = null,
  onRenameArtwork,
  onToggleCompleted,
  onSaveOrphanedOutline,
  onPickColor,
  onRegenerateCanvas,
  onToast,
  onClose,
}) => {
  const { t, locale } = useI18n();
  const completionState = resolveArtworkCompletionState(artwork);
  const coveragePct = decodePaintCoveragePct(artwork.paintCoveragePct);
  const isCompleted = completionState === 'completed';
  const [detailsExpanded, setDetailsExpanded] = useState(false);
  const [titleEditing, setTitleEditing] = useState(false);
  const [titleDraft, setTitleDraft] = useState(artwork.sheetTitle);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const [corsFallbackSrc, setCorsFallbackSrc] = useState<string | null>(null);
  const [showLinework, setShowLinework] = useState(false);
  const [thumbPair, setThumbPair] = useState<SheetThumbPair | null>(null);
  const [coloredImgFailedSrc, setColoredImgFailedSrc] = useState<string | null>(null);
  const [loupe, setLoupe] = useState<CanvasLoupeState | null>(null);
  const [holdEyedropperActive, setHoldEyedropperActive] = useState(false);
  const panelRef = useRef<HTMLElement | null>(null);
  const [panelPos, setPanelPos] = useState<{ left: number; top: number } | null>(null);
  const [isDraggingPanel, setIsDraggingPanel] = useState(false);
  const hasUserDraggedRef = useRef(false);
  const dragSessionRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originLeft: number;
    originTop: number;
    dragging: boolean;
  } | null>(null);
  const previewBoxRef = useRef<HTMLDivElement | null>(null);

  const clampPanelPosition = useCallback((left: number, top: number) => {
    if (typeof window === 'undefined') return { left, top };
    const el = panelRef.current;
    const panelW = el?.offsetWidth || 276;
    const panelH = el?.offsetHeight || 220;
    const margin = 10;
    const minLeft = margin;
    const maxLeft = Math.max(minLeft, window.innerWidth - panelW - margin);
    const minTop = margin;
    const maxTop = Math.max(minTop, window.innerHeight - Math.min(panelH, 96) - margin);
    return {
      left: Math.round(Math.min(Math.max(left, minLeft), maxLeft)),
      top: Math.round(Math.min(Math.max(top, minTop), maxTop)),
    };
  }, []);

  useLayoutEffect(() => {
    if (typeof window === 'undefined') return;
    if (hasUserDraggedRef.current) {
      setPanelPos((prev) => (prev ? clampPanelPosition(prev.left, prev.top) : prev));
      return;
    }
    const el = panelRef.current;
    const panelW = el?.offsetWidth || 276;
    if (anchorRect) {
      const idealLeft = anchorRect.left + anchorRect.width / 2 - panelW / 2;
      const idealTop = anchorRect.top + anchorRect.height + 8;
      setPanelPos(clampPanelPosition(idealLeft, idealTop));
    } else {
      setPanelPos(clampPanelPosition((window.innerWidth - panelW) / 2, 58));
    }
  }, [anchorRect, detailsExpanded, clampPanelPosition]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onResize = () => {
      setPanelPos((prev) => (prev ? clampPanelPosition(prev.left, prev.top) : prev));
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [clampPanelPosition]);

  const handlePanelPointerDown = useCallback((e: React.PointerEvent<HTMLElement>) => {
    e.stopPropagation();
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const target = e.target as Element | null;
    if (!target) return;
    if (
      target.closest(
        'button, a, input, textarea, select, form, [role="button"], [role="switch"], .canvas-info-preview, .artwork-info-label, .artwork-info-value, .artwork-info-legend, .artwork-info-time-val, .artwork-info-date, .artwork-info-rel, .artwork-info-mode-pill, .artwork-info-stat-chip, .orphan-template-note, .canvas-info-title',
      )
    ) {
      return;
    }
    const el = panelRef.current;
    if (!el) return;
    // If expanded details overflow vertically on touch, keep scrolling inside details natural
    if (
      e.pointerType === 'touch' &&
      el.scrollHeight > el.clientHeight + 2 &&
      target.closest('.canvas-info-details-inner')
    ) {
      return;
    }
    const rect = el.getBoundingClientRect();
    dragSessionRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      originLeft: rect.left,
      originTop: rect.top,
      dragging: true,
    };
    hasUserDraggedRef.current = true;
    setIsDraggingPanel(true);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore if capture is unsupported
    }
    e.preventDefault();
  }, []);

  const handlePanelPointerMove = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      const drag = dragSessionRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;
      const dx = e.clientX - drag.startX;
      const dy = e.clientY - drag.startY;
      e.preventDefault();
      setPanelPos(clampPanelPosition(drag.originLeft + dx, drag.originTop + dy));
    },
    [clampPanelPosition],
  );

  const handlePanelPointerEnd = useCallback((e: React.PointerEvent<HTMLElement>) => {
    const drag = dragSessionRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    dragSessionRef.current = null;
    setIsDraggingPanel(false);
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore release errors
    }
  }, []);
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
  const tapCandidateRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    moved: boolean;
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
    if (isNonEmptySheetLayer(sheet?.baseSheet)) {
      const svg = renderSheetLayerToSvg(sheet.baseSheet, { includeWhiteBackground: true });
      return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    }
    if (isNonEmptySheetLayer(artwork.baseSheet)) {
      const svg = renderSheetLayerToSvg(artwork.baseSheet, { includeWhiteBackground: true });
      return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    }
    const rawSvg = sheet?.inlineSvg || artwork.customSheetSvg;
    if (rawSvg) {
      return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(rawSvg)}`;
    }
    return null;
  }, [isBlankPage, sheet?.svgUrl, sheet?.baseSheet, sheet?.inlineSvg, artwork.baseSheet, artwork.customSheetSvg]);

  const previewSheetId = sheet?.id ?? artwork.sheetId;
  const precomputedColoredUrl = useMemo(
    () =>
      originalPreviewSrc
        ? resolvePrecomputedColoredSheetThumbUrl(originalPreviewSrc, previewSheetId)
        : null,
    [originalPreviewSrc, previewSheetId],
  );
  const precomputedBwUrl = useMemo(
    () =>
      originalPreviewSrc
        ? resolvePrecomputedSheetThumbUrl(originalPreviewSrc, previewSheetId)
        : null,
    [originalPreviewSrc, previewSheetId],
  );

  // Resolve colored + linework pair (instant for precomputed bundled sheets and cached
  // external sheets; decodes and caches external/custom sheets on demand).
  useEffect(() => {
    setShowLinework(false);
    setColoredImgFailedSrc(null);
    if (!originalPreviewSrc) {
      setThumbPair(null);
      return;
    }
    const cached = getCachedSheetThumbPair(originalPreviewSrc);
    if (cached) {
      setThumbPair(cached);
      return;
    }
    if (precomputedColoredUrl && precomputedBwUrl) {
      setThumbPair({
        bwUrl: precomputedBwUrl,
        coloredUrl: precomputedColoredUrl,
        isCssFallback: false,
      });
      return;
    }
    let cancelled = false;
    setThumbPair(null);
    void decodeAndCacheSheetThumbPair(originalPreviewSrc, {
      suggestedColors: sheet?.suggestedColors,
      seedKey: sheet?.id ?? artwork.sheetId,
      isColoredSourceFallback: sheet?.category === 'pokemon',
    })
      .then((pair) => {
        if (!cancelled) setThumbPair(pair);
      })
      .catch(() => {
        // Fall back gracefully to originalPreviewSrc
      });
    return () => {
      cancelled = true;
    };
  }, [
    originalPreviewSrc,
    precomputedColoredUrl,
    precomputedBwUrl,
    sheet?.suggestedColors,
    sheet?.id,
    sheet?.category,
    artwork.sheetId,
  ]);

  const coloredPreviewSrc = useMemo(() => {
    const candidate = thumbPair?.coloredUrl ?? precomputedColoredUrl ?? null;
    if (!candidate || candidate === coloredImgFailedSrc) return null;
    return candidate;
  }, [thumbPair?.coloredUrl, precomputedColoredUrl, coloredImgFailedSrc]);

  const lineworkPreviewSrc = useMemo(() => {
    if (!originalPreviewSrc) return null;
    if (thumbPair?.bwUrl) return thumbPair.bwUrl;
    return originalPreviewSrc;
  }, [originalPreviewSrc, thumbPair?.bwUrl]);

  const canTogglePreview = Boolean(coloredPreviewSrc && lineworkPreviewSrc && coloredPreviewSrc !== lineworkPreviewSrc);
  const showingColored = Boolean(!showLinework && coloredPreviewSrc);
  const activePreviewSrc = showingColored ? coloredPreviewSrc : lineworkPreviewSrc;
  const useCssBwFallback = Boolean(showLinework && thumbPair?.isCssFallback);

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

  const previewCorsFallback = Boolean(activePreviewSrc && corsFallbackSrc === activePreviewSrc);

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
    tapCandidateRef.current = null;
    return () => {
      clearHoldEyedropperTimer();
      if (sampleCacheRef.current) {
        sampleCacheRef.current.canvas.width = 0;
        sampleCacheRef.current.canvas.height = 0;
        sampleCacheRef.current = null;
      }
    };
  }, [activePreviewSrc, clearHoldEyedropperTimer]);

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
        !activePreviewSrc ||
        !img.complete ||
        img.naturalWidth === 0 ||
        img.naturalHeight === 0
      ) {
        return null;
      }
      const rect = img.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;

      let cache = sampleCacheRef.current;
      if (!cache || cache.src !== activePreviewSrc) {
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
        cache = { src: activePreviewSrc, canvas: off, ctx };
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
    [activePreviewSrc],
  );

  return (
    <>
      <aside
        ref={panelRef}
        className={`canvas-info-panel ${detailsExpanded ? 'is-expanded' : ''} ${
          isDraggingPanel ? 'is-dragging' : ''
        }`}
        style={
          panelPos
            ? { left: panelPos.left, top: panelPos.top, right: 'auto', bottom: 'auto' }
            : undefined
        }
        aria-label={t('info.templatePreviewAria')}
        onPointerDown={handlePanelPointerDown}
        onPointerMove={handlePanelPointerMove}
        onPointerUp={handlePanelPointerEnd}
        onPointerCancel={handlePanelPointerEnd}
      >
        <div className={`canvas-info-header ${isDraggingPanel ? 'is-dragging' : ''}`}>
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
              <span className="canvas-info-drag-grip" aria-hidden="true">
                <GripVertical size={14} strokeWidth={2} />
              </span>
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
          className={`canvas-info-preview ${(eyedropperActive || holdEyedropperActive) && activePreviewSrc ? 'mode-eyedropper' : canTogglePreview ? 'is-toggleable' : ''}`}
          role={canTogglePreview && !eyedropperActive ? 'button' : undefined}
          tabIndex={canTogglePreview && !eyedropperActive ? 0 : undefined}
          aria-pressed={canTogglePreview && !eyedropperActive ? showLinework : undefined}
          aria-label={canTogglePreview && !eyedropperActive ? t('gallery.togglePreviewStyleAria') : undefined}
          title={
            canTogglePreview && !eyedropperActive
              ? showingColored
                ? t('gallery.previewOutlines')
                : t('gallery.previewColored')
              : undefined
          }
          onKeyDown={(e) => {
            if (!canTogglePreview || eyedropperActive) return;
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setShowLinework((prev) => !prev);
            }
          }}
          onContextMenu={(e) => {
            if (activePreviewSrc) {
              e.preventDefault();
            }
          }}
          onPointerDown={(e) => {
            if (!activePreviewSrc) return;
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
            if (e.button === 0 && canTogglePreview) {
              tapCandidateRef.current = {
                pointerId: e.pointerId,
                startX: e.clientX,
                startY: e.clientY,
                moved: false,
              };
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
                tapCandidateRef.current = null;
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
            if (!activePreviewSrc) return;
            if (tapCandidateRef.current && tapCandidateRef.current.pointerId === e.pointerId) {
              if (
                !isWithinHoldEyedropperTolerance(
                  tapCandidateRef.current.startX,
                  tapCandidateRef.current.startY,
                  e.clientX,
                  e.clientY,
                )
              ) {
                tapCandidateRef.current.moved = true;
              }
            }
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
            const tap = tapCandidateRef.current;
            if (tap && tap.pointerId === e.pointerId) {
              tapCandidateRef.current = null;
            }
            if (holdEyedropperPendingRef.current?.pointerId === e.pointerId) {
              clearHoldEyedropperTimer();
            }
            if (eyedropperPointerRef.current !== e.pointerId) {
              if (
                tap &&
                tap.pointerId === e.pointerId &&
                !tap.moved &&
                canTogglePreview &&
                !eyedropperActive &&
                !holdEyedropperRef.current
              ) {
                setShowLinework((prev) => !prev);
              }
              return;
            }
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
            if (tapCandidateRef.current?.pointerId === e.pointerId) {
              tapCandidateRef.current = null;
            }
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
            if (tapCandidateRef.current?.pointerId === e.pointerId) {
              tapCandidateRef.current = null;
            }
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
              tapCandidateRef.current = null;
              setLoupe(null);
            }
          }}
        >
          {activePreviewSrc ? (
            <>
              <img
                key={`${activePreviewSrc}:${previewCorsFallback ? 'nocors' : 'cors'}`}
                ref={previewImgRef}
                src={activePreviewSrc}
                alt={artwork.sheetTitle}
                className={useCssBwFallback ? 'thumb-img-bw-fallback' : undefined}
                crossOrigin={
                  !previewCorsFallback && /^https?:\/\//i.test(activePreviewSrc)
                    ? 'anonymous'
                    : undefined
                }
                onError={() => {
                  if (showingColored && coloredPreviewSrc) {
                    setColoredImgFailedSrc(coloredPreviewSrc);
                    return;
                  }
                  if (!previewCorsFallback && /^https?:\/\//i.test(activePreviewSrc)) {
                    setCorsFallbackSrc(activePreviewSrc);
                  }
                }}
                draggable={false}
              />
              {canTogglePreview && (
                <span className="canvas-info-preview-badge" aria-hidden="true">
                  {showingColored ? t('gallery.previewColored') : t('gallery.previewOutlines')}
                </span>
              )}
            </>
          ) : (
            <div className="canvas-info-blank">
              <FilePlus2 size={24} strokeWidth={1.6} aria-hidden="true" />
              <span>{t('gallery.blankPage')}</span>
            </div>
          )}
        </div>
        {!isBlankPage && (onToggleCompleted || isOrphanedTemplate) && (
          <div className="canvas-info-status-stack">
            {onToggleCompleted && (
              <button
                type="button"
                role="switch"
                aria-checked={isCompleted}
                className={`completion-toggle-btn ${isCompleted ? 'is-completed' : completionState === 'in_progress' ? 'is-in-progress' : ''}`}
                onClick={() => void onToggleCompleted(artwork.id)}
              >
                <span
                  className="completion-toggle-fill"
                  style={{
                    width: `${
                      isCompleted
                        ? 100
                        : coveragePct !== null && !artwork.traceMode
                          ? Math.min(100, Math.max(0, coveragePct))
                          : 0
                    }%`,
                  }}
                  aria-hidden="true"
                />
                <span className="completion-toggle-content">
                  <span className="completion-toggle-left">
                    {isCompleted ? (
                      <Check size={13} strokeWidth={2.8} aria-hidden="true" />
                    ) : (
                      <Circle size={13} strokeWidth={2.2} aria-hidden="true" />
                    )}
                    <span>
                      {isCompleted ? t('gallery.statusCompleted') : t('info.markCompleted')}
                    </span>
                  </span>
                  {coveragePct !== null && !artwork.traceMode && (
                    <span className="completion-toggle-pct">
                      {formatLocalizedNumber(coveragePct, locale)}%
                    </span>
                  )}
                </span>
              </button>
            )}
            {isOrphanedTemplate && (
              <div className="orphan-template-banner">
                <span className="orphan-template-note">
                  <Archive size={12} strokeWidth={2.1} aria-hidden="true" />
                  <span>{t('info.archivedTemplateNote')}</span>
                </span>
                {(isNonEmptySheetLayer(artwork.baseSheet) || Boolean(artwork.customSheetSvg)) && onSaveOrphanedOutline && (
                  <button
                    type="button"
                    className="orphan-template-save-btn"
                    onClick={() => void onSaveOrphanedOutline(artwork)}
                  >
                    <FolderPlus size={12} strokeWidth={2.2} aria-hidden="true" />
                    <span>{t('info.saveOutlineToMyPages')}</span>
                  </button>
                )}
              </div>
            )}
          </div>
        )}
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
