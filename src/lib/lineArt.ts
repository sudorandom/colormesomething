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
}

const CANONICAL_MAX_DIM = 1200;
const MAX_CACHED_SHEETS = 8;
const preparedCache = new Map<string, Promise<PreparedLineArt>>();
const resolvedCache = new Map<string, PreparedLineArt>();

export function getCachedLineArt(cacheKey: string): PreparedLineArt | undefined {
  const hit = resolvedCache.get(cacheKey);
  if (hit) {
    // Refresh LRU order
    resolvedCache.delete(cacheKey);
    resolvedCache.set(cacheKey, hit);
  }
  return hit;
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

async function loadImage(src: string): Promise<HTMLImageElement> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    // Avoid setting crossOrigin on blob:/data: URLs, which can fail on some iOS Safari versions
    if (src.startsWith('http://') || src.startsWith('https://')) {
      el.crossOrigin = 'anonymous';
    }
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Failed to decode coloring sheet image'));
    el.src = src;
  });

  // Wait for WebKit's async SVG rasterizer to finish before ctx.drawImage runs
  if (typeof img.decode === 'function') {
    try {
      await img.decode();
    } catch {
      // Fallback: onload already fired
    }
  }
  return img;
}

function extractLineArtFromRaster(
  rasterCanvas: HTMLCanvasElement,
  width: number,
  height: number,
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
  source: { svgUrl?: string; inlineSvg?: string; blank?: boolean },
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
      const res = await fetch(source.svgUrl);
      if (!res.ok) throw new Error(`Failed to load sheet: ${res.status}`);
      svgText = await res.text();
    }
    if (!svgText) throw new Error('No SVG source provided');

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

    // Ensure explicit pixel width/height on root <svg> so all browsers rasterize crisply at target resolution
    const sizedSvg = svgText.replace(/<svg\b([^>]*)>/i, (_m, attrs: string) => {
      const stripped = attrs
        .replace(/\bwidth\s*=\s*["'][^"']*["']/gi, '')
        .replace(/\bheight\s*=\s*["'][^"']*["']/gi, '');
      return `<svg${stripped} width="${width}" height="${height}">`;
    });

    const blob = new Blob([sizedSvg], { type: 'image/svg+xml;charset=utf-8' });
    const objectUrl = URL.createObjectURL(blob);

    try {
      const img = await loadImage(objectUrl);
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

      const prepared = extractLineArtFromRaster(rasterCanvas, width, height);
      storeCachedLineArt(cacheKey, prepared);
      return prepared;
    } finally {
      URL.revokeObjectURL(objectUrl);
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
  return lum <= 68 && chroma <= 28;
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

  let darkStrokeCount = 0;
  const strokeScan = /(?:stroke\s*=\s*["']([^"']+)["']|stroke\s*:\s*([^;"'\s}]+))/gi;
  while ((m = strokeScan.exec(out)) !== null) {
    const rgb = parseColorStringToRgb(m[1] || m[2] || '');
    if (!rgb) continue;
    if (rgbLuminance(rgb[0], rgb[1], rgb[2]) < 105) {
      darkStrokeCount++;
    }
  }

  const hasExistingOutlines = darkInkCount > 0 || darkStrokeCount > 0;
  const fallbackStrokeWidth = Math.max(1, Math.min(4, Math.max(rawW, rawH) / 140)).toFixed(2);

  const normalizeFillColor = (raw: string): string => {
    const low = raw.trim().toLowerCase();
    if (low === 'none' || low === 'transparent') return low;
    if (low.startsWith('url(')) return '#FFFFFF';
    const rgb = parseColorStringToRgb(low);
    if (!rgb) return '#FFFFFF';
    if (isDarkInkRgb(rgb[0], rgb[1], rgb[2])) return '#18181B';
    return '#FFFFFF';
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

  // Rewrite fill/stroke attributes and inline style declarations across vector elements
  out = out.replace(
    /<(g|path|ellipse|circle|rect|polygon|polyline)\b([^>]*?)(\/?)>/gi,
    (_full, tag: string, attrs: string, selfClose: string) => {
      let updated = attrs;
      let hadColoredFill = false;

      updated = updated.replace(/\bfill\s*=\s*["']([^"']+)["']/gi, (_m, val: string) => {
        const next = normalizeFillColor(val);
        if (next === '#FFFFFF' && val.trim().toLowerCase() !== '#ffffff' && val.trim().toLowerCase() !== '#fff') {
          hadColoredFill = true;
        }
        return `fill="${next}"`;
      });

      updated = updated.replace(/\bstroke\s*=\s*["']([^"']+)["']/gi, (_m, val: string) => {
        return `stroke="${normalizeStrokeColor(val)}"`;
      });

      updated = updated.replace(/\bstyle\s*=\s*["']([^"']+)["']/gi, (_m, styleText: string) => {
        const nextStyle = styleText
          .replace(/(\bfill\s*:\s*)([^;]+)/gi, (_sm, prefix: string, val: string) => {
            const next = normalizeFillColor(val);
            if (next === '#FFFFFF') hadColoredFill = true;
            return `${prefix}${next}`;
          })
          .replace(/(\bstroke\s*:\s*)([^;]+)/gi, (_sm, prefix: string, val: string) => {
            return `${prefix}${normalizeStrokeColor(val)}`;
          });
        return `style="${nextStyle}"`;
      });

      // Pure flat-color SVG with no outlines at all: outline each converted colored shape
      if (!hasExistingOutlines && hadColoredFill && tag.toLowerCase() !== 'g' && !/\bstroke\s*=/i.test(updated)) {
        updated += ` stroke="#18181B" stroke-width="${fallbackStrokeWidth}" stroke-linejoin="round" stroke-linecap="round"`;
      }

      return `<${tag}${updated}${selfClose}>`;
    },
  );

  return { svg: out, suggestedColors, converted: true };
}

/**
 * Extracts a vivid palette from RGBA pixel data (used for colored PNG/JPEG imports).
 */
export function extractPaletteFromRgba(data: Uint8ClampedArray, maxColors = 6): string[] {
  const buckets = new Map<string, { rSum: number; gSum: number; bSum: number; count: number; satSum: number }>();
  const stride = Math.max(1, Math.floor(data.length / (4 * 36000)));

  for (let p = 0; p < data.length; p += 4 * stride) {
    const a = data[p + 3];
    if (a < 180) continue;
    const r = data[p];
    const g = data[p + 1];
    const b = data[p + 2];
    const lum = rgbLuminance(r, g, b);
    const sat = rgbSaturation(r, g, b);
    if (lum > 240 || lum < 36 || sat < 0.2) continue;

    // 4-bit quantization per channel to cluster flat color regions cleanly
    const key = `${r >> 4},${g >> 4},${b >> 4}`;
    const prev = buckets.get(key);
    if (prev) {
      prev.rSum += r;
      prev.gSum += g;
      prev.bSum += b;
      prev.count++;
      prev.satSum += sat;
    } else {
      buckets.set(key, { rSum: r, gSum: g, bSum: b, count: 1, satSum: sat });
    }
  }

  const entries = Array.from(buckets.values()).map((b) => ({
    rgb: [b.rSum / b.count, b.gSum / b.count, b.bSum / b.count] as [number, number, number],
    weight: b.count * (1 + (b.satSum / b.count) * 1.6),
  }));

  return pickDistinctPalette(entries, maxColors);
}

/**
 * Converts a decoded raster image (black-and-white scan OR colored illustration/sprite PNG/JPG/WebP)
 * into a crisp black-and-white coloring page wrapped in an inline SVG, plus extracted palette colors.
 */
function convertRasterImageToLineArtSvg(
  img: HTMLImageElement,
  cropRect?: { left: number; top: number; right: number; bottom: number },
): {
  svg: string;
  suggestedColors: string[];
} {
  const fullW = Math.max(1, img.naturalWidth || 800);
  const fullH = Math.max(1, img.naturalHeight || 800);
  const sx = cropRect ? Math.round(fullW * cropRect.left) : 0;
  const sy = cropRect ? Math.round(fullH * cropRect.top) : 0;
  const sw = cropRect ? Math.max(1, Math.round(fullW * (cropRect.right - cropRect.left))) : fullW;
  const sh = cropRect ? Math.max(1, Math.round(fullH * (cropRect.bottom - cropRect.top))) : fullH;
  const maxNat = Math.max(sw, sh);

  // Upscale tiny pixel sprites (e.g. 96x96 PokéAPI sprites) so outlines trace smoothly on canvas
  const targetMax = maxNat < 280 ? 720 : Math.min(1200, maxNat);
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
  const suggestedColors = extractPaletteFromRgba(rawData, 6);

  // Determine whether this image is a colored illustration/sprite vs. a B&W line-art scan
  let opaqueCount = 0;
  let chromaticCount = 0;
  for (let i = 0; i < rawData.length; i += 16) {
    if (rawData[i + 3] < 128) continue;
    opaqueCount++;
    const r = rawData[i];
    const g = rawData[i + 1];
    const b = rawData[i + 2];
    const lum = rgbLuminance(r, g, b);
    const sat = rgbSaturation(r, g, b);
    if (sat > 0.22 && lum > 40 && lum < 238) {
      chromaticCount++;
    }
  }
  const isColoredImage = opaqueCount > 0 && chromaticCount / opaqueCount > 0.04;

  const outCanvas = document.createElement('canvas');
  outCanvas.width = w;
  outCanvas.height = h;
  const outCtx = outCanvas.getContext('2d', { willReadFrequently: true });
  if (!outCtx) throw new Error('Canvas unavailable');

  const outImg = outCtx.createImageData(w, h);
  const dst = outImg.data;

  if (!isColoredImage) {
    // Classic high-contrast B&W scan normalization
    for (let i = 0; i < rawData.length; i += 4) {
      const a = rawData[i + 3] / 255;
      const r = rawData[i] * a + 255 * (1 - a);
      const g = rawData[i + 1] * a + 255 * (1 - a);
      const b = rawData[i + 2] * a + 255 * (1 - a);
      const lum = rgbLuminance(r, g, b);
      const v = lum < 175 ? Math.max(24, Math.round(lum * 0.45)) : 255;
      dst[i] = v;
      dst[i + 1] = v;
      dst[i + 2] = v;
      dst[i + 3] = 255;
    }
  } else {
    // Colored illustration / sprite -> extract dark ink + color-region edges + alpha silhouette
    const total = w * h;
    const compR = new Uint8Array(total);
    const compG = new Uint8Array(total);
    const compB = new Uint8Array(total);
    const compA = new Uint8Array(total);
    const lumArr = new Float32Array(total);

    for (let p = 0, i = 0; p < total; p++, i += 4) {
      const a = rawData[i + 3];
      compA[p] = a;
      const af = a / 255;
      const r = Math.round(rawData[i] * af + 255 * (1 - af));
      const g = Math.round(rawData[i + 1] * af + 255 * (1 - af));
      const b = Math.round(rawData[i + 2] * af + 255 * (1 - af));
      compR[p] = r;
      compG[p] = g;
      compB[p] = b;
      lumArr[p] = rgbLuminance(r, g, b);
    }

    // Slight box blur on color channels reduces JPEG/upscale noise before Sobel edge detection
    const edgeMask = new Uint8Array(total);
    const step = maxNat < 280 ? 2 : 1;

    for (let y = step; y < h - step; y++) {
      const row = y * w;
      const rowUp = (y - step) * w;
      const rowDn = (y + step) * w;

      for (let x = step; x < w - step; x++) {
        const idx = row + x;
        const a = compA[idx];
        const lum = lumArr[idx];

        // 1. Existing dark ink outlines inside colored art/sprites (prevents hollow double-lines)
        if (a > 120 && (isDarkInkRgb(compR[idx], compG[idx], compB[idx]) || (lum < 82 && rgbChroma(compR[idx], compG[idx], compB[idx]) < 34))) {
          edgeMask[idx] = 255;
          continue;
        }

        // 2. Alpha silhouette edge (for transparent PNG sprites)
        if (a > 128) {
          const minNeighborA = Math.min(
            compA[rowUp + x],
            compA[rowDn + x],
            compA[idx - step],
            compA[idx + step],
          );
          if (minNeighborA < 80) {
            edgeMask[idx] = 255;
            continue;
          }
        }

        // 3. Color-region Sobel gradient across R, G, B channels
        const gxR =
          -compR[rowUp + x - step] +
          compR[rowUp + x + step] -
          2 * compR[idx - step] +
          2 * compR[idx + step] -
          compR[rowDn + x - step] +
          compR[rowDn + x + step];
        const gyR =
          -compR[rowUp + x - step] -
          2 * compR[rowUp + x] -
          compR[rowUp + x + step] +
          compR[rowDn + x - step] +
          2 * compR[rowDn + x] +
          compR[rowDn + x + step];

        const gxG =
          -compG[rowUp + x - step] +
          compG[rowUp + x + step] -
          2 * compG[idx - step] +
          2 * compG[idx + step] -
          compG[rowDn + x - step] +
          compG[rowDn + x + step];
        const gyG =
          -compG[rowUp + x - step] -
          2 * compG[rowUp + x] -
          compG[rowUp + x + step] +
          compG[rowDn + x - step] +
          2 * compG[rowDn + x] +
          compG[rowDn + x + step];

        const gxB =
          -compB[rowUp + x - step] +
          compB[rowUp + x + step] -
          2 * compB[idx - step] +
          2 * compB[idx + step] -
          compB[rowDn + x - step] +
          compB[rowDn + x + step];
        const gyB =
          -compB[rowUp + x - step] -
          2 * compB[rowUp + x] -
          compB[rowUp + x + step] +
          compB[rowDn + x - step] +
          2 * compB[rowDn + x] +
          compB[rowDn + x + step];

        const mag = Math.max(
          Math.hypot(gxR, gyR),
          Math.hypot(gxG, gyG),
          Math.hypot(gxB, gyB),
        );

        if (mag > 145) {
          edgeMask[idx] = Math.min(255, Math.round((mag - 120) * 2.2));
        }
      }
    }

    // Light 1px dilation so thin 1px edges form solid closed flood-fill walls
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const idx = row + x;
        let strength = edgeMask[idx];
        if (strength < 255) {
          if (x > 0 && edgeMask[idx - 1] > 180) strength = Math.max(strength, 210);
          else if (x + 1 < w && edgeMask[idx + 1] > 180) strength = Math.max(strength, 210);
          else if (y > 0 && edgeMask[idx - w] > 180) strength = Math.max(strength, 210);
          else if (y + 1 < h && edgeMask[idx + w] > 180) strength = Math.max(strength, 210);
        }

        const i = idx * 4;
        if (strength > 110) {
          const ink = Math.max(24, Math.round(255 - (strength / 255) * 231));
          dst[i] = ink;
          dst[i + 1] = ink;
          dst[i + 2] = ink;
          dst[i + 3] = 255;
        } else {
          dst[i] = 255;
          dst[i + 1] = 255;
          dst[i + 2] = 255;
          dst[i + 3] = 255;
        }
      }
    }
  }

  outCtx.putImageData(outImg, 0, 0);
  const bwPng = outCanvas.toDataURL('image/png');
  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><image href="${bwPng}" width="${w}" height="${h}" /></svg>`,
    suggestedColors,
  };
}

/**
 * Converts a remote image URL (SVG or PNG/JPG/WebP) from a custom GitHub pack
 * into clean black-and-white coloring line art + extracted color palette.
 */
export async function fetchRemoteSheetAsLineArt(url: string): Promise<{
  svg: string;
  suggestedColors: string[];
}> {
  const res = await fetch(url);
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
    // Automatically crop the illustration window on Pokemon TCG card images so card text is excluded
    const isTcgCard = /(?:^|\.)pokemontcg\.io$/i.test(new URL(url).hostname);
    const crop = isTcgCard ? { left: 0.088, top: 0.128, right: 0.912, bottom: 0.474 } : undefined;
    return convertRasterImageToLineArtSvg(img, crop);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Converts an uploaded local file (SVG, PNG, JPEG, or WebP) into a clean inline SVG
 * coloring sheet and extracts a suggested color palette when the source is colored.
 */
export async function convertUploadedFileToLineArt(file: File): Promise<{
  svg: string;
  suggestedColors: string[];
}> {
  if (file.type === 'image/svg+xml' || file.name.toLowerCase().endsWith('.svg')) {
    const rawSvg = await file.text();
    const { svg, suggestedColors } = convertColoredSvgToLineArt(rawSvg);
    return { svg, suggestedColors };
  }

  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Could not read file'));
    reader.readAsDataURL(file);
  });

  const img = await loadImage(dataUrl);
  return convertRasterImageToLineArtSvg(img);
}

/**
 * Converts an uploaded raster or SVG image into a clean inline SVG coloring page
 * so custom coloring pages can be saved inside the protobuf SavedArtwork message.
 */
export async function convertUploadedFileToSvg(file: File): Promise<string> {
  const { svg } = await convertUploadedFileToLineArt(file);
  return svg;
}
