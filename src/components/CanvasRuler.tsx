import React, { useCallback, useMemo, useRef, useState } from 'react';
import { RotateCw, X } from 'lucide-react';
import { useI18n } from '../lib/i18n';
import {
  formatRulerAngle,
  normalizeRulerAngle,
  snapRulerAngle,
  type RulerState,
} from '../lib/rulerGeometry';

interface CanvasRulerProps {
  ruler: RulerState;
  onChange: (next: RulerState) => void;
  onClose: () => void;
}

interface TrackedPointer {
  x: number;
  y: number;
}

export const CanvasRuler: React.FC<CanvasRulerProps> = ({ ruler, onChange, onClose }) => {
  const { t } = useI18n();
  const [interacting, setInteracting] = useState(false);
  const [isSnappedAngle, setIsSnappedAngle] = useState(false);

  const rulerRef = useRef(ruler);
  rulerRef.current = ruler;
  const pointersRef = useRef<Map<number, TrackedPointer>>(new Map());
  const dragModeRef = useRef<'none' | 'move' | 'rotate' | 'two-finger'>('none');
  const dragOriginRef = useRef<{
    pointerX: number;
    pointerY: number;
    rulerX: number;
    rulerY: number;
    rulerAngleDeg: number;
    startPointerAngleDeg: number;
  } | null>(null);
  const twoFingerOriginRef = useRef<{
    midX: number;
    midY: number;
    angleDeg: number;
    rulerX: number;
    rulerY: number;
    rulerAngleDeg: number;
  } | null>(null);

  const ticks = useMemo(() => {
    const step = 8; // 8px minor tick, every 5th tick is major (40px)
    const pad = 16;
    const count = Math.floor((ruler.length - pad * 2) / step);
    const items: Array<{ x: number; major: boolean; mid: boolean; label?: number }> = [];
    for (let i = 0; i <= count; i++) {
      const major = i % 10 === 0;
      const mid = !major && i % 5 === 0;
      items.push({
        x: pad + i * step,
        major,
        mid,
        label: major && i > 0 && i < count ? i / 10 : undefined,
      });
    }
    return items;
  }, [ruler.length]);

  const clampPosition = useCallback((x: number, y: number) => {
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1024;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 768;
    const margin = 36;
    return {
      x: Math.min(Math.max(x, margin), Math.max(margin, vw - margin)),
      y: Math.min(Math.max(y, margin), Math.max(margin, vh - margin)),
    };
  }, []);

  const beginTwoFingerTransform = useCallback(() => {
    const pts = Array.from(pointersRef.current.values());
    if (pts.length < 2) return;
    const [a, b] = pts;
    const cur = rulerRef.current;
    dragModeRef.current = 'two-finger';
    twoFingerOriginRef.current = {
      midX: (a.x + b.x) * 0.5,
      midY: (a.y + b.y) * 0.5,
      angleDeg: (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI,
      rulerX: cur.x,
      rulerY: cur.y,
      rulerAngleDeg: cur.angleDeg,
    };
    setInteracting(true);
  }, []);

  const handleBodyPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('.canvas-ruler-close-btn')) return;

    e.stopPropagation();
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic pointer capture errors
    }

    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointersRef.current.size >= 2) {
      beginTwoFingerTransform();
      return;
    }

    const isRotateHandle = Boolean(target?.closest('.canvas-ruler-rotate-handle'));
    const cur = rulerRef.current;
    dragModeRef.current = isRotateHandle ? 'rotate' : 'move';
    dragOriginRef.current = {
      pointerX: e.clientX,
      pointerY: e.clientY,
      rulerX: cur.x,
      rulerY: cur.y,
      rulerAngleDeg: cur.angleDeg,
      startPointerAngleDeg: (Math.atan2(e.clientY - cur.y, e.clientX - cur.x) * 180) / Math.PI,
    };
    setInteracting(true);
  };

  const handleBodyPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!pointersRef.current.has(e.pointerId)) return;
    e.stopPropagation();
    e.preventDefault();
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    const cur = rulerRef.current;
    if (dragModeRef.current === 'two-finger' && pointersRef.current.size >= 2 && twoFingerOriginRef.current) {
      const pts = Array.from(pointersRef.current.values());
      const [a, b] = pts;
      const midX = (a.x + b.x) * 0.5;
      const midY = (a.y + b.y) * 0.5;
      const angleDeg = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
      const orig = twoFingerOriginRef.current;
      const nextPos = clampPosition(orig.rulerX + (midX - orig.midX), orig.rulerY + (midY - orig.midY));
      const { angleDeg: snappedDeg, snapped } = snapRulerAngle(orig.rulerAngleDeg + (angleDeg - orig.angleDeg));
      setIsSnappedAngle(snapped);
      onChange({ ...cur, x: nextPos.x, y: nextPos.y, angleDeg: snappedDeg });
      return;
    }

    const orig = dragOriginRef.current;
    if (!orig) return;

    if (dragModeRef.current === 'move') {
      const nextPos = clampPosition(
        orig.rulerX + (e.clientX - orig.pointerX),
        orig.rulerY + (e.clientY - orig.pointerY),
      );
      onChange({ ...cur, x: nextPos.x, y: nextPos.y });
    } else if (dragModeRef.current === 'rotate') {
      const curPointerAngle = (Math.atan2(e.clientY - orig.rulerY, e.clientX - orig.rulerX) * 180) / Math.PI;
      const rawDeg = orig.rulerAngleDeg + (curPointerAngle - orig.startPointerAngleDeg);
      const { angleDeg: snappedDeg, snapped } = snapRulerAngle(rawDeg);
      setIsSnappedAngle(snapped);
      onChange({ ...cur, angleDeg: snappedDeg });
    }
  };

  const handleBodyPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!pointersRef.current.has(e.pointerId)) return;
    e.stopPropagation();
    pointersRef.current.delete(e.pointerId);
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore synthetic capture errors
    }

    if (pointersRef.current.size === 1) {
      const remaining = Array.from(pointersRef.current.values())[0];
      const cur = rulerRef.current;
      dragModeRef.current = 'move';
      dragOriginRef.current = {
        pointerX: remaining.x,
        pointerY: remaining.y,
        rulerX: cur.x,
        rulerY: cur.y,
        rulerAngleDeg: cur.angleDeg,
        startPointerAngleDeg: 0,
      };
      twoFingerOriginRef.current = null;
      return;
    }

    if (pointersRef.current.size === 0) {
      dragModeRef.current = 'none';
      dragOriginRef.current = null;
      twoFingerOriginRef.current = null;
      setInteracting(false);
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    e.stopPropagation();
    const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
    if (Math.abs(delta) < 0.5) return;
    const step = delta > 0 ? 2 : -2;
    const nextRaw = normalizeRulerAngle(rulerRef.current.angleDeg + step);
    const { angleDeg, snapped } = snapRulerAngle(nextRaw);
    setIsSnappedAngle(snapped);
    onChange({ ...rulerRef.current, angleDeg });
  };

  if (!ruler.visible) return null;

  return (
    <div
      className={`canvas-ruler-overlay ${interacting ? 'is-interacting' : ''}`}
      style={{
        left: ruler.x,
        top: ruler.y,
        width: ruler.length,
        height: ruler.thickness,
        transform: `translate(-50%, -50%) rotate(${ruler.angleDeg}deg)`,
      }}
      role="region"
      aria-label={t('tools.ruler')}
      onPointerDown={handleBodyPointerDown}
      onPointerMove={handleBodyPointerMove}
      onPointerUp={handleBodyPointerUp}
      onPointerCancel={handleBodyPointerUp}
      onWheel={handleWheel}
    >
      {/* Crisp graduation ticks along both straight edges */}
      <svg
        className="canvas-ruler-ticks"
        viewBox={`0 0 ${ruler.length} ${ruler.thickness}`}
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        {ticks.map((tk) => {
          const len = tk.major ? 12 : tk.mid ? 8 : 5;
          return (
            <React.Fragment key={tk.x}>
              <line
                x1={tk.x}
                y1={0}
                x2={tk.x}
                y2={len}
                className={tk.major ? 'ruler-tick-major' : 'ruler-tick-minor'}
              />
              <line
                x1={tk.x}
                y1={ruler.thickness}
                x2={tk.x}
                y2={ruler.thickness - len}
                className={tk.major ? 'ruler-tick-major' : 'ruler-tick-minor'}
              />
            </React.Fragment>
          );
        })}
      </svg>

      {/* Left rotation grip */}
      <div
        className="canvas-ruler-rotate-handle is-left"
        title={t('tools.rulerRotateHint')}
        aria-label={t('tools.rulerRotateHint')}
      >
        <RotateCw size={13} strokeWidth={2.2} aria-hidden="true" />
      </div>

      {/* Center angle readout pill (counter-rotated so text stays upright) */}
      <div
        className={`canvas-ruler-angle-pill ${isSnappedAngle ? 'is-snapped' : ''}`}
        style={{ transform: `rotate(${-ruler.angleDeg}deg)` }}
        aria-live="polite"
      >
        {formatRulerAngle(ruler.angleDeg)}
      </div>

      {/* Right rotation grip + close button */}
      <div className="canvas-ruler-right-controls">
        <div
          className="canvas-ruler-rotate-handle is-right"
          title={t('tools.rulerRotateHint')}
          aria-label={t('tools.rulerRotateHint')}
        >
          <RotateCw size={13} strokeWidth={2.2} aria-hidden="true" />
        </div>
        <button
          type="button"
          className="canvas-ruler-close-btn"
          onClick={(e) => {
            e.stopPropagation();
            onClose();
          }}
          aria-label={t('tools.rulerHide')}
          title={t('tools.rulerHide')}
        >
          <X size={13} strokeWidth={2.5} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
};
