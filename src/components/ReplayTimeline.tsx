import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronUp, Film, History, Image, Pause, Play, SkipBack, SkipForward } from 'lucide-react';
import { StrokeTool, type DrawingOperation } from '../gen/coloring/v1/artwork_pb';
import type { ReplayFilmstripFrame } from '../lib/artworkEngine';
import { useI18n, type MessageKey } from '../lib/i18n';
import { getElementAnchor, type PopoverAnchor } from '../lib/nativeBridge';
import type { ReplayExportFormat } from '../lib/replayVideoExport';

export type ReplaySpeed = 1 | 2 | 5 | 10 | 'max';

export const REPLAY_SPEED_OPTIONS: readonly ReplaySpeed[] = [1, 2, 5, 10, 'max'];

export function formatReplaySpeed(speed: ReplaySpeed): string {
  return speed === 'max' ? '∞' : `${speed}x`;
}

export interface ReplayExportProgressState {
  active: boolean;
  format: ReplayExportFormat;
  completed: number;
  total: number;
}

interface ReplayTimelineProps {
  step: number;
  total: number;
  playing: boolean;
  speed: ReplaySpeed;
  frames: ReplayFilmstripFrame[];
  operations: readonly DrawingOperation[];
  filmstripProgress?: { completed: number; total: number } | null;
  videoFormatLabel?: 'MP4' | 'WebM' | null;
  exportProgress?: ReplayExportProgressState | null;
  onSeek: (step: number, options?: { immediate?: boolean }) => void;
  onTogglePlay: () => void;
  onChangeSpeed: (speed: ReplaySpeed) => void;
  onRestoreStep: (step: number) => void;
  onExport?: (format: ReplayExportFormat, anchor?: PopoverAnchor) => void;
  onCancelExport?: () => void;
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
  filmstripProgress = null,
  videoFormatLabel = null,
  exportProgress = null,
  onSeek,
  onTogglePlay,
  onChangeSpeed,
  onRestoreStep,
  onExport,
  onCancelExport,
  onClose,
}) => {
  const { t } = useI18n();
  const trackRef = useRef<HTMLDivElement>(null);
  const speedMenuWrapRef = useRef<HTMLDivElement>(null);
  const speedTriggerRef = useRef<HTMLButtonElement>(null);
  const speedTrackRef = useRef<HTMLDivElement>(null);
  const speedDragPointerRef = useRef<number | null>(null);
  const exportMenuWrapRef = useRef<HTMLDivElement>(null);
  const exportTriggerRef = useRef<HTMLButtonElement>(null);
  const scrubbingPointerRef = useRef<number | null>(null);
  const lastScrubStepRef = useRef<number | null>(null);
  const [speedMenuOpen, setSpeedMenuOpen] = useState(false);
  const [draggingSpeedRatio, setDraggingSpeedRatio] = useState<number | null>(null);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);

  const isExporting = Boolean(exportProgress?.active);
  const speedIndex = Math.max(0, REPLAY_SPEED_OPTIONS.indexOf(speed));
  const committedSpeedRatio =
    REPLAY_SPEED_OPTIONS.length > 1 ? speedIndex / (REPLAY_SPEED_OPTIONS.length - 1) : 0;
  const activeSpeedRatio = draggingSpeedRatio ?? committedSpeedRatio;

  useEffect(() => {
    if (isExporting && exportMenuOpen) {
      setExportMenuOpen(false);
    }
    if (isExporting && speedMenuOpen) {
      setSpeedMenuOpen(false);
    }
  }, [isExporting, exportMenuOpen, speedMenuOpen]);

  useEffect(() => {
    if (!speedMenuOpen) {
      setDraggingSpeedRatio(null);
      speedDragPointerRef.current = null;
      return;
    }
    const onPointerDown = (e: PointerEvent) => {
      const wrap = speedMenuWrapRef.current;
      if (wrap && e.target instanceof Node && !wrap.contains(e.target)) {
        setSpeedMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setSpeedMenuOpen(false);
        speedTriggerRef.current?.focus();
      }
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [speedMenuOpen]);

  const updateSpeedFromClientY = useCallback(
    (clientY: number) => {
      const track = speedTrackRef.current;
      if (!track) return;
      const rect = track.getBoundingClientRect();
      const pad = 11;
      const usableHeight = Math.max(1, rect.height - pad * 2);
      const rawRatio = (rect.bottom - pad - clientY) / usableHeight;
      const ratio = Math.max(0, Math.min(1, rawRatio));
      setDraggingSpeedRatio(ratio);
      const idx = Math.round(ratio * (REPLAY_SPEED_OPTIONS.length - 1));
      const next = REPLAY_SPEED_OPTIONS[idx];
      if (next !== speed) {
        onChangeSpeed(next);
      }
    },
    [onChangeSpeed, speed],
  );

  useEffect(() => {
    if (!exportMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const wrap = exportMenuWrapRef.current;
      if (wrap && e.target instanceof Node && !wrap.contains(e.target)) {
        setExportMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setExportMenuOpen(false);
        exportTriggerRef.current?.focus();
      }
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [exportMenuOpen]);

  const scrubFromClientX = useCallback(
    (clientX: number, immediate = false) => {
      if (isExporting) return;
      const track = trackRef.current;
      if (!track || total <= 0) return;
      const rect = track.getBoundingClientRect();
      if (rect.width <= 0) return;
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const targetStep = Math.round(ratio * total);
      lastScrubStepRef.current = targetStep;
      onSeek(targetStep, immediate ? { immediate: true } : undefined);
    },
    [isExporting, total, onSeek],
  );

  const handleChooseExport = useCallback(
    (format: ReplayExportFormat) => {
      setExportMenuOpen(false);
      const anchor = getElementAnchor(exportTriggerRef.current);
      onExport?.(format, anchor);
    },
    [onExport],
  );

  const progressPct = total > 0 ? (step / total) * 100 : 0;
  const activeOp = step > 0 ? operations[step - 1] : undefined;
  const { labelKey: opLabelKey, color: opColor } = describeStepOp(activeOp);
  const opLabel = t(opLabelKey);
  const canRestoreHere = step < total && !isExporting;
  const exportPct =
    exportProgress && exportProgress.total > 0
      ? Math.min(100, Math.round((exportProgress.completed / exportProgress.total) * 100))
      : 0;
  const filmstripLoadPct =
    filmstripProgress && filmstripProgress.total > 0
      ? Math.min(100, Math.max(0, (filmstripProgress.completed / filmstripProgress.total) * 100))
      : null;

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
              disabled={isExporting}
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
              disabled={isExporting || step <= 0}
              onClick={() => onSeek(Math.max(0, step - 1), { immediate: true })}
              aria-label={t('replay.prevStep')}
              title={t('replay.prevStepTitle')}
            >
              <SkipBack size={14} />
            </button>

            <button
              type="button"
              className="replay-step-btn"
              disabled={isExporting || step >= total}
              onClick={() => onSeek(Math.min(total, step + 1), { immediate: true })}
              aria-label={t('replay.nextStep')}
              title={t('replay.nextStepTitle')}
            >
              <SkipForward size={14} />
            </button>

            <div className="replay-speed-wrap" ref={speedMenuWrapRef}>
              <button
                ref={speedTriggerRef}
                type="button"
                className={`replay-speed-btn ${speedMenuOpen ? 'open' : ''} ${speed === 'max' ? 'is-max' : ''}`}
                disabled={isExporting}
                aria-haspopup="dialog"
                aria-expanded={speedMenuOpen}
                aria-label={`${t('replay.playbackSpeed')}: ${speed === 'max' ? t('replay.maxSpeed') : `${speed}x`}`}
                title={t('replay.playbackSpeed')}
                onClick={() => {
                  setExportMenuOpen(false);
                  setSpeedMenuOpen((prev) => !prev);
                }}
              >
                {formatReplaySpeed(speed)}
              </button>

              {speedMenuOpen && (
                <div
                  className="replay-speed-popover"
                  role="dialog"
                  aria-label={t('replay.playbackSpeed')}
                  onWheel={(e) => {
                    e.preventDefault();
                    const dir = e.deltaY < 0 ? 1 : -1;
                    const nextIdx = Math.max(
                      0,
                      Math.min(REPLAY_SPEED_OPTIONS.length - 1, speedIndex + dir),
                    );
                    onChangeSpeed(REPLAY_SPEED_OPTIONS[nextIdx]);
                  }}
                >
                  <div
                    ref={speedTrackRef}
                    className={`replay-speed-slider ${draggingSpeedRatio !== null ? 'dragging' : ''}`}
                    role="slider"
                    tabIndex={0}
                    aria-orientation="vertical"
                    aria-label={t('replay.playbackSpeed')}
                    aria-valuemin={0}
                    aria-valuemax={REPLAY_SPEED_OPTIONS.length - 1}
                    aria-valuenow={speedIndex}
                    aria-valuetext={speed === 'max' ? t('replay.maxSpeed') : `${speed}x`}
                    style={{ '--speed-ratio': activeSpeedRatio } as React.CSSProperties}
                    onPointerDown={(e) => {
                      if (e.pointerType === 'mouse' && e.button !== 0) return;
                      e.preventDefault();
                      e.stopPropagation();
                      speedDragPointerRef.current = e.pointerId;
                      try {
                        e.currentTarget.setPointerCapture(e.pointerId);
                      } catch {
                        // Ignore synthetic pointer capture errors
                      }
                      updateSpeedFromClientY(e.clientY);
                    }}
                    onPointerMove={(e) => {
                      if (speedDragPointerRef.current !== e.pointerId) return;
                      e.preventDefault();
                      e.stopPropagation();
                      updateSpeedFromClientY(e.clientY);
                    }}
                    onPointerUp={(e) => {
                      if (speedDragPointerRef.current !== e.pointerId) return;
                      speedDragPointerRef.current = null;
                      setDraggingSpeedRatio(null);
                      try {
                        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                          e.currentTarget.releasePointerCapture(e.pointerId);
                        }
                      } catch {
                        // Ignore synthetic pointer capture errors
                      }
                    }}
                    onPointerCancel={(e) => {
                      if (speedDragPointerRef.current !== e.pointerId) return;
                      speedDragPointerRef.current = null;
                      setDraggingSpeedRatio(null);
                    }}
                    onLostPointerCapture={(e) => {
                      if (speedDragPointerRef.current !== e.pointerId) return;
                      speedDragPointerRef.current = null;
                      setDraggingSpeedRatio(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
                        e.preventDefault();
                        e.stopPropagation();
                        const nextIdx = Math.min(REPLAY_SPEED_OPTIONS.length - 1, speedIndex + 1);
                        onChangeSpeed(REPLAY_SPEED_OPTIONS[nextIdx]);
                      } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
                        e.preventDefault();
                        e.stopPropagation();
                        const nextIdx = Math.max(0, speedIndex - 1);
                        onChangeSpeed(REPLAY_SPEED_OPTIONS[nextIdx]);
                      } else if (e.key === 'Home') {
                        e.preventDefault();
                        e.stopPropagation();
                        onChangeSpeed(REPLAY_SPEED_OPTIONS[0]);
                      } else if (e.key === 'End') {
                        e.preventDefault();
                        e.stopPropagation();
                        onChangeSpeed(REPLAY_SPEED_OPTIONS[REPLAY_SPEED_OPTIONS.length - 1]);
                      }
                    }}
                  >
                    <div className="replay-speed-slider-fill" aria-hidden="true" />
                    <div className="replay-speed-slider-ticks" aria-hidden="true">
                      {[...REPLAY_SPEED_OPTIONS].reverse().map((opt) => (
                        <span
                          key={String(opt)}
                          className={`replay-speed-tick ${opt === speed ? 'active' : ''}`}
                        />
                      ))}
                    </div>
                    <div className="replay-speed-slider-thumb" aria-hidden="true" />
                  </div>

                  <div className="replay-speed-stops">
                    {[...REPLAY_SPEED_OPTIONS].reverse().map((opt) => {
                      const active = opt === speed;
                      const isMax = opt === 'max';
                      return (
                        <button
                          key={String(opt)}
                          type="button"
                          className={`replay-speed-stop-btn ${active ? 'active' : ''} ${isMax ? 'is-max' : ''}`}
                          aria-pressed={active}
                          aria-label={isMax ? t('replay.maxSpeed') : `${opt}x`}
                          title={isMax ? t('replay.maxSpeed') : `${opt}x`}
                          onClick={() => onChangeSpeed(opt)}
                        >
                          {formatReplaySpeed(opt)}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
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
            {onExport && (
              <div className="replay-export-wrap" ref={exportMenuWrapRef}>
                <button
                  ref={exportTriggerRef}
                  type="button"
                  className={`replay-export-btn ${exportMenuOpen ? 'open' : ''}`}
                  disabled={isExporting || total <= 0}
                  aria-haspopup="menu"
                  aria-expanded={exportMenuOpen}
                  aria-label={t('replay.exportAria')}
                  onClick={() => {
                    setSpeedMenuOpen(false);
                    setExportMenuOpen((prev) => !prev);
                  }}
                >
                  <Film size={14} />
                  <span>{t('replay.export')}</span>
                  <ChevronUp
                    size={13}
                    className={`replay-export-chevron ${exportMenuOpen ? 'open' : ''}`}
                    aria-hidden="true"
                  />
                </button>

                {exportMenuOpen && (
                  <div
                    className="replay-export-menu"
                    role="menu"
                    aria-label={t('replay.exportAria')}
                  >
                    <button
                      type="button"
                      className="replay-export-option"
                      role="menuitem"
                      disabled={!videoFormatLabel}
                      onClick={() => handleChooseExport('video')}
                    >
                      <span className="replay-export-option-icon" aria-hidden="true">
                        <Film size={16} />
                      </span>
                      <span className="replay-export-option-text">
                        <span className="replay-export-option-title">
                          {t('replay.exportVideoTitle', { format: videoFormatLabel ?? 'MP4' })}
                        </span>
                        <span className="replay-export-option-desc">
                          {videoFormatLabel
                            ? t('replay.exportVideoDesc')
                            : t('replay.exportVideoUnavailable')}
                        </span>
                      </span>
                    </button>

                    <button
                      type="button"
                      className="replay-export-option"
                      role="menuitem"
                      onClick={() => handleChooseExport('gif')}
                    >
                      <span className="replay-export-option-icon" aria-hidden="true">
                        <Image size={16} />
                      </span>
                      <span className="replay-export-option-text">
                        <span className="replay-export-option-title">
                          {t('replay.exportGifTitle')}
                        </span>
                        <span className="replay-export-option-desc">
                          {t('replay.exportGifDesc')}
                        </span>
                      </span>
                    </button>
                  </div>
                )}
              </div>
            )}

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

        {isExporting && exportProgress ? (
          <div
            className="replay-export-progress"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={exportPct}
          >
            <div className="replay-export-progress-top">
              <span className="replay-export-progress-label">
                {exportProgress.format === 'gif'
                  ? t('replay.exportingGif')
                  : t('replay.exportingVideo')}
              </span>
              <span className="replay-export-progress-meta">{exportPct}%</span>
              {onCancelExport && (
                <button
                  type="button"
                  className="replay-export-cancel-btn"
                  onClick={onCancelExport}
                >
                  {t('common.cancel')}
                </button>
              )}
            </div>
            <div className="replay-export-progress-track">
              <div
                className="replay-export-progress-fill"
                style={{ width: `${Math.max(4, exportPct)}%` }}
              />
            </div>
          </div>
        ) : (
          /* Visual filmstrip scrubber */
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
              scrubFromClientX(e.clientX, true);
            }}
            onPointerMove={(e) => {
              if (scrubbingPointerRef.current !== e.pointerId) return;
              e.preventDefault();
              e.stopPropagation();
              scrubFromClientX(e.clientX, false);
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
              if (lastScrubStepRef.current !== null) {
                const finalStep = lastScrubStepRef.current;
                lastScrubStepRef.current = null;
                onSeek(finalStep, { immediate: true });
              }
            }}
            onPointerCancel={(e) => {
              if (scrubbingPointerRef.current !== e.pointerId) return;
              scrubbingPointerRef.current = null;
              if (lastScrubStepRef.current !== null) {
                const finalStep = lastScrubStepRef.current;
                lastScrubStepRef.current = null;
                onSeek(finalStep, { immediate: true });
              }
            }}
            onLostPointerCapture={(e) => {
              if (scrubbingPointerRef.current !== e.pointerId) return;
              scrubbingPointerRef.current = null;
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowLeft') {
                e.preventDefault();
                e.stopPropagation();
                onSeek(Math.max(0, step - 1), { immediate: true });
              } else if (e.key === 'ArrowRight') {
                e.preventDefault();
                e.stopPropagation();
                onSeek(Math.min(total, step + 1), { immediate: true });
              } else if (e.key === 'Home') {
                e.preventDefault();
                e.stopPropagation();
                onSeek(0, { immediate: true });
              } else if (e.key === 'End') {
                e.preventDefault();
                e.stopPropagation();
                onSeek(total, { immediate: true });
              }
            }}
          >
            <div className="replay-filmstrip-frames" aria-hidden="true">
              {frames.map((frame) => (
                <div
                  key={frame.step}
                  className={`replay-filmstrip-frame ${frame.dataUrl ? '' : 'is-loading'}`}
                >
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

            {/* Background filmstrip + keyframe loading progress bar along the timeline edge */}
            {filmstripLoadPct !== null && (
              <div className="replay-filmstrip-load-bar" aria-hidden="true">
                <div
                  className="replay-filmstrip-load-fill"
                  style={{ width: `${Math.max(2, filmstripLoadPct)}%` }}
                />
              </div>
            )}

            {/* Interactive playhead scrubber line + handle */}
            <div
              className="replay-playhead"
              style={{ left: `${progressPct}%` }}
              aria-hidden="true"
            >
              <div className="replay-playhead-handle" />
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
