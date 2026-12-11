import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ExternalLink, ImagePlus, Loader2, Pencil, X } from 'lucide-react';
import type { PopoverAnchor } from '../lib/nativeBridge';
import { readViewportRect } from '../lib/dockLayout';
import { useI18n } from '../lib/i18n';
import { computeAnchoredPopoverPosition } from '../lib/popoverPosition';
import { MAX_ARTWORK_TITLE_LENGTH, normalizeArtworkTitle } from '../lib/storage';
import type { ColoringSheet } from '../types/sheets';

export interface SheetInfoPopoverProps {
  sheet: ColoringSheet;
  categories: string[];
  anchor: PopoverAnchor;
  pinned: boolean;
  onClose: () => void;
  onPin?: () => void;
  onRename?: (sheet: ColoringSheet, nextTitle: string) => void | Promise<void>;
  onReplaceImage?: (sheet: ColoringSheet) => void;
  replacingImage?: boolean;
  onPointerEnterPopover?: () => void;
  onPointerLeavePopover?: () => void;
}

const POPOVER_WIDTH = 288;
const POPOVER_ESTIMATED_HEIGHT = 210;

const FIRST_PARTY_HOSTS = new Set([
  'colormesomething.com',
  'www.colormesomething.com',
  'coloring.squirrels.dk',
]);

export function parseHttpUrl(raw?: string): URL | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Returns true when `raw` points to an external source of truth (e.g. GitHub repo,
 * upstream catalog, or original artwork page) rather than our own first-party host.
 */
export function isExternalSourceUrl(raw?: string): boolean {
  const parsed = parseHttpUrl(raw);
  if (!parsed) return false;
  return !FIRST_PARTY_HOSTS.has(parsed.hostname.toLowerCase());
}

export function formatLinkHost(url: URL): string {
  const host = url.hostname.replace(/^www\./i, '');
  if (host === 'github.com') {
    const parts = url.pathname.split('/').filter(Boolean);
    if (parts.length >= 2) {
      return `${parts[0]}/${parts[1]}`;
    }
  }
  return host;
}

export const SheetInfoPopover: React.FC<SheetInfoPopoverProps> = ({
  sheet,
  categories,
  anchor,
  pinned,
  onClose,
  onPin,
  onRename,
  onReplaceImage,
  replacingImage = false,
  onPointerEnterPopover,
  onPointerLeavePopover,
}) => {
  const { t } = useI18n();
  const popoverRef = useRef<HTMLDivElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const [measuredHeight, setMeasuredHeight] = useState(POPOVER_ESTIMATED_HEIGHT);
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [draftTitle, setDraftTitle] = useState(sheet.title);

  const canRename = Boolean(onRename);

  useEffect(() => {
    setIsEditingTitle(false);
    setDraftTitle(sheet.title);
  }, [sheet.id, sheet.title]);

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
    setDraftTitle(sheet.title);
    setIsEditingTitle(true);
  };

  const commitTitleEdit = () => {
    if (!isEditingTitle) return;
    setIsEditingTitle(false);
    const nextTitle = normalizeArtworkTitle(draftTitle, sheet.title || 'Custom Page');
    setDraftTitle(nextTitle);
    if (nextTitle !== sheet.title) {
      void onRename?.(sheet, nextTitle);
    }
  };

  const cancelTitleEdit = () => {
    setIsEditingTitle(false);
    setDraftTitle(sheet.title);
  };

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
  }, [onClose, isEditingTitle, sheet.title]);

  useLayoutEffect(() => {
    const h = popoverRef.current?.offsetHeight;
    if (h && h > 0 && Math.abs(h - measuredHeight) > 2) {
      setMeasuredHeight(h);
    }
  }, [measuredHeight, sheet.id, Boolean(onReplaceImage)]);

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

  const licenseUrl = parseHttpUrl(sheet.licenseUrl);
  const externalSourceUrl = isExternalSourceUrl(sheet.sourceUrl)
    ? parseHttpUrl(sheet.sourceUrl)
    : isExternalSourceUrl(sheet.svgUrl)
      ? parseHttpUrl(sheet.svgUrl)
      : null;
  const originalSourceUrl =
    isExternalSourceUrl(sheet.originalSource) && sheet.originalSource !== sheet.sourceUrl
      ? parseHttpUrl(sheet.originalSource)
      : null;

  const cleanAuthor =
    sheet.author && sheet.author !== 'Custom Category' ? sheet.author.trim() : '';

  const card = (
    <div
      ref={popoverRef}
      className="ios-popover artwork-info-popover sheet-info-popover"
      role={pinned ? 'dialog' : 'tooltip'}
      aria-label={t('info.detailsFor', { title: sheet.title })}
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
                aria-label={t('info.pageTitleAria')}
                placeholder={sheet.title}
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
                aria-label={t('common.saveTitle')}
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
                    title={t('common.clickToRename')}
                  >
                    <h3 className="artwork-info-title">{sheet.title}</h3>
                  </button>
                  <button
                    type="button"
                    className="artwork-title-edit-btn"
                    onClick={startEditingTitle}
                    aria-label={t('info.renamePage')}
                    title={t('common.rename')}
                  >
                    <Pencil size={12} strokeWidth={2.2} />
                  </button>
                </>
              ) : (
                <h3 className="artwork-info-title">{sheet.title}</h3>
              )}
            </div>
          )}
        </div>
        {pinned && !isEditingTitle && (
          <button
            type="button"
            className="ios-close-circle"
            onClick={onClose}
            aria-label={t('info.closePageDetails')}
          >
            <X size={14} />
          </button>
        )}
      </div>

      <div className="artwork-info-section">
        <div className="artwork-info-row artwork-info-row-align-top">
          <span className="artwork-info-label">
            {categories.length > 1 ? t('info.categories') : t('info.category')}
          </span>
          <span className="sheet-info-pills">
            {categories.map((cat) => (
              <span key={cat} className="artwork-info-mode-pill">
                {cat}
              </span>
            ))}
          </span>
        </div>

        {sheet.license && (
          <div className="artwork-info-row">
            <span className="artwork-info-label">{t('info.license')}</span>
            {licenseUrl ? (
              <a
                href={licenseUrl.href}
                target="_blank"
                rel="noopener noreferrer"
                className="sheet-info-link"
              >
                <span>{sheet.license}</span>
                <ExternalLink size={12} aria-hidden="true" />
              </a>
            ) : (
              <span className="artwork-info-value">{sheet.license}</span>
            )}
          </div>
        )}

        {cleanAuthor && (
          <div className="artwork-info-row">
            <span className="artwork-info-label">{t('info.author')}</span>
            <span className="artwork-info-value">{cleanAuthor}</span>
          </div>
        )}
      </div>

      {(externalSourceUrl || originalSourceUrl) && (
        <div className="artwork-info-section">
          {externalSourceUrl && (
            <div className="artwork-info-row artwork-info-row-align-top">
              <span className="artwork-info-label">{t('info.source')}</span>
              <a
                href={externalSourceUrl.href}
                target="_blank"
                rel="noopener noreferrer"
                className="sheet-info-link"
                title={externalSourceUrl.href}
              >
                <span>{formatLinkHost(externalSourceUrl)}</span>
                <ExternalLink size={12} aria-hidden="true" />
              </a>
            </div>
          )}
          {originalSourceUrl && (
            <div className="artwork-info-row artwork-info-row-align-top">
              <span className="artwork-info-label">{t('info.original')}</span>
              <a
                href={originalSourceUrl.href}
                target="_blank"
                rel="noopener noreferrer"
                className="sheet-info-link"
                title={originalSourceUrl.href}
              >
                <span>{formatLinkHost(originalSourceUrl)}</span>
                <ExternalLink size={12} aria-hidden="true" />
              </a>
            </div>
          )}
        </div>
      )}
      {onReplaceImage && (
        <div className="artwork-info-section">
          <button
            type="button"
            className="sheet-info-replace-btn"
            disabled={replacingImage}
            onClick={() => {
              onPin?.();
              onReplaceImage(sheet);
            }}
          >
            {replacingImage ? (
              <Loader2 size={14} className="gallery-btn-spin" aria-hidden="true" />
            ) : (
              <ImagePlus size={14} aria-hidden="true" />
            )}
            <span>{replacingImage ? t('info.updatingImage') : t('info.replaceImage')}</span>
          </button>
        </div>
      )}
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
