import React, { useEffect, useMemo, useRef } from 'react';
import { X } from 'lucide-react';
import { StrokeTool } from '../gen/coloring/v1/artwork_pb';
import { hexToRgb } from '../lib/color';
import { useI18n, type MessageKey } from '../lib/i18n';
import {
  getStrokePreviewDiameterPx,
  INK_NIB_ANGLE,
  INK_NIB_ASPECT,
  renderToolDabPreview,
} from '../lib/strokeRenderer';
import type { DockToolId } from './PencilKitDock';
import { PointerRangeSlider, type SliderMark } from './PointerRangeSlider';

interface ToolOptionsPopoverProps {
  tool: DockToolId;
  color: string;
  brushSize: number;
  opacity: number;
  canvasWidth?: number;
  canvasScale?: number;
  pencilOnly?: boolean;
  style?: React.CSSProperties;
  onChangeSize: (size: number) => void;
  onChangeOpacity: (opacity: number) => void;
  onClose: () => void;
}

// Cap mark diameter only when zoomed way in so presets never collide inside the popover
const MAX_MARK_DIAMETER_PX = 54;
const INK_COS = Math.abs(Math.cos(INK_NIB_ANGLE));
const INK_SIN = Math.abs(Math.sin(INK_NIB_ANGLE));

const SIZE_MARKS: { labelKey: MessageKey; value: number }[] = [
  { labelKey: 'tools.presetExtraFine', value: 0.01 },
  { labelKey: 'tools.presetFine', value: 0.022 },
  { labelKey: 'tools.presetMedium', value: 0.038 },
  { labelKey: 'tools.presetBold', value: 0.058 },
  { labelKey: 'tools.presetJumbo', value: 0.082 },
];

const DOCK_TO_STROKE_TOOL: Record<Exclude<DockToolId, 'fill'>, StrokeTool> = {
  pencil: StrokeTool.PENCIL,
  pen: StrokeTool.PEN,
  marker: StrokeTool.MARKER,
  crayon: StrokeTool.CRAYON,
  eraser: StrokeTool.ERASER,
};

const OPACITY_MARKS: readonly SliderMark[] = [
  { value: 0.25, label: '25%', tolerance: 0.03 },
  { value: 0.5, label: '50%', tolerance: 0.03 },
  { value: 0.75, label: '75%', tolerance: 0.03 },
  { value: 1, label: '100%', tolerance: 0.03 },
];

function parseCssColorToRgb(
  color: string,
  el: HTMLElement | null,
): { r: number; g: number; b: number } {
  if (color.startsWith('#')) {
    return hexToRgb(color);
  }
  if (el && typeof window !== 'undefined') {
    const computed = window.getComputedStyle(el).color;
    const m = computed.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
    if (m) {
      return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]) };
    }
  }
  return { r: 120, g: 120, b: 128 };
}

const ToolDabCanvas: React.FC<{
  tool: StrokeTool.CRAYON | StrokeTool.PENCIL;
  diameterPx: number;
  fillColor: string;
  seed: number;
}> = ({ tool, diameterPx, fillColor, seed }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const box = Math.max(12, Math.ceil(diameterPx + 4));

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = typeof window !== 'undefined' ? Math.max(1, window.devicePixelRatio || 1) : 1;
    const px = Math.max(1, Math.round(box * dpr));
    if (canvas.width !== px || canvas.height !== px) {
      canvas.width = px;
      canvas.height = px;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, box, box);

    const rgb = parseCssColorToRgb(fillColor, canvas);
    const c = box / 2;
    const r = diameterPx / 2;

    // Subtle backing ring if a very dark brush color is previewed on a dark popover
    const luma = (0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b) / 255;
    const isDarkTheme =
      typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark';
    if (isDarkTheme && luma < 0.24) {
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.32)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(c, c, Math.max(1, r), 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    renderToolDabPreview(ctx, tool, c, c, r, rgb, seed);
  }, [tool, diameterPx, fillColor, seed, box]);

  return (
    <canvas
      ref={canvasRef}
      width={box}
      height={box}
      aria-hidden="true"
      style={{
        width: box,
        height: box,
        color: fillColor,
        display: 'block',
        pointerEvents: 'none',
      }}
    />
  );
};

function computeMarkMetrics(
  tool: Exclude<DockToolId, 'fill'>,
  sizeValue: number,
  canvasWidth: number,
  canvasScale: number,
  fitScale: number,
): { diameterPx: number; rx: number; ry: number; bboxW: number; bboxH: number } {
  const strokeTool = DOCK_TO_STROKE_TOOL[tool];
  const canvasDiam = getStrokePreviewDiameterPx(sizeValue, canvasWidth, strokeTool);
  if (tool === 'pen') {
    const canvasRx = Math.max(0.9, canvasDiam / 2);
    const canvasRy = Math.max(0.55, canvasRx * INK_NIB_ASPECT);
    const rx = Math.max(1.2, canvasRx * canvasScale * fitScale);
    const ry = Math.max(0.7, canvasRy * canvasScale * fitScale);
    const bboxW = 2 * Math.hypot(rx * INK_COS, ry * INK_SIN);
    const bboxH = 2 * Math.hypot(rx * INK_SIN, ry * INK_COS);
    return { diameterPx: rx * 2, rx, ry, bboxW, bboxH };
  }
  const diameterPx = Math.max(2, canvasDiam * canvasScale * fitScale);
  return {
    diameterPx,
    rx: diameterPx / 2,
    ry: diameterPx / 2,
    bboxW: diameterPx,
    bboxH: diameterPx,
  };
}

const ToolSizePreview: React.FC<{
  tool: Exclude<DockToolId, 'fill'>;
  sizeValue: number;
  canvasWidth: number;
  canvasScale: number;
  fitScale: number;
  fillColor: string;
  active: boolean;
}> = ({ tool, sizeValue, canvasWidth, canvasScale, fitScale, fillColor, active }) => {
  const metrics = computeMarkMetrics(tool, sizeValue, canvasWidth, canvasScale, fitScale);

  if (tool === 'pen') {
    const { rx, ry, bboxW, bboxH } = metrics;
    const svgW = Math.max(10, Math.ceil(bboxW + 4));
    const svgH = Math.max(10, Math.ceil(bboxH + 4));
    const cx = svgW / 2;
    const cy = svgH / 2;
    const deg = (INK_NIB_ANGLE * 180) / Math.PI;
    return (
      <svg
        width={svgW}
        height={svgH}
        viewBox={`0 0 ${svgW} ${svgH}`}
        aria-hidden="true"
        style={{ display: 'block', overflow: 'visible' }}
      >
        <ellipse
          cx={cx}
          cy={cy}
          rx={rx}
          ry={ry}
          fill={fillColor}
          stroke="var(--preview-head-stroke)"
          strokeWidth={1}
          transform={`rotate(${deg.toFixed(1)} ${cx} ${cy})`}
        />
      </svg>
    );
  }

  if (tool === 'crayon') {
    const dotPx = Math.max(3, metrics.diameterPx);
    return (
      <ToolDabCanvas
        tool={StrokeTool.CRAYON}
        diameterPx={dotPx}
        fillColor={fillColor}
        seed={Math.round(sizeValue * 10000) + 1337}
      />
    );
  }

  if (tool === 'eraser') {
    const dotPx = Math.max(3.5, metrics.diameterPx);
    return (
      <span
        className="thickness-dot"
        style={{
          width: dotPx,
          height: dotPx,
          backgroundColor: active ? 'rgba(247, 166, 184, 0.35)' : 'var(--surface)',
          border: `1.5px dashed ${active ? '#e2748f' : 'var(--ink-muted)'}`,
        }}
      />
    );
  }

  if (tool === 'pencil') {
    const dotPx = Math.max(2.5, metrics.diameterPx);
    return (
      <ToolDabCanvas
        tool={StrokeTool.PENCIL}
        diameterPx={dotPx}
        fillColor={fillColor}
        seed={Math.round(sizeValue * 10000) + 2719}
      />
    );
  }

  // Round felt-tip Marker
  const dotPx = Math.max(3, metrics.diameterPx);
  return (
    <span
      className="thickness-dot"
      style={{
        width: dotPx,
        height: dotPx,
        backgroundColor: fillColor,
      }}
    />
  );
};

export const ToolOptionsPopover: React.FC<ToolOptionsPopoverProps> = ({
  tool,
  color,
  brushSize,
  opacity,
  canvasWidth = 1200,
  canvasScale = 0.6,
  pencilOnly = false,
  style,
  onChangeSize,
  onChangeOpacity,
  onClose,
}) => {
  const { t } = useI18n();
  const opacityPct = Math.round(opacity * 100);
  const previewTint = tool === 'eraser' ? '#8E8E93' : color;

  const { sizeMarks, sizeMarksHeightPx } = useMemo<{
    sizeMarks: readonly SliderMark[];
    sizeMarksHeightPx: number;
  }>(() => {
    if (tool === 'fill') return { sizeMarks: [], sizeMarksHeightPx: 30 };

    // Match the exact 1:1 on-screen brush cursor size unless zoomed in past popover bounds
    const maxRaw = Math.max(
      ...SIZE_MARKS.map((preset) => {
        const m = computeMarkMetrics(tool, preset.value, canvasWidth, canvasScale, 1);
        return Math.max(m.bboxW, m.bboxH);
      }),
    );
    const fitScale = maxRaw > MAX_MARK_DIAMETER_PX ? MAX_MARK_DIAMETER_PX / maxRaw : 1;
    const maxHeight = Math.max(
      ...SIZE_MARKS.map(
        (preset) => computeMarkMetrics(tool, preset.value, canvasWidth, canvasScale, fitScale).bboxH,
      ),
    );

    const marks: SliderMark[] = SIZE_MARKS.map((preset) => ({
      value: preset.value,
      label: t(preset.labelKey),
      tolerance: 0.006,
      render: (active) => (
        <ToolSizePreview
          tool={tool}
          sizeValue={preset.value}
          canvasWidth={canvasWidth}
          canvasScale={canvasScale}
          fitScale={fitScale}
          fillColor={active ? previewTint : 'var(--ink-muted)'}
          active={active}
        />
      ),
    }));

    return {
      sizeMarks: marks,
      sizeMarksHeightPx: Math.max(32, Math.ceil(maxHeight) + 12),
    };
  }, [tool, previewTint, canvasWidth, canvasScale, t]);

  const toolTitle = t(`tools.${tool}` as MessageKey);

  return (
    <div
      className="ios-popover tool-options-popover"
      role="dialog"
      aria-label={t('tools.optionsAria', { tool: toolTitle })}
      style={style}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="popover-header">
        <h2 className="popover-title">{toolTitle}</h2>
        <button
          type="button"
          className="ios-close-circle"
          onClick={onClose}
          aria-label={t('tools.closeOptions')}
        >
          <X size={15} />
        </button>
      </div>

      {/* Unified Stroke Size Slider with tool-shaped reference marks along the scale */}
      {tool !== 'fill' && (
        <div className="tool-size-section">
          <div className="ios-slider-header">
            <span className="ios-slider-caption">{t('tools.size')}</span>
            <span className="ios-slider-readout">{Math.round(brushSize * 1000)}</span>
          </div>
          <PointerRangeSlider
            min={0.008}
            max={0.085}
            step={0.002}
            value={brushSize}
            pencilOnly={pencilOnly}
            ariaLabel={t('tools.strokeSizeAria')}
            marks={sizeMarks}
            marksVariant="visual"
            marksHeightPx={sizeMarksHeightPx}
            onChange={onChangeSize}
          />
        </div>
      )}

      {/* Unified Opacity Slider with tappable 25 / 50 / 75 / 100% reference points */}
      <div className="tool-opacity-section">
        <div className="ios-slider-header">
          <span className="ios-slider-caption">{t('tools.opacity')}</span>
          <span className="ios-slider-readout">{opacityPct}%</span>
        </div>
        <PointerRangeSlider
          min={0.1}
          max={1}
          step={0.05}
          value={opacity}
          pencilOnly={pencilOnly}
          ariaLabel={t('tools.colorOpacityAria')}
          variant="opacity"
          fillGradient={`linear-gradient(to right, transparent, ${previewTint})`}
          marks={OPACITY_MARKS}
          onChange={onChangeOpacity}
        />
      </div>
    </div>
  );
};
