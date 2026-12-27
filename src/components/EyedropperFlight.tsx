import React, { useEffect, useRef } from 'react';

export interface EyedropperFlightEvent {
  id: number;
  hex: string;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  toastMessage?: string;
}

interface EyedropperFlightProps {
  flight: EyedropperFlightEvent;
  onArrive?: (flight: EyedropperFlightEvent) => void;
  onComplete: (id: number) => void;
}

const FLIGHT_DURATION_MS = 160;
const LAND_BURST_DURATION_MS = 200;
const LAND_TRIGGER_T = 0.72;

// Smooth launch accelerating into a crisp impact on the color wheel
function easeFlight(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  return 0.32 * t + 0.68 * t * t;
}

function quadBezier(p0: number, p1: number, p2: number, t: number): number {
  const inv = 1 - t;
  return inv * inv * p0 + 2 * inv * t * p1 + t * t * p2;
}

export const EyedropperFlight: React.FC<EyedropperFlightProps> = ({
  flight,
  onArrive,
  onComplete,
}) => {
  const orbRef = useRef<HTMLDivElement>(null);
  const trail1Ref = useRef<HTMLDivElement>(null);
  const trail2Ref = useRef<HTMLDivElement>(null);
  const landRingRef = useRef<HTMLDivElement>(null);
  const onArriveRef = useRef(onArrive);
  const onCompleteRef = useRef(onComplete);
  onArriveRef.current = onArrive;
  onCompleteRef.current = onComplete;

  useEffect(() => {
    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    const triggerDockLanding = () => {
      onArriveRef.current?.(flight);
      const target =
        document.querySelector<HTMLElement>('.pk-wheel-btn') ??
        document.querySelector<HTMLElement>('.pk-minimized-btn') ??
        document.querySelector<HTMLElement>('.pk-tool-slot.selected') ??
        document.querySelector<HTMLElement>('.pk-tool-primary');
      if (target) {
        target.style.setProperty('--received-color', flight.hex);
        target.classList.remove('is-color-received');
        // Force reflow so rapid consecutive picks replay the landing pop
        void target.offsetWidth;
        target.classList.add('is-color-received');
        window.setTimeout(() => {
          target.classList.remove('is-color-received');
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

    const { fromX, fromY, toX, toY } = flight;
    const dist = Math.hypot(toX - fromX, toY - fromY);
    // Arc gently upward for a crisp, organic trajectory toward the action bar
    const ctrlX = (fromX + toX) * 0.5;
    const ctrlY = Math.min(fromY, toY) - Math.min(96, Math.max(28, dist * 0.22));

    const startTime = performance.now();
    let rafId = 0;
    let landed = false;
    let finishTimer = 0;

    const placeNode = (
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
      const fadeOut = rawT > 0.92 ? Math.max(0, 1 - (rawT - 0.92) / 0.08) : 1;
      el.style.opacity = String(opacityMul * fadeOut);
      el.style.transform = `translate3d(${x}px, ${y}px, 0) translate(-50%, -50%) scale(${scale.toFixed(3)})`;
    };

    const tick = (now: number) => {
      const elapsed = now - startTime;
      const rawT = Math.min(1, elapsed / FLIGHT_DURATION_MS);

      placeNode(orbRef.current, rawT, 1.18, 0.66, 1);
      placeNode(trail1Ref.current, Math.max(0, (elapsed - 34) / FLIGHT_DURATION_MS), 0.82, 0.42, 0.54);
      placeNode(trail2Ref.current, Math.max(0, (elapsed - 68) / FLIGHT_DURATION_MS), 0.56, 0.26, 0.3);

      if (!landed && rawT >= LAND_TRIGGER_T) {
        landed = true;
        triggerDockLanding();
      }

      if (rawT < 1) {
        rafId = requestAnimationFrame(tick);
      } else {
        if (orbRef.current) orbRef.current.style.opacity = '0';
        if (trail1Ref.current) trail1Ref.current.style.opacity = '0';
        if (trail2Ref.current) trail2Ref.current.style.opacity = '0';
        if (!landed) {
          landed = true;
          triggerDockLanding();
        }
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
    <div className="eyedropper-flight-layer" aria-hidden="true">
      <div
        className="eyedropper-origin-ripple"
        style={{
          left: flight.fromX,
          top: flight.fromY,
          borderColor: flight.hex,
        }}
      />
      <div
        ref={trail2Ref}
        className="eyedropper-flight-trail"
        style={{ backgroundColor: flight.hex }}
      />
      <div
        ref={trail1Ref}
        className="eyedropper-flight-trail"
        style={{ backgroundColor: flight.hex }}
      />
      <div
        ref={orbRef}
        className="eyedropper-flight-orb"
        style={{ backgroundColor: flight.hex }}
      />
      <div
        ref={landRingRef}
        className="eyedropper-land-ring"
        style={{
          left: flight.toX,
          top: flight.toY,
          borderColor: flight.hex,
        }}
      />
    </div>
  );
};
