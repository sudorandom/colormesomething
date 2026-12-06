import React, { useCallback, useRef } from 'react';
import { clamp } from '../lib/color';
import {
  computeRangeValueFromClientX,
  penInteraction,
  shouldIgnoreControlTouch,
  shouldTakeControlPointer,
} from '../lib/pencilInteraction';

interface PointerRangeSliderProps {
  min: number;
  max: number;
  step: number;
  value: number;
  disabled?: boolean;
  pencilOnly?: boolean;
  ariaLabel: string;
  variant?: 'default' | 'opacity' | 'color';
  fillGradient?: string;
  thumbColor?: string;
  onChange: (value: number) => void;
}

const THUMB_RADIUS_PX = 12;

/**
 * Pointer-event-driven horizontal range slider modeled after iOS sliders.
 *
 * Unlike native `<input type="range">` on iPadOS WebKit, this tracks the active
 * `pointerId` directly via `setPointerCapture`, so Apple Pencil drags work smoothly
 * even while a wrist or palm is resting on the drawing canvas.
 */
export const PointerRangeSlider: React.FC<PointerRangeSliderProps> = ({
  min,
  max,
  step,
  value,
  disabled = false,
  pencilOnly = false,
  ariaLabel,
  variant = 'default',
  fillGradient,
  thumbColor,
  onChange,
}) => {
  const trackRef = useRef<HTMLDivElement>(null);
  const activePointerRef = useRef<{ id: number; type: string } | null>(null);

  const updateFromClientX = useCallback(
    (clientX: number) => {
      const el = trackRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0) return;
      const next = computeRangeValueFromClientX({
        clientX,
        rectLeft: rect.left,
        rectWidth: rect.width,
        min,
        max,
        step,
        thumbRadiusPx: THUMB_RADIUS_PX,
      });
      onChange(next);
    },
    [min, max, step, onChange],
  );

  const ratio = max > min ? clamp((value - min) / (max - min), 0, 1) : 0;

  return (
    <div
      ref={trackRef}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={ariaLabel}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-disabled={disabled || undefined}
      className={`pointer-slider ${variant === 'opacity' ? 'pointer-slider-opacity' : variant === 'color' ? 'pointer-slider-color' : ''} ${disabled ? 'disabled' : ''}`}
      onPointerDown={(e) => {
        if (disabled) return;
        if (e.pointerType === 'mouse' && e.button !== 0) return;

        // Ignore resting wrist / stray touch when pen is active or within pen lockout
        if (
          shouldIgnoreControlTouch({
            pencilOnly,
            pointerType: e.pointerType,
            width: e.width,
            height: e.height,
            penActive: activePointerRef.current?.type === 'pen' || penInteraction.isPenActive(),
            lastPenUpAt: penInteraction.getLastPenUpAt(),
            now: performance.now(),
          })
        ) {
          return;
        }

        // Let Apple Pencil preempt an active touch or stale pen pointer on this slider
        const current = activePointerRef.current;
        if (current && current.id !== e.pointerId) {
          if (!shouldTakeControlPointer(current, { id: e.pointerId, type: e.pointerType, isPrimary: e.isPrimary })) {
            return;
          }
          try {
            if (e.currentTarget.hasPointerCapture(current.id)) {
              e.currentTarget.releasePointerCapture(current.id);
            }
          } catch {
            // Ignore synthetic capture errors
          }
        }

        e.preventDefault();
        e.stopPropagation();
        activePointerRef.current = { id: e.pointerId, type: e.pointerType };
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // Ignore synthetic capture errors
        }
        updateFromClientX(e.clientX);
      }}
      onPointerMove={(e) => {
        if (disabled) return;
        const current = activePointerRef.current;
        if (!current || current.id !== e.pointerId) return;
        e.preventDefault();
        e.stopPropagation();
        updateFromClientX(e.clientX);
      }}
      onPointerUp={(e) => {
        const current = activePointerRef.current;
        if (!current || current.id !== e.pointerId) return;
        activePointerRef.current = null;
        try {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
        } catch {
          // Ignore synthetic capture errors
        }
      }}
      onPointerCancel={(e) => {
        const current = activePointerRef.current;
        if (!current || current.id !== e.pointerId) return;
        activePointerRef.current = null;
      }}
      onLostPointerCapture={(e) => {
        const current = activePointerRef.current;
        if (!current || current.id !== e.pointerId) return;
        activePointerRef.current = null;
      }}
      onKeyDown={(e) => {
        if (disabled) return;
        const bigStep = step * 5;
        let next: number | null = null;
        if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
          next = clamp(value - step, min, max);
        } else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
          next = clamp(value + step, min, max);
        } else if (e.key === 'PageDown') {
          next = clamp(value - bigStep, min, max);
        } else if (e.key === 'PageUp') {
          next = clamp(value + bigStep, min, max);
        } else if (e.key === 'Home') {
          next = min;
        } else if (e.key === 'End') {
          next = max;
        }
        if (next !== null) {
          e.preventDefault();
          const text = String(step);
          const dot = text.indexOf('.');
          const decimals = dot >= 0 ? text.length - dot - 1 : 0;
          const rounded = decimals > 0 ? Number(next.toFixed(decimals)) : Math.round(next);
          onChange(rounded);
        }
      }}
    >
      {variant === 'opacity' ? (
        <div className="pointer-slider-track opacity-slider-wrap">
          {fillGradient && (
            <div className="opacity-slider-fill" style={{ background: fillGradient }} />
          )}
        </div>
      ) : variant === 'color' ? (
        <div
          className="pointer-slider-track pointer-slider-color-track"
          style={fillGradient ? { background: fillGradient } : undefined}
        />
      ) : (
        <div className="pointer-slider-track" />
      )}
      <div
        className="pointer-slider-thumb"
        style={{
          left: `calc(12px + (100% - 24px) * ${ratio})`,
          ...(thumbColor ? { backgroundColor: thumbColor, border: '3px solid #ffffff' } : undefined),
        }}
        aria-hidden="true"
      />
    </div>
  );
};
