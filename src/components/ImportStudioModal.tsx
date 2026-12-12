import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Crop,
  Eye,
  EyeOff,
  Loader2,
  RotateCcw,
  RotateCw,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import { useI18n } from '../lib/i18n';
import {
  CUSTOM_TEMPLATES_CATEGORY_ID,
  CUSTOM_TEMPLATES_CATEGORY_LABEL,
  humanizeFilename,
  type CustomCategory,
  type StudioBatchImportItem,
} from '../lib/customPacks';
import { formatPdfPageSheetTitle } from '../lib/importFormats';
import {
  convertCanvasToLineArt,
  createStudioPreviewRenderer,
  decodeFileForStudio,
  isImportAbortError,
  renderPdfPageCanvasForStudio,
  renderTransformedCanvas,
  rotateSvgString,
  type NormalizedCropRect,
  type StudioDecodedSource,
  type StudioRotationDeg,
} from '../lib/lineArt';
import {
  classifyRasterForAuto,
  DEFAULT_VECTORIZE_TUNING,
  extractPaletteFromRgba,
  VECTORIZE_PRESETS,
  type VectorizePreset,
  type VectorizeTuning,
} from '../lib/rasterLineArtCore';
import { PointerRangeSlider, type SliderMark } from './PointerRangeSlider';

export interface ImportStudioResult {
  title: string;
  categoryId: string;
  tuning: VectorizeTuning;
  rotateDeg: StudioRotationDeg;
  cropRect: NormalizedCropRect | null;
  vectorizedSingle?: {
    svg: string;
    suggestedColors: string[];
  };
  /** Per-item queue with independent titles, presets, knobs, crops, and rotations */
  batchItems?: StudioBatchImportItem[];
  openImmediately: boolean;
}

interface StudioQueueEntry {
  key: string;
  file: File;
  pdfPageNumber?: number;
  pdfBytes?: Uint8Array;
  title: string;
  tuning: VectorizeTuning;
  rotateDeg: StudioRotationDeg;
  cropRect: NormalizedCropRect;
  included: boolean;
  customized: boolean;
}

interface ImportStudioModalProps {
  files: File[];
  mode: 'gallery' | 'canvas';
  customCategories: CustomCategory[];
  initialCategoryId: string;
  pencilOnly?: boolean;
  onConfirm: (result: ImportStudioResult) => void;
  onCancel: () => void;
}

type CropHandle = 'nw' | 'ne' | 'sw' | 'se' | 'move';

const FULL_CROP: NormalizedCropRect = { left: 0, top: 0, right: 1, bottom: 1 };
const MIN_CROP_SPAN = 0.12;
const PREVIEW_MAX_DIM = 620;

const DETAIL_SLIDER_MARKS: readonly SliderMark[] = [
  { value: -100, label: '-100' },
  { value: -50, label: '-50' },
  { value: 0, label: '0', emphasis: true },
  { value: 50, label: '+50' },
  { value: 100, label: '+100' },
];

const THICKNESS_SLIDER_MARKS: readonly SliderMark[] = [
  { value: -2, label: '-2' },
  { value: -1, label: '-1' },
  { value: 0, label: '0', emphasis: true },
  { value: 1, label: '+1' },
  { value: 2, label: '+2' },
  { value: 3, label: '+3' },
  { value: 4, label: '+4' },
];

const CLEANUP_SLIDER_MARKS: readonly SliderMark[] = [
  { value: 0, label: '0%' },
  { value: 25, label: '25%' },
  { value: 50, label: '50%' },
  { value: 75, label: '75%' },
  { value: 100, label: '100%' },
];

function isFullCrop(rect: NormalizedCropRect | null): boolean {
  if (!rect) return true;
  return (
    rect.left <= 0.005 &&
    rect.top <= 0.005 &&
    rect.right >= 0.995 &&
    rect.bottom >= 0.995
  );
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function makeInitialQueue(files: File[], defaultTitle: string): StudioQueueEntry[] {
  return files.map((file, idx) => ({
    key: `file-${idx}-${file.name}-${file.size}`,
    file,
    title: humanizeFilename(file.name) || defaultTitle,
    tuning: { ...DEFAULT_VECTORIZE_TUNING },
    rotateDeg: 0,
    cropRect: { ...FULL_CROP },
    included: true,
    customized: false,
  }));
}

export const ImportStudioModal: React.FC<ImportStudioModalProps> = ({
  files,
  mode,
  customCategories,
  initialCategoryId,
  pencilOnly = false,
  onConfirm,
  onCancel,
}) => {
  const { t, tCategory } = useI18n();
  const defaultTitleFallback = t('importStudio.defaultTitle');

  const [queue, setQueue] = useState<StudioQueueEntry[]>(() =>
    makeInitialQueue(files, defaultTitleFallback),
  );
  const [activeIndex, setActiveIndex] = useState(0);
  const [categoryId, setCategoryId] = useState<string>(
    initialCategoryId || CUSTOM_TEMPLATES_CATEGORY_ID,
  );
  const [cropEditing, setCropEditing] = useState(false);
  const [comparingOriginal, setComparingOriginal] = useState(false);
  const [copiedAllFlash, setCopiedAllFlash] = useState(false);
  const [sliderDragging, setSliderDragging] = useState(false);
  const [previewUpdating, setPreviewUpdating] = useState(false);

  const [decoded, setDecoded] = useState<StudioDecodedSource | null>(null);
  const [decoding, setDecoding] = useState(true);
  const [decodeError, setDecodeError] = useState<string | null>(null);
  const [finalizing, setFinalizing] = useState(false);
  const [finalizeStage, setFinalizeStage] = useState<string>('');

  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const originalCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageFrameRef = useRef<HTMLDivElement | null>(null);
  const finalizeAbortRef = useRef<AbortController | null>(null);
  const expandedPdfKeysRef = useRef<Set<string>>(new Set());
  const copiedAllTimerRef = useRef<number | null>(null);

  const activeEntry = queue[Math.min(activeIndex, Math.max(0, queue.length - 1))];
  const isQueue = queue.length > 1;
  const includedEntries = useMemo(() => queue.filter((q) => q.included), [queue]);

  const editableCategories = useMemo(() => {
    const locals = customCategories.filter((c) => !c.sourceUrl);
    const hasMyPages = locals.some((c) => c.id === CUSTOM_TEMPLATES_CATEGORY_ID);
    const list: Array<{ id: string; label: string }> = hasMyPages
      ? []
      : [{ id: CUSTOM_TEMPLATES_CATEGORY_ID, label: t('categories.myPages') }];
    for (const c of locals) {
      list.push({
        id: c.id,
        label: tCategory(
          c.id,
          c.id === CUSTOM_TEMPLATES_CATEGORY_ID ? CUSTOM_TEMPLATES_CATEGORY_LABEL : c.label,
        ),
      });
    }
    return list;
  }, [customCategories, t, tCategory]);

  const updateActiveEntry = useCallback(
    (updater: (prev: StudioQueueEntry) => StudioQueueEntry) => {
      setQueue((prev) =>
        prev.map((entry, idx) => (idx === activeIndex ? updater(entry) : entry)),
      );
    },
    [activeIndex],
  );

  // Decode the currently selected queue item (reusing cached pdfBytes when flipping pages of a PDF)
  useEffect(() => {
    if (!activeEntry) return;
    const ac = new AbortController();
    setDecoded(null);
    setDecoding(true);
    setDecodeError(null);
    setCropEditing(false);
    setComparingOriginal(false);
    let ownedCanvas: HTMLCanvasElement | null = null;

    const load = async () => {
      if (activeEntry.pdfBytes && activeEntry.pdfPageNumber) {
        const canvas = await renderPdfPageCanvasForStudio(
          activeEntry.pdfBytes,
          activeEntry.pdfPageNumber,
          ac.signal,
        );
        if (ac.signal.aborted) {
          canvas.width = 0;
          canvas.height = 0;
          return;
        }
        ownedCanvas = canvas;
        const sample = renderTransformedCanvas(canvas, 0, null, 360);
        const sCtx = sample.getContext('2d', { willReadFrequently: true });
        let autoKind: 'bw-scan' | 'colored-lineart' | 'photo' = 'photo';
        let suggestedColors: string[] = [];
        if (sCtx) {
          const data = sCtx.getImageData(0, 0, sample.width, sample.height).data;
          autoKind = classifyRasterForAuto(data, sample.width, sample.height);
          suggestedColors = extractPaletteFromRgba(data, 6);
        }
        sample.width = 0;
        sample.height = 0;
        if (ac.signal.aborted) return;
        setDecoded({
          kind: 'raster',
          canvas,
          suggestedColors,
          isColored: autoKind === 'photo',
          autoKind,
          pdfBytes: activeEntry.pdfBytes,
          pdfPageNumber: activeEntry.pdfPageNumber,
        });
        setDecoding(false);
        return;
      }

      const src = await decodeFileForStudio(activeEntry.file, { signal: ac.signal });
      if (ac.signal.aborted) {
        if (src.kind === 'raster') {
          src.canvas.width = 0;
          src.canvas.height = 0;
        }
        return;
      }
      if (src.kind === 'raster') {
        ownedCanvas = src.canvas;
        // Expand any multi-page PDF into independent per-page queue items (works for single or multi-file batches)
        if (
          !expandedPdfKeysRef.current.has(activeEntry.key) &&
          src.pdfBytes &&
          src.pdfPageCount &&
          src.pdfPageCount > 1
        ) {
          expandedPdfKeysRef.current.add(activeEntry.key);
          const baseTitle = humanizeFilename(activeEntry.file.name) || defaultTitleFallback;
          const totalPages = src.pdfPageCount;
          const pdfBytes = src.pdfBytes;
          const entryKey = activeEntry.key;
          setQueue((prev) => {
            const idx = prev.findIndex((item) => item.key === entryKey);
            if (idx < 0) return prev;
            const current = prev[idx];
            const expanded: StudioQueueEntry[] = Array.from({ length: totalPages }, (_, pageIdx) => {
              const pageNumber = pageIdx + 1;
              return {
                key: pageIdx === 0 ? current.key : `${current.key}-pdf-${pageNumber}`,
                file: current.file,
                pdfPageNumber: pageNumber,
                pdfBytes,
                title: formatPdfPageSheetTitle(baseTitle, pageNumber, totalPages),
                tuning: pageIdx === 0 ? current.tuning : { ...DEFAULT_VECTORIZE_TUNING },
                rotateDeg: pageIdx === 0 ? current.rotateDeg : 0,
                cropRect: pageIdx === 0 ? current.cropRect : { ...FULL_CROP },
                // In canvas mode, default to importing just page 1 (user can include more or step to another page)
                included: mode === 'gallery' ? current.included : pageNumber === 1,
                customized: pageIdx === 0 ? current.customized : false,
              };
            });
            return [...prev.slice(0, idx), ...expanded, ...prev.slice(idx + 1)];
          });
        }
      }
      setDecoded(src);
      setDecoding(false);
    };

    void load().catch((err) => {
      if (ac.signal.aborted || isImportAbortError(err)) return;
      setDecodeError(
        err instanceof Error && err.message ? err.message : t('importStudio.decodeFailed'),
      );
      setDecoding(false);
    });

    return () => {
      ac.abort();
      if (ownedCanvas) {
        ownedCanvas.width = 0;
        ownedCanvas.height = 0;
      }
    };
  }, [activeEntry?.key, defaultTitleFallback, files.length, mode, t]);

  // Cleanup any in-flight vectorization and timers on unmount
  useEffect(() => {
    return () => {
      finalizeAbortRef.current?.abort();
      if (copiedAllTimerRef.current !== null) {
        window.clearTimeout(copiedAllTimerRef.current);
        copiedAllTimerRef.current = null;
      }
    };
  }, []);

  const tuning = activeEntry?.tuning ?? DEFAULT_VECTORIZE_TUNING;
  const rotateDeg = activeEntry?.rotateDeg ?? 0;
  const cropRect = activeEntry?.cropRect ?? FULL_CROP;
  const title = activeEntry?.title ?? '';

  // Build the scaled rotated (+ cropped when not actively editing crop) preview source canvas
  const previewSourceCanvas = useMemo(() => {
    if (
      !decoded ||
      decoded.kind !== 'raster' ||
      decoded.canvas.width === 0 ||
      decoded.canvas.height === 0
    ) {
      return null;
    }
    const activeCrop = cropEditing || isFullCrop(cropRect) ? null : cropRect;
    return renderTransformedCanvas(decoded.canvas, rotateDeg, activeCrop, PREVIEW_MAX_DIM);
  }, [decoded, rotateDeg, cropRect, cropEditing]);

  useEffect(() => {
    return () => {
      if (previewSourceCanvas) {
        previewSourceCanvas.width = 0;
        previewSourceCanvas.height = 0;
      }
    };
  }, [previewSourceCanvas]);

  // Build reusable dual-resolution + stage-cached preview renderer for the transformed source canvas
  const previewRenderer = useMemo(() => {
    if (!previewSourceCanvas) return null;
    return createStudioPreviewRenderer(previewSourceCanvas);
  }, [previewSourceCanvas]);

  useEffect(() => {
    return () => {
      previewRenderer?.dispose();
    };
  }, [previewRenderer]);

  // Paint the original image canvas only when source/rotation/crop changes (never on slider drags)
  useEffect(() => {
    if (!previewSourceCanvas) return;
    const origCanvas = originalCanvasRef.current;
    if (!origCanvas) return;
    if (
      origCanvas.width !== previewSourceCanvas.width ||
      origCanvas.height !== previewSourceCanvas.height
    ) {
      origCanvas.width = previewSourceCanvas.width;
      origCanvas.height = previewSourceCanvas.height;
    }
    const oCtx = origCanvas.getContext('2d');
    if (oCtx) {
      oCtx.fillStyle = '#FFFFFF';
      oCtx.fillRect(0, 0, origCanvas.width, origCanvas.height);
      oCtx.drawImage(previewSourceCanvas, 0, 0);
    }
  }, [previewSourceCanvas]);

  // Paint tuned binary mask preview:
  // - Warm Stage 1 (Thickness, Cleanup, Hollow Dark Fills, or cached Detail): instant ~4ms rAF at crisp 620px
  // - Cold Stage 1 (new Detail or Preset): cleanly display the original image with a subtle spinner while
  //   the Web Worker computes the crisp 620px mask off-thread, then swap directly to the crisp result.
  useEffect(() => {
    if (!previewRenderer) {
      setPreviewUpdating(false);
      return;
    }
    const isCropped = !isFullCrop(cropRect);

    if (previewRenderer.hasWarmStage(tuning, isCropped)) {
      setPreviewUpdating(false);
      let rafId: number | null = null;
      const paint = () => {
        const previewCanvas = previewCanvasRef.current;
        if (previewCanvas) {
          previewRenderer.renderFromCacheTo(previewCanvas, tuning, isCropped);
        }
      };
      if (typeof requestAnimationFrame === 'function') {
        rafId = requestAnimationFrame(paint);
      } else {
        paint();
      }
      return () => {
        if (rafId !== null && typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(rafId);
        }
      };
    }

    // Cold Stage 1: show the clean original image while computing off-thread
    setPreviewUpdating(true);
    const ac = new AbortController();
    let timerId: number | null = null;

    const run = async () => {
      try {
        await previewRenderer.prepareStageAsync(tuning, isCropped, ac.signal);
        if (ac.signal.aborted) return;
        const previewCanvas = previewCanvasRef.current;
        if (previewCanvas) {
          previewRenderer.renderFromCacheTo(previewCanvas, tuning, isCropped);
        }
        setPreviewUpdating(false);
      } catch (err) {
        if (!ac.signal.aborted && !isImportAbortError(err)) {
          setPreviewUpdating(false);
        }
      }
    };

    if (sliderDragging && typeof window !== 'undefined') {
      // Wait briefly while actively scrubbing Detail so the slider glides effortlessly
      timerId = window.setTimeout(() => {
        void run();
      }, 110);
    } else {
      void run();
    }

    return () => {
      ac.abort();
      if (timerId !== null && typeof window !== 'undefined') {
        window.clearTimeout(timerId);
      }
    };
  }, [previewRenderer, tuning, cropRect, sliderDragging]);

  // Interactive crop drag handler
  const cropDragRef = useRef<{
    handle: CropHandle;
    startX: number;
    startY: number;
    startRect: NormalizedCropRect;
    boxWidth: number;
    boxHeight: number;
  } | null>(null);

  const startCropDrag = useCallback(
    (handle: CropHandle, e: React.PointerEvent<HTMLElement>) => {
      e.preventDefault();
      e.stopPropagation();
      const frame = stageFrameRef.current;
      if (!frame) return;
      const rect = frame.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      cropDragRef.current = {
        handle,
        startX: e.clientX,
        startY: e.clientY,
        startRect: { ...cropRect },
        boxWidth: rect.width,
        boxHeight: rect.height,
      };
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Ignore pointer capture errors
      }
    },
    [cropRect],
  );

  const moveCropDrag = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      const drag = cropDragRef.current;
      if (!drag) return;
      const dx = (e.clientX - drag.startX) / drag.boxWidth;
      const dy = (e.clientY - drag.startY) / drag.boxHeight;
      const r = drag.startRect;

      let nextRect: NormalizedCropRect;
      if (drag.handle === 'move') {
        const w = r.right - r.left;
        const h = r.bottom - r.top;
        const nextLeft = Math.max(0, Math.min(1 - w, r.left + dx));
        const nextTop = Math.max(0, Math.min(1 - h, r.top + dy));
        nextRect = {
          left: nextLeft,
          top: nextTop,
          right: nextLeft + w,
          bottom: nextTop + h,
        };
      } else {
        let left = r.left;
        let top = r.top;
        let right = r.right;
        let bottom = r.bottom;
        if (drag.handle === 'nw' || drag.handle === 'sw') {
          left = Math.min(right - MIN_CROP_SPAN, clamp01(r.left + dx));
        }
        if (drag.handle === 'ne' || drag.handle === 'se') {
          right = Math.max(left + MIN_CROP_SPAN, clamp01(r.right + dx));
        }
        if (drag.handle === 'nw' || drag.handle === 'ne') {
          top = Math.min(bottom - MIN_CROP_SPAN, clamp01(r.top + dy));
        }
        if (drag.handle === 'sw' || drag.handle === 'se') {
          bottom = Math.max(top + MIN_CROP_SPAN, clamp01(r.bottom + dy));
        }
        nextRect = { left, top, right, bottom };
      }
      updateActiveEntry((entry) => ({ ...entry, cropRect: nextRect, customized: true }));
    },
    [updateActiveEntry],
  );

  const endCropDrag = useCallback(() => {
    cropDragRef.current = null;
  }, []);

  // Close on Escape in capture phase so underlying views (e.g. /pages) stay open
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        finalizeAbortRef.current?.abort();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onCancel]);

  const handleSelectPreset = useCallback(
    (preset: VectorizePreset) => {
      updateActiveEntry((entry) => ({
        ...entry,
        tuning: { ...VECTORIZE_PRESETS[preset] },
        customized: preset !== 'auto',
      }));
    },
    [updateActiveEntry],
  );

  const handleReset = useCallback(() => {
    updateActiveEntry((entry) => ({
      ...entry,
      tuning: { ...DEFAULT_VECTORIZE_TUNING },
      rotateDeg: 0,
      cropRect: { ...FULL_CROP },
      customized: false,
    }));
    setCropEditing(false);
    setComparingOriginal(false);
  }, [updateActiveEntry]);

  const handleCopySettingsToAll = useCallback(() => {
    if (!activeEntry) return;
    setQueue((prev) =>
      prev.map((entry) => ({
        ...entry,
        tuning: { ...activeEntry.tuning },
        rotateDeg: activeEntry.rotateDeg,
        customized: true,
      })),
    );
    setCopiedAllFlash(true);
    if (copiedAllTimerRef.current !== null) {
      window.clearTimeout(copiedAllTimerRef.current);
    }
    copiedAllTimerRef.current = window.setTimeout(() => {
      copiedAllTimerRef.current = null;
      setCopiedAllFlash(false);
    }, 1600);
  }, [activeEntry]);

  const hasCustomCrop = !isFullCrop(cropRect);
  const effectiveTargets = mode === 'canvas' ? [activeEntry] : includedEntries;
  const isMultiTargetSubmit = effectiveTargets.length > 1;

  const handleSubmit = useCallback(
    async (openImmediately: boolean) => {
      if (!activeEntry || finalizing) return;
      if (mode === 'gallery' && includedEntries.length === 0) return;

      // Multi-item batch (each item keeps its own independent title, tuning, rotation, and crop!)
      if (isMultiTargetSubmit) {
        const batchItems: StudioBatchImportItem[] = includedEntries.map((entry) => ({
          file: entry.file,
          title: entry.title.trim() || humanizeFilename(entry.file.name) || t('importStudio.defaultTitle'),
          tuning: entry.tuning,
          rotateDeg: entry.rotateDeg,
          cropRect: isFullCrop(entry.cropRect) ? null : entry.cropRect,
          pdfPageNumber: entry.pdfPageNumber,
          pdfBytes: entry.pdfBytes,
        }));
        onConfirm({
          title: batchItems[0].title,
          categoryId,
          tuning: activeEntry.tuning,
          rotateDeg: activeEntry.rotateDeg,
          cropRect: hasCustomCrop ? cropRect : null,
          batchItems,
          openImmediately: false,
        });
        return;
      }

      // Single-target submit: if the single included item isn't the currently decoded one, use batchItems(1)
      const singleTarget = mode === 'canvas' ? activeEntry : includedEntries[0];
      if (!singleTarget) return;
      if (singleTarget.key !== activeEntry.key || !decoded) {
        onConfirm({
          title: singleTarget.title.trim() || humanizeFilename(singleTarget.file.name) || t('importStudio.defaultTitle'),
          categoryId,
          tuning: singleTarget.tuning,
          rotateDeg: singleTarget.rotateDeg,
          cropRect: isFullCrop(singleTarget.cropRect) ? null : singleTarget.cropRect,
          batchItems: [
            {
              file: singleTarget.file,
              title:
                singleTarget.title.trim() ||
                humanizeFilename(singleTarget.file.name) ||
                t('importStudio.defaultTitle'),
              tuning: singleTarget.tuning,
              rotateDeg: singleTarget.rotateDeg,
              cropRect: isFullCrop(singleTarget.cropRect) ? null : singleTarget.cropRect,
              pdfPageNumber: singleTarget.pdfPageNumber,
              pdfBytes: singleTarget.pdfBytes,
            },
          ],
          openImmediately,
        });
        return;
      }

      const finalTitle =
        singleTarget.title.trim() || humanizeFilename(singleTarget.file.name) || t('importStudio.defaultTitle');
      const activeCrop = isFullCrop(singleTarget.cropRect) ? null : singleTarget.cropRect;

      if (decoded.kind === 'svg') {
        const finalSvg = singleTarget.rotateDeg
          ? rotateSvgString(decoded.svg, singleTarget.rotateDeg)
          : decoded.svg;
        onConfirm({
          title: finalTitle,
          categoryId,
          tuning: singleTarget.tuning,
          rotateDeg: singleTarget.rotateDeg,
          cropRect: null,
          vectorizedSingle: {
            svg: finalSvg,
            suggestedColors: decoded.suggestedColors,
          },
          openImmediately,
        });
        return;
      }

      const ac = new AbortController();
      finalizeAbortRef.current = ac;
      setFinalizing(true);
      setFinalizeStage(t('importStudio.vectorizing'));
      try {
        const { svg, suggestedColors } = await convertCanvasToLineArt(decoded.canvas, {
          tuning: singleTarget.tuning,
          cropRect: activeCrop ?? undefined,
          rotateDeg: singleTarget.rotateDeg,
          signal: ac.signal,
          onStage: (stage) => {
            if (stage === 'tracing') setFinalizeStage(t('importStudio.tracing'));
            else if (stage === 'vectorizing') setFinalizeStage(t('importStudio.vectorizing'));
          },
        });
        if (ac.signal.aborted) return;
        onConfirm({
          title: finalTitle,
          categoryId,
          tuning: singleTarget.tuning,
          rotateDeg: singleTarget.rotateDeg,
          cropRect: activeCrop,
          vectorizedSingle: { svg, suggestedColors },
          openImmediately,
        });
      } catch (err) {
        if (!ac.signal.aborted && !isImportAbortError(err)) {
          setDecodeError(
            err instanceof Error && err.message ? err.message : t('importStudio.decodeFailed'),
          );
        }
      } finally {
        if (finalizeAbortRef.current === ac) {
          finalizeAbortRef.current = null;
        }
        setFinalizing(false);
        setFinalizeStage('');
      }
    },
    [
      activeEntry,
      finalizing,
      mode,
      includedEntries,
      isMultiTargetSubmit,
      onConfirm,
      categoryId,
      hasCustomCrop,
      cropRect,
      decoded,
      t,
    ],
  );

  const svgPreviewDataUrl = useMemo(() => {
    if (!decoded || decoded.kind !== 'svg') return null;
    const rotated = rotateDeg ? rotateSvgString(decoded.svg, rotateDeg) : decoded.svg;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(rotated)}`;
  }, [decoded, rotateDeg]);

  const thicknessLabel = useMemo(() => {
    if (tuning.thickness <= -2) return t('importStudio.thicknessExtraThin');
    if (tuning.thickness === -1) return t('importStudio.thicknessThin');
    if (tuning.thickness === 0) return t('importStudio.thicknessNormal');
    if (tuning.thickness === 1) return t('importStudio.thicknessBold');
    if (tuning.thickness === 2) return t('importStudio.thicknessHeavy');
    return t('importStudio.thicknessChunky');
  }, [tuning.thickness, t]);

  const autoDetectedLabel = useMemo(() => {
    if (tuning.preset !== 'auto' || !decoded || decoded.kind !== 'raster') return null;
    if (decoded.autoKind === 'colored-lineart' || decoded.autoKind === 'bw-scan') {
      return t('importStudio.autoDetectedLineArt');
    }
    return t('importStudio.autoDetectedPhoto');
  }, [tuning.preset, decoded, t]);

  const presetItems: Array<{ id: VectorizePreset; label: string }> = [
    { id: 'auto', label: t('importStudio.presetAuto') },
    { id: 'photo', label: t('importStudio.presetPhoto') },
    { id: 'sketch', label: t('importStudio.presetSketch') },
    { id: 'lineart', label: t('importStudio.presetLineArt') },
  ];

  const primaryActionLabel = finalizing
    ? finalizeStage || t('importStudio.vectorizing')
    : isMultiTargetSubmit
      ? t('importStudio.importBatchCount', { count: includedEntries.length })
      : mode === 'canvas'
        ? t('importStudio.startColoring')
        : t('importStudio.addPage');

  const submitDisabled =
    finalizing ||
    (mode === 'gallery' && includedEntries.length === 0) ||
    (!isMultiTargetSubmit && (decoding || Boolean(decodeError)));

  return (
    <div
      className="category-modal-backdrop import-studio-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={t('importStudio.title')}
      onClick={(e) => {
        if (e.target === e.currentTarget && !finalizing) {
          onCancel();
        }
      }}
    >
      <div className="category-modal import-studio-dialog">
        <div className="category-modal-header import-studio-header">
          <div className="import-studio-title-wrap">
            <SlidersHorizontal size={16} aria-hidden="true" />
            <h3>{t('importStudio.title')}</h3>
            {isQueue ? (
              <span className="import-studio-file-pill">
                {t('importStudio.pageOf', { page: activeIndex + 1, total: queue.length })}
              </span>
            ) : activeEntry?.file?.name ? (
              <span className="import-studio-file-pill" title={activeEntry.file.name}>
                {activeEntry.file.name}
              </span>
            ) : null}
          </div>
          <button
            type="button"
            className="icon-btn"
            aria-label={t('common.close')}
            onClick={() => {
              finalizeAbortRef.current?.abort();
              onCancel();
            }}
          >
            <X size={18} />
          </button>
        </div>

        <div className="import-studio-body">
          {/* Left Stage: Queue Bar + Live Preview */}
          <div className="import-studio-stage">
            {isQueue && (
              <div className="import-studio-queue-bar">
                <div className="import-studio-queue-nav">
                  <button
                    type="button"
                    className="import-studio-tool-btn icon-only"
                    disabled={activeIndex <= 0 || finalizing}
                    aria-label={t('importStudio.prevPage')}
                    onClick={() => setActiveIndex((i) => Math.max(0, i - 1))}
                  >
                    <ChevronLeft size={14} />
                  </button>
                  <span className="import-studio-pdf-label">
                    {t('importStudio.pageOf', { page: activeIndex + 1, total: queue.length })}
                  </span>
                  <button
                    type="button"
                    className="import-studio-tool-btn icon-only"
                    disabled={activeIndex >= queue.length - 1 || finalizing}
                    aria-label={t('importStudio.nextPage')}
                    onClick={() => setActiveIndex((i) => Math.min(queue.length - 1, i + 1))}
                  >
                    <ChevronRight size={14} />
                  </button>
                </div>

                <div className="import-studio-queue-actions">
                  {mode === 'gallery' && (
                    <button
                      type="button"
                      className={`import-studio-tool-btn ${!activeEntry?.included ? 'is-skipped' : ''}`}
                      disabled={finalizing}
                      onClick={() =>
                        updateActiveEntry((entry) => ({ ...entry, included: !entry.included }))
                      }
                    >
                      <EyeOff size={13} />
                      <span>
                        {activeEntry?.included
                          ? t('importStudio.skipItem')
                          : t('importStudio.skippedItem')}
                      </span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="import-studio-tool-btn"
                    disabled={finalizing || decoded?.kind === 'svg'}
                    onClick={handleCopySettingsToAll}
                    title={t('importStudio.copyToAllHint')}
                  >
                    {copiedAllFlash ? <Check size={13} /> : <Copy size={13} />}
                    <span>
                      {copiedAllFlash
                        ? t('importStudio.copiedToAll')
                        : t('importStudio.copyToAll')}
                    </span>
                  </button>
                </div>
              </div>
            )}

            <div
              className={`import-studio-stage-inner ${
                mode === 'gallery' && activeEntry && !activeEntry.included ? 'is-item-skipped' : ''
              }`}
            >
              {decoding ? (
                <div className="import-studio-loading">
                  <Loader2 size={24} className="gallery-btn-spin" />
                  <span>{t('importStudio.preparingPreview')}</span>
                </div>
              ) : decodeError ? (
                <div className="import-studio-error" role="alert">
                  <p>{decodeError}</p>
                </div>
              ) : decoded?.kind === 'svg' && svgPreviewDataUrl ? (
                <div className="import-studio-canvas-frame">
                  <img
                    src={svgPreviewDataUrl}
                    alt={title}
                    className="import-studio-svg-preview"
                  />
                </div>
              ) : (
                <div ref={stageFrameRef} className="import-studio-canvas-frame">
                  <canvas
                    ref={originalCanvasRef}
                    className={`import-studio-canvas ${
                      comparingOriginal || cropEditing || previewUpdating
                        ? 'is-visible'
                        : 'is-hidden'
                    }`}
                  />
                  <canvas
                    ref={previewCanvasRef}
                    className={`import-studio-canvas ${
                      comparingOriginal || cropEditing || previewUpdating
                        ? 'is-hidden'
                        : 'is-visible'
                    }`}
                  />
                  {previewUpdating && !cropEditing && !comparingOriginal && (
                    <div className="import-studio-updating-pill" role="status" aria-live="polite">
                      <Loader2 size={13} className="gallery-btn-spin" />
                      <span>{t('importStudio.tracing')}</span>
                    </div>
                  )}
                  {cropEditing && (
                    <div className="import-studio-crop-overlay">
                      <div
                        className="import-studio-crop-box"
                        style={{
                          left: `${cropRect.left * 100}%`,
                          top: `${cropRect.top * 100}%`,
                          width: `${(cropRect.right - cropRect.left) * 100}%`,
                          height: `${(cropRect.bottom - cropRect.top) * 100}%`,
                        }}
                        onPointerDown={(e) => startCropDrag('move', e)}
                        onPointerMove={moveCropDrag}
                        onPointerUp={endCropDrag}
                        onPointerCancel={endCropDrag}
                      >
                        {(['nw', 'ne', 'sw', 'se'] as const).map((corner) => (
                          <button
                            key={corner}
                            type="button"
                            className={`import-studio-crop-handle is-${corner}`}
                            aria-label={t('importStudio.cropCornerAria', { corner })}
                            onPointerDown={(e) => startCropDrag(corner, e)}
                            onPointerMove={moveCropDrag}
                            onPointerUp={endCropDrag}
                            onPointerCancel={endCropDrag}
                          />
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {!decoding && !decodeError && decoded && (
              <div className="import-studio-stage-bar">
                <button
                  type="button"
                  className="import-studio-tool-btn"
                  onClick={() =>
                    updateActiveEntry((entry) => ({
                      ...entry,
                      rotateDeg: ((entry.rotateDeg + 90) % 360) as StudioRotationDeg,
                      customized: true,
                    }))
                  }
                  title={t('importStudio.rotate')}
                >
                  <RotateCw size={14} />
                  <span>{t('importStudio.rotate')}</span>
                </button>

                {decoded.kind === 'raster' && (
                  <>
                    <button
                      type="button"
                      className={`import-studio-tool-btn ${cropEditing ? 'active' : ''}`}
                      onClick={() => {
                        setComparingOriginal(false);
                        setCropEditing((v) => !v);
                      }}
                    >
                      <Crop size={14} />
                      <span>{cropEditing ? t('importStudio.doneCrop') : t('importStudio.crop')}</span>
                    </button>

                    {hasCustomCrop && (
                      <button
                        type="button"
                        className="import-studio-tool-btn"
                        onClick={() =>
                          updateActiveEntry((entry) => ({
                            ...entry,
                            cropRect: { ...FULL_CROP },
                          }))
                        }
                      >
                        <span>{t('importStudio.resetCrop')}</span>
                      </button>
                    )}

                    {!cropEditing && (
                      <button
                        type="button"
                        className={`import-studio-tool-btn ${comparingOriginal ? 'active' : ''}`}
                        onPointerDown={() => setComparingOriginal(true)}
                        onPointerUp={() => setComparingOriginal(false)}
                        onPointerLeave={() => setComparingOriginal(false)}
                        onPointerCancel={() => setComparingOriginal(false)}
                        onKeyDown={(e) => {
                          if (e.key === ' ' || e.key === 'Enter') setComparingOriginal((v) => !v);
                        }}
                        title={t('importStudio.compareHint')}
                      >
                        <Eye size={14} />
                        <span>{t('importStudio.compareOriginal')}</span>
                      </button>
                    )}
                  </>
                )}
              </div>
            )}
          </div>

          {/* Right Column: Per-Item Controls */}
          <div className="import-studio-controls">
            <label className="import-studio-field">
              <span className="import-studio-label">{t('importStudio.pageTitleLabel')}</span>
              <input
                type="text"
                className="import-studio-input"
                value={title}
                onChange={(e) =>
                  updateActiveEntry((entry) => ({ ...entry, title: e.target.value }))
                }
                placeholder={t('importStudio.defaultTitle')}
                maxLength={80}
              />
            </label>

            {mode === 'gallery' && editableCategories.length > 1 && (
              <label className="import-studio-field">
                <span className="import-studio-label">{t('importStudio.categoryLabel')}</span>
                <select
                  className="import-studio-input"
                  value={categoryId}
                  onChange={(e) => setCategoryId(e.target.value)}
                >
                  {editableCategories.map((cat) => (
                    <option key={cat.id} value={cat.id}>
                      {cat.label}
                    </option>
                  ))}
                </select>
              </label>
            )}

            {decoded?.kind === 'svg' ? (
              <div className="import-studio-svg-note">
                <Sparkles size={15} aria-hidden="true" />
                <span>{t('importStudio.svgReadyNote')}</span>
              </div>
            ) : (
              <>
                <div className="import-studio-field">
                  <div className="import-studio-knob-head">
                    <span className="import-studio-label">{t('importStudio.stylePresetLabel')}</span>
                    {autoDetectedLabel && (
                      <span className="import-studio-auto-badge">{autoDetectedLabel}</span>
                    )}
                  </div>
                  <div
                    className="import-studio-presets"
                    role="radiogroup"
                    aria-label={t('importStudio.stylePresetLabel')}
                  >
                    {presetItems.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        role="radio"
                        aria-checked={tuning.preset === p.id}
                        className={`import-studio-preset-btn ${tuning.preset === p.id ? 'active' : ''}`}
                        onClick={() => handleSelectPreset(p.id)}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="import-studio-knob">
                  <div className="import-studio-knob-head">
                    <span className="import-studio-label">{t('importStudio.detailLabel')}</span>
                    <span className="import-studio-value">
                      {tuning.detail > 0 ? `+${tuning.detail}` : `${tuning.detail}`}
                    </span>
                  </div>
                  <PointerRangeSlider
                    min={-100}
                    max={100}
                    step={5}
                    value={tuning.detail}
                    marks={DETAIL_SLIDER_MARKS}
                    showTrackFill
                    pencilOnly={pencilOnly}
                    ariaLabel={t('importStudio.detailLabel')}
                    onDragStart={() => setSliderDragging(true)}
                    onDragEnd={() => setSliderDragging(false)}
                    onChange={(v) =>
                      updateActiveEntry((entry) => ({
                        ...entry,
                        tuning: { ...entry.tuning, detail: v },
                        customized: true,
                      }))
                    }
                  />
                </div>

                <div className="import-studio-knob">
                  <div className="import-studio-knob-head">
                    <span className="import-studio-label">{t('importStudio.thicknessLabel')}</span>
                    <span className="import-studio-value">{thicknessLabel}</span>
                  </div>
                  <PointerRangeSlider
                    min={-2}
                    max={4}
                    step={1}
                    value={tuning.thickness}
                    marks={THICKNESS_SLIDER_MARKS}
                    showTrackFill
                    pencilOnly={pencilOnly}
                    ariaLabel={t('importStudio.thicknessLabel')}
                    onDragStart={() => setSliderDragging(true)}
                    onDragEnd={() => setSliderDragging(false)}
                    onChange={(v) =>
                      updateActiveEntry((entry) => ({
                        ...entry,
                        tuning: { ...entry.tuning, thickness: Math.round(v) },
                        customized: true,
                      }))
                    }
                  />
                </div>

                <div className="import-studio-knob">
                  <div className="import-studio-knob-head">
                    <span className="import-studio-label">{t('importStudio.cleanupLabel')}</span>
                    <span className="import-studio-value">{tuning.cleanup}%</span>
                  </div>
                  <PointerRangeSlider
                    min={0}
                    max={100}
                    step={5}
                    value={tuning.cleanup}
                    marks={CLEANUP_SLIDER_MARKS}
                    showTrackFill
                    pencilOnly={pencilOnly}
                    ariaLabel={t('importStudio.cleanupLabel')}
                    onDragStart={() => setSliderDragging(true)}
                    onDragEnd={() => setSliderDragging(false)}
                    onChange={(v) =>
                      updateActiveEntry((entry) => ({
                        ...entry,
                        tuning: { ...entry.tuning, cleanup: v },
                        customized: true,
                      }))
                    }
                  />
                </div>

                <div className="import-studio-toggle-row">
                  <div className="import-studio-toggle-copy">
                    <span className="import-studio-label">{t('importStudio.hollowFillsLabel')}</span>
                    <span className="import-studio-hint">{t('importStudio.hollowFillsHint')}</span>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={tuning.hollowDarkFills}
                    className={`import-studio-switch ${tuning.hollowDarkFills ? 'is-on' : ''}`}
                    onClick={() =>
                      updateActiveEntry((entry) => ({
                        ...entry,
                        tuning: {
                          ...entry.tuning,
                          hollowDarkFills: !entry.tuning.hollowDarkFills,
                        },
                        customized: true,
                      }))
                    }
                  >
                    <span className="import-studio-switch-thumb" />
                  </button>
                </div>

                {isQueue && (
                  <p className="import-studio-batch-note">
                    {t('importStudio.perItemNote')}
                  </p>
                )}
              </>
            )}

            <div className="import-studio-footer">
              <button
                type="button"
                className="import-studio-reset-btn"
                disabled={finalizing}
                onClick={handleReset}
              >
                <RotateCcw size={14} />
                <span>{t('importStudio.reset')}</span>
              </button>
              <div className="import-studio-submit-group">
                {mode === 'gallery' && !isMultiTargetSubmit && (
                  <button
                    type="button"
                    className="import-studio-secondary-btn"
                    disabled={submitDisabled}
                    onClick={() => void handleSubmit(true)}
                  >
                    {t('importStudio.addAndColor')}
                  </button>
                )}
                <button
                  type="button"
                  className="import-studio-primary-btn"
                  disabled={submitDisabled}
                  onClick={() => void handleSubmit(mode === 'canvas')}
                >
                  {finalizing && <Loader2 size={15} className="gallery-btn-spin" />}
                  <span>{primaryActionLabel}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
