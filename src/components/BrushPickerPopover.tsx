import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Check,
  Clock,
  Droplets,
  Pencil,
  PenTool,
  Sparkles,
  X,
  type LucideIcon,
} from 'lucide-react';
import { StrokeTool } from '../gen/coloring/v1/artwork_pb';
import {
  renderFillPreviewToCanvas,
  scheduleBrushPreviewRender,
} from '../lib/brushes/previewRenderer';
import type { ConcreteStrokeTool } from '../lib/brushes/runtimeRegistry';
import { useI18n, type MessageKey } from '../lib/i18n';
import { instrumentSound } from '../lib/soundEffects';
import {
  readStoredBrushPickerTab,
  writeStoredBrushPickerTab,
  type BrushPickerTab,
} from '../lib/studioPrefs';
import {
  BrushToolArtwork,
  getPickableBrushMetas,
  PaintBucketArtwork,
  type BrushUiMeta,
} from './brushes/uiRegistry';

interface BrushPickerPopoverProps {
  activeBrush: ConcreteStrokeTool;
  activeToolIsFill?: boolean;
  recentBrushes: readonly ConcreteStrokeTool[];
  color: string;
  opacity: number;
  style?: React.CSSProperties;
  onSelectBrush: (tool: ConcreteStrokeTool, origin?: { x: number; y: number }) => void;
  onSelectFill?: (origin?: { x: number; y: number }) => void;
  onClose: () => void;
}

const BRUSH_PICKER_TABS: ReadonlyArray<{
  id: BrushPickerTab;
  labelKey: MessageKey;
  Icon: LucideIcon;
}> = [
  { id: 'recent', labelKey: 'brushes.recent', Icon: Clock },
  { id: 'sketch', labelKey: 'brushes.categorySketch', Icon: Pencil },
  { id: 'ink', labelKey: 'brushes.categoryInk', Icon: PenTool },
  { id: 'paint', labelKey: 'brushes.categoryPaint', Icon: Droplets },
  { id: 'fun', labelKey: 'brushes.categoryFun', Icon: Sparkles },
];

type PickerEntry =
  | { kind: 'fill' }
  | { kind: 'brush'; meta: BrushUiMeta };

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
    return scheduleBrushPreviewRender(el, tool, color, 224, 42, isDark);
  }, [tool, color]);

  return <canvas ref={canvasRef} className="brush-picker-stroke-canvas" aria-hidden="true" />;
});

const FillStrokePreview: React.FC<{ color: string }> = React.memo(({ color }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const isDark =
      typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark';
    renderFillPreviewToCanvas(el, color, 224, 42, isDark);
  }, [color]);

  return <canvas ref={canvasRef} className="brush-picker-stroke-canvas" aria-hidden="true" />;
});

export const BrushPickerPopover: React.FC<BrushPickerPopoverProps> = ({
  activeBrush,
  activeToolIsFill = false,
  recentBrushes,
  color,
  opacity,
  style,
  onSelectBrush,
  onSelectFill,
  onClose,
}) => {
  const { t } = useI18n();
  const [selectedTab, setSelectedTab] = useState<BrushPickerTab>(() => readStoredBrushPickerTab());
  const idPrefix = useId().replace(/:/g, '');

  const handleSelectTab = (tab: BrushPickerTab) => {
    if (tab !== selectedTab) {
      instrumentSound.playMenuClickSound(1.06);
    }
    setSelectedTab(tab);
    writeStoredBrushPickerTab(tab);
  };

  const allMetas = useMemo(() => getPickableBrushMetas(), []);

  const visibleEntries = useMemo<PickerEntry[]>(() => {
    if (selectedTab === 'recent') {
      const metaByTool = new Map(allMetas.map((m) => [m.tool, m]));
      const brushEntries: PickerEntry[] = [];
      const seen = new Set<ConcreteStrokeTool>();
      const pushUnique = (tool: ConcreteStrokeTool) => {
        if (tool === StrokeTool.ERASER || seen.has(tool)) return;
        const m = metaByTool.get(tool);
        if (m) {
          seen.add(tool);
          brushEntries.push({ kind: 'brush', meta: m });
        }
      };
      for (const tool of recentBrushes) pushUnique(tool);
      pushUnique(activeBrush);
      const list = brushEntries.length > 0 ? brushEntries : allMetas.slice(0, 5).map((meta) => ({ kind: 'brush' as const, meta }));
      if (!onSelectFill) return list;
      // Keep Fill Bucket handy right in Recent (at the top when active, or right after the active brush)
      if (activeToolIsFill) {
        return [{ kind: 'fill' }, ...list];
      }
      return [list[0], { kind: 'fill' }, ...list.slice(1)];
    }

    const filtered: PickerEntry[] = allMetas
      .filter((m) => m.category === selectedTab)
      .map((meta) => ({ kind: 'brush', meta }));

    if (selectedTab === 'paint' && onSelectFill) {
      return [{ kind: 'fill' }, ...filtered];
    }
    return filtered;
  }, [allMetas, selectedTab, recentBrushes, activeBrush, activeToolIsFill, onSelectFill]);

  const activeTabMeta = BRUSH_PICKER_TABS.find((tab) => tab.id === selectedTab) ?? BRUSH_PICKER_TABS[0];

  const resolveCardOrigin = (cardEl: HTMLButtonElement): { x: number; y: number } | undefined => {
    const iconEl = cardEl.querySelector<HTMLElement>('.brush-picker-icon-wrap') ?? cardEl;
    const rect = iconEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return undefined;
    return { x: rect.left + rect.width * 0.5, y: rect.top + rect.height * 0.5 };
  };

  return (
    <div
      className="ios-popover brush-picker-popover"
      style={style}
      role="dialog"
      aria-label={t('brushes.pickerTitle')}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="popover-header brush-picker-header">
        <div className="brush-picker-header-title">
          <span>{t('brushes.pickerTitle')}</span>
          <span className="brush-picker-header-sub">{t(activeTabMeta.labelKey)}</span>
        </div>
        <button
          type="button"
          className="ios-close-circle"
          onClick={onClose}
          aria-label={t('common.close')}
        >
          <X size={13} />
        </button>
      </div>

      <div className="brush-picker-body">
        {/* Left Vertical Category Rail (matches ColorPickerPopover's sliding segmented rail) */}
        <div
          className="brush-picker-rail"
          role="tablist"
          aria-orientation="vertical"
          aria-label={t('brushes.categoryAria')}
          style={
            {
              '--active-tab-index': Math.max(
                0,
                BRUSH_PICKER_TABS.findIndex((tab) => tab.id === selectedTab),
              ),
            } as React.CSSProperties
          }
        >
          <span className="brush-picker-rail-indicator" aria-hidden="true" />
          {BRUSH_PICKER_TABS.map(({ id, labelKey, Icon }) => {
            const label = t(labelKey);
            const active = selectedTab === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={active}
                aria-label={label}
                title={label}
                className={`brush-picker-rail-btn ${active ? 'active' : ''}`}
                onClick={() => handleSelectTab(id)}
              >
                <Icon size={20} strokeWidth={2.2} aria-hidden={true} />
                <span className="brush-picker-rail-label">{label}</span>
              </button>
            );
          })}
        </div>

        {/* Scrollable Tool & Brush List with Unique Icon + Name/Description + Live Current-Color Example */}
        <div className="brush-picker-list" role="listbox" aria-label={t('brushes.pickerTitle')}>
          {visibleEntries.map((entry) => {
            if (entry.kind === 'fill') {
              const isSelected = activeToolIsFill;
              const gradId = `bp-${idPrefix}-fill`;
              return (
                <button
                  key="tool-fill"
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  className={`brush-picker-card brush-picker-card-fill ${isSelected ? 'active' : ''}`}
                  onClick={(e) => onSelectFill?.(resolveCardOrigin(e.currentTarget))}
                >
                  <div className="brush-picker-icon-wrap" aria-hidden="true">
                    <svg className="brush-picker-icon-svg" viewBox="0 6 44 58">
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
                  </div>
                  <div className="brush-picker-card-body">
                    <div className="brush-picker-card-head">
                      <div className="brush-picker-card-title-row">
                        <span className="brush-picker-card-name">{t('brushes.fill.name')}</span>
                        {isSelected && (
                          <span className="brush-picker-card-check" aria-hidden="true">
                            <Check size={12} strokeWidth={3} />
                          </span>
                        )}
                      </div>
                      <span className="brush-picker-card-desc">{t('brushes.fill.desc')}</span>
                    </div>
                    <div className="brush-picker-stroke-wrap">
                      <FillStrokePreview color={color} />
                    </div>
                  </div>
                </button>
              );
            }

            const { meta } = entry;
            const isSelected = !activeToolIsFill && activeBrush === meta.tool;
            const gradId = `bp-${idPrefix}-${meta.tool}`;
            return (
              <button
                key={meta.tool}
                type="button"
                role="option"
                aria-selected={isSelected}
                className={`brush-picker-card ${isSelected ? 'active' : ''}`}
                onClick={(e) => onSelectBrush(meta.tool, resolveCardOrigin(e.currentTarget))}
              >
                <div className="brush-picker-icon-wrap" aria-hidden="true">
                  <svg className="brush-picker-icon-svg" viewBox="0 0 44 68">
                    <defs>
                      <linearGradient id={gradId} x1="0" y1="0" x2="1" y2="0">
                        <stop offset="0%" stopColor="var(--pk-tool-barrel-lo)" />
                        <stop offset="32%" stopColor="var(--pk-tool-barrel-hi)" />
                        <stop offset="68%" stopColor="var(--pk-tool-barrel-mid)" />
                        <stop offset="100%" stopColor="var(--pk-tool-barrel-lo)" />
                      </linearGradient>
                    </defs>
                    <BrushToolArtwork
                      tool={meta.tool}
                      color={color}
                      opacity={opacity}
                      gradId={gradId}
                    />
                  </svg>
                </div>
                <div className="brush-picker-card-body">
                  <div className="brush-picker-card-head">
                    <div className="brush-picker-card-title-row">
                      <span className="brush-picker-card-name">{t(meta.nameKey)}</span>
                      {isSelected && (
                        <span className="brush-picker-card-check" aria-hidden="true">
                          <Check size={12} strokeWidth={3} />
                        </span>
                      )}
                    </div>
                    <span className="brush-picker-card-desc">{t(meta.descriptionKey)}</span>
                  </div>
                  <div className="brush-picker-stroke-wrap">
                    <BrushStrokePreview tool={meta.tool} color={color} />
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
