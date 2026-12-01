import { hexToRgb } from './color';

export interface FloodFillResult {
  /** RGBA pixel buffer for the filled region (bounding box cropped) */
  data: Uint8ClampedArray;
  minX: number;
  minY: number;
  boxWidth: number;
  boxHeight: number;
  pixelCount: number;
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
  };
}
