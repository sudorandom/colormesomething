import { afterEach, describe, expect, it } from 'vitest';
import { StrokeTool } from '../../gen/coloring/v1/artwork_pb';
import { ArtworkEngine } from '../artworkEngine';
import type { PreparedLineArt } from '../lineArt';
import {
  buildProgressiveStrokePlan,
  ProgressiveStrokeSession,
} from '../progressiveStrokeReplay';
import { createStrokeOp } from '../storage';

function createMockCanvas(width = 120, height = 120) {
  const ops: string[] = [];
  const data = new Uint8ClampedArray(width * height * 4);
  const gradient = { addColorStop: () => {} };
  const style: Record<string, string> = { opacity: '0', zIndex: '' };

  const canvas: Record<string, unknown> = {
    width,
    height,
    style,
    ops,
    getContext: () => ctx,
    toDataURL: () => 'data:image/png;base64,AA==',
  };

  const ctx = {
    canvas,
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    shadowColor: 'transparent',
    shadowBlur: 0,
    save: () => ops.push('save'),
    restore: () => ops.push('restore'),
    beginPath: () => ops.push('beginPath'),
    closePath: () => ops.push('closePath'),
    moveTo: () => ops.push('moveTo'),
    lineTo: () => ops.push('lineTo'),
    quadraticCurveTo: () => ops.push('quadraticCurveTo'),
    arc: () => ops.push('arc'),
    ellipse: () => ops.push('ellipse'),
    rect: () => ops.push('rect'),
    fill: () => ops.push('fill'),
    stroke: () => ops.push('stroke'),
    fillRect: () => ops.push('fillRect'),
    clearRect: () => ops.push('clearRect'),
    drawImage: () => ops.push('drawImage'),
    translate: () => {},
    rotate: () => {},
    scale: () => {},
    setTransform: () => {},
    clip: () => {},
    createRadialGradient: () => gradient,
    createLinearGradient: () => gradient,
    createImageData: (w: number, h: number) => ({
      width: w,
      height: h,
      data: new Uint8ClampedArray(w * h * 4),
    }),
    getImageData: (_x: number, _y: number, w: number, h: number) => ({
      width: w,
      height: h,
      data: new Uint8ClampedArray(Math.max(1, w * h) * 4),
    }),
    putImageData: () => ops.push('putImageData'),
  };

  // Keep pixel buffer reference inspectable
  void data;
  return {
    canvas: canvas as unknown as HTMLCanvasElement,
    ops,
    style,
  };
}

function createStubLineArt(width = 120, height = 120): PreparedLineArt {
  return {
    width,
    height,
    boundaryMask: new Uint8Array(width * height),
    lineOverlayCanvas: createMockCanvas(width, height).canvas,
    traceGuideCanvas: createMockCanvas(width, height).canvas,
  };
}

const origDocument = globalThis.document;
const origImageData = globalThis.ImageData;

function installMockDocument(width = 120, height = 120) {
  (globalThis as unknown as { document: unknown }).document = {
    createElement: () => createMockCanvas(width, height).canvas,
  };
  if (typeof globalThis.ImageData === 'undefined') {
    (globalThis as unknown as { ImageData: unknown }).ImageData = class MockImageData {
      readonly data: Uint8ClampedArray;
      readonly width: number;
      readonly height: number;
      constructor(data: Uint8ClampedArray, w: number, h: number) {
        this.data = data;
        this.width = w;
        this.height = h;
      }
    };
  }
}

afterEach(() => {
  (globalThis as unknown as { document: unknown }).document = origDocument;
  (globalThis as unknown as { ImageData: unknown }).ImageData = origImageData;
});

describe('progressiveStrokeReplay', () => {
  it('returns null for single-point taps, tiny strokes, fast speed cutoffs, and extreme full-redraw strokes', () => {
    const tap = createStrokeOp({
      tool: StrokeTool.CRAYON,
      color: '#E63946',
      opacity: 0.9,
      size: 0.04,
      seed: 11,
      points: [{ x: 0.5, y: 0.5, pressure: 0.7, tilt: 0 }],
    });
    expect(tap.action.case).toBe('stroke');
    if (tap.action.case === 'stroke') {
      expect(buildProgressiveStrokePlan(tap.action.value, 1)).toBeNull();
    }

    const tiny = createStrokeOp({
      tool: StrokeTool.PEN,
      color: '#111111',
      opacity: 1,
      size: 0.02,
      seed: 12,
      points: [
        { x: 0.5, y: 0.5, pressure: 0.7, tilt: 0 },
        { x: 0.503, y: 0.502, pressure: 0.7, tilt: 0 },
      ],
    });
    if (tiny.action.case === 'stroke') {
      expect(buildProgressiveStrokePlan(tiny.action.value, 1)).toBeNull();
    }

    // Short stroke animates at 1x, but drops below 42ms threshold at 10x
    const shortLine = createStrokeOp({
      tool: StrokeTool.MARKER,
      color: '#38BDF8',
      opacity: 0.8,
      size: 0.03,
      seed: 13,
      points: [
        { x: 0.2, y: 0.2, pressure: 0.65, tilt: 0 },
        { x: 0.25, y: 0.2, pressure: 0.65, tilt: 0 },
      ],
    });
    if (shortLine.action.case === 'stroke') {
      expect(buildProgressiveStrokePlan(shortLine.action.value, 1)).not.toBeNull();
      expect(buildProgressiveStrokePlan(shortLine.action.value, 10)).toBeNull();
    }

    // Huge Watercolor stroke (>1200 pts) falls back cleanly to canonical render
    const hugePts = Array.from({ length: 1250 }, (_, i) => ({
      x: 0.1 + (i / 1250) * 0.8,
      y: 0.5 + Math.sin(i * 0.05) * 0.1,
      pressure: 0.6,
      tilt: 0,
    }));
    const hugeWatercolor = createStrokeOp({
      tool: StrokeTool.WATERCOLOR,
      color: '#2A9D8F',
      opacity: 0.6,
      size: 0.05,
      seed: 14,
      points: hugePts,
    });
    if (hugeWatercolor.action.case === 'stroke') {
      expect(buildProgressiveStrokePlan(hugeWatercolor.action.value, 1)).toBeNull();
    }
  });

  it('subdivides sparse RDP-simplified straight strokes and generates monotonic cumulative progress', () => {
    const straightPen = createStrokeOp({
      tool: StrokeTool.PEN,
      color: '#1D3557',
      opacity: 1,
      size: 0.015,
      seed: 15,
      points: [
        { x: 0.1, y: 0.2, pressure: 0.3, tilt: 0.1, twist: 350, azimuth: 0, dtMs: 0 },
        { x: 0.9, y: 0.2, pressure: 0.9, tilt: 0.5, twist: 10, azimuth: 1, dtMs: 240 },
      ],
    });

    expect(straightPen.action.case).toBe('stroke');
    if (straightPen.action.case !== 'stroke') return;

    const plan = buildProgressiveStrokePlan(straightPen.action.value, 1);
    expect(plan).not.toBeNull();
    if (!plan) return;

    expect(plan.points.length).toBeGreaterThan(20);
    expect(plan.cumProgress[0]).toBe(0);
    expect(plan.cumProgress[plan.cumProgress.length - 1]).toBe(1);
    for (let i = 1; i < plan.cumProgress.length; i++) {
      expect(plan.cumProgress[i]).toBeGreaterThanOrEqual(plan.cumProgress[i - 1]);
    }

    // Shortest-angle twist interpolation across 350 deg -> 10 deg passes near 360/0, not 180
    const mid = plan.points[Math.floor(plan.points.length / 2)];
    expect(mid.x).toBeGreaterThan(0.4);
    expect(mid.x).toBeLessThan(0.6);
    expect(Math.abs(((mid.twist ?? 0) + 180) % 360 - 180)).toBeLessThan(20);
  });

  it('uses recorded dtMs timing when present while clamping huge stalls', () => {
    const timedPen = createStrokeOp({
      tool: StrokeTool.PEN,
      color: '#000000',
      opacity: 1,
      size: 0.014,
      seed: 16,
      points: [
        { x: 0.1, y: 0.5, pressure: 0.7, tilt: 0, dtMs: 0 },
        { x: 0.3, y: 0.5, pressure: 0.7, tilt: 0, dtMs: 50 },
        { x: 0.5, y: 0.5, pressure: 0.7, tilt: 0, dtMs: 5000 }, // huge pause clamped to 90ms
        { x: 0.7, y: 0.5, pressure: 0.7, tilt: 0, dtMs: 60 },
      ],
    });

    if (timedPen.action.case !== 'stroke') return;
    const plan = buildProgressiveStrokePlan(timedPen.action.value, 1);
    expect(plan).not.toBeNull();
    if (!plan) return;

    expect(plan.usedRecordedTiming).toBe(true);
    // Clamped sum is 50 + 90 + 60 = 200ms -> 200 * 0.65 = 130ms (not 3,000+ ms!)
    expect(plan.baseDurationMs).toBeGreaterThanOrEqual(110);
    expect(plan.baseDurationMs).toBeLessThan(250);
  });

  it('scales duration proportionally for marathon mega-strokes (like 25k-pt Lissajous curves) without over-subdividing', () => {
    const shortOp = createStrokeOp({
      tool: StrokeTool.PEN,
      color: '#2A9D8F',
      opacity: 1,
      size: 0.015,
      seed: 20,
      points: [
        { x: 0.2, y: 0.2, pressure: 0.7, tilt: 0 },
        { x: 0.4, y: 0.2, pressure: 0.7, tilt: 0 },
      ],
    });
    const megaPts = Array.from({ length: 25000 }, (_, i) => {
      const t = (i / 25000) * Math.PI * 24;
      return {
        x: 0.5 + Math.sin(t * 3) * 0.4,
        y: 0.5 + Math.cos(t * 4) * 0.4,
        pressure: 0.7,
        tilt: 0,
      };
    });
    const megaOp = createStrokeOp({
      tool: StrokeTool.PEN,
      color: '#E63946',
      opacity: 1,
      size: 0.015,
      seed: 21,
      points: megaPts,
    });

    if (shortOp.action.case !== 'stroke' || megaOp.action.case !== 'stroke') return;
    const shortPlan = buildProgressiveStrokePlan(shortOp.action.value, 1);
    const megaPlan = buildProgressiveStrokePlan(megaOp.action.value, 1);

    expect(shortPlan).not.toBeNull();
    expect(megaPlan).not.toBeNull();
    if (!shortPlan || !megaPlan) return;

    expect(megaPlan.baseDurationMs).toBeGreaterThan(shortPlan.baseDurationMs * 6);
    expect(megaPlan.baseDurationMs).toBe(3600);
    // Dense 25k-point curve is kept as-is without unnecessary extra subdivision
    expect(megaPlan.points.length).toBe(25000);
  });

  it('animates visible scratch strokes with over-lines z-index, cleans up on cancel, and commits canonically', () => {
    installMockDocument(120, 120);
    const lineArt = createStubLineArt(120, 120);
    const paint = createMockCanvas(120, 120);
    const scratch = createMockCanvas(120, 120);
    const over = createMockCanvas(120, 120);
    const engine = new ArtworkEngine(lineArt, paint.canvas, scratch.canvas, over.canvas);

    const op = createStrokeOp({
      tool: StrokeTool.CRAYON,
      color: '#F77F00',
      opacity: 0.85,
      size: 0.04,
      seed: 17,
      paintOverLines: true,
      points: Array.from({ length: 12 }, (_, i) => ({
        x: 0.1 + i * 0.06,
        y: 0.5,
        pressure: 0.7,
        tilt: 0.2,
      })),
    });

    expect(op.action.case).toBe('stroke');
    if (op.action.case !== 'stroke') return;
    const plan = buildProgressiveStrokePlan(op.action.value, 1);
    expect(plan).not.toBeNull();
    if (!plan) return;

    // 1. Test cancel path: preview renders on scratch layer, leaves renderedCount untouched on cancel
    const cancelled = new ProgressiveStrokeSession(engine, op, plan, {
      visibleScratchEl: scratch.canvas,
    });
    expect(scratch.style.zIndex).toBe('5');
    expect(Number(scratch.style.opacity)).toBeCloseTo(0.85, 2);
    expect(cancelled.advanceTo(0.4)).toBe(true);
    expect(cancelled.advanceTo(0.4)).toBe(false); // monotonic: no redundant draw
    expect(engine.renderedCount).toBe(0);
    cancelled.cancel();
    expect(scratch.style.opacity).toBe('0');
    expect(scratch.style.zIndex).toBe('');
    expect(engine.renderedCount).toBe(0);

    // 2. Test commitCanonical path: advances smoothly then commits canonical step 1
    const committed = new ProgressiveStrokeSession(engine, op, plan, {
      visibleScratchEl: scratch.canvas,
    });
    expect(committed.advanceTo(0.25)).toBe(true);
    expect(committed.advanceTo(0.75)).toBe(true);
    committed.commitCanonical([op], 1);
    expect(engine.renderedCount).toBe(1);
    expect(engine.hasOverPaint).toBe(true);
    expect(scratch.style.opacity).toBe('0');
    expect(scratch.style.zIndex).toBe('');
    engine.dispose();
  });

  it('animates direct-blend, live-composite, custom, and offscreen strokes across all brush pipelines cleanly', () => {
    installMockDocument(120, 120);
    const toolsToTest = [
      StrokeTool.PENCIL,
      StrokeTool.MARKER,
      StrokeTool.ERASER,
      StrokeTool.WATERCOLOR,
      StrokeTool.SMUDGE,
      StrokeTool.NEON,
      StrokeTool.GLITTER,
      StrokeTool.SPLATTER,
    ];

    for (const tool of toolsToTest) {
      const lineArt = createStubLineArt(120, 120);
      const engine = new ArtworkEngine(lineArt);
      const op = createStrokeOp({
        tool,
        color: '#8338EC',
        opacity: 0.7,
        size: 0.04,
        seed: 18 + tool,
        clipToRegion: tool !== StrokeTool.ERASER,
        points: Array.from({ length: 10 }, (_, i) => ({
          x: 0.15 + i * 0.07,
          y: 0.4 + Math.sin(i) * 0.05,
          pressure: 0.75,
          tilt: 0.15,
        })),
      });
      if (op.action.case !== 'stroke') continue;
      const plan = buildProgressiveStrokePlan(op.action.value, 1);
      expect(plan, `expected plan for tool ${tool}`).not.toBeNull();
      if (!plan) continue;

      // Offscreen mode (visibleScratchEl: null, used by video export)
      const session = new ProgressiveStrokeSession(engine, op, plan, {
        visibleScratchEl: null,
      });
      expect(session.advanceTo(0.3)).toBe(true);
      expect(session.advanceTo(0.7)).toBe(true);
      expect(session.advanceTo(1)).toBe(true);
      session.commitCanonical([op], 1);
      expect(engine.renderedCount).toBe(1);
      engine.dispose();
    }
  });
});
