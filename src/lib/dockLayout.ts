export type DockEdge = 'bottom' | 'top' | 'left' | 'right';
export type DockOrientation = 'horizontal' | 'vertical';

export interface DockAnchor {
  /** Normalized 0..1 horizontal center position inside the safe viewport */
  rx: number;
  /** Normalized 0..1 vertical center position inside the safe viewport */
  ry: number;
  /** Closest aligned edge (determines tool direction and popover side) */
  edge: DockEdge;
  /** Horizontal (bottom/top) or vertical (left/right) */
  orientation: DockOrientation;
}

export interface ViewportRect {
  width: number;
  height: number;
  safeTop?: number;
  safeBottom?: number;
  safeLeft?: number;
  safeRight?: number;
}

export interface ClampedDockRect {
  left: number;
  top: number;
  width: number;
  height: number;
  edge: DockEdge;
  orientation: DockOrientation;
}

export const DOCK_STORAGE_KEY = 'color-me-something-dock-v1';

export const DEFAULT_DOCK_ANCHOR: DockAnchor = {
  rx: 0.5,
  ry: 1,
  edge: 'bottom',
  orientation: 'horizontal',
};

const NAV_CLEARANCE = 56;
const EDGE_MARGIN = 12;

/**
 * Overscroll push distance (CSS px) past a viewport edge required to flip dock orientation
 * (horizontal <-> vertical) from anywhere along the bar.
 */
export const DOCK_EDGE_FLIP_PRESSURE_PX = 56;

/**
 * Minimum push distance (CSS px) when the pointer itself is pressed directly against the
 * physical edge bezel (e.g. grabbing the near drag handle and pushing into the adjacent wall).
 */
export const DOCK_BEZEL_MIN_PUSH_PX = 12;

/**
 * Cooldown (ms) and minimum pointer escape travel (CSS px) required after a cross-orientation
 * dock flip (horizontal <-> vertical) before another cross-orientation flip can trigger.
 * Prevents rapid strobing near corners or narrow mobile viewports.
 */
export const DOCK_FLIP_COOLDOWN_MS = 320;
export const DOCK_FLIP_ESCAPE_PX = 44;

export interface DockFlipGuard {
  /** Timestamp (ms) of the last cross-orientation flip, or 0 if none yet */
  lastFlipAt: number;
  /** Pointer X when the last cross-orientation flip happened */
  lastFlipX: number;
  /** Pointer Y when the last cross-orientation flip happened */
  lastFlipY: number;
  /** Current timestamp (ms) */
  now: number;
  /**
   * When true (after a wall-pressure flip while the pointer is still in the opposite axis's
   * proximity zone), suppress proximity-only flips until the pointer leaves that zone or pushes
   * firmly into a perpendicular wall.
   */
  suppressProximityFlip?: boolean;
}

export interface DockEdgePressure {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export const ZERO_DOCK_PRESSURE: DockEdgePressure = {
  left: 0,
  right: 0,
  top: 0,
  bottom: 0,
};

/**
 * Returns the dominant cross-orientation wall pressure in [0, 1] for subtle visual feedback
 * while pushing the dock against a side wall before it flips orientation.
 */
export function computeCrossOrientationPressure(
  currentEdge: DockEdge,
  pressure: DockEdgePressure,
): { edge: DockEdge | null; ratio: number } {
  const orientation = orientationForEdge(currentEdge);
  if (orientation === 'horizontal') {
    if (pressure.left <= 0 && pressure.right <= 0) return { edge: null, ratio: 0 };
    if (pressure.left >= pressure.right) {
      return { edge: 'left', ratio: Math.min(1, pressure.left / DOCK_EDGE_FLIP_PRESSURE_PX) };
    }
    return { edge: 'right', ratio: Math.min(1, pressure.right / DOCK_EDGE_FLIP_PRESSURE_PX) };
  }
  if (pressure.top <= 0 && pressure.bottom <= 0) return { edge: null, ratio: 0 };
  if (pressure.top >= pressure.bottom) {
    return { edge: 'top', ratio: Math.min(1, pressure.top / DOCK_EDGE_FLIP_PRESSURE_PX) };
  }
  return { edge: 'bottom', ratio: Math.min(1, pressure.bottom / DOCK_EDGE_FLIP_PRESSURE_PX) };
}

let safeInsetProbeEl: HTMLDivElement | null = null;

/**
 * Returns the hidden full-viewport `position: fixed; inset: 0` probe element used to read
 * both the exact fixed-containing-block size and iOS/iPadOS safe-area insets.
 */
export function getViewportProbeElement(): HTMLDivElement | null {
  if (typeof document === 'undefined' || !document.body) return null;
  if (!safeInsetProbeEl || !safeInsetProbeEl.isConnected) {
    const probe = document.createElement('div');
    probe.setAttribute('aria-hidden', 'true');
    probe.style.cssText =
      'position:fixed;inset:0;visibility:hidden;pointer-events:none;box-sizing:border-box;' +
      'padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px);' +
      'padding-left:env(safe-area-inset-left,0px);padding-right:env(safe-area-inset-right,0px);';
    document.body.appendChild(probe);
    safeInsetProbeEl = probe;
  }
  return safeInsetProbeEl;
}

/**
 * Reads live viewport dimensions plus real iOS/iPadOS safe-area insets
 * (notch, status bar, Dynamic Island, home indicator) via computed CSS values.
 */
export function readViewportRect(): ViewportRect {
  if (typeof window === 'undefined') {
    return { width: 1024, height: 768, safeTop: 0, safeBottom: 0, safeLeft: 0, safeRight: 0 };
  }
  let width = window.innerWidth;
  let height = window.innerHeight;
  let safeTop = 0;
  let safeBottom = 0;
  let safeLeft = 0;
  let safeRight = 0;
  const probe = getViewportProbeElement();
  if (probe) {
    const rect = probe.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      width = rect.width;
      height = rect.height;
    }
    const cs = window.getComputedStyle(probe);
    safeTop = parseFloat(cs.paddingTop) || 0;
    safeBottom = parseFloat(cs.paddingBottom) || 0;
    safeLeft = parseFloat(cs.paddingLeft) || 0;
    safeRight = parseFloat(cs.paddingRight) || 0;
  }
  return { width, height, safeTop, safeBottom, safeLeft, safeRight };
}

export function orientationForEdge(edge: DockEdge): DockOrientation {
  return edge === 'left' || edge === 'right' ? 'vertical' : 'horizontal';
}

export function getSafeBounds(vp: ViewportRect) {
  const minX = EDGE_MARGIN + (vp.safeLeft ?? 0);
  const maxX = Math.max(minX, vp.width - EDGE_MARGIN - (vp.safeRight ?? 0));
  const minY = NAV_CLEARANCE + (vp.safeTop ?? 0);
  const maxY = Math.max(minY, vp.height - EDGE_MARGIN - (vp.safeBottom ?? 0));
  return { minX, maxX, minY, maxY };
}

export function isPointerInOppositeAxisZone(
  pointerX: number,
  pointerY: number,
  vp: ViewportRect,
  currentEdge: DockEdge,
): boolean {
  const { minX, maxX, minY, maxY } = getSafeBounds(vp);
  const safeW = Math.max(1, maxX - minX);
  const safeH = Math.max(1, maxY - minY);
  const nxLeft = Math.max(0, Math.min(1, (pointerX - minX) / safeW));
  const nxRight = Math.max(0, Math.min(1, (maxX - pointerX) / safeW));
  const nyTop = Math.max(0, Math.min(1, (pointerY - minY) / safeH));
  const nyBottom = Math.max(0, Math.min(1, (maxY - pointerY) / safeH));
  const minXNorm = Math.min(nxLeft, nxRight);
  const minYNorm = Math.min(nyTop, nyBottom);
  const hysteresis = 0.065;
  return orientationForEdge(currentEdge) === 'horizontal'
    ? minXNorm + hysteresis < minYNorm
    : minYNorm + hysteresis < minXNorm;
}

/**
 * Determines the dock edge & orientation while dragging.
 * - Cross-orientation flips (horizontal <-> vertical) ONLY happen once the bar actually
 *   touches the target side of the safe viewport, and only when the pointer is closer to
 *   that side than to the current orientation's walls (or pushed firmly into that wall).
 * - Enforces a post-flip cooldown, pointer escape distance, and wall-pressure rebound guard
 *   so the dock can never rapidly oscillate between horizontal and vertical.
 * - Never flips mid-air while floating inside the canvas.
 * - Same-orientation inversion (top <-> bottom when horizontal, left <-> right when vertical)
 *   flips cleanly when the bar crosses screen center.
 */
export function detectDockEdgeForDrag(
  clampedLeft: number,
  clampedTop: number,
  width: number,
  height: number,
  pointerX: number,
  pointerY: number,
  vp: ViewportRect,
  currentEdge: DockEdge,
  edgePressure?: Partial<DockEdgePressure>,
  flipGuard?: DockFlipGuard,
): DockEdge {
  const { minX, maxX, minY, maxY } = getSafeBounds(vp);
  const safeW = Math.max(1, maxX - minX);
  const safeH = Math.max(1, maxY - minY);
  const clampedRight = clampedLeft + width;
  const clampedBottom = clampedTop + height;
  const currentOrientation = orientationForEdge(currentEdge);

  const touchTol = 4;
  const touchLeft = clampedLeft <= minX + touchTol;
  const touchRight = clampedRight >= maxX - touchTol;
  const touchTop = clampedTop <= minY + touchTol;
  const touchBottom = clampedBottom >= maxY - touchTol;

  const pushLeft = edgePressure?.left ?? 0;
  const pushRight = edgePressure?.right ?? 0;
  const pushTop = edgePressure?.top ?? 0;
  const pushBottom = edgePressure?.bottom ?? 0;

  const nxLeft = Math.max(0, Math.min(1, (pointerX - minX) / safeW));
  const nxRight = Math.max(0, Math.min(1, (maxX - pointerX) / safeW));
  const nyTop = Math.max(0, Math.min(1, (pointerY - minY) / safeH));
  const nyBottom = Math.max(0, Math.min(1, (maxY - pointerY) / safeH));
  const minXNorm = Math.min(nxLeft, nxRight);
  const minYNorm = Math.min(nyTop, nyBottom);
  const barNx = (clampedLeft + width / 2 - minX) / safeW;
  const barNy = (clampedTop + height / 2 - minY) / safeH;
  const hysteresis = 0.065;
  const centerHysteresis = 0.02;

  const crossFlipLocked = Boolean(
    flipGuard &&
      flipGuard.lastFlipAt > 0 &&
      (flipGuard.now - flipGuard.lastFlipAt < DOCK_FLIP_COOLDOWN_MS ||
        Math.hypot(pointerX - flipGuard.lastFlipX, pointerY - flipGuard.lastFlipY) <
          DOCK_FLIP_ESCAPE_PX),
  );
  const allowProximityFlip = !crossFlipLocked && !flipGuard?.suppressProximityFlip;

  if (currentOrientation === 'horizontal') {
    const curAxisPush = Math.max(pushTop, pushBottom);
    const fullWidthSpan = touchLeft && touchRight;
    const closerToSide =
      allowProximityFlip &&
      minXNorm + hysteresis < minYNorm &&
      (!fullWidthSpan || minXNorm < 0.22);
    const canFlipLeft =
      !crossFlipLocked &&
      touchLeft &&
      ((closerToSide && nxLeft <= nxRight) ||
        (pushLeft >= DOCK_EDGE_FLIP_PRESSURE_PX && pushLeft > curAxisPush));
    const canFlipRight =
      !crossFlipLocked &&
      touchRight &&
      ((closerToSide && nxRight <= nxLeft) ||
        (pushRight >= DOCK_EDGE_FLIP_PRESSURE_PX && pushRight > curAxisPush));
    if (canFlipLeft && canFlipRight) {
      if (pushLeft !== pushRight) return pushLeft > pushRight ? 'left' : 'right';
      return nxLeft <= nxRight ? 'left' : 'right';
    }
    if (canFlipLeft) return 'left';
    if (canFlipRight) return 'right';

    // Flip upright <-> upside-down whenever dragged past the vertical center of the screen
    if (barNy < 0.5 - centerHysteresis) return 'top';
    if (barNy > 0.5 + centerHysteresis) return 'bottom';
    return currentEdge;
  }

  // Currently vertical
  const curAxisPush = Math.max(pushLeft, pushRight);
  const fullHeightSpan = touchTop && touchBottom;
  const closerToTopBottom =
    allowProximityFlip &&
    minYNorm + hysteresis < minXNorm &&
    (!fullHeightSpan || minYNorm < 0.22);
  const canFlipTop =
    !crossFlipLocked &&
    touchTop &&
    ((closerToTopBottom && nyTop <= nyBottom) ||
      (pushTop >= DOCK_EDGE_FLIP_PRESSURE_PX && pushTop > curAxisPush));
  const canFlipBottom =
    !crossFlipLocked &&
    touchBottom &&
    ((closerToTopBottom && nyBottom <= nyTop) ||
      (pushBottom >= DOCK_EDGE_FLIP_PRESSURE_PX && pushBottom > curAxisPush));
  if (canFlipTop && canFlipBottom) {
    if (pushTop !== pushBottom) return pushTop > pushBottom ? 'top' : 'bottom';
    return nyTop <= nyBottom ? 'top' : 'bottom';
  }
  if (canFlipTop) return 'top';
  if (canFlipBottom) return 'bottom';

  // Flip left <-> right whenever dragged past the horizontal center of the screen
  if (barNx < 0.5 - centerHysteresis) return 'left';
  if (barNx > 0.5 + centerHysteresis) return 'right';
  return currentEdge;
}

/**
 * Determines the dock edge & orientation for a point inside the safe viewport:
 * closer to top/bottom -> horizontal ('top' | 'bottom'), closer to left/right -> vertical ('left' | 'right').
 * Uses a gentle diagonal hysteresis so dragging along corners or the center never flickers.
 */
export function detectDockEdgeForPoint(
  centerX: number,
  centerY: number,
  vp: ViewportRect,
  currentEdge: DockEdge,
): DockEdge {
  const { minX, maxX, minY, maxY } = getSafeBounds(vp);
  const safeW = Math.max(1, maxX - minX);
  const safeH = Math.max(1, maxY - minY);

  const nxLeft = Math.max(0, Math.min(1, (centerX - minX) / safeW));
  const nxRight = Math.max(0, Math.min(1, (maxX - centerX) / safeW));
  const nyTop = Math.max(0, Math.min(1, (centerY - minY) / safeH));
  const nyBottom = Math.max(0, Math.min(1, (maxY - centerY) / safeH));

  const minXNorm = Math.min(nxLeft, nxRight);
  const minYNorm = Math.min(nyTop, nyBottom);
  const currentOrientation = orientationForEdge(currentEdge);
  const hysteresis = 0.04;

  if (currentOrientation === 'horizontal') {
    if (minXNorm + hysteresis < minYNorm) {
      return nxLeft <= nxRight ? 'left' : 'right';
    }
    if (nyTop + hysteresis < nyBottom) return 'top';
    if (nyBottom + hysteresis < nyTop) return 'bottom';
    return currentEdge;
  }

  if (minYNorm + hysteresis < minXNorm) {
    return nyTop <= nyBottom ? 'top' : 'bottom';
  }
  if (nxLeft + hysteresis < nxRight) return 'left';
  if (nxRight + hysteresis < nxLeft) return 'right';
  return currentEdge;
}

/**
 * Converts a dragged screen center point into a normalized DockAnchor, gently snapping
 * flush to an edge only when dropped very close to that edge.
 */
export function anchorFromDragCenter(
  centerX: number,
  centerY: number,
  vp: ViewportRect,
  currentEdge: DockEdge,
  snapToEdge = true,
): DockAnchor {
  const { minX, maxX, minY, maxY } = getSafeBounds(vp);
  const safeW = Math.max(1, maxX - minX);
  const safeH = Math.max(1, maxY - minY);

  const edge = detectDockEdgeForPoint(centerX, centerY, vp, currentEdge);
  const orientation = orientationForEdge(edge);

  let rx = Math.min(1, Math.max(0, (centerX - minX) / safeW));
  let ry = Math.min(1, Math.max(0, (centerY - minY) / safeH));

  if (snapToEdge) {
    const snapPx = 28;
    if (edge === 'left' && centerX - minX <= snapPx) rx = 0;
    else if (edge === 'right' && maxX - centerX <= snapPx) rx = 1;
    else if (edge === 'top' && centerY - minY <= snapPx) ry = 0;
    else if (edge === 'bottom' && maxY - centerY <= snapPx) ry = 1;
  }

  return { rx, ry, edge, orientation };
}

/**
 * Converts a dock's clamped top-left pixel rect directly into a normalized DockAnchor
 * (so dragging moves 1:1 from the exact grab point with zero snapping jump).
 */
export function anchorFromDockRect(
  left: number,
  top: number,
  width: number,
  height: number,
  edge: DockEdge,
  vp: ViewportRect,
  snapToEdge = true,
): DockAnchor {
  const { minX, maxX, minY, maxY } = getSafeBounds(vp);
  const safeW = Math.max(1, maxX - minX);
  const safeH = Math.max(1, maxY - minY);
  const orientation = orientationForEdge(edge);

  const cx = left + width / 2;
  const cy = top + height / 2;

  let rx = Math.min(1, Math.max(0, (cx - minX) / safeW));
  let ry = Math.min(1, Math.max(0, (cy - minY) / safeH));

  if (snapToEdge) {
    const snapPx = 26;
    if (left - minX <= snapPx) rx = 0;
    else if (maxX - (left + width) <= snapPx) rx = 1;
    if (top - minY <= snapPx) ry = 0;
    else if (maxY - (top + height) <= snapPx) ry = 1;
  }

  return { rx, ry, edge, orientation };
}

/**
 * Computes the strictly on-screen top-left pixel coordinates for the dock (whether
 * collapsed or expanded) so no portion of the bar ever extends off the viewport.
 */
export function computeClampedDockRect(
  anchor: DockAnchor,
  dockWidth: number,
  dockHeight: number,
  vp: ViewportRect,
): ClampedDockRect {
  const { minX, maxX, minY, maxY } = getSafeBounds(vp);
  const safeW = Math.max(1, maxX - minX);
  const safeH = Math.max(1, maxY - minY);

  const w = Math.min(dockWidth, safeW);
  const h = Math.min(dockHeight, safeH);

  let left: number;
  if (anchor.rx <= 0.001) {
    left = minX;
  } else if (anchor.rx >= 0.999) {
    left = maxX - w;
  } else {
    left = minX + anchor.rx * safeW - w / 2;
  }

  let top: number;
  if (anchor.ry <= 0.001) {
    top = minY;
  } else if (anchor.ry >= 0.999) {
    top = maxY - h;
  } else {
    top = minY + anchor.ry * safeH - h / 2;
  }

  const maxLeft = Math.max(minX, maxX - w);
  const maxTop = Math.max(minY, maxY - h);

  return {
    left: Math.round(Math.min(Math.max(left, minX), maxLeft)),
    top: Math.round(Math.min(Math.max(top, minY), maxTop)),
    width: w,
    height: h,
    edge: anchor.edge,
    orientation: anchor.orientation,
  };
}

/**
 * Computes an on-screen popover position anchored cleanly beside the dock's current edge
 * (above bottom dock, below top dock, right of left dock, left of right dock), falling back
 * to the opposite side if there isn't enough room.
 */
export function computePopoverStyleForDock(
  dockRect: { left: number; top: number; width: number; height: number },
  edge: DockEdge,
  popoverWidth: number,
  popoverHeight: number,
  vp: ViewportRect,
): { left: number; top: number } {
  const { minX, maxX, minY, maxY } = getSafeBounds(vp);
  const gap = 12;
  const dockCx = dockRect.left + dockRect.width / 2;
  const dockCy = dockRect.top + dockRect.height / 2;

  let left = dockCx - popoverWidth / 2;
  let top = dockRect.top - popoverHeight - gap;

  if (edge === 'bottom') {
    top = dockRect.top - popoverHeight - gap;
    if (top < minY && dockRect.top + dockRect.height + gap + popoverHeight <= maxY) {
      top = dockRect.top + dockRect.height + gap;
    }
  } else if (edge === 'top') {
    top = dockRect.top + dockRect.height + gap;
    if (top + popoverHeight > maxY && dockRect.top - gap - popoverHeight >= minY) {
      top = dockRect.top - popoverHeight - gap;
    }
  } else if (edge === 'left') {
    left = dockRect.left + dockRect.width + gap;
    top = dockCy - popoverHeight / 2;
    if (left + popoverWidth > maxX && dockRect.left - gap - popoverWidth >= minX) {
      left = dockRect.left - popoverWidth - gap;
    }
  } else {
    // right
    left = dockRect.left - popoverWidth - gap;
    top = dockCy - popoverHeight / 2;
    if (left < minX && dockRect.left + dockRect.width + gap + popoverWidth <= maxX) {
      left = dockRect.left + dockRect.width + gap;
    }
  }

  const maxLeft = Math.max(minX, maxX - popoverWidth);
  const maxTop = Math.max(minY, maxY - popoverHeight);
  return {
    left: Math.round(Math.min(Math.max(left, minX), maxLeft)),
    top: Math.round(Math.min(Math.max(top, minY), maxTop)),
  };
}

/**
 * Anchors a contextual popover (e.g. triggered by Apple Pencil Pro Squeeze hover pose)
 * right beside the pointer point while keeping it cleanly inside safe viewport bounds.
 */
export function computePopoverStyleForPoint(
  point: { x: number; y: number },
  popoverWidth: number,
  popoverHeight: number,
  vp: ViewportRect,
): { left: number; top: number } {
  const { minX, maxX, minY, maxY } = getSafeBounds(vp);
  const gapAbove = 20;
  const gapBelow = 24;
  const left = point.x - popoverWidth / 2;

  let top = point.y - popoverHeight - gapAbove;
  if (top < minY && point.y + gapBelow + popoverHeight <= maxY) {
    top = point.y + gapBelow;
  }

  const maxLeft = Math.max(minX, maxX - popoverWidth);
  const maxTop = Math.max(minY, maxY - popoverHeight);
  return {
    left: Math.round(Math.min(Math.max(left, minX), maxLeft)),
    top: Math.round(Math.min(Math.max(top, minY), maxTop)),
  };
}

export function readStoredDockAnchor(): DockAnchor {
  if (typeof window === 'undefined') return DEFAULT_DOCK_ANCHOR;
  try {
    const raw = window.localStorage.getItem(DOCK_STORAGE_KEY);
    if (!raw) return DEFAULT_DOCK_ANCHOR;
    const parsed = JSON.parse(raw) as Partial<DockAnchor>;
    const edge: DockEdge =
      parsed.edge === 'top' ||
      parsed.edge === 'bottom' ||
      parsed.edge === 'left' ||
      parsed.edge === 'right'
        ? parsed.edge
        : 'bottom';
    const rx = typeof parsed.rx === 'number' && Number.isFinite(parsed.rx) ? Math.min(1, Math.max(0, parsed.rx)) : 0.5;
    const ry = typeof parsed.ry === 'number' && Number.isFinite(parsed.ry) ? Math.min(1, Math.max(0, parsed.ry)) : 1;
    return {
      rx,
      ry,
      edge,
      orientation: orientationForEdge(edge),
    };
  } catch {
    return DEFAULT_DOCK_ANCHOR;
  }
}

export function writeStoredDockAnchor(anchor: DockAnchor): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(DOCK_STORAGE_KEY, JSON.stringify(anchor));
  } catch {
    // Ignore storage quota errors
  }
}

/**
 * Computes a temporary DockAnchor right beside a triple-click/tap screen point while
 * preserving the dock's current orientation and clamping cleanly inside safe viewport bounds.
 */
export function computeSummonedDockAnchor(
  point: { x: number; y: number },
  dockWidth: number,
  dockHeight: number,
  currentAnchor: DockAnchor,
  vp: ViewportRect,
): DockAnchor {
  const { minX, maxX, minY, maxY } = getSafeBounds(vp);
  const safeW = Math.max(1, maxX - minX);
  const safeH = Math.max(1, maxY - minY);
  const w = Math.min(Math.max(48, dockWidth), safeW);
  const h = Math.min(Math.max(48, dockHeight), safeH);
  const gap = 24;

  let left: number;
  let top: number;
  let edge: DockEdge;

  if (currentAnchor.orientation === 'vertical') {
    top = point.y - h / 2;
    const fitsRight = point.x + gap + w <= maxX;
    const fitsLeft = point.x - gap - w >= minX;
    if (fitsRight && (!fitsLeft || currentAnchor.edge !== 'left')) {
      left = point.x + gap;
      edge = 'right';
    } else if (fitsLeft) {
      left = point.x - gap - w;
      edge = 'left';
    } else {
      left = point.x + gap;
      edge = point.x >= (minX + maxX) / 2 ? 'left' : 'right';
    }
  } else {
    left = point.x - w / 2;
    const fitsBelow = point.y + gap + h <= maxY;
    const fitsAbove = point.y - gap - h >= minY;
    if (fitsBelow) {
      top = point.y + gap;
      edge = 'bottom';
    } else if (fitsAbove) {
      top = point.y - gap - h;
      edge = 'top';
    } else {
      top = point.y + gap;
      edge = point.y < (minY + maxY) / 2 ? 'top' : 'bottom';
    }
  }

  const clampedLeft = Math.min(Math.max(left, minX), Math.max(minX, maxX - w));
  const clampedTop = Math.min(Math.max(top, minY), Math.max(minY, maxY - h));
  return anchorFromDockRect(clampedLeft, clampedTop, w, h, edge, vp, false);
}

export interface PointerTrailSample {
  x: number;
  y: number;
  t: number;
}

export interface DockFlickVelocity {
  vx: number;
  vy: number;
  speed: number;
}

export const DOCK_FLICK_MIN_DIST_PX = 20;
export const DOCK_FLICK_MIN_SPEED_PX_PER_MS = 0.55;
export const DOCK_FLICK_MAX_SETTLE_MS = 65;
export const DOCK_FLICK_WINDOW_MS = 85;

/**
 * Measures trailing release velocity right before `pointerup` to distinguish a true
 * flick gesture from a deliberate drag where the user lets the dock settle before
 * releasing.
 *
 * Returns `{ vx, vy, speed }` (px/ms) ONLY when the pointer was still moving rapidly
 * right up to release; returns `null` when paused/settled or decelerated to a stop.
 */
export function computeDockFlickVelocity(params: {
  trail: readonly PointerTrailSample[];
  releaseX: number;
  releaseY: number;
  releaseAt: number;
}): DockFlickVelocity | null {
  const { trail, releaseX, releaseY, releaseAt } = params;
  if (trail.length === 0) return null;

  const last = trail[trail.length - 1];
  const settleMs = releaseAt - last.t;
  if (settleMs >= DOCK_FLICK_MAX_SETTLE_MS) {
    return null;
  }

  const windowStart = releaseAt - DOCK_FLICK_WINDOW_MS;
  let ref = trail[0];
  for (let i = trail.length - 1; i >= 0; i--) {
    if (trail[i].t <= windowStart) {
      ref = trail[i];
      break;
    }
    ref = trail[i];
  }

  const dx = releaseX - ref.x;
  const dy = releaseY - ref.y;
  const dist = Math.hypot(dx, dy);
  if (dist < DOCK_FLICK_MIN_DIST_PX) {
    return null;
  }
  const dt = Math.max(16, releaseAt - ref.t);
  const speed = dist / dt;
  if (speed < DOCK_FLICK_MIN_SPEED_PX_PER_MS) {
    return null;
  }
  return { vx: dx / dt, vy: dy / dt, speed };
}

/**
 * Returns `true` when the release motion qualifies as a fast flick rather than a settled drop.
 */
export function isDockDismissFlick(params: {
  trail: readonly PointerTrailSample[];
  releaseX: number;
  releaseY: number;
  releaseAt: number;
}): boolean {
  return computeDockFlickVelocity(params) !== null;
}

/**
 * Decides whether dropping a dragged dock should stay where it settled (`true`)
 * or launch along its flick trajectory (`false`).
 */
export function shouldKeepSummonedDockOnDrop(params: {
  trail: readonly PointerTrailSample[];
  releaseX: number;
  releaseY: number;
  releaseAt: number;
}): boolean {
  return computeDockFlickVelocity(params) === null;
}

/**
 * Ray-casts from the dock's release center along the flick velocity vector `(vx, vy)`
 * to find which viewport edge the path hits first, returning a DockAnchor flush against
 * that edge at the exact projected intersection coordinate.
 */
export function computeFlickEdgeAnchor(params: {
  centerX: number;
  centerY: number;
  vx: number;
  vy: number;
  vp: ViewportRect;
  horizontalSize: { width: number; height: number };
  verticalSize: { width: number; height: number };
  collapsed?: boolean;
}): DockAnchor {
  const { centerX, centerY, vx, vy, vp, horizontalSize, verticalSize, collapsed = false } = params;
  const { minX, maxX, minY, maxY } = getSafeBounds(vp);
  const safeW = Math.max(1, maxX - minX);
  const safeH = Math.max(1, maxY - minY);

  const horizH = Math.min(collapsed ? 52 : Math.max(48, horizontalSize.height), safeH);
  const vertW = Math.min(collapsed ? 52 : Math.max(48, verticalSize.width), safeW);

  const leftWall = minX + vertW / 2;
  const rightWall = maxX - vertW / 2;
  const topWall = minY + horizH / 2;
  const bottomWall = maxY - horizH / 2;

  const minWallX = Math.min(leftWall, rightWall);
  const maxWallX = Math.max(leftWall, rightWall);
  const minWallY = Math.min(topWall, bottomWall);
  const maxWallY = Math.max(topWall, bottomWall);

  const ox = Math.min(Math.max(centerX, minWallX), maxWallX);
  const oy = Math.min(Math.max(centerY, minWallY), maxWallY);

  const eps = 1e-6;
  const wallTol = 2;
  const candidates: Array<{ edge: DockEdge; t: number }> = [];

  if (vx < -eps) {
    const targetX = ox > minWallX + wallTol ? minWallX : minX;
    const t = (targetX - ox) / vx;
    if (t > 0) candidates.push({ edge: 'left', t });
  } else if (vx > eps) {
    const targetX = ox < maxWallX - wallTol ? maxWallX : maxX;
    const t = (targetX - ox) / vx;
    if (t > 0) candidates.push({ edge: 'right', t });
  }

  if (vy < -eps) {
    const targetY = oy > minWallY + wallTol ? minWallY : minY;
    const t = (targetY - oy) / vy;
    if (t > 0) candidates.push({ edge: 'top', t });
  } else if (vy > eps) {
    const targetY = oy < maxWallY - wallTol ? maxWallY : maxY;
    const t = (targetY - oy) / vy;
    if (t > 0) candidates.push({ edge: 'bottom', t });
  }

  if (candidates.length === 0) {
    return anchorFromDragCenter(ox, oy, vp, 'bottom', true);
  }

  let best = candidates[0];
  for (let i = 1; i < candidates.length; i++) {
    if (candidates[i].t < best.t) {
      best = candidates[i];
    }
  }

  const hitX = ox + vx * best.t;
  const hitY = oy + vy * best.t;
  const orientation = orientationForEdge(best.edge);

  let rx = Math.min(1, Math.max(0, (hitX - minX) / safeW));
  let ry = Math.min(1, Math.max(0, (hitY - minY) / safeH));

  if (best.edge === 'left') {
    rx = 0;
  } else if (best.edge === 'right') {
    rx = 1;
  } else if (best.edge === 'top') {
    ry = 0;
  } else {
    ry = 1;
  }

  return { rx, ry, edge: best.edge, orientation };
}

export const TRIPLE_TAP_MAX_GAP_MS = 380;
export const TRIPLE_TAP_MAX_SPAN_MS = 820;
export const TRIPLE_TAP_MAX_HOLD_MS = 260;
export const TRIPLE_TAP_MAX_MOVE_PX = 14;
export const TRIPLE_TAP_MAX_RADIUS_PX = 36;

export interface TripleTapState {
  completedTaps: number;
  firstDownAt: number;
  lastUpAt: number;
  originX: number;
  originY: number;
  pointerType: string;
  activePointerId: number | null;
  activeDownAt: number;
  activeDownX: number;
  activeDownY: number;
  rollbackOpIds: string[];
}

export function createTripleTapState(): TripleTapState {
  return {
    completedTaps: 0,
    firstDownAt: 0,
    lastUpAt: 0,
    originX: 0,
    originY: 0,
    pointerType: '',
    activePointerId: null,
    activeDownAt: 0,
    activeDownX: 0,
    activeDownY: 0,
    rollbackOpIds: [],
  };
}

export function resetTripleTapState(state: TripleTapState): void {
  state.completedTaps = 0;
  state.firstDownAt = 0;
  state.lastUpAt = 0;
  state.originX = 0;
  state.originY = 0;
  state.pointerType = '';
  state.activePointerId = null;
  state.activeDownAt = 0;
  state.activeDownX = 0;
  state.activeDownY = 0;
  state.rollbackOpIds = [];
}

/**
 * Advances the triple-click/triple-tap detector on `pointerdown`.
 * Returns `{ triggered: true, x, y, rollbackOpIds }` immediately on the 3rd rapid tap in place
 * so tap 3 never draws on the canvas and any accidental tap 1/2 marks can be rolled back.
 */
export function handleTripleTapDown(
  state: TripleTapState,
  params: {
    pointerId: number;
    pointerType: string;
    x: number;
    y: number;
    now: number;
  },
): { triggered: false } | { triggered: true; x: number; y: number; rollbackOpIds: string[] } {
  const { pointerId, pointerType, x, y, now } = params;
  const continuesSequence =
    state.completedTaps > 0 &&
    state.pointerType === pointerType &&
    now - state.lastUpAt <= TRIPLE_TAP_MAX_GAP_MS &&
    now - state.firstDownAt <= TRIPLE_TAP_MAX_SPAN_MS &&
    Math.hypot(x - state.originX, y - state.originY) <= TRIPLE_TAP_MAX_RADIUS_PX;

  if (!continuesSequence) {
    resetTripleTapState(state);
    state.firstDownAt = now;
    state.originX = x;
    state.originY = y;
    state.pointerType = pointerType;
    state.activePointerId = pointerId;
    state.activeDownAt = now;
    state.activeDownX = x;
    state.activeDownY = y;
    return { triggered: false };
  }

  if (state.completedTaps >= 2) {
    const rollbackOpIds = [...state.rollbackOpIds];
    resetTripleTapState(state);
    return { triggered: true, x, y, rollbackOpIds };
  }

  state.activePointerId = pointerId;
  state.activeDownAt = now;
  state.activeDownX = x;
  state.activeDownY = y;
  return { triggered: false };
}

/**
 * Records a DrawingOperation ID committed during an active candidate tap so it can be
 * rolled back cleanly if a 3rd tap turns the sequence into a dock-summon triple-click.
 */
export function recordTripleTapOp(state: TripleTapState, pointerId: number, opId: string): void {
  if (!opId || state.activePointerId !== pointerId) return;
  if (!state.rollbackOpIds.includes(opId)) {
    state.rollbackOpIds.push(opId);
  }
}

/**
 * Completes a candidate tap on `pointerup` (or resets on drag, hold, or cancel).
 */
export function handleTripleTapUp(
  state: TripleTapState,
  params: {
    pointerId: number;
    x: number;
    y: number;
    now: number;
    cancelled: boolean;
  },
): void {
  if (state.activePointerId !== params.pointerId) return;
  const holdMs = params.now - state.activeDownAt;
  const movePx = Math.hypot(params.x - state.activeDownX, params.y - state.activeDownY);
  state.activePointerId = null;
  if (params.cancelled || holdMs > TRIPLE_TAP_MAX_HOLD_MS || movePx > TRIPLE_TAP_MAX_MOVE_PX) {
    resetTripleTapState(state);
    return;
  }
  state.completedTaps += 1;
  state.lastUpAt = params.now;
}
