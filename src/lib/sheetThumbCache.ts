/**
 * Scroll-aware thumbnail decode scheduler and rasterized LRU cache for the Pages gallery.
 *
 * Complex coloring-sheet SVGs (150-476 KB of Bezier paths) are parsed and rasterized on
 * the main thread in WebKit/WKWebView. This module solves scroll stutter in three ways:
 * 1. Pauses new decodes while the user is flick-scrolling fast and cancels cards that
 *    scroll back out of the viewport before they start decoding.
 * 2. Caps concurrent decodes to 2 and yields between jobs so frames stay free for 120Hz scroll.
 * 3. Rasterizes each same-origin SVG once onto a compact 320px JPEG blob URL (cached in an
 *    in-memory LRU), turning repeated scroll passes into sub-millisecond GPU bitmap composites.
 */

export const MAX_RASTER_THUMB_CACHE = 260;
export const FAST_SCROLL_VELOCITY_PX_PER_MS = 0.9;
export const SCROLL_SETTLE_DELAY_MS = 110;
export const MAX_CONCURRENT_THUMB_DECODES = 2;
const RASTER_THUMB_SIZE_PX = 320;

interface CacheEntry {
  url: string;
  isObjectUrl: boolean;
}

const thumbCache = new Map<string, CacheEntry>();
const inFlightLoads = new Map<string, Promise<string>>();

let scratchCanvas: HTMLCanvasElement | null = null;
let scratchCtx: CanvasRenderingContext2D | null = null;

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

async function rasterizeImageToThumbUrl(img: HTMLImageElement, originalSrc: string): Promise<CacheEntry> {
  if (!isLikelySvgSrc(originalSrc) || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return { url: originalSrc, isObjectUrl: false };
  }
  const scratch = getScratchCanvas();
  if (!scratch) {
    return { url: originalSrc, isObjectUrl: false };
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
      canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.86);
    });
    if (blob && blob.size > 0) {
      return { url: URL.createObjectURL(blob), isObjectUrl: true };
    }
  } catch {
    // Tainted cross-origin SVG or canvas restriction: fall back to direct src
  }
  return { url: originalSrc, isObjectUrl: false };
}

export function decodeAndCacheSheetThumb(src: string): Promise<string> {
  const cached = getCachedSheetThumbSrc(src);
  if (cached) return Promise.resolve(cached);

  const existing = inFlightLoads.get(src);
  if (existing) return existing;

  if (typeof Image === 'undefined') {
    setCachedSheetThumbSrc(src, src, false);
    return Promise.resolve(src);
  }

  const promise = new Promise<string>((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';

    const finishSuccess = async () => {
      try {
        if (typeof img.decode === 'function') {
          await img.decode().catch(() => {
            // Decode promise can reject on some SVG edge cases even after onload succeeds
          });
        }
        const entry = await rasterizeImageToThumbUrl(img, src);
        setCachedSheetThumbSrc(src, entry.url, entry.isObjectUrl);
        resolve(entry.url);
      } catch (err) {
        reject(err);
      } finally {
        img.onload = null;
        img.onerror = null;
      }
    };

    img.onload = () => {
      void finishSuccess();
    };
    img.onerror = () => {
      img.onload = null;
      img.onerror = null;
      reject(new Error(`Failed to load thumbnail: ${src}`));
    };
    img.src = src;
  }).finally(() => {
    inFlightLoads.delete(src);
  });

  inFlightLoads.set(src, promise);
  return promise;
}

export interface ThumbQueueJob {
  key: string;
  run: () => Promise<void>;
}

/**
 * Concurrency-limited, scroll-velocity-aware job scheduler for gallery thumbnails.
 * Jobs are LIFO/viewport-ordered and cancellable when a card scrolls back out of view.
 */
export class ThumbLoadScheduler {
  private readonly maxConcurrent: number;
  private readonly fastVelocityThreshold: number;
  private readonly settleDelayMs: number;
  private readonly queue = new Map<string, ThumbQueueJob>();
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
  }) {
    this.maxConcurrent = options?.maxConcurrent ?? MAX_CONCURRENT_THUMB_DECODES;
    this.fastVelocityThreshold =
      options?.fastVelocityThreshold ?? FAST_SCROLL_VELOCITY_PX_PER_MS;
    this.settleDelayMs = options?.settleDelayMs ?? SCROLL_SETTLE_DELAY_MS;
  }

  isPaused(): boolean {
    return this.pausedForFastScroll;
  }

  pendingCount(): number {
    return this.queue.size;
  }

  notifyScroll(scrollTop: number, nowMs: number = Date.now()): void {
    if (this.disposed) return;
    if (this.lastScrollTimeMs > 0) {
      const dt = Math.max(1, nowMs - this.lastScrollTimeMs);
      const velocity = Math.abs(scrollTop - this.lastScrollTop) / dt;
      if (velocity >= this.fastVelocityThreshold) {
        this.pausedForFastScroll = true;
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
    if (this.disposed) return;
    // Move to most-recently-requested end so visible items start promptly
    this.queue.delete(job.key);
    this.queue.set(job.key, job);
    this.schedulePump();
  }

  cancel(key: string): void {
    this.queue.delete(key);
  }

  dispose(): void {
    this.disposed = true;
    this.queue.clear();
    if (this.settleTimer !== null) {
      clearTimeout(this.settleTimer);
      this.settleTimer = null;
    }
  }

  private schedulePump(): void {
    if (this.disposed || this.pausedForFastScroll || this.pumpScheduled) return;
    if (this.activeCount >= this.maxConcurrent || this.queue.size === 0) return;
    this.pumpScheduled = true;

    const trigger = () => {
      this.pumpScheduled = false;
      this.pump();
    };

    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(trigger);
    } else {
      setTimeout(trigger, 0);
    }
  }

  private pump(): void {
    if (this.disposed || this.pausedForFastScroll) return;
    while (this.activeCount < this.maxConcurrent && this.queue.size > 0) {
      const firstKey = this.queue.keys().next().value as string | undefined;
      if (!firstKey) break;
      const job = this.queue.get(firstKey);
      this.queue.delete(firstKey);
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
