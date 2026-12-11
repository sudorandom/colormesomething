import { clamp } from './color';

export interface CanvasView {
  x: number;
  y: number;
  scale: number;
  rotation: number; // radians
}

export const ROTATION_UNLOCK_RAD = (8 * Math.PI) / 180; // Gentle 8 deg deadzone at fit-to-screen so pinch-zoom stays level
export const ROTATION_SNAP_RAD = (2.5 * Math.PI) / 180; // Gentle 2.5 deg magnetic snap at fit-to-screen
export const ROTATION_SNAP_FADE_START_ZOOM = 1.0; // Full (gentle) snap at or below fit-to-screen
export const ROTATION_SNAP_FREE_ZOOM = 1.8; // Completely free rotation once zoomed in >= 1.8x fit
export const PINCH_ROTATION_MIN_DIST_PX = 48; // Freeze angle when fingers pinch tightly together to avoid 180 deg atan2 flips
export const PINCH_ROTATION_MAX_STEP_RAD = (45 * Math.PI) / 180; // Reject impossible single-frame angle teleports

/**
 * Scales upright unlock deadzone and cardinal snap strength smoothly down as the user zooms in.
 * At fit-to-screen (`relativeZoom <= 1`), uses gentle snapping; by `1.8x` fit zoom, snapping
 * fades to zero so detail work rotates freely without fighting the wrist.
 */
export function computeZoomAdaptiveRotationThresholds(relativeZoom = 1): {
  unlockRad: number;
  snapRad: number;
} {
  if (!Number.isFinite(relativeZoom) || relativeZoom <= ROTATION_SNAP_FADE_START_ZOOM) {
    return { unlockRad: ROTATION_UNLOCK_RAD, snapRad: ROTATION_SNAP_RAD };
  }
  const t = clamp(
    (relativeZoom - ROTATION_SNAP_FADE_START_ZOOM) /
      (ROTATION_SNAP_FREE_ZOOM - ROTATION_SNAP_FADE_START_ZOOM),
    0,
    1,
  );
  const strength = 1 - t;
  return {
    unlockRad: ROTATION_UNLOCK_RAD * strength,
    snapRad: ROTATION_SNAP_RAD * strength,
  };
}

export interface PinchRotationState {
  startRotation: number;
  lastAngle: number;
  accumulatedDelta: number;
  rotationUnlocked: boolean;
  angleOffset: number;
  anglePaused: boolean;
}

export function createPinchRotationState(
  startRotation: number,
  startAngle: number,
  startDistPx: number,
): PinchRotationState {
  return {
    startRotation,
    lastAngle: startAngle,
    accumulatedDelta: 0,
    rotationUnlocked: Math.abs(startRotation) > 0.001,
    angleOffset: 0,
    anglePaused: startDistPx < PINCH_ROTATION_MIN_DIST_PX,
  };
}

/**
 * Incrementally advances pinch rotation from frame to frame while preventing
 * 180-degree flips when fingers pinch close together or swap order.
 */
export function advancePinchRotation(
  state: PinchRotationState,
  currAngle: number,
  currDistPx: number,
  relativeZoom = 1,
): number {
  const { unlockRad, snapRad } = computeZoomAdaptiveRotationThresholds(relativeZoom);

  if (currDistPx < PINCH_ROTATION_MIN_DIST_PX) {
    state.anglePaused = true;
  } else if (state.anglePaused) {
    state.lastAngle = currAngle;
    state.anglePaused = false;
  } else {
    const step = normalizeAngle(currAngle - state.lastAngle);
    state.lastAngle = currAngle;
    if (Math.abs(step) <= PINCH_ROTATION_MAX_STEP_RAD) {
      state.accumulatedDelta += step;
    }
  }

  if (!state.rotationUnlocked) {
    if (unlockRad <= 1e-6) {
      state.rotationUnlocked = true;
      state.angleOffset = 0;
    } else if (Math.abs(state.accumulatedDelta) >= unlockRad) {
      state.rotationUnlocked = true;
      state.angleOffset = Math.sign(state.accumulatedDelta) * unlockRad;
    }
  }

  return state.rotationUnlocked
    ? snapCardinalAngle(state.startRotation + (state.accumulatedDelta - state.angleOffset), snapRad)
    : state.startRotation;
}

export function normalizeAngle(rad: number): number {
  let a = rad;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a <= -Math.PI) a += Math.PI * 2;
  return a;
}

/**
 * Snaps an angle cleanly to the nearest 90-degree cardinal orientation when within `snapThresholdRad`.
 */
export function snapCardinalAngle(rad: number, snapThresholdRad = ROTATION_SNAP_RAD): number {
  const norm = normalizeAngle(rad);
  if (snapThresholdRad <= 1e-6) return norm;
  const cardinals = [0, Math.PI / 2, -Math.PI / 2, Math.PI, -Math.PI];
  for (const target of cardinals) {
    if (Math.abs(norm - target) <= snapThresholdRad) {
      return target === -Math.PI ? Math.PI : target;
    }
  }
  return norm;
}

/**
 * Forward transform: canonical canvas pixel (px, py) -> stage CSS coordinates (sx, sy).
 * Matches CSS `translate3d(x, y, 0) rotate(rotation rad) scale(scale)` with `transform-origin: 0 0`.
 */
export function canvasToStagePoint(
  px: number,
  py: number,
  view: CanvasView,
): { sx: number; sy: number } {
  const cos = Math.cos(view.rotation);
  const sin = Math.sin(view.rotation);
  return {
    sx: view.x + view.scale * (px * cos - py * sin),
    sy: view.y + view.scale * (px * sin + py * cos),
  };
}

/**
 * Inverse transform: stage CSS coordinates (sx, sy) -> canonical canvas pixel (px, py).
 */
export function stageToCanvasPoint(
  sx: number,
  sy: number,
  view: CanvasView,
): { px: number; py: number } {
  const dx = sx - view.x;
  const dy = sy - view.y;
  const cos = Math.cos(view.rotation);
  const sin = Math.sin(view.rotation);
  return {
    px: (dx * cos + dy * sin) / view.scale,
    py: (-dx * sin + dy * cos) / view.scale,
  };
}

/**
 * Computes the next CanvasView for a combined 2-finger pinch + rotate + pan gesture,
 * keeping the exact canvas point that started under `(startMidX, startMidY)` locked
 * directly beneath `(currMidX, currMidY)`.
 */
export function computePinchRotateView(params: {
  startView: CanvasView;
  startDist: number;
  startMidX: number;
  startMidY: number;
  currDist: number;
  currMidX: number;
  currMidY: number;
  nextRotation: number;
  minScale: number;
  maxScale: number;
}): CanvasView {
  const {
    startView,
    startDist,
    startMidX,
    startMidY,
    currDist,
    currMidX,
    currMidY,
    nextRotation,
    minScale,
    maxScale,
  } = params;

  const nextScale = clamp(startView.scale * (currDist / Math.max(8, startDist)), minScale, maxScale);
  const scaleRatio = nextScale / startView.scale;
  const dTheta = nextRotation - startView.rotation;
  const cos = Math.cos(dTheta);
  const sin = Math.sin(dTheta);

  const ux = startMidX - startView.x;
  const uy = startMidY - startView.y;
  const rx = scaleRatio * (ux * cos - uy * sin);
  const ry = scaleRatio * (ux * sin + uy * cos);

  return {
    x: currMidX - rx,
    y: currMidY - ry,
    scale: nextScale,
    rotation: nextRotation,
  };
}

/**
 * Rotates the current view to `targetRotation` around a stage pivot `(pivotX, pivotY)`
 * without shifting the canvas point under the pivot.
 */
export function rotateViewAroundPivot(
  view: CanvasView,
  targetRotation: number,
  pivotX: number,
  pivotY: number,
): CanvasView {
  const dTheta = targetRotation - view.rotation;
  const cos = Math.cos(dTheta);
  const sin = Math.sin(dTheta);
  const ux = pivotX - view.x;
  const uy = pivotY - view.y;
  return {
    ...view,
    x: pivotX - (ux * cos - uy * sin),
    y: pivotY - (ux * sin + uy * cos),
    rotation: targetRotation,
  };
}
