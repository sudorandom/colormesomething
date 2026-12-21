import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toBinary } from '@bufbuild/protobuf';
import {
  AlertTriangle,
  ArrowLeft,
  Binary,
  Check,
  CheckCircle2,
  ClipboardCopy,
  Code2,
  Download,
  FileCode2,
  FileImage,
  FileJson,
  Layers,
  ShieldAlert,
  Trash2,
  Upload,
} from 'lucide-react';
import { SheetLayerSchema } from '../gen/coloring/v1/artwork_pb';
import {
  buildFullInspectionReportJson,
  inspectImageBytes,
  serializeArtworkToJson,
  serializeSheetLayerToJson,
  type ImageInspectionReport,
  type PngChunkInfo,
} from '../lib/imageInspector';
import { stripArtworkFromPng } from '../lib/pngArtwork';
import { renderSheetLayerToSvg } from '../lib/sheetLayer';
import { useI18n } from '../lib/i18n';

export interface ImageInspectorViewProps {
  onBackToSettings: () => void;
  onClose: () => void;
}

type InspectorTab = 'summary' | 'json' | 'chunks' | 'hex';

const MAX_INLINE_JSON_CHARS = 120_000;

function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  const mb = kb / 1024;
  return `${mb < 10 ? mb.toFixed(2) : mb.toFixed(1)} MB`;
}

function formatPct(part: number, total: number): string {
  if (total <= 0) return '0%';
  const pct = (part / total) * 100;
  return pct < 1 && pct > 0 ? `${pct.toFixed(2)}%` : `${pct.toFixed(1)}%`;
}

function formatTimestamp(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  try {
    return new Date(ms).toISOString();
  } catch {
    return String(ms);
  }
}

function stripExt(name: string): string {
  return name.replace(/\.[^.]+$/, '') || 'file';
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const ImageInspectorView: React.FC<ImageInspectorViewProps> = ({
  onBackToSettings,
  onClose,
}) => {
  const { t } = useI18n();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rawBytes, setRawBytes] = useState<Uint8Array | null>(null);
  const [report, setReport] = useState<ImageInspectionReport | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<InspectorTab>('summary');
  const [jsonRawMode, setJsonRawMode] = useState(false);
  const [showFullJson, setShowFullJson] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [expandedChunkIdx, setExpandedChunkIdx] = useState<number | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    return () => {
      if (previewUrl && previewUrl.startsWith('blob:')) {
        URL.revokeObjectURL(previewUrl);
      }
    };
  }, [previewUrl]);

  const inspectFile = useCallback(async (file: File) => {
    setBusy(true);
    setError(null);
    setShowFullJson(false);
    setExpandedChunkIdx(null);
    try {
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      const nextReport = await inspectImageBytes(bytes, file.name, file.type);
      setRawBytes(bytes);
      setReport(nextReport);

      let nextPreview: string | null = null;
      if (
        nextReport.detectedFormat === 'PNG' ||
        nextReport.detectedFormat === 'JPEG' ||
        nextReport.detectedFormat === 'WebP' ||
        nextReport.detectedFormat === 'GIF' ||
        nextReport.detectedFormat === 'SVG'
      ) {
        const blobType =
          file.type ||
          (nextReport.detectedFormat === 'SVG'
            ? 'image/svg+xml'
            : `image/${nextReport.detectedFormat.toLowerCase()}`);
        nextPreview = URL.createObjectURL(new Blob([bytes], { type: blobType }));
      } else if (nextReport.standaloneSheetLayer) {
        const svg = renderSheetLayerToSvg(nextReport.standaloneSheetLayer.baseSheet);
        nextPreview = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
      }
      setPreviewUrl((prev) => {
        if (prev && prev.startsWith('blob:')) URL.revokeObjectURL(prev);
        return nextPreview;
      });

      if (nextReport.extractedArtwork || nextReport.standaloneSheetLayer) {
        setActiveTab('summary');
      } else if (nextReport.pngChunks.length > 0) {
        setActiveTab('chunks');
      } else if (nextReport.rawTextContent !== undefined) {
        setActiveTab('json');
      } else {
        setActiveTab('hex');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, []);

  // Allow pasting an image directly into the inspector
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const target = e.target;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        (target instanceof HTMLElement && target.isContentEditable)
      ) {
        return;
      }
      const items = e.clipboardData?.items;
      if (!items) return;
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.kind === 'file') {
          const f = item.getAsFile();
          if (f) {
            e.preventDefault();
            void inspectFile(f);
            return;
          }
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [inspectFile]);

  const jsonPayload = useMemo(() => {
    if (!report) return '';
    if (report.extractedArtwork) {
      const target = jsonRawMode
        ? report.extractedArtwork.rawArtwork
        : report.extractedArtwork.hydratedArtwork;
      return serializeArtworkToJson(target, true);
    }
    if (report.standaloneSheetLayer) {
      return serializeSheetLayerToJson(report.standaloneSheetLayer.baseSheet, true);
    }
    if (report.rawTextContent !== undefined) {
      return report.rawTextContent;
    }
    return buildFullInspectionReportJson(report, jsonRawMode);
  }, [report, jsonRawMode]);

  const isJsonTruncated = !showFullJson && jsonPayload.length > MAX_INLINE_JSON_CHARS;
  const displayedJson = isJsonTruncated
    ? `${jsonPayload.slice(0, MAX_INLINE_JSON_CHARS)}\n\n... (${(jsonPayload.length - MAX_INLINE_JSON_CHARS).toLocaleString()} more characters truncated in preview; use Copy or Download for the full payload)`
    : jsonPayload;

  const copyText = useCallback(async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedKey(null), 2200);
    } catch {
      setError('Could not copy to clipboard.');
    }
  }, []);

  const handleClear = useCallback(() => {
    setRawBytes(null);
    setReport(null);
    setError(null);
    setExpandedChunkIdx(null);
    setShowFullJson(false);
    setPreviewUrl((prev) => {
      if (prev && prev.startsWith('blob:')) URL.revokeObjectURL(prev);
      return null;
    });
    if (fileInputRef.current) fileInputRef.current.value = '';
  }, []);

  const handleDownloadArtworkJson = useCallback(() => {
    if (!report) return;
    const stem = stripExt(report.fileName);
    const suffix = jsonRawMode ? '-raw' : '';
    triggerDownload(
      new Blob([jsonPayload], { type: 'application/json;charset=utf-8' }),
      `${stem}${suffix}.json`,
    );
  }, [report, jsonPayload, jsonRawMode]);

  const handleDownloadFullReport = useCallback(() => {
    if (!report) return;
    const stem = stripExt(report.fileName);
    const fullJson = buildFullInspectionReportJson(report, jsonRawMode);
    triggerDownload(
      new Blob([fullJson], { type: 'application/json;charset=utf-8' }),
      `${stem}-inspection-report.json`,
    );
  }, [report, jsonRawMode]);

  const handleDownloadRawProtobuf = useCallback(() => {
    if (!report?.extractedArtwork) return;
    const stem = stripExt(report.fileName);
    const copy = new Uint8Array(report.extractedArtwork.rawProtobufBytes);
    triggerDownload(new Blob([copy], { type: 'application/octet-stream' }), `${stem}.pb`);
  }, [report]);

  const handleDownloadBaseSheet = useCallback(() => {
    if (!report) return;
    const stem = stripExt(report.fileName);
    const baseLayer =
      report.extractedArtwork?.summary.baseSheetSummary?.baseSheet ??
      report.standaloneSheetLayer?.baseSheet;
    if (baseLayer) {
      const pbBytes = new Uint8Array(toBinary(SheetLayerSchema, baseLayer));
      triggerDownload(new Blob([pbBytes], { type: 'application/octet-stream' }), `${stem}-base-sheet.pb`);
      return;
    }
    const svg = report.extractedArtwork?.hydratedArtwork.customSheetSvg;
    if (svg) {
      triggerDownload(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }), `${stem}-base-sheet.svg`);
    }
  }, [report]);

  const handleDownloadStrippedPng = useCallback(() => {
    if (!rawBytes || !report || report.detectedFormat !== 'PNG') return;
    try {
      const stripped = new Uint8Array(stripArtworkFromPng(rawBytes));
      const stem = stripExt(report.fileName);
      triggerDownload(new Blob([stripped], { type: 'image/png' }), `${stem}-image-only.png`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [rawBytes, report]);

  const artworkSummary = report?.extractedArtwork?.summary;
  const hasBaseSheet = Boolean(
    artworkSummary?.baseSheetSummary ||
      artworkSummary?.hasCustomSheetSvg ||
      report?.standaloneSheetLayer,
  );

  return (
    <div
      className="gallery-view settings-view inspector-view"
      role="region"
      aria-label={t('inspector.regionAria')}
    >
      <header className="gallery-header">
        <div className="gallery-header-inner">
          <div className="inspector-header-left">
            <button
              type="button"
              className="settings-action-btn inspector-back-btn"
              onClick={onBackToSettings}
            >
              <ArrowLeft size={14} aria-hidden="true" />
              <span>{t('settings.title')}</span>
            </button>
            <h1 className="gallery-title">{t('inspector.title')}</h1>
          </div>
          <div className="gallery-header-right">
            <button
              type="button"
              className="gallery-done-btn"
              onClick={onClose}
              aria-label={t('gallery.backToDrawing')}
            >
              {t('common.done')}
            </button>
          </div>
        </div>
      </header>

      <div className="gallery-body" tabIndex={-1}>
        <div className="gallery-inner settings-inner inspector-inner">
          {/* Upload / Dropzone */}
          <section className="settings-section">
            <div
              className={`inspector-dropzone ${dragging ? 'dragging' : ''} ${report ? 'compact' : ''}`}
              onDragEnter={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setDragging(true);
              }}
              onDragOver={(e) => {
                e.preventDefault();
                e.stopPropagation();
                e.dataTransfer.dropEffect = 'copy';
                setDragging(true);
              }}
              onDragLeave={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setDragging(false);
              }}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setDragging(false);
                const file = e.dataTransfer.files?.[0];
                if (file) void inspectFile(file);
              }}
            >
              <input
                ref={fileInputRef}
                type="file"
                className="inspector-file-input"
                accept=".png,.pb,.json,.svg,image/*"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void inspectFile(file);
                }}
              />
              <div className="inspector-dropzone-copy">
                <span className="inspector-dropzone-icon" aria-hidden="true">
                  <Upload size={20} />
                </span>
                <div>
                  <div className="inspector-dropzone-title">{t('inspector.dropTitle')}</div>
                  <div className="inspector-dropzone-sub">{t('inspector.dropSubtitle')}</div>
                </div>
              </div>
              <div className="inspector-dropzone-actions">
                <button
                  type="button"
                  className="settings-action-btn"
                  disabled={busy}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <FileImage size={14} aria-hidden="true" />
                  <span>{busy ? t('inspector.inspecting') : t('inspector.chooseFile')}</span>
                </button>
                {report && (
                  <button
                    type="button"
                    className="settings-action-btn"
                    onClick={handleClear}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                    <span>{t('inspector.clear')}</span>
                  </button>
                )}
              </div>
            </div>

            {error && (
              <div className="settings-status-banner warning" role="alert">
                <AlertTriangle size={15} aria-hidden="true" />
                <span>{error}</span>
              </div>
            )}
          </section>

          {report && (
            <>
              {/* Warnings */}
              {report.warnings.length > 0 && (
                <section className="settings-section">
                  <div className="settings-group-card inspector-warnings-card" role="alert">
                    {report.warnings.map((warn, idx) => (
                      <div key={idx} className="inspector-warning-row">
                        <ShieldAlert size={15} aria-hidden="true" />
                        <span>{warn}</span>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* Overview Card */}
              <section className="settings-section">
                <h2 className="settings-group-heading">{t('inspector.overviewHeading')}</h2>
                <div className="settings-group-card inspector-overview-card">
                  <div className="inspector-overview-top">
                    {previewUrl && (
                      <div className="inspector-preview-frame">
                        <img src={previewUrl} alt={report.fileName} className="inspector-preview-img" />
                      </div>
                    )}
                    <div className="inspector-meta-grid">
                      <div className="inspector-meta-item">
                        <span className="inspector-meta-label">File</span>
                        <span className="inspector-meta-value mono">{report.fileName}</span>
                      </div>
                      <div className="inspector-meta-item">
                        <span className="inspector-meta-label">Format</span>
                        <span className="inspector-meta-value">
                          {report.detectedFormat}
                          {report.extractedArtwork && (
                            <span className="inspector-badge success">
                              {report.extractedArtwork.encoding}
                            </span>
                          )}
                          {report.extractedArtwork?.isLegacyChunk && (
                            <span className="inspector-badge warning">legacy</span>
                          )}
                        </span>
                      </div>
                      <div className="inspector-meta-item">
                        <span className="inspector-meta-label">Total Size</span>
                        <span className="inspector-meta-value mono">
                          {formatByteSize(report.totalByteSize)} ({report.totalByteSize.toLocaleString()} B)
                        </span>
                      </div>
                      {report.ihdr && (
                        <div className="inspector-meta-item">
                          <span className="inspector-meta-label">PNG IHDR</span>
                          <span className="inspector-meta-value mono">
                            {report.ihdr.width}×{report.ihdr.height} · {report.ihdr.bitDepth}-bit{' '}
                            {report.ihdr.colorTypeLabel}
                          </span>
                        </div>
                      )}
                      {report.sha256Hex && (
                        <div className="inspector-meta-item inspector-meta-wide">
                          <span className="inspector-meta-label">SHA-256</span>
                          <span className="inspector-meta-value mono inspector-hash">
                            {report.sha256Hex}
                          </span>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Byte Breakdown Bar */}
                  {report.byteBreakdown && (
                    <div className="inspector-breakdown">
                      <div className="inspector-breakdown-bar" aria-hidden="true">
                        <div
                          className="inspector-bar-image"
                          style={{
                            width: `${(report.byteBreakdown.imageByteSize / Math.max(1, report.byteBreakdown.totalByteSize)) * 100}%`,
                          }}
                        />
                        <div
                          className="inspector-bar-meta"
                          style={{
                            width: `${(report.byteBreakdown.metadataByteSize / Math.max(1, report.byteBreakdown.totalByteSize)) * 100}%`,
                          }}
                        />
                      </div>
                      <div className="inspector-breakdown-legend">
                        <span>
                          <i className="inspector-dot image" />
                          Image data: <strong>{formatByteSize(report.byteBreakdown.imageByteSize)}</strong>{' '}
                          ({formatPct(report.byteBreakdown.imageByteSize, report.byteBreakdown.totalByteSize)})
                        </span>
                        <span>
                          <i className="inspector-dot meta" />
                          Embedded metadata:{' '}
                          <strong>{formatByteSize(report.byteBreakdown.metadataByteSize)}</strong>{' '}
                          ({formatPct(report.byteBreakdown.metadataByteSize, report.byteBreakdown.totalByteSize)})
                        </span>
                        {report.extractedArtwork && (
                          <span>
                            Uncompressed protobuf:{' '}
                            <strong>
                              {formatByteSize(report.extractedArtwork.uncompressedProtobufByteSize)}
                            </strong>
                          </span>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Quick Actions */}
                  <div className="inspector-action-bar">
                    <button
                      type="button"
                      className="settings-action-btn"
                      onClick={() => void copyText('json', jsonPayload)}
                    >
                      {copiedKey === 'json' ? <Check size={14} /> : <ClipboardCopy size={14} />}
                      <span>
                        {copiedKey === 'json' ? t('inspector.copied') : t('inspector.copyJson')}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="settings-action-btn"
                      onClick={handleDownloadArtworkJson}
                    >
                      <FileJson size={14} aria-hidden="true" />
                      <span>{t('inspector.downloadJson')}</span>
                    </button>
                    {report.extractedArtwork && (
                      <button
                        type="button"
                        className="settings-action-btn"
                        onClick={handleDownloadRawProtobuf}
                      >
                        <Binary size={14} aria-hidden="true" />
                        <span>{t('inspector.downloadPb')}</span>
                      </button>
                    )}
                    {hasBaseSheet && (
                      <button
                        type="button"
                        className="settings-action-btn"
                        onClick={handleDownloadBaseSheet}
                      >
                        <Layers size={14} aria-hidden="true" />
                        <span>{t('inspector.downloadBaseSheet')}</span>
                      </button>
                    )}
                    {report.detectedFormat === 'PNG' &&
                      (report.byteBreakdown?.metadataByteSize ?? 0) > 0 && (
                        <button
                          type="button"
                          className="settings-action-btn"
                          onClick={handleDownloadStrippedPng}
                        >
                          <Download size={14} aria-hidden="true" />
                          <span>{t('inspector.downloadStrippedPng')}</span>
                        </button>
                      )}
                    <button
                      type="button"
                      className="settings-action-btn"
                      onClick={handleDownloadFullReport}
                    >
                      <FileCode2 size={14} aria-hidden="true" />
                      <span>{t('inspector.downloadReport')}</span>
                    </button>
                  </div>
                </div>
              </section>

              {/* Detail Tabs */}
              <section className="settings-section">
                <div className="inspector-tabs" role="tablist">
                  {(artworkSummary || report.standaloneSheetLayer) && (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={activeTab === 'summary'}
                      className={`inspector-tab ${activeTab === 'summary' ? 'active' : ''}`}
                      onClick={() => setActiveTab('summary')}
                    >
                      <Layers size={14} aria-hidden="true" />
                      <span>{t('inspector.tabSummary')}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'json'}
                    className={`inspector-tab ${activeTab === 'json' ? 'active' : ''}`}
                    onClick={() => setActiveTab('json')}
                  >
                    <Code2 size={14} aria-hidden="true" />
                    <span>{t('inspector.tabRawJson')}</span>
                  </button>
                  {report.pngChunks.length > 0 && (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={activeTab === 'chunks'}
                      className={`inspector-tab ${activeTab === 'chunks' ? 'active' : ''}`}
                      onClick={() => setActiveTab('chunks')}
                    >
                      <FileImage size={14} aria-hidden="true" />
                      <span>
                        {t('inspector.tabPngChunks')} ({report.pngChunks.length})
                      </span>
                    </button>
                  )}
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'hex'}
                    className={`inspector-tab ${activeTab === 'hex' ? 'active' : ''}`}
                    onClick={() => setActiveTab('hex')}
                  >
                    <Binary size={14} aria-hidden="true" />
                    <span>{t('inspector.tabHex')}</span>
                  </button>
                </div>

                {/* Tab: Summary */}
                {activeTab === 'summary' && artworkSummary && (
                  <div className="settings-group-card inspector-panel">
                    <div className="inspector-kv-grid">
                      <div className="inspector-kv">
                        <span>Artwork ID</span>
                        <code className="mono">{artworkSummary.id || '—'}</code>
                      </div>
                      <div className="inspector-kv">
                        <span>Sheet ID</span>
                        <code className="mono">{artworkSummary.sheetId || '—'}</code>
                      </div>
                      <div className="inspector-kv">
                        <span>Title</span>
                        <span>{artworkSummary.sheetTitle || '—'}</span>
                      </div>
                      <div className="inspector-kv">
                        <span>Undo Cursor</span>
                        <code className="mono">
                          {artworkSummary.cursor.toLocaleString()} /{' '}
                          {artworkSummary.operationCount.toLocaleString()}
                        </code>
                      </div>
                      <div className="inspector-kv">
                        <span>Created</span>
                        <code className="mono">{formatTimestamp(artworkSummary.createdAtMs)}</code>
                      </div>
                      <div className="inspector-kv">
                        <span>Updated</span>
                        <code className="mono">{formatTimestamp(artworkSummary.updatedAtMs)}</code>
                      </div>
                      <div className="inspector-kv">
                        <span>Mode</span>
                        <span>{artworkSummary.traceMode ? 'Trace' : 'Color'}</span>
                      </div>
                      <div className="inspector-kv">
                        <span>Operations</span>
                        <code className="mono">
                          {artworkSummary.operationCount.toLocaleString()} total (
                          {artworkSummary.strokeCount.toLocaleString()} strokes,{' '}
                          {artworkSummary.fillCount.toLocaleString()} fills)
                        </code>
                      </div>
                      <div className="inspector-kv">
                        <span>Stroke Points</span>
                        <code className="mono">
                          {artworkSummary.totalPointCount.toLocaleString()} points (
                          {artworkSummary.packedStrokeCount.toLocaleString()} packed)
                        </code>
                      </div>
                      <div className="inspector-kv">
                        <span>Embedded Base Sheet</span>
                        <span>
                          {artworkSummary.baseSheetSummary
                            ? `Protobuf SheetLayer (${artworkSummary.baseSheetSummary.width}×${artworkSummary.baseSheetSummary.height}, ${artworkSummary.baseSheetSummary.operationCount} ops, ${formatByteSize(artworkSummary.baseSheetSummary.protobufByteSize)})`
                            : artworkSummary.hasCustomSheetSvg
                              ? `Legacy inline SVG (${formatByteSize(artworkSummary.customSheetSvgLength)})`
                              : 'None (built-in catalog sheet)'}
                        </span>
                      </div>
                    </div>

                    {artworkSummary.brushBreakdown.length > 0 && (
                      <div className="inspector-subblock">
                        <div className="inspector-subblock-title">Brushes Used</div>
                        <div className="inspector-pill-list">
                          {artworkSummary.brushBreakdown.map((b) => (
                            <span key={b.tool} className="inspector-pill mono">
                              {b.tool}: {b.count.toLocaleString()}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}

                    {artworkSummary.paletteColors.length > 0 && (
                      <div className="inspector-subblock">
                        <div className="inspector-subblock-title">Palette Colors</div>
                        <div className="inspector-swatch-list">
                          {artworkSummary.paletteColors.map((hex, i) => (
                            <span key={`${hex}-${i}`} className="inspector-swatch-chip mono">
                              <i className="inspector-swatch-dot" style={{ backgroundColor: hex }} />
                              {hex}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {activeTab === 'summary' && !artworkSummary && report.standaloneSheetLayer && (
                  <div className="settings-group-card inspector-panel">
                    <div className="inspector-kv-grid">
                      <div className="inspector-kv">
                        <span>Dimensions</span>
                        <code className="mono">
                          {report.standaloneSheetLayer.width}×{report.standaloneSheetLayer.height}
                        </code>
                      </div>
                      <div className="inspector-kv">
                        <span>Operations</span>
                        <code className="mono">
                          {report.standaloneSheetLayer.operationCount.toLocaleString()} (
                          {report.standaloneSheetLayer.contourCount} contours,{' '}
                          {report.standaloneSheetLayer.strokeCount} strokes,{' '}
                          {report.standaloneSheetLayer.fillCount} fills)
                        </code>
                      </div>
                      <div className="inspector-kv">
                        <span>Protobuf Size</span>
                        <code className="mono">
                          {formatByteSize(report.standaloneSheetLayer.protobufByteSize)}
                        </code>
                      </div>
                    </div>
                  </div>
                )}

                {/* Tab: Raw JSON */}
                {activeTab === 'json' && (
                  <div className="settings-group-card inspector-panel">
                    <div className="inspector-code-toolbar">
                      <div className="inspector-code-meta mono">
                        {formatByteSize(jsonPayload.length)} · {jsonPayload.split('\n').length.toLocaleString()} lines
                      </div>
                      <div className="inspector-code-controls">
                        {report.extractedArtwork && (
                          <label className="inspector-checkbox">
                            <input
                              type="checkbox"
                              checked={jsonRawMode}
                              onChange={(e) => {
                                setJsonRawMode(e.target.checked);
                                setShowFullJson(false);
                              }}
                            />
                            <span>{t('inspector.keepPackedPoints')}</span>
                          </label>
                        )}
                        {isJsonTruncated && (
                          <button
                            type="button"
                            className="settings-action-btn"
                            onClick={() => setShowFullJson(true)}
                          >
                            {t('inspector.showFullJson')}
                          </button>
                        )}
                      </div>
                    </div>
                    <pre className="inspector-code-block mono">{displayedJson}</pre>
                  </div>
                )}

                {/* Tab: PNG Chunks */}
                {activeTab === 'chunks' && (
                  <div className="settings-group-card inspector-panel inspector-chunks-panel">
                    <div className="inspector-table-wrap">
                      <table className="inspector-chunks-table mono">
                        <thead>
                          <tr>
                            <th>#</th>
                            <th>Type</th>
                            <th>Offset</th>
                            <th>Data</th>
                            <th>Total</th>
                            <th>CRC32</th>
                            <th>Details</th>
                          </tr>
                        </thead>
                        <tbody>
                          {report.pngChunks.map((chunk: PngChunkInfo) => {
                            const hasText = Boolean(chunk.rawText);
                            const expanded = expandedChunkIdx === chunk.index;
                            return (
                              <React.Fragment key={chunk.index}>
                                <tr className={chunk.isArtworkChunk ? 'is-artwork' : ''}>
                                  <td>{chunk.index}</td>
                                  <td>
                                    <span className="inspector-chunk-type">{chunk.type}</span>
                                  </td>
                                  <td>0x{chunk.offset.toString(16)}</td>
                                  <td>{chunk.dataLength.toLocaleString()} B</td>
                                  <td>{chunk.totalLength.toLocaleString()} B</td>
                                  <td>
                                    <span
                                      className={`inspector-crc ${chunk.crcValid ? 'valid' : 'invalid'}`}
                                      title={
                                        chunk.crcValid
                                          ? 'Valid CRC32'
                                          : `Expected ${chunk.computedCrcHex}`
                                      }
                                    >
                                      {chunk.crcValid ? (
                                        <CheckCircle2 size={12} aria-hidden="true" />
                                      ) : (
                                        <AlertTriangle size={12} aria-hidden="true" />
                                      )}
                                      {chunk.crcHex}
                                    </span>
                                  </td>
                                  <td className="inspector-chunk-details">
                                    <span>{chunk.summary || '—'}</span>
                                    {hasText && (
                                      <button
                                        type="button"
                                        className="inspector-inline-link"
                                        onClick={() =>
                                          setExpandedChunkIdx(expanded ? null : chunk.index)
                                        }
                                      >
                                        {expanded ? 'Hide text' : 'View text'}
                                      </button>
                                    )}
                                  </td>
                                </tr>
                                {expanded && chunk.rawText && (
                                  <tr className="inspector-chunk-expanded-row">
                                    <td colSpan={7}>
                                      <pre className="inspector-chunk-text">
                                        {chunk.rawText.length > 20_000
                                          ? `${chunk.rawText.slice(0, 20_000)}\n... (${(chunk.rawText.length - 20_000).toLocaleString()} more chars)`
                                          : chunk.rawText}
                                      </pre>
                                    </td>
                                  </tr>
                                )}
                              </React.Fragment>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {/* Tab: Hex Header */}
                {activeTab === 'hex' && (
                  <div className="settings-group-card inspector-panel">
                    <div className="inspector-code-toolbar">
                      <div className="inspector-code-meta mono">
                        First {Math.min(256, report.totalByteSize)} of{' '}
                        {report.totalByteSize.toLocaleString()} bytes
                      </div>
                    </div>
                    <pre className="inspector-code-block mono">{report.hexPreview}</pre>
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

export default ImageInspectorView;
