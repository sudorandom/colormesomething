import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toBinary } from '@bufbuild/protobuf';
import {
  AlertTriangle,
  ArrowLeft,
  Binary,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardCopy,
  Code2,
  Download,
  FileCode2,
  FileImage,
  FileJson,
  Layers,
  PenTool,
  Search,
  ShieldAlert,
  Trash2,
  Upload,
} from 'lucide-react';
import { SheetLayerSchema } from '../gen/coloring/v1/artwork_pb';
import {
  buildFullInspectionReportJson,
  decodeSheetLayerSummary,
  inspectImageBytes,
  serializeArtworkToJson,
  serializeOperationToJson,
  serializeSheetLayerToJson,
  type BaseSheetInspectionSummary,
  type ImageInspectionReport,
  type NormalizedBounds,
  type OperationInspectionDetail,
  type PngChunkInfo,
} from '../lib/imageInspector';
import { stripArtworkFromPng } from '../lib/pngArtwork';
import { isCompiledSheetUrl, renderSheetLayerToSvg } from '../lib/sheetLayer';
import { getSheetById } from '../types/sheets';
import { useI18n } from '../lib/i18n';

export interface ImageInspectorViewProps {
  onBackToSettings: () => void;
  onClose: () => void;
}

type InspectorTab = 'summary' | 'user-ops' | 'template-ops' | 'json' | 'chunks' | 'hex';
type OpKindFilter = 'all' | 'stroke' | 'fill' | 'contour' | 'corrupt';
type OpSortMode = 'order' | 'bytes' | 'points';

const MAX_INLINE_JSON_CHARS = 120_000;
const OPS_PAGE_SIZE = 100;
const MAX_INLINE_POINTS = 200;

function formatBounds(b?: NormalizedBounds): string {
  if (!b) return '—';
  return `(${b.minX.toFixed(3)}, ${b.minY.toFixed(3)}) → (${b.maxX.toFixed(3)}, ${b.maxY.toFixed(3)})`;
}

function formatNum(n: number | undefined, digits = 3): string {
  if (n === undefined || !Number.isFinite(n)) return '—';
  return n.toFixed(digits);
}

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

interface OperationListPanelProps {
  operations: readonly OperationInspectionDetail[];
  sourceLabel?: string;
  emptyMessage: string;
  showActiveStatus?: boolean;
  onCopyText: (key: string, text: string) => void;
  copiedKey: string | null;
}

const OperationListPanel: React.FC<OperationListPanelProps> = ({
  operations,
  sourceLabel,
  emptyMessage,
  showActiveStatus = false,
  onCopyText,
  copiedKey,
}) => {
  const [kindFilter, setKindFilter] = useState<OpKindFilter>('all');
  const [sortMode, setSortMode] = useState<OpSortMode>('order');
  const [query, setQuery] = useState('');
  const [visibleLimit, setVisibleLimit] = useState(OPS_PAGE_SIZE);
  const [expandedIndex, setExpandedIndex] = useState<number | null>(null);
  const [showRawOpJson, setShowRawOpJson] = useState(false);

  const counts = useMemo(() => {
    let strokes = 0;
    let fills = 0;
    let contours = 0;
    let corrupt = 0;
    let totalBytes = 0;
    let totalPts = 0;
    for (const op of operations) {
      totalBytes += op.encodedByteSize;
      if (op.corruptError) corrupt++;
      if (op.kind === 'stroke') {
        strokes++;
        totalPts += op.pointCount ?? 0;
      } else if (op.kind === 'fill') {
        fills++;
      } else if (op.kind === 'contour') {
        contours++;
        totalPts += op.totalVertexCount ?? op.pointCount ?? 0;
      }
    }
    return { strokes, fills, contours, corrupt, totalBytes, totalPts };
  }, [operations]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = operations.filter((op) => {
      if (kindFilter === 'corrupt') {
        if (!op.corruptError) return false;
      } else if (kindFilter !== 'all' && op.kind !== kindFilter) {
        return false;
      }
      if (!q) return true;
      return (
        String(op.index).includes(q) ||
        op.id.toLowerCase().includes(q) ||
        op.kind.includes(q) ||
        (op.tool && op.tool.toLowerCase().includes(q)) ||
        op.color.toLowerCase().includes(q) ||
        (op.layerMode && op.layerMode.includes(q)) ||
        (op.corruptError && op.corruptError.toLowerCase().includes(q))
      );
    });
    if (sortMode === 'order') return list;
    const copy = [...list];
    if (sortMode === 'bytes') {
      copy.sort((a, b) => b.encodedByteSize - a.encodedByteSize);
    } else if (sortMode === 'points') {
      copy.sort(
        (a, b) =>
          (b.pointCount ?? b.totalVertexCount ?? 0) - (a.pointCount ?? a.totalVertexCount ?? 0),
      );
    }
    return copy;
  }, [operations, kindFilter, query, sortMode]);

  const visibleOps = filtered.slice(0, visibleLimit);

  if (operations.length === 0) {
    return (
      <div className="settings-group-card inspector-panel">
        {sourceLabel && <div className="inspector-ops-source mono">{sourceLabel}</div>}
        <div className="inspector-empty-msg">{emptyMessage}</div>
      </div>
    );
  }

  return (
    <div className="settings-group-card inspector-panel inspector-chunks-panel">
      <div className="inspector-ops-header">
        <div className="inspector-ops-stats mono">
          {sourceLabel && <span className="inspector-badge info">{sourceLabel}</span>}
          <span>{operations.length.toLocaleString()} items</span>
          {counts.contours > 0 && <span>{counts.contours.toLocaleString()} loops</span>}
          {counts.strokes > 0 && <span>{counts.strokes.toLocaleString()} strokes</span>}
          {counts.fills > 0 && <span>{counts.fills.toLocaleString()} fills</span>}
          {counts.corrupt > 0 && (
            <span className="inspector-badge warning">{counts.corrupt} corrupt</span>
          )}
          <span>{counts.totalPts.toLocaleString()} pts</span>
          <span>{formatByteSize(counts.totalBytes)} raw pb</span>
        </div>

        <div className="inspector-ops-controls">
          <div className="inspector-filter-pills" role="group" aria-label="Filter operations">
            <button
              type="button"
              className={`inspector-filter-pill ${kindFilter === 'all' ? 'active' : ''}`}
              onClick={() => setKindFilter('all')}
            >
              All
            </button>
            {counts.contours > 0 && (
              <button
                type="button"
                className={`inspector-filter-pill ${kindFilter === 'contour' ? 'active' : ''}`}
                onClick={() => setKindFilter('contour')}
              >
                Loops ({counts.contours})
              </button>
            )}
            {counts.strokes > 0 && (
              <button
                type="button"
                className={`inspector-filter-pill ${kindFilter === 'stroke' ? 'active' : ''}`}
                onClick={() => setKindFilter('stroke')}
              >
                Strokes ({counts.strokes})
              </button>
            )}
            {counts.fills > 0 && (
              <button
                type="button"
                className={`inspector-filter-pill ${kindFilter === 'fill' ? 'active' : ''}`}
                onClick={() => setKindFilter('fill')}
              >
                Fills ({counts.fills})
              </button>
            )}
            {counts.corrupt > 0 && (
              <button
                type="button"
                className={`inspector-filter-pill ${kindFilter === 'corrupt' ? 'active' : ''}`}
                onClick={() => setKindFilter('corrupt')}
              >
                Corrupt ({counts.corrupt})
              </button>
            )}
          </div>

          <div className="inspector-ops-search-row">
            <label className="inspector-search-box">
              <Search size={13} aria-hidden="true" />
              <input
                type="text"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setVisibleLimit(OPS_PAGE_SIZE);
                }}
                placeholder="Filter by tool, hex, id..."
              />
            </label>
            <select
              className="settings-select inspector-sort-select"
              value={sortMode}
              onChange={(e) => setSortMode(e.target.value as OpSortMode)}
              aria-label="Sort operations"
            >
              <option value="order">Order (#)</option>
              <option value="bytes">Largest bytes</option>
              <option value="points">Most points</option>
            </select>
          </div>
        </div>
      </div>

      {/* Responsive no-horizontal-scroll list unified across User Strokes & Template Base */}
      <div className="inspector-op-list mono">
        <div className="inspector-op-list-head" aria-hidden="true">
          <span>#</span>
          <span>Kind / Color</span>
          <span>Style</span>
          <span>Points / Coords</span>
          <span>Bytes</span>
          <span></span>
        </div>

        {visibleOps.map((op) => {
          const expanded = expandedIndex === op.index;
          const copyKey = `op-${op.index}-${showRawOpJson ? 'raw' : 'hyd'}`;
          const ptList = op.kind === 'stroke' ? op.points : op.kind === 'contour' ? op.loopPoints : undefined;

          return (
            <div
              key={`${op.index}-${op.id}`}
              className={`inspector-op-item ${expanded ? 'is-expanded' : ''} ${
                showActiveStatus && !op.active ? 'is-undone' : ''
              } ${op.corruptError ? 'is-corrupt' : ''}`}
            >
              <button
                type="button"
                className="inspector-op-item-row"
                aria-expanded={expanded}
                onClick={() => {
                  setExpandedIndex(expanded ? null : op.index);
                  setShowRawOpJson(false);
                }}
              >
                <span className="inspector-op-idx">{op.index}</span>

                <span className="inspector-op-primary">
                  <span className={`inspector-op-kind kind-${op.kind}`}>
                    {op.kind === 'stroke'
                      ? op.tool || 'STROKE'
                      : op.kind === 'contour'
                        ? 'CONTOUR'
                        : op.kind.toUpperCase()}
                  </span>
                  <span className="inspector-op-color">
                    <i
                      className="inspector-swatch-dot"
                      style={{ backgroundColor: op.color || '#000000' }}
                    />
                    {op.color || '—'}
                  </span>
                  <span className="inspector-op-flags">
                    {op.kind === 'stroke' && op.layerMode && (
                      <span className="inspector-flag">{op.layerMode}</span>
                    )}
                    {op.isPacked && <span className="inspector-flag packed">packed</span>}
                    {op.kind === 'fill' && op.dynamicBoundary && (
                      <span className="inspector-flag">dynamic</span>
                    )}
                    {showActiveStatus && !op.active && (
                      <span className="inspector-flag undone">undone</span>
                    )}
                    {op.corruptError && <span className="inspector-flag corrupt">corrupt</span>}
                  </span>
                </span>

                <span className="inspector-op-style">
                  {op.kind === 'stroke'
                    ? `sz ${formatNum(op.size, 4)} · α ${formatNum(op.opacity, 2)}`
                    : op.kind === 'contour'
                      ? `${op.smoothCurves ? 'smooth' : 'poly'} · α ${formatNum(op.opacity, 2)}`
                      : `α ${formatNum(op.opacity, 2)}`}
                </span>

                <span className="inspector-op-pts">
                  {op.kind === 'stroke' || op.kind === 'contour'
                    ? `${(op.pointCount ?? op.totalVertexCount ?? 0).toLocaleString()} pts · len ${formatNum(op.pathLength, 3)}`
                    : op.kind === 'fill'
                      ? `(${formatNum(op.fillX, 4)}, ${formatNum(op.fillY, 4)})`
                      : '—'}
                </span>

                <span className="inspector-op-bytes">{op.encodedByteSize.toLocaleString()} B</span>

                <span className="inspector-expand-chevron" aria-hidden="true">
                  {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                </span>
              </button>

              {expanded && (
                <div className="inspector-op-drawer">
                  {op.corruptError && (
                    <div className="inspector-op-error-banner" role="alert">
                      <AlertTriangle size={14} aria-hidden="true" />
                      <span>{op.corruptError}</span>
                    </div>
                  )}

                  <div className="inspector-op-drawer-meta">
                    <span>
                      <strong>ID:</strong> {op.id || '—'}
                    </span>
                    {op.loopIndex !== undefined && (
                      <span>
                        <strong>Loop:</strong> #{op.loopIndex} of {op.loopCount ?? 1}
                      </span>
                    )}
                    {op.timestampMs > 0 && (
                      <span>
                        <strong>Timestamp:</strong> {formatTimestamp(op.timestampMs)}
                      </span>
                    )}
                    <span>
                      <strong>Bounds:</strong> {formatBounds(op.bounds)}
                    </span>
                    {op.kind === 'stroke' && (
                      <>
                        <span>
                          <strong>Seed:</strong> {op.seed ?? 0}
                        </span>
                        <span>
                          <strong>Duration:</strong> {Math.round(op.durationMs ?? 0)} ms
                        </span>
                        <span>
                          <strong>Pressure:</strong> {formatNum(op.pressureMin, 2)}–
                          {formatNum(op.pressureMax, 2)}
                        </span>
                        <span>
                          <strong>Tilt:</strong> {formatNum(op.tiltMin, 2)}–
                          {formatNum(op.tiltMax, 2)}
                        </span>
                        {op.isPacked && (
                          <span>
                            <strong>Grid:</strong> coordScale={op.coordScale}, attrScale=
                            {op.attrScale}
                          </span>
                        )}
                        {op.hasTwist && (
                          <span>
                            <strong>Twist:</strong> present
                          </span>
                        )}
                        {op.hasAzimuth && (
                          <span>
                            <strong>Azimuth:</strong> present
                          </span>
                        )}
                      </>
                    )}
                    {op.kind === 'contour' && (
                      <>
                        <span>
                          <strong>Curves:</strong>{' '}
                          {op.smoothCurves ? 'C1 midpoint quadratic' : 'Polyline'}
                        </span>
                        {op.coordScale !== undefined && (
                          <span>
                            <strong>Grid:</strong> coordScale={op.coordScale}
                          </span>
                        )}
                      </>
                    )}
                  </div>

                  <div className="inspector-op-drawer-actions">
                    <button
                      type="button"
                      className="inspector-inline-link"
                      onClick={() => setShowRawOpJson((prev) => !prev)}
                    >
                      {showRawOpJson ? 'Show points' : 'Show op JSON'}
                    </button>
                    <button
                      type="button"
                      className="inspector-inline-link"
                      onClick={() =>
                        onCopyText(copyKey, serializeOperationToJson(op.hydratedOp, true))
                      }
                    >
                      {copiedKey === copyKey ? 'Copied JSON' : 'Copy op JSON'}
                    </button>
                  </div>

                  {showRawOpJson ? (
                    <pre className="inspector-chunk-text">
                      {serializeOperationToJson(op.hydratedOp, true)}
                    </pre>
                  ) : ptList && ptList.length > 0 ? (
                    <div className="inspector-points-wrap">
                      <table className="inspector-points-table">
                        <thead>
                          <tr>
                            <th>pt</th>
                            <th>x</th>
                            <th>y</th>
                            {op.kind === 'stroke' && (
                              <>
                                <th>pressure</th>
                                <th>tilt</th>
                                <th>dt_ms</th>
                                {op.hasTwist && <th>twist</th>}
                                {op.hasAzimuth && <th>azimuth</th>}
                              </>
                            )}
                          </tr>
                        </thead>
                        <tbody>
                          {op.kind === 'stroke' && op.points
                            ? op.points.slice(0, MAX_INLINE_POINTS).map((pt, idx) => (
                                <tr key={idx}>
                                  <td>{idx}</td>
                                  <td>{formatNum(pt.x, 5)}</td>
                                  <td>{formatNum(pt.y, 5)}</td>
                                  <td>{formatNum(pt.pressure, 3)}</td>
                                  <td>{formatNum(pt.tilt, 3)}</td>
                                  <td>{formatNum(pt.dtMs, 1)}</td>
                                  {op.hasTwist && <td>{formatNum(pt.twist, 1)}</td>}
                                  {op.hasAzimuth && <td>{formatNum(pt.azimuth, 3)}</td>}
                                </tr>
                              ))
                            : ptList.slice(0, MAX_INLINE_POINTS).map((pt, idx) => (
                                <tr key={idx}>
                                  <td>{idx}</td>
                                  <td>{formatNum(pt.x, 5)}</td>
                                  <td>{formatNum(pt.y, 5)}</td>
                                </tr>
                              ))}
                        </tbody>
                      </table>
                      {ptList.length > MAX_INLINE_POINTS && (
                        <div className="inspector-points-trunc">
                          Showing first {MAX_INLINE_POINTS} of {ptList.length.toLocaleString()}{' '}
                          points (use Copy op JSON for all points).
                        </div>
                      )}
                    </div>
                  ) : null}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {filtered.length > visibleLimit && (
        <div className="inspector-ops-footer">
          <span className="mono">
            Showing {visibleOps.length.toLocaleString()} of {filtered.length.toLocaleString()}
          </span>
          <button
            type="button"
            className="settings-action-btn"
            onClick={() => setVisibleLimit((prev) => prev + OPS_PAGE_SIZE)}
          >
            Show {Math.min(OPS_PAGE_SIZE, filtered.length - visibleLimit)} more
          </button>
        </div>
      )}
    </div>
  );
};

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
  const [catalogTemplate, setCatalogTemplate] = useState<{
    sheetId: string;
    url: string;
    summary: BaseSheetInspectionSummary | null;
    loading: boolean;
    error?: string;
  } | null>(null);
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
    setCatalogTemplate(null);
    try {
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      const nextReport = await inspectImageBytes(bytes, file.name, file.type);
      setRawBytes(bytes);
      setReport(nextReport);

      // If the PNG references a built-in catalog sheet without an embedded baseSheet,
      // auto-load its compiled .pb template so users can inspect every template base stroke too.
      const sheetId = nextReport.extractedArtwork?.summary.sheetId;
      const hasEmbeddedBase = Boolean(nextReport.extractedArtwork?.summary.baseSheetSummary);
      if (sheetId && !hasEmbeddedBase) {
        const sheet = getSheetById(sheetId, { includeScheduled: true });
        if (sheet && isCompiledSheetUrl(sheet.svgUrl)) {
          setCatalogTemplate({ sheetId, url: sheet.svgUrl, summary: null, loading: true });
          void fetch(sheet.svgUrl)
            .then(async (resp) => {
              if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
              const pbBytes = new Uint8Array(await resp.arrayBuffer());
              const decoded = await decodeSheetLayerSummary(pbBytes);
              setCatalogTemplate({
                sheetId,
                url: sheet.svgUrl,
                summary: decoded,
                loading: false,
                error: decoded ? undefined : 'Could not decode catalog SheetLayer .pb',
              });
            })
            .catch((fetchErr) => {
              setCatalogTemplate({
                sheetId,
                url: sheet.svgUrl,
                summary: null,
                loading: false,
                error: fetchErr instanceof Error ? fetchErr.message : String(fetchErr),
              });
            });
        }
      }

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
        try {
          const svg = renderSheetLayerToSvg(nextReport.standaloneSheetLayer.baseSheet);
          nextPreview = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
        } catch {
          // Corrupt sheet layer preview — keep report inspectable without preview
        }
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
    setCatalogTemplate(null);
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
    const rawPb = report?.extractedArtwork?.rawProtobufBytes ?? report?.corruptProtobufBytes;
    if (!report || !rawPb) return;
    const stem = stripExt(report.fileName);
    const copy = new Uint8Array(rawPb);
    triggerDownload(
      new Blob([copy], { type: 'application/octet-stream' }),
      report.corruptProtobufBytes ? `${stem}-corrupt.pb` : `${stem}.pb`,
    );
  }, [report]);

  const handleDownloadBaseSheet = useCallback(() => {
    if (!report) return;
    const stem = stripExt(report.fileName);
    const baseLayer =
      report.extractedArtwork?.summary.baseSheetSummary?.baseSheet ??
      report.standaloneSheetLayer?.baseSheet ??
      catalogTemplate?.summary?.baseSheet;
    if (baseLayer) {
      const pbBytes = new Uint8Array(toBinary(SheetLayerSchema, baseLayer));
      triggerDownload(new Blob([pbBytes], { type: 'application/octet-stream' }), `${stem}-base-sheet.pb`);
      return;
    }
    const svg = report.extractedArtwork?.hydratedArtwork.customSheetSvg;
    if (svg) {
      triggerDownload(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }), `${stem}-base-sheet.svg`);
    }
  }, [report, catalogTemplate]);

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
  const resolvedTemplateSummary =
    artworkSummary?.baseSheetSummary ??
    report?.standaloneSheetLayer ??
    catalogTemplate?.summary ??
    null;
  const resolvedTemplateSource = artworkSummary?.baseSheetSummary
    ? 'Embedded baseSheet (.pb)'
    : report?.standaloneSheetLayer
      ? 'Standalone SheetLayer (.pb)'
      : catalogTemplate?.summary
        ? `Built-in catalog (${catalogTemplate.url})`
        : artworkSummary?.hasCustomSheetSvg
          ? 'Legacy inline SVG'
          : undefined;
  const userOperations = report?.extractedArtwork?.userOperations ?? [];
  const templateOperations = resolvedTemplateSummary?.operations ?? [];
  const hasBaseSheet = Boolean(
    artworkSummary?.baseSheetSummary ||
      artworkSummary?.hasCustomSheetSvg ||
      report?.standaloneSheetLayer ||
      catalogTemplate?.summary,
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
                    {(report.extractedArtwork || report.corruptProtobufBytes) && (
                      <button
                        type="button"
                        className="settings-action-btn"
                        onClick={handleDownloadRawProtobuf}
                      >
                        <Binary size={14} aria-hidden="true" />
                        <span>
                          {report.corruptProtobufBytes
                            ? 'Download Raw Corrupt .pb'
                            : t('inspector.downloadPb')}
                        </span>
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
                  {report.extractedArtwork && (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={activeTab === 'user-ops'}
                      className={`inspector-tab ${activeTab === 'user-ops' ? 'active' : ''}`}
                      onClick={() => setActiveTab('user-ops')}
                    >
                      <PenTool size={14} aria-hidden="true" />
                      <span>
                        User Strokes ({userOperations.length.toLocaleString()})
                      </span>
                    </button>
                  )}
                  {(resolvedTemplateSummary || catalogTemplate?.loading || artworkSummary?.hasCustomSheetSvg) && (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={activeTab === 'template-ops'}
                      className={`inspector-tab ${activeTab === 'template-ops' ? 'active' : ''}`}
                      onClick={() => setActiveTab('template-ops')}
                    >
                      <Layers size={14} aria-hidden="true" />
                      <span>
                        Template Base (
                        {catalogTemplate?.loading
                          ? '...'
                          : templateOperations.length.toLocaleString()}
                        )
                      </span>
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

                {/* Tab: User Operations (every user stroke & fill) */}
                {activeTab === 'user-ops' && report.extractedArtwork && (
                  <OperationListPanel
                    operations={userOperations}
                    sourceLabel={`SavedArtwork · cursor ${report.extractedArtwork.summary.cursor}/${userOperations.length}`}
                    emptyMessage="This artwork has no user strokes or fills yet."
                    showActiveStatus={true}
                    onCopyText={(key, text) => void copyText(key, text)}
                    copiedKey={copiedKey}
                  />
                )}

                {/* Tab: Template Base Operations (every contour, stroke & fill in baseSheet / catalog .pb) */}
                {activeTab === 'template-ops' && (
                  <OperationListPanel
                    operations={templateOperations}
                    sourceLabel={resolvedTemplateSource}
                    emptyMessage={
                      catalogTemplate?.loading
                        ? 'Loading catalog template .pb...'
                        : catalogTemplate?.error
                          ? `Could not load catalog template: ${catalogTemplate.error}`
                          : artworkSummary?.hasCustomSheetSvg
                            ? 'This artwork uses a legacy inline SVG template instead of a protobuf SheetLayer.'
                            : 'No template base operations found.'
                    }
                    onCopyText={(key, text) => void copyText(key, text)}
                    copiedKey={copiedKey}
                  />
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
