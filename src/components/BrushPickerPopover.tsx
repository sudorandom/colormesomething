import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, Copy, Plus, Trash2, X } from 'lucide-react';
import {
  renderFillPreviewToCanvas,
  scheduleBrushPreviewRender,
} from '../lib/brushes/previewRenderer';
import type { ConcreteStrokeTool } from '../lib/brushes/runtimeRegistry';
import { useI18n } from '../lib/i18n';
import { instrumentSound } from '../lib/soundEffects';
import {
  BrushToolArtwork,
  getPickableBrushMetas,
  PaintBucketArtwork,
  type BrushUiMeta,
} from './brushes/uiRegistry';

interface BrushPickerPopoverProps {
  activeBrush: ConcreteStrokeTool;
  activeToolIsFill?: boolean;
  mode?: 'switch' | 'add' | 'swap';
  recentBrushes: readonly ConcreteStrokeTool[];
  color: string;
  opacity: number;
  canDuplicateTool?: boolean;
  canRemoveTool?: boolean;
  onDuplicateTool?: () => void;
  onRemoveTool?: () => void;
  style?: React.CSSProperties;
  onSelectBrush: (tool: ConcreteStrokeTool, origin?: { x: number; y: number }) => void;
  onSelectFill?: (origin?: { x: number; y: number }) => void;
  onClose: () => void;
}

type ShelfEntry =
  | { key: 'fill'; kind: 'fill' }
  | { key: string; kind: 'brush'; meta: BrushUiMeta };

const BrushStrokePreview: React.FC<{
  tool: ConcreteStrokeTool;
  color: string;
}> = React.memo(({ tool, color }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const isDark =
      typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark';
    return scheduleBrushPreviewRender(el, tool, color, 340, 60, isDark);
  }, [tool, color]);

  return <canvas ref={canvasRef} className="brush-picker-stage-canvas" aria-hidden="true" />;
});

const FillStrokePreview: React.FC<{ color: string }> = React.memo(({ color }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const isDark =
      typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark';
    renderFillPreviewToCanvas(el, color, 340, 60, isDark);
  }, [color]);

  return <canvas ref={canvasRef} className="brush-picker-stage-canvas" aria-hidden="true" />;
});

export const BrushPickerPopover: React.FC<BrushPickerPopoverProps> = ({
  activeBrush,
  activeToolIsFill = false,
  mode = 'switch',
  color,
  opacity,
  canDuplicateTool = false,
  canRemoveTool = false,
  onDuplicateTool,
  onRemoveTool,
  style,
  onSelectBrush,
  onSelectFill,
  onClose,
}) => {
  const { t } = useI18n();
  const idPrefix = useId().replace(/:/g, '');

  const entries = useMemo<ShelfEntry[]>(() => {
    const brushItems: ShelfEntry[] = getPickableBrushMetas().map((meta) => ({
      key: `brush-${meta.tool}`,
      kind: 'brush',
      meta,
    }));
    if (onSelectFill) {
      return [{ key: 'fill', kind: 'fill' }, ...brushItems];
    }
    return brushItems;
  }, [onSelectFill]);

  const initialKey = activeToolIsFill && onSelectFill ? 'fill' : `brush-${activeBrush}`;
  const [previewKey, setPreviewKey] = useState<string>(initialKey);
  const shelfRef = useRef<HTMLDivElement>(null);

  const previewEntry = entries.find((e) => e.key === previewKey) ?? entries[0];

  const resolveSlotOrigin = (slotKey: string): { x: number; y: number } | undefined => {
    const btn = shelfRef.current?.querySelector<HTMLElement>(`[data-shelf-key="${slotKey}"]`);
    if (!btn) return undefined;
    const rect = btn.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return undefined;
    return { x: rect.left + rect.width * 0.5, y: rect.top + rect.height * 0.5 };
  };

  const commitEntry = (entry: ShelfEntry) => {
    const origin = resolveSlotOrigin(entry.key);
    if (entry.kind === 'fill') {
      onSelectFill?.(origin);
    } else {
      onSelectBrush(entry.meta.tool, origin);
    }
  };

  const previewName =
    previewEntry.kind === 'fill' ? t('brushes.fill.name') : t(previewEntry.meta.nameKey);
  const previewDesc =
    previewEntry.kind === 'fill' ? t('brushes.fill.desc') : t(previewEntry.meta.descriptionKey);

  return (
    <div
      className="ios-popover brush-picker-popover brush-picker-shelf-popover"
      style={style}
      role="dialog"
      aria-label={t('brushes.pickerTitle')}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="popover-header brush-picker-header">
        <div className="brush-picker-header-title">
          <span>
            {mode === 'add'
              ? t('brushes.addToolTitle')
              : mode === 'swap'
                ? t('brushes.swapToolTitle')
                : t('brushes.pickerTitle')}
          </span>
        </div>
        <button
          type="button"
          className="ios-close-circle"
          onClick={onClose}
          aria-label={t('common.close')}
        >
          <X size={14} />
        </button>
      </div>

      {/* Top Live Preview Stage for the currently focused tool */}
      <div className="brush-picker-stage">
        <div className="brush-picker-stage-head">
          <div className="brush-picker-stage-meta">
            <span className="brush-picker-stage-name">{previewName}</span>
            <span className="brush-picker-stage-desc">{previewDesc}</span>
          </div>
          <button
            type="button"
            className="brush-picker-confirm-btn"
            onClick={() => commitEntry(previewEntry)}
          >
            {mode === 'add' ? (
              <Plus size={15} strokeWidth={2.5} aria-hidden="true" />
            ) : (
              <Check size={15} strokeWidth={2.6} aria-hidden="true" />
            )}
            <span>{mode === 'add' ? t('tools.addTool') : t('common.done')}</span>
          </button>
        </div>

        <div className="brush-picker-stage-sample">
          {previewEntry.kind === 'fill' ? (
            <FillStrokePreview color={color} />
          ) : (
            <BrushStrokePreview tool={previewEntry.meta.tool} color={color} />
          )}
        </div>
      </div>

      {/* Bottom Physical Tool Shelf: all tools visible at once with zero pages */}
      <div
        ref={shelfRef}
        className="brush-picker-shelf"
        role="listbox"
        aria-label={t('brushes.pickerTitle')}
      >
        {entries.map((entry) => {
          const isPreviewed = entry.key === previewEntry.key;
          const isCurrent =
            entry.kind === 'fill'
              ? activeToolIsFill
              : !activeToolIsFill && activeBrush === entry.meta.tool;
          const label =
            entry.kind === 'fill' ? t('brushes.fill.name') : t(entry.meta.nameKey);
          const gradId = `bps-${idPrefix}-${entry.key}`;

          return (
            <button
              key={entry.key}
              type="button"
              role="option"
              data-shelf-key={entry.key}
              aria-selected={isPreviewed}
              aria-label={label}
              title={label}
              className={`brush-picker-shelf-slot ${isPreviewed ? 'is-focused' : ''} ${isCurrent ? 'is-current' : ''}`}
              onPointerEnter={(e) => {
                if (e.pointerType === 'mouse' && previewKey !== entry.key) {
                  setPreviewKey(entry.key);
                }
              }}
              onFocus={() => {
                if (previewKey !== entry.key) {
                  setPreviewKey(entry.key);
                }
              }}
              onClick={() => {
                if (previewKey !== entry.key) {
                  instrumentSound.playMenuClickSound(1.06);
                  setPreviewKey(entry.key);
                  return;
                }
                commitEntry(entry);
              }}
            >
              <span className="brush-picker-shelf-visual" aria-hidden="true">
                {entry.kind === 'fill' ? (
                  <svg className="brush-picker-shelf-svg is-fill" viewBox="0 6 44 58">
                    <defs>
                      <linearGradient id={gradId} x1="0" y1="0" x2="1" y2="0">
                        <stop offset="0%" stopColor="var(--pk-tool-barrel-lo)" />
                        <stop offset="32%" stopColor="var(--pk-tool-barrel-hi)" />
                        <stop offset="68%" stopColor="var(--pk-tool-barrel-mid)" />
                        <stop offset="100%" stopColor="var(--pk-tool-barrel-lo)" />
                      </linearGradient>
                    </defs>
                    <g transform="translate(1, 2) rotate(-14 22 36)">
                      <PaintBucketArtwork color={color} opacity={opacity} gradId={gradId} />
                    </g>
                  </svg>
                ) : (
                  <svg className="brush-picker-shelf-svg" viewBox="0 0 44 80">
                    <defs>
                      <linearGradient id={gradId} x1="0" y1="0" x2="1" y2="0">
                        <stop offset="0%" stopColor="var(--pk-tool-barrel-lo)" />
                        <stop offset="32%" stopColor="var(--pk-tool-barrel-hi)" />
                        <stop offset="68%" stopColor="var(--pk-tool-barrel-mid)" />
                        <stop offset="100%" stopColor="var(--pk-tool-barrel-lo)" />
                      </linearGradient>
                    </defs>
                    <BrushToolArtwork
                      tool={entry.meta.tool}
                      color={color}
                      opacity={opacity}
                      gradId={gradId}
                    />
                  </svg>
                )}
              </span>
            </button>
          );
        })}
      </div>

      {mode === 'swap' && ((canDuplicateTool && onDuplicateTool) || (canRemoveTool && onRemoveTool)) && (
        <div className="color-tool-footer brush-picker-footer">
          <div className="color-tool-footer-actions">
            {canDuplicateTool && onDuplicateTool && (
              <button
                type="button"
                className="color-tool-duplicate-btn"
                onClick={onDuplicateTool}
                aria-label={t('tools.duplicateTool')}
                title={t('tools.duplicateTool')}
              >
                <Copy size={14} strokeWidth={2.1} aria-hidden="true" />
                <span>{t('tools.duplicateShort')}</span>
              </button>
            )}

            {canRemoveTool && onRemoveTool && (
              <button
                type="button"
                className="color-tool-remove-btn"
                onClick={onRemoveTool}
                aria-label={t('tools.removeTool')}
                title={t('tools.removeTool')}
              >
                <Trash2 size={14} strokeWidth={2.1} aria-hidden="true" />
                <span>{t('tools.removeShort')}</span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
