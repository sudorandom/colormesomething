import React, { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { clamp, hexToHsv, hsvToHex, isValidHex, normalizeHex } from '../lib/color';

interface ColorPickerPopoverProps {
  color: string;
  recentColors: string[];
  onChange: (hex: string) => void;
  onClose: () => void;
}

export const ColorPickerPopover: React.FC<ColorPickerPopoverProps> = ({
  color,
  recentColors,
  onChange,
  onClose,
}) => {
  const [hsv, setHsv] = useState(() => hexToHsv(color));
  const [hexDraft, setHexDraft] = useState(() => normalizeHex(color));
  const svRef = useRef<HTMLDivElement>(null);
  const hueRef = useRef<HTMLDivElement>(null);
  const draggingSv = useRef(false);
  const draggingHue = useRef(false);

  // Sync external color updates (e.g. eyedropper)
  useEffect(() => {
    const norm = normalizeHex(color);
    if (norm !== hsvToHex(hsv.h, hsv.s, hsv.v)) {
      setHsv(hexToHsv(norm));
    }
    setHexDraft(norm);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [color]);

  const updateSvFromPointer = (clientX: number, clientY: number) => {
    const el = svRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const s = clamp(((clientX - rect.left) / rect.width) * 100, 0, 100);
    const v = clamp((1 - (clientY - rect.top) / rect.height) * 100, 0, 100);
    const next = { h: hsv.h, s, v };
    setHsv(next);
    const hex = hsvToHex(next.h, next.s, next.v);
    setHexDraft(hex);
    onChange(hex);
  };

  const updateHueFromPointer = (clientX: number) => {
    const el = hueRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const h = clamp(((clientX - rect.left) / rect.width) * 360, 0, 359.9);
    const next = { h, s: hsv.s, v: hsv.v };
    setHsv(next);
    const hex = hsvToHex(next.h, next.s, next.v);
    setHexDraft(hex);
    onChange(hex);
  };

  const pureHueHex = hsvToHex(hsv.h, 100, 100);
  const currentHex = hsvToHex(hsv.h, hsv.s, hsv.v);

  return (
    <div
      className="popover-panel color-popover"
      role="dialog"
      aria-label="Custom color picker"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="popover-header">
        <h2 className="popover-title">Mix Any Color</h2>
        <button
          type="button"
          className="icon-btn"
          style={{ minWidth: 34, height: 34, padding: 0 }}
          onClick={onClose}
          aria-label="Close color picker"
        >
          <X size={18} />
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
                setHexDraft(hex);
                onChange(hex);
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
};
