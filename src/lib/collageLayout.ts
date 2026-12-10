/**
 * Deterministic 2D refrigerator-door skyline layout and effort-scaled poses for My Book collage view.
 */

export type CollageFastenerKind = 'magnet' | 'double-magnet' | 'tape';

export interface CollagePagePose {
  rotateDeg: number;
  offsetX: number;
  offsetY: number;
  zIndex: number;
  widthPx: number;
  fastener: CollageFastenerKind;
  fastenerColor: string;
  secondaryFastenerColor: string;
  fastenerOffsetPct: number;
  tapeAngleDeg: number;
}

export const COLLAGE_MIN_WIDTH_PX = 146;
export const COLLAGE_MAX_WIDTH_PX = 276;

export interface PlacedCollagePage {
  x: number;
  y: number;
  width: number;
  estimatedHeight: number;
  pose: CollagePagePose;
}

export interface FridgeCollageLayout {
  items: PlacedCollagePage[];
  totalHeight: number;
}

/**
 * Places coloring pages across a 2D refrigerator door using a continuous left-hugging
 * skyline packer so pages pack tightly without splitting into left/right islands or
 * leaving vertical columns of empty space, while avoiding uniform horizontal rows.
 */
export function computeFridgeCollageLayout(
  entries: ReadonlyArray<{ id: string; pose: CollagePagePose; aspectRatio?: number }>,
  containerWidth: number,
): FridgeCollageLayout {
  const safeW = Math.max(280, Math.round(Number.isFinite(containerWidth) ? containerWidth : 960));
  if (entries.length === 0) return { items: [], totalHeight: 0 };

  const isCompact = safeW < 640;
  const scale = isCompact ? Math.max(0.56, Math.min(0.84, safeW / 660)) : 1;
  const edgePad = isCompact ? 8 : 12;
  const usableW = Math.max(160, safeW - edgePad * 2);

  // Fine skyline buckets initialized with a gentle wave so top-edge pages sit organically askew
  const BUCKETS = 96;
  const skyline = new Float32Array(BUCKETS);
  for (let b = 0; b < BUCKETS; b++) {
    const t = b / (BUCKETS - 1);
    skyline[b] = 16 + Math.sin(t * Math.PI * 3.1 + 0.6) * 8 + Math.cos(t * Math.PI * 5.7) * 4;
  }

  const xToBucket = (px: number) =>
    Math.max(0, Math.min(BUCKETS - 1, Math.round(((px - edgePad) / usableW) * (BUCKETS - 1))));

  const placed: PlacedCollagePage[] = [];
  const gapX = isCompact ? 5 : 8;
  const gapY = isCompact ? 6 : 8;
  const maxTuck = isCompact ? 4 : 6;

  for (let i = 0; i < entries.length; i++) {
    const { id, pose, aspectRatio } = entries[i];
    const ratio =
      aspectRatio && Number.isFinite(aspectRatio)
        ? Math.max(0.66, Math.min(1.52, aspectRatio))
        : 0.96;

    const width = Math.round(Math.min(usableW * 0.78, Math.max(96, pose.widthPx * scale)));
    const estimatedHeight = Math.round(width / ratio);

    let h = (2166136261 ^ Math.imul(i + 1, 2654435761)) >>> 0;
    for (let k = 0; k < id.length; k++) {
      h ^= id.charCodeAt(k);
      h = Math.imul(h, 16777619) >>> 0;
    }

    const maxLeft = Math.max(edgePad, safeW - edgePad - width);
    const spanX = maxLeft - edgePad;

    // Continuous left-hugging candidates (never jumping across open space to the far right wall,
    // which would split the fridge into left/right islands with an empty vertical channel).
    const candidates: number[] = [edgePad];
    if (spanX > 6) {
      const recentStart = Math.max(0, placed.length - 16);
      for (let pIdx = recentStart; pIdx < placed.length; pIdx++) {
        const p = placed[pIdx];
        const hugRight = p.x + p.width + gapX;
        if (hugRight >= edgePad && hugRight <= maxLeft) {
          candidates.push(hugRight);
        }
        // Slightly jittered alignment under an existing item breaks rigid vertical columns
        const jitter = (((h ^ Math.imul(pIdx + 3, 1597334677)) >>> 0) % 21) - 10;
        const underX = Math.max(edgePad, Math.min(maxLeft, p.x + jitter));
        candidates.push(underX);
      }
      // Fine sweep catches low interior valleys opened after a small page
      const sweepCount = 16;
      for (let c = 1; c < sweepCount; c++) {
        const cx = edgePad + (c / sweepCount) * spanX;
        candidates.push(cx);
      }
    }

    let bestX = edgePad;
    let bestPeakY = Infinity;
    let bestScore = Infinity;

    for (let c = 0; c < candidates.length; c++) {
      const cx = candidates[c];
      const coreInset = width * 0.02;
      const bStart = xToBucket(cx + coreInset);
      const bEnd = Math.max(bStart, xToBucket(cx + width - coreInset));

      let peakY = 0;
      let sumY = 0;
      for (let b = bStart; b <= bEnd; b++) {
        const sy = skyline[b];
        if (sy > peakY) peakY = sy;
        sumY += sy;
      }
      const avgY = sumY / (bEnd - bStart + 1);
      const voidPenalty = (peakY - avgY) * 0.75;

      // Measure empty horizontal canyon to the left of this candidate at the same elevation;
      // penalize strongly so pages hug their left neighbor instead of opening a middle trench.
      const wallThreshold = peakY + 24;
      const bLeftEdge = xToBucket(cx);
      let leftWallBucket = 0;
      for (let b = bLeftEdge - 1; b >= 0; b--) {
        if (skyline[b] > wallThreshold) {
          leftWallBucket = b;
          break;
        }
      }
      const leftGapPx = ((bLeftEdge - leftWallBucket) / (BUCKETS - 1)) * usableW;
      const leftCanyonPenalty = leftGapPx > 22 ? leftGapPx * 0.7 : 0;

      const hStep = Math.imul(h ^ Math.imul(c + 7, 1597334677), 1274126177) >>> 0;
      const noisePx = (((hStep >>> 10) % 1000) / 1000) * (isCompact ? 8 : 12);
      const score = peakY + voidPenalty + leftCanyonPenalty + noisePx;
      if (score < bestScore) {
        bestScore = score;
        bestX = cx;
        bestPeakY = peakY;
      }
    }

    const tuckRoll = ((h >>> 12) % 1000) / 1000;
    const tuck = bestPeakY > 55 ? Math.round(tuckRoll * maxTuck) : 0;
    const y = Math.max(12, Math.round(bestPeakY - tuck));
    const x = Math.round(bestX);

    const inset = width * 0.03;
    const bUpdateStart = xToBucket(x + inset);
    const bUpdateEnd = Math.max(bUpdateStart, xToBucket(x + width - inset));
    const nextFloor = y + estimatedHeight + gapY;
    for (let b = bUpdateStart; b <= bUpdateEnd; b++) {
      if (nextFloor > skyline[b]) skyline[b] = nextFloor;
    }

    placed.push({ x, y, width, estimatedHeight, pose });
  }

  let minLeft = Infinity;
  let maxRight = -Infinity;
  let maxBottom = 0;
  for (const p of placed) {
    if (p.x < minLeft) minLeft = p.x;
    if (p.x + p.width > maxRight) maxRight = p.x + p.width;
    if (p.y + p.estimatedHeight > maxBottom) maxBottom = p.y + p.estimatedHeight;
  }
  const groupW = maxRight - minLeft;
  if (groupW < usableW) {
    const shiftX = Math.round((safeW - groupW) * 0.5 - minLeft);
    for (const p of placed) {
      p.x += shiftX;
    }
  }

  return {
    items: placed,
    totalHeight: Math.max(240, Math.round(maxBottom + 44)),
  };
}

const FRIDGE_MAGNET_COLORS = [
  '#E63946',
  '#2563EB',
  '#F59E0B',
  '#10B981',
  '#F97316',
  '#8B5CF6',
  '#EC4899',
  '#06B6D4',
] as const;

export const SKELETON_COLLAGE_OPS = [6, 48, 15, 92, 4, 34, 70, 10, 24, 58, 8, 84, 18, 40, 12, 62];

/**
 * Computes a deterministic, organic refrigerator-door pose for a coloring page in My Book's
 * Collage view. Pages with more fills and strokes grow larger, with deterministic tilt,
 * subtle placement jitter, and fridge magnets or masking tape holding them up.
 */
export function computeCollagePagePose(
  id: string,
  index: number,
  opCount = 12,
  range?: { minLogOps: number; maxLogOps: number },
): CollagePagePose {
  let h = (2166136261 ^ index) >>> 0;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  const u1 = ((h >>> 0) % 1000) / 1000;
  const h2 = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  const u2 = ((h2 >>> 0) % 1000) / 1000;
  const h3 = Math.imul(h2 ^ (h2 >>> 15), 2246822519) >>> 0;
  const u3 = ((h3 >>> 0) % 1000) / 1000;
  const h4 = Math.imul(h3 ^ (h3 >>> 11), 3266489917) >>> 0;
  const u4 = ((h4 >>> 0) % 1000) / 1000;

  const baseSign = index % 2 === 0 ? -1 : 1;
  const flipSign = (h3 & 7) === 0 ? -baseSign : baseSign;
  const magnitude = 2.4 + u1 * 7.8;
  const rotateDeg = Math.round(flipSign * magnitude * 10) / 10;
  const offsetX = Math.round((u2 * 2 - 1) * 10);
  const offsetY = Math.round((u3 * 2 - 1) * 12);
  const zIndex = 1 + ((h3 >>> 4) % 5);

  const safeOps = Number.isFinite(opCount) && opCount > 0 ? opCount : 0;
  const logOps = Math.log1p(safeOps);
  const absWeight = Math.min(1, logOps / Math.log1p(100));
  const span = range ? range.maxLogOps - range.minLogOps : 0;
  const relWeight =
    span > 0.35
      ? Math.max(0, Math.min(1, (logOps - range!.minLogOps) / span))
      : absWeight;
  const effortWeight = span > 0.35 ? absWeight * 0.52 + relWeight * 0.48 : absWeight;
  const paperVariance = (u4 * 2 - 1) * 0.04;
  const clampedWeight = Math.max(0, Math.min(1, effortWeight + paperVariance));
  const widthPx = Math.round(
    COLLAGE_MIN_WIDTH_PX + clampedWeight * (COLLAGE_MAX_WIDTH_PX - COLLAGE_MIN_WIDTH_PX),
  );

  const colorIdx = (h4 >>> 3) % FRIDGE_MAGNET_COLORS.length;
  const secondColorIdx = (colorIdx + 1 + ((h4 >>> 9) % (FRIDGE_MAGNET_COLORS.length - 1))) %
    FRIDGE_MAGNET_COLORS.length;
  const fastenerRoll = (h4 >>> 14) % 100;
  const fastener: CollageFastenerKind =
    widthPx >= 230 && fastenerRoll < 60
      ? 'double-magnet'
      : fastenerRoll < 72
        ? 'magnet'
        : 'tape';
  const fastenerOffsetPct = Math.round(((h2 >>> 10) % 21) - 10);
  const tapeAngleDeg = Math.round((((h2 >>> 16) % 15) - 7) * 10) / 10;

  return {
    rotateDeg,
    offsetX,
    offsetY,
    zIndex,
    widthPx,
    fastener,
    fastenerColor: FRIDGE_MAGNET_COLORS[colorIdx],
    secondaryFastenerColor: FRIDGE_MAGNET_COLORS[secondColorIdx],
    fastenerOffsetPct,
    tapeAngleDeg,
  };
}
