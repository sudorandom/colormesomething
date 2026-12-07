import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Pencil, X } from 'lucide-react';
import type { PopoverAnchor } from '../lib/nativeBridge';
import { readViewportRect } from '../lib/dockLayout';
import { measureCompressedArtworkMetadataBytes } from '../lib/pngArtwork';
import { computeAnchoredPopoverPosition } from '../lib/popoverPosition';
import {
  countArtworkOps,
  MAX_ARTWORK_TITLE_LENGTH,
  normalizeArtworkTitle,
  type SavedArtworkListItem,
} from '../lib/storage';
import { getSheetById, isBlankSheetId } from '../types/sheets';

export interface ArtworkInfoPopoverProps {
  item: SavedArtworkListItem;
  anchor: PopoverAnchor;
  pinned: boolean;
  onClose: () => void;
  onPin?: () => void;
  onRename?: (artworkId: string, nextTitle: string) => void | Promise<void>;
  onPointerEnterPopover?: () => void;
  onPointerLeavePopover?: () => void;
}

const POPOVER_WIDTH = 288;
const POPOVER_ESTIMATED_HEIGHT = 276;

export function formatByteSize(bytes: number): string {
  const safe = Math.max(0, Math.round(bytes));
  if (safe < 1024) return `${safe} B`;
  if (safe < 1024 * 1024) return `${(safe / 1024).toFixed(1)} KB`;
  return `${(safe / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatRelativeTime(ms: bigint | number, nowMs = Date.now()): string {
  const value = typeof ms === 'bigint' ? Number(ms) : ms;
  if (!Number.isFinite(value) || value <= 0) return 'Unknown';
  const diffSec = Math.max(0, Math.floor((nowMs - value) / 1000));
  if (diffSec < 45) return 'Just now';
  if (diffSec < 3600) return `${Math.max(1, Math.floor(diffSec / 60))}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  const days = Math.floor(diffSec / 86400);
  if (days < 7) return `${days}d ago`;
  if (days < 30) return `${Math.floor(days / 7)}w ago`;
  if (days < 365) return `${Math.floor(days / 30)}mo ago`;
  return `${Math.floor(days / 365)}y ago`;
}

export function formatFullDateTime(ms: bigint | number): string {
  const value = typeof ms === 'bigint' ? Number(ms) : ms;
  if (!Number.isFinite(value) || value <= 0) return 'Unknown';
  try {
    return new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    }).format(new Date(value));
  } catch {
    return new Date(value).toLocaleString();
  }
}

function formatSharePercent(part: number, total: number): string {
  if (total <= 0) return '0%';
  const pct = (part / total) * 100;
  if (pct > 0 && pct < 1) return '<1%';
  return `${Math.round(pct)}%`;
}

export const ArtworkInfoPopover: React.FC<ArtworkInfoPopoverProps> = ({
  item,
  anchor,
  pinned,
  onClose,
  onPin,
  onRename,
  onPointerEnterPopover,
  onPointerLeavePopover,
}) => {
  const popoverRef = useRef<HTMLDivElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const [measuredHeight, setMeasuredHeight] = useState(POPOVER_ESTIMATED_HEIGHT);
  const [measuredMetadataBytes, setMeasuredMetadataBytes] = useState<number | null>(null);
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [draftTitle, setDraftTitle] = useState(item.artwork.sheetTitle);

  const { artwork } = item;
  const isBlank = !artwork.customSheetSvg && isBlankSheetId(artwork.sheetId);
  const canRename = Boolean(onRename);
  const defaultTitle = isBlank
    ? 'Blank Page'
    : getSheetById(artwork.sheetId)?.title || artwork.sheetTitle || 'Untitled Drawing';
  const modeLabel = isBlank ? 'Free Draw' : artwork.traceMode ? 'Trace' : 'Color';

  useEffect(() => {
    setIsEditingTitle(false);
    setDraftTitle(artwork.sheetTitle);
  }, [artwork.id, artwork.sheetTitle]);

  useEffect(() => {
    if (!isEditingTitle) return;
    const input = titleInputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [isEditingTitle]);

  const startEditingTitle = () => {
    if (!canRename) return;
    onPin?.();
    setDraftTitle(artwork.sheetTitle);
    setIsEditingTitle(true);
  };

  const commitTitleEdit = () => {
    if (!isEditingTitle) return;
    setIsEditingTitle(false);
    const nextTitle = normalizeArtworkTitle(draftTitle, defaultTitle);
    setDraftTitle(nextTitle);
    if (nextTitle !== artwork.sheetTitle) {
      void onRename?.(artwork.id, nextTitle);
    }
  };

  const cancelTitleEdit = () => {
    setIsEditingTitle(false);
    setDraftTitle(artwork.sheetTitle);
  };

  const { strokes, fills } = useMemo(() => countArtworkOps(artwork), [artwork]);
  const redoSteps = Math.max(0, artwork.operations.length - Math.min(artwork.cursor, artwork.operations.length));

  // Compute compressed metadata chunk size on demand when missing or journal has newer edits.
  useEffect(() => {
    let cancelled = false;
    setMeasuredMetadataBytes(null);
    if (item.metadataByteSize !== undefined && !item.needsPngSync) {
      return undefined;
    }
    void measureCompressedArtworkMetadataBytes(artwork)
      .then((bytes) => {
        if (!cancelled) setMeasuredMetadataBytes(bytes);
      })
      .catch(() => {
        // Fallback to existing estimate if CompressionStream is unavailable
      });
    return () => {
      cancelled = true;
    };
  }, [artwork, item.metadataByteSize, item.needsPngSync]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (isEditingTitle) {
          e.preventDefault();
          e.stopPropagation();
          cancelTitleEdit();
          return;
        }
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose, isEditingTitle, artwork.sheetTitle]);

  useLayoutEffect(() => {
    const h = popoverRef.current?.offsetHeight;
    if (h && h > 0 && Math.abs(h - measuredHeight) > 2) {
      setMeasuredHeight(h);
    }
  }, [measuredHeight, measuredMetadataBytes, item.artwork.id]);

  const vp = readViewportRect();
  const { left, top, width, transformOrigin } = computeAnchoredPopoverPosition({
    anchor,
    preferredWidth: POPOVER_WIDTH,
    minWidth: 248,
    height: measuredHeight,
    viewport: vp,
    margin: 12,
    offsetX: 10,
    offsetY: 10,
  });

  const metadataBytes = measuredMetadataBytes ?? item.metadataByteSize;
  const hasImageBreakdown = item.imageByteSize !== undefined && metadataBytes !== undefined;
  const totalBytes = hasImageBreakdown
    ? item.imageByteSize! + metadataBytes!
    : item.byteSize;
  const imagePct =
    hasImageBreakdown && totalBytes > 0 ? (item.imageByteSize! / totalBytes) * 100 : 0;
  const metaPct =
    hasImageBreakdown && totalBytes > 0 ? (metadataBytes! / totalBytes) * 100 : 0;

  const createdMs = artwork.createdAtMs || artwork.updatedAtMs;
  const updatedMs = artwork.updatedAtMs || artwork.createdAtMs;

  const card = (
    <div
      ref={popoverRef}
      className="ios-popover artwork-info-popover"
      role={pinned ? 'dialog' : 'tooltip'}
      aria-label={`Details for ${artwork.sheetTitle}`}
      style={{ left, top, width, transformOrigin }}
      onPointerDown={(e) => e.stopPropagation()}
      onPointerEnter={onPointerEnterPopover}
      onPointerLeave={onPointerLeavePopover}
    >
      <div className="artwork-info-header">
        <div className="artwork-info-heading">
          {isEditingTitle ? (
            <form
              className="artwork-title-edit-form"
              onSubmit={(e) => {
                e.preventDefault();
                commitTitleEdit();
              }}
            >
              <input
                ref={titleInputRef}
                type="text"
                className="artwork-title-input"
                value={draftTitle}
                maxLength={MAX_ARTWORK_TITLE_LENGTH}
                aria-label="Drawing title"
                placeholder={defaultTitle}
                onChange={(e) => setDraftTitle(e.target.value)}
                onBlur={commitTitleEdit}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    cancelTitleEdit();
                  }
                }}
              />
              <button
                type="submit"
                className="artwork-title-save-btn"
                aria-label="Save title"
                onMouseDown={(e) => e.preventDefault()}
              >
                <Check size={13} strokeWidth={2.4} />
              </button>
            </form>
          ) : (
            <div className="artwork-info-title-row">
              {canRename ? (
                <>
                  <button
                    type="button"
                    className="artwork-info-title-btn"
                    onClick={startEditingTitle}
                    title="Click to rename"
                  >
                    <h3 className="artwork-info-title">{artwork.sheetTitle}</h3>
                  </button>
                  <button
                    type="button"
                    className="artwork-title-edit-btn"
                    onClick={startEditingTitle}
                    aria-label="Rename drawing"
                    title="Rename"
                  >
                    <Pencil size={12} strokeWidth={2.2} />
                  </button>
                </>
              ) : (
                <h3 className="artwork-info-title">{artwork.sheetTitle}</h3>
              )}
              <span
                className={`artwork-info-mode-pill ${
                  !isBlank && artwork.traceMode ? 'is-trace' : isBlank ? 'is-blank' : ''
                }`}
              >
                {modeLabel}
              </span>
            </div>
          )}
        </div>
        {pinned && !isEditingTitle && (
          <button
            type="button"
            className="ios-close-circle"
            onClick={onClose}
            aria-label="Close drawing details"
          >
            <X size={14} />
          </button>
        )}
      </div>

      {/* Edits summary: strokes & fills */}
      <div className="artwork-info-stats">
        <div className="artwork-info-stat">
          <span className="artwork-info-stat-value">{strokes.toLocaleString()}</span>
          <span className="artwork-info-stat-label">
            Stroke{strokes === 1 ? '' : 's'}
          </span>
        </div>
        <div className="artwork-info-stat-divider" aria-hidden="true" />
        <div className="artwork-info-stat">
          <span className="artwork-info-stat-value">{fills.toLocaleString()}</span>
          <span className="artwork-info-stat-label">
            Fill{fills === 1 ? '' : 's'}
          </span>
        </div>
        {redoSteps > 0 && (
          <>
            <div className="artwork-info-stat-divider" aria-hidden="true" />
            <div className="artwork-info-stat">
              <span className="artwork-info-stat-value">{redoSteps.toLocaleString()}</span>
              <span className="artwork-info-stat-label">Redo</span>
            </div>
          </>
        )}
      </div>

      {/* Storage breakdown: full size = PNG image + compressed edit metadata */}
      <div className="artwork-info-section">
        <div className="artwork-info-row artwork-info-row-strong">
          <span className="artwork-info-label">Total size</span>
          <span className="artwork-info-value">
            {hasImageBreakdown
              ? formatByteSize(totalBytes)
              : metadataBytes !== undefined
                ? formatByteSize(metadataBytes)
                : formatByteSize(item.byteSize)}
          </span>
        </div>

        {hasImageBreakdown ? (
          <>
            <div className="artwork-size-bar" aria-hidden="true">
              <span
                className="artwork-size-bar-image"
                style={{ width: `${Math.max(item.imageByteSize! > 0 ? 4 : 0, imagePct)}%` }}
              />
              <span
                className="artwork-size-bar-meta"
                style={{ width: `${Math.max(metadataBytes! > 0 ? 4 : 0, metaPct)}%` }}
              />
            </div>
            <div className="artwork-info-subrows">
              <div className="artwork-info-row">
                <span className="artwork-info-legend">
                  <span className="artwork-size-dot is-image" aria-hidden="true" />
                  <span>Image (PNG)</span>
                </span>
                <span className="artwork-info-value">
                  {formatByteSize(item.imageByteSize!)}{' '}
                  <span className="artwork-info-muted">
                    ({formatSharePercent(item.imageByteSize!, totalBytes)})
                  </span>
                </span>
              </div>
              <div className="artwork-info-row">
                <span className="artwork-info-legend">
                  <span className="artwork-size-dot is-meta" aria-hidden="true" />
                  <span>Edit data (compressed)</span>
                </span>
                <span className="artwork-info-value">
                  {formatByteSize(metadataBytes!)}{' '}
                  <span className="artwork-info-muted">
                    ({formatSharePercent(metadataBytes!, totalBytes)})
                  </span>
                </span>
              </div>
            </div>
          </>
        ) : (
          <div className="artwork-info-subrows">
            <div className="artwork-info-row">
              <span className="artwork-info-label">Edit data (compressed)</span>
              <span className="artwork-info-value">
                {metadataBytes !== undefined ? formatByteSize(metadataBytes) : formatByteSize(item.byteSize)}
              </span>
            </div>
            <div className="artwork-info-row">
              <span className="artwork-info-label">Image (PNG)</span>
              <span className="artwork-info-muted">Pending save</span>
            </div>
          </div>
        )}
      </div>

      {/* Timestamps: last modified & created */}
      <div className="artwork-info-section">
        <div className="artwork-info-time-row">
          <span className="artwork-info-label">Modified</span>
          <span className="artwork-info-time-val">
            <span className="artwork-info-date">{formatFullDateTime(updatedMs)}</span>
            <span className="artwork-info-rel">{formatRelativeTime(updatedMs)}</span>
          </span>
        </div>
        <div className="artwork-info-time-row">
          <span className="artwork-info-label">Created</span>
          <span className="artwork-info-time-val">
            <span className="artwork-info-date">{formatFullDateTime(createdMs)}</span>
            <span className="artwork-info-rel">{formatRelativeTime(createdMs)}</span>
          </span>
        </div>
      </div>

      {/* Dimensions when known */}
      {item.imageWidth && item.imageHeight ? (
        <div className="artwork-info-section artwork-info-extras">
          <div className="artwork-info-row">
            <span className="artwork-info-label">Dimensions</span>
            <span className="artwork-info-value">
              {item.imageWidth} &times; {item.imageHeight} px
            </span>
          </div>
        </div>
      ) : null}
    </div>
  );

  const wrapped = pinned ? (
    <div
      className="export-popover-backdrop"
      onPointerDown={(e) => {
        e.stopPropagation();
        onClose();
      }}
    >
      {card}
    </div>
  ) : (
    card
  );

  return typeof document !== 'undefined' ? createPortal(wrapped, document.body) : wrapped;
};
