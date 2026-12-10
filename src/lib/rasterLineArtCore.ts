import { extractPerceptualLineArtMask } from './photoLineArt';
import { vectorizeBinaryMaskToSvg, vectorizeBwRgbaToSvg } from './vectorizeLineArt';

export type VectorizeStage = 'analyzing' | 'tracing' | 'vectorizing';

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}

function rgbToHex(r: number, g: number, b: number): string {
  return `#${[r, g, b]
    .map((v) => clampByte(v).toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase()}`;
}

function rgbLuminance(r: number, g: number, b: number): number {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

function rgbSaturation(r: number, g: number, b: number): number {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max === 0) return 0;
  return (max - min) / max;
}

function pickDistinctPalette(
  entries: { rgb: [number, number, number]; weight: number }[],
  maxColors = 6,
): string[] {
  const sorted = [...entries].sort((a, b) => b.weight - a.weight);
  const picked: [number, number, number][] = [];
  for (const item of sorted) {
    if (picked.length >= maxColors) break;
    const tooClose = picked.some((p) => {
      const dr = p[0] - item.rgb[0];
      const dg = p[1] - item.rgb[1];
      const db = p[2] - item.rgb[2];
      return Math.sqrt(dr * dr + dg * dg + db * db) < 48;
    });
    if (tooClose) continue;
    picked.push(item.rgb);
  }
  return picked.map(([r, g, b]) => rgbToHex(r, g, b));
}

/**
 * Extracts a vivid palette from RGBA pixel data (used for colored PNG/JPEG imports).
 */
export function extractPaletteFromRgba(data: Uint8ClampedArray, maxColors = 6): string[] {
  const buckets = new Map<
    string,
    { rSum: number; gSum: number; bSum: number; count: number; satSum: number }
  >();
  const stride = Math.max(1, Math.floor(data.length / (4 * 36000)));

  for (let p = 0; p < data.length; p += 4 * stride) {
    const a = data[p + 3];
    if (a < 180) continue;
    const r = data[p];
    const g = data[p + 1];
    const b = data[p + 2];
    const lum = rgbLuminance(r, g, b);
    const sat = rgbSaturation(r, g, b);
    if (lum > 240 || lum < 36 || sat < 0.2) continue;

    // 4-bit quantization per channel to cluster flat color regions cleanly
    const key = `${r >> 4},${g >> 4},${b >> 4}`;
    const prev = buckets.get(key);
    if (prev) {
      prev.rSum += r;
      prev.gSum += g;
      prev.bSum += b;
      prev.count++;
      prev.satSum += sat;
    } else {
      buckets.set(key, { rSum: r, gSum: g, bSum: b, count: 1, satSum: sat });
    }
  }

  const entries = Array.from(buckets.values()).map((b) => ({
    rgb: [b.rSum / b.count, b.gSum / b.count, b.bSum / b.count] as [number, number, number],
    weight: b.count * (1 + (b.satSum / b.count) * 1.6),
  }));

  return pickDistinctPalette(entries, maxColors);
}

/**
 * Classifies whether a raster RGBA buffer is a colored/shaded photograph or illustration
 * (needs perceptual edge extraction) versus a black-and-white scan or photographed B&W drawing
 * on paper (best vectorized directly via local paper-normalized ink tracing).
 */
export function isShadedOrColoredRaster(rawData: Uint8ClampedArray): boolean {
  let opaqueCount = 0;
  let chromaticCount = 0;
  let midtoneCount = 0;
  let brightCount = 0;
  let sumChRG = 0;
  let sumChRB = 0;
  let sumChRG2 = 0;
  let sumChRB2 = 0;
  const lumBins = new Uint32Array(32);

  for (let i = 0; i < rawData.length; i += 16) {
    if (rawData[i + 3] < 128) continue;
    opaqueCount++;
    const r = rawData[i];
    const g = rawData[i + 1];
    const b = rawData[i + 2];
    const lum = rgbLuminance(r, g, b);
    const sat = rgbSaturation(r, g, b);
    if (sat > 0.22 && lum > 40 && lum < 238) {
      chromaticCount++;
    }
    if (lum >= 65 && lum <= 215) {
      midtoneCount++;
    }
    // Track luminance-invariant paper chromaticity on non-ink pixels so unevenly lit warm paper
    // has near-zero chromatic dispersion while pastel multi-colored objects have distinct hues.
    if (lum >= 70) {
      brightCount++;
      const chRG = (r - g) / lum;
      const chRB = (r - b) / lum;
      sumChRG += chRG;
      sumChRB += chRB;
      sumChRG2 += chRG * chRG;
      sumChRB2 += chRB * chRB;
    }
    const bin = Math.min(31, lum >> 3);
    lumBins[bin]++;
  }
  if (opaqueCount === 0) return false;

  const isCleanBwScan =
    chromaticCount / opaqueCount <= 0.04 && midtoneCount / opaqueCount <= 0.16;
  if (isCleanBwScan) return false;

  // Detect photographed B&W pen/pencil sketches on uniformly warm/cool or shadowed paper:
  // near-zero luminance-invariant hue variation + bright paper peak + clear dark ink minority + minimal mid-shading.
  if (brightCount > 16) {
    const meanRG = sumChRG / brightCount;
    const meanRB = sumChRB / brightCount;
    const stdChRG = Math.sqrt(Math.max(0, sumChRG2 / brightCount - meanRG * meanRG));
    const stdChRB = Math.sqrt(Math.max(0, sumChRB2 / brightCount - meanRB * meanRB));
    if (stdChRG <= 0.025 && stdChRB <= 0.032) {
      let cum = 0;
      let p50 = 0;
      let p90 = 0;
      const target50 = opaqueCount * 0.5;
      const target90 = opaqueCount * 0.9;
      for (let b = 0; b < 32; b++) {
        cum += lumBins[b];
        if (!p50 && cum >= target50) p50 = b * 8 + 4;
        if (!p90 && cum >= target90) {
          p90 = b * 8 + 4;
          break;
        }
      }

      if (p50 >= 150 && p90 >= 176) {
        let paperPixels = 0;
        let darkInkPixels = 0;
        let midShadingPixels = 0;
        const paperFloor = p50 - 38;
        const inkCeil = p50 - 72;
        for (let b = 0; b < 32; b++) {
          const binLum = b * 8 + 4;
          const count = lumBins[b];
          if (binLum >= paperFloor) paperPixels += count;
          else if (binLum <= inkCeil) darkInkPixels += count;
          else midShadingPixels += count;
        }
        const paperRatio = paperPixels / opaqueCount;
        const inkRatio = darkInkPixels / opaqueCount;
        const midRatio = midShadingPixels / opaqueCount;
        if (paperRatio >= 0.72 && inkRatio >= 0.01 && inkRatio <= 0.28 && midRatio <= 0.08) {
          return false;
        }
      }
    }
  }

  return true;
}

/**
 * Pure worker-safe raster RGBA to coloring-page SVG vectorization pipeline.
 */
export function vectorizeRasterRgbaToLineArt(
  rawData: Uint8ClampedArray,
  w: number,
  h: number,
  options?: {
    isCroppedArt?: boolean;
    onStage?: (stage: VectorizeStage) => void;
  },
): { svg: string; suggestedColors: string[] } {
  options?.onStage?.('analyzing');
  const suggestedColors = extractPaletteFromRgba(rawData, 6);
  const isColoredImage = isShadedOrColoredRaster(rawData);

  if (!isColoredImage) {
    options?.onStage?.('vectorizing');
    return {
      svg: vectorizeBwRgbaToSvg(rawData, w, h),
      suggestedColors,
    };
  }

  options?.onStage?.('tracing');
  const finalMask = extractPerceptualLineArtMask(rawData, w, h, {
    isCroppedArt: Boolean(options?.isCroppedArt),
  });

  options?.onStage?.('vectorizing');
  return {
    svg: vectorizeBinaryMaskToSvg(finalMask, w, h),
    suggestedColors,
  };
}
