import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Check,
  Clock,
  Droplets,
  LayoutGrid,
  Pencil,
  PenTool,
  Sparkles,
  X,
  type LucideIcon,
} from 'lucide-react';
import { StrokeTool } from '../gen/coloring/v1/artwork_pb';
import { renderBrushPreviewToCanvas } from '../lib/brushes/previewRenderer';
import type { ConcreteStrokeTool } from '../lib/brushes/runtimeRegistry';
import { useI18n, type MessageKey } from '../lib/i18n';
import {
  readStoredBrushPickerTab,
  writeStoredBrushPickerTab,
  type BrushPickerTab,
} from '../lib/studioPrefs';
import {
  BrushToolArtwork,
  getPickableBrushMetas,
  type BrushUiMeta,
} from './brushes/uiRegistry';

interface BrushPickerPopoverProps {
  activeBrush: ConcreteStrokeTool;
  recentBrushes: readonly ConcreteStrokeTool[];
  color: string;
  opacity: number;
  style?: React.CSSProperties;
  onSelectBrush: (tool: ConcreteStrokeTool) => void;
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
  { id: 'all', labelKey: 'brushes.categoryAll', Icon: LayoutGrid },
];

const BrushStrokePreview: React.FC<{
  tool: ConcreteStrokeTool;
  color: string;
}> = ({ tool, color }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const isDark =
      typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark';
    renderBrushPreviewToCanvas(el, tool, color, 224, 42, isDark);
  }, [tool, color]);

  return <canvas ref={canvasRef} className="brush-picker-stroke-canvas" aria-hidden="true" />;
};

export const BrushPickerPopover: React.FC<BrushPickerPopoverProps> = ({
  activeBrush,
  recentBrushes,
  color,
  opacity,
  style,
  onSelectBrush,
  onClose,
}) => {
  const { t } = useI18n();
  const [selectedTab, setSelectedTab] = useState<BrushPickerTab>(() => readStoredBrushPickerTab());
  const idPrefix = useId().replace(/:/g, '');

  const handleSelectTab = (tab: BrushPickerTab) => {
    setSelectedTab(tab);
    writeStoredBrushPickerTab(tab);
  };

  const allMetas = useMemo(() => getPickableBrushMetas(), []);

  const visibleMetas = useMemo<BrushUiMeta[]>(() => {
    if (selectedTab === 'all') return allMetas;
    if (selectedTab === 'recent') {
      const metaByTool = new Map(allMetas.map((m) => [m.tool, m]));
      const out: BrushUiMeta[] = [];
      const pushUnique = (tool: ConcreteStrokeTool) => {
        if (tool === StrokeTool.ERASER) return;
        const m = metaByTool.get(tool);
        if (m && !out.includes(m)) out.push(m);
      };
      for (const tool of recentBrushes) pushUnique(tool);
      pushUnique(activeBrush);
      return out.length > 0 ? out : allMetas.slice(0, 6);
    }
    return allMetas.filter((m) => m.category === selectedTab);
  }, [allMetas, selectedTab, recentBrushes, activeBrush]);

  const activeTabMeta = BRUSH_PICKER_TABS.find((tab) => tab.id === selectedTab) ?? BRUSH_PICKER_TABS[0];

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
        {/* Left Vertical Category Rail (matches ColorPickerPopover's vertical mode rail) */}
        <div
          className="brush-picker-rail"
          role="tablist"
          aria-orientation="vertical"
          aria-label={t('brushes.categoryAria')}
        >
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
                <Icon size={17} strokeWidth={2.1} aria-hidden={true} />
                <span className="brush-picker-rail-label">{label}</span>
              </button>
            );
          })}
        </div>

        {/* Scrollable Brush List with Unique Icon + Name/Description + Live Current-Color Example */}
        <div className="brush-picker-list" role="listbox" aria-label={t('brushes.pickerTitle')}>
          {visibleMetas.map((meta) => {
            const isSelected = activeBrush === meta.tool;
            const gradId = `bp-${idPrefix}-${meta.tool}`;
            return (
              <button
                key={meta.tool}
                type="button"
                role="option"
                aria-selected={isSelected}
                className={`brush-picker-card ${isSelected ? 'active' : ''}`}
                onClick={() => onSelectBrush(meta.tool)}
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
