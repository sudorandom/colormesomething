import { hexToRgb } from './color';

export interface FloodFillResult {
  /** RGBA pixel buffer for the filled region (bounding box cropped) */
  data: Uint8ClampedArray;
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
  const visited = new Uint8Array(total);

  // Stack stores packed pixel indices (y * width + x)
  const stack: number[] = [sy * width + sx];
  let minX = sx;
  let maxX = sx;
  let minY = sy;
  let maxY = sy;
  let pixelCount = 0;

  while (stack.length > 0) {
    const idx = stack.pop()!;
    const y = (idx / width) | 0;
    let x = idx - y * width;
    const rowOffset = y * width;

    // Move left to span start
    while (x > 0 && boundaryMask[rowOffset + x - 1] === 0 && visited[rowOffset + x - 1] === 0) {
      x--;
    }

    let spanAbove = false;
    let spanBelow = false;

    // Scan right across the contiguous fillable span
    while (x < width && boundaryMask[rowOffset + x] === 0 && visited[rowOffset + x] === 0) {
      const cur = rowOffset + x;
      visited[cur] = 1;
      pixelCount++;

      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;

      // Check pixel above
      if (y > 0) {
        const up = cur - width;
        const fillableUp = boundaryMask[up] === 0 && visited[up] === 0;
        if (!spanAbove && fillableUp) {
          stack.push(up);
          spanAbove = true;
        } else if (spanAbove && !fillableUp) {
          spanAbove = false;
        }
      }

      // Check pixel below
      if (y < height - 1) {
        const down = cur + width;
        const fillableDown = boundaryMask[down] === 0 && visited[down] === 0;
        if (!spanBelow && fillableDown) {
          stack.push(down);
          spanBelow = true;
        } else if (spanBelow && !fillableDown) {
          spanBelow = false;
        }
      }

      x++;
    }
  }

  if (pixelCount === 0) {
    return null;
  }

  // Expand bounding box by 1px for anti-halo under-bleed into the black outline
  const expMinX = Math.max(0, minX - 1);
  const expMinY = Math.max(0, minY - 1);
  const expMaxX = Math.min(width - 1, maxX + 1);
  const expMaxY = Math.min(height - 1, maxY + 1);
  const boxWidth = expMaxX - expMinX + 1;
  const boxHeight = expMaxY - expMinY + 1;

  const { r, g, b } = hexToRgb(colorHex);
  const data = new Uint8ClampedArray(boxWidth * boxHeight * 4);

  for (let y = expMinY; y <= expMaxY; y++) {
    const rowOffset = y * width;
    const outRowOffset = (y - expMinY) * boxWidth;

    for (let x = expMinX; x <= expMaxX; x++) {
      const idx = rowOffset + x;
      let shouldColor = visited[idx] === 1;

      // 1px dilation into adjacent boundary pixels so anti-aliased line edges have zero white fringe
      if (!shouldColor && boundaryMask[idx] === 1) {
        if (
          (x > 0 && visited[idx - 1] === 1) ||
          (x < width - 1 && visited[idx + 1] === 1) ||
          (y > 0 && visited[idx - width] === 1) ||
          (y < height - 1 && visited[idx + width] === 1)
        ) {
          shouldColor = true;
        }
      }

      if (shouldColor) {
        const outIdx = (outRowOffset + (x - expMinX)) * 4;
        data[outIdx] = r;
        data[outIdx + 1] = g;
        data[outIdx + 2] = b;
        data[outIdx + 3] = 255;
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

  const seedOffset = (sy * width + sx) * 4;
  const sr = rgba[seedOffset];
  const sg = rgba[seedOffset + 1];
  const sb = rgba[seedOffset + 2];
  const sa = rgba[seedOffset + 3];

  const isEmptyInterior = sa < 85;
  const { r: targetR, g: targetG, b: targetB } = hexToRgb(colorHex);

  const matchesPixel = (idx: number): boolean => {
    if (boundaryMask && boundaryMask[idx] !== 0) {
      return false;
    }
    const off = idx * 4;
    if (isEmptyInterior) {
      return rgba[off + 3] < 85;
    }
    return (
      Math.abs(rgba[off] - sr) <= tolerance &&
      Math.abs(rgba[off + 1] - sg) <= tolerance &&
      Math.abs(rgba[off + 2] - sb) <= tolerance &&
      Math.abs(rgba[off + 3] - sa) <= tolerance
    );
  };

  const total = width * height;
  const visited = new Uint8Array(total);
  const stack: number[] = [sy * width + sx];

  let minX = sx;
  let maxX = sx;
  let minY = sy;
  let maxY = sy;
  let pixelCount = 0;

  while (stack.length > 0) {
    const idx = stack.pop()!;
    const y = (idx / width) | 0;
    let x = idx - y * width;
    const rowOffset = y * width;

    while (x > 0 && visited[rowOffset + x - 1] === 0 && matchesPixel(rowOffset + x - 1)) {
      x--;
    }

    let spanAbove = false;
    let spanBelow = false;

    while (x < width && visited[rowOffset + x] === 0 && matchesPixel(rowOffset + x)) {
      const cur = rowOffset + x;
      visited[cur] = 1;
      pixelCount++;

      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;

      if (y > 0) {
        const up = cur - width;
        const okUp = visited[up] === 0 && matchesPixel(up);
        if (!spanAbove && okUp) {
          stack.push(up);
          spanAbove = true;
        } else if (spanAbove && !okUp) {
          spanAbove = false;
        }
      }

      if (y < height - 1) {
        const down = cur + width;
        const okDown = visited[down] === 0 && matchesPixel(down);
        if (!spanBelow && okDown) {
          stack.push(down);
          spanBelow = true;
        } else if (spanBelow && !okDown) {
          spanBelow = false;
        }
      }

      x++;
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

  // Build local mask inside bounding box and optionally dilate under drawn stroke edges
  let mask = new Uint8Array(boxWidth * boxHeight);
  for (let y = expMinY; y <= expMaxY; y++) {
    const rowOff = y * width;
    const outRow = (y - expMinY) * boxWidth;
    for (let x = expMinX; x <= expMaxX; x++) {
      if (visited[rowOff + x] === 1) {
        mask[outRow + (x - expMinX)] = 1;
      }
    }
  }

  for (let pass = 0; pass < strokeExpandPx; pass++) {
    const nextMask = new Uint8Array(mask);
    for (let y = 0; y < boxHeight; y++) {
      const row = y * boxWidth;
      const globalRow = (expMinY + y) * width;
      for (let x = 0; x < boxWidth; x++) {
        const i = row + x;
        if (mask[i] === 1) continue;
        const globalIdx = globalRow + expMinX + x;
        // Keep stroke dilation strictly inside painted stroke pixels (never jumping printed outlines)
        if (boundaryMask && boundaryMask[globalIdx] !== 0) continue;
        const globalOff = globalIdx * 4;
        if (rgba[globalOff + 3] < 85) continue;
        if (
          (x > 0 && mask[i - 1] === 1) ||
          (x < boxWidth - 1 && mask[i + 1] === 1) ||
          (y > 0 && mask[i - boxWidth] === 1) ||
          (y < boxHeight - 1 && mask[i + boxWidth] === 1)
        ) {
          nextMask[i] = 1;
        }
      }
    }
    mask = nextMask;
  }

  // 1px dilation into adjacent printed line-art boundary pixels (strictly from original interior)
  if (boundaryMask) {
    for (let y = expMinY; y <= expMaxY; y++) {
      const rowOff = y * width;
      const outRow = (y - expMinY) * boxWidth;
      for (let x = expMinX; x <= expMaxX; x++) {
        const idx = rowOff + x;
        if (boundaryMask[idx] !== 1) continue;
        if (
          (x > 0 && visited[idx - 1] === 1) ||
          (x < width - 1 && visited[idx + 1] === 1) ||
          (y > 0 && visited[idx - width] === 1) ||
          (y < height - 1 && visited[idx + width] === 1)
        ) {
          mask[outRow + (x - expMinX)] = 1;
        }
      }
    }
  }

  const data = new Uint8ClampedArray(boxWidth * boxHeight * 4);
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] === 1) {
      const o = i * 4;
      data[o] = targetR;
      data[o + 1] = targetG;
      data[o + 2] = targetB;
      data[o + 3] = 255;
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
