import React, { useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Maximize2, Minus, PenTool, Plus, RotateCcw } from 'lucide-react';
import {
  StrokeTool,
  type DrawingOperation,
  type SavedArtwork,
} from '../gen/coloring/v1/artwork_pb';
import {
  ArtworkEngine,
  renderReplayFilmstripAsync,
  type AsyncRenderHandle,
  type ReplayFilmstripFrame,
} from '../lib/artworkEngine';
import {
  computeRegionClipMask,
  createRegionMaskCanvas,
  getStrokeCompositeOperation,
  maskCanvasToRegion,
  releaseMaskCanvas,
  type RenderCanvas2D,
} from '../lib/artworkOpPrimitives';
import type { FloodFillResult } from '../lib/floodFill';
import { ReplayTimeline } from './ReplayTimeline';
import { clamp, hexToRgb } from '../lib/color';
import {
  advancePinchRotation,
  computePinchRotateView,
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
  type PreparedLineArt,
} from '../lib/lineArt';
import { reportAppError } from '../lib/errorReporter';
import { exportArtworkToSvg } from '../lib/svgExport';
import {
  computePenTiltAndAzimuth,
  isPalmLikeTouch,
  mapPenPressure,
  PEN_LOCKOUT_MS,
  penInteraction,
  RELAXED_PALM_CONTACT_PX,
  shouldDropCanvasTouch,
  shouldSuppressCanvasTouch,
  TOUCH_PAN_DEADZONE_PX,
} from '../lib/pencilInteraction';
import { instrumentSound } from '../lib/soundEffects';
import { createFillOp, createStrokeOp } from '../lib/storage';
import { simplifyStrokePoints } from '../lib/strokeCompression';
import {
  advanceInkSpeed,
  computeStraightLineEndpoint,
  createSeededRng,
  getStrokePreviewDiameterPx,
  INK_DEFAULT_SPEED,
  INK_NIB_ANGLE,
  INK_NIB_ASPECT,
  renderLiveSegmentToScratch,
  shouldSnapStrokeToLine,
  stabilizeStrokePoint,
  type StrokePointLike,
} from '../lib/strokeRenderer';
import { isBlankSheetId, type CardCropPreset } from '../types/sheets';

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
  isDrawingActive: () => boolean;
  isRenderActive: () => boolean;
  startReplay: () => void;
  stopReplay: () => void;
  resetView: () => void;
}

interface ColoringCanvasProps {
  artwork: SavedArtwork;
  sheetSvgUrl?: string;
  sheetCropPreset?: CardCropPreset;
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
  eyedropperActive: boolean;
  pencilOnly: boolean;
  controlsOpen?: boolean;
  suspended?: boolean;
  onCommitOperation: (op: DrawingOperation) => void;
  onPickColor: (hex: string) => void;
  onUndoGesture: () => void;
  onRedoGesture: () => void;
  onPenDetected: () => void;
  onReplayStateChange: (replaying: boolean) => void;
  onRestoreCursor?: (cursor: number) => void;
  onOpenPages?: () => void;
  onDismissPopovers?: () => void;
  onCanvasDisplayMetrics?: (metrics: { width: number; scale: number }) => void;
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
  quickShapeSnapped: boolean;
  needsFullRedraw: boolean;
  clipRegion: FloodFillResult | null;
  clipMaskCanvas: RenderCanvas2D | null;
  lastRawPoint: StrokePointLike | null;
}

interface GesturePoint {
  x: number;
  y: number;
  startX: number;
  startY: number;
  startTime: number;
}

const MAX_SCALE = 6.0;
const TOUCH_EYEDROPPER_HOLD_MS = 420;
const TOUCH_EYEDROPPER_MOVE_TOL_PX = 9;
const QUICK_SHAPE_HOLD_MS = 440;
const QUICK_SHAPE_STILL_PX = 5.5;

export const ColoringCanvas = React.forwardRef<ColoringCanvasHandle, ColoringCanvasProps>(
  (
    {
      artwork,
      sheetSvgUrl,
      sheetCropPreset,
      traceMode,
      isFillTool,
      freehandTool,
      color,
      opacity,
      brushSize,
      guideOpacity,
      guideVisible,
      guideStrokeDelta = 0,
      stayInLines = false,
      eyedropperActive,
      pencilOnly,
      controlsOpen = false,
      suspended = false,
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
    },
    ref,
  ) => {
    const stageRef = useRef<HTMLDivElement>(null);
    const brushCursorRef = useRef<HTMLDivElement>(null);
    const brushCursorVisibleRef = useRef(false);
    const brushCursorPosRef = useRef<{ x: number; y: number } | null>(null);
    // 4 GPU-composited stacked canvases: paint (committed), scratch (active stroke), predict (1-2 frame tip), line (outlines/guide)
    const paintCanvasRef = useRef<HTMLCanvasElement>(null);
    const scratchCanvasRef = useRef<HTMLCanvasElement>(null);
    const predictCanvasRef = useRef<HTMLCanvasElement>(null);
    const predictCtxRef = useRef<CanvasRenderingContext2D | null>(null);
    const predictDirtyRectRef = useRef<{ x: number; y: number; w: number; h: number } | null>(null);
    const lineCanvasRef = useRef<HTMLCanvasElement>(null);
    const stageRectRef = useRef<{ left: number; top: number; width: number; height: number } | null>(
      null,
    );

    const engineRef = useRef<ArtworkEngine | null>(null);
    const [loadedLineArt, setLoadedLineArt] = useState<{
      key: string;
      art: PreparedLineArt;
    } | null>(null);
    const [engineVersion, setEngineVersion] = useState(0);
    const [loading, setLoading] = useState(true);
    const [slowLoad, setSlowLoad] = useState(false);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [loadRetryCount, setLoadRetryCount] = useState(0);

    // Off-main-thread render progress & cancellation refs
    const renderJobRef = useRef<AsyncRenderHandle<unknown> | null>(null);
    const renderJobKindRef = useRef<'render' | 'filmstrip'>('render');
    const renderShowTimerRef = useRef<number | null>(null);
    const renderActiveRef = useRef(false);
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
      label: 'Rendering artwork...',
    });

    const cancelPendingRender = useCallback((hard = false) => {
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
    }, []);

    const sheetCacheKey = artwork.customSheetSvg
      ? `custom:${artwork.id}:${artwork.customSheetSvg.length}`
      : `sheet:${artwork.sheetId}`;
    const lineArt =
      loadedLineArt && loadedLineArt.key === sheetCacheKey ? loadedLineArt.art : null;

    // Viewport pan/zoom/rotate transform (CSS pixels inside stageRef)
    const [view, setView] = useState<CanvasView>({ x: 0, y: 0, scale: 1, rotation: 0 });
    const viewRef = useRef(view);
    viewRef.current = view;
    const fitScaleRef = useRef(1);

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
      speed: 1 | 2 | 4;
    }>({ active: false, playing: false, step: 0, total: 0, speed: 1 });
    const [replayFrames, setReplayFrames] = useState<ReplayFilmstripFrame[]>([]);
    const replayTimerRef = useRef<number | null>(null);
    const replaySpeedRef = useRef<1 | 2 | 4>(1);
    const replayStepRef = useRef(0);
    const replayTotalRef = useRef(0);
    const replayActiveRef = useRef(false);
    replayActiveRef.current = replayProgress.active;

    // Active pointer, rAF stroke batching, & multi-touch gesture refs
    const activeStrokeRef = useRef<ActiveStrokeState | null>(null);
    const strokeRafRef = useRef<number | null>(null);
    const quickShapeTimerRef = useRef<number | null>(null);
    const quickShapeStillAnchorRef = useRef<{ x: number; y: number } | null>(null);
    const touchEyedropperTimerRef = useRef<number | null>(null);
    const touchEyedropperPendingRef = useRef<{
      pointerId: number;
      startX: number;
      startY: number;
    } | null>(null);
    const touchHoldEyedropperRef = useRef(false);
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
    } | null>(null);
    const eyedropperPointerRef = useRef<number | null>(null);
    const penSeenRef = useRef(false);

    const isBlankPage = !artwork.customSheetSvg && isBlankSheetId(artwork.sheetId);
    const isTraceMode = traceMode && !isBlankPage;
    const effectiveGuideOpacity = guideVisible ? guideOpacity : 0;

    // Compute fit-to-stage view transform with comfortable breathing room for floating iOS Notes chrome
    const fitToStage = useCallback((art: PreparedLineArt) => {
      const stage = stageRef.current;
      if (!stage) return;
      const rect = stage.getBoundingClientRect();
      const isCompact = rect.width <= 680;
      const padX = isCompact ? 14 : 36;
      const padTop = isCompact ? 68 : 74;
      const padBottom = isCompact ? 136 : 108;
      const availW = Math.max(120, rect.width - padX * 2);
      const availH = Math.max(120, rect.height - padTop - padBottom);
      const scale = Math.min(availW / art.width, availH / art.height);
      fitScaleRef.current = scale;
      const x = (rect.width - art.width * scale) * 0.5;
      const y = padTop + (availH - art.height * scale) * 0.5;
      setView({ x, y, scale, rotation: 0 });
    }, []);

    // Load & rasterize line art when the underlying sheet changes (avoid reloading on fresh copy of same sheet)
    useEffect(() => {
      let cancelled = false;
      setLoadError(null);

      const cached = getCachedLineArt(sheetCacheKey);
      if (cached) {
        setLoadedLineArt({ key: sheetCacheKey, art: cached });
        setLoading(false);
        requestAnimationFrame(() => fitToStage(cached));
        return;
      }

      setLoading(true);
      engineRef.current = null;

      prepareLineArt(sheetCacheKey, {
        svgUrl: artwork.customSheetSvg ? undefined : sheetSvgUrl,
        inlineSvg: artwork.customSheetSvg || undefined,
        blank: isBlankPage,
        cropPreset: sheetCropPreset,
      })
        .then((prepared) => {
          if (cancelled) return;
          setLoadedLineArt({ key: sheetCacheKey, art: prepared });
          setLoading(false);
          requestAnimationFrame(() => fitToStage(prepared));
        })
        .catch((err) => {
          if (cancelled) return;
          const message = err instanceof Error ? err.message : 'Could not load coloring page';
          reportAppError('Sheet load', err);
          setLoadError(message);
          setLoading(false);
        });

      return () => {
        cancelled = true;
      };
    }, [
      sheetCacheKey,
      artwork.customSheetSvg,
      sheetSvgUrl,
      sheetCropPreset,
      isBlankPage,
      fitToStage,
      loadRetryCount,
    ]);

    useEffect(() => {
      if (!loading) {
        setSlowLoad(false);
        return;
      }
      const timer = window.setTimeout(() => setSlowLoad(true), 3000);
      return () => window.clearTimeout(timer);
    }, [loading, sheetCacheKey, loadRetryCount]);

    // Bind ArtworkEngine directly to the visible GPU-composited paint & scratch <canvas> elements
    useEffect(() => {
      if (!lineArt || loading) return;
      const paintEl = paintCanvasRef.current;
      const scratchEl = scratchCanvasRef.current;
      if (!paintEl || !scratchEl) return;

      const engine = new ArtworkEngine(lineArt, paintEl, scratchEl);
      engineRef.current = engine;
      setEngineVersion((v) => v + 1);
      return () => {
        cancelPendingRender();
        lastArtworkIdRef.current = '';
        activeRenderSignatureRef.current = '';
        engine.dispose();
        if (engineRef.current === engine) {
          engineRef.current = null;
        }
      };
    }, [lineArt, loading, cancelPendingRender]);

    // Draw line overlay / trace guide canvas whenever artwork, sheet, mode, or guide line thickness changes
    useEffect(() => {
      if (!lineArt || loading) return;
      const lineEl = lineCanvasRef.current;
      if (!lineEl) return;
      const ctx = lineEl.getContext('2d');
      if (!ctx) return;

      ctx.clearRect(0, 0, lineArt.width, lineArt.height);
      const source = isTraceMode
        ? getAdjustedTraceGuideCanvas(lineArt, guideStrokeDelta)
        : lineArt.lineOverlayCanvas;
      ctx.drawImage(source, 0, 0);
    }, [artwork.id, lineArt, loading, isTraceMode, guideStrokeDelta]);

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
    const lastOpsRef = useRef(artwork.operations);
    const activeRenderSignatureRef = useRef<string>('');

    const runCanvasRender = useCallback(
      (
        engine: ArtworkEngine,
        operations: typeof artwork.operations,
        cursor: number,
        options?: { forceFull?: boolean; label?: string },
      ): Promise<boolean> => {
        cancelPendingRender();
        const total = Math.max(0, Math.min(cursor, operations.length));
        const label = options?.label ?? 'Rendering artwork...';
        const handle = engine.renderUpToAsync(operations, cursor, {
          forceFull: options?.forceFull,
          maskKey: sheetCacheKey,
          onProgress: (completed, jobTotal) => {
            if (renderJobRef.current !== handle) return;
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
          completed: 0,
          total,
          label,
        });
        renderShowTimerRef.current = window.setTimeout(() => {
          renderShowTimerRef.current = null;
          if (renderJobRef.current === handle) {
            setRenderProgress((prev) => (prev.active ? { ...prev, visible: true } : prev));
          }
        }, 140);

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
          label: 'Rendering cancelled',
        }));
      }
    }, []);

    const handleResumeCancelledRender = useCallback(() => {
      const engine = engineRef.current;
      if (!engine) return;
      void runCanvasRender(engine, artwork.operations, artwork.cursor, {
        forceFull: false,
        label: 'Rendering artwork...',
      });
    }, [artwork.operations, artwork.cursor, runCanvasRender]);

    useEffect(() => {
      const engine = engineRef.current;
      if (!engine || !lineArt || loading || replayProgress.active) return;

      const switchedArtwork = lastArtworkIdRef.current !== artwork.id;
      const artworkChanged = switchedArtwork;
      const clampedCursor = Math.max(0, Math.min(artwork.cursor, artwork.operations.length));
      const opsTruncatedOrReplaced =
        artworkChanged ||
        artwork.operations.length < lastOpsRef.current.length ||
        (clampedCursor > 0 &&
          artwork.operations[clampedCursor - 1]?.id !== lastOpsRef.current[clampedCursor - 1]?.id);

      const firstOpId = clampedCursor > 0 ? (artwork.operations[0]?.id ?? '') : '';
      const lastOpId = clampedCursor > 0 ? (artwork.operations[clampedCursor - 1]?.id ?? '') : '';
      const renderSignature = `${engineVersion}:${artwork.id}:${clampedCursor}:${firstOpId}:${lastOpId}`;

      // Skip redundant render restarts when only non-canvas metadata (e.g. toolState) changed
      if (
        !switchedArtwork &&
        !opsTruncatedOrReplaced &&
        activeRenderSignatureRef.current === renderSignature &&
        (Boolean(renderJobRef.current) ||
          (!renderActiveRef.current && engine.renderedCount === clampedCursor))
      ) {
        lastOpsRef.current = artwork.operations;
        return;
      }

      if (switchedArtwork) {
        if (activeStrokeRef.current?.clipMaskCanvas) {
          releaseMaskCanvas(activeStrokeRef.current.clipMaskCanvas);
        }
        activeStrokeRef.current = null;
        pendingFillTapRef.current = null;
        engine.scratchCtx.clearRect(0, 0, lineArt.width, lineArt.height);
        requestAnimationFrame(() => fitToStage(lineArt));
      }

      if (opsTruncatedOrReplaced) {
        engine.invalidateCheckpointsFrom(Math.max(0, clampedCursor));
      }

      lastArtworkIdRef.current = artwork.id;
      lastOpsRef.current = artwork.operations;
      activeRenderSignatureRef.current = renderSignature;

      void runCanvasRender(engine, artwork.operations, clampedCursor, {
        forceFull: artworkChanged,
        label: switchedArtwork ? 'Rendering artwork...' : 'Updating canvas...',
      });
    }, [
      artwork.id,
      artwork.operations,
      artwork.cursor,
      lineArt,
      loading,
      engineVersion,
      replayProgress.active,
      fitToStage,
      runCanvasRender,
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

        if (isEraser) {
          engine.applyLiveTranslucentEraser(active.opacity);
        }
        return;
      }

      if (isEraser && active.opacity >= 0.99 && !active.clipRegion) {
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

      if (isEraser && drew) {
        // Non-compounding translucent or clipped eraser applied to paintCanvas; scratchCanvas stays hidden
        engine.applyLiveTranslucentEraser(active.opacity);
      }
    }, []);

    const clearReplayTimer = useCallback(() => {
      if (replayTimerRef.current !== null) {
        window.clearTimeout(replayTimerRef.current);
        replayTimerRef.current = null;
      }
    }, []);

    // Stop replay cleanly and restore canvas to the current saved cursor
    const stopReplay = useCallback(() => {
      clearReplayTimer();
      cancelPendingRender();
      setReplayProgress((prev) => ({ ...prev, active: false, playing: false }));
      setReplayFrames([]);
      onReplayStateChange(false);

      const engine = engineRef.current;
      if (engine) {
        void runCanvasRender(engine, artwork.operations, artwork.cursor, {
          forceFull: false,
          label: 'Restoring canvas...',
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
      if (!engine || !replayActiveRef.current) return;

      const idx = replayStepRef.current;
      if (idx >= total) {
        setReplayProgress((prev) => ({ ...prev, playing: false, step: total }));
        return;
      }

      const op = artwork.operations[idx];
      if (!op) {
        setReplayProgress((prev) => ({ ...prev, playing: false }));
        return;
      }
      engine.applyOperation(op, true);
      const nextStep = idx + 1;
      replayStepRef.current = nextStep;
      setReplayProgress((prev) => ({
        ...prev,
        active: true,
        playing: nextStep < total,
        step: nextStep,
        total,
        speed: replaySpeedRef.current,
      }));

      if (nextStep < total) {
        const baseDelay = op.action.case === 'fill' ? 280 : 180;
        const delay = Math.max(35, Math.round(baseDelay / replaySpeedRef.current));
        replayTimerRef.current = window.setTimeout(scheduleReplayStep, delay);
      }
    }, [artwork.operations, clearReplayTimer]);

    const seekReplay = useCallback(
      (targetStep: number) => {
        clearReplayTimer();
        const engine = engineRef.current;
        const total = replayTotalRef.current;
        if (!engine) return;
        const clamped = Math.max(0, Math.min(targetStep, total));
        replayStepRef.current = clamped;
        void runCanvasRender(engine, artwork.operations, clamped, {
          forceFull: false,
          label: 'Seeking replay...',
        });
        setReplayProgress((prev) => ({
          ...prev,
          active: true,
          playing: false,
          step: clamped,
          total,
        }));
      },
      [artwork.operations, clearReplayTimer, runCanvasRender],
    );

    const toggleReplayPlayback = useCallback(() => {
      const engine = engineRef.current;
      const total = replayTotalRef.current;
      if (!engine || total === 0) return;

      if (replayTimerRef.current !== null) {
        clearReplayTimer();
        setReplayProgress((prev) => ({ ...prev, playing: false }));
        return;
      }

      if (replayStepRef.current >= total) {
        engine.clear();
        replayStepRef.current = 0;
        setReplayProgress((prev) => ({ ...prev, playing: true, step: 0 }));
        replayTimerRef.current = window.setTimeout(scheduleReplayStep, 180);
      } else {
        setReplayProgress((prev) => ({ ...prev, playing: true }));
        replayTimerRef.current = window.setTimeout(scheduleReplayStep, 80);
      }
    }, [clearReplayTimer, scheduleReplayStep]);

    const cycleReplaySpeed = useCallback(() => {
      const next: 1 | 2 | 4 =
        replaySpeedRef.current === 1 ? 2 : replaySpeedRef.current === 2 ? 4 : 1;
      replaySpeedRef.current = next;
      setReplayProgress((prev) => ({ ...prev, speed: next }));
    }, []);

    const handleRestoreReplayStep = useCallback(
      (targetStep: number) => {
        clearReplayTimer();
        cancelPendingRender();
        setReplayProgress((prev) => ({ ...prev, active: false, playing: false }));
        setReplayFrames([]);
        onReplayStateChange(false);
        const engine = engineRef.current;
        if (engine) {
          void runCanvasRender(engine, artwork.operations, targetStep, {
            forceFull: false,
            label: 'Restoring step...',
          });
        }
        onRestoreCursor?.(targetStep);
      },
      [
        artwork.operations,
        clearReplayTimer,
        cancelPendingRender,
        onReplayStateChange,
        onRestoreCursor,
        runCanvasRender,
      ],
    );

    // Start step-by-step replay with visual filmstrip timeline (rendered off-main-thread when heavy)
    const startReplay = useCallback(() => {
      const engine = engineRef.current;
      const total = Math.min(artwork.cursor, artwork.operations.length);
      if (!engine || !lineArt || total === 0) return;

      clearReplayTimer();
      cancelPendingRender();

      const beginPlayback = (frames: ReplayFilmstripFrame[]) => {
        if (engineRef.current !== engine) return;
        setReplayFrames(frames);
        engine.clear();
        replayStepRef.current = 0;
        replayTotalRef.current = total;
        replayActiveRef.current = true;
        onReplayStateChange(true);
        setReplayProgress({
          active: true,
          playing: true,
          step: 0,
          total,
          speed: replaySpeedRef.current,
        });
        replayTimerRef.current = window.setTimeout(scheduleReplayStep, 220);
      };

      const handle = renderReplayFilmstripAsync(lineArt, artwork.operations, total, {
        maxFrames: 10,
        thumbDim: 96,
        traceMode: isTraceMode,
        maskKey: sheetCacheKey,
        onProgress: (completed, jobTotal) => {
          if (renderJobRef.current !== handle) return;
          setRenderProgress((prev) => ({
            ...prev,
            completed,
            total: jobTotal,
          }));
        },
      });

      if (!handle.isAsync) {
        void handle.promise.then((frames) => {
          if (frames) beginPlayback(frames);
        });
        return;
      }

      renderJobRef.current = handle;
      renderJobKindRef.current = 'filmstrip';
      renderActiveRef.current = true;
      setRenderProgress({
        active: true,
        visible: false,
        cancelled: false,
        completed: 0,
        total,
        label: 'Preparing replay...',
      });
      renderShowTimerRef.current = window.setTimeout(() => {
        renderShowTimerRef.current = null;
        if (renderJobRef.current === handle) {
          setRenderProgress((prev) => (prev.active ? { ...prev, visible: true } : prev));
        }
      }, 140);

      void handle.promise
        .then((frames) => {
          if (renderJobRef.current !== handle) return;
          if (renderShowTimerRef.current !== null) {
            window.clearTimeout(renderShowTimerRef.current);
            renderShowTimerRef.current = null;
          }
          renderJobRef.current = null;
          renderActiveRef.current = false;
          setRenderProgress((prev) => ({ ...prev, active: false, visible: false }));
          if (frames) {
            beginPlayback(frames);
          }
        })
        .catch(() => {
          if (renderJobRef.current === handle) {
            cancelPendingRender();
          }
        });
    }, [
      artwork.operations,
      artwork.cursor,
      lineArt,
      isTraceMode,
      sheetCacheKey,
      clearReplayTimer,
      cancelPendingRender,
      onReplayStateChange,
      scheduleReplayStep,
    ]);

    useEffect(() => {
      return () => {
        if (replayTimerRef.current !== null) {
          window.clearTimeout(replayTimerRef.current);
        }
        if (strokeRafRef.current !== null) {
          cancelAnimationFrame(strokeRafRef.current);
        }
        releaseMaskCanvas(activeStrokeRef.current?.clipMaskCanvas);
      };
    }, []);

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
          if (!engine || loading || replayProgress.active || renderActiveRef.current) return null;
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
        captureThumbnailDataUrl: (expectedArtworkId, maxDim = 320) => {
          const engine = engineRef.current;
          if (!engine || loading || replayProgress.active || renderActiveRef.current) return null;
          if (artwork.id !== expectedArtworkId) return null;
          const expectedCursor = Math.min(artwork.cursor, artwork.operations.length);
          if (engine.renderedCount !== expectedCursor) return null;
          return engine.captureThumbnailDataUrl({
            maxDim,
            traceMode: isTraceMode,
            cursor: expectedCursor,
          });
        },
        isDrawingActive: () => Boolean(activeStrokeRef.current),
        isRenderActive: () => Boolean(renderActiveRef.current || loading),
        startReplay,
        stopReplay,
        resetView: () => {
          if (lineArt) fitToStage(lineArt);
        },
      }),
      [
        artwork.id,
        artwork.operations,
        artwork.cursor,
        isTraceMode,
        effectiveGuideOpacity,
        guideStrokeDelta,
        loading,
        replayProgress.active,
        startReplay,
        stopReplay,
        lineArt,
        fitToStage,
      ],
    );

    // Spacebar drag-pan and Arrow-key panning on desktop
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
            seekReplay(Math.max(0, replayStepRef.current - 1));
            return;
          }
          if (e.key === 'ArrowRight') {
            e.preventDefault();
            seekReplay(Math.min(replayTotalRef.current, replayStepRef.current + 1));
            return;
          }
          return;
        }

        if (e.key === 'Shift') {
          shiftPressedRef.current = true;
        }
        if (e.code === 'Space') {
          if (isInteractiveControl(e.target)) return;
          e.preventDefault();
          setSpacePressed(true);
          return;
        }

        if (e.metaKey || e.ctrlKey || e.altKey) return;

        const step = e.shiftKey ? 120 : 48;
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          setView((v) => ({ ...v, x: v.x + step }));
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          setView((v) => ({ ...v, x: v.x - step }));
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          setView((v) => ({ ...v, y: v.y + step }));
        } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          setView((v) => ({ ...v, y: v.y - step }));
        }
      };
      const onKeyUp = (e: KeyboardEvent) => {
        if (e.key === 'Shift') {
          shiftPressedRef.current = false;
        }
        if (e.code === 'Space') {
          setSpacePressed(false);
        }
      };
      const onWindowBlur = () => {
        shiftPressedRef.current = false;
        setSpacePressed(false);
      };
      window.addEventListener('keydown', onKeyDown);
      window.addEventListener('keyup', onKeyUp);
      window.addEventListener('blur', onWindowBlur);
      return () => {
        window.removeEventListener('keydown', onKeyDown);
        window.removeEventListener('keyup', onKeyUp);
        window.removeEventListener('blur', onWindowBlur);
      };
    }, [suspended, toggleReplayPlayback, seekReplay]);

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
        const rect = stage.getBoundingClientRect();
        const cx = centerClientX !== undefined ? centerClientX - rect.left : rect.width * 0.5;
        const cy = centerClientY !== undefined ? centerClientY - rect.top : rect.height * 0.5;
        const minScale = Math.min(0.22, fitScaleRef.current * 0.65);

        setView((v) => {
          const nextScale = clamp(v.scale * factor, minScale, MAX_SCALE);
          const ratio = nextScale / v.scale;
          return {
            ...v,
            scale: nextScale,
            x: cx - (cx - v.x) * ratio,
            y: cy - (cy - v.y) * ratio,
          };
        });
      },
      [],
    );

    const resetRotation = useCallback(() => {
      const stage = stageRef.current;
      if (!stage) return;
      const rect = stage.getBoundingClientRect();
      setView((v) => rotateViewAroundPivot(v, 0, rect.width * 0.5, rect.height * 0.5));
    }, []);

    const clearTouchEyedropperTimer = useCallback(() => {
      if (touchEyedropperTimerRef.current !== null) {
        window.clearTimeout(touchEyedropperTimerRef.current);
        touchEyedropperTimerRef.current = null;
      }
      touchEyedropperPendingRef.current = null;
    }, []);

    const clearQuickShapeTimer = useCallback(() => {
      if (quickShapeTimerRef.current !== null) {
        window.clearTimeout(quickShapeTimerRef.current);
        quickShapeTimerRef.current = null;
      }
      quickShapeStillAnchorRef.current = null;
    }, []);

    const clearPredictedStroke = useCallback(() => {
      const dirty = predictDirtyRectRef.current;
      if (!dirty) return;
      predictDirtyRectRef.current = null;
      const ctx = predictCtxRef.current;
      if (ctx) {
        ctx.clearRect(dirty.x, dirty.y, dirty.w, dirty.h);
      }
    }, []);

    useEffect(() => {
      return () => {
        clearTouchEyedropperTimer();
        clearQuickShapeTimer();
        clearPredictedStroke();
      };
    }, [clearTouchEyedropperTimer, clearQuickShapeTimer, clearPredictedStroke]);

    const resetTouchGestures = useCallback(() => {
      clearTouchEyedropperTimer();
      touchHoldEyedropperRef.current = false;
      touchPointersRef.current.clear();
      suppressedTouchIdsRef.current.clear();
      pinchStartRef.current = null;
      pendingFillTapRef.current = null;
      maxTouchCountRef.current = 0;
      wasMultiTouchRef.current = false;
      if (panDragRef.current?.isTouch) {
        panDragRef.current = null;
        setIsPanning(false);
      }
    }, [clearTouchEyedropperTimer]);

    const cancelActiveStroke = useCallback(() => {
      clearQuickShapeTimer();
      clearPredictedStroke();
      instrumentSound.endStroke();
      const engine = engineRef.current;
      if (strokeRafRef.current !== null) {
        cancelAnimationFrame(strokeRafRef.current);
        strokeRafRef.current = null;
      }
      if (activeStrokeRef.current && engine) {
        const wasEraser = activeStrokeRef.current.tool === StrokeTool.ERASER;
        releaseMaskCanvas(activeStrokeRef.current.clipMaskCanvas);
        activeStrokeRef.current = null;
        if (wasEraser) {
          engine.cancelLiveEraser();
        } else {
          engine.scratchCtx.clearRect(0, 0, engine.lineArt.width, engine.lineArt.height);
        }
      }
    }, [clearQuickShapeTimer, clearPredictedStroke]);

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
        const rect = stage.getBoundingClientRect();
        const cx = ge.clientX !== undefined ? ge.clientX - rect.left : gestureStartX;
        const cy = ge.clientY !== undefined ? ge.clientY - rect.top : gestureStartY;

        const currScale = ge.scale ?? 1;
        const currAngleRad = ((ge.rotation ?? 0) * Math.PI) / 180;
        const nextRotation = advancePinchRotation(gestureRotationState, currAngleRad, 100);

        const minScale = Math.min(0.22, fitScaleRef.current * 0.65);
        setView(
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
        );
      };

      const onGestureEnd = (e: Event) => {
        e.preventDefault();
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

      const onWindowDeactivate = () => {
        gestureStartView = null;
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
      };

      const onVisibilityChange = () => {
        if (document.hidden) {
          onWindowDeactivate();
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
          const snapped = snapCardinalAngle(wheelRotateRaw);
          const rect = stage.getBoundingClientRect();
          const cx = e.clientX - rect.left;
          const cy = e.clientY - rect.top;
          setView((v) => rotateViewAroundPivot(v, snapped, cx, cy));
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
      window.addEventListener('blur', onWindowDeactivate);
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
        window.removeEventListener('blur', onWindowDeactivate);
        document.removeEventListener('visibilitychange', onVisibilityChange);
      };
    }, [zoomByFactor, resetTouchGestures, cancelActiveStroke]);

    useEffect(() => () => instrumentSound.endStroke(), []);

    // Whenever Apple Pencil touches ANYWHERE (canvas, dock, popovers, header), immediately cancel
    // any resting-wrist pan/pinch/tap on the canvas so the wrist never interferes with controls or strokes.
    // Only the currently resting touch pointers are suppressed so new non-dominant-hand fingers can still
    // pinch-to-zoom or pan once the Pencil lifts.
    useEffect(() => {
      return penInteraction.subscribePenDown(() => {
        clearTouchEyedropperTimer();
        if (touchHoldEyedropperRef.current) {
          touchHoldEyedropperRef.current = false;
          eyedropperPointerRef.current = null;
          loupeRef.current = null;
          setLoupe(null);
        }
        if (panDragRef.current?.isTouch) {
          panDragRef.current = null;
          setIsPanning(false);
        }
        pinchStartRef.current = null;
        pendingFillTapRef.current = null;
        if (touchPointersRef.current.size > 0) {
          for (const id of touchPointersRef.current.keys()) {
            suppressedTouchIdsRef.current.add(id);
          }
          touchPointersRef.current.clear();
          maxTouchCountRef.current = 0;
          wasMultiTouchRef.current = false;
        }
      });
    }, []);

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
        !loading &&
        !eyedropperActive &&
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
        if (!showBrushCursor || native.pointerType === 'touch') {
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
        brushCursorVisibleRef.current = true;
        el.style.transform = `translate3d(${x}px, ${y}px, 0)`;
        const hasBarrelTwist =
          native.pointerType === 'pen' && Number.isFinite(native.twist) && native.twist > 0;
        const viewRotDeg = (viewRef.current.rotation * 180) / Math.PI;
        // When Apple Pencil Pro reports barrel roll, screen angle is INK_NIB_ANGLE + rawTwist;
        // otherwise it follows the rotated canvas at INK_NIB_ANGLE + viewRotDeg.
        const nibTwistDelta = hasBarrelTwist ? native.twist - viewRotDeg : 0;
        el.style.setProperty('--nib-twist', `${nibTwistDelta.toFixed(1)}deg`);
        el.style.opacity = '1';
      },
      [showBrushCursor, hideBrushCursor, refreshStageRect],
    );

    const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
      if (!lineArt || !engineRef.current || replayProgress.active) return;

      refreshStageRect();
      const native = e.nativeEvent;
      if (native.pointerType === 'touch') {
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
          clearTouchEyedropperTimer();
          if (touchHoldEyedropperRef.current) {
            touchHoldEyedropperRef.current = false;
            eyedropperPointerRef.current = null;
            loupeRef.current = null;
            setLoupe(null);
          }
          wasMultiTouchRef.current = true;
          pendingFillTapRef.current = null;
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
            const stageRect = stageRef.current.getBoundingClientRect();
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

        // Start 1-finger touch-and-hold eyedropper timer (Procreate muscle memory).
        // Cancels automatically if the finger moves > 9px, a 2nd finger lands, or a pen touches down.
        if (!eyedropperActive && !renderActiveRef.current) {
          const holdCoords = clientToCanvas(native.clientX, native.clientY);
          if (holdCoords && holdCoords.inside) {
            clearTouchEyedropperTimer();
            const holdPointerId = native.pointerId;
            const holdX = native.clientX;
            const holdY = native.clientY;
            touchEyedropperPendingRef.current = {
              pointerId: holdPointerId,
              startX: holdX,
              startY: holdY,
            };
            touchEyedropperTimerRef.current = window.setTimeout(() => {
              touchEyedropperTimerRef.current = null;
              const pending = touchEyedropperPendingRef.current;
              touchEyedropperPendingRef.current = null;
              if (
                !pending ||
                pending.pointerId !== holdPointerId ||
                wasMultiTouchRef.current ||
                touchPointersRef.current.size !== 1 ||
                penInteraction.isPenActive() ||
                !engineRef.current
              ) {
                return;
              }
              const touchPt = touchPointersRef.current.get(holdPointerId);
              const cx = touchPt?.x ?? holdX;
              const cy = touchPt?.y ?? holdY;
              const sampleCoords = clientToCanvas(cx, cy);
              if (!sampleCoords || !sampleCoords.inside) return;

              // Cancel any stationary pan, fill tap, or 1-dot touch stroke before entering eyedropper
              panDragRef.current = null;
              setIsPanning(false);
              pendingFillTapRef.current = null;
              if (activeStrokeRef.current?.pointerId === holdPointerId) {
                cancelActiveStroke();
              }

              const sampled = engineRef.current.sampleColorAt(sampleCoords.px, sampleCoords.py);
              eyedropperPointerRef.current = holdPointerId;
              touchHoldEyedropperRef.current = true;
              const nextLoupe = { x: cx, y: cy, hex: sampled };
              loupeRef.current = nextLoupe;
              setLoupe(nextLoupe);
            }, TOUCH_EYEDROPPER_HOLD_MS);
          }
        }

        if (pencilOnly) {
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

      if (native.button === 1 || native.button === 2 || spacePressed) {
        panDragRef.current = {
          pointerId: native.pointerId,
          startX: native.clientX,
          startY: native.clientY,
          viewX: viewRef.current.x,
          viewY: viewRef.current.y,
          activated: true,
          isTouch: false,
        };
        setIsPanning(true);
        try {
          e.currentTarget.setPointerCapture(native.pointerId);
        } catch {
          // Ignore capture errors on synthetic pointers
        }
        return;
      }

      if (native.pointerType === 'mouse' && native.button !== 0) return;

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

      // FILL TOOL:
      // Both Color and Trace modes dynamically respect hand-drawn strokes and painted boundaries;
      // Color mode on a coloring sheet additionally treats the printed black outlines as boundaries.
      // For pen/mouse, fill immediately on down for instant response.
      // For touch, defer until pointerup so a 2-finger pinch-to-zoom never accidentally fills a section!
      if (isFillTool) {
        const useDynamicFill = traceMode || isBlankPage;
        if (native.pointerType === 'touch') {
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
        const op = createFillOp({
          x: clamp(coords.nx, 0, 1),
          y: clamp(coords.ny, 0, 1),
          color,
          opacity,
          dynamicBoundary: useDynamicFill,
        });
        const applied = engineRef.current.applyOperation(op, true);
        if (applied) {
          instrumentSound.playFillSound(opacity);
          onCommitOperation(op);
        }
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
      const firstPt: StrokePointLike = {
        x: clamp(coords.nx, 0, 1),
        y: clamp(coords.ny, 0, 1),
        pressure,
        tilt,
        dtMs: 0,
        twist,
        azimuth,
      };

      const scratchEl = scratchCanvasRef.current;
      const predictEl = predictCanvasRef.current;
      const isEraser = freehandTool === StrokeTool.ERASER;
      const liveBlendMode =
        getStrokeCompositeOperation(freehandTool, opacity) === 'multiply' ? 'multiply' : 'normal';
      let clipRegion: FloodFillResult | null = null;
      let clipMaskCanvas: RenderCanvas2D | null = null;
      if (stayInLines && !isTraceMode && !isBlankPage && lineArt.boundaryMask) {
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

      clearPredictedStroke();
      if (scratchEl) {
        scratchEl.style.mixBlendMode = liveBlendMode;
      }
      if (predictEl) {
        if (!predictCtxRef.current || predictCtxRef.current.canvas !== predictEl) {
          predictCtxRef.current = predictEl.getContext('2d');
        }
        predictEl.style.mixBlendMode = liveBlendMode;
        predictEl.style.opacity = isEraser
          ? '0'
          : String(Math.max(0.05, Math.min(1, opacity)));
      }

      if (isEraser) {
        // Keep scratchCanvas visually invisible while erasing so it never covers the Trace guide
        if (scratchEl) scratchEl.style.opacity = '0';
        engineRef.current.beginLiveEraser();
        if (opacity >= 0.99 && !clipRegion) {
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
          engineRef.current.applyLiveTranslucentEraser(opacity);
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
        quickShapeSnapped: false,
        needsFullRedraw: false,
        clipRegion,
        clipMaskCanvas,
        lastRawPoint: firstPt,
      };
      clearQuickShapeTimer();
      quickShapeStillAnchorRef.current = { x: native.clientX, y: native.clientY };
      instrumentSound.beginStroke(freehandTool, brushSize, pressure);
    };

    const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
      const native = e.nativeEvent;
      if (native.pointerType !== 'touch') {
        updateBrushCursor(e);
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

        if (touchPointersRef.current.size === 2 && stageRef.current) {
          const entries = Array.from(touchPointersRef.current.entries());
          const [id0, p0] = entries[0];
          const [id1, p1] = entries[1];
          const rawDist = Math.hypot(p1.x - p0.x, p1.y - p0.y);
          const dist = Math.max(8, rawDist);
          const currAngle = Math.atan2(p1.y - p0.y, p1.x - p0.x);
          const stageRect = stageRef.current.getBoundingClientRect();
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

          const nextRotation = advancePinchRotation(start.rotationState, currAngle, rawDist);
          const minScale = Math.min(0.22, fitScaleRef.current * 0.65);
          setView(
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
          );
          return;
        }

        // Cancel pending touch-and-hold eyedropper if finger moves noticeably before hold triggers
        if (
          touchEyedropperPendingRef.current &&
          touchEyedropperPendingRef.current.pointerId === native.pointerId
        ) {
          const holdMove = Math.hypot(
            native.clientX - touchEyedropperPendingRef.current.startX,
            native.clientY - touchEyedropperPendingRef.current.startY,
          );
          if (holdMove > TOUCH_EYEDROPPER_MOVE_TOL_PX) {
            clearTouchEyedropperTimer();
          }
        }

        // Cancel pending touch fill tap if finger dragged noticeably
        if (pendingFillTapRef.current && pendingFillTapRef.current.pointerId === native.pointerId) {
          const d = Math.hypot(
            native.clientX - pendingFillTapRef.current.startX,
            native.clientY - pendingFillTapRef.current.startY,
          );
          if (d > 14) {
            pendingFillTapRef.current = null;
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
            activePan.startX = native.clientX;
            activePan.startY = native.clientY;
            activePan.viewX = viewRef.current.x;
            activePan.viewY = viewRef.current.y;
            return;
          }
        }
        const nextX = activePan.viewX + (native.clientX - activePan.startX);
        const nextY = activePan.viewY + (native.clientY - activePan.startY);
        setView((v) => ({
          ...v,
          x: nextX,
          y: nextY,
        }));
        return;
      }

      if ((eyedropperActive || touchHoldEyedropperRef.current) && engineRef.current) {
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

      const shiftHeld = native.shiftKey || shiftPressedRef.current;
      if (shiftHeld || active.quickShapeSnapped) {
        clearPredictedStroke();
        if (active.straightAnchorIndex === null) {
          active.straightAnchorIndex = active.quickShapeSnapped ? 0 : active.points.length - 1;
        }
        clearQuickShapeTimer();
        const ev = list[list.length - 1];
        const coords = clientToCanvas(ev.clientX, ev.clientY);
        if (!coords) return;

        const rawNx = clamp(coords.nx, -0.02, 1.02);
        const rawNy = clamp(coords.ny, -0.02, 1.02);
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
        instrumentSound.updateStroke((movePx / Math.max(4, dtMs)) * 1000, pressure, active.size);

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
        const coords = clientToCanvas(ev.clientX, ev.clientY);
        if (!coords) continue;

        const rawNx = clamp(coords.nx, -0.02, 1.02);
        const rawNy = clamp(coords.ny, -0.02, 1.02);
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
        batchDistPx += stepDistPx;
        batchDtMs += dtMs;
        lastPressure = pressure;
        added = true;
      }

      // Hold-at-end QuickShape: if pointer pauses still at the end of a line-like stroke,
      // snap it cleanly into a straight line and let the user pivot the endpoint until release.
      const stillAnchor = quickShapeStillAnchorRef.current;
      const movedFromStill =
        !stillAnchor ||
        Math.hypot(native.clientX - stillAnchor.x, native.clientY - stillAnchor.y) >
          QUICK_SHAPE_STILL_PX;
      if (movedFromStill) {
        quickShapeStillAnchorRef.current = { x: native.clientX, y: native.clientY };
        if (quickShapeTimerRef.current !== null) {
          window.clearTimeout(quickShapeTimerRef.current);
        }
        const snapPointerId = active.pointerId;
        quickShapeTimerRef.current = window.setTimeout(() => {
          quickShapeTimerRef.current = null;
          const cur = activeStrokeRef.current;
          if (
            !cur ||
            cur.pointerId !== snapPointerId ||
            cur.quickShapeSnapped ||
            cur.straightAnchorIndex !== null
          ) {
            return;
          }
          if (!shouldSnapStrokeToLine(cur.points, lineArt.width, lineArt.height)) {
            return;
          }
          const startPt = cur.points[0];
          const endPt = cur.points[cur.points.length - 1];
          const snappedEnd = computeStraightLineEndpoint(
            startPt,
            endPt.x,
            endPt.y,
            lineArt.width,
            lineArt.height,
          );
          cur.quickShapeSnapped = true;
          cur.straightAnchorIndex = 0;
          clearPredictedStroke();
          cur.points = [
            startPt,
            {
              x: snappedEnd.x,
              y: snappedEnd.y,
              pressure: endPt.pressure,
              tilt: endPt.tilt,
              dtMs: 0,
              twist: endPt.twist,
              azimuth: endPt.azimuth,
            },
          ];
          cur.needsFullRedraw = true;
          if (strokeRafRef.current === null) {
            strokeRafRef.current = requestAnimationFrame(flushPendingStrokePoints);
          }
        }, QUICK_SHAPE_HOLD_MS);
      }

      if (added) {
        const speedPxPerSec = (batchDistPx / Math.max(4, batchDtMs)) * 1000;
        instrumentSound.updateStroke(speedPxPerSec, lastPressure, active.size);
        // Draw incremental segments synchronously inside the vsync-aligned pointermove
        // instead of deferring 1 full frame to requestAnimationFrame.
        if (strokeRafRef.current !== null) {
          cancelAnimationFrame(strokeRafRef.current);
          strokeRafRef.current = null;
        }
        flushPendingStrokePoints();
      }

      // Draw Apple Pencil / browser hardware-predicted 1-2 frame tip onto the ephemeral
      // predictCanvas overlay (dirty-rect cleared on the next pointermove / pointerup).
      clearPredictedStroke();
      if (
        active.tool !== StrokeTool.ERASER &&
        typeof native.getPredictedEvents === 'function' &&
        predictCtxRef.current
      ) {
        let predicted: PointerEvent[] = [];
        try {
          predicted = native.getPredictedEvents();
        } catch {
          predicted = [];
        }
        if (predicted && predicted.length > 0) {
          const predictCtx = predictCtxRef.current;
          const maxPred = Math.min(3, predicted.length);
          let prevPt = active.points[active.points.length - 1];
          let minX = prevPt.x * lineArt.width;
          let maxX = minX;
          let minY = prevPt.y * lineArt.height;
          let maxY = minY;
          let drewPredicted = false;
          let predSpeed = active.inkSpeed;
          const predRng = createSeededRng((active.seed ^ (active.points.length * 2654435761)) >>> 0);

          for (let i = 0; i < maxPred; i++) {
            const pev = predicted[i];
            const pCoords = clientToCanvas(pev.clientX, pev.clientY);
            if (!pCoords) break;
            const pnx = clamp(pCoords.nx, -0.02, 1.02);
            const pny = clamp(pCoords.ny, -0.02, 1.02);
            const px = pnx * lineArt.width;
            const py = pny * lineArt.height;
            const jumpPx = Math.hypot(px - prevPt.x * lineArt.width, py - prevPt.y * lineArt.height);
            if (jumpPx < 1.2) continue;
            if (jumpPx > 140) break;

            const { pressure, tilt, twist, azimuth } = extractPressureAndTilt(pev);
            const nextPt: StrokePointLike = {
              x: pnx,
              y: pny,
              pressure,
              tilt,
              dtMs: 8,
              twist,
              azimuth,
            };
            const nextSpeed =
              active.tool === StrokeTool.PEN
                ? advanceInkSpeed(predSpeed, prevPt, nextPt)
                : predSpeed;
            renderLiveSegmentToScratch(
              predictCtx,
              prevPt,
              nextPt,
              active.tool,
              active.color,
              active.size,
              lineArt.width,
              lineArt.height,
              predRng,
              predSpeed,
              nextSpeed,
            );
            predSpeed = nextSpeed;
            if (px < minX) minX = px;
            if (px > maxX) maxX = px;
            if (py < minY) minY = py;
            if (py > maxY) maxY = py;
            prevPt = nextPt;
            drewPredicted = true;
          }

          if (drewPredicted) {
            if (active.clipRegion && active.clipMaskCanvas) {
              maskCanvasToRegion(
                predictCtx,
                active.clipMaskCanvas,
                active.clipRegion,
                lineArt.width,
                lineArt.height,
              );
            }
            const pad = Math.ceil(
              getStrokePreviewDiameterPx(active.size, lineArt.width, active.tool, 1, 1) * 1.35 + 8,
            );
            const dx = Math.max(0, Math.floor(minX - pad));
            const dy = Math.max(0, Math.floor(minY - pad));
            const dw = Math.min(lineArt.width - dx, Math.ceil(maxX - minX + pad * 2));
            const dh = Math.min(lineArt.height - dy, Math.ceil(maxY - minY + pad * 2));
            if (dw > 0 && dh > 0) {
              predictDirtyRectRef.current = { x: dx, y: dy, w: dw, h: dh };
            }
          }
        }
      }
    };

    const finishPointer = (e: React.PointerEvent<HTMLDivElement>, cancelled: boolean) => {
      const native = e.nativeEvent;

      if (native.pointerType === 'touch') {
        suppressedTouchIdsRef.current.delete(native.pointerId);
        if (touchEyedropperPendingRef.current?.pointerId === native.pointerId) {
          clearTouchEyedropperTimer();
        }
      }

      if (native.pointerType === 'touch' && touchPointersRef.current.has(native.pointerId)) {
        const info = touchPointersRef.current.get(native.pointerId)!;
        const moveDist = Math.hypot(info.x - info.startX, info.y - info.startY);
        touchPointersRef.current.delete(native.pointerId);

        if (touchPointersRef.current.size !== 2) {
          pinchStartRef.current = null;
        } else if (pinchStartRef.current) {
          const [id0, id1] = pinchStartRef.current.pointerIds;
          if (!touchPointersRef.current.has(id0) || !touchPointersRef.current.has(id1)) {
            pinchStartRef.current = null;
          }
        }

        if (touchPointersRef.current.size === 0) {
          const now = performance.now();
          const duration = now - gestureStartTimeRef.current;
          if (!cancelled && !penInteraction.isPenActive()) {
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
            } else if (duration < 280 && moveDist < 20) {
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

      // Commit deferred single-finger touch Fill tap (only if not cancelled by pinch-to-zoom)
      if (pendingFillTapRef.current && pendingFillTapRef.current.pointerId === native.pointerId) {
        const pending = pendingFillTapRef.current;
        pendingFillTapRef.current = null;
        if (!cancelled && !wasMultiTouchRef.current && engineRef.current) {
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
        panDragRef.current = null;
        setIsPanning(false);
      }

      if (eyedropperPointerRef.current === native.pointerId) {
        eyedropperPointerRef.current = null;
        touchHoldEyedropperRef.current = false;
        try {
          if (e.currentTarget.hasPointerCapture(native.pointerId)) {
            e.currentTarget.releasePointerCapture(native.pointerId);
          }
        } catch {
          // Ignore synthetic pointer capture errors
        }
        const currentLoupe = loupeRef.current;
        if (!cancelled && currentLoupe) {
          onPickColor(currentLoupe.hex);
        }
        loupeRef.current = null;
        setLoupe(null);
        return;
      }

      // Commit freehand/trace stroke in ONE GPU drawImage call + persist Protobuf op
      const active = activeStrokeRef.current;
      const engine = engineRef.current;
      if (active && engine && active.pointerId === native.pointerId) {
        clearQuickShapeTimer();
        clearPredictedStroke();
        instrumentSound.endStroke();
        if (strokeRafRef.current !== null) {
          cancelAnimationFrame(strokeRafRef.current);
          strokeRafRef.current = null;
        }
        if (cancelled) {
          const wasEraser = active.tool === StrokeTool.ERASER;
          releaseMaskCanvas(active.clipMaskCanvas);
          activeStrokeRef.current = null;
          if (wasEraser) {
            engine.cancelLiveEraser();
          } else {
            engine.scratchCtx.clearRect(0, 0, engine.lineArt.width, engine.lineArt.height);
          }
          return;
        }

        // Catch up stabilized Pen/Pencil tip to the exact final raw lift coordinate
        if (
          !active.quickShapeSnapped &&
          active.straightAnchorIndex === null &&
          active.lastRawPoint &&
          (active.tool === StrokeTool.PEN || active.tool === StrokeTool.PENCIL)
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
        releaseMaskCanvas(active.clipMaskCanvas);
        activeStrokeRef.current = null;

        if (active.tool === StrokeTool.ERASER) {
          engine.finishLiveEraser();
        } else {
          // Instant GPU commit: stamp scratchCanvas onto paintCanvas once (zero re-render lag!)
          engine.commitLiveScratchStroke(active.tool, active.opacity);
        }

        const op = createStrokeOp({
          tool: active.tool,
          color: active.color,
          opacity: active.opacity,
          size: active.size,
          seed: active.seed,
          points: simplifyStrokePoints(active.points, active.tool),
          clipToRegion: didClipToRegion,
        });
        onCommitOperation(op);
      }
    };

    const stageClass = [
      'canvas-stage',
      replayProgress.active ? 'mode-replay' : '',
      eyedropperActive ? 'mode-eyedropper' : '',
      spacePressed || isPanning ? 'mode-pan' : '',
      showBrushCursor ? 'mode-brush-cursor' : '',
    ]
      .filter(Boolean)
      .join(' ');

    const zoomPercent = Math.round(view.scale * 100);
    const rotationDeg = Math.round((view.rotation * 180) / Math.PI);
    const isRotated = Math.abs(view.rotation) > 0.005;
    const brushCanvasDiameterPx = lineArt
      ? getStrokePreviewDiameterPx(brushSize, lineArt.width, freehandTool)
      : 0;
    const brushScreenDiameterPx = brushCanvasDiameterPx * view.scale;
    const isInkNibCursor = freehandTool === StrokeTool.PEN;
    const isEraserCursor = freehandTool === StrokeTool.ERASER;
    const cursorWidthPx = Math.max(2, brushScreenDiameterPx);
    const inkCanvasRx = Math.max(0.9, brushCanvasDiameterPx / 2);
    const inkCanvasRy = Math.max(0.55, inkCanvasRx * INK_NIB_ASPECT);
    const inkCursorRx = Math.max(1.2, inkCanvasRx * view.scale);
    const inkCursorRy = Math.max(0.7, inkCanvasRy * view.scale);
    const inkBaseDeg = ((INK_NIB_ANGLE + view.rotation) * 180) / Math.PI;
    const cursorFillColor = (() => {
      if (isEraserCursor) return 'rgba(255, 255, 255, 0.35)';
      const rgb = hexToRgb(color);
      return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${Math.max(0.08, Math.min(0.24, opacity * 0.2))})`;
    })();
    const lastCursorPos = brushCursorPosRef.current;
    const dpr = typeof window !== 'undefined' ? Math.max(1, window.devicePixelRatio || 1) : 1;
    const safeScale = Math.max(0.2, view.scale);
    // Keep the white paper backing ~1.5 physical pixels (1px on 1x displays) inside the canvas edge
    // so fractional zoom transforms never bleed a 1px white seam past painted canvas edges.
    const paperBgInset = (dpr >= 2 ? 0.75 : 1) / safeScale;
    const paperRadius = Math.min(8, 8 / Math.max(1, view.scale));
    const renderX = Math.abs(view.rotation) < 1e-4 ? Math.round(view.x * dpr) / dpr : view.x;
    const renderY = Math.abs(view.rotation) < 1e-4 ? Math.round(view.y * dpr) / dpr : view.y;

    return (
      <div
        ref={stageRef}
        className={stageClass}
        onContextMenu={(e) => e.preventDefault()}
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
        {loading && (
          <div
            className="stage-loading"
            role="status"
            onPointerDown={(e) => e.stopPropagation()}
          >
            <div className="spinner" />
            <span>{isBlankPage ? 'Preparing blank page...' : 'Preparing coloring sheet...'}</span>
            {slowLoad && (
              <>
                <span className="stage-loading-hint">
                  Still loading {artwork.sheetTitle || artwork.sheetId} ({artwork.sheetId})
                </span>
                {onOpenPages && (
                  <div className="stage-loading-actions">
                    <button
                      type="button"
                      className="stage-loading-btn"
                      onClick={onOpenPages}
                    >
                      Open Pages
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {loadError && (
          <div
            className="stage-loading"
            role="alert"
            onPointerDown={(e) => e.stopPropagation()}
          >
            <span>{loadError}</span>
            <div className="stage-loading-actions">
              <button
                type="button"
                className="stage-loading-btn primary"
                onClick={() => {
                  clearCachedLineArt(sheetCacheKey);
                  setLoadRetryCount((c) => c + 1);
                }}
              >
                Retry
              </button>
              {onOpenPages && (
                <button
                  type="button"
                  className="stage-loading-btn"
                  onClick={onOpenPages}
                >
                  Open Pages
                </button>
              )}
            </div>
          </div>
        )}

        {lineArt && !loading && (
          <div
            className="paper-transform"
            style={{
              width: lineArt.width,
              height: lineArt.height,
              transform: `translate3d(${renderX}px, ${renderY}px, 0) rotate(${view.rotation}rad) scale(${view.scale})`,
            }}
          >
            <div
              className="paper-frame"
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
                  zIndex: 1,
                  inset: paperBgInset,
                  borderRadius: Math.max(0, paperRadius - paperBgInset),
                }}
                aria-hidden="true"
              />

              {/* Layer A: Line art / Trace guide (composited on top so guide lines remain visible over paint) */}
              <canvas
                ref={lineCanvasRef}
                className="coloring-canvas canvas-layer"
                width={lineArt.width}
                height={lineArt.height}
                style={{
                  zIndex: 4,
                  opacity: isTraceMode ? effectiveGuideOpacity : 1,
                }}
                aria-hidden="true"
              />

              {/* Layer B: Committed paint (fills & strokes) */}
              <canvas
                ref={paintCanvasRef}
                className="coloring-canvas canvas-layer"
                width={lineArt.width}
                height={lineArt.height}
                style={{ zIndex: 2 }}
                aria-label={isBlankPage ? 'Blank drawing canvas' : `Coloring canvas for ${artwork.sheetTitle}`}
              />

              {/* Layer C: Active live stroke (GPU-composited at stroke opacity for locked 120fps Apple Pencil) */}
              <canvas
                ref={scratchCanvasRef}
                className="coloring-canvas canvas-layer scratch-canvas-layer"
                width={lineArt.width}
                height={lineArt.height}
                style={{ zIndex: 3 }}
                aria-hidden="true"
              />

              {/* Layer C2: Ephemeral hardware-predicted stroke tip (cleared every frame, never committed) */}
              <canvas
                ref={predictCanvasRef}
                className="coloring-canvas canvas-layer scratch-canvas-layer"
                width={lineArt.width}
                height={lineArt.height}
                style={{ zIndex: 3 }}
                aria-hidden="true"
              />
            </div>
          </div>
        )}

        {/* Off-main-thread render progress pill (only shown when rendering takes >140ms) */}
        {renderProgress.visible && !loading && (
          <div
            className="stage-render-progress"
            role={renderProgress.cancelled ? 'status' : 'progressbar'}
            aria-label={renderProgress.label}
            aria-valuemin={renderProgress.cancelled ? undefined : 0}
            aria-valuemax={renderProgress.cancelled ? undefined : Math.max(1, renderProgress.total)}
            aria-valuenow={
              renderProgress.cancelled
                ? undefined
                : Math.min(renderProgress.completed, renderProgress.total)
            }
            onPointerDown={(e) => e.stopPropagation()}
          >
            <div className="stage-render-progress-header">
              <span className="stage-render-progress-label">{renderProgress.label}</span>
              <span className="stage-render-progress-meta">
                {renderProgress.total > 0
                  ? `${Math.min(renderProgress.completed, renderProgress.total).toLocaleString()} / ${renderProgress.total.toLocaleString()} (${Math.min(
                      100,
                      Math.round((renderProgress.completed / renderProgress.total) * 100),
                    )}%)`
                  : 'Working...'}
              </span>
            </div>
            {!renderProgress.cancelled && (
              <div className="stage-render-progress-track">
                <div
                  className={`stage-render-progress-bar ${renderProgress.completed === 0 ? 'indeterminate' : ''}`}
                  style={{
                    width:
                      renderProgress.total > 0 && renderProgress.completed > 0
                        ? `${Math.max(4, Math.min(100, (renderProgress.completed / renderProgress.total) * 100))}%`
                        : undefined,
                  }}
                />
              </div>
            )}
            <div className="stage-render-progress-actions">
              {renderProgress.cancelled ? (
                <>
                  <button
                    type="button"
                    className="stage-render-btn primary"
                    onClick={handleResumeCancelledRender}
                  >
                    Resume
                  </button>
                  {onOpenPages && (
                    <button
                      type="button"
                      className="stage-render-btn"
                      onClick={onOpenPages}
                    >
                      Open Pages
                    </button>
                  )}
                </>
              ) : (
                <button
                  type="button"
                  className="stage-render-btn"
                  onClick={handleUserCancelRender}
                >
                  Cancel
                </button>
              )}
            </div>
          </div>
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
            onSeek={seekReplay}
            onTogglePlay={toggleReplayPlayback}
            onCycleSpeed={cycleReplaySpeed}
            onRestoreStep={handleRestoreReplayStep}
            onClose={stopReplay}
          />
        )}

        {/* Apple Pencil Only status indicator */}
        {pencilOnly && (
          <div className="pencil-badge active" aria-live="polite">
            <PenTool size={14} />
            <span>Pencil draws · Finger pans</span>
          </div>
        )}

        {/* Zoom Controls */}
        {lineArt && (
          <div className="zoom-pill" onPointerDown={(e) => e.stopPropagation()}>
            <button
              type="button"
              className="zoom-btn"
              onClick={() => zoomByFactor(1 / 1.25)}
              aria-label="Zoom out"
            >
              <Minus size={16} />
            </button>
            <button
              type="button"
              className="zoom-btn"
              onClick={() => fitToStage(lineArt)}
              aria-label="Fit page to screen"
              title="Reset zoom"
            >
              {zoomPercent}%
            </button>
            <button
              type="button"
              className="zoom-btn"
              onClick={() => zoomByFactor(1.25)}
              aria-label="Zoom in"
            >
              <Plus size={16} />
            </button>
            {isRotated && (
              <button
                type="button"
                className="zoom-btn"
                onClick={resetRotation}
                aria-label="Reset rotation to upright"
                title="Straighten page"
              >
                <RotateCcw size={13} />
                <span style={{ marginLeft: 3 }}>{rotationDeg}°</span>
              </button>
            )}
            <button
              type="button"
              className="zoom-btn"
              onClick={() => fitToStage(lineArt)}
              aria-label="Center page"
            >
              <Maximize2 size={15} />
            </button>
          </div>
        )}

        {/* Live Tool Cursor: pouring paint bucket in Fill mode, exact stroke ring in Draw/Erase mode */}
        {showBrushCursor && (
          <div
            ref={brushCursorRef}
            className="brush-cursor"
            style={{
              opacity: brushCursorVisibleRef.current && lastCursorPos ? 1 : 0,
              transform: lastCursorPos
                ? `translate3d(${lastCursorPos.x}px, ${lastCursorPos.y}px, 0)`
                : undefined,
            }}
            aria-hidden="true"
          >
            {isFillTool ? (
              <div className="fill-cursor">
                <svg
                  className="fill-cursor-svg"
                  viewBox="0 0 32 32"
                  width="32"
                  height="32"
                >
                  {/* Crisp white outer halo so arrow + drop read cleanly on both dark lines and white paper */}
                  <g
                    fill="none"
                    stroke="#FFFFFF"
                    strokeWidth="3.4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M2 2 L2 16.5 L5.8 13 L8.6 18.6 L11.1 17.3 L8.3 11.8 L13.4 11.8 Z" />
                    <path d="M20.5 11.5 C20.5 11.5 14 19.2 14 23.2 C14 26.8 16.9 29.6 20.5 29.6 C24.1 29.6 27 26.8 27 23.2 C27 19.2 20.5 11.5 20.5 11.5 Z" />
                  </g>
                  {/* Precision pointer arrow whose tip sits directly at the (0, 0) fill point */}
                  <path
                    d="M2 2 L2 16.5 L5.8 13 L8.6 18.6 L11.1 17.3 L8.3 11.8 L13.4 11.8 Z"
                    fill="#1C1C1E"
                    stroke="#FFFFFF"
                    strokeWidth="1.2"
                    strokeLinejoin="round"
                  />
                  {/* Live-colored glossy paint drop tucked beside the arrow */}
                  <path
                    d="M20.5 11.5 C20.5 11.5 14 19.2 14 23.2 C14 26.8 16.9 29.6 20.5 29.6 C24.1 29.6 27 26.8 27 23.2 C27 19.2 20.5 11.5 20.5 11.5 Z"
                    fill={color}
                    fillOpacity={Math.max(0.45, opacity)}
                    stroke="#1C1C1E"
                    strokeWidth="1.45"
                    strokeLinejoin="round"
                  />
                  {/* Glossy specular glint on the paint drop */}
                  <path
                    d="M17.5 21.8 C17.1 23.2 17.6 24.8 18.7 25.6"
                    fill="none"
                    stroke="rgba(255,255,255,0.72)"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                  />
                </svg>
              </div>
            ) : isInkNibCursor ? (
              <>
                <svg
                  className="brush-cursor-nib-svg"
                  width={Math.ceil(inkCursorRx * 2 + 8)}
                  height={Math.ceil(inkCursorRy * 2 + 8)}
                  viewBox={`${-(inkCursorRx + 4)} ${-(inkCursorRy + 4)} ${inkCursorRx * 2 + 8} ${inkCursorRy * 2 + 8}`}
                  style={{
                    transform: `translate(-50%, -50%) rotate(calc(${inkBaseDeg.toFixed(1)}deg + var(--nib-twist, 0deg)))`,
                  }}
                  aria-hidden="true"
                >
                  <ellipse
                    cx={0}
                    cy={0}
                    rx={inkCursorRx + 0.6}
                    ry={inkCursorRy + 0.6}
                    fill={cursorFillColor}
                    stroke="rgba(255, 255, 255, 0.92)"
                    strokeWidth={2.4}
                  />
                  <ellipse
                    cx={0}
                    cy={0}
                    rx={inkCursorRx + 0.6}
                    ry={inkCursorRy + 0.6}
                    fill="none"
                    stroke="rgba(28, 28, 30, 0.88)"
                    strokeWidth={1.2}
                  />
                </svg>
                {brushScreenDiameterPx >= 18 && <div className="brush-cursor-dot" />}
              </>
            ) : (
              <>
                <div
                  className={`brush-cursor-ring ${isEraserCursor ? 'eraser' : ''}`}
                  style={{
                    width: `${cursorWidthPx.toFixed(1)}px`,
                    height: `${cursorWidthPx.toFixed(1)}px`,
                    backgroundColor: cursorFillColor,
                    transform: 'translate(-50%, -50%)',
                  }}
                />
                {brushScreenDiameterPx >= 18 && <div className="brush-cursor-dot" />}
              </>
            )}
          </div>
        )}

        {/* Live Eyedropper Loupe (toolbar eyedropper or 1-finger touch-and-hold) */}
        {loupe && (
          <div
            className="eyedropper-loupe"
            style={{
              left: Math.max(40, loupe.x),
              top: Math.max(92, loupe.y),
              backgroundColor: loupe.hex,
            }}
          >
            <span>{loupe.hex}</span>
          </div>
        )}
      </div>
    );
  },
);

ColoringCanvas.displayName = 'ColoringCanvas';
