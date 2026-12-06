import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Pipette, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import {
  clamp,
  COLOR_PICKER_GRID,
  getHarmoniesForColor,
  hexToHsv,
  hsvToHex,
  isValidHex,
  normalizeHex,
  readStoredColorPickerPrefs,
  suggestComplementaryColors,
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
  recentColors: string[];
  editingSwatchIndex: number | null;
  canRemoveSwatch: boolean;
  sheetTitle: string;
  pencilOnly?: boolean;
  style?: React.CSSProperties;
  onChange: (hex: string) => void;
  onAddSwatch: (hex: string) => void;
  onRemoveSwatch: (index: number) => void;
  onResetPalette: () => void;
  onStartEyedropper: () => void;
  onClose: () => void;
}

const HUE_GRADIENT =
  'linear-gradient(to right, #ff0000 0%, #ffff00 17%, #00ff00 33%, #00ffff 50%, #0000ff 67%, #ff00ff 83%, #ff0000 100%)';

export const ColorPickerPopover: React.FC<ColorPickerPopoverProps> = ({
  color,
  paletteColors,
  pictureColors,
  recentColors,
  editingSwatchIndex,
  canRemoveSwatch,
  sheetTitle,
  pencilOnly = false,
  style,
  onChange,
  onAddSwatch,
  onRemoveSwatch,
  onResetPalette,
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
  const svRef = useRef<HTMLDivElement>(null);
  const hueRef = useRef<HTMLDivElement>(null);
  const svPointerRef = useRef<{ id: number; type: string } | null>(null);
  const huePointerRef = useRef<{ id: number; type: string } | null>(null);

  useEffect(() => {
    svPointerRef.current = null;
    huePointerRef.current = null;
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

  // Sync external color updates (e.g. eyedropper or switching target swatch)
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

  const applyColor = (hex: string) => {
    const norm = normalizeHex(hex);
    setHexDraft(norm);
    onChange(norm);
  };

  const applyHsv = (next: { h: number; s: number; v: number }) => {
    hsvRef.current = next;
    setHsv(next);
    applyColor(hsvToHex(next.h, next.s, next.v));
  };

  const updateSvFromPointer = (clientX: number, clientY: number) => {
    const el = svRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const s = clamp(((clientX - rect.left) / rect.width) * 100, 0, 100);
    const v = clamp((1 - (clientY - rect.top) / rect.height) * 100, 0, 100);
    applyHsv({ h: hsvRef.current.h, s, v });
  };

  const updateHueFromPointer = (clientX: number) => {
    const el = hueRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const h = clamp(((clientX - rect.left) / rect.width) * 360, 0, 359.9);
    applyHsv({ h, s: hsvRef.current.s, v: hsvRef.current.v });
  };

  const pureHueHex = hsvToHex(hsv.h, 100, 100);
  const currentHex = hsvToHex(hsv.h, hsv.s, hsv.v);
  const satStartHex = hsvToHex(hsv.h, 0, hsv.v);
  const satEndHex = hsvToHex(hsv.h, 100, hsv.v);
  const valEndHex = hsvToHex(hsv.h, hsv.s, 100);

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

  return (
    <div
      className="ios-popover color-popover"
      role="dialog"
      aria-label="Colors"
      style={style}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="popover-header">
        <button
          type="button"
          className="ios-close-circle"
          onClick={onStartEyedropper}
          aria-label="Sample color from canvas"
          title="Sample color from canvas"
        >
          <Pipette size={15} />
        </button>
        <h2 className="popover-title">
          {editingSwatchIndex !== null ? `Edit Color #${editingSwatchIndex + 1}` : 'Colors'}
        </h2>
        <button
          type="button"
          className="ios-close-circle"
          onClick={onClose}
          aria-label="Close color picker"
        >
          <X size={15} />
        </button>
      </div>

      {/* Picker Mode Segmented Control */}
      <div className="color-mode-seg" role="tablist" aria-label="Color picker mode">
        {(
          [
            { id: 'spectrum', label: 'Spectrum' },
            { id: 'grid', label: 'Grid' },
            { id: 'sliders', label: 'Sliders' },
            { id: 'suggested', label: 'Suggested' },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={pickerMode === tab.id}
            className={`color-mode-tab ${pickerMode === tab.id ? 'active' : ''}`}
            onClick={() => setPickerMode(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {pickerMode === 'spectrum' && (
        <>
          {/* 2D Saturation / Brightness Pad */}
          <div
            ref={svRef}
            className="sv-pad"
            style={{ backgroundColor: pureHueHex }}
            onPointerDown={(e) => {
              if (e.pointerType === 'mouse' && e.button !== 0) return;
              if (
                shouldIgnoreControlTouch({
                  pencilOnly,
                  pointerType: e.pointerType,
                  width: e.width,
                  height: e.height,
                  penActive: svPointerRef.current?.type === 'pen' || penInteraction.isPenActive(),
                  lastPenUpAt: penInteraction.getLastPenUpAt(),
                  now: performance.now(),
                })
              ) {
                return;
              }
              const current = svPointerRef.current;
              if (current && current.id !== e.pointerId) {
                if (!shouldTakeControlPointer(current, { id: e.pointerId, type: e.pointerType, isPrimary: e.isPrimary })) {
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
              if (editingHex) setEditingHex(false);
              e.preventDefault();
              e.stopPropagation();
              svPointerRef.current = { id: e.pointerId, type: e.pointerType };
              try {
                e.currentTarget.setPointerCapture(e.pointerId);
              } catch {
                // Ignore synthetic capture errors
              }
              updateSvFromPointer(e.clientX, e.clientY);
            }}
            onPointerMove={(e) => {
              if (!svPointerRef.current || svPointerRef.current.id !== e.pointerId) return;
              e.preventDefault();
              updateSvFromPointer(e.clientX, e.clientY);
            }}
            onPointerUp={(e) => {
              if (!svPointerRef.current || svPointerRef.current.id !== e.pointerId) return;
              svPointerRef.current = null;
              try {
                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                  e.currentTarget.releasePointerCapture(e.pointerId);
                }
              } catch {
                // Ignore synthetic capture errors
              }
            }}
            onPointerCancel={(e) => {
              if (!svPointerRef.current || svPointerRef.current.id !== e.pointerId) return;
              svPointerRef.current = null;
            }}
            onLostPointerCapture={(e) => {
              if (!svPointerRef.current || svPointerRef.current.id !== e.pointerId) return;
              svPointerRef.current = null;
            }}
          >
            <div className="sv-white-grad" />
            <div className="sv-black-grad" />
            <div
              className="sv-thumb"
              style={{
                left: `${hsv.s}%`,
                top: `${100 - hsv.v}%`,
                backgroundColor: currentHex,
              }}
            />
          </div>

          {/* Hue Slider */}
          <div
            ref={hueRef}
            className="hue-bar"
            onPointerDown={(e) => {
              if (e.pointerType === 'mouse' && e.button !== 0) return;
              if (
                shouldIgnoreControlTouch({
                  pencilOnly,
                  pointerType: e.pointerType,
                  width: e.width,
                  height: e.height,
                  penActive: huePointerRef.current?.type === 'pen' || penInteraction.isPenActive(),
                  lastPenUpAt: penInteraction.getLastPenUpAt(),
                  now: performance.now(),
                })
              ) {
                return;
              }
              const current = huePointerRef.current;
              if (current && current.id !== e.pointerId) {
                if (!shouldTakeControlPointer(current, { id: e.pointerId, type: e.pointerType, isPrimary: e.isPrimary })) {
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
              if (editingHex) setEditingHex(false);
              e.preventDefault();
              e.stopPropagation();
              huePointerRef.current = { id: e.pointerId, type: e.pointerType };
              try {
                e.currentTarget.setPointerCapture(e.pointerId);
              } catch {
                // Ignore synthetic capture errors
              }
              updateHueFromPointer(e.clientX);
            }}
            onPointerMove={(e) => {
              if (!huePointerRef.current || huePointerRef.current.id !== e.pointerId) return;
              e.preventDefault();
              updateHueFromPointer(e.clientX);
            }}
            onPointerUp={(e) => {
              if (!huePointerRef.current || huePointerRef.current.id !== e.pointerId) return;
              huePointerRef.current = null;
              try {
                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                  e.currentTarget.releasePointerCapture(e.pointerId);
                }
              } catch {
                // Ignore synthetic capture errors
              }
            }}
            onPointerCancel={(e) => {
              if (!huePointerRef.current || huePointerRef.current.id !== e.pointerId) return;
              huePointerRef.current = null;
            }}
            onLostPointerCapture={(e) => {
              if (!huePointerRef.current || huePointerRef.current.id !== e.pointerId) return;
              huePointerRef.current = null;
            }}
          >
            <div
              className="hue-thumb"
              style={{
                left: `${(hsv.h / 360) * 100}%`,
                backgroundColor: pureHueHex,
              }}
            />
          </div>
        </>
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
                onClick={() => {
                  const next = hexToHsv(hex);
                  hsvRef.current = next;
                  setHsv(next);
                  applyColor(hex);
                }}
              />
            );
          })}
        </div>
      )}

      {pickerMode === 'sliders' && (
        <div className="color-sliders-panel">
          <div className="ios-slider-row">
            <span className="ios-slider-caption">Hue</span>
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
              onChange={(nextH) => applyHsv({ h: nextH, s: hsvRef.current.s, v: hsvRef.current.v })}
            />
            <span className="ios-slider-readout">{Math.round(hsv.h)}°</span>
          </div>

          <div className="ios-slider-row">
            <span className="ios-slider-caption">Saturate</span>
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
              onChange={(nextS) => applyHsv({ h: hsvRef.current.h, s: nextS, v: hsvRef.current.v })}
            />
            <span className="ios-slider-readout">{Math.round(hsv.s)}%</span>
          </div>

          <div className="ios-slider-row">
            <span className="ios-slider-caption">Bright</span>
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
              onChange={(nextV) => applyHsv({ h: hsvRef.current.h, s: hsvRef.current.s, v: nextV })}
            />
            <span className="ios-slider-readout">{Math.round(hsv.v)}%</span>
          </div>
        </div>
      )}

      {pickerMode === 'suggested' && (
        <div
          className="color-grid-board suggested-grid-board"
          role="radiogroup"
          aria-label="Complementary color suggestions"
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
                onClick={() => {
                  const next = hexToHsv(item.hex);
                  hsvRef.current = next;
                  setHsv(next);
                  applyColor(item.hex);
                }}
              />
            );
          })}
        </div>
      )}

      {/* Hex Readout (tap to edit so iPadOS Scribble never intercepts stylus drags) + Reset Defaults */}
      <div className="hex-row">
        <div className="hex-preview" style={{ backgroundColor: currentHex }} />
        {editingHex ? (
          <input
            ref={hexInputRef}
            type="text"
            className="hex-input"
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
                onChange(norm);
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
            className="hex-input hex-input-btn"
            aria-label={`Hex color code ${currentHex}, tap to edit`}
            title="Tap to edit hex color"
            onClick={() => {
              setHexDraft(currentHex);
              setEditingHex(true);
            }}
          >
            {hexDraft}
          </button>
        )}
        <button
          type="button"
          className="palette-reset-btn"
          onClick={() => {
            onResetPalette();
            onClose();
          }}
          title={`Reset quick colors to ${sheetTitle} defaults`}
        >
          <RotateCcw size={13} />
          <span>Defaults</span>
        </button>
      </div>

      {/* Quick-Select Palette Customization Actions */}
      <div className="palette-edit-actions">
        {editingSwatchIndex !== null ? (
          <button
            type="button"
            className="palette-action-btn primary"
            onClick={onClose}
          >
            <Check size={15} />
            <span>Done</span>
          </button>
        ) : (
          <button
            type="button"
            className="palette-action-btn primary"
            onClick={() => {
              onAddSwatch(currentHex);
              onClose();
            }}
          >
            <Plus size={15} />
            <span>Add Quick Color</span>
          </button>
        )}

        {editingSwatchIndex !== null && canRemoveSwatch && (
          <button
            type="button"
            className="palette-action-btn danger"
            onClick={() => {
              onRemoveSwatch(editingSwatchIndex);
              onClose();
            }}
            aria-label="Remove this quick color"
            title="Remove this quick color"
          >
            <Trash2 size={15} />
          </button>
        )}
      </div>

      {recentColors.length > 0 && (
        <div className="recent-colors-row" aria-label="Recent custom colors">
          {recentColors.map((hex) => (
            <button
              key={hex}
              type="button"
              className="recent-swatch"
              style={{ backgroundColor: hex }}
              aria-label={`Select recent color ${hex}`}
              onClick={() => {
                const next = hexToHsv(hex);
                hsvRef.current = next;
                setHsv(next);
                applyColor(hex);
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
};
