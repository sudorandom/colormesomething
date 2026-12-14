import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { readViewportRect } from '../lib/dockLayout';
import { formatLocalizedNumber, useI18n } from '../lib/i18n';
import type { PopoverAnchor } from '../lib/nativeBridge';
import { computeAnchoredPopoverPosition } from '../lib/popoverPosition';
import type {
  CategoryCompletionStats,
  SheetProgressFilter,
} from '../lib/templateProgress';

export interface CategoryProgressBarProps {
  stats: CategoryCompletionStats;
  activeFilter: SheetProgressFilter;
  onSelectFilter: (filter: SheetProgressFilter) => void;
}

const POPOVER_WIDTH = 228;
const POPOVER_ESTIMATED_HEIGHT = 166;

export const CategoryProgressBar: React.FC<CategoryProgressBarProps> = ({
  stats,
  activeFilter,
  onSelectFilter,
}) => {
  const { t, locale } = useI18n();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const openTimerRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const [popoverState, setPopoverState] = useState<{
    anchor: PopoverAnchor;
    pinned: boolean;
  } | null>(null);
  const [measuredHeight, setMeasuredHeight] = useState(POPOVER_ESTIMATED_HEIGHT);

  const clearTimers = useCallback(() => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  useEffect(() => () => clearTimers(), [clearTimers]);

  const computeAnchor = useCallback((): PopoverAnchor | null => {
    const el = triggerRef.current;
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {
      x: Math.round(r.left + r.width / 2),
      y: Math.round(r.bottom + 4),
    };
  }, []);

  const closePopover = useCallback(() => {
    clearTimers();
    setPopoverState(null);
  }, [clearTimers]);

  useEffect(() => {
    if (!popoverState) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closePopover();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [popoverState, closePopover]);

  useLayoutEffect(() => {
    if (!popoverState) return;
    const h = popoverRef.current?.offsetHeight;
    if (h && h > 0 && Math.abs(h - measuredHeight) > 2) {
      setMeasuredHeight(h);
    }
  }, [popoverState, measuredHeight, stats]);

  if (stats.total <= 0 || (stats.completed <= 0 && stats.inProgress <= 0)) return null;

  const completedPct = Math.min(100, (stats.completed / stats.total) * 100);
  const inProgressPct = Math.min(100 - completedPct, (stats.inProgress / stats.total) * 100);
  const roundedPct = Math.min(100, Math.round(completedPct));

  const ariaLabel = t('gallery.completionBreakdownTitle', {
    completed: formatLocalizedNumber(stats.completed, locale),
    inProgress: formatLocalizedNumber(stats.inProgress, locale),
    total: formatLocalizedNumber(stats.total, locale),
  });

  const scheduleClose = () => {
    clearTimers();
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setPopoverState((prev) => (prev?.pinned ? prev : null));
    }, 150);
  };

  const handleRowFilter = (next: SheetProgressFilter) => {
    onSelectFilter(activeFilter === next ? 'all' : next);
    closePopover();
  };

  const renderPopover = () => {
    if (!popoverState) return null;
    const vp = readViewportRect();
    const { left, top, width, transformOrigin } = computeAnchoredPopoverPosition({
      anchor: popoverState.anchor,
      preferredWidth: POPOVER_WIDTH,
      minWidth: 204,
      height: measuredHeight,
      viewport: vp,
      margin: 12,
      offsetX: 0,
      offsetY: 4,
    });

    const card = (
      <div
        ref={popoverRef}
        className="ios-popover gallery-progress-popover"
        role={popoverState.pinned ? 'dialog' : 'tooltip'}
        aria-label={ariaLabel}
        style={{ left, top, width, transformOrigin }}
        onPointerDown={(e) => e.stopPropagation()}
        onPointerEnter={() => {
          if (closeTimerRef.current !== null) {
            window.clearTimeout(closeTimerRef.current);
            closeTimerRef.current = null;
          }
        }}
        onPointerLeave={() => {
          if (!popoverState.pinned) {
            scheduleClose();
          }
        }}
      >
        <div className="gallery-progress-popover-header">
          <span className="gallery-progress-popover-headline">
            {t('gallery.completionStat', {
              completed: formatLocalizedNumber(stats.completed, locale),
              total: formatLocalizedNumber(stats.total, locale),
            })}
          </span>
          <span className="gallery-progress-popover-pct">
            {formatLocalizedNumber(roundedPct, locale)}%
          </span>
        </div>

        <div className="gallery-progress-popover-bar" aria-hidden="true">
          {completedPct > 0 && (
            <span
              className="gallery-progress-seg is-completed"
              style={{ width: `${Math.max(3, completedPct)}%` }}
            />
          )}
          {inProgressPct > 0 && (
            <span
              className="gallery-progress-seg is-in-progress"
              style={{ width: `${Math.max(3, inProgressPct)}%` }}
            />
          )}
        </div>

        <div className="gallery-progress-popover-rows">
          <button
            type="button"
            className={`gallery-progress-popover-row ${activeFilter === 'completed' ? 'active' : ''}`}
            onClick={() => handleRowFilter('completed')}
          >
            <span className="gallery-progress-row-label">
              <span className="gallery-progress-dot is-completed" aria-hidden="true" />
              <span>{t('gallery.statusCompleted')}</span>
            </span>
            <span className="gallery-progress-row-val">
              {formatLocalizedNumber(stats.completed, locale)}
            </span>
          </button>
          <button
            type="button"
            className={`gallery-progress-popover-row ${activeFilter === 'in_progress' ? 'active' : ''}`}
            onClick={() => handleRowFilter('in_progress')}
          >
            <span className="gallery-progress-row-label">
              <span className="gallery-progress-dot is-in-progress" aria-hidden="true" />
              <span>{t('gallery.statusInProgress')}</span>
            </span>
            <span className="gallery-progress-row-val">
              {formatLocalizedNumber(stats.inProgress, locale)}
            </span>
          </button>
          <button
            type="button"
            className={`gallery-progress-popover-row ${activeFilter === 'uncolored' ? 'active' : ''}`}
            onClick={() => handleRowFilter('uncolored')}
          >
            <span className="gallery-progress-row-label">
              <span className="gallery-progress-dot is-uncolored" aria-hidden="true" />
              <span>{t('gallery.filterUncolored')}</span>
            </span>
            <span className="gallery-progress-row-val">
              {formatLocalizedNumber(stats.uncolored, locale)}
            </span>
          </button>
        </div>
      </div>
    );

    const wrapped = popoverState.pinned ? (
      <div
        className="export-popover-backdrop"
        onPointerDown={(e) => {
          e.stopPropagation();
          closePopover();
        }}
      >
        {card}
      </div>
    ) : (
      card
    );

    return typeof document !== 'undefined' ? createPortal(wrapped, document.body) : wrapped;
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`gallery-progress-bar-btn ${popoverState ? 'is-open' : ''}`}
        aria-label={ariaLabel}
        aria-expanded={Boolean(popoverState)}
        aria-haspopup="dialog"
        onPointerEnter={(e) => {
          if (e.pointerType !== 'mouse') return;
          clearTimers();
          openTimerRef.current = window.setTimeout(() => {
            openTimerRef.current = null;
            const anchor = computeAnchor();
            if (!anchor) return;
            setPopoverState((prev) => (prev?.pinned ? prev : { anchor, pinned: false }));
          }, 90);
        }}
        onPointerLeave={(e) => {
          if (e.pointerType !== 'mouse') return;
          if (!popoverState?.pinned) {
            scheduleClose();
          }
        }}
        onClick={(e) => {
          e.stopPropagation();
          clearTimers();
          setPopoverState((prev) => {
            if (prev?.pinned) return null;
            const anchor = computeAnchor();
            return anchor ? { anchor, pinned: true } : null;
          });
        }}
      >
        <span className="gallery-progress-bar-track" aria-hidden="true">
          {completedPct > 0 && (
            <span
              className="gallery-progress-seg is-completed"
              style={{ width: `${Math.max(4, completedPct)}%` }}
            />
          )}
          {inProgressPct > 0 && (
            <span
              className="gallery-progress-seg is-in-progress"
              style={{ width: `${Math.max(4, inProgressPct)}%` }}
            />
          )}
        </span>
      </button>
      {renderPopover()}
    </>
  );
};
