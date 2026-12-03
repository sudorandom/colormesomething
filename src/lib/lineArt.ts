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

/**
 * Converts an uploaded raster image (PNG/JPEG/WebP) into a clean inline SVG data wrapper
 * so custom coloring pages can be saved inside the protobuf SavedArtwork message.
 */
export async function convertUploadedFileToSvg(file: File): Promise<string> {
  if (file.type === 'image/svg+xml' || file.name.toLowerCase().endsWith('.svg')) {
    return file.text();
  }

  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Could not read file'));
    reader.readAsDataURL(file);
  });

  const img = await loadImage(dataUrl);
  const maxSide = 1200;
  const scale = Math.min(1, maxSide / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
  const w = Math.max(1, Math.round((img.naturalWidth || 800) * scale));
  const h = Math.max(1, Math.round((img.naturalHeight || 800) * scale));

  // Normalize contrast into crisp B&W PNG data URL embedded in an SVG container
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas unavailable');

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);

  const imgData = ctx.getImageData(0, 0, w, h);
  const d = imgData.data;
  for (let i = 0; i < d.length; i += 4) {
    const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    const v = lum < 170 ? Math.max(0, Math.round(lum * 0.45)) : 255;
    d[i] = v;
    d[i + 1] = v;
    d[i + 2] = v;
    d[i + 3] = 255;
  }
  ctx.putImageData(imgData, 0, 0);

  const bwPng = canvas.toDataURL('image/png');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}"><image href="${bwPng}" width="${w}" height="${h}" /></svg>`;
}
