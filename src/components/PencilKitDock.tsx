import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  GripHorizontal,
  GripVertical,
  PenTool,
  Redo2,
  Undo2,
} from 'lucide-react';
import { StrokeTool } from '../gen/coloring/v1/artwork_pb';
import { getBrushRuntimeSpec, type ConcreteStrokeTool } from '../lib/brushes/runtimeRegistry';
import { normalizeHex } from '../lib/color';
import { useI18n } from '../lib/i18n';
import { instrumentSound } from '../lib/soundEffects';
import { BrushToolArtwork, getBrushUiMeta, PaintBucketArtwork } from './brushes/uiRegistry';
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
  mapArcTToOpacity,
  mapArcTToSize,
  mapOpacityToArcT,
  mapSizeToArcT,
  QUICK_SIZE_STEP,
  QuickValueArc,
  type QuickValueArcKind,
} from './QuickValueArc';
import {
  penInteraction,
  shouldIgnoreControlTouch,
  shouldTakeControlPointer,
} from '../lib/pencilInteraction';
import {
  anchorFromDockRect,
  computeClampedDockRect,
  computeCrossOrientationPressure,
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
  type ViewportRect,
} from '../lib/dockLayout';

export type DockToolId = 'fill' | 'pencil' | 'pen' | 'marker' | 'crayon' | 'eraser';

interface PencilKitDockProps {
  activeTool: DockToolId;
  activeBrush: ConcreteStrokeTool;
  color: string;
  brushSize?: number;
  opacity: number;
  canvasWidth?: number;
  canvasScale?: number;
  colorPickerOpen: boolean;
  brushPickerOpen: boolean;
  eyedropperActive: boolean;
  collapsed: boolean;
  dockAnchor: DockAnchor;
  canUndo: boolean;
  canRedo: boolean;
  canClearPage?: boolean;
  pencilOnly?: boolean;
  onChangeDockAnchor: (next: DockAnchor) => void;
  onDockRectChange?: (rect: ClampedDockRect) => void;
  onSelectTool: (tool: DockToolId) => void;
  onTapActiveTool: (tool: DockToolId) => void;
  onOpenBrushPicker: () => void;
  onOpenColorMixer: () => void;
  onQuickSelectColor?: (hex: string) => void;
  onChangeSize?: (nextSize: number) => void;
  onChangeOpacity?: (nextOpacity: number) => void;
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
  <svg viewBox="0 0 40 88" className="pk-tool-svg" aria-hidden="true">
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
    {/* Crisp sleeve extending past bottom clip edge */}
    <rect
      x="11"
      y="29"
      width="18"
      height="63"
      fill="url(#pk-eraser-grad)"
      stroke="var(--pk-tool-stroke)"
      strokeWidth="1.4"
    />
    {/* Classic Apple Notes blue collar band */}
    <rect x="11.7" y="29.8" width="16.6" height="7" fill="var(--pk-tool-eraser-band)" />
    <rect x="14" y="13" width="3" height="12" rx="1.5" fill="var(--pk-tool-sheen)" />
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
  color,
  brushSize,
  opacity,
  canvasWidth = 1000,
  canvasScale = 1,
  colorPickerOpen,
  brushPickerOpen,
  eyedropperActive,
  collapsed,
  dockAnchor,
  canUndo,
  canRedo,
  canClearPage = false,
  pencilOnly = false,
  onChangeDockAnchor,
  onDockRectChange,
  onSelectTool,
  onTapActiveTool,
  onOpenBrushPicker,
  onOpenColorMixer,
  onQuickSelectColor,
  onChangeSize,
  onChangeOpacity,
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
  const prevToolSigRef = useRef<string>(`${activeTool}:${activeBrush}`);
  useEffect(() => {
    if (activeTool === 'fill') {
      setLastPrimaryIsFill(true);
    } else if (activeTool !== 'eraser') {
      setLastPrimaryIsFill(false);
    }
    const sig = `${activeTool}:${activeBrush}`;
    if (prevToolSigRef.current !== sig) {
      prevToolSigRef.current = sig;
      setToolPopSeq((seq) => seq + 1);
    }
  }, [activeTool, activeBrush]);

  const [quickArcLayout, setQuickArcLayout] = useState<QuickColorArcLayout | null>(null);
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
  const wheelListenersCleanupRef = useRef<(() => void) | null>(null);
  const normalizedColorRef = useRef(normalizedColor);
  normalizedColorRef.current = normalizedColor;
  const wheelBtnRef = useRef<HTMLButtonElement | null>(null);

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

  const effectiveStrokeTool: StrokeTool =
    activeTool === 'eraser' ? StrokeTool.ERASER : activeBrush;
  const activeBrushSpec = getBrushRuntimeSpec(effectiveStrokeTool);
  const resolvedBrushSize = brushSize ?? activeBrushSpec.defaultSize;
  const isFillTool = activeTool === 'fill';

  const [quickValueArc, setQuickValueArc] = useState<{
    kind: QuickValueArcKind;
    layout: QuickColorArcLayout;
    initialT: number;
    initialValue: number;
  } | null>(null);
  const [quickValueT, setQuickValueT] = useState<number | null>(null);
  const quickValueArcRef = useRef(quickValueArc);
  quickValueArcRef.current = quickValueArc;
  const quickValueTRef = useRef<number | null>(null);
  const quickValueTickBucketRef = useRef<number | null>(null);
  const quickValueHoldTimerRef = useRef<number | null>(null);
  const quickValuePointerIdRef = useRef<number | null>(null);
  const quickValueStartPosRef = useRef<{ x: number; y: number } | null>(null);
  const quickValueOpenedByHoldRef = useRef(false);
  const quickValueOpenedByDragRef = useRef(false);
  const quickValueSuppressClickUntilRef = useRef(0);
  const valueArcListenersCleanupRef = useRef<(() => void) | null>(null);
  const onChangeSizeRef = useRef(onChangeSize);
  onChangeSizeRef.current = onChangeSize;
  const onChangeOpacityRef = useRef(onChangeOpacity);
  onChangeOpacityRef.current = onChangeOpacity;
  const activeBrushSpecRef = useRef(activeBrushSpec);
  activeBrushSpecRef.current = activeBrushSpec;
  const resolvedBrushSizeRef = useRef(resolvedBrushSize);
  resolvedBrushSizeRef.current = resolvedBrushSize;
  const opacityRef = useRef(opacity);
  opacityRef.current = opacity;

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
    horizontal: { width: 430, height: 66 },
    vertical: { width: 66, height: 420 },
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
        ? { width: 66, height: 420 }
        : { width: 430, height: 66 },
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
  const dragRef = useRef<{
    pointerId: number;
    pointerType: string;
    startX: number;
    startY: number;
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
  } | null>(null);
  const suppressClickRef = useRef(false);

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
    setQuickArcT(null);
    setQuickArcLayout(null);
  }, [clearQuickArcTimer, detachWheelListeners]);

  const clearQuickValueTimer = useCallback(() => {
    if (quickValueHoldTimerRef.current !== null) {
      window.clearTimeout(quickValueHoldTimerRef.current);
      quickValueHoldTimerRef.current = null;
    }
  }, []);

  const detachValueArcListeners = useCallback(() => {
    valueArcListenersCleanupRef.current?.();
    valueArcListenersCleanupRef.current = null;
  }, []);

  const closeQuickValueArc = useCallback(() => {
    clearQuickValueTimer();
    detachValueArcListeners();
    quickValuePointerIdRef.current = null;
    quickValueStartPosRef.current = null;
    quickValueOpenedByHoldRef.current = false;
    quickValueOpenedByDragRef.current = false;
    quickValueTRef.current = null;
    quickValueTickBucketRef.current = null;
    quickValueArcRef.current = null;
    setQuickValueT(null);
    setQuickValueArc(null);
  }, [clearQuickValueTimer, detachValueArcListeners]);

  useEffect(
    () => () => {
      clearQuickValueTimer();
      detachValueArcListeners();
    },
    [clearQuickValueTimer, detachValueArcListeners],
  );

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
      closeQuickValueArc();
      closeQuickEraserArc();
    }
  }, [
    colorPickerOpen,
    brushPickerOpen,
    collapsed,
    closeQuickArc,
    closeQuickToolArc,
    closeQuickValueArc,
    closeQuickEraserArc,
  ]);

  useEffect(() => {
    if (isFillTool && quickValueArc?.kind === 'size') {
      closeQuickValueArc();
    }
  }, [isFillTool, quickValueArc?.kind, closeQuickValueArc]);

  useEffect(() => {
    if (!quickArcLayout && !quickToolArcLayout && !quickValueArc && !quickEraserArcLayout) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        closeQuickArc();
        closeQuickToolArc();
        closeQuickValueArc();
        closeQuickEraserArc();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    quickArcLayout,
    quickToolArcLayout,
    quickValueArc,
    quickEraserArcLayout,
    closeQuickArc,
    closeQuickToolArc,
    closeQuickValueArc,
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
      closeQuickArc();
      closeQuickValueArc();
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
      mode: 'hold' | 'drag',
      clientX?: number,
      clientY?: number,
    ) => {
      if (quickArcLayoutRef.current) return;
      closeQuickToolArc();
      closeQuickValueArc();
      closeQuickEraserArc();
      const rect = (wheelBtnRef.current ?? anchorBtn)?.getBoundingClientRect();
      if (!rect) return;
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
      quickArcTRef.current = null;
      quickArcTickBucketRef.current = null;
      setQuickArcLayout(layout);
      instrumentSound.playMenuClickSound(1.22);

      if (clientX !== undefined && clientY !== undefined) {
        updateQuickArcT(resolveQuickColorArcT(clientX, clientY, layout, 22));
      } else {
        setQuickArcT(null);
      }
    },
    [closeQuickToolArc, effectiveEdge, updateQuickArcT],
  );

  const handleWheelPointerDown = useCallback(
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

      detachWheelListeners();
      quickArcOpenedByHoldRef.current = false;
      quickArcOpenedByDragRef.current = false;
      quickArcSuppressClickUntilRef.current = 0;
      quickArcPointerIdRef.current = e.pointerId;
      quickArcStartPosRef.current = { x: e.clientX, y: e.clientY };
      clearQuickArcTimer();

      const btn = e.currentTarget;
      try {
        btn.setPointerCapture(e.pointerId);
      } catch {
        // Ignore synthetic pointer capture errors
      }

      const onWindowMove = (moveEvent: PointerEvent) => {
        if (quickArcPointerIdRef.current !== moveEvent.pointerId) return;
        const activeLayout = quickArcLayoutRef.current;
        if (!activeLayout) {
          const start = quickArcStartPosRef.current;
          if (start && Math.hypot(moveEvent.clientX - start.x, moveEvent.clientY - start.y) >= 7) {
            clearQuickArcTimer();
            openQuickArc(btn, 'drag', moveEvent.clientX, moveEvent.clientY);
          }
          return;
        }
        const nextT = resolveQuickColorArcT(moveEvent.clientX, moveEvent.clientY, activeLayout, 22);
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
            sampleQuickShadeColor(normalizedColorRef.current, finalT),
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
        if (quickArcPointerIdRef.current !== e.pointerId) return;
        openQuickArc(btn, 'hold');
      }, 220);
    },
    [
      pencilOnly,
      clearQuickArcTimer,
      detachWheelListeners,
      openQuickArc,
      updateQuickArcT,
      closeQuickArc,
    ],
  );

  const applyQuickValueT = useCallback((kind: QuickValueArcKind, tVal: number) => {
    if (kind === 'size') {
      const spec = activeBrushSpecRef.current;
      const nextSize = mapArcTToSize(tVal, spec.minSize, spec.maxSize, QUICK_SIZE_STEP);
      onChangeSizeRef.current?.(nextSize);
    } else {
      const nextOpacity = mapArcTToOpacity(tVal);
      onChangeOpacityRef.current?.(nextOpacity);
    }
  }, []);

  const updateQuickValueT = useCallback(
    (nextT: number | null) => {
      quickValueTRef.current = nextT;
      setQuickValueT(nextT);
      const active = quickValueArcRef.current;
      if (active && nextT !== null) {
        applyQuickValueT(active.kind, nextT);
      }
      const bucket = nextT === null ? null : Math.round(nextT * 10);
      if (bucket !== quickValueTickBucketRef.current) {
        quickValueTickBucketRef.current = bucket;
        if (bucket !== null) {
          instrumentSound.playQuickColorTickSound(bucket, 11);
        }
      }
    },
    [applyQuickValueT],
  );

  const commitQuickValueT = useCallback(
    (tVal: number) => {
      const active = quickValueArcRef.current;
      if (active) {
        applyQuickValueT(active.kind, tVal);
      }
      closeQuickValueArc();
    },
    [applyQuickValueT, closeQuickValueArc],
  );

  const openQuickValueArc = useCallback(
    (
      kind: QuickValueArcKind,
      anchorBtn: HTMLElement | null,
      mode: 'tap' | 'hold' | 'drag',
      clientX?: number,
      clientY?: number,
    ) => {
      closeQuickArc();
      closeQuickToolArc();
      closeQuickEraserArc();
      const rect = anchorBtn?.getBoundingClientRect();
      if (!rect) return;
      const vp = readViewportRect();
      const layout = computeQuickColorArcLayout({
        anchorX: rect.left + rect.width / 2,
        anchorY: rect.top + rect.height / 2,
        edge: effectiveEdge,
        viewportWidth: vp.width,
        viewportHeight: vp.height,
      });
      const spec = activeBrushSpecRef.current;
      const initialValue = kind === 'size' ? resolvedBrushSizeRef.current : opacityRef.current;
      const initialT =
        kind === 'size'
          ? mapSizeToArcT(initialValue, spec.minSize, spec.maxSize)
          : mapOpacityToArcT(initialValue);

      const nextState = { kind, layout, initialT, initialValue };
      quickValueOpenedByHoldRef.current = mode !== 'tap';
      quickValueOpenedByDragRef.current = mode === 'drag';
      if (mode !== 'tap') {
        quickValueSuppressClickUntilRef.current = performance.now() + 450;
      }
      quickValueArcRef.current = nextState;
      quickValueTRef.current = null;
      quickValueTickBucketRef.current = null;
      setQuickValueArc(nextState);
      instrumentSound.playMenuClickSound(1.22);

      if (clientX !== undefined && clientY !== undefined) {
        updateQuickValueT(resolveQuickColorArcT(clientX, clientY, layout, 22));
      } else {
        setQuickValueT(null);
      }
    },
    [closeQuickArc, closeQuickToolArc, effectiveEdge, updateQuickValueT],
  );

  const handleValueButtonPointerDown = useCallback(
    (kind: QuickValueArcKind, e: React.PointerEvent<HTMLButtonElement>) => {
      if (kind === 'size' && isFillTool) return;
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

      detachValueArcListeners();
      quickValueOpenedByHoldRef.current = false;
      quickValueOpenedByDragRef.current = false;
      quickValueSuppressClickUntilRef.current = 0;
      quickValuePointerIdRef.current = e.pointerId;
      quickValueStartPosRef.current = { x: e.clientX, y: e.clientY };
      clearQuickValueTimer();

      const btn = e.currentTarget;
      const alreadyOpenSameKind = quickValueArcRef.current?.kind === kind;
      try {
        btn.setPointerCapture(e.pointerId);
      } catch {
        // Ignore synthetic pointer capture errors
      }

      const onWindowMove = (moveEvent: PointerEvent) => {
        if (quickValuePointerIdRef.current !== moveEvent.pointerId) return;
        const active = quickValueArcRef.current;
        if (!active || active.kind !== kind) {
          const start = quickValueStartPosRef.current;
          if (start && Math.hypot(moveEvent.clientX - start.x, moveEvent.clientY - start.y) >= 7) {
            clearQuickValueTimer();
            openQuickValueArc(kind, btn, 'drag', moveEvent.clientX, moveEvent.clientY);
          }
          return;
        }
        const nextT = resolveQuickColorArcT(moveEvent.clientX, moveEvent.clientY, active.layout, 22);
        updateQuickValueT(nextT);
      };

      const finishValuePointer = (upEvent: PointerEvent, cancelled: boolean) => {
        if (quickValuePointerIdRef.current !== upEvent.pointerId) return;
        clearQuickValueTimer();
        detachValueArcListeners();
        quickValuePointerIdRef.current = null;
        quickValueStartPosRef.current = null;
        try {
          if (btn.hasPointerCapture(upEvent.pointerId)) {
            btn.releasePointerCapture(upEvent.pointerId);
          }
        } catch {
          // Ignore synthetic pointer capture errors
        }
        const active = quickValueArcRef.current;
        if (!active || active.kind !== kind || alreadyOpenSameKind) return;
        quickValueSuppressClickUntilRef.current = performance.now() + 450;
        if (cancelled) {
          if (active.kind === 'size') {
            onChangeSizeRef.current?.(active.initialValue);
          } else {
            onChangeOpacityRef.current?.(active.initialValue);
          }
          closeQuickValueArc();
          return;
        }
        const resolvedAtUp = resolveQuickColorArcT(
          upEvent.clientX,
          upEvent.clientY,
          active.layout,
          22,
        );
        const finalT = resolvedAtUp !== null ? resolvedAtUp : quickValueTRef.current;
        if (finalT !== null) {
          commitQuickValueT(finalT);
          return;
        }
        if (quickValueOpenedByDragRef.current) {
          if (active.kind === 'size') {
            onChangeSizeRef.current?.(active.initialValue);
          } else {
            onChangeOpacityRef.current?.(active.initialValue);
          }
          closeQuickValueArc();
        }
      };

      const onWindowUp = (upEvent: PointerEvent) => finishValuePointer(upEvent, false);
      const onWindowCancel = (cancelEvent: PointerEvent) => finishValuePointer(cancelEvent, true);

      window.addEventListener('pointermove', onWindowMove);
      window.addEventListener('pointerup', onWindowUp);
      window.addEventListener('pointercancel', onWindowCancel);
      valueArcListenersCleanupRef.current = () => {
        window.removeEventListener('pointermove', onWindowMove);
        window.removeEventListener('pointerup', onWindowUp);
        window.removeEventListener('pointercancel', onWindowCancel);
      };

      if (!alreadyOpenSameKind) {
        quickValueHoldTimerRef.current = window.setTimeout(() => {
          quickValueHoldTimerRef.current = null;
          if (quickValuePointerIdRef.current !== e.pointerId) return;
          openQuickValueArc(kind, btn, 'hold');
        }, 220);
      }
    },
    [
      isFillTool,
      pencilOnly,
      clearQuickValueTimer,
      detachValueArcListeners,
      openQuickValueArc,
      updateQuickValueT,
      commitQuickValueT,
      closeQuickValueArc,
    ],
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
        onChangeSizeRef.current?.(action.size);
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
      closeQuickArc();
      closeQuickToolArc();
      closeQuickValueArc();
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
    [closeQuickArc, closeQuickToolArc, closeQuickValueArc, effectiveEdge, updateQuickEraserArcIdx],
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
  }, [closeQuickArc, closeQuickToolArc]);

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
      const el = dockRef.current;
      const rect = el?.getBoundingClientRect() ?? e.currentTarget.getBoundingClientRect();
      const offsetX = e.clientX - rect.left;
      const offsetY = e.clientY - rect.top;
      const isCurVertical = dockAnchor.orientation === 'vertical';
      const grabRatioAlongMain = isCurVertical
        ? Math.min(1, Math.max(0, offsetY / Math.max(1, rect.height)))
        : Math.min(1, Math.max(0, offsetX / Math.max(1, rect.width)));

      dragRef.current = {
        pointerId: e.pointerId,
        pointerType: e.pointerType,
        startX: e.clientX,
        startY: e.clientY,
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
      };
      suppressClickRef.current = false;
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Ignore synthetic pointer capture errors
      }
    },
    [dockAnchor, pencilOnly, viewport.width],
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
  }, [collapsed]);

  const endDockDrag = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;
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
      dragRef.current = null;
      setIsDragging(false);
      setLiveDragPos(null);
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore synthetic pointer capture errors
      }
    },
    [collapsed, onChangeDockAnchor],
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

  if (collapsed) {
    return (
      <div
        ref={dockRef}
        className={`pk-dock-minimized-wrap ${isDragging ? 'dragging' : ''}`}
        data-edge={effectiveEdge}
        style={{ left: clampedRect.left, top: clampedRect.top }}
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
      className={`pk-dock-wrap ${isVertical ? 'vertical' : 'horizontal'} ${isDragging ? 'dragging' : ''}`}
      data-edge={effectiveEdge}
      data-orientation={effectiveOrientation}
      style={{ left: clampedRect.left, top: clampedRect.top }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div
        className={`pk-capsule ${isVertical ? 'vertical' : 'horizontal'} ${isDragging ? 'dragging' : ''}`}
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

        {/* Unified 2-Slot Hotbar: Active Tool (Fill or Brush) + Eraser */}
        <div className="pk-tools-group" role="group" aria-label={t('tools.toolsGroup')}>
          {(() => {
            const isFillSelected = activeTool === 'fill' && !eyedropperActive;
            const isBrushSelected =
              activeTool !== 'fill' && activeTool !== 'eraser' && !eyedropperActive;
            const isPrimarySelected = isFillSelected || isBrushSelected;
            const showFillInPrimary = activeTool === 'fill' || (activeTool === 'eraser' && lastPrimaryIsFill);
            const isEraserSelected = activeTool === 'eraser' && !eyedropperActive;
            const activeBrushMeta = getBrushUiMeta(activeBrush);
            const primaryLabel = showFillInPrimary ? t('brushes.fill.name') : t(activeBrushMeta.nameKey);
            const eraserLabel = t('tools.eraser');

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
                      <svg className="pk-tool-svg" viewBox="0 0 44 68" aria-hidden="true">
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

        <div className="pk-divider" aria-hidden="true" />

        {/* Active Color Wheel (tap for full mixer, hold or click-drag for radial shade gradient) + History + Collapse */}
        <div className="pk-colors-group">
          <div className="pk-tail-actions">
            <button
              ref={wheelBtnRef}
              type="button"
              className={`pk-wheel-btn ${colorPickerOpen || Boolean(quickArcLayout) ? 'active' : ''}`}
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
              aria-expanded={colorPickerOpen || Boolean(quickArcLayout)}
              title={t('tools.colorsTitle', { color })}
            >
              <span className="pk-wheel-ring" aria-hidden="true" />
              <span
                className="pk-wheel-center"
                style={{ backgroundColor: color, opacity }}
                aria-hidden="true"
              />
            </button>

            {/* Live Brush Size button (scaled dot in ring; tap or click-drag for radial tapered size arc) */}
            {(() => {
              const sizeT = mapSizeToArcT(
                resolvedBrushSize,
                activeBrushSpec.minSize,
                activeBrushSpec.maxSize,
              );
              const sizeDotPx = Math.round(5 + sizeT * 15);
              const sizePct = Math.round(sizeT * 100);
              const dotTint = activeTool === 'eraser' ? '#E87996' : normalizedColor;
              const isSizeOpen = quickValueArc?.kind === 'size';
              return (
                <button
                  type="button"
                  disabled={isFillTool}
                  className={`pk-value-btn pk-size-btn ${isSizeOpen ? 'active' : ''} ${isFillTool ? 'is-disabled' : ''}`}
                  onPointerDown={(e) => handleValueButtonPointerDown('size', e)}
                  onContextMenu={(e) => e.preventDefault()}
                  onClick={(e) => {
                    if (isFillTool) return;
                    if (
                      quickValueOpenedByHoldRef.current ||
                      performance.now() < quickValueSuppressClickUntilRef.current
                    ) {
                      quickValueOpenedByHoldRef.current = false;
                      return;
                    }
                    if (quickValueArc?.kind === 'size') {
                      closeQuickValueArc();
                      return;
                    }
                    openQuickValueArc('size', e.currentTarget, 'tap');
                  }}
                  onKeyDown={(e) => {
                    if (isFillTool) return;
                    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
                      e.preventDefault();
                      const nextT = Math.min(1, sizeT + 0.05);
                      applyQuickValueT('size', nextT);
                    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
                      e.preventDefault();
                      const nextT = Math.max(0, sizeT - 0.05);
                      applyQuickValueT('size', nextT);
                    }
                  }}
                  aria-label={t('tools.size')}
                  aria-haspopup="dialog"
                  aria-expanded={isSizeOpen}
                  title={`${t('tools.size')} (${sizePct}%)`}
                >
                  <span className="pk-size-ring" aria-hidden="true">
                    <span
                      className="pk-size-dot"
                      style={{
                        width: sizeDotPx,
                        height: sizeDotPx,
                        backgroundColor: dotTint,
                        opacity: activeTool === 'eraser' ? 0.95 : Math.max(0.32, opacity),
                      }}
                    />
                  </span>
                </button>
              );
            })()}

            {/* Live Opacity button (checkerboard ring + translucent fill; tap or click-drag for radial opacity arc) */}
            {(() => {
              const opacityPct = Math.round(opacity * 100);
              const fillTint = activeTool === 'eraser' ? '#E87996' : normalizedColor;
              const isOpacityOpen = quickValueArc?.kind === 'opacity';
              return (
                <button
                  type="button"
                  className={`pk-value-btn pk-opacity-btn ${isOpacityOpen ? 'active' : ''}`}
                  onPointerDown={(e) => handleValueButtonPointerDown('opacity', e)}
                  onContextMenu={(e) => e.preventDefault()}
                  onClick={(e) => {
                    if (
                      quickValueOpenedByHoldRef.current ||
                      performance.now() < quickValueSuppressClickUntilRef.current
                    ) {
                      quickValueOpenedByHoldRef.current = false;
                      return;
                    }
                    if (quickValueArc?.kind === 'opacity') {
                      closeQuickValueArc();
                      return;
                    }
                    openQuickValueArc('opacity', e.currentTarget, 'tap');
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
                      e.preventDefault();
                      const nextT = Math.min(1, mapOpacityToArcT(opacity) + 0.05);
                      applyQuickValueT('opacity', nextT);
                    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
                      e.preventDefault();
                      const nextT = Math.max(0, mapOpacityToArcT(opacity) - 0.05);
                      applyQuickValueT('opacity', nextT);
                    }
                  }}
                  aria-label={
                    !isFillTool && effectiveStrokeTool === StrokeTool.SMUDGE
                      ? t('tools.intensity')
                      : t('tools.opacity')
                  }
                  aria-haspopup="dialog"
                  aria-expanded={isOpacityOpen}
                  title={`${
                    !isFillTool && effectiveStrokeTool === StrokeTool.SMUDGE
                      ? t('tools.intensity')
                      : t('tools.opacity')
                  } (${opacityPct}%)`}
                >
                  <span className="pk-opacity-ring" aria-hidden="true" />
                  <span className="pk-opacity-center" aria-hidden="true">
                    <span
                      className="pk-opacity-center-fill"
                      style={{ backgroundColor: fillTint, opacity }}
                    />
                  </span>
                </button>
              );
            })()}

            <div className="pk-divider pk-tail-divider" aria-hidden="true" />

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
          baseColor={normalizedColor}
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
      {quickValueArc && (
        <QuickValueArc
          kind={quickValueArc.kind}
          layout={quickValueArc.layout}
          activeTool={effectiveStrokeTool}
          isEraser={activeTool === 'eraser'}
          color={normalizedColor}
          size={resolvedBrushSize}
          opacity={opacity}
          canvasWidth={canvasWidth}
          canvasScale={canvasScale}
          initialT={quickValueArc.initialT}
          activeT={quickValueT}
          onChangeT={updateQuickValueT}
          onCommitT={commitQuickValueT}
          onClose={closeQuickValueArc}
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
