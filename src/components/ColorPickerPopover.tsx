import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Blend, Check, Disc, Grid3x3, Pipette, SlidersHorizontal, X } from 'lucide-react';
import {
  buildAutoPaletteSwatches,
  COLOR_PICKER_GRID,
  discToSv,
  getHarmoniesForColor,
  hexToHsv,
  hexToRgb,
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
  pencilOnly?: boolean;
  style?: React.CSSProperties;
  onChange: (hex: string, commitAndClose?: boolean) => void;
  onStartEyedropper: () => void;
  onClose: () => void;
}

const HUE_GRADIENT =
  'linear-gradient(to right, #ff0000 0%, #ffff00 17%, #00ff00 33%, #00ffff 50%, #0000ff 67%, #ff00ff 83%, #ff0000 100%)';

const DISC_SIZE_PX = 208;
const DISC_CENTER = DISC_SIZE_PX / 2; // 104
const RING_MID_RADIUS = 93; // outer ring 82..104 (22px thick)
const INNER_DISC_RADIUS = 75; // inner circular shade disc (150px diameter, 7px breathing gap)
const INNER_CANVAS_SIZE = INNER_DISC_RADIUS * 2;
const RING_HIT_THRESHOLD = INNER_DISC_RADIUS + 4;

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

export const ColorPickerPopover: React.FC<ColorPickerPopoverProps> = ({
  color,
  paletteColors,
  pictureColors,
  recentColors,
  pencilOnly = false,
  style,
  onChange,
  onStartEyedropper,
  onClose,
}) => {
  const initialPrefs = useMemo(() => readStoredColorPickerPrefs(), []);
  const [pickerMode, setPickerMode] = useState<ColorPickerMode>(initialPrefs.mode);
  const [hsv, setHsv] = useState(() => hexToHsv(color));
  const hsvRef = useRef(hsv);
  hsvRef.current = hsv;
  const [hexDraft, setHexDraft] = useState(() => normalizeHex(color));
  const [editingHex, setEditingHex] = useState(false);
  const hexInputRef = useRef<HTMLInputElement>(null);
  const discStageRef = useRef<HTMLDivElement>(null);
  const discCanvasRef = useRef<HTMLCanvasElement>(null);
  const discImageDataRef = useRef<ImageData | null>(null);
  const activePointerRef = useRef<{ id: number; type: string; zone: 'ring' | 'disc' } | null>(null);

  useEffect(() => {
    activePointerRef.current = null;
    writeStoredColorPickerPrefs({
      mode: pickerMode,
      suggestionSource: initialPrefs.suggestionSource,
    });
  }, [pickerMode, initialPrefs.suggestionSource]);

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
    setHexDraft(norm);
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

  const applyColor = (hex: string, commitAndClose = false) => {
    const norm = normalizeHex(hex);
    setHexDraft(norm);
    onChange(norm, commitAndClose);
  };

  const applyHsv = (next: { h: number; s: number; v: number }) => {
    hsvRef.current = next;
    setHsv(next);
    applyColor(hsvToHex(next.h, next.s, next.v), false);
  };

  const updateFromDiscPointer = (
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
  };

  const pureHueHex = hsvToHex(hsv.h, 100, 100);
  const currentHex = hsvToHex(hsv.h, hsv.s, hsv.v);
  const satStartHex = hsvToHex(hsv.h, 0, hsv.v);
  const satEndHex = hsvToHex(hsv.h, 100, hsv.v);
  const valEndHex = hsvToHex(hsv.h, hsv.s, 100);

  const ringThumb = hueToRingPoint(hsv.h, RING_MID_RADIUS);
  const discThumbNorm = svToDisc(hsv.s, hsv.v);
  const discThumbX = DISC_CENTER + discThumbNorm.u * INNER_DISC_RADIUS;
  const discThumbY = DISC_CENTER + discThumbNorm.v * INNER_DISC_RADIUS;

  const autoSwatches = useMemo(
    () => buildAutoPaletteSwatches(recentColors, paletteColors, pictureColors, 12),
    [recentColors, paletteColors, pictureColors],
  );

  const suggestedGrid = useMemo((): ColorSuggestion[] => {
    const combinedSources =
      pictureColors.length > 0 ? [...pictureColors, ...paletteColors] : paletteColors;
    const baseExclude = [...pictureColors, ...paletteColors];

    const row1 = suggestComplementaryColors(combinedSources, {
      excludeColors: baseExclude,
      count: 8,
    });
    const row1Hexes = row1.map((c) => c.hex);

    const row2 = suggestComplementaryColors(paletteColors, {
      excludeColors: [...paletteColors, ...row1Hexes],
      count: 8,
    });
    const row2Hexes = row2.map((c) => c.hex);

    const row3 = suggestComplementaryColors(
      pictureColors.length > 0 ? pictureColors : paletteColors,
      {
        excludeColors: [...baseExclude, ...row1Hexes, ...row2Hexes],
        count: 8,
      },
    );

    const row4 = getHarmoniesForColor(currentHex).slice(0, 8);
    return [...row1, ...row2, ...row3, ...row4];
  }, [paletteColors, pictureColors, currentHex]);

  const handleSelectSwatchAndClose = (hex: string) => {
    const norm = normalizeHex(hex);
    const next = hexToHsv(norm);
    hsvRef.current = next;
    setHsv(next);
    applyColor(norm, true);
  };

  return (
    <div
      className="ios-popover color-popover color-disc-popover"
      role="dialog"
      aria-label="Colors"
      style={style}
      onDragStart={(e) => e.preventDefault()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="popover-header color-disc-header">
        <button
          type="button"
          className="ios-close-circle"
          onClick={onStartEyedropper}
          aria-label="Sample color from canvas"
          title="Sample color from canvas"
        >
          <Pipette size={15} />
        </button>

        {/* Bold full-color selected swatch pill + tap-to-edit hex readout */}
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
              maxLength={7}
              aria-label="Hex color code"
              onChange={(e) => {
                const val = e.target.value;
                setHexDraft(val);
                if (isValidHex(val)) {
                  const norm = normalizeHex(val);
                  const next = hexToHsv(norm);
                  hsvRef.current = next;
                  setHsv(next);
                  onChange(norm, false);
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
              aria-label={`Selected color ${currentHex}, tap to edit hex code`}
              title="Selected color (tap to edit hex)"
              onClick={() => {
                setHexDraft(currentHex);
                setEditingHex(true);
              }}
            >
              {hexDraft}
            </button>
          )}
        </div>

        <button
          type="button"
          className="ios-close-circle"
          onClick={onClose}
          aria-label="Close color palette"
        >
          <X size={15} />
        </button>
      </div>

      {/* Main Picker Column (Icon Tabs + Picker) + Full-Height Right Swatch Rail */}
      <div className="color-disc-body">
        <div className="color-disc-main">
          {/* Icon Segmented Control (spans only the picker column, never over recent colors) */}
          <div className="color-mode-seg" role="tablist" aria-label="Color picker mode">
            {(
              [
                { id: 'grid', label: 'Grid', Icon: Grid3x3 },
                { id: 'spectrum', label: 'Disc', Icon: Disc },
                { id: 'sliders', label: 'Sliders', Icon: SlidersHorizontal },
                { id: 'suggested', label: 'Harmonies', Icon: Blend },
              ] as const
            ).map(({ id, label, Icon }) => (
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
                <Icon size={15} strokeWidth={2.1} aria-hidden="true" />
              </button>
            ))}
          </div>

          <div className="color-disc-panel">
            {pickerMode === 'spectrum' && (
            <div
              ref={discStageRef}
              className="color-disc-stage"
              role="application"
              aria-label="Circular color disc: outer ring adjusts hue, inner disc adjusts shade"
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
                activePointerRef.current = { id: e.pointerId, type: e.pointerType, zone };
                try {
                  e.currentTarget.setPointerCapture(e.pointerId);
                } catch {
                  // Ignore synthetic capture errors
                }
                updateFromDiscPointer(e.clientX, e.clientY, zone);
              }}
              onPointerMove={(e) => {
                const active = activePointerRef.current;
                if (!active || active.id !== e.pointerId) return;
                e.preventDefault();
                updateFromDiscPointer(e.clientX, e.clientY, active.zone);
              }}
              onPointerUp={(e) => {
                if (!activePointerRef.current || activePointerRef.current.id !== e.pointerId) return;
                activePointerRef.current = null;
                try {
                  if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                    e.currentTarget.releasePointerCapture(e.pointerId);
                  }
                } catch {
                  // Ignore synthetic capture errors
                }
              }}
              onPointerCancel={(e) => {
                if (!activePointerRef.current || activePointerRef.current.id !== e.pointerId) return;
                activePointerRef.current = null;
              }}
              onLostPointerCapture={(e) => {
                if (!activePointerRef.current || activePointerRef.current.id !== e.pointerId) return;
                activePointerRef.current = null;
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
            <div className="color-grid-board" role="radiogroup" aria-label="Color swatch grid">
              {COLOR_PICKER_GRID.map((hex) => {
                const active = hex === currentHex;
                return (
                  <button
                    key={hex}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    aria-label={`Select color ${hex}`}
                    title={hex}
                    className={`color-grid-cell ${active ? 'active' : ''}`}
                    style={{ backgroundColor: hex }}
                    onClick={() => handleSelectSwatchAndClose(hex)}
                  />
                );
              })}
            </div>
          )}

            {pickerMode === 'sliders' && (
              <div className="color-sliders-panel">
                <div className="color-slider-field">
                  <div className="ios-slider-header">
                    <span className="ios-slider-caption">Hue</span>
                    <span className="ios-slider-readout">{Math.round(hsv.h)}°</span>
                  </div>
                  <PointerRangeSlider
                    min={0}
                    max={359}
                    step={1}
                    value={Math.round(hsv.h)}
                    pencilOnly={pencilOnly}
                    ariaLabel="Hue"
                    variant="color"
                    fillGradient={HUE_GRADIENT}
                    thumbColor={pureHueHex}
                    onChange={(nextH) =>
                      applyHsv({ h: nextH, s: hsvRef.current.s, v: hsvRef.current.v })
                    }
                  />
                </div>

                <div className="color-slider-field">
                  <div className="ios-slider-header">
                    <span className="ios-slider-caption">Saturation</span>
                    <span className="ios-slider-readout">{Math.round(hsv.s)}%</span>
                  </div>
                  <PointerRangeSlider
                    min={0}
                    max={100}
                    step={1}
                    value={Math.round(hsv.s)}
                    pencilOnly={pencilOnly}
                    ariaLabel="Saturation"
                    variant="color"
                    fillGradient={`linear-gradient(to right, ${satStartHex}, ${satEndHex})`}
                    thumbColor={currentHex}
                    onChange={(nextS) =>
                      applyHsv({ h: hsvRef.current.h, s: nextS, v: hsvRef.current.v })
                    }
                  />
                </div>

                <div className="color-slider-field">
                  <div className="ios-slider-header">
                    <span className="ios-slider-caption">Brightness</span>
                    <span className="ios-slider-readout">{Math.round(hsv.v)}%</span>
                  </div>
                  <PointerRangeSlider
                    min={0}
                    max={100}
                    step={1}
                    value={Math.round(hsv.v)}
                    pencilOnly={pencilOnly}
                    ariaLabel="Brightness"
                    variant="color"
                    fillGradient={`linear-gradient(to right, #000000, ${valEndHex})`}
                    thumbColor={currentHex}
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
              aria-label="Harmonious color suggestions"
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
                    onClick={() => handleSelectSwatchAndClose(item.hex)}
                  />
                );
              })}
            </div>
          )}
          </div>
        </div>

        {/* Auto-populated Recent + Page + Sheet Swatches rail on the right (1-tap selects and closes) */}
        {autoSwatches.length > 0 && (
          <div className="color-disc-swatches" role="radiogroup" aria-label="Colors">
            {autoSwatches.map((hex) => {
              const active = hex === currentHex;
              const light = isLightColor(hex);
              return (
                <button
                  key={hex}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  aria-label={`Select color ${hex}`}
                  title={hex}
                  className={`color-disc-swatch ${active ? 'active' : ''}`}
                  style={{
                    backgroundColor: hex,
                    boxShadow: light
                      ? 'inset 0 0 0 1px rgba(0, 0, 0, 0.16)'
                      : 'inset 0 0 0 1px rgba(255, 255, 255, 0.16)',
                  }}
                  onClick={() => handleSelectSwatchAndClose(hex)}
                >
                  {active && (
                    <Check
                      size={12}
                      strokeWidth={3}
                      color={light ? '#1c1c1e' : '#ffffff'}
                      aria-hidden="true"
                    />
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
