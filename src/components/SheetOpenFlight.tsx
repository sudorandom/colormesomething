import React, { useEffect, useRef, useState } from 'react';

export interface SheetOpenOriginRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface SheetOpenOrigin {
  rect: SheetOpenOriginRect;
  /** Final image shown as the sheet lands on the canvas (linework for fresh copy, colored artwork for continue) */
  imageUrl: string | null;
  /** Optional initial image matching the clicked gallery card before crossfading to `imageUrl` mid-flight */
  startImageUrl?: string | null;
  /** Natural width / height ratio of the artwork for exact canvas paper framing */
  aspectRatio?: number;
  borderRadius?: number;
  /** Apply outline CSS filter when `imageUrl` is an un-converted colored source fallback */
  isBwFallback?: boolean;
}

export interface SheetOpenFlightEvent extends SheetOpenOrigin {
  id: number;
}

interface SheetOpenFlightProps {
  flight: SheetOpenFlightEvent;
  onComplete: (id: number) => void;
}

const EXPAND_DURATION_MS = 340;
const SETTLE_HOLD_MS = 45;
const DISSOLVE_DURATION_MS = 140;

/**
 * Pure mirror of `ColoringCanvas.fitToStage` so the flying sheet lands pixel-exact
 * on top of `.paper-frame` before dissolving into the live interactive canvas.
 */
export function computeCanvasPaperTargetRect(
  stageRect: SheetOpenOriginRect,
  aspectRatio = 1,
): SheetOpenOriginRect {
  const safeRatio =
    Number.isFinite(aspectRatio) && aspectRatio > 0.1 && aspectRatio < 10 ? aspectRatio : 1;
  const isCompact = stageRect.width <= 680;
  const padX = isCompact ? 14 : 36;
  const padTop = isCompact ? 68 : 74;
  const padBottom = isCompact ? 136 : 108;
  const availW = Math.max(120, stageRect.width - padX * 2);
  const availH = Math.max(120, stageRect.height - padTop - padBottom);
  const targetW = Math.min(availW, availH * safeRatio);
  const targetH = targetW / safeRatio;
  return {
    left: stageRect.left + (stageRect.width - targetW) * 0.5,
    top: stageRect.top + padTop + (availH - targetH) * 0.5,
    width: targetW,
    height: targetH,
  };
}

// Smooth exponential ease-out: snappy lift off the card, calm settled landing onto the desk
function easeOutExpo(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  return 1 - Math.pow(2, -10 * t);
}

function measureStageRect(): SheetOpenOriginRect {
  if (typeof document !== 'undefined') {
    const stage = document.querySelector<HTMLElement>('.canvas-stage');
    if (stage) {
      const r = stage.getBoundingClientRect();
      if (r.width > 40 && r.height > 40) {
        return { left: r.left, top: r.top, width: r.width, height: r.height };
      }
    }
  }
  const w = typeof window !== 'undefined' ? window.innerWidth : 1024;
  const h = typeof window !== 'undefined' ? window.innerHeight : 768;
  return { left: 0, top: 0, width: w, height: h };
}

export const SheetOpenFlight: React.FC<SheetOpenFlightProps> = ({ flight, onComplete }) => {
  const cardRef = useRef<HTMLDivElement>(null);
  const startImgRef = useRef<HTMLImageElement>(null);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  const [resolvedRatio, setResolvedRatio] = useState<number>(() =>
    flight.aspectRatio && Number.isFinite(flight.aspectRatio) && flight.aspectRatio > 0.1
      ? flight.aspectRatio
      : 1,
  );
  const ratioRef = useRef(resolvedRatio);
  ratioRef.current = resolvedRatio;

  const hasCrossfade = Boolean(
    flight.startImageUrl && flight.imageUrl && flight.startImageUrl !== flight.imageUrl,
  );

  useEffect(() => {
    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reducedMotion || !flight.imageUrl) {
      onCompleteRef.current(flight.id);
      return;
    }

    const from = flight.rect;
    const fromRadius = flight.borderRadius ?? 12;
    const toRadius = 8;
    const stageRect = measureStageRect();
    const startTime = performance.now();
    let rafId = 0;

    const applyFrame = (now: number) => {
      const card = cardRef.current;
      if (!card) return;
      const elapsed = now - startTime;
      const target = computeCanvasPaperTargetRect(stageRect, ratioRef.current);

      if (elapsed < EXPAND_DURATION_MS) {
        const rawT = Math.min(1, elapsed / EXPAND_DURATION_MS);
        const t = easeOutExpo(rawT);
        const curLeft = from.left + (target.left - from.left) * t;
        const curTop = from.top + (target.top - from.top) * t;
        const curW = from.width + (target.width - from.width) * t;
        const curH = from.height + (target.height - from.height) * t;
        const curRadius = fromRadius + (toRadius - fromRadius) * t;

        card.style.transform = `translate3d(${curLeft.toFixed(2)}px, ${curTop.toFixed(2)}px, 0)`;
        card.style.width = `${curW.toFixed(2)}px`;
        card.style.height = `${curH.toFixed(2)}px`;
        card.style.borderRadius = `${curRadius.toFixed(1)}px`;
        card.style.opacity = '1';

        if (startImgRef.current && hasCrossfade) {
          // Crossfade cleanly from colored card thumbnail to fresh B&W outline mid-flight
          const fadeT = Math.max(0, Math.min(1, (rawT - 0.12) / 0.58));
          startImgRef.current.style.opacity = String(1 - fadeT);
        }

        rafId = requestAnimationFrame(applyFrame);
        return;
      }

      // Snap pixel-exact to target paper frame
      card.style.transform = `translate3d(${target.left.toFixed(2)}px, ${target.top.toFixed(2)}px, 0)`;
      card.style.width = `${target.width.toFixed(2)}px`;
      card.style.height = `${target.height.toFixed(2)}px`;
      card.style.borderRadius = `${toRadius}px`;
      if (startImgRef.current && hasCrossfade) {
        startImgRef.current.style.opacity = '0';
      }

      const afterLand = elapsed - EXPAND_DURATION_MS;
      if (afterLand < SETTLE_HOLD_MS) {
        card.style.opacity = '1';
        rafId = requestAnimationFrame(applyFrame);
        return;
      }

      const dissolveT = Math.min(1, (afterLand - SETTLE_HOLD_MS) / DISSOLVE_DURATION_MS);
      card.style.opacity = String(Math.max(0, 1 - dissolveT));
      if (dissolveT < 1) {
        rafId = requestAnimationFrame(applyFrame);
      } else {
        onCompleteRef.current(flight.id);
      }
    };

    // Paint initial frame synchronously so the sheet lifts seamlessly off the origin card
    applyFrame(startTime);
    rafId = requestAnimationFrame(applyFrame);
    return () => cancelAnimationFrame(rafId);
  }, [flight, hasCrossfade]);

  if (!flight.imageUrl) return null;

  return (
    <div className="sheet-open-flight-layer" aria-hidden="true">
      <div
        ref={cardRef}
        className="sheet-open-flight-paper"
        style={{
          transform: `translate3d(${flight.rect.left}px, ${flight.rect.top}px, 0)`,
          width: flight.rect.width,
          height: flight.rect.height,
          borderRadius: flight.borderRadius ?? 12,
        }}
      >
        <img
          src={flight.imageUrl}
          alt=""
          className={`sheet-open-flight-img${flight.isBwFallback ? ' thumb-img-bw-fallback' : ''}`}
          draggable={false}
          onLoad={(e) => {
            const im = e.currentTarget;
            if (im.naturalWidth > 0 && im.naturalHeight > 0 && !flight.aspectRatio) {
              const nextRatio = im.naturalWidth / im.naturalHeight;
              if (Number.isFinite(nextRatio) && nextRatio > 0.1 && nextRatio < 10) {
                ratioRef.current = nextRatio;
                setResolvedRatio(nextRatio);
              }
            }
          }}
        />
        {hasCrossfade && flight.startImageUrl && (
          <img
            ref={startImgRef}
            src={flight.startImageUrl}
            alt=""
            className="sheet-open-flight-img sheet-open-flight-img-start"
            draggable={false}
          />
        )}
      </div>
    </div>
  );
};
