import React, { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ExternalLink, RotateCcw } from 'lucide-react';
import type { SavedArtwork } from '../gen/coloring/v1/artwork_pb';
import { formatLocalizedNumber, useI18n } from '../lib/i18n';
import { measureCompressedArtworkMetadataBytes } from '../lib/pngArtwork';
import { countArtworkOps, type SavedArtworkListItem } from '../lib/storage';
import type { ColoringSheet } from '../types/sheets';
import {
  formatByteSize,
  formatFullDateTime,
  formatRelativeTime,
} from './ArtworkInfoPopover';
import {
  formatLinkHost,
  isExternalSourceUrl,
  parseHttpUrl,
} from './SheetInfoPopover';

export interface CanvasInfoDetailsProps {
  artwork: SavedArtwork;
  savedItem?: SavedArtworkListItem;
  sheet?: ColoringSheet;
  categoryLabel?: string;
  isBlankPage: boolean;
  expanded: boolean;
  onToggleExpanded: () => void;
  onRegenerateCanvas?: () => void;
}

function formatSharePercent(part: number, total: number): string {
  if (total <= 0) return '0%';
  const pct = (part / total) * 100;
  if (pct > 0 && pct < 1) return '<1%';
  return `${Math.round(pct)}%`;
}

export const CanvasInfoDetails: React.FC<CanvasInfoDetailsProps> = ({
  artwork,
  savedItem,
  sheet,
  categoryLabel,
  isBlankPage,
  expanded,
  onToggleExpanded,
  onRegenerateCanvas,
}) => {
  const { t, tPlural, locale } = useI18n();
  const [measuredMetaBytes, setMeasuredMetaBytes] = useState<number | null>(null);

  const { strokes, fills } = useMemo(() => countArtworkOps(artwork), [artwork]);
  const activeOpsCount = Math.max(0, Math.min(artwork.cursor, artwork.operations.length));
  const redoSteps = Math.max(
    0,
    artwork.operations.length - activeOpsCount,
  );

  // Measure compressed metadata size whenever details are expanded and edits change.
  useEffect(() => {
    if (!expanded) return undefined;
    let cancelled = false;
    void measureCompressedArtworkMetadataBytes(artwork)
      .then((bytes) => {
        if (!cancelled) setMeasuredMetaBytes(bytes);
      })
      .catch(() => {
        // Keep previous estimate if compression stream is unavailable
      });
    return () => {
      cancelled = true;
    };
  }, [expanded, artwork]);

  const metadataBytes = measuredMetaBytes ?? savedItem?.metadataByteSize;
  const imageBytes = savedItem?.imageByteSize;
  const hasImageBreakdown = imageBytes !== undefined && metadataBytes !== undefined;
  const totalBytes = hasImageBreakdown
    ? imageBytes + metadataBytes
    : metadataBytes ?? savedItem?.byteSize;
  const imagePct =
    hasImageBreakdown && totalBytes && totalBytes > 0 ? (imageBytes / totalBytes) * 100 : 0;
  const metaPct =
    hasImageBreakdown && totalBytes && totalBytes > 0 ? (metadataBytes / totalBytes) * 100 : 0;

  const createdMs = artwork.createdAtMs || artwork.updatedAtMs;
  const updatedMs = artwork.updatedAtMs || artwork.createdAtMs;

  const licenseUrl = sheet ? parseHttpUrl(sheet.licenseUrl) : null;
  const externalSourceUrl = sheet
    ? isExternalSourceUrl(sheet.sourceUrl)
      ? parseHttpUrl(sheet.sourceUrl)
      : isExternalSourceUrl(sheet.svgUrl)
        ? parseHttpUrl(sheet.svgUrl)
        : null
    : null;
  const originalSourceUrl =
    sheet && isExternalSourceUrl(sheet.originalSource) && sheet.originalSource !== sheet.sourceUrl
      ? parseHttpUrl(sheet.originalSource)
      : null;
  const cleanAuthor =
    sheet?.author && sheet.author !== 'Custom Category' ? sheet.author.trim() : '';

  return (
    <div className="canvas-info-details">
      <button
        type="button"
        className={`canvas-info-details-toggle ${expanded ? 'open' : ''}`}
        onClick={onToggleExpanded}
        aria-expanded={expanded}
      >
        <span>{t('info.details')}</span>
        <ChevronDown size={14} strokeWidth={2.2} aria-hidden="true" />
      </button>

      <div className={`canvas-info-details-collapse ${expanded ? 'open' : ''}`}>
        <div className="canvas-info-details-inner">
          {/* Live drawing stats */}
          <div className="artwork-info-stats">
            <div className="artwork-info-stat">
              <span className="artwork-info-stat-value">{formatLocalizedNumber(strokes, locale)}</span>
              <span className="artwork-info-stat-label">{tPlural('info.stroke', strokes)}</span>
            </div>
            <div className="artwork-info-stat-divider" aria-hidden="true" />
            <div className="artwork-info-stat">
              <span className="artwork-info-stat-value">{formatLocalizedNumber(fills, locale)}</span>
              <span className="artwork-info-stat-label">{tPlural('info.fill', fills)}</span>
            </div>
            {redoSteps > 0 && (
              <>
                <div className="artwork-info-stat-divider" aria-hidden="true" />
                <div className="artwork-info-stat">
                  <span className="artwork-info-stat-value">{formatLocalizedNumber(redoSteps, locale)}</span>
                  <span className="artwork-info-stat-label">{t('info.redo')}</span>
                </div>
              </>
            )}
          </div>

          {/* Storage breakdown */}
          {totalBytes !== undefined && (
            <div className="artwork-info-section">
              {hasImageBreakdown ? (
                <>
                  <div className="artwork-info-row artwork-info-row-strong">
                    <span className="artwork-info-label">{t('info.totalSize')}</span>
                    <span className="artwork-info-value">{formatByteSize(totalBytes)}</span>
                  </div>
                  <div className="artwork-size-bar" aria-hidden="true">
                    <span
                      className="artwork-size-bar-image"
                      style={{ width: `${Math.max(imageBytes > 0 ? 4 : 0, imagePct)}%` }}
                    />
                    <span
                      className="artwork-size-bar-meta"
                      style={{ width: `${Math.max(metadataBytes > 0 ? 4 : 0, metaPct)}%` }}
                    />
                  </div>
                  <div className="artwork-info-subrows">
                    <div className="artwork-info-row">
                      <span className="artwork-info-legend">
                        <span className="artwork-size-dot is-image" aria-hidden="true" />
                        <span>{t('info.imagePng')}</span>
                      </span>
                      <span className="artwork-info-value">
                        {formatByteSize(imageBytes)}{' '}
                        <span className="artwork-info-muted">
                          ({formatSharePercent(imageBytes, totalBytes)})
                        </span>
                      </span>
                    </div>
                    <div className="artwork-info-row">
                      <span className="artwork-info-legend">
                        <span className="artwork-size-dot is-meta" aria-hidden="true" />
                        <span>{t('info.editData')}</span>
                      </span>
                      <span className="artwork-info-value">
                        {formatByteSize(metadataBytes)}{' '}
                        <span className="artwork-info-muted">
                          ({formatSharePercent(metadataBytes, totalBytes)})
                        </span>
                      </span>
                    </div>
                  </div>
                </>
              ) : (
                <div className="artwork-info-row">
                  <span className="artwork-info-label">{t('info.editDataCompressed')}</span>
                  <span className="artwork-info-value">{formatByteSize(totalBytes)}</span>
                </div>
              )}
            </div>
          )}

          {/* Timestamps */}
          {(Number(updatedMs) > 0 || Number(createdMs) > 0) && (
            <div className="artwork-info-section">
              <div className="artwork-info-time-row">
                <span className="artwork-info-label">{t('info.modified')}</span>
                <span className="artwork-info-time-val">
                  <span className="artwork-info-date">{formatFullDateTime(updatedMs)}</span>
                  <span className="artwork-info-rel">{formatRelativeTime(updatedMs)}</span>
                </span>
              </div>
              <div className="artwork-info-time-row">
                <span className="artwork-info-label">{t('info.created')}</span>
                <span className="artwork-info-time-val">
                  <span className="artwork-info-date">{formatFullDateTime(createdMs)}</span>
                  <span className="artwork-info-rel">{formatRelativeTime(createdMs)}</span>
                </span>
              </div>
            </div>
          )}

          {/* Template metadata */}
          {!isBlankPage && sheet && (
            <div className="artwork-info-section">
              {categoryLabel && (
                <div className="artwork-info-row artwork-info-row-align-top">
                  <span className="artwork-info-label">{t('info.category')}</span>
                  <span className="artwork-info-mode-pill">{categoryLabel}</span>
                </div>
              )}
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

          {onRegenerateCanvas && (
            <div className="artwork-info-section">
              <button
                type="button"
                className="canvas-info-action-btn"
                disabled={activeOpsCount === 0}
                onClick={onRegenerateCanvas}
                title={t('info.reRenderTitle')}
              >
                <RotateCcw size={13} strokeWidth={2.1} aria-hidden="true" />
                <span>{t('info.reRender')}</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
