import type { DrawingOperation } from '../gen/coloring/v1/artwork_pb';
import { hexToRgb } from './color';

/** Minimum normalized fill opacity whose alpha (0.4 * 255 = 102) stays safely above computeDynamicFloodFill's empty-interior threshold (85). */
export const MIN_SOURCE_OVER_FILL_OPACITY = 0.4;
const OPAQUE_FILL_OPACITY = 0.995;

/** Clamps an operation's opacity into `[0.05, 1]`, defaulting non-finite values to `1`. */
export function clampOpOpacity(opacity: number): number {
  return Number.isFinite(opacity) ? Math.max(0.05, Math.min(1, opacity)) : 1;
}

/** Returns true if pixel coordinates `(px, py)` lie strictly inside `[0, width) x [0, height)`. */
export function isWithinCanvasBounds(
  px: number,
  py: number,
  width: number,
  height: number,
): boolean {
  return (
    Number.isFinite(px) &&
    Number.isFinite(py) &&
    px >= 0 &&
    px < width &&
    py >= 0 &&
    py < height
  );
}

const boundaryCellLabelsCache = new WeakMap<Uint8Array, Int32Array>();

const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([0x01020304]).buffer)[0] === 0x04;

function packRgba32(r: number, g: number, b: number, a: number): number {
  return IS_LITTLE_ENDIAN
    ? ((a << 24) | (b << 16) | (g << 8) | r) >>> 0
    : ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
}

// Reusable per-thread scratch buffers so flood fills avoid allocating and zeroing ~1.9MB per fill.
let scratchVisited: Uint16Array | null = null;
let scratchVisitGen = 0;
let scratchStack = new Int32Array(4096);
let scratchMaskA: Uint8Array | null = null;
let scratchMaskB: Uint8Array | null = null;

function acquireVisitedBuffer(total: number): { visited: Uint16Array; gen: number } {
  if (!scratchVisited || scratchVisited.length < total) {
    scratchVisited = new Uint16Array(total);
    scratchVisitGen = 1;
    return { visited: scratchVisited, gen: 1 };
  }
  scratchVisitGen += 1;
  if (scratchVisitGen >= 0xffff) {
    scratchVisited.fill(0);
    scratchVisitGen = 1;
  }
  return { visited: scratchVisited, gen: scratchVisitGen };
}

function growScratchStack(current: Int32Array<ArrayBuffer>): Int32Array<ArrayBuffer> {
  const next = new Int32Array(current.length * 2);
  next.set(current);
  scratchStack = next;
  return next;
}

function acquireDilationMasks(size: number): { maskA: Uint8Array; maskB: Uint8Array } {
  if (!scratchMaskA || scratchMaskA.length < size) {
    scratchMaskA = new Uint8Array(size);
    scratchMaskB = new Uint8Array(size);
  }
  return { maskA: scratchMaskA, maskB: scratchMaskB! };
}

export interface FloodFillResult {
  /** RGBA pixel buffer for the filled region (bounding box cropped) */
  data: Uint8ClampedArray<ArrayBuffer>;
  minX: number;
  minY: number;
  boxWidth: number;
  boxHeight: number;
  pixelCount: number;
  /** How to composite onto paintCanvas ('destination-over' slips cleanly under hand-drawn strokes) */
  compositeMode?: 'source-over' | 'destination-over';
}

/**
 * Deterministic scanline flood-fill on a coloring page's binary line-art boundary mask.
 *
 * boundaryMask[idx] === 1 means solid outline pixel (cannot be traversed).
 * boundaryMask[idx] === 0 means open fillable region.
 *
 * After finding the connected interior region, expands by 1 pixel under the surrounding
 * outline boundary so anti-aliased edges under the crisp line-art overlay never show white halos.
 */
export function computeFloodFillRegion(
  boundaryMask: Uint8Array,
  width: number,
  height: number,
  startX: number,
  startY: number,
  colorHex: string,
): FloodFillResult | null {
  const sx = Math.floor(startX);
  const sy = Math.floor(startY);

  if (sx < 0 || sx >= width || sy < 0 || sy >= height) {
    return null;
  }

  // If the tap landed directly on a line-art pixel, do nothing so lines aren't accidentally filled.
  if (boundaryMask[sy * width + sx] !== 0) {
    return null;
  }

  const total = width * height;
  const { visited, gen } = acquireVisitedBuffer(total);

  // Typed stack stores packed pixel indices (y * width + x)
  let stack = scratchStack;
  let stackTop = 0;
  stack[stackTop++] = sy * width + sx;
  let minX = sx;
  let maxX = sx;
  let minY = sy;
  let maxY = sy;
  let pixelCount = 0;
  const maxYLimit = height - 1;

  while (stackTop > 0) {
    const idx = stack[--stackTop];
    if (visited[idx] === gen) continue;
    const y = (idx / width) | 0;
    const rowOffset = y * width;
    let x = idx - rowOffset;

    // Move left to span start
    while (x > 0 && boundaryMask[rowOffset + x - 1] === 0 && visited[rowOffset + x - 1] !== gen) {
      x--;
    }

    let spanAbove = false;
    let spanBelow = false;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;

    // Scan right across the contiguous fillable span
    while (x < width && boundaryMask[rowOffset + x] === 0 && visited[rowOffset + x] !== gen) {
      const cur = rowOffset + x;
      visited[cur] = gen;
      pixelCount++;

      // Check pixel above
      if (y > 0) {
        const up = cur - width;
        const fillableUp = boundaryMask[up] === 0 && visited[up] !== gen;
        if (!spanAbove && fillableUp) {
          if (stackTop >= stack.length) stack = growScratchStack(stack);
          stack[stackTop++] = up;
          spanAbove = true;
        } else if (spanAbove && !fillableUp) {
          spanAbove = false;
        }
      }

      // Check pixel below
      if (y < maxYLimit) {
        const down = cur + width;
        const fillableDown = boundaryMask[down] === 0 && visited[down] !== gen;
        if (!spanBelow && fillableDown) {
          if (stackTop >= stack.length) stack = growScratchStack(stack);
          stack[stackTop++] = down;
          spanBelow = true;
        } else if (spanBelow && !fillableDown) {
          spanBelow = false;
        }
      }

      x++;
    }
    if (x - 1 > maxX) maxX = x - 1;
  }

  if (pixelCount === 0) {
    return null;
  }

  // Expand bounding box by 1px for anti-halo under-bleed into the black outline
  const expMinX = minX > 0 ? minX - 1 : 0;
  const expMinY = minY > 0 ? minY - 1 : 0;
  const expMaxX = maxX < width - 1 ? maxX + 1 : width - 1;
  const expMaxY = maxY < height - 1 ? maxY + 1 : height - 1;
  const boxWidth = expMaxX - expMinX + 1;
  const boxHeight = expMaxY - expMinY + 1;

  const { r, g, b } = hexToRgb(colorHex);
  const packed = packRgba32(r, g, b, 255);
  const data = new Uint8ClampedArray(boxWidth * boxHeight * 4);
  const data32 = new Uint32Array(data.buffer);
  const maxXLimit = width - 1;

  for (let y = expMinY; y <= expMaxY; y++) {
    const rowOffset = y * width;
    const outRowOffset = (y - expMinY) * boxWidth - expMinX;
    const hasUp = y > 0;
    const hasDown = y < maxYLimit;

    for (let x = expMinX; x <= expMaxX; x++) {
      const idx = rowOffset + x;
      if (visited[idx] === gen) {
        data32[outRowOffset + x] = packed;
      } else if (
        boundaryMask[idx] === 1 &&
        ((x > 0 && visited[idx - 1] === gen) ||
          (x < maxXLimit && visited[idx + 1] === gen) ||
          (hasUp && visited[idx - width] === gen) ||
          (hasDown && visited[idx + width] === gen))
      ) {
        // 1px dilation into adjacent boundary pixels so anti-aliased line edges have zero white fringe
        data32[outRowOffset + x] = packed;
      }
    }
  }

  return {
    data,
    minX: expMinX,
    minY: expMinY,
    boxWidth,
    boxHeight,
    pixelCount,
    compositeMode: 'source-over',
  };
}

/**
 * Dynamic scanline flood-fill over the user's painted RGBA buffer (used in both Color mode
 * and Trace/Blank mode).
 *
 * - When `boundaryMask` is provided (Color mode on a coloring sheet), pixels with
 *   `boundaryMask[idx] !== 0` act as impassable printed outlines in addition to drawn strokes,
 *   and the filled region always expands 1px into adjacent printed outline pixels so crisp
 *   line-art overlays never show white or stale-color halos.
 * - If the tapped pixel is empty/transparent (`alpha < 85`), discovers the connected empty interior
 *   bounded by printed outlines and/or hand-drawn strokes, expands 2px under anti-aliased stroke
 *   fringes, and returns `compositeMode: 'destination-over'` so the fill slips cleanly UNDER drawn ink.
 * - If the tapped pixel is already painted (`alpha >= 85`), discovers the contiguous same-color
 *   region within color tolerance (bounded by printed outlines and differently-colored strokes)
 *   and returns `compositeMode: 'source-over'` to recolor/glaze it.
 */
export function computeDynamicFloodFill(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  startX: number,
  startY: number,
  colorHex: string,
  tolerance = 48,
  boundaryMask?: Uint8Array,
): FloodFillResult | null {
  const sx = Math.floor(startX);
  const sy = Math.floor(startY);

  if (sx < 0 || sx >= width || sy < 0 || sy >= height) {
    return null;
  }

  // If the tap landed directly on a printed line-art pixel in Color mode, do nothing.
  if (boundaryMask && boundaryMask[sy * width + sx] !== 0) {
    return null;
  }

  const seedOffset = (sy * width + sx) << 2;
  const sr = rgba[seedOffset];
  const sg = rgba[seedOffset + 1];
  const sb = rgba[seedOffset + 2];
  const sa = rgba[seedOffset + 3];

  const isEmptyInterior = sa < 85;
  const { r: targetR, g: targetG, b: targetB } = hexToRgb(colorHex);

  const total = width * height;
  const { visited, gen } = acquireVisitedBuffer(total);
  let stack = scratchStack;
  let stackTop = 0;
  stack[stackTop++] = sy * width + sx;

  let minX = sx;
  let maxX = sx;
  let minY = sy;
  let maxY = sy;
  let pixelCount = 0;
  const maxYLimit = height - 1;

  if (isEmptyInterior) {
    if (boundaryMask) {
      while (stackTop > 0) {
        const idx = stack[--stackTop];
        if (visited[idx] === gen) continue;
        const y = (idx / width) | 0;
        const rowOffset = y * width;
        let x = idx - rowOffset;

        while (x > 0) {
          const left = rowOffset + x - 1;
          if (visited[left] === gen || boundaryMask[left] !== 0 || rgba[(left << 2) + 3] >= 85) {
            break;
          }
          x--;
        }

        let spanAbove = false;
        let spanBelow = false;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;

        while (x < width) {
          const cur = rowOffset + x;
          if (visited[cur] === gen || boundaryMask[cur] !== 0 || rgba[(cur << 2) + 3] >= 85) {
            break;
          }
          visited[cur] = gen;
          pixelCount++;

          if (y > 0) {
            const up = cur - width;
            const okUp = visited[up] !== gen && boundaryMask[up] === 0 && rgba[(up << 2) + 3] < 85;
            if (!spanAbove && okUp) {
              if (stackTop >= stack.length) stack = growScratchStack(stack);
              stack[stackTop++] = up;
              spanAbove = true;
            } else if (spanAbove && !okUp) {
              spanAbove = false;
            }
          }

          if (y < maxYLimit) {
            const down = cur + width;
            const okDown =
              visited[down] !== gen && boundaryMask[down] === 0 && rgba[(down << 2) + 3] < 85;
            if (!spanBelow && okDown) {
              if (stackTop >= stack.length) stack = growScratchStack(stack);
              stack[stackTop++] = down;
              spanBelow = true;
            } else if (spanBelow && !okDown) {
              spanBelow = false;
            }
          }

          x++;
        }
        if (x - 1 > maxX) maxX = x - 1;
      }
    } else {
      while (stackTop > 0) {
        const idx = stack[--stackTop];
        if (visited[idx] === gen) continue;
        const y = (idx / width) | 0;
        const rowOffset = y * width;
        let x = idx - rowOffset;

        while (x > 0) {
          const left = rowOffset + x - 1;
          if (visited[left] === gen || rgba[(left << 2) + 3] >= 85) break;
          x--;
        }

        let spanAbove = false;
        let spanBelow = false;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;

        while (x < width) {
          const cur = rowOffset + x;
          if (visited[cur] === gen || rgba[(cur << 2) + 3] >= 85) break;
          visited[cur] = gen;
          pixelCount++;

          if (y > 0) {
            const up = cur - width;
            const okUp = visited[up] !== gen && rgba[(up << 2) + 3] < 85;
            if (!spanAbove && okUp) {
              if (stackTop >= stack.length) stack = growScratchStack(stack);
              stack[stackTop++] = up;
              spanAbove = true;
            } else if (spanAbove && !okUp) {
              spanAbove = false;
            }
          }

          if (y < maxYLimit) {
            const down = cur + width;
            const okDown = visited[down] !== gen && rgba[(down << 2) + 3] < 85;
            if (!spanBelow && okDown) {
              if (stackTop >= stack.length) stack = growScratchStack(stack);
              stack[stackTop++] = down;
              spanBelow = true;
            } else if (spanBelow && !okDown) {
              spanBelow = false;
            }
          }

          x++;
        }
        if (x - 1 > maxX) maxX = x - 1;
      }
    }
  } else {
    const minR = sr - tolerance;
    const maxR = sr + tolerance;
    const minG = sg - tolerance;
    const maxG = sg + tolerance;
    const minB = sb - tolerance;
    const maxB = sb + tolerance;
    const minA = sa - tolerance;
    const maxA = sa + tolerance;

    while (stackTop > 0) {
      const idx = stack[--stackTop];
      if (visited[idx] === gen) continue;
      const y = (idx / width) | 0;
      const rowOffset = y * width;
      let x = idx - rowOffset;

      while (x > 0) {
        const left = rowOffset + x - 1;
        if (visited[left] === gen || (boundaryMask && boundaryMask[left] !== 0)) break;
        const off = left << 2;
        const r = rgba[off];
        if (r < minR || r > maxR) break;
        const g = rgba[off + 1];
        if (g < minG || g > maxG) break;
        const b = rgba[off + 2];
        if (b < minB || b > maxB) break;
        const a = rgba[off + 3];
        if (a < minA || a > maxA) break;
        x--;
      }

      let spanAbove = false;
      let spanBelow = false;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;

      while (x < width) {
        const cur = rowOffset + x;
        if (visited[cur] === gen || (boundaryMask && boundaryMask[cur] !== 0)) break;
        const off = cur << 2;
        const r = rgba[off];
        if (r < minR || r > maxR) break;
        const g = rgba[off + 1];
        if (g < minG || g > maxG) break;
        const b = rgba[off + 2];
        if (b < minB || b > maxB) break;
        const a = rgba[off + 3];
        if (a < minA || a > maxA) break;

        visited[cur] = gen;
        pixelCount++;

        if (y > 0) {
          const up = cur - width;
          let okUp = false;
          if (visited[up] !== gen && (!boundaryMask || boundaryMask[up] === 0)) {
            const uo = up << 2;
            const ur = rgba[uo];
            if (ur >= minR && ur <= maxR) {
              const ug = rgba[uo + 1];
              if (ug >= minG && ug <= maxG) {
                const ub = rgba[uo + 2];
                if (ub >= minB && ub <= maxB) {
                  const ua = rgba[uo + 3];
                  okUp = ua >= minA && ua <= maxA;
                }
              }
            }
          }
          if (!spanAbove && okUp) {
            if (stackTop >= stack.length) stack = growScratchStack(stack);
            stack[stackTop++] = up;
            spanAbove = true;
          } else if (spanAbove && !okUp) {
            spanAbove = false;
          }
        }

        if (y < maxYLimit) {
          const down = cur + width;
          let okDown = false;
          if (visited[down] !== gen && (!boundaryMask || boundaryMask[down] === 0)) {
            const doff = down << 2;
            const dr = rgba[doff];
            if (dr >= minR && dr <= maxR) {
              const dg = rgba[doff + 1];
              if (dg >= minG && dg <= maxG) {
                const db = rgba[doff + 2];
                if (db >= minB && db <= maxB) {
                  const da = rgba[doff + 3];
                  okDown = da >= minA && da <= maxA;
                }
              }
            }
          }
          if (!spanBelow && okDown) {
            if (stackTop >= stack.length) stack = growScratchStack(stack);
            stack[stackTop++] = down;
            spanBelow = true;
          } else if (spanBelow && !okDown) {
            spanBelow = false;
          }
        }

        x++;
      }
      if (x - 1 > maxX) maxX = x - 1;
    }
  }

  if (pixelCount === 0) {
    return null;
  }

  // Expand 2px under anti-aliased drawn stroke fringes when filling empty interiors
  // (safe with 'destination-over'), and always expand 1px under printed outlines when present
  // (safe because the crisp line-art overlay renders above paintCanvas).
  const strokeExpandPx = isEmptyInterior ? 2 : 0;
  const outlineExpandPx = boundaryMask ? 1 : 0;
  const expandPx = Math.max(strokeExpandPx, outlineExpandPx);
  const expMinX = Math.max(0, minX - expandPx);
  const expMinY = Math.max(0, minY - expandPx);
  const expMaxX = Math.min(width - 1, maxX + expandPx);
  const expMaxY = Math.min(height - 1, maxY + expandPx);
  const boxWidth = expMaxX - expMinX + 1;
  const boxHeight = expMaxY - expMinY + 1;
  const boxPixels = boxWidth * boxHeight;

  const packed = packRgba32(targetR, targetG, targetB, 255);
  const data = new Uint8ClampedArray(boxPixels * 4);
  const data32 = new Uint32Array(data.buffer);
  const maxXLimit = width - 1;

  if (strokeExpandPx === 0) {
    // Fast direct output without intermediate dilation mask when recoloring painted regions
    for (let y = expMinY; y <= expMaxY; y++) {
      const rowOff = y * width;
      const outRow = (y - expMinY) * boxWidth - expMinX;
      const hasUp = y > 0;
      const hasDown = y < maxYLimit;
      for (let x = expMinX; x <= expMaxX; x++) {
        const idx = rowOff + x;
        if (visited[idx] === gen) {
          data32[outRow + x] = packed;
        } else if (
          boundaryMask &&
          boundaryMask[idx] === 1 &&
          ((x > 0 && visited[idx - 1] === gen) ||
            (x < maxXLimit && visited[idx + 1] === gen) ||
            (hasUp && visited[idx - width] === gen) ||
            (hasDown && visited[idx + width] === gen))
        ) {
          data32[outRow + x] = packed;
        }
      }
    }
  } else {
    // Build local mask inside bounding box using reusable scratch buffers and dilate under drawn stroke edges
    const { maskA, maskB } = acquireDilationMasks(boxPixels);
    let mask = maskA;
    let nextMask = maskB;
    for (let y = expMinY; y <= expMaxY; y++) {
      const rowOff = y * width;
      const outRow = (y - expMinY) * boxWidth;
      for (let x = expMinX; x <= expMaxX; x++) {
        mask[outRow + (x - expMinX)] = visited[rowOff + x] === gen ? 1 : 0;
      }
    }

    const boxMaxX = boxWidth - 1;
    const boxMaxY = boxHeight - 1;
    for (let pass = 0; pass < strokeExpandPx; pass++) {
      for (let y = 0; y < boxHeight; y++) {
        const row = y * boxWidth;
        const globalRow = (expMinY + y) * width;
        const hasUp = y > 0;
        const hasDown = y < boxMaxY;
        for (let x = 0; x < boxWidth; x++) {
          const i = row + x;
          if (mask[i] === 1) {
            nextMask[i] = 1;
            continue;
          }
          const globalIdx = globalRow + expMinX + x;
          // Keep stroke dilation strictly inside painted stroke pixels (never jumping printed outlines)
          if (
            (!boundaryMask || boundaryMask[globalIdx] === 0) &&
            rgba[(globalIdx << 2) + 3] >= 85 &&
            ((x > 0 && mask[i - 1] === 1) ||
              (x < boxMaxX && mask[i + 1] === 1) ||
              (hasUp && mask[i - boxWidth] === 1) ||
              (hasDown && mask[i + boxWidth] === 1))
          ) {
            nextMask[i] = 1;
          } else {
            nextMask[i] = 0;
          }
        }
      }
      const tmp = mask;
      mask = nextMask;
      nextMask = tmp;
    }

    // 1px dilation into adjacent printed line-art boundary pixels (strictly from original interior)
    if (boundaryMask) {
      for (let y = expMinY; y <= expMaxY; y++) {
        const rowOff = y * width;
        const outRow = (y - expMinY) * boxWidth;
        const hasUp = y > 0;
        const hasDown = y < maxYLimit;
        for (let x = expMinX; x <= expMaxX; x++) {
          const idx = rowOff + x;
          if (boundaryMask[idx] !== 1) continue;
          if (
            (x > 0 && visited[idx - 1] === gen) ||
            (x < maxXLimit && visited[idx + 1] === gen) ||
            (hasUp && visited[idx - width] === gen) ||
            (hasDown && visited[idx + width] === gen)
          ) {
            mask[outRow + (x - expMinX)] = 1;
          }
        }
      }
    }

    for (let i = 0; i < boxPixels; i++) {
      if (mask[i] === 1) {
        data32[i] = packed;
      }
    }
  }

  return {
    data,
    minX: expMinX,
    minY: expMinY,
    boxWidth,
    boxHeight,
    pixelCount,
    compositeMode: isEmptyInterior ? 'destination-over' : 'source-over',
  };
}

/**
 * Labels every 4-connected fillable region (`boundaryMask[idx] === 0`) with a positive integer
 * component ID (`1..N`), leaving outline boundary pixels as `0`. Results are cached per
 * `boundaryMask` instance via WeakMap.
 */
export function getBoundaryCellLabels(
  boundaryMask: Uint8Array,
  width: number,
  height: number,
): Int32Array {
  const total = width * height;
  const cached = boundaryCellLabelsCache.get(boundaryMask);
  if (cached && cached.length === total) {
    return cached;
  }

  const labels = new Int32Array(total);
  let stack = scratchStack;
  let stackTop = 0;
  let nextLabel = 1;
  const maxYLimit = height - 1;

  for (let start = 0; start < total; start++) {
    if (boundaryMask[start] !== 0 || labels[start] !== 0) {
      continue;
    }

    const label = nextLabel++;
    if (stackTop >= stack.length) stack = growScratchStack(stack);
    stack[stackTop++] = start;

    while (stackTop > 0) {
      const idx = stack[--stackTop];
      if (labels[idx] !== 0) continue;

      const y = (idx / width) | 0;
      const rowOffset = y * width;
      let x = idx - rowOffset;

      while (x > 0 && boundaryMask[rowOffset + x - 1] === 0 && labels[rowOffset + x - 1] === 0) {
        x--;
      }

      let spanAbove = false;
      let spanBelow = false;

      while (x < width && boundaryMask[rowOffset + x] === 0 && labels[rowOffset + x] === 0) {
        const cur = rowOffset + x;
        labels[cur] = label;

        if (y > 0) {
          const up = cur - width;
          const openUp = boundaryMask[up] === 0 && labels[up] === 0;
          if (!spanAbove && openUp) {
            if (stackTop >= stack.length) stack = growScratchStack(stack);
            stack[stackTop++] = up;
            spanAbove = true;
          } else if (spanAbove && !openUp) {
            spanAbove = false;
          }
        }

        if (y < maxYLimit) {
          const down = cur + width;
          const openDown = boundaryMask[down] === 0 && labels[down] === 0;
          if (!spanBelow && openDown) {
            if (stackTop >= stack.length) stack = growScratchStack(stack);
            stack[stackTop++] = down;
            spanBelow = true;
          } else if (spanBelow && !openDown) {
            spanBelow = false;
          }
        }

        x++;
      }
    }
  }

  boundaryCellLabelsCache.set(boundaryMask, labels);
  return labels;
}

/**
 * Returns true if any operation in `operations[0..endIdx-1]` prevents pure boundary-mask fills
 * (any stroke, any dynamic-boundary fill, or any low-alpha fill below the empty-interior threshold).
 */
export function hasNonPureMaskOps(
  operations: readonly DrawingOperation[],
  endIdx: number,
): boolean {
  const clampedEnd = Math.max(0, Math.min(endIdx, operations.length));
  for (let i = 0; i < clampedEnd; i++) {
    const op = operations[i];
    if (op.action.case === 'stroke') {
      return true;
    }
    if (op.action.case === 'fill') {
      const fill = op.action.value;
      if (fill.dynamicBoundary) {
        return true;
      }
      if (clampOpOpacity(fill.opacity) < MIN_SOURCE_OVER_FILL_OPACITY) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Computes a lossless render-time skip mask for `operations[startIdx..target-1]`.
 *
 * Within the stroke-free Color-mode prefix, whenever a later opaque Color-mode fill
 * (`opacity >= 0.995`) lands on the exact same `boundaryMask` connected component as earlier
 * fills (with no intervening checkpoint barrier and no low-alpha `< 0.4` fill on that cell),
 * the earlier fills are provably 100% overwritten by `source-over` compositing and marked `1`.
 *
 * Saved `operations` are never mutated, keeping Undo and Replay 100% exact.
 * Returns `null` when no operations can be skipped.
 */
export function computeRedundantFillSkipMask(
  operations: readonly DrawingOperation[],
  startIdx: number,
  target: number,
  boundaryMask: Uint8Array,
  width: number,
  height: number,
  checkpointSteps?: ReadonlySet<number>,
): Uint8Array | null {
  const clampedStart = Math.max(0, Math.min(startIdx, operations.length));
  const clampedTarget = Math.max(clampedStart, Math.min(target, operations.length));
  if (clampedTarget - clampedStart < 2 || width <= 0 || height <= 0) {
    return null;
  }

  if (clampedStart > 0 && hasNonPureMaskOps(operations, clampedStart)) {
    return null;
  }

  // Fast pre-scan: avoid labeling boundary cells unless there are at least 2 Color-mode fills
  // (including at least 1 opaque fill) before the first stroke or dynamic-boundary fill.
  let colorFillCount = 0;
  let hasOpaqueFill = false;
  for (let i = clampedStart; i < clampedTarget; i++) {
    const op = operations[i];
    if (op.action.case === 'stroke') break;
    if (op.action.case === 'fill') {
      const fill = op.action.value;
      if (fill.dynamicBoundary) break;
      colorFillCount++;
      if (clampOpOpacity(fill.opacity) >= OPAQUE_FILL_OPACITY) {
        hasOpaqueFill = true;
      }
    }
  }
  if (colorFillCount < 2 || !hasOpaqueFill) {
    return null;
  }

  const labels = getBoundaryCellLabels(boundaryMask, width, height);
  const pendingByCell = new Map<number, number[]>();
  const taintedCells = new Set<number>();
  let skipMask: Uint8Array | null = null;

  for (let i = clampedStart; i < clampedTarget; i++) {
    const op = operations[i];
    if (op.action.case === 'stroke') {
      break;
    }
    if (op.action.case === 'fill') {
      const fill = op.action.value;
      if (fill.dynamicBoundary) {
        break;
      }
      const px = fill.x * width;
      const py = fill.y * height;
      if (isWithinCanvasBounds(px, py, width, height)) {
        const sx = Math.floor(px);
        const sy = Math.floor(py);
        const cellId = labels[sy * width + sx];
        if (cellId > 0) {
          const alpha = clampOpOpacity(fill.opacity);
          if (alpha < MIN_SOURCE_OVER_FILL_OPACITY) {
            taintedCells.add(cellId);
            pendingByCell.delete(cellId);
          } else if (!taintedCells.has(cellId)) {
            if (alpha >= OPAQUE_FILL_OPACITY) {
              const prev = pendingByCell.get(cellId);
              if (prev && prev.length > 0) {
                if (!skipMask) {
                  skipMask = new Uint8Array(clampedTarget);
                }
                for (let k = 0; k < prev.length; k++) {
                  skipMask[prev[k]] = 1;
                }
              }
              pendingByCell.set(cellId, [i]);
            } else {
              const prev = pendingByCell.get(cellId);
              if (prev) {
                prev.push(i);
              } else {
                pendingByCell.set(cellId, [i]);
              }
            }
          }
        }
      }
    }

    // Never skip a fill across a step where a checkpoint or tail snapshot will be captured
    if (checkpointSteps && checkpointSteps.has(i + 1)) {
      pendingByCell.clear();
    }
  }

  return skipMask;
}
