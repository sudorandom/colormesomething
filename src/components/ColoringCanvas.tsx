import React, { useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Maximize2, Minus, PenTool, Plus, Square } from 'lucide-react';
import {
  StrokeTool,
  type DrawingOperation,
  type SavedArtwork,
} from '../gen/coloring/v1/artwork_pb';
import { ArtworkEngine } from '../lib/artworkEngine';
import { clamp } from '../lib/color';
import { prepareLineArt, type PreparedLineArt } from '../lib/lineArt';
import { createFillOp, createStrokeOp } from '../lib/storage';
import { createSeededRng, renderLiveSegmentToScratch } from '../lib/strokeRenderer';

export type ColoringMode = 'fill' | 'freehand' | 'trace';

export interface ColoringCanvasHandle {
  exportPngDataUrl: (options?: { hideTraceGuide?: boolean }) => string | null;
  startReplay: () => void;
  stopReplay: () => void;
  resetView: () => void;
}

interface ColoringCanvasProps {
  artwork: SavedArtwork;
  sheetSvgUrl?: string;
  mode: ColoringMode;
  freehandTool: StrokeTool;
  color: string;
  opacity: number;
  brushSize: number; // normalized 0.008 .. 0.085
  guideOpacity: number; // 0 .. 0.85 for Trace mode
  guideVisible: boolean;
  eyedropperActive: boolean;
  pencilOnly: boolean;
  onCommitOperation: (op: DrawingOperation) => void;
  onPickColor: (hex: string) => void;
  onUndoGesture: () => void;
  onRedoGesture: () => void;
  onPenDetected: () => void;
  onReplayStateChange: (replaying: boolean) => void;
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
  points: { x: number; y: number; pressure: number; tilt: number }[];
}

interface GesturePoint {
  x: number;
  y: number;
  startX: number;
  startY: number;
  startTime: number;
}

const MIN_SCALE = 0.6;
const MAX_SCALE = 5.0;

export const ColoringCanvas = React.forwardRef<ColoringCanvasHandle, ColoringCanvasProps>(
  (
    {
      artwork,
      sheetSvgUrl,
      mode,
      freehandTool,
      color,
      opacity,
      brushSize,
      guideOpacity,
      guideVisible,
      eyedropperActive,
      pencilOnly,
      onCommitOperation,
      onPickColor,
      onUndoGesture,
      onRedoGesture,
      onPenDetected,
      onReplayStateChange,
    },
    ref,
  ) => {
    const stageRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);

    const engineRef = useRef<ArtworkEngine | null>(null);
    const [lineArt, setLineArt] = useState<PreparedLineArt | null>(null);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState<string | null>(null);

    // Viewport pan/zoom transform (CSS pixels inside stageRef)
    const [view, setView] = useState({ x: 0, y: 0, scale: 1 });
    const viewRef = useRef(view);
    viewRef.current = view;

    const [spacePressed, setSpacePressed] = useState(false);
    const [loupe, setLoupe] = useState<{ x: number; y: number; hex: string } | null>(null);

    // Replay state
    const [replayProgress, setReplayProgress] = useState<{
      active: boolean;
      step: number;
      total: number;
      speed: 1 | 2 | 4;
    }>({ active: false, step: 0, total: 0, speed: 1 });
    const replayTimerRef = useRef<number | null>(null);
    const replaySpeedRef = useRef<1 | 2 | 4>(1);

    // Active pointer & multi-touch gesture refs
    const activeStrokeRef = useRef<ActiveStrokeState | null>(null);
    const touchPointersRef = useRef<Map<number, GesturePoint>>(new Map());
    const maxTouchCountRef = useRef(0);
    const gestureStartTimeRef = useRef(0);
    const pinchStartRef = useRef<{
      dist: number;
      midX: number;
      midY: number;
      viewX: number;
      viewY: number;
      viewScale: number;
    } | null>(null);
    const panDragRef = useRef<{
      pointerId: number;
      startX: number;
      startY: number;
      viewX: number;
      viewY: number;
    } | null>(null);
    const eyedropperPointerRef = useRef<number | null>(null);
    const penSeenRef = useRef(false);

    // Compute fit-to-stage view transform
    const fitToStage = useCallback((art: PreparedLineArt) => {
      const stage = stageRef.current;
      if (!stage) return;
      const rect = stage.getBoundingClientRect();
      const pad = Math.min(rect.width, rect.height) < 520 ? 14 : 28;
      const availW = Math.max(120, rect.width - pad * 2);
      const availH = Math.max(120, rect.height - pad * 2);
      const scale = Math.min(availW / art.width, availH / art.height);
      const x = (rect.width - art.width * scale) * 0.5;
      const y = (rect.height - art.height * scale) * 0.5;
      setView({ x, y, scale });
    }, []);

    const isTraceMode = mode === 'trace';
    const effectiveGuideOpacity = guideVisible ? guideOpacity : 0;

    // Composite current engine state to the visible display canvas
    const redrawDisplay = useCallback(() => {
      const engine = engineRef.current;
      const canvas = canvasRef.current;
      if (!engine || !canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const active = activeStrokeRef.current;
      engine.compositeTo(
        ctx,
        active ? { opacity: active.opacity, tool: active.tool } : null,
        { traceMode: isTraceMode, guideOpacity: effectiveGuideOpacity },
      );
    }, [isTraceMode, effectiveGuideOpacity]);

    // Re-composite immediately when Trace mode or guide visibility/opacity changes
    useEffect(() => {
      redrawDisplay();
    }, [redrawDisplay]);

    // Load & rasterize line art when sheet changes
    useEffect(() => {
      let cancelled = false;
      setLoading(true);
      setLoadError(null);

      const cacheKey = artwork.customSheetSvg
        ? `custom:${artwork.id}:${artwork.customSheetSvg.length}`
        : `sheet:${artwork.sheetId}`;

      prepareLineArt(cacheKey, {
        svgUrl: artwork.customSheetSvg ? undefined : sheetSvgUrl,
        inlineSvg: artwork.customSheetSvg || undefined,
      })
        .then((prepared) => {
          if (cancelled) return;
          engineRef.current = new ArtworkEngine(prepared);
          setLineArt(prepared);
          setLoading(false);
          requestAnimationFrame(() => fitToStage(prepared));
        })
        .catch((err) => {
          if (cancelled) return;
          setLoadError(err instanceof Error ? err.message : 'Could not load coloring page');
          setLoading(false);
        });

      return () => {
        cancelled = true;
      };
    }, [artwork.id, artwork.sheetId, artwork.customSheetSvg, sheetSvgUrl, fitToStage]);

    // Refit cleanly on container resize (e.g. iPad orientation flip)
    useEffect(() => {
      if (!lineArt) return;
      const stage = stageRef.current;
      if (!stage) return;
      const ro = new ResizeObserver(() => {
        fitToStage(lineArt);
      });
      ro.observe(stage);
      return () => ro.disconnect();
    }, [lineArt, fitToStage]);

    // Replay operations whenever artwork ops or cursor changes (unless actively running timelapse replay)
    const lastArtworkIdRef = useRef<string>(artwork.id);
    const lastOpsRef = useRef(artwork.operations);

    useEffect(() => {
      const engine = engineRef.current;
      if (!engine || !lineArt || replayProgress.active) return;

      const artworkChanged = lastArtworkIdRef.current !== artwork.id;
      const opsTruncatedOrReplaced =
        artworkChanged ||
        artwork.operations.length < lastOpsRef.current.length ||
        (artwork.operations.length > 0 &&
          lastOpsRef.current.length > 0 &&
          artwork.operations[artwork.cursor - 1]?.id !== lastOpsRef.current[artwork.cursor - 1]?.id);

      if (opsTruncatedOrReplaced) {
        engine.invalidateCheckpointsFrom(Math.max(0, artwork.cursor));
      }

      engine.renderUpTo(artwork.operations, artwork.cursor, artworkChanged);
      redrawDisplay();

      lastArtworkIdRef.current = artwork.id;
      lastOpsRef.current = artwork.operations;
    }, [artwork.id, artwork.operations, artwork.cursor, lineArt, replayProgress.active, redrawDisplay]);

    // Stop replay cleanly
    const stopReplay = useCallback(() => {
      if (replayTimerRef.current !== null) {
        window.clearTimeout(replayTimerRef.current);
        replayTimerRef.current = null;
      }
      setReplayProgress((prev) => ({ ...prev, active: false }));
      onReplayStateChange(false);

      const engine = engineRef.current;
      if (engine) {
        engine.renderUpTo(artwork.operations, artwork.cursor, true);
        redrawDisplay();
      }
    }, [artwork.operations, artwork.cursor, onReplayStateChange, redrawDisplay]);

    // Start step-by-step replay of stored strokes & fills in exact order
    const startReplay = useCallback(() => {
      const engine = engineRef.current;
      const total = Math.min(artwork.cursor, artwork.operations.length);
      if (!engine || total === 0) return;

      if (replayTimerRef.current !== null) {
        window.clearTimeout(replayTimerRef.current);
      }

      engine.clear();
      redrawDisplay();
      onReplayStateChange(true);
      setReplayProgress({ active: true, step: 0, total, speed: replaySpeedRef.current });

      let idx = 0;
      const runNext = () => {
        if (idx >= total) {
          replayTimerRef.current = window.setTimeout(() => {
            setReplayProgress((prev) => ({ ...prev, active: false }));
            onReplayStateChange(false);
          }, 900);
          return;
        }
        engine.applyOperation(artwork.operations[idx]);
        redrawDisplay();
        idx++;
        setReplayProgress({
          active: true,
          step: idx,
          total,
          speed: replaySpeedRef.current,
        });
        const baseDelay = artwork.operations[idx - 1]?.action.case === 'fill' ? 280 : 180;
        const delay = Math.max(35, Math.round(baseDelay / replaySpeedRef.current));
        replayTimerRef.current = window.setTimeout(runNext, delay);
      };

      replayTimerRef.current = window.setTimeout(runNext, 250);
    }, [artwork.operations, artwork.cursor, onReplayStateChange, redrawDisplay]);

    useEffect(() => {
      return () => {
        if (replayTimerRef.current !== null) {
          window.clearTimeout(replayTimerRef.current);
        }
      };
    }, []);

    // Expose imperative handle for export & replay
    useImperativeHandle(
      ref,
      () => ({
        exportPngDataUrl: (options) => {
          const engine = engineRef.current;
          const canvas = canvasRef.current;
          if (!engine || !canvas) return null;
          if (isTraceMode && options?.hideTraceGuide) {
            const temp = document.createElement('canvas');
            temp.width = engine.lineArt.width;
            temp.height = engine.lineArt.height;
            const ctx = temp.getContext('2d');
            if (!ctx) return canvas.toDataURL('image/png');
            engine.compositeTo(ctx, null, { traceMode: true, guideOpacity: 0 });
            return temp.toDataURL('image/png');
          }
          return canvas.toDataURL('image/png');
        },
        startReplay,
        stopReplay,
        resetView: () => {
          if (lineArt) fitToStage(lineArt);
        },
      }),
      [isTraceMode, startReplay, stopReplay, lineArt, fitToStage],
    );

    // Spacebar pan on desktop
    useEffect(() => {
      const onKeyDown = (e: KeyboardEvent) => {
        if (e.code === 'Space' && !(e.target instanceof HTMLInputElement)) {
          e.preventDefault();
          setSpacePressed(true);
        }
      };
      const onKeyUp = (e: KeyboardEvent) => {
        if (e.code === 'Space') {
          setSpacePressed(false);
        }
      };
      window.addEventListener('keydown', onKeyDown);
      window.addEventListener('keyup', onKeyUp);
      return () => {
        window.removeEventListener('keydown', onKeyDown);
        window.removeEventListener('keyup', onKeyUp);
      };
    }, []);

    // Convert client screen coordinates -> canonical canvas pixel & normalized (0..1) coordinates
    const clientToCanvas = useCallback(
      (clientX: number, clientY: number) => {
        const stage = stageRef.current;
        if (!stage || !lineArt) return null;
        const rect = stage.getBoundingClientRect();
        const v = viewRef.current;
        const px = (clientX - rect.left - v.x) / v.scale;
        const py = (clientY - rect.top - v.y) / v.scale;
        return {
          px,
          py,
          nx: px / lineArt.width,
          ny: py / lineArt.height,
          inside: px >= 0 && px < lineArt.width && py >= 0 && py < lineArt.height,
        };
      },
      [lineArt],
    );

    const extractPressureAndTilt = (e: PointerEvent) => {
      if (e.pointerType === 'pen') {
        const pressure = e.pressure > 0 ? clamp(e.pressure, 0.08, 1) : 0.55;
        const tiltMag = Math.hypot(e.tiltX || 0, e.tiltY || 0);
        // Apple Pencil tilt ranges ~0° (vertical) to ~65° (shaded side)
        const tilt = clamp((tiltMag - 12) / 50, 0, 1);
        return { pressure, tilt };
      }
      if (e.pointerType === 'touch') {
        const pressure = e.pressure > 0 && e.pressure !== 0.5 ? clamp(e.pressure, 0.2, 1) : 0.65;
        return { pressure, tilt: 0 };
      }
      return { pressure: 0.65, tilt: 0 };
    };

    const zoomByFactor = useCallback(
      (factor: number, centerClientX?: number, centerClientY?: number) => {
        const stage = stageRef.current;
        if (!stage) return;
        const rect = stage.getBoundingClientRect();
        const cx = centerClientX !== undefined ? centerClientX - rect.left : rect.width * 0.5;
        const cy = centerClientY !== undefined ? centerClientY - rect.top : rect.height * 0.5;

        setView((v) => {
          const nextScale = clamp(v.scale * factor, MIN_SCALE, MAX_SCALE);
          const ratio = nextScale / v.scale;
          return {
            scale: nextScale,
            x: cx - (cx - v.x) * ratio,
            y: cy - (cy - v.y) * ratio,
          };
        });
      },
      [],
    );

    // Wheel zoom on desktop / trackpad pinch
    const handleWheel = useCallback(
      (e: React.WheelEvent) => {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
        zoomByFactor(factor, e.clientX, e.clientY);
      },
      [zoomByFactor],
    );

    // Cancel an in-progress accidental stroke (e.g. when a 2nd finger lands to pinch-zoom)
    const cancelActiveStroke = useCallback(() => {
      const engine = engineRef.current;
      if (activeStrokeRef.current && engine) {
        activeStrokeRef.current = null;
        engine.scratchCtx.clearRect(0, 0, engine.lineArt.width, engine.lineArt.height);
        redrawDisplay();
      }
    }, [redrawDisplay]);

    const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
      if (!lineArt || !engineRef.current || replayProgress.active) return;

      const native = e.nativeEvent;

      // Detect Apple Pencil / Stylus
      if (native.pointerType === 'pen' && !penSeenRef.current) {
        penSeenRef.current = true;
        onPenDetected();
      }

      // Track touch pointers for pinch-zoom, 2-finger pan, and 2/3-finger undo/redo taps
      if (native.pointerType === 'touch') {
        // Basic palm rejection: ignore huge flat palm contacts
        if (native.width > 52 || native.height > 52) {
          return;
        }

        const now = performance.now();
        if (touchPointersRef.current.size === 0) {
          maxTouchCountRef.current = 0;
          gestureStartTimeRef.current = now;
        }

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

        // Two or more fingers down -> switch cleanly into pinch-zoom / pan mode!
        if (touchPointersRef.current.size >= 2) {
          // If a finger just started a stroke < 160ms ago before 2nd finger landed, discard it cleanly
          if (
            activeStrokeRef.current &&
            activeStrokeRef.current.pointerType === 'touch' &&
            now - activeStrokeRef.current.startedAt < 180
          ) {
            cancelActiveStroke();
          }

          if (touchPointersRef.current.size === 2) {
            const pts = Array.from(touchPointersRef.current.values());
            const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
            const stageRect = stageRef.current!.getBoundingClientRect();
            const midX = (pts[0].x + pts[1].x) * 0.5 - stageRect.left;
            const midY = (pts[0].y + pts[1].y) * 0.5 - stageRect.top;
            pinchStartRef.current = {
              dist: Math.max(10, dist),
              midX,
              midY,
              viewX: viewRef.current.x,
              viewY: viewRef.current.y,
              viewScale: viewRef.current.scale,
            };
          }
          e.currentTarget.setPointerCapture(native.pointerId);
          return;
        }

        // Apple Pencil Only mode: single finger pans the paper cleanly instead of drawing!
        if (pencilOnly && !eyedropperActive) {
          panDragRef.current = {
            pointerId: native.pointerId,
            startX: native.clientX,
            startY: native.clientY,
            viewX: viewRef.current.x,
            viewY: viewRef.current.y,
          };
          e.currentTarget.setPointerCapture(native.pointerId);
          return;
        }
      }

      // Desktop pan via Space+drag or middle mouse button
      if (native.button === 1 || spacePressed) {
        panDragRef.current = {
          pointerId: native.pointerId,
          startX: native.clientX,
          startY: native.clientY,
          viewX: viewRef.current.x,
          viewY: viewRef.current.y,
        };
        e.currentTarget.setPointerCapture(native.pointerId);
        return;
      }

      // Ignore right click
      if (native.pointerType === 'mouse' && native.button !== 0) return;

      const coords = clientToCanvas(native.clientX, native.clientY);
      if (!coords) return;

      // Eyedropper mode: sample live color with magnifying loupe
      if (eyedropperActive) {
        if (!coords.inside) return;
        eyedropperPointerRef.current = native.pointerId;
        e.currentTarget.setPointerCapture(native.pointerId);
        const sampled = engineRef.current.sampleColorAt(coords.px, coords.py);
        setLoupe({ x: native.clientX, y: native.clientY, hex: sampled });
        return;
      }

      if (!coords.inside) return;

      // FILL MODE: tap inside a region to flood-fill up to the black outlines
      if (mode === 'fill') {
        const op = createFillOp({
          x: clamp(coords.nx, 0, 1),
          y: clamp(coords.ny, 0, 1),
          color,
          opacity,
        });
        const applied = engineRef.current.applyOperation(op);
        if (applied) {
          redrawDisplay();
          onCommitOperation(op);
        }
        return;
      }

      // FREEHAND MODE: make real marks on the page (can color outside the lines!)
      e.currentTarget.setPointerCapture(native.pointerId);
      const { pressure, tilt } = extractPressureAndTilt(native);
      const seed = (Math.floor(Math.random() * 0xffffffff) >>> 0) || 1;
      const rng = createSeededRng(seed);
      const firstPt = {
        x: clamp(coords.nx, 0, 1),
        y: clamp(coords.ny, 0, 1),
        pressure,
        tilt,
      };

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
        points: [firstPt],
      };

      redrawDisplay();
    };

    const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
      const native = e.nativeEvent;

      // Update tracked touch pointers for pinch-zoom & pan
      if (native.pointerType === 'touch' && touchPointersRef.current.has(native.pointerId)) {
        const existing = touchPointersRef.current.get(native.pointerId)!;
        existing.x = native.clientX;
        existing.y = native.clientY;

        if (touchPointersRef.current.size === 2 && pinchStartRef.current && stageRef.current) {
          const pts = Array.from(touchPointersRef.current.values());
          const dist = Math.max(10, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y));
          const stageRect = stageRef.current.getBoundingClientRect();
          const midX = (pts[0].x + pts[1].x) * 0.5 - stageRect.left;
          const midY = (pts[0].y + pts[1].y) * 0.5 - stageRect.top;

          const start = pinchStartRef.current;
          const nextScale = clamp(start.viewScale * (dist / start.dist), MIN_SCALE, MAX_SCALE);
          const ratio = nextScale / start.viewScale;
          const nextX = midX - (start.midX - start.viewX) * ratio;
          const nextY = midY - (start.midY - start.viewY) * ratio;

          setView({ x: nextX, y: nextY, scale: nextScale });
          return;
        }
      }

      // Single-finger / Spacebar pan drag
      if (panDragRef.current && panDragRef.current.pointerId === native.pointerId) {
        const dx = native.clientX - panDragRef.current.startX;
        const dy = native.clientY - panDragRef.current.startY;
        setView((v) => ({
          ...v,
          x: panDragRef.current!.viewX + dx,
          y: panDragRef.current!.viewY + dy,
        }));
        return;
      }

      // Live Eyedropper loupe
      if (eyedropperPointerRef.current === native.pointerId && engineRef.current) {
        const coords = clientToCanvas(native.clientX, native.clientY);
        if (coords && coords.inside) {
          const sampled = engineRef.current.sampleColorAt(coords.px, coords.py);
          setLoupe({ x: native.clientX, y: native.clientY, hex: sampled });
        }
        return;
      }

      // Active Freehand stroke: leverage getCoalescedEvents() for silky 120Hz Apple Pencil lines
      const active = activeStrokeRef.current;
      const engine = engineRef.current;
      if (!active || !engine || !lineArt || active.pointerId !== native.pointerId) return;

      const events: PointerEvent[] =
        typeof native.getCoalescedEvents === 'function'
          ? native.getCoalescedEvents()
          : [native];
      const list = events.length > 0 ? events : [native];

      let drewAny = false;
      for (const ev of list) {
        const coords = clientToCanvas(ev.clientX, ev.clientY);
        if (!coords) continue;

        const nx = clamp(coords.nx, -0.02, 1.02);
        const ny = clamp(coords.ny, -0.02, 1.02);
        const prev = active.points[active.points.length - 1];

        // Skip redundant micro-jitter points < 1.5px apart to keep protobuf op logs lean
        const distPx = Math.hypot((nx - prev.x) * lineArt.width, (ny - prev.y) * lineArt.height);
        if (distPx < 1.5) continue;

        const { pressure, tilt } = extractPressureAndTilt(ev);
        const nextPt = { x: nx, y: ny, pressure, tilt };
        active.points.push(nextPt);

        renderLiveSegmentToScratch(
          engine.scratchCtx,
          prev,
          nextPt,
          active.tool,
          active.color,
          active.size,
          lineArt.width,
          lineArt.height,
          active.rng,
        );
        drewAny = true;
      }

      if (drewAny) {
        redrawDisplay();
      }
    };

    const finishPointer = (e: React.PointerEvent<HTMLDivElement>, cancelled: boolean) => {
      const native = e.nativeEvent;

      // Handle touch pointer release + 2-finger Undo / 3-finger Redo quick tap gestures
      if (native.pointerType === 'touch' && touchPointersRef.current.has(native.pointerId)) {
        const info = touchPointersRef.current.get(native.pointerId)!;
        const moveDist = Math.hypot(info.x - info.startX, info.y - info.startY);
        touchPointersRef.current.delete(native.pointerId);

        if (touchPointersRef.current.size < 2) {
          pinchStartRef.current = null;
        }

        if (touchPointersRef.current.size === 0 && !cancelled) {
          const duration = performance.now() - gestureStartTimeRef.current;
          if (duration < 280 && moveDist < 20) {
            if (maxTouchCountRef.current === 2) {
              onUndoGesture();
            } else if (maxTouchCountRef.current === 3) {
              onRedoGesture();
            }
          }
          maxTouchCountRef.current = 0;
        }
      }

      if (panDragRef.current && panDragRef.current.pointerId === native.pointerId) {
        panDragRef.current = null;
      }

      // Commit eyedropper sample
      if (eyedropperPointerRef.current === native.pointerId) {
        eyedropperPointerRef.current = null;
        if (!cancelled && loupe) {
          onPickColor(loupe.hex);
        }
        setLoupe(null);
        return;
      }

      // Commit freehand stroke as a Protobuf StrokeOperation
      const active = activeStrokeRef.current;
      const engine = engineRef.current;
      if (active && engine && active.pointerId === native.pointerId) {
        activeStrokeRef.current = null;
        if (cancelled) {
          engine.scratchCtx.clearRect(0, 0, engine.lineArt.width, engine.lineArt.height);
          redrawDisplay();
          return;
        }

        const op = createStrokeOp({
          tool: active.tool,
          color: active.color,
          opacity: active.opacity,
          size: active.size,
          seed: active.seed,
          points: active.points,
        });

        // Commit deterministically through the exact same replay path so live == replay
        engine.applyOperation(op);
        engine.scratchCtx.clearRect(0, 0, engine.lineArt.width, engine.lineArt.height);
        redrawDisplay();
        onCommitOperation(op);
      }
    };

    const stageClass = [
      'canvas-stage',
      eyedropperActive ? 'mode-eyedropper' : '',
      spacePressed ? 'mode-pan' : '',
    ]
      .filter(Boolean)
      .join(' ');

    const zoomPercent = Math.round(view.scale * 100);

    return (
      <div
        ref={stageRef}
        className={stageClass}
        onWheel={handleWheel}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={(e) => finishPointer(e, false)}
        onPointerCancel={(e) => finishPointer(e, true)}
      >
        {loading && (
          <div className="stage-loading" role="status">
            <div className="spinner" />
            <span>Preparing coloring sheet...</span>
          </div>
        )}

        {loadError && (
          <div className="stage-loading" role="alert">
            <span>{loadError}</span>
          </div>
        )}

        {lineArt && !loading && (
          <div
            className="paper-transform"
            style={{
              width: lineArt.width,
              height: lineArt.height,
              transform: `translate3d(${view.x}px, ${view.y}px, 0) scale(${view.scale})`,
            }}
          >
            <div className="paper-frame" style={{ width: lineArt.width, height: lineArt.height }}>
              <canvas
                ref={canvasRef}
                className="coloring-canvas"
                width={lineArt.width}
                height={lineArt.height}
                aria-label={`Coloring canvas for ${artwork.sheetTitle}`}
              />
            </div>
          </div>
        )}

        {/* Replay Overlay Bar */}
        {replayProgress.active && (
          <div className="replay-hud" onPointerDown={(e) => e.stopPropagation()}>
            <span>
              Replaying step {replayProgress.step} / {replayProgress.total}
            </span>
            <button
              type="button"
              className="replay-hud-btn"
              onClick={() => {
                const next: 1 | 2 | 4 =
                  replaySpeedRef.current === 1 ? 2 : replaySpeedRef.current === 2 ? 4 : 1;
                replaySpeedRef.current = next;
                setReplayProgress((prev) => ({ ...prev, speed: next }));
              }}
            >
              {replayProgress.speed}x
            </button>
            <button type="button" className="replay-hud-btn" onClick={stopReplay}>
              <Square size={13} fill="currentColor" />
              Stop
            </button>
          </div>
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

        {/* Live Eyedropper Loupe */}
        {loupe && (
          <div
            className="eyedropper-loupe"
            style={{
              left: loupe.x,
              top: loupe.y,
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
