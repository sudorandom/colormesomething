import { create } from '@bufbuild/protobuf';
import {
  DrawingOperationSchema,
  PackedStrokePointsSchema,
  SavedArtworkSchema,
  SheetLayerSchema,
  StrokeOperationSchema,
  StrokePointSchema,
  StrokeTool,
  type DrawingOperation,
  type PackedStrokePoints,
  type SavedArtwork,
  type StrokePoint,
} from '../gen/coloring/v1/artwork_pb';
import { getBrushRuntimeSpec } from './brushes/runtimeRegistry';
import type { StrokePointLike } from './strokeRenderer';

/** Fixed-point scale for normalized coordinates [0, 1] (~0.07px at 1200px canvas). */
export const PACKED_COORD_SCALE = 16384;
/** Fixed-point scale for normalized pressure and tilt [0, 1] (0.001 precision). */
export const PACKED_ATTR_SCALE = 1000;

export interface SimplifyStrokeOptions {
  /** Max perpendicular spatial error in normalized canvas units (default 0.00035 ~= 0.42px at 1200px). */
  spatialEpsilon?: number;
  /** Max linear-interpolation error in pressure [0, 1] (default 0.035). */
  pressureEpsilon?: number;
  /** Max linear-interpolation error in tilt [0, 1] (default 0.04). */
  tiltEpsilon?: number;
  /** Max linear-interpolation error in barrel roll degrees (default 4). */
  twistEpsilonDeg?: number;
}

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return v < min ? min : v > max ? max : v;
}

function toolUsesTilt(tool: StrokeTool): boolean {
  return tool === StrokeTool.UNSPECIFIED || getBrushRuntimeSpec(tool).usesTilt;
}

function toolUsesTiming(tool: StrokeTool): boolean {
  return tool === StrokeTool.UNSPECIFIED || getBrushRuntimeSpec(tool).usesTiming;
}

function toolUsesTwist(tool: StrokeTool): boolean {
  return tool === StrokeTool.UNSPECIFIED || getBrushRuntimeSpec(tool).usesTwist;
}

function toolUsesAzimuth(tool: StrokeTool): boolean {
  return tool === StrokeTool.UNSPECIFIED || getBrushRuntimeSpec(tool).usesAzimuth;
}

function radiansToEncodedDegrees(rad: number | undefined): number {
  if (rad === undefined || !Number.isFinite(rad) || Math.abs(rad) < 1e-6) return 0;
  // Store [1..360] so 0 uniquely represents "unset/none" while 360 represents 0 deg
  const deg = normalizeDegrees((rad * 180) / Math.PI);
  return deg === 0 ? 360 : deg;
}

function encodedDegreesToRadians(encoded: number): number {
  if (!Number.isFinite(encoded) || encoded <= 0) return 0;
  const deg = encoded === 360 ? 0 : encoded % 360;
  return (deg * Math.PI) / 180;
}

function normalizeDegrees(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  const r = Math.round(deg) % 360;
  return r < 0 ? r + 360 : r;
}

function shortestAngleDiffDeg(a: number, b: number): number {
  const diff = ((b - a + 540) % 360) - 180;
  return diff;
}

/**
 * Attribute-aware Ramer-Douglas-Peucker simplification for freehand strokes.
 * Preserves sharp corners, pressure/tilt transitions, barrel roll changes, and
 * Ink Pen timing/speed inflections while pruning redundant collinear samples.
 */
export function simplifyStrokePoints(
  points: readonly StrokePointLike[],
  tool: StrokeTool,
  options?: SimplifyStrokeOptions,
): StrokePointLike[] {
  const n = points.length;
  // Preserve raw point cadence for textured/blending brushes so overlap matches live drawing identically
  if (n <= 2 || getBrushRuntimeSpec(tool).preserveRawCadence) {
    return points.map((pt) => ({ ...pt }));
  }

  const spatialEps = options?.spatialEpsilon ?? 0.00035;
  const pressureEps = options?.pressureEpsilon ?? 0.035;
  const tiltEps = options?.tiltEpsilon ?? 0.04;
  const twistEps = options?.twistEpsilonDeg ?? 4;

  const checkTilt = toolUsesTilt(tool);
  const checkTiming = toolUsesTiming(tool);
  const checkTwist = toolUsesTwist(tool);
  const checkAzimuth = toolUsesAzimuth(tool);
  const azimuthEpsRad = (6 * Math.PI) / 180;

  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;

  // Iterative stack avoids call-stack overflow on very long freehand strokes
  const stack: number[] = [0, n - 1];

  while (stack.length >= 2) {
    const end = stack.pop()!;
    const start = stack.pop()!;
    if (end - start <= 1) continue;

    const a = points[start];
    const b = points[end];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lenSq = dx * dx + dy * dy;
    const len = Math.sqrt(lenSq);

    // For Ink Pen, precompute average segment speed to preserve abrupt pause/flick transitions
    let segSpeed = 0;
    let hasTiming = false;
    if (checkTiming) {
      let totalDt = 0;
      for (let i = start + 1; i <= end; i++) {
        const dt = points[i].dtMs ?? 0;
        if (dt > 0) totalDt += dt;
      }
      if (totalDt > 0) {
        hasTiming = true;
        segSpeed = len / (totalDt / 1000);
      }
    }

    let maxScore = 0;
    let bestIdx = -1;

    for (let i = start + 1; i < end; i++) {
      const p = points[i];
      let spatialDist: number;
      let t: number;

      if (lenSq > 1e-12) {
        const px = p.x - a.x;
        const py = p.y - a.y;
        t = clamp((px * dx + py * dy) / lenSq, 0, 1);
        const projX = a.x + t * dx;
        const projY = a.y + t * dy;
        spatialDist = Math.hypot(p.x - projX, p.y - projY);
      } else {
        t = (i - start) / (end - start);
        spatialDist = Math.hypot(p.x - a.x, p.y - a.y);
      }

      let score = spatialDist / spatialEps;

      const interpP = a.pressure + (b.pressure - a.pressure) * t;
      const pScore = Math.abs(p.pressure - interpP) / pressureEps;
      if (pScore > score) score = pScore;

      if (checkTilt) {
        const interpT = a.tilt + (b.tilt - a.tilt) * t;
        const tScore = Math.abs(p.tilt - interpT) / tiltEps;
        if (tScore > score) score = tScore;
      }

      if (checkTwist) {
        const twA = a.twist ?? 0;
        const twB = b.twist ?? 0;
        const twP = p.twist ?? 0;
        if (twA !== 0 || twB !== 0 || twP !== 0) {
          const interpTw = twA + shortestAngleDiffDeg(twA, twB) * t;
          const twScore = Math.abs(shortestAngleDiffDeg(interpTw, twP)) / twistEps;
          if (twScore > score) score = twScore;
        }
      }

      if (checkAzimuth) {
        const azA = a.azimuth ?? 0;
        const azB = b.azimuth ?? 0;
        const azP = p.azimuth ?? 0;
        if (Math.abs(azA) > 1e-4 || Math.abs(azB) > 1e-4 || Math.abs(azP) > 1e-4) {
          const dAB = Math.atan2(Math.sin(azB - azA), Math.cos(azB - azA));
          const interpAz = azA + dAB * t;
          const errAz = Math.abs(Math.atan2(Math.sin(azP - interpAz), Math.cos(azP - interpAz)));
          const azScore = errAz / azimuthEpsRad;
          if (azScore > score) score = azScore;
        }
      }

      if (hasTiming) {
        const dt = p.dtMs ?? 0;
        if (dt > 0) {
          const prev = points[i - 1];
          const localDist = Math.hypot(p.x - prev.x, p.y - prev.y);
          const localSpeed = Math.min(8, localDist / (Math.max(1, dt) / 1000));
          // Preserve significant ink-pooling speed shifts (> 0.45 canvas-widths/sec)
          const speedScore = Math.abs(localSpeed - segSpeed) / 0.45;
          if (speedScore > score) score = speedScore;
        }
      }

      if (score > maxScore) {
        maxScore = score;
        bestIdx = i;
      }
    }

    if (maxScore > 1 && bestIdx > start && bestIdx < end) {
      keep[bestIdx] = 1;
      stack.push(start, bestIdx, bestIdx, end);
    }
  }

  // Emit kept points and accumulate elapsed dtMs across dropped intermediate points
  const out: StrokePointLike[] = [];
  let accumDt = 0;
  for (let i = 0; i < n; i++) {
    const pt = points[i];
    if (i > 0) {
      accumDt += pt.dtMs ?? 0;
    }
    if (keep[i]) {
      out.push({
        x: pt.x,
        y: pt.y,
        pressure: pt.pressure,
        tilt: pt.tilt,
        dtMs: i === 0 ? (pt.dtMs ?? 0) : Math.min(2000, accumDt),
        twist: pt.twist ?? 0,
        azimuth: pt.azimuth ?? 0,
      });
      accumDt = 0;
    }
  }
  return out;
}

/**
 * Quantizes and 2nd-order delta-encodes a stroke's points into a compact `PackedStrokePoints`
 * message. Drops unused tool channels and elides constant pressure/tilt/twist streams.
 */
export function packStrokePoints(
  points: readonly StrokePointLike[],
  tool: StrokeTool,
  options?: { coordScale?: number; attrScale?: number },
): PackedStrokePoints {
  const count = points.length;
  const coordScale = options?.coordScale ?? PACKED_COORD_SCALE;
  const attrScale = options?.attrScale ?? PACKED_ATTR_SCALE;

  if (count === 0) {
    return create(PackedStrokePointsSchema, {
      coordScale,
      attrScale,
      count: 0,
    });
  }

  const ddx: number[] = new Array(count);
  const ddy: number[] = new Array(count);

  let prevX = 0;
  let prevY = 0;
  let prevDx = 0;
  let prevDy = 0;

  for (let i = 0; i < count; i++) {
    const qx = Math.round(clamp(points[i].x, -2, 3) * coordScale);
    const qy = Math.round(clamp(points[i].y, -2, 3) * coordScale);
    if (i === 0) {
      ddx[0] = qx;
      ddy[0] = qy;
      prevX = qx;
      prevY = qy;
      prevDx = 0;
      prevDy = 0;
    } else {
      const dx = qx - prevX;
      const dy = qy - prevY;
      ddx[i] = dx - prevDx;
      ddy[i] = dy - prevDy;
      prevX = qx;
      prevY = qy;
      prevDx = dx;
      prevDy = dy;
    }
  }

  // Pressure (always relevant across tools, elided to defaultPressure when constant)
  const qPressures = new Array<number>(count);
  let pressureConstant = true;
  for (let i = 0; i < count; i++) {
    const qp = Math.round(clamp(points[i].pressure, 0, 1) * attrScale);
    qPressures[i] = qp;
    if (i > 0 && qp !== qPressures[0]) {
      pressureConstant = false;
    }
  }
  const dp: number[] = [];
  const defaultPressure = qPressures[0];
  if (!pressureConstant) {
    dp.push(qPressures[0]);
    for (let i = 1; i < count; i++) {
      dp.push(qPressures[i] - qPressures[i - 1]);
    }
  }

  // Tilt (only stored for tools that respond to tilt)
  const dtilt: number[] = [];
  let defaultTilt = 0;
  if (toolUsesTilt(tool)) {
    const qTilts = new Array<number>(count);
    let tiltConstant = true;
    for (let i = 0; i < count; i++) {
      const qt = Math.round(clamp(points[i].tilt, 0, 1) * attrScale);
      qTilts[i] = qt;
      if (i > 0 && qt !== qTilts[0]) {
        tiltConstant = false;
      }
    }
    defaultTilt = qTilts[0];
    if (!tiltConstant) {
      dtilt.push(qTilts[0]);
      for (let i = 1; i < count; i++) {
        dtilt.push(qTilts[i] - qTilts[i - 1]);
      }
    }
  }

  // Timing dt_ms (only stored for velocity-sensitive tools when present)
  const dtMs: number[] = [];
  if (toolUsesTiming(tool)) {
    let anyNonZero = false;
    const rawDt = new Array<number>(count);
    for (let i = 0; i < count; i++) {
      const v = Math.max(0, Math.round(points[i].dtMs ?? 0));
      rawDt[i] = v;
      if (v > 0) anyNonZero = true;
    }
    if (anyNonZero) {
      for (let i = 0; i < count; i++) {
        dtMs.push(rawDt[i]);
      }
    }
  }

  // Barrel roll twist (only stored for nib-angle tools when non-zero)
  const dtwist: number[] = [];
  let defaultTwist = 0;
  if (toolUsesTwist(tool)) {
    const qTwists = new Array<number>(count);
    let twistConstant = true;
    for (let i = 0; i < count; i++) {
      const qtw = normalizeDegrees(points[i].twist ?? 0);
      qTwists[i] = qtw;
      if (i > 0 && qtw !== qTwists[0]) {
        twistConstant = false;
      }
    }
    defaultTwist = qTwists[0];
    if (!twistConstant) {
      dtwist.push(qTwists[0]);
      for (let i = 1; i < count; i++) {
        dtwist.push(shortestAngleDiffDeg(qTwists[i - 1], qTwists[i]));
      }
    }
  }

  // Stylus tilt azimuth (only stored for directional tilt brushes when non-zero)
  const dazimuth: number[] = [];
  let defaultAzimuth = 0;
  if (toolUsesAzimuth(tool)) {
    const qAz = new Array<number>(count);
    let azConstant = true;
    for (let i = 0; i < count; i++) {
      const qa = radiansToEncodedDegrees(points[i].azimuth);
      qAz[i] = qa;
      if (i > 0 && qa !== qAz[0]) {
        azConstant = false;
      }
    }
    defaultAzimuth = qAz[0];
    if (!azConstant) {
      dazimuth.push(qAz[0]);
      for (let i = 1; i < count; i++) {
        dazimuth.push(qAz[i] - qAz[i - 1]);
      }
    }
  }

  return create(PackedStrokePointsSchema, {
    coordScale,
    attrScale,
    count,
    ddx,
    ddy,
    dp,
    dtilt,
    dtMs,
    dtwist,
    defaultPressure,
    defaultTilt,
    defaultTwist,
    dazimuth,
    defaultAzimuth,
  });
}

/**
 * Reconstructs `StrokePoint[]` from a compact `PackedStrokePoints` payload.
 */
export function unpackStrokePoints(packed: PackedStrokePoints): StrokePoint[] {
  const count = packed.count;
  const coordScale =
    Number.isFinite(packed.coordScale) && packed.coordScale > 0
      ? packed.coordScale
      : PACKED_COORD_SCALE;
  const attrScale =
    Number.isFinite(packed.attrScale) && packed.attrScale > 0
      ? packed.attrScale
      : PACKED_ATTR_SCALE;

  if (count === 0 || packed.ddx.length < count || packed.ddy.length < count) {
    return [];
  }

  const invCoord = 1 / coordScale;
  const invAttr = 1 / attrScale;

  const hasDp = packed.dp.length >= count;
  const hasDtilt = packed.dtilt.length >= count;
  const hasDt = packed.dtMs.length >= count;
  const hasDtwist = packed.dtwist.length >= count;
  const hasDazimuth = packed.dazimuth.length >= count;

  const points: StrokePoint[] = new Array(count);

  let qx = 0;
  let qy = 0;
  let dx = 0;
  let dy = 0;
  let qp = packed.defaultPressure;
  let qt = packed.defaultTilt;
  let qtw = packed.defaultTwist;
  let qaz = packed.defaultAzimuth;

  for (let i = 0; i < count; i++) {
    if (i === 0) {
      qx = packed.ddx[0];
      qy = packed.ddy[0];
      dx = 0;
      dy = 0;
      if (hasDp) qp = packed.dp[0];
      if (hasDtilt) qt = packed.dtilt[0];
      if (hasDtwist) qtw = normalizeDegrees(packed.dtwist[0]);
      if (hasDazimuth) qaz = packed.dazimuth[0];
    } else {
      dx += packed.ddx[i];
      dy += packed.ddy[i];
      qx += dx;
      qy += dy;
      if (hasDp) qp += packed.dp[i];
      if (hasDtilt) qt += packed.dtilt[i];
      if (hasDtwist) qtw = normalizeDegrees(qtw + packed.dtwist[i]);
      if (hasDazimuth) qaz += packed.dazimuth[i];
    }

    points[i] = create(StrokePointSchema, {
      x: Math.fround(clamp(qx * invCoord, -2, 3)),
      y: Math.fround(clamp(qy * invCoord, -2, 3)),
      pressure: Math.fround(clamp(qp * invAttr, 0, 1)),
      tilt: Math.fround(clamp(qt * invAttr, 0, 1)),
      dtMs: hasDt ? Math.fround(packed.dtMs[i]) : 0,
      twist: Math.fround(qtw),
      azimuth: Math.fround(encodedDegreesToRadians(qaz)),
    });
  }

  return points;
}

/**
 * Returns a storage-compact copy of `artwork` with every stroke's points converted
 * into quantized 2nd-order delta `PackedStrokePoints`.
 */
export function compactArtworkForStorage(artwork: SavedArtwork): SavedArtwork {
  if (artwork.operations.length === 0) {
    return artwork;
  }

  let changed = false;
  const ops: DrawingOperation[] = artwork.operations.map((op) => {
    if (op.action.case !== 'stroke') return op;
    const stroke = op.action.value;
    if (stroke.points.length === 0) return op;
    changed = true;
    return create(DrawingOperationSchema, {
      id: op.id,
      timestampMs: op.timestampMs,
      action: {
        case: 'stroke',
        value: create(StrokeOperationSchema, {
          tool: stroke.tool,
          color: stroke.color,
          opacity: stroke.opacity,
          size: stroke.size,
          seed: stroke.seed,
          points: [],
          packedPoints: packStrokePoints(stroke.points, stroke.tool),
          clipToRegion: stroke.clipToRegion,
          paintOverLines: stroke.paintOverLines,
        }),
      },
    });
  });

  if (!changed) {
    return artwork;
  }

  return create(SavedArtworkSchema, {
    ...artwork,
    operations: ops,
  });
}

function hydrateOperations(operations: readonly DrawingOperation[]): {
  ops: DrawingOperation[];
  changed: boolean;
} {
  let needsHydration = false;
  for (const op of operations) {
    if (
      op.action.case === 'stroke' &&
      op.action.value.points.length === 0 &&
      op.action.value.packedPoints
    ) {
      needsHydration = true;
      break;
    }
  }
  if (!needsHydration) {
    return { ops: operations as DrawingOperation[], changed: false };
  }

  const ops: DrawingOperation[] = operations.map((op) => {
    if (op.action.case !== 'stroke') return op;
    const stroke = op.action.value;
    if (stroke.points.length > 0 || !stroke.packedPoints) return op;
    return create(DrawingOperationSchema, {
      id: op.id,
      timestampMs: op.timestampMs,
      action: {
        case: 'stroke',
        value: create(StrokeOperationSchema, {
          tool: stroke.tool,
          color: stroke.color,
          opacity: stroke.opacity,
          size: stroke.size,
          seed: stroke.seed,
          points: unpackStrokePoints(stroke.packedPoints),
          clipToRegion: stroke.clipToRegion,
          paintOverLines: stroke.paintOverLines,
        }),
      },
    });
  });

  return { ops, changed: true };
}

/**
 * Hydrates any `PackedStrokePoints` strokes back into runtime `StrokePoint[]`
 * so renderers and replay code always see a uniform `stroke.points` array.
 */
export function hydrateArtworkFromStorage(artwork: SavedArtwork): SavedArtwork {
  const main = hydrateOperations(artwork.operations);
  const baseSheet = artwork.baseSheet;
  const baseHydrated = baseSheet ? hydrateOperations(baseSheet.operations) : null;

  if (!main.changed && !baseHydrated?.changed) {
    return artwork;
  }

  return create(SavedArtworkSchema, {
    ...artwork,
    operations: main.ops,
    baseSheet:
      baseSheet && baseHydrated?.changed
        ? create(SheetLayerSchema, {
            ...baseSheet,
            operations: baseHydrated.ops,
          })
        : baseSheet,
  });
}
