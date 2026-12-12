/**
 * Perceptual photo & detailed-illustration line-art extractor (Tiled CLAHE +
 * Di Zenzo Structure-Tensor ETF + Multi-Scale Normal Step/Crease + Curved Streamline FDoG).
 *
 * Converts real photographs, portraits, white-on-white / dark-on-dark scenes, painted
 * illustrations, and shaded drawings into smooth, flood-fill-friendly binary ink masks:
 *   1. sRGB -> CIE Lab (L*, a*, b*) with flat-tile-damped Tiled CLAHE on L* and gentle
 *      pastel chroma normalization so subtle local contours (white fur on snow, white bowl
 *      on cream linen, dark fur on dark velvet) recover clear separation without noise.
 *   2. 2-pass separable edge-preserving bilateral filter in CIE Lab to suppress camera
 *      grain, halftone dots, plush fuzz, and soft surface texture.
 *   3. Multi-channel Di Zenzo Structure Tensor smoothed with a tight Gaussian (sigma=1.65)
 *      to extract a sign-invariant smooth Edge Tangent Flow (ETF) field.
 *   4. Multi-scale normal-direction step + dark occlusion-crease energy (perpendicular to
 *      the ETF tangent) capturing sharp details, wide soft 3D silhouettes, and contact creases
 *      between adjacent objects without penalizing T-junctions or corners.
 *   5. Curved streamline integration along the ETF (4 steps forward and backward, stopping at
 *      sharp corners) to close weak gaps smoothly while canceling choppy texture noise.
 *   6. Sub-pixel normal-direction NMS + active-region adaptive hysteresis.
 *   7. Transparent PNG sprite rim preservation + 1px dark-core sealing + 1-2px ridge
 *      bridging + short disconnected open-fragment pruning + micro-pinhole fill +
 *      4-connectivity diagonal bridging.
 */

const SRGB_TO_LINEAR_LUT = (() => {
  const lut = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const c = i / 255;
    lut[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }
  return lut;
})();

const LAB_F_LUT_SIZE = 4096;
const LAB_F_LUT = (() => {
  const lut = new Float32Array(LAB_F_LUT_SIZE + 1);
  const delta = 6 / 29;
  const threshold = delta * delta * delta;
  const factor = 1 / (3 * delta * delta);
  const offset = 4 / 29;
  for (let i = 0; i <= LAB_F_LUT_SIZE; i++) {
    const t = (i / LAB_F_LUT_SIZE) * 1.1;
    lut[i] = t > threshold ? Math.cbrt(t) : factor * t + offset;
  }
  return lut;
})();

const LAB_F_LUT_SCALE = LAB_F_LUT_SIZE / 1.1;

/**
 * Tiled CLAHE on CIE L* (0..100) with clip limit and flat-tile variance damping.
 * Recovers local contrast in white-on-white and dark-on-dark regions while leaving
 * genuinely flat studio backdrops and clear skies untouched.
 */
function applyTiledClaheL(
  srcL: Float32Array,
  w: number,
  h: number,
  tilesX = 7,
  tilesY = 7,
  clipFactor = 2.6,
  blend = 0.52,
): Float32Array {
  if (w < 64 || h < 64) {
    return new Float32Array(srcL);
  }
  const bins = 101;
  const txCount = Math.max(2, Math.min(tilesX, Math.floor(w / 48)));
  const tyCount = Math.max(2, Math.min(tilesY, Math.floor(h / 48)));
  const tileLuts: Float32Array[] = new Array(txCount * tyCount);
  const tileW = w / txCount;
  const tileH = h / tyCount;

  for (let ty = 0; ty < tyCount; ty++) {
    const y0 = Math.floor(ty * tileH);
    const y1 = Math.min(h, Math.floor((ty + 1) * tileH));
    for (let tx = 0; tx < txCount; tx++) {
      const x0 = Math.floor(tx * tileW);
      const x1 = Math.min(w, Math.floor((tx + 1) * tileW));
      const hist = new Float32Array(bins);
      let count = 0;
      let sum = 0;
      let sum2 = 0;
      for (let y = y0; y < y1; y++) {
        const row = y * w;
        for (let x = x0; x < x1; x++) {
          const v = srcL[row + x];
          const b = v <= 0 ? 0 : v >= 100 ? 100 : v | 0;
          hist[b]++;
          sum += v;
          sum2 += v * v;
          count++;
        }
      }
      const invCount = 1 / Math.max(1, count);
      const mean = sum * invCount;
      const std = Math.sqrt(Math.max(0, sum2 * invCount - mean * mean));
      // Smoothly attenuate equalization on truly flat tiles so skies and studio walls stay silent
      const localBlend = blend * Math.max(0, Math.min(1, (std - 2.0) / 4.5));

      const clip = Math.max(1, (count / bins) * clipFactor);
      let excess = 0;
      for (let b = 0; b < bins; b++) {
        if (hist[b] > clip) {
          excess += hist[b] - clip;
          hist[b] = clip;
        }
      }
      const redist = excess / bins;
      const lut = new Float32Array(bins);
      let cdf = 0;
      for (let b = 0; b < bins; b++) {
        cdf += hist[b] + redist;
        const eq = cdf * invCount * 100;
        lut[b] = b * (1 - localBlend) + eq * localBlend;
      }
      tileLuts[ty * txCount + tx] = lut;
    }
  }

  const dst = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const gy = (y + 0.5) / tileH - 0.5;
    const ty0 = Math.max(0, Math.min(tyCount - 1, Math.floor(gy)));
    const ty1 = Math.min(tyCount - 1, ty0 + 1);
    const wy = Math.max(0, Math.min(1, gy - ty0));
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const gx = (x + 0.5) / tileW - 0.5;
      const tx0 = Math.max(0, Math.min(txCount - 1, Math.floor(gx)));
      const tx1 = Math.min(txCount - 1, tx0 + 1);
      const wx = Math.max(0, Math.min(1, gx - tx0));
      const v = srcL[row + x];
      const b = v <= 0 ? 0 : v >= 100 ? 100 : v | 0;
      const v00 = tileLuts[ty0 * txCount + tx0][b];
      const v10 = tileLuts[ty0 * txCount + tx1][b];
      const v01 = tileLuts[ty1 * txCount + tx0][b];
      const v11 = tileLuts[ty1 * txCount + tx1][b];
      dst[row + x] =
        (v00 * (1 - wx) + v10 * wx) * (1 - wy) + (v01 * (1 - wx) + v11 * wx) * wy;
    }
  }

  return dst;
}

/**
 * Separable edge-preserving bilateral filter in CIE Lab.
 * Smooths within flat/textured regions while stopping cleanly at perceptual Delta-E edges.
 */
function bilateralFilterLabSeparable(
  srcL: Float32Array,
  srcA: Float32Array,
  srcB: Float32Array,
  dstL: Float32Array,
  dstA: Float32Array,
  dstB: Float32Array,
  tmpL: Float32Array,
  tmpA: Float32Array,
  tmpB: Float32Array,
  w: number,
  h: number,
  radius: number,
  sigmaRange: number,
): void {
  const spatialWeights = new Float32Array(radius + 1);
  const sigmaSpace = Math.max(1.15, radius * 0.8);
  const inv2Space2 = 1 / (2 * sigmaSpace * sigmaSpace);
  for (let d = 0; d <= radius; d++) {
    spatialWeights[d] = Math.exp(-(d * d) * inv2Space2);
  }

  const rangeLutSize = 2048;
  const rangeScale = 0.5;
  const rangeLut = new Float32Array(rangeLutSize + 1);
  const inv2Range2 = 1 / (2 * sigmaRange * sigmaRange);
  for (let i = 0; i < rangeLutSize; i++) {
    const dE2 = i / rangeScale;
    rangeLut[i] = Math.exp(-dE2 * inv2Range2);
  }
  rangeLut[rangeLutSize] = 0;

  // Pass 1: Horizontal 1D bilateral (branchless CMOV range lookup avoids CPU misprediction stalls)
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const idx = row + x;
      const cL = srcL[idx];
      const cA = srcA[idx];
      const cB = srcB[idx];
      let sumL = cL;
      let sumA = cA;
      let sumB = cB;
      let sumW = 1.0;

      if (x >= radius && x < w - radius) {
        for (let d = 1; d <= radius; d++) {
          const sw = spatialWeights[d];

          let nIdx = idx - d;
          let dL = srcL[nIdx] - cL;
          let dA = srcA[nIdx] - cA;
          let dB = srcB[nIdx] - cB;
          let rIdx = ((dL * dL + dA * dA + dB * dB) * rangeScale) | 0;
          let wt = sw * rangeLut[rIdx < rangeLutSize ? rIdx : rangeLutSize];
          sumL += srcL[nIdx] * wt;
          sumA += srcA[nIdx] * wt;
          sumB += srcB[nIdx] * wt;
          sumW += wt;

          nIdx = idx + d;
          dL = srcL[nIdx] - cL;
          dA = srcA[nIdx] - cA;
          dB = srcB[nIdx] - cB;
          rIdx = ((dL * dL + dA * dA + dB * dB) * rangeScale) | 0;
          wt = sw * rangeLut[rIdx < rangeLutSize ? rIdx : rangeLutSize];
          sumL += srcL[nIdx] * wt;
          sumA += srcA[nIdx] * wt;
          sumB += srcB[nIdx] * wt;
          sumW += wt;
        }
      } else {
        const xMin = x - radius < 0 ? 0 : x - radius;
        const xMax = x + radius >= w ? w - 1 : x + radius;
        for (let nx = xMin; nx <= xMax; nx++) {
          if (nx === x) continue;
          const nIdx = row + nx;
          const dL = srcL[nIdx] - cL;
          const dA = srcA[nIdx] - cA;
          const dB = srcB[nIdx] - cB;
          const rIdx = ((dL * dL + dA * dA + dB * dB) * rangeScale) | 0;
          const wt =
            spatialWeights[nx > x ? nx - x : x - nx] *
            rangeLut[rIdx < rangeLutSize ? rIdx : rangeLutSize];
          sumL += srcL[nIdx] * wt;
          sumA += srcA[nIdx] * wt;
          sumB += srcB[nIdx] * wt;
          sumW += wt;
        }
      }

      const invW = 1 / sumW;
      tmpL[idx] = sumL * invW;
      tmpA[idx] = sumA * invW;
      tmpB[idx] = sumB * invW;
    }
  }

  // Pass 2: Vertical 1D bilateral
  for (let y = 0; y < h; y++) {
    const row = y * w;
    const isInteriorY = y >= radius && y < h - radius;
    const yMin = y - radius < 0 ? 0 : y - radius;
    const yMax = y + radius >= h ? h - 1 : y + radius;
    for (let x = 0; x < w; x++) {
      const idx = row + x;
      const cL = tmpL[idx];
      const cA = tmpA[idx];
      const cB = tmpB[idx];
      let sumL = cL;
      let sumA = cA;
      let sumB = cB;
      let sumW = 1.0;

      if (isInteriorY) {
        for (let d = 1; d <= radius; d++) {
          const sw = spatialWeights[d];
          const dw = d * w;

          let nIdx = idx - dw;
          let dL = tmpL[nIdx] - cL;
          let dA = tmpA[nIdx] - cA;
          let dB = tmpB[nIdx] - cB;
          let rIdx = ((dL * dL + dA * dA + dB * dB) * rangeScale) | 0;
          let wt = sw * rangeLut[rIdx < rangeLutSize ? rIdx : rangeLutSize];
          sumL += tmpL[nIdx] * wt;
          sumA += tmpA[nIdx] * wt;
          sumB += tmpB[nIdx] * wt;
          sumW += wt;

          nIdx = idx + dw;
          dL = tmpL[nIdx] - cL;
          dA = tmpA[nIdx] - cA;
          dB = tmpB[nIdx] - cB;
          rIdx = ((dL * dL + dA * dA + dB * dB) * rangeScale) | 0;
          wt = sw * rangeLut[rIdx < rangeLutSize ? rIdx : rangeLutSize];
          sumL += tmpL[nIdx] * wt;
          sumA += tmpA[nIdx] * wt;
          sumB += tmpB[nIdx] * wt;
          sumW += wt;
        }
      } else {
        for (let ny = yMin; ny <= yMax; ny++) {
          if (ny === y) continue;
          const nIdx = ny * w + x;
          const dL = tmpL[nIdx] - cL;
          const dA = tmpA[nIdx] - cA;
          const dB = tmpB[nIdx] - cB;
          const rIdx = ((dL * dL + dA * dA + dB * dB) * rangeScale) | 0;
          const wt =
            spatialWeights[ny > y ? ny - y : y - ny] *
            rangeLut[rIdx < rangeLutSize ? rIdx : rangeLutSize];
          sumL += tmpL[nIdx] * wt;
          sumA += tmpA[nIdx] * wt;
          sumB += tmpB[nIdx] * wt;
          sumW += wt;
        }
      }

      const invW = 1 / sumW;
      dstL[idx] = sumL * invW;
      dstA[idx] = sumA * invW;
      dstB[idx] = sumB * invW;
    }
  }
}

function gaussianBlur1DSeparable(
  src: Float32Array,
  dst: Float32Array,
  tmp: Float32Array,
  w: number,
  h: number,
  sigma: number,
): void {
  const radius = Math.max(1, Math.ceil(sigma * 2.2));
  const kernel = new Float32Array(radius * 2 + 1);
  const inv2s2 = 1 / (2 * sigma * sigma);
  let kSum = 0;
  for (let i = -radius; i <= radius; i++) {
    const v = Math.exp(-(i * i) * inv2s2);
    kernel[i + radius] = v;
    kSum += v;
  }
  for (let i = 0; i < kernel.length; i++) kernel[i] /= kSum;

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < radius && x < w; x++) {
      let acc = 0;
      for (let k = -radius; k <= radius; k++) {
        const nx = x + k < 0 ? 0 : x + k >= w ? w - 1 : x + k;
        acc += src[row + nx] * kernel[k + radius];
      }
      tmp[row + x] = acc;
    }
    const xEnd = w - radius;
    for (let x = radius; x < xEnd; x++) {
      let acc = 0;
      const base = row + x - radius;
      for (let k = 0; k < kernel.length; k++) {
        acc += src[base + k] * kernel[k];
      }
      tmp[row + x] = acc;
    }
    for (let x = Math.max(radius, xEnd); x < w; x++) {
      let acc = 0;
      for (let k = -radius; k <= radius; k++) {
        const nx = x + k < 0 ? 0 : x + k >= w ? w - 1 : x + k;
        acc += src[row + nx] * kernel[k + radius];
      }
      tmp[row + x] = acc;
    }
  }

  for (let y = 0; y < h; y++) {
    const row = y * w;
    if (y >= radius && y < h - radius) {
      for (let x = 0; x < w; x++) {
        let acc = 0;
        let ptr = (y - radius) * w + x;
        for (let k = 0; k < kernel.length; k++, ptr += w) {
          acc += tmp[ptr] * kernel[k];
        }
        dst[row + x] = acc;
      }
    } else {
      for (let x = 0; x < w; x++) {
        let acc = 0;
        for (let k = -radius; k <= radius; k++) {
          const ny = y + k < 0 ? 0 : y + k >= h ? h - 1 : y + k;
          acc += tmp[ny * w + x] * kernel[k + radius];
        }
        dst[row + x] = acc;
      }
    }
  }
}

/**
 * Fast O(W*H) separable box mean of a clamped scalar field using prefix sums.
 */
function boxMeanClamped(
  src: Float32Array,
  w: number,
  h: number,
  radius: number,
  clampMax: number,
): Float32Array {
  const total = w * h;
  const hMean = new Float32Array(total);
  const dst = new Float32Array(total);
  const pref = new Float32Array(Math.max(w, h) + 1);

  for (let y = 0; y < h; y++) {
    const row = y * w;
    pref[0] = 0;
    for (let x = 0; x < w; x++) {
      const v = src[row + x];
      pref[x + 1] = pref[x] + (v > clampMax ? clampMax : v);
    }
    for (let x = 0; x < w; x++) {
      const x0 = x - radius < 0 ? 0 : x - radius;
      const x1 = x + radius >= w ? w - 1 : x + radius;
      hMean[row + x] = (pref[x1 + 1] - pref[x0]) / (x1 - x0 + 1);
    }
  }

  for (let x = 0; x < w; x++) {
    pref[0] = 0;
    for (let y = 0; y < h; y++) {
      pref[y + 1] = pref[y] + hMean[y * w + x];
    }
    for (let y = 0; y < h; y++) {
      const y0 = y - radius < 0 ? 0 : y - radius;
      const y1 = y + radius >= h ? h - 1 : y + radius;
      dst[y * w + x] = (pref[y1 + 1] - pref[y0]) / (y1 - y0 + 1);
    }
  }

  return dst;
}

function estimatePercentileFromHistogram(
  hist: Uint32Array,
  totalCount: number,
  percentile: number,
  binScale: number,
): number {
  if (totalCount <= 0) return 0;
  const target = Math.max(1, Math.floor(totalCount * percentile));
  let cum = 0;
  for (let b = 0; b < hist.length; b++) {
    cum += hist[b];
    if (cum >= target) {
      return (b + 0.5) / binScale;
    }
  }
  return hist.length / binScale;
}

export interface PhotoLineArtOptions {
  /** True when cropping card/illustration art that benefits from slightly firmer suppression */
  isCroppedArt?: boolean;
  /** -100..+100 sensitivity adjustment (0 = default; positive captures finer lines, negative keeps boldest contours) */
  detail?: number;
}

/**
 * Extracts a clean binary coloring-page ink mask (0 = paper, 1 = ink) from any colored
 * photo, portrait, painted illustration, or shaded drawing RGBA buffer.
 */
export function extractPerceptualLineArtMask(
  rawData: Uint8ClampedArray,
  w: number,
  h: number,
  options?: PhotoLineArtOptions,
): Uint8Array {
  const total = w * h;
  const rawL = new Float32Array(total);
  const labA = new Float32Array(total);
  const labB = new Float32Array(total);
  const compA = new Uint8Array(total);

  let transparentPixels = 0;
  const lumHist = new Uint32Array(101);
  let opaqueCount = 0;
  let sumA = 0;
  let sumB = 0;
  let sumA2 = 0;
  let sumB2 = 0;

  const invXn = 1 / 0.95047;
  const invZn = 1 / 1.08883;
  for (let p = 0, i = 0; p < total; p++, i += 4) {
    const a = rawData[i + 3];
    compA[p] = a;
    let r: number;
    let g: number;
    let b: number;
    if (a === 255) {
      r = rawData[i];
      g = rawData[i + 1];
      b = rawData[i + 2];
    } else {
      if (a < 80) transparentPixels++;
      const af = a * (1 / 255);
      const invAf = 255 * (1 - af);
      r = (rawData[i] * af + invAf + 0.5) | 0;
      g = (rawData[i + 1] * af + invAf + 0.5) | 0;
      b = (rawData[i + 2] * af + invAf + 0.5) | 0;
    }
    const rl = SRGB_TO_LINEAR_LUT[r];
    const gl = SRGB_TO_LINEAR_LUT[g];
    const bl = SRGB_TO_LINEAR_LUT[b];
    const xv = (0.4124564 * rl + 0.3575761 * gl + 0.1804375 * bl) * invXn;
    const yv = 0.2126729 * rl + 0.7151522 * gl + 0.0721750 * bl;
    const zv = (0.0193339 * rl + 0.1191920 * gl + 0.9503041 * bl) * invZn;
    const fx = LAB_F_LUT[xv <= 0 ? 0 : xv >= 1.1 ? LAB_F_LUT_SIZE : (xv * LAB_F_LUT_SCALE) | 0];
    const fy = LAB_F_LUT[yv <= 0 ? 0 : yv >= 1.1 ? LAB_F_LUT_SIZE : (yv * LAB_F_LUT_SCALE) | 0];
    const fz = LAB_F_LUT[zv <= 0 ? 0 : zv >= 1.1 ? LAB_F_LUT_SIZE : (zv * LAB_F_LUT_SCALE) | 0];
    const L = 116 * fy - 16;
    const A = 500 * (fx - fy);
    const B = 200 * (fy - fz);
    rawL[p] = L;
    labA[p] = A;
    labB[p] = B;
    sumA += A;
    sumB += B;
    sumA2 += A * A;
    sumB2 += B * B;
    if (a >= 128) {
      const bin = L <= 0 ? 0 : L >= 100 ? 100 : L | 0;
      lumHist[bin]++;
      opaqueCount++;
    }
  }

  const hasTransparency = transparentPixels / total > 0.05;

  // 1. Global low-contrast stretch (for narrow-range inputs) + flat-tile-damped Tiled CLAHE on L*
  //    + subtle pastel chroma lift on a*/b* so low-contrast scenes (white fur on snow, pastel plush,
  //    white ceramic bowl on cream linen, black cat on dark sofa) separate cleanly.
  const baseL = new Float32Array(rawL);
  if (opaqueCount > 64) {
    const p02 = estimatePercentileFromHistogram(lumHist, opaqueCount, 0.02, 1);
    const p98 = estimatePercentileFromHistogram(lumHist, opaqueCount, 0.98, 1);
    const lSpan = p98 - p02;
    if (lSpan > 8 && lSpan < 36) {
      const gain = Math.min(1.85, 64 / lSpan);
      const mid = (p02 + p98) * 0.5;
      for (let p = 0; p < total; p++) {
        const stretched = (baseL[p] - mid) * gain + 50;
        baseL[p] = stretched < 0 ? 0 : stretched > 100 ? 100 : stretched;
      }
    }
  }
  const labL = applyTiledClaheL(baseL, w, h, 7, 7, 2.6, 0.52);

  const meanA = sumA / total;
  const meanB = sumB / total;
  const stdChroma = Math.hypot(
    Math.sqrt(Math.max(0, sumA2 / total - meanA * meanA)),
    Math.sqrt(Math.max(0, sumB2 / total - meanB * meanB)),
  );
  if (stdChroma > 2.2 && stdChroma < 13.0) {
    const chromaGain = Math.min(2.0, 13.0 / stdChroma);
    for (let p = 0; p < total; p++) {
      labA[p] = meanA + (labA[p] - meanA) * chromaGain;
      labB[p] = meanB + (labB[p] - meanB) * chromaGain;
    }
  }

  // 2. Two-pass separable edge-preserving bilateral filter in CIE Lab (r=2 then r=3)
  const smL = new Float32Array(total);
  const smA = new Float32Array(total);
  const smB = new Float32Array(total);
  const midL = new Float32Array(total);
  const midA = new Float32Array(total);
  const midB = new Float32Array(total);
  const tmpL = new Float32Array(total);
  const tmpA = new Float32Array(total);
  const tmpB = new Float32Array(total);

  const r1 = 2;
  const r2 = Math.max(2, Math.min(3, Math.round(Math.max(w, h) / 300)));
  bilateralFilterLabSeparable(labL, labA, labB, midL, midA, midB, tmpL, tmpA, tmpB, w, h, r1, 8.5);
  bilateralFilterLabSeparable(midL, midA, midB, smL, smA, smB, tmpL, tmpA, tmpB, w, h, r2, 10.5);

  // 3. Multi-channel Di Zenzo Structure Tensor -> smooth sign-invariant Edge Tangent Flow (ETF)
  const jxx = midL;
  const jxy = midA;
  const jyy = midB;
  jxx.fill(0);
  jxy.fill(0);
  jyy.fill(0);

  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    const rowUp = (y - 1) * w;
    const rowDn = (y + 1) * w;
    for (let x = 1; x < w - 1; x++) {
      const idx = row + x;
      const ul = rowUp + x - 1;
      const u = rowUp + x;
      const ur = rowUp + x + 1;
      const l = idx - 1;
      const r = idx + 1;
      const dl = rowDn + x - 1;
      const d = rowDn + x;
      const dr = rowDn + x + 1;

      const gxL = (-3 * smL[ul] + 3 * smL[ur] - 10 * smL[l] + 10 * smL[r] - 3 * smL[dl] + 3 * smL[dr]) / 16;
      const gyL = (-3 * smL[ul] - 10 * smL[u] - 3 * smL[ur] + 3 * smL[dl] + 10 * smL[d] + 3 * smL[dr]) / 16;
      const gxA = (-3 * smA[ul] + 3 * smA[ur] - 10 * smA[l] + 10 * smA[r] - 3 * smA[dl] + 3 * smA[dr]) / 16;
      const gyA = (-3 * smA[ul] - 10 * smA[u] - 3 * smA[ur] + 3 * smA[dl] + 10 * smA[d] + 3 * smA[dr]) / 16;
      const gxB = (-3 * smB[ul] + 3 * smB[ur] - 10 * smB[l] + 10 * smB[r] - 3 * smB[dl] + 3 * smB[dr]) / 16;
      const gyB = (-3 * smB[ul] - 10 * smB[u] - 3 * smB[ur] + 3 * smB[dl] + 10 * smB[d] + 3 * smB[dr]) / 16;

      jxx[idx] = gxL * gxL + 1.25 * (gxA * gxA + gxB * gxB);
      jxy[idx] = gxL * gyL + 1.25 * (gxA * gyA + gxB * gyB);
      jyy[idx] = gyL * gyL + 1.25 * (gyA * gyA + gyB * gyB);
    }
  }

  const sxx = new Float32Array(total);
  const sxy = new Float32Array(total);
  const syy = new Float32Array(total);
  const tensorSigma = Math.min(1.65, Math.max(1.0, Math.min(w, h) / 160));
  gaussianBlur1DSeparable(jxx, sxx, tmpL, w, h, tensorSigma);
  gaussianBlur1DSeparable(jxy, sxy, tmpL, w, h, tensorSigma);
  gaussianBlur1DSeparable(jyy, syy, tmpL, w, h, tensorSigma);

  const tanX = tmpA;
  const tanY = tmpB;
  for (let i = 0; i < total; i++) {
    const xx = sxx[i];
    const xy = sxy[i];
    const yy = syy[i];
    const diff = xx - yy;
    const disc = Math.sqrt(diff * diff + 4 * xy * xy);
    const l2 = 0.5 * (xx + yy - disc);
    // Tangent eigenvector for smallest eigenvalue l2: (xx - l2)*tx + xy*ty = 0
    let tx = -xy;
    let ty = xx - l2;
    let len = Math.sqrt(tx * tx + ty * ty);
    if (len < 1e-6) {
      tx = yy - l2;
      ty = -xy;
      len = Math.sqrt(tx * tx + ty * ty);
    }
    if (len > 1e-6) {
      const invLen = 1 / len;
      tanX[i] = tx * invLen;
      tanY[i] = ty * invLen;
    } else {
      tanX[i] = 1;
      tanY[i] = 0;
    }
  }

  // 4. Multi-scale normal-direction step + dark occlusion-crease energy (perpendicular to ETF tangent)
  // Fused inline 3-channel bilinear sampling (pad guarantees strictly in-bounds coordinates).
  const normalEnergy = sxx;
  normalEnergy.fill(0);
  const wideOffset = Math.min(4.5, Math.max(2.2, Math.min(w, h) / 48));
  const medCreaseOffset = Math.min(3.0, Math.max(1.8, Math.min(w, h) / 64));
  const pad = Math.min(5, Math.max(2, Math.ceil(wideOffset) + 1));

  for (let y = pad; y < h - pad; y++) {
    const row = y * w;
    for (let x = pad; x < w - pad; x++) {
      const idx = row + x;
      const nx = -tanY[idx];
      const ny = tanX[idx];

      // Fine normal step (+1.4 and -1.4)
      const dx1 = nx * 1.4;
      const dy1 = ny * 1.4;
      const p1x = x + dx1;
      const p1y = y + dy1;
      const p1x0 = p1x | 0;
      const p1y0 = p1y | 0;
      const p1wx = p1x - p1x0;
      const p1wy = p1y - p1y0;
      const p1iwx = 1 - p1wx;
      const p1iwy = 1 - p1wy;
      const p1w00 = p1iwx * p1iwy;
      const p1w10 = p1wx * p1iwy;
      const p1w01 = p1iwx * p1wy;
      const p1w11 = p1wx * p1wy;
      const p1r0 = p1y0 * w + p1x0;
      const p1r1 = p1r0 + w;
      const p1L = smL[p1r0] * p1w00 + smL[p1r0 + 1] * p1w10 + smL[p1r1] * p1w01 + smL[p1r1 + 1] * p1w11;
      const p1A = smA[p1r0] * p1w00 + smA[p1r0 + 1] * p1w10 + smA[p1r1] * p1w01 + smA[p1r1 + 1] * p1w11;
      const p1B = smB[p1r0] * p1w00 + smB[p1r0 + 1] * p1w10 + smB[p1r1] * p1w01 + smB[p1r1 + 1] * p1w11;

      const m1x = x - dx1;
      const m1y = y - dy1;
      const m1x0 = m1x | 0;
      const m1y0 = m1y | 0;
      const m1wx = m1x - m1x0;
      const m1wy = m1y - m1y0;
      const m1iwx = 1 - m1wx;
      const m1iwy = 1 - m1wy;
      const m1w00 = m1iwx * m1iwy;
      const m1w10 = m1wx * m1iwy;
      const m1w01 = m1iwx * m1wy;
      const m1w11 = m1wx * m1wy;
      const m1r0 = m1y0 * w + m1x0;
      const m1r1 = m1r0 + w;
      const m1L = smL[m1r0] * m1w00 + smL[m1r0 + 1] * m1w10 + smL[m1r1] * m1w01 + smL[m1r1 + 1] * m1w11;
      const m1A = smA[m1r0] * m1w00 + smA[m1r0 + 1] * m1w10 + smA[m1r1] * m1w01 + smA[m1r1 + 1] * m1w11;
      const m1B = smB[m1r0] * m1w00 + smB[m1r0 + 1] * m1w10 + smB[m1r1] * m1w01 + smB[m1r1 + 1] * m1w11;

      const d1L = p1L - m1L;
      const d1A = (p1A - m1A) * 1.12;
      const d1B = (p1B - m1B) * 1.12;
      const stepFine = Math.sqrt(d1L * d1L + d1A * d1A + d1B * d1B) * 0.56;

      // Wide normal step (+wideOffset and -wideOffset)
      const dx2 = nx * wideOffset;
      const dy2 = ny * wideOffset;
      const p2x = x + dx2;
      const p2y = y + dy2;
      const p2x0 = p2x | 0;
      const p2y0 = p2y | 0;
      const p2wx = p2x - p2x0;
      const p2wy = p2y - p2y0;
      const p2iwx = 1 - p2wx;
      const p2iwy = 1 - p2wy;
      const p2w00 = p2iwx * p2iwy;
      const p2w10 = p2wx * p2iwy;
      const p2w01 = p2iwx * p2wy;
      const p2w11 = p2wx * p2wy;
      const p2r0 = p2y0 * w + p2x0;
      const p2r1 = p2r0 + w;
      const p2L = smL[p2r0] * p2w00 + smL[p2r0 + 1] * p2w10 + smL[p2r1] * p2w01 + smL[p2r1 + 1] * p2w11;
      const p2A = smA[p2r0] * p2w00 + smA[p2r0 + 1] * p2w10 + smA[p2r1] * p2w01 + smA[p2r1 + 1] * p2w11;
      const p2B = smB[p2r0] * p2w00 + smB[p2r0 + 1] * p2w10 + smB[p2r1] * p2w01 + smB[p2r1 + 1] * p2w11;

      const m2x = x - dx2;
      const m2y = y - dy2;
      const m2x0 = m2x | 0;
      const m2y0 = m2y | 0;
      const m2wx = m2x - m2x0;
      const m2wy = m2y - m2y0;
      const m2iwx = 1 - m2wx;
      const m2iwy = 1 - m2wy;
      const m2w00 = m2iwx * m2iwy;
      const m2w10 = m2wx * m2iwy;
      const m2w01 = m2iwx * m2wy;
      const m2w11 = m2wx * m2wy;
      const m2r0 = m2y0 * w + m2x0;
      const m2r1 = m2r0 + w;
      const m2L = smL[m2r0] * m2w00 + smL[m2r0 + 1] * m2w10 + smL[m2r1] * m2w01 + smL[m2r1 + 1] * m2w11;
      const m2A = smA[m2r0] * m2w00 + smA[m2r0 + 1] * m2w10 + smA[m2r1] * m2w01 + smA[m2r1 + 1] * m2w11;
      const m2B = smB[m2r0] * m2w00 + smB[m2r0 + 1] * m2w10 + smB[m2r1] * m2w01 + smB[m2r1 + 1] * m2w11;

      const d2L = p2L - m2L;
      const d2A = (p2A - m2A) * 1.15;
      const d2B = (p2B - m2B) * 1.15;
      const stepWide = Math.sqrt(d2L * d2L + d2A * d2A + d2B * d2B) * 0.44;

      // Dark occlusion crease across normal (captures contact boundaries between touching apples/grapes/limbs)
      const cL = smL[idx];
      const min1L = p1L < m1L ? p1L : m1L;
      const creaseFine = min1L > cL ? (min1L - cL) * 1.25 : 0;

      const dx3 = nx * medCreaseOffset;
      const dy3 = ny * medCreaseOffset;
      const p3x = x + dx3;
      const p3y = y + dy3;
      const p3x0 = p3x | 0;
      const p3y0 = p3y | 0;
      const p3wx = p3x - p3x0;
      const p3wy = p3y - p3y0;
      const p3r0 = p3y0 * w + p3x0;
      const p3r1 = p3r0 + w;
      const p3L =
        (smL[p3r0] * (1 - p3wx) + smL[p3r0 + 1] * p3wx) * (1 - p3wy) +
        (smL[p3r1] * (1 - p3wx) + smL[p3r1 + 1] * p3wx) * p3wy;

      const m3x = x - dx3;
      const m3y = y - dy3;
      const m3x0 = m3x | 0;
      const m3y0 = m3y | 0;
      const m3wx = m3x - m3x0;
      const m3wy = m3y - m3y0;
      const m3r0 = m3y0 * w + m3x0;
      const m3r1 = m3r0 + w;
      const m3L =
        (smL[m3r0] * (1 - m3wx) + smL[m3r0 + 1] * m3wx) * (1 - m3wy) +
        (smL[m3r1] * (1 - m3wx) + smL[m3r1 + 1] * m3wx) * m3wy;

      const min3L = p3L < m3L ? p3L : m3L;
      const creaseMed = min3L > cL ? (min3L - cL) * 0.95 : 0;

      let best = stepFine > stepWide ? stepFine : stepWide;
      if (creaseFine > best) best = creaseFine;
      if (creaseMed > best) best = creaseMed;
      normalEnergy[idx] = best;
    }
  }

  // 5. Curved streamline integration ALONG the smooth ETF (4 steps forward & backward)
  // Smooths and bridges weak gaps along curved silhouettes while stopping cleanly at sharp corners.
  const flowEnergy = sxy;
  flowEnergy.fill(0);
  const flowSteps = Math.min(4, Math.max(2, Math.floor(Math.min(w, h) / 40)));
  const flowWeights = [0.28, 0.22, 0.16, 0.11, 0.06];
  const fPad = Math.max(2, pad);

  for (let y = fPad; y < h - fPad; y++) {
    const row = y * w;
    for (let x = fPad; x < w - fPad; x++) {
      const idx = row + x;
      const e0 = normalEnergy[idx];
      if (e0 < 1.2) continue;

      let acc = e0 * flowWeights[0];
      let wSum = flowWeights[0];

      for (let dSign = -1; dSign <= 1; dSign += 2) {
        let fx = x;
        let fy = y;
        let ptx = tanX[idx] * dSign;
        let pty = tanY[idx] * dSign;
        for (let s = 1; s <= flowSteps; s++) {
          fx += ptx * 1.2;
          fy += pty * 1.2;
          const ix = Math.round(fx);
          const iy = Math.round(fy);
          if (ix < 2 || ix >= w - 2 || iy < 2 || iy >= h - 2) break;
          const nIdx = iy * w + ix;
          let ntx = tanX[nIdx];
          let nty = tanY[nIdx];
          let dot = ptx * ntx + pty * nty;
          if (dot < 0) {
            ntx = -ntx;
            nty = -nty;
            dot = -dot;
          }
          if (dot < 0.62) break;
          const wt = flowWeights[s] * dot;
          acc += normalEnergy[nIdx] * wt;
          wSum += wt;
          ptx = ntx;
          pty = nty;
        }
      }

      flowEnergy[idx] = acc / wSum;
    }
  }

  // 6. Sub-pixel normal-direction NMS + active-region adaptive hysteresis
  const nmsMag = syy;
  nmsMag.fill(0);
  const nmsHist = new Uint32Array(128);
  const histScale = 4; // 0..32 Delta-E in 0.25 steps
  let nmsCount = 0;

  for (let y = fPad; y < h - fPad; y++) {
    const row = y * w;
    for (let x = fPad; x < w - fPad; x++) {
      const idx = row + x;
      const e = flowEnergy[idx];
      if (e < 1.8) continue;
      const nx = -tanY[idx] * 1.15;
      const ny = tanX[idx] * 1.15;
      const px = x + nx;
      const py = y + ny;
      const px0 = px | 0;
      const py0 = py | 0;
      const pwx = px - px0;
      const pwy = py - py0;
      const pr0 = py0 * w + px0;
      const pr1 = pr0 + w;
      const ep =
        (flowEnergy[pr0] * (1 - pwx) + flowEnergy[pr0 + 1] * pwx) * (1 - pwy) +
        (flowEnergy[pr1] * (1 - pwx) + flowEnergy[pr1 + 1] * pwx) * pwy;
      if (e < ep) continue;

      const mx = x - nx;
      const my = y - ny;
      const mx0 = mx | 0;
      const my0 = my | 0;
      const mwx = mx - mx0;
      const mwy = my - my0;
      const mr0 = my0 * w + mx0;
      const mr1 = mr0 + w;
      const em =
        (flowEnergy[mr0] * (1 - mwx) + flowEnergy[mr0 + 1] * mwx) * (1 - mwy) +
        (flowEnergy[mr1] * (1 - mwx) + flowEnergy[mr1 + 1] * mwx) * mwy;
      if (e >= em) {
        nmsMag[idx] = e;
        if (e <= 30) {
          const bin = Math.min(127, (e * histScale) | 0);
          nmsHist[bin]++;
          nmsCount++;
        }
      }
    }
  }

  const envRadius = Math.max(18, Math.round(Math.max(w, h) / 14));
  const localEnv = boxMeanClamped(flowEnergy, w, h, envRadius, 16);
  let envSum = 0;
  let activeEnvSum = 0;
  let activeEnvCount = 0;
  for (let i = 0; i < total; i++) {
    const v = localEnv[i];
    envSum += v;
    if (v > 0.7) {
      activeEnvSum += v;
      activeEnvCount++;
    }
  }
  const overallEnvMean = Math.max(0.25, envSum / total);
  const activeEnvMean = activeEnvCount > 64 ? activeEnvSum / activeEnvCount : overallEnvMean;
  const quietScale = Math.max(0.55, Math.min(1.0, overallEnvMean / 2.2));

  const detailClamped = Math.max(-100, Math.min(100, options?.detail ?? 0));
  // Positive detail lowers threshold to pick up subtler lines; negative detail raises threshold to simplify busy texture
  const detailScale = Math.pow(2, -detailClamped / 95);
  const p75 = estimatePercentileFromHistogram(nmsHist, nmsCount, 0.75, histScale);
  const highFloor = (options?.isCroppedArt ? 7.2 : 6.4) * quietScale * detailScale;
  const highCeil = (options?.isCroppedArt ? 12.6 : 11.6) * detailScale;
  const globalHigh = Math.max(highFloor, Math.min(highCeil, p75 * 0.94 * detailScale));
  const absLocalHighFloor = Math.max(1.8, 4.4 * quietScale * detailScale);
  const absLocalLowFloor = Math.max(0.8, 1.8 * quietScale * detailScale);

  const thinMask = new Uint8Array(total);
  const localLowArr = tmpL;
  localLowArr.fill(0);
  const stack: number[] = [];

  for (let i = 0; i < total; i++) {
    const e = nmsMag[i];
    if (e < 1.8) continue;
    const relEnv = localEnv[i] / activeEnvMean;
    const localScale = Math.max(0.46, Math.min(1.26, 0.34 + 0.68 * relEnv));
    const localHigh = Math.max(absLocalHighFloor, globalHigh * localScale);
    const localLow = Math.max(absLocalLowFloor, localHigh * 0.36);
    localLowArr[i] = localLow;
    if (e >= localHigh) {
      thinMask[i] = 1;
      stack.push(i);
    }
  }

  while (stack.length > 0) {
    const cur = stack.pop()!;
    const cx = cur % w;
    const cy = (cur - cx) / w;
    for (let dy = -1; dy <= 1; dy++) {
      const ny = cy + dy;
      if (ny < 1 || ny >= h - 1) continue;
      const nRow = ny * w;
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nx = cx + dx;
        if (nx < 1 || nx >= w - 1) continue;
        const nIdx = nRow + nx;
        if (!thinMask[nIdx] && localLowArr[nIdx] > 0 && nmsMag[nIdx] >= localLowArr[nIdx]) {
          thinMask[nIdx] = 1;
          stack.push(nIdx);
        }
      }
    }
  }

  // 7. Transparent PNG sprite rim preservation
  if (hasTransparency) {
    const rim2 = Math.max(w, h) >= 700;
    for (let y = 2; y < h - 2; y++) {
      const row = y * w;
      for (let x = 2; x < w - 2; x++) {
        const idx = row + x;
        if (!thinMask[idx] && compA[idx] > 128) {
          if (
            compA[idx - 1] < 80 ||
            compA[idx + 1] < 80 ||
            compA[idx - w] < 80 ||
            compA[idx + w] < 80 ||
            (rim2 &&
              (compA[idx - 2] < 80 ||
                compA[idx + 2] < 80 ||
                compA[idx - 2 * w] < 80 ||
                compA[idx + 2 * w] < 80))
          ) {
            thinMask[idx] = 1;
          }
        }
      }
    }
  }

  // 8. Tight 1px dark-core railroad-track sealing
  const sealedMask = new Uint8Array(thinMask);
  for (let y = 2; y < h - 2; y++) {
    const row = y * w;
    for (let x = 2; x < w - 2; x++) {
      const idx = row + x;
      if (thinMask[idx] || rawL[idx] > 38) continue;
      const cL = smL[idx];
      const sealH = thinMask[idx - 1] && thinMask[idx + 1] && Math.min(smL[idx - 2], smL[idx + 2]) - cL >= 14;
      const sealV = thinMask[idx - w] && thinMask[idx + w] && Math.min(smL[idx - 2 * w], smL[idx + 2 * w]) - cL >= 14;
      const sealD1 =
        thinMask[idx - w - 1] &&
        thinMask[idx + w + 1] &&
        Math.min(smL[idx - 2 * w - 2], smL[idx + 2 * w + 2]) - cL >= 14;
      const sealD2 =
        thinMask[idx - w + 1] &&
        thinMask[idx + w - 1] &&
        Math.min(smL[idx - 2 * w + 2], smL[idx + 2 * w - 2]) - cL >= 14;
      if (sealH || sealV || sealD1 || sealD2) {
        sealedMask[idx] = 1;
      }
    }
  }

  // 9. Bridge isolated 1-2px contour breaks along real ridges so shapes stay watertight for flood-fill
  const bridgedMask = new Uint8Array(sealedMask);
  const minBridgeGrad = Math.max(1.6, globalHigh * 0.25);
  for (let y = 2; y < h - 2; y++) {
    const row = y * w;
    for (let x = 2; x < w - 2; x++) {
      const idx = row + x;
      if (sealedMask[idx] || flowEnergy[idx] < minBridgeGrad) continue;
      const hBridge = sealedMask[idx - 1] && sealedMask[idx + 1];
      const vBridge = sealedMask[idx - w] && sealedMask[idx + w];
      const d1Bridge = sealedMask[idx - w - 1] && sealedMask[idx + w + 1];
      const d2Bridge = sealedMask[idx - w + 1] && sealedMask[idx + w - 1];
      if (hBridge || vBridge || d1Bridge || d2Bridge) {
        bridgedMask[idx] = 1;
        continue;
      }
      if (sealedMask[idx - 1] && sealedMask[idx + 2] && flowEnergy[idx + 1] >= minBridgeGrad) {
        bridgedMask[idx] = 1;
        bridgedMask[idx + 1] = 1;
      } else if (sealedMask[idx - w] && sealedMask[idx + 2 * w] && flowEnergy[idx + w] >= minBridgeGrad) {
        bridgedMask[idx] = 1;
        bridgedMask[idx + w] = 1;
      } else if (
        sealedMask[idx - w - 1] &&
        sealedMask[idx + 2 * w + 2] &&
        flowEnergy[idx + w + 1] >= minBridgeGrad
      ) {
        bridgedMask[idx] = 1;
        bridgedMask[idx + w + 1] = 1;
      } else if (
        sealedMask[idx - w + 1] &&
        sealedMask[idx + 2 * w - 2] &&
        flowEnergy[idx + w - 1] >= minBridgeGrad
      ) {
        bridgedMask[idx] = 1;
        bridgedMask[idx + w - 1] = 1;
      }
    }
  }

  // 10. Prune short disconnected open fragments while preserving long contours, closed loops,
  // and crisp dark ink features (eyes, nostrils, lettering).
  const cleanMask = new Uint8Array(bridgedMask);
  const visited = new Uint8Array(total);
  const compQueue = new Int32Array(total);
  const maxDim = Math.max(w, h);
  const minAreaPx = Math.max(12, Math.round(maxDim * 0.022));
  const minOpenSpanPx = Math.max(15, Math.round(maxDim * 0.040));
  const minMediumOpenSpanPx = Math.max(22, Math.round(maxDim * 0.060));

  for (let startIdx = 0; startIdx < total; startIdx++) {
    if (!bridgedMask[startIdx] || visited[startIdx]) continue;
    let head = 0;
    let tail = 0;
    compQueue[tail++] = startIdx;
    visited[startIdx] = 1;

    let minX = startIdx % w;
    let maxX = minX;
    let minY = (startIdx - minX) / w;
    let maxY = minY;
    let minL = rawL[startIdx];
    let peakE = flowEnergy[startIdx];
    let endpointCount = 0;

    while (head < tail) {
      const cur = compQueue[head++];
      const cx = cur % w;
      const cy = (cur - cx) / w;
      if (cx < minX) minX = cx;
      if (cx > maxX) maxX = cx;
      if (cy < minY) minY = cy;
      if (cy > maxY) maxY = cy;
      if (rawL[cur] < minL) minL = rawL[cur];
      if (flowEnergy[cur] > peakE) peakE = flowEnergy[cur];

      let deg = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = cy + dy;
        if (ny < 0 || ny >= h) continue;
        const nRow = ny * w;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = cx + dx;
          if (nx < 0 || nx >= w) continue;
          const nIdx = nRow + nx;
          if (bridgedMask[nIdx]) {
            deg++;
            if (!visited[nIdx]) {
              visited[nIdx] = 1;
              compQueue[tail++] = nIdx;
            }
          }
        }
      }
      if (deg <= 1) endpointCount++;
    }

    const span = Math.max(maxX - minX + 1, maxY - minY + 1);
    const minDim = Math.max(1, Math.min(maxX - minX + 1, maxY - minY + 1));
    const maxDarkFeatureSpan = Math.max(28, Math.round(maxDim * 0.04));
    let isDarkInteriorFeature = false;
    let isTinyBrightSpecOnBlack = false;
    if (tail >= 6 && span >= 5 && span <= maxDarkFeatureSpan) {
      const bx0 = Math.max(0, minX - 1);
      const bx1 = Math.min(w - 1, maxX + 1);
      const by0 = Math.max(0, minY - 1);
      const by1 = Math.min(h - 1, maxY + 1);
      let minInsideL = 100;
      let maxInsideL = 0;
      for (let y = minY; y <= maxY; y++) {
        const row = y * w;
        for (let x = minX; x <= maxX; x++) {
          const v = rawL[row + x];
          if (v < minInsideL) minInsideL = v;
          if (v > maxInsideL) maxInsideL = v;
        }
      }
      let borderSum = 0;
      let borderCount = 0;
      for (let x = bx0; x <= bx1; x++) {
        borderSum += rawL[by0 * w + x] + rawL[by1 * w + x];
        borderCount += 2;
      }
      for (let y = by0 + 1; y < by1; y++) {
        borderSum += rawL[y * w + bx0] + rawL[y * w + bx1];
        borderCount += 2;
      }
      const borderAvgL = borderSum / Math.max(1, borderCount);
      if (
        minInsideL < 32 &&
        borderAvgL - minInsideL >= 22 &&
        peakE >= globalHigh * 0.8 &&
        span / minDim <= 3.5
      ) {
        isDarkInteriorFeature = true;
      } else if (span < 20 && borderAvgL < 22 && maxInsideL - borderAvgL >= 16) {
        isTinyBrightSpecOnBlack = true;
      }
    }

    const isClosedLoop =
      !isTinyBrightSpecOnBlack && tail >= 16 && span >= 9 && endpointCount === 0;
    const isStrongDarkFeature =
      isDarkInteriorFeature ||
      (tail >= 8 && span >= 5 && minL < 18 && peakE >= globalHigh * 1.15);
    const isShortOpenBit =
      !isClosedLoop &&
      !isStrongDarkFeature &&
      (span < minOpenSpanPx ||
        (span < minMediumOpenSpanPx && tail < minAreaPx * 2.4 && peakE < globalHigh * 1.25));
    const isTinySpeck =
      isTinyBrightSpecOnBlack || (tail < minAreaPx && !isStrongDarkFeature && !isClosedLoop);

    if (isTinySpeck || isShortOpenBit) {
      for (let k = 0; k < tail; k++) {
        cleanMask[compQueue[k]] = 0;
      }
    }
  }

  // 11. Fill micro white pinholes (<= 6px) trapped inside remaining real ink intersections
  const holeVisited = new Uint8Array(total);
  const holeQueue = new Int32Array(total);
  const maxPinholePx = 6;
  for (let startIdx = 0; startIdx < total; startIdx++) {
    if (cleanMask[startIdx] || holeVisited[startIdx]) continue;
    let head = 0;
    let tail = 0;
    let touchesBorder = false;
    holeQueue[tail++] = startIdx;
    holeVisited[startIdx] = 1;
    while (head < tail) {
      const cur = holeQueue[head++];
      const cx = cur % w;
      const cy = (cur - cx) / w;
      if (cx === 0 || cx === w - 1 || cy === 0 || cy === h - 1) touchesBorder = true;
      if (cx > 0 && !cleanMask[cur - 1] && !holeVisited[cur - 1]) {
        holeVisited[cur - 1] = 1;
        holeQueue[tail++] = cur - 1;
      }
      if (cx < w - 1 && !cleanMask[cur + 1] && !holeVisited[cur + 1]) {
        holeVisited[cur + 1] = 1;
        holeQueue[tail++] = cur + 1;
      }
      if (cy > 0 && !cleanMask[cur - w] && !holeVisited[cur - w]) {
        holeVisited[cur - w] = 1;
        holeQueue[tail++] = cur - w;
      }
      if (cy < h - 1 && !cleanMask[cur + w] && !holeVisited[cur + w]) {
        holeVisited[cur + w] = 1;
        holeQueue[tail++] = cur + w;
      }
    }
    if (!touchesBorder && tail <= maxPinholePx) {
      for (let k = 0; k < tail; k++) {
        cleanMask[holeQueue[k]] = 1;
      }
    }
  }

  // 12. 4-connectivity diagonal bridge so diagonal 1px lines stay watertight for flood-fill
  const finalMask = new Uint8Array(cleanMask);
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const idx = row + x;
      if (!cleanMask[idx]) continue;
      if (cleanMask[idx + w + 1] && !cleanMask[idx + 1] && !cleanMask[idx + w]) {
        finalMask[idx + 1] = 1;
      }
      if (cleanMask[idx + w - 1] && !cleanMask[idx - 1] && !cleanMask[idx + w]) {
        finalMask[idx - 1] = 1;
      }
    }
  }

  return finalMask;
}
