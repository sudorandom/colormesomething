import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ExternalLink, X } from 'lucide-react';
import type { PopoverAnchor } from '../lib/nativeBridge';
import { readViewportRect } from '../lib/dockLayout';
import { computeAnchoredPopoverPosition } from '../lib/popoverPosition';
import type { ColoringSheet } from '../types/sheets';

export interface SheetInfoPopoverProps {
  sheet: ColoringSheet;
  categories: string[];
  anchor: PopoverAnchor;
  pinned: boolean;
  onClose: () => void;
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
  onPointerEnterPopover,
  onPointerLeavePopover,
}) => {
  const popoverRef = useRef<HTMLDivElement>(null);
  const [measuredHeight, setMeasuredHeight] = useState(POPOVER_ESTIMATED_HEIGHT);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  useLayoutEffect(() => {
    const h = popoverRef.current?.offsetHeight;
    if (h && h > 0 && Math.abs(h - measuredHeight) > 2) {
      setMeasuredHeight(h);
    }
  }, [measuredHeight, sheet.id]);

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
      aria-label={`Details for ${sheet.title}`}
      style={{ left, top, width, transformOrigin }}
      onPointerDown={(e) => e.stopPropagation()}
      onPointerEnter={onPointerEnterPopover}
      onPointerLeave={onPointerLeavePopover}
    >
      <div className="artwork-info-header">
        <div className="artwork-info-heading">
          <h3 className="artwork-info-title">{sheet.title}</h3>
        </div>
        {pinned && (
          <button
            type="button"
            className="ios-close-circle"
            onClick={onClose}
            aria-label="Close page details"
          >
            <X size={14} />
          </button>
        )}
      </div>

      <div className="artwork-info-section">
        <div className="artwork-info-row artwork-info-row-align-top">
          <span className="artwork-info-label">
            {categories.length > 1 ? 'Categories' : 'Category'}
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
            <span className="artwork-info-label">License</span>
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
            <span className="artwork-info-label">Author</span>
            <span className="artwork-info-value">{cleanAuthor}</span>
          </div>
        )}
      </div>

      {(externalSourceUrl || originalSourceUrl) && (
        <div className="artwork-info-section">
          {externalSourceUrl && (
            <div className="artwork-info-row artwork-info-row-align-top">
              <span className="artwork-info-label">Source</span>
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
              <span className="artwork-info-label">Original</span>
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
