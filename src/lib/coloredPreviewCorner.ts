import { resolveFallbackCuratedPalette } from './coloringPalettes';

/** Fraction along bottom and right edges where the diagonal colored corner begins. */
export const CORNER_SPLIT_FRAC = 0.28;

export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

function parseHexRgb(hex: string): RgbColor | null {
  const clean = hex.trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(clean)) {
    return {
      r: parseInt(clean[0] + clean[0], 16),
      g: parseInt(clean[1] + clean[1], 16),
      b: parseInt(clean[2] + clean[2], 16),
    };
  }
  if (/^[0-9a-f]{6}$/i.test(clean)) {
    return {
      r: parseInt(clean.slice(0, 2), 16),
      g: parseInt(clean.slice(2, 4), 16),
      b: parseInt(clean.slice(4, 6), 16),
    };
  }
  return null;
}

function hashString(input: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function blendTowardWhite(c: RgbColor, amount: number): RgbColor {
  return {
    r: Math.round(c.r + (255 - c.r) * amount),
    g: Math.round(c.g + (255 - c.g) * amount),
    b: Math.round(c.b + (255 - c.b) * amount),
  };
}

function blendTowardDark(c: RgbColor, amount: number): RgbColor {
  return {
    r: Math.round(c.r * (1 - amount)),
    g: Math.round(c.g * (1 - amount)),
    b: Math.round(c.b * (1 - amount)),
  };
}

function rgbToHex(c: RgbColor): string {
  const toHex = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${toHex(c.r)}${toHex(c.g)}${toHex(c.b)}`;
}

export interface AutoColorFillSeed {
  /** Normalized X coordinate in [0, 1] guaranteed to sit inside an open region pixel. */
  x: number;
  /** Normalized Y coordinate in [0, 1] guaranteed to sit inside an open region pixel. */
  y: number;
  /** Hex fill color (#rrggbb). */
  color: string;
}

/**
 * Computes deterministic, symmetry-aware, role-weighted auto-color fill operations directly from
 * a sheet's canonical `boundaryMask` (`0` = open interior, `1` = solid line-art wall).
 * Used by Dev Lab's "Open to Color" flow so the user starts from the auto-colored baseline as
 * real editable Fill operations.
 */
export function computeAutoColorFillSeeds(
  boundaryMask: Uint8Array,
  width: number,
  height: number,
  suggestedColors?: readonly string[],
  seedKey = '',
  maxRegions = 320,
): AutoColorFillSeed[] {
  const n = width * height;
  if (n <= 4 || boundaryMask.length < n) return [];

  const basePalette: RgbColor[] = [];
  const fallbackPalette = resolveFallbackCuratedPalette(seedKey);
  const sourceHexes =
    suggestedColors && suggestedColors.length > 0 ? suggestedColors : fallbackPalette.colors;
  for (const hex of sourceHexes) {
    const rgb = parseHexRgb(hex);
    if (!rgb) continue;
    const lum = 0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b;
    if (lum < 28 || lum > 246) continue;
    basePalette.push(rgb);
  }
  if (basePalette.length < 3) {
    for (const hex of fallbackPalette.colors) {
      const rgb = parseHexRgb(hex);
      if (rgb) basePalette.push(rgb);
    }
  }

  const seedHash = hashString(seedKey);
  const palette: RgbColor[] = [...basePalette];
  if (palette.length >= 2 && (seedHash & 1) === 1) {
    [palette[0], palette[1]] = [palette[1], palette[0]];
  }
  if (palette.length >= 4 && ((seedHash >>> 1) & 1) === 1) {
    [palette[2], palette[3]] = [palette[3], palette[2]];
  }
  if (palette.length >= 6 && ((seedHash >>> 2) & 1) === 1) {
    [palette[4], palette[5]] = [palette[5], palette[4]];
  }

  const extendedPalette: RgbColor[] = [
    ...palette,
    ...palette.map((c) => blendTowardWhite(c, 0.30)),
    ...palette.slice(0, 3).map((c) => blendTowardDark(c, 0.14)),
  ];

  // Connected-component labeling on canonical boundaryMask
  const labels = new Int32Array(n);
  const queue = new Int32Array(n);
  interface RegionInfo {
    id: number;
    area: number;
    touchesEdge: boolean;
    cx: number;
    cy: number;
    w: number;
    h: number;
    fallbackSeedX: number;
    fallbackSeedY: number;
  }
  const regions: RegionInfo[] = [];

  for (let start = 0; start < n; start++) {
    if (boundaryMask[start] !== 0 || labels[start] !== 0) continue;
    const regionId = regions.length + 1;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    labels[start] = regionId;

    let area = 0;
    let touchesEdge = false;
    let sumX = 0;
    let sumY = 0;
    let minX = width;
    let maxX = 0;
    let minY = height;
    let maxY = 0;
    const firstX = start % width;
    const firstY = (start - firstX) / width;

    while (head < tail) {
      const cur = queue[head++];
      const x = cur % width;
      const y = (cur - x) / width;
      area += 1;
      sumX += x;
      sumY += y;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) {
        touchesEdge = true;
      }

      if (x > 0) {
        const nb = cur - 1;
        if (boundaryMask[nb] === 0 && labels[nb] === 0) {
          labels[nb] = regionId;
          queue[tail++] = nb;
        }
      }
      if (x + 1 < width) {
        const nb = cur + 1;
        if (boundaryMask[nb] === 0 && labels[nb] === 0) {
          labels[nb] = regionId;
          queue[tail++] = nb;
        }
      }
      if (y > 0) {
        const nb = cur - width;
        if (boundaryMask[nb] === 0 && labels[nb] === 0) {
          labels[nb] = regionId;
          queue[tail++] = nb;
        }
      }
      if (y + 1 < height) {
        const nb = cur + width;
        if (boundaryMask[nb] === 0 && labels[nb] === 0) {
          labels[nb] = regionId;
          queue[tail++] = nb;
        }
      }
    }

    regions.push({
      id: regionId,
      area,
      touchesEdge,
      cx: sumX / area,
      cy: sumY / area,
      w: maxX - minX + 1,
      h: maxY - minY + 1,
      fallbackSeedX: firstX,
      fallbackSeedY: firstY,
    });
  }

  const regionCount = regions.length;
  if (regionCount === 0) return [];

  const minRegionArea = Math.max(8, Math.floor(n * 0.00004));
  const tinyHighlightMaxArea = Math.max(12, Math.floor(n * 0.00035));

  // Build adjacency across outline walls (scaled proportionally for full-res line art)
  const adj: Array<Set<number>> = Array.from({ length: regionCount + 1 }, () => new Set<number>());
  const probeStep = Math.max(2, Math.min(10, Math.round(Math.max(width, height) / 140)));

  for (let y = probeStep; y < height - probeStep; y++) {
    const row = y * width;
    for (let x = probeStep; x < width - probeStep; x++) {
      const idx = row + x;
      if (boundaryMask[idx] === 0) continue;
      const left = labels[idx - probeStep];
      const right = labels[idx + probeStep];
      if (left > 0 && right > 0 && left !== right) {
        adj[left].add(right);
        adj[right].add(left);
      }
      const up = labels[idx - probeStep * width];
      const down = labels[idx + probeStep * width];
      if (up > 0 && down > 0 && up !== down) {
        adj[up].add(down);
        adj[down].add(up);
      }
    }
  }

  const interior = regions.filter((r) => !r.touchesEdge && r.area >= minRegionArea);
  const mirrorPartner = new Int32Array(regionCount + 1);
  const posTolX = width * 0.04;
  const posTolY = height * 0.035;

  for (let i = 0; i < interior.length; i++) {
    const a = interior[i];
    if (mirrorPartner[a.id] !== 0) continue;
    if (Math.abs(a.cx - width * 0.5) < width * 0.03) continue;
    const targetX = width - 1 - a.cx;
    let bestId = 0;
    let bestDist = Infinity;
    for (let j = i + 1; j < interior.length; j++) {
      const b = interior[j];
      if (mirrorPartner[b.id] !== 0) continue;
      const areaRatio = a.area > b.area ? a.area / b.area : b.area / a.area;
      if (areaRatio > 1.32) continue;
      const dx = Math.abs(b.cx - targetX);
      const dy = Math.abs(b.cy - a.cy);
      if (dx <= posTolX && dy <= posTolY) {
        const d = dx + dy;
        if (d < bestDist) {
          bestDist = d;
          bestId = b.id;
        }
      }
    }
    if (bestId > 0) {
      mirrorPartner[a.id] = bestId;
      mirrorPartner[bestId] = a.id;
    }
  }

  interior.sort((a, b) => b.area - a.area);
  const assignedColorIdx = new Int32Array(regionCount + 1).fill(-1);
  const colorUsage = new Int32Array(extendedPalette.length);

  for (const r of interior) {
    if (assignedColorIdx[r.id] >= 0) continue;
    if (r.area <= tinyHighlightMaxArea && Math.max(r.w, r.h) / Math.max(1, Math.min(r.w, r.h)) < 2.2) {
      continue;
    }

    const partnerId = mirrorPartner[r.id];
    const forbidden = new Set<number>();
    for (const nb of adj[r.id]) {
      if (assignedColorIdx[nb] >= 0) forbidden.add(assignedColorIdx[nb]);
    }
    if (partnerId > 0 && !adj[r.id].has(partnerId)) {
      for (const nb of adj[partnerId]) {
        if (assignedColorIdx[nb] >= 0) forbidden.add(assignedColorIdx[nb]);
      }
    }

    const areaFrac = r.area / n;
    const scorePrimary = (c: number): number => {
      const tier = c < 2 ? 0 : c < 4 ? 1 : 2;
      const usageWeight = tier === 0 ? 1.0 : tier === 1 ? 1.25 : 1.75;
      let sizeBias = 0;
      if (areaFrac >= 0.035) {
        sizeBias = tier === 0 ? 0 : tier === 1 ? 1.8 : 4.2;
      } else if (areaFrac >= 0.008) {
        sizeBias = tier === 0 ? 0.4 : tier === 1 ? 0 : 1.4;
      } else {
        sizeBias = tier === 0 ? 1.6 : tier === 1 ? 0.6 : 0;
      }
      return colorUsage[c] * usageWeight + sizeBias;
    };

    let chosen = -1;
    let bestScore = Infinity;
    for (let c = 0; c < palette.length; c++) {
      if (forbidden.has(c)) continue;
      const sc = scorePrimary(c);
      if (sc < bestScore) {
        bestScore = sc;
        chosen = c;
      }
    }
    if (chosen < 0) {
      for (let c = palette.length; c < extendedPalette.length; c++) {
        if (forbidden.has(c)) continue;
        const sc = colorUsage[c] * 1.15 + (c - palette.length) * 0.08;
        if (sc < bestScore) {
          bestScore = sc;
          chosen = c;
        }
      }
    }
    if (chosen < 0) {
      chosen = r.id % palette.length;
    }

    assignedColorIdx[r.id] = chosen;
    colorUsage[chosen] += 1;
    if (partnerId > 0 && assignedColorIdx[partnerId] < 0 && !adj[r.id].has(partnerId)) {
      assignedColorIdx[partnerId] = chosen;
      colorUsage[chosen] += 1;
    }
  }

  // Pick a guaranteed open interior seed pixel closest to each colored region's centroid
  const bestSeedX = new Int32Array(regionCount + 1).fill(-1);
  const bestSeedY = new Int32Array(regionCount + 1).fill(-1);
  const bestSeedDist = new Float64Array(regionCount + 1).fill(Infinity);
  const bestSeedIsInterior = new Uint8Array(regionCount + 1);

  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const idx = row + x;
      const lbl = labels[idx];
      if (lbl <= 0 || assignedColorIdx[lbl] < 0) continue;
      const isDeep =
        labels[idx - 1] === lbl &&
        labels[idx + 1] === lbl &&
        labels[idx - width] === lbl &&
        labels[idx + width] === lbl;
      if (!isDeep && bestSeedIsInterior[lbl] === 1) continue;
      const r = regions[lbl - 1];
      const dx = x - r.cx;
      const dy = y - r.cy;
      const dist = dx * dx + dy * dy;
      if ((isDeep && bestSeedIsInterior[lbl] === 0) || dist < bestSeedDist[lbl]) {
        bestSeedDist[lbl] = dist;
        bestSeedX[lbl] = x;
        bestSeedY[lbl] = y;
        bestSeedIsInterior[lbl] = isDeep ? 1 : 0;
      }
    }
  }

  const seeds: AutoColorFillSeed[] = [];
  for (const r of interior) {
    if (seeds.length >= maxRegions) break;
    const cIdx = assignedColorIdx[r.id];
    if (cIdx < 0) continue;
    const base = extendedPalette[cIdx];
    const areaFrac = r.area / n;
    const rgb =
      areaFrac > 0.14
        ? blendTowardWhite(base, 0.28)
        : areaFrac > 0.055
          ? blendTowardWhite(base, 0.10)
          : base;
    const sx = bestSeedX[r.id] >= 0 ? bestSeedX[r.id] : r.fallbackSeedX;
    const sy = bestSeedY[r.id] >= 0 ? bestSeedY[r.id] : r.fallbackSeedY;
    if (boundaryMask[sy * width + sx] !== 0) continue;
    seeds.push({
      x: (sx + 0.5) / width,
      y: (sy + 0.5) / height,
      color: rgbToHex(rgb),
    });
  }

  return seeds;
}

/**
 * Detects whether an RGBA buffer already contains meaningful color (e.g. Pokemon Dream World
 * SVGs, Pokemon TCG cards, or full-color illustrations) rather than monochrome line art.
 */
export function isColoredPixelBuffer(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): boolean {
  const total = width * height;
  if (total <= 0) return false;
  const stride = total > 80_000 ? 4 : 1;
  let sampled = 0;
  let nonWhite = 0;
  let colored = 0;

  for (let i = 0; i < total; i += stride) {
    const off = i * 4;
    const a = rgba[off + 3];
    if (a < 128) continue;
    sampled += 1;
    const r = rgba[off];
    const g = rgba[off + 1];
    const b = rgba[off + 2];
    const max = r > g ? (r > b ? r : b) : g > b ? g : b;
    const min = r < g ? (r < b ? r : b) : g < b ? g : b;
    if (max < 245 || min < 235) {
      nonWhite += 1;
    }
    if (max - min >= 34) {
      colored += 1;
    }
  }

  if (sampled === 0) return false;
  return colored / sampled >= 0.006 || (nonWhite > 20 && colored / nonWhite >= 0.025);
}

/**
 * Converts a full-color source artwork into clean black-and-white coloring-page outlines
 * onto white paper by combining dark ink preservation with luminance + chroma Sobel edges.
 */
export function extractSketchLineArt(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): Uint8ClampedArray {
  const n = width * height;
  const luma = new Float32Array(n);
  const rCh = new Float32Array(n);
  const gCh = new Float32Array(n);
  const bCh = new Float32Array(n);

  for (let i = 0; i < n; i++) {
    const off = i * 4;
    const a = rgba[off + 3] / 255;
    const r = rgba[off] * a + 255 * (1 - a);
    const g = rgba[off + 1] * a + 255 * (1 - a);
    const b = rgba[off + 2] * a + 255 * (1 - a);
    rCh[i] = r;
    gCh[i] = g;
    bCh[i] = b;
    luma[i] = 0.299 * r + 0.587 * g + 0.114 * b;
  }

  const out = new Uint8ClampedArray(n * 4);
  out.fill(255);

  const sobelAt = (buf: Float32Array, x: number, y: number): number => {
    const row0 = (y - 1) * width;
    const row1 = y * width;
    const row2 = (y + 1) * width;
    const gx =
      -buf[row0 + x - 1] +
      buf[row0 + x + 1] -
      2 * buf[row1 + x - 1] +
      2 * buf[row1 + x + 1] -
      buf[row2 + x - 1] +
      buf[row2 + x + 1];
    const gy =
      -buf[row0 + x - 1] -
      2 * buf[row0 + x] -
      buf[row0 + x + 1] +
      buf[row2 + x - 1] +
      2 * buf[row2 + x] +
      buf[row2 + x + 1];
    return Math.hypot(gx, gy) * 0.25;
  };

  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const idx = row + x;
      const lum = luma[idx];
      const darkInk = lum < 96 ? Math.min(1, (96 - lum) / 56) : 0;
      // Avoid Sobel-dilating pixels immediately bordering an existing dark ink stroke,
      // which otherwise doubles stroke thickness on low-resolution thumbnails.
      let edgeInk = 0;
      if (darkInk === 0) {
        const nearDarkInk =
          luma[idx - 1] < 96 ||
          luma[idx + 1] < 96 ||
          luma[idx - width] < 96 ||
          luma[idx + width] < 96;
        if (!nearDarkInk) {
          const gradL = sobelAt(luma, x, y);
          const gradColor =
            Math.max(sobelAt(rCh, x, y), sobelAt(gCh, x, y), sobelAt(bCh, x, y)) * 0.72;
          const edge = Math.max(gradL, gradColor);
          edgeInk = edge > 24 ? Math.min(1, (edge - 24) / 48) : 0;
        }
      }
      const ink = Math.max(darkInk, edgeInk);
      const gray = Math.round(255 - ink * 235);
      const off = idx * 4;
      out[off] = gray;
      out[off + 1] = gray;
      out[off + 2] = gray;
      out[off + 3] = 255;
    }
  }

  return out;
}

/**
 * Algorithmically colors a monochrome coloring sheet using connected-component flood fill,
 * symmetry pairing (so mirrored wings, ears, petals, and wheels share matching colors),
 * and adjacency-aware graph coloring driven by `suggestedColors`.
 */
export function colorizeLineArtBuffer(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  suggestedColors?: readonly string[],
  seedKey = '',
): Uint8ClampedArray {
  const n = width * height;
  const out = new Uint8ClampedArray(rgba);
  if (n <= 4) return out;

  const basePalette: RgbColor[] = [];
  const fallbackPalette = resolveFallbackCuratedPalette(seedKey);
  const sourceHexes =
    suggestedColors && suggestedColors.length > 0 ? suggestedColors : fallbackPalette.colors;
  for (const hex of sourceHexes) {
    const rgb = parseHexRgb(hex);
    if (!rgb) continue;
    // Avoid near-black or near-white swatches dominating algorithmic fills
    const lum = 0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b;
    if (lum < 28 || lum > 246) continue;
    basePalette.push(rgb);
  }
  if (basePalette.length < 3) {
    for (const hex of fallbackPalette.colors) {
      const rgb = parseHexRgb(hex);
      if (rgb) basePalette.push(rgb);
    }
  }

  // Keep curated role hierarchy intact ([0..1] dominant, [2..3] mid, [4..5] accents),
  // swapping only within paired tiers per sheet so neighbors vary without breaking art direction.
  const seedHash = hashString(seedKey);
  const palette: RgbColor[] = [...basePalette];
  if (palette.length >= 2 && (seedHash & 1) === 1) {
    [palette[0], palette[1]] = [palette[1], palette[0]];
  }
  if (palette.length >= 4 && ((seedHash >>> 1) & 1) === 1) {
    [palette[2], palette[3]] = [palette[3], palette[2]];
  }
  if (palette.length >= 6 && ((seedHash >>> 2) & 1) === 1) {
    [palette[4], palette[5]] = [palette[5], palette[4]];
  }

  // Add softly lightened tints and subtle shaded tones for high-degree mosaics/mandalas
  const extendedPalette: RgbColor[] = [
    ...palette,
    ...palette.map((c) => blendTowardWhite(c, 0.30)),
    ...palette.slice(0, 3).map((c) => blendTowardDark(c, 0.14)),
  ];

  // Build line-art wall mask (dark strokes)
  const wallMask = new Uint8Array(n);
  const inkAlpha = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const off = i * 4;
    const a = rgba[off + 3] / 255;
    const lum = (0.299 * rgba[off] + 0.587 * rgba[off + 1] + 0.114 * rgba[off + 2]) * a + 255 * (1 - a);
    if (lum < 176) {
      wallMask[i] = 1;
    }
    if (lum < 238) {
      inkAlpha[i] = Math.min(1, (238 - lum) / 195);
    }
  }

  // Connected-component labeling (4-neighbor BFS)
  const labels = new Int32Array(n);
  const queue = new Int32Array(n);
  interface RegionInfo {
    id: number;
    area: number;
    touchesEdge: boolean;
    cx: number;
    cy: number;
    w: number;
    h: number;
  }
  const regions: RegionInfo[] = [];

  for (let start = 0; start < n; start++) {
    if (wallMask[start] || labels[start] !== 0) continue;
    const regionId = regions.length + 1;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    labels[start] = regionId;

    let area = 0;
    let touchesEdge = false;
    let sumX = 0;
    let sumY = 0;
    let minX = width;
    let maxX = 0;
    let minY = height;
    let maxY = 0;

    while (head < tail) {
      const cur = queue[head++];
      const x = cur % width;
      const y = (cur - x) / width;
      area += 1;
      sumX += x;
      sumY += y;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) {
        touchesEdge = true;
      }

      if (x > 0) {
        const nb = cur - 1;
        if (!wallMask[nb] && labels[nb] === 0) {
          labels[nb] = regionId;
          queue[tail++] = nb;
        }
      }
      if (x + 1 < width) {
        const nb = cur + 1;
        if (!wallMask[nb] && labels[nb] === 0) {
          labels[nb] = regionId;
          queue[tail++] = nb;
        }
      }
      if (y > 0) {
        const nb = cur - width;
        if (!wallMask[nb] && labels[nb] === 0) {
          labels[nb] = regionId;
          queue[tail++] = nb;
        }
      }
      if (y + 1 < height) {
        const nb = cur + width;
        if (!wallMask[nb] && labels[nb] === 0) {
          labels[nb] = regionId;
          queue[tail++] = nb;
        }
      }
    }

    regions.push({
      id: regionId,
      area,
      touchesEdge,
      cx: sumX / area,
      cy: sumY / area,
      w: maxX - minX + 1,
      h: maxY - minY + 1,
    });
  }

  const regionCount = regions.length;
  if (regionCount === 0) return out;

  const minRegionArea = Math.max(6, Math.floor(n * 0.00004));
  const tinyHighlightMaxArea = Math.max(10, Math.floor(n * 0.00035));

  // Build adjacency across 1..3px line-art walls
  const adj: Array<Set<number>> = Array.from({ length: regionCount + 1 }, () => new Set<number>());
  const probeStep = Math.max(2, Math.min(4, Math.round(Math.max(width, height) / 140)));

  for (let y = probeStep; y < height - probeStep; y++) {
    const row = y * width;
    for (let x = probeStep; x < width - probeStep; x++) {
      const idx = row + x;
      if (!wallMask[idx]) continue;
      const left = labels[idx - probeStep];
      const right = labels[idx + probeStep];
      if (left > 0 && right > 0 && left !== right) {
        adj[left].add(right);
        adj[right].add(left);
      }
      const up = labels[idx - probeStep * width];
      const down = labels[idx + probeStep * width];
      if (up > 0 && down > 0 && up !== down) {
        adj[up].add(down);
        adj[down].add(up);
      }
    }
  }

  // Pair horizontally mirrored interior regions so symmetric features share colors
  const interior = regions.filter((r) => !r.touchesEdge && r.area >= minRegionArea);
  const mirrorPartner = new Int32Array(regionCount + 1);
  const posTolX = width * 0.04;
  const posTolY = height * 0.035;

  for (let i = 0; i < interior.length; i++) {
    const a = interior[i];
    if (mirrorPartner[a.id] !== 0) continue;
    // Skip regions centered right on the midline
    if (Math.abs(a.cx - width * 0.5) < width * 0.03) continue;
    const targetX = width - 1 - a.cx;
    let bestId = 0;
    let bestDist = Infinity;
    for (let j = i + 1; j < interior.length; j++) {
      const b = interior[j];
      if (mirrorPartner[b.id] !== 0) continue;
      const areaRatio = a.area > b.area ? a.area / b.area : b.area / a.area;
      if (areaRatio > 1.32) continue;
      const dx = Math.abs(b.cx - targetX);
      const dy = Math.abs(b.cy - a.cy);
      if (dx <= posTolX && dy <= posTolY) {
        const d = dx + dy;
        if (d < bestDist) {
          bestDist = d;
          bestId = b.id;
        }
      }
    }
    if (bestId > 0) {
      mirrorPartner[a.id] = bestId;
      mirrorPartner[bestId] = a.id;
    }
  }

  // Sort interior regions largest-first for greedy graph coloring
  interior.sort((a, b) => b.area - a.area);
  const assignedColorIdx = new Int32Array(regionCount + 1).fill(-1);
  const colorUsage = new Int32Array(extendedPalette.length);

  for (const r of interior) {
    if (assignedColorIdx[r.id] >= 0) continue;
    // Keep tiny roughly-circular white highlights (eyes, sparkles) crisp white
    if (r.area <= tinyHighlightMaxArea && Math.max(r.w, r.h) / Math.max(1, Math.min(r.w, r.h)) < 2.2) {
      continue;
    }

    const partnerId = mirrorPartner[r.id];
    const forbidden = new Set<number>();
    for (const nb of adj[r.id]) {
      if (assignedColorIdx[nb] >= 0) forbidden.add(assignedColorIdx[nb]);
    }
    if (partnerId > 0 && !adj[r.id].has(partnerId)) {
      for (const nb of adj[partnerId]) {
        if (assignedColorIdx[nb] >= 0) forbidden.add(assignedColorIdx[nb]);
      }
    }

    // Role-weighted selection: large regions prefer dominant tones [0..1],
    // medium regions balance [0..3], and small details get rich accents [4..5].
    const areaFrac = r.area / n;
    const scorePrimary = (c: number): number => {
      const tier = c < 2 ? 0 : c < 4 ? 1 : 2;
      const usageWeight = tier === 0 ? 1.0 : tier === 1 ? 1.25 : 1.75;
      let sizeBias = 0;
      if (areaFrac >= 0.035) {
        sizeBias = tier === 0 ? 0 : tier === 1 ? 1.8 : 4.2;
      } else if (areaFrac >= 0.008) {
        sizeBias = tier === 0 ? 0.4 : tier === 1 ? 0 : 1.4;
      } else {
        sizeBias = tier === 0 ? 1.6 : tier === 1 ? 0.6 : 0;
      }
      return colorUsage[c] * usageWeight + sizeBias;
    };

    let chosen = -1;
    let bestScore = Infinity;
    for (let c = 0; c < palette.length; c++) {
      if (forbidden.has(c)) continue;
      const sc = scorePrimary(c);
      if (sc < bestScore) {
        bestScore = sc;
        chosen = c;
      }
    }
    if (chosen < 0) {
      for (let c = palette.length; c < extendedPalette.length; c++) {
        if (forbidden.has(c)) continue;
        const sc = colorUsage[c] * 1.15 + (c - palette.length) * 0.08;
        if (sc < bestScore) {
          bestScore = sc;
          chosen = c;
        }
      }
    }
    if (chosen < 0) {
      chosen = r.id % palette.length;
    }

    assignedColorIdx[r.id] = chosen;
    colorUsage[chosen] += 1;
    if (partnerId > 0 && assignedColorIdx[partnerId] < 0 && !adj[r.id].has(partnerId)) {
      assignedColorIdx[partnerId] = chosen;
      colorUsage[chosen] += 1;
    }
  }

  // Compute final per-region RGB (soften huge background-like interior regions so they stay airy)
  const regionRgb: Array<RgbColor | null> = new Array(regionCount + 1).fill(null);
  for (const r of regions) {
    const cIdx = assignedColorIdx[r.id];
    if (cIdx < 0) continue;
    const base = extendedPalette[cIdx];
    const areaFrac = r.area / n;
    regionRgb[r.id] =
      areaFrac > 0.14
        ? blendTowardWhite(base, 0.28)
        : areaFrac > 0.055
          ? blendTowardWhite(base, 0.10)
          : base;
  }

  // Paint colored regions underneath crisp anti-aliased original line art
  for (let i = 0; i < n; i++) {
    const lbl = labels[i];
    const fill = lbl > 0 ? regionRgb[lbl] : null;
    if (!fill) continue;
    const off = i * 4;
    const ink = inkAlpha[i];
    if (ink <= 0.001) {
      out[off] = fill.r;
      out[off + 1] = fill.g;
      out[off + 2] = fill.b;
      out[off + 3] = 255;
    } else {
      const inv = 1 - ink;
      const lineR = rgba[off];
      const lineG = rgba[off + 1];
      const lineB = rgba[off + 2];
      out[off] = Math.round(fill.r * inv + lineR * ink);
      out[off + 1] = Math.round(fill.g * inv + lineG * ink);
      out[off + 2] = Math.round(fill.b * inv + lineB * ink);
      out[off + 3] = 255;
    }
  }

  return out;
}

/**
 * Composites a crisp black-and-white sheet preview with the colored version peeking cleanly
 * in the bottom-right diagonal corner, separated by a refined hairline edge.
 */
export function compositeColoredCornerPreview(
  bwSource: CanvasImageSource,
  coloredSource: CanvasImageSource,
  outCtx: CanvasRenderingContext2D,
  outW: number,
  outH: number,
): void {
  outCtx.save();
  outCtx.fillStyle = '#ffffff';
  outCtx.fillRect(0, 0, outW, outH);
  outCtx.imageSmoothingEnabled = true;
  outCtx.imageSmoothingQuality = 'high';
  outCtx.drawImage(bwSource, 0, 0, outW, outH);

  const splitX = outW * CORNER_SPLIT_FRAC;
  const splitY = outH * CORNER_SPLIT_FRAC;

  // Clip bottom-right diagonal corner to reveal the colored version aligned 1:1
  outCtx.save();
  outCtx.beginPath();
  outCtx.moveTo(splitX, outH);
  outCtx.lineTo(outW, splitY);
  outCtx.lineTo(outW, outH);
  outCtx.closePath();
  outCtx.clip();
  outCtx.fillStyle = '#ffffff';
  outCtx.fillRect(0, 0, outW, outH);
  outCtx.drawImage(coloredSource, 0, 0, outW, outH);
  outCtx.restore();

  // Crisp studio diagonal seam (subtle white highlight + soft hairline shadow)
  const scale = Math.max(1, Math.min(outW, outH) / 220);
  outCtx.lineCap = 'butt';
  outCtx.beginPath();
  outCtx.moveTo(splitX, outH);
  outCtx.lineTo(outW, splitY);
  outCtx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
  outCtx.lineWidth = 2.2 * scale;
  outCtx.stroke();

  outCtx.beginPath();
  outCtx.moveTo(splitX, outH);
  outCtx.lineTo(outW, splitY);
  outCtx.strokeStyle = 'rgba(15, 23, 42, 0.16)';
  outCtx.lineWidth = 1.0 * scale;
  outCtx.stroke();
  outCtx.restore();
}

/**
 * Splits a rendered sheet canvas into separate crisp B&W line-art and full-color canvases
 * (reusing original colors when the source is already colored like Pokemon Dream World,
 * or running symmetry-aware algorithmic flood-fill for monochrome B&W sheets).
 */
export function renderBwAndColoredCanvases(
  srcCanvas: HTMLCanvasElement,
  options?: { suggestedColors?: readonly string[]; seedKey?: string; skipAutoColorize?: boolean },
): { bwCanvas: HTMLCanvasElement; colorCanvas: HTMLCanvasElement; wasAlreadyColored: boolean } | null {
  const w = srcCanvas.width;
  const h = srcCanvas.height;
  if (w < 16 || h < 16 || typeof document === 'undefined') return null;
  const ctx = srcCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  let imgData: ImageData;
  try {
    imgData = ctx.getImageData(0, 0, w, h);
  } catch {
    return null;
  }

  const wasAlreadyColored = isColoredPixelBuffer(imgData.data, w, h);
  const bwCanvas = document.createElement('canvas');
  bwCanvas.width = w;
  bwCanvas.height = h;
  const bwCtx = bwCanvas.getContext('2d');

  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = w;
  colorCanvas.height = h;
  const colorCtx = colorCanvas.getContext('2d');

  if (!bwCtx || !colorCtx) {
    bwCanvas.width = 0;
    bwCanvas.height = 0;
    colorCanvas.width = 0;
    colorCanvas.height = 0;
    return null;
  }

  if (wasAlreadyColored) {
    const sketchRgba = extractSketchLineArt(imgData.data, w, h);
    const sketchImg = bwCtx.createImageData(w, h);
    sketchImg.data.set(sketchRgba);
    bwCtx.putImageData(sketchImg, 0, 0);
    colorCtx.putImageData(imgData, 0, 0);
  } else if (options?.skipAutoColorize) {
    bwCtx.putImageData(imgData, 0, 0);
    colorCtx.putImageData(imgData, 0, 0);
  } else {
    bwCtx.putImageData(imgData, 0, 0);
    const coloredRgba = colorizeLineArtBuffer(
      imgData.data,
      w,
      h,
      options?.suggestedColors,
      options?.seedKey ?? '',
    );
    const coloredImg = colorCtx.createImageData(w, h);
    coloredImg.data.set(coloredRgba);
    colorCtx.putImageData(coloredImg, 0, 0);
  }

  return { bwCanvas, colorCanvas, wasAlreadyColored };
}

/**
 * Transforms an in-memory rendered sheet canvas (either monochrome B&W or already-colored
 * external artwork like Pokemon Dream World) in-place into a corner-peek gallery preview.
 */
export function applyColoredCornerToCanvas(
  canvas: HTMLCanvasElement,
  options?: { suggestedColors?: readonly string[]; seedKey?: string },
): boolean {
  const split = renderBwAndColoredCanvases(canvas, options);
  if (!split) return false;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    split.bwCanvas.width = 0;
    split.bwCanvas.height = 0;
    split.colorCanvas.width = 0;
    split.colorCanvas.height = 0;
    return false;
  }
  try {
    compositeColoredCornerPreview(split.bwCanvas, split.colorCanvas, ctx, canvas.width, canvas.height);
    return true;
  } finally {
    split.bwCanvas.width = 0;
    split.bwCanvas.height = 0;
    split.colorCanvas.width = 0;
    split.colorCanvas.height = 0;
  }
}
