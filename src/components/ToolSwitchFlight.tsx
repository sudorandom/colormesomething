import React, { useEffect, useId, useRef } from 'react';
import type { ConcreteStrokeTool } from '../lib/brushes/runtimeRegistry';
import { BrushToolArtwork, PaintBucketArtwork } from './brushes/uiRegistry';

export interface ToolSwitchFlightEvent {
  id: number;
  kind: 'fill' | 'brush';
  brush?: ConcreteStrokeTool;
  color: string;
  opacity: number;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  targetRotationDeg: number;
}

interface ToolSwitchFlightProps {
  flight: ToolSwitchFlightEvent;
  onArrive?: (flight: ToolSwitchFlightEvent) => void;
  onComplete: (id: number) => void;
}

const FLIGHT_DURATION_MS = 320;
const LAND_BURST_DURATION_MS = 360;

// Snappy takeoff with accelerating snap into the dock slot (matches EyedropperFlight feel)
function easeFlight(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  return 0.28 * t + 0.72 * t * t;
}

function quadBezier(p0: number, p1: number, p2: number, t: number): number {
  const inv = 1 - t;
  return inv * inv * p0 + 2 * inv * t * p1 + t * t * p2;
}

export const ToolSwitchFlight: React.FC<ToolSwitchFlightProps> = ({
  flight,
  onArrive,
  onComplete,
}) => {
  const toolNodeRef = useRef<HTMLDivElement>(null);
  const trail1Ref = useRef<HTMLDivElement>(null);
  const trail2Ref = useRef<HTMLDivElement>(null);
  const landRingRef = useRef<HTMLDivElement>(null);
  const onArriveRef = useRef(onArrive);
  const onCompleteRef = useRef(onComplete);
  onArriveRef.current = onArrive;
  onCompleteRef.current = onComplete;
  const gradId = `tsf-${useId().replace(/:/g, '')}`;

  useEffect(() => {
    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    const triggerDockLanding = () => {
      onArriveRef.current?.(flight);
      const target = document.querySelector<HTMLElement>(
        '.pk-tool-slot.selected, .pk-tool-primary, .pk-add-tool-btn, .pk-minimized-btn',
      );
      if (target) {
        target.classList.remove('is-tool-received');
        void target.offsetWidth;
        target.classList.add('is-tool-received');
        window.setTimeout(() => {
          target.classList.remove('is-tool-received');
        }, LAND_BURST_DURATION_MS);
      }
      if (landRingRef.current) {
        landRingRef.current.classList.add('active');
      }
    };

    if (reducedMotion) {
      triggerDockLanding();
      const timer = window.setTimeout(
        () => onCompleteRef.current(flight.id),
        LAND_BURST_DURATION_MS,
      );
      return () => window.clearTimeout(timer);
    }

    const { fromX, fromY, toX, toY, targetRotationDeg } = flight;
    const dx = toX - fromX;
    const dist = Math.hypot(dx, toY - fromY);
    // Graceful upward/sideways arc that lifts the tool cleanly out of the menu into the dock
    const ctrlX = (fromX + toX) * 0.5 + (dx >= 0 ? 18 : -18);
    const ctrlY = Math.min(fromY, toY) - Math.min(110, Math.max(36, dist * 0.26));
    const leanDeg = dx >= 0 ? 14 : -14;

    const startTime = performance.now();
    let rafId = 0;
    let landed = false;
    let finishTimer = 0;

    const placeTrail = (
      el: HTMLDivElement | null,
      rawT: number,
      scaleStart: number,
      scaleEnd: number,
      opacityMul: number,
    ) => {
      if (!el) return;
      if (rawT <= 0 || rawT >= 1) {
        el.style.opacity = '0';
        return;
      }
      const t = easeFlight(rawT);
      const x = quadBezier(fromX, ctrlX, toX, t);
      const y = quadBezier(fromY, ctrlY, toY, t);
      const scale = scaleStart + (scaleEnd - scaleStart) * t;
      const fadeOut = rawT > 0.88 ? Math.max(0, 1 - (rawT - 0.88) / 0.12) : 1;
      el.style.opacity = String(opacityMul * fadeOut);
      el.style.transform = `translate3d(${x}px, ${y}px, 0) translate(-50%, -50%) scale(${scale.toFixed(3)})`;
    };

    const tick = (now: number) => {
      const elapsed = now - startTime;
      const rawT = Math.min(1, elapsed / FLIGHT_DURATION_MS);
      const t = easeFlight(rawT);

      if (toolNodeRef.current) {
        if (rawT >= 1) {
          toolNodeRef.current.style.opacity = '0';
        } else {
          const x = quadBezier(fromX, ctrlX, toX, t);
          const y = quadBezier(fromY, ctrlY, toY, t);
          // Lift up slightly mid-flight then settle cleanly into dock scale
          const liftBoost = Math.sin(rawT * Math.PI) * 0.24;
          const scale = 1.04 + liftBoost - 0.04 * t;
          const rot = targetRotationDeg * t + Math.sin(rawT * Math.PI) * leanDeg;
          const fadeOut = rawT > 0.92 ? Math.max(0, 1 - (rawT - 0.92) / 0.08) : 1;
          toolNodeRef.current.style.opacity = String(fadeOut);
          toolNodeRef.current.style.transform = `translate3d(${x}px, ${y}px, 0) translate(-50%, -50%) rotate(${rot.toFixed(1)}deg) scale(${scale.toFixed(3)})`;
        }
      }

      placeTrail(trail1Ref.current, Math.max(0, (elapsed - 28) / FLIGHT_DURATION_MS), 0.78, 0.36, 0.48);
      placeTrail(trail2Ref.current, Math.max(0, (elapsed - 60) / FLIGHT_DURATION_MS), 0.52, 0.22, 0.28);

      if (rawT < 1) {
        rafId = requestAnimationFrame(tick);
      } else if (!landed) {
        landed = true;
        if (toolNodeRef.current) toolNodeRef.current.style.opacity = '0';
        if (trail1Ref.current) trail1Ref.current.style.opacity = '0';
        if (trail2Ref.current) trail2Ref.current.style.opacity = '0';
        triggerDockLanding();
        finishTimer = window.setTimeout(
          () => onCompleteRef.current(flight.id),
          LAND_BURST_DURATION_MS,
        );
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafId);
      if (finishTimer) window.clearTimeout(finishTimer);
    };
  }, [flight]);

  return (
    <div className="tool-flight-layer" aria-hidden="true">
      <div
        className="eyedropper-origin-ripple"
        style={{
          left: flight.fromX,
          top: flight.fromY,
          borderColor: flight.color,
        }}
      />
      <div
        ref={trail2Ref}
        className="eyedropper-flight-trail"
        style={{ backgroundColor: flight.color }}
      />
      <div
        ref={trail1Ref}
        className="eyedropper-flight-trail"
        style={{ backgroundColor: flight.color }}
      />
      <div ref={toolNodeRef} className="tool-flight-actor">
        {flight.kind === 'fill' ? (
          <svg className="tool-flight-svg" viewBox="0 6 44 58">
            <defs>
              <linearGradient id={gradId} x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stopColor="var(--pk-tool-barrel-lo)" />
                <stop offset="32%" stopColor="var(--pk-tool-barrel-hi)" />
                <stop offset="68%" stopColor="var(--pk-tool-barrel-mid)" />
                <stop offset="100%" stopColor="var(--pk-tool-barrel-lo)" />
              </linearGradient>
            </defs>
            <g transform="translate(1, 2) rotate(-14 22 36)">
              <PaintBucketArtwork color={flight.color} opacity={flight.opacity} gradId={gradId} />
            </g>
          </svg>
        ) : (
          <svg className="tool-flight-svg" viewBox="0 0 44 68">
            <defs>
              <linearGradient id={gradId} x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stopColor="var(--pk-tool-barrel-lo)" />
                <stop offset="32%" stopColor="var(--pk-tool-barrel-hi)" />
                <stop offset="68%" stopColor="var(--pk-tool-barrel-mid)" />
                <stop offset="100%" stopColor="var(--pk-tool-barrel-lo)" />
              </linearGradient>
            </defs>
            {flight.brush !== undefined && (
              <BrushToolArtwork
                tool={flight.brush}
                color={flight.color}
                opacity={flight.opacity}
                gradId={gradId}
              />
            )}
          </svg>
        )}
      </div>
      <div
        ref={landRingRef}
        className="eyedropper-land-ring"
        style={{
          left: flight.toX,
          top: flight.toY,
          borderColor: flight.color,
        }}
      />
    </div>
  );
};
