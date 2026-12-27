import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Blend, Check, ChevronRight, Copy, Disc, Grid3x3, Pipette, SlidersHorizontal, Trash2, X } from 'lucide-react';
import type { ConcreteStrokeTool } from '../lib/brushes/runtimeRegistry';
import {
  ensureFullColorNames,
  findColorByName,
  getColorName,
  peekColorName,
  subscribeColorNamesUpgrade,
} from '../lib/colorNames';
import { BrushToolArtwork, getBrushUiMeta, PaintBucketArtwork } from './brushes/uiRegistry';
import {
  buildAutoPaletteSwatches,
  clamp,
  COLOR_PICKER_GRID,
  discToSv,
  getHarmoniesForColor,
  hexToHsl,
  hexToHsv,
  hexToRgb,
  hslToHex,
  hsvToHex,
  hueToRingPoint,
  isLightColor,
  isValidHex,
  normalizeHex,
  readStoredColorPickerPrefs,
  ringPointToHue,
  suggestComplementaryColors,
  svToDisc,
  writeStoredColorPickerPrefs,
  type ColorPickerMode,
  type ColorSuggestion,
} from '../lib/color';
import { useI18n, type MessageKey } from '../lib/i18n';
import {
  penInteraction,
  shouldIgnoreControlTouch,
  shouldTakeControlPointer,
} from '../lib/pencilInteraction';
import { PointerRangeSlider } from './PointerRangeSlider';

interface ColorPickerPopoverProps {
  color: string;
  paletteColors: readonly string[];
  pictureColors: readonly string[];
  recentColors: readonly string[];
  recentColorsAtBottom?: boolean;
  pencilOnly?: boolean;
  canDuplicateTool?: boolean;
  canRemoveTool?: boolean;
  activeBrush?: ConcreteStrokeTool;
  activeToolIsFill?: boolean;
  onSwapTool?: () => void;
  onDuplicateTool?: () => void;
  onRemoveTool?: () => void;
  style?: React.CSSProperties;
  onChange: (hex: string, commitAndClose?: boolean, origin?: { x: number; y: number }) => void;
  onStartEyedropper: () => void;
  onClose: () => void;
}

const HUE_GRADIENT =
  'linear-gradient(to right, #ff0000 0%, #ffff00 17%, #00ff00 33%, #00ffff 50%, #0000ff 67%, #ff00ff 83%, #ff0000 100%)';

const DISC_SIZE_PX = 280;
const DISC_CENTER = DISC_SIZE_PX / 2; // 140
const RING_MID_RADIUS = 126; // outer ring 112..140 (28px thick)
const INNER_DISC_RADIUS = 104; // inner circular shade disc (208px diameter, 8px breathing gap)
const INNER_CANVAS_SIZE = INNER_DISC_RADIUS * 2;
const RING_HIT_THRESHOLD = INNER_DISC_RADIUS + 4;

const GRID_SOURCE_COLS = 10;
const GRID_SOURCE_ROWS = 7;

// Rotate the 10-col x 7-row color grid into 7 columns x 10 rows:
// Column 0 is the neutral ramp (white -> black); columns 1..6 step from light tint to deep shade
// across each of the 10 hue rows.
const ROTATED_COLOR_PICKER_GRID: readonly string[] = (() => {
  const rotated: string[] = [];
  for (let row = 0; row < GRID_SOURCE_COLS; row++) {
    for (let col = 0; col < GRID_SOURCE_ROWS; col++) {
      rotated.push(COLOR_PICKER_GRID[col * GRID_SOURCE_COLS + row]);
    }
  }
  return rotated;
})();

function getContrastingTextColor(hex: string): string {
  const { r, g, b } = hexToRgb(hex);
  const toLinear = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  const lum = 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
  return lum > 0.18 ? '#111113' : '#FFFFFF';
}

function hsvToRgbBytes(h: number, s: number, v: number): [number, number, number] {
  const s1 = s / 100;
  const v1 = v / 100;
  const c = v1 * s1;
  const hh = (((h % 360) + 360) % 360) / 60;
  const x = c * (1 - Math.abs((hh % 2) - 1));
  const m = v1 - c;
  let r = 0;
  let g = 0;
  let b = 0;
  if (hh < 1) {
    r = c;
    g = x;
  } else if (hh < 2) {
    r = x;
    g = c;
  } else if (hh < 3) {
    g = c;
    b = x;
  } else if (hh < 4) {
    g = x;
    b = c;
  } else if (hh < 5) {
    r = x;
    b = c;
  } else {
    r = c;
    b = x;
  }
  return [
    Math.round((r + m) * 255),
    Math.round((g + m) * 255),
    Math.round((b + m) * 255),
  ];
}

// Precompute elliptical-grid SV lookup tables for the 160x160 circular shade disc once at load
const DISC_SV_LUT = (() => {
  const count = INNER_CANVAS_SIZE * INNER_CANVAS_SIZE;
  const sArr = new Float32Array(count);
  const vArr = new Float32Array(count);
  const alphaArr = new Uint8Array(count);
  const r = INNER_DISC_RADIUS;
  for (let y = 0; y < INNER_CANVAS_SIZE; y++) {
    const dy = (y + 0.5 - r) / r;
    const row = y * INNER_CANVAS_SIZE;
    for (let x = 0; x < INNER_CANVAS_SIZE; x++) {
      const dx = (x + 0.5 - r) / r;
      const dist = Math.hypot(dx, dy);
      const idx = row + x;
      if (dist <= 1.02) {
        const sv = discToSv(dx, dy);
        sArr[idx] = sv.s;
        vArr[idx] = sv.v;
        // 1.5px smooth anti-aliased rim edge
        const edgeAlpha = dist <= 0.985 ? 255 : Math.max(0, Math.min(255, Math.round(((1.005 - dist) / 0.02) * 255)));
        alphaArr[idx] = edgeAlpha;
      }
    }
  }
  return { sArr, vArr, alphaArr };
})();

const COLOR_PICKER_TABS: readonly { id: 'grid' | 'spectrum' | 'sliders' | 'suggested'; labelKey: MessageKey; Icon: typeof Grid3x3 }[] = [
  { id: 'grid', labelKey: 'colorPicker.tabGrid', Icon: Grid3x3 },
  { id: 'spectrum', labelKey: 'colorPicker.tabDisc', Icon: Disc },
  { id: 'sliders', labelKey: 'colorPicker.tabSliders', Icon: SlidersHorizontal },
  { id: 'suggested', labelKey: 'colorPicker.tabHarmonies', Icon: Blend },
];

export const ColorPickerPopover: React.FC<ColorPickerPopoverProps> = ({
  color,
  paletteColors,
  pictureColors,
  recentColors,
  recentColorsAtBottom = false,
  pencilOnly = false,
  canDuplicateTool = false,
  canRemoveTool = false,
  activeBrush,
  activeToolIsFill = false,
  onSwapTool,
  onDuplicateTool,
  onRemoveTool,
  style,
  onChange,
  onStartEyedropper,
  onClose,
}) => {
  const { t } = useI18n();
  const idPrefix = useId().replace(/:/g, '');
  const initialPrefs = useMemo(() => readStoredColorPickerPrefs(), []);
  const [pickerMode, setPickerMode] = useState<ColorPickerMode>(initialPrefs.mode);
  const [hsv, setHsv] = useState(() => hexToHsv(color));
  const hsvRef = useRef(hsv);
  hsvRef.current = hsv;
  const [hexDraft, setHexDraft] = useState(() => normalizeHex(color));
  const [editingHex, setEditingHex] = useState(false);
  const editingHexRef = useRef(editingHex);
  editingHexRef.current = editingHex;
  const initialColorRef = useRef<string>(normalizeHex(color));
  const popoverRef = useRef<HTMLDivElement>(null);
  const hexInputRef = useRef<HTMLInputElement>(null);
  const discStageRef = useRef<HTMLDivElement>(null);
  const discCanvasRef = useRef<HTMLCanvasElement>(null);
  const discImageDataRef = useRef<ImageData | null>(null);
  const activePointerRef = useRef<{ id: number; type: string; zone: 'ring' | 'disc' } | null>(null);
  const discWindowCleanupRef = useRef<(() => void) | null>(null);
  const pendingLiveHexRef = useRef<string | null>(null);
  const liveChangeRafRef = useRef<number | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const detachDiscWindowListeners = useCallback(() => {
    discWindowCleanupRef.current?.();
    discWindowCleanupRef.current = null;
  }, []);

  const flushPendingLiveColor = useCallback(() => {
    if (liveChangeRafRef.current !== null) {
      cancelAnimationFrame(liveChangeRafRef.current);
      liveChangeRafRef.current = null;
    }
    const pending = pendingLiveHexRef.current;
    if (pending !== null) {
      pendingLiveHexRef.current = null;
      onChangeRef.current(pending, false);
    }
  }, []);

  useEffect(() => {
    return () => {
      detachDiscWindowListeners();
      flushPendingLiveColor();
    };
  }, [detachDiscWindowListeners, flushPendingLiveColor]);

  // Prevent iPadOS Safari from hijacking Apple Pencil taps/drags inside this
  // overflow-y: auto popover into scroll, callout, or Scribble gestures (which
  // otherwise fire pointercancel and block color selection).
  useEffect(() => {
    const popoverEl = popoverRef.current;
    if (!popoverEl) return;
    const isStylusTouchEvent = (ev: TouchEvent): boolean => {
      for (let i = 0; i < ev.changedTouches.length; i++) {
        const touch = ev.changedTouches[i] as Touch & { touchType?: string };
        if (touch.touchType === 'stylus') return true;
      }
      return false;
    };
    const isInteractiveColorSurface = (target: EventTarget | null): boolean => {
      if (!(target instanceof Element)) return false;
      return Boolean(
        target.closest('.color-disc-stage, .color-grid-board, .color-disc-swatches, .pointer-slider'),
      );
    };
    const onTouchStart = (ev: TouchEvent) => {
      if (ev.target instanceof HTMLInputElement) return;
      if (isStylusTouchEvent(ev)) {
        ev.preventDefault();
      }
    };
    const onTouchMove = (ev: TouchEvent) => {
      if (ev.target instanceof HTMLInputElement) return;
      if (isStylusTouchEvent(ev) || isInteractiveColorSurface(ev.target)) {
        ev.preventDefault();
      }
    };
    popoverEl.addEventListener('touchstart', onTouchStart, { passive: false });
    popoverEl.addEventListener('touchmove', onTouchMove, { passive: false });
    return () => {
      popoverEl.removeEventListener('touchstart', onTouchStart);
      popoverEl.removeEventListener('touchmove', onTouchMove);
    };
  }, []);

  useEffect(() => {
    detachDiscWindowListeners();
    activePointerRef.current = null;
    writeStoredColorPickerPrefs({
      mode: pickerMode,
      suggestionSource: initialPrefs.suggestionSource,
    });
  }, [pickerMode, initialPrefs.suggestionSource, detachDiscWindowListeners]);

  useEffect(() => {
    if (!editingHex) return;
    const input = hexInputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [editingHex]);

  // Sync external color updates (e.g. eyedropper)
  useEffect(() => {
    const norm = normalizeHex(color);
    const cur = hsvRef.current;
    if (norm !== hsvToHex(cur.h, cur.s, cur.v)) {
      const next = hexToHsv(norm);
      hsvRef.current = next;
      setHsv(next);
    }
    if (!editingHexRef.current) {
      setHexDraft(norm);
    }
  }, [color]);

  // Render the 160x160 circular inner shade disc whenever hue changes or Disc tab mounts
  useEffect(() => {
    if (pickerMode !== 'spectrum') return;
    const canvas = discCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    if (!discImageDataRef.current) {
      discImageDataRef.current = ctx.createImageData(INNER_CANVAS_SIZE, INNER_CANVAS_SIZE);
    }
    const img = discImageDataRef.current;
    const data = img.data;
    const { sArr, vArr, alphaArr } = DISC_SV_LUT;
    const hue = hsv.h;
    const count = INNER_CANVAS_SIZE * INNER_CANVAS_SIZE;
    for (let i = 0, p = 0; i < count; i++, p += 4) {
      const a = alphaArr[i];
      if (a === 0) {
        data[p + 3] = 0;
        continue;
      }
      const [r, g, b] = hsvToRgbBytes(hue, sArr[i], vArr[i]);
      data[p] = r;
      data[p + 1] = g;
      data[p + 2] = b;
      data[p + 3] = a;
    }
    ctx.putImageData(img, 0, 0);
  }, [hsv.h, pickerMode]);

  const applyColor = useCallback((hex: string, commitAndClose = false, origin?: { x: number; y: number }) => {
    const norm = normalizeHex(hex);
    setHexDraft(norm);
    if (commitAndClose) {
      if (liveChangeRafRef.current !== null) {
        cancelAnimationFrame(liveChangeRafRef.current);
        liveChangeRafRef.current = null;
      }
      pendingLiveHexRef.current = null;
      onChangeRef.current(norm, true, origin);
      return;
    }
    pendingLiveHexRef.current = norm;
    if (liveChangeRafRef.current === null) {
      liveChangeRafRef.current = requestAnimationFrame(() => {
        liveChangeRafRef.current = null;
        const latest = pendingLiveHexRef.current;
        if (latest !== null) {
          pendingLiveHexRef.current = null;
          onChangeRef.current(latest, false);
        }
      });
    }
  }, []);

  const applyHsv = useCallback((next: { h: number; s: number; v: number }) => {
    hsvRef.current = next;
    setHsv(next);
    applyColor(hsvToHex(next.h, next.s, next.v), false);
  }, [applyColor]);

  const updateFromDiscPointer = useCallback((
    clientX: number,
    clientY: number,
    zone: 'ring' | 'disc',
  ) => {
    const el = discStageRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const scaleX = DISC_SIZE_PX / Math.max(1, rect.width);
    const scaleY = DISC_SIZE_PX / Math.max(1, rect.height);
    const dx = (clientX - rect.left) * scaleX - DISC_CENTER;
    const dy = (clientY - rect.top) * scaleY - DISC_CENTER;

    if (zone === 'ring') {
      const nextHue = ringPointToHue(dx, dy);
      applyHsv({ h: nextHue, s: hsvRef.current.s, v: hsvRef.current.v });
    } else {
      const nextSv = discToSv(dx / INNER_DISC_RADIUS, dy / INNER_DISC_RADIUS);
      applyHsv({ h: hsvRef.current.h, s: nextSv.s, v: nextSv.v });
    }
  }, [applyHsv]);

  const pureHueHex = hsvToHex(hsv.h, 100, 100);
  const currentHex = hsvToHex(hsv.h, hsv.s, hsv.v);
  const [colorDbVersion, setColorDbVersion] = useState(0);
  useEffect(() => {
    void ensureFullColorNames();
    return subscribeColorNamesUpgrade(() => setColorDbVersion((v) => v + 1));
  }, []);
  const [deferredColorName, setDeferredColorName] = useState<string>(
    () => peekColorName(currentHex) ?? currentHex,
  );
  useEffect(() => {
    const cached = peekColorName(currentHex);
    if (cached) {
      setDeferredColorName(cached);
      return;
    }
    const delayMs = activePointerRef.current ? 90 : 16;
    const timer = window.setTimeout(() => {
      setDeferredColorName(getColorName(currentHex));
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [currentHex, colorDbVersion]);
  const currentColorName = peekColorName(currentHex) ?? deferredColorName;
  const previousHex = initialColorRef.current;
  const satStartHex = hsvToHex(hsv.h, 0, hsv.v);
  const satEndHex = hsvToHex(hsv.h, 100, hsv.v);
  const valEndHex = hsvToHex(hsv.h, hsv.s, 100);

  const ringThumb = hueToRingPoint(hsv.h, RING_MID_RADIUS);
  const discThumbNorm = svToDisc(hsv.s, hsv.v);
  const discThumbX = DISC_CENTER + discThumbNorm.u * INNER_DISC_RADIUS;
  const discThumbY = DISC_CENTER + discThumbNorm.v * INNER_DISC_RADIUS;

  const maxRecentSwatches = recentColorsAtBottom ? 16 : 15;
  const autoSwatches = useMemo(
    () => buildAutoPaletteSwatches(recentColors, paletteColors, pictureColors, maxRecentSwatches),
    [recentColors, paletteColors, pictureColors, maxRecentSwatches],
  );

  // Build 4 full harmony columns x 8 rows (rotated from the previous 8-col x 4-row layout):
  // Col 0: Current color harmonies | Col 1: Page/palette complements
  // Col 2: Soft tints of those harmonies | Col 3: Deep shades of those harmonies
  const suggestedGrid = useMemo((): ColorSuggestion[] => {
    if (pickerMode !== 'suggested') return [];
    const resolveRelation = (item: ColorSuggestion): string =>
      item.relationKey ? t(`colorHarmony.${item.relationKey}`) : item.relation;

    const combinedSources =
      pictureColors.length > 0 ? [...pictureColors, ...paletteColors] : paletteColors;
    const baseExclude = [...pictureColors, ...paletteColors];

    const ensureEight = (items: ColorSuggestion[], fallback: ColorSuggestion[]): ColorSuggestion[] => {
      const out = items.slice(0, 8).map((item) => ({ ...item, relation: resolveRelation(item) }));
      for (const cand of fallback) {
        if (out.length >= 8) break;
        if (!out.some((x) => x.hex === cand.hex)) {
          out.push({ ...cand, relation: resolveRelation(cand) });
        }
      }
      // Guarantee 8 items even in degenerate monochrome cases
      while (out.length < 8) {
        const hue = (out.length * 45) % 360;
        out.push({ hex: hslToHex(hue, 72, 54), relation: t('colorHarmony.balancedAccent') });
      }
      return out;
    };

    const rawCurrentHarmonies = getHarmoniesForColor(currentHex);
    const rawPageComplements = suggestComplementaryColors(combinedSources, {
      excludeColors: baseExclude,
      count: 8,
    });
    const rawPaletteFallback = suggestComplementaryColors(paletteColors, {
      excludeColors: [],
      count: 8,
    });

    const col0 = ensureEight(rawCurrentHarmonies, [...rawPageComplements, ...rawPaletteFallback]);
    const col1 = ensureEight(rawPageComplements, [...rawPaletteFallback, ...rawCurrentHarmonies]);

    const col2: ColorSuggestion[] = col0.map((item, idx) => {
      const source = idx % 2 === 0 ? item : col1[idx];
      const { h, s, l } = hexToHsl(source.hex);
      const tintL = clamp(Math.max(l + 20, 74), 72, 88);
      const tintS = clamp(s - 6, 36, 86);
      return {
        hex: hslToHex(h, tintS, tintL),
        relation: t('colorHarmony.lightTintOf', { relation: source.relation }),
      };
    });

    const col3: ColorSuggestion[] = col1.map((item, idx) => {
      const source = idx % 2 === 0 ? item : col0[idx];
      const { h, s, l } = hexToHsl(source.hex);
      const shadeL = clamp(Math.min(l - 20, 34), 20, 38);
      const shadeS = clamp(s + 4, 42, 90);
      return {
        hex: hslToHex(h, shadeS, shadeL),
        relation: t('colorHarmony.deepShadeOf', { relation: source.relation }),
      };
    });

    const cols = [col0, col1, col2, col3];
    const transposed: ColorSuggestion[] = [];
    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < 4; col++) {
        transposed.push(cols[col][row]);
      }
    }
    return transposed;
  }, [pickerMode, paletteColors, pictureColors, currentHex, t]);

  const handleSelectSwatchAndClose = (hex: string, targetEl?: HTMLElement | null) => {
    const norm = normalizeHex(hex);
    const next = hexToHsv(norm);
    hsvRef.current = next;
    setHsv(next);
    let origin: { x: number; y: number } | undefined;
    if (targetEl) {
      const rect = targetEl.getBoundingClientRect();
      origin = { x: rect.left + rect.width * 0.5, y: rect.top + rect.height * 0.5 };
    }
    applyColor(norm, true, origin);
  };

  const closeButton = (
    <button
      type="button"
      className={`ios-close-circle color-header-action-btn${recentColorsAtBottom ? '' : ' color-top-close-btn'}`}
      onClick={onClose}
      aria-label={t('colorPicker.close')}
    >
      <X size={20} strokeWidth={2.4} />
    </button>
  );

  const recentColorsSection = (
    <div className={`color-top-bar${recentColorsAtBottom ? ' is-bottom' : ''}`}>
      <div className="color-disc-swatches" role="radiogroup" aria-label={t('colorPicker.recentColors')}>
        {autoSwatches.map((hex) => {
          const active = hex === currentHex;
          const light = isLightColor(hex);
          const swatchName = getColorName(hex);
          return (
            <button
              key={hex}
              type="button"
              role="radio"
              aria-checked={active}
              aria-label={t('colorPicker.selectColor', { hex: swatchName })}
              title={swatchName}
              className={`color-disc-swatch ${active ? 'active' : ''}`}
              style={{
                backgroundColor: hex,
              }}
              onClick={(e) => handleSelectSwatchAndClose(hex, e.currentTarget)}
            >
              {active && (
                <Check
                  size={15}
                  strokeWidth={3.2}
                  color={light ? '#111113' : '#ffffff'}
                  aria-hidden="true"
                />
              )}
            </button>
          );
        })}
      </div>

      {!recentColorsAtBottom && closeButton}
    </div>
  );

  const hexAndActionsRow = (
    <div className={`color-bottom-pill-row${recentColorsAtBottom ? ' is-top' : ''}`}>
      <div
        className="color-header-pill"
        style={{
          backgroundColor: currentHex,
          color: getContrastingTextColor(currentHex),
        }}
      >
        {editingHex ? (
          <input
            ref={hexInputRef}
            type="text"
            className="color-header-hex-input"
            value={hexDraft}
            maxLength={48}
            aria-label={t('colorPicker.hexInputAria')}
            onChange={(e) => {
              const val = e.target.value;
              setHexDraft(val);
              if (isValidHex(val)) {
                const norm = normalizeHex(val);
                const next = hexToHsv(norm);
                hsvRef.current = next;
                setHsv(next);
                onChange(norm, false);
                return;
              }
              const named = findColorByName(val);
              if (named) {
                const next = hexToHsv(named.hex);
                hsvRef.current = next;
                setHsv(next);
                onChange(named.hex, false);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === 'Escape') {
                e.currentTarget.blur();
              }
            }}
            onBlur={() => {
              setHexDraft(currentHex);
              setEditingHex(false);
            }}
          />
        ) : (
          <button
            type="button"
            className="color-header-hex-btn"
            aria-label={t('colorPicker.selectedHexAria', { hex: `${currentColorName} (${currentHex})` })}
            title={`${currentColorName} (${currentHex}) · ${t('colorPicker.selectedHexTitle')}`}
            onClick={() => {
              const resolvedName = getColorName(currentHex);
              setDeferredColorName(resolvedName);
              setHexDraft(resolvedName);
              setEditingHex(true);
            }}
          >
            <span className="color-header-name">{currentColorName}</span>
          </button>
        )}
      </div>

      {previousHex !== currentHex && (
        <button
          type="button"
          className="color-compare-prev-btn"
          style={{ backgroundColor: previousHex }}
          aria-label={t('colorPicker.restorePreviousAria', { hex: previousHex })}
          title={t('colorPicker.restorePreviousTitle', { hex: previousHex })}
          onClick={() => {
            const next = hexToHsv(previousHex);
            hsvRef.current = next;
            setHsv(next);
            setHexDraft(previousHex);
            onChange(previousHex, false);
          }}
        />
      )}

      <button
        type="button"
        className="ios-close-circle color-header-action-btn color-eyedropper-btn"
        onClick={onStartEyedropper}
        aria-label={t('colorPicker.eyedropper')}
        title={t('colorPicker.eyedropper')}
      >
        <Pipette size={20} strokeWidth={2.2} />
      </button>

      {recentColorsAtBottom && closeButton}
    </div>
  );

  return (
    <div
      ref={popoverRef}
      className="ios-popover color-popover color-disc-popover"
      role="dialog"
      aria-label={t('colorPicker.title')}
      style={style}
      onDragStart={(e) => e.preventDefault()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {recentColorsAtBottom ? hexAndActionsRow : recentColorsSection}

      {/* Left Vertical Mode Tabs + Active Color Picker Panel */}
      <div className="color-disc-body">
        <div
          className="color-mode-seg"
          role="tablist"
          aria-orientation="vertical"
          aria-label={t('colorPicker.modeAria')}
          style={
            {
              '--active-tab-index': Math.max(
                0,
                COLOR_PICKER_TABS.findIndex((tab) => tab.id === pickerMode),
              ),
            } as React.CSSProperties
          }
        >
          <span className="color-mode-indicator" aria-hidden="true" />
          {COLOR_PICKER_TABS.map(({ id, labelKey, Icon }) => {
            const label = t(labelKey);
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={pickerMode === id}
                aria-label={label}
                title={label}
                className={`color-mode-tab ${pickerMode === id ? 'active' : ''}`}
                onClick={() => setPickerMode(id)}
              >
                <Icon size={21} strokeWidth={2.2} aria-hidden="true" />
              </button>
            );
          })}
        </div>

        <div className="color-disc-panel">
          {pickerMode === 'spectrum' && (
            <div
              ref={discStageRef}
              className="color-disc-stage"
              role="application"
              aria-label={t('colorPicker.discAria')}
              onMouseDown={(e) => e.preventDefault()}
              onDragStart={(e) => e.preventDefault()}
              onPointerDown={(e) => {
                if (e.pointerType === 'mouse' && e.button !== 0) return;
                if (
                  shouldIgnoreControlTouch({
                    pencilOnly,
                    pointerType: e.pointerType,
                    width: e.width,
                    height: e.height,
                    penActive:
                      activePointerRef.current?.type === 'pen' || penInteraction.isPenActive(),
                    lastPenUpAt: penInteraction.getLastPenUpAt(),
                    now: performance.now(),
                  })
                ) {
                  return;
                }
                const current = activePointerRef.current;
                if (current && current.id !== e.pointerId) {
                  if (
                    !shouldTakeControlPointer(current, {
                      id: e.pointerId,
                      type: e.pointerType,
                      isPrimary: e.isPrimary,
                    })
                  ) {
                    return;
                  }
                  try {
                    if (e.currentTarget.hasPointerCapture(current.id)) {
                      e.currentTarget.releasePointerCapture(current.id);
                    }
                  } catch {
                    // Ignore synthetic capture errors
                  }
                }
                const rect = e.currentTarget.getBoundingClientRect();
                const scaleX = DISC_SIZE_PX / Math.max(1, rect.width);
                const scaleY = DISC_SIZE_PX / Math.max(1, rect.height);
                const dx = (e.clientX - rect.left) * scaleX - DISC_CENTER;
                const dy = (e.clientY - rect.top) * scaleY - DISC_CENTER;
                const dist = Math.hypot(dx, dy);
                if (dist > DISC_CENTER + 14) return;
                const zone: 'ring' | 'disc' = dist >= RING_HIT_THRESHOLD ? 'ring' : 'disc';

                if (editingHex) setEditingHex(false);
                e.preventDefault();
                e.stopPropagation();
                detachDiscWindowListeners();
                const stageEl = e.currentTarget;
                const pointerId = e.pointerId;
                activePointerRef.current = { id: pointerId, type: e.pointerType, zone };
                try {
                  stageEl.setPointerCapture(pointerId);
                } catch {
                  // Ignore synthetic capture errors
                }

                const onWindowMove = (moveEv: PointerEvent) => {
                  const active = activePointerRef.current;
                  if (!active || active.id !== moveEv.pointerId) return;
                  updateFromDiscPointer(moveEv.clientX, moveEv.clientY, active.zone);
                };
                const onWindowEnd = (endEv: PointerEvent) => {
                  const active = activePointerRef.current;
                  if (!active || active.id !== endEv.pointerId) return;
                  activePointerRef.current = null;
                  detachDiscWindowListeners();
                  try {
                    if (stageEl.hasPointerCapture(endEv.pointerId)) {
                      stageEl.releasePointerCapture(endEv.pointerId);
                    }
                  } catch {
                    // Ignore synthetic capture errors
                  }
                  flushPendingLiveColor();
                };
                window.addEventListener('pointermove', onWindowMove);
                window.addEventListener('pointerup', onWindowEnd);
                window.addEventListener('pointercancel', onWindowEnd);
                discWindowCleanupRef.current = () => {
                  window.removeEventListener('pointermove', onWindowMove);
                  window.removeEventListener('pointerup', onWindowEnd);
                  window.removeEventListener('pointercancel', onWindowEnd);
                };

                updateFromDiscPointer(e.clientX, e.clientY, zone);
              }}
              onPointerMove={(e) => {
                const active = activePointerRef.current;
                if (!active || active.id !== e.pointerId) return;
                e.preventDefault();
                e.stopPropagation();
                updateFromDiscPointer(e.clientX, e.clientY, active.zone);
              }}
              onPointerUp={(e) => {
                if (!activePointerRef.current || activePointerRef.current.id !== e.pointerId) return;
                activePointerRef.current = null;
                detachDiscWindowListeners();
                try {
                  if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                    e.currentTarget.releasePointerCapture(e.pointerId);
                  }
                } catch {
                  // Ignore synthetic capture errors
                }
                flushPendingLiveColor();
              }}
              onPointerCancel={(e) => {
                if (!activePointerRef.current || activePointerRef.current.id !== e.pointerId) return;
                activePointerRef.current = null;
                detachDiscWindowListeners();
                flushPendingLiveColor();
              }}
            >
              <div className="color-disc-hue-ring" aria-hidden="true" />
              <canvas
                ref={discCanvasRef}
                width={INNER_CANVAS_SIZE}
                height={INNER_CANVAS_SIZE}
                className="color-disc-inner-canvas"
                draggable={false}
                aria-hidden="true"
              />
              <div
                className="color-disc-thumb color-disc-hue-thumb"
                style={{
                  left: `${((DISC_CENTER + ringThumb.x) / DISC_SIZE_PX) * 100}%`,
                  top: `${((DISC_CENTER + ringThumb.y) / DISC_SIZE_PX) * 100}%`,
                  backgroundColor: pureHueHex,
                }}
                aria-hidden="true"
              />
              <div
                className="color-disc-thumb color-disc-sv-thumb"
                style={{
                  left: `${(discThumbX / DISC_SIZE_PX) * 100}%`,
                  top: `${(discThumbY / DISC_SIZE_PX) * 100}%`,
                  backgroundColor: currentHex,
                }}
                aria-hidden="true"
              />
            </div>
          )}

          {pickerMode === 'grid' && (
            <div className="color-grid-board" role="radiogroup" aria-label={t('colorPicker.gridAria')}>
              {ROTATED_COLOR_PICKER_GRID.map((hex) => {
                const active = hex === currentHex;
                return (
                  <button
                    key={hex}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    aria-label={t('colorPicker.selectColor', { hex })}
                    title={hex}
                    className={`color-grid-cell ${active ? 'active' : ''}`}
                    style={{ backgroundColor: hex }}
                    onClick={(e) => handleSelectSwatchAndClose(hex, e.currentTarget)}
                  />
                );
              })}
            </div>
          )}

          {pickerMode === 'sliders' && (
            <div className="color-sliders-panel">
              <div className="color-slider-field">
                <div className="ios-slider-header">
                  <span className="ios-slider-caption">{t('colorPicker.hue')}</span>
                  <span className="ios-slider-readout">{Math.round(hsv.h)}°</span>
                </div>
                <PointerRangeSlider
                  min={0}
                  max={359}
                  step={1}
                  value={Math.round(hsv.h)}
                  pencilOnly={pencilOnly}
                  ariaLabel={t('colorPicker.hue')}
                  variant="color"
                  fillGradient={HUE_GRADIENT}
                  thumbColor={pureHueHex}
                  onDragEnd={flushPendingLiveColor}
                  onChange={(nextH) =>
                    applyHsv({ h: nextH, s: hsvRef.current.s, v: hsvRef.current.v })
                  }
                />
              </div>

              <div className="color-slider-field">
                <div className="ios-slider-header">
                  <span className="ios-slider-caption">{t('colorPicker.saturation')}</span>
                  <span className="ios-slider-readout">{Math.round(hsv.s)}%</span>
                </div>
                <PointerRangeSlider
                  min={0}
                  max={100}
                  step={1}
                  value={Math.round(hsv.s)}
                  pencilOnly={pencilOnly}
                  ariaLabel={t('colorPicker.saturation')}
                  variant="color"
                  fillGradient={`linear-gradient(to right, ${satStartHex}, ${satEndHex})`}
                  thumbColor={currentHex}
                  onDragEnd={flushPendingLiveColor}
                  onChange={(nextS) =>
                    applyHsv({ h: hsvRef.current.h, s: nextS, v: hsvRef.current.v })
                  }
                />
              </div>

              <div className="color-slider-field">
                <div className="ios-slider-header">
                  <span className="ios-slider-caption">{t('colorPicker.brightness')}</span>
                  <span className="ios-slider-readout">{Math.round(hsv.v)}%</span>
                </div>
                <PointerRangeSlider
                  min={0}
                  max={100}
                  step={1}
                  value={Math.round(hsv.v)}
                  pencilOnly={pencilOnly}
                  ariaLabel={t('colorPicker.brightness')}
                  variant="color"
                  fillGradient={`linear-gradient(to right, #000000, ${valEndHex})`}
                  thumbColor={currentHex}
                  onDragEnd={flushPendingLiveColor}
                  onChange={(nextV) =>
                    applyHsv({ h: hsvRef.current.h, s: hsvRef.current.s, v: nextV })
                  }
                />
              </div>
            </div>
          )}

          {pickerMode === 'suggested' && (
            <div
              className="color-grid-board suggested-grid-board"
              role="radiogroup"
              aria-label={t('colorPicker.harmoniesAria')}
            >
              {suggestedGrid.map((item, idx) => {
                const active = item.hex === currentHex;
                return (
                  <button
                    key={`${idx}-${item.hex}`}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    aria-label={`${item.relation}: ${item.hex}`}
                    title={`${item.relation} (${item.hex})`}
                    className={`color-grid-cell suggested-grid-cell ${active ? 'active' : ''}`}
                    style={{ backgroundColor: item.hex }}
                    onClick={(e) => handleSelectSwatchAndClose(item.hex, e.currentTarget)}
                  />
                );
              })}
            </div>
          )}
        </div>
      </div>

      {recentColorsAtBottom ? recentColorsSection : hexAndActionsRow}

      {(onSwapTool || (canDuplicateTool && onDuplicateTool) || (canRemoveTool && onRemoveTool)) && (
        <div className="color-tool-footer">
          {onSwapTool && (
            <button
              type="button"
              className="color-tool-swap-chip"
              onClick={onSwapTool}
              title={t('tools.swapTool')}
            >
              <span className="color-tool-swap-icon" aria-hidden="true">
                {activeToolIsFill ? (
                  <svg viewBox="0 6 44 58" className="color-tool-swap-svg">
                    <defs>
                      <linearGradient id={`cts-${idPrefix}`} x1="0" y1="0" x2="1" y2="0">
                        <stop offset="0%" stopColor="var(--pk-tool-barrel-lo)" />
                        <stop offset="32%" stopColor="var(--pk-tool-barrel-hi)" />
                        <stop offset="68%" stopColor="var(--pk-tool-barrel-mid)" />
                        <stop offset="100%" stopColor="var(--pk-tool-barrel-lo)" />
                      </linearGradient>
                    </defs>
                    <g transform="translate(1, 2) rotate(-14 22 36)">
                      <PaintBucketArtwork color={currentHex} opacity={1} gradId={`cts-${idPrefix}`} />
                    </g>
                  </svg>
                ) : activeBrush !== undefined ? (
                  <svg viewBox="0 0 44 68" className="color-tool-swap-svg">
                    <defs>
                      <linearGradient id={`cts-${idPrefix}`} x1="0" y1="0" x2="1" y2="0">
                        <stop offset="0%" stopColor="var(--pk-tool-barrel-lo)" />
                        <stop offset="32%" stopColor="var(--pk-tool-barrel-hi)" />
                        <stop offset="68%" stopColor="var(--pk-tool-barrel-mid)" />
                        <stop offset="100%" stopColor="var(--pk-tool-barrel-lo)" />
                      </linearGradient>
                    </defs>
                    <BrushToolArtwork
                      tool={activeBrush}
                      color={currentHex}
                      opacity={1}
                      gradId={`cts-${idPrefix}`}
                    />
                  </svg>
                ) : null}
              </span>
              <span className="color-tool-swap-label">
                {activeToolIsFill
                  ? t('brushes.fill.name')
                  : activeBrush !== undefined
                    ? t(getBrushUiMeta(activeBrush).nameKey)
                    : t('brushes.swapToolTitle')}
              </span>
              <ChevronRight size={14} strokeWidth={2.3} className="color-tool-swap-chevron" aria-hidden="true" />
            </button>
          )}

          {((canDuplicateTool && onDuplicateTool) || (canRemoveTool && onRemoveTool)) && (
            <div className="color-tool-footer-actions">
              {canDuplicateTool && onDuplicateTool && (
                <button
                  type="button"
                  className="color-tool-duplicate-btn"
                  onClick={onDuplicateTool}
                  aria-label={t('tools.duplicateTool')}
                  title={t('tools.duplicateTool')}
                >
                  <Copy size={14} strokeWidth={2.1} aria-hidden="true" />
                  <span>{t('tools.duplicateShort')}</span>
                </button>
              )}

              {canRemoveTool && onRemoveTool && (
                <button
                  type="button"
                  className="color-tool-remove-btn"
                  onClick={onRemoveTool}
                  aria-label={t('tools.removeTool')}
                  title={t('tools.removeTool')}
                >
                  <Trash2 size={14} strokeWidth={2.1} aria-hidden="true" />
                  <span>{t('tools.removeShort')}</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
