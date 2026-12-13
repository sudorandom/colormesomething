import { StrokeTool } from '../gen/coloring/v1/artwork_pb';
import { getBrushRuntimeSpec } from './brushes/runtimeRegistry';
import {
  clampOpOpacity,
  computeDynamicFloodFill,
  computeFloodFillRegion,
  isWithinCanvasBounds,
  type FloodFillResult,
} from './floodFill';

export { clampOpOpacity, isWithinCanvasBounds };

export type RenderCanvas2D = HTMLCanvasElement | OffscreenCanvas;
export type RenderContext2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export interface DirtyRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Translucent Marker strokes below this opacity composite with `multiply` so overlapping layers blend optically and preserve ink lines. */
export const MARKER_MULTIPLY_MAX_OPACITY = 0.95;

/** Minimum RGB channel threshold above which a Marker color is near-white and uses `source-over` so it tints/lightens instead of disappearing in `multiply`. */
export const MARKER_MULTIPLY_NEAR_WHITE_MIN_RGB = 228;

/**
 * Returns the Canvas 2D composite operation for a committed or live stroke.
 * - Eraser uses `destination-out`.
 * - Translucent Marker (`opacity < 0.95`) uses `multiply` like an alcohol marker/highlighter,
 *   except for white and near-white colors (`min(r,g,b) >= 228`) which stay `source-over`
 *   so white marker can lighten/highlight over darker paint instead of multiplying by 1.0.
 * - Opaque Marker (`>= 0.95`) and other brushes use `source-over`.
 */
export function getStrokeCompositeOperation(
  tool: StrokeTool,
  opacity: number,
  color?: string,
): GlobalCompositeOperation {
  return getBrushRuntimeSpec(tool).getCompositeOperation(opacity, color);
}

/**
 * Computes the boundary-mask region enclosing canvas pixel `(px, py)` for Stay Inside Lines clipping.
 * If the stroke starts directly on a black outline pixel, spirals outward up to 4px to snap to the
 * nearest fillable region so quick strokes near edges still lock cleanly.
 */
export function computeRegionClipMask(
  boundaryMask: Uint8Array,
  width: number,
  height: number,
  px: number,
  py: number,
): FloodFillResult | null {
  if (!isWithinCanvasBounds(px, py, width, height)) {
    return null;
  }

  const direct = computeFloodFillRegion(boundaryMask, width, height, px, py, '#000000');
  if (direct) return direct;

  const baseX = Math.floor(px);
  const baseY = Math.floor(py);
  const maxRadius = 4;

  for (let r = 1; r <= maxRadius; r++) {
    let bestX = -1;
    let bestY = -1;
    let bestDistSq = Infinity;

    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
        const cx = baseX + dx;
        const cy = baseY + dy;
        if (cx < 0 || cx >= width || cy < 0 || cy >= height) continue;
        if (boundaryMask[cy * width + cx] !== 0) continue;
        const distSq = dx * dx + dy * dy;
        if (distSq < bestDistSq) {
          bestDistSq = distSq;
          bestX = cx;
          bestY = cy;
        }
      }
    }

    if (bestX >= 0) {
      const snapped = computeFloodFillRegion(boundaryMask, width, height, bestX, bestY, '#000000');
      if (snapped) return snapped;
    }
  }

  return null;
}

/**
 * Uploads a `FloodFillResult` into a tight `(boxWidth x boxHeight)` mask canvas compatible with
 * both the main thread (`HTMLCanvasElement`) and render worker (`OffscreenCanvas`).
 */
export function createRegionMaskCanvas(region: FloodFillResult): RenderCanvas2D | null {
  let canvas: RenderCanvas2D;
  if (typeof document !== 'undefined') {
    const el = document.createElement('canvas');
    el.width = region.boxWidth;
    el.height = region.boxHeight;
    canvas = el;
  } else if (typeof OffscreenCanvas !== 'undefined') {
    canvas = new OffscreenCanvas(region.boxWidth, region.boxHeight);
  } else {
    return null;
  }

  const ctx = canvas.getContext('2d') as RenderContext2D | null;
  if (!ctx) {
    releaseMaskCanvas(canvas);
    return null;
  }

  const imgData = new ImageData(region.data, region.boxWidth, region.boxHeight);
  ctx.putImageData(imgData, 0, 0);
  return canvas;
}

/** Releases backing storage for a temporary region mask canvas. */
export function releaseMaskCanvas(canvas: RenderCanvas2D | null | undefined): void {
  if (!canvas) return;
  canvas.width = 0;
  canvas.height = 0;
}

/**
 * Clips all existing pixels on `ctx` to `region` using 4 outer `clearRect` calls plus a single
 * 1:1 `destination-in` blit of `maskCanvas` over `[minX, minY, boxWidth, boxHeight]`.
 */
export function maskCanvasToRegion(
  ctx: RenderContext2D,
  maskCanvas: RenderCanvas2D,
  region: FloodFillResult,
  width: number,
  height: number,
): void {
  const { minX, minY, boxWidth, boxHeight } = region;
  const maxX = minX + boxWidth;
  const maxY = minY + boxHeight;

  if (minY > 0) {
    ctx.clearRect(0, 0, width, minY);
  }
  if (maxY < height) {
    ctx.clearRect(0, maxY, width, height - maxY);
  }
  if (minX > 0) {
    ctx.clearRect(0, minY, minX, boxHeight);
  }
  if (maxX < width) {
    ctx.clearRect(maxX, minY, width - maxX, boxHeight);
  }

  ctx.save();
  ctx.globalCompositeOperation = 'destination-in';
  ctx.globalAlpha = 1;
  ctx.drawImage(maskCanvas, minX, minY);
  ctx.restore();
}

/** Copies `source` pixel-for-pixel onto `ctx` using `globalCompositeOperation = 'copy'`. */
export function blitCopy(ctx: RenderContext2D, source: CanvasImageSource): void {
  ctx.save();
  ctx.globalCompositeOperation = 'copy';
  ctx.globalAlpha = 1;
  ctx.drawImage(source, 0, 0);
  ctx.restore();
}

const RING8_DX = [0, 1, 1, 1, 0, -1, -1, -1] as const;
const RING8_DY = [-1, -1, 0, 1, 1, 1, 0, -1] as const;

/**
 * Resolves a 1px anti-aliasing edge snap for a replayed Color-mode fill whose seed landed on a
 * `boundaryMask === 1` pixel due to cross-browser SVG rasterization variance.
 *
 * Uses O(1) 8-neighbor ring connectivity: snaps ONLY when all open neighbors around `(sx, sy)`
 * form a single contiguous 4-connected arc (so it can never cross a 1px thin outline into a
 * different region). Returns `null` if deep inside an outline or on a thin wall between regions.
 */
export function resolveReplayBoundaryEdgeSeed(
  boundaryMask: Uint8Array,
  width: number,
  height: number,
  sx: number,
  sy: number,
): { x: number; y: number } | null {
  if (sx < 0 || sx >= width || sy < 0 || sy >= height) return null;
  if (boundaryMask[sy * width + sx] === 0) return { x: sx, y: sy };

  let openMask = 0;
  let openCount = 0;
  let cardX = -1;
  let cardY = -1;
  let diagX = -1;
  let diagY = -1;

  for (let k = 0; k < 8; k++) {
    const nx = sx + RING8_DX[k];
    const ny = sy + RING8_DY[k];
    if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
    if (boundaryMask[ny * width + nx] === 0) {
      openMask |= 1 << k;
      openCount++;
      if ((k & 1) === 0 && cardX < 0) {
        cardX = nx;
        cardY = ny;
      } else if ((k & 1) === 1 && diagX < 0) {
        diagX = nx;
        diagY = ny;
      }
    }
  }

  if (openCount === 0) return null;

  // Count transitions around the clockwise 8-neighbor ring.
  // A single contiguous 4-connected open arc has <= 2 transitions (0 when all 8 are open).
  let transitions = 0;
  for (let k = 0; k < 8; k++) {
    const cur = (openMask >> k) & 1;
    const nxt = (openMask >> ((k + 1) & 7)) & 1;
    if (cur !== nxt) transitions++;
  }
  if (transitions > 2) return null;

  return cardX >= 0 ? { x: cardX, y: cardY } : { x: diagX, y: diagY };
}

/**
 * Computes a Color-mode or dynamic flood-fill region using the zero-readback pure-mask fast path
 * whenever no prior strokes, dynamic fills, or low-alpha (<0.4) fills have touched `paintCtx`.
 */
export function computeArtworkFillRegion(
  paintCtx: RenderContext2D,
  width: number,
  height: number,
  px: number,
  py: number,
  color: string,
  dynamicBoundary: boolean,
  hasNonPureMaskPaint: boolean,
  boundaryMask: Uint8Array | undefined,
  allowBoundaryEdgeSnap = false,
): FloodFillResult | null {
  const maskForColorMode = dynamicBoundary ? undefined : boundaryMask;
  let seedX = px;
  let seedY = py;
  if (maskForColorMode) {
    const sx = Math.floor(px);
    const sy = Math.floor(py);
    if (sx < 0 || sx >= width || sy < 0 || sy >= height) {
      return null;
    }
    if (maskForColorMode[sy * width + sx] !== 0) {
      if (!allowBoundaryEdgeSnap) return null;
      const snapped = resolveReplayBoundaryEdgeSeed(maskForColorMode, width, height, sx, sy);
      if (!snapped) return null;
      seedX = snapped.x;
      seedY = snapped.y;
    }
  }
  if (!dynamicBoundary && !hasNonPureMaskPaint && maskForColorMode) {
    return computeFloodFillRegion(maskForColorMode, width, height, seedX, seedY, color);
  }
  return computeDynamicFloodFill(
    paintCtx.getImageData(0, 0, width, height).data,
    width,
    height,
    seedX,
    seedY,
    color,
    48,
    maskForColorMode,
  );
}

/** Uploads a computed `FloodFillResult` into `scratchCanvas` and composites it once onto `paintCtx`. */
export function compositeFloodFillRegion(
  paintCtx: RenderContext2D,
  scratchCanvas: RenderCanvas2D,
  scratchCtx: RenderContext2D,
  region: FloodFillResult,
  opacity: number,
  _width: number,
  _height: number,
): void {
  const imgData = new ImageData(region.data, region.boxWidth, region.boxHeight);
  scratchCtx.putImageData(imgData, region.minX, region.minY);

  paintCtx.save();
  paintCtx.globalCompositeOperation = region.compositeMode ?? 'source-over';
  paintCtx.globalAlpha = opacity;
  paintCtx.drawImage(
    scratchCanvas,
    region.minX,
    region.minY,
    region.boxWidth,
    region.boxHeight,
    region.minX,
    region.minY,
    region.boxWidth,
    region.boxHeight,
  );
  paintCtx.restore();
  scratchCtx.clearRect(region.minX, region.minY, region.boxWidth, region.boxHeight);
}

/** Composites an already-rendered stroke on `scratchCanvas` onto `paintCtx` and clears `scratchCtx`. */
export function compositeScratchStroke(
  paintCtx: RenderContext2D,
  scratchCanvas: RenderCanvas2D,
  scratchCtx: RenderContext2D,
  tool: StrokeTool,
  opacity: number,
  width: number,
  height: number,
  color?: string,
  bounds?: DirtyRect | null,
): void {
  if (bounds) {
    if (bounds.w <= 0 || bounds.h <= 0) {
      return;
    }
    paintCtx.save();
    paintCtx.globalCompositeOperation = getStrokeCompositeOperation(tool, opacity, color);
    paintCtx.globalAlpha = clampOpOpacity(opacity);
    paintCtx.drawImage(
      scratchCanvas,
      bounds.x,
      bounds.y,
      bounds.w,
      bounds.h,
      bounds.x,
      bounds.y,
      bounds.w,
      bounds.h,
    );
    paintCtx.restore();
    scratchCtx.clearRect(bounds.x, bounds.y, bounds.w, bounds.h);
    return;
  }

  paintCtx.save();
  paintCtx.globalCompositeOperation = getStrokeCompositeOperation(tool, opacity, color);
  paintCtx.globalAlpha = clampOpOpacity(opacity);
  paintCtx.drawImage(scratchCanvas, 0, 0);
  paintCtx.restore();
  scratchCtx.clearRect(0, 0, width, height);
}
