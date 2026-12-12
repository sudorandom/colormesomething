import React from 'react';
import { Maximize2, Minus, PenTool, Plus, RotateCcw } from 'lucide-react';
import { StrokeTool } from '../gen/coloring/v1/artwork_pb';
import { hexToRgb } from '../lib/color';
import {
  getStrokePreviewDiameterPx,
  INK_NIB_ANGLE,
  INK_NIB_ASPECT,
} from '../lib/strokeRenderer';
import {
  getQuickShapeHintKey,
  getQuickShapeLabelKey,
  type QuickShapeKind,
} from '../lib/quickShape';
import { useI18n } from '../lib/i18n';

export interface CanvasRenderProgressState {
  visible: boolean;
  label: string;
  completed: number;
  total: number;
  cancelled: boolean;
}

export interface CanvasLoupeState {
  x: number;
  y: number;
  hex: string;
}

export function CanvasStatusOverlay({
  loading,
  slowLoad,
  loadError,
  isBlankPage,
  sheetTitle,
  sheetId,
  onRetry,
  onOpenPages,
}: {
  loading: boolean;
  slowLoad: boolean;
  loadError: string | null;
  isBlankPage: boolean;
  sheetTitle: string;
  sheetId: string;
  onRetry: () => void;
  onOpenPages?: () => void;
}) {
  const { t } = useI18n();
  return (
    <>
      {loading && (
        <div
          className="stage-loading"
          role="status"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="spinner" />
          <span>{isBlankPage ? t('canvas.preparingBlank') : t('canvas.preparingSheet')}</span>
          {slowLoad && (
            <>
              <span className="stage-loading-hint">
                {t('canvas.stillLoading', { title: sheetTitle || sheetId, id: sheetId })}
              </span>
              {onOpenPages && (
                <div className="stage-loading-actions">
                  <button
                    type="button"
                    className="stage-loading-btn"
                    onClick={onOpenPages}
                  >
                    {t('canvas.openPages')}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {loadError && (
        <div
          className="stage-loading"
          role="alert"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <span>{loadError}</span>
          <div className="stage-loading-actions">
            <button
              type="button"
              className="stage-loading-btn primary"
              onClick={onRetry}
            >
              {t('common.retry')}
            </button>
            {onOpenPages && (
              <button
                type="button"
                className="stage-loading-btn"
                onClick={onOpenPages}
              >
                {t('canvas.openPages')}
              </button>
            )}
          </div>
        </div>
      )}
    </>
  );
}

export function CanvasRenderProgressPill({
  progress,
  onResume,
  onCancel,
  onOpenPages,
}: {
  progress: CanvasRenderProgressState;
  onResume: () => void;
  onCancel: () => void;
  onOpenPages?: () => void;
}) {
  const { t } = useI18n();
  const pct =
    progress.total > 0
      ? Math.min(100, Math.round((progress.completed / progress.total) * 100))
      : null;

  return (
    <div
      className={`stage-render-progress ${progress.cancelled ? 'is-cancelled' : ''}`}
      role={progress.cancelled ? 'status' : 'progressbar'}
      aria-label={progress.label}
      aria-valuemin={progress.cancelled ? undefined : 0}
      aria-valuemax={progress.cancelled ? undefined : Math.max(1, progress.total)}
      aria-valuenow={
        progress.cancelled ? undefined : Math.min(progress.completed, progress.total)
      }
      onPointerDown={(e) => e.stopPropagation()}
    >
      <span className="stage-render-progress-label">{progress.label}</span>
      {!progress.cancelled && (
        <>
          <div className="stage-render-progress-track">
            <div
              className={`stage-render-progress-bar ${progress.completed === 0 ? 'indeterminate' : ''}`}
              style={{
                width:
                  progress.total > 0 && progress.completed > 0
                    ? `${Math.max(4, Math.min(100, (progress.completed / progress.total) * 100))}%`
                    : undefined,
              }}
            />
          </div>
          <span className="stage-render-progress-meta">
            {pct !== null ? `${pct}%` : t('common.working')}
          </span>
        </>
      )}
      <div className="stage-render-progress-actions">
        {progress.cancelled ? (
          <>
            <button
              type="button"
              className="stage-render-btn primary"
              onClick={onResume}
            >
              {t('common.resume')}
            </button>
            {onOpenPages && (
              <button
                type="button"
                className="stage-render-btn"
                onClick={onOpenPages}
              >
                {t('canvas.openPages')}
              </button>
            )}
          </>
        ) : (
          <button
            type="button"
            className="stage-render-btn"
            onClick={onCancel}
          >
            {t('common.cancel')}
          </button>
        )}
      </div>
    </div>
  );
}

export function CanvasPencilBadge() {
  const { t } = useI18n();
  return (
    <div className="pencil-badge active" aria-live="polite">
      <PenTool size={14} />
      <span>{t('canvas.pencilBadge')}</span>
    </div>
  );
}

export function CanvasQuickShapeBadge({
  kind,
  constrained = false,
}: {
  kind: QuickShapeKind;
  constrained?: boolean;
}) {
  const { t } = useI18n();
  return (
    <div className="quick-shape-badge" role="status" aria-live="polite">
      <span>{t(getQuickShapeLabelKey(kind, constrained))}</span>
      <span className="quick-shape-badge-hint">{t(getQuickShapeHintKey(kind, constrained))}</span>
    </div>
  );
}

export function CanvasZoomPill({
  scale,
  rotation,
  onZoomOut,
  onZoomIn,
  onFitToStage,
  onResetRotation,
}: {
  scale: number;
  rotation: number;
  onZoomOut: () => void;
  onZoomIn: () => void;
  onFitToStage: () => void;
  onResetRotation: () => void;
}) {
  const { t } = useI18n();
  const zoomPercent = Math.round(scale * 100);
  const rotationDeg = Math.round((rotation * 180) / Math.PI);
  const isRotated = Math.abs(rotation) > 0.005;

  return (
    <div className="zoom-pill" onPointerDown={(e) => e.stopPropagation()}>
      <button
        type="button"
        className="zoom-btn"
        onClick={onZoomOut}
        aria-label={t('canvas.zoomOut')}
      >
        <Minus size={16} />
      </button>
      <button
        type="button"
        className="zoom-btn"
        onClick={onFitToStage}
        aria-label={t('canvas.fitToScreen')}
        title={t('canvas.resetZoom')}
      >
        {zoomPercent}%
      </button>
      <button
        type="button"
        className="zoom-btn"
        onClick={onZoomIn}
        aria-label={t('canvas.zoomIn')}
      >
        <Plus size={16} />
      </button>
      {isRotated && (
        <button
          type="button"
          className="zoom-btn"
          onClick={onResetRotation}
          aria-label={t('canvas.resetRotation')}
          title={t('canvas.straightenPage')}
        >
          <RotateCcw size={13} />
          <span style={{ marginLeft: 3 }}>{rotationDeg}°</span>
        </button>
      )}
      <button
        type="button"
        className="zoom-btn"
        onClick={onFitToStage}
        aria-label={t('canvas.centerPage')}
      >
        <Maximize2 size={15} />
      </button>
    </div>
  );
}

export function CanvasToolCursor({
  cursorRef,
  visible,
  position,
  isFillTool,
  freehandTool,
  color,
  opacity,
  brushSize,
  lineArtWidth,
  viewScale,
  viewRotation,
}: {
  cursorRef: React.RefObject<HTMLDivElement>;
  visible: boolean;
  position: { x: number; y: number } | null;
  isFillTool: boolean;
  freehandTool: StrokeTool;
  color: string;
  opacity: number;
  brushSize: number;
  lineArtWidth: number;
  viewScale: number;
  viewRotation: number;
}) {
  const cursorVisualScale =
    freehandTool === StrokeTool.PENCIL
      ? 0.78
      : freehandTool === StrokeTool.PEN
        ? 0.82
        : freehandTool === StrokeTool.NEON
          ? 0.55
          : 1;
  const brushCanvasDiameterPx =
    lineArtWidth > 0
      ? getStrokePreviewDiameterPx(brushSize, lineArtWidth, freehandTool) * cursorVisualScale
      : 0;
  const brushScreenDiameterPx = brushCanvasDiameterPx * viewScale;
  const isInkNibCursor = freehandTool === StrokeTool.PEN;
  const isEraserCursor = freehandTool === StrokeTool.ERASER;
  const isPrecisionTip =
    freehandTool === StrokeTool.PENCIL ||
    freehandTool === StrokeTool.PEN ||
    freehandTool === StrokeTool.BRUSH_PEN ||
    freehandTool === StrokeTool.MONOLINE;
  const cursorWidthPx = Math.max(3, brushScreenDiameterPx);
  const inkCanvasRx = Math.max(0.9, brushCanvasDiameterPx / 2);
  const inkCanvasRy = Math.max(0.55, inkCanvasRx * INK_NIB_ASPECT);
  const inkCursorRx = Math.max(1.2, inkCanvasRx * viewScale);
  const inkCursorRy = Math.max(0.7, inkCanvasRy * viewScale);
  const inkBaseDeg = ((INK_NIB_ANGLE + viewRotation) * 180) / Math.PI;
  const cursorFillColor = (() => {
    if (isPrecisionTip) return 'transparent';
    if (isEraserCursor) return 'rgba(255, 255, 255, 0.28)';
    const rgb = hexToRgb(color);
    return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${Math.max(0.05, Math.min(0.14, opacity * 0.12))})`;
  })();

  return (
    <div
      ref={cursorRef}
      className="brush-cursor"
      style={{
        opacity: visible && position ? 1 : 0,
        transform: position ? `translate3d(${position.x}px, ${position.y}px, 0)` : undefined,
      }}
      aria-hidden="true"
    >
      {isFillTool ? (
        <div className="fill-cursor">
          <svg
            className="fill-cursor-svg"
            viewBox="0 0 32 32"
            width="32"
            height="32"
          >
            {/* Crisp white outer halo so arrow + drop read cleanly on both dark lines and white paper */}
            <g
              fill="none"
              stroke="#FFFFFF"
              strokeWidth="3.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M2 2 L2 16.5 L5.8 13 L8.6 18.6 L11.1 17.3 L8.3 11.8 L13.4 11.8 Z" />
              <path d="M20.5 11.5 C20.5 11.5 14 19.2 14 23.2 C14 26.8 16.9 29.6 20.5 29.6 C24.1 29.6 27 26.8 27 23.2 C27 19.2 20.5 11.5 20.5 11.5 Z" />
            </g>
            {/* Precision pointer arrow whose tip sits directly at the (0, 0) fill point */}
            <path
              d="M2 2 L2 16.5 L5.8 13 L8.6 18.6 L11.1 17.3 L8.3 11.8 L13.4 11.8 Z"
              fill="#1C1C1E"
              stroke="#FFFFFF"
              strokeWidth="1.2"
              strokeLinejoin="round"
            />
            {/* Live-colored glossy paint drop tucked beside the arrow */}
            <path
              d="M20.5 11.5 C20.5 11.5 14 19.2 14 23.2 C14 26.8 16.9 29.6 20.5 29.6 C24.1 29.6 27 26.8 27 23.2 C27 19.2 20.5 11.5 20.5 11.5 Z"
              fill={color}
              fillOpacity={Math.max(0.45, opacity)}
              stroke="#1C1C1E"
              strokeWidth="1.45"
              strokeLinejoin="round"
            />
            {/* Glossy specular glint on the paint drop */}
            <path
              d="M17.5 21.8 C17.1 23.2 17.6 24.8 18.7 25.6"
              fill="none"
              stroke="rgba(255,255,255,0.72)"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
        </div>
      ) : isInkNibCursor ? (
        <>
          <svg
            className="brush-cursor-nib-svg"
            width={Math.ceil(inkCursorRx * 2 + 8)}
            height={Math.ceil(inkCursorRy * 2 + 8)}
            viewBox={`${-(inkCursorRx + 4)} ${-(inkCursorRy + 4)} ${inkCursorRx * 2 + 8} ${inkCursorRy * 2 + 8}`}
            style={{
              transform: `translate(-50%, -50%) rotate(calc(${inkBaseDeg.toFixed(1)}deg + var(--nib-twist, 0deg)))`,
            }}
            aria-hidden="true"
          >
            <ellipse
              cx={0}
              cy={0}
              rx={inkCursorRx}
              ry={inkCursorRy}
              fill="none"
              stroke="rgba(255, 255, 255, 0.88)"
              strokeWidth={1.8}
            />
            <ellipse
              cx={0}
              cy={0}
              rx={inkCursorRx}
              ry={inkCursorRy}
              fill="none"
              stroke="rgba(28, 28, 30, 0.8)"
              strokeWidth={0.95}
            />
          </svg>
          {brushScreenDiameterPx >= 28 && <div className="brush-cursor-dot" />}
        </>
      ) : (
        <>
          <div
            className={`brush-cursor-ring ${isEraserCursor ? 'eraser' : ''}`}
            style={{
              width: `${cursorWidthPx.toFixed(1)}px`,
              height: `${cursorWidthPx.toFixed(1)}px`,
              backgroundColor: cursorFillColor,
              transform: 'translate(-50%, -50%)',
            }}
          />
          {brushScreenDiameterPx >= 28 && <div className="brush-cursor-dot" />}
        </>
      )}
    </div>
  );
}

export function CanvasEyedropperLoupe({ loupe }: { loupe: CanvasLoupeState }) {
  return (
    <div
      className="eyedropper-loupe"
      style={{
        left: Math.max(40, loupe.x),
        top: Math.max(92, loupe.y),
        backgroundColor: loupe.hex,
      }}
    >
      <span>{loupe.hex}</span>
    </div>
  );
}
