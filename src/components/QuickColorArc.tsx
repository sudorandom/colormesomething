import React, { useEffect, useMemo, useRef } from 'react';
import { hslToRgb, rgbToHsl } from '../lib/brushes/pigmentMix';
import { clamp, hexToRgb, normalizeHex, rgbToHex } from '../lib/color';
import type { DockEdge } from '../lib/dockLayout';
import { useI18n } from '../lib/i18n';

export interface QuickColorArcLayout {
  cx: number;
  cy: number;
  originX: number;
  originY: number;
  radius: number;
  startAngleRad: number;
  endAngleRad: number;
}

const GRADIENT_SEGMENTS = 36;

/**
 * Returns the normalized [0, 1] position where `baseColor` naturally sits along the
 * dark-to-light gradient arch (0 = deepest dark, 1 = brightest light).
 */
export function getQuickShadeBasePosition(baseColor: string): number {
  const norm = normalizeHex(baseColor);
  const rgb = hexToRgb(norm);
  const { s, l } = rgbToHsl(rgb.r, rgb.g, rgb.b);
  const isNeutral = s < 0.05;
  const minL = isNeutral ? 0.0 : 0.1;
  const maxL = isNeutral ? 1.0 : 0.94;
  return clamp((l - minL) / Math.max(1e-4, maxL - minL), 0, 1);
}

/**
 * Samples a continuous smooth shade of `baseColor` at normalized arc position `t` in [0, 1]
 * (0 = deep rich shadow, baseT = exact `baseColor`, 1 = luminous airy highlight).
 */
export function sampleQuickShadeColor(baseColor: string, t: number): string {
  const clampedT = clamp(t, 0, 1);
  const norm = normalizeHex(baseColor);
  const rgb = hexToRgb(norm);
  const { h, s, l } = rgbToHsl(rgb.r, rgb.g, rgb.b);
  const isNeutral = s < 0.05;
  const minL = isNeutral ? 0.0 : 0.1;
  const maxL = isNeutral ? 1.0 : 0.94;
  const baseT = clamp((l - minL) / Math.max(1e-4, maxL - minL), 0, 1);

  if (Math.abs(clampedT - baseT) < 0.012) {
    return norm;
  }

  let targetL: number;
  if (clampedT <= baseT) {
    const frac = baseT > 1e-4 ? clampedT / baseT : 0;
    targetL = minL + (l - minL) * frac;
  } else {
    const frac = 1 - baseT > 1e-4 ? (clampedT - baseT) / (1 - baseT) : 1;
    targetL = l + (maxL - l) * frac;
  }

  if (isNeutral) {
    const out = hslToRgb(0, 0, targetL);
    return rgbToHex(out.r, out.g, out.b);
  }

  const delta = targetL - l;
  const nextS = clamp(
    s - delta * 0.16 + (delta < 0 ? Math.min(0.08, -delta * 0.12) : 0),
    0.12,
    1,
  );
  const nextH = (h + delta * 16 + 360) % 360;
  const out = hslToRgb(nextH, nextS, targetL);
  return rgbToHex(out.r, out.g, out.b);
}

/**
 * Computes an edge-aware 180-degree semicircle geometry centered on the color wheel button
 * and safely clamped within viewport bounds.
 */
export function computeQuickColorArcLayout(params: {
  anchorX: number;
  anchorY: number;
  edge: DockEdge;
  viewportWidth: number;
  viewportHeight: number;
  radius?: number;
}): QuickColorArcLayout {
  const { anchorX, anchorY, edge, viewportWidth, viewportHeight } = params;
  const isCompact = viewportWidth <= 680;
  const radius = params.radius ?? (isCompact ? 78 : 86);
  const margin = 30;

  let startDeg = -170;
  let endDeg = -10;
  if (edge === 'top') {
    startDeg = 10;
    endDeg = 170;
  } else if (edge === 'left') {
    startDeg = -80;
    endDeg = 80;
  } else if (edge === 'right') {
    startDeg = 100;
    endDeg = 260;
  }

  let cx = anchorX;
  let cy = anchorY;

  if (edge === 'bottom' || edge === 'top') {
    const minCx = radius + margin;
    const maxCx = Math.max(minCx, viewportWidth - radius - margin);
    cx = Math.min(Math.max(anchorX, minCx), maxCx);
    if (edge === 'bottom') {
      cy = Math.max(radius + margin, Math.min(viewportHeight - 24, anchorY));
    } else {
      cy = Math.min(viewportHeight - radius - margin, Math.max(24, anchorY));
    }
  } else {
    const minCy = radius + margin;
    const maxCy = Math.max(minCy, viewportHeight - radius - margin);
    cy = Math.min(Math.max(anchorY, minCy), maxCy);
    if (edge === 'left') {
      cx = Math.min(viewportWidth - radius - margin, Math.max(24, anchorX));
    } else {
      cx = Math.max(radius + margin, Math.min(viewportWidth - 24, anchorX));
    }
  }

  return {
    cx,
    cy,
    originX: anchorX,
    originY: anchorY,
    radius,
    startAngleRad: (startDeg * Math.PI) / 180,
    endAngleRad: (endDeg * Math.PI) / 180,
  };
}

/**
 * Resolves the continuous normalized [0, 1] position along the half-circle gradient arc
 * from a pointer position, or `null` when inside the center cancel zone or far outside.
 */
export function resolveQuickColorArcT(
  clientX: number,
  clientY: number,
  layout: QuickColorArcLayout,
  deadzonePx = 26,
): number | null {
  const dx = clientX - layout.cx;
  const dy = clientY - layout.cy;
  const dist = Math.hypot(dx, dy);
  if (dist < deadzonePx || dist > layout.radius + 88) {
    return null;
  }

  const midAngle = (layout.startAngleRad + layout.endAngleRad) * 0.5;
  const halfSpan = Math.abs(layout.endAngleRad - layout.startAngleRad) * 0.5;
  if (halfSpan < 1e-4) return 0.5;

  let delta = Math.atan2(dy, dx) - midAngle;
  while (delta > Math.PI) delta -= Math.PI * 2;
  while (delta < -Math.PI) delta += Math.PI * 2;

  // Reject pointers pulled way past the opposite side of the dock
  if (Math.abs(delta) > halfSpan + 0.42) {
    return null;
  }

  const dir = layout.endAngleRad >= layout.startAngleRad ? 1 : -1;
  return clamp((delta * dir + halfSpan) / (2 * halfSpan), 0, 1);
}

function pointOnArc(layout: QuickColorArcLayout, t: number): { x: number; y: number } {
  const angle = layout.startAngleRad + (layout.endAngleRad - layout.startAngleRad) * clamp(t, 0, 1);
  return {
    x: layout.cx + Math.cos(angle) * layout.radius,
    y: layout.cy + Math.sin(angle) * layout.radius,
  };
}

function buildArcPath(
  cx: number,
  cy: number,
  r: number,
  a0: number,
  a1: number,
): string {
  const x0 = cx + Math.cos(a0) * r;
  const y0 = cy + Math.sin(a0) * r;
  const x1 = cx + Math.cos(a1) * r;
  const y1 = cy + Math.sin(a1) * r;
  const largeArc = Math.abs(a1 - a0) > Math.PI ? 1 : 0;
  const sweep = a1 >= a0 ? 1 : 0;
  return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${r} ${r} 0 ${largeArc} ${sweep} ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

interface QuickColorArcProps {
  layout: QuickColorArcLayout;
  baseColor: string;
  activeT: number | null;
  onChangeT: (t: number | null) => void;
  onSelectColor: (hex: string) => void;
  onClose: () => void;
}

export const QuickColorArc: React.FC<QuickColorArcProps> = ({
  layout,
  baseColor,
  activeT,
  onChangeT,
  onSelectColor,
  onClose,
}) => {
  const { t } = useI18n();
  const layerRef = useRef<HTMLDivElement>(null);
  const dragPointerIdRef = useRef<number | null>(null);
  const normBase = normalizeHex(baseColor);

  useEffect(() => {
    const el = layerRef.current;
    if (!el) return;
    const onTouchMove = (ev: TouchEvent) => {
      ev.preventDefault();
    };
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    return () => {
      el.removeEventListener('touchmove', onTouchMove);
    };
  }, []);
  const baseT = useMemo(() => getQuickShadeBasePosition(normBase), [normBase]);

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

  const segments = useMemo(() => {
    const span = layout.endAngleRad - layout.startAngleRad;
    const overlap = (span / GRADIENT_SEGMENTS) * 0.14;
    const list: Array<{ d: string; color: string; isEdge: boolean }> = [];
    for (let i = 0; i < GRADIENT_SEGMENTS; i++) {
      const t0 = i / GRADIENT_SEGMENTS;
      const t1 = (i + 1) / GRADIENT_SEGMENTS;
      const a0 = layout.startAngleRad + span * t0 - (i > 0 ? overlap : 0);
      const a1 = layout.startAngleRad + span * t1 + (i < GRADIENT_SEGMENTS - 1 ? overlap : 0);
      list.push({
        d: buildArcPath(layout.cx, layout.cy, layout.radius, a0, a1),
        color: sampleQuickShadeColor(normBase, (t0 + t1) * 0.5),
        isEdge: i === 0 || i === GRADIENT_SEGMENTS - 1,
      });
    }
    return list;
  }, [layout, normBase]);

  const startCapPos = pointOnArc(layout, 0);
  const endCapPos = pointOnArc(layout, 1);
  const startCapColor = useMemo(() => sampleQuickShadeColor(normBase, 0), [normBase]);
  const endCapColor = useMemo(() => sampleQuickShadeColor(normBase, 1), [normBase]);
  const baseMarkerPos = pointOnArc(layout, baseT);

  const thumbT = activeT ?? baseT;
  const thumbPos = pointOnArc(layout, thumbT);
  const liveHex = useMemo(() => sampleQuickShadeColor(normBase, thumbT), [normBase, thumbT]);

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
      onSelectColor(sampleQuickShadeColor(normBase, resolved));
    } else {
      onClose();
    }
  };

  return (
    <div
      ref={layerRef}
      className="quick-color-arc-layer"
      role="dialog"
      aria-label={t('colorPicker.quickArcAria')}
      onPointerDown={handleLayerPointerDown}
      onPointerMove={handleLayerPointerMove}
      onPointerUp={(e) => handleLayerPointerUp(e, false)}
      onPointerCancel={(e) => handleLayerPointerUp(e, true)}
    >
      {/* Expanding ripple anchored directly on the Color Wheel button */}
      <div
        className="quick-color-arc-origin-ripple"
        style={{
          left: layout.originX,
          top: layout.originY,
          borderColor: normBase,
        }}
        aria-hidden="true"
      />

      {/* Bloom container anchored at the exact button center so the arch expands out of the button */}
      <div
        className="quick-color-arc-bloom"
        style={{
          transformOrigin: `${layout.originX.toFixed(1)}px ${layout.originY.toFixed(1)}px`,
        }}
      >
        {/* Frosted glass half-circle housing + continuous smooth dark-to-light shade gradient */}
        <svg className="quick-color-arc-svg" aria-hidden="true">
          <path className="quick-color-arc-track-shadow" d={outerTrackPath} />
          <path className="quick-color-arc-track" d={outerTrackPath} />
          {/* Rounded gradient end-caps so both ends of the arch are silky smooth */}
          <circle cx={startCapPos.x} cy={startCapPos.y} r="15" fill={startCapColor} />
          <circle cx={endCapPos.x} cy={endCapPos.y} r="15" fill={endCapColor} />
          {segments.map((seg, i) => (
            <path
              key={i}
              d={seg.d}
              fill="none"
              stroke={seg.color}
              strokeWidth="30"
              strokeLinecap="butt"
            />
          ))}
          {/* Subtle inner & outer contrast rim along the gradient band */}
          <path className="quick-color-arc-rim" d={outerTrackPath} />
          {/* Subtle anchor dot marking where the starting color sits */}
          <circle
            className="quick-color-arc-base-dot"
            cx={baseMarkerPos.x}
            cy={baseMarkerPos.y}
            r="3.2"
          />
        </svg>

        {/* Tactile sliding gradient thumb */}
        <div
          className={`quick-color-arc-thumb ${activeT !== null ? 'is-active' : ''}`}
          style={{
            left: thumbPos.x,
            top: thumbPos.y,
            backgroundColor: liveHex,
          }}
          aria-hidden="true"
        />
      </div>

      {/* Live center preview disc while actively scrubbing */}
      {activeT !== null && (
        <div
          className="quick-color-arc-preview"
          style={{
            left: layout.cx,
            top: layout.cy,
            backgroundColor: liveHex,
          }}
          aria-hidden="true"
        />
      )}
    </div>
  );
};
