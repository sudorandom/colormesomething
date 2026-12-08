import { StrokeTool } from '../gen/coloring/v1/artwork_pb';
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

/** Copies `source` pixel-for-pixel onto `ctx` using `globalCompositeOperation = 'copy'`. */
export function blitCopy(ctx: RenderContext2D, source: CanvasImageSource): void {
  ctx.save();
  ctx.globalCompositeOperation = 'copy';
  ctx.globalAlpha = 1;
  ctx.drawImage(source, 0, 0);
  ctx.restore();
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
): FloodFillResult | null {
  const maskForColorMode = dynamicBoundary ? undefined : boundaryMask;
  if (!dynamicBoundary && !hasNonPureMaskPaint && maskForColorMode) {
    return computeFloodFillRegion(maskForColorMode, width, height, px, py, color);
  }
  return computeDynamicFloodFill(
    paintCtx.getImageData(0, 0, width, height).data,
    width,
    height,
    px,
    py,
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
  width: number,
  height: number,
): void {
  scratchCtx.clearRect(0, 0, width, height);
  const imgData = new ImageData(
    new Uint8ClampedArray(region.data),
    region.boxWidth,
    region.boxHeight,
  );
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
  scratchCtx.clearRect(0, 0, width, height);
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
): void {
  paintCtx.save();
  paintCtx.globalCompositeOperation =
    tool === StrokeTool.ERASER ? 'destination-out' : 'source-over';
  paintCtx.globalAlpha = clampOpOpacity(opacity);
  paintCtx.drawImage(scratchCanvas, 0, 0);
  paintCtx.restore();
  scratchCtx.clearRect(0, 0, width, height);
}
