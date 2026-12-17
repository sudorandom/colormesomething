import { describe, expect, it } from 'vitest';
import {
  createDragFillSession,
  markFillRegionVisited,
  sampleDragFillSegment,
  shouldAttemptDragFillAt,
} from '../dragFill';
import { computeFloodFillRegion } from '../floodFill';

/** 9x3 mask with vertical outlines at x=3 and x=6, giving three enclosed 3-wide regions. */
function threeRegionMask(): Uint8Array {
  const width = 9;
  const height = 3;
  const mask = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    mask[y * width + 3] = 1;
    mask[y * width + 6] = 1;
  }
  return mask;
}

describe('drag-to-fill', () => {
  it('samples a segment densely enough that fast drags never skip thin regions', () => {
    const pts = sampleDragFillSegment(0, 0, 10, 0, 2);
    expect(pts).toHaveLength(5);
    expect(pts[pts.length - 1]).toEqual({ x: 10, y: 0 });
    expect(sampleDragFillSegment(4, 4, 4, 4)).toEqual([]);
  });

  it('fills each region crossed by a drag exactly once', () => {
    const mask = threeRegionMask();
    const width = 9;
    const height = 3;
    const session = createDragFillSession({
      pointerId: 1,
      width,
      height,
      startPx: 0.5,
      startPy: 1.5,
      dynamicBoundary: false,
    });

    const filledSeeds: number[] = [];
    const tryFill = (px: number, py: number) => {
      if (!shouldAttemptDragFillAt(session, px, py)) return;
      const ix = Math.floor(px);
      const iy = Math.floor(py);
      if (mask[iy * width + ix] !== 0) {
        session.visited[iy * width + ix] = 1;
        return;
      }
      const region = computeFloodFillRegion(mask, width, height, px, py, '#FF0000');
      if (!region) return;
      markFillRegionVisited(session, region);
      filledSeeds.push(ix);
    };

    tryFill(session.lastPx, session.lastPy);
    for (const pt of sampleDragFillSegment(session.lastPx, session.lastPy, 8.5, 1.5, 1)) {
      tryFill(pt.x, pt.y);
    }
    // Drag back across already-filled regions: nothing new should fill
    for (const pt of sampleDragFillSegment(8.5, 1.5, 0.5, 1.5, 1)) {
      tryFill(pt.x, pt.y);
    }

    expect(filledSeeds).toHaveLength(3);
    expect(filledSeeds[0]).toBeLessThan(3);
    expect(filledSeeds[1]).toBeGreaterThan(3);
    expect(filledSeeds[1]).toBeLessThan(6);
    expect(filledSeeds[2]).toBeGreaterThan(6);
  });

  it('rejects points outside the canvas', () => {
    const session = createDragFillSession({
      pointerId: 1,
      width: 4,
      height: 4,
      startPx: 0,
      startPy: 0,
      dynamicBoundary: true,
    });
    expect(shouldAttemptDragFillAt(session, -1, 2)).toBe(false);
    expect(shouldAttemptDragFillAt(session, 2, 4)).toBe(false);
    expect(shouldAttemptDragFillAt(session, 2, 2)).toBe(true);
  });
});
