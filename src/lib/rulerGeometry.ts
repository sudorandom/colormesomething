export interface RulerState {
  visible: boolean;
  /** Center X in client/viewport CSS pixels */
  x: number;
  /** Center Y in client/viewport CSS pixels */
  y: number;
  /** Rotation angle in degrees (-180..180, 0 = horizontal) */
  angleDeg: number;
  /** Visual length in CSS pixels */
  length: number;
  /** Visual thickness (height when horizontal) in CSS pixels */
  thickness: number;
}

export interface RulerEdgeSnap {
  /** -1 = top/negative-normal edge, +1 = bottom/positive-normal edge */
  edgeSign: -1 | 1;
  projectedX: number;
  projectedY: number;
  distancePx: number;
}

export const DEFAULT_RULER_LENGTH = 460;
export const DEFAULT_RULER_THICKNESS = 54;
export const RULER_SNAP_DISTANCE_PX = 32;
const MAGNETIC_ANGLE_SNAP_DEG = 3.2;

export function createInitialRulerState(viewportWidth: number, viewportHeight: number): RulerState {
  const length = Math.round(Math.min(DEFAULT_RULER_LENGTH, Math.max(260, viewportWidth * 0.68)));
  return {
    visible: false,
    x: Math.round(viewportWidth * 0.5),
    y: Math.round(viewportHeight * 0.46),
    angleDeg: 0,
    length,
    thickness: DEFAULT_RULER_THICKNESS,
  };
}

export function normalizeRulerAngle(deg: number): number {
  let a = ((deg + 180) % 360 + 360) % 360 - 180;
  if (a === -180) a = 180;
  return a;
}

/**
 * Gently snaps near cardinal/diagonal angles (multiples of 45°) so horizontal,
 * vertical, and 45° lines are effortless to align.
 */
export function snapRulerAngle(rawDeg: number): { angleDeg: number; snapped: boolean } {
  const norm = normalizeRulerAngle(rawDeg);
  const nearest45 = Math.round(norm / 45) * 45;
  if (Math.abs(norm - nearest45) <= MAGNETIC_ANGLE_SNAP_DEG) {
    return { angleDeg: normalizeRulerAngle(nearest45), snapped: true };
  }
  return { angleDeg: norm, snapped: false };
}

/**
 * Formats a clean human-readable display angle in [0°, 180°].
 */
export function formatRulerAngle(angleDeg: number): string {
  const rounded = Math.round(normalizeRulerAngle(angleDeg));
  const abs = Math.abs(rounded);
  return `${abs}°`;
}

/**
 * Checks whether a client pointer position is close enough to either long edge
 * of the physical ruler to magnetically guide a drawing stroke along that edge.
 */
export function findRulerEdgeSnap(
  clientX: number,
  clientY: number,
  ruler: RulerState,
  snapDistancePx = RULER_SNAP_DISTANCE_PX,
): RulerEdgeSnap | null {
  if (!ruler.visible) return null;
  const rad = (ruler.angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);

  const dx = clientX - ruler.x;
  const dy = clientY - ruler.y;

  // Local coordinates in ruler frame: u along length, v along normal
  const u = dx * cos + dy * sin;
  const v = -dx * sin + dy * cos;

  const halfLen = ruler.length * 0.5 + 24;
  if (Math.abs(u) > halfLen) return null;

  const halfThick = ruler.thickness * 0.5;
  const distTop = Math.abs(v - -halfThick);
  const distBottom = Math.abs(v - halfThick);

  const edgeSign: -1 | 1 = distTop <= distBottom ? -1 : 1;
  const distancePx = Math.min(distTop, distBottom);

  if (distancePx > snapDistancePx) return null;

  // Offset 1px outside the physical edge so the nib glides flush along the straightedge
  const edgeV = edgeSign * (halfThick + 1);
  const projectedX = ruler.x + u * cos - edgeV * sin;
  const projectedY = ruler.y + u * sin + edgeV * cos;

  return { edgeSign, projectedX, projectedY, distancePx };
}

/**
 * Projects any client pointer coordinate orthogonally onto the locked ruler edge line.
 */
export function projectPointToRulerEdge(
  clientX: number,
  clientY: number,
  ruler: RulerState,
  edgeSign: -1 | 1,
): { x: number; y: number } {
  const rad = (ruler.angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);

  const dx = clientX - ruler.x;
  const dy = clientY - ruler.y;
  const u = dx * cos + dy * sin;
  const edgeV = edgeSign * (ruler.thickness * 0.5 + 1);

  return {
    x: ruler.x + u * cos - edgeV * sin,
    y: ruler.y + u * sin + edgeV * cos,
  };
}
