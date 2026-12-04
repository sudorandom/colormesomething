import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, PenTool, Plus } from 'lucide-react';
import { StrokeTool } from '../gen/coloring/v1/artwork_pb';
import { isLightColor } from '../lib/color';

export type DockToolId = 'fill' | 'pencil' | 'pen' | 'marker' | 'crayon' | 'eraser';

interface PencilKitDockProps {
  activeTool: DockToolId;
  color: string;
  opacity: number;
  paletteColors: string[];
  selectedSwatchIndex: number | null;
  eyedropperActive: boolean;
  collapsed: boolean;
  onSelectTool: (tool: DockToolId) => void;
  onTapActiveTool: (tool: DockToolId) => void;
  onSelectSwatch: (hex: string, index: number) => void;
  onEditSwatch: (hex: string, index: number) => void;
  onOpenColorMixer: () => void;
  onAddQuickColor: () => void;
  onToggleCollapsed: () => void;
}

/**
 * Authored upright SVG illustrations modeled on iPadOS Apple Notes / PencilKit tools.
 * Each coloring tool reflects the user's live color and opacity on its tip and barrel band.
 */
const FillBucketToolSvg: React.FC<{ color: string; opacity: number }> = ({ color, opacity }) => (
  <svg viewBox="0 0 44 88" className="pk-tool-svg" aria-hidden="true">
    <defs>
      <linearGradient id="pk-bucket-grad" x1="0%" y1="0%" x2="100%" y2="80%">
        <stop offset="0%" stopColor="var(--pk-tool-barrel-lo)" />
        <stop offset="35%" stopColor="var(--pk-tool-barrel-hi)" />
        <stop offset="72%" stopColor="var(--pk-tool-barrel-mid)" />
        <stop offset="100%" stopColor="var(--pk-tool-barrel-lo)" />
      </linearGradient>
    </defs>
    {/* Clean tilted paint bucket + falling paint drop */}
    <g transform="translate(0, 10)">
      {/* Falling paint drop */}
      <path
        d="M9.5 23 C9.5 23 4.5 30 4.5 34 C4.5 37.2 6.8 39.5 9.5 39.5 C12.2 39.5 14.5 37.2 14.5 34 C14.5 30 9.5 23 9.5 23 Z"
        fill={color}
        fillOpacity={Math.max(0.35, opacity)}
        stroke="var(--pk-tool-stroke)"
        strokeWidth="1.4"
      />
      {/* Tilted bucket body */}
      <g transform="translate(3, 1)">
        {/* Wire handle behind rim */}
        <path
          d="M18.5 15.5 C18.5 8.5 28.5 7 30 13.5"
          fill="none"
          stroke="var(--pk-tool-handle)"
          strokeWidth="1.9"
          strokeLinecap="round"
        />
        <path
          d="M10 21 L27 11 L38 30 C39.4 32.5 38.5 35.6 36 37 L26 42.6 C23.5 44 20.4 43.1 19 40.6 Z"
          fill="url(#pk-bucket-grad)"
          stroke="var(--pk-tool-stroke)"
          strokeWidth="1.5"
          strokeLinejoin="round"
        />
        {/* Paint fill band */}
        <path
          d="M12.5 25 L29.5 15.5 L34.5 24.5 L17.5 34 Z"
          fill={color}
          fillOpacity={Math.max(0.35, opacity)}
        />
        {/* Bucket rim lip */}
        <path
          d="M8.5 21.8 L28.2 10.4"
          stroke="var(--pk-tool-rim)"
          strokeWidth="2.4"
          strokeLinecap="round"
        />
      </g>
    </g>
  </svg>
);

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
    {/* Chisel felt nib */}
    <path
      d="M15 11 L24 5.5 L25.5 16 L14.5 16 Z"
      fill={color}
      fillOpacity={Math.max(0.38, opacity)}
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
  onSelectTool,
  onTapActiveTool,
  onSelectSwatch,
  onEditSwatch,
  onOpenColorMixer,
  onAddQuickColor,
  onToggleCollapsed,
}) => {
  const longPressTimerRef = useRef<number | null>(null);
  const longPressTriggeredRef = useRef(false);
  const lastSwatchTapRef = useRef<{ index: number; time: number } | null>(null);

  // Draggable position for the collapsed floating tool bubble
  const [minimizedPos, setMinimizedPos] = useState<{ x: number; y: number } | null>(null);
  const [isDraggingMinimized, setIsDraggingMinimized] = useState(false);
  const minimizedWrapRef = useRef<HTMLDivElement>(null);
  const dragStateRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    moved: boolean;
  } | null>(null);
  const suppressMinimizedClickRef = useRef(false);

  const clampMinimizedPos = useCallback((x: number, y: number) => {
    const margin = 12;
    const size = 52;
    const maxX = Math.max(margin, window.innerWidth - size - margin);
    const maxY = Math.max(margin, window.innerHeight - size - margin);
    return {
      x: Math.min(Math.max(x, margin), maxX),
      y: Math.min(Math.max(y, margin), maxY),
    };
  }, []);

  useEffect(() => {
    if (!minimizedPos) return;
    const onResize = () => {
      setMinimizedPos((prev) => (prev ? clampMinimizedPos(prev.x, prev.y) : null));
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [minimizedPos, clampMinimizedPos]);

  if (collapsed) {
    return (
      <div
        ref={minimizedWrapRef}
        className="pk-dock-minimized-wrap"
        style={
          minimizedPos
            ? { left: minimizedPos.x, top: minimizedPos.y, right: 'auto', bottom: 'auto' }
            : undefined
        }
        onPointerDown={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          className={`pk-minimized-btn ${isDraggingMinimized ? 'dragging' : ''}`}
          onPointerDown={(e) => {
            e.stopPropagation();
            if (e.pointerType === 'mouse' && e.button !== 0) return;
            const rect =
              minimizedWrapRef.current?.getBoundingClientRect() ??
              e.currentTarget.getBoundingClientRect();
            dragStateRef.current = {
              pointerId: e.pointerId,
              startX: e.clientX,
              startY: e.clientY,
              originX: rect.left,
              originY: rect.top,
              moved: false,
            };
            suppressMinimizedClickRef.current = false;
            try {
              e.currentTarget.setPointerCapture(e.pointerId);
            } catch {
              // Ignore synthetic pointer capture errors
            }
          }}
          onPointerMove={(e) => {
            const drag = dragStateRef.current;
            if (!drag || drag.pointerId !== e.pointerId) return;
            const dx = e.clientX - drag.startX;
            const dy = e.clientY - drag.startY;
            if (!drag.moved && Math.hypot(dx, dy) > 6) {
              drag.moved = true;
              setIsDraggingMinimized(true);
            }
            if (drag.moved) {
              setMinimizedPos(clampMinimizedPos(drag.originX + dx, drag.originY + dy));
            }
          }}
          onPointerUp={(e) => {
            const drag = dragStateRef.current;
            if (!drag || drag.pointerId !== e.pointerId) return;
            if (drag.moved) {
              suppressMinimizedClickRef.current = true;
            }
            dragStateRef.current = null;
            setIsDraggingMinimized(false);
            try {
              if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                e.currentTarget.releasePointerCapture(e.pointerId);
              }
            } catch {
              // Ignore synthetic pointer capture errors
            }
          }}
          onPointerCancel={(e) => {
            const drag = dragStateRef.current;
            if (!drag || drag.pointerId !== e.pointerId) return;
            if (drag.moved) {
              suppressMinimizedClickRef.current = true;
            }
            dragStateRef.current = null;
            setIsDraggingMinimized(false);
          }}
          onClick={() => {
            if (suppressMinimizedClickRef.current) {
              suppressMinimizedClickRef.current = false;
              return;
            }
            onToggleCollapsed();
          }}
          aria-label="Show drawing tools (drag to move)"
          title="Tap to show tools, drag to move"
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
    <div className="pk-dock-wrap" onPointerDown={(e) => e.stopPropagation()}>
      <div className="pk-capsule" role="toolbar" aria-label="Drawing tools and colors">
        {/* Illustrated upright PencilKit tools */}
        <div className="pk-tools-group" role="group" aria-label="Tools">
          {TOOLS.map((tool) => {
            const isSelected = activeTool === tool.id && !eyedropperActive;
            return (
              <button
                key={tool.id}
                type="button"
                className={`pk-tool-slot ${isSelected ? 'selected' : ''}`}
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
                  {tool.id === 'fill' && <FillBucketToolSvg color={color} opacity={opacity} />}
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

        {/* Quick-select sheet-matched color dots + Color Wheel + Eyedropper */}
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
                  title={`${hex} (double-click or hold to change)`}
                  className={`pk-color-dot ${selected ? 'selected' : ''}`}
                  style={{
                    backgroundColor: hex,
                    boxShadow: light ? 'inset 0 0 0 1px rgba(0, 0, 0, 0.16)' : undefined,
                  }}
                  onPointerDown={() => {
                    longPressTriggeredRef.current = false;
                    if (longPressTimerRef.current !== null) {
                      window.clearTimeout(longPressTimerRef.current);
                    }
                    longPressTimerRef.current = window.setTimeout(() => {
                      longPressTriggeredRef.current = true;
                      onEditSwatch(hex, index);
                    }, 420);
                  }}
                  onPointerUp={() => {
                    if (longPressTimerRef.current !== null) {
                      window.clearTimeout(longPressTimerRef.current);
                      longPressTimerRef.current = null;
                    }
                  }}
                  onPointerLeave={() => {
                    if (longPressTimerRef.current !== null) {
                      window.clearTimeout(longPressTimerRef.current);
                      longPressTimerRef.current = null;
                    }
                  }}
                  onPointerCancel={() => {
                    if (longPressTimerRef.current !== null) {
                      window.clearTimeout(longPressTimerRef.current);
                      longPressTimerRef.current = null;
                    }
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    onEditSwatch(hex, index);
                  }}
                  onDoubleClick={(e) => {
                    e.preventDefault();
                    lastSwatchTapRef.current = null;
                    if (longPressTimerRef.current !== null) {
                      window.clearTimeout(longPressTimerRef.current);
                      longPressTimerRef.current = null;
                    }
                    onEditSwatch(hex, index);
                  }}
                  onClick={() => {
                    if (longPressTriggeredRef.current) {
                      longPressTriggeredRef.current = false;
                      return;
                    }
                    const now = performance.now();
                    const last = lastSwatchTapRef.current;
                    if (last && last.index === index && now - last.time < 360) {
                      lastSwatchTapRef.current = null;
                      if (longPressTimerRef.current !== null) {
                        window.clearTimeout(longPressTimerRef.current);
                        longPressTimerRef.current = null;
                      }
                      onEditSwatch(hex, index);
                      return;
                    }
                    lastSwatchTapRef.current = { index, time: now };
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
              <Plus size={15} />
            </button>
          </div>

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

          {/* Collapse floating palette (iPadOS Notes style) */}
          <button
            type="button"
            className="pk-utility-btn pk-collapse-btn"
            onClick={onToggleCollapsed}
            aria-label="Minimize tool palette"
            title="Minimize tool palette"
          >
            <ChevronDown size={17} />
          </button>
        </div>
      </div>
    </div>
  );
};
