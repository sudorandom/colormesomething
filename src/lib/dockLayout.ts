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
 * Reads live viewport dimensions plus real iOS/iPadOS safe-area insets
 * (notch, status bar, Dynamic Island, home indicator) via computed CSS values.
 */
export function readViewportRect(): ViewportRect {
  if (typeof window === 'undefined') {
    return { width: 1024, height: 768, safeTop: 0, safeBottom: 0, safeLeft: 0, safeRight: 0 };
  }
  const width = window.innerWidth;
  const height = window.innerHeight;
  let safeTop = 0;
  let safeBottom = 0;
  let safeLeft = 0;
  let safeRight = 0;
  if (typeof document !== 'undefined' && document.body) {
    if (!safeInsetProbeEl || !safeInsetProbeEl.isConnected) {
      const probe = document.createElement('div');
      probe.setAttribute('aria-hidden', 'true');
      probe.style.cssText =
        'position:fixed;top:0;left:0;width:0;height:0;visibility:hidden;pointer-events:none;' +
        'padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px);' +
        'padding-left:env(safe-area-inset-left,0px);padding-right:env(safe-area-inset-right,0px);';
      document.body.appendChild(probe);
      safeInsetProbeEl = probe;
    }
    const cs = window.getComputedStyle(safeInsetProbeEl);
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

/**
 * Determines the dock edge & orientation while dragging.
 * - Same-orientation inversion (left <-> right when vertical, top <-> bottom when horizontal)
 *   happens immediately whenever the bar touches the opposite edge (no room on the outside).
 * - Cross-orientation flip (horizontal <-> vertical) triggers when the bar's edge is pushed
 *   firmly into that side of the viewport (accumulated wall pressure >= DOCK_EDGE_FLIP_PRESSURE_PX)
 *   even if the pointer is far from the wall (e.g. holding the opposite handle), OR when the
 *   pointer itself presses into the edge bezel.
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
): DockEdge {
  const { minX, maxX, minY, maxY } = getSafeBounds(vp);
  const clampedRight = clampedLeft + width;
  const clampedBottom = clampedTop + height;
  const currentOrientation = orientationForEdge(currentEdge);

  const dLeft = Math.max(0, pointerX - minX);
  const dRight = Math.max(0, maxX - pointerX);
  const dTop = Math.max(0, pointerY - minY);
  const dBottom = Math.max(0, maxY - pointerY);

  const touchTol = 2;
  const touchLeft = clampedLeft <= minX + touchTol;
  const touchRight = clampedRight >= maxX - touchTol;
  const touchTop = clampedTop <= minY + touchTol;
  const touchBottom = clampedBottom >= maxY - touchTol;

  const hasPressureData = edgePressure !== undefined;
  const pushLeft = edgePressure?.left ?? 0;
  const pushRight = edgePressure?.right ?? 0;
  const pushTop = edgePressure?.top ?? 0;
  const pushBottom = edgePressure?.bottom ?? 0;

  // Edge band narrower than the 66px bar thickness so bezel presses feel crisp without corner oscillation
  const flipZone = 42;
  const bezelZone = 16;
  const cornerHysteresis = 16;

  if (currentOrientation === 'horizontal') {
    const dCurAxis = Math.min(dTop, dBottom);
    const curAxisPush = Math.max(pushTop, pushBottom);
    const pressureFlipLeft =
      touchLeft && pushLeft >= DOCK_EDGE_FLIP_PRESSURE_PX && pushLeft > curAxisPush;
    const pressureFlipRight =
      touchRight && pushRight >= DOCK_EDGE_FLIP_PRESSURE_PX && pushRight > curAxisPush;
    const pointerFlipLeft =
      touchLeft &&
      dLeft + cornerHysteresis < dCurAxis &&
      (hasPressureData
        ? dLeft <= bezelZone && pushLeft >= DOCK_BEZEL_MIN_PUSH_PX && pushLeft > curAxisPush
        : dLeft <= flipZone);
    const pointerFlipRight =
      touchRight &&
      dRight + cornerHysteresis < dCurAxis &&
      (hasPressureData
        ? dRight <= bezelZone && pushRight >= DOCK_BEZEL_MIN_PUSH_PX && pushRight > curAxisPush
        : dRight <= flipZone);

    const canFlipLeft = pressureFlipLeft || pointerFlipLeft;
    const canFlipRight = pressureFlipRight || pointerFlipRight;
    if (canFlipLeft && canFlipRight) {
      if (pushLeft !== pushRight) return pushLeft > pushRight ? 'left' : 'right';
      return dLeft <= dRight ? 'left' : 'right';
    }
    if (canFlipLeft) return 'left';
    if (canFlipRight) return 'right';

    // Invert top <-> bottom whenever there is only room on the other side
    const invertMargin = 16;
    if (clampedTop - minY <= invertMargin && maxY - clampedBottom > invertMargin) return 'top';
    if (maxY - clampedBottom <= invertMargin && clampedTop - minY > invertMargin) return 'bottom';
    return currentEdge;
  }

  // Currently vertical
  const dCurAxis = Math.min(dLeft, dRight);
  const curAxisPush = Math.max(pushLeft, pushRight);
  const pressureFlipTop =
    touchTop && pushTop >= DOCK_EDGE_FLIP_PRESSURE_PX && pushTop > curAxisPush;
  const pressureFlipBottom =
    touchBottom && pushBottom >= DOCK_EDGE_FLIP_PRESSURE_PX && pushBottom > curAxisPush;
  const pointerFlipTop =
    touchTop &&
    dTop + cornerHysteresis < dCurAxis &&
    (hasPressureData
      ? dTop <= bezelZone && pushTop >= DOCK_BEZEL_MIN_PUSH_PX && pushTop > curAxisPush
      : dTop <= flipZone);
  const pointerFlipBottom =
    touchBottom &&
    dBottom + cornerHysteresis < dCurAxis &&
    (hasPressureData
      ? dBottom <= bezelZone && pushBottom >= DOCK_BEZEL_MIN_PUSH_PX && pushBottom > curAxisPush
      : dBottom <= flipZone);

  const canFlipTop = pressureFlipTop || pointerFlipTop;
  const canFlipBottom = pressureFlipBottom || pointerFlipBottom;
  if (canFlipTop && canFlipBottom) {
    if (pushTop !== pushBottom) return pushTop > pushBottom ? 'top' : 'bottom';
    return dTop <= dBottom ? 'top' : 'bottom';
  }
  if (canFlipTop) return 'top';
  if (canFlipBottom) return 'bottom';

  // Invert left <-> right whenever there is only room on the other side
  const invertMargin = 16;
  if (clampedLeft - minX <= invertMargin && maxX - clampedRight > invertMargin) return 'left';
  if (maxX - clampedRight <= invertMargin && clampedLeft - minX > invertMargin) return 'right';
  return currentEdge;
}

/**
 * Determines whether a dragged point is touching a viewport edge
 * to orient the dock vertically (left/right) or horizontally (top/bottom).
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

  const zoneX = Math.min(54, safeW * 0.1);
  const zoneY = Math.min(54, safeH * 0.1);

  const dLeft = Math.max(0, centerX - minX);
  const dRight = Math.max(0, maxX - centerX);
  const dTop = Math.max(0, centerY - minY);
  const dBottom = Math.max(0, maxY - centerY);

  const candidates: Array<{ edge: DockEdge; dist: number; inZone: boolean }> = [
    { edge: 'left', dist: dLeft, inZone: dLeft <= zoneX },
    { edge: 'right', dist: dRight, inZone: dRight <= zoneX },
    { edge: 'top', dist: dTop, inZone: dTop <= zoneY },
    { edge: 'bottom', dist: dBottom, inZone: dBottom <= zoneY },
  ];

  const matching = candidates.filter((c) => c.inZone).sort((a, b) => a.dist - b.dist);
  if (matching.length > 0) {
    return matching[0].edge;
  }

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
