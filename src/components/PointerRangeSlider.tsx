import React, { useCallback, useEffect, useRef, useState } from 'react';
import { clamp } from '../lib/color';
import { useI18n } from '../lib/i18n';
import {
  computeRangeValueFromClientX,
  penInteraction,
  shouldIgnoreControlTouch,
  shouldTakeControlPointer,
} from '../lib/pencilInteraction';

export interface SliderMark {
  value: number;
  label: string;
  /** Optional custom visual rendered at this mark (e.g. tool-shaped brush size preview) */
  render?: (active: boolean) => React.ReactNode;
  /** Distance threshold used to highlight this mark as active */
  tolerance?: number;
  /** Slightly stronger tick notch on the track (e.g. center zero point) */
  emphasis?: boolean;
}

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
  marks?: readonly SliderMark[];
  marksVariant?: 'text' | 'visual';
  marksHeightPx?: number;
  accentColor?: string;
  /** Draws a filled active track segment (left-to-thumb, or 0-to-thumb for bipolar ranges) */
  showTrackFill?: boolean;
  onDragStart?: () => void;
  onDragEnd?: () => void;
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
  marks,
  marksVariant = 'text',
  marksHeightPx,
  accentColor,
  showTrackFill = false,
  onDragStart,
  onDragEnd,
  onChange,
}) => {
  const { t } = useI18n();
  const trackRef = useRef<HTMLDivElement>(null);
  const activePointerRef = useRef<{ id: number; type: string } | null>(null);
  const windowCleanupRef = useRef<(() => void) | null>(null);
  const [dragging, setDragging] = useState(false);

  const detachWindowListeners = useCallback(() => {
    windowCleanupRef.current?.();
    windowCleanupRef.current = null;
  }, []);

  const endActiveDrag = useCallback(() => {
    detachWindowListeners();
    if (!activePointerRef.current) return;
    activePointerRef.current = null;
    setDragging(false);
    onDragEnd?.();
  }, [detachWindowListeners, onDragEnd]);

  useEffect(() => {
    return () => {
      detachWindowListeners();
    };
  }, [detachWindowListeners]);

  useEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    const onTouchStart = (ev: TouchEvent) => {
      for (let i = 0; i < ev.changedTouches.length; i++) {
        const touch = ev.changedTouches[i] as Touch & { touchType?: string };
        if (touch.touchType === 'stylus') {
          ev.preventDefault();
          return;
        }
      }
    };
    const onTouchMove = (ev: TouchEvent) => {
      ev.preventDefault();
    };
    el.addEventListener('touchstart', onTouchStart, { passive: false });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    return () => {
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
    };
  }, []);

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
  const zeroRatio = min < 0 && max > 0 ? clamp((0 - min) / (max - min), 0, 1) : 0;
  const fillStartRatio = min < 0 && max > 0 ? Math.min(zeroRatio, ratio) : 0;
  const fillEndRatio = min < 0 && max > 0 ? Math.max(zeroRatio, ratio) : ratio;
  const hasMarks = Boolean(marks && marks.length > 0);

  const sliderEl = (
    <div
      ref={trackRef}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={ariaLabel}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-disabled={disabled || undefined}
      className={`pointer-slider ${variant === 'opacity' ? 'pointer-slider-opacity' : variant === 'color' ? 'pointer-slider-color' : ''} ${dragging ? 'is-dragging' : ''} ${disabled ? 'disabled' : ''}`}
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
        detachWindowListeners();
        const wasDragging = activePointerRef.current !== null;
        const trackEl = e.currentTarget;
        const pointerId = e.pointerId;
        activePointerRef.current = { id: pointerId, type: e.pointerType };
        if (!wasDragging) {
          setDragging(true);
          onDragStart?.();
        }
        try {
          trackEl.setPointerCapture(pointerId);
        } catch {
          // Ignore synthetic capture errors
        }
        const onWindowMove = (moveEv: PointerEvent) => {
          const active = activePointerRef.current;
          if (!active || active.id !== moveEv.pointerId) return;
          updateFromClientX(moveEv.clientX);
        };
        const onWindowEnd = (endEv: PointerEvent) => {
          const active = activePointerRef.current;
          if (!active || active.id !== endEv.pointerId) return;
          try {
            if (trackEl.hasPointerCapture(endEv.pointerId)) {
              trackEl.releasePointerCapture(endEv.pointerId);
            }
          } catch {
            // Ignore synthetic capture errors
          }
          endActiveDrag();
        };
        window.addEventListener('pointermove', onWindowMove);
        window.addEventListener('pointerup', onWindowEnd);
        window.addEventListener('pointercancel', onWindowEnd);
        windowCleanupRef.current = () => {
          window.removeEventListener('pointermove', onWindowMove);
          window.removeEventListener('pointerup', onWindowEnd);
          window.removeEventListener('pointercancel', onWindowEnd);
        };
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
        try {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
        } catch {
          // Ignore synthetic capture errors
        }
        endActiveDrag();
      }}
      onPointerCancel={(e) => {
        const current = activePointerRef.current;
        if (!current || current.id !== e.pointerId) return;
        endActiveDrag();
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
        <div className="pointer-slider-track">
          {showTrackFill && (
            <div
              className="pointer-slider-track-fill"
              style={{
                left: `calc(12px + (100% - 24px) * ${fillStartRatio})`,
                width: `calc((100% - 24px) * ${Math.max(0, fillEndRatio - fillStartRatio)})`,
                ...(accentColor ? { backgroundColor: accentColor } : undefined),
              }}
            />
          )}
        </div>
      )}

      {hasMarks &&
        marks!.map((mark) => {
          const markRatio = max > min ? clamp((mark.value - min) / (max - min), 0, 1) : 0;
          const tol = mark.tolerance ?? step * 0.75;
          const active = !disabled && Math.abs(value - mark.value) <= tol;
          return (
            <span
              key={`tick-${mark.value}`}
              className={`pointer-slider-tick ${mark.emphasis ? 'is-emphasis' : ''} ${active ? 'is-active' : ''}`}
              style={{ left: `calc(12px + (100% - 24px) * ${markRatio})` }}
              aria-hidden="true"
            />
          );
        })}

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

  if (!hasMarks) {
    return sliderEl;
  }

  return (
    <div className={`pointer-slider-group ${disabled ? 'disabled' : ''}`}>
      {sliderEl}
      <div
        className={`pointer-slider-marks ${marksVariant === 'visual' ? 'is-visual' : 'is-text'}`}
        style={marksHeightPx ? { height: marksHeightPx } : undefined}
        aria-label={t('canvas.sliderMarksAria', { label: ariaLabel })}
      >
        {marks!.map((mark) => {
          const markRatio = max > min ? clamp((mark.value - min) / (max - min), 0, 1) : 0;
          const tol = mark.tolerance ?? step * 0.75;
          const active = !disabled && Math.abs(value - mark.value) <= tol;
          const isVisual = marksVariant === 'visual' || Boolean(mark.render);
          const edgeClass =
            !isVisual && markRatio <= 0.06
              ? 'align-start'
              : !isVisual && markRatio >= 0.94
                ? 'align-end'
                : 'align-center';
          const posStyle: React.CSSProperties =
            edgeClass === 'align-start'
              ? { left: 0 }
              : edgeClass === 'align-end'
                ? { right: 0 }
                : { left: `calc(12px + (100% - 24px) * ${markRatio})` };

          return (
            <button
              key={`mark-${mark.value}`}
              type="button"
              className={`pointer-slider-mark ${edgeClass} ${isVisual ? 'is-visual' : ''} ${active ? 'active' : ''}`}
              style={{
                ...posStyle,
                ...(active && accentColor && !isVisual ? { color: accentColor } : undefined),
              }}
              disabled={disabled}
              tabIndex={disabled ? -1 : 0}
              aria-label={t('canvas.sliderSetToAria', {
                label: ariaLabel.toLocaleLowerCase(),
                value: mark.label,
              })}
              title={mark.label}
              onPointerDown={(e) => {
                if (disabled) return;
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
                  e.preventDefault();
                  e.stopPropagation();
                }
              }}
              onClick={() => {
                if (!disabled) onChange(mark.value);
              }}
            >
              {mark.render ? mark.render(active) : mark.label}
            </button>
          );
        })}
      </div>
    </div>
  );
};
