import React, { useMemo } from 'react';
import { normalizeHex } from '../lib/color';
import type { DockEdge } from '../lib/dockLayout';
import { useI18n } from '../lib/i18n';

export interface QuickColorArcSwatch {
  hex: string;
  x: number;
  y: number;
  angleRad: number;
  index: number;
}

export interface QuickColorArcLayout {
  cx: number;
  cy: number;
  radius: number;
  startAngleRad: number;
  endAngleRad: number;
  swatches: QuickColorArcSwatch[];
}

/**
 * Deduplicates recent colors and active palette colors into up to `maxCount` quick-switch swatches.
 */
export function buildQuickArcColors(
  activeColor: string,
  recentColors: readonly string[],
  paletteColors: readonly string[],
  maxCount = 9,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string) => {
    if (!raw) return;
    const norm = normalizeHex(raw);
    if (!seen.has(norm)) {
      seen.add(norm);
      out.push(norm);
    }
  };

  for (const hex of recentColors) {
    if (out.length >= maxCount) break;
    push(hex);
  }
  for (const hex of paletteColors) {
    if (out.length >= maxCount) break;
    push(hex);
  }
  // Ensure active color is always present if space allows (or replace tail so user sees current choice)
  const normActive = normalizeHex(activeColor);
  if (!seen.has(normActive)) {
    if (out.length < maxCount) {
      out.push(normActive);
    } else if (out.length > 0) {
      out[out.length - 1] = normActive;
    }
  }
  return out.slice(0, maxCount);
}

/**
 * Computes an edge-aware 180-degree semicircle layout of quick-switch color swatches
 * centered on the color wheel button and safely clamped within the viewport.
 */
export function computeQuickColorArcLayout(params: {
  anchorX: number;
  anchorY: number;
  edge: DockEdge;
  colors: readonly string[];
  viewportWidth: number;
  viewportHeight: number;
  radius?: number;
}): QuickColorArcLayout {
  const { anchorX, anchorY, edge, colors, viewportWidth, viewportHeight } = params;
  const isCompact = viewportWidth <= 680;
  const radius = params.radius ?? (isCompact ? 78 : 86);
  const swatchHalf = isCompact ? 19 : 18;
  const margin = swatchHalf + 10;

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

  const startAngleRad = (startDeg * Math.PI) / 180;
  const endAngleRad = (endDeg * Math.PI) / 180;
  const count = colors.length;
  const swatches: QuickColorArcSwatch[] = colors.map((hex, index) => {
    const t = count <= 1 ? 0.5 : index / (count - 1);
    const angleRad = startAngleRad + (endAngleRad - startAngleRad) * t;
    return {
      hex,
      x: cx + Math.cos(angleRad) * radius,
      y: cy + Math.sin(angleRad) * radius,
      angleRad,
      index,
    };
  });

  return { cx, cy, radius, startAngleRad, endAngleRad, swatches };
}

/**
 * Resolves which swatch in the half-circle arc the pointer is aiming at during hold-drag.
 * Returns `null` when inside the center cancel deadzone or pulled far outside the arc.
 */
export function resolveQuickColorArcIndex(
  clientX: number,
  clientY: number,
  layout: QuickColorArcLayout,
  deadzonePx = 28,
): number | null {
  if (layout.swatches.length === 0) return null;
  const dx = clientX - layout.cx;
  const dy = clientY - layout.cy;
  const dist = Math.hypot(dx, dy);
  if (dist < deadzonePx || dist > layout.radius + 78) {
    return null;
  }

  let bestIdx: number | null = null;
  let bestDist = Infinity;
  for (const sw of layout.swatches) {
    const d = Math.hypot(clientX - sw.x, clientY - sw.y);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = sw.index;
    }
  }
  return bestDist <= 56 ? bestIdx : null;
}

interface QuickColorArcProps {
  layout: QuickColorArcLayout;
  activeColor: string;
  hoveredIndex: number | null;
  onHoverIndex: (index: number | null) => void;
  onSelectColor: (hex: string) => void;
  onClose: () => void;
}

export const QuickColorArc: React.FC<QuickColorArcProps> = ({
  layout,
  activeColor,
  hoveredIndex,
  onHoverIndex,
  onSelectColor,
  onClose,
}) => {
  const { t } = useI18n();
  const normActive = normalizeHex(activeColor);

  const arcSvgPath = useMemo(() => {
    const padAngle = 0.16;
    const a0 = layout.startAngleRad - padAngle;
    const a1 = layout.endAngleRad + padAngle;
    const r = layout.radius;
    const x0 = layout.cx + Math.cos(a0) * r;
    const y0 = layout.cy + Math.sin(a0) * r;
    const x1 = layout.cx + Math.cos(a1) * r;
    const y1 = layout.cy + Math.sin(a1) * r;
    const largeArc = Math.abs(a1 - a0) > Math.PI ? 1 : 0;
    return `M ${x0.toFixed(1)} ${y0.toFixed(1)} A ${r} ${r} 0 ${largeArc} 1 ${x1.toFixed(1)} ${y1.toFixed(1)}`;
  }, [layout]);

  const hoveredSwatch = hoveredIndex !== null ? layout.swatches[hoveredIndex] ?? null : null;

  return (
    <div
      className="quick-color-arc-layer"
      role="dialog"
      aria-label={t('colorPicker.quickArcAria')}
      onPointerDown={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      {/* Frosted semicircle rail behind the radial swatches */}
      <svg className="quick-color-arc-svg" aria-hidden="true">
        <path className="quick-color-arc-track-shadow" d={arcSvgPath} />
        <path className="quick-color-arc-track" d={arcSvgPath} />
      </svg>

      {/* Live center preview badge when dragging across colors */}
      {hoveredSwatch && (
        <div
          className="quick-color-arc-preview"
          style={{
            left: layout.cx,
            top: layout.cy,
            backgroundColor: hoveredSwatch.hex,
          }}
          aria-hidden="true"
        />
      )}

      {/* Radial semicircle color swatches */}
      {layout.swatches.map((sw) => {
        const isCurrent = normalizeHex(sw.hex) === normActive;
        const isHovered = hoveredIndex === sw.index;
        return (
          <button
            key={`${sw.hex}-${sw.index}`}
            type="button"
            className={`quick-color-arc-swatch ${isCurrent ? 'is-current' : ''} ${isHovered ? 'is-hovered' : ''}`}
            style={{
              left: sw.x,
              top: sw.y,
              backgroundColor: sw.hex,
              animationDelay: `${sw.index * 14}ms`,
            }}
            aria-label={t('colorPicker.selectColor', { hex: sw.hex })}
            aria-pressed={isCurrent}
            onPointerEnter={() => onHoverIndex(sw.index)}
            onPointerLeave={() => onHoverIndex(null)}
            onClick={(e) => {
              e.stopPropagation();
              onSelectColor(sw.hex);
            }}
          />
        );
      })}
    </div>
  );
};
