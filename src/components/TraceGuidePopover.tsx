import React from 'react';
import { Eye, EyeOff, X } from 'lucide-react';
import { PointerRangeSlider } from './PointerRangeSlider';

interface TraceGuidePopoverProps {
  guideVisible: boolean;
  guideOpacity: number;
  pencilOnly?: boolean;
  style?: React.CSSProperties;
  onToggleVisible: () => void;
  onChangeOpacity: (opacity: number) => void;
  onClose: () => void;
}

const GUIDE_OPACITY_PRESETS = [0.15, 0.28, 0.5, 0.75];

export const TraceGuidePopover: React.FC<TraceGuidePopoverProps> = ({
  guideVisible,
  guideOpacity,
  pencilOnly = false,
  style,
  onToggleVisible,
  onChangeOpacity,
  onClose,
}) => {
  const pct = Math.round(guideOpacity * 100);

  return (
    <div
      className="ios-popover trace-guide-popover"
      role="dialog"
      aria-label="Tracing guide options"
      style={style}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="popover-header">
        <h2 className="popover-title">Tracing Guide</h2>
        <button
          type="button"
          className="ios-close-circle"
          onClick={onClose}
          aria-label="Close tracing guide options"
        >
          <X size={15} />
        </button>
      </div>

      <button
        type="button"
        className={`trace-popover-toggle ${guideVisible ? 'active' : ''}`}
        aria-pressed={guideVisible}
        onClick={onToggleVisible}
      >
        {guideVisible ? <Eye size={16} /> : <EyeOff size={16} />}
        <span>{guideVisible ? 'Guide Visible' : 'Guide Hidden'}</span>
        <span className="trace-popover-toggle-state">{guideVisible ? 'ON' : 'OFF'}</span>
      </button>

      <div className="tool-opacity-section">
        <div className="ios-slider-row">
          <span className="ios-slider-caption">Strength</span>
          <PointerRangeSlider
            min={0.08}
            max={0.8}
            step={0.04}
            value={guideOpacity}
            disabled={!guideVisible}
            pencilOnly={pencilOnly}
            ariaLabel="Tracing guide opacity"
            onChange={onChangeOpacity}
          />
          <span className="ios-slider-readout">{guideVisible ? `${pct}%` : 'Off'}</span>
        </div>

        <div className="opacity-presets-row" role="group" aria-label="Guide opacity presets">
          {GUIDE_OPACITY_PRESETS.map((preset) => {
            const active = guideVisible && Math.abs(guideOpacity - preset) < 0.04;
            return (
              <button
                key={preset}
                type="button"
                className={`opacity-chip ${active ? 'active' : ''}`}
                disabled={!guideVisible}
                onClick={() => onChangeOpacity(preset)}
              >
                {Math.round(preset * 100)}%
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
