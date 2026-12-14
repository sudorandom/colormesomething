import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Download,
  FlaskConical,
  FolderHeart,
  Image as ImageIcon,
  Layers,
  Loader2,
  Maximize2,
  Paintbrush,
  Palette,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import { StrokeTool } from '../gen/coloring/v1/artwork_pb';
import type { DevLabSection } from '../lib/appRoutes';
import {
  getBrushRuntimeSpec,
  isDirectBlendStrokeTool,
  renderCustomBrushStroke,
} from '../lib/brushes/runtimeRegistry';
import { getLocalDateIso } from '../lib/dailyDate';
import { colorizeLineArtBuffer } from '../lib/coloredPreviewCorner';
import { renderStrokeToScratch } from '../lib/strokeRenderer';
import type { StrokePointLike } from '../lib/strokePrimitives';

export interface DevTestdataFixture {
  filename: string;
  kind: 'stress' | 'nonsensical';
  size: number;
  url: string;
}

export interface DevVectorizationEntry {
  name: string;
  category: string;
  note: string;
  inputFile: string;
  inputRel: string;
  outputSvgRel: string;
  legacySvgRel: string;
  comparisonRel: string;
  width: number;
  height: number;
  route: string;
  totalMs: number;
  inkPct: number;
  svgBytes: number;
  legacySvgBytes: number;
  suggestedColors?: string[];
}

export interface DevColoredCoverageEntry {
  id: string;
  title: string;
  category: string;
  origin: 'bundled' | 'pokemon' | 'open-archive' | 'pastelki';
  dailyDate?: string | null;
  svgName: string | null;
  svgUrl: string;
  thumbBwUrl: string | null;
  thumbColoredUrl: string | null;
  source: 'manual' | 'source-colored' | 'accepted' | 'auto';
  covered: boolean;
  hasRegionPlan?: boolean;
  enclosedAreaPct?: number | null;
  isLowFill?: boolean;
  overrideFile: string | null;
  aiRasterFile?: string | null;
  paletteId?: string | null;
  paletteName?: string | null;
  paletteColors?: string[] | null;
}

export interface DevColoredCoverageSummary {
  total: number;
  covered: number;
  manual: number;
  sourceColored: number;
  accepted: number;
  missing: number;
  pct: number;
}

export interface DevColoredCoverageReport extends DevColoredCoverageSummary {
  bundled: DevColoredCoverageSummary;
  unmatchedFiles: string[];
  entries: DevColoredCoverageEntry[];
}

interface DevTestdataIndex {
  fixtures: DevTestdataFixture[];
  vectorization: DevVectorizationEntry[];
}

export interface DevLabViewProps {
  section: DevLabSection;
  onChangeSection: (section: DevLabSection) => void;
  onImportTestdataFiles: (
    files: { filename: string; url: string }[],
    options?: { openFirst?: boolean },
  ) => Promise<{ added: number; skipped: number }>;
  onOpenVectorizedSvg: (title: string, svgText: string) => Promise<void>;
  onOpenSheet: (
    sheetId: string,
    options?: { prefillAutoColor?: boolean; paletteColors?: string[] },
  ) => void | Promise<void>;
  onOpenMyBook: () => void;
  onClose: () => void;
}

interface SmudgeToolRowConfig {
  tool: StrokeTool;
  name: string;
  size: number;
  opacity: number;
}

const SMUDGE_MATRIX_TOOLS: SmudgeToolRowConfig[] = [
  { tool: StrokeTool.PENCIL, name: 'Pencil', size: 0.045, opacity: 0.85 },
  { tool: StrokeTool.CHARCOAL, name: 'Charcoal', size: 0.08, opacity: 0.92 },
  { tool: StrokeTool.CRAYON, name: 'Crayon', size: 0.075, opacity: 0.88 },
  { tool: StrokeTool.OIL_PASTEL, name: 'Oil Pastel', size: 0.08, opacity: 0.9 },
  { tool: StrokeTool.PEN, name: 'Ink Pen', size: 0.032, opacity: 0.95 },
  { tool: StrokeTool.BRUSH_PEN, name: 'Brush Pen', size: 0.06, opacity: 0.95 },
  { tool: StrokeTool.MONOLINE, name: 'Monoline', size: 0.045, opacity: 1.0 },
  { tool: StrokeTool.MARKER, name: 'Marker', size: 0.08, opacity: 0.65 },
  { tool: StrokeTool.WATERCOLOR, name: 'Watercolor', size: 0.1, opacity: 0.68 },
  { tool: StrokeTool.AIRBRUSH, name: 'Airbrush', size: 0.14, opacity: 0.72 },
  { tool: StrokeTool.GLITTER, name: 'Glitter', size: 0.085, opacity: 0.95 },
  { tool: StrokeTool.NEON, name: 'Neon', size: 0.075, opacity: 1.0 },
  { tool: StrokeTool.RAINBOW, name: 'Rainbow', size: 0.08, opacity: 0.95 },
  { tool: StrokeTool.SPLATTER, name: 'Splatter', size: 0.1, opacity: 0.92 },
];

const CELL_W = 420;
const CELL_H = 88;

function formatKb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  return kb >= 1024 ? `${(kb / 1024).toFixed(2)} MB` : `${kb.toFixed(1)} KB`;
}

function parseHexColorRgb(hex: string): { r: number; g: number; b: number } | null {
  const clean = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-f]{6}$/i.test(clean)) return null;
  return {
    r: parseInt(clean.slice(0, 2), 16),
    g: parseInt(clean.slice(2, 4), 16),
    b: parseInt(clean.slice(4, 6), 16),
  };
}

/**
 * Renders a crisp high-resolution (720px) colored preview of a bundled SVG sheet in-browser
 * using its semantic AI region plan (with dense-sheet AI-palette gap fill) or curated graph fill.
 */
async function renderHighResColoredSheetDataUrl(
  svgUrl: string,
  sheetId: string,
  paletteColors?: readonly string[] | null,
): Promise<string | null> {
  const [svgResp, planResp] = await Promise.all([
    fetch(svgUrl),
    fetch(`/__dev/region-plan/${encodeURIComponent(sheetId)}.json`, { cache: 'no-store' }).catch(
      () => null,
    ),
  ]);
  if (!svgResp.ok) return null;
  let svgText = await svgResp.text();
  if (!/\bxmlns=/.test(svgText)) {
    svgText = svgText.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  }

  let planFills: Array<{ x: number; y: number; color: string }> = [];
  if (planResp && planResp.ok) {
    try {
      const json = (await planResp.json()) as {
        fills?: Array<{ x: number; y: number; color: string }>;
      };
      if (Array.isArray(json.fills)) planFills = json.fills;
    } catch {
      // Ignore malformed JSON
    }
  }

  const MAX_DIM = 720;
  let workW = MAX_DIM;
  let workH = MAX_DIM;
  const vbMatch = svgText.match(
    /viewBox=["']\s*([\d.eE+-]+)[\s,]+([\d.eE+-]+)[\s,]+([\d.eE+-]+)[\s,]+([\d.eE+-]+)\s*["']/i,
  );
  if (vbMatch) {
    const vbW = parseFloat(vbMatch[3]);
    const vbH = parseFloat(vbMatch[4]);
    if (vbW > 0 && vbH > 0) {
      const scale = MAX_DIM / Math.max(vbW, vbH);
      workW = Math.max(1, Math.round(vbW * scale));
      workH = Math.max(1, Math.round(vbH * scale));
    }
  }
  const pad = Math.round(Math.min(workW, workH) * 0.03);
  const drawW = Math.max(1, workW - pad * 2);
  const drawH = Math.max(1, workH - pad * 2);

  svgText = svgText.replace(/<svg\b([^>]*)>/i, (_m, attrs: string) => {
    const cleaned = attrs
      .replace(/\swidth=["'][^"']*["']/gi, '')
      .replace(/\sheight=["'][^"']*["']/gi, '')
      .replace(/\spreserveAspectRatio=["'][^"']*["']/gi, '');
    return `<svg${cleaned} width="${drawW}" height="${drawH}" preserveAspectRatio="none">`;
  });

  const blobUrl = URL.createObjectURL(new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' }));
  try {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('SVG load failed'));
      img.src = blobUrl;
    });
    const canvas = document.createElement('canvas');
    canvas.width = workW;
    canvas.height = workH;
    const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
    if (!ctx) return null;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, workW, workH);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, pad, pad, drawW, drawH);

    const imgData = ctx.getImageData(0, 0, workW, workH);
    const rgba = imgData.data;

    if (planFills.length > 0) {
      const n = workW * workH;
      const wallMask = new Uint8Array(n);
      const inkAlpha = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const off = i * 4;
        const lum = 0.299 * rgba[off] + 0.587 * rgba[off + 1] + 0.114 * rgba[off + 2];
        if (lum < 176) wallMask[i] = 1;
        if (lum < 238) inkAlpha[i] = Math.min(1, (238 - lum) / 195);
      }

      const labels = new Int32Array(n);
      const queue = new Int32Array(n);
      const regions: Array<{ id: number; area: number; touchesEdge: boolean; w: number; h: number }> = [];
      for (let start = 0; start < n; start++) {
        if (wallMask[start] || labels[start] !== 0) continue;
        const lbl = regions.length + 1;
        let head = 0;
        let tail = 0;
        queue[tail++] = start;
        labels[start] = lbl;
        let area = 0;
        let touchesEdge = false;
        let minX = workW;
        let maxX = 0;
        let minY = workH;
        let maxY = 0;
        while (head < tail) {
          const cur = queue[head++];
          const x = cur % workW;
          const y = (cur - x) / workW;
          area++;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
          if (x === 0 || y === 0 || x === workW - 1 || y === workH - 1) touchesEdge = true;
          if (x > 0 && !wallMask[cur - 1] && labels[cur - 1] === 0) {
            labels[cur - 1] = lbl;
            queue[tail++] = cur - 1;
          }
          if (x + 1 < workW && !wallMask[cur + 1] && labels[cur + 1] === 0) {
            labels[cur + 1] = lbl;
            queue[tail++] = cur + 1;
          }
          if (y > 0 && !wallMask[cur - workW] && labels[cur - workW] === 0) {
            labels[cur - workW] = lbl;
            queue[tail++] = cur - workW;
          }
          if (y + 1 < workH && !wallMask[cur + workW] && labels[cur + workW] === 0) {
            labels[cur + workW] = lbl;
            queue[tail++] = cur + workW;
          }
        }
        regions.push({ id: lbl, area, touchesEdge, w: maxX - minX + 1, h: maxY - minY + 1 });
      }

      const regionRgb: Array<{ r: number; g: number; b: number } | null> = new Array(
        regions.length + 1,
      ).fill(null);
      const aiPalette: Array<{ r: number; g: number; b: number }> = [];
      const seenHex = new Set<string>();

      for (const f of planFills) {
        const hex = f.color.trim().toUpperCase();
        const rgb = parseHexColorRgb(hex);
        if (!rgb) continue;
        const sx = Math.max(0, Math.min(workW - 1, Math.floor(f.x * workW)));
        const sy = Math.max(0, Math.min(workH - 1, Math.floor(f.y * workH)));
        let lbl = labels[sy * workW + sx];
        if (lbl === 0) {
          outer: for (let rad = 1; rad <= 4; rad++) {
            for (let dy = -rad; dy <= rad; dy++) {
              for (let dx = -rad; dx <= rad; dx++) {
                const nx = sx + dx;
                const ny = sy + dy;
                if (nx >= 0 && nx < workW && ny >= 0 && ny < workH) {
                  const cand = labels[ny * workW + nx];
                  if (cand > 0) {
                    lbl = cand;
                    break outer;
                  }
                }
              }
            }
          }
        }
        if (lbl > 0) regionRgb[lbl] = rgb;
        const lum = 0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b;
        const chroma = Math.max(rgb.r, rgb.g, rgb.b) - Math.min(rgb.r, rgb.g, rgb.b);
        if (!seenHex.has(hex) && lum > 42 && lum < 242 && chroma >= 16) {
          seenHex.add(hex);
          aiPalette.push(rgb);
        }
      }

      if (planFills.length >= 90 && aiPalette.length > 0) {
        const minArea = Math.max(8, Math.floor(n * 0.00004));
        const tinyHighlight = Math.max(12, Math.floor(n * 0.00025));
        const adj = Array.from({ length: regions.length + 1 }, () => new Set<number>());
        const probeStep = Math.max(2, Math.min(5, Math.round(Math.max(workW, workH) / 140)));
        for (let y = probeStep; y < workH - probeStep; y++) {
          const row = y * workW;
          for (let x = probeStep; x < workW - probeStep; x++) {
            const idx = row + x;
            if (!wallMask[idx]) continue;
            const l = labels[idx - probeStep];
            const r = labels[idx + probeStep];
            if (l > 0 && r > 0 && l !== r) {
              adj[l].add(r);
              adj[r].add(l);
            }
            const u = labels[idx - probeStep * workW];
            const d = labels[idx + probeStep * workW];
            if (u > 0 && d > 0 && u !== d) {
              adj[u].add(d);
              adj[d].add(u);
            }
          }
        }
        const usage = new Int32Array(aiPalette.length);
        for (const r of regions) {
          if (r.touchesEdge || r.area < minArea || regionRgb[r.id] !== null) continue;
          if (r.area <= tinyHighlight && Math.max(r.w, r.h) / Math.max(1, Math.min(r.w, r.h)) < 2.2) {
            continue;
          }
          const nbColors = new Set<number>();
          for (const nb of adj[r.id]) {
            const c = regionRgb[nb];
            if (c) nbColors.add((c.r << 16) | (c.g << 8) | c.b);
          }
          let chosen = -1;
          let bestU = Infinity;
          for (let c = 0; c < aiPalette.length; c++) {
            const rgb = aiPalette[c];
            const key = (rgb.r << 16) | (rgb.g << 8) | rgb.b;
            if (!nbColors.has(key) && usage[c] < bestU) {
              bestU = usage[c];
              chosen = c;
            }
          }
          if (chosen < 0) chosen = r.id % aiPalette.length;
          regionRgb[r.id] = aiPalette[chosen];
          usage[chosen]++;
        }
      }

      const out = new Uint8ClampedArray(rgba);
      for (let i = 0; i < n; i++) {
        const lbl = labels[i];
        const fill = lbl > 0 ? regionRgb[lbl] : null;
        if (!fill) continue;
        const off = i * 4;
        const ink = inkAlpha[i];
        if (ink <= 0.001) {
          out[off] = fill.r;
          out[off + 1] = fill.g;
          out[off + 2] = fill.b;
          out[off + 3] = 255;
        } else {
          const inv = 1 - ink;
          out[off] = Math.round(fill.r * inv + rgba[off] * ink);
          out[off + 1] = Math.round(fill.g * inv + rgba[off + 1] * ink);
          out[off + 2] = Math.round(fill.b * inv + rgba[off + 2] * ink);
          out[off + 3] = 255;
        }
      }
      const outData = ctx.createImageData(workW, workH);
      outData.data.set(out);
      ctx.putImageData(outData, 0, 0);
    } else {
      const coloredRgba = colorizeLineArtBuffer(
        rgba,
        workW,
        workH,
        paletteColors ?? undefined,
        sheetId,
      );
      const outData = ctx.createImageData(workW, workH);
      outData.data.set(coloredRgba);
      ctx.putImageData(outData, 0, 0);
    }

    const dataUrl = canvas.toDataURL('image/png');
    canvas.width = 0;
    canvas.height = 0;
    return dataUrl;
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

function makeWavePoints(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  count = 24,
  waveAmp = 0.038,
): StrokePointLike[] {
  const pts: StrokePointLike[] = [];
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    pts.push({
      x: x0 + (x1 - x0) * t,
      y: y0 + (y1 - y0) * t + Math.sin(t * Math.PI * 2) * waveAmp,
      pressure: 0.72,
      tilt: 0.25,
      dtMs: i === 0 ? 0 : 14,
      twist: 0,
      azimuth: 0,
    });
  }
  return pts;
}

function paintToolIntoSurface(
  paintCanvas: HTMLCanvasElement,
  pctx: CanvasRenderingContext2D,
  cfg: SmudgeToolRowConfig,
  color: string,
  seed: number,
  w: number,
  h: number,
): void {
  const spec = getBrushRuntimeSpec(cfg.tool);
  const pts = makeWavePoints(0.09, 0.5, 0.9, 0.5, 26);
  if (isDirectBlendStrokeTool(cfg.tool)) {
    renderCustomBrushStroke(
      pctx,
      paintCanvas,
      {
        tool: cfg.tool,
        color,
        opacity: cfg.opacity,
        size: cfg.size,
        seed,
        points: pts,
      },
      w,
      h,
    );
    return;
  }

  const scratch = document.createElement('canvas');
  scratch.width = w;
  scratch.height = h;
  const sctx = scratch.getContext('2d');
  if (!sctx) return;
  if (spec.renderSegment) {
    renderCustomBrushStroke(
      sctx,
      null,
      { tool: cfg.tool, color, opacity: 1, size: cfg.size, seed, points: pts },
      w,
      h,
    );
  } else {
    renderStrokeToScratch(
      sctx,
      { tool: cfg.tool, color, size: cfg.size, seed, points: pts },
      w,
      h,
    );
  }
  pctx.save();
  pctx.globalCompositeOperation = spec.getCompositeOperation(cfg.opacity, color);
  pctx.globalAlpha = cfg.opacity;
  pctx.drawImage(scratch, 0, 0);
  pctx.restore();
}

function renderSmudgePairIntoCanvases(
  lightCanvas: HTMLCanvasElement,
  darkCanvas: HTMLCanvasElement,
  cfg: SmudgeToolRowConfig,
  rowIdx: number,
  darkInkColor: string,
  lightInkColor: string,
  smudgeSize: number,
  medIntensity: number,
  highIntensity: number,
): void {
  const applySmudges = (canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D, seedBase: number) => {
    const medPts = makeWavePoints(0.24, 0.14, 0.34, 0.86, 22);
    const hiPts = makeWavePoints(0.5, 0.14, 0.6, 0.86, 22);
    const pullPts = makeWavePoints(0.76, 0.5, 0.88, 0.88, 20);
    renderCustomBrushStroke(
      ctx,
      canvas,
      { tool: StrokeTool.SMUDGE, color: '#000000', opacity: medIntensity, size: smudgeSize, seed: seedBase, points: medPts },
      CELL_W,
      CELL_H,
    );
    renderCustomBrushStroke(
      ctx,
      canvas,
      { tool: StrokeTool.SMUDGE, color: '#000000', opacity: highIntensity, size: smudgeSize, seed: seedBase + 1, points: hiPts },
      CELL_W,
      CELL_H,
    );
    renderCustomBrushStroke(
      ctx,
      canvas,
      { tool: StrokeTool.SMUDGE, color: '#000000', opacity: 0.8, size: smudgeSize, seed: seedBase + 2, points: pullPts },
      CELL_W,
      CELL_H,
    );
  };

  // Column 1: Dark on Light paper (transparent paint layer composited over white paper)
  const lCtx = lightCanvas.getContext('2d', { willReadFrequently: true });
  if (lCtx) {
    const paint = document.createElement('canvas');
    paint.width = CELL_W;
    paint.height = CELL_H;
    const pctx = paint.getContext('2d', { willReadFrequently: true });
    if (pctx) {
      paintToolIntoSurface(paint, pctx, cfg, darkInkColor, 100 + rowIdx * 17, CELL_W, CELL_H);
      applySmudges(paint, pctx, 500 + rowIdx * 17);
      lCtx.fillStyle = '#FFFFFF';
      lCtx.fillRect(0, 0, CELL_W, CELL_H);
      lCtx.drawImage(paint, 0, 0);
    }
  }

  // Column 2: Light on Dark fill (opaque #18181B paint layer)
  const dCtx = darkCanvas.getContext('2d', { willReadFrequently: true });
  if (dCtx) {
    dCtx.fillStyle = '#18181B';
    dCtx.fillRect(0, 0, CELL_W, CELL_H);
    paintToolIntoSurface(darkCanvas, dCtx, cfg, lightInkColor, 200 + rowIdx * 17, CELL_W, CELL_H);
    applySmudges(darkCanvas, dCtx, 600 + rowIdx * 17);
  }
}

const DevLabView: React.FC<DevLabViewProps> = ({
  section,
  onChangeSection,
  onImportTestdataFiles,
  onOpenVectorizedSvg,
  onOpenSheet,
  onOpenMyBook,
  onClose,
}) => {
  const [indexData, setIndexData] = useState<DevTestdataIndex | null>(null);
  const [indexLoading, setIndexLoading] = useState(true);
  const [indexError, setIndexError] = useState<string | null>(null);

  // Colored preview coverage state
  const [coverageData, setCoverageData] = useState<DevColoredCoverageReport | null>(null);
  const [coverageLoading, setCoverageLoading] = useState(true);
  const [coverageError, setCoverageError] = useState<string | null>(null);
  const [covScope, setCovScope] = useState<'all' | 'bundled' | 'external'>('bundled');
  const [covStatus, setCovStatus] = useState<
    'missing' | 'low-fill' | 'daily' | 'scheduled' | 'covered' | 'manual' | 'source-colored' | 'accepted' | 'all'
  >('missing');
  const [covCategory, setCovCategory] = useState<string>('all');
  const [covSearch, setCovSearch] = useState('');
  const [covVisibleLimit, setCovVisibleLimit] = useState(60);
  const [openingCovSheetId, setOpeningCovSheetId] = useState<string | null>(null);
  const [togglingAcceptedId, setTogglingAcceptedId] = useState<string | null>(null);
  const [inspectEntryId, setInspectEntryId] = useState<string | null>(null);
  const [inspectSideBySide, setInspectSideBySide] = useState(false);
  const [inspectHiResUrl, setInspectHiResUrl] = useState<string | null>(null);
  const [inspectHiResLoading, setInspectHiResLoading] = useState(false);

  // Bulk import state
  const [importingKind, setImportingKind] = useState<'stress' | 'nonsensical' | 'single' | null>(null);
  const [importResult, setImportResult] = useState<{ added: number; skipped: number; label: string } | null>(null);
  const [showFixtureList, setShowFixtureList] = useState(false);

  // Vectorization page state
  const [vecCategory, setVecCategory] = useState<string>('all');
  const [vecSearch, setVecSearch] = useState('');
  const [showLegacySvg, setShowLegacySvg] = useState(false);
  const [compareItem, setCompareItem] = useState<DevVectorizationEntry | null>(null);
  const [compareSplit, setCompareSplit] = useState(50);
  const [openingVecName, setOpeningVecName] = useState<string | null>(null);

  // Smudge Matrix page state
  const [smudgeSize, setSmudgeSize] = useState(0.065);
  const [medIntensity, setMedIntensity] = useState(0.6);
  const [highIntensity, setHighIntensity] = useState(0.95);
  const [darkInkColor, setDarkInkColor] = useState('#1E3A8A');
  const [lightInkColor, setLightInkColor] = useState('#38BDF8');
  const [matrixRenderMs, setMatrixRenderMs] = useState<number | null>(null);
  const [matrixNonce, setMatrixNonce] = useState(0);
  const [wcAlphaReport, setWcAlphaReport] = useState<{ before: number; after: number } | null>(null);
  const lightCanvasRefs = useRef<(HTMLCanvasElement | null)[]>([]);
  const darkCanvasRefs = useRef<(HTMLCanvasElement | null)[]>([]);
  const wcScrubCanvasRef = useRef<HTMLCanvasElement | null>(null);

  // Interactive smudge scratchpad state
  const [padTool, setPadTool] = useState<StrokeTool>(StrokeTool.NEON);
  const [padBackdrop, setPadBackdrop] = useState<'light' | 'dark'>('light');
  const [padResetNonce, setPadResetNonce] = useState(0);
  const padCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const padPaintRef = useRef<HTMLCanvasElement | null>(null);
  const padStrokeStateRef = useRef<{
    active: boolean;
    points: StrokePointLike[];
    lastPt: StrokePointLike | null;
  }>({ active: false, points: [], lastPt: null });

  const loadIndex = useCallback(async () => {
    setIndexLoading(true);
    setIndexError(null);
    try {
      const resp = await fetch('/__dev/testdata/index.json', { cache: 'no-store' });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const json = (await resp.json()) as DevTestdataIndex;
      setIndexData(json);
    } catch (err) {
      setIndexError(err instanceof Error ? err.message : String(err));
    } finally {
      setIndexLoading(false);
    }
  }, []);

  const loadCoverage = useCallback(async () => {
    setCoverageLoading(true);
    setCoverageError(null);
    try {
      const resp = await fetch('/__dev/colored-coverage.json', { cache: 'no-store' });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const json = (await resp.json()) as DevColoredCoverageReport;
      setCoverageData(json);
    } catch (err) {
      setCoverageError(err instanceof Error ? err.message : String(err));
    } finally {
      setCoverageLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadIndex();
    void loadCoverage();
  }, [loadIndex, loadCoverage]);

  useEffect(() => {
    setCovVisibleLimit(60);
  }, [covScope, covStatus, covCategory, covSearch]);

  const stressFixtures = useMemo(
    () => (indexData?.fixtures ?? []).filter((f) => f.kind === 'stress'),
    [indexData],
  );
  const nonsensicalFixtures = useMemo(
    () => (indexData?.fixtures ?? []).filter((f) => f.kind === 'nonsensical'),
    [indexData],
  );

  const vecCategories = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of indexData?.vectorization ?? []) {
      counts.set(item.category, (counts.get(item.category) ?? 0) + 1);
    }
    return Array.from(counts.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [indexData]);

  const covScopedEntries = useMemo(() => {
    const all = coverageData?.entries ?? [];
    if (covScope === 'bundled') return all.filter((e) => e.origin === 'bundled');
    if (covScope === 'external') return all.filter((e) => e.origin !== 'bundled');
    return all;
  }, [coverageData, covScope]);

  const handleToggleAccepted = useCallback(
    async (entry: DevColoredCoverageEntry) => {
      if (togglingAcceptedId === entry.id) return;
      const nextAccepted = entry.source !== 'accepted';
      setTogglingAcceptedId(entry.id);
      try {
        const resp = await fetch('/__dev/toggle-accepted-example', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sheetId: entry.id, accepted: nextAccepted }),
        });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        setCoverageData((prev) => {
          if (!prev) return prev;
          const nextEntries = prev.entries.map((e) => {
            if (e.id !== entry.id) return e;
            const nextSource: DevColoredCoverageEntry['source'] = nextAccepted
              ? 'accepted'
              : 'auto';
            return {
              ...e,
              source: nextSource,
              covered: nextSource !== 'auto',
              isLowFill:
                nextSource === 'auto' &&
                (typeof e.enclosedAreaPct === 'number' ? e.enclosedAreaPct < 8 : Boolean(e.isLowFill)),
            };
          });
          const summarize = (list: DevColoredCoverageEntry[]): DevColoredCoverageSummary => {
            const total = list.length;
            let manual = 0;
            let sourceColored = 0;
            let accepted = 0;
            for (const item of list) {
              if (item.source === 'manual') manual += 1;
              else if (item.source === 'source-colored') sourceColored += 1;
              else if (item.source === 'accepted') accepted += 1;
            }
            const covered = manual + sourceColored + accepted;
            const missing = total - covered;
            return {
              total,
              covered,
              manual,
              sourceColored,
              accepted,
              missing,
              pct: total > 0 ? Number(((covered / total) * 100).toFixed(1)) : 0,
            };
          };
          const overall = summarize(nextEntries);
          const bundled = summarize(nextEntries.filter((e) => e.origin === 'bundled'));
          return { ...prev, ...overall, bundled, entries: nextEntries };
        });
      } catch (err) {
        setCoverageError(err instanceof Error ? err.message : String(err));
      } finally {
        setTogglingAcceptedId((prev) => (prev === entry.id ? null : prev));
      }
    },
    [togglingAcceptedId],
  );

  const covScopeStats = useMemo(() => {
    const total = covScopedEntries.length;
    let manual = 0;
    let sourceColored = 0;
    let accepted = 0;
    let lowFill = 0;
    let daily = 0;
    let scheduled = 0;
    const todayIso = getLocalDateIso();
    for (const e of covScopedEntries) {
      if (e.source === 'manual') manual += 1;
      else if (e.source === 'source-colored') sourceColored += 1;
      else if (e.source === 'accepted') accepted += 1;
      if (e.isLowFill) lowFill += 1;
      if (e.dailyDate) {
        daily += 1;
        if (e.dailyDate > todayIso) scheduled += 1;
      }
    }
    const covered = manual + sourceColored + accepted;
    const missing = total - covered;
    const pct = total > 0 ? (covered / total) * 100 : 0;
    return { total, covered, manual, sourceColored, accepted, lowFill, daily, scheduled, missing, pct };
  }, [covScopedEntries]);

  const covCategoryStats = useMemo(() => {
    const byCat = new Map<
      string,
      {
        category: string;
        total: number;
        covered: number;
        manual: number;
        sourceColored: number;
        accepted: number;
        missing: number;
      }
    >();
    for (const e of covScopedEntries) {
      let row = byCat.get(e.category);
      if (!row) {
        row = {
          category: e.category,
          total: 0,
          covered: 0,
          manual: 0,
          sourceColored: 0,
          accepted: 0,
          missing: 0,
        };
        byCat.set(e.category, row);
      }
      row.total += 1;
      if (e.source === 'manual') {
        row.manual += 1;
        row.covered += 1;
      } else if (e.source === 'source-colored') {
        row.sourceColored += 1;
        row.covered += 1;
      } else if (e.source === 'accepted') {
        row.accepted += 1;
        row.covered += 1;
      } else {
        row.missing += 1;
      }
    }
    return Array.from(byCat.values()).sort((a, b) => a.category.localeCompare(b.category));
  }, [covScopedEntries]);

  const covFilteredEntries = useMemo(() => {
    const q = covSearch.trim().toLowerCase();
    const todayIso = getLocalDateIso();
    const filtered = covScopedEntries.filter((e) => {
      if (covCategory !== 'all' && e.category !== covCategory) return false;
      if (covStatus === 'missing' && e.covered) return false;
      if (covStatus === 'low-fill' && !e.isLowFill) return false;
      if (covStatus === 'daily' && !e.dailyDate) return false;
      if (covStatus === 'scheduled' && (!e.dailyDate || e.dailyDate <= todayIso)) return false;
      if (covStatus === 'covered' && !e.covered) return false;
      if (covStatus === 'manual' && e.source !== 'manual') return false;
      if (covStatus === 'source-colored' && e.source !== 'source-colored') return false;
      if (covStatus === 'accepted' && e.source !== 'accepted') return false;
      if (q) {
        const hay = `${e.id} ${e.title} ${e.category} ${e.origin} ${e.dailyDate ?? ''} ${e.overrideFile ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    if (covStatus === 'daily' || covStatus === 'scheduled') {
      return [...filtered].sort((a, b) => (a.dailyDate ?? '').localeCompare(b.dailyDate ?? ''));
    }
    return filtered;
  }, [covScopedEntries, covCategory, covStatus, covSearch]);

  const inspectEntry = useMemo(() => {
    if (!inspectEntryId || !coverageData) return null;
    return coverageData.entries.find((e) => e.id === inspectEntryId) ?? null;
  }, [inspectEntryId, coverageData]);

  const inspectIndex = useMemo(() => {
    if (!inspectEntryId) return -1;
    return covFilteredEntries.findIndex((e) => e.id === inspectEntryId);
  }, [inspectEntryId, covFilteredEntries]);

  useEffect(() => {
    if (!inspectEntry) {
      setInspectHiResUrl(null);
      setInspectHiResLoading(false);
      return;
    }
    if (inspectEntry.source === 'manual' && inspectEntry.overrideFile) {
      setInspectHiResUrl(`/__dev/colored-override/${encodeURIComponent(inspectEntry.overrideFile)}`);
      setInspectHiResLoading(false);
      return;
    }
    if (inspectEntry.aiRasterFile) {
      setInspectHiResUrl(`/__dev/ai-raster/${encodeURIComponent(inspectEntry.aiRasterFile)}`);
      setInspectHiResLoading(false);
      return;
    }
    if (inspectEntry.source === 'source-colored' || inspectEntry.origin !== 'bundled') {
      setInspectHiResUrl(inspectEntry.svgUrl || inspectEntry.thumbColoredUrl || inspectEntry.thumbBwUrl);
      setInspectHiResLoading(false);
      return;
    }

    let cancelled = false;
    setInspectHiResUrl(null);
    setInspectHiResLoading(true);
    void renderHighResColoredSheetDataUrl(
      inspectEntry.svgUrl,
      inspectEntry.id,
      inspectEntry.paletteColors,
    )
      .then((url) => {
        if (!cancelled) setInspectHiResUrl(url);
      })
      .catch(() => {
        // Fall back gracefully to WebP thumbnail
      })
      .finally(() => {
        if (!cancelled) setInspectHiResLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [inspectEntry]);

  const handleStepInspect = useCallback(
    (delta: number) => {
      if (covFilteredEntries.length === 0) return;
      if (inspectIndex < 0) {
        setInspectEntryId(covFilteredEntries[0]?.id ?? null);
        return;
      }
      const nextIdx = (inspectIndex + delta + covFilteredEntries.length) % covFilteredEntries.length;
      setInspectEntryId(covFilteredEntries[nextIdx]?.id ?? null);
    },
    [covFilteredEntries, inspectIndex],
  );

  const handleInspectAccept = useCallback(async () => {
    if (!inspectEntry || (inspectEntry.source !== 'auto' && inspectEntry.source !== 'accepted')) {
      return;
    }
    const willRemoveFromCurrentFilter =
      (covStatus === 'missing' && inspectEntry.source === 'auto') ||
      (covStatus === 'accepted' && inspectEntry.source === 'accepted');
    const nextCandidate =
      willRemoveFromCurrentFilter && inspectIndex >= 0
        ? covFilteredEntries[inspectIndex + 1]?.id ??
          covFilteredEntries[inspectIndex - 1]?.id ??
          null
        : inspectEntry.id;
    await handleToggleAccepted(inspectEntry);
    if (willRemoveFromCurrentFilter) {
      setInspectEntryId(nextCandidate);
    }
  }, [inspectEntry, covStatus, inspectIndex, covFilteredEntries, handleToggleAccepted]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);

      if (e.key === 'Escape') {
        if (inspectEntryId) {
          setInspectEntryId(null);
        } else if (compareItem) {
          setCompareItem(null);
        } else {
          onClose();
        }
        return;
      }

      if (!inspectEntryId || inInput) return;
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        handleStepInspect(1);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        handleStepInspect(-1);
      } else if (e.key === 'b' || e.key === 'B') {
        e.preventDefault();
        setInspectSideBySide((prev) => !prev);
      } else if (e.key === 'a' || e.key === 'A') {
        e.preventDefault();
        void handleInspectAccept();
      } else if ((e.key === 'o' || e.key === 'O') && inspectEntry) {
        e.preventDefault();
        setInspectEntryId(null);
        void onOpenSheet(inspectEntry.id, {
          prefillAutoColor: inspectEntry.source === 'auto' || inspectEntry.source === 'accepted',
          paletteColors: inspectEntry.paletteColors ?? undefined,
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    compareItem,
    handleInspectAccept,
    handleStepInspect,
    inspectEntry,
    inspectEntryId,
    onClose,
    onOpenSheet,
  ]);

  const filteredVectorization = useMemo(() => {
    const q = vecSearch.trim().toLowerCase();
    return (indexData?.vectorization ?? []).filter((item) => {
      if (vecCategory !== 'all' && item.category !== vecCategory) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.note.toLowerCase().includes(q) ||
        item.route.toLowerCase().includes(q)
      );
    });
  }, [indexData, vecCategory, vecSearch]);

  const handleAddFixtures = useCallback(
    async (kind: 'stress' | 'nonsensical') => {
      const target = kind === 'stress' ? stressFixtures : nonsensicalFixtures;
      if (target.length === 0 || importingKind) return;
      setImportingKind(kind);
      setImportResult(null);
      try {
        const res = await onImportTestdataFiles(
          target.map((f) => ({ filename: f.filename, url: f.url })),
          { openFirst: false },
        );
        setImportResult({
          ...res,
          label: kind === 'stress' ? 'test coloring pages' : 'malformed test fixtures',
        });
      } finally {
        setImportingKind(null);
      }
    },
    [stressFixtures, nonsensicalFixtures, importingKind, onImportTestdataFiles],
  );

  const handleOpenSingleFixture = useCallback(
    async (fixture: DevTestdataFixture) => {
      if (importingKind) return;
      setImportingKind('single');
      try {
        await onImportTestdataFiles([{ filename: fixture.filename, url: fixture.url }], {
          openFirst: true,
        });
        onClose();
      } finally {
        setImportingKind(null);
      }
    },
    [importingKind, onImportTestdataFiles, onClose],
  );

  const handleColorVectorized = useCallback(
    async (item: DevVectorizationEntry) => {
      setOpeningVecName(item.name);
      try {
        const resp = await fetch(`/__dev/testdata/vectorization/${item.outputSvgRel}`, {
          cache: 'no-store',
        });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const svgText = await resp.text();
        await onOpenVectorizedSvg(item.name, svgText);
        onClose();
      } finally {
        setOpeningVecName(null);
      }
    },
    [onOpenVectorizedSvg, onClose],
  );

  // Render all 14 live Smudge matrix rows + Watercolor 4x scrub check when on Smudge tab
  useEffect(() => {
    if (section !== 'smudge') return;
    let rafId = requestAnimationFrame(() => {
      const t0 = performance.now();
      for (let i = 0; i < SMUDGE_MATRIX_TOOLS.length; i++) {
        const lc = lightCanvasRefs.current[i];
        const dc = darkCanvasRefs.current[i];
        if (!lc || !dc) continue;
        renderSmudgePairIntoCanvases(
          lc,
          dc,
          SMUDGE_MATRIX_TOOLS[i],
          i,
          darkInkColor,
          lightInkColor,
          smudgeSize,
          medIntensity,
          highIntensity,
        );
      }

      // Render Watercolor 4x back-and-forth scrub verification strip
      const wcCanvas = wcScrubCanvasRef.current;
      if (wcCanvas) {
        const w = wcCanvas.width;
        const h = wcCanvas.height;
        const paint = document.createElement('canvas');
        paint.width = w;
        paint.height = h;
        const pctx = paint.getContext('2d', { willReadFrequently: true });
        const outCtx = wcCanvas.getContext('2d');
        if (pctx && outCtx) {
          renderCustomBrushStroke(
            pctx,
            paint,
            {
              tool: StrokeTool.WATERCOLOR,
              color: '#000000',
              opacity: 0.55,
              size: 0.14,
              seed: 4242,
              points: makeWavePoints(0.08, 0.5, 0.92, 0.5, 28, 0.04),
            },
            w,
            h,
          );
          const beforeData = pctx.getImageData(0, 0, w, h).data;
          let maxBefore = 0;
          for (let k = 3; k < beforeData.length; k += 4) {
            if (beforeData[k] > maxBefore) maxBefore = beforeData[k];
          }

          // Scrub 4x back and forth across the right half
          const scrubPts = [
            ...makeWavePoints(0.45, 0.5, 0.85, 0.5, 16, 0.02),
            ...makeWavePoints(0.85, 0.5, 0.45, 0.5, 16, -0.02),
            ...makeWavePoints(0.45, 0.5, 0.85, 0.5, 16, 0.02),
            ...makeWavePoints(0.85, 0.5, 0.45, 0.5, 16, -0.02),
          ];
          renderCustomBrushStroke(
            pctx,
            paint,
            {
              tool: StrokeTool.SMUDGE,
              color: '#000000',
              opacity: medIntensity,
              size: smudgeSize,
              seed: 9999,
              points: scrubPts,
            },
            w,
            h,
          );
          const afterData = pctx.getImageData(0, 0, w, h).data;
          let maxAfter = 0;
          for (let k = 3; k < afterData.length; k += 4) {
            if (afterData[k] > maxAfter) maxAfter = afterData[k];
          }
          setWcAlphaReport({ before: maxBefore, after: maxAfter });

          outCtx.fillStyle = '#FFFFFF';
          outCtx.fillRect(0, 0, w, h);
          outCtx.drawImage(paint, 0, 0);
        }
      }

      setMatrixRenderMs(performance.now() - t0);
    });
    return () => cancelAnimationFrame(rafId);
  }, [section, darkInkColor, lightInkColor, smudgeSize, medIntensity, highIntensity, matrixNonce]);

  // Initialize / reset the live interactive smudge scratchpad
  const flushPadDisplay = useCallback(() => {
    const display = padCanvasRef.current;
    const paint = padPaintRef.current;
    if (!display || !paint) return;
    const dctx = display.getContext('2d');
    if (!dctx) return;
    dctx.fillStyle = padBackdrop === 'dark' ? '#18181B' : '#FFFFFF';
    dctx.fillRect(0, 0, display.width, display.height);
    dctx.drawImage(paint, 0, 0);
  }, [padBackdrop]);

  useEffect(() => {
    if (section !== 'smudge') return;
    const display = padCanvasRef.current;
    if (!display) return;
    const w = display.width;
    const h = display.height;
    const paint = document.createElement('canvas');
    paint.width = w;
    paint.height = h;
    const pctx = paint.getContext('2d', { willReadFrequently: true });
    if (!pctx) return;
    if (padBackdrop === 'dark') {
      pctx.fillStyle = '#18181B';
      pctx.fillRect(0, 0, w, h);
    }
    const cfg =
      SMUDGE_MATRIX_TOOLS.find((t) => t.tool === padTool) ?? SMUDGE_MATRIX_TOOLS[0];
    paintToolIntoSurface(
      paint,
      pctx,
      cfg,
      padBackdrop === 'dark' ? lightInkColor : darkInkColor,
      777 + padTool,
      w,
      h,
    );
    padPaintRef.current = paint;
    flushPadDisplay();
  }, [section, padTool, padBackdrop, darkInkColor, lightInkColor, padResetNonce, flushPadDisplay]);

  const toPadNormPoint = (e: React.PointerEvent<HTMLCanvasElement>): StrokePointLike => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width))),
      y: Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height))),
      pressure: e.pressure > 0 && e.pressure <= 1 ? e.pressure : 0.72,
      tilt: 0.2,
      dtMs: 12,
      twist: 0,
      azimuth: 0,
    };
  };

  const padLiveSpec = useMemo(() => getBrushRuntimeSpec(StrokeTool.SMUDGE), []);
  const padBrushStateRef = useRef<ReturnType<NonNullable<typeof padLiveSpec.createStrokeState>> | null>(
    null,
  );

  const handlePadPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const paint = padPaintRef.current;
    if (!paint || !padLiveSpec.createStrokeState || !padLiveSpec.renderSegment) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const pt = toPadNormPoint(e);
    const pctx = paint.getContext('2d', { willReadFrequently: true });
    if (!pctx) return;
    const state = padLiveSpec.createStrokeState(
      Date.now() & 0xffffffff,
      '#000000',
      { r: 0, g: 0, b: 0 },
      highIntensity,
      smudgeSize,
      paint.width,
      paint.height,
    );
    padBrushStateRef.current = state;
    padStrokeStateRef.current = { active: true, points: [pt], lastPt: pt };
    padLiveSpec.renderSegment(state, pt, pt, {
      ctx: pctx,
      sourceCanvas: paint,
      width: paint.width,
      height: paint.height,
      color: '#000000',
      rgb: { r: 0, g: 0, b: 0 },
      opacity: highIntensity,
      size: smudgeSize,
      baseDiameterPx: smudgeSize * paint.width,
    });
    flushPadDisplay();
  };

  const handlePadPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!padStrokeStateRef.current.active || !padBrushStateRef.current) return;
    const paint = padPaintRef.current;
    const prev = padStrokeStateRef.current.lastPt;
    if (!paint || !prev || !padLiveSpec.renderSegment) return;
    const pctx = paint.getContext('2d', { willReadFrequently: true });
    if (!pctx) return;
    const curr = toPadNormPoint(e);
    padLiveSpec.renderSegment(padBrushStateRef.current, prev, curr, {
      ctx: pctx,
      sourceCanvas: paint,
      width: paint.width,
      height: paint.height,
      color: '#000000',
      rgb: { r: 0, g: 0, b: 0 },
      opacity: highIntensity,
      size: smudgeSize,
      baseDiameterPx: smudgeSize * paint.width,
    });
    padStrokeStateRef.current.lastPt = curr;
    flushPadDisplay();
  };

  const handlePadPointerUp = () => {
    padStrokeStateRef.current.active = false;
    padStrokeStateRef.current.lastPt = null;
    padBrushStateRef.current = null;
  };

  const smudgeMatrixFixture = useMemo(
    () => stressFixtures.find((f) => f.filename === 'stress-smudge-matrix-all-tools.png'),
    [stressFixtures],
  );

  return (
    <div className="gallery-view devlab-view" role="region" aria-label="Developer Lab">
      <header className="gallery-header">
        <div className="gallery-header-inner devlab-header-inner">
          <div className="devlab-brand">
            <FlaskConical size={20} />
            <h1 className="gallery-title">Dev Lab</h1>
            <span className="devlab-env-pill">LOCAL DEV ONLY</span>
          </div>

          <div className="gallery-tabs devlab-tabs" role="tablist" aria-label="Dev Lab sections">
            <button
              type="button"
              role="tab"
              aria-selected={section === 'home'}
              className={`gallery-tab ${section === 'home' ? 'active' : ''}`}
              onClick={() => onChangeSection('home')}
            >
              <FlaskConical size={14} />
              <span>Menu</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={section === 'vectorization'}
              className={`gallery-tab ${section === 'vectorization' ? 'active' : ''}`}
              onClick={() => onChangeSection('vectorization')}
            >
              <ImageIcon size={14} />
              <span>Vectorization</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={section === 'smudge'}
              className={`gallery-tab ${section === 'smudge' ? 'active' : ''}`}
              onClick={() => onChangeSection('smudge')}
            >
              <Paintbrush size={14} />
              <span>Smudge Matrix</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={section === 'colored'}
              className={`gallery-tab ${section === 'colored' ? 'active' : ''}`}
              onClick={() => onChangeSection('colored')}
            >
              <Palette size={14} />
              <span>Colored Previews</span>
            </button>
          </div>

          <div className="gallery-header-right">
            <button type="button" className="gallery-done-btn" onClick={onClose}>
              Done
            </button>
          </div>
        </div>
      </header>

      <div className="devlab-body">
        {indexError && (
          <div className="devlab-banner error">
            <span>Could not load local testdata index ({indexError}).</span>
            <button type="button" className="devlab-btn-secondary" onClick={() => void loadIndex()}>
              Retry
            </button>
          </div>
        )}

        {/* ===================================================================
            SECTION 1: HUB / SECRET MENU (/dev)
           =================================================================== */}
        {section === 'home' && (
          <div className="devlab-hub">
            <div className="devlab-hero-grid">
              <button
                type="button"
                className="devlab-nav-card"
                onClick={() => onChangeSection('vectorization')}
              >
                <div className="devlab-nav-card-icon vec">
                  <ImageIcon size={22} />
                </div>
                <div className="devlab-nav-card-body">
                  <div className="devlab-nav-card-top">
                    <h2>Vectorization Lab</h2>
                    <span className="devlab-count-pill">
                      {indexLoading ? '...' : `${indexData?.vectorization.length ?? 0} images`}
                    </span>
                  </div>
                  <p>
                    Inspect every testdata photo, sketch, illustration, and 3D render side by side:
                    original image to vectorized SVG, with swipe comparison and 1-click coloring.
                  </p>
                </div>
                <ArrowRight size={18} className="devlab-nav-arrow" />
              </button>

              <button
                type="button"
                className="devlab-nav-card"
                onClick={() => onChangeSection('smudge')}
              >
                <div className="devlab-nav-card-icon smudge">
                  <Paintbrush size={22} />
                </div>
                <div className="devlab-nav-card-body">
                  <div className="devlab-nav-card-top">
                    <h2>Smudge Interactions Matrix</h2>
                    <span className="devlab-count-pill">14 tools x 2 backdrops</span>
                  </div>
                  <p>
                    Live-rendered Smudge matrix across all 14 drawing tools on Dark-on-Light paper
                    and Light-on-Dark fills, plus an interactive scratchpad and Watercolor scrub
                    check.
                  </p>
                </div>
                <ArrowRight size={18} className="devlab-nav-arrow" />
              </button>

              <button
                type="button"
                className="devlab-nav-card"
                onClick={() => onChangeSection('colored')}
              >
                <div className="devlab-nav-card-icon colored">
                  <Palette size={22} />
                </div>
                <div className="devlab-nav-card-body">
                  <div className="devlab-nav-card-top">
                    <h2>Colored Previews Coverage</h2>
                    <span className="devlab-count-pill">
                      {coverageLoading
                        ? '...'
                        : coverageData
                          ? `${coverageData.covered} / ${coverageData.total} (${coverageData.pct.toFixed(1)}%)`
                          : 'Unavailable'}
                    </span>
                  </div>
                  <p>
                    Track which coloring sheets still need hand-colored examples (already-colored
                    source sheets count as covered), preview auto-colored outputs, and jump straight
                    into coloring any missing page.
                  </p>
                </div>
                <ArrowRight size={18} className="devlab-nav-arrow" />
              </button>
            </div>

            {/* Bulk Action Card: Add All Test Coloring Pages */}
            <section className="devlab-card">
              <div className="devlab-card-head">
                <div>
                  <h2>Test Coloring Pages</h2>
                  <p className="devlab-muted">
                    Import prebuilt PNG artworks from <code>testdata/</code> straight into My Book.
                  </p>
                </div>
                <div className="devlab-action-row">
                  <button
                    type="button"
                    className="devlab-btn-primary"
                    disabled={indexLoading || stressFixtures.length === 0 || importingKind !== null}
                    onClick={() => void handleAddFixtures('stress')}
                  >
                    {importingKind === 'stress' ? (
                      <Loader2 size={16} className="devlab-spin" />
                    ) : (
                      <Download size={16} />
                    )}
                    <span>
                      {importingKind === 'stress'
                        ? 'Adding Test Pages...'
                        : `Add All Test Coloring Pages (${stressFixtures.length})`}
                    </span>
                  </button>

                  {nonsensicalFixtures.length > 0 && (
                    <button
                      type="button"
                      className="devlab-btn-secondary"
                      disabled={indexLoading || importingKind !== null}
                      onClick={() => void handleAddFixtures('nonsensical')}
                    >
                      {importingKind === 'nonsensical' ? (
                        <Loader2 size={15} className="devlab-spin" />
                      ) : (
                        <Layers size={15} />
                      )}
                      <span>Add Malformed Fixtures ({nonsensicalFixtures.length})</span>
                    </button>
                  )}
                </div>
              </div>

              {importResult && (
                <div className="devlab-banner success">
                  <div className="devlab-banner-text">
                    <CheckCircle2 size={17} />
                    <span>
                      Added <strong>{importResult.added}</strong> {importResult.label} to My Book
                      {importResult.skipped > 0
                        ? ` (${importResult.skipped} intentionally corrupt files skipped).`
                        : '.'}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="devlab-btn-secondary"
                    onClick={() => {
                      onClose();
                      onOpenMyBook();
                    }}
                  >
                    <FolderHeart size={15} />
                    <span>Open My Book</span>
                  </button>
                </div>
              )}

              <button
                type="button"
                className="devlab-collapse-toggle"
                onClick={() => setShowFixtureList((prev) => !prev)}
                aria-expanded={showFixtureList}
              >
                {showFixtureList ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                <span>
                  Browse individual fixtures ({(indexData?.fixtures ?? []).length} PNG files in{' '}
                  <code>testdata/</code>)
                </span>
              </button>

              {showFixtureList && (
                <div className="devlab-fixture-list">
                  {(indexData?.fixtures ?? []).map((fixture) => (
                    <div key={fixture.filename} className="devlab-fixture-row">
                      <img
                        src={fixture.url}
                        alt={fixture.filename}
                        className="devlab-fixture-thumb"
                        loading="lazy"
                      />
                      <div className="devlab-fixture-meta">
                        <span className="devlab-fixture-name">{fixture.filename}</span>
                        <span className="devlab-fixture-sub">
                          <span className={`devlab-kind-pill ${fixture.kind}`}>
                            {fixture.kind}
                          </span>
                          <span>{formatKb(fixture.size)}</span>
                        </span>
                      </div>
                      <button
                        type="button"
                        className="devlab-btn-secondary"
                        disabled={importingKind !== null}
                        onClick={() => void handleOpenSingleFixture(fixture)}
                      >
                        Add & Open
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <p className="devlab-shortcut-note">
              Shortcut: press <kbd>Shift</kbd> + <kbd>Alt</kbd> + <kbd>D</kbd> anywhere in local dev
              or visit <code>/dev</code>, <code>/dev/vectorization</code>, <code>/dev/smudge</code>,
              or <code>/dev/colored</code>. Stripped completely from production builds.
            </p>
          </div>
        )}

        {/* ===================================================================
            SECTION 2: VECTORIZATION LAB (/dev/vectorization)
           =================================================================== */}
        {section === 'vectorization' && (
          <div className="devlab-vec">
            <div className="devlab-toolbar">
              <div className="devlab-filter-pills" role="group" aria-label="Filter by category">
                <button
                  type="button"
                  className={`devlab-pill-btn ${vecCategory === 'all' ? 'active' : ''}`}
                  onClick={() => setVecCategory('all')}
                >
                  All ({indexData?.vectorization.length ?? 0})
                </button>
                {vecCategories.map(([cat, count]) => (
                  <button
                    key={cat}
                    type="button"
                    className={`devlab-pill-btn ${vecCategory === cat ? 'active' : ''}`}
                    onClick={() => setVecCategory(cat)}
                  >
                    {cat} ({count})
                  </button>
                ))}
              </div>

              <div className="devlab-toolbar-right">
                <label className="devlab-search">
                  <Search size={14} />
                  <input
                    type="search"
                    value={vecSearch}
                    onChange={(e) => setVecSearch(e.target.value)}
                    placeholder="Filter cases..."
                  />
                </label>

                <label className="devlab-checkbox">
                  <input
                    type="checkbox"
                    checked={showLegacySvg}
                    onChange={(e) => setShowLegacySvg(e.target.checked)}
                  />
                  <span>Show legacy baseline</span>
                </label>
              </div>
            </div>

            {indexLoading ? (
              <div className="devlab-empty">
                <Loader2 size={22} className="devlab-spin" />
                <span>Loading vectorization manifest...</span>
              </div>
            ) : (
              <div className="devlab-vec-grid">
                {filteredVectorization.map((item) => {
                  const origUrl = `/__dev/testdata/vectorization/${item.inputRel}`;
                  const vecUrl = `/__dev/testdata/vectorization/${item.outputSvgRel}`;
                  const legacyUrl = `/__dev/testdata/vectorization/${item.legacySvgRel}`;
                  return (
                    <article key={item.name} className="devlab-vec-card">
                      <div className="devlab-vec-card-head">
                        <div>
                          <h3>{item.name}</h3>
                          <p className="devlab-muted">{item.note}</p>
                        </div>
                        <div className="devlab-vec-badges">
                          <span className="devlab-kind-pill">{item.category}</span>
                          <span className="devlab-metric-pill">{item.route}</span>
                          <span className="devlab-metric-pill">{item.totalMs} ms</span>
                          <span className="devlab-metric-pill">{formatKb(item.svgBytes)}</span>
                        </div>
                      </div>

                      <div className={`devlab-vec-pair ${showLegacySvg ? 'three-up' : ''}`}>
                        <figure className="devlab-vec-pane">
                          <figcaption>Original</figcaption>
                          <div className="devlab-vec-frame">
                            <img src={origUrl} alt={`${item.name} original`} loading="lazy" />
                          </div>
                        </figure>

                        <div className="devlab-vec-arrow" aria-hidden="true">
                          <ArrowRight size={18} />
                        </div>

                        <figure className="devlab-vec-pane">
                          <figcaption>Vectorized SVG</figcaption>
                          <div className="devlab-vec-frame paper">
                            <img src={vecUrl} alt={`${item.name} vectorized`} loading="lazy" />
                          </div>
                        </figure>

                        {showLegacySvg && (
                          <figure className="devlab-vec-pane">
                            <figcaption>Legacy ({formatKb(item.legacySvgBytes)})</figcaption>
                            <div className="devlab-vec-frame paper">
                              <img
                                src={legacyUrl}
                                alt={`${item.name} legacy vectorized`}
                                loading="lazy"
                              />
                            </div>
                          </figure>
                        )}
                      </div>

                      <div className="devlab-vec-card-foot">
                        <div className="devlab-swatches">
                          {(item.suggestedColors ?? []).map((hex) => (
                            <span
                              key={hex}
                              className="devlab-swatch"
                              style={{ background: hex }}
                              title={hex}
                            />
                          ))}
                        </div>
                        <div className="devlab-action-row">
                          <button
                            type="button"
                            className="devlab-btn-secondary"
                            onClick={() => {
                              setCompareSplit(50);
                              setCompareItem(item);
                            }}
                          >
                            <SlidersHorizontal size={14} />
                            <span>Swipe Compare</span>
                          </button>
                          <button
                            type="button"
                            className="devlab-btn-primary compact"
                            disabled={openingVecName !== null}
                            onClick={() => void handleColorVectorized(item)}
                          >
                            {openingVecName === item.name ? (
                              <Loader2 size={14} className="devlab-spin" />
                            ) : (
                              <Sparkles size={14} />
                            )}
                            <span>Color This</span>
                          </button>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* ===================================================================
            SECTION 3: SMUDGE INTERACTIONS MATRIX (/dev/smudge)
           =================================================================== */}
        {section === 'smudge' && (
          <div className="devlab-smudge">
            {/* Live controls bar */}
            <section className="devlab-card devlab-smudge-controls">
              <div className="devlab-control-group">
                <label>
                  <span>Smudge Size: {Math.round(smudgeSize * 100)}%</span>
                  <input
                    type="range"
                    min={0.03}
                    max={0.14}
                    step={0.005}
                    value={smudgeSize}
                    onChange={(e) => setSmudgeSize(Number(e.target.value))}
                  />
                </label>
                <label>
                  <span>Medium Cross: {Math.round(medIntensity * 100)}%</span>
                  <input
                    type="range"
                    min={0.2}
                    max={0.9}
                    step={0.05}
                    value={medIntensity}
                    onChange={(e) => setMedIntensity(Number(e.target.value))}
                  />
                </label>
                <label>
                  <span>High Cross: {Math.round(highIntensity * 100)}%</span>
                  <input
                    type="range"
                    min={0.4}
                    max={1}
                    step={0.05}
                    value={highIntensity}
                    onChange={(e) => setHighIntensity(Number(e.target.value))}
                  />
                </label>
                <label className="devlab-color-input">
                  <span>Dark ink</span>
                  <input
                    type="color"
                    value={darkInkColor}
                    onChange={(e) => setDarkInkColor(e.target.value)}
                  />
                </label>
                <label className="devlab-color-input">
                  <span>Light ink</span>
                  <input
                    type="color"
                    value={lightInkColor}
                    onChange={(e) => setLightInkColor(e.target.value)}
                  />
                </label>
              </div>

              <div className="devlab-action-row">
                {matrixRenderMs !== null && (
                  <span className="devlab-metric-pill">
                    Rendered live in {matrixRenderMs.toFixed(0)} ms
                  </span>
                )}
                <button
                  type="button"
                  className="devlab-btn-secondary"
                  onClick={() => setMatrixNonce((n) => n + 1)}
                >
                  <RefreshCw size={14} />
                  <span>Re-render</span>
                </button>
                {smudgeMatrixFixture && (
                  <button
                    type="button"
                    className="devlab-btn-primary compact"
                    disabled={importingKind !== null}
                    onClick={() => void handleOpenSingleFixture(smudgeMatrixFixture)}
                  >
                    <Paintbrush size={14} />
                    <span>Open Matrix in Canvas</span>
                  </button>
                )}
              </div>
            </section>

            {/* Interactive Scratchpad + Watercolor Scrub Regression Check */}
            <div className="devlab-smudge-top-grid">
              <section className="devlab-card">
                <div className="devlab-card-head compact">
                  <div>
                    <h3>Interactive Smudge Scratchpad</h3>
                    <p className="devlab-muted">
                      Drag directly across the canvas to test Smudge live at{' '}
                      {Math.round(highIntensity * 100)}% intensity.
                    </p>
                  </div>
                  <div className="devlab-action-row">
                    <select
                      className="devlab-select"
                      value={padTool}
                      onChange={(e) => setPadTool(Number(e.target.value) as StrokeTool)}
                      aria-label="Scratchpad tool"
                    >
                      {SMUDGE_MATRIX_TOOLS.map((item) => (
                        <option key={item.tool} value={item.tool}>
                          {item.name}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="devlab-btn-secondary"
                      onClick={() => setPadBackdrop((b) => (b === 'light' ? 'dark' : 'light'))}
                    >
                      {padBackdrop === 'light' ? 'Dark on Light' : 'Light on Dark'}
                    </button>
                    <button
                      type="button"
                      className="devlab-btn-secondary"
                      onClick={() => setPadResetNonce((n) => n + 1)}
                    >
                      Reset
                    </button>
                  </div>
                </div>
                <canvas
                  ref={padCanvasRef}
                  width={520}
                  height={120}
                  className="devlab-scratchpad-canvas"
                  onPointerDown={handlePadPointerDown}
                  onPointerMove={handlePadPointerMove}
                  onPointerUp={handlePadPointerUp}
                  onPointerCancel={handlePadPointerUp}
                />
              </section>

              <section className="devlab-card">
                <div className="devlab-card-head compact">
                  <div>
                    <h3>Watercolor 4x Back-and-Forth Scrub Check</h3>
                    <p className="devlab-muted">
                      Left half untouched black watercolor; right half scrubbed 4x with Smudge.
                    </p>
                  </div>
                  {wcAlphaReport && (
                    <span className="devlab-metric-pill">
                      Max alpha: {wcAlphaReport.before} -&gt; {wcAlphaReport.after} / 255
                    </span>
                  )}
                </div>
                <canvas
                  ref={wcScrubCanvasRef}
                  width={520}
                  height={120}
                  className="devlab-wc-scrub-canvas"
                />
              </section>
            </div>

            {/* Full 14-tool x 2-backdrop live matrix */}
            <section className="devlab-card devlab-matrix-card">
              <div className="devlab-matrix-header">
                <div className="devlab-matrix-col-tool">Tool</div>
                <div className="devlab-matrix-col">
                  <strong>Dark on Light Paper</strong>
                  <div className="devlab-matrix-sublabels">
                    <span>{Math.round(medIntensity * 100)}% cross</span>
                    <span>{Math.round(highIntensity * 100)}% cross</span>
                    <span>80% pull-out</span>
                  </div>
                </div>
                <div className="devlab-matrix-col">
                  <strong>Light on Dark Fill (#18181B)</strong>
                  <div className="devlab-matrix-sublabels">
                    <span>{Math.round(medIntensity * 100)}% cross</span>
                    <span>{Math.round(highIntensity * 100)}% cross</span>
                    <span>80% pull-out</span>
                  </div>
                </div>
              </div>

              <div className="devlab-matrix-rows">
                {SMUDGE_MATRIX_TOOLS.map((cfg, idx) => (
                  <div key={cfg.tool} className="devlab-matrix-row">
                    <div className="devlab-matrix-col-tool">
                      <strong>{cfg.name}</strong>
                      <span className="devlab-muted">op {Math.round(cfg.opacity * 100)}%</span>
                    </div>
                    <div className="devlab-matrix-col">
                      <canvas
                        ref={(el) => {
                          lightCanvasRefs.current[idx] = el;
                        }}
                        width={CELL_W}
                        height={CELL_H}
                        className="devlab-matrix-canvas light"
                      />
                    </div>
                    <div className="devlab-matrix-col">
                      <canvas
                        ref={(el) => {
                          darkCanvasRefs.current[idx] = el;
                        }}
                        width={CELL_W}
                        height={CELL_H}
                        className="devlab-matrix-canvas dark"
                      />
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </div>
        )}

        {/* ===================================================================
            SECTION 4: COLORED PREVIEWS COVERAGE (/dev/colored)
           =================================================================== */}
        {section === 'colored' && (
          <div className="devlab-colored">
            {coverageError && (
              <div className="devlab-banner error">
                <span>Could not load colored preview coverage ({coverageError}).</span>
                <button
                  type="button"
                  className="devlab-btn-secondary"
                  onClick={() => void loadCoverage()}
                >
                  Retry
                </button>
              </div>
            )}

            <section className="devlab-card">
              <div className="devlab-card-head">
                <div>
                  <h2>Colored Preview Coverage</h2>
                  <p className="devlab-muted">
                    Counts hand-colored overrides in <code>assets/colored-sheets/</code> and
                    already-colored source sheets (like Pokemon and the colored app logo) as
                    covered. Run <code>pnpm run generate:thumbs</code> after adding new PNGs.
                  </p>
                </div>
                <div className="devlab-action-row">
                  <div className="devlab-filter-pills" role="group" aria-label="Catalog scope">
                    <button
                      type="button"
                      className={`devlab-pill-btn ${covScope === 'all' ? 'active' : ''}`}
                      onClick={() => setCovScope('all')}
                    >
                      All ({coverageData?.total ?? 0})
                    </button>
                    <button
                      type="button"
                      className={`devlab-pill-btn ${covScope === 'bundled' ? 'active' : ''}`}
                      onClick={() => setCovScope('bundled')}
                    >
                      Bundled ({coverageData?.bundled.total ?? 0})
                    </button>
                    <button
                      type="button"
                      className={`devlab-pill-btn ${covScope === 'external' ? 'active' : ''}`}
                      onClick={() => setCovScope('external')}
                    >
                      External ({(coverageData?.total ?? 0) - (coverageData?.bundled.total ?? 0)})
                    </button>
                  </div>
                  <button
                    type="button"
                    className="devlab-btn-secondary compact"
                    disabled={coverageLoading}
                    onClick={() => void loadCoverage()}
                  >
                    <RefreshCw size={14} className={coverageLoading ? 'devlab-spin' : ''} />
                    <span>Refresh</span>
                  </button>
                </div>
              </div>

              <div className="devlab-cov-stats">
                <div className="devlab-cov-stat covered">
                  <span className="devlab-cov-stat-label">Covered</span>
                  <strong>
                    {covScopeStats.covered} / {covScopeStats.total}
                  </strong>
                  <span className="devlab-cov-stat-sub">
                    {covScopeStats.pct.toFixed(1)}% total
                  </span>
                </div>
                <div className="devlab-cov-stat manual">
                  <span className="devlab-cov-stat-label">Hand-colored</span>
                  <strong>{covScopeStats.manual}</strong>
                  <span className="devlab-cov-stat-sub">assets/colored-sheets/</span>
                </div>
                <div className="devlab-cov-stat source">
                  <span className="devlab-cov-stat-label">Source-colored</span>
                  <strong>{covScopeStats.sourceColored}</strong>
                  <span className="devlab-cov-stat-sub">counted as covered</span>
                </div>
                <div className="devlab-cov-stat accepted">
                  <span className="devlab-cov-stat-label">Accepted</span>
                  <strong>{covScopeStats.accepted}</strong>
                  <span className="devlab-cov-stat-sub">approved auto/AI</span>
                </div>
                <div className="devlab-cov-stat missing">
                  <span className="devlab-cov-stat-label">Missing examples</span>
                  <strong>{covScopeStats.missing}</strong>
                  <span className="devlab-cov-stat-sub">needs review or art</span>
                </div>
              </div>

              <div
                className="devlab-cov-bar"
                role="progressbar"
                aria-valuenow={Math.round(covScopeStats.pct)}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label="Colored preview coverage"
              >
                <div
                  className="devlab-cov-bar-seg manual"
                  style={{
                    width: `${covScopeStats.total > 0 ? (covScopeStats.manual / covScopeStats.total) * 100 : 0}%`,
                  }}
                  title={`Hand-colored: ${covScopeStats.manual}`}
                />
                <div
                  className="devlab-cov-bar-seg source"
                  style={{
                    width: `${covScopeStats.total > 0 ? (covScopeStats.sourceColored / covScopeStats.total) * 100 : 0}%`,
                  }}
                  title={`Already-colored source: ${covScopeStats.sourceColored}`}
                />
                <div
                  className="devlab-cov-bar-seg accepted"
                  style={{
                    width: `${covScopeStats.total > 0 ? (covScopeStats.accepted / covScopeStats.total) * 100 : 0}%`,
                  }}
                  title={`Accepted auto-colored: ${covScopeStats.accepted}`}
                />
              </div>

              {coverageData && coverageData.unmatchedFiles.length > 0 && (
                <div className="devlab-banner error">
                  <span>
                    Unmatched files in <code>assets/colored-sheets/</code>:{' '}
                    {coverageData.unmatchedFiles.join(', ')}
                  </span>
                </div>
              )}

              <div className="devlab-cov-cat-grid">
                {covCategoryStats.map((cat) => {
                  const pct = cat.total > 0 ? (cat.covered / cat.total) * 100 : 0;
                  const active = covCategory === cat.category;
                  return (
                    <button
                      key={cat.category}
                      type="button"
                      className={`devlab-cov-cat-chip ${active ? 'active' : ''} ${cat.missing === 0 ? 'complete' : ''}`}
                      onClick={() =>
                        setCovCategory((prev) => (prev === cat.category ? 'all' : cat.category))
                      }
                    >
                      <div className="devlab-cov-cat-top">
                        <strong>{cat.category}</strong>
                        <span>
                          {cat.covered}/{cat.total}
                        </span>
                      </div>
                      <div className="devlab-cov-cat-track">
                        <span style={{ width: `${pct}%` }} />
                      </div>
                      <div className="devlab-cov-cat-sub">
                        {cat.missing === 0 ? 'All covered' : `${cat.missing} missing`}
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>

            <div className="devlab-toolbar">
              <div className="devlab-filter-pills" role="group" aria-label="Filter by status">
                <button
                  type="button"
                  className={`devlab-pill-btn ${covStatus === 'missing' ? 'active' : ''}`}
                  onClick={() => setCovStatus('missing')}
                >
                  Missing ({covScopeStats.missing})
                </button>
                {covScopeStats.lowFill > 0 && (
                  <button
                    type="button"
                    className={`devlab-pill-btn ${covStatus === 'low-fill' ? 'active' : ''}`}
                    onClick={() => setCovStatus('low-fill')}
                    title="Open-stroke sketches where flood-fill covers under 8% of the page"
                  >
                    Low-fill ({covScopeStats.lowFill})
                  </button>
                )}
                {covScopeStats.daily > 0 && (
                  <button
                    type="button"
                    className={`devlab-pill-btn ${covStatus === 'daily' ? 'active' : ''}`}
                    onClick={() => setCovStatus('daily')}
                    title="All daily coloring sheets ordered chronologically"
                  >
                    Daily ({covScopeStats.daily})
                  </button>
                )}
                {covScopeStats.scheduled > 0 && (
                  <button
                    type="button"
                    className={`devlab-pill-btn ${covStatus === 'scheduled' ? 'active' : ''}`}
                    onClick={() => setCovStatus('scheduled')}
                    title="Upcoming scheduled daily sheets hidden from users until their date"
                  >
                    Scheduled ({covScopeStats.scheduled})
                  </button>
                )}
                <button
                  type="button"
                  className={`devlab-pill-btn ${covStatus === 'covered' ? 'active' : ''}`}
                  onClick={() => setCovStatus('covered')}
                >
                  Covered ({covScopeStats.covered})
                </button>
                <button
                  type="button"
                  className={`devlab-pill-btn ${covStatus === 'manual' ? 'active' : ''}`}
                  onClick={() => setCovStatus('manual')}
                >
                  Hand-colored ({covScopeStats.manual})
                </button>
                <button
                  type="button"
                  className={`devlab-pill-btn ${covStatus === 'source-colored' ? 'active' : ''}`}
                  onClick={() => setCovStatus('source-colored')}
                >
                  Source-colored ({covScopeStats.sourceColored})
                </button>
                <button
                  type="button"
                  className={`devlab-pill-btn ${covStatus === 'accepted' ? 'active' : ''}`}
                  onClick={() => setCovStatus('accepted')}
                >
                  Accepted ({covScopeStats.accepted})
                </button>
                <button
                  type="button"
                  className={`devlab-pill-btn ${covStatus === 'all' ? 'active' : ''}`}
                  onClick={() => setCovStatus('all')}
                >
                  All ({covScopeStats.total})
                </button>
              </div>

              <div className="devlab-toolbar-right">
                {covCategory !== 'all' && (
                  <button
                    type="button"
                    className="devlab-btn-secondary compact"
                    onClick={() => setCovCategory('all')}
                  >
                    Category: {covCategory} x
                  </button>
                )}
                <label className="devlab-search">
                  <Search size={14} />
                  <input
                    type="search"
                    value={covSearch}
                    onChange={(e) => setCovSearch(e.target.value)}
                    placeholder="Filter sheets or ID..."
                  />
                </label>
              </div>
            </div>

            {coverageLoading && !coverageData ? (
              <div className="devlab-empty">
                <Loader2 size={22} className="devlab-spin" />
                <span>Scanning colored sheet coverage...</span>
              </div>
            ) : covFilteredEntries.length === 0 ? (
              <div className="devlab-empty">
                <span>No sheets match the current filters.</span>
              </div>
            ) : (
              <>
                <div className="devlab-cov-count-line">
                  Showing {Math.min(covVisibleLimit, covFilteredEntries.length)} of{' '}
                  {covFilteredEntries.length} matching sheets
                </div>
                <div className="devlab-cov-grid">
                  {covFilteredEntries.slice(0, covVisibleLimit).map((entry) => (
                    <article key={entry.id} className="devlab-cov-card">
                      <button
                        type="button"
                        className="devlab-cov-card-thumbs"
                        aria-label={`Inspect larger preview of ${entry.title}`}
                        onClick={() => setInspectEntryId(entry.id)}
                      >
                        {entry.origin === 'bundled' && entry.thumbBwUrl && entry.thumbColoredUrl ? (
                          <>
                            <div className="devlab-cov-thumb-pane">
                              <img src={entry.thumbBwUrl} alt={`${entry.title} outline`} loading="lazy" />
                              <span>B&amp;W</span>
                            </div>
                            <div className="devlab-cov-thumb-pane">
                              <img
                                src={entry.thumbColoredUrl}
                                alt={`${entry.title} colored`}
                                loading="lazy"
                              />
                              <span>
                                {entry.source === 'manual'
                                  ? 'Hand'
                                  : entry.source === 'source-colored'
                                    ? 'Source'
                                    : entry.hasRegionPlan
                                      ? 'AI'
                                      : 'Auto'}
                              </span>
                            </div>
                          </>
                        ) : (
                          <div className="devlab-cov-thumb-pane single">
                            {entry.thumbBwUrl && (
                              <img src={entry.thumbBwUrl} alt={entry.title} loading="lazy" />
                            )}
                            <span>{entry.source === 'source-colored' ? 'Source' : 'External'}</span>
                          </div>
                        )}
                        <span className="devlab-cov-zoom-hint" aria-hidden="true">
                          <Maximize2 size={12} />
                        </span>
                      </button>

                      <div className="devlab-cov-card-body">
                        <div className="devlab-cov-card-head">
                          <h3 title={entry.title}>{entry.title}</h3>
                          <span className={`devlab-cov-badge ${entry.source}`}>
                            {entry.source === 'manual'
                              ? 'Hand-colored'
                              : entry.source === 'source-colored'
                                ? 'Source-colored'
                                : entry.source === 'accepted'
                                  ? 'Accepted'
                                  : entry.hasRegionPlan
                                    ? 'AI-colored'
                                    : 'Auto-colored'}
                          </span>
                        </div>
                        <div className="devlab-cov-card-meta">
                          <code>{entry.id}</code>
                          <span className="devlab-kind-pill">{entry.category}</span>
                          {entry.dailyDate && (
                            <span className="devlab-kind-pill">Daily {entry.dailyDate}</span>
                          )}
                          {entry.origin !== 'bundled' && (
                            <span className="devlab-kind-pill">{entry.origin}</span>
                          )}
                        </div>
                        {entry.overrideFile && (
                          <div className="devlab-cov-override" title={entry.overrideFile}>
                            File: <code>{entry.overrideFile}</code>
                          </div>
                        )}
                        {(entry.source === 'auto' || entry.source === 'accepted') &&
                          entry.paletteName &&
                          entry.paletteColors && (
                            <div className="devlab-cov-palette" title={entry.paletteId ?? entry.paletteName}>
                              <span className="devlab-cov-palette-dots" aria-hidden="true">
                                {entry.paletteColors.slice(0, 6).map((hex, i) => (
                                  <i key={`${entry.id}-c-${i}`} style={{ backgroundColor: hex }} />
                                ))}
                              </span>
                              <span>{entry.paletteName}</span>
                            </div>
                          )}
                      </div>

                      <div className="devlab-cov-card-foot">
                        {(entry.source === 'auto' || entry.source === 'accepted') && (
                          <button
                            type="button"
                            className={`devlab-btn-secondary compact ${entry.source === 'accepted' ? '' : 'devlab-btn-accept'}`}
                            disabled={togglingAcceptedId === entry.id}
                            onClick={() => void handleToggleAccepted(entry)}
                          >
                            {togglingAcceptedId === entry.id ? (
                              <Loader2 size={13} className="devlab-spin" />
                            ) : entry.source === 'accepted' ? (
                              <RotateCcw size={13} />
                            ) : (
                              <Check size={13} />
                            )}
                            <span>{entry.source === 'accepted' ? 'Unaccept' : 'Accept'}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          className="devlab-btn-secondary compact"
                          disabled={openingCovSheetId !== null}
                          onClick={() => {
                            setOpeningCovSheetId(entry.id);
                            void Promise.resolve(
                              onOpenSheet(entry.id, {
                                prefillAutoColor:
                                  entry.source === 'auto' || entry.source === 'accepted',
                                paletteColors: entry.paletteColors ?? undefined,
                              }),
                            ).finally(() => {
                              setOpeningCovSheetId((prev) => (prev === entry.id ? null : prev));
                            });
                          }}
                        >
                          {openingCovSheetId === entry.id ? (
                            <Loader2 size={13} className="devlab-spin" />
                          ) : (
                            <Paintbrush size={13} />
                          )}
                          <span>
                            {openingCovSheetId === entry.id
                              ? 'Preparing...'
                              : entry.source === 'auto' || entry.source === 'accepted'
                                ? 'Open to Color'
                                : 'Open Sheet'}
                          </span>
                        </button>
                      </div>
                    </article>
                  ))}
                </div>

                {covVisibleLimit < covFilteredEntries.length && (
                  <div className="devlab-cov-more">
                    <button
                      type="button"
                      className="devlab-btn-secondary"
                      onClick={() => setCovVisibleLimit((prev) => prev + 60)}
                    >
                      Show 60 more ({covFilteredEntries.length - covVisibleLimit} remaining)
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {/* Large High-Res Colored Preview Lightbox for /dev/colored */}
      {inspectEntry && (
        <div
          className="devlab-lightbox-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={`Inspect colored preview for ${inspectEntry.title}`}
          onClick={() => setInspectEntryId(null)}
        >
          <div
            className="devlab-lightbox devlab-cov-lightbox"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="devlab-lightbox-head">
              <div className="devlab-cov-lightbox-title">
                <strong>{inspectEntry.title}</strong>
                <span className={`devlab-cov-badge ${inspectEntry.source}`}>
                  {inspectEntry.source === 'manual'
                    ? 'Hand-colored'
                    : inspectEntry.source === 'source-colored'
                      ? 'Source-colored'
                      : inspectEntry.source === 'accepted'
                        ? 'Accepted'
                        : inspectEntry.hasRegionPlan
                          ? 'AI-colored'
                          : 'Auto-colored'}
                </span>
                {inspectIndex >= 0 && (
                  <span className="devlab-muted">
                    {inspectIndex + 1} / {covFilteredEntries.length}
                  </span>
                )}
              </div>
              <div className="devlab-cov-lightbox-head-actions">
                <button
                  type="button"
                  className={`devlab-btn-secondary compact ${inspectSideBySide ? 'is-active' : ''}`}
                  onClick={() => setInspectSideBySide((prev) => !prev)}
                  title="Toggle side-by-side outline comparison (B)"
                >
                  <Columns2 size={14} />
                  <span>{inspectSideBySide ? 'Colored Only' : 'Side-by-Side'}</span>
                </button>
                <button
                  type="button"
                  className="devlab-icon-close"
                  aria-label="Close preview modal"
                  onClick={() => setInspectEntryId(null)}
                >
                  <X size={18} />
                </button>
              </div>
            </div>

            <div className={`devlab-cov-lightbox-stage ${inspectSideBySide ? 'split' : 'single'}`}>
              {inspectSideBySide && (
                <figure className="devlab-cov-lightbox-pane">
                  <div className="devlab-cov-lightbox-frame">
                    <img
                      src={inspectEntry.svgUrl || inspectEntry.thumbBwUrl || ''}
                      alt={`${inspectEntry.title} outline`}
                    />
                  </div>
                  <figcaption>B&amp;W Outline</figcaption>
                </figure>
              )}

              <figure className="devlab-cov-lightbox-pane">
                <div className="devlab-cov-lightbox-frame">
                  <img
                    src={
                      inspectHiResUrl ||
                      inspectEntry.thumbColoredUrl ||
                      inspectEntry.thumbBwUrl ||
                      ''
                    }
                    alt={`${inspectEntry.title} colored preview`}
                  />
                  {inspectHiResLoading && (
                    <span className="devlab-cov-hires-pill">
                      <Loader2 size={12} className="devlab-spin" />
                      Rendering crisp preview...
                    </span>
                  )}
                </div>
                {inspectSideBySide && (
                  <figcaption>
                    {inspectEntry.source === 'manual'
                      ? 'Hand-Colored'
                      : inspectEntry.source === 'source-colored'
                        ? 'Source-Colored'
                        : inspectEntry.hasRegionPlan
                          ? 'AI-Colored (720px)'
                          : 'Auto-Colored'}
                  </figcaption>
                )}
              </figure>
            </div>

            <div className="devlab-cov-lightbox-foot">
              <div className="devlab-cov-lightbox-nav">
                <button
                  type="button"
                  className="devlab-btn-secondary compact"
                  disabled={covFilteredEntries.length <= 1}
                  onClick={() => handleStepInspect(-1)}
                >
                  <ChevronLeft size={15} />
                  <span>Prev</span>
                </button>
                <button
                  type="button"
                  className="devlab-btn-secondary compact"
                  disabled={covFilteredEntries.length <= 1}
                  onClick={() => handleStepInspect(1)}
                >
                  <span>Next</span>
                  <ChevronRight size={15} />
                </button>
                <span className="devlab-cov-lightbox-keys">
                  <kbd>←</kbd> <kbd>→</kbd> step &middot; <kbd>A</kbd> accept &middot; <kbd>B</kbd>{' '}
                  compare &middot; <kbd>O</kbd> color
                </span>
              </div>

              <div className="devlab-cov-lightbox-actions">
                {(inspectEntry.source === 'auto' || inspectEntry.source === 'accepted') && (
                  <button
                    type="button"
                    className={`devlab-btn-secondary compact ${inspectEntry.source === 'accepted' ? '' : 'devlab-btn-accept'}`}
                    disabled={togglingAcceptedId === inspectEntry.id}
                    onClick={() => void handleInspectAccept()}
                  >
                    {togglingAcceptedId === inspectEntry.id ? (
                      <Loader2 size={14} className="devlab-spin" />
                    ) : inspectEntry.source === 'accepted' ? (
                      <RotateCcw size={14} />
                    ) : (
                      <Check size={14} />
                    )}
                    <span>{inspectEntry.source === 'accepted' ? 'Unaccept' : 'Accept & Next'}</span>
                  </button>
                )}
                <button
                  type="button"
                  className="devlab-btn-primary compact"
                  disabled={openingCovSheetId !== null}
                  onClick={() => {
                    const target = inspectEntry;
                    setInspectEntryId(null);
                    setOpeningCovSheetId(target.id);
                    void Promise.resolve(
                      onOpenSheet(target.id, {
                        prefillAutoColor: target.source === 'auto' || target.source === 'accepted',
                        paletteColors: target.paletteColors ?? undefined,
                      }),
                    ).finally(() => {
                      setOpeningCovSheetId((prev) => (prev === target.id ? null : prev));
                    });
                  }}
                >
                  <Paintbrush size={14} />
                  <span>
                    {inspectEntry.source === 'auto' || inspectEntry.source === 'accepted'
                      ? 'Open to Color'
                      : 'Open Sheet'}
                  </span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Swipe Compare Lightbox Modal for Vectorization */}
      {compareItem && (
        <div
          className="devlab-lightbox-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={`Swipe compare ${compareItem.name}`}
          onClick={() => setCompareItem(null)}
        >
          <div className="devlab-lightbox" onClick={(e) => e.stopPropagation()}>
            <div className="devlab-lightbox-head">
              <div>
                <strong>{compareItem.name}</strong>
                <span className="devlab-muted">
                  {' '}
                  ({compareItem.route}, {compareItem.totalMs} ms, {formatKb(compareItem.svgBytes)})
                </span>
              </div>
              <button
                type="button"
                className="devlab-icon-close"
                aria-label="Close compare modal"
                onClick={() => setCompareItem(null)}
              >
                <X size={18} />
              </button>
            </div>

            <div className="devlab-swipe-stage">
              <img
                src={`/__dev/testdata/vectorization/${compareItem.outputSvgRel}`}
                alt={`${compareItem.name} vectorized`}
                className="devlab-swipe-img vec"
              />
              <div
                className="devlab-swipe-overlay"
                style={{ clipPath: `inset(0 ${100 - compareSplit}% 0 0)` }}
              >
                <img
                  src={`/__dev/testdata/vectorization/${compareItem.inputRel}`}
                  alt={`${compareItem.name} original`}
                  className="devlab-swipe-img orig"
                />
              </div>
              <div className="devlab-swipe-divider" style={{ left: `${compareSplit}%` }} />
            </div>

            <div className="devlab-swipe-controls">
              <span>Original</span>
              <input
                type="range"
                min={0}
                max={100}
                value={compareSplit}
                onChange={(e) => setCompareSplit(Number(e.target.value))}
                aria-label="Compare split position"
              />
              <span>Vectorized</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default DevLabView;
