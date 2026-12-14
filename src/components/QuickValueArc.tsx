import React, { useId, useMemo, useRef } from 'react';
import { StrokeTool } from '../gen/coloring/v1/artwork_pb';
import { getBrushRuntimeSpec } from '../lib/brushes/runtimeRegistry';
import { clamp, normalizeHex } from '../lib/color';
import { useI18n } from '../lib/i18n';
import { getStrokePreviewDiameterPx } from '../lib/strokeRenderer';
import {
  resolveQuickColorArcT,
  type QuickColorArcLayout,
} from './QuickColorArc';

export type QuickValueArcKind = 'size' | 'opacity';

export const QUICK_SIZE_EXPONENT = 1.8;
export const QUICK_SIZE_STEP = 0.001;
export const QUICK_OPACITY_MIN = 0.08;
export const QUICK_OPACITY_MAX = 1;
export const QUICK_OPACITY_STEP = 0.01;
export const QUICK_OPACITY_DETENTS = [0.25, 0.5, 0.75, 1] as const;

const OPACITY_SEGMENTS = 36;
const TAPER_SAMPLES = 36;

export function mapArcTToSize(
  t: number,
  minSize: number,
  maxSize: number,
  step: number,
): number {
  const clampedT = clamp(t, 0, 1);
  if (maxSize <= minSize) return minSize;
  const curved = Math.pow(clampedT, QUICK_SIZE_EXPONENT);
  let raw = minSize + curved * (maxSize - minSize);
  if (step > 0) {
    raw = minSize + Math.round((raw - minSize) / step) * step;
  }
  const decimals = step < 0.01 ? 3 : 2;
  return Number(clamp(raw, minSize, maxSize).toFixed(decimals));
}

export function mapSizeToArcT(size: number, minSize: number, maxSize: number): number {
  if (maxSize <= minSize) return 0.5;
  const linear = clamp((size - minSize) / (maxSize - minSize), 0, 1);
  return Math.pow(linear, 1 / QUICK_SIZE_EXPONENT);
}

export function mapArcTToOpacity(t: number, detentTolerance = 0.024): number {
  const clampedT = clamp(t, 0, 1);
  let raw = QUICK_OPACITY_MIN + clampedT * (QUICK_OPACITY_MAX - QUICK_OPACITY_MIN);
  if (detentTolerance > 0) {
    for (const d of QUICK_OPACITY_DETENTS) {
      if (Math.abs(raw - d) <= detentTolerance) {
        raw = d;
        break;
      }
    }
  }
  raw =
    QUICK_OPACITY_MIN +
    Math.round((raw - QUICK_OPACITY_MIN) / QUICK_OPACITY_STEP) * QUICK_OPACITY_STEP;
  return Number(clamp(raw, QUICK_OPACITY_MIN, QUICK_OPACITY_MAX).toFixed(2));
}

export function mapOpacityToArcT(opacity: number): number {
  return clamp(
    (opacity - QUICK_OPACITY_MIN) / (QUICK_OPACITY_MAX - QUICK_OPACITY_MIN),
    0,
    1,
  );
}

function pointOnArc(layout: QuickColorArcLayout, t: number): { x: number; y: number } {
  const angle =
    layout.startAngleRad + (layout.endAngleRad - layout.startAngleRad) * clamp(t, 0, 1);
  return {
    x: layout.cx + Math.cos(angle) * layout.radius,
    y: layout.cy + Math.sin(angle) * layout.radius,
  };
}

function buildArcPath(cx: number, cy: number, r: number, a0: number, a1: number): string {
  const x0 = cx + Math.cos(a0) * r;
  const y0 = cy + Math.sin(a0) * r;
  const x1 = cx + Math.cos(a1) * r;
  const y1 = cy + Math.sin(a1) * r;
  const largeArc = Math.abs(a1 - a0) > Math.PI ? 1 : 0;
  const sweep = a1 >= a0 ? 1 : 0;
  return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${r} ${r} 0 ${largeArc} ${sweep} ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

/**
 * Builds a closed SVG ribbon path along the semicircle that smoothly tapers from
 * `minHalfWidth` at t=0 up to `maxHalfWidth` at t=1.
 */
function buildTaperedArcPolygonPath(
  layout: QuickColorArcLayout,
  minHalfWidth: number,
  maxHalfWidth: number,
): string {
  const span = layout.endAngleRad - layout.startAngleRad;
  const outerPts: string[] = [];
  const innerPts: string[] = [];
  for (let i = 0; i <= TAPER_SAMPLES; i++) {
    const t = i / TAPER_SAMPLES;
    const angle = layout.startAngleRad + span * t;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const halfW = minHalfWidth + (maxHalfWidth - minHalfWidth) * t;
    const ox = layout.cx + cos * (layout.radius + halfW);
    const oy = layout.cy + sin * (layout.radius + halfW);
    const ix = layout.cx + cos * (layout.radius - halfW);
    const iy = layout.cy + sin * (layout.radius - halfW);
    outerPts.push(`${ox.toFixed(2)} ${oy.toFixed(2)}`);
    innerPts.push(`${ix.toFixed(2)} ${iy.toFixed(2)}`);
  }
  innerPts.reverse();
  return `M ${outerPts.join(' L ')} L ${innerPts.join(' L ')} Z`;
}

export interface QuickValueArcProps {
  kind: QuickValueArcKind;
  layout: QuickColorArcLayout;
  activeTool: StrokeTool;
  isEraser: boolean;
  color: string;
  size: number;
  opacity: number;
  canvasWidth: number;
  canvasScale: number;
  initialT: number;
  activeT: number | null;
  onChangeT: (t: number | null) => void;
  onCommitT: (t: number) => void;
  onClose: () => void;
}

export const QuickValueArc: React.FC<QuickValueArcProps> = ({
  kind,
  layout,
  activeTool,
  isEraser,
  color,
  size,
  opacity,
  canvasWidth,
  canvasScale,
  initialT,
  activeT,
  onChangeT,
  onCommitT,
  onClose,
}) => {
  const { t } = useI18n();
  const patternId = useId();
  const dragPointerIdRef = useRef<number | null>(null);
  const spec = getBrushRuntimeSpec(activeTool);
  const normColor = normalizeHex(color);
  const previewTint = isEraser ? '#E87996' : normColor;

  const outerTrackPath = useMemo(() => {
    const pad = 0.04;
    return buildArcPath(
      layout.cx,
      layout.cy,
      layout.radius,
      layout.startAngleRad - pad,
      layout.endAngleRad + pad,
    );
  }, [layout]);

  const opacityBandPath = useMemo(
    () =>
      buildArcPath(
        layout.cx,
        layout.cy,
        layout.radius,
        layout.startAngleRad,
        layout.endAngleRad,
      ),
    [layout],
  );

  const taperedSizePath = useMemo(
    () => buildTaperedArcPolygonPath(layout, 2.8, 13.5),
    [layout],
  );

  const opacitySegments = useMemo(() => {
    if (kind !== 'opacity') return [];
    const span = layout.endAngleRad - layout.startAngleRad;
    const overlap = (span / OPACITY_SEGMENTS) * 0.14;
    const list: Array<{ d: string; alpha: number }> = [];
    for (let i = 0; i < OPACITY_SEGMENTS; i++) {
      const t0 = i / OPACITY_SEGMENTS;
      const t1 = (i + 1) / OPACITY_SEGMENTS;
      const a0 = layout.startAngleRad + span * t0 - (i > 0 ? overlap : 0);
      const a1 = layout.startAngleRad + span * t1 + (i < OPACITY_SEGMENTS - 1 ? overlap : 0);
      const midT = (t0 + t1) * 0.5;
      list.push({
        d: buildArcPath(layout.cx, layout.cy, layout.radius, a0, a1),
        alpha: QUICK_OPACITY_MIN + midT * (QUICK_OPACITY_MAX - QUICK_OPACITY_MIN),
      });
    }
    return list;
  }, [kind, layout]);

  const startCapPos = pointOnArc(layout, 0);
  const endCapPos = pointOnArc(layout, 1);
  const baseMarkerPos = pointOnArc(layout, initialT);

  const currentT =
    activeT !== null
      ? activeT
      : kind === 'size'
        ? mapSizeToArcT(size, spec.minSize, spec.maxSize)
        : mapOpacityToArcT(opacity);

  const thumbPos = pointOnArc(layout, currentT);
  const liveSize =
    kind === 'size'
      ? mapArcTToSize(currentT, spec.minSize, spec.maxSize, QUICK_SIZE_STEP)
      : size;
  const liveOpacity = kind === 'opacity' ? mapArcTToOpacity(currentT) : opacity;

  const sizePct = Math.max(1, Math.round(mapSizeToArcT(liveSize, spec.minSize, spec.maxSize) * 100));
  const opacityPct = Math.round(liveOpacity * 100);
  const thumbDotPx = Math.round(4 + currentT * 14);
  const hudVisualScale =
    activeTool === StrokeTool.PENCIL
      ? 0.78
      : activeTool === StrokeTool.PEN
        ? 0.82
        : activeTool === StrokeTool.NEON
          ? 0.55
          : 1;
  const canvasPreviewPx = clamp(
    getStrokePreviewDiameterPx(liveSize, Math.max(240, canvasWidth), activeTool, 0.65, 0) *
      hudVisualScale *
      Math.max(0.25, canvasScale),
    6,
    84,
  );
  const secondaryLabel =
    activeTool === StrokeTool.SMUDGE && !isEraser ? t('tools.intensity') : t('tools.opacity');

  const handleLayerPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    const resolved = resolveQuickColorArcT(e.clientX, e.clientY, layout, 22);
    if (resolved === null) {
      onClose();
      return;
    }
    dragPointerIdRef.current = e.pointerId;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic pointer capture errors
    }
    onChangeT(resolved);
  };

  const handleLayerPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragPointerIdRef.current !== e.pointerId) return;
    const resolved = resolveQuickColorArcT(e.clientX, e.clientY, layout, 22);
    onChangeT(resolved);
  };

  const handleLayerPointerUp = (e: React.PointerEvent<HTMLDivElement>, cancelled = false) => {
    if (dragPointerIdRef.current !== e.pointerId) return;
    dragPointerIdRef.current = null;
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore synthetic pointer capture errors
    }
    if (cancelled) {
      onClose();
      return;
    }
    const resolved = resolveQuickColorArcT(e.clientX, e.clientY, layout, 22) ?? activeT;
    if (resolved !== null) {
      onCommitT(resolved);
    } else {
      onClose();
    }
  };

  return (
    <div
      className="quick-color-arc-layer quick-value-arc-layer"
      role="dialog"
      aria-label={kind === 'size' ? t('tools.size') : secondaryLabel}
      onPointerDown={handleLayerPointerDown}
      onPointerMove={handleLayerPointerMove}
      onPointerUp={(e) => handleLayerPointerUp(e, false)}
      onPointerCancel={(e) => handleLayerPointerUp(e, true)}
    >
      {/* Expanding origin ripple anchored directly on the dock button */}
      <div
        className="quick-color-arc-origin-ripple"
        style={{
          left: layout.originX,
          top: layout.originY,
          borderColor: previewTint,
        }}
        aria-hidden="true"
      />

      <div
        className="quick-color-arc-bloom"
        style={{
          transformOrigin: `${layout.originX.toFixed(1)}px ${layout.originY.toFixed(1)}px`,
        }}
      >
        <svg className="quick-color-arc-svg" aria-hidden="true">
          {kind === 'opacity' && (
            <defs>
              <pattern
                id={patternId}
                width="10"
                height="10"
                patternUnits="userSpaceOnUse"
              >
                <rect width="10" height="10" fill="#ffffff" />
                <rect width="5" height="5" fill="#cbd5e1" />
                <rect x="5" y="5" width="5" height="5" fill="#cbd5e1" />
              </pattern>
            </defs>
          )}
          <path className="quick-color-arc-track-shadow" d={outerTrackPath} />
          <path className="quick-color-arc-track" d={outerTrackPath} />

          {kind === 'size' ? (
            <>
              <circle cx={startCapPos.x} cy={startCapPos.y} r="2.8" fill={previewTint} opacity="0.88" />
              <circle cx={endCapPos.x} cy={endCapPos.y} r="13.5" fill={previewTint} opacity="0.88" />
              <path d={taperedSizePath} fill={previewTint} opacity="0.88" />
              <path className="quick-color-arc-rim" d={outerTrackPath} />
              <circle
                className="quick-color-arc-base-dot"
                cx={baseMarkerPos.x}
                cy={baseMarkerPos.y}
                r="3.2"
              />
            </>
          ) : (
            <>
              {/* Checkerboard base band */}
              <path
                d={opacityBandPath}
                fill="none"
                stroke={`url(#${patternId})`}
                strokeWidth="30"
                strokeLinecap="round"
              />
              {/* Translucent color gradient segments over checkerboard */}
              <circle
                cx={startCapPos.x}
                cy={startCapPos.y}
                r="15"
                fill={previewTint}
                fillOpacity={QUICK_OPACITY_MIN}
              />
              <circle
                cx={endCapPos.x}
                cy={endCapPos.y}
                r="15"
                fill={previewTint}
                fillOpacity={QUICK_OPACITY_MAX}
              />
              {opacitySegments.map((seg, i) => (
                <path
                  key={i}
                  d={seg.d}
                  fill="none"
                  stroke={previewTint}
                  strokeOpacity={seg.alpha}
                  strokeWidth="30"
                  strokeLinecap="butt"
                />
              ))}
              <path className="quick-color-arc-rim" d={outerTrackPath} />
              {/* Subtle detent ticks at 25%, 50%, 75% */}
              {QUICK_OPACITY_DETENTS.slice(0, 3).map((d) => {
                const pos = pointOnArc(layout, mapOpacityToArcT(d));
                return (
                  <circle
                    key={d}
                    className="quick-value-arc-detent-dot"
                    cx={pos.x}
                    cy={pos.y}
                    r="2.2"
                  />
                );
              })}
              <circle
                className="quick-color-arc-base-dot"
                cx={baseMarkerPos.x}
                cy={baseMarkerPos.y}
                r="3.2"
              />
            </>
          )}
        </svg>

        {/* Tactile sliding thumb */}
        {kind === 'size' ? (
          <div
            className={`quick-color-arc-thumb quick-value-arc-size-thumb ${activeT !== null ? 'is-active' : ''}`}
            style={{
              left: thumbPos.x,
              top: thumbPos.y,
            }}
            aria-hidden="true"
          >
            <span
              className="quick-value-arc-size-thumb-dot"
              style={{
                width: thumbDotPx,
                height: thumbDotPx,
                backgroundColor: previewTint,
              }}
            />
          </div>
        ) : (
          <div
            className={`quick-color-arc-thumb quick-value-arc-opacity-thumb ${activeT !== null ? 'is-active' : ''}`}
            style={{
              left: thumbPos.x,
              top: thumbPos.y,
            }}
            aria-hidden="true"
          >
            <span
              className="quick-value-arc-opacity-thumb-fill"
              style={{
                backgroundColor: previewTint,
                opacity: liveOpacity,
              }}
            />
          </div>
        )}
      </div>

      {/* Live center preview HUD while open/scrubbing */}
      <div
        className={`quick-value-arc-preview kind-${kind}`}
        style={{
          left: layout.cx,
          top: layout.cy,
        }}
        aria-hidden="true"
      >
        {kind === 'size' ? (
          <>
            <span
              className="quick-value-arc-size-ring"
              style={{
                width: canvasPreviewPx,
                height: canvasPreviewPx,
                backgroundColor: isEraser ? 'rgba(255,255,255,0.88)' : previewTint,
                opacity: isEraser ? 1 : Math.max(0.28, opacity),
                borderColor: isEraser ? 'rgba(232,121,150,0.9)' : 'rgba(255,255,255,0.92)',
              }}
            />
            <span className="quick-value-arc-pill">{sizePct}%</span>
          </>
        ) : (
          <>
            <span className="quick-value-arc-opacity-disc">
              <span
                className="quick-value-arc-opacity-disc-fill"
                style={{
                  backgroundColor: previewTint,
                  opacity: liveOpacity,
                }}
              />
            </span>
            <span className="quick-value-arc-pill">{opacityPct}%</span>
          </>
        )}
      </div>
    </div>
  );
};
