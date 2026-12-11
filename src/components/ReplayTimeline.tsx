import React, { useCallback, useRef } from 'react';
import { History, Pause, Play, SkipBack, SkipForward } from 'lucide-react';
import { StrokeTool, type DrawingOperation } from '../gen/coloring/v1/artwork_pb';
import type { ReplayFilmstripFrame } from '../lib/artworkEngine';
import { useI18n, type MessageKey } from '../lib/i18n';

interface ReplayTimelineProps {
  step: number;
  total: number;
  playing: boolean;
  speed: 1 | 2 | 4;
  frames: ReplayFilmstripFrame[];
  operations: readonly DrawingOperation[];
  onSeek: (step: number) => void;
  onTogglePlay: () => void;
  onCycleSpeed: () => void;
  onRestoreStep: (step: number) => void;
  onClose: () => void;
}

function describeStepOp(op: DrawingOperation | undefined): { labelKey: MessageKey; color?: string } {
  if (!op) return { labelKey: 'tools.start' };
  if (op.action.case === 'fill') {
    return { labelKey: 'tools.fill', color: op.action.value.color };
  }
  if (op.action.case === 'stroke') {
    const tool = op.action.value.tool;
    const color = tool === StrokeTool.ERASER ? undefined : op.action.value.color;
    if (tool === StrokeTool.PENCIL) return { labelKey: 'tools.pencil', color };
    if (tool === StrokeTool.PEN) return { labelKey: 'tools.pen', color };
    if (tool === StrokeTool.CRAYON) return { labelKey: 'tools.crayon', color };
    if (tool === StrokeTool.ERASER) return { labelKey: 'tools.eraser' };
    return { labelKey: 'tools.marker', color };
  }
  return { labelKey: 'tools.edit' };
}

export const ReplayTimeline: React.FC<ReplayTimelineProps> = ({
  step,
  total,
  playing,
  speed,
  frames,
  operations,
  onSeek,
  onTogglePlay,
  onCycleSpeed,
  onRestoreStep,
  onClose,
}) => {
  const { t } = useI18n();
  const trackRef = useRef<HTMLDivElement>(null);
  const scrubbingPointerRef = useRef<number | null>(null);

  const scrubFromClientX = useCallback(
    (clientX: number) => {
      const track = trackRef.current;
      if (!track || total <= 0) return;
      const rect = track.getBoundingClientRect();
      if (rect.width <= 0) return;
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const targetStep = Math.round(ratio * total);
      onSeek(targetStep);
    },
    [total, onSeek],
  );

  const progressPct = total > 0 ? (step / total) * 100 : 0;
  const activeOp = step > 0 ? operations[step - 1] : undefined;
  const { labelKey: opLabelKey, color: opColor } = describeStepOp(activeOp);
  const opLabel = t(opLabelKey);
  const canRestoreHere = step < total;

  return (
    <div
      className="replay-timeline-wrap"
      onPointerDown={(e) => e.stopPropagation()}
      role="region"
      aria-label={t('replay.regionAria')}
    >
      <div className="replay-timeline-card">
        <div className="replay-timeline-header">
          <div className="replay-controls-left">
            <button
              type="button"
              className="replay-play-btn"
              onClick={onTogglePlay}
              aria-label={playing ? t('replay.pause') : t('replay.play')}
              title={
                playing
                  ? t('replay.pauseTitle')
                  : step >= total
                    ? t('replay.playFromStartTitle')
                    : t('replay.playTitle')
              }
            >
              {playing ? (
                <Pause size={15} fill="currentColor" />
              ) : (
                <Play size={15} fill="currentColor" style={{ marginLeft: 1 }} />
              )}
            </button>

            <button
              type="button"
              className="replay-step-btn"
              disabled={step <= 0}
              onClick={() => onSeek(Math.max(0, step - 1))}
              aria-label={t('replay.prevStep')}
              title={t('replay.prevStepTitle')}
            >
              <SkipBack size={14} />
            </button>

            <button
              type="button"
              className="replay-step-btn"
              disabled={step >= total}
              onClick={() => onSeek(Math.min(total, step + 1))}
              aria-label={t('replay.nextStep')}
              title={t('replay.nextStepTitle')}
            >
              <SkipForward size={14} />
            </button>

            <button
              type="button"
              className="replay-speed-btn"
              onClick={onCycleSpeed}
              title={t('replay.playbackSpeed')}
            >
              {speed}x
            </button>
          </div>

          <div className="replay-step-readout">
            <span className="replay-step-count">
              {step} / {total}
            </span>
            <span className="replay-op-pill">
              {opColor && (
                <span
                  className="replay-op-dot"
                  style={{ backgroundColor: opColor }}
                  aria-hidden="true"
                />
              )}
              <span>{opLabel}</span>
            </span>
          </div>

          <div className="replay-controls-right">
            {canRestoreHere && (
              <button
                type="button"
                className="replay-restore-btn"
                onClick={() => onRestoreStep(step)}
                title={t('replay.restoreHereTitle', { step })}
              >
                <History size={14} />
                <span>{t('replay.restoreHere')}</span>
              </button>
            )}
            <button
              type="button"
              className="replay-done-btn"
              onClick={onClose}
              aria-label={t('replay.exitReplay')}
            >
              {t('common.done')}
            </button>
          </div>
        </div>

        {/* Visual filmstrip scrubber */}
        <div
          ref={trackRef}
          className="replay-filmstrip-track"
          role="slider"
          tabIndex={0}
          aria-label={t('replay.scrubAria')}
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={step}
          aria-valuetext={t('replay.stepValueText', { step, total, label: opLabel })}
          onPointerDown={(e) => {
            if (e.pointerType === 'mouse' && e.button !== 0) return;
            e.preventDefault();
            e.stopPropagation();
            scrubbingPointerRef.current = e.pointerId;
            try {
              e.currentTarget.setPointerCapture(e.pointerId);
            } catch {
              // Ignore synthetic pointer capture errors
            }
            scrubFromClientX(e.clientX);
          }}
          onPointerMove={(e) => {
            if (scrubbingPointerRef.current !== e.pointerId) return;
            e.preventDefault();
            e.stopPropagation();
            scrubFromClientX(e.clientX);
          }}
          onPointerUp={(e) => {
            if (scrubbingPointerRef.current !== e.pointerId) return;
            scrubbingPointerRef.current = null;
            try {
              if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                e.currentTarget.releasePointerCapture(e.pointerId);
              }
            } catch {
              // Ignore synthetic pointer capture errors
            }
          }}
          onPointerCancel={(e) => {
            if (scrubbingPointerRef.current !== e.pointerId) return;
            scrubbingPointerRef.current = null;
          }}
          onLostPointerCapture={(e) => {
            if (scrubbingPointerRef.current !== e.pointerId) return;
            scrubbingPointerRef.current = null;
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft') {
              e.preventDefault();
              e.stopPropagation();
              onSeek(Math.max(0, step - 1));
            } else if (e.key === 'ArrowRight') {
              e.preventDefault();
              e.stopPropagation();
              onSeek(Math.min(total, step + 1));
            } else if (e.key === 'Home') {
              e.preventDefault();
              e.stopPropagation();
              onSeek(0);
            } else if (e.key === 'End') {
              e.preventDefault();
              e.stopPropagation();
              onSeek(total);
            }
          }}
        >
          <div className="replay-filmstrip-frames" aria-hidden="true">
            {frames.map((frame) => (
              <div key={frame.step} className="replay-filmstrip-frame">
                {frame.dataUrl && <img src={frame.dataUrl} alt="" draggable={false} />}
              </div>
            ))}
          </div>

          {/* Subtle future dim mask to the right of the playhead */}
          <div
            className="replay-filmstrip-future"
            style={{ left: `${progressPct}%` }}
            aria-hidden="true"
          />

          {/* Interactive playhead scrubber line + handle */}
          <div
            className="replay-playhead"
            style={{ left: `${progressPct}%` }}
            aria-hidden="true"
          >
            <div className="replay-playhead-handle" />
          </div>
        </div>
      </div>
    </div>
  );
};
