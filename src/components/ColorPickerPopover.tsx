import React, { useEffect, useRef, useState } from 'react';
import { Check, Pipette, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import { clamp, hexToHsv, hsvToHex, isValidHex, normalizeHex } from '../lib/color';

interface ColorPickerPopoverProps {
  color: string;
  recentColors: string[];
  editingSwatchIndex: number | null;
  canRemoveSwatch: boolean;
  sheetTitle: string;
  onChange: (hex: string) => void;
  onReplaceSwatch: (index: number, hex: string) => void;
  onAddSwatch: (hex: string) => void;
  onRemoveSwatch: (index: number) => void;
  onResetPalette: () => void;
  onStartEyedropper: () => void;
  onClose: () => void;
}

export const ColorPickerPopover: React.FC<ColorPickerPopoverProps> = ({
  color,
  recentColors,
  editingSwatchIndex,
  canRemoveSwatch,
  sheetTitle,
  onChange,
  onReplaceSwatch,
  onAddSwatch,
  onRemoveSwatch,
  onResetPalette,
  onStartEyedropper,
  onClose,
}) => {
  const [hsv, setHsv] = useState(() => hexToHsv(color));
  const [hexDraft, setHexDraft] = useState(() => normalizeHex(color));
  const svRef = useRef<HTMLDivElement>(null);
  const hueRef = useRef<HTMLDivElement>(null);
  const draggingSv = useRef(false);
  const draggingHue = useRef(false);

  // Sync external color updates (e.g. eyedropper or switching target swatch)
  useEffect(() => {
    const norm = normalizeHex(color);
    if (norm !== hsvToHex(hsv.h, hsv.s, hsv.v)) {
      setHsv(hexToHsv(norm));
    }
    setHexDraft(norm);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [color]);

  const applyColor = (hex: string) => {
    setHexDraft(hex);
    onChange(hex);
  };

  const updateSvFromPointer = (clientX: number, clientY: number) => {
    const el = svRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const s = clamp(((clientX - rect.left) / rect.width) * 100, 0, 100);
    const v = clamp((1 - (clientY - rect.top) / rect.height) * 100, 0, 100);
    const next = { h: hsv.h, s, v };
    setHsv(next);
    applyColor(hsvToHex(next.h, next.s, next.v));
  };

  const updateHueFromPointer = (clientX: number) => {
    const el = hueRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const h = clamp(((clientX - rect.left) / rect.width) * 360, 0, 359.9);
    const next = { h, s: hsv.s, v: hsv.v };
    setHsv(next);
    applyColor(hsvToHex(next.h, next.s, next.v));
  };

  const pureHueHex = hsvToHex(hsv.h, 100, 100);
  const currentHex = hsvToHex(hsv.h, hsv.s, hsv.v);

  return (
    <div
      className="ios-popover color-popover"
      role="dialog"
      aria-label="Colors"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="popover-header">
        <button
          type="button"
          className="ios-close-circle"
          onClick={() => {
            onClose();
            onStartEyedropper();
          }}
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

      {/* 2D Saturation / Brightness Pad */}
      <div
        ref={svRef}
        className="sv-pad"
        style={{ backgroundColor: pureHueHex }}
        onPointerDown={(e) => {
          e.preventDefault();
          draggingSv.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
          updateSvFromPointer(e.clientX, e.clientY);
        }}
        onPointerMove={(e) => {
          if (!draggingSv.current) return;
          updateSvFromPointer(e.clientX, e.clientY);
        }}
        onPointerUp={() => {
          draggingSv.current = false;
        }}
        onPointerCancel={() => {
          draggingSv.current = false;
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
          e.preventDefault();
          draggingHue.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
          updateHueFromPointer(e.clientX);
        }}
        onPointerMove={(e) => {
          if (!draggingHue.current) return;
          updateHueFromPointer(e.clientX);
        }}
        onPointerUp={() => {
          draggingHue.current = false;
        }}
        onPointerCancel={() => {
          draggingHue.current = false;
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

      {/* Hex Input */}
      <div className="hex-row">
        <div className="hex-preview" style={{ backgroundColor: currentHex }} />
        <input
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
              setHsv(hexToHsv(norm));
              onChange(norm);
            }
          }}
          onBlur={() => setHexDraft(currentHex)}
        />
      </div>

      {/* Quick-Select Palette Customization Actions */}
      <div className="palette-edit-actions">
        {editingSwatchIndex !== null && (
          <button
            type="button"
            className="palette-action-btn primary"
            onClick={() => {
              onReplaceSwatch(editingSwatchIndex, currentHex);
              onClose();
            }}
          >
            <Check size={15} />
            <span>Save to Slot</span>
          </button>
        )}

        <button
          type="button"
          className={`palette-action-btn ${editingSwatchIndex === null ? 'primary' : ''}`}
          onClick={() => {
            onAddSwatch(currentHex);
            onClose();
          }}
        >
          <Plus size={15} />
          <span>Add Quick Color</span>
        </button>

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

      <div className="palette-footer-row">
        <span className="palette-tip">Tip: hold or right-click any swatch to edit</span>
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
          <span>Sheet Defaults</span>
        </button>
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
                setHsv(hexToHsv(hex));
                applyColor(hex);
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
};
