import React, { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import {
  StrokeTool,
  type DrawingOperation,
  type SavedArtwork,
} from '../gen/coloring/v1/artwork_pb';
import {
  ArtworkEngine,
  computeFilmstripSampleSteps,
  computePersistedSnapshotTargetStep,
  renderReplayFilmstripAsync,
  type AsyncRenderHandle,
  type ReplayFilmstripFrame,
} from '../lib/artworkEngine';
import { shouldUseAsyncRender } from '../lib/artworkRenderWorkerProtocol';
import {
  computeRegionClipMask,
  createRegionMaskCanvas,
  getStrokeCompositeOperation,
  maskCanvasToRegion,
  releaseMaskCanvas,
  type RenderCanvas2D,
} from '../lib/artworkOpPrimitives';
import type { FloodFillResult } from '../lib/floodFill';
import {
  findRulerEdgeSnap,
  projectPointToRulerEdge,
  type RulerState,
} from '../lib/rulerGeometry';
import {
  createDragFillSession,
  markFillRegionVisited,
  sampleDragFillSegment,
  shouldAttemptDragFillAt,
  type DragFillSession,
} from '../lib/dragFill';
import {
  CanvasEyedropperLoupe,
  CanvasPencilBadge,
  CanvasQuickShapeBadge,
  CanvasRenderProgressPill,
  CanvasStatusOverlay,
  CanvasToolCursor,
  CanvasZoomPill,
} from './CanvasOverlays';
import {
  ReplayTimeline,
  type ReplayExportProgressState,
  type ReplaySpeed,
} from './ReplayTimeline';
import { downloadBlob, slugifyExportFilename } from '../lib/artworkExport';
import { translate } from '../lib/i18n';
import { shareFileIfSupported, type PopoverAnchor } from '../lib/nativeBridge';
import {
  buildProgressiveStrokePlan,
  ProgressiveStrokeSession,
} from '../lib/progressiveStrokeReplay';
import {
  detectSupportedReplayVideoSpec,
  exportReplayMedia,
  type ReplayExportFormat,
} from '../lib/replayVideoExport';
import {
  extractGlitterSparkles,
  renderGlitterShimmerFrame,
  type GlitterSparkleAnchor,
} from '../lib/brushes/glitterShimmer';
import {
  getBrushRuntimeSpec,
  type ConcreteStrokeTool,
} from '../lib/brushes/runtimeRegistry';
import type { BrushRenderContext, BrushStrokeState } from '../lib/brushes/types';
import { clamp, hexToRgb, normalizeHex } from '../lib/color';
import {
  advancePinchRotation,
  computePinchRotateView,
  computeZoomAdaptiveRotationThresholds,
  createPinchRotationState,
  normalizeAngle,
  rotateViewAroundPivot,
  snapCardinalAngle,
  stageToCanvasPoint,
  type CanvasView,
  type PinchRotationState,
} from '../lib/canvasTransform';
import {
  clearCachedLineArt,
  getAdjustedTraceGuideCanvas,
  getCachedLineArt,
  prepareLineArt,
  resolveLineArtCacheSpec,
  type PreparedLineArt,
} from '../lib/lineArt';
import {
  computeLineArtSourceFingerprint,
  decodeImageUrlToDrawable,
  decodePngBlobToDrawable,
  deletePaintSnapshot,
  readBasePaintSnapshot,
} from '../lib/renderCache';
import { readStoredPngById } from '../lib/pngStore';
import {
  analyzeOperationDiff,
  computeCanvasRenderSignature,
  persistEngineBaseSnapshot,
  resolveBaseSnapshotPlan,
} from '../lib/paintSnapshotFlow';
import { reportAppError } from '../lib/errorReporter';
import { exportArtworkToSvg } from '../lib/svgExport';
import { isThreeFingerSwipeDown } from '../lib/dockLayout';
import {
  canStartHoldEyedropper,
  computePenTiltAndAzimuth,
  HOLD_EYEDROPPER_MAX_TRAVEL_PX,
  HOLD_EYEDROPPER_MS,
  isPalmLikeTouch,
  isWithinHoldEyedropperTolerance,
  mapPenPressure,
  PEN_LOCKOUT_MS,
  penInteraction,
  RELAXED_PALM_CONTACT_PX,
  shouldDropCanvasTouch,
  shouldSuppressCanvasTouch,
  TOUCH_PAN_DEADZONE_PX,
} from '../lib/pencilInteraction';
import { APP_LIFECYCLE_EVENT_NAME, instrumentSound } from '../lib/soundEffects';
import { createFillOp, createStrokeOp } from '../lib/storage';
import { simplifyStrokePoints } from '../lib/strokeCompression';
import {
  advanceInkSpeed,
  computeStraightLineEndpoint,
  createSeededRng,
  INK_DEFAULT_SPEED,
  renderLiveSegmentToScratch,
  stabilizeStrokePoint,
  type StrokePointLike,
} from '../lib/strokeRenderer';
import {
  buildQuickShapeStrokePoints,
  recognizeQuickShape,
  type QuickShapeKind,
  type RecognizedQuickShape,
} from '../lib/quickShape';
import { computePaintCoveragePctFromCanvas } from '../lib/templateProgress';
import { type CardCropPreset } from '../types/sheets';

export interface ColoringCanvasHandle {
  exportPngDataUrl: (options?: { hideTraceGuide?: boolean }) => string | null;
  exportPngBlob: (options?: { hideTraceGuide?: boolean }) => Promise<Blob | null>;
  exportSvgString: () => string | null;
  capturePngBlob: (
    expectedArtworkId: string,
    expectedCursor: number,
    options?: { hideTraceGuide?: boolean },
  ) => Promise<Blob | null>;
  captureThumbnailDataUrl: (expectedArtworkId: string, maxDim?: number) => string | null;
  measurePaintCoveragePct: (expectedArtworkId: string) => number | null;
  isDrawingActive: () => boolean;
  isRenderActive: () => boolean;
  startReplay: () => void;
  stopReplay: () => void;
  resetView: () => void;
  regenerateFromScratch: () => Promise<boolean>;
  notifyRenderCacheCleared: () => void;
}

interface ColoringCanvasProps {
  artwork: SavedArtwork;
  sheetSvgUrl?: string;
  sheetCropPreset?: CardCropPreset;
  /** Optional last-saved composite PNG URL for instant provisional display + drawing while history rebuilds in the background. */
  savedPreviewUrl?: string;
  traceMode: boolean;
  isFillTool: boolean;
  freehandTool: StrokeTool;
  color: string;
  opacity: number;
  brushSize: number; // normalized 0.008 .. 0.085
  guideOpacity: number; // 0 .. 0.85 for Trace mode
  guideVisible: boolean;
  guideStrokeDelta?: number; // canonical px delta to shrink (<0) or grow (>0) trace guide lines
  stayInLines?: boolean; // Color mode: clip freehand strokes to starting boundary region
  paintOverLines?: boolean; // Color mode: render paint on top of black outlines instead of behind them
  eyedropperActive: boolean;
  rulerState?: RulerState;
  pencilOnly: boolean;
  controlsOpen?: boolean;
  suspended?: boolean;
  /** Suppresses the centered loading spinner briefly while a shared-element SheetOpenFlight covers the canvas. */
  suppressLoadingOverlay?: boolean;
  onCommitOperation: (op: DrawingOperation) => void;
  onPickColor: (hex: string, origin?: { x: number; y: number }) => void;
  onUndoGesture: () => void;
  onRedoGesture: () => void;
  onPenDetected: () => void;
  onReplayStateChange: (replaying: boolean) => void;
  onRestoreCursor?: (cursor: number) => void;
  onOpenPages?: () => void;
  onDismissPopovers?: () => void;
  onCanvasDisplayMetrics?: (metrics: { width: number; scale: number }) => void;
  onCanvasReady?: (artworkId: string) => void;
  onSummonDock?: (point: { x: number; y: number }) => void;
  onCanvasSurfaceTouch?: () => void;
  onToast?: (message: string) => void;
}

interface ActiveStrokeState {
  pointerId: number;
  pointerType: string;
  tool: StrokeTool;
  color: string;
  opacity: number;
  size: number;
  seed: number;
  rng: () => number;
  startedAt: number;
  lastPointTime: number;
  lastBatchTime: number;
  inkSpeed: number;
  points: StrokePointLike[];
  lastDrawnIndex: number;
  straightAnchorIndex: number | null;
  quickShape: RecognizedQuickShape | null;
  quickShapeTarget: { x: number; y: number } | null;
  quickShapeConstraintLocked: boolean;
  quickShapeShiftHeldForConstraint: boolean;
  quickShapeShiftDownAt: number;
  quickShapeShiftInitialSnap: boolean;
  quickShapeSnapped: boolean;
  quickShapeLastConstrained: boolean;
  quickShapeSoundAccumPx: number;
  pathLengthPx: number;
  needsFullRedraw: boolean;
  clipRegion: FloodFillResult | null;
  clipMaskCanvas: RenderCanvas2D | null;
  paintOverLines: boolean;
  lastRawPoint: StrokePointLike | null;
  compositeOp: GlobalCompositeOperation;
  usesLiveComposite: boolean;
  isDirectBlend: boolean;
  brushState: BrushStrokeState | null;
  soundStarted: boolean;
  rulerEdgeSign: -1 | 1 | null;
}

interface GesturePoint {
  x: number;
  y: number;
  startX: number;
  startY: number;
  startTime: number;
}

const MAX_SCALE = 6.0;

export const ColoringCanvas = React.forwardRef<ColoringCanvasHandle, ColoringCanvasProps>(
  (
    {
      artwork,
      sheetSvgUrl,
      sheetCropPreset,
      savedPreviewUrl,
      traceMode,
      isFillTool,
      freehandTool,
      color,
      opacity,
      brushSize,
      guideOpacity,
      guideVisible,
      guideStrokeDelta = 0,
      stayInLines = true,
      paintOverLines = false,
      eyedropperActive,
      rulerState,
      pencilOnly,
      controlsOpen = false,
      suspended = false,
      suppressLoadingOverlay = false,
      onCommitOperation,
      onPickColor,
      onUndoGesture,
      onRedoGesture,
      onPenDetected,
      onReplayStateChange,
      onRestoreCursor,
      onOpenPages,
      onDismissPopovers,
      onCanvasDisplayMetrics,
      onCanvasReady,
      onSummonDock,
      onCanvasSurfaceTouch,
      onToast,
    },
    ref,
  ) => {
    const stageRef = useRef<HTMLDivElement>(null);
    const paperTransformRef = useRef<HTMLDivElement>(null);
    const brushCursorRef = useRef<HTMLDivElement>(null);
    const brushCursorVisibleRef = useRef(false);
    const brushCursorPosRef = useRef<{ x: number; y: number } | null>(null);
    const brushCursorNibTwistRef = useRef<string>('0.0deg');
    // GPU-composited stacked canvases: paint (under lines), scratch (live stroke), line (outlines/guide), overPaint (over lines), shimmer (ephemeral glitter glints)
    const paintCanvasRef = useRef<HTMLCanvasElement>(null);
    const scratchCanvasRef = useRef<HTMLCanvasElement>(null);
    const lineCanvasRef = useRef<HTMLCanvasElement>(null);
    const overPaintCanvasRef = useRef<HTMLCanvasElement>(null);
    const shimmerCanvasRef = useRef<HTMLCanvasElement>(null);
    const glitterSparklesRef = useRef<GlitterSparkleAnchor[]>([]);
    const stageRectRef = useRef<{ left: number; top: number; width: number; height: number } | null>(
      null,
    );

    const engineRef = useRef<ArtworkEngine | null>(null);
    const engineIdRef = useRef(0);
    const nextEngineIdRef = useRef(0);
    const [loadedLineArt, setLoadedLineArt] = useState<{
      key: string;
      art: PreparedLineArt;
    } | null>(null);
    const [engineVersion, setEngineVersion] = useState(0);
    const [canvasRestoreGen, setCanvasRestoreGen] = useState(0);
    const [loading, setLoading] = useState(true);
    const [showLoadingOverlay, setShowLoadingOverlay] = useState(false);
    const [slowLoad, setSlowLoad] = useState(false);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [loadRetryCount, setLoadRetryCount] = useState(0);
    const onCanvasReadyRef = useRef(onCanvasReady);
    onCanvasReadyRef.current = onCanvasReady;
    const lastReadySignatureRef = useRef('');
    const emitCanvasReady = useCallback((readyArtworkId: string, readySheetKey: string) => {
      const sig = `${readyArtworkId}|${readySheetKey}`;
      if (lastReadySignatureRef.current === sig) return;
      lastReadySignatureRef.current = sig;
      onCanvasReadyRef.current?.(readyArtworkId);
    }, []);

    // Off-main-thread render progress & cancellation refs
    const renderJobRef = useRef<AsyncRenderHandle<unknown> | null>(null);
    const renderJobKindRef = useRef<'render' | 'filmstrip'>('render');
    const renderShowTimerRef = useRef<number | null>(null);
    const renderActiveRef = useRef(false);
    const hydratingSnapshotRef = useRef(false);
    const paintHydrationTokenRef = useRef(0);
    const paintSnapshotTimerRef = useRef<number | null>(null);
    const pendingSnapshotSaveRef = useRef<(() => void) | null>(null);
    const lastSavedPaintFingerprintRef = useRef('');
    const savedPreviewUrlRef = useRef(savedPreviewUrl);
    savedPreviewUrlRef.current = savedPreviewUrl;
    const rulerStateRef = useRef<RulerState | undefined>(rulerState);
    rulerStateRef.current = rulerState;
    const latestArtworkRef = useRef<{
      id: string;
      operations: typeof artwork.operations;
      cursor: number;
    }>({
      id: artwork.id,
      operations: artwork.operations,
      cursor: Math.max(0, Math.min(artwork.cursor, artwork.operations.length)),
    });
    latestArtworkRef.current = {
      id: artwork.id,
      operations: artwork.operations,
      cursor: Math.max(0, Math.min(artwork.cursor, artwork.operations.length)),
    };
    const backgroundCatchupRef = useRef<{
      mode: 'checkpoint-warmup' | 'cold-rebuild';
      token: number;
      artworkId: string;
      floorCursor: number;
      startIdx: number;
      targetCursor: number;
      completedOps: number;
      totalOps: number;
      promotedForUndo: boolean;
      readyToSwap: boolean;
      shadowEngine: ArtworkEngine;
      handle: AsyncRenderHandle<boolean> | null;
    } | null>(null);
    const tryFlushPendingBackgroundSwapRef = useRef<(() => void) | null>(null);
    const [renderProgress, setRenderProgress] = useState<{
      active: boolean;
      visible: boolean;
      cancelled: boolean;
      completed: number;
      total: number;
      label: string;
    }>({
      active: false,
      visible: false,
      cancelled: false,
      completed: 0,
      total: 0,
      label: translate('canvas.renderingArtwork'),
    });

    const clearPaintSnapshotTimer = useCallback(() => {
      if (paintSnapshotTimerRef.current !== null) {
        window.clearTimeout(paintSnapshotTimerRef.current);
        paintSnapshotTimerRef.current = null;
      }
      pendingSnapshotSaveRef.current = null;
    }, []);

    const flushPendingPaintSnapshot = useCallback(() => {
      if (paintSnapshotTimerRef.current !== null) {
        window.clearTimeout(paintSnapshotTimerRef.current);
        paintSnapshotTimerRef.current = null;
      }
      const pending = pendingSnapshotSaveRef.current;
      pendingSnapshotSaveRef.current = null;
      if (pending) {
        pending();
      }
    }, []);

    const cancelBackgroundCatchup = useCallback((hard = false) => {
      const bg = backgroundCatchupRef.current;
      if (!bg) return;
      backgroundCatchupRef.current = null;
      if (bg.handle) {
        const job = bg.handle;
        bg.handle = null;
        job.cancel(hard);
      }
      bg.shadowEngine.dispose();
    }, []);

    const cancelPendingRender = useCallback(
      (hard = false, options?: { preserveHydrationToken?: boolean }) => {
        if (!options?.preserveHydrationToken) {
          paintHydrationTokenRef.current += 1;
          hydratingSnapshotRef.current = false;
        }
        cancelBackgroundCatchup(hard);
        if (renderShowTimerRef.current !== null) {
          window.clearTimeout(renderShowTimerRef.current);
          renderShowTimerRef.current = null;
        }
        if (renderJobRef.current) {
          const job = renderJobRef.current;
          renderJobRef.current = null;
          job.cancel(hard);
        }
        renderActiveRef.current = false;
        setRenderProgress((prev) =>
          prev.active || prev.visible || prev.cancelled
            ? { ...prev, active: false, visible: false, cancelled: false }
            : prev,
        );
      },
      [cancelBackgroundCatchup],
    );

    // Keep cache keys unified across canvas, gallery, and export, and stable even after background
    // base-SVG backfill populates `artwork.customSheetSvg` for built-in catalog sheets.
    const lineArtSpec = resolveLineArtCacheSpec({
      sheetId: artwork.sheetId,
      baseSheet: artwork.baseSheet,
      customSheetSvg: artwork.customSheetSvg,
      sheetSvgUrl,
      cropPreset: sheetCropPreset,
      traceMode,
    });
    const sheetCacheKey = lineArtSpec.cacheKey;
    const isBlankPage = lineArtSpec.isBlankPage;
    const lineArtSourceFingerprint = computeLineArtSourceFingerprint(lineArtSpec.source);
    const lineArtSourceRef = useRef(lineArtSpec.source);
    lineArtSourceRef.current = lineArtSpec.source;
    const snapshotSheetKey = artwork.sheetId
      ? `sheet:${artwork.sheetId}`
      : sheetCacheKey;
    const snapshotSheetKeyRef = useRef(snapshotSheetKey);
    snapshotSheetKeyRef.current = snapshotSheetKey;
    const syncCachedLineArt = getCachedLineArt(sheetCacheKey, lineArtSourceFingerprint) ?? null;
    const lineArt =
      loadedLineArt && loadedLineArt.key === sheetCacheKey
        ? loadedLineArt.art
        : syncCachedLineArt;
    const isSheetLoading = !loadError && (!lineArt || (loading && !syncCachedLineArt));

    // Viewport pan/zoom/rotate transform (CSS pixels inside stageRef)
    const [view, setView] = useState<CanvasView>({ x: 0, y: 0, scale: 1, rotation: 0 });
    const viewRef = useRef<CanvasView>(view);
    const viewRafRef = useRef<number | null>(null);
    const viewSyncTimerRef = useRef<number | null>(null);
    const fitScaleRef = useRef(1);
    const lastFittedSheetKeyRef = useRef<string>('');

    // Synchronously compute fitted view before first paint whenever a cached sheet swaps in,
    // preventing any 1-frame flash at the previous sheet's pan/zoom or unscaled (0,0,1) transform.
    if (lineArt && lastFittedSheetKeyRef.current !== sheetCacheKey) {
      const stageRect = stageRectRef.current;
      if (stageRect && stageRect.width > 40 && stageRect.height > 40) {
        const isCompact = stageRect.width <= 680;
        const padX = isCompact ? 14 : 36;
        const padTop = isCompact ? 68 : 74;
        const padBottom = isCompact ? 136 : 108;
        const availW = Math.max(120, stageRect.width - padX * 2);
        const availH = Math.max(120, stageRect.height - padTop - padBottom);
        const scale = Math.min(availW / lineArt.width, availH / lineArt.height);
        fitScaleRef.current = scale;
        viewRef.current = {
          x: (stageRect.width - lineArt.width * scale) * 0.5,
          y: padTop + (availH - lineArt.height * scale) * 0.5,
          scale,
          rotation: 0,
        };
        lastFittedSheetKeyRef.current = sheetCacheKey;
      }
    }

    const applyPaperTransformDom = useCallback((v: CanvasView, snapToDevicePixel: boolean) => {
      const el = paperTransformRef.current;
      if (!el) return;
      const dpr = typeof window !== 'undefined' ? Math.max(1, window.devicePixelRatio || 1) : 1;
      const rx =
        snapToDevicePixel && Math.abs(v.rotation) < 1e-4 ? Math.round(v.x * dpr) / dpr : v.x;
      const ry =
        snapToDevicePixel && Math.abs(v.rotation) < 1e-4 ? Math.round(v.y * dpr) / dpr : v.y;
      el.style.transform = `translate3d(${rx}px, ${ry}px, 0) rotate(${v.rotation}rad) scale(${v.scale})`;
    }, []);

    const commitLiveView = useCallback(
      (next?: CanvasView) => {
        if (viewRafRef.current !== null) {
          cancelAnimationFrame(viewRafRef.current);
          viewRafRef.current = null;
        }
        if (viewSyncTimerRef.current !== null) {
          window.clearTimeout(viewSyncTimerRef.current);
          viewSyncTimerRef.current = null;
        }
        const resolved = next ?? viewRef.current;
        viewRef.current = resolved;
        applyPaperTransformDom(resolved, true);
        setView({ ...resolved });
      },
      [applyPaperTransformDom],
    );

    const applyLiveView = useCallback(
      (next: CanvasView, options?: { syncHud?: boolean }) => {
        const prev = viewRef.current;
        const scaleOrRotChanged =
          Math.abs(next.scale - prev.scale) > 1e-4 ||
          Math.abs(next.rotation - prev.rotation) > 1e-4;
        viewRef.current = next;

        if (viewRafRef.current === null) {
          viewRafRef.current = requestAnimationFrame(() => {
            viewRafRef.current = null;
            applyPaperTransformDom(viewRef.current, false);
          });
        }

        if (options?.syncHud && scaleOrRotChanged && viewSyncTimerRef.current === null) {
          viewSyncTimerRef.current = window.setTimeout(() => {
            viewSyncTimerRef.current = null;
            setView({ ...viewRef.current });
          }, 120);
        }
      },
      [applyPaperTransformDom],
    );

    const lineArtWidth = lineArt?.width ?? 0;
    useEffect(() => {
      if (
        !onCanvasDisplayMetrics ||
        lineArtWidth <= 0 ||
        !Number.isFinite(view.scale) ||
        view.scale <= 0
      ) {
        return;
      }
      onCanvasDisplayMetrics({ width: lineArtWidth, scale: view.scale });
    }, [lineArtWidth, view.scale, onCanvasDisplayMetrics]);

    const [spacePressed, setSpacePressed] = useState(false);
    const shiftPressedRef = useRef(false);
    const [isPanning, setIsPanning] = useState(false);
    const [loupe, setLoupe] = useState<{ x: number; y: number; hex: string } | null>(null);
    const loupeRef = useRef<{ x: number; y: number; hex: string } | null>(null);

    // Replay timeline state
    const [replayProgress, setReplayProgress] = useState<{
      active: boolean;
      playing: boolean;
      step: number;
      total: number;
      speed: ReplaySpeed;
    }>({ active: false, playing: false, step: 0, total: 0, speed: 1 });
    const [replayFrames, setReplayFrames] = useState<ReplayFilmstripFrame[]>([]);
    const replayTimerRef = useRef<number | null>(null);
    const replayFrameRafRef = useRef<number | null>(null);
    const replaySpeedRef = useRef<ReplaySpeed>(1);
    const replayStepRef = useRef(0);
    const replayTotalRef = useRef(0);
    const replayActiveRef = useRef(false);
    const replayPlayingRef = useRef(false);
    const replayPlayTokenRef = useRef(0);
    const replayStepJobRef = useRef<AsyncRenderHandle<boolean> | null>(null);
    const replayStrokeSessionRef = useRef<{
      session: ProgressiveStrokeSession;
      stepAfter: number;
    } | null>(null);
    const replayFilmstripJobRef = useRef<AsyncRenderHandle<ReplayFilmstripFrame[] | null> | null>(
      null,
    );
    const replaySeekRafRef = useRef<number | null>(null);
    const pendingReplaySeekStepRef = useRef<number | null>(null);
    const replaySeekInFlightRef = useRef<{ step: number; startedAt: number } | null>(null);
    const replayExportAbortRef = useRef<AbortController | null>(null);
    const [replayFilmstripProgress, setReplayFilmstripProgress] = useState<{
      completed: number;
      total: number;
    } | null>(null);
    const [replayExportProgress, setReplayExportProgress] =
      useState<ReplayExportProgressState | null>(null);
    const replayVideoSpecRef = useRef(detectSupportedReplayVideoSpec());
    replayActiveRef.current = replayProgress.active;

    // Active pointer, rAF stroke batching, & multi-touch gesture refs
    const activeStrokeRef = useRef<ActiveStrokeState | null>(null);
    const strokeRafRef = useRef<number | null>(null);
    const quickShapeConstraintTouchesRef = useRef<
      Map<string, { startX: number; startY: number; startTime: number; isInitialSnap: boolean }>
    >(new Map());
    const lastQuickShapeSecondaryDownRef = useRef<{ at: number; x: number; y: number } | null>(
      null,
    );
    const lastQuickShapeToggleAtRef = useRef(0);
    const [activeQuickShapeState, setActiveQuickShapeState] = useState<{
      kind: QuickShapeKind;
      constrained: boolean;
    } | null>(null);
    const holdEyedropperTimerRef = useRef<number | null>(null);
    const holdEyedropperPendingRef = useRef<{
      pointerId: number;
      pointerType: string;
      startX: number;
      startY: number;
      currentX: number;
      currentY: number;
      travelPx: number;
    } | null>(null);
    const holdEyedropperRef = useRef(false);
    const [holdEyedropperActive, setHoldEyedropperActive] = useState(false);
    const touchPointersRef = useRef<Map<number, GesturePoint>>(new Map());
    const lastTouchTimeRef = useRef(0);
    const maxTouchCountRef = useRef(0);
    const gestureStartTimeRef = useRef(0);
    const wasMultiTouchRef = useRef(false);
    const suppressedTouchIdsRef = useRef<Set<number>>(new Set());
    const pendingFillTapRef = useRef<{
      pointerId: number;
      startX: number;
      startY: number;
      nx: number;
      ny: number;
      dynamicBoundary: boolean;
    } | null>(null);
    const dragFillRef = useRef<DragFillSession | null>(null);
    const pinchStartRef = useRef<{
      pointerIds: [number, number];
      dist: number;
      midX: number;
      midY: number;
      startView: CanvasView;
      rotationState: PinchRotationState;
    } | null>(null);
    const panDragRef = useRef<{
      pointerId: number;
      startX: number;
      startY: number;
      viewX: number;
      viewY: number;
      activated: boolean;
      isTouch: boolean;
      isMiddleClick?: boolean;
      startedAt?: number;
    } | null>(null);
    const eyedropperPointerRef = useRef<number | null>(null);
    const penSeenRef = useRef(false);
    const threeFingerSwipeRef = useRef<{
      startX: number;
      startY: number;
      startedAt: number;
      triggered: boolean;
    } | null>(null);

    useEffect(() => {
      threeFingerSwipeRef.current = null;
    }, [artwork.id, controlsOpen, eyedropperActive]);

    const clearHoldEyedropperTimer = useCallback(() => {
      if (holdEyedropperTimerRef.current !== null) {
        window.clearTimeout(holdEyedropperTimerRef.current);
        holdEyedropperTimerRef.current = null;
      }
      holdEyedropperPendingRef.current = null;
    }, []);

    const exitHoldEyedropper = useCallback((clearLoupe = false) => {
      if (holdEyedropperRef.current) {
        holdEyedropperRef.current = false;
        setHoldEyedropperActive(false);
      }
      if (clearLoupe) {
        eyedropperPointerRef.current = null;
        loupeRef.current = null;
        setLoupe(null);
      }
    }, []);

    const isTraceMode = traceMode && !isBlankPage;
    const isPaintOverLines = !isTraceMode && !isBlankPage && paintOverLines;
    const effectiveGuideOpacity = guideVisible ? guideOpacity : 0;

    const computeFitView = useCallback((art: PreparedLineArt): CanvasView | null => {
      const stage = stageRef.current;
      let rect: { width: number; height: number } | null = null;
      if (stage) {
        const r = stage.getBoundingClientRect();
        if (r.width > 40 && r.height > 40) {
          stageRectRef.current = { left: r.left, top: r.top, width: r.width, height: r.height };
          rect = r;
        }
      }
      if (!rect && stageRectRef.current && stageRectRef.current.width > 40 && stageRectRef.current.height > 40) {
        rect = stageRectRef.current;
      }
      if (!rect) return null;
      const isCompact = rect.width <= 680;
      const padX = isCompact ? 14 : 36;
      const padTop = isCompact ? 68 : 74;
      const padBottom = isCompact ? 136 : 108;
      const availW = Math.max(120, rect.width - padX * 2);
      const availH = Math.max(120, rect.height - padTop - padBottom);
      const scale = Math.min(availW / art.width, availH / art.height);
      const x = (rect.width - art.width * scale) * 0.5;
      const y = padTop + (availH - art.height * scale) * 0.5;
      return { x, y, scale, rotation: 0 };
    }, []);

    // Compute fit-to-stage view transform with comfortable breathing room for floating iOS Notes chrome
    const fitToStage = useCallback(
      (art: PreparedLineArt) => {
        const fitted = computeFitView(art);
        if (!fitted) return;
        fitScaleRef.current = fitted.scale;
        commitLiveView(fitted);
      },
      [computeFitView, commitLiveView],
    );

    // Load & rasterize line art when the underlying sheet changes (avoid reloading or resetting
    // pan/zoom when background base-SVG backfill populates `artwork.customSheetSvg` on catalog sheets)
    useEffect(() => {
      let cancelled = false;
      setLoadError(null);

      const cached = getCachedLineArt(sheetCacheKey, lineArtSourceFingerprint);
      if (cached) {
        const fitted = computeFitView(cached);
        if (fitted) {
          fitScaleRef.current = fitted.scale;
          viewRef.current = fitted;
          lastFittedSheetKeyRef.current = sheetCacheKey;
          applyPaperTransformDom(fitted, true);
          setView((prev) =>
            Math.abs(prev.x - fitted.x) < 0.01 &&
            Math.abs(prev.y - fitted.y) < 0.01 &&
            Math.abs(prev.scale - fitted.scale) < 1e-4 &&
            Math.abs(prev.rotation) < 1e-4
              ? prev
              : fitted,
          );
        }
        setLoadedLineArt((prev) =>
          prev && prev.key === sheetCacheKey && prev.art === cached
            ? prev
            : { key: sheetCacheKey, art: cached },
        );
        setLoading(false);
        return;
      }

      lastReadySignatureRef.current = '';
      setLoading(true);
      engineRef.current = null;

      prepareLineArt(sheetCacheKey, lineArtSourceRef.current)
        .then((prepared) => {
          if (cancelled) return;
          const fitted = computeFitView(prepared);
          if (fitted) {
            fitScaleRef.current = fitted.scale;
            viewRef.current = fitted;
            lastFittedSheetKeyRef.current = sheetCacheKey;
            setView(fitted);
          }
          setLoadedLineArt({ key: sheetCacheKey, art: prepared });
          setLoading(false);
        })
        .catch((err) => {
          if (cancelled) return;
          const message = err instanceof Error ? err.message : 'Could not load coloring page';
          reportAppError('Sheet load', err);
          setLoadError(message);
          setLoading(false);
          emitCanvasReady(latestArtworkRef.current.id, sheetCacheKey);
        });

      return () => {
        cancelled = true;
      };
    }, [
      sheetCacheKey,
      lineArtSourceFingerprint,
      computeFitView,
      applyPaperTransformDom,
      emitCanvasReady,
      loadRetryCount,
    ]);

    // Delay showing the centered loading spinner so fast / animated transitions never flash it
    useEffect(() => {
      if (!isSheetLoading) {
        setShowLoadingOverlay(false);
        return;
      }
      const delayMs = suppressLoadingOverlay ? 950 : 320;
      const timer = window.setTimeout(() => setShowLoadingOverlay(true), delayMs);
      return () => window.clearTimeout(timer);
    }, [isSheetLoading, suppressLoadingOverlay, sheetCacheKey, loadRetryCount]);

    useEffect(() => {
      if (!isSheetLoading) {
        setSlowLoad(false);
        return;
      }
      const timer = window.setTimeout(() => setSlowLoad(true), 3000);
      return () => window.clearTimeout(timer);
    }, [isSheetLoading, sheetCacheKey, loadRetryCount]);

    // Bind ArtworkEngine directly to the visible GPU-composited paint, scratch, and over-paint <canvas> elements
    useEffect(() => {
      if (!lineArt || isSheetLoading) return;
      const paintEl = paintCanvasRef.current;
      const scratchEl = scratchCanvasRef.current;
      const overPaintEl = overPaintCanvasRef.current;
      if (!paintEl || !scratchEl || !overPaintEl) return;

      const engine = new ArtworkEngine(lineArt, paintEl, scratchEl, overPaintEl);
      const nextEngineId = ++nextEngineIdRef.current;
      engineRef.current = engine;
      engineIdRef.current = nextEngineId;
      setEngineVersion(nextEngineId);
      return () => {
        flushPendingPaintSnapshot();
        clearPaintSnapshotTimer();
        if (replayStrokeSessionRef.current) {
          const active = replayStrokeSessionRef.current;
          replayStrokeSessionRef.current = null;
          active.session.cancel();
        }
        if (replayFilmstripJobRef.current) {
          const fsJob = replayFilmstripJobRef.current;
          replayFilmstripJobRef.current = null;
          fsJob.cancel(true);
        }
        setReplayFilmstripProgress(null);
        cancelPendingRender();
        lastArtworkIdRef.current = '';
        activeRenderSignatureRef.current = '';
        engine.dispose();
        if (engineRef.current === engine) {
          engineRef.current = null;
          engineIdRef.current = 0;
        }
      };
    }, [
      lineArt,
      isSheetLoading,
      canvasRestoreGen,
      cancelPendingRender,
      clearPaintSnapshotTimer,
      flushPendingPaintSnapshot,
    ]);

    // Flush any debounced paint snapshot immediately when opening Pages/My Book/About
    useEffect(() => {
      if (suspended) {
        flushPendingPaintSnapshot();
      }
    }, [suspended, flushPendingPaintSnapshot]);

    // Recover automatically if iOS/iPadOS/Android or desktop evicts GPU-backed 2D canvas surfaces across sleep
    useEffect(() => {
      if (!lineArt || isSheetLoading) return;
      const canvases = [
        paintCanvasRef.current,
        scratchCanvasRef.current,
        lineCanvasRef.current,
        overPaintCanvasRef.current,
      ].filter((el): el is HTMLCanvasElement => Boolean(el));
      if (canvases.length === 0) return;

      let restoreRaf: number | null = null;
      const onContextLost = (e: Event) => {
        e.preventDefault();
      };
      const onContextRestored = () => {
        if (restoreRaf !== null) return;
        restoreRaf = requestAnimationFrame(() => {
          restoreRaf = null;
          setCanvasRestoreGen((g) => g + 1);
        });
      };

      for (const el of canvases) {
        el.addEventListener('contextlost', onContextLost);
        el.addEventListener('contextrestored', onContextRestored);
      }
      return () => {
        if (restoreRaf !== null) {
          cancelAnimationFrame(restoreRaf);
        }
        for (const el of canvases) {
          el.removeEventListener('contextlost', onContextLost);
          el.removeEventListener('contextrestored', onContextRestored);
        }
      };
    }, [lineArt, isSheetLoading]);

    // Draw line overlay / trace guide canvas whenever artwork, sheet, mode, or guide line thickness changes
    useEffect(() => {
      if (!lineArt || isSheetLoading) return;
      const lineEl = lineCanvasRef.current;
      if (!lineEl) return;
      const ctx = lineEl.getContext('2d');
      if (!ctx) return;

      ctx.clearRect(0, 0, lineArt.width, lineArt.height);
      const source = isTraceMode
        ? getAdjustedTraceGuideCanvas(lineArt, guideStrokeDelta)
        : lineArt.lineOverlayCanvas;
      ctx.drawImage(source, 0, 0);
    }, [artwork.id, lineArt, isSheetLoading, isTraceMode, guideStrokeDelta, canvasRestoreGen]);

    // Check quickly whether any active stroke uses Glitter so non-glitter pages never allocate a shimmer GPU canvas
    const hasActiveGlitter = useMemo(() => {
      const limit = Math.max(0, Math.min(artwork.cursor, artwork.operations.length));
      for (let i = 0; i < limit; i++) {
        const op = artwork.operations[i];
        if (op.action.case === 'stroke' && op.action.value.tool === StrokeTool.GLITTER) {
          return true;
        }
      }
      return false;
    }, [artwork.operations, artwork.cursor]);

    // Ephemeral live shimmer animation for committed Glitter strokes (0 GPU memory & 0 CPU when page has no glitter)
    useEffect(() => {
      if (!hasActiveGlitter || !lineArt || isSheetLoading) {
        glitterSparklesRef.current = [];
        return;
      }
      const shimmerEl = shimmerCanvasRef.current;
      if (!shimmerEl) {
        glitterSparklesRef.current = [];
        return;
      }
      const shimmerCtx = shimmerEl.getContext('2d');
      if (!shimmerCtx) return;

      const shimmerW = shimmerEl.width;
      const shimmerH = shimmerEl.height;

      const reducedMotion =
        typeof window !== 'undefined' &&
        window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      if (reducedMotion || suspended || replayProgress.active || renderProgress.active) {
        glitterSparklesRef.current = [];
        shimmerCtx.clearRect(0, 0, shimmerW, shimmerH);
        return;
      }

      const engine = engineRef.current;
      const sparkles = extractGlitterSparkles(
        artwork.operations,
        artwork.cursor,
        lineArt.width,
        lineArt.height,
        {
          paintCtx: engine?.paintCtx ?? null,
          overPaintCtx: engine?.hasOverPaint ? engine.overPaintCtx : null,
          boundaryMask: isTraceMode || isBlankPage ? null : lineArt.boundaryMask,
        },
      );
      glitterSparklesRef.current = sparkles;

      if (sparkles.length === 0) {
        shimmerCtx.clearRect(0, 0, shimmerW, shimmerH);
        return;
      }

      const scaleX = shimmerW / lineArt.width;
      const scaleY = shimmerH / lineArt.height;
      let rafId = 0;
      let lastDrawAt = 0;
      const tick = (now: number) => {
        rafId = requestAnimationFrame(tick);
        if (typeof document !== 'undefined' && document.hidden) return;
        if (now - lastDrawAt < 42) return; // ~24 fps keeps shimmer silky and battery-friendly
        lastDrawAt = now;
        shimmerCtx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
        renderGlitterShimmerFrame(
          shimmerCtx,
          glitterSparklesRef.current,
          now * 0.001,
          lineArt.width,
          lineArt.height,
        );
      };
      rafId = requestAnimationFrame(tick);
      return () => {
        cancelAnimationFrame(rafId);
        shimmerCtx.setTransform(1, 0, 0, 1, 0, 0);
        shimmerCtx.clearRect(0, 0, shimmerW, shimmerH);
      };
    }, [
      hasActiveGlitter,
      artwork.id,
      artwork.operations,
      artwork.cursor,
      lineArt,
      isSheetLoading,
      suspended,
      replayProgress.active,
      renderProgress.active,
      isTraceMode,
      isBlankPage,
      engineVersion,
      canvasRestoreGen,
    ]);

    // Refit cleanly on container resize (e.g. iPad orientation flip)
    useEffect(() => {
      if (!lineArt) return;
      const stage = stageRef.current;
      if (!stage) return;
      const ro = new ResizeObserver(() => {
        const r = stage.getBoundingClientRect();
        stageRectRef.current = { left: r.left, top: r.top, width: r.width, height: r.height };
        fitToStage(lineArt);
      });
      const initRect = stage.getBoundingClientRect();
      stageRectRef.current = {
        left: initRect.left,
        top: initRect.top,
        width: initRect.width,
        height: initRect.height,
      };
      ro.observe(stage);
      return () => ro.disconnect();
    }, [lineArt, fitToStage]);

    // Replay operations whenever artwork ops or cursor changes (no-op when live stroke already committed)
    const lastArtworkIdRef = useRef<string>('');
    const preserveViewOnNextSwitchRef = useRef<boolean>(false);
    const lastOpsRef = useRef(artwork.operations);
    const lastCursorRef = useRef(0);
    const activeRenderSignatureRef = useRef<string>('');

    const runCanvasRender = useCallback(
      (
        engine: ArtworkEngine,
        operations: typeof artwork.operations,
        cursor: number,
        options?: {
          forceFull?: boolean;
          captureCheckpoints?: boolean;
          label?: string;
          showDelayMs?: number;
          preserveHydrationToken?: boolean;
        },
      ): Promise<boolean> => {
        cancelPendingRender(false, {
          preserveHydrationToken: options?.preserveHydrationToken,
        });
        const total = Math.max(0, Math.min(cursor, operations.length));
        const label = options?.label ?? translate('canvas.renderingArtwork');
        let handle: AsyncRenderHandle<boolean> | null = null;
        handle = engine.renderUpToAsync(operations, cursor, {
          forceFull: options?.forceFull,
          captureCheckpoints: options?.captureCheckpoints,
          maskKey: sheetCacheKey,
          onProgress: (completed, jobTotal) => {
            if (!handle || renderJobRef.current !== handle) return;
            setRenderProgress((prev) => ({
              ...prev,
              completed,
              total: jobTotal,
            }));
          },
        });

        if (!handle.isAsync) {
          return handle.promise;
        }

        renderJobRef.current = handle;
        renderJobKindRef.current = 'render';
        renderActiveRef.current = true;
        setRenderProgress({
          active: true,
          visible: false,
          cancelled: false,
          completed: handle.startIdx ?? 0,
          total,
          label,
        });
        renderShowTimerRef.current = window.setTimeout(() => {
          renderShowTimerRef.current = null;
          if (renderJobRef.current === handle) {
            setRenderProgress((prev) => (prev.active ? { ...prev, visible: true } : prev));
          }
        }, options?.showDelayMs ?? 260);

        return handle.promise.finally(() => {
          if (renderJobRef.current === handle) {
            if (renderShowTimerRef.current !== null) {
              window.clearTimeout(renderShowTimerRef.current);
              renderShowTimerRef.current = null;
            }
            renderJobRef.current = null;
            renderActiveRef.current = false;
            setRenderProgress((prev) => ({
              ...prev,
              active: false,
              visible: false,
              cancelled: false,
            }));
          }
        });
      },
      [cancelPendingRender, sheetCacheKey],
    );

    const handleUserCancelRender = useCallback(() => {
      const kind = renderJobKindRef.current;
      activeRenderSignatureRef.current = '';
      if (renderShowTimerRef.current !== null) {
        window.clearTimeout(renderShowTimerRef.current);
        renderShowTimerRef.current = null;
      }
      if (renderJobRef.current) {
        const job = renderJobRef.current;
        renderJobRef.current = null;
        // Hard-terminate the worker so even a massive single stroke stops in <1ms
        job.cancel(true);
      }
      if (backgroundCatchupRef.current) {
        cancelBackgroundCatchup(true);
      }
      if (kind === 'filmstrip') {
        renderActiveRef.current = false;
        setRenderProgress((prev) => ({
          ...prev,
          active: false,
          visible: false,
          cancelled: false,
        }));
      } else {
        // Keep drawing/saving guarded until user resumes or switches pages
        renderActiveRef.current = true;
        setRenderProgress((prev) => ({
          ...prev,
          active: false,
          visible: true,
          cancelled: true,
          label: translate('canvas.renderingCancelled'),
        }));
      }
    }, [cancelBackgroundCatchup]);

    const schedulePaintSnapshotSave = useCallback(
      (
        engine: ArtworkEngine,
        artworkId: string,
        sheetKey: string,
        operations: typeof artwork.operations,
        cursor: number,
        delayMs = 950,
        includeExact?: boolean,
      ) => {
        clearPaintSnapshotTimer();
        // Only persist exact separated layers when reopening from 0 would be asynchronous;
        // tiny <=2-fill / <=24-stroke sheets already replay synchronously in <5ms and should not
        // evict heavier artworks from the 80-slot renderCache.
        const resolvedIncludeExact =
          includeExact ?? (cursor > 0 && shouldUseAsyncRender(operations, 0, cursor));
        const initialPlan = resolveBaseSnapshotPlan({
          engine,
          artworkId,
          sheetKey,
          operations,
          cursor,
          includeExact: resolvedIncludeExact,
        });
        if (!initialPlan || lastSavedPaintFingerprintRef.current === initialPlan.savedSnapshotKey) {
          return;
        }

        const runSave = () => {
          paintSnapshotTimerRef.current = null;
          pendingSnapshotSaveRef.current = null;
          if (engineRef.current !== engine) return;
          // Never persist a read-only flattened cold-rebuild backdrop into renderCache
          if (backgroundCatchupRef.current?.mode === 'cold-rebuild') return;
          if (activeStrokeRef.current !== null || renderActiveRef.current) {
            pendingSnapshotSaveRef.current = runSave;
            paintSnapshotTimerRef.current = window.setTimeout(runSave, 500);
            return;
          }
          void persistEngineBaseSnapshot({
            engine,
            artworkId,
            sheetKey,
            operations,
            cursor,
            includeExact: resolvedIncludeExact,
            getLastSavedKey: () => lastSavedPaintFingerprintRef.current,
            setLastSavedKey: (key) => {
              lastSavedPaintFingerprintRef.current = key;
            },
          });
        };

        if (delayMs <= 0) {
          runSave();
        } else {
          pendingSnapshotSaveRef.current = runSave;
          paintSnapshotTimerRef.current = window.setTimeout(runSave, delayMs);
        }
      },
      [clearPaintSnapshotTimer],
    );

    const handleResumeCancelledRender = useCallback(() => {
      const engine = engineRef.current;
      if (!engine) return;
      const clampedCursor = Math.max(0, Math.min(artwork.cursor, artwork.operations.length));
      void runCanvasRender(engine, artwork.operations, clampedCursor, {
        forceFull: false,
        label: translate('canvas.renderingArtwork'),
      }).then((completed) => {
        if (completed && clampedCursor >= 1) {
          schedulePaintSnapshotSave(
            engine,
            artwork.id,
            snapshotSheetKey,
            artwork.operations,
            clampedCursor,
            0,
          );
        }
      });
    }, [
      artwork.id,
      artwork.operations,
      artwork.cursor,
      runCanvasRender,
      schedulePaintSnapshotSave,
      snapshotSheetKey,
    ]);

    const driveBackgroundCatchup = useCallback(
      (bg: NonNullable<typeof backgroundCatchupRef.current>) => {
        if (backgroundCatchupRef.current !== bg) return;
        const liveEngine = engineRef.current;
        const latest = latestArtworkRef.current;
        if (!liveEngine || latest.id !== bg.artworkId) {
          cancelBackgroundCatchup(false);
          return;
        }

        const desiredCursor = Math.max(0, Math.min(latest.cursor, latest.operations.length));

        if (bg.shadowEngine.renderedCount === desiredCursor && !bg.shadowEngine.isPartialPreview) {
          if (activeStrokeRef.current !== null) {
            // Wait until the user lifts their pen/finger before swapping so live strokes never flicker
            bg.readyToSwap = true;
            return;
          }
          bg.readyToSwap = false;
          bg.handle = null;
          backgroundCatchupRef.current = null;
          liveEngine.adoptAuthoritativeStateFrom(bg.shadowEngine);
          if (bg.promotedForUndo || bg.mode === 'cold-rebuild') {
            if (renderShowTimerRef.current !== null) {
              window.clearTimeout(renderShowTimerRef.current);
              renderShowTimerRef.current = null;
            }
            renderActiveRef.current = false;
            setRenderProgress((prev) =>
              prev.active || prev.visible || prev.cancelled
                ? { ...prev, active: false, visible: false, cancelled: false }
                : prev,
            );
          }
          activeRenderSignatureRef.current = computeCanvasRenderSignature({
            engineId: engineIdRef.current,
            artworkId: latest.id,
            operations: latest.operations,
            clampedCursor: desiredCursor,
          });
          if (desiredCursor >= 1) {
            schedulePaintSnapshotSave(
              liveEngine,
              latest.id,
              snapshotSheetKeyRef.current,
              latest.operations,
              desiredCursor,
              0,
            );
          }
          return;
        }

        bg.readyToSwap = false;
        bg.targetCursor = desiredCursor;
        bg.totalOps = desiredCursor;
        const showProgress = bg.promotedForUndo || bg.mode === 'cold-rebuild';
        let handle: AsyncRenderHandle<boolean> | null = null;
        handle = bg.shadowEngine.renderUpToAsync(latest.operations, desiredCursor, {
          forceFull: false,
          captureCheckpoints: true,
          allowPreviews: false,
          maskKey: sheetCacheKey,
          onProgress: (completed, total) => {
            if (backgroundCatchupRef.current !== bg || !handle || bg.handle !== handle) return;
            bg.completedOps = completed;
            bg.totalOps = total;
            if (bg.promotedForUndo || bg.mode === 'cold-rebuild') {
              setRenderProgress((prev) => ({
                ...prev,
                completed,
                total,
              }));
            }
          },
        });
        bg.handle = handle;
        bg.startIdx = handle.startIdx ?? bg.shadowEngine.renderedCount;
        bg.completedOps = bg.startIdx;
        if (showProgress) {
          setRenderProgress((prev) => ({
            ...prev,
            active: true,
            completed: bg.completedOps,
            total: desiredCursor,
            label: bg.promotedForUndo
              ? translate('canvas.updatingCanvas')
              : translate('canvas.renderingArtwork'),
          }));
        }

        void handle.promise.then((completed) => {
          if (backgroundCatchupRef.current !== bg || bg.handle !== handle) return;
          bg.handle = null;
          if (!completed) return;
          driveBackgroundCatchup(bg);
        });
      },
      [cancelBackgroundCatchup, schedulePaintSnapshotSave, sheetCacheKey],
    );

    const tryFlushPendingBackgroundSwap = useCallback(() => {
      const bg = backgroundCatchupRef.current;
      if (!bg || !bg.readyToSwap || activeStrokeRef.current !== null) return;
      driveBackgroundCatchup(bg);
    }, [driveBackgroundCatchup]);
    tryFlushPendingBackgroundSwapRef.current = tryFlushPendingBackgroundSwap;

    const promoteBackgroundCatchupForUndo = useCallback(
      (bg: NonNullable<typeof backgroundCatchupRef.current>, desiredCursor: number) => {
        if (backgroundCatchupRef.current !== bg) return;
        const wasPromoted = bg.promotedForUndo;
        bg.promotedForUndo = true;
        renderJobKindRef.current = 'render';
        renderActiveRef.current = true;
        setRenderProgress({
          active: true,
          visible: wasPromoted,
          cancelled: false,
          completed: bg.completedOps,
          total: Math.max(bg.totalOps, desiredCursor),
          label: translate('canvas.updatingCanvas'),
        });
        if (!wasPromoted) {
          if (renderShowTimerRef.current !== null) {
            window.clearTimeout(renderShowTimerRef.current);
          }
          renderShowTimerRef.current = window.setTimeout(() => {
            renderShowTimerRef.current = null;
            if (backgroundCatchupRef.current === bg && bg.promotedForUndo) {
              setRenderProgress((prev) => (prev.active ? { ...prev, visible: true } : prev));
            }
          }, 140);
        }

        // If the in-flight background build started AFTER the desired undo step (e.g. from a
        // cached base snapshot at step 350 while the user undid to step 300), restart shadowEngine
        // cleanly for desiredCursor; otherwise let the already-running pass finish so zero work is lost!
        if (bg.handle && bg.startIdx > desiredCursor) {
          const oldHandle = bg.handle;
          bg.handle = null;
          oldHandle.cancel(false);
          driveBackgroundCatchup(bg);
        } else if (!bg.handle) {
          driveBackgroundCatchup(bg);
        }
      },
      [driveBackgroundCatchup],
    );

    useEffect(() => {
      const engine = engineRef.current;
      if (!engine || !lineArt || isSheetLoading || replayProgress.active) return;

      const switchedArtwork = lastArtworkIdRef.current !== artwork.id;
      const artworkChanged = switchedArtwork;
      const clampedCursor = Math.max(0, Math.min(artwork.cursor, artwork.operations.length));
      const { firstDiffIdx, renderedPrefixDiverged, opsTruncatedOrReplaced } = analyzeOperationDiff(
        {
          switchedArtwork,
          prevOps: lastOpsRef.current,
          nextOps: artwork.operations,
          clampedCursor,
          prevCursor: lastCursorRef.current,
          renderedCount: engine.renderedCount,
        },
      );
      // Key renderSignature on the synchronous engineIdRef (not lagging React state `engineVersion`)
      // so the queued `setEngineVersion` re-render never mismatches and aborts in-flight snapshot hydration.
      const renderSignature = computeCanvasRenderSignature({
        engineId: engineIdRef.current,
        artworkId: artwork.id,
        operations: artwork.operations,
        clampedCursor,
      });

      // Skip redundant render restarts when only non-canvas metadata (e.g. toolState) changed,
      // including while a fast IndexedDB snapshot hydration or background catch-up is already in flight.
      if (
        !switchedArtwork &&
        !opsTruncatedOrReplaced &&
        activeRenderSignatureRef.current === renderSignature &&
        (Boolean(renderJobRef.current) ||
          hydratingSnapshotRef.current ||
          Boolean(backgroundCatchupRef.current) ||
          (!renderActiveRef.current && engine.renderedCount === clampedCursor))
      ) {
        lastOpsRef.current = artwork.operations;
        lastCursorRef.current = clampedCursor;
        return;
      }

      // While silent background authoritative catch-up is active on the current artwork:
      // - Keep letting the user draw, fill, erase, and undo/redo their newly added strokes (>= floorCursor)
      //   without interrupting the offscreen shadow engine or showing any progress pill.
      // - Only promote to visible foreground loading if the user tries to Undo past `floorCursor`.
      const activeBg = backgroundCatchupRef.current;
      if (activeBg && !switchedArtwork && activeBg.artworkId === artwork.id) {
        const externalPrefixChanged = firstDiffIdx !== -1 && firstDiffIdx < activeBg.floorCursor;
        if (!externalPrefixChanged) {
          if (renderedPrefixDiverged) {
            engine.invalidateRenderedPrefixFrom(firstDiffIdx);
            activeBg.shadowEngine.invalidateRenderedPrefixFrom(firstDiffIdx);
          } else if (opsTruncatedOrReplaced && firstDiffIdx !== -1) {
            engine.invalidateCheckpointsFrom(Math.max(activeBg.floorCursor, firstDiffIdx));
            activeBg.shadowEngine.invalidateCheckpointsFrom(Math.max(activeBg.floorCursor, firstDiffIdx));
          }

          lastArtworkIdRef.current = artwork.id;
          lastOpsRef.current = artwork.operations;
          lastCursorRef.current = clampedCursor;
          activeRenderSignatureRef.current = renderSignature;

          if (clampedCursor < activeBg.floorCursor) {
            promoteBackgroundCatchupForUndo(activeBg, clampedCursor);
            return;
          }

          // If the user undid past floorCursor and immediately redid back to >= floorCursor during
          // checkpoint-warmup, liveEngine already holds the authoritative pixels: de-promote cleanly!
          if (activeBg.mode === 'checkpoint-warmup') {
            if (activeBg.promotedForUndo) {
              activeBg.promotedForUndo = false;
              if (renderShowTimerRef.current !== null) {
                window.clearTimeout(renderShowTimerRef.current);
                renderShowTimerRef.current = null;
              }
              renderActiveRef.current = false;
              setRenderProgress((prev) =>
                prev.active || prev.visible || prev.cancelled
                  ? { ...prev, active: false, visible: false, cancelled: false }
                  : prev,
              );
            }
            // Undo/Redo within newly drawn ops (>= floorCursor) restores instantly from live authoritative snapshots
            if (clampedCursor !== engine.renderedCount) {
              engine.renderUpTo(artwork.operations, clampedCursor, false);
            }
            if (clampedCursor >= 1) {
              schedulePaintSnapshotSave(
                engine,
                artwork.id,
                snapshotSheetKey,
                artwork.operations,
                clampedCursor,
                950,
              );
            }
          }
          if (activeBg.readyToSwap && activeStrokeRef.current === null) {
            driveBackgroundCatchup(activeBg);
          }
          return;
        }
        cancelBackgroundCatchup(false);
      }

      if (switchedArtwork) {
        flushPendingPaintSnapshot();
        clearPaintSnapshotTimer();
        if (activeStrokeRef.current?.clipMaskCanvas) {
          releaseMaskCanvas(activeStrokeRef.current.clipMaskCanvas);
        }
        activeStrokeRef.current = null;
        pendingFillTapRef.current = null;
        dragFillRef.current = null;
        engine.scratchCtx.clearRect(0, 0, lineArt.width, lineArt.height);
        if (preserveViewOnNextSwitchRef.current) {
          preserveViewOnNextSwitchRef.current = false;
        } else {
          fitToStage(lineArt);
        }
      }

      if (renderedPrefixDiverged) {
        engine.invalidateRenderedPrefixFrom(firstDiffIdx);
      } else if (opsTruncatedOrReplaced) {
        engine.invalidateCheckpointsFrom(Math.max(0, clampedCursor));
      }

      lastArtworkIdRef.current = artwork.id;
      lastOpsRef.current = artwork.operations;
      lastCursorRef.current = clampedCursor;
      activeRenderSignatureRef.current = renderSignature;

      // Fast separated-layer open path (whenever switching artworks or starting from an empty engine at cursor > 0):
      // 1. Exact-cursor separated layer snapshot in renderCache (`exactPngBlob` + `exactOverPngBlob`) ->
      //    hydrate true paintCanvas & overPaintCanvas in ~10ms, UNLOCK DRAWING immediately for ALL tools
      //    (under lines, over lines, smudge, watercolor, flood fill, eraser), and warm up undo checkpoints
      //    silently in an offscreen shadow engine (promoting to foreground only if user hits Undo early).
      // 2. Tiny synchronous replay -> instant authoritative render (<5ms).
      // 3. True cold-cache miss (imported PNG or cleared render cache) -> show the saved PNG visually as a
      //    read-only backdrop (zero blank flash) while the shadow engine builds true separated layers once,
      //    then cache the separated layers so every future open hits Path 1.
      const isInitialOpen =
        clampedCursor > 0 &&
        (switchedArtwork ||
          (engine.renderedCount === 0 &&
            !hydratingSnapshotRef.current &&
            !renderJobRef.current &&
            !backgroundCatchupRef.current));

      if (isInitialOpen) {
        lastReadySignatureRef.current = '';
        cancelPendingRender();
        engine.clear();
        const token = ++paintHydrationTokenRef.current;
        renderActiveRef.current = true;
        hydratingSnapshotRef.current = true;

        const openStartedAt = import.meta.env.DEV ? performance.now() : 0;
        const isStale = () =>
          token !== paintHydrationTokenRef.current ||
          engineRef.current !== engine ||
          latestArtworkRef.current.id !== artwork.id;

        void (async () => {
          try {
            const cached = await readBasePaintSnapshot({
              artworkId: artwork.id,
              sheetKey: snapshotSheetKey,
              width: lineArt.width,
              height: lineArt.height,
              operations: artwork.operations,
              cursor: clampedCursor,
            });
            if (isStale()) return;

            // Case 1: Exact-cursor separated-layer snapshot hit -> immediate authoritative hydration +
            // immediate unlocked drawing on real separated layers, plus silent background checkpoint warm-up
            if (cached && cached.cursor === clampedCursor) {
              const [decoded, decodedOver, decodedBase, decodedBaseOver] = await Promise.all([
                decodePngBlobToDrawable(cached.pngBlob),
                cached.overPngBlob
                  ? decodePngBlobToDrawable(cached.overPngBlob)
                  : Promise.resolve(null),
                cached.basePngBlob
                  ? decodePngBlobToDrawable(cached.basePngBlob)
                  : Promise.resolve(null),
                cached.baseOverPngBlob
                  ? decodePngBlobToDrawable(cached.baseOverPngBlob)
                  : Promise.resolve(null),
              ]);
              try {
                if (isStale()) return;
                if (decoded && (!cached.overPngBlob || decodedOver)) {
                  const baseSeed =
                    cached.baseCursor &&
                    cached.baseCursor > 0 &&
                    cached.baseCursor < cached.cursor &&
                    decodedBase &&
                    (!cached.baseOverPngBlob || decodedBaseOver)
                      ? {
                          source: decodedBase.source,
                          step: cached.baseCursor,
                          overSource: decodedBaseOver?.source ?? null,
                        }
                      : null;
                  engine.hydrateFromPaintSnapshot(
                    decoded.source,
                    cached.cursor,
                    artwork.operations,
                    decodedOver?.source ?? null,
                    baseSeed,
                  );
                  lastSavedPaintFingerprintRef.current = `${artwork.id}|${cached.baseFingerprint ?? ''}|exact:${cached.fingerprint}`;
                  hydratingSnapshotRef.current = false;
                  renderActiveRef.current = false;
                  emitCanvasReady(artwork.id, sheetCacheKey);

                  // Silently warm up undo checkpoints in the background if undoing from baseSeed would be async
                  const warmupStart = baseSeed ? baseSeed.step : 0;
                  if (shouldUseAsyncRender(artwork.operations, warmupStart, clampedCursor)) {
                    const shadowEngine = new ArtworkEngine(lineArt);
                    if (baseSeed) {
                      shadowEngine.hydrateFromPaintSnapshot(
                        baseSeed.source,
                        baseSeed.step,
                        artwork.operations,
                        baseSeed.overSource ?? null,
                        null,
                      );
                    }
                    const bgState = {
                      mode: 'checkpoint-warmup' as const,
                      token,
                      artworkId: artwork.id,
                      floorCursor: clampedCursor,
                      startIdx: shadowEngine.renderedCount,
                      targetCursor: clampedCursor,
                      completedOps: shadowEngine.renderedCount,
                      totalOps: clampedCursor,
                      promotedForUndo: false,
                      readyToSwap: false,
                      shadowEngine,
                      handle: null as AsyncRenderHandle<boolean> | null,
                    };
                    backgroundCatchupRef.current = bgState;
                    if (import.meta.env.DEV) {
                      console.debug(
                        `[Perf] open exact-hit artwork=${artwork.id} readyIn=${Math.round(performance.now() - openStartedAt)}ms bgWarmup=${bgState.startIdx}..${clampedCursor}`,
                      );
                    }
                    driveBackgroundCatchup(bgState);
                  } else if (import.meta.env.DEV) {
                    console.debug(
                      `[Perf] open exact-hit artwork=${artwork.id} total=${Math.round(performance.now() - openStartedAt)}ms step=${clampedCursor}`,
                    );
                  }
                  return;
                }
              } finally {
                decoded?.close();
                decodedOver?.close();
                decodedBase?.close();
                decodedBaseOver?.close();
              }
            }

            const baseStep = cached && cached.cursor < clampedCursor ? cached.cursor : 0;
            const needsAsyncRebuild = shouldUseAsyncRender(
              artwork.operations,
              baseStep,
              clampedCursor,
            );

            // Case 2: Tiny/synchronous replay -> finish authoritatively right now in <5ms
            if (!needsAsyncRebuild) {
              let hydratedStep = 0;
              if (cached && baseStep > 0) {
                const [decoded, decodedOver] = await Promise.all([
                  decodePngBlobToDrawable(cached.pngBlob),
                  cached.overPngBlob
                    ? decodePngBlobToDrawable(cached.overPngBlob)
                    : Promise.resolve(null),
                ]);
                try {
                  if (isStale()) return;
                  if (decoded && (!cached.overPngBlob || decodedOver)) {
                    engine.hydrateFromPaintSnapshot(
                      decoded.source,
                      cached.cursor,
                      artwork.operations,
                      decodedOver?.source ?? null,
                      null,
                    );
                    lastSavedPaintFingerprintRef.current = `${artwork.id}|${cached.fingerprint}`;
                    hydratedStep = cached.cursor;
                  }
                } finally {
                  decoded?.close();
                  decodedOver?.close();
                }
              }
              if (isStale()) return;
              engine.renderUpTo(artwork.operations, clampedCursor, hydratedStep === 0);
              hydratingSnapshotRef.current = false;
              renderActiveRef.current = false;
              emitCanvasReady(artwork.id, sheetCacheKey);
              schedulePaintSnapshotSave(
                engine,
                artwork.id,
                snapshotSheetKey,
                artwork.operations,
                clampedCursor,
                600,
              );
              return;
            }

            // Case 3: True cold-cache miss (no separated exact snapshot in renderCache yet) ->
            // display the last saved PNG as a read-only visual backdrop (zero blank white flash)
            // while an offscreen shadow engine rebuilds the true separated paint + over-paint layers
            // cleanly once, then caches them so every subsequent open is instant.
            let backdrop: { source: CanvasImageSource; close: () => void } | null = null;
            let backdropOver: { source: CanvasImageSource; close: () => void } | null = null;

            const previewUrl = savedPreviewUrlRef.current;
            if (previewUrl) {
              backdrop = await decodeImageUrlToDrawable(previewUrl);
              if (isStale()) {
                backdrop?.close();
                return;
              }
            }
            if (!backdrop) {
              const storedPng = await readStoredPngById(artwork.id).catch(() => null);
              if (isStale()) return;
              if (storedPng && storedPng.bytes.byteLength > 0) {
                const copy = new Uint8Array(storedPng.bytes.byteLength);
                copy.set(storedPng.bytes);
                backdrop = await decodePngBlobToDrawable(new Blob([copy], { type: 'image/png' }));
                if (isStale()) {
                  backdrop?.close();
                  return;
                }
              }
            }
            if (!backdrop && cached) {
              const [decBase, decBaseOver] = await Promise.all([
                decodePngBlobToDrawable(cached.pngBlob),
                cached.overPngBlob
                  ? decodePngBlobToDrawable(cached.overPngBlob)
                  : Promise.resolve(null),
              ]);
              if (isStale()) {
                decBase?.close();
                decBaseOver?.close();
                return;
              }
              if (decBase && (!cached.overPngBlob || decBaseOver)) {
                backdrop = decBase;
                backdropOver = decBaseOver;
              } else {
                decBase?.close();
                decBaseOver?.close();
              }
            }

            if (backdrop) {
              try {
                engine.seedProvisionalSnapshot(
                  backdrop.source,
                  clampedCursor,
                  artwork.operations,
                  backdropOver?.source ?? null,
                );
              } finally {
                backdrop.close();
                backdropOver?.close();
              }

              // Keep drawing paused during cold-rebuild so tools never interact with flattened PNG layers
              hydratingSnapshotRef.current = false;
              renderActiveRef.current = true;
              renderJobKindRef.current = 'render';
              emitCanvasReady(artwork.id, sheetCacheKey);

              const shadowEngine = new ArtworkEngine(lineArt);
              if (cached && baseStep > 0) {
                const [decBase, decBaseOver] = await Promise.all([
                  decodePngBlobToDrawable(cached.pngBlob),
                  cached.overPngBlob
                    ? decodePngBlobToDrawable(cached.overPngBlob)
                    : Promise.resolve(null),
                ]);
                try {
                  if (isStale()) {
                    shadowEngine.dispose();
                    return;
                  }
                  if (decBase && (!cached.overPngBlob || decBaseOver)) {
                    shadowEngine.hydrateFromPaintSnapshot(
                      decBase.source,
                      cached.cursor,
                      artwork.operations,
                      decBaseOver?.source ?? null,
                      null,
                    );
                  }
                } finally {
                  decBase?.close();
                  decBaseOver?.close();
                }
              }
              if (isStale()) {
                shadowEngine.dispose();
                return;
              }

              const bgState = {
                mode: 'cold-rebuild' as const,
                token,
                artworkId: artwork.id,
                floorCursor: clampedCursor,
                startIdx: shadowEngine.renderedCount,
                targetCursor: clampedCursor,
                completedOps: shadowEngine.renderedCount,
                totalOps: clampedCursor,
                promotedForUndo: false,
                readyToSwap: false,
                shadowEngine,
                handle: null as AsyncRenderHandle<boolean> | null,
              };
              backgroundCatchupRef.current = bgState;
              setRenderProgress({
                active: true,
                visible: false,
                cancelled: false,
                completed: bgState.startIdx,
                total: clampedCursor,
                label: translate('canvas.renderingArtwork'),
              });
              if (renderShowTimerRef.current !== null) {
                window.clearTimeout(renderShowTimerRef.current);
              }
              renderShowTimerRef.current = window.setTimeout(() => {
                renderShowTimerRef.current = null;
                if (backgroundCatchupRef.current === bgState) {
                  setRenderProgress((prev) => (prev.active ? { ...prev, visible: true } : prev));
                }
              }, 260);
              if (import.meta.env.DEV) {
                console.debug(
                  `[Perf] open cold-rebuild artwork=${artwork.id} backdropIn=${Math.round(performance.now() - openStartedAt)}ms rebuild=${bgState.startIdx}..${clampedCursor}`,
                );
              }
              driveBackgroundCatchup(bgState);
              return;
            }

            // Case 4: No saved PNG and no cached snapshot at all -> standard foreground render
            hydratingSnapshotRef.current = false;
            const completed = await runCanvasRender(engine, artwork.operations, clampedCursor, {
              forceFull: true,
              label: translate('canvas.renderingArtwork'),
              preserveHydrationToken: true,
            });
            if (!isStale()) {
              emitCanvasReady(artwork.id, sheetCacheKey);
            }
            if (completed && !isStale() && clampedCursor >= 1) {
              schedulePaintSnapshotSave(
                engine,
                artwork.id,
                snapshotSheetKey,
                artwork.operations,
                clampedCursor,
                600,
              );
            }
          } catch {
            if (!isStale()) {
              hydratingSnapshotRef.current = false;
              renderActiveRef.current = false;
              emitCanvasReady(artwork.id, sheetCacheKey);
            }
          }
        })();
        return;
      }

      if (hydratingSnapshotRef.current) {
        paintHydrationTokenRef.current += 1;
        hydratingSnapshotRef.current = false;
        if (!renderJobRef.current) {
          renderActiveRef.current = false;
        }
      }

      const directStartedAt = import.meta.env.DEV ? performance.now() : 0;
      const directPromise = runCanvasRender(engine, artwork.operations, clampedCursor, {
        forceFull: artworkChanged,
        label: switchedArtwork
          ? translate('canvas.renderingArtwork')
          : translate('canvas.updatingCanvas'),
      });
      if (clampedCursor === 0) {
        emitCanvasReady(artwork.id, sheetCacheKey);
      }
      void directPromise.then((completed) => {
        if (engineRef.current === engine && latestArtworkRef.current.id === artwork.id) {
          emitCanvasReady(artwork.id, sheetCacheKey);
        }
        if (import.meta.env.DEV && completed && switchedArtwork) {
          const elapsedMs = Math.round(performance.now() - directStartedAt);
          console.debug(
            `[Perf] render artwork=${artwork.id} total=${elapsedMs}ms replayedOps=${engine.lastRenderStats.replayedOps}/${clampedCursor}`,
          );
        }
        if (completed && clampedCursor >= 1 && engineRef.current === engine) {
          schedulePaintSnapshotSave(
            engine,
            artwork.id,
            snapshotSheetKey,
            artwork.operations,
            clampedCursor,
            950,
          );
        }
      });
    }, [
      artwork.id,
      artwork.operations,
      artwork.cursor,
      lineArt,
      isSheetLoading,
      engineVersion,
      replayProgress.active,
      fitToStage,
      runCanvasRender,
      cancelPendingRender,
      cancelBackgroundCatchup,
      driveBackgroundCatchup,
      promoteBackgroundCatchupForUndo,
      clearPaintSnapshotTimer,
      flushPendingPaintSnapshot,
      schedulePaintSnapshotSave,
      snapshotSheetKey,
      sheetCacheKey,
      emitCanvasReady,
    ]);

    // Flush queued Apple Pencil / finger points to scratchCanvas (or directly via destination-out for Eraser)
    const flushPendingStrokePoints = useCallback(() => {
      strokeRafRef.current = null;
      const active = activeStrokeRef.current;
      const engine = engineRef.current;
      if (!active || !engine) return;

      const pts = active.points;
      const { width, height } = engine.lineArt;
      const isEraser = active.tool === StrokeTool.ERASER;
      const spec = getBrushRuntimeSpec(active.tool);

      if (active.brushState && spec.renderSegment) {
        const drawColor = spec.usesColor ? normalizeHex(active.color) : '#000000';
        const rgb = hexToRgb(drawColor);
        const baseDiameterPx = Math.max(2, active.size * width);
        const makeBrushRc = (
          ctx: CanvasRenderingContext2D,
          sourceCanvas: HTMLCanvasElement | null,
        ): BrushRenderContext => ({
          ctx,
          sourceCanvas,
          width,
          height,
          color: drawColor,
          rgb,
          opacity: active.opacity,
          size: active.size,
          baseDiameterPx,
          clipRegion: active.clipRegion,
          clipMaskCanvas: active.clipMaskCanvas,
        });

        if (active.needsFullRedraw) {
          active.needsFullRedraw = false;
          spec.disposeStrokeState?.(active.brushState);
          active.brushState = spec.createStrokeState
            ? spec.createStrokeState(
                active.seed,
                drawColor,
                rgb,
                active.opacity,
                active.size,
                width,
                height,
              )
            : active.brushState;

          if (active.isDirectBlend) {
            engine.cancelLiveCompositeStroke();
            engine.beginLiveCompositeStroke(active.paintOverLines ? 'over' : 'under');
            if (active.clipRegion && active.clipMaskCanvas) {
              engine.prepareLiveDirectBlendRegion(active.clipRegion);
              const rc = makeBrushRc(engine.scratchCtx, engine.scratchCanvas);
              if (pts.length === 1) {
                spec.renderSegment(active.brushState, pts[0], pts[0], rc);
              } else {
                for (let i = 0; i < pts.length - 1; i++) {
                  spec.renderSegment(active.brushState, pts[i], pts[i + 1], rc);
                }
              }
              spec.flushLiveFrame?.(active.brushState, rc);
              maskCanvasToRegion(
                engine.scratchCtx,
                active.clipMaskCanvas,
                active.clipRegion,
                width,
                height,
              );
              engine.applyLiveDirectBlendRegion(active.clipRegion, active.clipMaskCanvas);
            } else {
              const targetCanvas = active.paintOverLines ? engine.overPaintCanvas : engine.paintCanvas;
              const targetCtx = active.paintOverLines ? engine.overPaintCtx : engine.paintCtx;
              const rc = makeBrushRc(targetCtx, targetCanvas);
              if (pts.length === 1) {
                spec.renderSegment(active.brushState, pts[0], pts[0], rc);
              } else {
                for (let i = 0; i < pts.length - 1; i++) {
                  spec.renderSegment(active.brushState, pts[i], pts[i + 1], rc);
                }
              }
              spec.flushLiveFrame?.(active.brushState, rc);
              if (active.paintOverLines) {
                engine.hasOverPaint = true;
              }
            }
          } else {
            engine.scratchCtx.clearRect(0, 0, width, height);
            const rc = makeBrushRc(engine.scratchCtx, null);
            if (pts.length === 1) {
              spec.renderSegment(active.brushState, pts[0], pts[0], rc);
            } else {
              for (let i = 0; i < pts.length - 1; i++) {
                spec.renderSegment(active.brushState, pts[i], pts[i + 1], rc);
              }
            }
            spec.flushLiveFrame?.(active.brushState, rc);
            if (active.clipRegion && active.clipMaskCanvas) {
              maskCanvasToRegion(
                engine.scratchCtx,
                active.clipMaskCanvas,
                active.clipRegion,
                width,
                height,
              );
            }
            if (active.usesLiveComposite) {
              engine.applyLiveCompositeStroke(active.compositeOp, active.opacity);
            }
          }
          active.lastDrawnIndex = pts.length - 1;
          return;
        }

        let drewCustom = false;
        if (active.isDirectBlend) {
          if (active.clipRegion && active.clipMaskCanvas) {
            const rc = makeBrushRc(engine.scratchCtx, engine.scratchCanvas);
            while (active.lastDrawnIndex < pts.length - 1) {
              spec.renderSegment(
                active.brushState,
                pts[active.lastDrawnIndex],
                pts[active.lastDrawnIndex + 1],
                rc,
              );
              active.lastDrawnIndex += 1;
              drewCustom = true;
            }
            if (drewCustom) {
              if (spec.flushLiveFrame) {
                engine.prepareLiveDirectBlendRegion(active.clipRegion, true);
                spec.flushLiveFrame(active.brushState, rc);
              }
              maskCanvasToRegion(
                engine.scratchCtx,
                active.clipMaskCanvas,
                active.clipRegion,
                width,
                height,
              );
              engine.applyLiveDirectBlendRegion(active.clipRegion, active.clipMaskCanvas);
            }
          } else {
            const targetCanvas = active.paintOverLines ? engine.overPaintCanvas : engine.paintCanvas;
            const targetCtx = active.paintOverLines ? engine.overPaintCtx : engine.paintCtx;
            const rc = makeBrushRc(targetCtx, targetCanvas);
            while (active.lastDrawnIndex < pts.length - 1) {
              spec.renderSegment(
                active.brushState,
                pts[active.lastDrawnIndex],
                pts[active.lastDrawnIndex + 1],
                rc,
              );
              active.lastDrawnIndex += 1;
              drewCustom = true;
            }
            if (drewCustom && spec.flushLiveFrame) {
              engine.restoreLiveDirectBlendBase(active.brushState.wcState?.lastBlitRect ?? null);
              spec.flushLiveFrame(active.brushState, rc);
            }
            if (drewCustom && active.paintOverLines) {
              engine.hasOverPaint = true;
            }
          }
        } else {
          const rc = makeBrushRc(engine.scratchCtx, null);
          while (active.lastDrawnIndex < pts.length - 1) {
            spec.renderSegment(
              active.brushState,
              pts[active.lastDrawnIndex],
              pts[active.lastDrawnIndex + 1],
              rc,
            );
            active.lastDrawnIndex += 1;
            drewCustom = true;
          }
          if (drewCustom) {
            spec.flushLiveFrame?.(active.brushState, rc);
          }
          if (drewCustom && active.clipRegion && active.clipMaskCanvas) {
            maskCanvasToRegion(
              engine.scratchCtx,
              active.clipMaskCanvas,
              active.clipRegion,
              width,
              height,
            );
          }
          if (drewCustom && active.usesLiveComposite) {
            engine.applyLiveCompositeStroke(active.compositeOp, active.opacity);
          }
        }
        return;
      }

      if (active.needsFullRedraw) {
        active.needsFullRedraw = false;
        active.rng = createSeededRng(active.seed);
        active.inkSpeed = INK_DEFAULT_SPEED;
        engine.scratchCtx.clearRect(0, 0, width, height);

        if (pts.length === 1) {
          renderLiveSegmentToScratch(
            engine.scratchCtx,
            pts[0],
            pts[0],
            active.tool,
            active.color,
            active.size,
            width,
            height,
            active.rng,
            active.inkSpeed,
            active.inkSpeed,
          );
          active.lastDrawnIndex = 0;
        } else {
          for (let i = 0; i < pts.length - 1; i++) {
            const prev = pts[i];
            const curr = pts[i + 1];
            const prevSpeed = active.inkSpeed;
            const nextSpeed =
              active.tool === StrokeTool.PEN
                ? advanceInkSpeed(prevSpeed, prev, curr)
                : prevSpeed;
            active.inkSpeed = nextSpeed;
            renderLiveSegmentToScratch(
              engine.scratchCtx,
              prev,
              curr,
              active.tool,
              active.color,
              active.size,
              width,
              height,
              active.rng,
              prevSpeed,
              nextSpeed,
            );
          }
          active.lastDrawnIndex = pts.length - 1;
        }

        if (active.clipRegion && active.clipMaskCanvas) {
          maskCanvasToRegion(
            engine.scratchCtx,
            active.clipMaskCanvas,
            active.clipRegion,
            width,
            height,
          );
        }

        if (active.usesLiveComposite) {
          engine.applyLiveCompositeStroke(active.compositeOp, active.opacity);
        }
        return;
      }

      if (isEraser && active.opacity >= 0.99 && !active.clipRegion && !engine.hasOverPaint) {
        // Direct GPU destination-out on paintCanvas: 120fps, never covers the Trace guide!
        engine.paintCtx.save();
        engine.paintCtx.globalCompositeOperation = 'destination-out';
        engine.paintCtx.globalAlpha = 1;
        while (active.lastDrawnIndex < pts.length - 1) {
          const prev = pts[active.lastDrawnIndex];
          const curr = pts[active.lastDrawnIndex + 1];
          renderLiveSegmentToScratch(
            engine.paintCtx,
            prev,
            curr,
            active.tool,
            active.color,
            active.size,
            width,
            height,
            active.rng,
          );
          active.lastDrawnIndex += 1;
        }
        engine.paintCtx.restore();
        return;
      }

      let drew = false;
      while (active.lastDrawnIndex < pts.length - 1) {
        const prev = pts[active.lastDrawnIndex];
        const curr = pts[active.lastDrawnIndex + 1];
        const prevSpeed = active.inkSpeed;
        const nextSpeed =
          active.tool === StrokeTool.PEN
            ? advanceInkSpeed(prevSpeed, prev, curr)
            : prevSpeed;
        active.inkSpeed = nextSpeed;
        renderLiveSegmentToScratch(
          engine.scratchCtx,
          prev,
          curr,
          active.tool,
          active.color,
          active.size,
          width,
          height,
          active.rng,
          prevSpeed,
          nextSpeed,
        );
        active.lastDrawnIndex += 1;
        drew = true;
      }

      if (drew && active.clipRegion && active.clipMaskCanvas) {
        maskCanvasToRegion(
          engine.scratchCtx,
          active.clipMaskCanvas,
          active.clipRegion,
          width,
          height,
        );
      }

      if (active.usesLiveComposite && drew) {
        // Non-compounding live GPU composite (Eraser destination-out or Marker multiply); scratchCanvas stays hidden
        engine.applyLiveCompositeStroke(active.compositeOp, active.opacity);
      }
    }, []);

    const clearReplaySeekQueue = useCallback(() => {
      if (replaySeekRafRef.current !== null) {
        window.cancelAnimationFrame(replaySeekRafRef.current);
        replaySeekRafRef.current = null;
      }
      pendingReplaySeekStepRef.current = null;
      replaySeekInFlightRef.current = null;
    }, []);

    const clearReplayTimer = useCallback((hardCancelWorker = false) => {
      replayPlayTokenRef.current += 1;
      if (replayTimerRef.current !== null) {
        window.clearTimeout(replayTimerRef.current);
        replayTimerRef.current = null;
      }
      if (replayFrameRafRef.current !== null) {
        window.cancelAnimationFrame(replayFrameRafRef.current);
        replayFrameRafRef.current = null;
      }
      if (replayStrokeSessionRef.current) {
        const active = replayStrokeSessionRef.current;
        replayStrokeSessionRef.current = null;
        active.session.cancel();
      }
      if (replayStepJobRef.current) {
        const job = replayStepJobRef.current;
        replayStepJobRef.current = null;
        job.cancel(hardCancelWorker);
      }
    }, []);

    const cancelReplayFilmstrip = useCallback((hard = false) => {
      if (replayFilmstripJobRef.current) {
        const job = replayFilmstripJobRef.current;
        replayFilmstripJobRef.current = null;
        job.cancel(hard);
      }
      setReplayFilmstripProgress(null);
    }, []);

    const cancelReplayExport = useCallback(() => {
      if (replayExportAbortRef.current) {
        replayExportAbortRef.current.abort();
        replayExportAbortRef.current = null;
      }
      setReplayExportProgress(null);
    }, []);

    // Stop replay cleanly and restore canvas to the current saved cursor
    const stopReplay = useCallback(() => {
      cancelReplayExport();
      cancelReplayFilmstrip(false);
      clearReplaySeekQueue();
      replayPlayingRef.current = false;
      replayActiveRef.current = false;
      clearReplayTimer(true);
      cancelPendingRender(true);
      setReplayProgress((prev) => ({ ...prev, active: false, playing: false }));
      setReplayFrames([]);
      onReplayStateChange(false);

      const engine = engineRef.current;
      if (engine) {
        const clampedCursor = Math.max(0, Math.min(artwork.cursor, artwork.operations.length));
        if (engine.hasReplayKeyframe(clampedCursor)) {
          // 0-op instant blit from the final replay keyframe, then release temporary replay VRAM
          engine.renderUpTo(artwork.operations, clampedCursor, false);
          engine.clearReplayKeyframes();
          return;
        }
        const baseTarget = computePersistedSnapshotTargetStep(clampedCursor, artwork.operations);
        if (baseTarget > engine.renderedCount) {
          // Far behind cursor: let the canvas effect hydrate from the cached base snapshot
          // (e.g. step 900 or step 8) instead of replaying hundreds of steps from early replay state,
          // while preserving the user's current zoom/pan/rotation.
          engine.clear();
          preserveViewOnNextSwitchRef.current = true;
          lastArtworkIdRef.current = '';
          activeRenderSignatureRef.current = '';
          return;
        }
        void runCanvasRender(engine, artwork.operations, clampedCursor, {
          forceFull: false,
          label: translate('canvas.restoringCanvas'),
        }).finally(() => {
          if (engineRef.current === engine && !replayActiveRef.current) {
            engine.clearReplayKeyframes();
          }
        });
      }
    }, [
      artwork.operations,
      artwork.cursor,
      clearReplayTimer,
      cancelPendingRender,
      onReplayStateChange,
      runCanvasRender,
    ]);

    const scheduleReplayStep = useCallback(() => {
      clearReplayTimer();
      const engine = engineRef.current;
      const total = replayTotalRef.current;
      if (!engine || !replayActiveRef.current || !replayPlayingRef.current) return;

      const idx = replayStepRef.current;
      if (idx >= total) {
        replayPlayingRef.current = false;
        setReplayProgress((prev) => ({ ...prev, playing: false, step: total }));
        return;
      }

      const op = artwork.operations[idx];
      if (!op) {
        replayPlayingRef.current = false;
        setReplayProgress((prev) => ({ ...prev, playing: false }));
        return;
      }

      const speed = replaySpeedRef.current;
      const token = replayPlayTokenRef.current;
      const stepStart = performance.now();

      const commitStep = (
        completedStep: number,
        targetDelayMs: number | null,
        exactDelay = false,
      ) => {
        if (token !== replayPlayTokenRef.current || !replayActiveRef.current) return;
        replayStepRef.current = completedStep;
        const stillPlaying = completedStep < total && replayPlayingRef.current;
        if (!stillPlaying) {
          replayPlayingRef.current = false;
        }
        setReplayProgress((prev) => ({
          ...prev,
          active: true,
          playing: stillPlaying,
          step: completedStep,
          total,
          speed: replaySpeedRef.current,
        }));

        if (stillPlaying) {
          if (targetDelayMs === null) {
            replayFrameRafRef.current = window.requestAnimationFrame(scheduleReplayStep);
          } else {
            const elapsed = exactDelay ? 0 : performance.now() - stepStart;
            const nextDelay = Math.max(0, Math.round(targetDelayMs - elapsed));
            if (nextDelay <= 4) {
              replayFrameRafRef.current = window.requestAnimationFrame(scheduleReplayStep);
            } else {
              replayTimerRef.current = window.setTimeout(scheduleReplayStep, nextDelay);
            }
          }
        }
      };

      // MAX (∞) speed: batch as many fast ops as fit within a single frame budget so even
      // 1,000–10,000-op drawings zip smoothly at full hardware speed while keeping UI responsive.
      if (speed === 'max') {
        const MAX_SPEED_FRAME_BUDGET_MS = 12;
        let currentStep = idx;
        while (currentStep < total) {
          const curOp = artwork.operations[currentStep];
          if (!curOp) break;
          const stepAfter = currentStep + 1;
          if (engine.hasReplayKeyframe(stepAfter)) {
            engine.renderUpTo(artwork.operations, stepAfter, false);
            currentStep = stepAfter;
          } else if (
            engine.renderedCount !== currentStep ||
            shouldUseAsyncRender(artwork.operations, currentStep, stepAfter)
          ) {
            // If we already rendered steps this frame, paint them first and run the async step next frame.
            if (currentStep > idx) break;
            const handle = engine.renderUpToAsync(artwork.operations, stepAfter, {
              forceFull: false,
              maskKey: sheetCacheKey,
            });
            if (!handle.isAsync) {
              currentStep = stepAfter;
              break;
            }
            replayStepJobRef.current = handle;
            void handle.promise.then((completed) => {
              if (replayStepJobRef.current === handle) {
                replayStepJobRef.current = null;
              }
              if (!completed || token !== replayPlayTokenRef.current) return;
              commitStep(stepAfter, null);
            });
            return;
          } else {
            engine.applyReplayStep(curOp);
            currentStep = stepAfter;
          }
          if (performance.now() - stepStart >= MAX_SPEED_FRAME_BUDGET_MS) {
            break;
          }
        }
        commitStep(currentStep, null);
        return;
      }

      const nextStep = idx + 1;
      const baseDelay = op.action.case === 'fill' ? 280 : 180;
      const targetDelay = Math.max(16, Math.round(baseDelay / speed));

      // Progressive point-by-point stroke drawing during live replay (1x..10x), including mega-strokes
      // (each rAF frame renders only a small slice of points so even 25,000-pt curves animate at 60fps).
      if (op.action.case === 'stroke' && engine.renderedCount === idx) {
        const plan = buildProgressiveStrokePlan(op.action.value, speed);
        if (plan) {
          const session = new ProgressiveStrokeSession(engine, op, plan, {
            visibleScratchEl: scratchCanvasRef.current,
          });
          replayStrokeSessionRef.current = { session, stepAfter: nextStep };
          // Show the active brush & color in the replay timeline while the stroke draws
          setReplayProgress((prev) => ({
            ...prev,
            active: true,
            playing: true,
            step: nextStep,
            total,
            speed: replaySpeedRef.current,
          }));

          const finalizeProgressiveStep = (delayMs: number | null, exactDelay: boolean) => {
            if (
              !engine.hasReplayKeyframe(nextStep) &&
              shouldUseAsyncRender(artwork.operations, idx, nextStep)
            ) {
              // Keep scratch-only preview visible while the worker commits canonical pixels off-thread
              const keepScratchOverlay = session.isScratchOnlyPreview;
              if (!keepScratchOverlay) {
                replayStrokeSessionRef.current = null;
                session.cancel();
              }
              const handle = engine.renderUpToAsync(artwork.operations, nextStep, {
                forceFull: false,
                maskKey: sheetCacheKey,
              });
              if (!handle.isAsync) {
                if (keepScratchOverlay) {
                  replayStrokeSessionRef.current = null;
                  session.disposeWithoutRevert();
                }
                commitStep(nextStep, delayMs, exactDelay);
                return;
              }
              replayStepJobRef.current = handle;
              void handle.promise.then((completed) => {
                if (replayStepJobRef.current === handle) {
                  replayStepJobRef.current = null;
                }
                if (keepScratchOverlay) {
                  if (replayStrokeSessionRef.current?.session === session) {
                    replayStrokeSessionRef.current = null;
                  }
                  if (completed) {
                    session.disposeWithoutRevert();
                  } else {
                    session.cancel();
                  }
                }
                if (!completed || token !== replayPlayTokenRef.current) return;
                commitStep(nextStep, delayMs, exactDelay);
              });
              return;
            }

            replayStrokeSessionRef.current = null;
            session.commitCanonical(artwork.operations, nextStep);
            commitStep(nextStep, delayMs, exactDelay);
          };

          let progress = 0;
          let lastMs = performance.now();
          session.advanceTo(0);

          const tickStroke = () => {
            replayFrameRafRef.current = null;
            if (token !== replayPlayTokenRef.current || !replayActiveRef.current || !replayPlayingRef.current) {
              return;
            }
            const curSpeed = replaySpeedRef.current;
            if (curSpeed === 'max') {
              finalizeProgressiveStep(null, false);
              return;
            }
            const now = performance.now();
            const dt = Math.min(50, Math.max(0, now - lastMs));
            lastMs = now;
            progress += (dt / plan.baseDurationMs) * curSpeed;
            if (progress >= 1) {
              session.advanceTo(1);
              finalizeProgressiveStep(Math.max(16, Math.round(55 / curSpeed)), true);
              return;
            }
            session.advanceTo(progress);
            replayFrameRafRef.current = window.requestAnimationFrame(tickStroke);
          };

          replayFrameRafRef.current = window.requestAnimationFrame(tickStroke);
          return;
        }
      }

      // If the filmstrip pass already captured a full-res keyframe for this exact step (e.g. every
      // step of mega-300k-pts), blit it in <1ms instead of re-rendering the stroke.
      if (engine.hasReplayKeyframe(nextStep)) {
        engine.renderUpTo(artwork.operations, nextStep, false);
        commitStep(nextStep, targetDelay);
        return;
      }

      // Heavy single steps (e.g. 25,000-pt mega-strokes) or out-of-sync seek states render
      // off-main-thread in the worker so Pause / Scrub / Done stay immediately responsive.
      if (engine.renderedCount !== idx || shouldUseAsyncRender(artwork.operations, idx, nextStep)) {
        const handle = engine.renderUpToAsync(artwork.operations, nextStep, {
          forceFull: false,
          maskKey: sheetCacheKey,
        });
        if (!handle.isAsync) {
          commitStep(nextStep, targetDelay);
          return;
        }
        replayStepJobRef.current = handle;
        void handle.promise.then((completed) => {
          if (replayStepJobRef.current === handle) {
            replayStepJobRef.current = null;
          }
          if (!completed || token !== replayPlayTokenRef.current) return;
          commitStep(nextStep, targetDelay);
        });
        return;
      }

      engine.applyReplayStep(op);
      commitStep(nextStep, targetDelay);
    }, [artwork.operations, clearReplayTimer, sheetCacheKey]);

    const dispatchReplaySeek = useCallback(
      (targetStep: number, forceImmediate: boolean) => {
        const engine = engineRef.current;
        const total = replayTotalRef.current;
        if (!engine || !replayActiveRef.current) return;
        const clamped = Math.max(0, Math.min(targetStep, total));

        const inFlight = replaySeekInFlightRef.current;
        if (inFlight && renderJobRef.current) {
          if (inFlight.step === clamped) {
            return;
          }
          const elapsedMs = performance.now() - inFlight.startedAt;
          const isInstantHit = engine.hasExactSnapshotAt(clamped);
          // Let a young (<90ms) async scrub finish and paint a live frame unless this is
          // an instant snapshot hit, scrubbing ended, or the in-flight seek is taking long.
          if (!forceImmediate && !isInstantHit && elapsedMs < 90) {
            pendingReplaySeekStepRef.current = clamped;
            return;
          }
        }

        if (engine.renderedCount === clamped && !renderJobRef.current) {
          return;
        }

        const jobInfo = { step: clamped, startedAt: performance.now() };
        replaySeekInFlightRef.current = jobInfo;
        pendingReplaySeekStepRef.current = null;

        const renderPromise = runCanvasRender(engine, artwork.operations, clamped, {
          forceFull: false,
          captureCheckpoints: false,
          showDelayMs: 450,
          label: 'Seeking replay...',
        });

        if (!renderJobRef.current) {
          if (replaySeekInFlightRef.current === jobInfo) {
            replaySeekInFlightRef.current = null;
          }
          return;
        }

        void renderPromise.finally(() => {
          if (replaySeekInFlightRef.current !== jobInfo) return;
          replaySeekInFlightRef.current = null;
          const queued = pendingReplaySeekStepRef.current;
          if (queued !== null && replayActiveRef.current && !replayPlayingRef.current) {
            pendingReplaySeekStepRef.current = null;
            if (queued !== clamped) {
              dispatchReplaySeek(queued, false);
            }
          }
        });
      },
      [artwork.operations, runCanvasRender],
    );

    const seekReplay = useCallback(
      (targetStep: number, options?: { immediate?: boolean }) => {
        const engine = engineRef.current;
        const total = replayTotalRef.current;
        if (!engine) return;
        const clamped = Math.max(0, Math.min(targetStep, total));
        const immediate = options?.immediate ?? false;

        // Avoid redundant work while pointer-dragging within one notch
        if (
          !immediate &&
          !replayPlayingRef.current &&
          clamped === replayStepRef.current &&
          (pendingReplaySeekStepRef.current === clamped ||
            replaySeekInFlightRef.current?.step === clamped ||
            (engine.renderedCount === clamped && !renderJobRef.current))
        ) {
          return;
        }

        if (replayPlayingRef.current) {
          replayPlayingRef.current = false;
          clearReplayTimer(false);
        }

        replayStepRef.current = clamped;
        setReplayProgress((prev) =>
          prev.active && !prev.playing && prev.step === clamped && prev.total === total
            ? prev
            : {
                ...prev,
                active: true,
                playing: false,
                step: clamped,
                total,
              },
        );

        pendingReplaySeekStepRef.current = clamped;

        if (immediate) {
          if (replaySeekRafRef.current !== null) {
            window.cancelAnimationFrame(replaySeekRafRef.current);
            replaySeekRafRef.current = null;
          }
          dispatchReplaySeek(clamped, true);
          return;
        }

        if (replaySeekRafRef.current === null) {
          replaySeekRafRef.current = window.requestAnimationFrame(() => {
            replaySeekRafRef.current = null;
            const latest = pendingReplaySeekStepRef.current;
            if (latest !== null && replayActiveRef.current && !replayPlayingRef.current) {
              dispatchReplaySeek(latest, false);
            }
          });
        }
      },
      [clearReplayTimer, dispatchReplaySeek],
    );

    const toggleReplayPlayback = useCallback(() => {
      const engine = engineRef.current;
      const total = replayTotalRef.current;
      if (!engine || total === 0) return;

      clearReplaySeekQueue();

      if (replayPlayingRef.current) {
        replayPlayingRef.current = false;
        const activeStroke = replayStrokeSessionRef.current;
        if (activeStroke) {
          // Complete the stroke currently being drawn so pausing never makes it vanish backwards
          replayStrokeSessionRef.current = null;
          activeStroke.session.commitCanonical(artwork.operations, activeStroke.stepAfter);
          replayStepRef.current = activeStroke.stepAfter;
        }
        clearReplayTimer(true);
        setReplayProgress((prev) => ({
          ...prev,
          playing: false,
          step: replayStepRef.current,
        }));
        return;
      }

      cancelPendingRender();
      replayPlayingRef.current = true;
      if (replayStepRef.current >= total) {
        engine.clearPaintForReplay();
        replayStepRef.current = 0;
        setReplayProgress((prev) => ({ ...prev, playing: true, step: 0 }));
        replayTimerRef.current = window.setTimeout(scheduleReplayStep, 180);
      } else {
        setReplayProgress((prev) => ({ ...prev, playing: true }));
        replayTimerRef.current = window.setTimeout(scheduleReplayStep, 80);
      }
    }, [artwork.operations, cancelPendingRender, clearReplaySeekQueue, clearReplayTimer, scheduleReplayStep]);

    const setReplaySpeed = useCallback(
      (next: ReplaySpeed) => {
        replaySpeedRef.current = next;
        setReplayProgress((prev) => ({ ...prev, speed: next }));
        // If playback is currently waiting on a slower timer (not mid-stroke, since active strokes
        // read replaySpeedRef live every rAF frame), immediately reschedule for instant acceleration.
        if (
          replayActiveRef.current &&
          replayPlayingRef.current &&
          !replayStepJobRef.current &&
          !replayStrokeSessionRef.current &&
          (replayTimerRef.current !== null || replayFrameRafRef.current !== null)
        ) {
          clearReplayTimer(false);
          replayFrameRafRef.current = window.requestAnimationFrame(scheduleReplayStep);
        }
      },
      [clearReplayTimer, scheduleReplayStep],
    );

    const handleRestoreReplayStep = useCallback(
      (targetStep: number) => {
        cancelReplayExport();
        cancelReplayFilmstrip(false);
        clearReplaySeekQueue();
        replayPlayingRef.current = false;
        replayActiveRef.current = false;
        clearReplayTimer(true);
        cancelPendingRender(true);
        setReplayProgress((prev) => ({ ...prev, active: false, playing: false }));
        setReplayFrames([]);
        onReplayStateChange(false);
        const engine = engineRef.current;
        if (engine) {
          const clampedTarget = Math.max(0, Math.min(targetStep, artwork.operations.length));
          const firstOpId = clampedTarget > 0 ? (artwork.operations[0]?.id ?? '') : '';
          const lastOpId = clampedTarget > 0 ? (artwork.operations[clampedTarget - 1]?.id ?? '') : '';
          activeRenderSignatureRef.current = `${engineIdRef.current}:${artwork.id}:${clampedTarget}:${firstOpId}:${lastOpId}`;
          lastCursorRef.current = clampedTarget;
          void runCanvasRender(engine, artwork.operations, clampedTarget, {
            forceFull: false,
            label: translate('canvas.restoringStep'),
          }).finally(() => {
            if (engineRef.current === engine && !replayActiveRef.current) {
              engine.clearReplayKeyframes();
            }
          });
        }
        onRestoreCursor?.(targetStep);
      },
      [
        artwork.id,
        artwork.operations,
        clearReplayTimer,
        cancelPendingRender,
        onReplayStateChange,
        onRestoreCursor,
        runCanvasRender,
      ],
    );

    const handleExportReplay = useCallback(
      (format: ReplayExportFormat, anchor?: PopoverAnchor) => {
        const engine = engineRef.current;
        const total = replayTotalRef.current;
        if (!engine || !lineArt || total <= 0) return;

        cancelReplayExport();
        clearReplaySeekQueue();
        replayPlayingRef.current = false;
        clearReplayTimer(true);
        setReplayProgress((prev) => ({ ...prev, playing: false }));

        const controller = new AbortController();
        replayExportAbortRef.current = controller;
        setReplayExportProgress({
          active: true,
          format,
          completed: 0,
          total: 1,
        });

        const shareTitle = artwork.sheetTitle || 'Color Me Something';
        const baseName = slugifyExportFilename(artwork.sheetTitle || artwork.sheetId, 'drawing');

        void exportReplayMedia({
          lineArt,
          operations: artwork.operations,
          total,
          format,
          traceMode: isTraceMode,
          guideOpacity: effectiveGuideOpacity,
          guideStrokeDelta,
          sourceEngine: engine,
          signal: controller.signal,
          onProgress: (completed, totalFrames) => {
            if (replayExportAbortRef.current !== controller) return;
            setReplayExportProgress({
              active: true,
              format,
              completed,
              total: totalFrames,
            });
          },
        })
          .then(async (result) => {
            if (replayExportAbortRef.current === controller) {
              replayExportAbortRef.current = null;
              setReplayExportProgress(null);
            }
            if (!result || controller.signal.aborted) return;
            const filename = `${baseName}-replay.${result.extension}`;
            const shareResult = await shareFileIfSupported(result.blob, filename, shareTitle, anchor);
            if (shareResult === 'shared' || shareResult === 'cancelled') return;
            downloadBlob(result.blob, filename);
            onToast?.(
              translate(
                result.extension === 'gif' ? 'replay.exportSavedGif' : 'replay.exportSavedVideo',
              ),
            );
          })
          .catch((err) => {
            if (replayExportAbortRef.current === controller) {
              replayExportAbortRef.current = null;
              setReplayExportProgress(null);
            }
            if (controller.signal.aborted) return;
            reportAppError('Replay export', err);
            onToast?.(translate('replay.exportFailed'));
          });
      },
      [
        artwork.sheetId,
        artwork.sheetTitle,
        artwork.operations,
        lineArt,
        isTraceMode,
        effectiveGuideOpacity,
        guideStrokeDelta,
        cancelReplayExport,
        clearReplayTimer,
        onToast,
      ],
    );

    // Start step-by-step replay immediately while streaming filmstrip thumbnails & keyframes in background
    const startReplay = useCallback(() => {
      const engine = engineRef.current;
      const total = Math.min(artwork.cursor, artwork.operations.length);
      if (!engine || !lineArt || total === 0) return;

      cancelReplayExport();
      cancelReplayFilmstrip(false);
      clearReplaySeekQueue();
      replayPlayingRef.current = false;
      clearReplayTimer(true);
      cancelPendingRender();

      // Open the replay UI right away with placeholder filmstrip slots so the user can
      // play, pause, or scrub immediately while thumbnails and keyframes stream in.
      const sampleSteps = computeFilmstripSampleSteps(total, 16);
      setReplayFrames(sampleSteps.map((step) => ({ step, dataUrl: '' })));
      engine.clearPaintForReplay();
      replayStepRef.current = 0;
      replayTotalRef.current = total;
      replayActiveRef.current = true;
      replayPlayingRef.current = true;
      onReplayStateChange(true);
      setReplayProgress({
        active: true,
        playing: true,
        step: 0,
        total,
        speed: replaySpeedRef.current,
      });
      replayTimerRef.current = window.setTimeout(scheduleReplayStep, 220);

      let activeHandle: AsyncRenderHandle<ReplayFilmstripFrame[] | null> | null = null;
      const applyStreamedFrame = (frame: ReplayFilmstripFrame) => {
        if (activeHandle && replayFilmstripJobRef.current !== activeHandle) return;
        setReplayFrames((prev) => {
          let changed = false;
          const next = prev.map((existing) => {
            if (existing.step === frame.step && existing.dataUrl !== frame.dataUrl) {
              changed = true;
              return frame;
            }
            return existing;
          });
          return changed ? next : prev;
        });
      };

      const handle = renderReplayFilmstripAsync(lineArt, artwork.operations, total, {
        maxFrames: 16,
        maxKeyframes: 12,
        thumbDim: 96,
        traceMode: isTraceMode,
        maskKey: sheetCacheKey,
        targetEngine: engine,
        onFrame: applyStreamedFrame,
        onProgress: (completed, jobTotal) => {
          if (!activeHandle || replayFilmstripJobRef.current !== activeHandle) return;
          setReplayFilmstripProgress({ completed, total: jobTotal });
        },
      });
      activeHandle = handle;

      if (!handle.isAsync) {
        setReplayFilmstripProgress(null);
        void handle.promise.then((frames) => {
          if (frames && replayActiveRef.current && engineRef.current === engine) {
            setReplayFrames(frames);
          }
        });
        return;
      }

      replayFilmstripJobRef.current = handle;
      setReplayFilmstripProgress({ completed: 0, total });

      void handle.promise
        .then((frames) => {
          if (replayFilmstripJobRef.current !== handle) return;
          replayFilmstripJobRef.current = null;
          setReplayFilmstripProgress(null);
          if (frames && replayActiveRef.current && engineRef.current === engine) {
            setReplayFrames(frames);
          }
        })
        .catch(() => {
          if (replayFilmstripJobRef.current === handle) {
            replayFilmstripJobRef.current = null;
            setReplayFilmstripProgress(null);
          }
        });
    }, [
      artwork.operations,
      artwork.cursor,
      lineArt,
      isTraceMode,
      sheetCacheKey,
      cancelReplayExport,
      cancelReplayFilmstrip,
      clearReplaySeekQueue,
      clearReplayTimer,
      cancelPendingRender,
      onReplayStateChange,
      scheduleReplayStep,
    ]);

    useEffect(() => {
      return () => {
        if (replayExportAbortRef.current) {
          replayExportAbortRef.current.abort();
          replayExportAbortRef.current = null;
        }
        cancelReplayFilmstrip(true);
        replayPlayingRef.current = false;
        replayActiveRef.current = false;
        clearReplaySeekQueue();
        clearReplayTimer(true);
        if (strokeRafRef.current !== null) {
          cancelAnimationFrame(strokeRafRef.current);
        }
        releaseMaskCanvas(activeStrokeRef.current?.clipMaskCanvas);
      };
    }, [cancelReplayFilmstrip, clearReplaySeekQueue, clearReplayTimer]);

    // Expose imperative handle for export & replay
    useImperativeHandle(
      ref,
      () => ({
        exportPngDataUrl: (options) => {
          const engine = engineRef.current;
          if (!engine) return null;
          const out = document.createElement('canvas');
          out.width = engine.lineArt.width;
          out.height = engine.lineArt.height;
          try {
            const ctx = out.getContext('2d');
            if (!ctx) return null;
            engine.compositeForExport(ctx, {
              traceMode: isTraceMode,
              guideOpacity: options?.hideTraceGuide ? 0 : effectiveGuideOpacity,
              guideStrokeDelta,
            });
            return out.toDataURL('image/png');
          } finally {
            out.width = 0;
            out.height = 0;
          }
        },
        exportPngBlob: async (options) => {
          const engine = engineRef.current;
          if (!engine) return null;
          const out = document.createElement('canvas');
          out.width = engine.lineArt.width;
          out.height = engine.lineArt.height;
          const ctx = out.getContext('2d');
          if (!ctx) {
            out.width = 0;
            out.height = 0;
            return null;
          }
          engine.compositeForExport(ctx, {
            traceMode: isTraceMode,
            guideOpacity: options?.hideTraceGuide ? 0 : effectiveGuideOpacity,
            guideStrokeDelta,
          });
          return new Promise<Blob | null>((resolve) => {
            out.toBlob((blob) => {
              out.width = 0;
              out.height = 0;
              resolve(blob);
            }, 'image/png');
          });
        },
        exportSvgString: () => {
          const engine = engineRef.current;
          if (!engine) return null;
          return exportArtworkToSvg(engine.lineArt, artwork.operations, artwork.cursor, {
            traceMode: isTraceMode,
          });
        },
        capturePngBlob: async (expectedArtworkId, expectedCursor, options) => {
          const engine = engineRef.current;
          if (!engine || isSheetLoading || replayProgress.active || renderActiveRef.current) return null;
          if (artwork.id !== expectedArtworkId) return null;
          const clampedExpected = Math.min(expectedCursor, artwork.operations.length);
          if (engine.renderedCount !== clampedExpected) return null;
          const out = document.createElement('canvas');
          out.width = engine.lineArt.width;
          out.height = engine.lineArt.height;
          const ctx = out.getContext('2d');
          if (!ctx) {
            out.width = 0;
            out.height = 0;
            return null;
          }
          engine.compositeForExport(ctx, {
            traceMode: isTraceMode,
            guideOpacity: options?.hideTraceGuide ? 0 : effectiveGuideOpacity,
            guideStrokeDelta,
          });
          return new Promise<Blob | null>((resolve) => {
            out.toBlob((blob) => {
              out.width = 0;
              out.height = 0;
              resolve(blob);
            }, 'image/png');
          });
        },
        captureThumbnailDataUrl: (expectedArtworkId, maxDim = 720) => {
          const engine = engineRef.current;
          if (!engine || isSheetLoading || replayProgress.active || renderActiveRef.current) return null;
          if (artwork.id !== expectedArtworkId) return null;
          const expectedCursor = Math.min(artwork.cursor, artwork.operations.length);
          if (engine.renderedCount !== expectedCursor) return null;
          return engine.captureThumbnailDataUrl({
            maxDim,
            traceMode: isTraceMode,
            cursor: expectedCursor,
          });
        },
        measurePaintCoveragePct: (expectedArtworkId) => {
          const engine = engineRef.current;
          if (
            !engine ||
            isSheetLoading ||
            replayProgress.active ||
            renderActiveRef.current ||
            backgroundCatchupRef.current?.mode === 'cold-rebuild'
          ) {
            return null;
          }
          if (artwork.id !== expectedArtworkId) return null;
          if (isTraceMode) return null;
          const expectedCursor = Math.min(artwork.cursor, artwork.operations.length);
          if (engine.renderedCount !== expectedCursor) return null;
          return computePaintCoveragePctFromCanvas(
            engine.paintCanvas,
            engine.lineArt.boundaryMask,
            engine.lineArt.width,
            engine.lineArt.height,
            engine.hasOverPaint ? engine.overPaintCanvas : null,
          );
        },
        isDrawingActive: () => Boolean(activeStrokeRef.current),
        isRenderActive: () => Boolean(renderActiveRef.current || isSheetLoading),
        startReplay,
        stopReplay,
        resetView: () => {
          if (lineArt) fitToStage(lineArt);
        },
        regenerateFromScratch: async () => {
          const engine = engineRef.current;
          if (!engine || !lineArt || isSheetLoading) return false;
          if (replayActiveRef.current) {
            cancelReplayExport();
            cancelReplayFilmstrip(true);
            clearReplaySeekQueue();
            replayPlayingRef.current = false;
            replayActiveRef.current = false;
            clearReplayTimer(true);
            setReplayProgress((prev) => ({ ...prev, active: false, playing: false }));
            setReplayFrames([]);
            onReplayStateChange(false);
          }
          clearPaintSnapshotTimer();
          cancelPendingRender(true);
          lastSavedPaintFingerprintRef.current = '';
          const deletePromise = deletePaintSnapshot(artwork.id);
          engine.invalidateCheckpointsFrom(0);
          engine.clear();

          const clampedCursor = Math.max(0, Math.min(artwork.cursor, artwork.operations.length));
          const firstOpId = clampedCursor > 0 ? (artwork.operations[0]?.id ?? '') : '';
          const lastOpId = clampedCursor > 0 ? (artwork.operations[clampedCursor - 1]?.id ?? '') : '';
          const renderSignature = `${engineIdRef.current}:${artwork.id}:${clampedCursor}:${firstOpId}:${lastOpId}`;
          activeRenderSignatureRef.current = renderSignature;

          if (clampedCursor === 0) {
            await deletePromise;
            return true;
          }

          const completed = await runCanvasRender(engine, artwork.operations, clampedCursor, {
            forceFull: true,
            label: translate('toasts.rerendering'),
          });
          await deletePromise;
          if (
            completed &&
            clampedCursor >= 1 &&
            engineRef.current === engine &&
            activeRenderSignatureRef.current === renderSignature
          ) {
            schedulePaintSnapshotSave(
              engine,
              artwork.id,
              snapshotSheetKey,
              artwork.operations,
              clampedCursor,
              0,
            );
            return true;
          }
          return false;
        },
        notifyRenderCacheCleared: () => {
          lastSavedPaintFingerprintRef.current = '';
        },
      }),
      [
        artwork.id,
        artwork.operations,
        artwork.cursor,
        isTraceMode,
        isPaintOverLines,
        effectiveGuideOpacity,
        guideStrokeDelta,
        isSheetLoading,
        replayProgress.active,
        startReplay,
        stopReplay,
        lineArt,
        fitToStage,
        clearReplayTimer,
        onReplayStateChange,
        clearPaintSnapshotTimer,
        cancelPendingRender,
        runCanvasRender,
        schedulePaintSnapshotSave,
        snapshotSheetKey,
      ],
    );

    const hasActiveTouchConstraint = useCallback(() => {
      for (const entry of quickShapeConstraintTouchesRef.current.values()) {
        if (!entry.isInitialSnap) return true;
      }
      return false;
    }, []);

    const refreshActiveQuickShape = useCallback(
      (targetOverride?: { x: number; y: number } | null) => {
        const cur = activeStrokeRef.current;
        const engine = engineRef.current;
        if (!cur || !cur.quickShape || !engine) return;
        if (targetOverride !== undefined) {
          cur.quickShapeTarget = targetOverride;
        }
        const constrained =
          cur.quickShapeShiftHeldForConstraint ||
          hasActiveTouchConstraint() ||
          cur.quickShapeConstraintLocked;
        if (constrained !== cur.quickShapeLastConstrained) {
          cur.quickShapeLastConstrained = constrained;
          instrumentSound.playQuickShapeConstraintSound(constrained);
        }
        cur.points = buildQuickShapeStrokePoints(
          cur.quickShape,
          engine.lineArt.width,
          engine.lineArt.height,
          cur.quickShapeTarget ?? undefined,
          { constrainPerfect: constrained },
        );
        cur.needsFullRedraw = true;
        setActiveQuickShapeState((prev) =>
          prev && prev.kind === cur.quickShape!.kind && prev.constrained === constrained
            ? prev
            : { kind: cur.quickShape!.kind, constrained },
        );
        if (strokeRafRef.current === null) {
          strokeRafRef.current = requestAnimationFrame(flushPendingStrokePoints);
        }
      },
      [flushPendingStrokePoints, hasActiveTouchConstraint],
    );

    const trySnapActiveQuickShape = useCallback((): boolean => {
      const cur = activeStrokeRef.current;
      const engine = engineRef.current;
      if (!cur || !engine || cur.quickShape) return false;
      const recognized = recognizeQuickShape(cur.points, engine.lineArt.width, engine.lineArt.height);
      if (!recognized) return false;
      cur.quickShape = recognized;
      cur.quickShapeTarget = null;
      cur.quickShapeConstraintLocked = false;
      cur.quickShapeShiftHeldForConstraint = false;
      cur.quickShapeSnapped = true;
      cur.quickShapeLastConstrained = false;
      cur.quickShapeSoundAccumPx = 0;
      if (cur.soundStarted) {
        cur.soundStarted = false;
        instrumentSound.endStroke();
      }
      instrumentSound.playQuickShapeSnapSound();
      if (recognized.kind === 'line') {
        cur.straightAnchorIndex = 0;
      }
      cur.points = buildQuickShapeStrokePoints(
        recognized,
        engine.lineArt.width,
        engine.lineArt.height,
        undefined,
        { constrainPerfect: false },
      );
      cur.needsFullRedraw = true;
      setActiveQuickShapeState({ kind: recognized.kind, constrained: false });
      if (strokeRafRef.current === null) {
        strokeRafRef.current = requestAnimationFrame(flushPendingStrokePoints);
      }
      return true;
    }, [flushPendingStrokePoints]);

    const handleQuickShapeSecondaryDown = useCallback(
      (key: string, clientX: number, clientY: number): boolean => {
        const activeQuick = activeStrokeRef.current;
        if (!activeQuick) return false;

        const now = performance.now();
        // Deduplicate if both native iOS UIGestureRecognizer bridge and DOM pointerdown fire for the same tap
        const prevDown = lastQuickShapeSecondaryDownRef.current;
        if (
          prevDown &&
          now - prevDown.at < 80 &&
          Math.hypot(clientX - prevDown.x, clientY - prevDown.y) < 40
        ) {
          return true;
        }

        if (activeQuick.quickShape) {
          lastQuickShapeSecondaryDownRef.current = { at: now, x: clientX, y: clientY };
          quickShapeConstraintTouchesRef.current.set(key, {
            startX: clientX,
            startY: clientY,
            startTime: now,
            isInitialSnap: false,
          });
          refreshActiveQuickShape();
          return true;
        }

        if (activeQuick.pointerType === 'pen' || activeQuick.pathLengthPx >= 32) {
          if (trySnapActiveQuickShape()) {
            clearHoldEyedropperTimer();
            lastQuickShapeSecondaryDownRef.current = { at: now, x: clientX, y: clientY };
            quickShapeConstraintTouchesRef.current.set(key, {
              startX: clientX,
              startY: clientY,
              startTime: now,
              isInitialSnap: true,
            });
            return true;
          }
        }

        return false;
      },
      [refreshActiveQuickShape, trySnapActiveQuickShape, clearHoldEyedropperTimer],
    );

    const handleQuickShapeSecondaryUp = useCallback(
      (key: string, clientX: number, clientY: number, cancelled: boolean): boolean => {
        const info = quickShapeConstraintTouchesRef.current.get(key);
        if (!info) return false;
        quickShapeConstraintTouchesRef.current.delete(key);

        const activeQuick = activeStrokeRef.current;
        if (activeQuick?.quickShape && !info.isInitialSnap) {
          const now = performance.now();
          const duration = now - info.startTime;
          const moveDist = Math.hypot(clientX - info.startX, clientY - info.startY);
          // Quick single-finger or double-finger tap toggles the Perfect Shape lock on/off
          // (coalesced by 140ms so a 2-finger tap toggles once instead of twice).
          // Holding a finger down (>=300ms) acts as a temporary constraint while held.
          if (
            !cancelled &&
            duration < 300 &&
            moveDist < 22 &&
            now - lastQuickShapeToggleAtRef.current > 140
          ) {
            activeQuick.quickShapeConstraintLocked = !activeQuick.quickShapeConstraintLocked;
            lastQuickShapeToggleAtRef.current = now;
          }
          refreshActiveQuickShape();
        }
        return true;
      },
      [refreshActiveQuickShape],
    );

    // Bridge native iOS simultaneous Apple Pencil + finger taps (dispatched by CapacitorView.swift)
    // and catch secondary finger taps that land outside .canvas-stage while a stroke is active.
    useEffect(() => {
      type NativeQuickShapeTouchDetail = {
        phase?: 'down' | 'up';
        id?: number;
        x?: number;
        y?: number;
        cancelled?: boolean;
      };

      const onNativeQuickShapeTouch = (e: Event) => {
        if (suspended) return;
        const detail = (e as CustomEvent<NativeQuickShapeTouchDetail>).detail;
        if (!detail || typeof detail.id !== 'number') return;
        const key = `native:${detail.id}`;
        const x = typeof detail.x === 'number' ? detail.x : 0;
        const y = typeof detail.y === 'number' ? detail.y : 0;
        if (detail.phase === 'down') {
          handleQuickShapeSecondaryDown(key, x, y);
        } else if (detail.phase === 'up') {
          handleQuickShapeSecondaryUp(key, x, y, Boolean(detail.cancelled));
        }
      };

      const onWindowPointerDownCapture = (e: PointerEvent) => {
        if (suspended || e.pointerType !== 'touch') return;
        const activeQuick = activeStrokeRef.current;
        if (!activeQuick || activeQuick.pointerId === e.pointerId) return;
        // Let stageRef's own handlePointerDown handle touches inside the stage; only catch outside touches here
        if (stageRef.current && e.target instanceof Node && stageRef.current.contains(e.target)) {
          return;
        }
        if (isPalmLikeTouch('touch', e.width, e.height, RELAXED_PALM_CONTACT_PX)) return;
        if (handleQuickShapeSecondaryDown(`win:${e.pointerId}`, e.clientX, e.clientY)) {
          e.preventDefault();
          e.stopPropagation();
        }
      };

      const onWindowPointerUpCapture = (e: PointerEvent) => {
        if (e.pointerType !== 'touch') return;
        if (handleQuickShapeSecondaryUp(`win:${e.pointerId}`, e.clientX, e.clientY, false)) {
          e.stopPropagation();
        }
      };

      const onWindowPointerCancelCapture = (e: PointerEvent) => {
        if (e.pointerType !== 'touch') return;
        handleQuickShapeSecondaryUp(`win:${e.pointerId}`, e.clientX, e.clientY, true);
      };

      window.addEventListener('colormesomething:quickshapetouch', onNativeQuickShapeTouch);
      window.addEventListener('pointerdown', onWindowPointerDownCapture, { capture: true });
      window.addEventListener('pointerup', onWindowPointerUpCapture, { capture: true });
      window.addEventListener('pointercancel', onWindowPointerCancelCapture, { capture: true });
      return () => {
        window.removeEventListener('colormesomething:quickshapetouch', onNativeQuickShapeTouch);
        window.removeEventListener('pointerdown', onWindowPointerDownCapture, { capture: true });
        window.removeEventListener('pointerup', onWindowPointerUpCapture, { capture: true });
        window.removeEventListener('pointercancel', onWindowPointerCancelCapture, { capture: true });
      };
    }, [suspended, handleQuickShapeSecondaryDown, handleQuickShapeSecondaryUp]);

    // Spacebar drag-pan, Shift QuickShape snap/constraint, and Arrow-key panning on desktop
    useEffect(() => {
      const isTextTarget = (target: EventTarget | null) =>
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        (target instanceof HTMLElement && target.isContentEditable);

      const isInteractiveControl = (target: EventTarget | null) =>
        target instanceof HTMLButtonElement || target instanceof HTMLAnchorElement;

      const onKeyDown = (e: KeyboardEvent) => {
        if (suspended || isTextTarget(e.target)) return;

        if (replayActiveRef.current) {
          if (e.code === 'Space') {
            if (isInteractiveControl(e.target)) return;
            e.preventDefault();
            toggleReplayPlayback();
            return;
          }
          if (e.key === 'ArrowLeft') {
            e.preventDefault();
            seekReplay(Math.max(0, replayStepRef.current - 1), { immediate: true });
            return;
          }
          if (e.key === 'ArrowRight') {
            e.preventDefault();
            seekReplay(Math.min(replayTotalRef.current, replayStepRef.current + 1), {
              immediate: true,
            });
            return;
          }
          return;
        }

        if (e.key === 'Shift') {
          clearHoldEyedropperTimer();
          const isNewPress = !shiftPressedRef.current;
          shiftPressedRef.current = true;
          if (isNewPress) {
            const cur = activeStrokeRef.current;
            if (cur) {
              if (cur.quickShape) {
                cur.quickShapeShiftInitialSnap = false;
                cur.quickShapeShiftHeldForConstraint = true;
                cur.quickShapeShiftDownAt = performance.now();
                refreshActiveQuickShape();
              } else if (cur.straightAnchorIndex === null && cur.pathLengthPx >= 24) {
                if (trySnapActiveQuickShape()) {
                  cur.quickShapeShiftInitialSnap = true;
                }
              }
            }
          }
        }
        if (e.code === 'Space') {
          if (isInteractiveControl(e.target)) return;
          e.preventDefault();
          clearHoldEyedropperTimer();
          setSpacePressed(true);
          return;
        }

        if (e.metaKey || e.ctrlKey || e.altKey) return;

        const step = e.shiftKey ? 120 : 48;
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          commitLiveView({ ...viewRef.current, x: viewRef.current.x + step });
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          commitLiveView({ ...viewRef.current, x: viewRef.current.x - step });
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          commitLiveView({ ...viewRef.current, y: viewRef.current.y + step });
        } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          commitLiveView({ ...viewRef.current, y: viewRef.current.y - step });
        }
      };
      const onKeyUp = (e: KeyboardEvent) => {
        if (e.key === 'Shift' || (!e.shiftKey && shiftPressedRef.current)) {
          const wasPressed = shiftPressedRef.current;
          shiftPressedRef.current = false;
          const cur = activeStrokeRef.current;
          if (wasPressed && cur?.quickShape) {
            if (cur.quickShapeShiftInitialSnap) {
              cur.quickShapeShiftInitialSnap = false;
            } else if (cur.quickShapeShiftHeldForConstraint) {
              const heldMs = performance.now() - cur.quickShapeShiftDownAt;
              cur.quickShapeShiftHeldForConstraint = false;
              if (heldMs < 280) {
                cur.quickShapeConstraintLocked = !cur.quickShapeConstraintLocked;
              }
              refreshActiveQuickShape();
            }
          }
        }
        if (e.code === 'Space') {
          setSpacePressed(false);
        }
      };
      const onWindowBlur = () => {
        shiftPressedRef.current = false;
        setSpacePressed(false);
        const cur = activeStrokeRef.current;
        if (cur?.quickShape && (cur.quickShapeShiftHeldForConstraint || cur.quickShapeShiftInitialSnap)) {
          cur.quickShapeShiftHeldForConstraint = false;
          cur.quickShapeShiftInitialSnap = false;
          refreshActiveQuickShape();
        }
      };
      window.addEventListener('keydown', onKeyDown);
      window.addEventListener('keyup', onKeyUp);
      window.addEventListener('blur', onWindowBlur);
      return () => {
        window.removeEventListener('keydown', onKeyDown);
        window.removeEventListener('keyup', onKeyUp);
        window.removeEventListener('blur', onWindowBlur);
      };
    }, [
      suspended,
      toggleReplayPlayback,
      seekReplay,
      refreshActiveQuickShape,
      trySnapActiveQuickShape,
      commitLiveView,
      clearHoldEyedropperTimer,
    ]);

    const refreshStageRect = useCallback(() => {
      const stage = stageRef.current;
      if (!stage) return null;
      const r = stage.getBoundingClientRect();
      const next = { left: r.left, top: r.top, width: r.width, height: r.height };
      stageRectRef.current = next;
      return next;
    }, []);

    // Convert client screen coordinates -> canonical canvas pixel & normalized (0..1) coordinates
    const clientToCanvas = useCallback(
      (clientX: number, clientY: number) => {
        if (!lineArt) return null;
        const rect = stageRectRef.current ?? refreshStageRect();
        if (!rect) return null;
        const v = viewRef.current;
        const { px, py } = stageToCanvasPoint(clientX - rect.left, clientY - rect.top, v);
        return {
          px,
          py,
          nx: px / lineArt.width,
          ny: py / lineArt.height,
          inside: px >= 0 && px < lineArt.width && py >= 0 && py < lineArt.height,
        };
      },
      [lineArt, refreshStageRect],
    );

    const extractPressureAndTilt = (e: PointerEvent) => {
      if (e.pointerType === 'pen') {
        const pressure = mapPenPressure(e.pressure);
        const { tilt, azimuthRad } = computePenTiltAndAzimuth(
          e.tiltX || 0,
          e.tiltY || 0,
          viewRef.current.rotation,
        );
        const rawTwist = Number.isFinite(e.twist) && e.twist > 0 ? e.twist : 0;
        const twist =
          rawTwist > 0
            ? (((rawTwist - (viewRef.current.rotation * 180) / Math.PI) % 360) + 360) % 360
            : 0;
        return { pressure, tilt, twist, azimuth: azimuthRad ?? undefined };
      }
      if (e.pointerType === 'touch') {
        const pressure = e.pressure > 0 && e.pressure !== 0.5 ? clamp(e.pressure, 0.2, 1) : 0.65;
        return { pressure, tilt: 0, twist: 0, azimuth: undefined };
      }
      return { pressure: 0.65, tilt: 0, twist: 0, azimuth: undefined };
    };

    const zoomByFactor = useCallback(
      (factor: number, centerClientX?: number, centerClientY?: number) => {
        const stage = stageRef.current;
        if (!stage) return;
        const rect = stageRectRef.current ?? stage.getBoundingClientRect();
        const cx = centerClientX !== undefined ? centerClientX - rect.left : rect.width * 0.5;
        const cy = centerClientY !== undefined ? centerClientY - rect.top : rect.height * 0.5;
        const minScale = Math.min(0.22, fitScaleRef.current * 0.65);

        const v = viewRef.current;
        const nextScale = clamp(v.scale * factor, minScale, MAX_SCALE);
        const ratio = nextScale / v.scale;
        commitLiveView({
          ...v,
          scale: nextScale,
          x: cx - (cx - v.x) * ratio,
          y: cy - (cy - v.y) * ratio,
        });
      },
      [commitLiveView],
    );

    const resetRotation = useCallback(() => {
      const stage = stageRef.current;
      if (!stage) return;
      const rect = stageRectRef.current ?? stage.getBoundingClientRect();
      commitLiveView(
        rotateViewAroundPivot(viewRef.current, 0, rect.width * 0.5, rect.height * 0.5),
      );
    }, [commitLiveView]);

    useEffect(() => {
      if (suspended || replayProgress.active) {
        clearHoldEyedropperTimer();
        exitHoldEyedropper(true);
      } else if (eyedropperActive) {
        clearHoldEyedropperTimer();
      }
    }, [suspended, replayProgress.active, eyedropperActive, clearHoldEyedropperTimer, exitHoldEyedropper]);

    useEffect(() => {
      return () => {
        clearHoldEyedropperTimer();
        if (viewRafRef.current !== null) {
          cancelAnimationFrame(viewRafRef.current);
          viewRafRef.current = null;
        }
        if (viewSyncTimerRef.current !== null) {
          window.clearTimeout(viewSyncTimerRef.current);
          viewSyncTimerRef.current = null;
        }
      };
    }, [clearHoldEyedropperTimer]);

    const resetTouchGestures = useCallback(() => {
      clearHoldEyedropperTimer();
      exitHoldEyedropper(false);
      touchPointersRef.current.clear();
      suppressedTouchIdsRef.current.clear();
      pinchStartRef.current = null;
      pendingFillTapRef.current = null;
      dragFillRef.current = null;
      maxTouchCountRef.current = 0;
      wasMultiTouchRef.current = false;
      if (panDragRef.current?.isTouch) {
        panDragRef.current = null;
        setIsPanning(false);
      }
    }, [clearHoldEyedropperTimer, exitHoldEyedropper]);

    const cancelActiveStroke = useCallback(() => {
      quickShapeConstraintTouchesRef.current.clear();
      setActiveQuickShapeState(null);
      instrumentSound.endStroke();
      const engine = engineRef.current;
      if (strokeRafRef.current !== null) {
        cancelAnimationFrame(strokeRafRef.current);
        strokeRafRef.current = null;
      }
      if (activeStrokeRef.current && engine) {
        const usedLiveComposite = activeStrokeRef.current.usesLiveComposite;
        const brushSpec = getBrushRuntimeSpec(activeStrokeRef.current.tool);
        if (activeStrokeRef.current.brushState) {
          brushSpec.disposeStrokeState?.(activeStrokeRef.current.brushState);
        }
        releaseMaskCanvas(activeStrokeRef.current.clipMaskCanvas);
        activeStrokeRef.current = null;
        if (usedLiveComposite) {
          engine.cancelLiveCompositeStroke();
        } else {
          engine.scratchCtx.clearRect(0, 0, engine.lineArt.width, engine.lineArt.height);
        }
        tryFlushPendingBackgroundSwapRef.current?.();
      }
    }, []);

    // Non-passive Safari gesture, touchmove, and trackpad-pinch wheel listeners so iPadOS/iOS Safari
    // never hijacks 2-finger pinch-to-zoom or cancels our touch pointers.
    useEffect(() => {
      const stage = stageRef.current;
      if (!stage) return;

      type SafariGestureEvent = Event & {
        scale?: number;
        rotation?: number;
        clientX?: number;
        clientY?: number;
      };

      let gestureStartView: CanvasView | null = null;
      let gestureStartScale = 1;
      let gestureStartX = 0;
      let gestureStartY = 0;
      let gestureRotationState: PinchRotationState | null = null;
      let wheelRotateRaw = 0;
      let wheelRotateLastTime = 0;

      const isRecentTouch = () =>
        touchPointersRef.current.size > 0 || performance.now() - lastTouchTimeRef.current < 800;

      const onGestureStart = (e: Event) => {
        e.preventDefault();
        // On iPad/iOS touchscreens, pointer events handle pinch/rotate/pan; ignore WebKit
        // gesture events so trailing gesturechange events after pointerup can never flip the view.
        if (isRecentTouch()) {
          gestureStartView = null;
          gestureRotationState = null;
          return;
        }
        const ge = e as SafariGestureEvent;
        const rect = stage.getBoundingClientRect();
        gestureStartView = { ...viewRef.current };
        gestureStartScale = ge.scale ?? 1;
        const startAngleRad = ((ge.rotation ?? 0) * Math.PI) / 180;
        gestureStartX = ge.clientX !== undefined ? ge.clientX - rect.left : rect.width * 0.5;
        gestureStartY = ge.clientY !== undefined ? ge.clientY - rect.top : rect.height * 0.5;
        gestureRotationState = createPinchRotationState(viewRef.current.rotation, startAngleRad, 100);
      };

      const onGestureChange = (e: Event) => {
        e.preventDefault();
        if (isRecentTouch() || !gestureStartView || !gestureRotationState) {
          gestureStartView = null;
          gestureRotationState = null;
          return;
        }
        const ge = e as SafariGestureEvent;
        const rect = stageRectRef.current ?? stage.getBoundingClientRect();
        const cx = ge.clientX !== undefined ? ge.clientX - rect.left : gestureStartX;
        const cy = ge.clientY !== undefined ? ge.clientY - rect.top : gestureStartY;

        const currScale = ge.scale ?? 1;
        const currAngleRad = ((ge.rotation ?? 0) * Math.PI) / 180;
        const minScale = Math.min(0.22, fitScaleRef.current * 0.65);
        const projectedScale = clamp(
          gestureStartView.scale * (Math.max(0.01, currScale) / Math.max(0.01, gestureStartScale)),
          minScale,
          MAX_SCALE,
        );
        const relativeZoom = projectedScale / Math.max(0.01, fitScaleRef.current);
        const nextRotation = advancePinchRotation(
          gestureRotationState,
          currAngleRad,
          100,
          relativeZoom,
        );

        applyLiveView(
          computePinchRotateView({
            startView: gestureStartView,
            startDist: Math.max(0.01, gestureStartScale) * 100,
            startMidX: gestureStartX,
            startMidY: gestureStartY,
            currDist: Math.max(0.01, currScale) * 100,
            currMidX: cx,
            currMidY: cy,
            nextRotation,
            minScale,
            maxScale: MAX_SCALE,
          }),
          { syncHud: true },
        );
      };

      const onGestureEnd = (e: Event) => {
        e.preventDefault();
        if (gestureStartView) {
          commitLiveView();
        }
        gestureStartView = null;
        gestureRotationState = null;
      };

      const onTouchMove = (e: TouchEvent) => {
        lastTouchTimeRef.current = performance.now();
        // Prevent Safari page bounce / native zoom whenever touching the canvas stage
        e.preventDefault();
      };

      const onTouchStartReconcile = (e: TouchEvent) => {
        lastTouchTimeRef.current = performance.now();
        // OS ground truth: if only 1 physical finger is down, prune any stale ghost pointers
        if (e.touches.length === 1 && touchPointersRef.current.size > 1) {
          let newestId: number | null = null;
          let newestTime = -Infinity;
          for (const [id, info] of touchPointersRef.current.entries()) {
            if (info.startTime >= newestTime) {
              newestTime = info.startTime;
              newestId = id;
            }
          }
          for (const id of Array.from(touchPointersRef.current.keys())) {
            if (id !== newestId) {
              touchPointersRef.current.delete(id);
            }
          }
          pinchStartRef.current = null;
          wasMultiTouchRef.current = false;
          maxTouchCountRef.current = touchPointersRef.current.size;
        }
        if (
          e.touches.length === 1 &&
          touchPointersRef.current.size >= 1 &&
          suppressedTouchIdsRef.current.size > 0
        ) {
          suppressedTouchIdsRef.current.clear();
        }
      };

      const onWindowTouchEndOrCancel = (e: TouchEvent) => {
        lastTouchTimeRef.current = performance.now();
        // When zero physical fingers remain on screen, sweep any ghost pointer whose pointerup was dropped
        if (
          e.touches.length === 0 &&
          (touchPointersRef.current.size > 0 || suppressedTouchIdsRef.current.size > 0)
        ) {
          resetTouchGestures();
        }
      };

      const onWindowDeactivate = (pauseReplay = false) => {
        flushPendingPaintSnapshot();
        gestureStartView = null;
        shiftPressedRef.current = false;
        setSpacePressed(false);
        resetTouchGestures();
        if (panDragRef.current) {
          panDragRef.current = null;
          setIsPanning(false);
        }
        if (eyedropperPointerRef.current !== null || loupeRef.current) {
          eyedropperPointerRef.current = null;
          loupeRef.current = null;
          setLoupe(null);
        }
        if (activeStrokeRef.current) {
          cancelActiveStroke();
        }
        if (pauseReplay && replayPlayingRef.current) {
          replayPlayingRef.current = false;
          clearReplayTimer(true);
          setReplayProgress((prev) => (prev.playing ? { ...prev, playing: false } : prev));
        }
      };

      const onWindowBlur = () => {
        onWindowDeactivate(false);
      };

      const onWindowPageHide = () => {
        onWindowDeactivate(true);
      };

      const onVisibilityChange = () => {
        if (document.hidden) {
          onWindowDeactivate(true);
        } else {
          // Force fresh stage bounds after wake in case the device rotated while asleep
          stageRectRef.current = null;
        }
      };

      const onNativeLifecycle = (e: Event) => {
        const detail = (e as CustomEvent<{ state?: string }>).detail;
        if (detail?.state === 'background') {
          onWindowDeactivate(true);
        } else if (detail?.state === 'active') {
          stageRectRef.current = null;
        }
      };

      const onNativeWheel = (e: WheelEvent) => {
        e.preventDefault();
        let dx = e.deltaX;
        let dy = e.deltaY;
        if (e.deltaMode === 1) {
          dx *= 16;
          dy *= 16;
        } else if (e.deltaMode === 2) {
          dx *= 120;
          dy *= 120;
        }

        // Shift or Option/Alt + 2-finger trackpad scroll rotates the page in Chrome/Firefox/Edge
        // (which do not expose native WebKit GestureEvent.rotation)
        if ((e.altKey || e.shiftKey) && !e.ctrlKey) {
          const primary = Math.abs(dx) > Math.abs(dy) ? dx : dy;
          if (primary === 0) return;
          const now = performance.now();
          if (now - wheelRotateLastTime > 260) {
            wheelRotateRaw = viewRef.current.rotation;
          }
          wheelRotateLastTime = now;
          const clamped = clamp(primary, -120, 120);
          wheelRotateRaw = normalizeAngle(wheelRotateRaw + clamped * 0.0045);
          const relativeZoom = viewRef.current.scale / Math.max(0.01, fitScaleRef.current);
          const { snapRad } = computeZoomAdaptiveRotationThresholds(relativeZoom);
          const snapped = snapCardinalAngle(wheelRotateRaw, snapRad);
          const rect = stageRectRef.current ?? stage.getBoundingClientRect();
          const cx = e.clientX - rect.left;
          const cy = e.clientY - rect.top;
          commitLiveView(rotateViewAroundPivot(viewRef.current, snapped, cx, cy));
          return;
        }

        if (dy === 0) return;
        const clampedDy = clamp(dy, -120, 120);
        const sensitivity = e.ctrlKey ? 0.0045 : 0.0012;
        const factor = Math.exp(-clampedDy * sensitivity);
        zoomByFactor(factor, e.clientX, e.clientY);
      };

      stage.addEventListener('gesturestart', onGestureStart, { passive: false });
      stage.addEventListener('gesturechange', onGestureChange, { passive: false });
      stage.addEventListener('gestureend', onGestureEnd, { passive: false });
      stage.addEventListener('touchstart', onTouchStartReconcile, { passive: true });
      stage.addEventListener('touchmove', onTouchMove, { passive: false });
      stage.addEventListener('wheel', onNativeWheel, { passive: false });
      window.addEventListener('touchend', onWindowTouchEndOrCancel, { passive: true });
      window.addEventListener('touchcancel', onWindowTouchEndOrCancel, { passive: true });
      window.addEventListener('blur', onWindowBlur);
      window.addEventListener('pagehide', onWindowPageHide);
      window.addEventListener(APP_LIFECYCLE_EVENT_NAME, onNativeLifecycle);
      document.addEventListener('visibilitychange', onVisibilityChange);

      return () => {
        stage.removeEventListener('gesturestart', onGestureStart);
        stage.removeEventListener('gesturechange', onGestureChange);
        stage.removeEventListener('gestureend', onGestureEnd);
        stage.removeEventListener('touchstart', onTouchStartReconcile);
        stage.removeEventListener('touchmove', onTouchMove);
        stage.removeEventListener('wheel', onNativeWheel);
        window.removeEventListener('touchend', onWindowTouchEndOrCancel);
        window.removeEventListener('touchcancel', onWindowTouchEndOrCancel);
        window.removeEventListener('blur', onWindowBlur);
        window.removeEventListener('pagehide', onWindowPageHide);
        window.removeEventListener(APP_LIFECYCLE_EVENT_NAME, onNativeLifecycle);
        document.removeEventListener('visibilitychange', onVisibilityChange);
      };
    }, [
      zoomByFactor,
      resetTouchGestures,
      cancelActiveStroke,
      clearReplayTimer,
      flushPendingPaintSnapshot,
      applyLiveView,
      commitLiveView,
    ]);

    useEffect(() => () => instrumentSound.endStroke(), []);

    // Whenever Apple Pencil touches ANYWHERE (canvas, dock, popovers, header), immediately cancel
    // any resting-wrist pan/pinch/tap on the canvas so the wrist never interferes with controls or strokes.
    // Only the currently resting touch pointers are suppressed so new non-dominant-hand fingers can still
    // pinch-to-zoom or pan once the Pencil lifts.
    useEffect(() => {
      return penInteraction.subscribePenDown(() => {
        clearHoldEyedropperTimer();
        if (holdEyedropperRef.current) {
          exitHoldEyedropper(true);
        }
        if (panDragRef.current?.isTouch) {
          panDragRef.current = null;
          setIsPanning(false);
        }
        pinchStartRef.current = null;
        pendingFillTapRef.current = null;
        dragFillRef.current = null;
        if (touchPointersRef.current.size > 0) {
          for (const id of touchPointersRef.current.keys()) {
            suppressedTouchIdsRef.current.add(id);
          }
          touchPointersRef.current.clear();
          maxTouchCountRef.current = 0;
          wasMultiTouchRef.current = false;
        }
      });
    }, [clearHoldEyedropperTimer, exitHoldEyedropper]);

    // When a control popover opens in Apple Pencil Only mode, suppress any already-resting wrist
    // on the drawing area so adjusting color or brush width never drifts or zooms the canvas.
    useEffect(() => {
      if (!pencilOnly || !controlsOpen) return;
      if (panDragRef.current?.isTouch) {
        panDragRef.current = null;
        setIsPanning(false);
      }
      pinchStartRef.current = null;
      pendingFillTapRef.current = null;
      dragFillRef.current = null;
      if (touchPointersRef.current.size > 0) {
        for (const id of touchPointersRef.current.keys()) {
          suppressedTouchIdsRef.current.add(id);
        }
        touchPointersRef.current.clear();
        maxTouchCountRef.current = 0;
        wasMultiTouchRef.current = false;
      }
    }, [pencilOnly, controlsOpen]);

    const showBrushCursor = Boolean(
      lineArt &&
        !isSheetLoading &&
        !eyedropperActive &&
        !holdEyedropperActive &&
        !spacePressed &&
        !isPanning &&
        !replayProgress.active,
    );

    const hideBrushCursor = useCallback(() => {
      brushCursorVisibleRef.current = false;
      const el = brushCursorRef.current;
      if (el) {
        el.style.opacity = '0';
      }
    }, []);

    const updateBrushCursor = useCallback(
      (e: React.PointerEvent<HTMLDivElement>) => {
        const el = brushCursorRef.current;
        const stage = stageRef.current;
        if (!el || !stage) return;

        const native = e.nativeEvent;
      // Self-heal stale Shift state if a Shift keyup was missed during a shortcut or focus change
      if (!native.shiftKey && shiftPressedRef.current) {
        shiftPressedRef.current = false;
      }
        if (
          !showBrushCursor ||
          native.pointerType === 'touch' ||
          (native.pointerType === 'pen' && (Boolean(activeStrokeRef.current) || native.buttons > 0))
        ) {
          hideBrushCursor();
          return;
        }

        if (
          !activeStrokeRef.current &&
          e.target instanceof Element &&
          e.target.closest('.zoom-pill, .replay-timeline-wrap, .pencil-badge')
        ) {
          hideBrushCursor();
          return;
        }

        const rect = stageRectRef.current ?? refreshStageRect();
        if (!rect) return;
        const x = native.clientX - rect.left;
        const y = native.clientY - rect.top;
        brushCursorPosRef.current = { x, y };
        el.dataset.pointer = native.pointerType;
        el.style.transform = `translate3d(${x}px, ${y}px, 0)`;
        if (freehandTool === StrokeTool.PEN) {
          const hasBarrelTwist =
            native.pointerType === 'pen' && Number.isFinite(native.twist) && native.twist > 0;
          const viewRotDeg = (viewRef.current.rotation * 180) / Math.PI;
          const nibTwistDelta = hasBarrelTwist ? native.twist - viewRotDeg : 0;
          const nextTwist = `${nibTwistDelta.toFixed(1)}deg`;
          if (nextTwist !== brushCursorNibTwistRef.current) {
            brushCursorNibTwistRef.current = nextTwist;
            el.style.setProperty('--nib-twist', nextTwist);
          }
        }
        if (!brushCursorVisibleRef.current) {
          brushCursorVisibleRef.current = true;
          el.style.opacity = '1';
        }
      },
      [showBrushCursor, hideBrushCursor, refreshStageRect, freehandTool],
    );

    const armHoldEyedropper = (
      pointerId: number,
      pointerType: string,
      clientX: number,
      clientY: number,
    ) => {
      clearHoldEyedropperTimer();
      holdEyedropperPendingRef.current = {
        pointerId,
        pointerType,
        startX: clientX,
        startY: clientY,
        currentX: clientX,
        currentY: clientY,
        travelPx: 0,
      };
      holdEyedropperTimerRef.current = window.setTimeout(() => {
        holdEyedropperTimerRef.current = null;
        const pending = holdEyedropperPendingRef.current;
        holdEyedropperPendingRef.current = null;
        if (
          !pending ||
          pending.pointerId !== pointerId ||
          renderActiveRef.current ||
          !engineRef.current
        ) {
          return;
        }
        if (
          pointerType === 'touch' &&
          (wasMultiTouchRef.current ||
            touchPointersRef.current.size !== 1 ||
            penInteraction.isPenActive())
        ) {
          return;
        }
        const touchPt = pointerType === 'touch' ? touchPointersRef.current.get(pointerId) : undefined;
        const cx = touchPt?.x ?? pending.currentX;
        const cy = touchPt?.y ?? pending.currentY;
        const sampleCoords = clientToCanvas(cx, cy);
        if (!sampleCoords || !sampleCoords.inside) return;

        // Cancel any stationary pan, fill tap, or uncommitted 1-dot stroke before entering eyedropper
        if (panDragRef.current?.pointerId === pointerId) {
          panDragRef.current = null;
          setIsPanning(false);
        }
        if (pendingFillTapRef.current?.pointerId === pointerId) {
          pendingFillTapRef.current = null;
          dragFillRef.current = null;
        }
        if (activeStrokeRef.current?.pointerId === pointerId) {
          cancelActiveStroke();
        }

        hideBrushCursor();
        const sampled = engineRef.current.sampleColorAt(sampleCoords.px, sampleCoords.py);
        eyedropperPointerRef.current = pointerId;
        holdEyedropperRef.current = true;
        setHoldEyedropperActive(true);
        const nextLoupe = { x: cx, y: cy, hex: sampled };
        loupeRef.current = nextLoupe;
        setLoupe(nextLoupe);
      }, HOLD_EYEDROPPER_MS);
    };

    const applyDragFillAt = (session: DragFillSession, px: number, py: number) => {
      const engine = engineRef.current;
      if (!engine || !lineArt || renderActiveRef.current) return;
      if (!shouldAttemptDragFillAt(session, px, py)) return;
      const ix = Math.floor(px);
      const iy = Math.floor(py);
      const mask = session.dynamicBoundary ? undefined : lineArt.boundaryMask;
      if (mask && mask[iy * session.width + ix] !== 0) return;
      const op = createFillOp({
        x: clamp(px / session.width, 0, 1),
        y: clamp(py / session.height, 0, 1),
        color,
        opacity,
        dynamicBoundary: session.dynamicBoundary,
      });
      engine.lastAppliedFillRegion = null;
      const applied = engine.applyOperation(op, true);
      const region = engine.lastAppliedFillRegion;
      engine.lastAppliedFillRegion = null;
      if (applied && region) {
        markFillRegionVisited(session, region);
        session.filledCount += 1;
        instrumentSound.playFillSound(opacity);
        onCommitOperation(op);
      } else {
        // Remember misses (outlines, painted strokes) so the drag never retries the same pixel
        session.visited[iy * session.width + ix] = 1;
      }
    };

    const continueDragFill = (session: DragFillSession, clientX: number, clientY: number) => {
      const coords = clientToCanvas(clientX, clientY);
      if (!coords) return;
      const points = sampleDragFillSegment(session.lastPx, session.lastPy, coords.px, coords.py, 2);
      session.lastPx = coords.px;
      session.lastPy = coords.py;
      for (const pt of points) {
        if (dragFillRef.current !== session) return;
        applyDragFillAt(session, pt.x, pt.y);
      }
    };

    const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
      if (!lineArt || !engineRef.current) return;

      refreshStageRect();
      const native = e.nativeEvent;
      // Self-heal stale Shift state if a Shift keyup was missed during a shortcut or focus change
      if (!native.shiftKey && shiftPressedRef.current) {
        shiftPressedRef.current = false;
      }
      if (replayProgress.active) {
        hideBrushCursor();
      } else if (native.pointerType === 'touch' || native.pointerType === 'pen') {
        hideBrushCursor();
      } else {
        updateBrushCursor(e);
      }

      if (native.pointerType === 'pen' && !penSeenRef.current) {
        penSeenRef.current = true;
        onPenDetected();
      }

      if (native.pointerType === 'touch') {
        const now = performance.now();
        // Explicit second-finger QuickShape snap & constraint (Procreate-style, zero accidental hold snaps):
        // - 1st tap of a non-palm finger while drawing snaps the stroke into Line/Arc/Circle/Oval/Square/Rectangle/Triangle.
        // - 2nd tap or hold constrains Oval->Circle, Rectangle->Square, Triangle->Equilateral, Line->15deg, Arc->Circular Arc.
        const activeQuick = activeStrokeRef.current;
        if (
          activeQuick &&
          activeQuick.pointerId !== native.pointerId &&
          !isPalmLikeTouch('touch', native.width, native.height, RELAXED_PALM_CONTACT_PX)
        ) {
          const domKey = `dom:${native.pointerId}`;
          if (handleQuickShapeSecondaryDown(domKey, native.clientX, native.clientY)) {
            if (quickShapeConstraintTouchesRef.current.has(domKey)) {
              try {
                e.currentTarget.setPointerCapture(native.pointerId);
              } catch {
                // Ignore synthetic capture errors
              }
            } else {
              suppressedTouchIdsRef.current.add(native.pointerId);
            }
            return;
          }
        }

        // A primary touch pointerdown means zero other fingers are physically down on iOS/WebKit,
        // so any lingering entries in touchPointersRef are dead ghost pointers from a dropped pointerup.
        if (
          native.isPrimary &&
          (touchPointersRef.current.size > 0 || suppressedTouchIdsRef.current.size > 0)
        ) {
          resetTouchGestures();
        }
        const penActive =
          activeStrokeRef.current?.pointerType === 'pen' || penInteraction.isPenActive();
        const touchCheck = {
          pencilOnly,
          controlsOpen,
          eyedropperActive,
          penActive,
          lastPenUpAt: penInteraction.getLastPenUpAt(),
          now,
          width: native.width,
          height: native.height,
          activeTouchCount: touchPointersRef.current.size,
        };
        if (shouldDropCanvasTouch(touchCheck)) {
          suppressedTouchIdsRef.current.add(native.pointerId);
          return;
        }
        const suppressSingleTouch = shouldSuppressCanvasTouch(touchCheck);

        if (touchPointersRef.current.size === 0) {
          maxTouchCountRef.current = 0;
          wasMultiTouchRef.current = false;
          gestureStartTimeRef.current = now;
        }

        lastTouchTimeRef.current = now;
        touchPointersRef.current.set(native.pointerId, {
          x: native.clientX,
          y: native.clientY,
          startX: native.clientX,
          startY: native.clientY,
          startTime: now,
        });
        maxTouchCountRef.current = Math.max(
          maxTouchCountRef.current,
          touchPointersRef.current.size,
        );

        try {
          e.currentTarget.setPointerCapture(native.pointerId);
        } catch {
          // Ignore capture errors on synthetic pointers
        }

        if (touchPointersRef.current.size >= 2) {
          clearHoldEyedropperTimer();
          if (holdEyedropperRef.current) {
            exitHoldEyedropper(true);
          }
          wasMultiTouchRef.current = true;
          pendingFillTapRef.current = null;
          dragFillRef.current = null;
          panDragRef.current = null;

          // Cancel any accidental single-finger stroke that just started before the 2nd pinch finger landed
          if (
            activeStrokeRef.current &&
            activeStrokeRef.current.pointerType === 'touch' &&
            now - activeStrokeRef.current.startedAt < 350
          ) {
            cancelActiveStroke();
          }

          if (touchPointersRef.current.size === 2 && stageRef.current) {
            const entries = Array.from(touchPointersRef.current.entries());
            const [id0, p0] = entries[0];
            const [id1, p1] = entries[1];
            const dist = Math.hypot(p1.x - p0.x, p1.y - p0.y);
            const angle = Math.atan2(p1.y - p0.y, p1.x - p0.x);
            const stageRect = stageRectRef.current ?? refreshStageRect() ?? stageRef.current.getBoundingClientRect();
            const midX = (p0.x + p1.x) * 0.5 - stageRect.left;
            const midY = (p0.y + p1.y) * 0.5 - stageRect.top;
            pinchStartRef.current = {
              pointerIds: [id0, id1],
              dist: Math.max(8, dist),
              midX,
              midY,
              startView: { ...viewRef.current },
              rotationState: createPinchRotationState(viewRef.current.rotation, angle, dist),
            };
          } else {
            // Clear pinch anchor on 3+ fingers so dropping back to a different 2-finger pair re-anchors cleanly
            pinchStartRef.current = null;
            if (touchPointersRef.current.size === 3) {
              const pts = Array.from(touchPointersRef.current.values());
              threeFingerSwipeRef.current = {
                startX: (pts[0].x + pts[1].x + pts[2].x) / 3,
                startY: (pts[0].y + pts[1].y + pts[2].y) / 3,
                startedAt: now,
                triggered: false,
              };
            } else {
              threeFingerSwipeRef.current = null;
            }
          }
          return;
        }

        // If a multi-touch pinch was just happening and one finger is still down, don't start drawing
        if (wasMultiTouchRef.current) {
          return;
        }

        // Single-finger gesture suppressed (e.g. popover open or brief post-pen lockout in Pencil Only),
        // while keeping this finger tracked so a 2nd finger can still start a 2-finger pinch immediately.
        if (suppressSingleTouch) {
          return;
        }

        // Start 1-finger press-and-hold eyedropper timer (cancels if moved > 9px, 2nd finger lands, or pen touches down).
        if (
          !replayProgress.active &&
          canStartHoldEyedropper({
            pointerType: native.pointerType,
            button: native.button,
            insideTarget: Boolean(clientToCanvas(native.clientX, native.clientY)?.inside),
            eyedropperActive,
            renderActive: renderActiveRef.current,
          })
        ) {
          armHoldEyedropper(native.pointerId, native.pointerType, native.clientX, native.clientY);
        }

        if (pencilOnly || replayProgress.active) {
          panDragRef.current = {
            pointerId: native.pointerId,
            startX: native.clientX,
            startY: native.clientY,
            viewX: viewRef.current.x,
            viewY: viewRef.current.y,
            activated: false,
            isTouch: true,
          };
          return;
        }
      }

      if (
        native.button === 1 ||
        native.button === 2 ||
        spacePressed ||
        (replayProgress.active && (native.pointerType !== 'mouse' || native.button === 0))
      ) {
        if (native.button === 1 || replayProgress.active) {
          e.preventDefault();
        }
        clearHoldEyedropperTimer();
        const isMiddleClickCandidate = native.button === 1 && !spacePressed && !replayProgress.active;
        panDragRef.current = {
          pointerId: native.pointerId,
          startX: native.clientX,
          startY: native.clientY,
          viewX: viewRef.current.x,
          viewY: viewRef.current.y,
          activated: !isMiddleClickCandidate,
          isTouch: false,
          isMiddleClick: isMiddleClickCandidate,
          startedAt: performance.now(),
        };
        if (!isMiddleClickCandidate) {
          setIsPanning(true);
        }
        try {
          e.currentTarget.setPointerCapture(native.pointerId);
        } catch {
          // Ignore capture errors on synthetic pointers
        }
        return;
      }

      if (replayProgress.active) return;

      if (native.pointerType === 'mouse' && native.button !== 0) return;
      if (native.pointerType === 'mouse') {
        e.preventDefault();
      }

      const coords = clientToCanvas(native.clientX, native.clientY);
      if (!coords) return;

      if (eyedropperActive) {
        if (!coords.inside) return;
        if (renderActiveRef.current) return;
        eyedropperPointerRef.current = native.pointerId;
        try {
          e.currentTarget.setPointerCapture(native.pointerId);
        } catch {
          // Ignore synthetic pointer capture errors
        }
        const sampled = engineRef.current.sampleColorAt(coords.px, coords.py);
        const nextLoupe = { x: native.clientX, y: native.clientY, hex: sampled };
        loupeRef.current = nextLoupe;
        setLoupe(nextLoupe);
        return;
      }

      if (!coords.inside) return;
      if (renderActiveRef.current) return;

      onCanvasSurfaceTouch?.();

      // Press-and-hold on a single spot switches to the eyedropper loupe for mouse and Apple Pencil too.
      if (
        native.pointerType !== 'touch' &&
        canStartHoldEyedropper({
          pointerType: native.pointerType,
          button: native.button,
          insideTarget: coords.inside,
          eyedropperActive,
          renderActive: renderActiveRef.current,
          spacePressed,
          shiftPressed: !isFillTool && (native.shiftKey || shiftPressedRef.current),
        })
      ) {
        armHoldEyedropper(native.pointerId, native.pointerType, native.clientX, native.clientY);
      }

      // FILL TOOL:
      // Both Color and Trace modes dynamically respect hand-drawn strokes and painted boundaries;
      // Color mode on a coloring sheet additionally treats the printed black outlines as boundaries.
      // Defer fill until pointerup so press-and-hold on a single spot (and 2-finger pinch on touch)
      // can switch to the eyedropper or zoom without accidentally filling first.
      if (isFillTool) {
        const useDynamicFill = traceMode || isBlankPage;
        if (native.pointerType !== 'touch') {
          try {
            e.currentTarget.setPointerCapture(native.pointerId);
          } catch {
            // Ignore capture errors on synthetic pointers
          }
        }
        pendingFillTapRef.current = {
          pointerId: native.pointerId,
          startX: native.clientX,
          startY: native.clientY,
          nx: clamp(coords.nx, 0, 1),
          ny: clamp(coords.ny, 0, 1),
          dynamicBoundary: useDynamicFill,
        };
        return;
      }

      // FREEHAND / TRACE MODE: direct GPU-layered Apple Pencil & touch stroke
      if (activeStrokeRef.current) {
        cancelActiveStroke();
      }
      try {
        e.currentTarget.setPointerCapture(native.pointerId);
      } catch {
        // Ignore capture errors on synthetic pointers
      }
      const { pressure, tilt, twist, azimuth } = extractPressureAndTilt(native);
      const seed = (Math.floor(Math.random() * 0xffffffff) >>> 0) || 1;
      const rng = createSeededRng(seed);
      const firstTime = native.timeStamp > 0 ? native.timeStamp : performance.now();
      const rulerSnap = rulerStateRef.current
        ? findRulerEdgeSnap(native.clientX, native.clientY, rulerStateRef.current)
        : null;
      const snappedStartCoords = rulerSnap
        ? clientToCanvas(rulerSnap.projectedX, rulerSnap.projectedY) ?? coords
        : coords;
      const firstPt: StrokePointLike = {
        x: clamp(snappedStartCoords.nx, 0, 1),
        y: clamp(snappedStartCoords.ny, 0, 1),
        pressure,
        tilt,
        dtMs: 0,
        twist,
        azimuth,
      };

      const scratchEl = scratchCanvasRef.current;
      const isEraser = freehandTool === StrokeTool.ERASER;
      const toolSpec = getBrushRuntimeSpec(freehandTool);
      const isDirectBlend = toolSpec.pipeline === 'direct-blend';
      const hasCustomRenderer = Boolean(toolSpec.renderSegment);
      const compositeOp = getStrokeCompositeOperation(freehandTool, opacity, color);
      const usesLiveComposite =
        isDirectBlend || compositeOp === 'destination-out' || compositeOp === 'multiply';
      let clipRegion: FloodFillResult | null = null;
      let clipMaskCanvas: RenderCanvas2D | null = null;
      if (stayInLines && !isPaintOverLines && !isTraceMode && !isBlankPage && lineArt.boundaryMask) {
        clipRegion = computeRegionClipMask(
          lineArt.boundaryMask,
          lineArt.width,
          lineArt.height,
          coords.px,
          coords.py,
        );
        if (clipRegion) {
          clipMaskCanvas = createRegionMaskCanvas(clipRegion);
          if (!clipMaskCanvas) {
            clipRegion = null;
          }
        }
      }

      const strokePaintOverLines = isPaintOverLines && !isEraser;
      const customDrawColor = toolSpec.usesColor ? normalizeHex(color) : '#000000';
      const customRgb = hexToRgb(customDrawColor);
      const brushState: BrushStrokeState | null =
        hasCustomRenderer && toolSpec.createStrokeState
          ? toolSpec.createStrokeState(
              seed,
              customDrawColor,
              customRgb,
              opacity,
              brushSize,
              lineArt.width,
              lineArt.height,
            )
          : null;

      if (isDirectBlend && brushState && toolSpec.renderSegment) {
        if (scratchEl) scratchEl.style.opacity = '0';
        engineRef.current.beginLiveCompositeStroke(strokePaintOverLines ? 'over' : 'under');
        const baseDiameterPx = Math.max(2, brushSize * lineArt.width);
        if (clipRegion && clipMaskCanvas) {
          engineRef.current.prepareLiveDirectBlendRegion(clipRegion);
          const initRc: BrushRenderContext = {
            ctx: engineRef.current.scratchCtx,
            sourceCanvas: engineRef.current.scratchCanvas,
            width: lineArt.width,
            height: lineArt.height,
            color: customDrawColor,
            rgb: customRgb,
            opacity,
            size: brushSize,
            baseDiameterPx,
            clipRegion,
            clipMaskCanvas,
          };
          toolSpec.renderSegment(brushState, firstPt, firstPt, initRc);
          toolSpec.flushLiveFrame?.(brushState, initRc);
          maskCanvasToRegion(
            engineRef.current.scratchCtx,
            clipMaskCanvas,
            clipRegion,
            lineArt.width,
            lineArt.height,
          );
          engineRef.current.applyLiveDirectBlendRegion(clipRegion, clipMaskCanvas);
        } else {
          const targetCanvas = strokePaintOverLines
            ? engineRef.current.overPaintCanvas
            : engineRef.current.paintCanvas;
          const targetCtx = strokePaintOverLines
            ? engineRef.current.overPaintCtx
            : engineRef.current.paintCtx;
          const initRc: BrushRenderContext = {
            ctx: targetCtx,
            sourceCanvas: targetCanvas,
            width: lineArt.width,
            height: lineArt.height,
            color: customDrawColor,
            rgb: customRgb,
            opacity,
            size: brushSize,
            baseDiameterPx,
            clipRegion: null,
            clipMaskCanvas: null,
          };
          toolSpec.renderSegment(brushState, firstPt, firstPt, initRc);
          toolSpec.flushLiveFrame?.(brushState, initRc);
          if (strokePaintOverLines) {
            engineRef.current.hasOverPaint = true;
          }
        }
      } else if (hasCustomRenderer && brushState && toolSpec.renderSegment) {
        const baseDiameterPx = Math.max(2, brushSize * lineArt.width);
        if (usesLiveComposite) {
          if (scratchEl) scratchEl.style.opacity = '0';
          engineRef.current.beginLiveCompositeStroke(strokePaintOverLines ? 'over' : 'under');
        } else {
          if (scratchEl) {
            scratchEl.style.opacity = String(Math.max(0.05, Math.min(1, opacity)));
          }
          engineRef.current.scratchCtx.clearRect(0, 0, lineArt.width, lineArt.height);
        }
        const initRc: BrushRenderContext = {
          ctx: engineRef.current.scratchCtx,
          sourceCanvas: null,
          width: lineArt.width,
          height: lineArt.height,
          color: customDrawColor,
          rgb: customRgb,
          opacity,
          size: brushSize,
          baseDiameterPx,
          clipRegion,
          clipMaskCanvas,
        };
        toolSpec.renderSegment(brushState, firstPt, firstPt, initRc);
        toolSpec.flushLiveFrame?.(brushState, initRc);
        if (clipRegion && clipMaskCanvas) {
          maskCanvasToRegion(
            engineRef.current.scratchCtx,
            clipMaskCanvas,
            clipRegion,
            lineArt.width,
            lineArt.height,
          );
        }
        if (usesLiveComposite) {
          engineRef.current.applyLiveCompositeStroke(compositeOp, opacity);
        }
      } else if (usesLiveComposite) {
        // Composite Eraser (destination-out) and translucent Marker (multiply) directly on target paint layer(s)
        // via a GPU snapshot so CSS mix-blend-mode/isolation never destabilizes WebKit canvas layers.
        if (scratchEl) scratchEl.style.opacity = '0';
        engineRef.current.beginLiveCompositeStroke(
          isEraser ? 'both' : strokePaintOverLines ? 'over' : 'under',
        );
        if (isEraser && opacity >= 0.99 && !clipRegion && !engineRef.current.hasOverPaint) {
          engineRef.current.paintCtx.save();
          engineRef.current.paintCtx.globalCompositeOperation = 'destination-out';
          engineRef.current.paintCtx.globalAlpha = 1;
          renderLiveSegmentToScratch(
            engineRef.current.paintCtx,
            firstPt,
            firstPt,
            freehandTool,
            color,
            brushSize,
            lineArt.width,
            lineArt.height,
            rng,
          );
          engineRef.current.paintCtx.restore();
        } else {
          renderLiveSegmentToScratch(
            engineRef.current.scratchCtx,
            firstPt,
            firstPt,
            freehandTool,
            color,
            brushSize,
            lineArt.width,
            lineArt.height,
            rng,
          );
          if (clipRegion && clipMaskCanvas) {
            maskCanvasToRegion(
              engineRef.current.scratchCtx,
              clipMaskCanvas,
              clipRegion,
              lineArt.width,
              lineArt.height,
            );
          }
          engineRef.current.applyLiveCompositeStroke(compositeOp, opacity);
        }
      } else {
        if (scratchEl) {
          // Non-compounding uniform stroke opacity handled directly by the iPad GPU compositor
          scratchEl.style.opacity = String(Math.max(0.05, Math.min(1, opacity)));
        }
        engineRef.current.scratchCtx.clearRect(0, 0, lineArt.width, lineArt.height);
        renderLiveSegmentToScratch(
          engineRef.current.scratchCtx,
          firstPt,
          firstPt,
          freehandTool,
          color,
          brushSize,
          lineArt.width,
          lineArt.height,
          rng,
        );
        if (clipRegion && clipMaskCanvas) {
          maskCanvasToRegion(
            engineRef.current.scratchCtx,
            clipMaskCanvas,
            clipRegion,
            lineArt.width,
            lineArt.height,
          );
        }
      }

      activeStrokeRef.current = {
        pointerId: native.pointerId,
        pointerType: native.pointerType,
        tool: freehandTool,
        color,
        opacity,
        size: brushSize,
        seed,
        rng,
        startedAt: performance.now(),
        lastPointTime: firstTime,
        lastBatchTime: firstTime,
        inkSpeed: INK_DEFAULT_SPEED,
        points: [firstPt],
        lastDrawnIndex: 0,
        straightAnchorIndex: native.shiftKey || shiftPressedRef.current ? 0 : null,
        quickShape: null,
        quickShapeTarget: null,
        quickShapeConstraintLocked: false,
        quickShapeShiftHeldForConstraint: false,
        quickShapeShiftDownAt: 0,
        quickShapeShiftInitialSnap: false,
        quickShapeSnapped: false,
        quickShapeLastConstrained: false,
        quickShapeSoundAccumPx: 0,
        pathLengthPx: 0,
        needsFullRedraw: false,
        clipRegion,
        clipMaskCanvas,
        paintOverLines: strokePaintOverLines,
        lastRawPoint: firstPt,
        compositeOp,
        usesLiveComposite,
        isDirectBlend,
        brushState,
        soundStarted: native.pointerType !== 'touch',
        rulerEdgeSign: rulerSnap ? rulerSnap.edgeSign : null,
      };
      // Defer touch stroke audio until finger drag commits so 2-finger pinches and hold-eyedropper stay silent
      if (native.pointerType !== 'touch') {
        instrumentSound.beginStroke(freehandTool, brushSize, pressure);
      }
    };

    const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
      const native = e.nativeEvent;
      // Self-heal stale Shift state if a Shift keyup was missed during a shortcut or focus change
      if (!native.shiftKey && shiftPressedRef.current) {
        shiftPressedRef.current = false;
      }
      if (native.pointerType !== 'touch') {
        updateBrushCursor(e);
      }

      if (quickShapeConstraintTouchesRef.current.has(`dom:${native.pointerId}`)) {
        return;
      }

      if (native.pointerType === 'touch' && touchPointersRef.current.has(native.pointerId)) {
        const existing = touchPointersRef.current.get(native.pointerId)!;
        existing.x = native.clientX;
        existing.y = native.clientY;

        if (
          activeStrokeRef.current?.pointerType === 'pen' ||
          penInteraction.isPenActive()
        ) {
          if (panDragRef.current?.isTouch) {
            panDragRef.current = null;
            setIsPanning(false);
          }
          pinchStartRef.current = null;
          return;
        }

        if (threeFingerSwipeRef.current?.triggered) {
          return;
        }

        if (
          touchPointersRef.current.size === 3 &&
          threeFingerSwipeRef.current &&
          onSummonDock &&
          !eyedropperActive &&
          !controlsOpen
        ) {
          const pts = Array.from(touchPointersRef.current.values());
          const currX = (pts[0].x + pts[1].x + pts[2].x) / 3;
          const currY = (pts[0].y + pts[1].y + pts[2].y) / 3;
          if (
            isThreeFingerSwipeDown({
              startX: threeFingerSwipeRef.current.startX,
              startY: threeFingerSwipeRef.current.startY,
              currX,
              currY,
              elapsedMs: performance.now() - threeFingerSwipeRef.current.startedAt,
            })
          ) {
            threeFingerSwipeRef.current.triggered = true;
            pinchStartRef.current = null;
            onSummonDock({ x: currX, y: currY });
            return;
          }
        }

        if (touchPointersRef.current.size === 2 && stageRef.current) {
          const entries = Array.from(touchPointersRef.current.entries());
          const [id0, p0] = entries[0];
          const [id1, p1] = entries[1];
          const rawDist = Math.hypot(p1.x - p0.x, p1.y - p0.y);
          const dist = Math.max(8, rawDist);
          const currAngle = Math.atan2(p1.y - p0.y, p1.x - p0.x);
          const stageRect = stageRectRef.current ?? refreshStageRect() ?? stageRef.current.getBoundingClientRect();
          const midX = (p0.x + p1.x) * 0.5 - stageRect.left;
          const midY = (p0.y + p1.y) * 0.5 - stageRect.top;

          const start = pinchStartRef.current;
          // If the active 2-finger pair changed (e.g. after a 3rd finger/palm lifted), re-anchor
          // cleanly instead of comparing against a swapped or stale pointer vector.
          if (
            !start ||
            start.pointerIds[0] !== id0 ||
            start.pointerIds[1] !== id1
          ) {
            pinchStartRef.current = {
              pointerIds: [id0, id1],
              dist,
              midX,
              midY,
              startView: { ...viewRef.current },
              rotationState: createPinchRotationState(viewRef.current.rotation, currAngle, rawDist),
            };
            return;
          }

          const minScale = Math.min(0.22, fitScaleRef.current * 0.65);
          const projectedScale = clamp(
            start.startView.scale * (dist / Math.max(8, start.dist)),
            minScale,
            MAX_SCALE,
          );
          const relativeZoom = projectedScale / Math.max(0.01, fitScaleRef.current);
          const nextRotation = advancePinchRotation(
            start.rotationState,
            currAngle,
            rawDist,
            relativeZoom,
          );
          applyLiveView(
            computePinchRotateView({
              startView: start.startView,
              startDist: start.dist,
              startMidX: start.midX,
              startMidY: start.midY,
              currDist: dist,
              currMidX: midX,
              currMidY: midY,
              nextRotation,
              minScale,
              maxScale: MAX_SCALE,
            }),
            { syncHud: true },
          );
          return;
        }
      }

      // Track current position & cancel pending press-and-hold eyedropper if pointer moves or scribbles
      if (
        holdEyedropperPendingRef.current &&
        holdEyedropperPendingRef.current.pointerId === native.pointerId
      ) {
        const pending = holdEyedropperPendingRef.current;
        pending.travelPx += Math.hypot(
          native.clientX - pending.currentX,
          native.clientY - pending.currentY,
        );
        pending.currentX = native.clientX;
        pending.currentY = native.clientY;
        if (
          pending.travelPx > HOLD_EYEDROPPER_MAX_TRAVEL_PX ||
          !isWithinHoldEyedropperTolerance(
            pending.startX,
            pending.startY,
            native.clientX,
            native.clientY,
          )
        ) {
          clearHoldEyedropperTimer();
        }
      }

      // Fill tool click/drag: once the pointer travels past the tap threshold, fill the starting
      // region and every other enclosed region the pointer passes over during the same gesture.
      const activeDragFill = dragFillRef.current;
      if (activeDragFill && activeDragFill.pointerId === native.pointerId) {
        if (native.pointerType === 'touch' && wasMultiTouchRef.current) {
          dragFillRef.current = null;
        } else {
          continueDragFill(activeDragFill, native.clientX, native.clientY);
          return;
        }
      }

      // Promote a pending fill tap into drag-to-fill once the pointer moves noticeably
      if (pendingFillTapRef.current && pendingFillTapRef.current.pointerId === native.pointerId) {
        const d = Math.hypot(
          native.clientX - pendingFillTapRef.current.startX,
          native.clientY - pendingFillTapRef.current.startY,
        );
        if (d > 14) {
          const pending = pendingFillTapRef.current;
          pendingFillTapRef.current = null;
          const engine = engineRef.current;
          if (
            engine &&
            lineArt &&
            !renderActiveRef.current &&
            (native.pointerType !== 'touch' || !wasMultiTouchRef.current)
          ) {
            clearHoldEyedropperTimer();
            const startPx = pending.nx * lineArt.width;
            const startPy = pending.ny * lineArt.height;
            const session = createDragFillSession({
              pointerId: native.pointerId,
              width: lineArt.width,
              height: lineArt.height,
              startPx,
              startPy,
              dynamicBoundary: pending.dynamicBoundary,
            });
            dragFillRef.current = session;
            applyDragFillAt(session, startPx, startPy);
            continueDragFill(session, native.clientX, native.clientY);
            return;
          }
        }
      }

      const activePan = panDragRef.current;
      if (activePan && activePan.pointerId === native.pointerId) {
        if (activePan.isTouch) {
          if (
            (pencilOnly && controlsOpen) ||
            activeStrokeRef.current?.pointerType === 'pen' ||
            penInteraction.isPenActive()
          ) {
            panDragRef.current = null;
            return;
          }
          if (!activePan.activated) {
            if (isPalmLikeTouch('touch', native.width, native.height, RELAXED_PALM_CONTACT_PX)) {
              panDragRef.current = null;
              return;
            }
            const dist = Math.hypot(
              native.clientX - activePan.startX,
              native.clientY - activePan.startY,
            );
            if (dist < TOUCH_PAN_DEADZONE_PX) {
              return;
            }
            activePan.activated = true;
            clearHoldEyedropperTimer();
            // Re-anchor smoothly right behind the fingertip so motion begins immediately with zero jump
            activePan.startX = native.clientX - (native.clientX - activePan.startX) * 0.25;
            activePan.startY = native.clientY - (native.clientY - activePan.startY) * 0.25;
            activePan.viewX = viewRef.current.x;
            activePan.viewY = viewRef.current.y;
          }
        } else if (activePan.isMiddleClick && !activePan.activated) {
          const dist = Math.hypot(
            native.clientX - activePan.startX,
            native.clientY - activePan.startY,
          );
          if (dist < 6) {
            return;
          }
          activePan.activated = true;
          setIsPanning(true);
        }
        const nextX = activePan.viewX + (native.clientX - activePan.startX);
        const nextY = activePan.viewY + (native.clientY - activePan.startY);
        applyLiveView({
          ...viewRef.current,
          x: nextX,
          y: nextY,
        });
        return;
      }

      if ((eyedropperActive || holdEyedropperRef.current) && engineRef.current) {
        const isDraggingEyedropper = eyedropperPointerRef.current === native.pointerId;
        const isHoveringEyedropper =
          eyedropperActive &&
          eyedropperPointerRef.current === null &&
          (native.pointerType === 'mouse' || native.pointerType === 'pen');
        if (isDraggingEyedropper || isHoveringEyedropper) {
          const coords = clientToCanvas(native.clientX, native.clientY);
          if (coords && coords.inside) {
            const sampled = engineRef.current.sampleColorAt(coords.px, coords.py);
            const nextLoupe = { x: native.clientX, y: native.clientY, hex: sampled };
            loupeRef.current = nextLoupe;
            setLoupe(nextLoupe);
          } else if (isHoveringEyedropper && loupeRef.current) {
            loupeRef.current = null;
            setLoupe(null);
          }
          return;
        }
      }

      // Active Freehand / Trace stroke: queue coalesced 120Hz Apple Pencil events & flush once per rAF
      const active = activeStrokeRef.current;
      if (!active || !lineArt || active.pointerId !== native.pointerId) return;

      const events: PointerEvent[] =
        typeof native.getCoalescedEvents === 'function'
          ? native.getCoalescedEvents()
          : [native];
      const list = events.length > 0 ? events : [native];
      const batchNow = native.timeStamp > 0 ? native.timeStamp : performance.now();
      const prevBatchTime = active.lastBatchTime;
      const batchSpanMs = clamp(batchNow - prevBatchTime, 1, 250);
      active.lastBatchTime = batchNow;
      const hasDistinctTimestamps =
        list.length > 1 && list[list.length - 1].timeStamp > list[0].timeStamp;

      if (!native.shiftKey && shiftPressedRef.current) {
        shiftPressedRef.current = false;
      }
      const shiftHeld = native.shiftKey;
      if (active.quickShape) {
        const ev = list[list.length - 1];
        const coords = clientToCanvas(ev.clientX, ev.clientY);
        if (!coords) return;

        const rawNx = clamp(coords.nx, -2, 3);
        const rawNy = clamp(coords.ny, -2, 3);
        const constrained =
          active.quickShapeShiftHeldForConstraint ||
          hasActiveTouchConstraint() ||
          active.quickShapeConstraintLocked;
        const nextPoints = buildQuickShapeStrokePoints(
          active.quickShape,
          lineArt.width,
          lineArt.height,
          { x: rawNx, y: rawNy },
          { constrainPerfect: constrained },
        );
        const prevEnd = active.points[active.points.length - 1];
        const nextEnd = nextPoints[nextPoints.length - 1];
        const movePx = Math.hypot(
          (nextEnd.x - prevEnd.x) * lineArt.width,
          (nextEnd.y - prevEnd.y) * lineArt.height,
        );
        const prevTarget = active.quickShapeTarget ?? prevEnd;
        const adjustMovePx = Math.hypot(
          (rawNx - prevTarget.x) * lineArt.width,
          (rawNy - prevTarget.y) * lineArt.height,
        );
        if (movePx < 0.5 && (active.quickShape.kind === 'line' || active.quickShape.kind === 'arc')) {
          return;
        }

        active.quickShapeTarget = { x: rawNx, y: rawNy };
        active.points = nextPoints;
        if (constrained !== active.quickShapeLastConstrained) {
          active.quickShapeLastConstrained = constrained;
          instrumentSound.playQuickShapeConstraintSound(constrained);
        }
        setActiveQuickShapeState((prev) =>
          prev && prev.kind === active.quickShape!.kind && prev.constrained === constrained
            ? prev
            : { kind: active.quickShape!.kind, constrained },
        );
        const dtMs = clamp(batchNow - active.lastPointTime, 1, 250);
        active.lastPointTime = batchNow;
        active.quickShapeSoundAccumPx += Math.max(movePx, adjustMovePx);
        if (active.quickShapeSoundAccumPx >= 26) {
          const tickDist = active.quickShapeSoundAccumPx;
          active.quickShapeSoundAccumPx = 0;
          instrumentSound.playQuickShapeAdjustTick((tickDist / Math.max(4, dtMs)) * 1000, constrained);
        }

        active.needsFullRedraw = true;
        if (strokeRafRef.current === null) {
          strokeRafRef.current = requestAnimationFrame(flushPendingStrokePoints);
        }
        return;
      }

      if (shiftHeld) {
        if (active.straightAnchorIndex === null) {
          active.straightAnchorIndex = active.points.length - 1;
        }
        const ev = list[list.length - 1];
        const coords = clientToCanvas(ev.clientX, ev.clientY);
        if (!coords) return;

        const rawNx = clamp(coords.nx, -2, 3);
        const rawNy = clamp(coords.ny, -2, 3);
        const anchor = active.points[active.straightAnchorIndex];
        const snapped = computeStraightLineEndpoint(
          anchor,
          rawNx,
          rawNy,
          lineArt.width,
          lineArt.height,
        );
        const prevEnd = active.points[active.points.length - 1];
        const movePx = Math.hypot(
          (snapped.x - prevEnd.x) * lineArt.width,
          (snapped.y - prevEnd.y) * lineArt.height,
        );
        if (movePx < 0.75) return;

        const { pressure, tilt, twist, azimuth } = extractPressureAndTilt(ev);
        active.points.length = active.straightAnchorIndex + 1;
        const distFromAnchorPx = Math.hypot(
          (snapped.x - anchor.x) * lineArt.width,
          (snapped.y - anchor.y) * lineArt.height,
        );
        if (distFromAnchorPx >= 1.0) {
          active.points.push({ x: snapped.x, y: snapped.y, pressure, tilt, dtMs: 0, twist, azimuth });
        }

        const dtMs = clamp(batchNow - active.lastPointTime, 1, 250);
        active.lastPointTime = batchNow;
        if (active.soundStarted) {
          instrumentSound.updateStroke((movePx / Math.max(4, dtMs)) * 1000, pressure, active.size);
        }

        active.needsFullRedraw = true;
        if (strokeRafRef.current === null) {
          strokeRafRef.current = requestAnimationFrame(flushPendingStrokePoints);
        }
        return;
      }

      if (active.straightAnchorIndex !== null) {
        active.straightAnchorIndex = null;
      }

      let added = false;
      let batchDistPx = 0;
      let batchDtMs = 0;
      let lastPressure = 0.5;
      for (let idx = 0; idx < list.length; idx++) {
        const ev = list[idx];
        let ptClientX = ev.clientX;
        let ptClientY = ev.clientY;
        if (active.rulerEdgeSign && rulerStateRef.current?.visible) {
          const projected = projectPointToRulerEdge(
            ptClientX,
            ptClientY,
            rulerStateRef.current,
            active.rulerEdgeSign,
          );
          ptClientX = projected.x;
          ptClientY = projected.y;
        }
        const coords = clientToCanvas(ptClientX, ptClientY);
        if (!coords) continue;

        const rawNx = clamp(coords.nx, -2, 3);
        const rawNy = clamp(coords.ny, -2, 3);
        const prev = active.points[active.points.length - 1];
        const { pressure, tilt, twist, azimuth } = extractPressureAndTilt(ev);
        active.lastRawPoint = { x: rawNx, y: rawNy, pressure, tilt, dtMs: 0, twist, azimuth };

        const rawDistPx = Math.hypot(
          (rawNx - prev.x) * lineArt.width,
          (rawNy - prev.y) * lineArt.height,
        );
        if (rawDistPx < 1.8) continue;

        const evTime =
          list.length === 1
            ? batchNow
            : hasDistinctTimestamps
              ? ev.timeStamp
              : prevBatchTime + (batchSpanMs * (idx + 1)) / list.length;
        const dtMs = clamp(evTime - active.lastPointTime, 1, 250);
        active.lastPointTime = evTime;

        const stabilized = stabilizeStrokePoint(
          prev,
          rawNx,
          rawNy,
          active.tool,
          lineArt.width,
          lineArt.height,
          dtMs,
        );
        const stepDistPx = Math.hypot(
          (stabilized.x - prev.x) * lineArt.width,
          (stabilized.y - prev.y) * lineArt.height,
        );
        if (stepDistPx < 0.75) continue;

        active.points.push({
          x: stabilized.x,
          y: stabilized.y,
          pressure,
          tilt,
          dtMs,
          twist,
          azimuth,
        });
        active.pathLengthPx += stepDistPx;
        batchDistPx += stepDistPx;
        batchDtMs += dtMs;
        lastPressure = pressure;
        added = true;
      }

      if (added) {
        if (
          !active.soundStarted &&
          active.pathLengthPx >= 8 &&
          !wasMultiTouchRef.current &&
          touchPointersRef.current.size <= 1
        ) {
          active.soundStarted = true;
          instrumentSound.beginStroke(active.tool, active.size, lastPressure, {
            skipTouchdown: true,
          });
        }
        if (active.soundStarted) {
          const speedPxPerSec = (batchDistPx / Math.max(4, batchDtMs)) * 1000;
          instrumentSound.updateStroke(speedPxPerSec, lastPressure, active.size);
        }
        // Batch all 240Hz Apple Pencil events into one vsync-aligned GPU flush per display frame
        // so long continuous strokes never back up WebKit's Metal GPU command queue.
        if (strokeRafRef.current === null) {
          strokeRafRef.current = requestAnimationFrame(flushPendingStrokePoints);
        }
      }
    };

    const finishPointer = (e: React.PointerEvent<HTMLDivElement>, cancelled: boolean) => {
      const native = e.nativeEvent;
      // Self-heal stale Shift state if a Shift keyup was missed during a shortcut or focus change
      if (!native.shiftKey && shiftPressedRef.current) {
        shiftPressedRef.current = false;
      }

      const domQuickKey = `dom:${native.pointerId}`;
      if (quickShapeConstraintTouchesRef.current.has(domQuickKey)) {
        try {
          if (e.currentTarget.hasPointerCapture(native.pointerId)) {
            e.currentTarget.releasePointerCapture(native.pointerId);
          }
        } catch {
          // Ignore synthetic capture errors
        }
        handleQuickShapeSecondaryUp(domQuickKey, native.clientX, native.clientY, cancelled);
        return;
      }

      if (holdEyedropperPendingRef.current?.pointerId === native.pointerId) {
        clearHoldEyedropperTimer();
      }

      if (native.pointerType === 'touch') {
        suppressedTouchIdsRef.current.delete(native.pointerId);
      }

      if (native.pointerType === 'touch' && touchPointersRef.current.has(native.pointerId)) {
        const info = touchPointersRef.current.get(native.pointerId)!;
        info.x = native.clientX;
        info.y = native.clientY;

        if (
          !cancelled &&
          touchPointersRef.current.size === 3 &&
          threeFingerSwipeRef.current &&
          !threeFingerSwipeRef.current.triggered &&
          onSummonDock &&
          !eyedropperActive &&
          !controlsOpen
        ) {
          const pts = Array.from(touchPointersRef.current.values());
          const currX = (pts[0].x + pts[1].x + pts[2].x) / 3;
          const currY = (pts[0].y + pts[1].y + pts[2].y) / 3;
          if (
            isThreeFingerSwipeDown({
              startX: threeFingerSwipeRef.current.startX,
              startY: threeFingerSwipeRef.current.startY,
              currX,
              currY,
              elapsedMs: performance.now() - threeFingerSwipeRef.current.startedAt,
            })
          ) {
            threeFingerSwipeRef.current.triggered = true;
            pinchStartRef.current = null;
            onSummonDock({ x: currX, y: currY });
          }
        }

        const moveDist = Math.hypot(info.x - info.startX, info.y - info.startY);
        touchPointersRef.current.delete(native.pointerId);

        const hadActivePinch = pinchStartRef.current !== null;
        if (touchPointersRef.current.size !== 2) {
          pinchStartRef.current = null;
        } else if (pinchStartRef.current) {
          const [id0, id1] = pinchStartRef.current.pointerIds;
          if (!touchPointersRef.current.has(id0) || !touchPointersRef.current.has(id1)) {
            pinchStartRef.current = null;
          }
        }

        // Seamless 2-finger pinch -> 1-finger drag handoff in Apple Pencil Only mode
        if (
          hadActivePinch &&
          pencilOnly &&
          !controlsOpen &&
          !penInteraction.isPenActive() &&
          touchPointersRef.current.size === 1
        ) {
          const [remainingId, remainingPt] = Array.from(touchPointersRef.current.entries())[0];
          panDragRef.current = {
            pointerId: remainingId,
            startX: remainingPt.x,
            startY: remainingPt.y,
            viewX: viewRef.current.x,
            viewY: viewRef.current.y,
            activated: true,
            isTouch: true,
          };
        } else if (hadActivePinch && touchPointersRef.current.size < 2) {
          commitLiveView();
        }

        if (touchPointersRef.current.size === 0) {
          const now = performance.now();
          const duration = now - gestureStartTimeRef.current;
          const hadThreeFingerSwipe = Boolean(threeFingerSwipeRef.current?.triggered);
          threeFingerSwipeRef.current = null;
          if (!cancelled && !hadThreeFingerSwipe && !penInteraction.isPenActive()) {
            if (pencilOnly && controlsOpen) {
              const lastPenUpAt = penInteraction.getLastPenUpAt();
              const inPenLockout = lastPenUpAt > 0 && now - lastPenUpAt < PEN_LOCKOUT_MS;
              if (
                maxTouchCountRef.current === 1 &&
                !wasMultiTouchRef.current &&
                !inPenLockout &&
                duration < 260 &&
                moveDist < 14
              ) {
                onDismissPopovers?.();
              }
            } else if (!replayActiveRef.current && duration < 280 && moveDist < 20) {
              if (maxTouchCountRef.current === 2) {
                onUndoGesture();
              } else if (maxTouchCountRef.current === 3) {
                onRedoGesture();
              }
            }
          }
          maxTouchCountRef.current = 0;
          wasMultiTouchRef.current = false;
        }
      }

      // End drag-to-fill (each region was already committed as it was crossed)
      if (dragFillRef.current && dragFillRef.current.pointerId === native.pointerId) {
        dragFillRef.current = null;
        try {
          if (e.currentTarget.hasPointerCapture(native.pointerId)) {
            e.currentTarget.releasePointerCapture(native.pointerId);
          }
        } catch {
          // Ignore synthetic pointer capture errors
        }
      }

      // Commit deferred Fill tap (only if not cancelled by pinch-to-zoom, drag, or hold-eyedropper)
      if (pendingFillTapRef.current && pendingFillTapRef.current.pointerId === native.pointerId) {
        const pending = pendingFillTapRef.current;
        pendingFillTapRef.current = null;
        try {
          if (e.currentTarget.hasPointerCapture(native.pointerId)) {
            e.currentTarget.releasePointerCapture(native.pointerId);
          }
        } catch {
          // Ignore synthetic pointer capture errors
        }
        if (
          !cancelled &&
          (native.pointerType !== 'touch' || !wasMultiTouchRef.current) &&
          engineRef.current
        ) {
          const op = createFillOp({
            x: pending.nx,
            y: pending.ny,
            color,
            opacity,
            dynamicBoundary: pending.dynamicBoundary,
          });
          const applied = engineRef.current.applyOperation(op, true);
          if (applied) {
            instrumentSound.playFillSound(opacity);
            onCommitOperation(op);
          }
        }
      }

      if (panDragRef.current && panDragRef.current.pointerId === native.pointerId) {
        const finishedPan = panDragRef.current;
        panDragRef.current = null;
        setIsPanning(false);
        try {
          if (e.currentTarget.hasPointerCapture(native.pointerId)) {
            e.currentTarget.releasePointerCapture(native.pointerId);
          }
        } catch {
          // Ignore synthetic pointer capture errors
        }
        if (finishedPan.activated) {
          commitLiveView();
        } else if (
          !cancelled &&
          finishedPan.isMiddleClick &&
          !controlsOpen &&
          !eyedropperActive &&
          performance.now() - (finishedPan.startedAt ?? 0) < 350
        ) {
          onSummonDock?.({ x: native.clientX, y: native.clientY });
        }
      }

      if (eyedropperPointerRef.current === native.pointerId) {
        eyedropperPointerRef.current = null;
        exitHoldEyedropper(false);
        try {
          if (e.currentTarget.hasPointerCapture(native.pointerId)) {
            e.currentTarget.releasePointerCapture(native.pointerId);
          }
        } catch {
          // Ignore synthetic pointer capture errors
        }
        const currentLoupe = loupeRef.current;
        if (!cancelled && currentLoupe) {
          onPickColor(currentLoupe.hex, { x: currentLoupe.x, y: currentLoupe.y });
        }
        loupeRef.current = null;
        setLoupe(null);
        if (native.pointerType === 'mouse') {
          const rect = stageRectRef.current ?? refreshStageRect();
          if (rect) {
            brushCursorPosRef.current = {
              x: native.clientX - rect.left,
              y: native.clientY - rect.top,
            };
            brushCursorVisibleRef.current = !cancelled;
          }
        } else {
          hideBrushCursor();
        }
        return;
      }

      // Commit freehand/trace stroke in ONE GPU drawImage call + persist Protobuf op
      const active = activeStrokeRef.current;
      const engine = engineRef.current;
      if (active && engine && active.pointerId === native.pointerId) {
        quickShapeConstraintTouchesRef.current.clear();
        setActiveQuickShapeState(null);
        instrumentSound.endStroke();
        if (strokeRafRef.current !== null) {
          cancelAnimationFrame(strokeRafRef.current);
          strokeRafRef.current = null;
        }
        if (cancelled) {
          const usedLiveComposite = active.usesLiveComposite;
          const brushSpec = getBrushRuntimeSpec(active.tool);
          if (active.brushState) {
            brushSpec.disposeStrokeState?.(active.brushState);
          }
          releaseMaskCanvas(active.clipMaskCanvas);
          activeStrokeRef.current = null;
          if (usedLiveComposite) {
            engine.cancelLiveCompositeStroke();
          } else {
            engine.scratchCtx.clearRect(0, 0, engine.lineArt.width, engine.lineArt.height);
          }
          tryFlushPendingBackgroundSwapRef.current?.();
          return;
        }

        // Catch up stabilized tip to the exact final raw lift coordinate
        if (
          !active.quickShapeSnapped &&
          active.straightAnchorIndex === null &&
          active.lastRawPoint &&
          Boolean(getBrushRuntimeSpec(active.tool as ConcreteStrokeTool).stabilization)
        ) {
          const lastDrawn = active.points[active.points.length - 1];
          const tailDistPx = Math.hypot(
            (active.lastRawPoint.x - lastDrawn.x) * engine.lineArt.width,
            (active.lastRawPoint.y - lastDrawn.y) * engine.lineArt.height,
          );
          if (tailDistPx > 1.5) {
            const endTime = native.timeStamp > 0 ? native.timeStamp : performance.now();
            active.points.push({
              ...active.lastRawPoint,
              dtMs: clamp(endTime - active.lastPointTime, 1, 80),
            });
          }
        }

        // Flush any remaining sub-frame points before committing
        flushPendingStrokePoints();
        const didClipToRegion = Boolean(active.clipRegion);
        const usedLiveComposite = active.usesLiveComposite;
        const brushSpec = getBrushRuntimeSpec(active.tool);
        if (active.brushState && brushSpec.finalizeStroke && !brushSpec.flushLiveFrame && !active.isDirectBlend) {
          const finColor = brushSpec.usesColor ? normalizeHex(active.color) : '#000000';
          brushSpec.finalizeStroke(active.brushState, {
            ctx: engine.scratchCtx,
            sourceCanvas: null,
            width: engine.lineArt.width,
            height: engine.lineArt.height,
            color: finColor,
            rgb: hexToRgb(finColor),
            opacity: active.opacity,
            size: active.size,
            baseDiameterPx: Math.max(2, active.size * engine.lineArt.width),
            clipRegion: active.clipRegion,
            clipMaskCanvas: active.clipMaskCanvas,
          });
          if (active.clipRegion && active.clipMaskCanvas) {
            maskCanvasToRegion(
              engine.scratchCtx,
              active.clipMaskCanvas,
              active.clipRegion,
              engine.lineArt.width,
              engine.lineArt.height,
            );
          }
        }
        if (active.brushState) {
          brushSpec.disposeStrokeState?.(active.brushState);
        }
        releaseMaskCanvas(active.clipMaskCanvas);
        activeStrokeRef.current = null;

        if (usedLiveComposite) {
          engine.finishLiveCompositeStroke();
        } else {
          // Instant GPU commit: stamp scratchCanvas onto the target paint layer once (zero re-render lag!)
          engine.commitLiveScratchStroke(
            active.tool,
            active.opacity,
            active.color,
            active.paintOverLines,
          );
        }
        if (active.quickShapeSnapped) {
          instrumentSound.playQuickShapeCommitSound();
        }

        const op = createStrokeOp({
          tool: active.tool,
          color: active.color,
          opacity: active.opacity,
          size: active.size,
          seed: active.seed,
          points: simplifyStrokePoints(active.points, active.tool),
          clipToRegion: didClipToRegion,
          paintOverLines: active.paintOverLines,
        });
        onCommitOperation(op);
      }
      if (native.pointerType === 'pen' || native.pointerType === 'touch') {
        hideBrushCursor();
      }
    };

    const stageClass = [
      'canvas-stage',
      replayProgress.active ? 'mode-replay' : '',
      eyedropperActive || holdEyedropperActive ? 'mode-eyedropper' : '',
      spacePressed || isPanning ? 'mode-pan' : '',
      showBrushCursor ? 'mode-brush-cursor' : '',
    ]
      .filter(Boolean)
      .join(' ');

    const lastCursorPos = brushCursorPosRef.current;
    const dpr = typeof window !== 'undefined' ? Math.max(1, window.devicePixelRatio || 1) : 1;
    const liveView = viewRef.current;
    const safeScale = Math.max(0.2, liveView.scale);
    // Keep the white paper backing ~1.5 physical pixels (1px on 1x displays) inside the canvas edge
    // so fractional zoom transforms never bleed a 1px white seam past painted canvas edges.
    const paperBgInset = (dpr >= 2 ? 0.75 : 1) / safeScale;
    const paperRadius = Math.min(8, 8 / Math.max(1, liveView.scale));
    const renderX =
      Math.abs(liveView.rotation) < 1e-4 ? Math.round(liveView.x * dpr) / dpr : liveView.x;
    const renderY =
      Math.abs(liveView.rotation) < 1e-4 ? Math.round(liveView.y * dpr) / dpr : liveView.y;

    return (
      <div
        ref={stageRef}
        className={stageClass}
        onContextMenu={(e) => e.preventDefault()}
        onAuxClick={(e) => {
          if (e.button === 1) e.preventDefault();
        }}
        onMouseDown={(e) => {
          if (e.button === 1) e.preventDefault();
        }}
        onDragStart={(e) => e.preventDefault()}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={(e) => finishPointer(e, false)}
        onPointerCancel={(e) => finishPointer(e, true)}
        onLostPointerCapture={(e) => finishPointer(e, true)}
        onPointerLeave={() => {
          brushCursorPosRef.current = null;
          hideBrushCursor();
          if (eyedropperPointerRef.current === null && loupeRef.current) {
            loupeRef.current = null;
            setLoupe(null);
          }
        }}
      >
        <CanvasStatusOverlay
          loading={showLoadingOverlay}
          slowLoad={slowLoad}
          loadError={loadError}
          isBlankPage={isBlankPage}
          sheetTitle={artwork.sheetTitle}
          sheetId={artwork.sheetId}
          onRetry={() => {
            clearCachedLineArt(sheetCacheKey);
            setLoadRetryCount((c) => c + 1);
          }}
          onOpenPages={onOpenPages}
        />

        {lineArt && !isSheetLoading && (
          <div
            ref={paperTransformRef}
            className="paper-transform"
            style={{
              width: lineArt.width,
              height: lineArt.height,
              transform: `translate3d(${renderX}px, ${renderY}px, 0) rotate(${liveView.rotation}rad) scale(${liveView.scale})`,
            }}
          >
            <div
              className={`paper-frame${
                isPaintOverLines && !isFillTool && freehandTool !== StrokeTool.ERASER
                  ? ' is-scratch-over-lines'
                  : ''
              }`}
              style={{
                width: lineArt.width,
                height: lineArt.height,
                borderRadius: paperRadius,
              }}
            >
              {/* Paper backing inset by ~1 physical pixel so subpixel zoom never leaks white edge seams */}
              <div
                className="paper-bg"
                style={{
                  inset: paperBgInset,
                  borderRadius: Math.max(0, paperRadius - paperBgInset),
                }}
                aria-hidden="true"
              />

              {/* Layer 1: Committed under-line paint (fills & strokes) */}
              <canvas
                ref={paintCanvasRef}
                className="coloring-canvas canvas-layer canvas-layer-paint"
                width={lineArt.width}
                height={lineArt.height}
                aria-label={
                  isBlankPage
                    ? translate('canvas.blankCanvasAria')
                    : translate('canvas.sheetCanvasAria', { title: artwork.sheetTitle })
                }
              />

              {/* Layer 2 (or 5 when painting Over): Active live stroke */}
              <canvas
                ref={scratchCanvasRef}
                className="coloring-canvas canvas-layer canvas-layer-scratch"
                width={lineArt.width}
                height={lineArt.height}
                aria-hidden="true"
              />

              {/* Layer 3: Line art / Trace guide */}
              <canvas
                ref={lineCanvasRef}
                className="coloring-canvas canvas-layer canvas-layer-line"
                width={lineArt.width}
                height={lineArt.height}
                style={{
                  opacity: isTraceMode ? effectiveGuideOpacity : 1,
                }}
                aria-hidden="true"
              />

              {/* Layer 4: Committed over-line paint (strokes drawn in Over mode) */}
              <canvas
                ref={overPaintCanvasRef}
                className="coloring-canvas canvas-layer canvas-layer-over-paint"
                width={lineArt.width}
                height={lineArt.height}
                aria-hidden="true"
              />

              {/* Layer 5: Conditional half-res live Glitter shimmer glints (0 GPU memory when page has no glitter) */}
              {hasActiveGlitter && (
                <canvas
                  ref={shimmerCanvasRef}
                  className="coloring-canvas canvas-layer canvas-layer-shimmer"
                  width={Math.max(1, Math.ceil(lineArt.width * 0.5))}
                  height={Math.max(1, Math.ceil(lineArt.height * 0.5))}
                  aria-hidden="true"
                />
              )}
            </div>
          </div>
        )}

        {/* Off-main-thread render progress pill (only shown when rendering takes >140ms) */}
        {renderProgress.visible && !isSheetLoading && (
          <CanvasRenderProgressPill
            progress={renderProgress}
            onResume={handleResumeCancelledRender}
            onCancel={handleUserCancelRender}
            onOpenPages={onOpenPages}
          />
        )}

        {/* Interactive Replay Timeline with Visual Filmstrip & Scrubbing */}
        {replayProgress.active && (
          <ReplayTimeline
            step={replayProgress.step}
            total={replayProgress.total}
            playing={replayProgress.playing}
            speed={replayProgress.speed}
            frames={replayFrames}
            operations={artwork.operations}
            filmstripProgress={replayFilmstripProgress}
            videoFormatLabel={replayVideoSpecRef.current?.label ?? null}
            exportProgress={replayExportProgress}
            onSeek={seekReplay}
            onTogglePlay={toggleReplayPlayback}
            onChangeSpeed={setReplaySpeed}
            onRestoreStep={handleRestoreReplayStep}
            onExport={handleExportReplay}
            onCancelExport={cancelReplayExport}
            onClose={stopReplay}
          />
        )}

        {/* QuickShape snap indicator while holding/adjusting */}
        {activeQuickShapeState && (
          <CanvasQuickShapeBadge
            kind={activeQuickShapeState.kind}
            constrained={activeQuickShapeState.constrained}
          />
        )}

        {/* Apple Pencil Only status indicator */}
        {pencilOnly && <CanvasPencilBadge />}

        {/* Zoom Controls */}
        {lineArt && (
          <CanvasZoomPill
            scale={view.scale}
            rotation={view.rotation}
            onZoomOut={() => zoomByFactor(1 / 1.25)}
            onZoomIn={() => zoomByFactor(1.25)}
            onFitToStage={() => fitToStage(lineArt)}
            onResetRotation={resetRotation}
          />
        )}

        {/* Live Tool Cursor: pouring paint bucket in Fill mode, exact stroke ring in Draw/Erase mode */}
        {showBrushCursor && (
          <CanvasToolCursor
            cursorRef={brushCursorRef}
            visible={brushCursorVisibleRef.current}
            position={lastCursorPos}
            isFillTool={isFillTool}
            freehandTool={freehandTool}
            color={color}
            opacity={opacity}
            brushSize={brushSize}
            lineArtWidth={lineArt?.width ?? 0}
            viewScale={view.scale}
            viewRotation={view.rotation}
          />
        )}

        {/* Live Eyedropper Loupe (toolbar eyedropper or press-and-hold on a single spot) */}
        {loupe && <CanvasEyedropperLoupe loupe={loupe} />}
      </div>
    );
  },
);

ColoringCanvas.displayName = 'ColoringCanvas';
