import { StrokeTool } from '../../gen/coloring/v1/artwork_pb';
import { hexToRgb, normalizeHex } from '../color';
import {
  renderStrokeToScratch,
  type StrokePointLike,
} from '../strokeRenderer';
import { hslToRgb, rgbToHsl } from './pigmentMix';
import {
  getBrushRuntimeSpec,
  isDirectBlendStrokeTool,
  renderCustomBrushStroke,
} from './runtimeRegistry';

const MAX_PREVIEW_CACHE_ENTRIES = 128;
const previewCache = new Map<string, HTMLCanvasElement>();

// Reusable offscreen scratch buffers so preview generation never churns WebKit GPU textures
let sharedDirectPaintCanvas: HTMLCanvasElement | null = null;
let sharedDirectPaintCtx: CanvasRenderingContext2D | null = null;
let sharedScratchCanvas: HTMLCanvasElement | null = null;
let sharedScratchCtx: CanvasRenderingContext2D | null = null;

function acquireReusableCanvas(
  kind: 'direct' | 'scratch',
  pxW: number,
  pxH: number,
): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
  if (kind === 'direct') {
    if (!sharedDirectPaintCanvas) {
      sharedDirectPaintCanvas = document.createElement('canvas');
      sharedDirectPaintCtx = sharedDirectPaintCanvas.getContext('2d', { willReadFrequently: true });
    }
    if (!sharedDirectPaintCtx) return null;
    if (sharedDirectPaintCanvas.width !== pxW || sharedDirectPaintCanvas.height !== pxH) {
      sharedDirectPaintCanvas.width = pxW;
      sharedDirectPaintCanvas.height = pxH;
    } else {
      sharedDirectPaintCtx.clearRect(0, 0, pxW, pxH);
    }
    return { canvas: sharedDirectPaintCanvas, ctx: sharedDirectPaintCtx };
  }
  if (!sharedScratchCanvas) {
    sharedScratchCanvas = document.createElement('canvas');
    sharedScratchCtx = sharedScratchCanvas.getContext('2d');
  }
  if (!sharedScratchCtx) return null;
  if (sharedScratchCanvas.width !== pxW || sharedScratchCanvas.height !== pxH) {
    sharedScratchCanvas.width = pxW;
    sharedScratchCanvas.height = pxH;
  } else {
    sharedScratchCtx.clearRect(0, 0, pxW, pxH);
  }
  return { canvas: sharedScratchCanvas, ctx: sharedScratchCtx };
}

/**
 * Generates a natural S-curve preview stroke with light -> heavy -> light pressure,
 * subtle stylus tilt variation, and realistic timing for velocity-sensitive ink brushes.
 */
function buildPreviewStrokePoints(tool: StrokeTool): StrokePointLike[] {
  const count = 20;
  const pts: StrokePointLike[] = [];
  const tiltPeak =
    tool === StrokeTool.CHARCOAL ? 0.62 : tool === StrokeTool.PENCIL || tool === StrokeTool.CRAYON ? 0.36 : 0.14;

  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    const x = 0.08 + t * 0.84;
    const y = 0.52 - Math.sin(t * Math.PI * 2) * 0.24;
    // Expressive pressure envelope: light entry -> full belly -> tapered exit
    const pressure = 0.18 + Math.sin(t * Math.PI) * 0.78;
    const tilt = tiltPeak * Math.sin(t * Math.PI);
    // Slightly faster at ends, slower in the belly for ink speed dynamics
    const dtMs = i === 0 ? 0 : 12 + Math.sin(t * Math.PI) * 20;
    pts.push({
      x,
      y,
      pressure,
      tilt,
      dtMs,
      twist: 0,
      azimuth: 0.45,
    });
  }
  return pts;
}

const PREVIEW_POINTS_CACHE = new Map<StrokeTool, StrokePointLike[]>();

function getPreviewPoints(tool: StrokeTool): StrokePointLike[] {
  let pts = PREVIEW_POINTS_CACHE.get(tool);
  if (!pts) {
    pts = buildPreviewStrokePoints(tool);
    PREVIEW_POINTS_CACHE.set(tool, pts);
  }
  return pts;
}

function getPreviewNormalizedSize(tool: StrokeTool): number {
  switch (tool) {
    case StrokeTool.MONOLINE:
      return 0.055;
    case StrokeTool.PEN:
      return 0.095;
    case StrokeTool.PENCIL:
      return 0.095;
    case StrokeTool.BRUSH_PEN:
      return 0.115;
    case StrokeTool.CHARCOAL:
      return 0.155;
    case StrokeTool.NEON:
      return 0.11;
    case StrokeTool.GLITTER:
      return 0.135;
    case StrokeTool.SPLATTER:
      return 0.135;
    case StrokeTool.AIRBRUSH:
      return 0.165;
    case StrokeTool.WATERCOLOR:
      return 0.155;
    case StrokeTool.SMUDGE:
      return 0.15;
    default:
      return 0.125;
  }
}

function clampPreviewL(l: number): number {
  return Math.max(0.42, Math.min(0.68, l));
}

function contrastingBackdropColor(hex: string): string {
  const rgb = hexToRgb(normalizeHex(hex));
  const hsl = rgbToHsl(rgb.r, rgb.g, rgb.b);
  const shifted = hslToRgb((hsl.h + 150) % 360, Math.max(0.55, hsl.s * 0.85), 0.62);
  return `rgb(${shifted.r},${shifted.g},${shifted.b})`;
}

function relativeLuminance(r: number, g: number, b: number): number {
  const toLin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
}

function contrastRatio(lumA: number, lumB: number): number {
  const hi = Math.max(lumA, lumB);
  const lo = Math.min(lumA, lumB);
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * Returns true when `hex` needs a dark slate preview card backdrop for crisp visibility
 * (pure white, off-whites, light grays, and pale pastels with low contrast on white paper).
 */
export function brushPreviewNeedsDarkBackdrop(tool: StrokeTool, hex: string): boolean {
  if (tool === StrokeTool.NEON) return true;
  const rgb = hexToRgb(normalizeHex(hex));
  const lum = relativeLuminance(rgb.r, rgb.g, rgb.b);
  // White paper has relative luminance ~1.0; anything under 2.4:1 contrast washes out on white
  return contrastRatio(lum, 1) < 2.4;
}

function getPreviewPixelDims(widthCss: number, heightCss: number): { pxW: number; pxH: number } {
  const dpr =
    typeof window !== 'undefined' ? Math.max(1, Math.min(1.5, window.devicePixelRatio || 1)) : 1;
  return {
    pxW: Math.max(2, Math.round(widthCss * dpr)),
    pxH: Math.max(2, Math.round(heightCss * dpr)),
  };
}

function getPreviewCacheKey(
  tool: StrokeTool,
  normColor: string,
  pxW: number,
  pxH: number,
  isDarkTheme: boolean,
): string {
  return `${tool}:${normColor}:${pxW}x${pxH}:${isDarkTheme ? 'd' : 'l'}`;
}

export function hasCachedBrushPreview(
  tool: StrokeTool,
  color: string,
  widthCss: number,
  heightCss: number,
  isDarkTheme = false,
): boolean {
  const { pxW, pxH } = getPreviewPixelDims(widthCss, heightCss);
  return previewCache.has(getPreviewCacheKey(tool, normalizeHex(color), pxW, pxH, isDarkTheme));
}

/**
 * Renders a deterministic live brush example S-curve for `tool` in `color` into a cached
 * offscreen canvas, then blits it into `targetCanvas`.
 */
export function renderBrushPreviewToCanvas(
  targetCanvas: HTMLCanvasElement,
  tool: StrokeTool,
  color: string,
  widthCss: number,
  heightCss: number,
  isDarkTheme = false,
): void {
  const { pxW, pxH } = getPreviewPixelDims(widthCss, heightCss);
  if (targetCanvas.width !== pxW || targetCanvas.height !== pxH) {
    targetCanvas.width = pxW;
    targetCanvas.height = pxH;
  }
  const outCtx = targetCanvas.getContext('2d');
  if (!outCtx) return;

  const normColor = normalizeHex(color);
  const cacheKey = getPreviewCacheKey(tool, normColor, pxW, pxH, isDarkTheme);
  const cached = previewCache.get(cacheKey);
  if (cached) {
    previewCache.delete(cacheKey);
    previewCache.set(cacheKey, cached);
    outCtx.clearRect(0, 0, pxW, pxH);
    outCtx.drawImage(cached, 0, 0);
    return;
  }

  const off = document.createElement('canvas');
  off.width = pxW;
  off.height = pxH;
  const ctx = off.getContext('2d');
  if (!ctx) return;

  const spec = getBrushRuntimeSpec(tool);

  // Pick dark slate whenever the current color has poor contrast on white paper (white, off-white, pale pastels)
  // or for Neon glow; otherwise use crisp paper white.
  const needsDarkBackdrop = brushPreviewNeedsDarkBackdrop(tool, normColor);
  const bg = needsDarkBackdrop ? '#1E222D' : isDarkTheme ? '#F4F3EE' : '#FFFFFF';
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, pxW, pxH);

  const points = getPreviewPoints(tool);
  const previewSize = getPreviewNormalizedSize(tool);
  const previewOpacity = Math.max(0.68, spec.defaultOpacity);
  const seed = 4242 + tool * 97;

  if (isDirectBlendStrokeTool(tool)) {
    // Render direct-blend strokes on a transparent paint layer (just like the real canvas!)
    // so Watercolor and Oil Pastel never sample the dark preview backdrop as wet paint.
    const surface = acquireReusableCanvas('direct', pxW, pxH);
    if (surface) {
      const { canvas: paintLayer, ctx: pCtx } = surface;
      if (tool === StrokeTool.SMUDGE) {
        // Paint 3 crisp rounded vertical pigment bars on the left/center, then drag a bold
        // high-intensity Smudge sweep across them into clean paper so the smear is unmistakable
        const rgb = hexToRgb(normColor);
        const hsl = rgbToHsl(rgb.r, rgb.g, rgb.b);
        const midRgb = hslToRgb((hsl.h + 55) % 360, Math.max(0.62, hsl.s * 0.9), clampPreviewL(hsl.l));
        const endRgb = hslToRgb((hsl.h + 150) % 360, Math.max(0.62, hsl.s * 0.9), clampPreviewL(hsl.l));
        const barColors = [
          normColor,
          `rgb(${midRgb.r},${midRgb.g},${midRgb.b})`,
          `rgb(${endRgb.r},${endRgb.g},${endRgb.b})`,
        ];
        const barW = pxW * 0.14;
        const barH = pxH * 0.68;
        const barY = pxH * 0.16;
        const barR = Math.max(3, barW * 0.35);
        for (let b = 0; b < barColors.length; b++) {
          const bx = pxW * (0.12 + b * 0.19);
          pCtx.fillStyle = barColors[b];
          pCtx.beginPath();
          pCtx.roundRect?.(bx, barY, barW, barH, barR);
          if (!pCtx.roundRect) {
            pCtx.rect(bx, barY, barW, barH);
          }
          pCtx.fill();
        }
        // Two smooth rightward finger-smear passes pulling color clearly across the stripes & out into paper
        const upperSmear: StrokePointLike[] = [];
        const lowerSmear: StrokePointLike[] = [];
        const smearCount = 14;
        for (let i = 0; i < smearCount; i++) {
          const t = i / (smearCount - 1);
          upperSmear.push({
            x: 0.16 + t * 0.72,
            y: 0.38 - Math.sin(t * Math.PI) * 0.08,
            pressure: 0.85,
            tilt: 0,
            dtMs: i === 0 ? 0 : 12,
            twist: 0,
            azimuth: 0,
          });
          lowerSmear.push({
            x: 0.16 + t * 0.72,
            y: 0.64 + Math.sin(t * Math.PI) * 0.08,
            pressure: 0.85,
            tilt: 0,
            dtMs: i === 0 ? 0 : 12,
            twist: 0,
            azimuth: 0,
          });
        }
        renderCustomBrushStroke(
          pCtx,
          paintLayer,
          { tool, color: normColor, opacity: 0.95, size: 0.15, seed, points: upperSmear },
          pxW,
          pxH,
        );
        renderCustomBrushStroke(
          pCtx,
          paintLayer,
          { tool, color: normColor, opacity: 0.95, size: 0.15, seed: seed + 1, points: lowerSmear },
          pxW,
          pxH,
        );
        ctx.drawImage(paintLayer, 0, 0);
      } else {
        if (tool === StrokeTool.OIL_PASTEL || tool === StrokeTool.WATERCOLOR) {
          const contrast = contrastingBackdropColor(normColor);
          pCtx.save();
          pCtx.globalAlpha = tool === StrokeTool.WATERCOLOR ? 0.42 : 0.56;
          pCtx.fillStyle = contrast;
          pCtx.beginPath();
          pCtx.roundRect?.(pxW * 0.32, pxH * 0.16, pxW * 0.36, pxH * 0.68, Math.max(4, pxH * 0.14));
          if (!pCtx.roundRect) {
            pCtx.rect(pxW * 0.32, pxH * 0.16, pxW * 0.36, pxH * 0.68);
          }
          pCtx.fill();
          pCtx.restore();
        }
        renderCustomBrushStroke(
          pCtx,
          paintLayer,
          {
            tool,
            color: normColor,
            opacity: needsDarkBackdrop ? Math.max(0.84, previewOpacity) : previewOpacity,
            size: previewSize,
            seed,
            points,
          },
          pxW,
          pxH,
        );
        ctx.drawImage(paintLayer, 0, 0);
      }
    }
  } else {
    const surface = acquireReusableCanvas('scratch', pxW, pxH);
    if (surface) {
      const { canvas: scratch, ctx: sCtx } = surface;
      if (spec.renderSegment) {
        renderCustomBrushStroke(
          sCtx,
          null,
          {
            tool,
            color: normColor,
            opacity: 1,
            size: previewSize,
            seed,
            points,
          },
          pxW,
          pxH,
        );
      } else {
        renderStrokeToScratch(
          sCtx,
          {
            tool,
            color: normColor,
            size: previewSize,
            seed,
            points,
          },
          pxW,
          pxH,
        );
      }

      ctx.save();
      // On dark contrast backdrops, always composite source-over so multiply brushes (Marker)
      // in pale colors don't darken into the slate backdrop and vanish!
      ctx.globalCompositeOperation = needsDarkBackdrop
        ? 'source-over'
        : spec.getCompositeOperation(previewOpacity, normColor);
      ctx.globalAlpha = needsDarkBackdrop ? Math.max(0.86, previewOpacity) : previewOpacity;
      ctx.drawImage(scratch, 0, 0);
      ctx.restore();
    }
  }

  // Maintain bounded LRU cache
  if (previewCache.size >= MAX_PREVIEW_CACHE_ENTRIES) {
    const oldestKey = previewCache.keys().next().value;
    if (oldestKey !== undefined) {
      const oldCanvas = previewCache.get(oldestKey);
      if (oldCanvas) {
        oldCanvas.width = 0;
        oldCanvas.height = 0;
      }
      previewCache.delete(oldestKey);
    }
  }
  previewCache.set(cacheKey, off);

  outCtx.clearRect(0, 0, pxW, pxH);
  outCtx.drawImage(off, 0, 0);
}

interface QueuedPreviewJob {
  targetCanvas: HTMLCanvasElement;
  tool: StrokeTool;
  color: string;
  widthCss: number;
  heightCss: number;
  isDarkTheme: boolean;
  cancelled: boolean;
}

const previewRenderQueue: QueuedPreviewJob[] = [];
let previewQueueRafId: number | null = null;

function drainPreviewRenderQueue(): void {
  previewQueueRafId = null;
  const start = typeof performance !== 'undefined' ? performance.now() : 0;
  let rendered = 0;
  while (previewRenderQueue.length > 0) {
    const job = previewRenderQueue.shift()!;
    if (job.cancelled) continue;
    renderBrushPreviewToCanvas(
      job.targetCanvas,
      job.tool,
      job.color,
      job.widthCss,
      job.heightCss,
      job.isDarkTheme,
    );
    rendered++;
    // Yield after ~5ms or at least 1 uncached heavy brush so opening/scrolling stays 60-120fps
    if (typeof performance !== 'undefined' && performance.now() - start >= 5 && rendered >= 1) {
      break;
    }
  }
  if (previewRenderQueue.length > 0 && typeof requestAnimationFrame !== 'undefined') {
    previewQueueRafId = requestAnimationFrame(drainPreviewRenderQueue);
  }
}

/**
 * Schedules a brush preview render without blocking the UI thread on menu open or tab switches.
 * Cache hits blit synchronously on the same frame; misses paint the backdrop immediately and
 * stream onto the canvas across consecutive animation frames.
 */
export function scheduleBrushPreviewRender(
  targetCanvas: HTMLCanvasElement,
  tool: StrokeTool,
  color: string,
  widthCss: number,
  heightCss: number,
  isDarkTheme = false,
): () => void {
  const normColor = normalizeHex(color);
  if (hasCachedBrushPreview(tool, normColor, widthCss, heightCss, isDarkTheme)) {
    renderBrushPreviewToCanvas(targetCanvas, tool, normColor, widthCss, heightCss, isDarkTheme);
    return () => {};
  }

  // Paint the matching backdrop immediately so there is never an empty flash while queued
  const { pxW, pxH } = getPreviewPixelDims(widthCss, heightCss);
  if (targetCanvas.width !== pxW || targetCanvas.height !== pxH) {
    targetCanvas.width = pxW;
    targetCanvas.height = pxH;
  }
  const outCtx = targetCanvas.getContext('2d');
  if (outCtx) {
    const needsDark = brushPreviewNeedsDarkBackdrop(tool, normColor);
    outCtx.fillStyle = needsDark ? '#1E222D' : isDarkTheme ? '#F4F3EE' : '#FFFFFF';
    outCtx.fillRect(0, 0, pxW, pxH);
  }

  if (typeof requestAnimationFrame === 'undefined') {
    renderBrushPreviewToCanvas(targetCanvas, tool, normColor, widthCss, heightCss, isDarkTheme);
    return () => {};
  }

  const job: QueuedPreviewJob = {
    targetCanvas,
    tool,
    color: normColor,
    widthCss,
    heightCss,
    isDarkTheme,
    cancelled: false,
  };
  previewRenderQueue.push(job);
  if (previewQueueRafId === null) {
    previewQueueRafId = requestAnimationFrame(drainPreviewRenderQueue);
  }
  return () => {
    job.cancelled = true;
  };
}

/**
 * Renders a crisp visual preview for the Fill Bucket tool in the active color (a clean
 * stained-glass/coloring-book region flooded seamlessly up to bold ink borders).
 */
export function renderFillPreviewToCanvas(
  targetCanvas: HTMLCanvasElement,
  color: string,
  widthCss: number,
  heightCss: number,
  isDarkTheme = false,
): void {
  const { pxW, pxH } = getPreviewPixelDims(widthCss, heightCss);
  if (targetCanvas.width !== pxW || targetCanvas.height !== pxH) {
    targetCanvas.width = pxW;
    targetCanvas.height = pxH;
  }
  const ctx = targetCanvas.getContext('2d');
  if (!ctx) return;

  const normColor = normalizeHex(color);
  const needsDark = brushPreviewNeedsDarkBackdrop(StrokeTool.MARKER, normColor);
  const bg = needsDark ? '#1E222D' : isDarkTheme ? '#F4F3EE' : '#FFFFFF';
  const outline = needsDark ? 'rgba(255,255,255,0.68)' : '#232329';

  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, pxW, pxH);

  // Three simple geometric coloring-page cells, with the left & center cleanly flooded in `normColor`
  const padY = pxH * 0.16;
  const h = pxH - padY * 2;
  const r = Math.max(4, h * 0.24);
  const w1 = pxW * 0.34;
  const w2 = pxW * 0.32;
  const w3 = pxW * 0.18;
  const gap = pxW * 0.035;
  const x1 = pxW * 0.06;
  const x2 = x1 + w1 + gap;
  const x3 = x2 + w2 + gap;

  const drawCell = (x: number, w: number, filled: boolean, alpha = 1) => {
    ctx.save();
    ctx.beginPath();
    ctx.roundRect?.(x, padY, w, h, r);
    if (!ctx.roundRect) ctx.rect(x, padY, w, h);
    if (filled) {
      ctx.globalAlpha = alpha;
      ctx.fillStyle = normColor;
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    ctx.strokeStyle = outline;
    ctx.lineWidth = Math.max(1.5, pxH * 0.045);
    ctx.stroke();
    ctx.restore();
  };

  drawCell(x1, w1, true, 1);
  drawCell(x2, w2, true, 0.72);
  drawCell(x3, w3, false);

  // Small glossy specular dot in the primary filled region
  ctx.save();
  ctx.fillStyle = needsDark ? 'rgba(0,0,0,0.16)' : 'rgba(255,255,255,0.45)';
  ctx.beginPath();
  ctx.ellipse(x1 + w1 * 0.22, padY + h * 0.3, Math.max(2, h * 0.11), Math.max(1.4, h * 0.06), -0.35, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}
