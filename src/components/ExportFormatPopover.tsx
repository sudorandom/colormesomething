import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FileDown, Image, Layers, Spline, X } from 'lucide-react';
import { readViewportRect } from '../lib/dockLayout';
import { useI18n, type MessageKey } from '../lib/i18n';
import { getElementAnchor, type PopoverAnchor } from '../lib/nativeBridge';
import { penInteraction, shouldIgnoreControlTouch } from '../lib/pencilInteraction';
import { computeAnchoredPopoverPosition } from '../lib/popoverPosition';

export type ExportFormat = 'png-editable' | 'png-plain' | 'svg';
export type SheetExportFormat = 'original' | 'lineart-png' | 'lineart-svg';

const HOLD_DELAY_MS = 420;
const HOLD_MOVE_CANCEL_PX = 10;

/**
 * Provides tap-for-default + press-and-hold / right-click-for-menu pointer bindings
 * matching PencilKitDock's long-press swatch gesture (420ms hold, 10px move cancel).
 */
function anchorFromElement(el: HTMLElement): PopoverAnchor {
  const fromBridge = getElementAnchor(el);
  if (fromBridge) return fromBridge;
  const r = el.getBoundingClientRect();
  return { x: Math.round(r.left + r.width / 2), y: Math.round(r.bottom) };
}

function anchorFromPointerOrElement(
  clientX: number,
  clientY: number,
  el: HTMLElement,
): PopoverAnchor {
  if (Number.isFinite(clientX) && Number.isFinite(clientY) && (clientX > 0 || clientY > 0)) {
    return { x: Math.round(clientX), y: Math.round(clientY) };
  }
  return anchorFromElement(el);
}

export function useHoldExportMenu<T = undefined>(options: {
  pencilOnly?: boolean;
  onTap: (target: T, anchor: PopoverAnchor) => void;
  onHoldOrMenu: (target: T, anchor: PopoverAnchor) => void;
}) {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const timerRef = useRef<number | null>(null);
  const pointerIdRef = useRef<number | null>(null);
  const startRef = useRef<{ x: number; y: number } | null>(null);
  const triggeredRef = useRef(false);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    pointerIdRef.current = null;
    startRef.current = null;
  }, []);

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.hidden) clearTimer();
    };
    window.addEventListener('blur', clearTimer);
    window.addEventListener('pagehide', clearTimer);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('blur', clearTimer);
      window.removeEventListener('pagehide', clearTimer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      clearTimer();
    };
  }, [clearTimer]);

  return useCallback(
    (target: T) => ({
      onPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => {
        e.stopPropagation();
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        if (
          shouldIgnoreControlTouch({
            pencilOnly: Boolean(optionsRef.current.pencilOnly),
            pointerType: e.pointerType,
            width: e.width,
            height: e.height,
            penActive: penInteraction.isPenActive(),
            lastPenUpAt: penInteraction.getLastPenUpAt(),
            now: performance.now(),
          })
        ) {
          return;
        }
        clearTimer();
        triggeredRef.current = false;
        pointerIdRef.current = e.pointerId;
        startRef.current = { x: e.clientX, y: e.clientY };
        const anchor = anchorFromPointerOrElement(e.clientX, e.clientY, e.currentTarget);
        timerRef.current = window.setTimeout(() => {
          triggeredRef.current = true;
          clearTimer();
          optionsRef.current.onHoldOrMenu(target, anchor);
        }, HOLD_DELAY_MS);
      },
      onPointerMove: (e: React.PointerEvent<HTMLButtonElement>) => {
        if (pointerIdRef.current !== e.pointerId || !startRef.current) return;
        if (
          Math.hypot(e.clientX - startRef.current.x, e.clientY - startRef.current.y) >
          HOLD_MOVE_CANCEL_PX
        ) {
          clearTimer();
        }
      },
      onPointerUp: (e: React.PointerEvent<HTMLButtonElement>) => {
        if (pointerIdRef.current === e.pointerId) clearTimer();
      },
      onPointerLeave: (e: React.PointerEvent<HTMLButtonElement>) => {
        if (pointerIdRef.current === e.pointerId) clearTimer();
      },
      onPointerCancel: (e: React.PointerEvent<HTMLButtonElement>) => {
        if (pointerIdRef.current === e.pointerId) clearTimer();
      },
      onContextMenu: (e: React.MouseEvent<HTMLButtonElement>) => {
        e.preventDefault();
        e.stopPropagation();
        clearTimer();
        optionsRef.current.onHoldOrMenu(
          target,
          anchorFromPointerOrElement(e.clientX, e.clientY, e.currentTarget),
        );
      },
      onClick: (e: React.MouseEvent<HTMLButtonElement>) => {
        e.stopPropagation();
        if (triggeredRef.current) {
          triggeredRef.current = false;
          return;
        }
        clearTimer();
        optionsRef.current.onTap(target, anchorFromElement(e.currentTarget));
      },
    }),
    [clearTimer],
  );
}

interface FormatOption<T extends string> {
  id: T;
  titleKey: MessageKey;
  descKey: MessageKey;
  badgeKey?: MessageKey;
  Icon: typeof Layers;
}

const POPOVER_WIDTH = 256;
const POPOVER_ESTIMATED_HEIGHT = 216;

const FORMAT_OPTIONS: ReadonlyArray<FormatOption<ExportFormat>> = [
  {
    id: 'png-editable',
    titleKey: 'export.editablePngTitle',
    descKey: 'export.editablePngDesc',
    badgeKey: 'common.default',
    Icon: Layers,
  },
  {
    id: 'png-plain',
    titleKey: 'export.plainPngTitle',
    descKey: 'export.plainPngDesc',
    Icon: Image,
  },
  {
    id: 'svg',
    titleKey: 'export.svgTitle',
    descKey: 'export.svgDesc',
    Icon: Spline,
  },
];

const SHEET_FORMAT_OPTIONS: ReadonlyArray<FormatOption<SheetExportFormat>> = [
  {
    id: 'original',
    titleKey: 'export.originalTitle',
    descKey: 'export.originalDesc',
    badgeKey: 'common.default',
    Icon: FileDown,
  },
  {
    id: 'lineart-png',
    titleKey: 'export.lineartPngTitle',
    descKey: 'export.lineartPngDesc',
    Icon: Image,
  },
  {
    id: 'lineart-svg',
    titleKey: 'export.lineartSvgTitle',
    descKey: 'export.lineartSvgDesc',
    Icon: Spline,
  },
];

function FormatOptionPopover<T extends string>({
  headingKey,
  ariaLabelKey,
  options,
  anchor,
  onSelect,
  onClose,
}: {
  headingKey: MessageKey;
  ariaLabelKey: MessageKey;
  options: ReadonlyArray<FormatOption<T>>;
  anchor: PopoverAnchor;
  onSelect: (format: T) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const popoverRef = useRef<HTMLDivElement>(null);
  const [measuredHeight, setMeasuredHeight] = useState(POPOVER_ESTIMATED_HEIGHT);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  useLayoutEffect(() => {
    const h = popoverRef.current?.offsetHeight;
    if (h && h > 0 && Math.abs(h - measuredHeight) > 2) {
      setMeasuredHeight(h);
    }
  }, [measuredHeight]);

  const vp = readViewportRect();
  const { left, top, width, transformOrigin } = computeAnchoredPopoverPosition({
    anchor,
    preferredWidth: POPOVER_WIDTH,
    minWidth: 220,
    height: measuredHeight,
    viewport: vp,
    margin: 12,
    offsetX: 10,
    offsetY: 10,
  });

  const content = (
    <div
      className="export-popover-backdrop"
      onPointerDown={(e) => {
        e.stopPropagation();
        onClose();
      }}
    >
      <div
        ref={popoverRef}
        className="ios-popover export-format-popover"
        role="menu"
        aria-label={t(ariaLabelKey)}
        style={{ left, top, width, transformOrigin }}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className="popover-header">
          <h2 className="popover-title">{t(headingKey)}</h2>
          <button
            type="button"
            className="ios-close-circle"
            onClick={onClose}
            aria-label={t('export.closeOptions')}
          >
            <X size={15} />
          </button>
        </div>

        <div className="export-format-list">
          {options.map(({ id, titleKey, descKey, badgeKey, Icon }) => (
            <button
              key={id}
              type="button"
              role="menuitem"
              className="export-format-item"
              onClick={() => onSelect(id)}
            >
              <span className="export-format-icon" aria-hidden="true">
                <Icon size={16} strokeWidth={2} />
              </span>
              <span className="export-format-copy">
                <span className="export-format-title-row">
                  <span className="export-format-title">{t(titleKey)}</span>
                  {badgeKey && <span className="export-format-badge">{t(badgeKey)}</span>}
                </span>
                <span className="export-format-desc">{t(descKey)}</span>
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content;
}

interface ExportFormatPopoverProps {
  anchor: PopoverAnchor;
  onSelect: (format: ExportFormat) => void;
  onClose: () => void;
}

export const ExportFormatPopover: React.FC<ExportFormatPopoverProps> = ({
  anchor,
  onSelect,
  onClose,
}) => (
  <FormatOptionPopover
    headingKey="export.saveAs"
    ariaLabelKey="export.saveFormatAria"
    options={FORMAT_OPTIONS}
    anchor={anchor}
    onSelect={onSelect}
    onClose={onClose}
  />
);

interface SheetExportPopoverProps {
  anchor: PopoverAnchor;
  onSelect: (format: SheetExportFormat) => void;
  onClose: () => void;
}

export const SheetExportPopover: React.FC<SheetExportPopoverProps> = ({
  anchor,
  onSelect,
  onClose,
}) => (
  <FormatOptionPopover
    headingKey="export.downloadAs"
    ariaLabelKey="export.sheetFormatAria"
    options={SHEET_FORMAT_OPTIONS}
    anchor={anchor}
    onSelect={onSelect}
    onClose={onClose}
  />
);
