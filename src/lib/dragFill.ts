import type { FloodFillResult } from './floodFill';

/**
 * Interactive drag-to-fill state: one click/drag with the Fill tool fills every enclosed
 * region the pointer passes over. `visited` marks pixels already painted during this
 * gesture so each region is only filled once, even when the pointer re-enters it.
 */
export interface DragFillSession {
  pointerId: number;
  width: number;
  height: number;
  visited: Uint8Array;
  lastPx: number;
  lastPy: number;
  dynamicBoundary: boolean;
  filledCount: number;
}

export function createDragFillSession(params: {
  pointerId: number;
  width: number;
  height: number;
  startPx: number;
  startPy: number;
  dynamicBoundary: boolean;
}): DragFillSession {
  return {
    pointerId: params.pointerId,
    width: params.width,
    height: params.height,
    visited: new Uint8Array(params.width * params.height),
    lastPx: params.startPx,
    lastPy: params.startPy,
    dynamicBoundary: params.dynamicBoundary,
    filledCount: 0,
  };
}

/** Marks every pixel covered by a fill region (alpha > 0 inside its bounding box) as visited. */
export function markFillRegionVisited(session: DragFillSession, region: FloodFillResult): void {
  const { visited, width, height } = session;
  const { data, minX, minY, boxWidth, boxHeight } = region;
  for (let by = 0; by < boxHeight; by++) {
    const y = minY + by;
    if (y < 0 || y >= height) continue;
    const rowOut = y * width;
    const rowIn = by * boxWidth;
    for (let bx = 0; bx < boxWidth; bx++) {
      if (data[(rowIn + bx) * 4 + 3] === 0) continue;
      const x = minX + bx;
      if (x < 0 || x >= width) continue;
      visited[rowOut + x] = 1;
    }
  }
}

/** True when the canvas pixel is inside the canvas and not yet filled during this drag. */
export function shouldAttemptDragFillAt(session: DragFillSession, px: number, py: number): boolean {
  const x = Math.floor(px);
  const y = Math.floor(py);
  if (x < 0 || y < 0 || x >= session.width || y >= session.height) return false;
  return session.visited[y * session.width + x] === 0;
}

/**
 * Samples canvas-pixel points along the segment from (x0, y0) to (x1, y1), excluding the
 * start point, spaced at most `stepPx` apart so fast drags never skip thin regions.
 */
export function sampleDragFillSegment(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  stepPx = 2,
): Array<{ x: number; y: number }> {
  const dist = Math.hypot(x1 - x0, y1 - y0);
  if (dist <= 0) return [];
  const steps = Math.max(1, Math.ceil(dist / Math.max(0.5, stepPx)));
  const out: Array<{ x: number; y: number }> = [];
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    out.push({ x: x0 + (x1 - x0) * t, y: y0 + (y1 - y0) * t });
  }
  return out;
}
