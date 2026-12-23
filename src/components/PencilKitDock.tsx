import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  GripHorizontal,
  GripVertical,
  PenTool,
  Plus,
  Redo2,
  Undo2,
} from 'lucide-react';
import { StrokeTool } from '../gen/coloring/v1/artwork_pb';
import type { ConcreteStrokeTool } from '../lib/brushes/runtimeRegistry';
import { normalizeHex } from '../lib/color';
import { getColorName, peekColorName } from '../lib/colorNames';
import { reorderDockToolSlots, type DockToolSlotItem } from '../lib/dockTools';
import { useI18n } from '../lib/i18n';
import { instrumentSound } from '../lib/soundEffects';
import {
  BrushToolArtwork,
  getBrushUiMeta,
  PaintBucketArtwork,
  RulerToolArtwork,
} from './brushes/uiRegistry';
import {
  computeQuickColorArcLayout,
  QuickColorArc,
  resolveQuickColorArcT,
  sampleQuickShadeColor,
  type QuickColorArcLayout,
} from './QuickColorArc';
import {
  buildQuickRecentToolSlots,
  computeQuickToolArcLayout,
  QuickToolArc,
  resolveQuickToolArcIndex,
  type QuickToolArcLayout,
  type QuickToolItem,
} from './QuickToolArc';
import {
  buildQuickEraserActions,
  QuickEraserArc,
  type QuickEraserAction,
} from './QuickEraserArc';
import {
  penInteraction,
  shouldIgnoreControlTouch,
  shouldTakeControlPointer,
} from '../lib/pencilInteraction';
import {
  anchorFromDockRect,
  computeClampedDockRect,
  computeCrossOrientationPressure,
  computeDockFlickVelocity,
  computeFlickEdgeAnchor,
  DEFAULT_DOCK_ANCHOR,
  detectDockEdgeForDrag,
  getSafeBounds,
  getViewportProbeElement,
  isPointerInOppositeAxisZone,
  orientationForEdge,
  readViewportRect,
  ZERO_DOCK_PRESSURE,
  type ClampedDockRect,
  type DockAnchor,
  type DockEdge,
  type DockEdgePressure,
  type PointerTrailSample,
  type ViewportRect,
} from '../lib/dockLayout';

export type DockToolId = 'fill' | 'pencil' | 'pen' | 'marker' | 'crayon' | 'eraser';

interface PencilKitDockProps {
  activeTool: DockToolId;
  activeBrush: ConcreteStrokeTool;
  toolSlots?: readonly DockToolSlotItem[];
  activeSlotId?: string | null;
  canAddTool?: boolean;
  rulerVisible?: boolean;
  color: string;
  recentColors?: readonly string[];
  opacity: number;
  colorPickerOpen: boolean;
  brushPickerOpen: boolean;
  eyedropperActive: boolean;
  collapsed: boolean;
  dockAnchor: DockAnchor;
  canUndo: boolean;
  canRedo: boolean;
  canClearPage?: boolean;
  pencilOnly?: boolean;
  isSummoned?: boolean;
  dismissArcsSeq?: number;
  onDismissPopovers?: () => void;
  onDismissSummoned?: () => void;
  onChangeDockAnchor: (next: DockAnchor) => void;
  onDockRectChange?: (rect: ClampedDockRect) => void;
  onSelectTool: (tool: DockToolId) => void;
  onSelectSlot?: (slotId: string, options?: { preserveArcs?: boolean }) => void;
  onTapActiveSlot?: (slotId: string) => void;
  onReorderSlots?: (nextSlots: DockToolSlotItem[]) => void;
  onToggleRuler?: () => void;
  onTapActiveTool: (tool: DockToolId) => void;
  onOpenBrushPicker: () => void;
  onOpenColorMixer: () => void;
  onQuickSelectColor?: (hex: string) => void;
  onSelectEraserPreset?: (size: number) => void;
  onClearPage?: () => void;
  recentTools?: readonly QuickToolItem[];
  onQuickSelectTool?: (item: QuickToolItem) => void;
  onToggleCollapsed: () => void;
  onUndo: () => void;
  onRedo: () => void;
}

const FillBucketToolSvg: React.FC<{
  color: string;
  opacity: number;
  selected: boolean;
  edge: DockEdge;
}> = ({ color, opacity, selected, edge }) => {
  if (edge === 'top') {
    /* Counter-rotate the top dock's 180deg flip so gravity always pulls downward */
    return (
      <svg viewBox="0 0 44 88" className="pk-tool-svg" aria-hidden="true">
        <defs>
          <linearGradient id="pk-bucket-grad-top" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="var(--pk-tool-barrel-lo)" />
            <stop offset="35%" stopColor="var(--pk-tool-barrel-hi)" />
            <stop offset="72%" stopColor="var(--pk-tool-barrel-mid)" />
            <stop offset="100%" stopColor="var(--pk-tool-barrel-lo)" />
          </linearGradient>
        </defs>
        <g transform="rotate(180 22 44)">
          {/* Pouring paint stream (visible only when tipped/selected) */}
          <g className={`pk-bucket-pour ${selected ? 'visible' : ''}`}>
            <path
              d="M11.5 46 C9.8 52 10.6 59 12.2 65.5 C13.1 69 11.8 72.5 13.8 75.5 C15.2 77.6 18 76.8 18.2 74 C18.4 70 16.9 66.2 18 61.5 C19.2 56.2 21.6 51.5 23.6 47.5 Z"
              fill={color}
              fillOpacity={Math.max(0.45, opacity)}
              stroke="var(--pk-tool-stroke)"
              strokeWidth="1.35"
              strokeLinejoin="round"
            />
            <path
              d="M13.8 51 C13.2 56 14.1 61 14.8 66"
              fill="none"
              stroke="var(--pk-tool-sheen)"
              strokeWidth="1.8"
              strokeLinecap="round"
            />
            <circle
              cx="15.8"
              cy="82"
              r="2.5"
              fill={color}
              fillOpacity={Math.max(0.45, opacity)}
              stroke="var(--pk-tool-stroke)"
              strokeWidth="1.2"
            />
          </g>
          {/* Tilted paint bucket when resting; tips upside-down pouring when selected */}
          <g
            className="pk-bucket-body"
            style={{
              transformOrigin: '22px 38px',
              transform: selected
                ? 'translate(2px, -2px) rotate(-152deg)'
                : 'translate(1px, 34px) rotate(-14deg)',
            }}
          >
            <PaintBucketArtwork color={color} opacity={opacity} gradId="pk-bucket-grad-top" />
          </g>
        </g>
      </svg>
    );
  }

  const isVerticalEdge = edge === 'left' || edge === 'right';
  const mirrorHorizontal = edge === 'left';

  return (
    <svg
      viewBox={isVerticalEdge ? '0 14 44 46' : '0 0 44 88'}
      className="pk-tool-svg"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="pk-bucket-grad" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stopColor="var(--pk-tool-barrel-lo)" />
          <stop offset="35%" stopColor="var(--pk-tool-barrel-hi)" />
          <stop offset="72%" stopColor="var(--pk-tool-barrel-mid)" />
          <stop offset="100%" stopColor="var(--pk-tool-barrel-lo)" />
        </linearGradient>
      </defs>
      <g transform={mirrorHorizontal ? 'translate(44, 0) scale(-1, 1)' : undefined}>
        {/* Falling paint drop (appears when tipped/selected) */}
        <g className={`pk-bucket-pour ${selected ? 'visible' : ''}`}>
          <path
            d="M9.5 31 C9.5 31 4.5 38 4.5 42 C4.5 45.2 6.8 47.5 9.5 47.5 C12.2 47.5 14.5 45.2 14.5 42 C14.5 38 9.5 31 9.5 31 Z"
            fill={color}
            fillOpacity={Math.max(0.45, opacity)}
            stroke="var(--pk-tool-stroke)"
            strokeWidth="1.4"
          />
          <circle cx="8.1" cy="41.5" r="1.2" fill="var(--pk-tool-sheen)" />
        </g>
        {/* Slightly tilted brimming paint bucket at rest; tips further inward when selected */}
        <g
          className="pk-bucket-body"
          style={{
            transformOrigin: '22px 38px',
            transform: selected
              ? isVerticalEdge
                ? 'translate(3px, 1px) rotate(-36deg)'
                : 'translate(2px, -3px) rotate(-36deg)'
              : isVerticalEdge
                ? 'translate(1px, 2px) rotate(-14deg)'
                : 'translate(1px, 4px) rotate(-14deg)',
          }}
        >
          <PaintBucketArtwork color={color} opacity={opacity} gradId="pk-bucket-grad" />
        </g>
      </g>
    </svg>
  );
};

const EraserToolSvg: React.FC = () => (
  <svg viewBox="0 0 40 120" className="pk-tool-svg" aria-hidden="true">
    <defs>
      <linearGradient id="pk-eraser-grad" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stopColor="var(--pk-tool-barrel-lo)" />
        <stop offset="32%" stopColor="var(--pk-tool-barrel-hi)" />
        <stop offset="68%" stopColor="var(--pk-tool-barrel-mid)" />
        <stop offset="100%" stopColor="var(--pk-tool-barrel-lo)" />
      </linearGradient>
    </defs>
    {/* Soft pink rubber tip */}
    <path
      d="M11 16 C11 10.5 14.5 8 20 8 C25.5 8 29 10.5 29 16 L29 29 L11 29 Z"
      fill="var(--pk-tool-eraser-tip)"
      stroke="var(--pk-tool-stroke)"
      strokeWidth="1.4"
      strokeLinejoin="round"
    />
    {/* Crisp full-length sleeve extending past bottom clip edge */}
    <rect
      x="11"
      y="29"
      width="18"
      height="95"
      fill="url(#pk-eraser-grad)"
      stroke="var(--pk-tool-stroke)"
      strokeWidth="1.4"
    />
    {/* Classic collar band */}
    <rect x="11.7" y="29.8" width="16.6" height="7" fill="var(--pk-tool-eraser-band)" />
    <rect x="14" y="13" width="3" height="12" rx="1.5" fill="var(--pk-tool-sheen)" />
  </svg>
);

const RulerToolSvg: React.FC<{ active: boolean }> = ({ active }) => (
  <svg viewBox="0 0 44 120" className="pk-tool-svg" aria-hidden="true">
    <RulerToolArtwork active={active} />
  </svg>
);

export function strokeToolToDockId(tool: StrokeTool): DockToolId {
  if (tool === StrokeTool.PENCIL) return 'pencil';
  if (tool === StrokeTool.PEN) return 'pen';
  if (tool === StrokeTool.CRAYON) return 'crayon';
  if (tool === StrokeTool.ERASER) return 'eraser';
  return 'marker';
}

export const PencilKitDock: React.FC<PencilKitDockProps> = ({
  activeTool,
  activeBrush,
  toolSlots,
  activeSlotId = null,
  canAddTool = true,
  rulerVisible = false,
  color,
  recentColors = [],
  opacity,
  colorPickerOpen,
  brushPickerOpen,
  eyedropperActive,
  collapsed,
  dockAnchor,
  canUndo,
  canRedo,
  canClearPage = false,
  pencilOnly = false,
  isSummoned = false,
  dismissArcsSeq = 0,
  onDismissPopovers,
  onDismissSummoned,
  onChangeDockAnchor,
  onDockRectChange,
  onSelectTool,
  onSelectSlot,
  onTapActiveSlot,
  onReorderSlots,
  onToggleRuler,
  onTapActiveTool,
  onOpenBrushPicker,
  onOpenColorMixer,
  onQuickSelectColor,
  onSelectEraserPreset,
  onClearPage,
  recentTools,
  onQuickSelectTool,
  onToggleCollapsed,
  onUndo,
  onRedo,
}) => {
  const { t } = useI18n();
  const normalizedColor = normalizeHex(color);
  const [lastPrimaryIsFill, setLastPrimaryIsFill] = useState<boolean>(activeTool === 'fill');
  const [toolPopSeq, setToolPopSeq] = useState(0);
  const prevToolSigRef = useRef<string>(`${activeTool}:${activeBrush}:${activeSlotId ?? ''}`);
  useEffect(() => {
    if (activeTool === 'fill') {
      setLastPrimaryIsFill(true);
    } else if (activeTool !== 'eraser') {
      setLastPrimaryIsFill(false);
    }
    const sig = `${activeTool}:${activeBrush}:${activeSlotId ?? ''}`;
    if (prevToolSigRef.current !== sig) {
      prevToolSigRef.current = sig;
      setToolPopSeq((seq) => seq + 1);
    }
  }, [activeTool, activeBrush, activeSlotId]);

  const [quickArcLayout, setQuickArcLayout] = useState<QuickColorArcLayout | null>(null);
  const [quickArcBaseColor, setQuickArcBaseColor] = useState<string | null>(null);
  const [quickArcSourceKey, setQuickArcSourceKey] = useState<string | null>(null);
  const [quickArcT, setQuickArcT] = useState<number | null>(null);
  const quickArcHoldTimerRef = useRef<number | null>(null);
  const quickArcPointerIdRef = useRef<number | null>(null);
  const quickArcStartPosRef = useRef<{ x: number; y: number } | null>(null);
  const quickArcOpenedByHoldRef = useRef(false);
  const quickArcOpenedByDragRef = useRef(false);
  const quickArcSuppressClickUntilRef = useRef(0);
  const quickArcTRef = useRef<number | null>(null);
  const quickArcTickBucketRef = useRef<number | null>(null);
  const quickArcLayoutRef = useRef<QuickColorArcLayout | null>(null);
  quickArcLayoutRef.current = quickArcLayout;
  const quickArcBaseColorRef = useRef<string | null>(null);
  quickArcBaseColorRef.current = quickArcBaseColor;
  const wheelListenersCleanupRef = useRef<(() => void) | null>(null);
  const normalizedColorRef = useRef(normalizedColor);
  normalizedColorRef.current = normalizedColor;
  const wheelBtnRef = useRef<HTMLButtonElement | null>(null);
  const [reorderingSlot, setReorderingSlot] = useState<{
    slotId: string;
    originIdx: number;
    targetIdx: number;
    offsetPx: number;
    slotPitchPx: number;
  } | null>(null);
  const toolSlotsRef = useRef<readonly DockToolSlotItem[] | undefined>(toolSlots);
  toolSlotsRef.current = toolSlots;
  const onReorderSlotsRef = useRef(onReorderSlots);
  onReorderSlotsRef.current = onReorderSlots;
  const dockRecentSwatches = useMemo(
    () => recentColors.slice(0, 4).map((hex) => normalizeHex(hex)),
    [recentColors],
  );

  const [quickToolArcLayout, setQuickToolArcLayout] = useState<QuickToolArcLayout | null>(null);
  const [quickToolArcIdx, setQuickToolArcIdx] = useState<number | null>(null);
  const quickToolHoldTimerRef = useRef<number | null>(null);
  const quickToolPointerIdRef = useRef<number | null>(null);
  const quickToolStartPosRef = useRef<{ x: number; y: number } | null>(null);
  const quickToolOpenedByHoldRef = useRef(false);
  const quickToolOpenedByDragRef = useRef(false);
  const quickToolSuppressClickUntilRef = useRef(0);
  const quickToolIdxRef = useRef<number | null>(null);
  const quickToolLayoutRef = useRef<QuickToolArcLayout | null>(null);
  quickToolLayoutRef.current = quickToolArcLayout;
  const toolArcListenersCleanupRef = useRef<(() => void) | null>(null);

  const onDismissPopoversRef = useRef(onDismissPopovers);
  onDismissPopoversRef.current = onDismissPopovers;

  const quickEraserActions = useMemo(() => buildQuickEraserActions(), []);
  const quickEraserActionsRef = useRef(quickEraserActions);
  quickEraserActionsRef.current = quickEraserActions;
  const canClearPageRef = useRef(canClearPage);
  canClearPageRef.current = canClearPage;
  const [quickEraserArcLayout, setQuickEraserArcLayout] = useState<QuickToolArcLayout | null>(null);
  const [quickEraserArcIdx, setQuickEraserArcIdx] = useState<number | null>(null);
  const quickEraserHoldTimerRef = useRef<number | null>(null);
  const quickEraserPointerIdRef = useRef<number | null>(null);
  const quickEraserStartPosRef = useRef<{ x: number; y: number } | null>(null);
  const quickEraserOpenedByHoldRef = useRef(false);
  const quickEraserOpenedByDragRef = useRef(false);
  const quickEraserSuppressClickUntilRef = useRef(0);
  const quickEraserIdxRef = useRef<number | null>(null);
  const quickEraserLayoutRef = useRef<QuickToolArcLayout | null>(null);
  quickEraserLayoutRef.current = quickEraserArcLayout;
  const eraserArcListenersCleanupRef = useRef<(() => void) | null>(null);

  const quickToolSlots = useMemo(() => {
    const activeQuick: QuickToolItem | { kind: 'eraser' } =
      activeTool === 'eraser'
        ? { kind: 'eraser' }
        : activeTool === 'fill'
          ? { kind: 'fill' }
          : { kind: 'brush', tool: activeBrush };
    return buildQuickRecentToolSlots(recentTools ?? [], activeQuick, 4);
  }, [recentTools, activeTool, activeBrush]);
  const quickToolSlotsRef = useRef(quickToolSlots);
  quickToolSlotsRef.current = quickToolSlots;

  const dockRef = useRef<HTMLDivElement>(null);
  const collapseBtnRef = useRef<HTMLButtonElement>(null);
  const lastExpandedSizeRef = useRef<{
    horizontal: { width: number; height: number };
    vertical: { width: number; height: number };
  }>({
    horizontal: { width: 468, height: 66 },
    vertical: { width: 66, height: 456 },
  });
  const collapseTailOffsetRef = useRef<{ rightFromBtnCx: number; bottomFromBtnCy: number }>({
    rightFromBtnCx: 29,
    bottomFromBtnCy: 27,
  });
  const [viewport, setViewport] = useState<ViewportRect>(() => readViewportRect());
  const [measuredSize, setMeasuredSize] = useState<{ width: number; height: number }>(() =>
    collapsed
      ? { width: 52, height: 52 }
      : dockAnchor.orientation === 'vertical'
        ? { width: 66, height: 456 }
        : { width: 468, height: 66 },
  );

  // Live pixel drag state (1:1 locked to the exact point the user grabbed, zero center jump!)
  const [liveDragPos, setLiveDragPos] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
    edge: DockEdge;
    orientation: 'horizontal' | 'vertical';
    pressEdge: DockEdge | null;
    pressRatio: number;
  } | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [flickGlideMs, setFlickGlideMs] = useState<number | null>(null);
  const flickHandoffRaf1Ref = useRef<number | null>(null);
  const flickHandoffRaf2Ref = useRef<number | null>(null);
  const flickGlideTimerRef = useRef<number | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    pointerType: string;
    startX: number;
    startY: number;
    startedAt: number;
    offsetX: number;
    offsetY: number;
    grabRatioAlongMain: number;
    width: number;
    height: number;
    moved: boolean;
    justFlipped: boolean;
    liveEdge: DockEdge;
    lastLeft: number;
    lastTop: number;
    wallPush: DockEdgePressure;
    lastFlipAt: number;
    lastFlipX: number;
    lastFlipY: number;
    suppressProximityFlip: boolean;
    trail: PointerTrailSample[];
  } | null>(null);
  const suppressClickRef = useRef(false);
  const summonSwipeCleanupRef = useRef<(() => void) | null>(null);
  const summonSwipeSuppressClickUntilRef = useRef(0);

  const clearSummonSwipeListeners = useCallback(() => {
    summonSwipeCleanupRef.current?.();
    summonSwipeCleanupRef.current = null;
  }, []);

  const clearFlickGlide = useCallback(() => {
    if (flickHandoffRaf1Ref.current !== null) {
      window.cancelAnimationFrame(flickHandoffRaf1Ref.current);
      flickHandoffRaf1Ref.current = null;
    }
    if (flickHandoffRaf2Ref.current !== null) {
      window.cancelAnimationFrame(flickHandoffRaf2Ref.current);
      flickHandoffRaf2Ref.current = null;
    }
    if (flickGlideTimerRef.current !== null) {
      window.clearTimeout(flickGlideTimerRef.current);
      flickGlideTimerRef.current = null;
    }
    setFlickGlideMs(null);
  }, []);

  useEffect(
    () => () => {
      clearSummonSwipeListeners();
      clearFlickGlide();
    },
    [clearSummonSwipeListeners, clearFlickGlide],
  );

  useEffect(() => {
    if (!isSummoned) {
      clearSummonSwipeListeners();
    }
  }, [isSummoned, clearSummonSwipeListeners]);

  const launchDockFlick = useCallback(
    (params: {
      startLeft: number;
      startTop: number;
      width: number;
      height: number;
      currentOrientation: 'horizontal' | 'vertical';
      vx: number;
      vy: number;
      speed: number;
      vp: ViewportRect;
    }) => {
      const { startLeft, startTop, width, height, currentOrientation, vx, vy, speed, vp } = params;
      clearFlickGlide();
      const centerX = startLeft + width / 2;
      const centerY = startTop + height / 2;
      const flickAnchor = computeFlickEdgeAnchor({
        centerX,
        centerY,
        vx,
        vy,
        vp,
        horizontalSize: lastExpandedSizeRef.current.horizontal,
        verticalSize: lastExpandedSizeRef.current.vertical,
        collapsed,
      });

      const commitGlide = (fromLeft: number, fromTop: number, targetW: number, targetH: number) => {
        const targetRect = computeClampedDockRect(flickAnchor, targetW, targetH, vp);
        const travelDist = Math.hypot(targetRect.left - fromLeft, targetRect.top - fromTop);
        const glideMs = Math.round(
          Math.min(340, Math.max(180, (travelDist / Math.max(0.8, speed)) * 0.55)),
        );
        setFlickGlideMs(glideMs);
        flickGlideTimerRef.current = window.setTimeout(() => {
          flickGlideTimerRef.current = null;
          setFlickGlideMs(null);
        }, glideMs + 50);
        setIsDragging(false);
        setLiveDragPos(null);
        onChangeDockAnchor(flickAnchor);
      };

      if (!collapsed && flickAnchor.orientation !== currentOrientation) {
        const { minX, maxX, minY, maxY } = getSafeBounds(vp);
        const est = lastExpandedSizeRef.current[flickAnchor.orientation];
        const targetW = Math.min(est.width, Math.max(66, maxX - minX));
        const targetH = Math.min(est.height, Math.max(66, maxY - minY));
        const pivotLeft = Math.min(
          Math.max(centerX - targetW / 2, minX),
          Math.max(minX, maxX - targetW),
        );
        const pivotTop = Math.min(
          Math.max(centerY - targetH / 2, minY),
          Math.max(minY, maxY - targetH),
        );
        // Pivot around the release center on Frame 1 without transitioning, then glide cleanly to the hit edge.
        setIsDragging(true);
        setMeasuredSize({ width: targetW, height: targetH });
        setLiveDragPos({
          left: pivotLeft,
          top: pivotTop,
          width: targetW,
          height: targetH,
          edge: flickAnchor.edge,
          orientation: flickAnchor.orientation,
          pressEdge: null,
          pressRatio: 0,
        });
        flickHandoffRaf1Ref.current = window.requestAnimationFrame(() => {
          flickHandoffRaf1Ref.current = null;
          flickHandoffRaf2Ref.current = window.requestAnimationFrame(() => {
            flickHandoffRaf2Ref.current = null;
            commitGlide(pivotLeft, pivotTop, targetW, targetH);
          });
        });
        return;
      }

      commitGlide(startLeft, startTop, width, height);
    },
    [clearFlickGlide, collapsed, onChangeDockAnchor],
  );

  const startSummonButtonSwipeWatch = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      if (!isSummoned) return;
      const target = e.target as HTMLElement | null;
      if (!target?.closest('.pk-mini-btn, .pk-collapse-btn')) return;
      clearSummonSwipeListeners();
      const pointerId = e.pointerId;
      const startX = e.clientX;
      const startY = e.clientY;
      const startedAt = performance.now();
      const onMove = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        const dist = Math.hypot(dx, dy);
        const elapsed = Math.max(16, performance.now() - startedAt);
        if (dist >= 28 && elapsed <= 220 && dist / elapsed >= 0.45) {
          summonSwipeSuppressClickUntilRef.current = performance.now() + 400;
          clearSummonSwipeListeners();
          const vp = readViewportRect();
          if (vp.width <= 680) {
            onDismissSummoned?.();
            return;
          }
          const rect = dockRef.current?.getBoundingClientRect();
          if (!rect || rect.width <= 0 || rect.height <= 0) {
            onDismissSummoned?.();
            return;
          }
          launchDockFlick({
            startLeft: rect.left,
            startTop: rect.top,
            width: rect.width,
            height: rect.height,
            currentOrientation: dockAnchor.orientation,
            vx: dx / elapsed,
            vy: dy / elapsed,
            speed: dist / elapsed,
            vp,
          });
        }
      };
      const onEnd = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        clearSummonSwipeListeners();
      };
      window.addEventListener('pointermove', onMove, { passive: true });
      window.addEventListener('pointerup', onEnd);
      window.addEventListener('pointercancel', onEnd);
      summonSwipeCleanupRef.current = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onEnd);
        window.removeEventListener('pointercancel', onEnd);
      };
    },
    [isSummoned, onDismissSummoned, clearSummonSwipeListeners, dockAnchor.orientation, launchDockFlick],
  );

  const clearQuickToolTimer = useCallback(() => {
    if (quickToolHoldTimerRef.current !== null) {
      window.clearTimeout(quickToolHoldTimerRef.current);
      quickToolHoldTimerRef.current = null;
    }
  }, []);

  const detachToolArcListeners = useCallback(() => {
    toolArcListenersCleanupRef.current?.();
    toolArcListenersCleanupRef.current = null;
  }, []);

  const closeQuickToolArc = useCallback(() => {
    clearQuickToolTimer();
    detachToolArcListeners();
    quickToolPointerIdRef.current = null;
    quickToolStartPosRef.current = null;
    quickToolOpenedByHoldRef.current = false;
    quickToolOpenedByDragRef.current = false;
    quickToolIdxRef.current = null;
    quickToolLayoutRef.current = null;
    setQuickToolArcIdx(null);
    setQuickToolArcLayout(null);
  }, [clearQuickToolTimer, detachToolArcListeners]);

  useEffect(
    () => () => {
      clearQuickToolTimer();
      detachToolArcListeners();
    },
    [clearQuickToolTimer, detachToolArcListeners],
  );

  const clearQuickArcTimer = useCallback(() => {
    if (quickArcHoldTimerRef.current !== null) {
      window.clearTimeout(quickArcHoldTimerRef.current);
      quickArcHoldTimerRef.current = null;
    }
  }, []);

  const detachWheelListeners = useCallback(() => {
    wheelListenersCleanupRef.current?.();
    wheelListenersCleanupRef.current = null;
  }, []);

  const closeQuickArc = useCallback(() => {
    clearQuickArcTimer();
    detachWheelListeners();
    quickArcPointerIdRef.current = null;
    quickArcStartPosRef.current = null;
    quickArcOpenedByHoldRef.current = false;
    quickArcOpenedByDragRef.current = false;
    quickArcTRef.current = null;
    quickArcTickBucketRef.current = null;
    quickArcLayoutRef.current = null;
    quickArcBaseColorRef.current = null;
    setQuickArcT(null);
    setQuickArcBaseColor(null);
    setQuickArcSourceKey(null);
    setQuickArcLayout(null);
  }, [clearQuickArcTimer, detachWheelListeners]);

  const clearQuickEraserTimer = useCallback(() => {
    if (quickEraserHoldTimerRef.current !== null) {
      window.clearTimeout(quickEraserHoldTimerRef.current);
      quickEraserHoldTimerRef.current = null;
    }
  }, []);

  const detachEraserArcListeners = useCallback(() => {
    eraserArcListenersCleanupRef.current?.();
    eraserArcListenersCleanupRef.current = null;
  }, []);

  const closeQuickEraserArc = useCallback(() => {
    clearQuickEraserTimer();
    detachEraserArcListeners();
    quickEraserPointerIdRef.current = null;
    quickEraserStartPosRef.current = null;
    quickEraserOpenedByHoldRef.current = false;
    quickEraserOpenedByDragRef.current = false;
    quickEraserIdxRef.current = null;
    quickEraserLayoutRef.current = null;
    setQuickEraserArcIdx(null);
    setQuickEraserArcLayout(null);
  }, [clearQuickEraserTimer, detachEraserArcListeners]);

  useEffect(
    () => () => {
      clearQuickEraserTimer();
      detachEraserArcListeners();
    },
    [clearQuickEraserTimer, detachEraserArcListeners],
  );

  useEffect(() => {
    if (colorPickerOpen || brushPickerOpen || collapsed) {
      closeQuickArc();
      closeQuickToolArc();
      closeQuickEraserArc();
    }
  }, [
    colorPickerOpen,
    brushPickerOpen,
    collapsed,
    closeQuickArc,
    closeQuickToolArc,
    closeQuickEraserArc,
  ]);

  const prevDismissArcsSeqRef = useRef(dismissArcsSeq);
  useEffect(() => {
    if (dismissArcsSeq !== prevDismissArcsSeqRef.current) {
      prevDismissArcsSeqRef.current = dismissArcsSeq;
      closeQuickArc();
      closeQuickToolArc();
      closeQuickEraserArc();
    }
  }, [dismissArcsSeq, closeQuickArc, closeQuickToolArc, closeQuickEraserArc]);

  useEffect(() => {
    if (!quickArcLayout && !quickToolArcLayout && !quickEraserArcLayout) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        closeQuickArc();
        closeQuickToolArc();
        closeQuickEraserArc();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    quickArcLayout,
    quickToolArcLayout,
    quickEraserArcLayout,
    closeQuickArc,
    closeQuickToolArc,
    closeQuickEraserArc,
  ]);

  useEffect(
    () => () => {
      clearQuickArcTimer();
      detachWheelListeners();
    },
    [clearQuickArcTimer, detachWheelListeners],
  );

  const handleSelectQuickArcColor = useCallback(
    (hex: string) => {
      onQuickSelectColor?.(hex);
      closeQuickArc();
    },
    [onQuickSelectColor, closeQuickArc],
  );
  const handleSelectQuickArcColorRef = useRef(handleSelectQuickArcColor);
  handleSelectQuickArcColorRef.current = handleSelectQuickArcColor;

  const isCompactPhone = viewport.width <= 680;
  const resolvedAnchor = isCompactPhone ? DEFAULT_DOCK_ANCHOR : dockAnchor;
  const effectiveEdge = liveDragPos?.edge ?? resolvedAnchor.edge;
  const effectiveOrientation = liveDragPos?.orientation ?? resolvedAnchor.orientation;
  const isVertical = effectiveOrientation === 'vertical';

  const updateQuickArcT = useCallback((nextT: number | null) => {
    quickArcTRef.current = nextT;
    setQuickArcT(nextT);
    const bucket = nextT === null ? null : Math.round(nextT * 10);
    if (bucket !== quickArcTickBucketRef.current) {
      quickArcTickBucketRef.current = bucket;
      if (bucket !== null) {
        instrumentSound.playQuickColorTickSound(bucket, 11);
      }
    }
  }, []);

  const handleSelectQuickToolItem = useCallback(
    (item: QuickToolItem) => {
      onQuickSelectTool?.(item);
      closeQuickToolArc();
    },
    [onQuickSelectTool, closeQuickToolArc],
  );
  const handleSelectQuickToolItemRef = useRef(handleSelectQuickToolItem);
  handleSelectQuickToolItemRef.current = handleSelectQuickToolItem;

  const updateQuickToolArcIdx = useCallback((nextIdx: number | null) => {
    const prevIdx = quickToolIdxRef.current;
    quickToolIdxRef.current = nextIdx;
    setQuickToolArcIdx(nextIdx);
    if (nextIdx !== prevIdx && nextIdx !== null) {
      instrumentSound.playQuickColorTickSound(nextIdx, Math.max(2, quickToolSlotsRef.current.length));
    }
  }, []);

  const openQuickToolArc = useCallback(
    (
      anchorBtn: HTMLElement | null,
      mode: 'hold' | 'drag',
      clientX?: number,
      clientY?: number,
    ) => {
      if (quickToolLayoutRef.current) return;
      onDismissPopoversRef.current?.();
      closeQuickArc();
      closeQuickEraserArc();
      const rect = anchorBtn?.getBoundingClientRect();
      if (!rect) return;
      const vp = readViewportRect();
      const layout = computeQuickToolArcLayout({
        anchorX: rect.left + rect.width / 2,
        anchorY: rect.top + rect.height / 2,
        edge: effectiveEdge,
        viewportWidth: vp.width,
        viewportHeight: vp.height,
      });
      quickToolOpenedByHoldRef.current = true;
      quickToolOpenedByDragRef.current = mode === 'drag';
      quickToolSuppressClickUntilRef.current = performance.now() + 450;
      quickToolLayoutRef.current = layout;
      quickToolIdxRef.current = null;
      setQuickToolArcLayout(layout);
      instrumentSound.playMenuClickSound(1.22);

      if (clientX !== undefined && clientY !== undefined) {
        updateQuickToolArcIdx(
          resolveQuickToolArcIndex(clientX, clientY, layout, quickToolSlotsRef.current.length, 22),
        );
      } else {
        setQuickToolArcIdx(null);
      }
    },
    [closeQuickArc, effectiveEdge, updateQuickToolArcIdx],
  );

  const handleToolArcPointerDown = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (
        shouldIgnoreControlTouch({
          pencilOnly,
          pointerType: e.pointerType,
          width: e.width,
          height: e.height,
          penActive: penInteraction.isPenActive(),
          lastPenUpAt: penInteraction.getLastPenUpAt(),
          now: performance.now(),
        })
      ) {
        return;
      }

      detachToolArcListeners();
      quickToolOpenedByHoldRef.current = false;
      quickToolOpenedByDragRef.current = false;
      quickToolSuppressClickUntilRef.current = 0;
      quickToolPointerIdRef.current = e.pointerId;
      quickToolStartPosRef.current = { x: e.clientX, y: e.clientY };
      clearQuickToolTimer();

      const btn = e.currentTarget;
      try {
        btn.setPointerCapture(e.pointerId);
      } catch {
        // Ignore synthetic pointer capture errors
      }

      const onWindowMove = (moveEvent: PointerEvent) => {
        if (quickToolPointerIdRef.current !== moveEvent.pointerId) return;
        const activeLayout = quickToolLayoutRef.current;
        if (!activeLayout) {
          const start = quickToolStartPosRef.current;
          if (start && Math.hypot(moveEvent.clientX - start.x, moveEvent.clientY - start.y) >= 7) {
            clearQuickToolTimer();
            openQuickToolArc(btn, 'drag', moveEvent.clientX, moveEvent.clientY);
          }
          return;
        }
        const nextIdx = resolveQuickToolArcIndex(
          moveEvent.clientX,
          moveEvent.clientY,
          activeLayout,
          quickToolSlotsRef.current.length,
          22,
        );
        updateQuickToolArcIdx(nextIdx);
      };

      const finishToolPointer = (upEvent: PointerEvent, cancelled: boolean) => {
        if (quickToolPointerIdRef.current !== upEvent.pointerId) return;
        clearQuickToolTimer();
        detachToolArcListeners();
        quickToolPointerIdRef.current = null;
        quickToolStartPosRef.current = null;
        try {
          if (btn.hasPointerCapture(upEvent.pointerId)) {
            btn.releasePointerCapture(upEvent.pointerId);
          }
        } catch {
          // Ignore synthetic pointer capture errors
        }
        const activeLayout = quickToolLayoutRef.current;
        if (!activeLayout) return;
        quickToolSuppressClickUntilRef.current = performance.now() + 450;
        if (cancelled) {
          closeQuickToolArc();
          return;
        }
        const resolvedAtUp = resolveQuickToolArcIndex(
          upEvent.clientX,
          upEvent.clientY,
          activeLayout,
          quickToolSlotsRef.current.length,
          22,
        );
        const finalIdx = resolvedAtUp !== null ? resolvedAtUp : quickToolIdxRef.current;
        if (finalIdx !== null && quickToolSlotsRef.current[finalIdx]) {
          handleSelectQuickToolItemRef.current(quickToolSlotsRef.current[finalIdx]);
          return;
        }
        if (quickToolOpenedByDragRef.current) {
          closeQuickToolArc();
        }
      };

      const onWindowUp = (upEvent: PointerEvent) => finishToolPointer(upEvent, false);
      const onWindowCancel = (cancelEvent: PointerEvent) => finishToolPointer(cancelEvent, true);

      window.addEventListener('pointermove', onWindowMove);
      window.addEventListener('pointerup', onWindowUp);
      window.addEventListener('pointercancel', onWindowCancel);
      toolArcListenersCleanupRef.current = () => {
        window.removeEventListener('pointermove', onWindowMove);
        window.removeEventListener('pointerup', onWindowUp);
        window.removeEventListener('pointercancel', onWindowCancel);
      };

      quickToolHoldTimerRef.current = window.setTimeout(() => {
        quickToolHoldTimerRef.current = null;
        if (quickToolPointerIdRef.current !== e.pointerId) return;
        openQuickToolArc(btn, 'hold');
      }, 220);
    },
    [
      pencilOnly,
      clearQuickToolTimer,
      detachToolArcListeners,
      openQuickToolArc,
      updateQuickToolArcIdx,
      closeQuickToolArc,
    ],
  );

  const openQuickArc = useCallback(
    (
      anchorBtn: HTMLElement | null,
      baseHex: string,
      sourceKey: string,
      mode: 'hold' | 'drag',
      clientX?: number,
      clientY?: number,
    ) => {
      if (quickArcLayoutRef.current) return;
      onDismissPopoversRef.current?.();
      closeQuickToolArc();
      closeQuickEraserArc();
      const rect = anchorBtn?.getBoundingClientRect();
      if (!rect) return;
      const normBase = normalizeHex(baseHex);
      const vp = readViewportRect();
      const layout = computeQuickColorArcLayout({
        anchorX: rect.left + rect.width / 2,
        anchorY: rect.top + rect.height / 2,
        edge: effectiveEdge,
        viewportWidth: vp.width,
        viewportHeight: vp.height,
      });
      quickArcOpenedByHoldRef.current = true;
      quickArcOpenedByDragRef.current = mode === 'drag';
      quickArcSuppressClickUntilRef.current = performance.now() + 450;
      quickArcLayoutRef.current = layout;
      quickArcBaseColorRef.current = normBase;
      quickArcTRef.current = null;
      quickArcTickBucketRef.current = null;
      setQuickArcBaseColor(normBase);
      setQuickArcSourceKey(sourceKey);
      setQuickArcLayout(layout);
      instrumentSound.playMenuClickSound(1.22);

      if (clientX !== undefined && clientY !== undefined) {
        updateQuickArcT(resolveQuickColorArcT(clientX, clientY, layout, 22));
      } else {
        setQuickArcT(null);
      }
    },
    [closeQuickToolArc, closeQuickEraserArc, effectiveEdge, updateQuickArcT],
  );

  const startQuickColorArcPointer = useCallback(
    (
      e: React.PointerEvent<HTMLButtonElement>,
      baseHex: string,
      sourceKey: string,
      onActivateBeforeOpen?: () => void,
      reorderSlotId?: string,
    ) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (
        shouldIgnoreControlTouch({
          pencilOnly,
          pointerType: e.pointerType,
          width: e.width,
          height: e.height,
          penActive: penInteraction.isPenActive(),
          lastPenUpAt: penInteraction.getLastPenUpAt(),
          now: performance.now(),
        })
      ) {
        return;
      }

      detachWheelListeners();
      quickArcOpenedByHoldRef.current = false;
      quickArcOpenedByDragRef.current = false;
      quickArcSuppressClickUntilRef.current = 0;
      quickArcPointerIdRef.current = e.pointerId;
      quickArcStartPosRef.current = { x: e.clientX, y: e.clientY };
      clearQuickArcTimer();

      const btn = e.currentTarget;
      const normBase = normalizeHex(baseHex);
      let isReordering = false;
      let reorderStartMain = isVertical ? e.clientY : e.clientX;
      let reorderOriginIdx = -1;
      let reorderTargetIdx = -1;
      let reorderSlotPitch = isVertical ? 36 : 38;
      let reorderSlotMids: number[] = [];
      let reorderMinOffset = -200;
      let reorderMaxOffset = 200;
      try {
        btn.setPointerCapture(e.pointerId);
      } catch {
        // Ignore synthetic pointer capture errors
      }

      const updateReorderForMain = (curMain: number) => {
        if (!reorderSlotId || reorderOriginIdx < 0) return;
        const clampedOffset = Math.max(
          reorderMinOffset,
          Math.min(reorderMaxOffset, curMain - reorderStartMain),
        );
        const draggedCenter = reorderSlotMids[reorderOriginIdx] + clampedOffset;
        let nextTargetIdx = reorderOriginIdx;
        if (draggedCenter < reorderSlotMids[reorderOriginIdx]) {
          for (let i = reorderOriginIdx - 1; i >= 0; i--) {
            if (draggedCenter < reorderSlotMids[i]) {
              nextTargetIdx = i;
            }
          }
        } else if (draggedCenter > reorderSlotMids[reorderOriginIdx]) {
          for (let i = reorderOriginIdx + 1; i < reorderSlotMids.length; i++) {
            if (draggedCenter > reorderSlotMids[i]) {
              nextTargetIdx = i;
            }
          }
        }
        if (nextTargetIdx !== reorderTargetIdx) {
          reorderTargetIdx = nextTargetIdx;
          instrumentSound.playQuickColorTickSound(nextTargetIdx, reorderSlotMids.length);
        }
        setReorderingSlot({
          slotId: reorderSlotId,
          originIdx: reorderOriginIdx,
          targetIdx: reorderTargetIdx,
          offsetPx: clampedOffset,
          slotPitchPx: reorderSlotPitch,
        });
      };

      const beginSlotReorder = (anchorMain: number, curMain: number): boolean => {
        const slots = toolSlotsRef.current;
        if (!reorderSlotId || !onReorderSlotsRef.current || !slots || slots.length <= 1) {
          return false;
        }
        const slotButtons = Array.from(
          dockRef.current?.querySelectorAll<HTMLElement>('[data-slot-id]') ?? [],
        );
        const originIdx = slots.findIndex((s) => s.id === reorderSlotId);
        if (originIdx < 0 || slotButtons.length !== slots.length) return false;

        clearQuickArcTimer();
        // Dismiss any open radial shade arc visuals without detaching our active pointer listeners
        if (quickArcLayoutRef.current) {
          quickArcOpenedByHoldRef.current = false;
          quickArcOpenedByDragRef.current = false;
          quickArcTRef.current = null;
          quickArcTickBucketRef.current = null;
          quickArcLayoutRef.current = null;
          quickArcBaseColorRef.current = null;
          setQuickArcT(null);
          setQuickArcBaseColor(null);
          setQuickArcSourceKey(null);
          setQuickArcLayout(null);
        }

        isReordering = true;
        reorderOriginIdx = originIdx;
        reorderTargetIdx = originIdx;
        reorderStartMain = anchorMain;
        reorderSlotMids = slotButtons.map((el) => {
          const r = el.getBoundingClientRect();
          return isVertical ? r.top + r.height * 0.5 : r.left + r.width * 0.5;
        });
        reorderSlotPitch =
          reorderSlotMids.length >= 2
            ? Math.abs(reorderSlotMids[1] - reorderSlotMids[0])
            : isVertical
              ? 36
              : 38;
        reorderMinOffset = reorderSlotMids[0] - reorderSlotMids[originIdx] - 12;
        reorderMaxOffset =
          reorderSlotMids[reorderSlotMids.length - 1] - reorderSlotMids[originIdx] + 12;
        instrumentSound.playMenuClickSound(1.12);
        updateReorderForMain(curMain);
        return true;
      };

      const onWindowMove = (moveEvent: PointerEvent) => {
        if (quickArcPointerIdRef.current !== moveEvent.pointerId) return;

        if (isReordering && reorderSlotId && reorderOriginIdx >= 0) {
          const curMain = isVertical ? moveEvent.clientY : moveEvent.clientX;
          updateReorderForMain(curMain);
          return;
        }

        const activeLayout = quickArcLayoutRef.current;
        if (!activeLayout) {
          const start = quickArcStartPosRef.current;
          if (start) {
            const dx = moveEvent.clientX - start.x;
            const dy = moveEvent.clientY - start.y;
            const dMain = isVertical ? dy : dx;
            const dCross = isVertical ? dx : dy;
            const canReorder =
              Boolean(reorderSlotId) &&
              Boolean(onReorderSlotsRef.current) &&
              (toolSlotsRef.current?.length ?? 0) > 1;
            if (canReorder && Math.abs(dMain) >= 18 && Math.abs(dMain) > Math.abs(dCross) * 1.25) {
              const anchorMain = isVertical ? start.y : start.x;
              const curMain = isVertical ? moveEvent.clientY : moveEvent.clientX;
              if (beginSlotReorder(anchorMain, curMain)) {
                return;
              }
            }
            const dragOpenThreshold = moveEvent.pointerType === 'pen' ? 14 : 7;
            if (
              Math.hypot(dx, dy) >= dragOpenThreshold &&
              (!canReorder || Math.abs(dCross) >= 6 || Math.abs(dMain) < 18)
            ) {
              if (!canReorder || Math.abs(dCross) >= Math.abs(dMain) * 0.8) {
                clearQuickArcTimer();
                onActivateBeforeOpen?.();
                openQuickArc(btn, normBase, sourceKey, 'drag', moveEvent.clientX, moveEvent.clientY);
              }
            }
          }
          return;
        }

        const nextT = resolveQuickColorArcT(moveEvent.clientX, moveEvent.clientY, activeLayout, 22);
        if (nextT === null && reorderSlotId && onReorderSlotsRef.current && (toolSlotsRef.current?.length ?? 0) > 1) {
          const distFromCenter = Math.hypot(
            moveEvent.clientX - activeLayout.cx,
            moveEvent.clientY - activeLayout.cy,
          );
          const start = quickArcStartPosRef.current;
          const dMain = start
            ? isVertical
              ? moveEvent.clientY - start.y
              : moveEvent.clientX - start.x
            : 0;
          const dCross = start
            ? isVertical
              ? moveEvent.clientX - start.x
              : moveEvent.clientY - start.y
            : 0;
          const outsideOuterRim = distFromCenter > activeLayout.radius + 26;
          const draggedAlongDock = Math.abs(dMain) >= 22 && Math.abs(dCross) <= 48;
          if (outsideOuterRim || draggedAlongDock) {
            const anchorMain = start
              ? isVertical
                ? start.y
                : start.x
              : isVertical
                ? activeLayout.cy
                : activeLayout.cx;
            const curMain = isVertical ? moveEvent.clientY : moveEvent.clientX;
            if (beginSlotReorder(anchorMain, curMain)) {
              return;
            }
          }
        }
        updateQuickArcT(nextT);
      };

      const finishWheelPointer = (upEvent: PointerEvent, cancelled: boolean) => {
        if (quickArcPointerIdRef.current !== upEvent.pointerId) return;
        clearQuickArcTimer();
        detachWheelListeners();
        quickArcPointerIdRef.current = null;
        quickArcStartPosRef.current = null;
        try {
          if (btn.hasPointerCapture(upEvent.pointerId)) {
            btn.releasePointerCapture(upEvent.pointerId);
          }
        } catch {
          // Ignore synthetic pointer capture errors
        }
        if (isReordering) {
          isReordering = false;
          const slots = toolSlotsRef.current;
          if (
            !cancelled &&
            reorderSlotId &&
            slots &&
            reorderOriginIdx >= 0 &&
            reorderTargetIdx >= 0 &&
            reorderTargetIdx !== reorderOriginIdx
          ) {
            onReorderSlotsRef.current?.(
              reorderDockToolSlots(slots, reorderSlotId, reorderTargetIdx),
            );
          }
          setReorderingSlot(null);
          quickArcSuppressClickUntilRef.current = performance.now() + 450;
          return;
        }
        const activeLayout = quickArcLayoutRef.current;
        if (!activeLayout) return;
        quickArcSuppressClickUntilRef.current = performance.now() + 450;
        if (cancelled) {
          closeQuickArc();
          return;
        }
        const resolvedAtUp = resolveQuickColorArcT(
          upEvent.clientX,
          upEvent.clientY,
          activeLayout,
          22,
        );
        const finalT = resolvedAtUp !== null ? resolvedAtUp : quickArcTRef.current;
        if (finalT !== null) {
          handleSelectQuickArcColorRef.current(
            sampleQuickShadeColor(quickArcBaseColorRef.current ?? normBase, finalT),
          );
          return;
        }
        // If dragged open and released back in the cancel deadzone, close cleanly;
        // if opened via stationary hold without dragging, leave open for tap/drag.
        if (quickArcOpenedByDragRef.current) {
          closeQuickArc();
        }
      };

      const onWindowUp = (upEvent: PointerEvent) => finishWheelPointer(upEvent, false);
      const onWindowCancel = (cancelEvent: PointerEvent) => finishWheelPointer(cancelEvent, true);

      window.addEventListener('pointermove', onWindowMove);
      window.addEventListener('pointerup', onWindowUp);
      window.addEventListener('pointercancel', onWindowCancel);
      wheelListenersCleanupRef.current = () => {
        window.removeEventListener('pointermove', onWindowMove);
        window.removeEventListener('pointerup', onWindowUp);
        window.removeEventListener('pointercancel', onWindowCancel);
      };

      quickArcHoldTimerRef.current = window.setTimeout(() => {
        quickArcHoldTimerRef.current = null;
        if (quickArcPointerIdRef.current !== e.pointerId || isReordering) return;
        onActivateBeforeOpen?.();
        openQuickArc(btn, normBase, sourceKey, 'hold');
      }, 220);
    },
    [
      pencilOnly,
      isVertical,
      clearQuickArcTimer,
      detachWheelListeners,
      openQuickArc,
      updateQuickArcT,
      closeQuickArc,
    ],
  );

  const handleWheelPointerDown = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => {
      startQuickColorArcPointer(e, normalizedColorRef.current, 'wheel');
    },
    [startQuickColorArcPointer],
  );

  const handleSelectQuickEraserAction = useCallback(
    (action: QuickEraserAction) => {
      closeQuickEraserArc();
      if (action.kind === 'clear') {
        if (canClearPageRef.current) {
          onClearPage?.();
        }
        return;
      }
      if (onSelectEraserPreset) {
        onSelectEraserPreset(action.size);
      } else {
        onSelectTool('eraser');
      }
    },
    [closeQuickEraserArc, onClearPage, onSelectEraserPreset, onSelectTool],
  );
  const handleSelectQuickEraserActionRef = useRef(handleSelectQuickEraserAction);
  handleSelectQuickEraserActionRef.current = handleSelectQuickEraserAction;

  const updateQuickEraserArcIdx = useCallback((nextIdx: number | null) => {
    const prevIdx = quickEraserIdxRef.current;
    quickEraserIdxRef.current = nextIdx;
    setQuickEraserArcIdx(nextIdx);
    if (nextIdx !== prevIdx && nextIdx !== null) {
      instrumentSound.playQuickColorTickSound(
        nextIdx,
        Math.max(2, quickEraserActionsRef.current.length),
      );
    }
  }, []);

  const openQuickEraserArc = useCallback(
    (
      anchorBtn: HTMLElement | null,
      mode: 'hold' | 'drag',
      clientX?: number,
      clientY?: number,
    ) => {
      if (quickEraserLayoutRef.current) return;
      onDismissPopoversRef.current?.();
      closeQuickArc();
      closeQuickToolArc();
      const rect = anchorBtn?.getBoundingClientRect();
      if (!rect) return;
      const vp = readViewportRect();
      const layout = computeQuickToolArcLayout({
        anchorX: rect.left + rect.width / 2,
        anchorY: rect.top + rect.height / 2,
        edge: effectiveEdge,
        viewportWidth: vp.width,
        viewportHeight: vp.height,
      });
      quickEraserOpenedByHoldRef.current = true;
      quickEraserOpenedByDragRef.current = mode === 'drag';
      quickEraserSuppressClickUntilRef.current = performance.now() + 450;
      quickEraserLayoutRef.current = layout;
      quickEraserIdxRef.current = null;
      setQuickEraserArcLayout(layout);
      instrumentSound.playMenuClickSound(1.22);

      if (clientX !== undefined && clientY !== undefined) {
        updateQuickEraserArcIdx(
          resolveQuickToolArcIndex(
            clientX,
            clientY,
            layout,
            quickEraserActionsRef.current.length,
            22,
          ),
        );
      } else {
        setQuickEraserArcIdx(null);
      }
    },
    [closeQuickArc, closeQuickToolArc, effectiveEdge, updateQuickEraserArcIdx],
  );

  const handleEraserPointerDown = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (
        shouldIgnoreControlTouch({
          pencilOnly,
          pointerType: e.pointerType,
          width: e.width,
          height: e.height,
          penActive: penInteraction.isPenActive(),
          lastPenUpAt: penInteraction.getLastPenUpAt(),
          now: performance.now(),
        })
      ) {
        return;
      }

      detachEraserArcListeners();
      quickEraserOpenedByHoldRef.current = false;
      quickEraserOpenedByDragRef.current = false;
      quickEraserSuppressClickUntilRef.current = 0;
      quickEraserPointerIdRef.current = e.pointerId;
      quickEraserStartPosRef.current = { x: e.clientX, y: e.clientY };
      clearQuickEraserTimer();

      const btn = e.currentTarget;
      try {
        btn.setPointerCapture(e.pointerId);
      } catch {
        // Ignore synthetic pointer capture errors
      }

      const onWindowMove = (moveEvent: PointerEvent) => {
        if (quickEraserPointerIdRef.current !== moveEvent.pointerId) return;
        const activeLayout = quickEraserLayoutRef.current;
        if (!activeLayout) {
          const start = quickEraserStartPosRef.current;
          if (start && Math.hypot(moveEvent.clientX - start.x, moveEvent.clientY - start.y) >= 7) {
            clearQuickEraserTimer();
            openQuickEraserArc(btn, 'drag', moveEvent.clientX, moveEvent.clientY);
          }
          return;
        }
        const nextIdx = resolveQuickToolArcIndex(
          moveEvent.clientX,
          moveEvent.clientY,
          activeLayout,
          quickEraserActionsRef.current.length,
          22,
        );
        updateQuickEraserArcIdx(nextIdx);
      };

      const finishEraserPointer = (upEvent: PointerEvent, cancelled: boolean) => {
        if (quickEraserPointerIdRef.current !== upEvent.pointerId) return;
        clearQuickEraserTimer();
        detachEraserArcListeners();
        quickEraserPointerIdRef.current = null;
        quickEraserStartPosRef.current = null;
        try {
          if (btn.hasPointerCapture(upEvent.pointerId)) {
            btn.releasePointerCapture(upEvent.pointerId);
          }
        } catch {
          // Ignore synthetic pointer capture errors
        }
        const activeLayout = quickEraserLayoutRef.current;
        if (!activeLayout) return;
        quickEraserSuppressClickUntilRef.current = performance.now() + 450;
        if (cancelled) {
          closeQuickEraserArc();
          return;
        }
        const resolvedAtUp = resolveQuickToolArcIndex(
          upEvent.clientX,
          upEvent.clientY,
          activeLayout,
          quickEraserActionsRef.current.length,
          22,
        );
        const finalIdx = resolvedAtUp !== null ? resolvedAtUp : quickEraserIdxRef.current;
        if (finalIdx !== null && quickEraserActionsRef.current[finalIdx]) {
          const action = quickEraserActionsRef.current[finalIdx];
          if (action.kind === 'clear' && !canClearPageRef.current) {
            closeQuickEraserArc();
            return;
          }
          handleSelectQuickEraserActionRef.current(action);
          return;
        }
        if (quickEraserOpenedByDragRef.current) {
          closeQuickEraserArc();
        }
      };

      const onWindowUp = (upEvent: PointerEvent) => finishEraserPointer(upEvent, false);
      const onWindowCancel = (cancelEvent: PointerEvent) => finishEraserPointer(cancelEvent, true);

      window.addEventListener('pointermove', onWindowMove);
      window.addEventListener('pointerup', onWindowUp);
      window.addEventListener('pointercancel', onWindowCancel);
      eraserArcListenersCleanupRef.current = () => {
        window.removeEventListener('pointermove', onWindowMove);
        window.removeEventListener('pointerup', onWindowUp);
        window.removeEventListener('pointercancel', onWindowCancel);
      };

      quickEraserHoldTimerRef.current = window.setTimeout(() => {
        quickEraserHoldTimerRef.current = null;
        if (quickEraserPointerIdRef.current !== e.pointerId) return;
        openQuickEraserArc(btn, 'hold');
      }, 220);
    },
    [
      pencilOnly,
      clearQuickEraserTimer,
      detachEraserArcListeners,
      openQuickEraserArc,
      updateQuickEraserArcIdx,
      closeQuickEraserArc,
    ],
  );

  // Measure actual rendered dock dimensions so clamping is always exact
  useLayoutEffect(() => {
    const el = dockRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const w = Math.ceil(rect.width);
        const h = Math.ceil(rect.height);
        if (!collapsed) {
          lastExpandedSizeRef.current[isVertical ? 'vertical' : 'horizontal'] = { width: w, height: h };
        }
        setMeasuredSize((prev) =>
          Math.abs(prev.width - w) <= 1 && Math.abs(prev.height - h) <= 1
            ? prev
            : { width: w, height: h },
        );
      }
    };
    measure();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }
    return undefined;
  }, [collapsed, isVertical]);

  useEffect(() => {
    let orientRaf: number | null = null;
    let orientTimer: number | null = null;
    const syncViewport = () => {
      const next = readViewportRect();
      setViewport((prev) =>
        prev.width === next.width &&
        prev.height === next.height &&
        prev.safeTop === next.safeTop &&
        prev.safeBottom === next.safeBottom &&
        prev.safeLeft === next.safeLeft &&
        prev.safeRight === next.safeRight
          ? prev
          : next,
      );
    };
    const onOrientationChange = () => {
      syncViewport();
      if (orientRaf !== null) window.cancelAnimationFrame(orientRaf);
      orientRaf = window.requestAnimationFrame(() => {
        orientRaf = null;
        syncViewport();
      });
      if (orientTimer !== null) window.clearTimeout(orientTimer);
      orientTimer = window.setTimeout(() => {
        orientTimer = null;
        syncViewport();
      }, 260);
    };
    const resetTransientPointerState = () => {
      clearFlickGlide();
      dragRef.current = null;
      setIsDragging(false);
      setLiveDragPos(null);
      closeQuickArc();
      closeQuickToolArc();
    };
    const onVisibilityChange = () => {
      if (document.hidden) {
        resetTransientPointerState();
      } else {
        syncViewport();
      }
    };
    syncViewport();
    const probe = getViewportProbeElement();
    const probeRo =
      probe && typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(syncViewport)
        : null;
    if (probe && probeRo) {
      probeRo.observe(probe);
    }
    const vv = window.visualViewport;
    window.addEventListener('resize', syncViewport);
    window.addEventListener('orientationchange', onOrientationChange);
    vv?.addEventListener('resize', syncViewport);
    window.addEventListener('blur', resetTransientPointerState);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      if (orientRaf !== null) window.cancelAnimationFrame(orientRaf);
      if (orientTimer !== null) window.clearTimeout(orientTimer);
      probeRo?.disconnect();
      window.removeEventListener('resize', syncViewport);
      window.removeEventListener('orientationchange', onOrientationChange);
      vv?.removeEventListener('resize', syncViewport);
      window.removeEventListener('blur', resetTransientPointerState);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [clearFlickGlide, closeQuickArc, closeQuickToolArc]);

  const clampedRestRect = computeClampedDockRect(
    resolvedAnchor,
    measuredSize.width,
    measuredSize.height,
    viewport,
  );

  const clampedRect: ClampedDockRect = liveDragPos
    ? (() => {
        const { minX, maxX, minY, maxY } = getSafeBounds(viewport);
        const w = Math.min(liveDragPos.width, Math.max(1, maxX - minX));
        const h = Math.min(liveDragPos.height, Math.max(1, maxY - minY));
        return {
          left: Math.round(Math.min(Math.max(liveDragPos.left, minX), Math.max(minX, maxX - w))),
          top: Math.round(Math.min(Math.max(liveDragPos.top, minY), Math.max(minY, maxY - h))),
          width: w,
          height: h,
          edge: liveDragPos.edge,
          orientation: liveDragPos.orientation,
        };
      })()
    : clampedRestRect;

  useEffect(() => {
    onDockRectChange?.(clampedRect);
  }, [
    clampedRect.left,
    clampedRect.top,
    clampedRect.width,
    clampedRect.height,
    clampedRect.edge,
    clampedRect.orientation,
    onDockRectChange,
  ]);

  const startDockDrag = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      if (viewport.width <= 680) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (
        shouldIgnoreControlTouch({
          pencilOnly,
          pointerType: e.pointerType,
          width: e.width,
          height: e.height,
          penActive: dragRef.current?.pointerType === 'pen' || penInteraction.isPenActive(),
          lastPenUpAt: penInteraction.getLastPenUpAt(),
          now: performance.now(),
        })
      ) {
        return;
      }
      if (
        dragRef.current &&
        dragRef.current.pointerId !== e.pointerId &&
        !shouldTakeControlPointer(
          { id: dragRef.current.pointerId, type: dragRef.current.pointerType },
          { id: e.pointerId, type: e.pointerType, isPrimary: e.isPrimary },
        )
      ) {
        return;
      }
      clearFlickGlide();
      const el = dockRef.current;
      const rect = el?.getBoundingClientRect() ?? e.currentTarget.getBoundingClientRect();
      const offsetX = e.clientX - rect.left;
      const offsetY = e.clientY - rect.top;
      const isCurVertical = dockAnchor.orientation === 'vertical';
      const grabRatioAlongMain = isCurVertical
        ? Math.min(1, Math.max(0, offsetY / Math.max(1, rect.height)))
        : Math.min(1, Math.max(0, offsetX / Math.max(1, rect.width)));

      const startedAt = performance.now();
      dragRef.current = {
        pointerId: e.pointerId,
        pointerType: e.pointerType,
        startX: e.clientX,
        startY: e.clientY,
        startedAt,
        offsetX,
        offsetY,
        grabRatioAlongMain,
        width: rect.width,
        height: rect.height,
        moved: false,
        justFlipped: false,
        liveEdge: dockAnchor.edge,
        lastLeft: rect.left,
        lastTop: rect.top,
        wallPush: { ...ZERO_DOCK_PRESSURE },
        lastFlipAt: 0,
        lastFlipX: e.clientX,
        lastFlipY: e.clientY,
        suppressProximityFlip: false,
        trail: [{ x: e.clientX, y: e.clientY, t: startedAt }],
      };
      suppressClickRef.current = false;
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Ignore synthetic pointer capture errors
      }
    },
    [clearFlickGlide, dockAnchor, pencilOnly, viewport.width],
  );

  const moveDockDrag = useCallback((e: React.PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) > 6) {
      drag.moved = true;
      setIsDragging(true);
    }
    if (!drag.moved) return;

    const vp = readViewportRect();
    const { minX, maxX, minY, maxY } = getSafeBounds(vp);
    const curOrientation = orientationForEdge(drag.liveEdge);
    const liveRect = dockRef.current?.getBoundingClientRect();
    const liveRectMatchesOrientation =
      liveRect &&
      liveRect.width > 0 &&
      liveRect.height > 0 &&
      (collapsed ||
        (curOrientation === 'vertical'
          ? liveRect.height >= liveRect.width
          : liveRect.width >= liveRect.height));
    const liveW = liveRectMatchesOrientation ? liveRect.width : drag.width;
    const liveH = liveRectMatchesOrientation ? liveRect.height : drag.height;

    // On the first move after React has actually rendered the flipped bar, sync grab offset
    // to the exact rendered dimensions while keeping the bar centered directly under the cursor.
    if (drag.justFlipped && liveRectMatchesOrientation) {
      drag.justFlipped = false;
      drag.width = liveW;
      drag.height = liveH;
      const syncedLeft = Math.min(Math.max(e.clientX - liveW / 2, minX), Math.max(minX, maxX - liveW));
      const syncedTop = Math.min(Math.max(e.clientY - liveH / 2, minY), Math.max(minY, maxY - liveH));
      drag.offsetX = e.clientX - syncedLeft;
      drag.offsetY = e.clientY - syncedTop;
    }

    const maxLeft = Math.max(minX, maxX - liveW);
    const maxTop = Math.max(minY, maxY - liveH);
    const rawLeft = e.clientX - drag.offsetX;
    const rawTop = e.clientY - drag.offsetY;
    const clampedLeft = Math.min(Math.max(rawLeft, minX), maxLeft);
    const clampedTop = Math.min(Math.max(rawTop, minY), maxTop);

    // Accumulate overscroll "wall pressure" whenever the bar's edge is pushed into a viewport wall,
    // and clear pressure as soon as the bar pulls away from that wall.
    if (rawLeft < minX) {
      drag.wallPush.left += minX - rawLeft;
      drag.wallPush.right = 0;
    } else if (rawLeft > maxLeft) {
      drag.wallPush.right += rawLeft - maxLeft;
      drag.wallPush.left = 0;
    } else {
      if (clampedLeft > minX + 3) drag.wallPush.left = 0;
      if (clampedLeft < maxLeft - 3) drag.wallPush.right = 0;
    }

    if (rawTop < minY) {
      drag.wallPush.top += minY - rawTop;
      drag.wallPush.bottom = 0;
    } else if (rawTop > maxTop) {
      drag.wallPush.bottom += rawTop - maxTop;
      drag.wallPush.top = 0;
    } else {
      if (clampedTop > minY + 3) drag.wallPush.top = 0;
      if (clampedTop < maxTop - 3) drag.wallPush.bottom = 0;
    }

    // Eliminate wall slack while preserving relative pointer offset across pressure-triggered flips
    if (rawLeft !== clampedLeft) {
      drag.offsetX = e.clientX - clampedLeft;
    }
    if (rawTop !== clampedTop) {
      drag.offsetY = e.clientY - clampedTop;
    }

    const now = performance.now();
    // Record recent pointer motion samples to measure release velocity cleanly on pointerup
    const prevSample = drag.trail[drag.trail.length - 1];
    if (
      !prevSample ||
      Math.hypot(e.clientX - prevSample.x, e.clientY - prevSample.y) >= 1.5
    ) {
      drag.trail.push({ x: e.clientX, y: e.clientY, t: now });
      while (drag.trail.length > 2 && now - drag.trail[0].t > 160) {
        drag.trail.shift();
      }
    }
    // Clear the wall-pressure rebound guard once the pointer moves out of the opposite axis zone
    if (
      drag.suppressProximityFlip &&
      !isPointerInOppositeAxisZone(e.clientX, e.clientY, vp, drag.liveEdge)
    ) {
      drag.suppressProximityFlip = false;
    }

    const nextEdge = detectDockEdgeForDrag(
      clampedLeft,
      clampedTop,
      liveW,
      liveH,
      e.clientX,
      e.clientY,
      vp,
      drag.liveEdge,
      drag.wallPush,
      {
        lastFlipAt: drag.lastFlipAt,
        lastFlipX: drag.lastFlipX,
        lastFlipY: drag.lastFlipY,
        now,
        suppressProximityFlip: drag.suppressProximityFlip,
      },
    );
    const prevOrientation = orientationForEdge(drag.liveEdge);
    const nextOrientation = orientationForEdge(nextEdge);

    if (nextOrientation !== prevOrientation) {
      const est = lastExpandedSizeRef.current[nextOrientation];
      const estW = collapsed ? liveW : Math.min(est.width, Math.max(66, maxX - minX));
      const estH = collapsed ? liveH : Math.min(est.height, Math.max(66, maxY - minY));
      drag.width = estW;
      drag.height = estH;
      drag.justFlipped = !collapsed;
      drag.wallPush = { ...ZERO_DOCK_PRESSURE };
      drag.lastFlipAt = now;
      drag.lastFlipX = e.clientX;
      drag.lastFlipY = e.clientY;
      drag.suppressProximityFlip = isPointerInOppositeAxisZone(e.clientX, e.clientY, vp, nextEdge);

      // Always keep the newly-oriented bar centered directly under the user's cursor
      const flippedLeft = e.clientX - estW / 2;
      const flippedTop = e.clientY - estH / 2;

      const clampedFlippedLeft = Math.min(Math.max(flippedLeft, minX), Math.max(minX, maxX - estW));
      const clampedFlippedTop = Math.min(Math.max(flippedTop, minY), Math.max(minY, maxY - estH));
      // Keep exact relative offset from pointer so flipping from the far handle never teleports the bar
      drag.offsetX = e.clientX - clampedFlippedLeft;
      drag.offsetY = e.clientY - clampedFlippedTop;
      drag.liveEdge = nextEdge;
      drag.lastLeft = clampedFlippedLeft;
      drag.lastTop = clampedFlippedTop;
      setMeasuredSize({ width: estW, height: estH });
      setLiveDragPos({
        left: clampedFlippedLeft,
        top: clampedFlippedTop,
        width: estW,
        height: estH,
        edge: nextEdge,
        orientation: nextOrientation,
        pressEdge: null,
        pressRatio: 0,
      });
      return;
    }

    const press = computeCrossOrientationPressure(nextEdge, drag.wallPush);
    drag.liveEdge = nextEdge;
    drag.lastLeft = clampedLeft;
    drag.lastTop = clampedTop;
    setLiveDragPos({
      left: clampedLeft,
      top: clampedTop,
      width: liveW,
      height: liveH,
      edge: nextEdge,
      orientation: nextOrientation,
      pressEdge: press.edge,
      pressRatio: press.ratio,
    });
  }, [collapsed, isSummoned]);

  const endDockDrag = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;
      dragRef.current = null;
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore synthetic pointer capture errors
      }
      if (drag.moved) {
        suppressClickRef.current = true;
        const vp = readViewportRect();
        const rect = dockRef.current?.getBoundingClientRect();
        const finalOrientation = orientationForEdge(drag.liveEdge);
        const rectMatchesOrientation =
          rect &&
          rect.width > 0 &&
          rect.height > 0 &&
          (collapsed ||
            (finalOrientation === 'vertical' ? rect.height >= rect.width : rect.width >= rect.height));
        const finalW = rectMatchesOrientation ? rect.width : drag.width;
        const finalH = rectMatchesOrientation ? rect.height : drag.height;
        const releaseAt = performance.now();
        const flick =
          e.type !== 'pointercancel'
            ? computeDockFlickVelocity({
                trail: drag.trail,
                releaseX: e.clientX,
                releaseY: e.clientY,
                releaseAt,
              })
            : null;

        if (flick) {
          launchDockFlick({
            startLeft: drag.lastLeft,
            startTop: drag.lastTop,
            width: finalW,
            height: finalH,
            currentOrientation: finalOrientation,
            vx: flick.vx,
            vy: flick.vy,
            speed: flick.speed,
            vp,
          });
          return;
        }

        const nextAnchor = anchorFromDockRect(
          drag.lastLeft,
          drag.lastTop,
          finalW,
          finalH,
          drag.liveEdge,
          vp,
          true,
        );
        onChangeDockAnchor(nextAnchor);
      }
      setIsDragging(false);
      setLiveDragPos(null);
    },
    [collapsed, launchDockFlick, onChangeDockAnchor],
  );

  const collapseIcon =
    effectiveEdge === 'top' ? (
      <ChevronUp size={16} />
    ) : effectiveEdge === 'left' ? (
      <ChevronLeft size={16} />
    ) : effectiveEdge === 'right' ? (
      <ChevronRight size={16} />
    ) : (
      <ChevronDown size={16} />
    );

  const pressStyle: React.CSSProperties | undefined = (() => {
    const edge = liveDragPos?.pressEdge;
    const ratio = liveDragPos?.pressRatio ?? 0;
    if (!edge || ratio <= 0.01) return undefined;
    const nudge = (ratio * 5).toFixed(2);
    const squeeze = (1 - ratio * 0.035).toFixed(4);
    if (edge === 'left') {
      return {
        transformOrigin: 'left center',
        transform: `translate3d(-${nudge}px, 0, 0) scaleX(${squeeze})`,
      };
    }
    if (edge === 'right') {
      return {
        transformOrigin: 'right center',
        transform: `translate3d(${nudge}px, 0, 0) scaleX(${squeeze})`,
      };
    }
    if (edge === 'top') {
      return {
        transformOrigin: 'center top',
        transform: `translate3d(0, -${nudge}px, 0) scaleY(${squeeze})`,
      };
    }
    return {
      transformOrigin: 'center bottom',
      transform: `translate3d(0, ${nudge}px, 0) scaleY(${squeeze})`,
    };
  })();

  const dockWrapStyle: React.CSSProperties = {
    left: clampedRect.left,
    top: clampedRect.top,
    ...(flickGlideMs !== null
      ? ({ '--pk-flick-ms': `${flickGlideMs}ms` } as React.CSSProperties)
      : {}),
  };

  if (collapsed) {
    return (
      <div
        ref={dockRef}
        className={`pk-dock-minimized-wrap ${isDragging ? 'dragging' : ''} ${flickGlideMs !== null && !isDragging ? 'flicking' : ''}`}
        data-edge={effectiveEdge}
        style={dockWrapStyle}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          className={`pk-minimized-btn ${isDragging ? 'dragging' : ''}`}
          data-pen-draggable="true"
          onPointerDown={(e) => {
            e.stopPropagation();
            startDockDrag(e);
          }}
          onPointerMove={moveDockDrag}
          onPointerUp={endDockDrag}
          onPointerCancel={endDockDrag}
          onLostPointerCapture={endDockDrag}
          onClick={() => {
            if (suppressClickRef.current) {
              suppressClickRef.current = false;
              return;
            }
            // Expand back from the collapse-arrow tail (leftward in horizontal mode,
            // upward in vertical mode) so the bar returns right where it was!
            const bubbleRect = dockRef.current?.getBoundingClientRect();
            if (bubbleRect && bubbleRect.width > 0 && bubbleRect.height > 0) {
              const vp = readViewportRect();
              const { minX, maxX, minY, maxY } = getSafeBounds(vp);
              const exp = lastExpandedSizeRef.current[effectiveOrientation];
              const expW = Math.min(exp.width, Math.max(1, maxX - minX));
              const expH = Math.min(exp.height, Math.max(1, maxY - minY));
              const bubbleCx = bubbleRect.left + bubbleRect.width / 2;
              const bubbleCy = bubbleRect.top + bubbleRect.height / 2;

              let targetLeft: number;
              let targetTop: number;
              if (effectiveOrientation === 'horizontal') {
                targetLeft = bubbleCx + collapseTailOffsetRef.current.rightFromBtnCx - expW;
                targetTop = bubbleCy - expH / 2;
              } else {
                targetLeft = bubbleCx - expW / 2;
                targetTop = bubbleCy + collapseTailOffsetRef.current.bottomFromBtnCy - expH;
              }

              const clampedLeft = Math.min(Math.max(targetLeft, minX), Math.max(minX, maxX - expW));
              const clampedTop = Math.min(Math.max(targetTop, minY), Math.max(minY, maxY - expH));
              setMeasuredSize({ width: expW, height: expH });
              onChangeDockAnchor(
                anchorFromDockRect(clampedLeft, clampedTop, expW, expH, effectiveEdge, vp, false),
              );
            }
            onToggleCollapsed();
          }}
          aria-label={t('tools.showTools')}
          title={t('tools.showToolsTitle')}
        >
          <span
            className="pk-minimized-dot"
            style={{ backgroundColor: activeTool === 'eraser' ? '#F7A6B8' : color, opacity }}
          />
          <PenTool size={18} />
        </button>
      </div>
    );
  }

  return (
    <div
      ref={dockRef}
      className={`pk-dock-wrap ${isVertical ? 'vertical' : 'horizontal'} ${isDragging ? 'dragging' : ''} ${flickGlideMs !== null && !isDragging ? 'flicking' : ''} ${isSummoned ? 'is-summoned' : ''}`}
      data-edge={effectiveEdge}
      data-orientation={effectiveOrientation}
      style={dockWrapStyle}
      onPointerDownCapture={startSummonButtonSwipeWatch}
      onClickCapture={(e) => {
        if (performance.now() < summonSwipeSuppressClickUntilRef.current) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div
        className={`pk-capsule ${isVertical ? 'vertical' : 'horizontal'} ${isDragging ? 'dragging' : ''} ${isSummoned ? 'is-summoned' : ''}`}
        style={pressStyle}
        role="toolbar"
        aria-label={t('tools.dockAria')}
        aria-orientation={effectiveOrientation}
        onPointerDown={(e) => {
          const target = e.target as HTMLElement | null;
          if (target?.closest('button, input')) return;
          startDockDrag(e);
        }}
        onPointerMove={moveDockDrag}
        onPointerUp={endDockDrag}
        onPointerCancel={endDockDrag}
        onLostPointerCapture={endDockDrag}
      >
        {/* Dedicated drag handle (bubbles to .pk-capsule so capture & move/up share one element) */}
        <div
          className="pk-drag-handle"
          aria-label={t('tools.dragDockAria')}
          title={t('tools.dragDockTitle')}
        >
          {isVertical ? <GripHorizontal size={15} /> : <GripVertical size={15} />}
        </div>

        {/* Physical Object Tool Tray: Custom Colored Tools + Eraser + Ruler + Add Tool */}
        <div className="pk-tools-group" role="group" aria-label={t('tools.toolsGroup')}>
          {(() => {
            const isMultiSlot = Array.isArray(toolSlots) && toolSlots.length > 0;
            const isEraserSelected = activeTool === 'eraser' && !eyedropperActive;
            const eraserLabel = t('tools.eraser');

            if (isMultiSlot) {
              return (
                <>
                  {toolSlots.map((slot, slotIdx) => {
                    const isSlotSelected =
                      !isEraserSelected && !eyedropperActive && activeSlotId === slot.id;
                    const slotIsFill = slot.kind === 'fill';
                    const slotBrush = slot.brush ?? StrokeTool.MARKER;
                    const slotMeta = getBrushUiMeta(slotBrush);
                    const slotToolName = slotIsFill ? t('brushes.fill.name') : t(slotMeta.nameKey);
                    const slotColorName = colorPickerOpen
                      ? (peekColorName(slot.color) ?? slot.color)
                      : getColorName(slot.color);
                    const slotAriaLabel = `${slotToolName} · ${slotColorName}`;
                    const gradId = `pkSlotGrad-${slot.id.replace(/[^a-zA-Z0-9_-]/g, '')}`;

                    const isSlotReordering =
                      reorderingSlot !== null && reorderingSlot.slotId === slot.id;
                    let shiftPx = 0;
                    if (reorderingSlot !== null && !isSlotReordering) {
                      const { originIdx, targetIdx, slotPitchPx } = reorderingSlot;
                      if (targetIdx > originIdx && slotIdx > originIdx && slotIdx <= targetIdx) {
                        shiftPx = -slotPitchPx;
                      } else if (
                        targetIdx < originIdx &&
                        slotIdx >= targetIdx &&
                        slotIdx < originIdx
                      ) {
                        shiftPx = slotPitchPx;
                      }
                    }
                    const reorderStyle =
                      reorderingSlot !== null && isSlotReordering
                        ? ({
                            '--pk-reorder-x': isVertical ? '0px' : `${reorderingSlot.offsetPx}px`,
                            '--pk-reorder-y': isVertical ? `${reorderingSlot.offsetPx}px` : '0px',
                          } as React.CSSProperties)
                        : shiftPx !== 0
                          ? ({
                              '--pk-reorder-x': isVertical ? '0px' : `${shiftPx}px`,
                              '--pk-reorder-y': isVertical ? `${shiftPx}px` : '0px',
                            } as React.CSSProperties)
                          : undefined;

                    return (
                      <button
                        key={slot.id}
                        type="button"
                        data-slot-id={slot.id}
                        style={reorderStyle}
                        className={`pk-tool-slot ${isSlotSelected ? 'pk-tool-primary selected' : ''} ${slotIsFill ? 'pk-tool-fill' : 'pk-tool-brush'} ${isSlotSelected && colorPickerOpen ? 'picker-open' : ''} ${isSlotReordering ? 'is-reordering' : shiftPx !== 0 ? 'is-reorder-shifted' : ''}`}
                        aria-pressed={isSlotSelected}
                        aria-haspopup={isSlotSelected ? 'dialog' : undefined}
                        aria-expanded={isSlotSelected ? colorPickerOpen : undefined}
                        aria-label={slotAriaLabel}
                        title={
                          isSlotSelected
                            ? t('tools.activeSlotTitle', {
                                tool: slotToolName,
                                color: slotColorName,
                              })
                            : slotAriaLabel
                        }
                        onPointerDown={(e) => {
                          startQuickColorArcPointer(
                            e,
                            slot.color,
                            `slot-${slot.id}`,
                            !isSlotSelected
                              ? () => onSelectSlot?.(slot.id, { preserveArcs: true })
                              : undefined,
                            slot.id,
                          );
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          closeQuickArc();
                          if (!isSlotSelected) {
                            onSelectSlot?.(slot.id);
                          }
                          onTapActiveSlot ? onTapActiveSlot(slot.id) : onOpenColorMixer();
                        }}
                        onClick={() => {
                          if (
                            quickArcOpenedByHoldRef.current ||
                            performance.now() < quickArcSuppressClickUntilRef.current
                          ) {
                            quickArcOpenedByHoldRef.current = false;
                            return;
                          }
                          if (quickArcLayout) {
                            closeQuickArc();
                            return;
                          }
                          if (isSlotSelected) {
                            if (onTapActiveSlot) {
                              onTapActiveSlot(slot.id);
                            } else {
                              onOpenColorMixer();
                            }
                          } else {
                            onSelectSlot?.(slot.id);
                          }
                        }}
                      >
                        {isSlotSelected && toolPopSeq > 0 && (
                          <span
                            key={`pulse-${slot.id}-${toolPopSeq}`}
                            className="pk-tool-switch-pulse"
                            style={{ borderColor: slot.color }}
                            aria-hidden="true"
                          />
                        )}
                        <span
                          key={isSlotSelected ? `pop-${slot.id}-${toolPopSeq}` : `rest-${slot.id}`}
                          className={`pk-tool-visual ${isSlotSelected && toolPopSeq > 0 ? 'is-tool-pop' : ''}`}
                        >
                          {slotIsFill ? (
                            <FillBucketToolSvg
                              color={slot.color}
                              opacity={slot.opacity}
                              selected={isSlotSelected}
                              edge={effectiveEdge}
                            />
                          ) : (
                            <svg className="pk-tool-svg" viewBox="0 0 44 120" aria-hidden="true">
                              <defs>
                                <linearGradient id={gradId} x1="0" y1="0" x2="1" y2="0">
                                  <stop offset="0%" stopColor="var(--pk-tool-barrel-lo)" />
                                  <stop offset="32%" stopColor="var(--pk-tool-barrel-hi)" />
                                  <stop offset="68%" stopColor="var(--pk-tool-barrel-mid)" />
                                  <stop offset="100%" stopColor="var(--pk-tool-barrel-lo)" />
                                </linearGradient>
                              </defs>
                              <BrushToolArtwork
                                tool={slotBrush}
                                color={slot.color}
                                opacity={slot.opacity}
                                gradId={gradId}
                              />
                            </svg>
                          )}
                        </span>
                      </button>
                    );
                  })}

                  <button
                    type="button"
                    className={`pk-tool-slot pk-tool-eraser ${isEraserSelected ? 'selected' : ''} ${Boolean(quickEraserArcLayout) ? 'picker-open' : ''}`}
                    aria-pressed={isEraserSelected}
                    aria-haspopup="dialog"
                    aria-expanded={Boolean(quickEraserArcLayout)}
                    aria-label={eraserLabel}
                    title={eraserLabel}
                    onPointerDown={handleEraserPointerDown}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      openQuickEraserArc(e.currentTarget, 'hold');
                    }}
                    onClick={() => {
                      if (
                        quickEraserOpenedByHoldRef.current ||
                        performance.now() < quickEraserSuppressClickUntilRef.current
                      ) {
                        quickEraserOpenedByHoldRef.current = false;
                        return;
                      }
                      if (quickEraserArcLayout) {
                        closeQuickEraserArc();
                        return;
                      }
                      onSelectTool('eraser');
                    }}
                  >
                    {isEraserSelected && toolPopSeq > 0 && (
                      <span
                        key={`pulse-e-${toolPopSeq}`}
                        className="pk-tool-switch-pulse pk-tool-switch-pulse-eraser"
                        aria-hidden="true"
                      />
                    )}
                    <span
                      key={isEraserSelected ? `pop-e-${toolPopSeq}` : 'rest-e'}
                      className={`pk-tool-visual ${isEraserSelected && toolPopSeq > 0 ? 'is-tool-pop' : ''}`}
                    >
                      <EraserToolSvg />
                    </span>
                  </button>

                  {onToggleRuler && (
                    <button
                      type="button"
                      className={`pk-tool-slot pk-tool-ruler ${rulerVisible ? 'selected' : ''}`}
                      aria-pressed={rulerVisible}
                      aria-label={t('tools.ruler')}
                      title={t('tools.rulerTitle')}
                      onClick={onToggleRuler}
                    >
                      <span className="pk-tool-visual">
                        <RulerToolSvg active={rulerVisible} />
                      </span>
                    </button>
                  )}
                </>
              );
            }

            // Legacy 2-slot fallback when `toolSlots` is omitted
            const isFillSelected = activeTool === 'fill' && !eyedropperActive;
            const isBrushSelected =
              activeTool !== 'fill' && activeTool !== 'eraser' && !eyedropperActive;
            const isPrimarySelected = isFillSelected || isBrushSelected;
            const showFillInPrimary = activeTool === 'fill' || (activeTool === 'eraser' && lastPrimaryIsFill);
            const activeBrushMeta = getBrushUiMeta(activeBrush);
            const primaryLabel = showFillInPrimary ? t('brushes.fill.name') : t(activeBrushMeta.nameKey);

            return (
              <>
                <button
                  type="button"
                  className={`pk-tool-slot pk-tool-primary ${showFillInPrimary ? 'pk-tool-fill' : 'pk-tool-brush'} ${isPrimarySelected ? 'selected' : ''} ${brushPickerOpen || Boolean(quickToolArcLayout) ? 'picker-open' : ''}`}
                  aria-pressed={isPrimarySelected}
                  aria-haspopup="dialog"
                  aria-expanded={brushPickerOpen || Boolean(quickToolArcLayout)}
                  aria-label={t('brushes.activeBrushAria', { brush: primaryLabel })}
                  title={t('brushes.activeBrushTitle', { brush: primaryLabel })}
                  onPointerDown={handleToolArcPointerDown}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    closeQuickToolArc();
                    onOpenBrushPicker();
                  }}
                  onClick={() => {
                    if (
                      quickToolOpenedByHoldRef.current ||
                      performance.now() < quickToolSuppressClickUntilRef.current
                    ) {
                      quickToolOpenedByHoldRef.current = false;
                      return;
                    }
                    if (quickToolArcLayout) {
                      closeQuickToolArc();
                      return;
                    }
                    if (isPrimarySelected) {
                      onTapActiveTool(activeTool);
                    } else if (showFillInPrimary) {
                      onSelectTool('fill');
                    } else {
                      onSelectTool('marker');
                    }
                  }}
                >
                  {isPrimarySelected && toolPopSeq > 0 && (
                    <span
                      key={`pulse-p-${toolPopSeq}`}
                      className="pk-tool-switch-pulse"
                      style={{ borderColor: color }}
                      aria-hidden="true"
                    />
                  )}
                  <span
                    key={isPrimarySelected ? `pop-p-${toolPopSeq}` : 'rest-p'}
                    className={`pk-tool-visual ${isPrimarySelected && toolPopSeq > 0 ? 'is-tool-pop' : ''}`}
                  >
                    {showFillInPrimary ? (
                      <FillBucketToolSvg
                        color={color}
                        opacity={opacity}
                        selected={isFillSelected}
                        edge={effectiveEdge}
                      />
                    ) : (
                      <svg className="pk-tool-svg" viewBox="0 0 44 120" aria-hidden="true">
                        <defs>
                          <linearGradient id="pkActiveBrushGrad" x1="0" y1="0" x2="1" y2="0">
                            <stop offset="0%" stopColor="var(--pk-tool-barrel-lo)" />
                            <stop offset="32%" stopColor="var(--pk-tool-barrel-hi)" />
                            <stop offset="68%" stopColor="var(--pk-tool-barrel-mid)" />
                            <stop offset="100%" stopColor="var(--pk-tool-barrel-lo)" />
                          </linearGradient>
                        </defs>
                        <BrushToolArtwork
                          tool={activeBrush}
                          color={color}
                          opacity={opacity}
                          gradId="pkActiveBrushGrad"
                        />
                      </svg>
                    )}
                  </span>
                </button>

                <button
                  type="button"
                  className={`pk-tool-slot pk-tool-eraser ${isEraserSelected ? 'selected' : ''} ${Boolean(quickEraserArcLayout) ? 'picker-open' : ''}`}
                  aria-pressed={isEraserSelected}
                  aria-haspopup="dialog"
                  aria-expanded={Boolean(quickEraserArcLayout)}
                  aria-label={eraserLabel}
                  title={eraserLabel}
                  onPointerDown={handleEraserPointerDown}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    openQuickEraserArc(e.currentTarget, 'hold');
                  }}
                  onClick={() => {
                    if (
                      quickEraserOpenedByHoldRef.current ||
                      performance.now() < quickEraserSuppressClickUntilRef.current
                    ) {
                      quickEraserOpenedByHoldRef.current = false;
                      return;
                    }
                    if (quickEraserArcLayout) {
                      closeQuickEraserArc();
                      return;
                    }
                    onSelectTool('eraser');
                  }}
                >
                  {isEraserSelected && toolPopSeq > 0 && (
                    <span
                      key={`pulse-e-${toolPopSeq}`}
                      className="pk-tool-switch-pulse pk-tool-switch-pulse-eraser"
                      aria-hidden="true"
                    />
                  )}
                  <span
                    key={isEraserSelected ? `pop-e-${toolPopSeq}` : 'rest-e'}
                    className={`pk-tool-visual ${isEraserSelected && toolPopSeq > 0 ? 'is-tool-pop' : ''}`}
                  >
                    <EraserToolSvg />
                  </span>
                </button>
              </>
            );
          })()}
        </div>

        {/* Add Tool button in multi-slot mode */}
        {Array.isArray(toolSlots) && toolSlots.length > 0 && canAddTool && (
          <button
            type="button"
            className={`pk-add-tool-btn ${brushPickerOpen ? 'active' : ''}`}
            onClick={onOpenBrushPicker}
            aria-label={t('tools.addTool')}
            aria-haspopup="dialog"
            aria-expanded={brushPickerOpen}
            title={t('tools.addToolTitle')}
          >
            <Plus size={16} strokeWidth={2.5} aria-hidden="true" />
          </button>
        )}

        <div className="pk-divider" aria-hidden="true" />

        {/* Tail Actions: (Legacy Color Wheel when single-slot) + History + Collapse */}
        <div className="pk-colors-group">
          <div className="pk-tail-actions">
            {!(Array.isArray(toolSlots) && toolSlots.length > 0) && (
              <>
                <button
                  ref={wheelBtnRef}
                  type="button"
                  className={`pk-wheel-btn ${colorPickerOpen || quickArcSourceKey === 'wheel' ? 'active' : ''}`}
                  onPointerDown={handleWheelPointerDown}
                  onContextMenu={(e) => e.preventDefault()}
                  onClick={() => {
                    if (
                      quickArcOpenedByHoldRef.current ||
                      performance.now() < quickArcSuppressClickUntilRef.current
                    ) {
                      quickArcOpenedByHoldRef.current = false;
                      return;
                    }
                    if (quickArcLayout) {
                      closeQuickArc();
                      return;
                    }
                    onOpenColorMixer();
                  }}
                  aria-label={t('tools.colorsAria', { color })}
                  aria-haspopup="dialog"
                  aria-expanded={colorPickerOpen || quickArcSourceKey === 'wheel'}
                  title={t('tools.colorsTitle', { color })}
                >
                  <span className="pk-wheel-ring" aria-hidden="true" />
                  <span
                    className="pk-wheel-center"
                    style={{ backgroundColor: color, opacity }}
                    aria-hidden="true"
                  />
                </button>

                {dockRecentSwatches.length > 0 && (
                  <div
                    className="pk-recent-swatches"
                    role="group"
                    aria-label={t('colorPicker.recentColors')}
                  >
                    {dockRecentSwatches.map((swatchHex, idx) => {
                      const sourceKey = `recent-${idx}`;
                      const isArcOpen = quickArcSourceKey === sourceKey;
                      return (
                        <button
                          key={`${idx}-${swatchHex}`}
                          type="button"
                          className={`pk-recent-swatch ${isArcOpen ? 'active' : ''}`}
                          style={{ backgroundColor: swatchHex }}
                          aria-label={t('tools.recentColorAria', { color: swatchHex })}
                          aria-haspopup="dialog"
                          aria-expanded={isArcOpen}
                          title={t('tools.recentColorTitle', { color: swatchHex })}
                          onPointerDown={(e) => startQuickColorArcPointer(e, swatchHex, sourceKey)}
                          onContextMenu={(e) => e.preventDefault()}
                          onClick={() => {
                            if (
                              quickArcOpenedByHoldRef.current ||
                              performance.now() < quickArcSuppressClickUntilRef.current
                            ) {
                              quickArcOpenedByHoldRef.current = false;
                              return;
                            }
                            if (quickArcLayout) {
                              closeQuickArc();
                              return;
                            }
                            onQuickSelectColor?.(swatchHex);
                          }}
                        />
                      );
                    })}
                  </div>
                )}

                <div className="pk-divider pk-tail-divider" aria-hidden="true" />
              </>
            )}

            {/* Undo / Redo on the far right (or bottom in vertical mode) */}
            <div className="pk-history-group" role="group" aria-label={t('tools.historyGroup')}>
              <button
                type="button"
                className="pk-mini-btn"
                disabled={!canUndo}
                onClick={onUndo}
                aria-label={t('nav.undo')}
                title={t('nav.undoHint')}
              >
                <Undo2 size={15} strokeWidth={2.1} />
              </button>
              <button
                type="button"
                className="pk-mini-btn"
                disabled={!canRedo}
                onClick={onRedo}
                aria-label={t('nav.redo')}
                title={t('nav.redoHint')}
              >
                <Redo2 size={15} strokeWidth={2.1} />
              </button>
            </div>

            {/* Collapse floating palette right onto this arrow button's position */}
            <button
              ref={collapseBtnRef}
              type="button"
              className="pk-utility-btn pk-collapse-btn"
              onClick={() => {
                if (isSummoned && onDismissSummoned) {
                  onDismissSummoned();
                  return;
                }
                const btnRect = collapseBtnRef.current?.getBoundingClientRect();
                const barRect = dockRef.current?.getBoundingClientRect();
                if (btnRect && btnRect.width > 0 && btnRect.height > 0) {
                  const vp = readViewportRect();
                  const { minX, maxX, minY, maxY } = getSafeBounds(vp);
                  const btnCx = btnRect.left + btnRect.width / 2;
                  const btnCy = btnRect.top + btnRect.height / 2;
                  if (barRect && barRect.width > 0 && barRect.height > 0) {
                    lastExpandedSizeRef.current[effectiveOrientation] = {
                      width: Math.ceil(barRect.width),
                      height: Math.ceil(barRect.height),
                    };
                    collapseTailOffsetRef.current = {
                      rightFromBtnCx: Math.max(16, barRect.right - btnCx),
                      bottomFromBtnCy: Math.max(16, barRect.bottom - btnCy),
                    };
                  }
                  const bubbleSize = 52;
                  const bubbleLeft = Math.min(
                    Math.max(btnCx - bubbleSize / 2, minX),
                    Math.max(minX, maxX - bubbleSize),
                  );
                  const bubbleTop = Math.min(
                    Math.max(btnCy - bubbleSize / 2, minY),
                    Math.max(minY, maxY - bubbleSize),
                  );
                  setMeasuredSize({ width: bubbleSize, height: bubbleSize });
                  onChangeDockAnchor(
                    anchorFromDockRect(
                      bubbleLeft,
                      bubbleTop,
                      bubbleSize,
                      bubbleSize,
                      effectiveEdge,
                      vp,
                      false,
                    ),
                  );
                }
                onToggleCollapsed();
              }}
              aria-label={t('tools.minimizePalette')}
              title={t('tools.minimizePalette')}
            >
              {collapseIcon}
            </button>
          </div>
        </div>
      </div>
      {quickArcLayout && (
        <QuickColorArc
          layout={quickArcLayout}
          baseColor={quickArcBaseColor ?? normalizedColor}
          activeT={quickArcT}
          onChangeT={updateQuickArcT}
          onSelectColor={handleSelectQuickArcColor}
          onClose={closeQuickArc}
        />
      )}
      {quickToolArcLayout && (
        <QuickToolArc
          layout={quickToolArcLayout}
          items={quickToolSlots}
          activeIndex={quickToolArcIdx}
          color={normalizedColor}
          opacity={opacity}
          onChangeIndex={updateQuickToolArcIdx}
          onSelectItem={handleSelectQuickToolItem}
          onClose={closeQuickToolArc}
        />
      )}
      {quickEraserArcLayout && (
        <QuickEraserArc
          layout={quickEraserArcLayout}
          actions={quickEraserActions}
          activeIndex={quickEraserArcIdx}
          canClearPage={canClearPage}
          onChangeIndex={updateQuickEraserArcIdx}
          onSelectAction={handleSelectQuickEraserAction}
          onClose={closeQuickEraserArc}
        />
      )}
    </div>
  );
};
