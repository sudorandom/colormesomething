import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Eye,
  EyeOff,
  GripHorizontal,
  GripVertical,
  PenTool,
  Plus,
  Redo2,
  Undo2,
} from 'lucide-react';
import { StrokeTool } from '../gen/coloring/v1/artwork_pb';
import { isLightColor } from '../lib/color';
import {
  penInteraction,
  shouldIgnoreControlTouch,
  shouldTakeControlPointer,
} from '../lib/pencilInteraction';
import {
  anchorFromDockRect,
  computeClampedDockRect,
  computeCrossOrientationPressure,
  detectDockEdgeForDrag,
  getSafeBounds,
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
  color: string;
  opacity: number;
  paletteColors: string[];
  selectedSwatchIndex: number | null;
  eyedropperActive: boolean;
  collapsed: boolean;
  dockAnchor: DockAnchor;
  canUndo: boolean;
  canRedo: boolean;
  isBlankPage: boolean;
  traceMode: boolean;
  guideVisible: boolean;
  guideOpacity: number;
  guidePopoverOpen: boolean;
  pencilOnly?: boolean;
  onChangeDockAnchor: (next: DockAnchor) => void;
  onDockRectChange?: (rect: ClampedDockRect) => void;
  onSelectTool: (tool: DockToolId) => void;
  onTapActiveTool: (tool: DockToolId) => void;
  onSelectSwatch: (hex: string, index: number) => void;
  onEditSwatch: (hex: string, index: number) => void;
  onOpenColorMixer: () => void;
  onAddQuickColor: () => void;
  onToggleCollapsed: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onSwitchTraceMode: (nextTraceMode: boolean) => void;
  onToggleGuidePopover: () => void;
}

/**
 * Authored upright SVG illustrations modeled on iPadOS Apple Notes / PencilKit tools.
 * Each coloring tool reflects the user's live color and opacity on its tip and barrel band.
 */
const PaintBucketArtwork: React.FC<{ color: string; opacity: number; gradId: string }> = ({
  color,
  opacity,
  gradId,
}) => {
  const paintOpacity = Math.max(0.55, opacity);
  return (
    <>
      {/* Wire bucket bail anchored at side rivet ears */}
      <path
        d="M11 28 C11 16.5 33 16.5 33 28"
        fill="none"
        stroke="var(--pk-tool-handle)"
        strokeWidth="1.9"
        strokeLinecap="round"
      />
      {/* Rounded paint bucket body */}
      <path
        d="M11 28 L33 28 L31.2 50 C30.9 53 28.4 55 24.8 55 L19.2 55 C15.6 55 13.1 53 12.8 50 Z"
        fill={`url(#${gradId})`}
        stroke="var(--pk-tool-stroke)"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      {/* Open oval rim brimming with glossy liquid paint */}
      <ellipse
        cx="22"
        cy="28"
        rx="11.2"
        ry="3.9"
        fill={color}
        fillOpacity={paintOpacity}
        stroke="var(--pk-tool-rim)"
        strokeWidth="1.7"
      />
      {/* Specular highlight across the liquid paint surface */}
      <path
        d="M16 27.6 C18.2 26.2 23.6 26 26.6 27.1"
        fill="none"
        stroke="var(--pk-tool-sheen)"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
      {/* Thick glossy paint drips spilling over the front rim down the can */}
      <path
        d="M11.6 29.2 C14.4 31.6 29.6 31.6 32.4 29.2 L32.1 33.4 C30.2 34.4 28.6 33.4 28.2 35.6 L27.9 39.2 C27.8 41.2 24.6 41.2 24.5 39.2 L24.3 34.4 C22.5 34.8 20.6 34.7 19.6 36.2 L19.1 45.2 C19 47.7 15.2 47.7 15.1 45.2 L14.8 35.5 C13.6 34.8 12.4 34.4 11.9 33.5 Z"
        fill={color}
        fillOpacity={paintOpacity}
        stroke="var(--pk-tool-stroke)"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      {/* Glossy gleam highlights on the paint drips */}
      <ellipse cx="16.8" cy="43.8" rx="0.9" ry="1.7" fill="var(--pk-tool-sheen)" />
      <circle cx="26.1" cy="38.4" r="0.85" fill="var(--pk-tool-sheen)" />
      {/* Side rivet ears for the wire bail */}
      <circle
        cx="10.8"
        cy="28.4"
        r="1.5"
        fill="var(--pk-tool-ring)"
        stroke="var(--pk-tool-stroke)"
        strokeWidth="1"
      />
      <circle
        cx="33.2"
        cy="28.4"
        r="1.5"
        fill="var(--pk-tool-ring)"
        stroke="var(--pk-tool-stroke)"
        strokeWidth="1"
      />
    </>
  );
};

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

const PencilToolSvg: React.FC<{ color: string; opacity: number }> = ({ color, opacity }) => (
  <svg viewBox="0 0 40 88" className="pk-tool-svg" aria-hidden="true">
    <defs>
      <linearGradient id="pk-pencil-grad" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stopColor="var(--pk-tool-barrel-lo)" />
        <stop offset="32%" stopColor="var(--pk-tool-barrel-hi)" />
        <stop offset="68%" stopColor="var(--pk-tool-barrel-mid)" />
        <stop offset="100%" stopColor="var(--pk-tool-barrel-lo)" />
      </linearGradient>
    </defs>
    {/* Wood cone */}
    <path
      d="M15.8 14 L12 24 L28 24 L24.2 14 Z"
      fill="var(--pk-tool-wood)"
      stroke="var(--pk-tool-stroke)"
      strokeWidth="1.35"
      strokeLinejoin="round"
    />
    {/* Graphite/colored tip */}
    <path d="M20 4 L15.8 14 L24.2 14 Z" fill={color} fillOpacity={Math.max(0.45, opacity)} />
    {/* Crisp outline on tip */}
    <path
      d="M20 4 L12 24 L28 24 Z"
      fill="none"
      stroke="var(--pk-tool-stroke)"
      strokeWidth="1.4"
      strokeLinejoin="round"
    />
    {/* Wooden hexagonal barrel extending past bottom clip edge */}
    <path
      d="M12 24 L12 92 L28 92 L28 24 Z"
      fill="url(#pk-pencil-grad)"
      stroke="var(--pk-tool-stroke)"
      strokeWidth="1.4"
    />
    {/* Colored collar band */}
    <rect x="12.7" y="29" width="14.6" height="8" fill={color} fillOpacity={Math.max(0.38, opacity)} />
    {/* Facet lines */}
    <line x1="17.2" y1="24" x2="17.2" y2="92" stroke="var(--pk-tool-facet)" strokeWidth="1.1" />
    <line x1="22.8" y1="24" x2="22.8" y2="92" stroke="var(--pk-tool-facet)" strokeWidth="1.1" />
  </svg>
);

const PenToolSvg: React.FC<{ color: string; opacity: number }> = ({ color, opacity }) => (
  <svg viewBox="0 0 40 88" className="pk-tool-svg" aria-hidden="true">
    <defs>
      <linearGradient id="pk-pen-grad" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stopColor="var(--pk-tool-barrel-lo)" />
        <stop offset="32%" stopColor="var(--pk-tool-barrel-hi)" />
        <stop offset="68%" stopColor="var(--pk-tool-barrel-mid)" />
        <stop offset="100%" stopColor="var(--pk-tool-barrel-lo)" />
      </linearGradient>
    </defs>
    {/* Metallic fountain-pen nib */}
    <path
      d="M20 3.5 L26.2 15.5 L23.2 23 L16.8 23 L13.8 15.5 Z"
      fill="var(--pk-tool-nib)"
      stroke="var(--pk-tool-stroke)"
      strokeWidth="1.35"
      strokeLinejoin="round"
    />
    {/* Ink-dipped tip */}
    <path
      d="M20 3.5 L23 9.8 L17 9.8 Z"
      fill={color}
      fillOpacity={Math.max(0.5, opacity)}
    />
    {/* Nib slit and breather hole (dark ink against metallic silver nib) */}
    <line x1="20" y1="4.5" x2="20" y2="14.5" stroke="#1C1C1E" strokeWidth="1.2" strokeLinecap="round" />
    <circle cx="20" cy="15.2" r="1.55" fill="#1C1C1E" />
    {/* Tapered dark grip section */}
    <path
      d="M15.2 23 L24.8 23 L27.6 31.5 L12.4 31.5 Z"
      fill="var(--pk-tool-grip)"
      stroke="var(--pk-tool-stroke)"
      strokeWidth="1.35"
      strokeLinejoin="round"
    />
    {/* Glossy ink pen barrel extending past bottom clip edge */}
    <rect
      x="11.8"
      y="31.5"
      width="16.4"
      height="60"
      rx="1.5"
      fill="url(#pk-pen-grad)"
      stroke="var(--pk-tool-stroke)"
      strokeWidth="1.4"
    />
    {/* Metallic collar ring */}
    <rect x="12.5" y="32.2" width="15" height="2.6" fill="var(--pk-tool-ring)" />
    {/* Live ink color band */}
    <rect
      x="12.6"
      y="36.5"
      width="14.8"
      height="13"
      fill={color}
      fillOpacity={Math.max(0.38, opacity)}
    />
    {/* Specular barrel highlight */}
    <rect x="14.6" y="34" width="2.4" height="54" rx="1.2" fill="var(--pk-tool-sheen)" />
  </svg>
);

const MarkerToolSvg: React.FC<{ color: string; opacity: number }> = ({ color, opacity }) => (
  <svg viewBox="0 0 40 88" className="pk-tool-svg" aria-hidden="true">
    <defs>
      <linearGradient id="pk-marker-grad" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stopColor="var(--pk-tool-barrel-lo)" />
        <stop offset="32%" stopColor="var(--pk-tool-barrel-hi)" />
        <stop offset="68%" stopColor="var(--pk-tool-barrel-mid)" />
        <stop offset="100%" stopColor="var(--pk-tool-barrel-lo)" />
      </linearGradient>
    </defs>
    {/* Round bullet felt nib */}
    <path
      d="M15 16 L15 10.5 C15 6.2 25 6.2 25 10.5 L25 16 Z"
      fill={color}
      fillOpacity={Math.max(0.42, opacity)}
      stroke="var(--pk-tool-stroke)"
      strokeWidth="1.4"
      strokeLinejoin="round"
    />
    {/* Tapered collar */}
    <path
      d="M13 16 L27 16 L30 27 L10 27 Z"
      fill="var(--pk-tool-collar)"
      stroke="var(--pk-tool-stroke)"
      strokeWidth="1.4"
      strokeLinejoin="round"
    />
    {/* Wide marker barrel extending past bottom clip edge */}
    <rect
      x="10"
      y="27"
      width="20"
      height="65"
      rx="2"
      fill="url(#pk-marker-grad)"
      stroke="var(--pk-tool-stroke)"
      strokeWidth="1.4"
    />
    {/* Color grip band */}
    <rect
      x="10.7"
      y="32"
      width="18.6"
      height="14"
      fill={color}
      fillOpacity={Math.max(0.35, opacity)}
    />
    {/* Soft specular highlight */}
    <rect x="13.5" y="29" width="3" height="58" rx="1.5" fill="var(--pk-tool-sheen)" />
  </svg>
);

const CrayonToolSvg: React.FC<{ color: string; opacity: number }> = ({ color, opacity }) => (
  <svg viewBox="0 0 40 88" className="pk-tool-svg" aria-hidden="true">
    {/* Tapered wax tip */}
    <path
      d="M16.5 7 L23.5 7 L27 23 L13 23 Z"
      fill={color}
      fillOpacity={Math.max(0.45, opacity)}
      stroke="var(--pk-tool-crayon-edge)"
      strokeWidth="1.4"
      strokeLinejoin="round"
    />
    {/* Paper wrapper body extending past bottom clip edge */}
    <rect
      x="11.5"
      y="23"
      width="17"
      height="69"
      rx="1.5"
      fill={color}
      fillOpacity={Math.max(0.34, opacity * 0.88)}
      stroke="var(--pk-tool-crayon-edge)"
      strokeWidth="1.4"
    />
    {/* Classic crayon wrapper stripes */}
    <rect x="12.3" y="29" width="15.4" height="3.2" fill="var(--pk-tool-crayon-mark)" fillOpacity="0.72" />
    <path
      d="M12.3 36 Q16 33.5 20 36 T27.7 36"
      fill="none"
      stroke="var(--pk-tool-crayon-mark)"
      strokeWidth="1.8"
      strokeOpacity="0.65"
    />
    <ellipse cx="20" cy="48" rx="4.5" ry="6.5" fill="var(--pk-tool-crayon-mark)" fillOpacity="0.24" />
    <path
      d="M12.3 61 Q16 58.5 20 61 T27.7 61"
      fill="none"
      stroke="var(--pk-tool-crayon-mark)"
      strokeWidth="1.8"
      strokeOpacity="0.58"
    />
    <rect x="12.3" y="65" width="15.4" height="3.2" fill="var(--pk-tool-crayon-mark)" fillOpacity="0.65" />
    {/* Soft wax/paper specular highlight */}
    <rect x="14.2" y="25" width="2.4" height="60" rx="1.2" fill="var(--pk-tool-sheen)" />
  </svg>
);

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

const TOOLS: { id: DockToolId; label: string }[] = [
  { id: 'fill', label: 'Fill' },
  { id: 'pencil', label: 'Pencil' },
  { id: 'pen', label: 'Ink Pen' },
  { id: 'marker', label: 'Marker' },
  { id: 'crayon', label: 'Crayon' },
  { id: 'eraser', label: 'Eraser' },
];

export function strokeToolToDockId(tool: StrokeTool): DockToolId {
  if (tool === StrokeTool.PENCIL) return 'pencil';
  if (tool === StrokeTool.PEN) return 'pen';
  if (tool === StrokeTool.CRAYON) return 'crayon';
  if (tool === StrokeTool.ERASER) return 'eraser';
  return 'marker';
}

export const PencilKitDock: React.FC<PencilKitDockProps> = ({
  activeTool,
  color,
  opacity,
  paletteColors,
  selectedSwatchIndex,
  eyedropperActive,
  collapsed,
  dockAnchor,
  canUndo,
  canRedo,
  isBlankPage,
  traceMode,
  guideVisible,
  guideOpacity,
  guidePopoverOpen,
  pencilOnly = false,
  onChangeDockAnchor,
  onDockRectChange,
  onSelectTool,
  onTapActiveTool,
  onSelectSwatch,
  onEditSwatch,
  onOpenColorMixer,
  onAddQuickColor,
  onToggleCollapsed,
  onUndo,
  onRedo,
  onSwitchTraceMode,
  onToggleGuidePopover,
}) => {
  const longPressTimerRef = useRef<number | null>(null);
  const longPressPointerIdRef = useRef<number | null>(null);
  const longPressTriggeredRef = useRef(false);

  const dockRef = useRef<HTMLDivElement>(null);
  const collapseBtnRef = useRef<HTMLButtonElement>(null);
  const lastExpandedSizeRef = useRef<{
    horizontal: { width: number; height: number };
    vertical: { width: number; height: number };
  }>({
    horizontal: { width: 820, height: 66 },
    vertical: { width: 66, height: 680 },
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
        ? { width: 66, height: 680 }
        : { width: 820, height: 66 },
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
  const longPressStartRef = useRef<{ x: number; y: number } | null>(null);

  const effectiveEdge = liveDragPos?.edge ?? dockAnchor.edge;
  const effectiveOrientation = liveDragPos?.orientation ?? dockAnchor.orientation;
  const isVertical = effectiveOrientation === 'vertical';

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
  }, [collapsed, isVertical, traceMode, isBlankPage, paletteColors.length]);

  useEffect(() => {
    const onResize = () => setViewport(readViewportRect());
    const resetTransientPointerState = () => {
      dragRef.current = null;
      setIsDragging(false);
      setLiveDragPos(null);
      longPressPointerIdRef.current = null;
      longPressStartRef.current = null;
      if (longPressTimerRef.current !== null) {
        window.clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = null;
      }
    };
    const onVisibilityChange = () => {
      if (document.hidden) resetTransientPointerState();
    };
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    window.addEventListener('blur', resetTransientPointerState);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
      window.removeEventListener('blur', resetTransientPointerState);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (longPressTimerRef.current !== null) {
        window.clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = null;
      }
    };
  }, []);

  const clampedRestRect = computeClampedDockRect(
    dockAnchor,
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
    [dockAnchor, pencilOnly],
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

  const guidePct = Math.round(guideOpacity * 100);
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
          aria-label="Show drawing tools (drag to move)"
          title="Tap to show tools, drag near any edge to move"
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
        className={`pk-capsule ${isVertical ? 'vertical' : 'horizontal'} ${isBlankPage ? 'blank-page' : ''} ${isDragging ? 'dragging' : ''}`}
        style={pressStyle}
        role="toolbar"
        aria-label="Drawing tools and colors"
        aria-orientation={effectiveOrientation}
        onPointerDown={(e) => {
          const target = e.target as HTMLElement | null;
          if (target?.closest('button, input, .pk-swatch-strip')) return;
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
          aria-label="Drag to move palette"
          title="Drag to move (touch any edge to switch vertical or horizontal)"
        >
          {isVertical ? <GripHorizontal size={15} /> : <GripVertical size={15} />}
        </div>

        {/* Color | Trace toggle + Guide control (hidden on Blank Page) */}
        {!isBlankPage && (
          <>
            <div className="pk-mode-group">
              <div className="pk-mode-seg" role="group" aria-label="Sheet mode">
                <button
                  type="button"
                  className={`pk-mode-btn ${!traceMode ? 'active' : ''}`}
                  aria-pressed={!traceMode}
                  onClick={() => onSwitchTraceMode(false)}
                >
                  Color
                </button>
                <button
                  type="button"
                  className={`pk-mode-btn ${traceMode ? 'active' : ''}`}
                  aria-pressed={traceMode}
                  onClick={() => onSwitchTraceMode(true)}
                >
                  Trace
                </button>
              </div>

              {traceMode && (
                <button
                  type="button"
                  className={`pk-guide-btn ${guideVisible ? 'on' : 'off'} ${guidePopoverOpen ? 'open' : ''}`}
                  aria-expanded={guidePopoverOpen}
                  aria-label="Tracing guide controls"
                  title="Adjust tracing guide visibility and opacity (G)"
                  onClick={onToggleGuidePopover}
                >
                  {guideVisible ? <Eye size={13} /> : <EyeOff size={13} />}
                  <span>{guideVisible ? `${guidePct}%` : 'Off'}</span>
                </button>
              )}
            </div>

            <div className="pk-divider" aria-hidden="true" />
          </>
        )}

        {/* Illustrated PencilKit tools (point inward toward the canvas on all 4 edges) */}
        <div className="pk-tools-group" role="group" aria-label="Tools">
          {TOOLS.map((tool) => {
            const isSelected = activeTool === tool.id && !eyedropperActive;
            return (
              <button
                key={tool.id}
                type="button"
                className={`pk-tool-slot pk-tool-${tool.id} ${isSelected ? 'selected' : ''}`}
                aria-pressed={isSelected}
                aria-label={
                  isSelected
                    ? `${tool.label} selected. Tap again for size and opacity`
                    : `Select ${tool.label}`
                }
                title={isSelected ? `${tool.label} (tap again for options)` : tool.label}
                onClick={() => {
                  if (isSelected) {
                    onTapActiveTool(tool.id);
                  } else {
                    onSelectTool(tool.id);
                  }
                }}
              >
                <span className="pk-tool-visual">
                  {tool.id === 'fill' && (
                    <FillBucketToolSvg
                      color={color}
                      opacity={opacity}
                      selected={isSelected}
                      edge={effectiveEdge}
                    />
                  )}
                  {tool.id === 'pencil' && <PencilToolSvg color={color} opacity={opacity} />}
                  {tool.id === 'pen' && <PenToolSvg color={color} opacity={opacity} />}
                  {tool.id === 'marker' && <MarkerToolSvg color={color} opacity={opacity} />}
                  {tool.id === 'crayon' && <CrayonToolSvg color={color} opacity={opacity} />}
                  {tool.id === 'eraser' && <EraserToolSvg />}
                </span>
              </button>
            );
          })}
        </div>

        <div className="pk-divider" aria-hidden="true" />

        {/* Quick-select sheet-matched color dots + Color Wheel + Collapse */}
        <div className="pk-colors-group">
          <div className="pk-swatch-strip" role="radiogroup" aria-label="Quick-select colors">
            {paletteColors.map((hex, index) => {
              const selected =
                (selectedSwatchIndex === index ||
                  (selectedSwatchIndex === null && hex.toUpperCase() === color.toUpperCase())) &&
                activeTool !== 'eraser' &&
                !eyedropperActive;
              const light = isLightColor(hex);
              return (
                <button
                  key={index}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  aria-label={`Color ${index + 1} (${hex})`}
                  title={selected ? `${hex} (click to change)` : `${hex} (click again or hold to change)`}
                  className={`pk-color-dot ${selected ? 'selected' : ''}`}
                  style={{
                    backgroundColor: hex,
                    boxShadow: light
                      ? 'inset 0 0 0 1px rgba(0, 0, 0, 0.16)'
                      : 'inset 0 0 0 1px var(--border-strong)',
                  }}
                  onPointerDown={(e) => {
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
                    longPressTriggeredRef.current = false;
                    longPressPointerIdRef.current = e.pointerId;
                    longPressStartRef.current = { x: e.clientX, y: e.clientY };
                    if (longPressTimerRef.current !== null) {
                      window.clearTimeout(longPressTimerRef.current);
                    }
                    longPressTimerRef.current = window.setTimeout(() => {
                      longPressTriggeredRef.current = true;
                      longPressPointerIdRef.current = null;
                      longPressStartRef.current = null;
                      onEditSwatch(hex, index);
                    }, 420);
                  }}
                  onPointerMove={(e) => {
                    if (longPressPointerIdRef.current !== e.pointerId || !longPressStartRef.current) return;
                    if (
                      Math.hypot(
                        e.clientX - longPressStartRef.current.x,
                        e.clientY - longPressStartRef.current.y,
                      ) > 10
                    ) {
                      longPressPointerIdRef.current = null;
                      longPressStartRef.current = null;
                      if (longPressTimerRef.current !== null) {
                        window.clearTimeout(longPressTimerRef.current);
                        longPressTimerRef.current = null;
                      }
                    }
                  }}
                  onPointerUp={(e) => {
                    if (longPressPointerIdRef.current !== e.pointerId) return;
                    longPressPointerIdRef.current = null;
                    longPressStartRef.current = null;
                    if (longPressTimerRef.current !== null) {
                      window.clearTimeout(longPressTimerRef.current);
                      longPressTimerRef.current = null;
                    }
                  }}
                  onPointerLeave={(e) => {
                    if (longPressPointerIdRef.current !== e.pointerId) return;
                    longPressPointerIdRef.current = null;
                    longPressStartRef.current = null;
                    if (longPressTimerRef.current !== null) {
                      window.clearTimeout(longPressTimerRef.current);
                      longPressTimerRef.current = null;
                    }
                  }}
                  onPointerCancel={(e) => {
                    if (longPressPointerIdRef.current !== e.pointerId) return;
                    longPressPointerIdRef.current = null;
                    longPressStartRef.current = null;
                    if (longPressTimerRef.current !== null) {
                      window.clearTimeout(longPressTimerRef.current);
                      longPressTimerRef.current = null;
                    }
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    onEditSwatch(hex, index);
                  }}
                  onClick={() => {
                    if (longPressTriggeredRef.current) {
                      longPressTriggeredRef.current = false;
                      return;
                    }
                    if (selected) {
                      if (longPressTimerRef.current !== null) {
                        window.clearTimeout(longPressTimerRef.current);
                        longPressTimerRef.current = null;
                      }
                      onEditSwatch(hex, index);
                      return;
                    }
                    onSelectSwatch(hex, index);
                  }}
                />
              );
            })}

            <button
              type="button"
              className="pk-add-dot"
              onClick={onAddQuickColor}
              aria-label="Add quick-select color"
              title="Add quick-select color"
            >
              <Plus size={14} />
            </button>
          </div>

          <div className="pk-tail-actions">
            {/* Apple PencilKit Conic Rainbow Color Wheel */}
            <button
              type="button"
              className="pk-wheel-btn"
              onClick={onOpenColorMixer}
              aria-label="Open color mixer"
              title="Mix or edit colors"
            >
              <span className="pk-wheel-ring" aria-hidden="true" />
              <span
                className="pk-wheel-center"
                style={{ backgroundColor: color, opacity }}
                aria-hidden="true"
              />
            </button>

            <div className="pk-divider" aria-hidden="true" />

            {/* Undo / Redo on the far right (or bottom in vertical mode) */}
            <div className="pk-history-group" role="group" aria-label="History">
              <button
                type="button"
                className="pk-mini-btn"
                disabled={!canUndo}
                onClick={onUndo}
                aria-label="Undo"
                title="Undo (Cmd+Z or 2-finger tap)"
              >
                <Undo2 size={15} strokeWidth={2.1} />
              </button>
              <button
                type="button"
                className="pk-mini-btn"
                disabled={!canRedo}
                onClick={onRedo}
                aria-label="Redo"
                title="Redo (Cmd+Shift+Z or 3-finger tap)"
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
              aria-label="Minimize tool palette"
              title="Minimize tool palette"
            >
              {collapseIcon}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
