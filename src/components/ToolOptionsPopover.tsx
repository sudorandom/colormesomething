import React from 'react';
import { X } from 'lucide-react';
import { INK_NIB_ANGLE, INK_NIB_ASPECT } from '../lib/strokeRenderer';
import type { DockToolId } from './PencilKitDock';
import { PointerRangeSlider } from './PointerRangeSlider';

interface ToolOptionsPopoverProps {
  tool: DockToolId;
  color: string;
  brushSize: number;
  opacity: number;
  pencilOnly?: boolean;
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

// Deterministic crayon grain offsets (normalized in [-1, 1]) so size previews match real wax texture
const CRAYON_PREVIEW_SPECKLES: ReadonlyArray<[number, number, number, number]> = [
  [-0.58, -0.34, 0.16, 0.85],
  [0.44, -0.52, 0.14, 0.75],
  [-0.22, -0.74, 0.15, 0.65],
  [0.68, -0.06, 0.16, 0.85],
  [-0.72, 0.18, 0.15, 0.7],
  [0.24, 0.64, 0.17, 0.88],
  [-0.38, 0.56, 0.15, 0.72],
  [0.54, 0.42, 0.14, 0.65],
  [0.06, -0.36, 0.16, 0.9],
  [-0.18, 0.22, 0.15, 0.8],
  [0.34, 0.12, 0.14, 0.85],
  [-0.46, -0.06, 0.14, 0.75],
];

const ToolSizePreview: React.FC<{
  tool: Exclude<DockToolId, 'fill'>;
  dotPx: number;
  fillColor: string;
  active: boolean;
}> = ({ tool, dotPx, fillColor, active }) => {
  if (tool === 'pen') {
    const w = Math.max(5, Math.round(dotPx * 0.8));
    const h = Math.max(2.5, Math.round(w * INK_NIB_ASPECT));
    return (
      <span
        className="thickness-dot"
        style={{
          width: w,
          height: h,
          borderRadius: 999,
          backgroundColor: fillColor,
          transform: `rotate(${((INK_NIB_ANGLE * 180) / Math.PI).toFixed(1)}deg)`,
        }}
      />
    );
  }

  if (tool === 'crayon') {
    const box = Math.max(10, dotPx + 2);
    const c = box / 2;
    const r = dotPx / 2;
    return (
      <svg
        width={box}
        height={box}
        viewBox={`0 0 ${box} ${box}`}
        aria-hidden="true"
        style={{ display: 'block', overflow: 'visible' }}
      >
        <circle cx={c} cy={c} r={r * 0.68} fill={fillColor} fillOpacity={0.42} />
        {CRAYON_PREVIEW_SPECKLES.map(([dx, dy, sr, alpha], idx) => {
          const s = Math.max(1.2, r * sr * 2);
          return (
            <rect
              key={idx}
              x={c + dx * r * 0.84 - s / 2}
              y={c + dy * r * 0.84 - s / 2}
              width={s}
              height={s}
              rx={0.4}
              fill={fillColor}
              fillOpacity={alpha}
            />
          );
        })}
      </svg>
    );
  }

  if (tool === 'eraser') {
    return (
      <span
        className="thickness-dot"
        style={{
          width: dotPx,
          height: dotPx,
          backgroundColor: active ? 'rgba(247, 166, 184, 0.35)' : 'var(--surface)',
          border: `1.6px solid ${active ? '#e2748f' : 'var(--ink-muted)'}`,
        }}
      />
    );
  }

  if (tool === 'pencil') {
    const pencilPx = Math.max(4, Math.round(dotPx * 0.78));
    return (
      <span
        className="thickness-dot"
        style={{
          width: pencilPx,
          height: pencilPx,
          backgroundColor: fillColor,
        }}
      />
    );
  }

  // Round felt-tip Marker
  return (
    <span
      className="thickness-dot"
      style={{
        width: dotPx,
        height: dotPx,
        backgroundColor: fillColor,
      }}
    />
  );
};

export const ToolOptionsPopover: React.FC<ToolOptionsPopoverProps> = ({
  tool,
  color,
  brushSize,
  opacity,
  pencilOnly = false,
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

      {/* 5 Tool-Shaped Stroke Thickness Presets (for drawing/erasing tools) */}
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
                  <ToolSizePreview
                    tool={tool}
                    dotPx={preset.dotPx}
                    fillColor={active ? previewTint : 'var(--ink)'}
                    active={active}
                  />
                </button>
              );
            })}
          </div>

          <div className="ios-slider-row">
            <span className="ios-slider-caption">Size</span>
            <PointerRangeSlider
              min={0.008}
              max={0.085}
              step={0.002}
              value={brushSize}
              pencilOnly={pencilOnly}
              ariaLabel="Fine-tune stroke size"
              onChange={onChangeSize}
            />
            <span className="ios-slider-readout">{Math.round(brushSize * 1000)}</span>
          </div>
        </div>
      )}

      {/* Apple Notes Opacity Slider (works for Fill, Pencil, Marker, Crayon, and Eraser) */}
      <div className="tool-opacity-section">
        <div className="ios-slider-row">
          <span className="ios-slider-caption">Opacity</span>
          <PointerRangeSlider
            min={0.1}
            max={1}
            step={0.05}
            value={opacity}
            pencilOnly={pencilOnly}
            ariaLabel="Color opacity"
            variant="opacity"
            fillGradient={`linear-gradient(to right, transparent, ${previewTint})`}
            onChange={onChangeOpacity}
          />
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
