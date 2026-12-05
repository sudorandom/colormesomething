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
 * Determines whether the dragged action bar itself has touched a viewport side
 * to switch orientation (horizontal <-> vertical) or edge alignment.
 * The bar must actually touch the side before flipping, and compares wall
 * penetration depth so corners never ping-pong between orientations.
 */
export function detectDockEdgeForRect(
  rawLeft: number,
  rawTop: number,
  width: number,
  height: number,
  vp: ViewportRect,
  currentEdge: DockEdge,
): DockEdge {
  const { minX, maxX, minY, maxY } = getSafeBounds(vp);
  const rawRight = rawLeft + width;
  const rawBottom = rawTop + height;

  // Bar visually touches the side once pushed past the safe inset toward the screen border
  const sideTouchThreshold = 8;
  const topTouchThreshold = 4;

  const overLeft = minX - rawLeft;
  const overRight = rawRight - maxX;
  const overTop = minY - rawTop;
  const overBottom = rawBottom - maxY;

  const currentOrientation = orientationForEdge(currentEdge);

  const candidates: Array<{ edge: DockEdge; over: number }> = [];
  if (overLeft >= sideTouchThreshold) {
    candidates.push({ edge: 'left', over: overLeft });
  }
  if (overRight >= sideTouchThreshold) {
    candidates.push({ edge: 'right', over: overRight });
  }
  if (overTop >= topTouchThreshold) {
    candidates.push({ edge: 'top', over: overTop });
  }
  if (overBottom >= sideTouchThreshold) {
    candidates.push({ edge: 'bottom', over: overBottom });
  }

  if (candidates.length === 0) {
    return currentEdge;
  }

  // Prefer the edge being pushed hardest; on exact tie keep current orientation to prevent flicker
  candidates.sort((a, b) => {
    if (Math.abs(b.over - a.over) > 1) return b.over - a.over;
    const aSame = orientationForEdge(a.edge) === currentOrientation ? 1 : 0;
    const bSame = orientationForEdge(b.edge) === currentOrientation ? 1 : 0;
    return bSame - aSame;
  });

  return candidates[0].edge;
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
