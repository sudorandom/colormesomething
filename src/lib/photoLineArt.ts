/**
 * Perceptual photo & detailed-illustration line-art extractor.
 *
 * Converts real photographs, portraits, painted illustrations, and shaded drawings
 * into clean, flood-fill-friendly binary ink masks ready for Bezier SVG vectorization:
 *   1. sRGB -> perceptual CIE Lab (L*, a*, b*) with gentle contrast normalization and
 *      mild shadow lift so dark contours (armor, hair, shadowed objects) stay visible.
 *   2. 2-pass separable edge-preserving bilateral filter in CIE Lab to suppress camera
 *      noise, halftone print dots, skin/fabric grain, and soft painterly shading.
 *   3. Multi-scale perceptual CIE Lab Scharr gradient (full-res fine scale for crisp ink
 *      + 2x-pyramid coarse scale for soft 3D photo forms, portraits, and shaded silhouettes)
 *      combined with tangent-aligned coherence filtering.
 *   4. Canny NMS + trimmed-quantile & local-contrast-adaptive hysteresis so high-contrast
 *      frames or speech bubbles never drown out softer subject contours.
 *   5. Strict true-ink two-sided dark-valley detector (captures solid pen/wireframe/text
 *      strokes up to ~9px wide as single lines without blotching on step edges or shadows).
 *   6. Tight 1px railroad-track sealing, 1px contour gap bridging, span/strength-aware
 *      despeckling (BEFORE pinhole fill so tiny texture rings never turn into black flecks),
 *      micro-pinhole fill, and 4-connectivity diagonal bridging.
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

function labF(t: number): number {
  const clamped = t <= 0 ? 0 : t >= 1.1 ? 1.1 : t;
  const idx = (clamped / 1.1) * LAB_F_LUT_SIZE;
  return LAB_F_LUT[idx | 0];
}

function rgbToLabPixel(r: number, g: number, b: number): [number, number, number] {
  const rl = SRGB_TO_LINEAR_LUT[r | 0];
  const gl = SRGB_TO_LINEAR_LUT[g | 0];
  const bl = SRGB_TO_LINEAR_LUT[b | 0];
  // D65 reference white normalized XYZ
  const x = (0.4124564 * rl + 0.3575761 * gl + 0.1804375 * bl) / 0.95047;
  const y = 0.2126729 * rl + 0.7151522 * gl + 0.0721750 * bl;
  const z = (0.0193339 * rl + 0.1191920 * gl + 0.9503041 * bl) / 1.08883;
  const fx = labF(x);
  const fy = labF(y);
  const fz = labF(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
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
  const rangeLut = new Float32Array(rangeLutSize);
  const inv2Range2 = 1 / (2 * sigmaRange * sigmaRange);
  for (let i = 0; i < rangeLutSize; i++) {
    const dE2 = i / rangeScale;
    rangeLut[i] = Math.exp(-dE2 * inv2Range2);
  }

  // Pass 1: Horizontal 1D bilateral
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

      const xMin = x - radius < 0 ? 0 : x - radius;
      const xMax = x + radius >= w ? w - 1 : x + radius;
      for (let nx = xMin; nx <= xMax; nx++) {
        if (nx === x) continue;
        const nIdx = row + nx;
        const dL = srcL[nIdx] - cL;
        const dA = srcA[nIdx] - cA;
        const dB = srcB[nIdx] - cB;
        const dE2 = dL * dL + dA * dA + dB * dB;
        const rIdx = (dE2 * rangeScale) | 0;
        const rw = rIdx < rangeLutSize ? rangeLut[rIdx] : 0;
        if (rw <= 0.002) continue;
        const sw = spatialWeights[nx > x ? nx - x : x - nx];
        const wt = sw * rw;
        sumL += srcL[nIdx] * wt;
        sumA += srcA[nIdx] * wt;
        sumB += srcB[nIdx] * wt;
        sumW += wt;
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

      for (let ny = yMin; ny <= yMax; ny++) {
        if (ny === y) continue;
        const nIdx = ny * w + x;
        const dL = tmpL[nIdx] - cL;
        const dA = tmpA[nIdx] - cA;
        const dB = tmpB[nIdx] - cB;
        const dE2 = dL * dL + dA * dA + dB * dB;
        const rIdx = (dE2 * rangeScale) | 0;
        const rw = rIdx < rangeLutSize ? rangeLut[rIdx] : 0;
        if (rw <= 0.002) continue;
        const sw = spatialWeights[ny > y ? ny - y : y - ny];
        const wt = sw * rw;
        sumL += tmpL[nIdx] * wt;
        sumA += tmpA[nIdx] * wt;
        sumB += tmpB[nIdx] * wt;
        sumW += wt;
      }

      const invW = 1 / sumW;
      dstL[idx] = sumL * invW;
      dstA[idx] = sumA * invW;
      dstB[idx] = sumB * invW;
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

function computeLabScharr(
  L: Float32Array,
  A: Float32Array,
  B: Float32Array,
  w: number,
  h: number,
  outMag: Float32Array,
  outNx: Float32Array,
  outNy: Float32Array,
): void {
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

      const gxL = (-3 * L[ul] + 3 * L[ur] - 10 * L[l] + 10 * L[r] - 3 * L[dl] + 3 * L[dr]) / 16;
      const gyL = (-3 * L[ul] - 10 * L[u] - 3 * L[ur] + 3 * L[dl] + 10 * L[d] + 3 * L[dr]) / 16;

      const gxA = (-3 * A[ul] + 3 * A[ur] - 10 * A[l] + 10 * A[r] - 3 * A[dl] + 3 * A[dr]) / 16;
      const gyA = (-3 * A[ul] - 10 * A[u] - 3 * A[ur] + 3 * A[dl] + 10 * A[d] + 3 * A[dr]) / 16;

      const gxB = (-3 * B[ul] + 3 * B[ur] - 10 * B[l] + 10 * B[r] - 3 * B[dl] + 3 * B[dr]) / 16;
      const gyB = (-3 * B[ul] - 10 * B[u] - 3 * B[ur] + 3 * B[dl] + 10 * B[d] + 3 * B[dr]) / 16;

      const mL = Math.hypot(gxL, gyL) * 0.98;
      // Weight chromatic boundaries perceptually without letting neon grain overwhelm luminance structure
      const mA = Math.hypot(gxA, gyA) * 0.85;
      const mB = Math.hypot(gxB, gyB) * 0.85;
      const mag = Math.hypot(mL, Math.hypot(mA, mB));
      outMag[idx] = mag;

      if (mag > 0.4) {
        let domGx = gxL;
        let domGy = gyL;
        let best = mL;
        if (mA > best) {
          best = mA;
          domGx = gxA;
          domGy = gyA;
        }
        if (mB > best) {
          domGx = gxB;
          domGy = gyB;
        }
        const domMag = Math.hypot(domGx, domGy) || 1;
        outNx[idx] = domGx / domMag;
        outNy[idx] = domGy / domMag;
      }
    }
  }
}

export interface PhotoLineArtOptions {
  /** True when cropping card/illustration art that benefits from slightly firmer suppression */
  isCroppedArt?: boolean;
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
  const labL = new Float32Array(total);
  const labA = new Float32Array(total);
  const labB = new Float32Array(total);
  const compA = new Uint8Array(total);

  let transparentPixels = 0;
  const lumHist = new Uint32Array(101);
  let opaqueCount = 0;

  for (let p = 0, i = 0; p < total; p++, i += 4) {
    const a = rawData[i + 3];
    compA[p] = a;
    if (a < 80) transparentPixels++;
    const af = a / 255;
    const r = Math.round(rawData[i] * af + 255 * (1 - af));
    const g = Math.round(rawData[i + 1] * af + 255 * (1 - af));
    const b = Math.round(rawData[i + 2] * af + 255 * (1 - af));
    const [L, A, B] = rgbToLabPixel(r, g, b);
    labL[p] = L;
    labA[p] = A;
    labB[p] = B;
    if (a >= 128) {
      const bin = L <= 0 ? 0 : L >= 100 ? 100 : L | 0;
      lumHist[bin]++;
      opaqueCount++;
    }
  }

  const hasTransparency = transparentPixels / total > 0.05;

  // 1. Gentle contrast normalization on L* + subtle pastel chroma lift + mild shadow lift
  // so low-contrast photos and pastel studio renders recover clear perceptual separation.
  const rawL = new Float32Array(labL);
  let sumA = 0;
  let sumB = 0;
  let sumA2 = 0;
  let sumB2 = 0;
  for (let p = 0; p < total; p++) {
    sumA += labA[p];
    sumB += labB[p];
    sumA2 += labA[p] * labA[p];
    sumB2 += labB[p] * labB[p];
  }
  const meanA = sumA / total;
  const meanB = sumB / total;
  const stdChroma = Math.hypot(
    Math.sqrt(Math.max(0, sumA2 / total - meanA * meanA)),
    Math.sqrt(Math.max(0, sumB2 / total - meanB * meanB)),
  );

  let lSpan = 100;
  if (opaqueCount > 64) {
    const p02 = estimatePercentileFromHistogram(lumHist, opaqueCount, 0.02, 1);
    const p98 = estimatePercentileFromHistogram(lumHist, opaqueCount, 0.98, 1);
    lSpan = p98 - p02;
    if (lSpan > 10 && lSpan < 76) {
      const gain = Math.min(1.65, 84 / lSpan);
      const mid = (p02 + p98) * 0.5;
      for (let p = 0; p < total; p++) {
        const stretched = (labL[p] - mid) * gain + 50;
        labL[p] = stretched < 0 ? 0 : stretched > 100 ? 100 : stretched;
      }
    }
  }
  // Gently expand subtle pastel hue separation (e.g. sage green on cool gray) without amplifying
  // achromatic sensor noise (stdChroma <= 2.5) or oversaturated images (stdChroma >= 11).
  if (stdChroma > 2.5 && stdChroma < 11.0) {
    const chromaGain = Math.min(1.85, 11.0 / stdChroma);
    for (let p = 0; p < total; p++) {
      labA[p] = meanA + (labA[p] - meanA) * chromaGain;
      labB[p] = meanB + (labB[p] - meanB) * chromaGain;
    }
  }
  for (let p = 0; p < total; p++) {
    const n = labL[p] * 0.01;
    labL[p] = n <= 0 ? 0 : Math.pow(n, 0.84) * 100;
  }

  // Estimate raw scene gradient activity (sampled every 4px) so quiet pastel scenes use a tighter
  // bilateral range and do not melt subtle subject-to-backdrop silhouettes into flat background.
  let rawActSum = 0;
  let rawActCount = 0;
  for (let y = 2; y < h - 2; y += 4) {
    const row = y * w;
    for (let x = 2; x < w - 2; x += 4) {
      const idx = row + x;
      const dL = Math.hypot(labL[idx + 2] - labL[idx - 2], labL[idx + 2 * w] - labL[idx - 2 * w]);
      const dA = Math.hypot(labA[idx + 2] - labA[idx - 2], labA[idx + 2 * w] - labA[idx - 2 * w]);
      const dB = Math.hypot(labB[idx + 2] - labB[idx - 2], labB[idx + 2 * w] - labB[idx - 2 * w]);
      rawActSum += Math.hypot(dL, Math.hypot(dA, dB));
      rawActCount++;
    }
  }
  const rawActivity = rawActCount > 0 ? rawActSum / rawActCount : 10;
  // Keep bilateral strong enough to flatten fine fabric/plush fuzz while chromaGain protects pastel silhouettes
  const bilateralScale = Math.max(0.84, Math.min(1.0, rawActivity / 5.5));

  // 2. Two-pass separable edge-preserving bilateral filter in CIE Lab (r=2 then r=3 for speed + detail)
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
  bilateralFilterLabSeparable(
    labL,
    labA,
    labB,
    midL,
    midA,
    midB,
    tmpL,
    tmpA,
    tmpB,
    w,
    h,
    r1,
    8.5 * bilateralScale,
  );
  bilateralFilterLabSeparable(
    midL,
    midA,
    midB,
    smL,
    smA,
    smB,
    tmpL,
    tmpA,
    tmpB,
    w,
    h,
    r2,
    10.5 * bilateralScale,
  );

  // 3. Multi-scale perceptual CIE Lab Scharr gradient:
  // Full-res fine scale captures crisp ink lines, text, eyes, and sharp edges.
  // Fast 2x-pyramid coarse scale captures soft 3D photo contours, shaded limbs, armor, and portraits.
  const fineMag = new Float32Array(total);
  const fineNx = new Float32Array(total);
  const fineNy = new Float32Array(total);
  computeLabScharr(smL, smA, smB, w, h, fineMag, fineNx, fineNy);

  const rawGradMag = new Float32Array(total);
  const normX = new Float32Array(total);
  const normY = new Float32Array(total);
  const gradDir = new Uint8Array(total);

  const hw = Math.max(4, w >> 1);
  const hh = Math.max(4, h >> 1);
  const usePyramid = w >= 32 && h >= 32;

  if (usePyramid) {
    const hTotal = hw * hh;
    const hL = new Float32Array(hTotal);
    const hA = new Float32Array(hTotal);
    const hB = new Float32Array(hTotal);
    for (let y = 0; y < hh; y++) {
      const sy0 = Math.min(h - 1, y * 2);
      const sy1 = Math.min(h - 1, sy0 + 1);
      const r0 = sy0 * w;
      const r1w = sy1 * w;
      const hRow = y * hw;
      for (let x = 0; x < hw; x++) {
        const sx0 = Math.min(w - 1, x * 2);
        const sx1 = Math.min(w - 1, sx0 + 1);
        const p00 = r0 + sx0;
        const p10 = r0 + sx1;
        const p01 = r1w + sx0;
        const p11 = r1w + sx1;
        hL[hRow + x] = (smL[p00] + smL[p10] + smL[p01] + smL[p11]) * 0.25;
        hA[hRow + x] = (smA[p00] + smA[p10] + smA[p01] + smA[p11]) * 0.25;
        hB[hRow + x] = (smB[p00] + smB[p10] + smB[p01] + smB[p11]) * 0.25;
      }
    }

    const cMag = new Float32Array(hTotal);
    const cNx = new Float32Array(hTotal);
    const cNy = new Float32Array(hTotal);
    computeLabScharr(hL, hA, hB, hw, hh, cMag, cNx, cNy);

    // Upsample coarse magnitude with bilinear interpolation and fuse with fine scale
    const coarseGain = 0.68;
    for (let y = 0; y < h; y++) {
      const fy = Math.max(0, Math.min(hh - 1.001, (y - 0.5) * 0.5));
      const y0 = fy | 0;
      const y1 = Math.min(hh - 1, y0 + 1);
      const wy = fy - y0;
      const row = y * w;
      const hr0 = y0 * hw;
      const hr1 = y1 * hw;
      for (let x = 0; x < w; x++) {
        const fx = Math.max(0, Math.min(hw - 1.001, (x - 0.5) * 0.5));
        const x0 = fx | 0;
        const x1 = Math.min(hw - 1, x0 + 1);
        const wx = fx - x0;

        const cm =
          ((cMag[hr0 + x0] * (1 - wx) + cMag[hr0 + x1] * wx) * (1 - wy) +
            (cMag[hr1 + x0] * (1 - wx) + cMag[hr1 + x1] * wx) * wy) *
          coarseGain;

        const idx = row + x;
        const fm = fineMag[idx];
        let nx: number;
        let ny: number;
        if (cm > fm) {
          rawGradMag[idx] = cm;
          const nearIdx = (wy < 0.5 ? hr0 : hr1) + (wx < 0.5 ? x0 : x1);
          nx = cNx[nearIdx];
          ny = cNy[nearIdx];
        } else {
          rawGradMag[idx] = fm;
          nx = fineNx[idx];
          ny = fineNy[idx];
        }
        normX[idx] = nx;
        normY[idx] = ny;
        if (rawGradMag[idx] > 0.5) {
          let angle = (Math.atan2(ny, nx) * 180) / Math.PI;
          if (angle < 0) angle += 180;
          if (angle < 22.5 || angle >= 157.5) gradDir[idx] = 0;
          else if (angle < 67.5) gradDir[idx] = 1;
          else if (angle < 112.5) gradDir[idx] = 2;
          else gradDir[idx] = 3;
        }
      }
    }
  } else {
    for (let i = 0; i < total; i++) {
      rawGradMag[i] = fineMag[i];
      normX[i] = fineNx[i];
      normY[i] = fineNy[i];
      if (fineMag[i] > 0.5) {
        let angle = (Math.atan2(fineNy[i], fineNx[i]) * 180) / Math.PI;
        if (angle < 0) angle += 180;
        if (angle < 22.5 || angle >= 157.5) gradDir[i] = 0;
        else if (angle < 67.5) gradDir[i] = 1;
        else if (angle < 112.5) gradDir[i] = 2;
        else gradDir[i] = 3;
      }
    }
  }

  // 4. Tangent-aligned coherence filtering:
  // Long smooth object contours share consistent gradient normals along their tangent
  // while noisy grain/crayon/halftone speckles drop cleanly below threshold.
  const gradMag = new Float32Array(total);
  const coherenceFloor = 1.5 * bilateralScale;
  for (let y = 2; y < h - 2; y++) {
    const row = y * w;
    for (let x = 2; x < w - 2; x++) {
      const idx = row + x;
      const m0 = rawGradMag[idx];
      if (m0 < coherenceFloor) continue;

      const nx0 = normX[idx];
      const ny0 = normY[idx];
      const tx = -ny0;
      const ty = nx0;

      const dx1 = Math.round(tx);
      const dy1 = Math.round(ty);
      const dx2 = Math.round(tx * 2);
      const dy2 = Math.round(ty * 2);

      const p1 = (y + dy1) * w + (x + dx1);
      const n1 = (y - dy1) * w + (x - dx1);
      const p2 = (y + dy2) * w + (x + dx2);
      const n2 = (y - dy2) * w + (x - dx2);

      const aP1 = Math.abs(nx0 * normX[p1] + ny0 * normY[p1]);
      const aN1 = Math.abs(nx0 * normX[n1] + ny0 * normY[n1]);
      const aP2 = Math.abs(nx0 * normX[p2] + ny0 * normY[p2]);
      const aN2 = Math.abs(nx0 * normX[n2] + ny0 * normY[n2]);

      const wP1 = aP1 * aP1 * 0.25;
      const wN1 = aN1 * aN1 * 0.25;
      const wP2 = aP2 * aP2 * 0.11;
      const wN2 = aN2 * aN2 * 0.11;

      gradMag[idx] =
        0.28 * m0 +
        wP1 * rawGradMag[p1] +
        wN1 * rawGradMag[n1] +
        wP2 * rawGradMag[p2] +
        wN2 * rawGradMag[n2];
    }
  }

  // 5. Canny Non-Maximum Suppression + trimmed-quantile & local-contrast-adaptive hysteresis
  const nmsMag = new Float32Array(total);
  const nmsHist = new Uint32Array(128);
  const histScale = 4; // 0..32 Delta-E in 0.25 steps
  let nmsCount = 0;
  const nmsFloor = Math.max(1.1, 2.0 * bilateralScale);

  for (let y = 2; y < h - 2; y++) {
    const row = y * w;
    for (let x = 2; x < w - 2; x++) {
      const idx = row + x;
      const m = gradMag[idx];
      if (m < nmsFloor) continue;

      const dir = gradDir[idx];
      let n1 = 0;
      let n2 = 0;
      if (dir === 0) {
        n1 = gradMag[idx - 1];
        n2 = gradMag[idx + 1];
      } else if (dir === 1) {
        n1 = gradMag[idx - w - 1];
        n2 = gradMag[idx + w + 1];
      } else if (dir === 2) {
        n1 = gradMag[idx - w];
        n2 = gradMag[idx + w];
      } else {
        n1 = gradMag[idx - w + 1];
        n2 = gradMag[idx + w - 1];
      }

      if (m >= n1 && m >= n2) {
        nmsMag[idx] = m;
        if (m <= 26) {
          const bin = Math.min(127, (m * histScale) | 0);
          nmsHist[bin]++;
          nmsCount++;
        }
      }
    }
  }

  // Smooth local gradient envelope gently adapts between busy high-contrast areas and shaded subjects
  const envRadius = Math.max(18, Math.round(Math.max(w, h) / 20));
  const localEnv = boxMeanClamped(gradMag, w, h, envRadius, 16);
  let envSum = 0;
  for (let i = 0; i < total; i++) envSum += localEnv[i];
  const globalEnvMean = Math.max(0.25, envSum / total);

  // Quiet low-contrast scenes (e.g. soft pastel studio renders) lower the absolute floor smoothly
  // so genuine subtle silhouettes are not starved by thresholds meant for busy outdoor photos.
  const quietScale = Math.max(0.58, Math.min(1.0, globalEnvMean / 1.9));
  const p74 = estimatePercentileFromHistogram(nmsHist, nmsCount, 0.74, histScale);
  const highFloor = (options?.isCroppedArt ? 7.0 : 6.0) * quietScale;
  const highCeil = options?.isCroppedArt ? 12.2 : 11.0;
  const globalHigh = Math.max(highFloor, Math.min(highCeil, p74 * 0.94));
  const absLocalHighFloor = Math.max(3.2, 4.8 * quietScale);
  const absLocalLowFloor = Math.max(1.45, 2.2 * quietScale);

  const thinMask = new Uint8Array(total);
  const localLowArr = new Float32Array(total);
  const stack: number[] = [];

  for (let i = 0; i < total; i++) {
    const m = nmsMag[i];
    if (m < nmsFloor) continue;
    const relEnv = localEnv[i] / globalEnvMean;
    // Gently relax threshold in shaded subjects while keeping blurry bokeh backgrounds quiet
    const localScale = Math.max(0.72, Math.min(1.24, 0.66 + 0.36 * relEnv));
    const localHigh = Math.max(absLocalHighFloor, globalHigh * localScale);
    const localLow = Math.max(absLocalLowFloor, localHigh * 0.44);
    localLowArr[i] = localLow;

    if (m >= localHigh) {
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

  // 6. Strict true-ink two-sided dark-valley detector (bilaterally smoothed L*)
  // Captures crisp dark ink/wireframe/lettering lines (up to ~9px wide when rawL < 24)
  // without blotching on crayon grain, halftone dots, or shadows.
  const maxValleyR = Math.max(3, Math.min(5, Math.round(Math.max(w, h) / 210)));
  const valleyThresh = 26.0;
  const valleyMask = new Uint8Array(total);

  for (let y = maxValleyR; y < h - maxValleyR; y++) {
    const row = y * w;
    for (let x = maxValleyR; x < w - maxValleyR; x++) {
      const idx = row + x;

      // Transparent PNG sprite silhouette edge
      if (hasTransparency && !thinMask[idx] && compA[idx] > 128) {
        const rim2 = Math.max(w, h) >= 700;
        if (
          compA[idx - 1] < 80 ||
          compA[idx + 1] < 80 ||
          compA[idx - w] < 80 ||
          compA[idx + w] < 80 ||
          (rim2 &&
            (x >= 2 && compA[idx - 2] < 80 ||
              x < w - 2 && compA[idx + 2] < 80 ||
              y >= 2 && compA[idx - 2 * w] < 80 ||
              y < h - 2 && compA[idx + 2 * w] < 80))
        ) {
          thinMask[idx] = 1;
          continue;
        }
      }

      const cRawL = rawL[idx];
      if (cRawL > 34) continue;
      const cSmL = smL[idx];
      if (cSmL > 44) continue;

      // Wide search (r=4..5) only allowed for true deep black ink strokes (rawL < 22)
      const rLimit = cRawL < 22 ? maxValleyR : Math.min(3, maxValleyR);
      let bestDepth = 0;
      for (let r = 1; r <= rLimit; r++) {
        const rw = r * w;
        const dH = Math.min(smL[idx - r], smL[idx + r]) - cSmL;
        if (dH > bestDepth) bestDepth = dH;
        const dV = Math.min(smL[idx - rw], smL[idx + rw]) - cSmL;
        if (dV > bestDepth) bestDepth = dV;
        const dD1 = Math.min(smL[idx - rw - r], smL[idx + rw + r]) - cSmL;
        if (dD1 > bestDepth) bestDepth = dD1;
        const dD2 = Math.min(smL[idx - rw + r], smL[idx + rw - r]) - cSmL;
        if (dD2 > bestDepth) bestDepth = dD2;
      }

      if (bestDepth >= valleyThresh) {
        valleyMask[idx] = 1;
      }
    }
  }

  for (let i = 0; i < total; i++) {
    if (valleyMask[i]) thinMask[i] = 1;
  }

  // 7. Tight 1px dark-core railroad-track sealing (only fills a 1px hollow slit inside a real dark line)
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

  // 8. Bridge isolated 1px contour breaks so flood-fill stays contained without thickening strokes
  const bridgedMask = new Uint8Array(sealedMask);
  const minBridgeGrad = Math.max(2.0, globalHigh * 0.30);
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const idx = row + x;
      if (sealedMask[idx]) continue;
      const hBridge = sealedMask[idx - 1] && sealedMask[idx + 1];
      const vBridge = sealedMask[idx - w] && sealedMask[idx + w];
      const d1Bridge = sealedMask[idx - w - 1] && sealedMask[idx + w + 1];
      const d2Bridge = sealedMask[idx - w + 1] && sealedMask[idx + w - 1];
      if ((hBridge || vBridge || d1Bridge || d2Bridge) && gradMag[idx] >= minBridgeGrad) {
        bridgedMask[idx] = 1;
      }
    }
  }

  // 9. Span + area + strength-aware despeckling (BEFORE pinhole fill so tiny texture rings
  // are stripped instead of being filled into black flecks)
  const cleanMask = new Uint8Array(bridgedMask);
  const visited = new Uint8Array(total);
  const compQueue = new Int32Array(total);
  const minAreaPx = Math.max(11, Math.round(Math.max(w, h) * 0.017));
  const minSpanPx = Math.max(8, Math.round(Math.max(w, h) * 0.012));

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
    let peakGrad = gradMag[startIdx];
    let hasValley = valleyMask[startIdx] === 1;

    while (head < tail) {
      const cur = compQueue[head++];
      const cx = cur % w;
      const cy = (cur - cx) / w;
      if (cx < minX) minX = cx;
      if (cx > maxX) maxX = cx;
      if (cy < minY) minY = cy;
      if (cy > maxY) maxY = cy;
      if (rawL[cur] < minL) minL = rawL[cur];
      if (gradMag[cur] > peakGrad) peakGrad = gradMag[cur];
      if (valleyMask[cur]) hasValley = true;

      for (let dy = -1; dy <= 1; dy++) {
        const ny = cy + dy;
        if (ny < 0 || ny >= h) continue;
        const nRow = ny * w;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = cx + dx;
          if (nx < 0 || nx >= w) continue;
          const nIdx = nRow + nx;
          if (bridgedMask[nIdx] && !visited[nIdx]) {
            visited[nIdx] = 1;
            compQueue[tail++] = nIdx;
          }
        }
      }
    }

    const span = Math.max(maxX - minX + 1, maxY - minY + 1);
    const isStrongDarkDot = tail >= 5 && (hasValley || minL < 22) && peakGrad >= globalHigh * 0.88;
    const isMeaningfulArc = span >= minSpanPx && peakGrad >= globalHigh * 0.72;
    const isWeakClutter =
      tail < minAreaPx * 2.0 && span < minSpanPx * 1.45 && peakGrad < globalHigh * 0.92 && !hasValley;
    if ((tail < minAreaPx && !isStrongDarkDot && !isMeaningfulArc) || isWeakClutter) {
      for (let k = 0; k < tail; k++) {
        cleanMask[compQueue[k]] = 0;
      }
    }
  }

  // 10. Fill micro white pinholes (<= 6px) trapped inside remaining real ink intersections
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

  // 11. 4-connectivity diagonal bridge so diagonal 1px lines stay watertight for flood-fill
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
