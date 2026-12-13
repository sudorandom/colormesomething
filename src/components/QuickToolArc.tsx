import React, { useMemo, useRef } from 'react';
import { StrokeTool } from '../gen/coloring/v1/artwork_pb';
import type { ConcreteStrokeTool } from '../lib/brushes/runtimeRegistry';
import { clamp, normalizeHex } from '../lib/color';
import type { DockEdge } from '../lib/dockLayout';
import { useI18n } from '../lib/i18n';
import { BrushToolArtwork, getBrushUiMeta, PaintBucketArtwork } from './brushes/uiRegistry';

export type QuickToolItem =
  | { kind: 'fill' }
  | { kind: 'brush'; tool: ConcreteStrokeTool };

export interface QuickToolArcLayout {
  cx: number;
  cy: number;
  originX: number;
  originY: number;
  radius: number;
  startAngleRad: number;
  endAngleRad: number;
}

const DEFAULT_FALLBACK_TOOLS: readonly QuickToolItem[] = [
  { kind: 'fill' },
  { kind: 'brush', tool: StrokeTool.MARKER },
  { kind: 'brush', tool: StrokeTool.PENCIL },
  { kind: 'brush', tool: StrokeTool.PEN },
  { kind: 'brush', tool: StrokeTool.CRAYON },
];

export function quickToolItemKey(item: QuickToolItem): string {
  return item.kind === 'fill' ? 'fill' : `brush:${item.tool}`;
}

export function quickToolItemsEqual(a: QuickToolItem, b: QuickToolItem): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'fill') return true;
  return a.tool === (b as { kind: 'brush'; tool: ConcreteStrokeTool }).tool;
}

/**
 * Builds `count` (default 4) unique recently used tools for the radial quick-switch wheel.
 * Excludes the currently active primary tool so every slot is an immediate swap; when Eraser
 * is active, includes the top `count` recent tools (including the previous primary tool).
 */
export function buildQuickRecentToolSlots(
  recentTools: readonly QuickToolItem[],
  active: QuickToolItem | { kind: 'eraser' },
  count = 4,
): QuickToolItem[] {
  const out: QuickToolItem[] = [];
  const pushUnique = (item: QuickToolItem) => {
    if (out.length >= count) return;
    if (item.kind === 'brush' && item.tool === StrokeTool.ERASER) return;
    if (active.kind !== 'eraser' && quickToolItemsEqual(item, active)) return;
    if (out.some((existing) => quickToolItemsEqual(existing, item))) return;
    out.push(item);
  };

  for (const item of recentTools) {
    pushUnique(item);
  }
  for (const fallback of DEFAULT_FALLBACK_TOOLS) {
    pushUnique(fallback);
  }
  return out.slice(0, count);
}

/**
 * Computes an edge-aware 148-degree semicircular layout centered on the trigger button
 * and clamped safely inside viewport bounds, while preserving raw button `originX`/`originY`
 * for the button-anchored bloom animation.
 */
export function computeQuickToolArcLayout(params: {
  anchorX: number;
  anchorY: number;
  edge: DockEdge;
  viewportWidth: number;
  viewportHeight: number;
  radius?: number;
}): QuickToolArcLayout {
  const { anchorX, anchorY, edge, viewportWidth, viewportHeight } = params;
  const isCompact = viewportWidth <= 680;
  const radius = params.radius ?? (isCompact ? 88 : 98);
  const margin = isCompact ? 38 : 42;

  let startDeg = -164;
  let endDeg = -16;
  if (edge === 'top') {
    startDeg = 16;
    endDeg = 164;
  } else if (edge === 'left') {
    startDeg = -74;
    endDeg = 74;
  } else if (edge === 'right') {
    startDeg = 106;
    endDeg = 254;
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
 * Resolves which discrete tool slot `[0..count-1]` the pointer is hovering along the
 * semicircular wheel, or `null` inside the center cancel deadzone or far outside.
 */
export function resolveQuickToolArcIndex(
  clientX: number,
  clientY: number,
  layout: QuickToolArcLayout,
  count: number,
  deadzonePx = 22,
): number | null {
  if (count <= 0) return null;
  const dx = clientX - layout.cx;
  const dy = clientY - layout.cy;
  const dist = Math.hypot(dx, dy);
  if (dist < deadzonePx || dist > layout.radius + 96) {
    return null;
  }

  const midAngle = (layout.startAngleRad + layout.endAngleRad) * 0.5;
  const halfSpan = Math.abs(layout.endAngleRad - layout.startAngleRad) * 0.5;
  if (halfSpan < 1e-4) return 0;

  let delta = Math.atan2(dy, dx) - midAngle;
  while (delta > Math.PI) delta -= Math.PI * 2;
  while (delta < -Math.PI) delta += Math.PI * 2;

  if (Math.abs(delta) > halfSpan + 0.45) {
    return null;
  }

  const dir = layout.endAngleRad >= layout.startAngleRad ? 1 : -1;
  const normT = clamp((delta * dir + halfSpan) / (2 * halfSpan), 0, 0.999999);
  return Math.min(count - 1, Math.max(0, Math.floor(normT * count)));
}

function slotPositionOnArc(
  layout: QuickToolArcLayout,
  index: number,
  count: number,
): { x: number; y: number } {
  const t = count <= 1 ? 0.5 : index / (count - 1);
  const angle = layout.startAngleRad + (layout.endAngleRad - layout.startAngleRad) * t;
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

interface QuickToolArcProps {
  layout: QuickToolArcLayout;
  items: readonly QuickToolItem[];
  activeIndex: number | null;
  color: string;
  opacity: number;
  onChangeIndex: (index: number | null) => void;
  onSelectItem: (item: QuickToolItem) => void;
  onClose: () => void;
}

export const QuickToolArc: React.FC<QuickToolArcProps> = ({
  layout,
  items,
  activeIndex,
  color,
  opacity,
  onChangeIndex,
  onSelectItem,
  onClose,
}) => {
  const { t } = useI18n();
  const dragPointerIdRef = useRef<number | null>(null);
  const normColor = normalizeHex(color);

  const outerTrackPath = useMemo(() => {
    const pad = 0.08;
    return buildArcPath(
      layout.cx,
      layout.cy,
      layout.radius,
      layout.startAngleRad - pad,
      layout.endAngleRad + pad,
    );
  }, [layout]);

  const positionedItems = useMemo(
    () =>
      items.map((item, idx) => {
        const pos = slotPositionOnArc(layout, idx, items.length);
        const label =
          item.kind === 'fill'
            ? t('brushes.fill.name')
            : t(getBrushUiMeta(item.tool).nameKey);
        return { item, idx, pos, label };
      }),
    [items, layout, t],
  );

  const hoveredEntry =
    activeIndex !== null && activeIndex >= 0 && activeIndex < positionedItems.length
      ? positionedItems[activeIndex]
      : null;

  const handleLayerPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    const resolved = resolveQuickToolArcIndex(e.clientX, e.clientY, layout, items.length, 22);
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
    onChangeIndex(resolved);
  };

  const handleLayerPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragPointerIdRef.current !== e.pointerId) return;
    const resolved = resolveQuickToolArcIndex(e.clientX, e.clientY, layout, items.length, 22);
    onChangeIndex(resolved);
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
    const resolved =
      resolveQuickToolArcIndex(e.clientX, e.clientY, layout, items.length, 22) ?? activeIndex;
    if (resolved !== null && items[resolved]) {
      onSelectItem(items[resolved]);
    } else {
      onClose();
    }
  };

  return (
    <div
      className="quick-color-arc-layer quick-tool-arc-layer"
      role="dialog"
      aria-label={t('brushes.quickToolsAria')}
      onPointerDown={handleLayerPointerDown}
      onPointerMove={handleLayerPointerMove}
      onPointerUp={(e) => handleLayerPointerUp(e, false)}
      onPointerCancel={(e) => handleLayerPointerUp(e, true)}
    >
      {/* Expanding ripple anchored directly on the trigger button */}
      <div
        className="quick-color-arc-origin-ripple"
        style={{
          left: layout.originX,
          top: layout.originY,
          borderColor: normColor,
        }}
        aria-hidden="true"
      />

      {/* Bloom container anchored at the exact button center so the wheel unfolds out of the button */}
      <div
        className="quick-color-arc-bloom"
        style={{
          transformOrigin: `${layout.originX.toFixed(1)}px ${layout.originY.toFixed(1)}px`,
        }}
      >
        <svg className="quick-color-arc-svg" aria-hidden="true">
          <path className="quick-tool-arc-track-shadow" d={outerTrackPath} />
          <path className="quick-tool-arc-track" d={outerTrackPath} />
        </svg>

        {positionedItems.map(({ item, idx, pos, label }) => {
          const isHovered = activeIndex === idx;
          const gradId = `qta-barrel-${idx}`;
          return (
            <div
              key={quickToolItemKey(item)}
              className={`quick-tool-arc-item ${isHovered ? 'is-active' : ''}`}
              style={{
                left: pos.x,
                top: pos.y,
              }}
              aria-label={label}
            >
              {item.kind === 'fill' ? (
                <svg className="quick-tool-arc-svg-icon is-fill" viewBox="2 14 40 44" aria-hidden="true">
                  <defs>
                    <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="0%">
                      <stop offset="0%" stopColor="var(--pk-tool-barrel-lo)" />
                      <stop offset="35%" stopColor="var(--pk-tool-barrel-hi)" />
                      <stop offset="72%" stopColor="var(--pk-tool-barrel-mid)" />
                      <stop offset="100%" stopColor="var(--pk-tool-barrel-lo)" />
                    </linearGradient>
                  </defs>
                  <g transform="translate(2, 1) rotate(-14 22 38)">
                    <PaintBucketArtwork color={normColor} opacity={opacity} gradId={gradId} />
                  </g>
                </svg>
              ) : (
                <svg className="quick-tool-arc-svg-icon" viewBox="4 4 36 46" aria-hidden="true">
                  <defs>
                    <linearGradient id={gradId} x1="0" y1="0" x2="1" y2="0">
                      <stop offset="0%" stopColor="var(--pk-tool-barrel-lo)" />
                      <stop offset="32%" stopColor="var(--pk-tool-barrel-hi)" />
                      <stop offset="68%" stopColor="var(--pk-tool-barrel-mid)" />
                      <stop offset="100%" stopColor="var(--pk-tool-barrel-lo)" />
                    </linearGradient>
                  </defs>
                  <BrushToolArtwork
                    tool={item.tool}
                    color={normColor}
                    opacity={opacity}
                    gradId={gradId}
                  />
                </svg>
              )}
            </div>
          );
        })}
      </div>

      {/* Live tool-name pill near the hub while actively hovering a slot */}
      {hoveredEntry && (
        <div
          className="quick-tool-arc-label"
          style={{
            left: layout.cx,
            top: layout.cy,
          }}
          aria-live="polite"
        >
          {hoveredEntry.label}
        </div>
      )}
    </div>
  );
};
