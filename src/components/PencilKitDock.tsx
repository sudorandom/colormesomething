import React, { useRef } from 'react';
import { ChevronDown, PenTool, Pipette, Plus } from 'lucide-react';
import { StrokeTool } from '../gen/coloring/v1/artwork_pb';
import { isLightColor } from '../lib/color';

export type DockToolId = 'fill' | 'pencil' | 'marker' | 'crayon' | 'eraser';

interface PencilKitDockProps {
  activeTool: DockToolId;
  color: string;
  opacity: number;
  brushSize: number;
  paletteColors: string[];
  selectedSwatchIndex: number | null;
  eyedropperActive: boolean;
  collapsed: boolean;
  onSelectTool: (tool: DockToolId) => void;
  onTapActiveTool: (tool: DockToolId) => void;
  onSelectSwatch: (hex: string, index: number) => void;
  onHoldSwatch: (hex: string, index: number) => void;
  onEditSwatch: (hex: string, index: number) => void;
  onOpenColorMixer: () => void;
  onAddQuickColor: () => void;
  onToggleEyedropper: () => void;
  onToggleCollapsed: () => void;
}

/**
 * Authored upright SVG illustrations modeled on iPadOS Apple Notes / PencilKit tools.
 * Each coloring tool reflects the user's live color and opacity on its tip and barrel band.
 */
const FillBucketToolSvg: React.FC<{ color: string; opacity: number }> = ({ color, opacity }) => (
  <svg viewBox="0 0 44 68" className="pk-tool-svg" aria-hidden="true">
    {/* Clean tilted paint bucket + falling paint drop */}
    <g transform="translate(0, 10)">
      {/* Falling paint drop */}
      <path
        d="M9.5 23 C9.5 23 4.5 30 4.5 34 C4.5 37.2 6.8 39.5 9.5 39.5 C12.2 39.5 14.5 37.2 14.5 34 C14.5 30 9.5 23 9.5 23 Z"
        fill={color}
        fillOpacity={Math.max(0.28, opacity)}
        stroke="#1C1C1E"
        strokeWidth="1.6"
      />
      {/* Tilted bucket body */}
      <g transform="translate(3, 1)">
        <path
          d="M10 21 L27 11 L38 30 C39.4 32.5 38.5 35.6 36 37 L26 42.6 C23.5 44 20.4 43.1 19 40.6 Z"
          fill="#F4F4F6"
          stroke="#1C1C1E"
          strokeWidth="1.8"
          strokeLinejoin="round"
        />
        {/* Paint fill band */}
        <path
          d="M12.5 25 L29.5 15.5 L34.5 24.5 L17.5 34 Z"
          fill={color}
          fillOpacity={Math.max(0.28, opacity)}
        />
        {/* Bucket rim lip */}
        <path
          d="M8.5 21.8 L28.2 10.4"
          stroke="#1C1C1E"
          strokeWidth="2.5"
          strokeLinecap="round"
        />
        {/* Wire handle */}
        <path
          d="M18.5 15.5 C18.5 8.5 28.5 7 30 13.5"
          fill="none"
          stroke="#6E6E73"
          strokeWidth="1.8"
          strokeLinecap="round"
        />
      </g>
    </g>
  </svg>
);

const PencilToolSvg: React.FC<{ color: string; opacity: number }> = ({ color, opacity }) => (
  <svg viewBox="0 0 40 68" className="pk-tool-svg" aria-hidden="true">
    {/* Graphite/colored tip */}
    <path d="M20 4 L15.8 14 L24.2 14 Z" fill={color} fillOpacity={Math.max(0.35, opacity)} />
    {/* Wood cone */}
    <path
      d="M15.8 14 L12 24 L28 24 L24.2 14 Z"
      fill="#F3DFC1"
      stroke="#1C1C1E"
      strokeWidth="1.5"
      strokeLinejoin="round"
    />
    {/* Crisp outline on tip */}
    <path
      d="M20 4 L12 24 L28 24 Z"
      fill="none"
      stroke="#1C1C1E"
      strokeWidth="1.6"
      strokeLinejoin="round"
    />
    {/* Wooden hexagonal barrel */}
    <path
      d="M12 24 L12 68 L28 68 L28 24 Z"
      fill="#F5F5F7"
      stroke="#1C1C1E"
      strokeWidth="1.6"
    />
    {/* Colored collar band */}
    <rect x="12.8" y="29" width="14.4" height="8" fill={color} fillOpacity={Math.max(0.3, opacity)} />
    {/* Facet lines */}
    <line x1="17.2" y1="24" x2="17.2" y2="68" stroke="rgba(28,28,30,0.16)" strokeWidth="1.1" />
    <line x1="22.8" y1="24" x2="22.8" y2="68" stroke="rgba(28,28,30,0.16)" strokeWidth="1.1" />
  </svg>
);

const MarkerToolSvg: React.FC<{ color: string; opacity: number }> = ({ color, opacity }) => (
  <svg viewBox="0 0 40 68" className="pk-tool-svg" aria-hidden="true">
    {/* Chisel felt nib */}
    <path
      d="M15 11 L24 5.5 L25.5 16 L14.5 16 Z"
      fill={color}
      fillOpacity={Math.max(0.28, opacity)}
      stroke="#1C1C1E"
      strokeWidth="1.6"
      strokeLinejoin="round"
    />
    {/* Tapered collar */}
    <path
      d="M13 16 L27 16 L30 27 L10 27 Z"
      fill="#EFEFF4"
      stroke="#1C1C1E"
      strokeWidth="1.6"
      strokeLinejoin="round"
    />
    {/* Wide marker barrel */}
    <rect
      x="10"
      y="27"
      width="20"
      height="42"
      rx="2"
      fill="#FFFFFF"
      stroke="#1C1C1E"
      strokeWidth="1.6"
    />
    {/* Color grip band */}
    <rect
      x="10.8"
      y="32"
      width="18.4"
      height="14"
      fill={color}
      fillOpacity={Math.max(0.25, opacity)}
    />
    {/* Soft specular highlight */}
    <rect x="13.5" y="29" width="3" height="36" rx="1.5" fill="rgba(255,255,255,0.45)" />
  </svg>
);

const CrayonToolSvg: React.FC<{ color: string; opacity: number }> = ({ color, opacity }) => (
  <svg viewBox="0 0 40 68" className="pk-tool-svg" aria-hidden="true">
    {/* Tapered wax tip */}
    <path
      d="M16.5 7 L23.5 7 L27 23 L13 23 Z"
      fill={color}
      fillOpacity={Math.max(0.32, opacity)}
      stroke="#1C1C1E"
      strokeWidth="1.6"
      strokeLinejoin="round"
    />
    {/* Paper wrapper body */}
    <rect
      x="11.5"
      y="23"
      width="17"
      height="46"
      rx="1.5"
      fill={color}
      fillOpacity={Math.max(0.22, opacity * 0.85)}
      stroke="#1C1C1E"
      strokeWidth="1.6"
    />
    {/* Classic crayon wrapper stripes */}
    <rect x="12.3" y="29" width="15.4" height="3.2" fill="#1C1C1E" fillOpacity="0.72" />
    <path
      d="M12.3 36 Q16 33.5 20 36 T27.7 36"
      fill="none"
      stroke="#1C1C1E"
      strokeWidth="1.8"
      strokeOpacity="0.65"
    />
    <ellipse cx="20" cy="48" rx="4.5" ry="6.5" fill="#1C1C1E" fillOpacity="0.22" />
  </svg>
);

const EraserToolSvg: React.FC = () => (
  <svg viewBox="0 0 40 68" className="pk-tool-svg" aria-hidden="true">
    {/* Soft pink rubber tip */}
    <path
      d="M11 16 C11 10.5 14.5 8 20 8 C25.5 8 29 10.5 29 16 L29 29 L11 29 Z"
      fill="#F7A6B8"
      stroke="#1C1C1E"
      strokeWidth="1.6"
      strokeLinejoin="round"
    />
    {/* Crisp paper sleeve */}
    <rect
      x="11"
      y="29"
      width="18"
      height="40"
      fill="#F4F4F7"
      stroke="#1C1C1E"
      strokeWidth="1.6"
    />
    {/* Classic Apple Notes blue collar band */}
    <rect x="11.8" y="29.8" width="16.4" height="7" fill="#4A90E2" />
    <rect x="14" y="13" width="3" height="12" rx="1.5" fill="rgba(255,255,255,0.45)" />
  </svg>
);

const TOOLS: { id: DockToolId; label: string }[] = [
  { id: 'fill', label: 'Fill' },
  { id: 'pencil', label: 'Pencil' },
  { id: 'marker', label: 'Marker' },
  { id: 'crayon', label: 'Crayon' },
  { id: 'eraser', label: 'Eraser' },
];

export function strokeToolToDockId(tool: StrokeTool): DockToolId {
  if (tool === StrokeTool.PENCIL) return 'pencil';
  if (tool === StrokeTool.CRAYON) return 'crayon';
  if (tool === StrokeTool.ERASER) return 'eraser';
  return 'marker';
}

export const PencilKitDock: React.FC<PencilKitDockProps> = ({
  activeTool,
  color,
  opacity,
  brushSize,
  paletteColors,
  selectedSwatchIndex,
  eyedropperActive,
  collapsed,
  onSelectTool,
  onTapActiveTool,
  onSelectSwatch,
  onHoldSwatch,
  onEditSwatch,
  onOpenColorMixer,
  onAddQuickColor,
  onToggleEyedropper,
  onToggleCollapsed,
}) => {
  const longPressTimerRef = useRef<number | null>(null);
  const longPressTriggeredRef = useRef(false);

  if (collapsed) {
    return (
      <div className="pk-dock-minimized-wrap" onPointerDown={(e) => e.stopPropagation()}>
        <button
          type="button"
          className="pk-minimized-btn"
          onClick={onToggleCollapsed}
          aria-label="Show drawing tools"
          title="Show tool palette"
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

  // Visual indicator of stroke width shown subtly when a drawing tool is active
  const sizeBadgePx = Math.round(5 + ((brushSize - 0.008) / (0.085 - 0.008)) * 8);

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
                  {tool.id === 'marker' && <MarkerToolSvg color={color} opacity={opacity} />}
                  {tool.id === 'crayon' && <CrayonToolSvg color={color} opacity={opacity} />}
                  {tool.id === 'eraser' && <EraserToolSvg />}
                </span>
                {isSelected && tool.id !== 'fill' && (
                  <span
                    className="pk-tool-size-pip"
                    style={{
                      width: sizeBadgePx,
                      height: sizeBadgePx,
                      backgroundColor: tool.id === 'eraser' ? '#8E8E93' : color,
                    }}
                    aria-hidden="true"
                  />
                )}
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
                  key={`${index}-${hex}`}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  aria-label={`Color ${index + 1} (${hex})`}
                  title={`${hex} (hold to replace with current color, right-click to edit)`}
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
                      onHoldSwatch(hex, index);
                    }, 440);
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
                  onClick={() => {
                    if (longPressTriggeredRef.current) {
                      longPressTriggeredRef.current = false;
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

          {/* Quick Eyedropper */}
          <button
            type="button"
            className={`pk-utility-btn ${eyedropperActive ? 'active' : ''}`}
            aria-pressed={eyedropperActive}
            onClick={onToggleEyedropper}
            aria-label="Sample color from page"
            title="Pick color from page (I)"
          >
            <Pipette size={17} />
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
