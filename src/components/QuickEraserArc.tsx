import React, { useMemo, useRef } from 'react';
import { Trash2 } from 'lucide-react';
import { StrokeTool } from '../gen/coloring/v1/artwork_pb';
import { getBrushRuntimeSpec } from '../lib/brushes/runtimeRegistry';
import { useI18n } from '../lib/i18n';
import {
  resolveQuickToolArcIndex,
  type QuickToolArcLayout,
} from './QuickToolArc';
import { mapArcTToSize, QUICK_SIZE_STEP } from './QuickValueArc';

export type QuickEraserAction =
  | { kind: 'size'; preset: 'fine' | 'medium' | 'wide'; size: number; dotPx: number }
  | { kind: 'clear' };

export function buildQuickEraserActions(): QuickEraserAction[] {
  const spec = getBrushRuntimeSpec(StrokeTool.ERASER);
  return [
    {
      kind: 'size',
      preset: 'fine',
      size: mapArcTToSize(0.15, spec.minSize, spec.maxSize, QUICK_SIZE_STEP),
      dotPx: 7,
    },
    {
      kind: 'size',
      preset: 'medium',
      size: mapArcTToSize(0.46, spec.minSize, spec.maxSize, QUICK_SIZE_STEP),
      dotPx: 14,
    },
    {
      kind: 'size',
      preset: 'wide',
      size: mapArcTToSize(0.84, spec.minSize, spec.maxSize, QUICK_SIZE_STEP),
      dotPx: 22,
    },
    { kind: 'clear' },
  ];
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

export interface QuickEraserArcProps {
  layout: QuickToolArcLayout;
  actions: readonly QuickEraserAction[];
  activeIndex: number | null;
  canClearPage: boolean;
  onChangeIndex: (index: number | null) => void;
  onSelectAction: (action: QuickEraserAction) => void;
  onClose: () => void;
}

export const QuickEraserArc: React.FC<QuickEraserArcProps> = ({
  layout,
  actions,
  activeIndex,
  canClearPage,
  onChangeIndex,
  onSelectAction,
  onClose,
}) => {
  const { t } = useI18n();
  const dragPointerIdRef = useRef<number | null>(null);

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
      actions.map((action, idx) => {
        const pos = slotPositionOnArc(layout, idx, actions.length);
        const label =
          action.kind === 'clear'
            ? t('menu.clearPage')
            : action.preset === 'fine'
              ? t('tools.eraserFine')
              : action.preset === 'medium'
                ? t('tools.eraserMedium')
                : t('tools.eraserWide');
        const disabled = action.kind === 'clear' && !canClearPage;
        return { action, idx, pos, label, disabled };
      }),
    [actions, layout, canClearPage, t],
  );

  const hoveredEntry =
    activeIndex !== null && activeIndex >= 0 && activeIndex < positionedItems.length
      ? positionedItems[activeIndex]
      : null;

  const handleLayerPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    const resolved = resolveQuickToolArcIndex(e.clientX, e.clientY, layout, actions.length, 22);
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
    const resolved = resolveQuickToolArcIndex(e.clientX, e.clientY, layout, actions.length, 22);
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
      resolveQuickToolArcIndex(e.clientX, e.clientY, layout, actions.length, 22) ?? activeIndex;
    if (resolved !== null && positionedItems[resolved] && !positionedItems[resolved].disabled) {
      onSelectAction(positionedItems[resolved].action);
    } else {
      onClose();
    }
  };

  return (
    <div
      className="quick-color-arc-layer quick-tool-arc-layer quick-eraser-arc-layer"
      role="dialog"
      aria-label={t('tools.quickEraserAria')}
      onPointerDown={handleLayerPointerDown}
      onPointerMove={handleLayerPointerMove}
      onPointerUp={(e) => handleLayerPointerUp(e, false)}
      onPointerCancel={(e) => handleLayerPointerUp(e, true)}
    >
      <div
        className="quick-color-arc-origin-ripple"
        style={{
          left: layout.originX,
          top: layout.originY,
          borderColor: '#E87996',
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
          <path className="quick-tool-arc-track-shadow" d={outerTrackPath} />
          <path className="quick-tool-arc-track" d={outerTrackPath} />
        </svg>

        {positionedItems.map(({ action, idx, pos, label, disabled }) => {
          const isHovered = activeIndex === idx && !disabled;
          return (
            <button
              key={action.kind === 'clear' ? 'clear' : action.preset}
              type="button"
              disabled={disabled}
              className={`quick-tool-arc-item quick-eraser-arc-item ${
                action.kind === 'clear' ? 'is-clear' : 'is-preset'
              } ${isHovered ? 'is-active' : ''} ${disabled ? 'is-disabled' : ''}`}
              style={{
                left: pos.x,
                top: pos.y,
              }}
              aria-label={label}
              title={label}
              onClick={(e) => {
                e.stopPropagation();
                if (!disabled) {
                  onSelectAction(action);
                }
              }}
            >
              {action.kind === 'clear' ? (
                <Trash2 size={18} strokeWidth={2.1} aria-hidden="true" />
              ) : (
                <span
                  className="quick-eraser-preset-dot"
                  style={{
                    width: action.dotPx,
                    height: action.dotPx,
                  }}
                  aria-hidden="true"
                />
              )}
            </button>
          );
        })}
      </div>

      {hoveredEntry && (
        <div
          className={`quick-tool-arc-label ${hoveredEntry.disabled ? 'is-disabled' : ''}`}
          style={{
            left: layout.cx,
            top: layout.cy,
          }}
          aria-hidden="true"
        >
          {hoveredEntry.label}
        </div>
      )}
    </div>
  );
};
