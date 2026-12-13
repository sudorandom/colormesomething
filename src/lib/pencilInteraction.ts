import { clamp } from './color';

/**
 * Contact dimension (CSS px) above which a touch pointer is treated as a resting palm/wrist
 * rather than an intentional fingertip.
 */
export const PALM_CONTACT_PX = 56;

/**
 * Fallback palm threshold when Apple Pencil Only mode is OFF (preserves generous multi-finger pinch).
 */
export const RELAXED_PALM_CONTACT_PX = 96;

/**
 * Grace window (ms) after an Apple Pencil lifts during which resting/shifting wrist touches
 * on the canvas or controls remain suppressed.
 */
export const PEN_LOCKOUT_MS = 180;

/**
 * Minimum finger travel (CSS px) before single-finger touch panning starts in Apple Pencil Only mode.
 * Small enough for immediate, resistance-free panning while ignoring tiny tap/wrist micro-jitter.
 */
export const TOUCH_PAN_DEADZONE_PX = 5;

/**
 * Maximum pen tip travel (CSS px) during a tap on a button to still count as an intentional tap.
 */
export const PEN_TAP_MAX_MOVE_PX = 14;

/**
 * Tighter tap travel threshold for draggable buttons (e.g. minimized floating dock bubble).
 */
export const PEN_DRAGGABLE_TAP_MAX_MOVE_PX = 6;

/**
 * Duration (ms) to suppress a duplicate browser-native `click` after synthesizing a pen tap click.
 */
export const PEN_CLICK_SUPPRESS_MS = 450;

/**
 * Duration (ms) to hold still on a single canvas spot before switching to the eyedropper loupe.
 */
export const HOLD_EYEDROPPER_MS = 900;

/**
 * Maximum pointer displacement (CSS px) from the initial press spot before hold-eyedropper cancels.
 */
export const HOLD_EYEDROPPER_MOVE_TOL_PX = 6;

/**
 * Maximum cumulative pointer travel (CSS px) during a hold before hold-eyedropper cancels
 * (prevents tight small-area shading or circular scribbling from triggering the eyedropper).
 */
export const HOLD_EYEDROPPER_MAX_TRAVEL_PX = 10;

export interface HoldEyedropperStartCheck {
  pointerType: string;
  button: number;
  insideTarget: boolean;
  eyedropperActive: boolean;
  renderActive?: boolean;
  spacePressed?: boolean;
  shiftPressed?: boolean;
}

/**
 * Determines whether a pointerdown may arm the press-and-hold eyedropper timer.
 * Supports single-finger touch, primary mouse button, and stylus tip contact.
 */
export function canStartHoldEyedropper(input: HoldEyedropperStartCheck): boolean {
  if (!input.insideTarget || input.eyedropperActive || input.renderActive || input.spacePressed) {
    return false;
  }
  if (input.pointerType === 'touch') return true;
  if (input.pointerType === 'mouse') {
    return input.button === 0 && !input.shiftPressed;
  }
  if (input.pointerType === 'pen') {
    return (input.button === 0 || input.button === -1) && !input.shiftPressed;
  }
  return false;
}

/**
 * Checks whether a pointer has remained close enough to its initial press spot to still trigger
 * the press-and-hold eyedropper.
 */
export function isWithinHoldEyedropperTolerance(
  startX: number,
  startY: number,
  currentX: number,
  currentY: number,
  tolerancePx = HOLD_EYEDROPPER_MOVE_TOL_PX,
): boolean {
  return Math.hypot(currentX - startX, currentY - startY) <= tolerancePx;
}

export function isPalmLikeTouch(
  pointerType: string,
  width: number,
  height: number,
  thresholdPx = PALM_CONTACT_PX,
): boolean {
  return pointerType === 'touch' && (width > thresholdPx || height > thresholdPx);
}

export interface ControlTouchCheck {
  pencilOnly: boolean;
  pointerType: string;
  width: number;
  height: number;
  penActive: boolean;
  lastPenUpAt: number;
  now: number;
}

/**
 * Determines whether a touch pointer targeting a UI control (dock drag, swatch hold, slider, color pad)
 * should be ignored to prevent resting-wrist interference.
 */
export function shouldIgnoreControlTouch(input: ControlTouchCheck): boolean {
  if (input.pointerType !== 'touch') return false;
  if (input.penActive) return true;
  // Use relaxed palm threshold on UI controls so thumbs/angled fingertips dragging the dock or
  // sliders on iPadOS (often 55-80px contact width) still work reliably while palms are rejected.
  if (isPalmLikeTouch(input.pointerType, input.width, input.height, RELAXED_PALM_CONTACT_PX)) {
    return true;
  }
  if (input.pencilOnly && input.lastPenUpAt > 0 && input.now - input.lastPenUpAt < PEN_LOCKOUT_MS) {
    return true;
  }
  return false;
}

/**
 * Determines whether a new pointerdown on a UI control (color pad, hue bar, slider, dock drag)
 * should take over from an existing tracked pointer.
 * - A fresh stylus (`pen`) pointerdown always replaces any previous pointer (including a stale pen ID
 *   left behind if iPadOS dropped capture without firing pointerup/pointercancel).
 * - A primary touch (`isPrimary: true`) pointerdown replaces a stale touch pointer, since no other
 *   finger is physically touching the screen.
 */
export function shouldTakeControlPointer(
  current: { id: number; type: string } | null,
  incoming: { id: number; type: string; isPrimary?: boolean },
): boolean {
  if (!current || current.id === incoming.id) return true;
  if (incoming.type === 'pen') return true;
  if (incoming.type === 'touch' && incoming.isPrimary === true && current.type === 'touch') {
    return true;
  }
  return false;
}

export interface CanvasTouchCheck {
  pencilOnly: boolean;
  controlsOpen: boolean;
  eyedropperActive: boolean;
  penActive: boolean;
  lastPenUpAt: number;
  now: number;
  width: number;
  height: number;
  activeTouchCount: number;
}

/**
 * Determines whether a touch pointer landing on the drawing canvas must be dropped outright
 * (not even tracked for multi-touch pinch-to-zoom).
 * Uses RELAXED_PALM_CONTACT_PX (96px) in both modes because thumbs and angled fingertips on
 * iPadOS frequently report 55-85px contact diameters, while flat palms exceed 96px.
 */
export function shouldDropCanvasTouch(input: CanvasTouchCheck): boolean {
  if (input.penActive) return true;
  if (input.pencilOnly && input.eyedropperActive) return true;
  if (
    input.activeTouchCount === 0 &&
    isPalmLikeTouch('touch', input.width, input.height, RELAXED_PALM_CONTACT_PX)
  ) {
    return true;
  }
  return false;
}

/**
 * Determines whether a touch pointer landing on the drawing canvas should be blocked from
 * starting a single-finger gesture (pan/fill/stroke).
 * Keeps Apple Pencil Only mode immune to resting wrists while drawing, sampling colors,
 * or adjusting controls in open popovers, without breaking intentional finger pan/zoom.
 */
export function shouldSuppressCanvasTouch(input: CanvasTouchCheck): boolean {
  if (shouldDropCanvasTouch(input)) return true;

  if (input.pencilOnly) {
    if (input.controlsOpen) return true;
    if (input.lastPenUpAt > 0 && input.now - input.lastPenUpAt < PEN_LOCKOUT_MS) {
      return true;
    }
  }

  return false;
}

export interface OutsidePopoverDismissCheck {
  pencilOnly: boolean;
  pointerType: string;
  width: number;
  height: number;
  penActive: boolean;
}

/**
 * Determines whether a pointerdown on the canvas/background outside popovers should close
 * open popovers (Color Picker, Tool Options, Trace Guide, Overflow Menu).
 */
export function shouldDismissPopoversOnOutsidePointerDown(
  input: OutsidePopoverDismissCheck,
): boolean {
  if (input.pointerType !== 'touch') return true;
  if (input.pencilOnly) return false;
  if (input.penActive) return false;
  if (isPalmLikeTouch(input.pointerType, input.width, input.height)) return false;
  return true;
}

export interface RangeMappingInput {
  clientX: number;
  rectLeft: number;
  rectWidth: number;
  min: number;
  max: number;
  step: number;
  thumbRadiusPx?: number;
}

function decimalsForStep(step: number): number {
  if (!Number.isFinite(step) || step <= 0) return 0;
  const text = String(step);
  const dot = text.indexOf('.');
  return dot >= 0 ? text.length - dot - 1 : 0;
}

/**
 * Maps a pointer's horizontal position along a slider track to a clamped, step-snapped value.
 */
export function computeRangeValueFromClientX(input: RangeMappingInput): number {
  const { clientX, rectLeft, rectWidth, min, max, step, thumbRadiusPx = 0 } = input;
  if (max <= min) return min;
  const usableWidth = rectWidth > thumbRadiusPx * 2 ? rectWidth - thumbRadiusPx * 2 : rectWidth;
  const startX = rectWidth > thumbRadiusPx * 2 ? rectLeft + thumbRadiusPx : rectLeft;
  const ratio = usableWidth > 0 ? clamp((clientX - startX) / usableWidth, 0, 1) : 0;
  const raw = min + ratio * (max - min);
  if (step <= 0) return clamp(raw, min, max);
  const snapped = min + Math.round((raw - min) / step) * step;
  const clamped = clamp(snapped, min, max);
  const decimals = decimalsForStep(step);
  return decimals > 0 ? Number(clamped.toFixed(decimals)) : Math.round(clamped);
}

type PenDownListener = () => void;

interface PendingPenTap {
  pointerId: number;
  button: HTMLButtonElement;
  startX: number;
  startY: number;
  maxMove: number;
  moved: boolean;
}

interface PendingPenInputFocus {
  pointerId: number;
  input: HTMLInputElement;
  startX: number;
  startY: number;
  moved: boolean;
}

interface SuppressedTrustedClick {
  button: HTMLButtonElement;
  clientX: number;
  clientY: number;
  until: number;
}

/**
 * Global coordinator for Apple Pencil / stylus activity across the entire viewport.
 *
 * Solves two iPadOS Safari / WKWebView issues when a wrist rests on the canvas:
 * 1. Immediately notifies the canvas whenever a pen touches ANY control (dock, popovers, header),
 *    cancelling any resting-wrist pan/pinch/gesture in progress.
 * 2. Synthesizes reliable button activation on pen `pointerup` when WebKit suppresses native `click`
 *    because a resting wrist touch is simultaneously active elsewhere on screen, while swallowing
 *    any duplicate native `click` to prevent double-triggering.
 */
export class PenInteractionCoordinator {
  private activePenIds = new Set<number>();
  private lastPenUpAt = 0;
  private lastPenEventAt = 0;
  private penDownListeners = new Set<PenDownListener>();
  private installedCount = 0;
  private pendingTap: PendingPenTap | null = null;
  private pendingInputFocus: PendingPenInputFocus | null = null;
  private suppressedClick: SuppressedTrustedClick | null = null;

  isPenActive(): boolean {
    if (this.activePenIds.size === 0) return false;
    // Defensive self-healing: if iPadOS drops a pen pointerup/pointercancel near a system edge,
    // never leave finger controls permanently locked out once the pen has gone silent.
    if (this.lastPenEventAt > 0 && performance.now() - this.lastPenEventAt > 1500) {
      this.activePenIds.clear();
      return false;
    }
    return true;
  }

  getLastPenUpAt(): number {
    return this.lastPenUpAt;
  }

  subscribePenDown(listener: PenDownListener): () => void {
    this.penDownListeners.add(listener);
    return () => {
      this.penDownListeners.delete(listener);
    };
  }

  install(targetWindow: Window = window): () => void {
    this.installedCount += 1;
    if (this.installedCount === 1) {
      targetWindow.addEventListener('pointerdown', this.onPointerDownCapture, { capture: true });
      targetWindow.addEventListener('pointermove', this.onPointerMoveCapture, { capture: true });
      targetWindow.addEventListener('pointerup', this.onPointerUpCapture, { capture: true });
      targetWindow.addEventListener('pointercancel', this.onPointerCancelCapture, { capture: true });
      targetWindow.addEventListener('pointerup', this.onPointerUpBubble, { capture: false });
      targetWindow.addEventListener('click', this.onClickCapture, { capture: true });
      targetWindow.addEventListener('blur', this.onWindowBlur);
      targetWindow.addEventListener('pagehide', this.onWindowBlur);
      targetWindow.addEventListener('colormesomething:applifecycle', this.onNativeLifecycle);
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', this.onVisibilityChange);
      }
    }

    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.installedCount = Math.max(0, this.installedCount - 1);
      if (this.installedCount === 0) {
        targetWindow.removeEventListener('pointerdown', this.onPointerDownCapture, { capture: true });
        targetWindow.removeEventListener('pointermove', this.onPointerMoveCapture, { capture: true });
        targetWindow.removeEventListener('pointerup', this.onPointerUpCapture, { capture: true });
        targetWindow.removeEventListener('pointercancel', this.onPointerCancelCapture, {
          capture: true,
        });
        targetWindow.removeEventListener('pointerup', this.onPointerUpBubble, { capture: false });
        targetWindow.removeEventListener('click', this.onClickCapture, { capture: true });
        targetWindow.removeEventListener('blur', this.onWindowBlur);
        targetWindow.removeEventListener('pagehide', this.onWindowBlur);
        targetWindow.removeEventListener('colormesomething:applifecycle', this.onNativeLifecycle);
        if (typeof document !== 'undefined') {
          document.removeEventListener('visibilitychange', this.onVisibilityChange);
        }
        this.resetState();
      }
    };
  }

  private resetState(): void {
    this.activePenIds.clear();
    this.pendingTap = null;
    this.pendingInputFocus = null;
    this.suppressedClick = null;
  }

  private notifyPenDown(): void {
    for (const listener of this.penDownListeners) {
      listener();
    }
  }

  private readonly onPointerDownCapture = (e: PointerEvent): void => {
    if (e.pointerType !== 'touch') {
      this.suppressedClick = null;
    }
    if (e.pointerType !== 'pen') return;
    if (e.button !== 0 && e.button !== -1) return;

    this.activePenIds.add(e.pointerId);
    this.lastPenEventAt = performance.now();
    this.notifyPenDown();

    const target = e.target;
    if (!(target instanceof Element)) return;

    const button = target.closest('button');
    if (button instanceof HTMLButtonElement && !button.disabled && !button.closest('[data-pen-tap="ignore"]')) {
      const maxMove = button.hasAttribute('data-pen-draggable')
        ? PEN_DRAGGABLE_TAP_MAX_MOVE_PX
        : PEN_TAP_MAX_MOVE_PX;
      this.pendingTap = {
        pointerId: e.pointerId,
        button,
        startX: e.clientX,
        startY: e.clientY,
        maxMove,
        moved: false,
      };
      this.pendingInputFocus = null;
      return;
    }

    if (target instanceof HTMLInputElement && target.type === 'text' && !target.disabled) {
      this.pendingInputFocus = {
        pointerId: e.pointerId,
        input: target,
        startX: e.clientX,
        startY: e.clientY,
        moved: false,
      };
      this.pendingTap = null;
    }
  };

  private readonly onPointerMoveCapture = (e: PointerEvent): void => {
    if (e.pointerType !== 'pen') return;
    if (e.buttons !== 0 && this.activePenIds.has(e.pointerId)) {
      this.lastPenEventAt = performance.now();
    }

    // Guard against missed pointerup on iPadOS if Apple Pencil hover reports buttons === 0
    if (e.buttons === 0 && this.activePenIds.has(e.pointerId)) {
      this.activePenIds.delete(e.pointerId);
      this.lastPenUpAt = performance.now();
    }

    if (this.pendingTap && this.pendingTap.pointerId === e.pointerId) {
      if (
        Math.hypot(e.clientX - this.pendingTap.startX, e.clientY - this.pendingTap.startY) >
        this.pendingTap.maxMove
      ) {
        this.pendingTap.moved = true;
      }
    }

    if (this.pendingInputFocus && this.pendingInputFocus.pointerId === e.pointerId) {
      if (
        Math.hypot(
          e.clientX - this.pendingInputFocus.startX,
          e.clientY - this.pendingInputFocus.startY,
        ) > PEN_TAP_MAX_MOVE_PX
      ) {
        this.pendingInputFocus.moved = true;
      }
    }
  };

  private readonly onPointerUpCapture = (e: PointerEvent): void => {
    if (e.pointerType !== 'pen') return;
    // Always release active pen tracking in capture phase so stopPropagation() or unmounted
    // popover children can never leave isPenActive() stuck true and block finger controls.
    if (this.activePenIds.delete(e.pointerId)) {
      this.lastPenUpAt = performance.now();
    }
  };

  private readonly onPointerCancelCapture = (e: PointerEvent): void => {
    if (e.pointerType !== 'pen') return;
    if (this.activePenIds.delete(e.pointerId)) {
      this.lastPenUpAt = performance.now();
    }
    if (this.pendingTap && this.pendingTap.pointerId === e.pointerId) {
      this.pendingTap = null;
    }
    if (this.pendingInputFocus && this.pendingInputFocus.pointerId === e.pointerId) {
      this.pendingInputFocus = null;
    }
  };

  private readonly onPointerUpBubble = (e: PointerEvent): void => {
    if (e.pointerType !== 'pen') return;
    if (this.activePenIds.delete(e.pointerId)) {
      this.lastPenUpAt = performance.now();
    }

    const tap = this.pendingTap;
    if (tap && tap.pointerId === e.pointerId) {
      this.pendingTap = null;
      const moveDist = Math.hypot(e.clientX - tap.startX, e.clientY - tap.startY);
      if (!tap.moved && moveDist <= tap.maxMove && tap.button.isConnected && !tap.button.disabled) {
        const rect = tap.button.getBoundingClientRect();
        const slop = 14;
        const withinButton =
          rect.width > 0 &&
          rect.height > 0 &&
          e.clientX >= rect.left - slop &&
          e.clientX <= rect.right + slop &&
          e.clientY >= rect.top - slop &&
          e.clientY <= rect.bottom + slop;
        if (withinButton) {
          const suppressRecord = {
            button: tap.button,
            clientX: e.clientX,
            clientY: e.clientY,
            until: performance.now() + PEN_CLICK_SUPPRESS_MS,
          };
          this.suppressedClick = suppressRecord;
          try {
            tap.button.click();
          } finally {
            // Re-arm after click() returns so blocking modal dialogs (e.g. window.confirm)
            // or a blur event fired during confirm() cannot let the queued native click double-fire.
            suppressRecord.until = performance.now() + PEN_CLICK_SUPPRESS_MS;
            this.suppressedClick = suppressRecord;
          }
        }
      }
    }

    const inp = this.pendingInputFocus;
    if (inp && inp.pointerId === e.pointerId) {
      this.pendingInputFocus = null;
      const moveDist = Math.hypot(e.clientX - inp.startX, e.clientY - inp.startY);
      if (!inp.moved && moveDist <= PEN_TAP_MAX_MOVE_PX && inp.input.isConnected && !inp.input.disabled) {
        inp.input.focus();
      }
    }
  };

  private readonly onClickCapture = (e: MouseEvent): void => {
    if (!e.isTrusted) return;
    const suppressed = this.suppressedClick;
    if (!suppressed) return;

    if (performance.now() > suppressed.until) {
      this.suppressedClick = null;
      return;
    }

    const matchesConnectedButton =
      suppressed.button.isConnected &&
      e.target instanceof Node &&
      suppressed.button.contains(e.target);
    const matchesUnmountedPoint =
      !suppressed.button.isConnected &&
      Math.hypot(e.clientX - suppressed.clientX, e.clientY - suppressed.clientY) <= 18;

    if (matchesConnectedButton || matchesUnmountedPoint) {
      this.suppressedClick = null;
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  };

  private readonly onWindowBlur = (): void => {
    this.resetState();
  };

  private readonly onVisibilityChange = (): void => {
    if (typeof document !== 'undefined' && document.hidden) {
      this.resetState();
    }
  };

  private readonly onNativeLifecycle = (e: Event): void => {
    const detail = (e as CustomEvent<{ state?: string }>).detail;
    if (detail?.state === 'background') {
      this.resetState();
    }
  };
}

export const penInteraction = new PenInteractionCoordinator();

export const PENCIL_PRESSURE_HALF_POINT = 0.22;
export const PENCIL_TILT_DEADZONE_DEG = 42;
export const PENCIL_TILT_SPAN_DEG = 30;

/**
 * Maps raw Apple Pencil WebKit force (normalized against maximumPossibleForce, so normal
 * comfortable writing sits around 0.20..0.30) onto the same 0.65 baseline used by touch/mouse,
 * while preserving razor-fine feather strokes near 0 and full firm-press swell up to 1.0.
 */
export function mapPenPressure(rawPressure: number): number {
  if (!Number.isFinite(rawPressure) || rawPressure <= 0) return 0.65;
  const clamped = clamp(rawPressure, 0.01, 1);
  const mapped = ((1 + PENCIL_PRESSURE_HALF_POINT) * clamped) / (clamped + PENCIL_PRESSURE_HALF_POINT);
  return clamp(mapped, 0.08, 1);
}

/**
 * Computes normalized stylus tilt magnitude in [0, 1] and barrel azimuth angle (radians in
 * canvas coordinates, compensating for viewport rotation) from WebKit tiltX / tiltY degrees.
 * Normal writing angles (up to ~42 deg off vertical) stay at tilt = 0 so tip width matches
 * touch/mouse; deliberately laying the pencil flatter (42..72 deg) ramps into side-shading.
 */
export function computePenTiltAndAzimuth(
  tiltX: number,
  tiltY: number,
  viewRotationRad = 0,
): { tilt: number; azimuthRad: number | null } {
  const tx = Number.isFinite(tiltX) ? tiltX : 0;
  const ty = Number.isFinite(tiltY) ? tiltY : 0;
  const tiltMag = Math.hypot(tx, ty);
  const tilt = clamp((tiltMag - PENCIL_TILT_DEADZONE_DEG) / PENCIL_TILT_SPAN_DEG, 0, 1);
  if (tiltMag < 8) {
    return { tilt, azimuthRad: null };
  }
  const screenAzimuth = Math.atan2(ty, tx);
  return { tilt, azimuthRad: screenAzimuth - viewRotationRad };
}

export const PENCIL_ONLY_STORAGE_KEY = 'cms.pencilOnly.v1';

export type NativePencilAction =
  | 'switchEraser'
  | 'switchPrevious'
  | 'showColorPalette'
  | 'showInkAttributes'
  | 'showContextualPalette';

export function readStoredPencilOnlyPreference(): boolean | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(PENCIL_ONLY_STORAGE_KEY);
    if (raw === '1' || raw === 'true') return true;
    if (raw === '0' || raw === 'false') return false;
    return null;
  } catch {
    return null;
  }
}

export function writeStoredPencilOnlyPreference(enabled: boolean): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(PENCIL_ONLY_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // Ignore storage quota / privacy failures
  }
}

export interface NativePencilActionState<TTool extends string> {
  action: NativePencilAction;
  activeTool: TTool;
  previousTool: TTool;
  previousNonEraserTool: TTool;
  dockCollapsed: boolean;
  colorPickerOpen: boolean;
  toolOptionsOpen: boolean;
}

export type NativePencilActionEffect<TTool extends string> =
  | { type: 'selectTool'; tool: TTool }
  | { type: 'toggleColorPicker' }
  | { type: 'toggleToolOptions' }
  | { type: 'closePopovers' }
  | { type: 'expandAndOpenColorPicker' };

/**
 * Maps an iPadOS UIPencilInteraction action (double-tap or squeeze) and current UI state
 * into a deterministic app command.
 */
export function resolveNativePencilAction<TTool extends string>(
  state: NativePencilActionState<TTool>,
): NativePencilActionEffect<TTool> {
  switch (state.action) {
    case 'switchEraser':
      return {
        type: 'selectTool',
        tool: (state.activeTool === 'eraser' ? state.previousNonEraserTool : 'eraser') as TTool,
      };
    case 'switchPrevious':
      return {
        type: 'selectTool',
        tool:
          state.previousTool !== state.activeTool
            ? state.previousTool
            : ((state.activeTool === 'eraser' ? state.previousNonEraserTool : 'eraser') as TTool),
      };
    case 'showColorPalette':
      return state.dockCollapsed ? { type: 'expandAndOpenColorPicker' } : { type: 'toggleColorPicker' };
    case 'showInkAttributes':
      return state.activeTool === 'fill'
        ? { type: 'toggleColorPicker' }
        : { type: 'toggleToolOptions' };
    case 'showContextualPalette':
      if (state.dockCollapsed) return { type: 'expandAndOpenColorPicker' };
      if (state.colorPickerOpen || state.toolOptionsOpen) return { type: 'closePopovers' };
      return state.activeTool === 'fill'
        ? { type: 'toggleColorPicker' }
        : { type: 'toggleToolOptions' };
  }
}
