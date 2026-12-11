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

export const MAX_RASTER_THUMB_CACHE = 1500;
export const FAST_SCROLL_VELOCITY_PX_PER_MS = 2.8;
export const SCROLL_SETTLE_DELAY_MS = 70;
export const MAX_CONCURRENT_THUMB_DECODES = 3;
export const MAX_CONCURRENT_PRECOMPUTED_DECODES = 12;
export const PERSISTENT_THUMB_CACHE_NAME = 'color-me-thumb-cache-v2';
const LEGACY_PERSISTENT_THUMB_CACHE_NAMES = ['color-me-thumb-cache-v1'] as const;
const MAX_PERSISTENT_THUMB_ENTRIES = 600;
const PERSISTENT_PRUNE_INTERVAL = 25;
const RASTER_THUMB_SIZE_PX = 480;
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

interface CacheEntry {
  url: string;
  isObjectUrl: boolean;
}

const thumbCache = new Map<string, CacheEntry>();
const inFlightLoads = new Map<string, Promise<string>>();

let scratchCanvas: HTMLCanvasElement | null = null;
let scratchCtx: CanvasRenderingContext2D | null = null;

/**
 * Maps a bundled `/sheets/<name>.svg` URL to its precomputed `/sheet-thumbs/<name>.webp` URL.
 * Returns `null` for external URLs, data URIs, or non-sheet paths.
 */
export function resolvePrecomputedSheetThumbUrl(src: string): string | null {
  if (!src || src.startsWith('data:') || /^https?:\/\//i.test(src)) return null;
  const match = src.match(/^(?:\.\/|\/)?sheets\/([^/?#]+)\.svg(?:[?#].*)?$/i);
  if (!match) return null;
  const prefix = src.startsWith('./') ? './sheet-thumbs/' : '/sheet-thumbs/';
  return `${prefix}${match[1]}.webp`;
}

export function getCachedSheetThumbSrc(src: string): string | null {
  const hit = thumbCache.get(src);
  if (!hit) return null;
  // Refresh LRU recency
  thumbCache.delete(src);
  thumbCache.set(src, hit);
  return hit.url;
}

export function setCachedSheetThumbSrc(src: string, url: string, isObjectUrl: boolean): void {
  const existing = thumbCache.get(src);
  if (existing) {
    if (existing.isObjectUrl && existing.url !== url && typeof URL !== 'undefined') {
      URL.revokeObjectURL(existing.url);
    }
    thumbCache.delete(src);
  }
  thumbCache.set(src, { url, isObjectUrl });
  while (thumbCache.size > MAX_RASTER_THUMB_CACHE) {
    const oldestKey = thumbCache.keys().next().value as string | undefined;
    if (!oldestKey) break;
    const oldest = thumbCache.get(oldestKey);
    thumbCache.delete(oldestKey);
    if (oldest?.isObjectUrl && typeof URL !== 'undefined') {
      URL.revokeObjectURL(oldest.url);
    }
  }
}

export function clearSheetThumbCacheForTests(): void {
  for (const entry of thumbCache.values()) {
    if (entry.isObjectUrl && typeof URL !== 'undefined') {
      URL.revokeObjectURL(entry.url);
    }
  }
  thumbCache.clear();
  inFlightLoads.clear();
}

function buildPersistentCacheKey(namespace: 'sheet' | 'book', key: string): string {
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

export async function readPersistentThumbBlob(
  namespace: 'sheet' | 'book',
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
  namespace: 'sheet' | 'book',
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

function getScratchCanvas(): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  if (typeof document === 'undefined') return null;
  if (!scratchCanvas) {
    scratchCanvas = document.createElement('canvas');
    scratchCanvas.width = RASTER_THUMB_SIZE_PX;
    scratchCanvas.height = RASTER_THUMB_SIZE_PX;
    scratchCtx = scratchCanvas.getContext('2d', { alpha: false });
  }
  if (!scratchCtx) return null;
  return { canvas: scratchCanvas, ctx: scratchCtx };
}

async function rasterizeImageToThumbUrl(
  img: HTMLImageElement,
  originalSrc: string,
): Promise<{ entry: CacheEntry; blob: Blob | null }> {
  if (
    !isLikelySvgSrc(originalSrc) ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return { entry: { url: originalSrc, isObjectUrl: false }, blob: null };
  }
  const scratch = getScratchCanvas();
  if (!scratch) {
    return { entry: { url: originalSrc, isObjectUrl: false }, blob: null };
  }

  const natW = img.naturalWidth || RASTER_THUMB_SIZE_PX;
  const natH = img.naturalHeight || RASTER_THUMB_SIZE_PX;
  const scale = Math.min(RASTER_THUMB_SIZE_PX / natW, RASTER_THUMB_SIZE_PX / natH);
  const drawW = Math.max(1, Math.round(natW * scale));
  const drawH = Math.max(1, Math.round(natH * scale));

  const { canvas, ctx } = scratch;
  if (canvas.width !== drawW || canvas.height !== drawH) {
    canvas.width = drawW;
    canvas.height = drawH;
  }
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, drawW, drawH);

  try {
    ctx.drawImage(img, 0, 0, drawW, drawH);
    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.84);
    });
    if (blob && blob.size > 0) {
      return {
        entry: { url: URL.createObjectURL(blob), isObjectUrl: true },
        blob,
      };
    }
  } catch {
    // Tainted cross-origin SVG or canvas restriction: fall back to direct src
  }
  return { entry: { url: originalSrc, isObjectUrl: false }, blob: null };
}

const THUMB_DECODE_TIMEOUT_MS = 15_000;

function decodeImageElement(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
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

export function decodeAndCacheSheetThumb(src: string): Promise<string> {
  const cached = getCachedSheetThumbSrc(src);
  if (cached) return Promise.resolve(cached);

  const existing = inFlightLoads.get(src);
  if (existing) return existing;

  const precomputedUrl = resolvePrecomputedSheetThumbUrl(src);

  if (typeof Image === 'undefined') {
    const target = precomputedUrl ?? src;
    setCachedSheetThumbSrc(src, target, false);
    return Promise.resolve(target);
  }

  const promise = (async () => {
    // Fast path 1: precomputed static WebP thumbnail (decodes natively off main thread)
    if (precomputedUrl) {
      try {
        await decodeImageElement(precomputedUrl);
        setCachedSheetThumbSrc(src, precomputedUrl, false);
        return precomputedUrl;
      } catch {
        // Fallback to SVG if a new sheet was added in dev before running generate:thumbs
      }
    }

    // Fast path 2: persistent on-device Cache Storage hit for external/custom SVGs
    if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      const persistedBlob = await readPersistentThumbBlob('sheet', src);
      if (persistedBlob) {
        const blobUrl = URL.createObjectURL(persistedBlob);
        try {
          await decodeImageElement(blobUrl);
          setCachedSheetThumbSrc(src, blobUrl, true);
          return blobUrl;
        } catch {
          URL.revokeObjectURL(blobUrl);
        }
      }
    }

    // Fallback: decode original SVG/image once, rasterize to 280px JPEG, and persist
    const img = await decodeImageElement(src);
    const { entry, blob } = await rasterizeImageToThumbUrl(img, src);
    setCachedSheetThumbSrc(src, entry.url, entry.isObjectUrl);
    if (blob) {
      void writePersistentThumbBlob('sheet', src, blob);
    }
    return entry.url;
  })().finally(() => {
    inFlightLoads.delete(src);
  });

  inFlightLoads.set(src, promise);
  return promise;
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
  private readonly highQueue = new Map<string, ThumbQueueJob>();
  private readonly lowQueue = new Map<string, ThumbQueueJob>();
  private activeCount = 0;
  private pausedForFastScroll = false;
  private lastScrollTop = 0;
  private lastScrollTimeMs = 0;
  private settleTimer: ReturnType<typeof setTimeout> | null = null;
  private pumpScheduled = false;
  private disposed = false;

  constructor(options?: {
    maxConcurrent?: number;
    fastVelocityThreshold?: number;
    settleDelayMs?: number;
    pauseHighOnFastScroll?: boolean;
  }) {
    this.maxConcurrent = options?.maxConcurrent ?? MAX_CONCURRENT_THUMB_DECODES;
    this.fastVelocityThreshold =
      options?.fastVelocityThreshold ?? FAST_SCROLL_VELOCITY_PX_PER_MS;
    this.settleDelayMs = options?.settleDelayMs ?? SCROLL_SETTLE_DELAY_MS;
    this.pauseHighOnFastScroll = options?.pauseHighOnFastScroll ?? true;
  }

  isPaused(): boolean {
    return this.pausedForFastScroll;
  }

  pendingCount(): number {
    return this.highQueue.size + this.lowQueue.size;
  }

  notifyScroll(scrollTop: number, nowMs: number = Date.now()): void {
    if (this.disposed) return;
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
  }

  private hasRunnableJobs(): boolean {
    if (this.pausedForFastScroll) {
      return !this.pauseHighOnFastScroll && this.highQueue.size > 0;
    }
    return this.pendingCount() > 0;
  }

  private schedulePump(): void {
    if (this.disposed || this.pumpScheduled) return;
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
      const targetQueue =
        this.highQueue.size > 0
          ? this.highQueue
          : this.pausedForFastScroll
            ? null
            : this.lowQueue;
      if (!targetQueue) break;
      const firstKey = targetQueue.keys().next().value as string | undefined;
      if (!firstKey) break;
      const job = targetQueue.get(firstKey);
      targetQueue.delete(firstKey);
      if (!job) continue;

      this.activeCount += 1;
      void job
        .run()
        .catch(() => {
          // Individual job errors are handled inside the job
        })
        .finally(() => {
          this.activeCount = Math.max(0, this.activeCount - 1);
          this.schedulePump();
        });
    }
  }
}
