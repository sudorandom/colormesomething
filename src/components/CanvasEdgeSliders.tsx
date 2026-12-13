import React, { useCallback, useRef, useState } from 'react';
import { StrokeTool } from '../gen/coloring/v1/artwork_pb';
import { getBrushRuntimeSpec } from '../lib/brushes/runtimeRegistry';
import { clamp } from '../lib/color';
import { useI18n } from '../lib/i18n';
import {
  penInteraction,
  shouldIgnoreControlTouch,
  shouldTakeControlPointer,
} from '../lib/pencilInteraction';
import { getStrokePreviewDiameterPx } from '../lib/strokeRenderer';
import type { EdgeSliderSide } from '../lib/studioPrefs';

export interface CanvasEdgeSlidersProps {
  side: EdgeSliderSide;
  isFillTool: boolean;
  activeTool: StrokeTool;
  color: string;
  size: number;
  opacity: number;
  canvasWidth: number;
  canvasScale: number;
  pencilOnly?: boolean;
  onChangeSize: (nextSize: number) => void;
  onChangeOpacity: (nextOpacity: number) => void;
}

const OPACITY_DETENTS = [0.25, 0.5, 0.75, 1];
const SIZE_SLIDER_EXPONENT = 1.8;

/**
 * Maps a vertical pointer clientY inside `[rectTop, rectTop + rectHeight]` (top = max, bottom = min)
 * to a clamped, optionally stepped value. Supports a non-linear `exponent` (> 1 gives finer
 * precision at small sizes while still reaching large brush diameters at the top).
 */
export function computeVerticalSliderValue(input: {
  clientY: number;
  rectTop: number;
  rectHeight: number;
  min: number;
  max: number;
  step: number;
  exponent?: number;
  detents?: readonly number[];
  detentTolerance?: number;
}): number {
  const {
    clientY,
    rectTop,
    rectHeight,
    min,
    max,
    step,
    exponent = 1,
    detents,
    detentTolerance = 0,
  } = input;
  if (max <= min || rectHeight <= 0) return min;
  const pad = 12;
  const usable = Math.max(1, rectHeight - pad * 2);
  const ratioFromBottom = clamp(1 - (clientY - (rectTop + pad)) / usable, 0, 1);
  const curvedRatio = exponent !== 1 ? Math.pow(ratioFromBottom, exponent) : ratioFromBottom;
  let raw = min + curvedRatio * (max - min);
  if (detents && detentTolerance > 0) {
    for (const d of detents) {
      if (Math.abs(raw - d) <= detentTolerance) {
        raw = d;
        break;
      }
    }
  }
  if (step > 0) {
    raw = min + Math.round((raw - min) / step) * step;
  }
  const decimals = step < 0.01 ? 3 : 2;
  return Number(clamp(raw, min, max).toFixed(decimals));
}

export const CanvasEdgeSliders: React.FC<CanvasEdgeSlidersProps> = ({
  side,
  isFillTool,
  activeTool,
  color,
  size,
  opacity,
  canvasWidth,
  canvasScale,
  pencilOnly = false,
  onChangeSize,
  onChangeOpacity,
}) => {
  const { t } = useI18n();
  const sizeTrackRef = useRef<HTMLDivElement | null>(null);
  const opacityTrackRef = useRef<HTMLDivElement | null>(null);
  const sizePointerRef = useRef<{ id: number; type: string } | null>(null);
  const opacityPointerRef = useRef<{ id: number; type: string } | null>(null);
  const [draggingKind, setDraggingKind] = useState<'size' | 'opacity' | null>(null);

  const spec = getBrushRuntimeSpec(activeTool);
  const minSize = spec.minSize;
  const maxSize = spec.maxSize;
  const clampedSize = clamp(size, minSize, maxSize);
  const linearSizeRatio = maxSize > minSize ? clamp((clampedSize - minSize) / (maxSize - minSize), 0, 1) : 0.5;
  const sizeRatio = Math.pow(linearSizeRatio, 1 / SIZE_SLIDER_EXPONENT);
  const clampedOpacity = clamp(opacity, 0.08, 1);
  const opacityRatio = clamp((clampedOpacity - 0.08) / (1 - 0.08), 0, 1);
  const opacityPct = Math.round(clampedOpacity * 100);
  const sizePct = Math.max(1, Math.round(sizeRatio * 100));
  const isSmudgeTool = !isFillTool && activeTool === StrokeTool.SMUDGE;
  const secondarySliderLabel = isSmudgeTool ? t('tools.intensity') : t('tools.opacity');

  const previewColor = spec.usesColor || isFillTool ? color : '#7B8494';
  const hudVisualScale =
    activeTool === StrokeTool.PENCIL
      ? 0.78
      : activeTool === StrokeTool.PEN
        ? 0.82
        : activeTool === StrokeTool.NEON
          ? 0.55
          : 1;
  const liveScreenDiameterPx = Math.max(
    3,
    Math.min(
      340,
      getStrokePreviewDiameterPx(clampedSize, Math.max(240, canvasWidth), activeTool, 0.65, 0) *
        hudVisualScale *
        Math.max(0.25, canvasScale),
    ),
  );

  const updateSizeAt = useCallback(
    (clientY: number) => {
      const el = sizeTrackRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const next = computeVerticalSliderValue({
        clientY,
        rectTop: rect.top,
        rectHeight: rect.height,
        min: minSize,
        max: maxSize,
        step: 0.002,
        exponent: SIZE_SLIDER_EXPONENT,
      });
      onChangeSize(next);
    },
    [minSize, maxSize, onChangeSize],
  );

  const updateOpacityAt = useCallback(
    (clientY: number) => {
      const el = opacityTrackRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const next = computeVerticalSliderValue({
        clientY,
        rectTop: rect.top,
        rectHeight: rect.height,
        min: 0.08,
        max: 1,
        step: 0.01,
        detents: OPACITY_DETENTS,
        detentTolerance: 0.025,
      });
      onChangeOpacity(next);
    },
    [onChangeOpacity],
  );

  const bindTrackHandlers = (
    kind: 'size' | 'opacity',
    pointerRef: React.MutableRefObject<{ id: number; type: string } | null>,
    updateAt: (clientY: number) => void,
    disabled = false,
  ) => ({
    onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => {
      if (disabled) return;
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
      if (
        !shouldTakeControlPointer(pointerRef.current, {
          id: e.pointerId,
          type: e.pointerType,
          isPrimary: e.isPrimary,
        })
      ) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      pointerRef.current = { id: e.pointerId, type: e.pointerType };
      setDraggingKind(kind);
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Ignore synthetic capture errors
      }
      updateAt(e.clientY);
    },
    onPointerMove: (e: React.PointerEvent<HTMLDivElement>) => {
      if (pointerRef.current?.id !== e.pointerId) return;
      e.preventDefault();
      e.stopPropagation();
      updateAt(e.clientY);
    },
    onPointerUp: (e: React.PointerEvent<HTMLDivElement>) => {
      if (pointerRef.current?.id !== e.pointerId) return;
      pointerRef.current = null;
      setDraggingKind((prev) => (prev === kind ? null : prev));
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore release errors
      }
    },
    onPointerCancel: (e: React.PointerEvent<HTMLDivElement>) => {
      if (pointerRef.current?.id !== e.pointerId) return;
      pointerRef.current = null;
      setDraggingKind((prev) => (prev === kind ? null : prev));
    },
    onLostPointerCapture: (e: React.PointerEvent<HTMLDivElement>) => {
      if (pointerRef.current?.id !== e.pointerId) return;
      pointerRef.current = null;
      setDraggingKind((prev) => (prev === kind ? null : prev));
    },
  });

  const handleSizeKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (isFillTool) return;
    const step = e.shiftKey ? 0.008 : 0.003;
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
      e.preventDefault();
      onChangeSize(Number(clamp(clampedSize + step, minSize, maxSize).toFixed(3)));
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
      e.preventDefault();
      onChangeSize(Number(clamp(clampedSize - step, minSize, maxSize).toFixed(3)));
    }
  };

  const handleOpacityKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 0.1 : 0.05;
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
      e.preventDefault();
      onChangeOpacity(Number(clamp(clampedOpacity + step, 0.08, 1).toFixed(2)));
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
      e.preventDefault();
      onChangeOpacity(Number(clamp(clampedOpacity - step, 0.08, 1).toFixed(2)));
    }
  };

  return (
    <>
      <div
        className={`canvas-edge-sliders edge-${side}`}
        aria-label={t('tools.edgeSlidersAria')}
        onPointerDown={(e) => e.stopPropagation()}
      >
        {/* Top Vertical Slider: Brush Size */}
        <div
          ref={sizeTrackRef}
          className={`edge-slider-track edge-slider-size ${isFillTool ? 'is-disabled' : ''} ${draggingKind === 'size' ? 'is-dragging' : ''}`}
          role="slider"
          tabIndex={isFillTool ? -1 : 0}
          aria-label={t('tools.size')}
          aria-orientation="vertical"
          aria-disabled={isFillTool}
          aria-valuemin={Math.round(minSize * 1000)}
          aria-valuemax={Math.round(maxSize * 1000)}
          aria-valuenow={Math.round(clampedSize * 1000)}
          aria-valuetext={`${sizePct}%`}
          title={`${t('tools.size')}: ${sizePct}%`}
          onKeyDown={handleSizeKeyDown}
          {...bindTrackHandlers('size', sizePointerRef, updateSizeAt, isFillTool)}
        >
          {/* Tapered silhouette indicating larger brush at top, finer at bottom */}
          <svg className="edge-slider-taper-svg" viewBox="0 0 22 108" aria-hidden="true">
            <path d="M5 6 C5 3 17 3 17 6 L13.2 102 C13 105 9 105 8.8 102 Z" />
          </svg>
          <div
            className="edge-slider-thumb"
            style={{
              bottom: `calc(10px + ${(sizeRatio * 100).toFixed(2)}% * (100% - 20px) / 100%)`,
            }}
          >
            <span
              className="edge-slider-thumb-dot"
              style={{
                width: `${(5 + sizeRatio * 9).toFixed(1)}px`,
                height: `${(5 + sizeRatio * 9).toFixed(1)}px`,
                backgroundColor: previewColor,
              }}
            />
          </div>
        </div>

        {/* Bottom Vertical Slider: Opacity (or Intensity for Smudge) */}
        <div
          ref={opacityTrackRef}
          className={`edge-slider-track edge-slider-opacity ${draggingKind === 'opacity' ? 'is-dragging' : ''}`}
          role="slider"
          tabIndex={0}
          aria-label={secondarySliderLabel}
          aria-orientation="vertical"
          aria-valuemin={8}
          aria-valuemax={100}
          aria-valuenow={opacityPct}
          aria-valuetext={`${opacityPct}%`}
          title={`${secondarySliderLabel}: ${opacityPct}%`}
          onKeyDown={handleOpacityKeyDown}
          {...bindTrackHandlers('opacity', opacityPointerRef, updateOpacityAt, false)}
        >
          <div
            className="edge-slider-opacity-bar"
            style={{
              background: `linear-gradient(to top, rgba(0, 0, 0, 0), ${previewColor})`,
            }}
            aria-hidden="true"
          />
          <div
            className="edge-slider-thumb"
            style={{
              bottom: `calc(10px + ${(opacityRatio * 100).toFixed(2)}% * (100% - 20px) / 100%)`,
            }}
          >
            <span
              className="edge-slider-thumb-dot"
              style={{
                width: '10px',
                height: '10px',
                backgroundColor: previewColor,
                opacity: clampedOpacity,
              }}
            />
          </div>
        </div>
      </div>

      {/* Live HUD anchored right beside the active edge slider while dragging Size or Opacity */}
      {draggingKind && (
        <div
          className={`edge-slider-hud edge-${side} kind-${draggingKind}`}
          aria-live="polite"
          aria-hidden="true"
        >
          {draggingKind === 'size' ? (
            <>
              <div
                className="edge-slider-hud-ring"
                style={{
                  width: `${liveScreenDiameterPx.toFixed(1)}px`,
                  height: `${liveScreenDiameterPx.toFixed(1)}px`,
                  backgroundColor:
                    activeTool === StrokeTool.ERASER || activeTool === StrokeTool.SMUDGE
                      ? 'rgba(255, 255, 255, 0.32)'
                      : previewColor,
                  opacity:
                    activeTool === StrokeTool.ERASER || activeTool === StrokeTool.SMUDGE
                      ? 0.9
                      : Math.max(0.24, clampedOpacity * 0.65),
                }}
              />
              <span className="edge-slider-hud-pill">
                {t('tools.size')} · {sizePct}%
              </span>
            </>
          ) : (
            <>
              <div className="edge-slider-hud-swatch-check">
                <div
                  className="edge-slider-hud-swatch-fill"
                  style={{ backgroundColor: previewColor, opacity: clampedOpacity }}
                />
              </div>
              <span className="edge-slider-hud-pill">
                {secondarySliderLabel} · {opacityPct}%
              </span>
            </>
          )}
        </div>
      )}
    </>
  );
};
