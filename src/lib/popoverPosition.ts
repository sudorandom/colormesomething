import type { ViewportRect } from './dockLayout';
import type { PopoverAnchor } from './nativeBridge';

export interface AnchoredPopoverLayout {
  left: number;
  top: number;
  width: number;
  transformOrigin: string;
}

/**
 * Places a floating popover close to `anchor` (cursor or trigger element), opening
 * to the right and below when there is room, and flipping left or above before clamping
 * to viewport safe-area bounds.
 */
export function computeAnchoredPopoverPosition(params: {
  anchor: PopoverAnchor;
  preferredWidth: number;
  minWidth?: number;
  height: number;
  viewport: ViewportRect;
  margin?: number;
  offsetX?: number;
  offsetY?: number;
}): AnchoredPopoverLayout {
  const margin = params.margin ?? 12;
  const offsetX = params.offsetX ?? 10;
  const offsetY = params.offsetY ?? 10;
  const safeLeft = params.viewport.safeLeft ?? 0;
  const safeRight = params.viewport.safeRight ?? 0;
  const safeTop = params.viewport.safeTop ?? 0;
  const safeBottom = params.viewport.safeBottom ?? 0;

  const minLeft = margin + safeLeft;
  const maxRight = Math.max(minLeft + 160, params.viewport.width - margin - safeRight);
  const availableWidth = Math.max(160, maxRight - minLeft);
  const floorWidth = Math.min(params.minWidth ?? 220, availableWidth);
  const width = Math.round(Math.min(params.preferredWidth, Math.max(floorWidth, availableWidth)));
  const maxLeft = Math.max(minLeft, maxRight - width);

  const rightLeft = params.anchor.x + offsetX;
  const leftLeft = params.anchor.x - width - offsetX;
  let left: number;
  let originX: 'left' | 'right';

  if (rightLeft >= minLeft && rightLeft + width <= maxRight) {
    left = rightLeft;
    originX = 'left';
  } else if (leftLeft >= minLeft && leftLeft + width <= maxRight) {
    left = leftLeft;
    originX = 'right';
  } else {
    const centered = params.anchor.x - width / 2;
    left = Math.min(Math.max(centered, minLeft), maxLeft);
    originX = params.anchor.x <= left + width / 2 ? 'left' : 'right';
  }

  const minTop = margin + safeTop;
  const maxBottom = Math.max(minTop + 120, params.viewport.height - margin - safeBottom);
  const maxTop = Math.max(minTop, maxBottom - params.height);

  const belowTop = params.anchor.y + offsetY;
  const aboveTop = params.anchor.y - params.height - offsetY;
  let top: number;
  let originY: 'top' | 'bottom';

  if (belowTop >= minTop && belowTop + params.height <= maxBottom) {
    top = belowTop;
    originY = 'top';
  } else if (aboveTop >= minTop && aboveTop + params.height <= maxBottom) {
    top = aboveTop;
    originY = 'bottom';
  } else if (params.anchor.y - minTop > maxBottom - params.anchor.y) {
    top = Math.min(Math.max(aboveTop, minTop), maxTop);
    originY = 'bottom';
  } else {
    top = Math.min(Math.max(belowTop, minTop), maxTop);
    originY = 'top';
  }

  return {
    left: Math.round(left),
    top: Math.round(top),
    width,
    transformOrigin: `${originY} ${originX}`,
  };
}
