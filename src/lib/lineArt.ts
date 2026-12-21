import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import { SheetLayerSchema, type SheetLayer } from '../gen/coloring/v1/artwork_pb';
import { getSheetById, isBlankSheetId, type CardCropPreset } from '../types/sheets';
import {
  computeCanonicalSheetDimensions,
  computeSheetLayerFingerprint,
  decodeSheetLayerBytes,
  decodeSheetLayerFromBase64,
  isCompiledSheetUrl,
  isNonEmptySheetLayer,
  PB_BASE64_SRC_PREFIX,
  renderSheetLayerToCanvas,
  renderSheetLayerToSvg,
  vectorizeCanvasToSheetLayer,
} from './sheetLayer';
import {
  isSheetLayerWorkerSupported,
  rasterizeSheetLayerOffMainThread,
} from './sheetLayerWorkerClient';
import { translate } from './i18n';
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
  extractBaseLineArtMaskOffMainThread,
  isImportAbortError,
  vectorizeRasterOffMainThread,
} from './lineArtVectorizeWorkerClient';
import {
  applyPostMaskTuning,
  classifyRasterForAuto,
  extractPaletteFromRgba,
  extractTunedLineArtMask,
  isShadedOrColoredRaster,
  type AutoDetectedKind,
  type VectorizeStage,
  type VectorizeTuning,
} from './rasterLineArtCore';
import {
  canvasToPngBlob,
  computeLineArtSourceFingerprint,
  decodePngBlobToDrawable,
  deleteCachedLineArtRecord,
  fnv1a32,
  readCachedLineArt,
  writeCachedLineArt,
} from './renderCache';
import {
  convertColoredSvgToLineArt,
  extractPaletteFromSvg,
  parseSvgAspectRatio,
} from './svgLineArt';
import {
  applyTraceGuideStrokeDelta,
  computeTraceGuideSdf,
  getAdjustedTraceGuideCanvas,
  type TraceGuideSdf,
} from './traceGuideSdf';

export {
  applyTraceGuideStrokeDelta,
  computeTraceGuideSdf,
  convertColoredSvgToLineArt,
  createImportAbortError,
  extractPaletteFromRgba,
  extractPaletteFromSvg,
  getAdjustedTraceGuideCanvas,
  isImportAbortError,
  isShadedOrColoredRaster,
  type TraceGuideSdf,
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
  /** Native protobuf representation of the base coloring sheet */
  baseSheet?: SheetLayer;
  /** Legacy canonical SVG markup of the base line-art sheet (read-only fallback) */
  sourceSvg?: string;
}

const CANONICAL_MAX_DIM = 1200;
const MAX_CACHED_SHEETS = 16;
const SHEET_FETCH_TIMEOUT_MS = 15_000;
const IMAGE_LOAD_TIMEOUT_MS = 12_000;
const IMAGE_DECODE_TIMEOUT_MS = 1500;
const SVG_IMAGE_DECODE_TIMEOUT_MS = 450;
const LARGE_SVG_IMAGE_DECODE_TIMEOUT_MS = 1500;
const LARGE_SVG_THRESHOLD_CHARS = 64_000;
const INLINE_DATA_URL_SVG_MAX_CHARS = 262_144;
const preparedCache = new Map<
  string,
  { promise: Promise<PreparedLineArt>; sourceFingerprint: string }
>();
const resolvedCache = new Map<
  string,
  { art: PreparedLineArt; sourceFingerprint: string }
>();
const svgTextCache = new Map<string, string>();
const sheetLayerCache = new Map<string, SheetLayer>();
const materializedTraceGuides = new WeakMap<PreparedLineArt, HTMLCanvasElement>();

/**
 * Evicts in-memory line-art and SVG text caches without zeroing canvases currently held by
 * an active ArtworkEngine, so future sheet opens re-rasterize cleanly from source.
 */
export function clearLineArtMemoryCache(): void {
  preparedCache.clear();
  resolvedCache.clear();
  svgTextCache.clear();
  sheetLayerCache.clear();
}

export interface LineArtSourceSpec {
  svgUrl?: string;
  inlineSvg?: string;
  fallbackInlineSvg?: string;
  baseSheet?: SheetLayer;
  fallbackBaseSheet?: SheetLayer;
  blank?: boolean;
  cropPreset?: CardCropPreset;
}

/**
 * Produces one canonical cache key and source descriptor shared by the live canvas,
 * My Book thumbnails, background PNG migration, and SVG/PNG export.
 */
export function resolveLineArtCacheSpec(params: {
  sheetId: string;
  baseSheet?: SheetLayer;
  sheetBaseSheet?: SheetLayer;
  customSheetSvg?: string;
  sheetSvgUrl?: string;
  sheetInlineSvg?: string;
  cropPreset?: CardCropPreset;
  traceMode?: boolean;
}): {
  cacheKey: string;
  isBlankPage: boolean;
  source: LineArtSourceSpec;
} {
  const effectiveBaseSheet = isNonEmptySheetLayer(params.baseSheet)
    ? params.baseSheet
    : isNonEmptySheetLayer(params.sheetBaseSheet)
      ? params.sheetBaseSheet
      : params.sheetSvgUrl?.startsWith(PB_BASE64_SRC_PREFIX)
        ? decodeSheetLayerFromBase64(params.sheetSvgUrl.slice(PB_BASE64_SRC_PREFIX.length)) ?? undefined
        : undefined;
  const hasBaseSheet = isNonEmptySheetLayer(effectiveBaseSheet);
  const isBlankPage =
    !hasBaseSheet && !params.customSheetSvg && !params.sheetInlineSvg && isBlankSheetId(params.sheetId);
  if (isBlankPage) {
    return {
      cacheKey: 'sheet:blank',
      isBlankPage: true,
      source: { blank: true },
    };
  }
  const isKnownCatalogSheet = Boolean(
    params.sheetSvgUrl && getSheetById(params.sheetId, { includeScheduled: true }),
  );
  if (isKnownCatalogSheet && params.sheetSvgUrl) {
    return {
      cacheKey: `sheet:${params.sheetId}`,
      isBlankPage: false,
      source: {
        svgUrl: params.sheetSvgUrl,
        fallbackBaseSheet: hasBaseSheet ? effectiveBaseSheet : undefined,
        fallbackInlineSvg: params.customSheetSvg || undefined,
        cropPreset: params.cropPreset,
      },
    };
  }
  if (hasBaseSheet) {
    return {
      cacheKey: `sheet-pb:${computeSheetLayerFingerprint(effectiveBaseSheet!)}`,
      isBlankPage: false,
      source: {
        baseSheet: effectiveBaseSheet,
        cropPreset: params.cropPreset,
      },
    };
  }
  const inlineSvg = params.customSheetSvg || params.sheetInlineSvg;
  if (inlineSvg) {
    return {
      cacheKey: `custom:${fnv1a32(inlineSvg)}:${inlineSvg.length}`,
      isBlankPage: false,
      source: {
        inlineSvg,
        cropPreset: params.cropPreset,
      },
    };
  }
  // Orphaned trace-mode drawing whose template was removed: render user's strokes
  // cleanly on a blank canvas instead of failing with "sheet unavailable".
  if (!params.sheetSvgUrl && params.traceMode) {
    return {
      cacheKey: 'sheet:blank',
      isBlankPage: false,
      source: { blank: true },
    };
  }
  return {
    cacheKey: `sheet:${params.sheetId}`,
    isBlankPage: false,
    source: {
      svgUrl: params.sheetSvgUrl,
      cropPreset: params.cropPreset,
    },
  };
}

function buildTraceGuideFromOverlay(
  lineOverlayCanvas: HTMLCanvasElement,
  width: number,
  height: number,
): HTMLCanvasElement {
  const traceGuideCanvas = document.createElement('canvas');
  traceGuideCanvas.width = width;
  traceGuideCanvas.height = height;
  const guideCtx = traceGuideCanvas.getContext('2d');
  if (guideCtx && lineOverlayCanvas.width > 0 && lineOverlayCanvas.height > 0) {
    guideCtx.drawImage(lineOverlayCanvas, 0, 0, width, height);
    // Tint identical line-art alpha mask to non-photo animator blue (#2563EB) on GPU
    guideCtx.globalCompositeOperation = 'source-in';
    guideCtx.fillStyle = '#2563EB';
    guideCtx.fillRect(0, 0, width, height);
    guideCtx.globalCompositeOperation = 'source-over';
  }
  return traceGuideCanvas;
}

function createPreparedLineArt(params: {
  width: number;
  height: number;
  lineOverlayCanvas: HTMLCanvasElement;
  boundaryMask: Uint8Array;
  baseSheet?: SheetLayer;
  lazyPbBytes?: Uint8Array;
  lazyPbUrl?: string;
  sourceSvg?: string;
}): PreparedLineArt {
  const art = {
    width: params.width,
    height: params.height,
    lineOverlayCanvas: params.lineOverlayCanvas,
    boundaryMask: params.boundaryMask,
    sourceSvg: params.sourceSvg,
  } as PreparedLineArt;

  if (params.baseSheet || !params.lazyPbBytes) {
    art.baseSheet = params.baseSheet;
  } else {
    let decodedLayer: SheetLayer | undefined;
    let rawBytes: Uint8Array | undefined = params.lazyPbBytes;
    const pbUrl = params.lazyPbUrl;
    Object.defineProperty(art, 'baseSheet', {
      enumerable: true,
      configurable: true,
      get(): SheetLayer | undefined {
        if (!decodedLayer && rawBytes) {
          try {
            decodedLayer = fromBinary(SheetLayerSchema, rawBytes);
            if (pbUrl && isNonEmptySheetLayer(decodedLayer)) {
              storeSheetLayerCache(pbUrl, decodedLayer);
            }
          } catch {
            decodedLayer = undefined;
          }
          rawBytes = undefined;
        }
        return decodedLayer;
      },
      set(next: SheetLayer | undefined) {
        decodedLayer = next;
        rawBytes = undefined;
      },
    });
  }

  Object.defineProperty(art, 'traceGuideCanvas', {
    enumerable: true,
    configurable: true,
    get(): HTMLCanvasElement {
      let guide = materializedTraceGuides.get(art);
      if (!guide) {
        guide = buildTraceGuideFromOverlay(art.lineOverlayCanvas, art.width, art.height);
        materializedTraceGuides.set(art, guide);
      }
      return guide;
    },
  });

  return art;
}

// Intentionally let GC reclaim detached canvases once callers release references rather than
// zeroing `width`/`height` on LRU eviction while ColoringCanvas or ArtworkEngine still uses them.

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
      throw new Error(
        translate('importStudio.errorSheetTimeout', { seconds: Math.round(timeoutMs / 1000) }),
      );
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

function storeSheetLayerCache(key: string, layer: SheetLayer): void {
  if (sheetLayerCache.has(key)) {
    sheetLayerCache.delete(key);
  }
  sheetLayerCache.set(key, layer);
  while (sheetLayerCache.size > MAX_CACHED_SHEETS * 2) {
    const oldest = sheetLayerCache.keys().next().value;
    if (!oldest) break;
    sheetLayerCache.delete(oldest);
  }
}

/**
 * Fetches and decodes a precompiled protobuf `.pb` base sheet.
 */
export async function resolveSheetLayer(pbUrl: string): Promise<SheetLayer> {
  const cached = sheetLayerCache.get(pbUrl);
  if (cached) return cached;

  const res = await fetchWithTimeout(pbUrl);
  if (!res.ok) {
    throw new Error(translate('importStudio.errorSheetLoadStatus', { status: res.status }));
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  const layer = await decodeSheetLayerBytes(bytes);
  storeSheetLayerCache(pbUrl, layer);
  return layer;
}

/**
 * Ensures a `PreparedLineArt` has a native protobuf `SheetLayer`, vectorizing its
 * `lineOverlayCanvas` lazily if it came from a legacy or remote SVG source.
 */
export function ensurePreparedBaseSheet(prepared: PreparedLineArt, sheetId?: string): SheetLayer {
  if (isNonEmptySheetLayer(prepared.baseSheet)) {
    if (sheetId && !prepared.baseSheet.sheetId) {
      prepared.baseSheet = create(SheetLayerSchema, { ...prepared.baseSheet, sheetId });
    }
    return prepared.baseSheet;
  }
  const layer = vectorizeCanvasToSheetLayer(prepared.lineOverlayCanvas);
  if (sheetId) {
    layer.sheetId = sheetId;
  }
  prepared.baseSheet = layer;
  return layer;
}

/**
 * Converts an SVG string (from a user upload or legacy template) into a native protobuf `SheetLayer`.
 */
export async function convertSvgTextToSheetLayer(
  svgText: string,
  sheetId?: string,
): Promise<SheetLayer> {
  const key = `convert-svg:${fnv1a32(svgText)}:${svgText.length}`;
  const prepared = await prepareLineArt(key, { inlineSvg: svgText });
  return ensurePreparedBaseSheet(prepared, sheetId);
}

/**
 * Deterministically renders a native protobuf `SheetLayer` into a `PreparedLineArt`
 * using pure Canvas2D (no SVG decoding or browser SVG renderer quirks).
 */
export function prepareLineArtFromSheetLayer(sheetLayer: SheetLayer): PreparedLineArt {
  const { width, height } = computeCanonicalSheetDimensions(
    sheetLayer.width,
    sheetLayer.height,
    CANONICAL_MAX_DIM,
  );

  const lineOverlayCanvas = document.createElement('canvas');
  lineOverlayCanvas.width = width;
  lineOverlayCanvas.height = height;
  const lineCtx = getSrgb2dContext(lineOverlayCanvas, true);
  if (!lineCtx) throw new Error('2D canvas context unavailable');

  renderSheetLayerToCanvas(sheetLayer, lineCtx, width, height);

  const rgba = lineCtx.getImageData(0, 0, width, height).data;
  const boundaryMask = new Uint8Array(width * height);
  for (let p = 0, i = 3; p < boundaryMask.length; p++, i += 4) {
    if (rgba[i] >= 128) {
      boundaryMask[p] = 1;
    }
  }

  return createPreparedLineArt({
    width,
    height,
    lineOverlayCanvas,
    boundaryMask,
    baseSheet: sheetLayer,
  });
}

async function prepareLineArtFromCompiledBytesAsync(
  bytes: Uint8Array,
  options?: { baseSheet?: SheetLayer; pbUrl?: string },
): Promise<PreparedLineArt> {
  if (typeof document !== 'undefined' && isSheetLayerWorkerSupported()) {
    const workerResult = await rasterizeSheetLayerOffMainThread(bytes, CANONICAL_MAX_DIM);
    if (workerResult) {
      try {
        const lineOverlayCanvas = document.createElement('canvas');
        lineOverlayCanvas.width = workerResult.width;
        lineOverlayCanvas.height = workerResult.height;
        // Keep lineOverlayCanvas GPU-accelerated (no willReadFrequently) so blitting to the live canvas is <0.5ms
        const lineCtx = getSrgb2dContext(lineOverlayCanvas, false);
        if (lineCtx) {
          lineCtx.drawImage(workerResult.bitmap, 0, 0, workerResult.width, workerResult.height);
          return createPreparedLineArt({
            width: workerResult.width,
            height: workerResult.height,
            lineOverlayCanvas,
            boundaryMask: workerResult.boundaryMask,
            baseSheet: options?.baseSheet,
            lazyPbBytes: options?.baseSheet ? undefined : workerResult.pbBytes,
            lazyPbUrl: options?.pbUrl,
          });
        }
      } finally {
        workerResult.bitmap.close();
      }
    }
  }

  const layer = options?.baseSheet ?? (await decodeSheetLayerBytes(bytes));
  if (options?.pbUrl && isNonEmptySheetLayer(layer)) {
    storeSheetLayerCache(options.pbUrl, layer);
  }
  return prepareLineArtFromSheetLayer(layer);
}

async function prepareLineArtFromSheetLayerAsync(
  sheetLayer: SheetLayer,
): Promise<PreparedLineArt> {
  if (typeof document !== 'undefined' && isSheetLayerWorkerSupported()) {
    const rawPbBytes = toBinary(SheetLayerSchema, sheetLayer);
    return prepareLineArtFromCompiledBytesAsync(rawPbBytes, { baseSheet: sheetLayer });
  }
  return prepareLineArtFromSheetLayer(sheetLayer);
}

/**
 * Fires a low-friction off-main-thread warm-up of a local sheet's line art (e.g. on pointerdown
 * or when opening TemplateChoiceDialog) so clicking into the canvas hits the in-memory cache.
 */
export function prefetchLineArt(spec: {
  cacheKey: string;
  source: LineArtSourceSpec;
}): void {
  if (spec.source.blank) return;
  // Never prefetch arbitrary remote HTTP raster URLs eagerly on hover/pointerdown
  if (
    spec.source.svgUrl &&
    !isCompiledSheetUrl(spec.source.svgUrl) &&
    /^https?:\/\//i.test(spec.source.svgUrl)
  ) {
    return;
  }
  const sourceFingerprint = computeLineArtSourceFingerprint(spec.source);
  if (getCachedLineArt(spec.cacheKey, sourceFingerprint)) return;
  const existing = preparedCache.get(spec.cacheKey);
  if (existing && existing.sourceFingerprint === sourceFingerprint) return;
  void prepareLineArt(spec.cacheKey, spec.source).catch(() => {
    // Best-effort prefetch
  });
}

export async function resolveSheetSvgText(
  svgUrl: string,
  cropPreset?: CardCropPreset,
): Promise<string> {
  const key = `${svgUrl}::${cropPreset ?? ''}`;
  const cached = svgTextCache.get(key);
  if (cached) return cached;

  let svgText: string;
  if (isCompiledSheetUrl(svgUrl)) {
    const layer = await resolveSheetLayer(svgUrl);
    svgText = renderSheetLayerToSvg(layer, { includeWhiteBackground: true });
  } else if (/^https?:\/\//i.test(svgUrl) || /^data:image\/(?!svg\+xml)/i.test(svgUrl)) {
    const remote = await fetchRemoteSheetAsLineArt(svgUrl, cropPreset);
    svgText = remote.svg;
  } else {
    const res = await fetchWithTimeout(svgUrl);
    if (!res.ok) {
      throw new Error(translate('importStudio.errorSheetLoadStatus', { status: res.status }));
    }
    const rawSvg = await res.text();
    const { svg, converted } = convertColoredSvgToLineArt(rawSvg);
    svgText = converted ? svg : rawSvg;
  }
  storeSvgTextCache(key, svgText);
  return svgText;
}

export function getCachedLineArt(
  cacheKey: string,
  expectedSourceFingerprint?: string,
): PreparedLineArt | undefined {
  const hit = resolvedCache.get(cacheKey);
  if (!hit) return undefined;
  if (expectedSourceFingerprint && hit.sourceFingerprint !== expectedSourceFingerprint) {
    return undefined;
  }
  if (hit.art.lineOverlayCanvas.width <= 0 || hit.art.lineOverlayCanvas.height <= 0) {
    resolvedCache.delete(cacheKey);
    preparedCache.delete(cacheKey);
    return undefined;
  }
  // Refresh LRU order
  resolvedCache.delete(cacheKey);
  resolvedCache.set(cacheKey, hit);
  return hit.art;
}

export function clearCachedLineArt(cacheKey: string): void {
  preparedCache.delete(cacheKey);
  resolvedCache.delete(cacheKey);
  void deleteCachedLineArtRecord(cacheKey);
}

function getSrgb2dContext(
  canvas: HTMLCanvasElement,
  willReadFrequently = false,
): CanvasRenderingContext2D | null {
  try {
    const ctx = canvas.getContext('2d', {
      ...(willReadFrequently ? { willReadFrequently: true } : {}),
      colorSpace: 'srgb',
    });
    if (ctx) return ctx;
  } catch {
    // Older browsers that reject colorSpace option fall back below
  }
  return willReadFrequently
    ? canvas.getContext('2d', { willReadFrequently: true })
    : canvas.getContext('2d');
}

export function prepareSvgForImageLoad(svgText: string, width: number, height: number): string {
  const { w: rawW, h: rawH } = parseSvgAspectRatio(svgText);
  return svgText.replace(/<svg\b([^>]*)>/i, (_m, attrs: string) => {
    const hasViewBox = /(?:^|\s)viewBox\s*=/i.test(attrs);
    const hasRootWidth = /(?:^|\s)width\s*=\s*["']\s*[0-9.]+(?:\s*(?:px|in|cm|mm|pt|pc))?\s*["']/i.test(attrs);
    const hasRootHeight = /(?:^|\s)height\s*=\s*["']\s*[0-9.]+(?:\s*(?:px|in|cm|mm|pt|pc))?\s*["']/i.test(attrs);
    const stripped = attrs
      .replace(/(^|\s)width\s*=\s*["'][^"']*["']/gi, '')
      .replace(/(^|\s)height\s*=\s*["'][^"']*["']/gi, '')
      .replace(/(^|\s)preserveAspectRatio\s*=\s*["'][^"']*["']/gi, '');
    const xmlnsAttr = /(?:^|\s)xmlns\s*=/i.test(stripped)
      ? ''
      : ' xmlns="http://www.w3.org/2000/svg"';
    const synthesizedViewBox =
      !hasViewBox && hasRootWidth && hasRootHeight && rawW > 0 && rawH > 0
        ? ` viewBox="0 0 ${rawW} ${rawH}"`
        : '';
    // Force preserveAspectRatio="none" so Gecko/Firefox maps the viewBox linearly into the
    // uniformly-padded drawImage rect (width - 2*pad, height - 2*pad) just like Blink and WebKit,
    // instead of letterboxing non-square sheets and shifting flood-fill/clip coordinates.
    return `<svg${stripped}${xmlnsAttr}${synthesizedViewBox} width="${width}" height="${height}" preserveAspectRatio="none">`;
  });
}

function storeCachedLineArt(
  cacheKey: string,
  prepared: PreparedLineArt,
  sourceFingerprint: string,
): void {
  resolvedCache.delete(cacheKey);
  resolvedCache.set(cacheKey, { art: prepared, sourceFingerprint });
  // Keep in-memory LRU bounded without mutating canvases still held by active engines
  while (resolvedCache.size > MAX_CACHED_SHEETS) {
    const oldestKey = resolvedCache.keys().next().value;
    if (!oldestKey) break;
    resolvedCache.delete(oldestKey);
    preparedCache.delete(oldestKey);
  }
}

async function loadImage(
  src: string,
  timeoutMs = IMAGE_LOAD_TIMEOUT_MS,
  signal?: AbortSignal,
  decodeTimeoutMs = IMAGE_DECODE_TIMEOUT_MS,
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
  // but cap decode() tightly so mobile WebKit never stalls on blob:/data: SVGs.
  if (typeof img.decode === 'function' && decodeTimeoutMs > 0) {
    let decodeTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        img.decode(),
        new Promise<void>((resolve) => {
          decodeTimer = setTimeout(resolve, decodeTimeoutMs);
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
  const rCtx = getSrgb2dContext(rasterCanvas, true);
  if (!rCtx) throw new Error('2D canvas context unavailable');

  const srcData = rCtx.getImageData(0, 0, width, height).data;

  const lineOverlayCanvas = document.createElement('canvas');
  lineOverlayCanvas.width = width;
  lineOverlayCanvas.height = height;
  const lineCtx = getSrgb2dContext(lineOverlayCanvas);
  if (!lineCtx) throw new Error('2D canvas context unavailable');

  const overlayImage = lineCtx.createImageData(width, height);
  const dst = overlayImage.data;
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
        dst[p * 4 + 3] = 0;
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
        }
      }
    }
  }

  lineCtx.putImageData(overlayImage, 0, 0);

  return createPreparedLineArt({
    width,
    height,
    lineOverlayCanvas,
    boundaryMask,
  });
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

  return createPreparedLineArt({
    width,
    height,
    lineOverlayCanvas,
    boundaryMask: new Uint8Array(width * height),
  });
}

/**
 * Loads and rasterizes an SVG coloring sheet (either from a URL or inline SVG markup)
 * at deterministic canonical dimensions, or creates an instant blank page surface.
 */
export async function prepareLineArt(
  cacheKey: string,
  source: LineArtSourceSpec,
): Promise<PreparedLineArt> {
  const sourceFingerprint = computeLineArtSourceFingerprint(source);
  const existing = preparedCache.get(cacheKey);
  if (existing && existing.sourceFingerprint === sourceFingerprint) {
    return existing.promise;
  }

  if (source.blank) {
    const prepared = createBlankLineArt();
    storeCachedLineArt(cacheKey, prepared, sourceFingerprint);
    const resolved = Promise.resolve(prepared);
    preparedCache.set(cacheKey, { promise: resolved, sourceFingerprint });
    return resolved;
  }

  let promise!: Promise<PreparedLineArt>;
  promise = (async () => {
    const isDirectProtobufSheet =
      isNonEmptySheetLayer(source.baseSheet) ||
      isCompiledSheetUrl(source.svgUrl) ||
      (!source.inlineSvg && !source.svgUrl && isNonEmptySheetLayer(source.fallbackBaseSheet));

    // Fast path: hydrate pre-rasterized SVG line art & packed boundary mask from IndexedDB cache.
    // Skip for native protobuf `.pb` sheets (which are rasterized off-main-thread and never stored in IDB).
    if (typeof document !== 'undefined' && !isDirectProtobufSheet) {
      const cachedRecord = await readCachedLineArt(cacheKey, sourceFingerprint);
      if (cachedRecord) {
        const decoded = await decodePngBlobToDrawable(cachedRecord.overlayPngBlob);
        if (decoded) {
          try {
            const lineOverlayCanvas = document.createElement('canvas');
            lineOverlayCanvas.width = cachedRecord.width;
            lineOverlayCanvas.height = cachedRecord.height;
            const lineCtx = lineOverlayCanvas.getContext('2d');
            if (lineCtx) {
              lineCtx.drawImage(decoded.source, 0, 0, cachedRecord.width, cachedRecord.height);
              const prepared = createPreparedLineArt({
                width: cachedRecord.width,
                height: cachedRecord.height,
                lineOverlayCanvas,
                boundaryMask: cachedRecord.boundaryMask,
                sourceSvg:
                  source.inlineSvg ?? cachedRecord.sourceSvg ?? source.fallbackInlineSvg,
              });
              if (preparedCache.get(cacheKey)?.promise === promise) {
                storeCachedLineArt(cacheKey, prepared, sourceFingerprint);
              }
              return prepared;
            }
          } finally {
            decoded.close();
          }
        }
      }
    }

    // Native protobuf SheetLayer path: deterministic off-main-thread Canvas2D rendering (zero SVG decode)
    if (isNonEmptySheetLayer(source.baseSheet)) {
      const prepared = await prepareLineArtFromSheetLayerAsync(source.baseSheet);
      if (preparedCache.get(cacheKey)?.promise === promise) {
        storeCachedLineArt(cacheKey, prepared, sourceFingerprint);
      }
      return prepared;
    }

    if (isCompiledSheetUrl(source.svgUrl) && source.svgUrl) {
      const cachedLayer = sheetLayerCache.get(source.svgUrl);
      if (cachedLayer) {
        const prepared = await prepareLineArtFromSheetLayerAsync(cachedLayer);
        if (preparedCache.get(cacheKey)?.promise === promise) {
          storeCachedLineArt(cacheKey, prepared, sourceFingerprint);
        }
        return prepared;
      }

      try {
        const res = await fetchWithTimeout(source.svgUrl);
        if (!res.ok) {
          throw new Error(translate('importStudio.errorSheetLoadStatus', { status: res.status }));
        }
        const bytes = new Uint8Array(await res.arrayBuffer());
        const prepared = await prepareLineArtFromCompiledBytesAsync(bytes, {
          pbUrl: source.svgUrl,
        });
        if (preparedCache.get(cacheKey)?.promise === promise) {
          storeCachedLineArt(cacheKey, prepared, sourceFingerprint);
        }
        return prepared;
      } catch (err) {
        if (isNonEmptySheetLayer(source.fallbackBaseSheet)) {
          const prepared = await prepareLineArtFromSheetLayerAsync(source.fallbackBaseSheet);
          if (preparedCache.get(cacheKey)?.promise === promise) {
            storeCachedLineArt(cacheKey, prepared, sourceFingerprint);
          }
          return prepared;
        }
        if (!source.fallbackInlineSvg) {
          throw err;
        }
      }
    }

    if (!source.inlineSvg && !source.svgUrl && isNonEmptySheetLayer(source.fallbackBaseSheet)) {
      const prepared = await prepareLineArtFromSheetLayerAsync(source.fallbackBaseSheet);
      if (preparedCache.get(cacheKey)?.promise === promise) {
        storeCachedLineArt(cacheKey, prepared, sourceFingerprint);
      }
      return prepared;
    }

    let svgText = source.inlineSvg;
    if (!svgText && source.svgUrl) {
      try {
        svgText = await resolveSheetSvgText(source.svgUrl, source.cropPreset);
      } catch (err) {
        if (isNonEmptySheetLayer(source.fallbackBaseSheet)) {
          const prepared = await prepareLineArtFromSheetLayerAsync(source.fallbackBaseSheet);
          if (preparedCache.get(cacheKey)?.promise === promise) {
            storeCachedLineArt(cacheKey, prepared, sourceFingerprint);
          }
          return prepared;
        }
        if (source.fallbackInlineSvg) {
          svgText = source.fallbackInlineSvg;
        } else {
          throw err;
        }
      }
    }
    if (!svgText && source.fallbackInlineSvg) {
      svgText = source.fallbackInlineSvg;
    }
    if (!svgText) throw new Error(translate('importStudio.errorSheetUnavailable'));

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

    // Gentle margin padding so drawings never touch the paper edge.
    // Size the SVG image directly to the inner padded dimensions so WebKit/Safari never
    // rasterizes at (width, height) and bilinear-downsamples thin strokes into (drawW, drawH).
    const pad = Math.round(Math.min(width, height) * 0.03);
    const drawW = Math.max(1, width - pad * 2);
    const drawH = Math.max(1, height - pad * 2);
    const sizedSvg = prepareSvgForImageLoad(svgText, drawW, drawH);
    const decodeTimeoutMs =
      sizedSvg.length > LARGE_SVG_THRESHOLD_CHARS
        ? LARGE_SVG_IMAGE_DECODE_TIMEOUT_MS
        : SVG_IMAGE_DECODE_TIMEOUT_MS;

    let objectUrl: string | null = null;
    try {
      let img: HTMLImageElement;
      const preferDataUrl = sizedSvg.length <= INLINE_DATA_URL_SVG_MAX_CHARS;
      if (preferDataUrl) {
        try {
          const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(sizedSvg)}`;
          img = await loadImage(dataUrl, IMAGE_LOAD_TIMEOUT_MS, undefined, decodeTimeoutMs);
          if (img.naturalWidth === 0 || img.naturalHeight === 0) {
            throw new Error('SVG decoded with zero dimensions');
          }
        } catch {
          const blob = new Blob([sizedSvg], { type: 'image/svg+xml;charset=utf-8' });
          objectUrl = URL.createObjectURL(blob);
          img = await loadImage(objectUrl, IMAGE_LOAD_TIMEOUT_MS, undefined, LARGE_SVG_IMAGE_DECODE_TIMEOUT_MS);
        }
      } else {
        try {
          const blob = new Blob([sizedSvg], { type: 'image/svg+xml;charset=utf-8' });
          objectUrl = URL.createObjectURL(blob);
          img = await loadImage(objectUrl, IMAGE_LOAD_TIMEOUT_MS, undefined, LARGE_SVG_IMAGE_DECODE_TIMEOUT_MS);
          if (img.naturalWidth === 0 || img.naturalHeight === 0) {
            throw new Error('SVG decoded with zero dimensions');
          }
        } catch {
          const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(sizedSvg)}`;
          img = await loadImage(dataUrl, IMAGE_LOAD_TIMEOUT_MS, undefined, decodeTimeoutMs);
        }
      }
      const rasterCanvas = document.createElement('canvas');
      rasterCanvas.width = width;
      rasterCanvas.height = height;
      const ctx = getSrgb2dContext(rasterCanvas, true);
      if (!ctx) throw new Error('2D canvas context unavailable');

      const rasterizeSvg = () => {
        // Pure white paper base so transparent SVGs and white-masked Pastelki SVGs rasterize cleanly
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, pad, pad, drawW, drawH);
      };
      const hasAnyBoundaryInk = (mask: Uint8Array): boolean => {
        for (let i = 0; i < mask.length; i++) {
          if (mask[i] !== 0) return true;
        }
        return false;
      };

      const hollowThickFills = /data-cm-hollow-thick=["']1["']/i.test(svgText);
      const expectsVectorInk = /<(?:path|rect|circle|ellipse|polygon|polyline|line)\b/i.test(svgText);
      rasterizeSvg();
      let prepared = extractLineArtFromRaster(rasterCanvas, width, height, { hollowThickFills });

      // Guard against async SVG rasterizers returning a blank white frame on slow devices
      if (expectsVectorInk && !hasAnyBoundaryInk(prepared.boundaryMask)) {
        await new Promise<void>((resolve) => {
          if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(() => resolve());
          } else {
            setTimeout(resolve, 16);
          }
        });
        if (typeof img.decode === 'function') {
          await Promise.race([
            img.decode().catch(() => {}),
            new Promise<void>((resolve) => setTimeout(resolve, LARGE_SVG_IMAGE_DECODE_TIMEOUT_MS)),
          ]);
        }
        rasterizeSvg();
        prepared = extractLineArtFromRaster(rasterCanvas, width, height, { hollowThickFills });
      }

      rasterCanvas.width = 0;
      rasterCanvas.height = 0;
      prepared.sourceSvg = svgText;
      const maskHasInk = hasAnyBoundaryInk(prepared.boundaryMask);
      if (!expectsVectorInk || maskHasInk) {
        if (preparedCache.get(cacheKey)?.promise === promise) {
          storeCachedLineArt(cacheKey, prepared, sourceFingerprint);
        }

        // Persist rasterized overlay, packed boundary mask, and canonical source SVG in IndexedDB
        void canvasToPngBlob(prepared.lineOverlayCanvas).then((overlayPngBlob) => {
          if (!overlayPngBlob) return;
          return writeCachedLineArt({
            cacheKey,
            sourceFingerprint,
            width: prepared.width,
            height: prepared.height,
            overlayPngBlob,
            boundaryMask: prepared.boundaryMask,
            sourceSvg: svgText,
          });
        });
      }

      return prepared;
    } finally {
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    }
  })();

  preparedCache.set(cacheKey, { promise, sourceFingerprint });
  promise.catch(() => {
    if (preparedCache.get(cacheKey)?.promise === promise) {
      preparedCache.delete(cacheKey);
    }
  });
  return promise;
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

export interface NormalizedCropRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export type StudioRotationDeg = 0 | 90 | 180 | 270;

export type StudioDecodedSource =
  | {
      kind: 'svg';
      svg: string;
      suggestedColors: string[];
    }
  | {
      kind: 'raster';
      canvas: HTMLCanvasElement;
      suggestedColors: string[];
      isColored: boolean;
      autoKind: AutoDetectedKind;
      pdfBytes?: Uint8Array;
      pdfPageCount?: number;
      pdfPageNumber?: number;
    };

/**
 * Renders a rotated and optionally cropped copy of a source HTMLImageElement or HTMLCanvasElement
 * capped to `maxDim` along its longest side.
 */
export function renderTransformedCanvas(
  source: HTMLImageElement | HTMLCanvasElement,
  rotateDeg: StudioRotationDeg = 0,
  cropRect: NormalizedCropRect | null = null,
  maxDim: number = 1200,
): HTMLCanvasElement {
  const natW = Math.max(1, ('naturalWidth' in source ? source.naturalWidth : source.width) || 800);
  const natH = Math.max(1, ('naturalHeight' in source ? source.naturalHeight : source.height) || 800);

  // First apply rotation onto an intermediate canvas only if rotated, otherwise draw directly
  const rotatedW = rotateDeg === 90 || rotateDeg === 270 ? natH : natW;
  const rotatedH = rotateDeg === 90 || rotateDeg === 270 ? natW : natH;

  let workingSource: HTMLImageElement | HTMLCanvasElement = source;
  let tempRotated: HTMLCanvasElement | null = null;
  if (rotateDeg !== 0) {
    const rotScale = Math.min(1, Math.max(maxDim, 1400) / Math.max(rotatedW, rotatedH));
    const rw = Math.max(1, Math.round(rotatedW * rotScale));
    const rh = Math.max(1, Math.round(rotatedH * rotScale));
    tempRotated = document.createElement('canvas');
    tempRotated.width = rw;
    tempRotated.height = rh;
    const rCtx = tempRotated.getContext('2d', { willReadFrequently: true });
    if (!rCtx) throw new Error('Canvas unavailable');
    rCtx.imageSmoothingEnabled = true;
    rCtx.imageSmoothingQuality = 'high';
    rCtx.translate(rw / 2, rh / 2);
    rCtx.rotate((rotateDeg * Math.PI) / 180);
    const drawW = rotateDeg === 90 || rotateDeg === 270 ? rh : rw;
    const drawH = rotateDeg === 90 || rotateDeg === 270 ? rw : rh;
    rCtx.drawImage(source, -drawW / 2, -drawH / 2, drawW, drawH);
    workingSource = tempRotated;
  }

  const fullW = Math.max(1, 'naturalWidth' in workingSource ? workingSource.naturalWidth : workingSource.width);
  const fullH = Math.max(1, 'naturalHeight' in workingSource ? workingSource.naturalHeight : workingSource.height);

  const sx = cropRect ? Math.round(fullW * Math.max(0, Math.min(0.95, cropRect.left))) : 0;
  const sy = cropRect ? Math.round(fullH * Math.max(0, Math.min(0.95, cropRect.top))) : 0;
  const ex = cropRect ? Math.round(fullW * Math.max(0.05, Math.min(1, cropRect.right))) : fullW;
  const ey = cropRect ? Math.round(fullH * Math.max(0.05, Math.min(1, cropRect.bottom))) : fullH;
  const sw = Math.max(1, ex - sx);
  const sh = Math.max(1, ey - sy);

  const scale = maxDim / Math.max(sw, sh);
  const outW = Math.max(32, Math.round(sw * Math.min(scale, 2.5)));
  const outH = Math.max(32, Math.round(sh * Math.min(scale, 2.5)));

  const out = document.createElement('canvas');
  out.width = outW;
  out.height = outH;
  const ctx = out.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    if (tempRotated) {
      tempRotated.width = 0;
      tempRotated.height = 0;
    }
    throw new Error('Canvas unavailable');
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.clearRect(0, 0, outW, outH);
  ctx.drawImage(workingSource, sx, sy, sw, sh, 0, 0, outW, outH);

  if (tempRotated) {
    tempRotated.width = 0;
    tempRotated.height = 0;
  }
  return out;
}

/**
 * Rotates an SVG document cleanly in 90-degree clockwise increments by updating viewBox
 * and wrapping inner markup in a geometric rotation transform.
 */
export function rotateSvgString(svg: string, rotateDeg: StudioRotationDeg): string {
  if (rotateDeg === 0) return svg;
  const vbMatch = svg.match(/viewBox="([^"]+)"/i);
  if (!vbMatch) return svg;
  const parts = vbMatch[1].trim().split(/[\s,]+/).map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return svg;
  const [vx, vy, vw, vh] = parts;
  if (vw <= 0 || vh <= 0) return svg;

  const openMatch = svg.match(/<svg\b[^>]*>/i);
  const closeIdx = svg.lastIndexOf('</svg>');
  if (!openMatch || closeIdx < 0) return svg;
  const inner = svg.slice(openMatch.index! + openMatch[0].length, closeIdx);

  let outW = vw;
  let outH = vh;
  let transform = '';
  if (rotateDeg === 90) {
    outW = vh;
    outH = vw;
    transform = `translate(${vh + vy} ${-vx}) rotate(90)`;
  } else if (rotateDeg === 180) {
    transform = `translate(${vw + vx} ${vh + vy}) rotate(180)`;
  } else if (rotateDeg === 270) {
    outW = vh;
    outH = vw;
    transform = `translate(${-vy} ${vw + vx}) rotate(270)`;
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(outW)}" height="${Math.round(outH)}" viewBox="0 0 ${outW} ${outH}"><g transform="${transform}">${inner}</g></svg>`;
}

export interface StudioPreviewRenderer {
  hasWarmStage: (tuning: VectorizeTuning, isCroppedArt: boolean) => boolean;
  prepareStageAsync: (
    tuning: VectorizeTuning,
    isCroppedArt: boolean,
    signal?: AbortSignal,
  ) => Promise<void>;
  renderFromCacheTo: (
    targetCanvas: HTMLCanvasElement,
    tuning: VectorizeTuning,
    isCroppedArt: boolean,
  ) => boolean;
  dispose: () => void;
}

const STUDIO_STAGE_CACHE_MAX = 8;

function writeBinaryMaskToImageData(mask: Uint8Array, out: Uint8ClampedArray): void {
  for (let p = 0, i = 0; p < mask.length; p++, i += 4) {
    const v = mask[p] ? 17 : 255;
    out[i] = v;
    out[i + 1] = v;
    out[i + 2] = v;
    out[i + 3] = 255;
  }
}

/**
 * Creates a stage-cached full-resolution preview renderer for a transformed studio canvas.
 * - Keeps an LRU cache of crisp Stage 1 masks keyed by `(preset, detail, crop)`.
 * - Runs cold Stage 1 extractions off-thread via Web Worker so the UI can cleanly display the
 *   original image while loading without blocking slider drags or rendering blurry placeholders.
 * - Applies Stage 2 (Thickness, Cleanup, Hollow Dark Fills) synchronously in < 5ms from cache.
 */
export function createStudioPreviewRenderer(
  sourceCanvas: HTMLCanvasElement,
): StudioPreviewRenderer | null {
  const fullW = sourceCanvas.width;
  const fullH = sourceCanvas.height;
  if (fullW <= 0 || fullH <= 0) return null;
  const srcCtx = sourceCanvas.getContext('2d', { willReadFrequently: true });
  if (!srcCtx) return null;

  const fullRawData = srcCtx.getImageData(0, 0, fullW, fullH).data;
  const cachedAutoKind = classifyRasterForAuto(fullRawData, fullW, fullH);

  const stageCache = new Map<
    string,
    { baseMask: Uint8Array; autoKind: AutoDetectedKind | null }
  >();
  let fullOutImg: ImageData | null = null;
  let disposed = false;

  const makeStageKey = (tuning: VectorizeTuning, isCroppedArt: boolean) =>
    `${tuning.preset}|${tuning.detail}|${isCroppedArt ? 1 : 0}`;

  const putStageCache = (
    key: string,
    entry: { baseMask: Uint8Array; autoKind: AutoDetectedKind | null },
  ) => {
    stageCache.delete(key);
    stageCache.set(key, entry);
    while (stageCache.size > STUDIO_STAGE_CACHE_MAX) {
      const oldest = stageCache.keys().next().value;
      if (!oldest) break;
      stageCache.delete(oldest);
    }
  };

  return {
    hasWarmStage(tuning, isCroppedArt) {
      return stageCache.has(makeStageKey(tuning, isCroppedArt));
    },
    async prepareStageAsync(tuning, isCroppedArt, signal) {
      const key = makeStageKey(tuning, isCroppedArt);
      if (stageCache.has(key) || disposed) return;
      const entry = await extractBaseLineArtMaskOffMainThread(fullRawData, fullW, fullH, {
        isCroppedArt,
        tuning,
        cachedAutoKind,
        signal,
      });
      if (disposed || signal?.aborted) return;
      putStageCache(key, entry);
    },
    renderFromCacheTo(targetCanvas, tuning, isCroppedArt) {
      if (disposed) return false;
      const key = makeStageKey(tuning, isCroppedArt);
      const cached = stageCache.get(key);
      if (!cached) return false;
      // Touch LRU order
      stageCache.delete(key);
      stageCache.set(key, cached);

      if (targetCanvas.width !== fullW || targetCanvas.height !== fullH) {
        targetCanvas.width = fullW;
        targetCanvas.height = fullH;
      }
      const dstCtx = targetCanvas.getContext('2d');
      if (!dstCtx) return false;

      const mask = applyPostMaskTuning(cached.baseMask, fullW, fullH, tuning, cached.autoKind);
      if (!fullOutImg || fullOutImg.width !== fullW || fullOutImg.height !== fullH) {
        fullOutImg = dstCtx.createImageData(fullW, fullH);
      }
      writeBinaryMaskToImageData(mask, fullOutImg.data);
      dstCtx.putImageData(fullOutImg, 0, 0);
      return true;
    },
    dispose() {
      disposed = true;
      stageCache.clear();
      fullOutImg = null;
    },
  };
}

/**
 * Renders a fast binary ink preview of a raster canvas onto `targetCanvas` using the
 * exact same tuned mask logic as final SVG export.
 */
export function renderTunedMaskPreviewToCanvas(
  sourceCanvas: HTMLCanvasElement,
  targetCanvas: HTMLCanvasElement,
  tuning: VectorizeTuning,
  isCroppedArt: boolean = false,
): void {
  const w = sourceCanvas.width;
  const h = sourceCanvas.height;
  if (w <= 0 || h <= 0) return;
  const srcCtx = sourceCanvas.getContext('2d', { willReadFrequently: true });
  if (!srcCtx) return;
  const rawData = srcCtx.getImageData(0, 0, w, h).data;
  const mask = extractTunedLineArtMask(rawData, w, h, { isCroppedArt, tuning });

  if (targetCanvas.width !== w || targetCanvas.height !== h) {
    targetCanvas.width = w;
    targetCanvas.height = h;
  }
  const dstCtx = targetCanvas.getContext('2d');
  if (!dstCtx) return;
  const outImg = dstCtx.createImageData(w, h);
  writeBinaryMaskToImageData(mask, outImg.data);
  dstCtx.putImageData(outImg, 0, 0);
}

/**
 * Decodes any supported file (SVG, PNG, JPG, WebP, HEIC, PSD, PDF, Procreate, Krita, ORA)
 * into a reusable studio source for live interactive preview and vectorization.
 */
export async function decodeFileForStudio(
  file: File,
  options?: { signal?: AbortSignal; pdfPage?: number },
): Promise<StudioDecodedSource> {
  if (options?.signal?.aborted) throw createImportAbortError();
  const bytes = await readBlobBytes(file, { signal: options?.signal });
  if (options?.signal?.aborted) throw createImportAbortError();
  const header = bytes.subarray(0, Math.min(bytes.byteLength, 64));
  const format = detectImportFormat(file, header);

  if (format === 'svg') {
    const rawSvg = new TextDecoder('utf-8').decode(bytes);
    const { svg, suggestedColors } = convertColoredSvgToLineArt(rawSvg);
    return { kind: 'svg', svg, suggestedColors };
  }

  let canvas: HTMLCanvasElement;
  let pdfBytes: Uint8Array | undefined;
  let pdfPageCount: number | undefined;
  let pdfPageNumber: number | undefined;

  if (format === 'pdf') {
    const pageNum = Math.max(1, options?.pdfPage ?? 1);
    let totalPages = 1;
    const pages = await renderPdfPagesToCanvases(bytes, {
      startPage: pageNum,
      endPage: pageNum,
      signal: options?.signal,
      onDocumentReady: (n) => {
        totalPages = n;
      },
    });
    if (pages.length === 0) {
      throw new Error(translate('importStudio.errorPdfNoPages'));
    }
    canvas = pages[0].canvas;
    pdfBytes = bytes;
    pdfPageCount = totalPages;
    pdfPageNumber = pageNum;
  } else if (format === 'psd') {
    canvas = await decodePsdToCanvas(bytes);
  } else if (format === 'procreate' || format === 'kra' || format === 'ora') {
    const previewBlob = await extractArtArchivePreviewBlob(bytes, format);
    if (options?.signal?.aborted) throw createImportAbortError();
    const img = await decodeBlobToImage(previewBlob, options?.signal);
    canvas = renderTransformedCanvas(img, 0, null, 1400);
  } else {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const localBlob = new Blob([copy], {
      type: inferRasterMimeFromBytes(bytes, file.name, file.type),
    });
    let img: HTMLImageElement;
    if (format === 'heic') {
      try {
        img = await decodeBlobToImage(localBlob, options?.signal);
      } catch (err) {
        if (isImportAbortError(err)) throw err;
        const pngBlob = await decodeHeicToPngBlob(localBlob, options?.signal);
        if (options?.signal?.aborted) throw createImportAbortError();
        img = await decodeBlobToImage(pngBlob, options?.signal);
      }
    } else {
      try {
        img = await decodeBlobToImage(localBlob, options?.signal);
      } catch (err) {
        if (isImportAbortError(err)) throw err;
        if (isHeicBytes(header)) {
          const pngBlob = await decodeHeicToPngBlob(localBlob, options?.signal);
          if (options?.signal?.aborted) throw createImportAbortError();
          img = await decodeBlobToImage(pngBlob, options?.signal);
        } else {
          throw err;
        }
      }
    }
    canvas = renderTransformedCanvas(img, 0, null, 1400);
  }

  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  let suggestedColors: string[] = [];
  let isColored = false;
  let autoKind: AutoDetectedKind = 'photo';
  if (ctx) {
    const sample = renderTransformedCanvas(canvas, 0, null, 360);
    const sCtx = sample.getContext('2d', { willReadFrequently: true });
    if (sCtx) {
      const data = sCtx.getImageData(0, 0, sample.width, sample.height).data;
      suggestedColors = extractPaletteFromRgba(data, 6);
      autoKind = classifyRasterForAuto(data, sample.width, sample.height);
      isColored = autoKind === 'photo';
    }
    sample.width = 0;
    sample.height = 0;
  }

  return {
    kind: 'raster',
    canvas,
    suggestedColors,
    isColored,
    autoKind,
    pdfBytes,
    pdfPageCount,
    pdfPageNumber,
  };
}

export async function renderPdfPageCanvasForStudio(
  pdfBytes: Uint8Array,
  pageNumber: number,
  signal?: AbortSignal,
): Promise<HTMLCanvasElement> {
  const pages = await renderPdfPagesToCanvases(pdfBytes, {
    startPage: pageNumber,
    endPage: pageNumber,
    signal,
  });
  if (pages.length === 0) {
    throw new Error(translate('importStudio.errorPdfRenderPage', { page: pageNumber }));
  }
  return pages[0].canvas;
}

/**
 * Converts a decoded raster image (black-and-white scan OR colored illustration/sprite PNG/JPG/WebP)
 * into a crisp black-and-white coloring page wrapped in an inline SVG, plus extracted palette colors.
 */
async function convertRasterImageToLineArtSvg(
  img: HTMLImageElement | HTMLCanvasElement,
  cropRect?: NormalizedCropRect,
  onStage?: (stage: VectorizeStage) => void,
  signal?: AbortSignal,
  tuning?: VectorizeTuning,
  rotateDeg: StudioRotationDeg = 0,
): Promise<{
  svg: string;
  suggestedColors: string[];
}> {
  if (signal?.aborted) throw createImportAbortError();
  const fullW = Math.max(1, ('naturalWidth' in img ? img.naturalWidth : img.width) || 800);
  const fullH = Math.max(1, ('naturalHeight' in img ? img.naturalHeight : img.height) || 800);
  const rotW = rotateDeg === 90 || rotateDeg === 270 ? fullH : fullW;
  const rotH = rotateDeg === 90 || rotateDeg === 270 ? fullW : fullH;
  const sw = cropRect ? Math.max(1, Math.round(rotW * (cropRect.right - cropRect.left))) : rotW;
  const sh = cropRect ? Math.max(1, Math.round(rotH * (cropRect.bottom - cropRect.top))) : rotH;
  const maxNat = Math.max(sw, sh);

  // Upscale cropped card art (~600px) and smaller illustrations/sprites (<850px) so outlines render silky smooth,
  // while capping large camera photos at 1050px before Bezier vectorization for fast iPad/mobile imports.
  const targetMax = cropRect ? 1050 : maxNat < 850 ? 900 : Math.min(1050, maxNat);

  const rawCanvas = renderTransformedCanvas(img, rotateDeg, cropRect ?? null, targetMax);
  const w = rawCanvas.width;
  const h = rawCanvas.height;
  const rawCtx = rawCanvas.getContext('2d', { willReadFrequently: true });
  if (!rawCtx) throw new Error('Canvas unavailable');

  const rawData = rawCtx.getImageData(0, 0, w, h).data;
  rawCanvas.width = 0;
  rawCanvas.height = 0;

  return vectorizeRasterOffMainThread(rawData, w, h, {
    isCroppedArt: Boolean(cropRect),
    tuning,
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
  promise.catch(() => {
    if (remoteSheetCache.get(key) === promise) {
      remoteSheetCache.delete(key);
    }
  });
  return promise;
}

/**
 * Converts a pre-rendered HTMLCanvasElement (such as a rendered PDF page or decoded PSD)
 * directly into a clean inline SVG coloring sheet + extracted color palette.
 */
export async function convertCanvasToLineArt(
  canvas: HTMLCanvasElement,
  options?: {
    onStage?: (stage: VectorizeStage) => void;
    signal?: AbortSignal;
    tuning?: VectorizeTuning;
    cropRect?: NormalizedCropRect;
    rotateDeg?: StudioRotationDeg;
  },
): Promise<{
  svg: string;
  suggestedColors: string[];
}> {
  return convertRasterImageToLineArtSvg(
    canvas,
    options?.cropRect,
    options?.onStage,
    options?.signal,
    options?.tuning,
    options?.rotateDeg ?? 0,
  );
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
  options?: {
    onStage?: (stage: VectorizeStage) => void;
    signal?: AbortSignal;
    bytes?: Uint8Array;
    tuning?: VectorizeTuning;
    cropRect?: NormalizedCropRect;
    rotateDeg?: StudioRotationDeg;
  },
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
    if (!/<svg[\s>]/i.test(rawSvg) || !/<\/svg>/i.test(rawSvg)) {
      throw new Error(translate('importStudio.errorSvgEmpty'));
    }
    if (typeof DOMParser !== 'undefined') {
      const parsed = new DOMParser().parseFromString(rawSvg, 'image/svg+xml');
      if (parsed.querySelector('parsererror') || !parsed.documentElement || parsed.documentElement.tagName.toLowerCase() !== 'svg') {
        throw new Error(translate('importStudio.errorSvgInvalidXml'));
      }
    }
    const { svg, suggestedColors } = convertColoredSvgToLineArt(rawSvg);
    return {
      svg: options?.rotateDeg ? rotateSvgString(svg, options.rotateDeg) : svg,
      suggestedColors,
    };
  }

  if (format === 'procreate' || format === 'kra' || format === 'ora') {
    const previewBlob = await extractArtArchivePreviewBlob(bytes, format);
    if (options?.signal?.aborted) throw createImportAbortError();
    const img = await decodeBlobToImage(previewBlob, options?.signal);
    return convertRasterImageToLineArtSvg(
      img,
      options?.cropRect,
      options?.onStage,
      options?.signal,
      options?.tuning,
      options?.rotateDeg ?? 0,
    );
  }

  if (format === 'psd') {
    const canvas = await decodePsdToCanvas(bytes);
    try {
      if (options?.signal?.aborted) throw createImportAbortError();
      return await convertRasterImageToLineArtSvg(
        canvas,
        options?.cropRect,
        options?.onStage,
        options?.signal,
        options?.tuning,
        options?.rotateDeg ?? 0,
      );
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
      throw new Error(translate('importStudio.errorPdfNoPages'));
    }
    const pageCanvas = pages[0].canvas;
    try {
      if (options?.signal?.aborted) throw createImportAbortError();
      return await convertRasterImageToLineArtSvg(
        pageCanvas,
        options?.cropRect,
        options?.onStage,
        options?.signal,
        options?.tuning,
        options?.rotateDeg ?? 0,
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
        options?.cropRect,
        options?.onStage,
        options?.signal,
        options?.tuning,
        options?.rotateDeg ?? 0,
      );
    } catch (err) {
      if (isImportAbortError(err)) throw err;
      const pngBlob = await decodeHeicToPngBlob(localBlob, options?.signal);
      if (options?.signal?.aborted) throw createImportAbortError();
      const decodedImg = await decodeBlobToImage(pngBlob, options?.signal);
      return await convertRasterImageToLineArtSvg(
        decodedImg,
        options?.cropRect,
        options?.onStage,
        options?.signal,
        options?.tuning,
        options?.rotateDeg ?? 0,
      );
    }
  }

  try {
    const img = await decodeBlobToImage(localBlob, options?.signal);
    return await convertRasterImageToLineArtSvg(
      img,
      options?.cropRect,
      options?.onStage,
      options?.signal,
      options?.tuning,
      options?.rotateDeg ?? 0,
    );
  } catch (err) {
    if (isImportAbortError(err)) throw err;
    if (isHeicBytes(header)) {
      const pngBlob = await decodeHeicToPngBlob(localBlob, options?.signal);
      if (options?.signal?.aborted) throw createImportAbortError();
      const decodedImg = await decodeBlobToImage(pngBlob, options?.signal);
      return await convertRasterImageToLineArtSvg(
        decodedImg,
        options?.cropRect,
        options?.onStage,
        options?.signal,
        options?.tuning,
        options?.rotateDeg ?? 0,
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
