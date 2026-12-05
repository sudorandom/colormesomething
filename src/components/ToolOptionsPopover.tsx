import React from 'react';
import { X } from 'lucide-react';
import type { DockToolId } from './PencilKitDock';

interface ToolOptionsPopoverProps {
  tool: DockToolId;
  color: string;
  brushSize: number;
  opacity: number;
  style?: React.CSSProperties;
  onChangeSize: (size: number) => void;
  onChangeOpacity: (opacity: number) => void;
  onClose: () => void;
}

const SIZE_PRESETS = [
  { label: 'Extra Fine', value: 0.01, dotPx: 6 },
  { label: 'Fine', value: 0.018, dotPx: 10 },
  { label: 'Medium', value: 0.03, dotPx: 15 },
  { label: 'Bold', value: 0.05, dotPx: 21 },
  { label: 'Jumbo', value: 0.075, dotPx: 27 },
];

const OPACITY_PRESETS = [0.25, 0.5, 0.75, 1];

const TOOL_TITLES: Record<DockToolId, string> = {
  fill: 'Fill Opacity',
  pencil: 'Pencil',
  pen: 'Ink Pen',
  marker: 'Marker',
  crayon: 'Crayon',
  eraser: 'Eraser',
};

export const ToolOptionsPopover: React.FC<ToolOptionsPopoverProps> = ({
  tool,
  color,
  brushSize,
  opacity,
  style,
  onChangeSize,
  onChangeOpacity,
  onClose,
}) => {
  const opacityPct = Math.round(opacity * 100);
  const previewTint = tool === 'eraser' ? '#8E8E93' : color;

  return (
    <div
      className="ios-popover tool-options-popover"
      role="dialog"
      aria-label={`${TOOL_TITLES[tool]} options`}
      style={style}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="popover-header">
        <h2 className="popover-title">{TOOL_TITLES[tool]}</h2>
        <button
          type="button"
          className="ios-close-circle"
          onClick={onClose}
          aria-label="Close tool options"
        >
          <X size={15} />
        </button>
      </div>

      {/* 5 Apple Notes Stroke Thickness Dots (for drawing/erasing tools) */}
      {tool !== 'fill' && (
        <div className="tool-size-section">
          <div className="thickness-dots-row" role="radiogroup" aria-label="Stroke thickness">
            {SIZE_PRESETS.map((preset) => {
              const active = Math.abs(brushSize - preset.value) < 0.005;
              return (
                <button
                  key={preset.label}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  aria-label={preset.label}
                  title={preset.label}
                  className={`thickness-dot-btn ${active ? 'active' : ''}`}
                  onClick={() => onChangeSize(preset.value)}
                >
                  <span
                    className="thickness-dot"
                    style={{
                      width: preset.dotPx,
                      height: preset.dotPx,
                      backgroundColor: active ? previewTint : 'var(--ink)',
                    }}
                  />
                </button>
              );
            })}
          </div>

          <div className="ios-slider-row">
            <span className="ios-slider-caption">Size</span>
            <input
              type="range"
              className="ios-range"
              min={0.008}
              max={0.085}
              step={0.002}
              value={brushSize}
              aria-label="Fine-tune stroke size"
              onChange={(e) => onChangeSize(parseFloat(e.target.value))}
            />
            <span className="ios-slider-readout">{Math.round(brushSize * 1000)}</span>
          </div>
        </div>
      )}

      {/* Apple Notes Opacity Slider (works for Fill, Pencil, Marker, Crayon, and Eraser) */}
      <div className="tool-opacity-section">
        <div className="ios-slider-row">
          <span className="ios-slider-caption">Opacity</span>
          <div className="opacity-slider-wrap ios-opacity-track">
            <div
              className="opacity-slider-fill"
              style={{
                background: `linear-gradient(to right, transparent, ${previewTint})`,
              }}
            />
            <input
              type="range"
              className="ios-range opacity-range"
              min={0.1}
              max={1}
              step={0.05}
              value={opacity}
              aria-label="Color opacity"
              onChange={(e) => onChangeOpacity(parseFloat(e.target.value))}
            />
          </div>
          <span className="ios-slider-readout">{opacityPct}%</span>
        </div>

        <div className="opacity-presets-row">
          {OPACITY_PRESETS.map((val) => {
            const pct = Math.round(val * 100);
            const active = Math.abs(opacity - val) < 0.03;
            return (
              <button
                key={pct}
                type="button"
                className={`opacity-chip ${active ? 'active' : ''}`}
                onClick={() => onChangeOpacity(val)}
              >
                {pct}%
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
