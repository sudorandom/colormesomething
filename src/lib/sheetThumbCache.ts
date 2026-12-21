/**
 * Scroll-aware thumbnail decode scheduler, precomputed WebP lookup, and two-tier
 * (in-memory LRU + persistent Cache Storage) raster thumbnail cache.
 *
 * - Bundled `/sheets/<name>.svg` pages resolve directly to precomputed `/sheet-thumbs/<name>.webp`
 *   assets (~5-12 KB each) that WebKit decodes off the main thread in < 0.5ms.
 * - External catalog SVGs, custom sheets, and My Book cards rasterize once to compact
 *   thumbnails and persist in Cache Storage (`color-me-thumb-cache-v1`) so subsequent
 *   sessions load directly from disk without re-parsing SVGs or scanning PNG pixels.
 */

import { renderBwAndColoredCanvases } from './coloredPreviewCorner';
import { convertColoredSvgToLineArt, parseSvgAspectRatio } from './svgLineArt';
import {
  decodeSheetLayerBytes,
  decodeSheetLayerFromBase64,
  isCompiledSheetUrl,
  PB_BASE64_SRC_PREFIX,
  renderSheetLayerToCanvas,
} from './sheetLayer';

export const MAX_RASTER_THUMB_CACHE = 1500;
export const FAST_SCROLL_VELOCITY_PX_PER_MS = 2.8;
export const SCROLL_SETTLE_DELAY_MS = 70;
export const MAX_CONCURRENT_THUMB_DECODES = 6;
export const MAX_CONCURRENT_PRECOMPUTED_DECODES = 12;
export const PERSISTENT_THUMB_CACHE_NAME = 'color-me-thumb-cache-v8';
const LEGACY_PERSISTENT_THUMB_CACHE_NAMES = [
  'color-me-thumb-cache-v1',
  'color-me-thumb-cache-v2',
  'color-me-thumb-cache-v3',
  'color-me-thumb-cache-v4',
  'color-me-thumb-cache-v5',
  'color-me-thumb-cache-v6',
  'color-me-thumb-cache-v7',
] as const;
const MAX_PERSISTENT_THUMB_ENTRIES = 600;
const PERSISTENT_PRUNE_INTERVAL = 25;
const RASTER_THUMB_SIZE_PX = 280;
let legacyCachesPruned = false;
let persistentThumbWriteCount = 0;
let persistentPruneInFlight = false;

function pruneLegacyPersistentCaches(): void {
  if (legacyCachesPruned || typeof caches === 'undefined') return;
  legacyCachesPruned = true;
  for (const oldName of LEGACY_PERSISTENT_THUMB_CACHE_NAMES) {
    void caches.delete(oldName).catch(() => {});
  }
}

export interface SheetThumbPair {
  bwUrl: string;
  coloredUrl: string | null;
  isCssFallback?: boolean;
}

interface CacheEntry {
  url: string;
  isObjectUrl: boolean;
  coloredUrl: string | null;
  isColoredObjectUrl: boolean;
  isCssFallback: boolean;
}

const thumbCache = new Map<string, CacheEntry>();
const inFlightLoads = new Map<string, Promise<SheetThumbPair>>();
const loadedThumbUrls = new Set<string>();
const MAX_LOADED_THUMB_URLS = 4000;

export function markThumbUrlLoaded(url: string | null | undefined): void {
  if (!url) return;
  if (loadedThumbUrls.has(url)) return;
  if (loadedThumbUrls.size >= MAX_LOADED_THUMB_URLS) {
    const oldest = loadedThumbUrls.values().next().value as string | undefined;
    if (oldest) loadedThumbUrls.delete(oldest);
  }
  loadedThumbUrls.add(url);
}

export function isThumbUrlLoaded(url: string | null | undefined): boolean {
  return Boolean(url && loadedThumbUrls.has(url));
}

/**
 * Returns true when an external catalog sheet ID has precomputed local B&W + colored
 * WebP thumbnails bundled in `public/sheet-thumbs/` and `public/sheet-thumbs-colored/`.
 */
export function isPrecomputedExternalSheetId(sheetId?: string | null): boolean {
  if (!sheetId) return false;
  return /^(?:pastelki|open-archive)-[a-z0-9._-]+$/i.test(sheetId);
}

/**
 * Maps a bundled `/sheets/<name>.svg` URL or precomputed external catalog sheet ID
 * (Pastelki / Open Archive) to its precomputed B&W `/sheet-thumbs/<id>.webp` URL.
 * Returns `null` for non-precomputed external URLs, data URIs, or custom sheets.
 */
export function resolvePrecomputedSheetThumbUrl(src: string, sheetId?: string): string | null {
  if (src && !src.startsWith('data:') && !/^https?:\/\//i.test(src)) {
    const match = src.match(/^(?:\.\/|\/)?sheets\/([^/?#]+)\.(?:svg|pb)(?:[?#].*)?$/i);
    if (match) {
      const prefix = src.startsWith('./') ? './sheet-thumbs/' : '/sheet-thumbs/';
      return `${prefix}${match[1]}.webp`;
    }
  }
  if (isPrecomputedExternalSheetId(sheetId)) {
    return `/sheet-thumbs/${sheetId}.webp`;
  }
  return null;
}

/**
 * Maps a bundled `/sheets/<name>.svg` URL or precomputed external catalog sheet ID
 * (Pastelki / Open Archive) to its precomputed colored `/sheet-thumbs-colored/<id>.webp` URL.
 * Returns `null` for non-precomputed external URLs, data URIs, or custom sheets.
 */
export function resolvePrecomputedColoredSheetThumbUrl(
  src: string,
  sheetId?: string,
): string | null {
  if (src && !src.startsWith('data:') && !/^https?:\/\//i.test(src)) {
    const match = src.match(/^(?:\.\/|\/)?sheets\/([^/?#]+)\.(?:svg|pb)(?:[?#].*)?$/i);
    if (match) {
      const prefix = src.startsWith('./') ? './sheet-thumbs-colored/' : '/sheet-thumbs-colored/';
      return `${prefix}${match[1]}.webp`;
    }
  }
  if (isPrecomputedExternalSheetId(sheetId)) {
    return `/sheet-thumbs-colored/${sheetId}.webp`;
  }
  return null;
}

function revokeCacheEntry(entry: CacheEntry | undefined): void {
  if (!entry || typeof URL === 'undefined') return;
  if (entry.isObjectUrl) {
    URL.revokeObjectURL(entry.url);
  }
  if (entry.isColoredObjectUrl && entry.coloredUrl && entry.coloredUrl !== entry.url) {
    URL.revokeObjectURL(entry.coloredUrl);
  }
}

export function getCachedSheetThumbPair(src: string): SheetThumbPair | null {
  const hit = thumbCache.get(src);
  if (!hit) return null;
  // Refresh LRU recency
  thumbCache.delete(src);
  thumbCache.set(src, hit);
  return {
    bwUrl: hit.url,
    coloredUrl: hit.coloredUrl,
    isCssFallback: hit.isCssFallback,
  };
}

export function getCachedSheetThumbSrc(src: string): string | null {
  return getCachedSheetThumbPair(src)?.bwUrl ?? null;
}

export function setCachedSheetThumbPair(
  src: string,
  entry: CacheEntry,
): void {
  const existing = thumbCache.get(src);
  if (existing) {
    if (existing.isObjectUrl && existing.url !== entry.url && typeof URL !== 'undefined') {
      URL.revokeObjectURL(existing.url);
    }
    if (
      existing.isColoredObjectUrl &&
      existing.coloredUrl &&
      existing.coloredUrl !== entry.coloredUrl &&
      existing.coloredUrl !== existing.url &&
      typeof URL !== 'undefined'
    ) {
      URL.revokeObjectURL(existing.coloredUrl);
    }
    thumbCache.delete(src);
  }
  thumbCache.set(src, entry);
  while (thumbCache.size > MAX_RASTER_THUMB_CACHE) {
    const oldestKey = thumbCache.keys().next().value as string | undefined;
    if (!oldestKey) break;
    const oldest = thumbCache.get(oldestKey);
    thumbCache.delete(oldestKey);
    revokeCacheEntry(oldest);
  }
}

export function setCachedSheetThumbSrc(src: string, url: string, isObjectUrl: boolean): void {
  setCachedSheetThumbPair(src, {
    url,
    isObjectUrl,
    coloredUrl: null,
    isColoredObjectUrl: false,
    isCssFallback: false,
  });
}

export function clearSheetThumbCacheForTests(): void {
  for (const entry of thumbCache.values()) {
    revokeCacheEntry(entry);
  }
  thumbCache.clear();
  inFlightLoads.clear();
  loadedThumbUrls.clear();
}

/**
 * Evicts a sheet's cached B&W + colored thumbnail pair from memory and persistent Cache Storage
 * (used in local dev after saving a new hand-colored preview straight to disk).
 */
export async function invalidateSheetThumbCache(src: string, sheetId?: string): Promise<void> {
  const existing = thumbCache.get(src);
  if (existing) {
    loadedThumbUrls.delete(existing.url);
    if (existing.coloredUrl) loadedThumbUrls.delete(existing.coloredUrl);
    thumbCache.delete(src);
    revokeCacheEntry(existing);
  }
  const preBw = resolvePrecomputedSheetThumbUrl(src, sheetId);
  const preColor = resolvePrecomputedColoredSheetThumbUrl(src, sheetId);
  if (preBw) loadedThumbUrls.delete(preBw);
  if (preColor) loadedThumbUrls.delete(preColor);
  inFlightLoads.delete(src);
  if (typeof caches !== 'undefined') {
    try {
      const cache = await caches.open(PERSISTENT_THUMB_CACHE_NAME);
      await cache.delete(buildPersistentCacheKey('sheet', src));
      await cache.delete(buildPersistentCacheKey('sheet-color', src));
    } catch {
      // Ignore cache deletion errors
    }
  }
}

function buildPersistentCacheKey(
  namespace: 'sheet' | 'sheet-color' | 'book',
  key: string,
): string {
  // Hash long data URLs into a compact deterministic synthetic HTTPS cache key
  let h1 = 0x811c9dc5;
  let h2 = 0x1000193;
  for (let i = 0; i < key.length; i += 1) {
    const c = key.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
  }
  return `https://thumb-cache.local/${namespace}/${h1.toString(16)}-${h2.toString(16)}-${key.length}`;
}

const bookThumbInvalidateListeners = new Set<(artworkId: string) => void>();

export function subscribeBookThumbInvalidation(
  listener: (artworkId: string) => void,
): () => void {
  bookThumbInvalidateListeners.add(listener);
  return () => {
    bookThumbInvalidateListeners.delete(listener);
  };
}

export async function deletePersistentThumbBlob(
  namespace: 'sheet' | 'sheet-color' | 'book',
  key: string,
): Promise<void> {
  if (typeof caches === 'undefined') return;
  try {
    const cache = await caches.open(PERSISTENT_THUMB_CACHE_NAME);
    await cache.delete(buildPersistentCacheKey(namespace, key));
  } catch {
    // Ignore cache delete errors
  }
}

export async function invalidateCachedBookThumbnail(
  artworkId: string,
  thumbnailKey?: string,
): Promise<void> {
  for (const listener of bookThumbInvalidateListeners) {
    try {
      listener(artworkId);
    } catch {
      // Ignore listener errors
    }
  }
  if (thumbnailKey) {
    await deletePersistentThumbBlob('book', `${artworkId}:${thumbnailKey}`);
  }
}

export async function readPersistentThumbBlob(
  namespace: 'sheet' | 'sheet-color' | 'book',
  key: string,
): Promise<Blob | null> {
  if (typeof caches === 'undefined') return null;
  pruneLegacyPersistentCaches();
  try {
    const cache = await caches.open(PERSISTENT_THUMB_CACHE_NAME);
    const match = await cache.match(buildPersistentCacheKey(namespace, key));
    if (!match) return null;
    const blob = await match.blob();
    return blob.size > 0 ? blob : null;
  } catch {
    return null;
  }
}

async function prunePersistentThumbCache(cache: Cache): Promise<void> {
  if (persistentPruneInFlight) return;
  persistentPruneInFlight = true;
  try {
    const keys = await cache.keys();
    const excess = keys.length - MAX_PERSISTENT_THUMB_ENTRIES;
    if (excess <= 0) return;
    await Promise.all(keys.slice(0, excess).map((req) => cache.delete(req).catch(() => false)));
  } catch {
    // Ignore cache pruning errors
  } finally {
    persistentPruneInFlight = false;
  }
}

export async function writePersistentThumbBlob(
  namespace: 'sheet' | 'sheet-color' | 'book',
  key: string,
  blob: Blob,
): Promise<void> {
  if (typeof caches === 'undefined' || !blob || blob.size === 0) return;
  try {
    const cache = await caches.open(PERSISTENT_THUMB_CACHE_NAME);
    await cache.put(
      buildPersistentCacheKey(namespace, key),
      new Response(blob, {
        headers: { 'Content-Type': blob.type || 'image/jpeg' },
      }),
    );
    persistentThumbWriteCount += 1;
    if (persistentThumbWriteCount >= PERSISTENT_PRUNE_INTERVAL) {
      persistentThumbWriteCount = 0;
      void prunePersistentThumbCache(cache);
    }
  } catch {
    // Ignore storage quota or private-mode Cache API errors gracefully
  }
}

function isLikelySvgSrc(src: string): boolean {
  if (src.startsWith('data:image/svg+xml')) return true;
  const clean = src.split(/[?#]/, 1)[0].toLowerCase();
  return clean.endsWith('.svg');
}

function isHttpUrl(src: string): boolean {
  return /^https?:\/\//i.test(src);
}

function createThumbScratchCanvas(
  width: number,
  height: number,
): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
  if (!ctx) {
    canvas.width = 0;
    canvas.height = 0;
    return null;
  }
  return { canvas, ctx };
}

export interface SheetThumbDecodeOptions {
  suggestedColors?: readonly string[];
  seedKey?: string;
  isColoredSourceFallback?: boolean;
  /** Skip blind algorithmic flood-fill for uncurated custom B&W uploads (keeps already-colored artwork intact) */
  skipAutoColorize?: boolean;
}

async function encodeCanvasThumbBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
  const webp = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob((b) => resolve(b), 'image/webp', 0.78);
  });
  if (webp && webp.size > 0) return webp;
  const jpg = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.84);
  });
  return jpg && jpg.size > 0 ? jpg : null;
}

/**
 * Normalizes an SVG document's root `<svg>` tag with explicit pixel `width` and `height`
 * derived from its `viewBox` / intrinsic dimensions so Gecko (Firefox Android) never renders
 * dimension-less `<svg viewBox="...">` files into its default 300x150 (2:1) fallback viewport
 * before `drawImage` stretches them into a square thumbnail canvas.
 */
export function normalizeSvgForThumb(
  svgText: string,
  maxDim: number = RASTER_THUMB_SIZE_PX,
): { svg: string; width: number; height: number } | null {
  if (!/<svg\b/i.test(svgText)) return null;
  const { w: rawW, h: rawH } = parseSvgAspectRatio(svgText);
  if (!(rawW > 0 && rawH > 0)) return null;
  const scale = maxDim / Math.max(rawW, rawH);
  const width = Math.max(1, Math.round(rawW * scale));
  const height = Math.max(1, Math.round(rawH * scale));

  const svg = svgText.replace(/<svg\b([^>]*)>/i, (_m, attrs: string) => {
    const hasViewBox = /(?:^|\s)viewBox\s*=/i.test(attrs);
    const stripped = attrs
      .replace(/(^|\s)width\s*=\s*["'][^"']*["']/gi, '')
      .replace(/(^|\s)height\s*=\s*["'][^"']*["']/gi, '')
      .replace(/(^|\s)preserveAspectRatio\s*=\s*["'][^"']*["']/gi, '');
    const xmlnsAttr = /(?:^|\s)xmlns\s*=/i.test(stripped)
      ? ''
      : ' xmlns="http://www.w3.org/2000/svg"';
    const viewBoxAttr = hasViewBox ? '' : ` viewBox="0 0 ${rawW} ${rawH}"`;
    return `<svg${stripped}${xmlnsAttr}${viewBoxAttr} width="${width}" height="${height}" preserveAspectRatio="xMidYMid meet">`;
  });
  return { svg, width, height };
}

function decodeSvgDataUrl(dataUrl: string): string | null {
  const comma = dataUrl.indexOf(',');
  if (comma < 0) return null;
  const meta = dataUrl.slice(0, comma).toLowerCase();
  const payload = dataUrl.slice(comma + 1);
  try {
    if (meta.includes(';base64')) {
      const binary = atob(payload);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
      }
      return new TextDecoder().decode(bytes);
    }
    return decodeURIComponent(payload);
  } catch {
    return null;
  }
}

async function fetchSvgTextForThumb(src: string): Promise<string | null> {
  if (src.startsWith('data:image/svg+xml')) {
    return decodeSvgDataUrl(src);
  }
  if (typeof fetch !== 'function') return null;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), THUMB_DECODE_TIMEOUT_MS) : null;
  try {
    const res = await fetch(src, controller ? { signal: controller.signal } : undefined);
    if (!res.ok) return null;
    const text = await res.text();
    return /<svg\b/i.test(text) ? text : null;
  } catch {
    return null;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

async function rasterizeImageToThumbPair(
  img: HTMLImageElement,
  originalSrc: string,
  options?: SheetThumbDecodeOptions,
  explicitDims?: { width: number; height: number } | null,
  bwOverrideImg?: HTMLImageElement | null,
): Promise<{ entry: CacheEntry; bwBlob: Blob | null; colorBlob: Blob | null }> {
  const fallbackEntry: CacheEntry = {
    url: originalSrc,
    isObjectUrl: false,
    coloredUrl: options?.isColoredSourceFallback ? originalSrc : null,
    isColoredObjectUrl: false,
    isCssFallback: Boolean(options?.isColoredSourceFallback),
  };
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return { entry: fallbackEntry, bwBlob: null, colorBlob: null };
  }
  const natW = explicitDims?.width || img.naturalWidth || RASTER_THUMB_SIZE_PX;
  const natH = explicitDims?.height || img.naturalHeight || RASTER_THUMB_SIZE_PX;
  const scale = Math.min(RASTER_THUMB_SIZE_PX / natW, RASTER_THUMB_SIZE_PX / natH);
  const drawW = Math.max(1, Math.round(natW * scale));
  const drawH = Math.max(1, Math.round(natH * scale));

  // Allocate an isolated canvas per call so concurrent async toBlob() jobs never clobber
  // each other's pixels (a shared module-level scratch canvas causes half-mixed thumbnails).
  const scratch = createThumbScratchCanvas(drawW, drawH);
  if (!scratch) {
    return { entry: fallbackEntry, bwBlob: null, colorBlob: null };
  }
  const { canvas, ctx } = scratch;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, drawW, drawH);

  try {
    const pad = isLikelySvgSrc(originalSrc) ? Math.round(Math.min(drawW, drawH) * 0.03) : 0;
    const innerW = Math.max(1, drawW - pad * 2);
    const innerH = Math.max(1, drawH - pad * 2);
    ctx.drawImage(img, pad, pad, innerW, innerH);

    // When a colored SVG (e.g. Pastelki or Pokemon) was converted directly via
    // convertColoredSvgToLineArt, encode the crisp vector outline directly instead
    // of running pixel-based Sobel edge detection on the 280px colored raster.
    if (bwOverrideImg) {
      const colorBlob = await encodeCanvasThumbBlob(canvas);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, drawW, drawH);
      ctx.drawImage(bwOverrideImg, pad, pad, innerW, innerH);
      const bwBlob = await encodeCanvasThumbBlob(canvas);
      if (bwBlob) {
        return {
          entry: {
            url: URL.createObjectURL(bwBlob),
            isObjectUrl: true,
            coloredUrl: colorBlob ? URL.createObjectURL(colorBlob) : null,
            isColoredObjectUrl: Boolean(colorBlob),
            isCssFallback: false,
          },
          bwBlob,
          colorBlob,
        };
      }
      // Restore colored image on canvas if B&W encode failed
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, drawW, drawH);
      ctx.drawImage(img, pad, pad, innerW, innerH);
    }

    const split = renderBwAndColoredCanvases(canvas, {
      suggestedColors: options?.suggestedColors,
      seedKey: options?.seedKey ?? originalSrc,
      skipAutoColorize: options?.skipAutoColorize,
    });
    if (split) {
      try {
        const omitSyntheticColor = Boolean(options?.skipAutoColorize && !split.wasAlreadyColored);
        const [bwBlob, colorBlob] = await Promise.all([
          encodeCanvasThumbBlob(split.bwCanvas),
          omitSyntheticColor ? Promise.resolve(null) : encodeCanvasThumbBlob(split.colorCanvas),
        ]);
        if (bwBlob) {
          return {
            entry: {
              url: URL.createObjectURL(bwBlob),
              isObjectUrl: true,
              coloredUrl: colorBlob ? URL.createObjectURL(colorBlob) : null,
              isColoredObjectUrl: Boolean(colorBlob),
              isCssFallback: false,
            },
            bwBlob,
            colorBlob,
          };
        }
      } finally {
        split.bwCanvas.width = 0;
        split.bwCanvas.height = 0;
        split.colorCanvas.width = 0;
        split.colorCanvas.height = 0;
      }
    }
  } catch {
    // Tainted cross-origin image or canvas restriction: fall back to direct src (+ CSS corner if colored)
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
  return { entry: fallbackEntry, bwBlob: null, colorBlob: null };
}

const THUMB_DECODE_TIMEOUT_MS = 15_000;

function decodeImageElement(url: string, useCors = false): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    if (useCors) {
      img.crossOrigin = 'anonymous';
    }
    let settled = false;
    const cleanup = () => {
      img.onload = null;
      img.onerror = null;
      clearTimeout(timeoutId);
    };
    const timeoutId = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(`Timed out loading thumbnail: ${url}`));
    }, THUMB_DECODE_TIMEOUT_MS);

    img.onload = () => {
      if (settled) return;
      settled = true;
      cleanup();
      if (typeof img.decode === 'function') {
        void img
          .decode()
          .catch(() => {
            // Some browsers reject decode() on SVG even when onload succeeded
          })
          .finally(() => resolve(img));
      } else {
        resolve(img);
      }
    };
    img.onerror = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(`Failed to load thumbnail: ${url}`));
    };
    img.src = url;
  });
}

export function decodeAndCacheSheetThumbPair(
  src: string,
  options?: SheetThumbDecodeOptions,
): Promise<SheetThumbPair> {
  const cached = getCachedSheetThumbPair(src);
  if (cached) return Promise.resolve(cached);

  const existing = inFlightLoads.get(src);
  if (existing) return existing;

  const precomputedBwUrl = resolvePrecomputedSheetThumbUrl(src, options?.seedKey);
  const precomputedColorUrl = resolvePrecomputedColoredSheetThumbUrl(src, options?.seedKey);

  if (typeof Image === 'undefined') {
    const bwUrl = precomputedBwUrl ?? src;
    const coloredUrl = precomputedColorUrl ?? (options?.isColoredSourceFallback ? src : null);
    setCachedSheetThumbPair(src, {
      url: bwUrl,
      isObjectUrl: false,
      coloredUrl,
      isColoredObjectUrl: false,
      isCssFallback: !precomputedColorUrl && Boolean(options?.isColoredSourceFallback),
    });
    return Promise.resolve({
      bwUrl,
      coloredUrl,
      isCssFallback: !precomputedColorUrl && Boolean(options?.isColoredSourceFallback),
    });
  }

  const promise = (async (): Promise<SheetThumbPair> => {
    // Fast path 1: precomputed static B&W + colored WebP pair (decodes natively off main thread)
    if (precomputedBwUrl) {
      try {
        const [, coloredOk] = await Promise.all([
          decodeImageElement(precomputedBwUrl),
          precomputedColorUrl
            ? decodeImageElement(precomputedColorUrl)
                .then(() => true)
                .catch(() => false)
            : Promise.resolve(false),
        ]);
        const resolvedColored = coloredOk ? precomputedColorUrl : null;
        setCachedSheetThumbPair(src, {
          url: precomputedBwUrl,
          isObjectUrl: false,
          coloredUrl: resolvedColored,
          isColoredObjectUrl: false,
          isCssFallback: false,
        });
        return { bwUrl: precomputedBwUrl, coloredUrl: resolvedColored, isCssFallback: false };
      } catch {
        // Fallback to SVG if a new sheet was added in dev before running generate:thumbs
      }
    }

    // Fast path 2: persistent on-device Cache Storage hit for external/custom SVGs (B&W + colored pair)
    if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      const [persistedBw, persistedColor] = await Promise.all([
        readPersistentThumbBlob('sheet', src),
        readPersistentThumbBlob('sheet-color', src),
      ]);
      if (persistedBw) {
        const bwBlobUrl = URL.createObjectURL(persistedBw);
        const colorBlobUrl = persistedColor ? URL.createObjectURL(persistedColor) : null;
        try {
          await Promise.all([
            decodeImageElement(bwBlobUrl),
            colorBlobUrl ? decodeImageElement(colorBlobUrl).catch(() => {}) : Promise.resolve(),
          ]);
          setCachedSheetThumbPair(src, {
            url: bwBlobUrl,
            isObjectUrl: true,
            coloredUrl: colorBlobUrl,
            isColoredObjectUrl: Boolean(colorBlobUrl),
            isCssFallback: false,
          });
          return { bwUrl: bwBlobUrl, coloredUrl: colorBlobUrl, isCssFallback: false };
        } catch {
          URL.revokeObjectURL(bwBlobUrl);
          if (colorBlobUrl) URL.revokeObjectURL(colorBlobUrl);
        }
      }
    }

    // Fallback for compiled protobuf `.pb` or inline `pb-b64:` base sheets without precomputed WebP thumbnails
    if (
      (isCompiledSheetUrl(src) || src.startsWith(PB_BASE64_SRC_PREFIX)) &&
      typeof document !== 'undefined'
    ) {
      try {
        let layer = null;
        if (src.startsWith(PB_BASE64_SRC_PREFIX)) {
          layer = decodeSheetLayerFromBase64(src.slice(PB_BASE64_SRC_PREFIX.length));
        } else {
          const res = await fetch(src);
          if (res.ok) {
            layer = await decodeSheetLayerBytes(new Uint8Array(await res.arrayBuffer()));
          }
        }
        if (layer) {
          const rawW = Math.max(1, layer.width || RASTER_THUMB_SIZE_PX);
          const rawH = Math.max(1, layer.height || RASTER_THUMB_SIZE_PX);
          const scale = Math.min(RASTER_THUMB_SIZE_PX / rawW, RASTER_THUMB_SIZE_PX / rawH);
          const w = Math.max(1, Math.round(rawW * scale));
          const h = Math.max(1, Math.round(rawH * scale));
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.fillStyle = '#FFFFFF';
            ctx.fillRect(0, 0, w, h);
            renderSheetLayerToCanvas(layer, ctx, w, h);
            const blob = await new Promise<Blob | null>((resolve) =>
              canvas.toBlob((b) => resolve(b), 'image/webp', 0.8),
            );
            canvas.width = 0;
            canvas.height = 0;
            if (blob) {
              const url = URL.createObjectURL(blob);
              setCachedSheetThumbPair(src, {
                url,
                isObjectUrl: true,
                coloredUrl: null,
                isColoredObjectUrl: false,
                isCssFallback: false,
              });
              return { bwUrl: url, coloredUrl: null, isCssFallback: false };
            }
          }
        }
      } catch {
        // Fall through
      }
    }

    // Fallback: for SVGs (e.g. external Pastelki / Open Archive / Pokemon SVGs), fetch and
    // inject explicit pixel width/height matching viewBox before decoding so Gecko (Firefox
    // Mobile) never rasterizes dimension-less SVGs into its 300x150 (2:1) default viewport.
    let img: HTMLImageElement | null = null;
    let bwOverrideImg: HTMLImageElement | null = null;
    let explicitDims: { width: number; height: number } | null = null;
    let tempSvgBlobUrl: string | null = null;
    let tempBwSvgBlobUrl: string | null = null;

    if (
      isLikelySvgSrc(src) &&
      typeof Blob !== 'undefined' &&
      typeof URL !== 'undefined' &&
      typeof URL.createObjectURL === 'function'
    ) {
      const svgText = await fetchSvgTextForThumb(src);
      const normalized = svgText ? normalizeSvgForThumb(svgText, RASTER_THUMB_SIZE_PX) : null;
      if (normalized && svgText) {
        tempSvgBlobUrl = URL.createObjectURL(
          new Blob([normalized.svg], { type: 'image/svg+xml;charset=utf-8' }),
        );
        const converted = convertColoredSvgToLineArt(svgText);
        const normalizedBw = converted.converted
          ? normalizeSvgForThumb(converted.svg, RASTER_THUMB_SIZE_PX)
          : null;
        if (normalizedBw) {
          tempBwSvgBlobUrl = URL.createObjectURL(
            new Blob([normalizedBw.svg], { type: 'image/svg+xml;charset=utf-8' }),
          );
        }
        try {
          const [decodedColor, decodedBw] = await Promise.all([
            decodeImageElement(tempSvgBlobUrl, false),
            tempBwSvgBlobUrl
              ? decodeImageElement(tempBwSvgBlobUrl, false).catch(() => null)
              : Promise.resolve(null),
          ]);
          img = decodedColor;
          bwOverrideImg = decodedBw;
          explicitDims = { width: normalized.width, height: normalized.height };
        } catch {
          URL.revokeObjectURL(tempSvgBlobUrl);
          tempSvgBlobUrl = null;
          if (tempBwSvgBlobUrl) {
            URL.revokeObjectURL(tempBwSvgBlobUrl);
            tempBwSvgBlobUrl = null;
          }
          img = null;
          bwOverrideImg = null;
        }
      }
    }

    try {
      if (!img) {
        if (isHttpUrl(src)) {
          try {
            img = await decodeImageElement(src, true);
          } catch {
            img = await decodeImageElement(src, false);
          }
        } else {
          img = await decodeImageElement(src, false);
        }
      }
      const { entry, bwBlob, colorBlob } = await rasterizeImageToThumbPair(
        img,
        src,
        options,
        explicitDims,
        bwOverrideImg,
      );
      setCachedSheetThumbPair(src, entry);
      if (bwBlob) {
        void writePersistentThumbBlob('sheet', src, bwBlob);
      }
      if (colorBlob) {
        void writePersistentThumbBlob('sheet-color', src, colorBlob);
      }
      return {
        bwUrl: entry.url,
        coloredUrl: entry.coloredUrl,
        isCssFallback: entry.isCssFallback,
      };
    } finally {
      if (tempSvgBlobUrl && typeof URL !== 'undefined') {
        URL.revokeObjectURL(tempSvgBlobUrl);
      }
      if (tempBwSvgBlobUrl && typeof URL !== 'undefined') {
        URL.revokeObjectURL(tempBwSvgBlobUrl);
      }
    }
  })().finally(() => {
    inFlightLoads.delete(src);
  });

  inFlightLoads.set(src, promise);
  return promise;
}

export async function decodeAndCacheSheetThumb(
  src: string,
  options?: SheetThumbDecodeOptions,
): Promise<string> {
  const pair = await decodeAndCacheSheetThumbPair(src, options);
  return pair.bwUrl;
}

export type ThumbPriority = 'high' | 'low';

export interface ThumbQueueJob {
  key: string;
  priority?: ThumbPriority;
  run: () => Promise<void>;
}

/**
 * Concurrency-limited, scroll-velocity-aware two-tier job scheduler for gallery thumbnails.
 * High-priority visible cards always drain before low-priority lookahead prefetches,
 * and queued jobs can be promoted or cancelled when cards scroll in or out of range.
 */
export class ThumbLoadScheduler {
  private readonly maxConcurrent: number;
  private readonly fastVelocityThreshold: number;
  private readonly settleDelayMs: number;
  private readonly pauseHighOnFastScroll: boolean;
  private readonly lowPriorityDelayMs: number;
  private readonly highQueue = new Map<string, ThumbQueueJob>();
  private readonly lowQueue = new Map<string, ThumbQueueJob>();
  private activeCount = 0;
  private activeHighCount = 0;
  private pausedForFastScroll = false;
  private lastScrollTop = 0;
  private lastScrollTimeMs = 0;
  private settleTimer: ReturnType<typeof setTimeout> | null = null;
  private lowDelayTimer: ReturnType<typeof setTimeout> | null = null;
  private lowReady = false;
  private pumpScheduled = false;
  private disposed = false;

  constructor(options?: {
    maxConcurrent?: number;
    fastVelocityThreshold?: number;
    settleDelayMs?: number;
    pauseHighOnFastScroll?: boolean;
    lowPriorityDelayMs?: number;
  }) {
    this.maxConcurrent = options?.maxConcurrent ?? MAX_CONCURRENT_THUMB_DECODES;
    this.fastVelocityThreshold =
      options?.fastVelocityThreshold ?? FAST_SCROLL_VELOCITY_PX_PER_MS;
    this.settleDelayMs = options?.settleDelayMs ?? SCROLL_SETTLE_DELAY_MS;
    this.pauseHighOnFastScroll = options?.pauseHighOnFastScroll ?? true;
    this.lowPriorityDelayMs = options?.lowPriorityDelayMs ?? 0;
    this.lowReady = this.lowPriorityDelayMs <= 0;
  }

  isPaused(): boolean {
    return this.pausedForFastScroll;
  }

  pendingCount(): number {
    return this.highQueue.size + this.lowQueue.size;
  }

  private clearLowDelayTimer(): void {
    if (this.lowDelayTimer !== null) {
      clearTimeout(this.lowDelayTimer);
      this.lowDelayTimer = null;
    }
  }

  private resetLowPriorityGate(): void {
    if (this.lowPriorityDelayMs <= 0) return;
    this.lowReady = false;
    this.clearLowDelayTimer();
  }

  private ensureLowPriorityTimer(): void {
    if (
      this.disposed ||
      this.lowReady ||
      this.lowPriorityDelayMs <= 0 ||
      this.pausedForFastScroll ||
      this.highQueue.size > 0 ||
      this.activeHighCount > 0 ||
      this.lowQueue.size === 0 ||
      this.lowDelayTimer !== null
    ) {
      return;
    }
    this.lowDelayTimer = setTimeout(() => {
      this.lowDelayTimer = null;
      if (this.disposed || this.highQueue.size > 0 || this.activeHighCount > 0) return;
      this.lowReady = true;
      this.schedulePump();
    }, this.lowPriorityDelayMs);
  }

  notifyScroll(scrollTop: number, nowMs: number = Date.now()): void {
    if (this.disposed) return;
    this.resetLowPriorityGate();
    if (this.lastScrollTimeMs > 0) {
      const dt = Math.max(1, nowMs - this.lastScrollTimeMs);
      const velocity = Math.abs(scrollTop - this.lastScrollTop) / dt;
      if (velocity >= this.fastVelocityThreshold) {
        this.pausedForFastScroll = true;
      } else if (this.pausedForFastScroll && velocity < this.fastVelocityThreshold * 0.6) {
        // Resume mid-scroll as soon as momentum decelerates instead of waiting for a full stop
        this.pausedForFastScroll = false;
        this.schedulePump();
      }
    }
    this.lastScrollTop = scrollTop;
    this.lastScrollTimeMs = nowMs;

    if (this.settleTimer !== null) {
      clearTimeout(this.settleTimer);
    }
    this.settleTimer = setTimeout(() => {
      this.settleTimer = null;
      this.pausedForFastScroll = false;
      this.schedulePump();
    }, this.settleDelayMs);
  }

  enqueue(job: ThumbQueueJob): void {
    const priority = job.priority ?? 'high';
    this.highQueue.delete(job.key);
    this.lowQueue.delete(job.key);
    if (priority === 'low') {
      this.lowQueue.set(job.key, job);
    } else {
      this.resetLowPriorityGate();
      this.highQueue.set(job.key, job);
    }
    if (!this.disposed) {
      this.schedulePump();
    }
  }

  cancel(key: string): void {
    this.highQueue.delete(key);
    this.lowQueue.delete(key);
  }

  activate(): void {
    this.disposed = false;
    this.pausedForFastScroll = false;
    this.pumpScheduled = false;
    this.lowReady = this.lowPriorityDelayMs <= 0;
    this.schedulePump();
  }

  dispose(): void {
    this.disposed = true;
    this.pumpScheduled = false;
    this.highQueue.clear();
    this.lowQueue.clear();
    if (this.settleTimer !== null) {
      clearTimeout(this.settleTimer);
      this.settleTimer = null;
    }
    this.clearLowDelayTimer();
  }

  private canRunLowJobs(): boolean {
    return (
      !this.pausedForFastScroll &&
      this.highQueue.size === 0 &&
      this.activeHighCount === 0 &&
      this.lowQueue.size > 0 &&
      this.lowReady
    );
  }

  private hasRunnableJobs(): boolean {
    if (this.highQueue.size > 0) {
      return !this.pausedForFastScroll || !this.pauseHighOnFastScroll;
    }
    return this.canRunLowJobs();
  }

  private schedulePump(): void {
    if (this.disposed) return;
    if (this.highQueue.size === 0 && this.activeHighCount === 0 && this.lowQueue.size > 0 && !this.lowReady) {
      this.ensureLowPriorityTimer();
      return;
    }
    if (this.pumpScheduled) return;
    if (this.activeCount >= this.maxConcurrent || !this.hasRunnableJobs()) return;
    this.pumpScheduled = true;

    const trigger = () => {
      this.pumpScheduled = false;
      this.pump();
    };

    if (typeof queueMicrotask === 'function') {
      queueMicrotask(trigger);
    } else {
      void Promise.resolve().then(trigger);
    }
  }

  private pump(): void {
    if (this.disposed) return;
    while (this.activeCount < this.maxConcurrent && this.hasRunnableJobs()) {
      const isHigh = this.highQueue.size > 0;
      const targetQueue = isHigh ? this.highQueue : this.canRunLowJobs() ? this.lowQueue : null;
      if (!targetQueue) break;
      const firstKey = targetQueue.keys().next().value as string | undefined;
      if (!firstKey) break;
      const job = targetQueue.get(firstKey);
      targetQueue.delete(firstKey);
      if (!job) continue;

      this.activeCount += 1;
      if (isHigh) this.activeHighCount += 1;
      void job
        .run()
        .catch(() => {
          // Individual job errors are handled inside the job
        })
        .finally(() => {
          this.activeCount = Math.max(0, this.activeCount - 1);
          if (isHigh) {
            this.activeHighCount = Math.max(0, this.activeHighCount - 1);
          }
          this.schedulePump();
        });
    }
    if (this.highQueue.size === 0 && this.activeHighCount === 0 && this.lowQueue.size > 0 && !this.lowReady) {
      this.ensureLowPriorityTimer();
    }
  }
}
