import type { CardCropPreset } from '../types/sheets';
import {
  decodeHeicToPngBlob,
  decodePsdToCanvas,
  detectImportFormat,
  extractArtArchivePreviewBlob,
  inferRasterMimeFromBytes,
  isHeicBytes,
  readBlobBytes,
  renderPdfPagesToCanvases,
} from './importFormats';
import {
  createImportAbortError,
  isImportAbortError,
  vectorizeRasterOffMainThread,
} from './lineArtVectorizeWorkerClient';
import {
  extractPaletteFromRgba,
  isShadedOrColoredRaster,
  type VectorizeStage,
} from './rasterLineArtCore';

export {
  createImportAbortError,
  extractPaletteFromRgba,
  isImportAbortError,
  isShadedOrColoredRaster,
  type VectorizeStage,
};

export interface PreparedLineArt {
  /** Canonical logical canvas width (deterministic across devices) */
  width: number;
  /** Canonical logical canvas height (deterministic across devices) */
  height: number;
  /** Transparent overlay canvas containing crisp black line-art ink */
  lineOverlayCanvas: HTMLCanvasElement;
  /** Transparent canvas containing animator-blue guide ink for Trace mode */
  traceGuideCanvas: HTMLCanvasElement;
  /** Binary boundary mask for flood-fill (1 = outline boundary, 0 = fillable region) */
  boundaryMask: Uint8Array;
  /** Canonical SVG markup of the base line-art sheet (for self-contained protobuf saves) */
  sourceSvg?: string;
}

const CANONICAL_MAX_DIM = 1200;
const MAX_CACHED_SHEETS = 8;
const SHEET_FETCH_TIMEOUT_MS = 15_000;
const IMAGE_LOAD_TIMEOUT_MS = 12_000;
const IMAGE_DECODE_TIMEOUT_MS = 1500;
const preparedCache = new Map<string, Promise<PreparedLineArt>>();
const resolvedCache = new Map<string, PreparedLineArt>();
const svgTextCache = new Map<string, string>();

async function fetchWithTimeout(
  url: string,
  timeoutMs = SHEET_FETCH_TIMEOUT_MS,
): Promise<Response> {
  if (typeof AbortController === 'undefined') {
    return fetch(url);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { signal: controller.signal });
  } catch (err) {
    if (controller.signal.aborted) {
      throw new Error(`Timed out loading coloring sheet (${Math.round(timeoutMs / 1000)}s)`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function storeSvgTextCache(key: string, svg: string): void {
  svgTextCache.delete(key);
  svgTextCache.set(key, svg);
  while (svgTextCache.size > 32) {
    const oldest = svgTextCache.keys().next().value;
    if (!oldest) break;
    svgTextCache.delete(oldest);
  }
}

export async function resolveSheetSvgText(
  svgUrl: string,
  cropPreset?: CardCropPreset,
): Promise<string> {
  const key = `${svgUrl}::${cropPreset ?? ''}`;
  const cached = svgTextCache.get(key);
  if (cached) return cached;

  let svgText: string;
  if (/^https?:\/\//i.test(svgUrl) || /^data:image\/(?!svg\+xml)/i.test(svgUrl)) {
    const remote = await fetchRemoteSheetAsLineArt(svgUrl, cropPreset);
    svgText = remote.svg;
  } else {
    const res = await fetchWithTimeout(svgUrl);
    if (!res.ok) throw new Error(`Failed to load sheet: ${res.status}`);
    const rawSvg = await res.text();
    const { svg, converted } = convertColoredSvgToLineArt(rawSvg);
    svgText = converted ? svg : rawSvg;
  }
  storeSvgTextCache(key, svgText);
  return svgText;
}

export function getCachedLineArt(cacheKey: string): PreparedLineArt | undefined {
  const hit = resolvedCache.get(cacheKey);
  if (hit) {
    // Refresh LRU order
    resolvedCache.delete(cacheKey);
    resolvedCache.set(cacheKey, hit);
  }
  return hit;
}

export function clearCachedLineArt(cacheKey: string): void {
  preparedCache.delete(cacheKey);
  const evicted = resolvedCache.get(cacheKey);
  resolvedCache.delete(cacheKey);
  if (evicted) {
    evicted.lineOverlayCanvas.width = 0;
    evicted.lineOverlayCanvas.height = 0;
    evicted.traceGuideCanvas.width = 0;
    evicted.traceGuideCanvas.height = 0;
  }
}

export function prepareSvgForImageLoad(svgText: string, width: number, height: number): string {
  return svgText.replace(/<svg\b([^>]*)>/i, (_m, attrs: string) => {
    const stripped = attrs
      .replace(/\bwidth\s*=\s*["'][^"']*["']/gi, '')
      .replace(/\bheight\s*=\s*["'][^"']*["']/gi, '');
    const xmlnsAttr = /\bxmlns\s*=/i.test(stripped) ? '' : ' xmlns="http://www.w3.org/2000/svg"';
    return `<svg${stripped}${xmlnsAttr} width="${width}" height="${height}">`;
  });
}

function storeCachedLineArt(cacheKey: string, prepared: PreparedLineArt): void {
  resolvedCache.delete(cacheKey);
  resolvedCache.set(cacheKey, prepared);
  // Keep GPU canvas memory bounded on iPadOS/iOS Safari
  while (resolvedCache.size > MAX_CACHED_SHEETS) {
    const oldestKey = resolvedCache.keys().next().value;
    if (!oldestKey) break;
    const evicted = resolvedCache.get(oldestKey);
    resolvedCache.delete(oldestKey);
    preparedCache.delete(oldestKey);
    if (evicted) {
      evicted.lineOverlayCanvas.width = 0;
      evicted.lineOverlayCanvas.height = 0;
      evicted.traceGuideCanvas.width = 0;
      evicted.traceGuideCanvas.height = 0;
    }
  }
}

function parseSvgAspectRatio(svgMarkup: string): { w: number; h: number } {
  const vbMatch = svgMarkup.match(/viewBox\s*=\s*["']([^"']+)["']/i);
  if (vbMatch) {
    const parts = vbMatch[1]
      .trim()
      .split(/[\s,]+/)
      .map(Number);
    if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
      return { w: parts[2], h: parts[3] };
    }
  }
  const wMatch = svgMarkup.match(/\bwidth\s*=\s*["']([0-9.]+)/i);
  const hMatch = svgMarkup.match(/\bheight\s*=\s*["']([0-9.]+)/i);
  if (wMatch && hMatch) {
    const w = parseFloat(wMatch[1]);
    const h = parseFloat(hMatch[1]);
    if (w > 0 && h > 0) return { w, h };
  }
  return { w: 1, h: 1 };
}

async function loadImage(
  src: string,
  timeoutMs = IMAGE_LOAD_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<HTMLImageElement> {
  if (signal?.aborted) throw createImportAbortError();
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    let settled = false;
    const finish = (cb: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      el.onload = null;
      el.onerror = null;
      cb();
    };
    const onAbort = () => {
      finish(() => {
        el.src = '';
        reject(createImportAbortError());
      });
    };
    const timer = setTimeout(() => {
      finish(() => {
        el.src = '';
        reject(new Error('Timed out decoding coloring sheet image'));
      });
    }, timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });

    // Avoid setting crossOrigin on blob:/data: URLs, which can fail on some iOS Safari versions
    if (src.startsWith('http://') || src.startsWith('https://')) {
      el.crossOrigin = 'anonymous';
    }
    el.onload = () => finish(() => resolve(el));
    el.onerror = () => finish(() => reject(new Error('Failed to decode coloring sheet image')));
    el.src = src;
  });

  // Wait briefly for WebKit/Gecko's async SVG rasterizer before ctx.drawImage runs,
  // but cap decode() because mobile Firefox/WebKit can stall decode() on blob: SVGs.
  if (typeof img.decode === 'function') {
    let decodeTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        img.decode(),
        new Promise<void>((resolve) => {
          decodeTimer = setTimeout(resolve, IMAGE_DECODE_TIMEOUT_MS);
        }),
      ]);
    } catch {
      // Fallback: onload already fired
    } finally {
      if (decodeTimer !== undefined) {
        clearTimeout(decodeTimer);
      }
    }
  }
  return img;
}

/**
 * Hollows out thick solid-black fill regions (e.g. Pichu's black ear rims, neck ruff, and tail)
 * inside a rasterized line-art mask using a 2-pass Chamfer distance transform + hysteresis flood,
 * preserving thin outlines and small details (like pupils) while turning large black shapes into
 * crisp, tap-to-fill colorable regions.
 */
export function hollowThickDarkRegions(
  boundaryMask: Uint8Array,
  width: number,
  height: number,
): Uint8Array {
  const total = width * height;
  const maxDim = Math.max(width, height);
  const wallDist = Math.max(4, Math.round(maxDim * 0.005)) * 3;
  const coreDist = Math.max(11, Math.round(maxDim * 0.0125)) * 3;
  const INF = 0xffff;

  const dist = new Uint16Array(total);
  for (let p = 0; p < total; p++) {
    dist[p] = boundaryMask[p] ? INF : 0;
  }

  // Forward Chamfer pass (3-4 metric: cardinal = 3, diagonal = 4)
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const p = row + x;
      let d = dist[p];
      if (d === 0) continue;
      if (x > 0) {
        const c = dist[p - 1] + 3;
        if (c < d) d = c;
      }
      if (y > 0) {
        const up = p - width;
        const c = dist[up] + 3;
        if (c < d) d = c;
        if (x > 0) {
          const dl = dist[up - 1] + 4;
          if (dl < d) d = dl;
        }
        if (x + 1 < width) {
          const dr = dist[up + 1] + 4;
          if (dr < d) d = dr;
        }
      }
      dist[p] = d;
    }
  }

  // Backward Chamfer pass
  for (let y = height - 1; y >= 0; y--) {
    const row = y * width;
    for (let x = width - 1; x >= 0; x--) {
      const p = row + x;
      let d = dist[p];
      if (d === 0) continue;
      if (x + 1 < width) {
        const c = dist[p + 1] + 3;
        if (c < d) d = c;
      }
      if (y + 1 < height) {
        const dn = p + width;
        const c = dist[dn] + 3;
        if (c < d) d = c;
        if (x > 0) {
          const dl = dist[dn - 1] + 4;
          if (dl < d) d = dl;
        }
        if (x + 1 < width) {
          const dr = dist[dn + 1] + 4;
          if (dr < d) d = dr;
        }
      }
      dist[p] = d;
    }
  }

  // Hysteresis flood from thick cores (>= coreDist) out to wallDist from the region boundary
  const hollowed = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  for (let p = 0; p < total; p++) {
    if (dist[p] >= coreDist) {
      hollowed[p] = 1;
      queue[tail++] = p;
    }
  }

  if (tail === 0) return hollowed;

  while (head < tail) {
    const p = queue[head++];
    const x = p % width;
    const y = (p - x) / width;

    const tryPush = (nx: number, ny: number) => {
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) return;
      const np = ny * width + nx;
      if (!hollowed[np] && dist[np] > wallDist) {
        hollowed[np] = 1;
        queue[tail++] = np;
      }
    };

    tryPush(x - 1, y);
    tryPush(x + 1, y);
    tryPush(x, y - 1);
    tryPush(x, y + 1);
    tryPush(x - 1, y - 1);
    tryPush(x + 1, y - 1);
    tryPush(x - 1, y + 1);
    tryPush(x + 1, y + 1);
  }

  for (let p = 0; p < total; p++) {
    if (hollowed[p]) {
      boundaryMask[p] = 0;
    }
  }

  return hollowed;
}

function extractLineArtFromRaster(
  rasterCanvas: HTMLCanvasElement,
  width: number,
  height: number,
  options?: { hollowThickFills?: boolean },
): PreparedLineArt {
  const rCtx = rasterCanvas.getContext('2d', { willReadFrequently: true });
  if (!rCtx) throw new Error('2D canvas context unavailable');

  const srcData = rCtx.getImageData(0, 0, width, height).data;

  const lineOverlayCanvas = document.createElement('canvas');
  lineOverlayCanvas.width = width;
  lineOverlayCanvas.height = height;
  const lineCtx = lineOverlayCanvas.getContext('2d');
  if (!lineCtx) throw new Error('2D canvas context unavailable');

  const traceGuideCanvas = document.createElement('canvas');
  traceGuideCanvas.width = width;
  traceGuideCanvas.height = height;
  const guideCtx = traceGuideCanvas.getContext('2d');
  if (!guideCtx) throw new Error('2D canvas context unavailable');

  const overlayImage = lineCtx.createImageData(width, height);
  const dst = overlayImage.data;
  const guideImage = guideCtx.createImageData(width, height);
  const gDst = guideImage.data;
  const boundaryMask = new Uint8Array(width * height);

  for (let i = 0, p = 0; i < srcData.length; i += 4, p++) {
    const r = srcData[i];
    const g = srcData[i + 1];
    const b = srcData[i + 2];
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;

    // Ink opacity: crisp dark charcoal on white, completely transparent on paper background
    if (lum < 238) {
      const inkStrength = Math.min(255, Math.round((245 - lum) * 1.45));
      dst[i] = 24;
      dst[i + 1] = 24;
      dst[i + 2] = 27;
      dst[i + 3] = inkStrength;

      // Non-photo animator blue (#2563EB) so traced ink lines stand out immediately against the guide
      gDst[i] = 37;
      gDst[i + 1] = 99;
      gDst[i + 2] = 235;
      gDst[i + 3] = inkStrength;
    }

    // Solid flood-fill boundary threshold (captures both core ink and crisp anti-aliased edge)
    if (lum < 175) {
      boundaryMask[p] = 1;
    }
  }

  if (options?.hollowThickFills) {
    const hollowed = hollowThickDarkRegions(boundaryMask, width, height);
    for (let p = 0; p < hollowed.length; p++) {
      if (hollowed[p]) {
        const i = p * 4;
        dst[i + 3] = 0;
        gDst[i + 3] = 0;
      }
    }
    // Gentle 1px anti-alias along newly hollowed inner edges
    for (let y = 1; y < height - 1; y++) {
      const row = y * width;
      for (let x = 1; x < width - 1; x++) {
        const p = row + x;
        if (!boundaryMask[p]) continue;
        const adj =
          hollowed[p - 1] + hollowed[p + 1] + hollowed[p - width] + hollowed[p + width];
        if (adj >= 2) {
          const i = p * 4;
          dst[i + 3] = Math.min(dst[i + 3], 185);
          gDst[i + 3] = Math.min(gDst[i + 3], 185);
        }
      }
    }
  }

  lineCtx.putImageData(overlayImage, 0, 0);
  guideCtx.putImageData(guideImage, 0, 0);

  return {
    width,
    height,
    lineOverlayCanvas,
    traceGuideCanvas,
    boundaryMask,
  };
}

/**
 * Creates a clean blank canvas line-art surface (zero outlines, open boundary mask)
 * for free-draw blank pages without requiring a network fetch.
 */
export function createBlankLineArt(
  width = CANONICAL_MAX_DIM,
  height = CANONICAL_MAX_DIM,
): PreparedLineArt {
  const lineOverlayCanvas = document.createElement('canvas');
  lineOverlayCanvas.width = width;
  lineOverlayCanvas.height = height;

  const traceGuideCanvas = document.createElement('canvas');
  traceGuideCanvas.width = width;
  traceGuideCanvas.height = height;

  return {
    width,
    height,
    lineOverlayCanvas,
    traceGuideCanvas,
    boundaryMask: new Uint8Array(width * height),
  };
}

/**
 * Loads and rasterizes an SVG coloring sheet (either from a URL or inline SVG markup)
 * at deterministic canonical dimensions, or creates an instant blank page surface.
 */
export async function prepareLineArt(
  cacheKey: string,
  source: { svgUrl?: string; inlineSvg?: string; blank?: boolean; cropPreset?: CardCropPreset },
): Promise<PreparedLineArt> {
  const existing = preparedCache.get(cacheKey);
  if (existing) return existing;

  if (source.blank) {
    const prepared = createBlankLineArt();
    storeCachedLineArt(cacheKey, prepared);
    const resolved = Promise.resolve(prepared);
    preparedCache.set(cacheKey, resolved);
    return resolved;
  }

  const promise = (async () => {
    let svgText = source.inlineSvg;
    if (!svgText && source.svgUrl) {
      svgText = await resolveSheetSvgText(source.svgUrl, source.cropPreset);
    }
    if (!svgText) throw new Error('This coloring page is no longer available.');

    const { w: rawW, h: rawH } = parseSvgAspectRatio(svgText);
    const ratio = rawW / rawH;

    let width: number;
    let height: number;
    if (ratio >= 1) {
      width = CANONICAL_MAX_DIM;
      height = Math.round(CANONICAL_MAX_DIM / ratio);
    } else {
      height = CANONICAL_MAX_DIM;
      width = Math.round(CANONICAL_MAX_DIM * ratio);
    }

    // Ensure explicit pixel width/height and xmlns on root <svg> so all browsers rasterize crisply
    const sizedSvg = prepareSvgForImageLoad(svgText, width, height);

    let objectUrl: string | null = null;
    try {
      let img: HTMLImageElement;
      try {
        const blob = new Blob([sizedSvg], { type: 'image/svg+xml;charset=utf-8' });
        objectUrl = URL.createObjectURL(blob);
        img = await loadImage(objectUrl);
        if (img.naturalWidth === 0 || img.naturalHeight === 0) {
          throw new Error('SVG decoded with zero dimensions');
        }
      } catch {
        // Fallback for mobile Firefox / WebKit sessions where blob: SVG decoding fails or stalls
        const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(sizedSvg)}`;
        img = await loadImage(dataUrl);
      }
      const rasterCanvas = document.createElement('canvas');
      rasterCanvas.width = width;
      rasterCanvas.height = height;
      const ctx = rasterCanvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('2D canvas context unavailable');

      // Pure white paper base so transparent SVGs and white-masked Pastelki SVGs rasterize cleanly
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, width, height);

      // Gentle margin padding so drawings never touch the paper edge
      const pad = Math.round(Math.min(width, height) * 0.03);
      ctx.drawImage(img, pad, pad, width - pad * 2, height - pad * 2);

      const hollowThickFills = /data-cm-hollow-thick=["']1["']/i.test(svgText);
      const prepared = extractLineArtFromRaster(rasterCanvas, width, height, { hollowThickFills });
      prepared.sourceSvg = svgText;
      storeCachedLineArt(cacheKey, prepared);
      return prepared;
    } finally {
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    }
  })();

  preparedCache.set(cacheKey, promise);
  promise.catch(() => preparedCache.delete(cacheKey));
  return promise;
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return (
    '#' +
    [clamp(r), clamp(g), clamp(b)]
      .map((n) => n.toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  );
}

function parseColorStringToRgb(raw: string): [number, number, number] | null {
  const val = raw.trim().toLowerCase();
  if (!val || val === 'none' || val === 'transparent' || val === 'currentcolor') return null;
  if (val === 'white') return [255, 255, 255];
  if (val === 'black') return [0, 0, 0];

  const hexMatch = val.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hexMatch) {
    const h = hexMatch[1];
    if (h.length === 3) {
      return [
        parseInt(h[0] + h[0], 16),
        parseInt(h[1] + h[1], 16),
        parseInt(h[2] + h[2], 16),
      ];
    }
    return [
      parseInt(h.slice(0, 2), 16),
      parseInt(h.slice(2, 4), 16),
      parseInt(h.slice(4, 6), 16),
    ];
  }

  const rgbMatch = val.match(/^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)/i);
  if (rgbMatch) {
    return [Number(rgbMatch[1]), Number(rgbMatch[2]), Number(rgbMatch[3])];
  }

  return null;
}

function rgbLuminance(r: number, g: number, b: number): number {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

function rgbSaturation(r: number, g: number, b: number): number {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max === 0) return 0;
  return (max - min) / max;
}

function rgbChroma(r: number, g: number, b: number): number {
  return Math.max(r, g, b) - Math.min(r, g, b);
}

/**
 * Identifies true dark ink (black / charcoal / deep navy-black like #0d131a)
 * without misclassifying saturated dark color fills (like #542400 brown shadow or #b50005 dark red).
 */
function isDarkInkRgb(r: number, g: number, b: number): boolean {
  const lum = rgbLuminance(r, g, b);
  const chroma = rgbChroma(r, g, b);
  return lum <= 45 && chroma <= 24;
}

function colorDistance(a: [number, number, number], b: [number, number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function pickDistinctPalette(
  entries: { rgb: [number, number, number]; weight: number }[],
  maxColors = 6,
): string[] {
  const sorted = [...entries].sort((a, b) => b.weight - a.weight);
  const picked: [number, number, number][] = [];
  for (const item of sorted) {
    if (picked.length >= maxColors) break;
    if (picked.some((p) => colorDistance(p, item.rgb) < 48)) continue;
    picked.push(item.rgb);
  }
  return picked.map(([r, g, b]) => rgbToHex(r, g, b));
}

/**
 * Extracts a vivid suggested coloring palette from an SVG's fill colors.
 */
export function extractPaletteFromSvg(svgText: string, maxColors = 6): string[] {
  const counts = new Map<string, { rgb: [number, number, number]; weight: number }>();
  const colorRegex = /(?:fill\s*=\s*["']([^"']+)["']|fill\s*:\s*([^;"'\s}]+))/gi;
  let match: RegExpExecArray | null;
  while ((match = colorRegex.exec(svgText)) !== null) {
    const raw = match[1] || match[2];
    const rgb = parseColorStringToRgb(raw);
    if (!rgb) continue;
    const lum = rgbLuminance(rgb[0], rgb[1], rgb[2]);
    const sat = rgbSaturation(rgb[0], rgb[1], rgb[2]);
    // Skip near-white paper and dark ink outlines
    if (lum > 240 || lum < 36) continue;
    if (sat < 0.14 && lum < 75) continue;
    const key = rgbToHex(rgb[0], rgb[1], rgb[2]);
    const prev = counts.get(key);
    const boost = 1 + sat * 2;
    counts.set(key, { rgb, weight: (prev?.weight ?? 0) + boost });
  }
  return pickDistinctPalette(Array.from(counts.values()), maxColors);
}

function rgbHueDegrees(r: number, g: number, b: number): number {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  if (d === 0) return 0;
  let h = 0;
  if (max === rn) h = (((gn - bn) / d) % 6) * 60;
  else if (max === gn) h = ((bn - rn) / d + 2) * 60;
  else h = ((rn - gn) / d + 4) * 60;
  return h < 0 ? h + 360 : h;
}

function hueDistanceDegrees(h1: number, h2: number): number {
  const d = Math.abs(h1 - h2);
  return Math.min(d, 360 - d);
}

function estimateSvgShapeArea(tag: string, attrs: string): number {
  const t = tag.toLowerCase();
  if (t === 'circle') {
    const r = parseFloat(attrs.match(/\br\s*=\s*["']([0-9.]+)["']/i)?.[1] || '0');
    return Number.isFinite(r) ? Math.PI * r * r : 0;
  }
  if (t === 'ellipse') {
    const rx = parseFloat(attrs.match(/\brx\s*=\s*["']([0-9.]+)["']/i)?.[1] || '0');
    const ry = parseFloat(attrs.match(/\bry\s*=\s*["']([0-9.]+)["']/i)?.[1] || '0');
    return Number.isFinite(rx) && Number.isFinite(ry) ? Math.PI * rx * ry : 0;
  }
  if (t === 'rect') {
    const w = parseFloat(attrs.match(/\bwidth\s*=\s*["']([0-9.]+)["']/i)?.[1] || '0');
    const h = parseFloat(attrs.match(/\bheight\s*=\s*["']([0-9.]+)["']/i)?.[1] || '0');
    return Number.isFinite(w) && Number.isFinite(h) ? w * h : 0;
  }
  const d = attrs.match(/\b(?:d|points)\s*=\s*["']([^"']+)["']/i)?.[1];
  if (!d) return 100;

  // Handle simple relative h/v/l commands as well as absolute M/L/Q/C coordinates
  const tokens = d.match(/[a-zA-Z]|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/g);
  if (!tokens || tokens.length < 3) return 100;
  let cmd = '';
  let cx = 0;
  let cy = 0;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  const record = (x: number, y: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };
  let i = 0;
  while (i < tokens.length) {
    if (/^[a-zA-Z]$/.test(tokens[i])) {
      cmd = tokens[i++];
      continue;
    }
    const n1 = parseFloat(tokens[i]);
    if (cmd === 'h') {
      cx += n1;
      record(cx, cy);
      i += 1;
    } else if (cmd === 'H') {
      cx = n1;
      record(cx, cy);
      i += 1;
    } else if (cmd === 'v') {
      cy += n1;
      record(cx, cy);
      i += 1;
    } else if (cmd === 'V') {
      cy = n1;
      record(cx, cy);
      i += 1;
    } else if (i + 1 < tokens.length && !/^[a-zA-Z]$/.test(tokens[i + 1])) {
      const n2 = parseFloat(tokens[i + 1]);
      if (cmd >= 'a' && cmd <= 'z') {
        cx += n1;
        cy += n2;
      } else {
        cx = n1;
        cy = n2;
      }
      record(cx, cy);
      i += 2;
    } else {
      i += 1;
    }
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return 100;
  return Math.max(1, (maxX - minX) * (maxY - minY));
}

const PASTELKI_INK_HEX = new Set([
  '#4b4453',
  '#3b3542',
  '#2d2a32',
  '#2b2730',
  '#222222',
  '#111111',
  '#000000',
  '#333333',
  '#3e3846',
  '#4a4453',
  '#524859',
]);

function isPastelkiColoredSvg(svgText: string): boolean {
  if (!/viewBox\s*=\s*["']0\s+0\s+100\s+100["']/i.test(svgText)) return false;
  return /#4b4453|#3b3542|id\s*=\s*["']pk-/i.test(svgText);
}

/**
 * Dedicated converter for Pastelki colored SVGs (tobob/pastelki-assets) loaded at runtime.
 * Preserves #4B4453 ink eyes/nostrils/noses, turns colored structural strokes crisp #18181B,
 * keeps double-stroke hollow tubes and rainbow arcs hollow, and outlines unstroked accent patches
 * (such as cow spots, puppy muzzles, panda eye patches, and inner ears).
 */
function convertPastelkiSvgToLineArt(svg: string): string {
  const STROKE_SCALE = 0.42;
  const getAttr = (attrs: string, name: string): string | null => {
    const m = attrs.match(new RegExp(`\\b${name}="([^"]*)"`, 'i'));
    return m ? m[1] : null;
  };
  const setAttr = (attrs: string, name: string, value: string): string => {
    const re = new RegExp(`\\b${name}="[^"]*"`, 'i');
    return re.test(attrs) ? attrs.replace(re, `${name}="${value}"`) : `${attrs} ${name}="${value}"`;
  };
  const normHex = (raw: string | null): string | null => {
    if (!raw) return null;
    const low = raw.trim().toLowerCase();
    if (low === 'white') return '#ffffff';
    if (low === 'black') return '#000000';
    if (/^#[0-9a-f]{3}$/.test(low)) {
      return `#${low[1]}${low[1]}${low[2]}${low[2]}${low[3]}${low[3]}`;
    }
    return /^#[0-9a-f]{6}$/.test(low) ? low : null;
  };
  const hexLum = (hex: string): number => {
    const rgb = parseColorStringToRgb(hex);
    return rgb ? rgbLuminance(rgb[0], rgb[1], rgb[2]) : 255;
  };
  const fmtNum = (n: number): string => {
    const r = Math.round(n * 100) / 100;
    return Number.isInteger(r) ? String(r) : String(r);
  };
  const geomSig = (tag: string, attrs: string): string | null => {
    if (tag === 'path') {
      const d = getAttr(attrs, 'd');
      return d ? `path:${d.replace(/\s+/g, ' ').trim()}` : null;
    }
    if (tag === 'line') {
      const x1 = getAttr(attrs, 'x1');
      const y1 = getAttr(attrs, 'y1');
      const x2 = getAttr(attrs, 'x2');
      const y2 = getAttr(attrs, 'y2');
      return x1 != null && y1 != null && x2 != null && y2 != null
        ? `line:${x1},${y1},${x2},${y2}`
        : null;
    }
    if (tag === 'ellipse') {
      const cx = getAttr(attrs, 'cx');
      const cy = getAttr(attrs, 'cy');
      const rx = getAttr(attrs, 'rx');
      const ry = getAttr(attrs, 'ry');
      return cx != null && cy != null && rx != null && ry != null
        ? `ellipse:${cx},${cy},${rx},${ry}`
        : null;
    }
    if (tag === 'circle') {
      const cx = getAttr(attrs, 'cx');
      const cy = getAttr(attrs, 'cy');
      const r = getAttr(attrs, 'r');
      return cx != null && cy != null && r != null ? `circle:${cx},${cy},${r}` : null;
    }
    if (tag === 'polyline') {
      const pts = getAttr(attrs, 'points');
      return pts ? `polyline:${pts.replace(/\s+/g, ' ').trim()}` : null;
    }
    return null;
  };
  const isTinyDot = (tag: string, attrs: string): boolean => {
    if (tag === 'circle') return parseFloat(getAttr(attrs, 'r') || '99') <= 4.2;
    if (tag === 'ellipse') {
      return (
        parseFloat(getAttr(attrs, 'rx') || '99') <= 4.2 &&
        parseFloat(getAttr(attrs, 'ry') || '99') <= 4.2
      );
    }
    return false;
  };
  const isBlushCheek = (tag: string, attrs: string): boolean => {
    const id = (getAttr(attrs, 'id') || '').toLowerCase();
    if (id.startsWith('pk-shade') || id.startsWith('pk-shine')) return true;
    const fill = normHex(getAttr(attrs, 'fill'));
    const opacity = getAttr(attrs, 'opacity');
    if (fill === '#f4a3b4' && (tag === 'ellipse' || tag === 'circle' || tag === 'g')) {
      if (opacity && parseFloat(opacity) < 0.95) return true;
      if (tag === 'ellipse' && !getAttr(attrs, 'stroke')) {
        return (
          parseFloat(getAttr(attrs, 'rx') || '99') <= 4.5 &&
          parseFloat(getAttr(attrs, 'ry') || '99') <= 3.5
        );
      }
    }
    return false;
  };

  let out = svg;
  out = out.replace(/viewBox="0 0 100 100"/, 'width="120" height="120" viewBox="-10 -10 120 120"');
  out = out.replace(/<g[^>]*id="pk-(?:shine|shade)[^"]*"[^>]*>[\s\S]*?<\/g>/gi, '');
  out = out.replace(/<(path|ellipse|circle|rect|line)[^>]*id="pk-(?:shine|shade)[^"]*"[^>]*\/>/gi, '');
  out = out.replace(/<g[^>]*fill="#F4A3B4"[^>]*>[\s\S]*?<\/g>/gi, '');

  type SvgToken =
    | { type: 'text'; raw: string }
    | { type: 'close'; tag: string; raw: string }
    | { type: 'open' | 'self'; tag: string; attrs: string; raw: string };

  const tokens: SvgToken[] = [];
  const tagRe = /<\/?[a-zA-Z][a-zA-Z0-9:-]*(?:\s+[^<>]*)?\/?>/g;
  let lastIdx = 0;
  let tm: RegExpExecArray | null;
  while ((tm = tagRe.exec(out)) !== null) {
    if (tm.index > lastIdx) tokens.push({ type: 'text', raw: out.slice(lastIdx, tm.index) });
    const raw = tm[0];
    if (raw.startsWith('</')) {
      tokens.push({ type: 'close', tag: raw.slice(2, -1).trim().toLowerCase(), raw });
    } else {
      const selfClose = raw.endsWith('/>');
      const inner = raw.slice(1, selfClose ? -2 : -1);
      const spaceIdx = inner.search(/\s/);
      const tag = (spaceIdx === -1 ? inner : inner.slice(0, spaceIdx)).toLowerCase();
      const attrs = spaceIdx === -1 ? '' : inner.slice(spaceIdx);
      tokens.push({ type: selfClose ? 'self' : 'open', tag, attrs, raw });
    }
    lastIdx = tm.index + raw.length;
  }
  if (lastIdx < out.length) tokens.push({ type: 'text', raw: out.slice(lastIdx) });

  const stack: Array<{
    stroke: string | null;
    strokeWidth: string | null;
    fill: string | null;
    inDefs: boolean;
    inEyeGroup: boolean;
  }> = [{ stroke: null, strokeWidth: null, fill: null, inDefs: false, inEyeGroup: false }];

  const parsed = tokens.map((tok, index) => {
    const parent = stack[stack.length - 1];
    const info = {
      index,
      tok,
      parentStroke: parent.stroke,
      parentStrokeWidth: parent.strokeWidth,
      parentFill: parent.fill,
      inDefs: parent.inDefs,
      inEyeGroup: parent.inEyeGroup,
    };
    if (tok.type === 'open') {
      const ownStroke = getAttr(tok.attrs, 'stroke');
      const ownSw = getAttr(tok.attrs, 'stroke-width');
      const ownFill = getAttr(tok.attrs, 'fill');
      const ownId = (getAttr(tok.attrs, 'id') || '').toLowerCase();
      stack.push({
        stroke: ownStroke !== null ? ownStroke : parent.stroke,
        strokeWidth: ownSw !== null ? ownSw : parent.strokeWidth,
        fill: ownFill !== null ? ownFill : parent.fill,
        inDefs: parent.inDefs || tok.tag === 'defs' || tok.tag === 'clippath' || tok.tag === 'mask',
        inEyeGroup: parent.inEyeGroup || ownId.startsWith('pk-eye'),
      });
    } else if (tok.type === 'close' && stack.length > 1) {
      stack.pop();
    }
    return info;
  });

  const lastOuterByGeom = new Map<string, { index: number; sw: number }>();
  const tubeOuterMap = new Map<number, string>();
  const tubeInnerSw = new Map<number, string>();
  const strokedBodyFills = new Set<string>();
  let hasDarkFilledShape = false;
  let rainbowBackdropIdx = -1;

  for (const item of parsed) {
    const { tok, inDefs } = item;
    if (inDefs || tok.type === 'text' || tok.type === 'close') continue;

    const effStroke = getAttr(tok.attrs, 'stroke') ?? item.parentStroke;
    const effSw = parseFloat(getAttr(tok.attrs, 'stroke-width') ?? item.parentStrokeWidth ?? '0');
    const effFill = getAttr(tok.attrs, 'fill') ?? item.parentFill;
    const fillHex = normHex(effFill);
    const strokeHex = normHex(effStroke);

    if (fillHex && PASTELKI_INK_HEX.has(fillHex) && (tok.tag === 'rect' || tok.tag === 'path')) {
      hasDarkFilledShape = true;
    }
    if (
      fillHex &&
      fillHex !== '#ffffff' &&
      !PASTELKI_INK_HEX.has(fillHex) &&
      effStroke &&
      effStroke !== 'none'
    ) {
      strokedBodyFills.add(fillHex);
    }
    if (
      tok.tag === 'path' &&
      strokeHex &&
      (PASTELKI_INK_HEX.has(strokeHex) || hexLum(strokeHex) < 95) &&
      effSw >= 25 &&
      (getAttr(tok.attrs, 'd') || '').includes('A')
    ) {
      rainbowBackdropIdx = item.index;
    }

    const sig = geomSig(tok.tag, tok.attrs);
    if (sig && effSw > 0 && effStroke && effStroke !== 'none' && (!effFill || effFill === 'none')) {
      const isDarkStroke = strokeHex && (PASTELKI_INK_HEX.has(strokeHex) || hexLum(strokeHex) < 95);
      const prevOuter = lastOuterByGeom.get(sig);
      if (isDarkStroke && effSw >= 6) {
        lastOuterByGeom.set(sig, { index: item.index, sw: effSw });
      } else if (prevOuter && !isDarkStroke && prevOuter.sw > effSw) {
        const mid = (prevOuter.sw + effSw) * 0.5;
        const wall = 1.55;
        tubeOuterMap.set(prevOuter.index, fmtNum(mid + wall));
        tubeInnerSw.set(item.index, fmtNum(Math.max(1.2, mid - wall)));
        lastOuterByGeom.delete(sig);
      }
    }
  }

  const outParts: string[] = [];
  for (const item of parsed) {
    const { tok, inDefs } = item;
    if (tok.type === 'text' || tok.type === 'close' || inDefs || tok.tag === 'svg') {
      outParts.push(tok.raw);
      continue;
    }
    if (tok.type === 'self' && isBlushCheek(tok.tag, tok.attrs)) continue;

    let attrs = tok.attrs;
    const ownStroke = getAttr(attrs, 'stroke');
    const ownSwStr = getAttr(attrs, 'stroke-width');
    const ownFill = getAttr(attrs, 'fill');
    const effStroke = ownStroke !== null ? ownStroke : item.parentStroke;
    const effFill = ownFill !== null ? ownFill : item.parentFill;
    const strokeHex = normHex(ownStroke);
    const fillHex = normHex(ownFill);
    const effSw = parseFloat(ownSwStr ?? item.parentStrokeWidth ?? '0');

    if (rainbowBackdropIdx !== -1 && tok.tag === 'path') {
      if (item.index === rainbowBackdropIdx) {
        attrs = setAttr(attrs, 'stroke', '#18181B');
        outParts.push(`<${tok.tag}${attrs}${tok.type === 'self' ? '/>' : '>'}`);
        continue;
      }
      const d = getAttr(attrs, 'd') || '';
      if (item.index > rainbowBackdropIdx && d.includes('A') && effFill === 'none' && effSw >= 5) {
        const newSw = fmtNum(Math.max(3.6, effSw >= 9 ? effSw - 0.8 : effSw - 1.6));
        attrs = setAttr(attrs, 'stroke', '#FFFFFF');
        attrs = setAttr(attrs, 'stroke-width', newSw);
        outParts.push(`<${tok.tag}${attrs}${tok.type === 'self' ? '/>' : '>'}`);
        continue;
      }
      if (item.index > rainbowBackdropIdx && d.includes('A') && d.includes('Z') && !ownStroke && fillHex) {
        continue;
      }
    }

    if (tubeOuterMap.has(item.index)) {
      if (ownStroke !== null) attrs = setAttr(attrs, 'stroke', '#18181B');
      attrs = setAttr(attrs, 'stroke-width', tubeOuterMap.get(item.index)!);
      outParts.push(`<${tok.tag}${attrs}${tok.type === 'self' ? '/>' : '>'}`);
      continue;
    }
    if (tubeInnerSw.has(item.index)) {
      attrs = setAttr(attrs, 'stroke', '#FFFFFF');
      attrs = setAttr(attrs, 'stroke-width', tubeInnerSw.get(item.index)!);
      outParts.push(`<${tok.tag}${attrs}${tok.type === 'self' ? '/>' : '>'}`);
      continue;
    }

    if (
      tok.type === 'self' &&
      strokeHex === '#ffffff' &&
      (!effFill || effFill === 'none') &&
      !hasDarkFilledShape
    ) {
      continue;
    }

    if (ownStroke !== null && ownStroke !== 'none') {
      attrs = setAttr(
        attrs,
        'stroke',
        strokeHex === '#ffffff' && hasDarkFilledShape ? '#FFFFFF' : '#18181B',
      );
    }

    if (ownSwStr !== null) {
      const sw = parseFloat(ownSwStr);
      if (!Number.isNaN(sw) && sw > 0) {
        attrs = setAttr(attrs, 'stroke-width', fmtNum(Math.max(1.0, Math.min(2.4, sw * STROKE_SCALE))));
      }
    }

    if (ownFill !== null && ownFill !== 'none') {
      if (fillHex === '#ffffff') {
        attrs = setAttr(attrs, 'fill', '#FFFFFF');
      } else if (fillHex && PASTELKI_INK_HEX.has(fillHex)) {
        attrs = setAttr(attrs, 'fill', '#18181B');
      } else if (
        fillHex &&
        hexLum(fillHex) < 75 &&
        tok.type === 'self' &&
        isTinyDot(tok.tag, attrs) &&
        (!effStroke || effStroke === 'none')
      ) {
        attrs = setAttr(attrs, 'fill', '#18181B');
      } else {
        attrs = setAttr(attrs, 'fill', '#FFFFFF');
        const isUnstroked = !effStroke || effStroke === 'none';
        const isShape = ['g', 'path', 'circle', 'ellipse', 'rect', 'polygon'].includes(tok.tag);
        const isLargeEyePatch =
          item.inEyeGroup &&
          tok.tag === 'ellipse' &&
          parseFloat(getAttr(attrs, 'rx') || '0') >= 6 &&
          parseFloat(getAttr(attrs, 'ry') || '0') >= 6;
        if (
          isUnstroked &&
          isShape &&
          fillHex &&
          fillHex !== '#ffffff' &&
          ((!item.inEyeGroup && !strokedBodyFills.has(fillHex)) || isLargeEyePatch)
        ) {
          const op = getAttr(attrs, 'opacity');
          if (!op || parseFloat(op) >= 0.9) {
            attrs = setAttr(attrs, 'stroke', '#18181B');
            attrs = setAttr(attrs, 'stroke-width', '1.26');
            attrs = setAttr(attrs, 'stroke-linecap', 'round');
            attrs = setAttr(attrs, 'stroke-linejoin', 'round');
          }
        }
      }
    }

    if (tok.type === 'self' && getAttr(attrs, 'fill') === '#FFFFFF' && getAttr(attrs, 'opacity')) {
      const op = parseFloat(getAttr(attrs, 'opacity')!);
      if (op < 0.9 && (!effStroke || effStroke === 'none')) continue;
    }

    outParts.push(`<${tok.tag}${attrs}${tok.type === 'self' ? '/>' : '>'}`);
  }

  return outParts.join('');
}

/**
 * Detects colored vector illustrations (such as PokéAPI Dream World or Pastelki SVGs)
 * and converts them into crisp black-and-white coloring sheets while preserving linework
 * and extracting a suggested color palette from the original fills.
 */
export function convertColoredSvgToLineArt(svgText: string): {
  svg: string;
  suggestedColors: string[];
  converted: boolean;
} {
  const suggestedColors = extractPaletteFromSvg(svgText, 6);

  if (isPastelkiColoredSvg(svgText)) {
    return {
      svg: convertPastelkiSvgToLineArt(svgText),
      suggestedColors,
      converted: true,
    };
  }

  // Inspect whether this SVG contains non-trivial colored fills or gradients
  let chromaticFillCount = 0;
  let darkInkCount = 0;
  const fillScan = /(?:fill\s*=\s*["']([^"']+)["']|fill\s*:\s*([^;"'\s}]+))/gi;
  let m: RegExpExecArray | null;
  while ((m = fillScan.exec(svgText)) !== null) {
    const raw = (m[1] || m[2] || '').trim().toLowerCase();
    if (raw.startsWith('url(')) {
      chromaticFillCount++;
      continue;
    }
    const rgb = parseColorStringToRgb(raw);
    if (!rgb) continue;
    const lum = rgbLuminance(rgb[0], rgb[1], rgb[2]);
    const sat = rgbSaturation(rgb[0], rgb[1], rgb[2]);
    if (isDarkInkRgb(rgb[0], rgb[1], rgb[2])) {
      darkInkCount++;
    } else if (lum < 238 && (sat >= 0.12 || lum < 215)) {
      chromaticFillCount++;
    }
  }

  let out = svgText;

  // Ensure root <svg> has explicit width/height and viewBox for crisp cross-browser rasterization
  const { w: rawW, h: rawH } = parseSvgAspectRatio(out);
  if (!/viewBox\s*=/i.test(out)) {
    out = out.replace(/<svg\b/i, `<svg viewBox="0 0 ${rawW} ${rawH}"`);
  }
  out = out.replace(/<svg\b([^>]*)>/i, (_full, attrs: string) => {
    if (/\bwidth\s*=/i.test(attrs) && /\bheight\s*=/i.test(attrs)) {
      return `<svg${attrs}>`;
    }
    const cleaned = attrs
      .replace(/\s*\bwidth\s*=\s*["'][^"']*["']/gi, '')
      .replace(/\s*\bheight\s*=\s*["'][^"']*["']/gi, '');
    return `<svg${cleaned} width="${Math.max(1, Math.round(rawW))}" height="${Math.max(1, Math.round(rawH))}">`;
  });

  // Already a black-and-white line-art sheet: leave geometry and styling intact
  if (chromaticFillCount === 0) {
    return { svg: out, suggestedColors: [], converted: false };
  }

  // Strip decorative color-only layers (e.g. reference strokes, highlights) and drop-shadow filters
  out = out
    .replace(/<g\b[^>]*\bdata-cm-color-only=["']1["'][^>]*>[\s\S]*?<\/g>/gi, '')
    .replace(/<[a-z0-9_-]+\b[^>]*\bdata-cm-color-only=["']1["'][^>]*\/>/gi, '')
    .replace(/\s*\bfilter\s*=\s*["']url\([^)]+\)["']/gi, '');

  let darkStrokeCount = 0;
  const strokeScan = /(?:stroke\s*=\s*["']([^"']+)["']|stroke\s*:\s*([^;"'\s}]+))/gi;
  while ((m = strokeScan.exec(out)) !== null) {
    const rgb = parseColorStringToRgb(m[1] || m[2] || '');
    if (!rgb) continue;
    if (rgbLuminance(rgb[0], rgb[1], rgb[2]) < 105) {
      darkStrokeCount++;
    }
  }

  // Parse CSS class fill rules from any <style> blocks (e.g. Adobe Illustrator exports)
  const cssClassFill = new Map<string, string>();
  const styleBlockScan = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
  let sm: RegExpExecArray | null;
  while ((sm = styleBlockScan.exec(out)) !== null) {
    const css = sm[1];
    const ruleScan = /([^{}]+)\{([^{}]+)\}/g;
    let rm: RegExpExecArray | null;
    while ((rm = ruleScan.exec(css)) !== null) {
      const selectors = rm[1];
      const body = rm[2];
      const fillMatch = body.match(/(?:^|;)\s*fill\s*:\s*([^;!\s]+)/i);
      if (!fillMatch) continue;
      const fillVal = fillMatch[1].trim();
      const clsScan = /\.([a-zA-Z0-9_-]+)/g;
      let cm: RegExpExecArray | null;
      while ((cm = clsScan.exec(selectors)) !== null) {
        cssClassFill.set(cm[1], fillVal);
      }
    }
  }

  // Distinguish full filled-ink outline illustrations (e.g. Dream World Pokémon, hand-inked doodles)
  // from flat-color illustrations that merely contain small black eyes/pupils (e.g. Noto Emoji)
  let darkInkArea = 0;
  let chromaticArea = 0;
  if (darkInkCount > 0 && darkStrokeCount === 0) {
    const areaShapeScan = /<(path|ellipse|circle|rect|polygon|polyline)\b([^>]*?)>/gi;
    while ((m = areaShapeScan.exec(out)) !== null) {
      const tag = m[1];
      const attrs = m[2];
      let fillVal =
        attrs.match(/\bfill\s*=\s*["']([^"']+)["']/i)?.[1] ||
        attrs.match(/\bfill\s*:\s*([^;"'\s}]+)/i)?.[1];
      if (!fillVal && cssClassFill.size > 0) {
        const clsAttr = attrs.match(/\bclass\s*=\s*["']([^"']+)["']/i)?.[1];
        if (clsAttr) {
          for (const cls of clsAttr.trim().split(/\s+/)) {
            const mapped = cssClassFill.get(cls);
            if (mapped) {
              fillVal = mapped;
              break;
            }
          }
        }
      }
      if (!fillVal) continue;
      const low = fillVal.trim().toLowerCase();
      if (low === 'none' || low === 'transparent') continue;
      const area = estimateSvgShapeArea(tag, attrs);
      if (low.startsWith('url(')) {
        chromaticArea += area;
        continue;
      }
      const rgb = parseColorStringToRgb(low);
      if (!rgb) continue;
      const lum = rgbLuminance(rgb[0], rgb[1], rgb[2]);
      const sat = rgbSaturation(rgb[0], rgb[1], rgb[2]);
      if (isDarkInkRgb(rgb[0], rgb[1], rgb[2])) {
        darkInkArea += area;
      } else if (lum < 238 && (sat >= 0.12 || lum < 215)) {
        chromaticArea += area;
      }
    }
  }

  const maxDim = Math.max(1, Math.max(rawW, rawH));
  const hasStructuralInkOutlines =
    darkInkCount > 0 &&
    (darkStrokeCount > 0 || chromaticArea === 0 || darkInkArea >= chromaticArea * 0.12);
  const hasExistingOutlines = hasStructuralInkOutlines || darkStrokeCount > 0;
  const isFilledInkIllustration = hasStructuralInkOutlines && darkStrokeCount === 0;
  const fallbackStrokeWidth = Math.max(0.8, maxDim / 155).toFixed(2);
  const accentStrokeWidth = Math.max(0.75, maxDim / 180).toFixed(2);
  const canUseSameColorMasks = isFilledInkIllustration && !/<g\b[^>]*\btransform\s*=/i.test(out);

  const vbMatch = out.match(/viewBox\s*=\s*["']([^"']+)["']/i);
  const vbParts = vbMatch ? vbMatch[1].trim().split(/[\s,]+/).map(Number) : [];
  const vbX = vbParts.length === 4 && Number.isFinite(vbParts[0]) ? vbParts[0] : 0;
  const vbY = vbParts.length === 4 && Number.isFinite(vbParts[1]) ? vbParts[1] : 0;
  const vbW = vbParts.length === 4 && Number.isFinite(vbParts[2]) && vbParts[2] > 0 ? vbParts[2] : rawW;
  const vbH = vbParts.length === 4 && Number.isFinite(vbParts[3]) && vbParts[3] > 0 ? vbParts[3] : rawH;
  const maskX = vbX - maxDim;
  const maskY = vbY - maxDim;
  const maskW = vbW + maxDim * 2;
  const maskH = vbH + maxDim * 2;

  // For filled-ink cel-shaded illustrations (like PokéAPI Dream World SVGs), unstroked color
  // regions (e.g. Pikachu's red cheeks, Rattata's purple snout over cream cheeks, white eye
  // glints, Eevee's cream tail tip) meet without dark ink outlines, while cel-shading shadow
  // tones sometimes sit directly over a solid black silhouette (e.g. Fearow's neck/tail).
  // Map each cel-shadow tone to its parent base color so shadows still paint opaque white over
  // black silhouettes, internal shadow seams are masked out against their parent base color,
  // and true color-to-color boundaries get crisp full-thickness outlines.
  const celShadowParent = new Map<string, string>();
  let dominantBaseHex: string | null = null;

  if (isFilledInkIllustration) {
    const colorArea = new Map<string, { rgb: [number, number, number]; area: number }>();
    let hasWhiteFill = false;
    const shapeScan = /<(path|ellipse|circle|rect|polygon|polyline)\b([^>]*?)>/gi;
    while ((m = shapeScan.exec(out)) !== null) {
      const tag = m[1];
      const attrs = m[2];
      const fillVal =
        attrs.match(/\bfill\s*=\s*["']([^"']+)["']/i)?.[1] ||
        attrs.match(/\bfill\s*:\s*([^;"'\s}]+)/i)?.[1];
      if (!fillVal) continue;
      const rgb = parseColorStringToRgb(fillVal);
      if (!rgb) continue;
      const lum = rgbLuminance(rgb[0], rgb[1], rgb[2]);
      const sat = rgbSaturation(rgb[0], rgb[1], rgb[2]);
      if (lum > 245 && sat < 0.06) {
        hasWhiteFill = true;
        continue;
      }
      if (isDarkInkRgb(rgb[0], rgb[1], rgb[2])) continue;
      const hex = rgbToHex(rgb[0], rgb[1], rgb[2]);
      const area = estimateSvgShapeArea(tag, attrs);
      const prev = colorArea.get(hex);
      if (prev) {
        prev.area += area;
      } else {
        colorArea.set(hex, { rgb, area });
      }
    }

    const paletteEntries = Array.from(colorArea.entries()).map(([hex, info]) => ({
      hex,
      area: info.area,
      lum: rgbLuminance(info.rgb[0], info.rgb[1], info.rgb[2]),
      sat: rgbSaturation(info.rgb[0], info.rgb[1], info.rgb[2]),
      hue: rgbHueDegrees(info.rgb[0], info.rgb[1], info.rgb[2]),
    }));

    for (const c of paletteEntries) {
      // Neutral light gray shading over white areas (e.g. claws, fangs, sclera)
      if (hasWhiteFill && c.sat < 0.12 && c.lum > 155 && c.lum < 242) {
        celShadowParent.set(c.hex, '#FFFFFF');
        continue;
      }
      let bestParent: (typeof paletteEntries)[number] | null = null;
      let bestScore = Infinity;
      for (const b of paletteEntries) {
        if (b.hex === c.hex || b.lum <= c.lum) continue;
        const ratio = c.lum / b.lum;
        const hDist = hueDistanceDegrees(c.hue, b.hue);
        const sDist = Math.abs(c.sat - b.sat);
        if (hDist <= 16 && sDist <= 0.25 && ratio >= 0.52 && ratio <= 0.96) {
          const score = hDist + sDist * 40 + (1 - ratio) * 20;
          if (score < bestScore) {
            bestScore = score;
            bestParent = b;
          }
        }
      }
      if (bestParent) {
        celShadowParent.set(c.hex, bestParent.hex);
      }
    }

    // Resolve multi-level shadow chains (e.g. deep shadow -> mid shadow -> lit base)
    for (const hex of Array.from(celShadowParent.keys())) {
      let cur = celShadowParent.get(hex)!;
      let hops = 0;
      while (celShadowParent.has(cur) && hops < 5) {
        cur = celShadowParent.get(cur)!;
        hops++;
      }
      celShadowParent.set(hex, cur);
    }

    const baseColors = paletteEntries
      .filter((c) => !celShadowParent.has(c.hex))
      .sort((a, b) => b.area - a.area);
    if (baseColors.length >= 2) {
      dominantBaseHex = baseColors[0].hex;
    }
  }

  const normalizeFillColor = (
    raw: string,
  ): { next: string; accentOutline: boolean; colorKey: string | null } => {
    const low = raw.trim().toLowerCase();
    if (low === 'none' || low === 'transparent') {
      return { next: low, accentOutline: false, colorKey: null };
    }
    if (low.startsWith('url(')) {
      return { next: '#FFFFFF', accentOutline: false, colorKey: null };
    }
    const rgb = parseColorStringToRgb(low);
    if (!rgb) return { next: '#FFFFFF', accentOutline: false, colorKey: null };
    if (isDarkInkRgb(rgb[0], rgb[1], rgb[2])) {
      return { next: '#18181B', accentOutline: false, colorKey: '__INK__' };
    }
    const lum = rgbLuminance(rgb[0], rgb[1], rgb[2]);
    const sat = rgbSaturation(rgb[0], rgb[1], rgb[2]);
    if (lum > 245 && sat < 0.06) {
      return { next: '#FFFFFF', accentOutline: false, colorKey: '#FFFFFF' };
    }

    if (isFilledInkIllustration) {
      const hex = rgbToHex(rgb[0], rgb[1], rgb[2]);
      const shadowParent = celShadowParent.get(hex);
      if (shadowParent) {
        return { next: '#FFFFFF', accentOutline: false, colorKey: shadowParent };
      }
      if (dominantBaseHex && hex !== dominantBaseHex) {
        return { next: '#FFFFFF', accentOutline: true, colorKey: hex };
      }
      return { next: '#FFFFFF', accentOutline: false, colorKey: hex };
    }
    return { next: '#FFFFFF', accentOutline: false, colorKey: null };
  };

  const normalizeStrokeColor = (raw: string): string => {
    const low = raw.trim().toLowerCase();
    if (low === 'none' || low === 'transparent') return low;
    const rgb = parseColorStringToRgb(low);
    if (!rgb) return hasExistingOutlines ? '#FFFFFF' : '#18181B';
    const lum = rgbLuminance(rgb[0], rgb[1], rgb[2]);
    if (lum < 105 || !hasExistingOutlines) return '#18181B';
    return '#FFFFFF';
  };

  // Strip decorative highlight/blush elements when present (e.g. Pastelki)
  out = out.replace(/<(path|ellipse|circle|rect)[^>]*id="pk-(?:shine|shade)[^"]*"[^>]*\/>/gi, '');

  const paintedHistory: Array<{ tag: string; geom: string; colorKey: string }> = [];
  const maskDefs: string[] = [];
  let maskCounter = 0;

  // Rewrite fill/stroke declarations inside <style> blocks (e.g. Adobe Illustrator exports)
  out = out.replace(/<style\b([^>]*)>([\s\S]*?)<\/style>/gi, (_full, sAttrs: string, css: string) => {
    const nextCss = css.replace(/([^{}]+)\{([^{}]+)\}/g, (_rf, sel: string, body: string) => {
      let ruleHadColoredFill = false;
      const hasRealStroke = /(?:^|;)\s*stroke\s*:\s*(?!none\b|transparent\b)/i.test(body);
      let nextBody = body
        .replace(/(\bfill\s*:\s*)([^;]+)/gi, (_fm, prefix: string, val: string) => {
          const { next } = normalizeFillColor(val);
          const low = val.trim().toLowerCase();
          if (next === '#FFFFFF' && low !== '#ffffff' && low !== '#fff' && low !== 'white') {
            ruleHadColoredFill = true;
          }
          return `${prefix}${next}`;
        })
        .replace(/(\bstroke\s*:\s*)([^;]+)/gi, (_sm, prefix: string, val: string) => {
          return `${prefix}${normalizeStrokeColor(val)}`;
        });
      if (!hasExistingOutlines && ruleHadColoredFill && !hasRealStroke) {
        nextBody = nextBody.replace(/(?:^|;)\s*stroke\s*:\s*(?:none|transparent)\s*;?/gi, ';');
        const sep = nextBody.trim().endsWith(';') || !nextBody.trim() ? '' : ';';
        nextBody += `${sep}stroke:#18181B;stroke-width:${fallbackStrokeWidth};stroke-linejoin:round;stroke-linecap:round;`;
      }
      return `${sel}{${nextBody}}`;
    });
    return `<style${sAttrs}>${nextCss}</style>`;
  });

  // Rewrite fill/stroke attributes and inline style declarations across vector elements
  out = out.replace(
    /<(g|path|ellipse|circle|rect|polygon|polyline)\b([^>]*?)(\/?)>/gi,
    (_full, tag: string, attrs: string, selfClose: string) => {
      let updated = attrs;
      let hadColoredFill = false;
      let needsAccentOutline = false;
      let resolvedColorKey: string | null = null;

      updated = updated.replace(/\bfill\s*=\s*["']([^"']+)["']/gi, (_m, val: string) => {
        const { next, accentOutline, colorKey } = normalizeFillColor(val);
        if (
          next === '#FFFFFF' &&
          val.trim().toLowerCase() !== '#ffffff' &&
          val.trim().toLowerCase() !== '#fff'
        ) {
          hadColoredFill = true;
        }
        if (accentOutline) needsAccentOutline = true;
        if (colorKey) resolvedColorKey = colorKey;
        return `fill="${next}"`;
      });

      updated = updated.replace(/\bstroke\s*=\s*["']([^"']+)["']/gi, (_m, val: string) => {
        return `stroke="${normalizeStrokeColor(val)}"`;
      });

      updated = updated.replace(/\bstyle\s*=\s*["']([^"']+)["']/gi, (_m, styleText: string) => {
        const nextStyle = styleText
          .replace(/(\bfill\s*:\s*)([^;]+)/gi, (_sm, prefix: string, val: string) => {
            const { next, accentOutline, colorKey } = normalizeFillColor(val);
            if (next === '#FFFFFF') hadColoredFill = true;
            if (accentOutline) needsAccentOutline = true;
            if (colorKey) resolvedColorKey = colorKey;
            return `${prefix}${next}`;
          })
          .replace(/(\bstroke\s*:\s*)([^;]+)/gi, (_sm, prefix: string, val: string) => {
            return `${prefix}${normalizeStrokeColor(val)}`;
          });
        return `style="${nextStyle}"`;
      });

      const lowerTag = tag.toLowerCase();
      const isShape = lowerTag !== 'g';
      const hasStrokeAttr =
        /\bstroke\s*=\s*["'](?!none\b|transparent\b)/i.test(updated) ||
        /\bstroke\s*:\s*(?!none\b|transparent\b)/i.test(updated);
      if (isShape && !hasStrokeAttr) {
        if (!hasExistingOutlines && hadColoredFill) {
          // Pure flat-color SVG with no outlines at all: outline each converted colored shape
          updated = updated.replace(/\bstroke\s*:\s*(?:none|transparent)\s*;?/gi, '');
          updated += ` stroke="#18181B" stroke-width="${fallbackStrokeWidth}" stroke-linejoin="round" stroke-linecap="round"`;
        } else if (canUseSameColorMasks && resolvedColorKey) {
          const geomOnly = updated
            .replace(/\s*\bfill\s*=\s*["'][^"']*["']/gi, '')
            .replace(/\s*\bstyle\s*=\s*["'][^"']*["']/gi, '')
            .replace(/\s*\bid\s*=\s*["'][^"']*["']/gi, '')
            .trim();
          const isFullCanvasWhiteBg =
            resolvedColorKey === '#FFFFFF' &&
            lowerTag === 'rect' &&
            estimateSvgShapeArea(lowerTag, attrs) >= vbW * vbH * 0.75;

          if (resolvedColorKey === '__INK__' || isFullCanvasWhiteBg) {
            paintedHistory.push({ tag: lowerTag, geom: geomOnly, colorKey: resolvedColorKey });
          } else {
            const hasEarlierDiffColor = paintedHistory.some(
              (h) => h.colorKey !== resolvedColorKey && h.colorKey !== '__INK__',
            );
            const firstSameIdx = paintedHistory.findIndex((h) => h.colorKey === resolvedColorKey);
            let resultTag: string;

            if (!hasEarlierDiffColor) {
              resultTag = `<${tag}${updated}${selfClose}>`;
            } else if (firstSameIdx === -1) {
              resultTag = `<${tag}${updated} stroke="#18181B" stroke-width="${accentStrokeWidth}" stroke-linejoin="round" stroke-linecap="round"${selfClose}>`;
            } else {
              const maskId = `cm-m-${++maskCounter}`;
              const maskShapes = paintedHistory
                .slice(firstSameIdx)
                .map((h) =>
                  h.colorKey === resolvedColorKey
                    ? `<${h.tag} ${h.geom} fill="#000000" stroke="#000000" stroke-width="${accentStrokeWidth}"/>`
                    : `<${h.tag} ${h.geom} fill="#FFFFFF"/>`,
                )
                .join('');
              maskDefs.push(
                `<mask id="${maskId}" maskUnits="userSpaceOnUse" x="${maskX}" y="${maskY}" width="${maskW}" height="${maskH}"><rect x="${maskX}" y="${maskY}" width="${maskW}" height="${maskH}" fill="#FFFFFF"/>${maskShapes}</mask>`,
              );
              const strokeAttrs = `${geomOnly ? ` ${geomOnly}` : ''} fill="none" stroke="#18181B" stroke-width="${accentStrokeWidth}" stroke-linejoin="round" stroke-linecap="round" mask="url(#${maskId})"`;
              resultTag = `<${tag}${updated}/><${tag}${strokeAttrs}${selfClose}>`;
            }

            paintedHistory.push({ tag: lowerTag, geom: geomOnly, colorKey: resolvedColorKey });
            return resultTag;
          }
        } else if (needsAccentOutline) {
          // Unstroked accent marking in a filled-ink SVG with group transforms
          updated += ` stroke="#18181B" stroke-width="${accentStrokeWidth}" stroke-linejoin="round" stroke-linecap="round"`;
        }
      }

      return `<${tag}${updated}${selfClose}>`;
    },
  );

  if (isFilledInkIllustration) {
    out = out.replace(/<svg\b([^>]*)>/i, (_full, attrs: string) => {
      if (/\bdata-cm-hollow-thick\s*=/i.test(attrs)) return `<svg${attrs}>`;
      return `<svg${attrs} data-cm-hollow-thick="1">`;
    });
  }

  if (maskDefs.length > 0) {
    out = out.replace(/<svg\b([^>]*)>/i, `<svg$1><defs>${maskDefs.join('')}</defs>`);
  }

  // Slim overly heavy icon-style outlines (e.g. Pastelki SVGs authored with stroke-width="4" on a 100-120px viewBox)
  const sampledStrokeWidths: number[] = [];
  const swScan = /\bstroke-width\s*=\s*["']([0-9.]+)["']/gi;
  while ((m = swScan.exec(out)) !== null) {
    const val = parseFloat(m[1]);
    if (Number.isFinite(val) && val > 0 && val / maxDim <= 0.06) {
      sampledStrokeWidths.push(val);
    }
  }
  if (sampledStrokeWidths.length > 0) {
    sampledStrokeWidths.sort((a, b) => a - b);
    const medianRatio = sampledStrokeWidths[Math.floor(sampledStrokeWidths.length / 2)] / maxDim;
    if (medianRatio >= 0.022) {
      const targetWall = Math.max(1.0, +(maxDim * 0.013).toFixed(2));
      const scaleFactor = 0.42;
      // Preserve paired hollow-tube strokes (outer dark stroke + inner white stroke) with crisp walls
      out = out.replace(
        /(<(?:path|line|polyline)\b[^>]*\b(?:d|points)=["']([^"']+)["'][^>]*\bstroke-width=["'])([0-9.]+)(["'][^>]*\/>)(\s*<(?:path|line|polyline)\b[^>]*\b(?:d|points)=["']\2["'][^>]*\bstroke=["']#FFFFFF["'][^>]*\bstroke-width=["'])([0-9.]+)(["'][^>]*\/>)/gi,
        (_full, pre1: string, _geom: string, w1Str: string, post1: string, pre2: string, w2Str: string, post2: string) => {
          const w1 = parseFloat(w1Str);
          const w2 = parseFloat(w2Str);
          if (w1 > w2 && w1 / maxDim >= 0.05) {
            const targetOuter = Math.max(targetWall * 3, +(w1 - targetWall * 1.4).toFixed(2));
            const targetInner = Math.max(targetWall, +(targetOuter - targetWall * 2).toFixed(2));
            return `${pre1}__KEEP_${targetOuter}__${post1}${pre2}__KEEP_${targetInner}__${post2}`;
          }
          return _full;
        },
      );
      const minSw = Math.max(0.9, +(maxDim * 0.0085).toFixed(2));
      const maxSw = Math.max(1.8, +(maxDim * 0.019).toFixed(2));
      out = out.replace(/\bstroke-width\s*=\s*["']([^"']+)["']/gi, (_full, rawVal: string) => {
        if (rawVal.startsWith('__KEEP_')) {
          return `stroke-width="${rawVal.slice(7, -2)}"`;
        }
        const n = parseFloat(rawVal);
        if (!Number.isFinite(n) || n <= 0) return _full;
        if (n / maxDim > 0.055) {
          return `stroke-width="${Math.max(maxSw, +(n * 0.45).toFixed(2))}"`;
        }
        const scaled = Math.max(minSw, Math.min(maxSw, +(n * scaleFactor).toFixed(2)));
        return `stroke-width="${scaled}"`;
      });
    }
  }

  return { svg: out, suggestedColors, converted: true };
}

/**
 * Removes tiny disconnected 1px-to-Npx noise specks and faint floating shading fragments
 * from an extracted line-art mask using 8-connected component filtering.
 */
export function despeckleLineArtMask(
  thinMask: Uint8Array,
  smLum: Float32Array,
  w: number,
  h: number,
): Uint8Array {
  const total = w * h;
  const cleanMask = new Uint8Array(thinMask);
  const visited = new Uint8Array(total);
  const compQueue = new Int32Array(total);
  const minSpeckPx = Math.max(9, Math.round(Math.max(w, h) * 0.018));
  const maxFaintIslandPx = minSpeckPx * 2;

  for (let startIdx = 0; startIdx < total; startIdx++) {
    if (!thinMask[startIdx] || visited[startIdx]) continue;
    let head = 0;
    let tail = 0;
    compQueue[tail++] = startIdx;
    visited[startIdx] = 1;
    let minLum = smLum[startIdx];

    while (head < tail) {
      const cur = compQueue[head++];
      const lum = smLum[cur];
      if (lum < minLum) minLum = lum;
      const cx = cur % w;
      const cy = (cur - cx) / w;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = cy + dy;
        if (ny < 0 || ny >= h) continue;
        const nRow = ny * w;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = cx + dx;
          if (nx < 0 || nx >= w) continue;
          const nIdx = nRow + nx;
          if (thinMask[nIdx] && !visited[nIdx]) {
            visited[nIdx] = 1;
            compQueue[tail++] = nIdx;
          }
        }
      }
    }

    const isDarkDetail = tail >= 6 && minLum < 48;
    const isTinySpeck = tail < minSpeckPx && !isDarkDetail;
    const isFaintFragment = tail < maxFaintIslandPx && minLum > 105;
    if (isTinySpeck || isFaintFragment) {
      for (let k = 0; k < tail; k++) {
        cleanMask[compQueue[k]] = 0;
      }
    }
  }

  return cleanMask;
}

/**
 * Converts a decoded raster image (black-and-white scan OR colored illustration/sprite PNG/JPG/WebP)
 * into a crisp black-and-white coloring page wrapped in an inline SVG, plus extracted palette colors.
 */
async function convertRasterImageToLineArtSvg(
  img: HTMLImageElement | HTMLCanvasElement,
  cropRect?: { left: number; top: number; right: number; bottom: number },
  onStage?: (stage: VectorizeStage) => void,
  signal?: AbortSignal,
): Promise<{
  svg: string;
  suggestedColors: string[];
}> {
  if (signal?.aborted) throw createImportAbortError();
  const fullW = Math.max(1, ('naturalWidth' in img ? img.naturalWidth : img.width) || 800);
  const fullH = Math.max(1, ('naturalHeight' in img ? img.naturalHeight : img.height) || 800);
  const sx = cropRect ? Math.round(fullW * cropRect.left) : 0;
  const sy = cropRect ? Math.round(fullH * cropRect.top) : 0;
  const sw = cropRect ? Math.max(1, Math.round(fullW * (cropRect.right - cropRect.left))) : fullW;
  const sh = cropRect ? Math.max(1, Math.round(fullH * (cropRect.bottom - cropRect.top))) : fullH;
  const maxNat = Math.max(sw, sh);

  // Upscale cropped card art (~600px) and smaller illustrations/sprites (<850px) so outlines render silky smooth,
  // while capping large camera photos at 1050px before Bezier vectorization for fast iPad/mobile imports.
  const targetMax = cropRect ? 1050 : maxNat < 850 ? 900 : Math.min(1050, maxNat);
  const scale = targetMax / maxNat;
  const w = Math.max(64, Math.round(sw * scale));
  const h = Math.max(64, Math.round(sh * scale));

  const rawCanvas = document.createElement('canvas');
  rawCanvas.width = w;
  rawCanvas.height = h;
  const rawCtx = rawCanvas.getContext('2d', { willReadFrequently: true });
  if (!rawCtx) throw new Error('Canvas unavailable');

  // Keep transparent background intact first so we can detect alpha silhouettes and sprite bounds
  rawCtx.imageSmoothingEnabled = true;
  rawCtx.imageSmoothingQuality = 'high';
  rawCtx.clearRect(0, 0, w, h);
  rawCtx.drawImage(img, sx, sy, sw, sh, 0, 0, w, h);

  const rawData = rawCtx.getImageData(0, 0, w, h).data;
  rawCanvas.width = 0;
  rawCanvas.height = 0;

  return vectorizeRasterOffMainThread(rawData, w, h, {
    isCroppedArt: Boolean(cropRect),
    onStage,
    signal,
  });
}

const CARD_CROP_RECTS: Record<
  Exclude<CardCropPreset, 'none'>,
  { left: number; top: number; right: number; bottom: number }
> = {
  // Full-art / Illustration Rare / ex / V cards: keep almost the whole canvas inside the outer card border
  fullart: { left: 0.042, top: 0.088, right: 0.958, bottom: 0.925 },
  // Classic Wizards of the Coast (Base / Jungle / Fossil / Neo)
  wotc: { left: 0.108, top: 0.128, right: 0.892, bottom: 0.512 },
  // Diamond & Pearl / Platinum / BW / XY / Sun & Moon
  classic_modern: { left: 0.096, top: 0.132, right: 0.904, bottom: 0.474 },
  // Sword & Shield / Scarlet & Violet standard art window
  sv: { left: 0.088, top: 0.128, right: 0.912, bottom: 0.474 },
};

/**
 * Pixel-based fallback detector for trading card images without metadata:
 * checks whether the lower half of the card continues rich illustration contrast
 * instead of sitting behind a uniform solid/energy text box beneath a horizontal art-box frame.
 */
function detectFullArtFromPixels(img: HTMLImageElement): boolean {
  const probeW = 120;
  const probeH = 168;
  const c = document.createElement('canvas');
  c.width = probeW;
  c.height = probeH;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) return false;
  ctx.drawImage(img, 0, 0, probeW, probeH);
  const d = ctx.getImageData(0, 0, probeW, probeH).data;

  // Measure strongest horizontal border line across y in [46%..53%] (standard art box bottom frame)
  let maxHorizBorder = 0;
  const xStart = Math.round(probeW * 0.14);
  const xEnd = Math.round(probeW * 0.86);
  for (let y = Math.round(probeH * 0.46); y <= Math.round(probeH * 0.53); y++) {
    let diffSum = 0;
    for (let x = xStart; x < xEnd; x++) {
      const top = ((y - 1) * probeW + x) * 4;
      const bot = ((y + 1) * probeW + x) * 4;
      diffSum +=
        Math.abs(d[top] - d[bot]) +
        Math.abs(d[top + 1] - d[bot + 1]) +
        Math.abs(d[top + 2] - d[bot + 2]);
    }
    const avg = diffSum / ((xEnd - xStart) * 3);
    if (avg > maxHorizBorder) maxHorizBorder = avg;
  }

  // Compare color variance in the lower half (y in [58%..84%]) vs upper art box (y in [16%..42%])
  const regionStd = (y0Frac: number, y1Frac: number) => {
    const y0 = Math.round(probeH * y0Frac);
    const y1 = Math.round(probeH * y1Frac);
    let rSum = 0, gSum = 0, bSum = 0, count = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = xStart; x < xEnd; x++) {
        const i = (y * probeW + x) * 4;
        rSum += d[i]; gSum += d[i + 1]; bSum += d[i + 2]; count++;
      }
    }
    const rm = rSum / count, gm = gSum / count, bm = bSum / count;
    let vSum = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = xStart; x < xEnd; x++) {
        const i = (y * probeW + x) * 4;
        vSum += Math.abs(d[i] - rm) + Math.abs(d[i + 1] - gm) + Math.abs(d[i + 2] - bm);
      }
    }
    return vSum / (count * 3);
  };

  const upperVar = regionStd(0.16, 0.42);
  const lowerVar = regionStd(0.58, 0.84);
  // Full-art cards lack the strong straight horizontal divider and have rich color variation across the lower half
  return maxHorizBorder < 42 && lowerVar > Math.max(24, upperVar * 0.58);
}

const remoteSheetCache = new Map<
  string,
  Promise<{ svg: string; suggestedColors: string[] }>
>();

/**
 * Converts a remote image URL (SVG or PNG/JPG/WebP) from a custom GitHub pack
 * into clean black-and-white coloring line art + extracted color palette.
 */
export function fetchRemoteSheetAsLineArt(
  url: string,
  cropPreset?: CardCropPreset,
): Promise<{
  svg: string;
  suggestedColors: string[];
}> {
  const key = `${url}::${cropPreset ?? ''}`;
  const existing = remoteSheetCache.get(key);
  if (existing) return existing;

  const promise = (async () => {
    // Raster data URL (e.g. saved full-color custom template): convert dynamically with latest algorithm
    if (/^data:image\/(?!svg\+xml)/i.test(url)) {
      const img = await loadImage(url);
      const crop = cropPreset && cropPreset !== 'none' ? CARD_CROP_RECTS[cropPreset] : undefined;
      return convertRasterImageToLineArtSvg(img, crop);
    }

    const res = await fetchWithTimeout(url);
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    const isSvg = contentType.includes('svg') || /\.svg(?:[?#]|$)/i.test(url);

    if (isSvg) {
      const svgText = await res.text();
      const { svg, suggestedColors } = convertColoredSvgToLineArt(svgText);
      return { svg, suggestedColors };
    }

    const blob = await res.blob();
    const objectUrl = URL.createObjectURL(blob);
    try {
      const img = await loadImage(objectUrl);
      let resolvedPreset = cropPreset;
      if (!resolvedPreset && /(?:^|\.)pokemontcg\.io$/i.test(new URL(url).hostname)) {
        resolvedPreset = detectFullArtFromPixels(img) ? 'fullart' : 'sv';
      }
      const crop =
        resolvedPreset && resolvedPreset !== 'none' ? CARD_CROP_RECTS[resolvedPreset] : undefined;
      return await convertRasterImageToLineArtSvg(img, crop);
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  })();

  if (remoteSheetCache.size >= 24) {
    const oldest = remoteSheetCache.keys().next().value;
    if (oldest) remoteSheetCache.delete(oldest);
  }
  remoteSheetCache.set(key, promise);
  promise.catch(() => remoteSheetCache.delete(key));
  return promise;
}

/**
 * Converts a pre-rendered HTMLCanvasElement (such as a rendered PDF page or decoded PSD)
 * directly into a clean inline SVG coloring sheet + extracted color palette.
 */
export async function convertCanvasToLineArt(
  canvas: HTMLCanvasElement,
  options?: { onStage?: (stage: VectorizeStage) => void; signal?: AbortSignal },
): Promise<{
  svg: string;
  suggestedColors: string[];
}> {
  return convertRasterImageToLineArtSvg(canvas, undefined, options?.onStage, options?.signal);
}

async function decodeBlobToImage(blob: Blob, signal?: AbortSignal): Promise<HTMLImageElement> {
  if (signal?.aborted) throw createImportAbortError();
  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    const objectUrl = URL.createObjectURL(blob);
    try {
      const img = await loadImage(objectUrl, IMAGE_LOAD_TIMEOUT_MS, signal);
      if (signal?.aborted) throw createImportAbortError();
      return img;
    } catch (err) {
      if (isImportAbortError(err)) throw err;
      // Fall back to FileReader data URL when WKWebView/Safari rejects blob: decoding
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  }

  if (signal?.aborted) throw createImportAbortError();
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    let settled = false;
    const finish = (cb: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      cb();
    };
    const abortReader = () => {
      try {
        reader.abort();
      } catch {
        // Ignore abort errors
      }
    };
    const onAbort = () => {
      abortReader();
      finish(() => reject(createImportAbortError()));
    };
    const timer = setTimeout(() => {
      abortReader();
      finish(() => reject(new Error('Timed out reading image data')));
    }, IMAGE_LOAD_TIMEOUT_MS);
    signal?.addEventListener('abort', onAbort, { once: true });
    reader.onload = () => finish(() => resolve(String(reader.result)));
    reader.onerror = () => finish(() => reject(new Error('Could not read file')));
    reader.readAsDataURL(blob);
  });

  if (signal?.aborted) throw createImportAbortError();
  return loadImage(dataUrl, IMAGE_LOAD_TIMEOUT_MS, signal);
}

/**
 * Converts an uploaded local file (SVG, PNG, JPEG, WebP, HEIC/HEIF, PDF/AI, PSD,
 * Procreate, Krita, or OpenRaster) into a clean inline SVG coloring sheet and extracts
 * a suggested color palette when the source is colored.
 */
export async function convertUploadedFileToLineArt(
  file: File,
  options?: { onStage?: (stage: VectorizeStage) => void; signal?: AbortSignal; bytes?: Uint8Array },
): Promise<{
  svg: string;
  suggestedColors: string[];
}> {
  if (options?.signal?.aborted) throw createImportAbortError();
  options?.onStage?.('analyzing');
  // Read the file ONCE into memory with timeout + abort so iOS/iPadOS cloud File Providers
  // (Google Drive, Dropbox, iCloud) are never re-opened or stalled indefinitely.
  const bytes = options?.bytes ?? (await readBlobBytes(file, { signal: options?.signal }));
  if (options?.signal?.aborted) throw createImportAbortError();
  const header = bytes.subarray(0, Math.min(bytes.byteLength, 64));
  const format = detectImportFormat(file, header);

  if (format === 'svg') {
    options?.onStage?.('vectorizing');
    const rawSvg = new TextDecoder('utf-8').decode(bytes);
    if (options?.signal?.aborted) throw createImportAbortError();
    const { svg, suggestedColors } = convertColoredSvgToLineArt(rawSvg);
    return { svg, suggestedColors };
  }

  if (format === 'procreate' || format === 'kra' || format === 'ora') {
    const previewBlob = await extractArtArchivePreviewBlob(bytes, format);
    if (options?.signal?.aborted) throw createImportAbortError();
    const img = await decodeBlobToImage(previewBlob, options?.signal);
    return convertRasterImageToLineArtSvg(img, undefined, options?.onStage, options?.signal);
  }

  if (format === 'psd') {
    const canvas = await decodePsdToCanvas(bytes);
    try {
      if (options?.signal?.aborted) throw createImportAbortError();
      return await convertRasterImageToLineArtSvg(canvas, undefined, options?.onStage, options?.signal);
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  }

  if (format === 'pdf') {
    const pages = await renderPdfPagesToCanvases(bytes, {
      maxPages: 1,
      signal: options?.signal,
    });
    if (pages.length === 0) {
      throw new Error('This PDF has no renderable pages.');
    }
    const pageCanvas = pages[0].canvas;
    try {
      if (options?.signal?.aborted) throw createImportAbortError();
      return await convertRasterImageToLineArtSvg(
        pageCanvas,
        undefined,
        options?.onStage,
        options?.signal,
      );
    } finally {
      pageCanvas.width = 0;
      pageCanvas.height = 0;
    }
  }

  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const localBlob = new Blob([copy], {
    type: inferRasterMimeFromBytes(bytes, file.name, file.type),
  });

  if (format === 'heic') {
    try {
      const nativeImg = await decodeBlobToImage(localBlob, options?.signal);
      return await convertRasterImageToLineArtSvg(
        nativeImg,
        undefined,
        options?.onStage,
        options?.signal,
      );
    } catch (err) {
      if (isImportAbortError(err)) throw err;
      const pngBlob = await decodeHeicToPngBlob(localBlob, options?.signal);
      if (options?.signal?.aborted) throw createImportAbortError();
      const decodedImg = await decodeBlobToImage(pngBlob, options?.signal);
      return await convertRasterImageToLineArtSvg(
        decodedImg,
        undefined,
        options?.onStage,
        options?.signal,
      );
    }
  }

  try {
    const img = await decodeBlobToImage(localBlob, options?.signal);
    return await convertRasterImageToLineArtSvg(img, undefined, options?.onStage, options?.signal);
  } catch (err) {
    if (isImportAbortError(err)) throw err;
    if (isHeicBytes(header)) {
      const pngBlob = await decodeHeicToPngBlob(localBlob, options?.signal);
      if (options?.signal?.aborted) throw createImportAbortError();
      const decodedImg = await decodeBlobToImage(pngBlob, options?.signal);
      return await convertRasterImageToLineArtSvg(
        decodedImg,
        undefined,
        options?.onStage,
        options?.signal,
      );
    }
    throw err;
  }
}

/**
 * Converts an uploaded raster or SVG image into a clean inline SVG coloring page
 * so custom coloring pages can be saved inside the protobuf SavedArtwork message.
 */
export async function convertUploadedFileToSvg(
  file: File,
  options?: { onStage?: (stage: VectorizeStage) => void; signal?: AbortSignal },
): Promise<string> {
  const { svg } = await convertUploadedFileToLineArt(file, options);
  return svg;
}

const EDT_INF = 1e12;
const TRACE_GUIDE_RGB: readonly [number, number, number] = [37, 99, 235];
const TRACE_MIN_HALF_WIDTH = 0.8;
const TRACE_AA_HALF = 0.75;

export interface TraceGuideSdf {
  width: number;
  height: number;
  origAlpha: Uint8Array;
  sdf: Float32Array;
  ridgeDist: Float32Array;
}

function edt1d(
  f: Float32Array,
  n: number,
  d: Float32Array,
  v: Int32Array,
  z: Float32Array,
): void {
  let k = 0;
  v[0] = 0;
  z[0] = -EDT_INF;
  z[1] = EDT_INF;
  for (let q = 1; q < n; q++) {
    let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (k > 0 && s <= z[k]) {
      k--;
      s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = EDT_INF;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    const diff = q - v[k];
    d[q] = diff * diff + f[v[k]];
  }
}

function edt2d(
  grid: Float32Array,
  width: number,
  height: number,
  temp: Float32Array,
  out: Float32Array,
  f: Float32Array,
  d: Float32Array,
  v: Int32Array,
  z: Float32Array,
): void {
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) {
      f[y] = grid[y * width + x];
    }
    edt1d(f, height, d, v, z);
    for (let y = 0; y < height; y++) {
      temp[y * width + x] = d[y];
    }
  }
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      f[x] = temp[row + x];
    }
    edt1d(f, width, d, v, z);
    for (let x = 0; x < width; x++) {
      out[row + x] = Math.sqrt(d[x]);
    }
  }
}

/**
 * Computes a signed Euclidean distance field (negative inside ink, positive outside)
 * plus a medial-axis centerline distance map so Trace guide strokes can grow smoothly
 * or shrink cleanly without ever erasing thin detail hairlines.
 */
export function computeTraceGuideSdf(
  origAlpha: Uint8Array,
  width: number,
  height: number,
): TraceGuideSdf {
  const total = width * height;
  const maxDim = Math.max(width, height);
  const f = new Float32Array(maxDim);
  const d = new Float32Array(maxDim);
  const v = new Int32Array(maxDim);
  const z = new Float32Array(maxDim + 1);
  const grid = new Float32Array(total);
  const temp = new Float32Array(total);
  const outsideDist = new Float32Array(total);
  const insideDist = new Float32Array(total);
  const sdf = new Float32Array(total);
  const ridgeDist = new Float32Array(total);

  let hasInk = false;
  for (let p = 0; p < total; p++) {
    if (origAlpha[p] >= 128) {
      grid[p] = 0;
      hasInk = true;
    } else {
      grid[p] = EDT_INF;
    }
  }

  if (!hasInk) {
    sdf.fill(EDT_INF);
    ridgeDist.fill(EDT_INF);
    return { width, height, origAlpha, sdf, ridgeDist };
  }

  // Distance outside strokes to nearest ink pixel
  edt2d(grid, width, height, temp, outsideDist, f, d, v, z);

  // Distance inside strokes to nearest background pixel
  for (let p = 0; p < total; p++) {
    grid[p] = origAlpha[p] >= 128 ? EDT_INF : 0;
  }
  edt2d(grid, width, height, temp, insideDist, f, d, v, z);

  for (let p = 0; p < total; p++) {
    sdf[p] = origAlpha[p] >= 128 ? -(insideDist[p] - 0.5) : outsideDist[p] - 0.5;
  }

  // Identify medial-axis ridge pixels across all 4 axes so shrinking never breaks thin lines
  let hasRidge = false;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const p = row + x;
      const a = origAlpha[p];
      if (a < 75) {
        grid[p] = EDT_INF;
        continue;
      }

      const c = insideDist[p];
      let ridge = false;
      if (c > 0) {
        const l = x > 0 ? insideDist[p - 1] : 0;
        const r = x + 1 < width ? insideDist[p + 1] : 0;
        const t = y > 0 ? insideDist[p - width] : 0;
        const b = y + 1 < height ? insideDist[p + width] : 0;
        const tl = x > 0 && y > 0 ? insideDist[p - width - 1] : 0;
        const br = x + 1 < width && y + 1 < height ? insideDist[p + width + 1] : 0;
        const tr = x + 1 < width && y > 0 ? insideDist[p - width + 1] : 0;
        const bl = x > 0 && y + 1 < height ? insideDist[p + width - 1] : 0;
        // True medial-axis ridge: no 8-neighbor sits meaningfully deeper inside the stroke
        const maxNeighbor = Math.max(l, r, t, b, tl, br, tr, bl);
        ridge = maxNeighbor <= c + 0.35;
      } else {
        // Ultra-thin anti-aliased hairline (75 <= alpha < 128)
        const l = x > 0 ? origAlpha[p - 1] : 0;
        const r = x + 1 < width ? origAlpha[p + 1] : 0;
        const t = y > 0 ? origAlpha[p - width] : 0;
        const b = y + 1 < height ? origAlpha[p + width] : 0;
        const tl = x > 0 && y > 0 ? origAlpha[p - width - 1] : 0;
        const br = x + 1 < width && y + 1 < height ? origAlpha[p + width + 1] : 0;
        const tr = x + 1 < width && y > 0 ? origAlpha[p - width + 1] : 0;
        const bl = x > 0 && y + 1 < height ? origAlpha[p + width - 1] : 0;
        const maxAlphaNeighbor = Math.max(l, r, t, b, tl, br, tr, bl);
        ridge = maxAlphaNeighbor <= a;
      }

      if (ridge) {
        grid[p] = 0;
        hasRidge = true;
      } else {
        grid[p] = EDT_INF;
      }
    }
  }

  if (hasRidge) {
    edt2d(grid, width, height, temp, ridgeDist, f, d, v, z);
  } else {
    ridgeDist.fill(EDT_INF);
  }

  return { width, height, origAlpha, sdf, ridgeDist };
}

/**
 * Evaluates adjusted per-pixel alpha (0..255) for a signed stroke-width delta (in canonical px).
 * Positive delta dilates strokes isotropically; negative delta erodes thick strokes while
 * preserving a crisp hairline along every stroke's medial axis.
 */
export function applyTraceGuideStrokeDelta(
  guideSdf: TraceGuideSdf,
  deltaPx: number,
  outAlpha: Uint8Array,
): void {
  const { origAlpha, sdf, ridgeDist } = guideSdf;
  const total = origAlpha.length;
  if (Math.abs(deltaPx) < 0.01) {
    outAlpha.set(origAlpha);
    return;
  }

  const aaSpan = TRACE_AA_HALF * 2;
  if (deltaPx > 0) {
    for (let p = 0; p < total; p++) {
      const dist = sdf[p] - deltaPx;
      if (dist >= TRACE_AA_HALF) {
        outAlpha[p] = 0;
      } else if (dist <= -TRACE_AA_HALF) {
        outAlpha[p] = 255;
      } else {
        const a = Math.round(((TRACE_AA_HALF - dist) / aaSpan) * 255);
        outAlpha[p] = a > origAlpha[p] ? a : origAlpha[p];
      }
    }
    return;
  }

  for (let p = 0; p < total; p++) {
    const orig = origAlpha[p];
    if (orig === 0) {
      outAlpha[p] = 0;
      continue;
    }
    const eroded = sdf[p] - deltaPx;
    const protectedSdf = ridgeDist[p] - TRACE_MIN_HALF_WIDTH;
    const dist = eroded < protectedSdf ? eroded : protectedSdf;
    if (dist >= TRACE_AA_HALF) {
      outAlpha[p] = 0;
    } else if (dist <= -TRACE_AA_HALF) {
      outAlpha[p] = orig;
    } else {
      const a = Math.round(((TRACE_AA_HALF - dist) / aaSpan) * 255);
      outAlpha[p] = a < orig ? a : orig;
    }
  }
}

interface CachedGuideAdjuster {
  sdf: TraceGuideSdf;
  alphaBuf: Uint8Array;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  imageData: ImageData;
  lastDelta: number;
}

const guideAdjusterCache = new WeakMap<HTMLCanvasElement, CachedGuideAdjuster>();

function getOrCreateGuideAdjuster(lineArt: PreparedLineArt): CachedGuideAdjuster | null {
  const existing = guideAdjusterCache.get(lineArt.traceGuideCanvas);
  if (existing) return existing;

  const srcCtx = lineArt.traceGuideCanvas.getContext('2d', { willReadFrequently: true });
  if (!srcCtx) return null;
  const { width, height } = lineArt;
  const srcRgba = srcCtx.getImageData(0, 0, width, height).data;
  const origAlpha = new Uint8Array(width * height);
  for (let p = 0; p < origAlpha.length; p++) {
    origAlpha[p] = srcRgba[p * 4 + 3];
  }

  const sdf = computeTraceGuideSdf(origAlpha, width, height);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const imageData = ctx.createImageData(width, height);
  const rgba = imageData.data;
  const [r, g, b] = TRACE_GUIDE_RGB;
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = r;
    rgba[i + 1] = g;
    rgba[i + 2] = b;
  }

  const entry: CachedGuideAdjuster = {
    sdf,
    alphaBuf: new Uint8Array(width * height),
    canvas,
    ctx,
    imageData,
    lastDelta: Number.NaN,
  };
  guideAdjusterCache.set(lineArt.traceGuideCanvas, entry);
  return entry;
}

/**
 * Returns a canvas containing the non-photo blue tracing guide with stroke lines
 * shrunk (negative delta) or grown (positive delta). At delta 0 returns the original
 * traceGuideCanvas directly with zero extra work.
 */
export function getAdjustedTraceGuideCanvas(
  lineArt: PreparedLineArt,
  deltaPx: number,
): HTMLCanvasElement {
  if (!Number.isFinite(deltaPx) || Math.abs(deltaPx) < 0.01) {
    return lineArt.traceGuideCanvas;
  }
  const adjuster = getOrCreateGuideAdjuster(lineArt);
  if (!adjuster) return lineArt.traceGuideCanvas;

  const quantized = Math.round(deltaPx * 4) / 4;
  if (adjuster.lastDelta === quantized) {
    return adjuster.canvas;
  }

  applyTraceGuideStrokeDelta(adjuster.sdf, quantized, adjuster.alphaBuf);
  const rgba = adjuster.imageData.data;
  const alphaBuf = adjuster.alphaBuf;
  for (let p = 0; p < alphaBuf.length; p++) {
    rgba[p * 4 + 3] = alphaBuf[p];
  }
  adjuster.ctx.putImageData(adjuster.imageData, 0, 0);
  adjuster.lastDelta = quantized;
  return adjuster.canvas;
}
