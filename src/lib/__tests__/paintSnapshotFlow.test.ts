import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  StrokeTool,
  type DrawingOperation,
} from '../../gen/coloring/v1/artwork_pb';
import {
  ArtworkEngine,
  computePersistedSnapshotTargetStep,
  computeReplayKeyframeSteps,
  estimateOperationRenderCost,
  PERSISTED_SNAPSHOT_OFFSET,
  renderReplayFilmstripAsync,
} from '../artworkEngine';
import {
  analyzeOperationDiff,
  computeCanvasRenderSignature,
  hydrateAndRenderWithBaseSnapshot,
  persistEngineBaseSnapshot,
  shouldHydrateBaseSnapshot,
  type DecodedDrawable,
  type PaintSnapshotFlowDeps,
} from '../paintSnapshotFlow';
import {
  clearRenderCacheMemoryForTests,
  computePaintSnapshotFingerprint,
  deletePaintSnapshot,
  readBasePaintSnapshot,
  resetRenderCacheDb,
  writePaintSnapshot,
} from '../renderCache';
import {
  compositeScratchStroke,
  computeArtworkFillRegion,
} from '../artworkOpPrimitives';
import {
  packWorkerOperations,
  unpackWorkerStrokePoints,
} from '../artworkRenderWorkerProtocol';
import { createFillOp, createStrokeOp } from '../storage';
import {
  createSeededRng,
  renderPackedStrokeToScratch,
  renderStrokeToScratch,
  type Render2DContext,
} from '../strokeRenderer';

interface PixelCanvasRecord {
  canvas: HTMLCanvasElement;
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  released: boolean;
}

function createPixelCanvasHarness(defaultW: number, defaultH: number) {
  const records = new WeakMap<object, PixelCanvasRecord>();
  const allocated: PixelCanvasRecord[] = [];

  const parseCssColor = (color: string): [number, number, number, number] => {
    const hex = color.replace('#', '').trim();
    if (hex.length === 6) {
      return [
        parseInt(hex.slice(0, 2), 16) || 0,
        parseInt(hex.slice(2, 4), 16) || 0,
        parseInt(hex.slice(4, 6), 16) || 0,
        255,
      ];
    }
    return [0, 0, 0, 255];
  };

  const createCanvas = (w = defaultW, h = defaultH): PixelCanvasRecord => {
    const state = {
      width: w,
      height: h,
      rgba: new Uint8ClampedArray(w * h * 4),
      released: false,
    };

    const canvasObj: Record<string, unknown> = {
      get width() {
        return state.width;
      },
      set width(v: number) {
        state.width = v;
        if (v === 0 || state.height === 0) {
          state.rgba = new Uint8ClampedArray(0);
          state.released = true;
        } else {
          state.rgba = new Uint8ClampedArray(state.width * state.height * 4);
          state.released = false;
        }
      },
      get height() {
        return state.height;
      },
      set height(v: number) {
        state.height = v;
        if (state.width === 0 || v === 0) {
          state.rgba = new Uint8ClampedArray(0);
          state.released = true;
        } else {
          state.rgba = new Uint8ClampedArray(state.width * state.height * 4);
          state.released = false;
        }
      },
    };

    let globalAlpha = 1;
    let globalCompositeOperation: GlobalCompositeOperation = 'source-over';
    let strokeStyle = '#000000';
    let fillStyle = '#000000';
    let lineWidth = 2;
    const stack: Array<{
      globalAlpha: number;
      globalCompositeOperation: GlobalCompositeOperation;
      strokeStyle: string;
      fillStyle: string;
      lineWidth: number;
    }> = [];
    let pathPts: Array<{ x: number; y: number }> = [];

    const blendPixel = (
      idx: number,
      sr: number,
      sg: number,
      sb: number,
      sa: number,
      op: GlobalCompositeOperation,
    ) => {
      const dst = state.rgba;
      if (op === 'copy') {
        dst[idx] = sr;
        dst[idx + 1] = sg;
        dst[idx + 2] = sb;
        dst[idx + 3] = sa;
        return;
      }
      if (op === 'destination-out') {
        const keep = 1 - sa / 255;
        dst[idx + 3] = Math.round(dst[idx + 3] * keep);
        if (dst[idx + 3] === 0) {
          dst[idx] = 0;
          dst[idx + 1] = 0;
          dst[idx + 2] = 0;
        }
        return;
      }
      if (sa <= 0) return;
      const aS = sa / 255;
      const aD = dst[idx + 3] / 255;
      if (op === 'multiply' && aD > 0) {
        const mr = Math.round((sr * dst[idx]) / 255);
        const mg = Math.round((sg * dst[idx + 1]) / 255);
        const mb = Math.round((sb * dst[idx + 2]) / 255);
        const outA = aS + aD * (1 - aS);
        if (outA <= 0) return;
        dst[idx] = Math.round((mr * aS + dst[idx] * aD * (1 - aS)) / outA);
        dst[idx + 1] = Math.round((mg * aS + dst[idx + 1] * aD * (1 - aS)) / outA);
        dst[idx + 2] = Math.round((mb * aS + dst[idx + 2] * aD * (1 - aS)) / outA);
        dst[idx + 3] = Math.round(outA * 255);
        return;
      }
      const outA = aS + aD * (1 - aS);
      if (outA <= 0) return;
      dst[idx] = Math.round((sr * aS + dst[idx] * aD * (1 - aS)) / outA);
      dst[idx + 1] = Math.round((sg * aS + dst[idx + 1] * aD * (1 - aS)) / outA);
      dst[idx + 2] = Math.round((sb * aS + dst[idx + 2] * aD * (1 - aS)) / outA);
      dst[idx + 3] = Math.round(outA * 255);
    };

    const stampDisc = (cx: number, cy: number, radius: number, color: string) => {
      const [r, g, b, a] = parseCssColor(color);
      const sa = Math.round(a * globalAlpha);
      const r2 = radius * radius;
      const x0 = Math.max(0, Math.floor(cx - radius));
      const x1 = Math.min(state.width - 1, Math.ceil(cx + radius));
      const y0 = Math.max(0, Math.floor(cy - radius));
      const y1 = Math.min(state.height - 1, Math.ceil(cy + radius));
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const dx = x - cx;
          const dy = y - cy;
          if (dx * dx + dy * dy <= r2) {
            blendPixel((y * state.width + x) * 4, r, g, b, sa, globalCompositeOperation);
          }
        }
      }
    };

    const ctx = {
      get globalAlpha() {
        return globalAlpha;
      },
      set globalAlpha(v: number) {
        globalAlpha = v;
      },
      get globalCompositeOperation() {
        return globalCompositeOperation;
      },
      set globalCompositeOperation(v: GlobalCompositeOperation) {
        globalCompositeOperation = v;
      },
      get strokeStyle() {
        return strokeStyle;
      },
      set strokeStyle(v: string) {
        strokeStyle = String(v);
      },
      get fillStyle() {
        return fillStyle;
      },
      set fillStyle(v: string) {
        fillStyle = String(v);
      },
      get lineWidth() {
        return lineWidth;
      },
      set lineWidth(v: number) {
        lineWidth = v;
      },
      lineCap: 'round',
      lineJoin: 'round',
      save() {
        stack.push({ globalAlpha, globalCompositeOperation, strokeStyle, fillStyle, lineWidth });
      },
      restore() {
        const prev = stack.pop();
        if (prev) {
          globalAlpha = prev.globalAlpha;
          globalCompositeOperation = prev.globalCompositeOperation;
          strokeStyle = prev.strokeStyle;
          fillStyle = prev.fillStyle;
          lineWidth = prev.lineWidth;
        }
      },
      createImageData(rw: number, rh: number) {
        return {
          data: new Uint8ClampedArray(rw * rh * 4),
          width: rw,
          height: rh,
        };
      },
      clearRect(x: number, y: number, rw: number, rh: number) {
        const x0 = Math.max(0, Math.floor(x));
        const y0 = Math.max(0, Math.floor(y));
        const x1 = Math.min(state.width, Math.ceil(x + rw));
        const y1 = Math.min(state.height, Math.ceil(y + rh));
        for (let py = y0; py < y1; py++) {
          for (let px = x0; px < x1; px++) {
            const idx = (py * state.width + px) * 4;
            state.rgba[idx] = 0;
            state.rgba[idx + 1] = 0;
            state.rgba[idx + 2] = 0;
            state.rgba[idx + 3] = 0;
          }
        }
      },
      fillRect(x: number, y: number, rw: number, rh: number) {
        const [r, g, b, a] = parseCssColor(fillStyle);
        const sa = Math.round(a * globalAlpha);
        const x0 = Math.max(0, Math.floor(x));
        const y0 = Math.max(0, Math.floor(y));
        const x1 = Math.min(state.width, Math.ceil(x + rw));
        const y1 = Math.min(state.height, Math.ceil(y + rh));
        for (let py = y0; py < y1; py++) {
          for (let px = x0; px < x1; px++) {
            blendPixel((py * state.width + px) * 4, r, g, b, sa, globalCompositeOperation);
          }
        }
      },
      beginPath() {
        pathPts = [];
      },
      moveTo(x: number, y: number) {
        pathPts.push({ x, y });
      },
      lineTo(x: number, y: number) {
        pathPts.push({ x, y });
      },
      quadraticCurveTo(_cx: number, _cy: number, x: number, y: number) {
        pathPts.push({ x, y });
      },
      closePath() {
        // Closed polygon path (e.g. Ink Pen quad)
      },
      arc(cx: number, cy: number, r: number) {
        pathPts = [{ x: cx, y: cy }];
        stampDisc(cx, cy, Math.max(0.75, r), fillStyle);
      },
      ellipse(cx: number, cy: number, rx: number, ry: number) {
        pathPts = [{ x: cx, y: cy }];
        stampDisc(cx, cy, Math.max(0.75, (rx + ry) * 0.5), fillStyle);
      },
      fill() {
        if (pathPts.length >= 2) {
          for (const p of pathPts) {
            stampDisc(p.x, p.y, 1, fillStyle);
          }
        }
      },
      stroke() {
        const rad = Math.max(0.75, lineWidth * 0.5);
        for (let i = 0; i < pathPts.length; i++) {
          const a = pathPts[i];
          const b = pathPts[Math.min(i + 1, pathPts.length - 1)];
          const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) * 2));
          for (let s = 0; s <= steps; s++) {
            const t = s / steps;
            stampDisc(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, rad, strokeStyle);
          }
        }
      },
      getImageData(sx: number, sy: number, sw: number, sh: number) {
        const out = new Uint8ClampedArray(sw * sh * 4);
        for (let py = 0; py < sh; py++) {
          const srcY = sy + py;
          if (srcY < 0 || srcY >= state.height) continue;
          for (let px = 0; px < sw; px++) {
            const srcX = sx + px;
            if (srcX < 0 || srcX >= state.width) continue;
            const srcIdx = (srcY * state.width + srcX) * 4;
            const dstIdx = (py * sw + px) * 4;
            out[dstIdx] = state.rgba[srcIdx];
            out[dstIdx + 1] = state.rgba[srcIdx + 1];
            out[dstIdx + 2] = state.rgba[srcIdx + 2];
            out[dstIdx + 3] = state.rgba[srcIdx + 3];
          }
        }
        return { data: out, width: sw, height: sh };
      },
      putImageData(img: { data: Uint8ClampedArray; width: number; height: number }, dx: number, dy: number) {
        for (let py = 0; py < img.height; py++) {
          const dstY = dy + py;
          if (dstY < 0 || dstY >= state.height) continue;
          for (let px = 0; px < img.width; px++) {
            const dstX = dx + px;
            if (dstX < 0 || dstX >= state.width) continue;
            const srcIdx = (py * img.width + px) * 4;
            const dstIdx = (dstY * state.width + dstX) * 4;
            state.rgba[dstIdx] = img.data[srcIdx];
            state.rgba[dstIdx + 1] = img.data[srcIdx + 1];
            state.rgba[dstIdx + 2] = img.data[srcIdx + 2];
            state.rgba[dstIdx + 3] = img.data[srcIdx + 3];
          }
        }
      },
      drawImage(src: object, dx = 0, dy = 0) {
        const srcRec = records.get(src);
        if (!srcRec) return;
        const srcBuf = srcRec.rgba;
        const sw = srcRec.width;
        const sh = srcRec.height;
        if (globalCompositeOperation === 'copy' && dx === 0 && dy === 0 && sw === state.width && sh === state.height) {
          state.rgba.set(srcBuf);
          return;
        }
        for (let py = 0; py < sh; py++) {
          const dstY = dy + py;
          if (dstY < 0 || dstY >= state.height) continue;
          for (let px = 0; px < sw; px++) {
            const dstX = dx + px;
            if (dstX < 0 || dstX >= state.width) continue;
            const srcIdx = (py * sw + px) * 4;
            const dstIdx = (dstY * state.width + dstX) * 4;
            const sa = Math.round(srcBuf[srcIdx + 3] * globalAlpha);
            blendPixel(
              dstIdx,
              srcBuf[srcIdx],
              srcBuf[srcIdx + 1],
              srcBuf[srcIdx + 2],
              sa,
              globalCompositeOperation,
            );
          }
        }
      },
    };

    canvasObj.getContext = () => ctx;
    canvasObj.toDataURL = () => 'data:image/jpeg;base64,test';

    const record: PixelCanvasRecord = {
      canvas: canvasObj as unknown as HTMLCanvasElement,
      get rgba() {
        return state.rgba;
      },
      get width() {
        return state.width;
      },
      get height() {
        return state.height;
      },
      get released() {
        return state.released;
      },
    };
    records.set(canvasObj, record);
    allocated.push(record);
    return record;
  };

  /**
   * Serializes a fake pixel canvas's raw RGBA bytes into a Blob (acting as a lossless PNG in Node),
   * and decodes it back into a drawable pixel canvas with explicit close tracking.
   */
  const createCodec = () => {
    let encodeCount = 0;
    let decodeCount = 0;
    let openDrawables = 0;
    let closedDrawables = 0;

    const encodeCanvas = async (canvas: HTMLCanvasElement): Promise<Blob | null> => {
      encodeCount += 1;
      const rec = records.get(canvas);
      if (!rec || rec.width <= 0 || rec.height <= 0) return null;
      const copy = new Uint8Array(rec.rgba.length);
      copy.set(rec.rgba);
      return new Blob([copy], { type: 'image/png' });
    };

    const decodeBlob = async (blob: Blob): Promise<DecodedDrawable | null> => {
      decodeCount += 1;
      const buf = new Uint8Array(await blob.arrayBuffer());
      if (buf.byteLength !== defaultW * defaultH * 4) return null;
      const rec = createCanvas(defaultW, defaultH);
      rec.rgba.set(buf);
      openDrawables += 1;
      let closed = false;
      return {
        source: rec.canvas,
        close: () => {
          if (!closed) {
            closed = true;
            openDrawables -= 1;
            closedDrawables += 1;
            rec.canvas.width = 0;
            rec.canvas.height = 0;
          }
        },
      };
    };

    return {
      encodeCanvas,
      decodeBlob,
      stats: () => ({ encodeCount, decodeCount, openDrawables, closedDrawables }),
    };
  };

  return {
    createCanvas,
    getBuffer: (canvas: HTMLCanvasElement) => records.get(canvas)?.rgba,
    allocated,
    createCodec,
  };
}

function makeFourCellBoundaryMask(w: number, h: number): Uint8Array {
  const mask = new Uint8Array(w * h);
  const midX = Math.floor(w / 2);
  const midY = Math.floor(h / 2);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1 || x === midX || y === midY) {
        mask[y * w + x] = 1;
      }
    }
  }
  return mask;
}

function buildMixedOperations(
  count: number,
  seed: number,
  options?: { overStrokeIndices?: ReadonlySet<number> },
): DrawingOperation[] {
  const rng = createSeededRng(seed);
  const palette = ['#EF4444', '#2563EB', '#10B981', '#F59E0B', '#8B5CF6', '#EC4899'];
  const cellCenters = [
    { x: 0.25, y: 0.25 },
    { x: 0.75, y: 0.25 },
    { x: 0.25, y: 0.75 },
    { x: 0.75, y: 0.75 },
  ];
  const ops: DrawingOperation[] = [];
  for (let i = 0; i < count; i++) {
    const color = palette[Math.floor(rng() * palette.length)];
    if (options?.overStrokeIndices?.has(i)) {
      const x1 = 0.15 + rng() * 0.7;
      const y1 = 0.15 + rng() * 0.7;
      const x2 = 0.15 + rng() * 0.7;
      const y2 = 0.15 + rng() * 0.7;
      ops.push(
        createStrokeOp({
          tool: StrokeTool.MARKER,
          color,
          size: 0.14,
          opacity: 0.85,
          seed: i + 500,
          paintOverLines: true,
          points: [
            { x: x1, y: y1, pressure: 0.8, tilt: 0, dtMs: 0, twist: 0 },
            { x: x2, y: y2, pressure: 0.8, tilt: 0, dtMs: 12, twist: 0 },
          ],
        }),
      );
      continue;
    }
    const r = rng();
    if (r < 0.55) {
      const c = cellCenters[Math.floor(rng() * cellCenters.length)];
      ops.push(
        createFillOp({
          x: c.x,
          y: c.y,
          color,
          opacity: r < 0.4 ? 1 : 0.65,
          dynamicBoundary: r > 0.45,
        }),
      );
    } else if (r < 0.85) {
      const x1 = 0.15 + rng() * 0.7;
      const y1 = 0.15 + rng() * 0.7;
      const x2 = 0.15 + rng() * 0.7;
      const y2 = 0.15 + rng() * 0.7;
      ops.push(
        createStrokeOp({
          tool: r < 0.7 ? StrokeTool.MARKER : StrokeTool.PEN,
          color,
          size: 0.12,
          opacity: r < 0.7 ? 0.7 : 1,
          seed: i + 1,
          points: [
            { x: x1, y: y1, pressure: 0.8, tilt: 0, dtMs: 0, twist: 0 },
            { x: x2, y: y2, pressure: 0.8, tilt: 0, dtMs: 12, twist: 0 },
          ],
        }),
      );
    } else {
      ops.push(
        createStrokeOp({
          tool: StrokeTool.ERASER,
          color: '#FFFFFF',
          size: 0.15,
          opacity: 0.85,
          seed: i + 100,
          points: [
            { x: 0.2 + rng() * 0.6, y: 0.2 + rng() * 0.6, pressure: 0.7, tilt: 0, dtMs: 0, twist: 0 },
            { x: 0.2 + rng() * 0.6, y: 0.2 + rng() * 0.6, pressure: 0.7, tilt: 0, dtMs: 12, twist: 0 },
          ],
        }),
      );
    }
  }
  return ops;
}

function assertBuffersEqual(
  actual: Uint8ClampedArray | undefined,
  expected: Uint8ClampedArray | undefined,
  context: string,
): void {
  expect(actual, `${context}: missing actual buffer`).toBeDefined();
  expect(expected, `${context}: missing expected buffer`).toBeDefined();
  expect(actual!.length, `${context}: length mismatch`).toBe(expected!.length);
  let diffCount = 0;
  let firstDiff = '';
  for (let i = 0; i < actual!.length; i++) {
    if (actual![i] !== expected![i]) {
      if (diffCount === 0) {
        firstDiff = `byte ${i} actual=${actual![i]} expected=${expected![i]}`;
      }
      diffCount++;
    }
  }
  expect(diffCount, `${context}: ${diffCount} mismatched RGBA bytes (${firstDiff})`).toBe(0);
}

function createFakeIndexedDb() {
  const storeMap = new Map<string, unknown>();
  let getCount = 0;
  let putCount = 0;
  let deleteCount = 0;

  const makeFakeDb = () => ({
    objectStoreNames: { contains: () => true },
    createObjectStore: () => ({ createIndex: () => {} }),
    close: () => {},
    transaction: () => {
      const tx: {
        oncomplete: (() => void) | null;
        onerror: (() => void) | null;
        onabort: (() => void) | null;
        objectStore: () => unknown;
      } = {
        oncomplete: null,
        onerror: null,
        onabort: null,
        objectStore: () => ({
          get: (key: string) => {
            getCount += 1;
            const req: { result: unknown; onsuccess: (() => void) | null } = {
              result: undefined,
              onsuccess: null,
            };
            queueMicrotask(() => {
              req.result = storeMap.get(key);
              req.onsuccess?.();
            });
            return req;
          },
          put: (val: { artworkId: string }) => {
            putCount += 1;
            storeMap.set(val.artworkId, val);
            queueMicrotask(() => tx.oncomplete?.());
          },
          delete: (key: string) => {
            deleteCount += 1;
            storeMap.delete(key);
            queueMicrotask(() => tx.oncomplete?.());
          },
          count: () => {
            const req: { result: number; onsuccess: (() => void) | null } = {
              result: storeMap.size,
              onsuccess: null,
            };
            queueMicrotask(() => {
              req.onsuccess?.();
              tx.oncomplete?.();
            });
            return req;
          },
          index: () => ({
            openCursor: () => {
              const req: { result: null; onsuccess: (() => void) | null } = {
                result: null,
                onsuccess: null,
              };
              queueMicrotask(() => req.onsuccess?.());
              return req;
            },
          }),
        }),
      };
      return tx;
    },
  });

  return {
    storeMap,
    stats: () => ({ getCount, putCount, deleteCount }),
    indexedDB: {
      open: () => {
        const req: { result: unknown; onsuccess: (() => void) | null } = {
          result: makeFakeDb(),
          onsuccess: null,
        };
        queueMicrotask(() => req.onsuccess?.());
        return req;
      },
    },
  };
}

describe('Base paint snapshot (cursor - 50) hydration, tail replay, undo, and persistence flow', () => {
  const W = 16;
  const H = 16;
  let origDocument: unknown;
  let origImageData: unknown;
  let origIndexedDB: unknown;
  let harness: ReturnType<typeof createPixelCanvasHarness>;
  let fakeIdb: ReturnType<typeof createFakeIndexedDb>;

  beforeEach(() => {
    origDocument = (globalThis as unknown as { document?: unknown }).document;
    origImageData = (globalThis as unknown as { ImageData?: unknown }).ImageData;
    origIndexedDB = (globalThis as unknown as { indexedDB?: unknown }).indexedDB;

    harness = createPixelCanvasHarness(W, H);
    fakeIdb = createFakeIndexedDb();

    (globalThis as unknown as { document: unknown }).document = {
      createElement: () => harness.createCanvas(W, H).canvas,
    };
    if (typeof globalThis.ImageData === 'undefined') {
      (globalThis as unknown as { ImageData: unknown }).ImageData = class {
        data: Uint8ClampedArray;
        width: number;
        height: number;
        constructor(data: Uint8ClampedArray, width: number, height: number) {
          this.data = data;
          this.width = width;
          this.height = height;
        }
      };
    }
    (globalThis as unknown as { indexedDB: unknown }).indexedDB = fakeIdb.indexedDB;
    resetRenderCacheDb();
    clearRenderCacheMemoryForTests();
  });

  afterEach(() => {
    clearRenderCacheMemoryForTests();
    resetRenderCacheDb();
    (globalThis as unknown as { document: unknown }).document = origDocument;
    (globalThis as unknown as { ImageData: unknown }).ImageData = origImageData;
    (globalThis as unknown as { indexedDB: unknown }).indexedDB = origIndexedDB;
  });

  function makeLineArt() {
    return {
      width: W,
      height: H,
      lineOverlayCanvas: harness.createCanvas(W, H).canvas,
      traceGuideCanvas: harness.createCanvas(W, H).canvas,
      boundaryMask: makeFourCellBoundaryMask(W, H),
    };
  }

  function makeEngine(lineArt: ReturnType<typeof makeLineArt>) {
    return new ArtworkEngine(
      lineArt,
      harness.createCanvas(W, H).canvas,
      harness.createCanvas(W, H).canvas,
      harness.createCanvas(W, H).canvas,
    );
  }

  it('analyzes operation diffs, render signatures, and hydration gates accurately', () => {
    const ops = buildMixedOperations(60, 1);

    // Same ops & cursor -> no diff, identical signature
    expect(
      analyzeOperationDiff({
        switchedArtwork: false,
        prevOps: ops,
        nextOps: ops,
        clampedCursor: 60,
        prevCursor: 60,
        renderedCount: 60,
      }),
    ).toEqual({
      firstDiffIdx: -1,
      renderedPrefixDiverged: false,
      opsTruncatedOrReplaced: false,
    });

    // Undo (cursor 60 -> 59) with same ops -> no divergence, no truncation
    expect(
      analyzeOperationDiff({
        switchedArtwork: false,
        prevOps: ops,
        nextOps: ops,
        clampedCursor: 59,
        prevCursor: 60,
        renderedCount: 60,
      }),
    ).toEqual({
      firstDiffIdx: -1,
      renderedPrefixDiverged: false,
      opsTruncatedOrReplaced: false,
    });

    // Branch after undo: replace op 40 & truncate ops 41..59 while renderedCount is still 50
    const branched = [...ops.slice(0, 40), createFillOp({ x: 0.25, y: 0.25, color: '#000000', opacity: 1 })];
    expect(
      analyzeOperationDiff({
        switchedArtwork: false,
        prevOps: ops,
        nextOps: branched,
        clampedCursor: 41,
        prevCursor: 50,
        renderedCount: 50,
      }),
    ).toEqual({
      firstDiffIdx: 40,
      renderedPrefixDiverged: true,
      opsTruncatedOrReplaced: true,
    });

    // Render signatures change on engineId, artworkId, cursor, or boundary op IDs
    const sigA = computeCanvasRenderSignature({
      engineId: 1,
      artworkId: 'art-1',
      operations: ops,
      clampedCursor: 60,
    });
    const sigB = computeCanvasRenderSignature({
      engineId: 1,
      artworkId: 'art-1',
      operations: ops,
      clampedCursor: 59,
    });
    expect(sigA).not.toBe(sigB);

    // shouldHydrateBaseSnapshot gate
    expect(
      shouldHydrateBaseSnapshot({
        clampedCursor: 0,
        switchedArtwork: true,
        renderedCount: 0,
        hydratingSnapshot: false,
        hasActiveRenderJob: false,
      }),
    ).toBe(false);
    expect(
      shouldHydrateBaseSnapshot({
        clampedCursor: PERSISTED_SNAPSHOT_OFFSET,
        switchedArtwork: true,
        renderedCount: 0,
        hydratingSnapshot: false,
        hasActiveRenderJob: false,
      }),
    ).toBe(false);
    expect(
      shouldHydrateBaseSnapshot({
        clampedCursor: PERSISTED_SNAPSHOT_OFFSET + 1,
        switchedArtwork: true,
        renderedCount: 100,
        hydratingSnapshot: false,
        hasActiveRenderJob: false,
      }),
    ).toBe(true);
    expect(
      shouldHydrateBaseSnapshot({
        clampedCursor: 120,
        switchedArtwork: false,
        renderedCount: 0,
        hydratingSnapshot: false,
        hasActiveRenderJob: false,
      }),
    ).toBe(true);
    expect(
      shouldHydrateBaseSnapshot({
        clampedCursor: 120,
        switchedArtwork: false,
        renderedCount: 0,
        hydratingSnapshot: true,
        hasActiveRenderJob: false,
      }),
    ).toBe(false);
    expect(
      shouldHydrateBaseSnapshot({
        clampedCursor: 120,
        switchedArtwork: false,
        renderedCount: 120,
        hydratingSnapshot: false,
        hasActiveRenderJob: false,
      }),
    ).toBe(false);
  });

  it('cold-opens, persists cursor-50, warm/cold reloads with 50-op tail replay, skips redundant writes, and supports 50 instant undos + redo + past-base undo', async () => {
    const lineArt = makeLineArt();
    const refEngine = makeEngine(lineArt);
    const codec = harness.createCodec();
    const deps: PaintSnapshotFlowDeps = {
      encodeCanvas: codec.encodeCanvas,
      decodeBlob: codec.decodeBlob,
    };

    for (const totalOps of [123, 200]) {
      clearRenderCacheMemoryForTests();
      const expectedBase = totalOps - PERSISTED_SNAPSHOT_OFFSET;
      const artworkId = `art-${totalOps}`;
      const ops = buildMixedOperations(totalOps, totalOps * 7);
      let lastSavedKey = '';
      const putsBefore = fakeIdb.stats().putCount;

      // 1. Cold open (cache miss): renders 0..totalOps, persists exact cursor - 50
      const engine1 = makeEngine(lineArt);
      let sawForceFull: boolean | null = null;
      const open1 = await hydrateAndRenderWithBaseSnapshot({
        engine: engine1,
        artworkId,
        sheetKey: 'sheet:fox',
        operations: ops,
        clampedCursor: totalOps,
        isStale: () => false,
        onHydrationEnd: () => {},
        onHydratedSavedKey: (k) => {
          lastSavedKey = k;
        },
        runRender: async (forceFull) => {
          sawForceFull = forceFull;
          engine1.renderUpTo(ops, totalOps, forceFull);
          return true;
        },
        onCompleted: async () => {
          await persistEngineBaseSnapshot({
            engine: engine1,
            artworkId,
            sheetKey: 'sheet:fox',
            operations: ops,
            cursor: totalOps,
            getLastSavedKey: () => lastSavedKey,
            setLastSavedKey: (k) => {
              lastSavedKey = k;
            },
            deps,
          });
        },
        deps,
      });

      expect(open1).toEqual({ hydratedFromStep: 0, completed: true, cancelled: false });
      expect(sawForceFull).toBe(true);
      expect(fakeIdb.stats().putCount).toBe(putsBefore + 1);
      const stored = fakeIdb.storeMap.get(artworkId) as { cursor: number } | undefined;
      expect(stored?.cursor).toBe(expectedBase);
      engine1.dispose();

      // 2. Warm reload (in-memory LRU hit, zero IDB reads, zero redundant writes!)
      const getsBeforeWarm = fakeIdb.stats().getCount;
      const putsBeforeWarm = fakeIdb.stats().putCount;
      const engineWarm = makeEngine(lineArt);
      let warmLastSavedKey = '';
      const openWarm = await hydrateAndRenderWithBaseSnapshot({
        engine: engineWarm,
        artworkId,
        sheetKey: 'sheet:fox',
        operations: ops,
        clampedCursor: totalOps,
        isStale: () => false,
        onHydrationEnd: () => {},
        onHydratedSavedKey: (k) => {
          warmLastSavedKey = k;
        },
        runRender: async (forceFull) => {
          expect(forceFull).toBe(false);
          engineWarm.renderUpTo(ops, totalOps, forceFull);
          return true;
        },
        onCompleted: async () => {
          const res = await persistEngineBaseSnapshot({
            engine: engineWarm,
            artworkId,
            sheetKey: 'sheet:fox',
            operations: ops,
            cursor: totalOps,
            getLastSavedKey: () => warmLastSavedKey,
            setLastSavedKey: (k) => {
              warmLastSavedKey = k;
            },
            deps,
          });
          expect(res.saved).toBe(false);
        },
        deps,
      });
      expect(openWarm).toEqual({ hydratedFromStep: expectedBase, completed: true, cancelled: false });
      expect(fakeIdb.stats().getCount).toBe(getsBeforeWarm); // pure memory LRU hit
      expect(fakeIdb.stats().putCount).toBe(putsBeforeWarm); // zero redundant writes
      expect(engineWarm.lastRenderStats.startIdx).toBe(expectedBase);
      expect(engineWarm.lastRenderStats.replayedOps).toBeLessThanOrEqual(PERSISTED_SNAPSHOT_OFFSET);
      engineWarm.dispose();

      // 3. Cold reload (clear memory LRU -> reads from IndexedDB -> replays only the tail ops)
      clearRenderCacheMemoryForTests();
      const engineCold = makeEngine(lineArt);
      let coldLastSavedKey = '';
      const openCold = await hydrateAndRenderWithBaseSnapshot({
        engine: engineCold,
        artworkId,
        sheetKey: 'sheet:fox',
        operations: ops,
        clampedCursor: totalOps,
        isStale: () => false,
        onHydrationEnd: () => {},
        onHydratedSavedKey: (k) => {
          coldLastSavedKey = k;
        },
        runRender: async (forceFull) => {
          expect(forceFull).toBe(false);
          engineCold.renderUpTo(ops, totalOps, forceFull);
          return true;
        },
        onCompleted: async () => {
          const res = await persistEngineBaseSnapshot({
            engine: engineCold,
            artworkId,
            sheetKey: 'sheet:fox',
            operations: ops,
            cursor: totalOps,
            getLastSavedKey: () => coldLastSavedKey,
            setLastSavedKey: (k) => {
              coldLastSavedKey = k;
            },
            deps,
          });
          expect(res.saved).toBe(false);
        },
        deps,
      });
      expect(openCold).toEqual({ hydratedFromStep: expectedBase, completed: true, cancelled: false });
      expect(engineCold.lastRenderStats.startIdx).toBe(expectedBase);
      expect(engineCold.lastRenderStats.replayedOps).toBeLessThanOrEqual(PERSISTED_SNAPSHOT_OFFSET);

      refEngine.renderUpTo(ops, totalOps, true, false);
      assertBuffersEqual(
        harness.getBuffer(engineCold.paintCanvas),
        harness.getBuffer(refEngine.paintCanvas),
        `cold reload pixel-exact at step ${totalOps}`,
      );

      // 4. Press Undo 50 times in a row (totalOps - 1 down to expectedBase): NEVER replays from 0
      for (let target = totalOps - 1; target >= expectedBase; target--) {
        engineCold.renderUpTo(ops, target, false);
        expect(engineCold.renderedCount).toBe(target);
        expect(engineCold.lastRenderStats.startIdx).toBeGreaterThanOrEqual(expectedBase);
        expect(engineCold.lastRenderStats.replayedOps).toBeLessThanOrEqual(49);
        if (target >= totalOps - 3) {
          expect(engineCold.lastRenderStats.replayedOps).toBe(0);
        }
      }
      // Step at expectedBase hits baseSnapshot with 0 replayed ops
      expect(engineCold.lastRenderStats.replayedOps).toBe(0);
      refEngine.renderUpTo(ops, expectedBase, true, false);
      assertBuffersEqual(
        harness.getBuffer(engineCold.paintCanvas),
        harness.getBuffer(refEngine.paintCanvas),
        `after 50 consecutive undos to ${expectedBase}`,
      );

      // 5. Redo back up 3 steps from expectedBase -> replays only 1 op per step
      for (let target = expectedBase + 1; target <= expectedBase + 3; target++) {
        engineCold.renderUpTo(ops, target, false);
        expect(engineCold.lastRenderStats.replayedOps).toBeLessThanOrEqual(1);
      }

      // 6. Undo 1 step PAST the base snapshot (expectedBase - 1): recovers cleanly & pixel-exact
      engineCold.renderUpTo(ops, expectedBase - 1, false);
      expect(engineCold.renderedCount).toBe(expectedBase - 1);
      refEngine.renderUpTo(ops, expectedBase - 1, true, false);
      assertBuffersEqual(
        harness.getBuffer(engineCold.paintCanvas),
        harness.getBuffer(refEngine.paintCanvas),
        `undo past base snapshot to ${expectedBase - 1}`,
      );
      engineCold.dispose();
    }

    expect(codec.stats().openDrawables).toBe(0);
    refEngine.dispose();
  });

  it('reuses an older base snapshot when new operations are appended and advances persisted snapshot to new cursor - 50', async () => {
    const lineArt = makeLineArt();
    const refEngine = makeEngine(lineArt);
    const codec = harness.createCodec();
    const deps: PaintSnapshotFlowDeps = {
      encodeCanvas: codec.encodeCanvas,
      decodeBlob: codec.decodeBlob,
    };

    const ops173 = buildMixedOperations(173, 303);
    const engine1 = makeEngine(lineArt);
    let lastKey = '';
    engine1.renderUpTo(ops173, 173, true);
    const firstSave = await persistEngineBaseSnapshot({
      engine: engine1,
      artworkId: 'art-grow',
      sheetKey: 'sheet:owl',
      operations: ops173,
      cursor: 173,
      getLastSavedKey: () => lastKey,
      setLastSavedKey: (k) => {
        lastKey = k;
      },
      deps,
    });
    expect(firstSave.saved).toBe(true);
    expect(firstSave.step).toBe(73);
    engine1.dispose();

    // User adds 17 new strokes (total 190) and reopens on a cold engine
    clearRenderCacheMemoryForTests();
    const ops190 = [...ops173, ...buildMixedOperations(17, 404)];
    const engine2 = makeEngine(lineArt);
    let key2 = '';
    const open190 = await hydrateAndRenderWithBaseSnapshot({
      engine: engine2,
      artworkId: 'art-grow',
      sheetKey: 'sheet:owl',
      operations: ops190,
      clampedCursor: 190,
      isStale: () => false,
      onHydrationEnd: () => {},
      onHydratedSavedKey: (k) => {
        key2 = k;
      },
      runRender: async (forceFull) => {
        expect(forceFull).toBe(false);
        engine2.renderUpTo(ops190, 190, forceFull);
        return true;
      },
      onCompleted: async () => {
        const res = await persistEngineBaseSnapshot({
          engine: engine2,
          artworkId: 'art-grow',
          sheetKey: 'sheet:owl',
          operations: ops190,
          cursor: 190,
          getLastSavedKey: () => key2,
          setLastSavedKey: (k) => {
            key2 = k;
          },
          deps,
        });
        expect(res.saved).toBe(true);
        expect(res.step).toBe(90); // advanced from 73 -> 90 (190 - 100)
      },
      deps,
    });

    expect(open190).toEqual({ hydratedFromStep: 73, completed: true, cancelled: false });
    expect(engine2.lastRenderStats.startIdx).toBe(73);
    expect(engine2.lastRenderStats.replayedOps).toBeLessThanOrEqual(117);
    refEngine.renderUpTo(ops190, 190, true, false);
    assertBuffersEqual(
      harness.getBuffer(engine2.paintCanvas),
      harness.getBuffer(refEngine.paintCanvas),
      'reloaded after tail growth 173 -> 190',
    );
    engine2.dispose();

    // Next reload at 190 now hydrates directly from 90 and replays only 100 ops
    clearRenderCacheMemoryForTests();
    const engine3 = makeEngine(lineArt);
    const open190Again = await hydrateAndRenderWithBaseSnapshot({
      engine: engine3,
      artworkId: 'art-grow',
      sheetKey: 'sheet:owl',
      operations: ops190,
      clampedCursor: 190,
      isStale: () => false,
      onHydrationEnd: () => {},
      onHydratedSavedKey: () => {},
      runRender: async (forceFull) => {
        expect(forceFull).toBe(false);
        engine3.renderUpTo(ops190, 190, forceFull);
        return true;
      },
      deps,
    });
    expect(open190Again).toEqual({ hydratedFromStep: 90, completed: true, cancelled: false });
    expect(engine3.lastRenderStats.startIdx).toBe(90);
    expect(engine3.lastRenderStats.replayedOps).toBeLessThanOrEqual(100);

    engine3.dispose();
    refEngine.dispose();
    expect(codec.stats().openDrawables).toBe(0);
  });

  it('handles interactive drawing 0 -> 200 with zero wasted writes in plateaus, fallback at 50 for 101..149, and advance to 100 at 200', async () => {
    const lineArt = makeLineArt();
    const refEngine = makeEngine(lineArt);
    const codec = harness.createCodec();
    const deps: PaintSnapshotFlowDeps = {
      encodeCanvas: codec.encodeCanvas,
      decodeBlob: codec.decodeBlob,
    };

    const ops200 = buildMixedOperations(200, 515);
    const engine = makeEngine(lineArt);
    let lastKey = '';
    const saveSteps: number[] = [];

    for (let i = 0; i < 200; i++) {
      engine.applyOperation(ops200[i], true);
      const cursor = i + 1;
      const res = await persistEngineBaseSnapshot({
        engine,
        artworkId: 'art-interactive',
        sheetKey: 'sheet:cat',
        operations: ops200.slice(0, cursor),
        cursor,
        getLastSavedKey: () => lastKey,
        setLastSavedKey: (k) => {
          lastKey = k;
        },
        deps,
      });
      if (res.saved) saveSteps.push(res.step);
    }

    // Should save ONLY twice across 200 interactive strokes: step 50 (at cursor 101) and step 100 (at cursor 200)!
    expect(saveSteps).toEqual([50, 100]);
    expect(fakeIdb.stats().putCount).toBe(2);
    engine.dispose();

    // Verify 101..149 interactive fallback: save at cursor 125 -> reload at 125 -> undo all the way to 0 stays <= 49 ops
    clearRenderCacheMemoryForTests();
    const engine125 = makeEngine(lineArt);
    let key125 = '';
    for (let i = 0; i < 125; i++) {
      engine125.applyOperation(ops200[i], true);
    }
    const save125 = await persistEngineBaseSnapshot({
      engine: engine125,
      artworkId: 'art-125',
      sheetKey: 'sheet:cat',
      operations: ops200.slice(0, 125),
      cursor: 125,
      getLastSavedKey: () => key125,
      setLastSavedKey: (k) => {
        key125 = k;
      },
      deps,
    });
    expect(save125.saved).toBe(true);
    expect(save125.step).toBe(50);
    engine125.dispose();

    clearRenderCacheMemoryForTests();
    const reload125 = makeEngine(lineArt);
    const open125 = await hydrateAndRenderWithBaseSnapshot({
      engine: reload125,
      artworkId: 'art-125',
      sheetKey: 'sheet:cat',
      operations: ops200.slice(0, 125),
      clampedCursor: 125,
      isStale: () => false,
      onHydrationEnd: () => {},
      onHydratedSavedKey: () => {},
      runRender: async (forceFull) => {
        reload125.renderUpTo(ops200.slice(0, 125), 125, forceFull);
        return true;
      },
      deps,
    });
    expect(open125.hydratedFromStep).toBe(50);
    expect(reload125.lastRenderStats.replayedOps).toBeLessThanOrEqual(75);
    for (let target = 124; target >= 0; target--) {
      reload125.renderUpTo(ops200.slice(0, 125), target, false);
      expect(reload125.lastRenderStats.replayedOps).toBeLessThanOrEqual(49);
    }
    refEngine.renderUpTo(ops200.slice(0, 125), 0, true, false);
    assertBuffersEqual(
      harness.getBuffer(reload125.paintCanvas),
      harness.getBuffer(refEngine.paintCanvas),
      'undo all the way to 0 on 125-op artwork',
    );
    reload125.dispose();
    refEngine.dispose();
  });

  it('invalidates stale baseSnapshot on undo-past-base + history branch and reloads branched pixels cleanly', async () => {
    const lineArt = makeLineArt();
    const refEngine = makeEngine(lineArt);
    const codec = harness.createCodec();
    const deps: PaintSnapshotFlowDeps = {
      encodeCanvas: codec.encodeCanvas,
      decodeBlob: codec.decodeBlob,
    };

    const ops173 = buildMixedOperations(173, 606);
    const engine = makeEngine(lineArt);
    let lastKey = '';
    engine.renderUpTo(ops173, 173, true);
    await persistEngineBaseSnapshot({
      engine,
      artworkId: 'art-branch',
      sheetKey: 'sheet:dog',
      operations: ops173,
      cursor: 173,
      getLastSavedKey: () => lastKey,
      setLastSavedKey: (k) => {
        lastKey = k;
      },
      deps,
    });
    expect((fakeIdb.storeMap.get('art-branch') as { cursor: number }).cursor).toBe(73);

    // Undo past step 73 to step 60, then branch with 70 brand-new operations (cursor = 130)
    engine.renderUpTo(ops173, 60, false);
    const branchedOps = [...ops173.slice(0, 60), ...buildMixedOperations(70, 999)];
    engine.invalidateCheckpointsFrom(61);
    expect(engine.getBaseSnapshotStep()).toBe(0); // old baseSnapshot[73] invalidated!

    for (let i = 60; i < 130; i++) {
      engine.applyOperation(branchedOps[i], true);
    }
    const saveBranched = await persistEngineBaseSnapshot({
      engine,
      artworkId: 'art-branch',
      sheetKey: 'sheet:dog',
      operations: branchedOps,
      cursor: 130,
      getLastSavedKey: () => lastKey,
      setLastSavedKey: (k) => {
        lastKey = k;
      },
      deps,
    });
    expect(saveBranched.saved).toBe(true);
    expect(saveBranched.step).toBe(50);
    engine.dispose();

    // Reload branched artwork on cold engine: must match branchedOps pixel-for-pixel
    clearRenderCacheMemoryForTests();
    const reload = makeEngine(lineArt);
    const res = await hydrateAndRenderWithBaseSnapshot({
      engine: reload,
      artworkId: 'art-branch',
      sheetKey: 'sheet:dog',
      operations: branchedOps,
      clampedCursor: 130,
      isStale: () => false,
      onHydrationEnd: () => {},
      onHydratedSavedKey: () => {},
      runRender: async (forceFull) => {
        reload.renderUpTo(branchedOps, 130, forceFull);
        return true;
      },
      deps,
    });
    expect(res).toEqual({ hydratedFromStep: 50, completed: true, cancelled: false });
    refEngine.renderUpTo(branchedOps, 130, true, false);
    assertBuffersEqual(
      harness.getBuffer(reload.paintCanvas),
      harness.getBuffer(refEngine.paintCanvas),
      'branched artwork reload matches ground truth',
    );
    reload.dispose();
    refEngine.dispose();
  });

  it('persists and hydrates two-layer paintOverLines accurately both before and after cursor - 100', async () => {
    const lineArt = makeLineArt();
    const refEngine = makeEngine(lineArt);
    const codec = harness.createCodec();
    const deps: PaintSnapshotFlowDeps = {
      encodeCanvas: codec.encodeCanvas,
      decodeBlob: codec.decodeBlob,
    };

    // Case A: paintOverLines stroke at step 30 (BEFORE cursor - 100 = 73) AND step 150 (AFTER 73)
    const opsOverBoth = buildMixedOperations(173, 707, {
      overStrokeIndices: new Set([29, 149]),
    });
    const engineA1 = makeEngine(lineArt);
    let keyA = '';
    engineA1.renderUpTo(opsOverBoth, 173, true);
    const saveA = await persistEngineBaseSnapshot({
      engine: engineA1,
      artworkId: 'art-over-before',
      sheetKey: 'sheet:bird',
      operations: opsOverBoth,
      cursor: 173,
      getLastSavedKey: () => keyA,
      setLastSavedKey: (k) => {
        keyA = k;
      },
      deps,
    });
    expect(saveA.saved).toBe(true);
    expect(saveA.step).toBe(73);
    const recA = fakeIdb.storeMap.get('art-over-before') as { overPngBytes?: Uint8Array };
    expect(recA.overPngBytes).toBeInstanceOf(Uint8Array);
    engineA1.dispose();

    clearRenderCacheMemoryForTests();
    const engineA2 = makeEngine(lineArt);
    await hydrateAndRenderWithBaseSnapshot({
      engine: engineA2,
      artworkId: 'art-over-before',
      sheetKey: 'sheet:bird',
      operations: opsOverBoth,
      clampedCursor: 173,
      isStale: () => false,
      onHydrationEnd: () => {},
      onHydratedSavedKey: () => {},
      runRender: async (forceFull) => {
        expect(forceFull).toBe(false);
        expect(engineA2.hasOverPaint).toBe(true);
        engineA2.renderUpTo(opsOverBoth, 173, forceFull);
        return true;
      },
      deps,
    });
    refEngine.renderUpTo(opsOverBoth, 173, true, false);
    assertBuffersEqual(harness.getBuffer(engineA2.paintCanvas), harness.getBuffer(refEngine.paintCanvas), 'over-before paint at 173');
    assertBuffersEqual(harness.getBuffer(engineA2.overPaintCanvas), harness.getBuffer(refEngine.overPaintCanvas), 'over-before overPaint at 173');

    // Undo across step 150 down to 73: both layers stay exact and never replay from 0
    for (const step of [172, 150, 149, 73]) {
      engineA2.renderUpTo(opsOverBoth, step, false);
      expect(engineA2.lastRenderStats.startIdx).toBeGreaterThanOrEqual(73);
      refEngine.renderUpTo(opsOverBoth, step, true, false);
      assertBuffersEqual(harness.getBuffer(engineA2.paintCanvas), harness.getBuffer(refEngine.paintCanvas), `over-before paint at ${step}`);
      assertBuffersEqual(harness.getBuffer(engineA2.overPaintCanvas), harness.getBuffer(refEngine.overPaintCanvas), `over-before overPaint at ${step}`);
    }
    engineA2.dispose();

    // Case B: paintOverLines stroke ONLY at step 150 (AFTER cursor - 100 = 73) -> step 73 must NOT save overPngBytes
    const opsOverAfter = buildMixedOperations(173, 808, {
      overStrokeIndices: new Set([149]),
    });
    const engineB1 = makeEngine(lineArt);
    let keyB = '';
    engineB1.renderUpTo(opsOverAfter, 173, true);
    expect(engineB1.hasOverPaint).toBe(true);
    await persistEngineBaseSnapshot({
      engine: engineB1,
      artworkId: 'art-over-after',
      sheetKey: 'sheet:bird',
      operations: opsOverAfter,
      cursor: 173,
      getLastSavedKey: () => keyB,
      setLastSavedKey: (k) => {
        keyB = k;
      },
      deps,
    });
    const recB = fakeIdb.storeMap.get('art-over-after') as { overPngBytes?: Uint8Array };
    expect(recB.overPngBytes).toBeUndefined();
    engineB1.dispose();

    clearRenderCacheMemoryForTests();
    const engineB2 = makeEngine(lineArt);
    await hydrateAndRenderWithBaseSnapshot({
      engine: engineB2,
      artworkId: 'art-over-after',
      sheetKey: 'sheet:bird',
      operations: opsOverAfter,
      clampedCursor: 173,
      isStale: () => false,
      onHydrationEnd: () => {},
      onHydratedSavedKey: () => {},
      runRender: async (forceFull) => {
        expect(forceFull).toBe(false);
        expect(engineB2.hasOverPaint).toBe(false);
        engineB2.renderUpTo(opsOverAfter, 173, forceFull);
        return true;
      },
      deps,
    });
    expect(engineB2.hasOverPaint).toBe(true);
    refEngine.renderUpTo(opsOverAfter, 173, true, false);
    assertBuffersEqual(harness.getBuffer(engineB2.paintCanvas), harness.getBuffer(refEngine.paintCanvas), 'over-after paint at 173');
    assertBuffersEqual(harness.getBuffer(engineB2.overPaintCanvas), harness.getBuffer(refEngine.overPaintCanvas), 'over-after overPaint at 173');

    // Undo below step 150 (to 140): overPaint must clear cleanly while staying >= 73
    engineB2.renderUpTo(opsOverAfter, 140, false);
    expect(engineB2.lastRenderStats.startIdx).toBeGreaterThanOrEqual(73);
    expect(engineB2.hasOverPaint).toBe(false);
    engineB2.dispose();
    refEngine.dispose();
    expect(codec.stats().openDrawables).toBe(0);
  });

  it('handles cancellation races, partial decode failures, and encode failure rollback without leaking bitmaps', async () => {
    const lineArt = makeLineArt();
    const refEngine = makeEngine(lineArt);
    const codec = harness.createCodec();
    const ops123 = buildMixedOperations(123, 909, { overStrokeIndices: new Set([20]) });

    // Seed a two-layer snapshot at step 73
    const seedEngine = makeEngine(lineArt);
    seedEngine.renderUpTo(ops123, 123, true);
    let seedKey = '';
    await persistEngineBaseSnapshot({
      engine: seedEngine,
      artworkId: 'art-races',
      sheetKey: 'sheet:race',
      operations: ops123,
      cursor: 123,
      getLastSavedKey: () => seedKey,
      setLastSavedKey: (k) => {
        seedKey = k;
      },
      deps: { encodeCanvas: codec.encodeCanvas },
    });
    seedEngine.dispose();

    // 1. Cancelled while awaiting readBase -> no render, no hydrate, onHydrationEnd still called
    let stale = false;
    let hydrationEnded = false;
    let renderCalled = false;
    let resolveRead!: (val: Awaited<ReturnType<typeof readBasePaintSnapshot>>) => void;
    const engineCancelRead = makeEngine(lineArt);
    const p1 = hydrateAndRenderWithBaseSnapshot({
      engine: engineCancelRead,
      artworkId: 'art-races',
      sheetKey: 'sheet:race',
      operations: ops123,
      clampedCursor: 123,
      isStale: () => stale,
      onHydrationEnd: () => {
        hydrationEnded = true;
      },
      onHydratedSavedKey: () => {},
      runRender: async () => {
        renderCalled = true;
        return true;
      },
      deps: {
        readBase: () =>
          new Promise((resolve) => {
            resolveRead = resolve;
          }),
        decodeBlob: codec.decodeBlob,
      },
    });
    stale = true;
    resolveRead(
      await readBasePaintSnapshot({
        artworkId: 'art-races',
        sheetKey: 'sheet:race',
        width: W,
        height: H,
        operations: ops123,
        cursor: 123,
      }),
    );
    expect(await p1).toEqual({ hydratedFromStep: 0, completed: false, cancelled: true });
    expect(hydrationEnded).toBe(true);
    expect(renderCalled).toBe(false);
    expect(engineCancelRead.renderedCount).toBe(0);
    engineCancelRead.dispose();

    // 2. Cancelled while awaiting decodeBlob -> closes BOTH decoded drawables (zero leaks)
    let staleDecode = false;
    let decodeCall = 0;
    const pendingDecodes: Array<() => void> = [];
    const engineCancelDecode = makeEngine(lineArt);
    const p2 = hydrateAndRenderWithBaseSnapshot({
      engine: engineCancelDecode,
      artworkId: 'art-races',
      sheetKey: 'sheet:race',
      operations: ops123,
      clampedCursor: 123,
      isStale: () => staleDecode,
      onHydrationEnd: () => {},
      onHydratedSavedKey: () => {},
      runRender: async () => {
        renderCalled = true;
        return true;
      },
      deps: {
        decodeBlob: (blob) =>
          new Promise((resolve) => {
            decodeCall += 1;
            pendingDecodes.push(async () => {
              resolve(await codec.decodeBlob(blob));
            });
          }),
      },
    });
    // Wait a tick for readBase to resolve and both decodeBlob calls to start
    await new Promise((r) => setTimeout(r, 10));
    expect(decodeCall).toBe(2);
    staleDecode = true;
    for (const fn of pendingDecodes) fn();
    expect(await p2).toEqual({ hydratedFromStep: 0, completed: false, cancelled: true });
    expect(codec.stats().openDrawables).toBe(0);
    expect(engineCancelDecode.renderedCount).toBe(0);
    engineCancelDecode.dispose();

    // 3. Partial decode failure (paint decodes, over fails) -> closes paint drawable & falls back to full render
    let partialIdx = 0;
    let sawFullFallback = false;
    const enginePartial = makeEngine(lineArt);
    const p3 = await hydrateAndRenderWithBaseSnapshot({
      engine: enginePartial,
      artworkId: 'art-races',
      sheetKey: 'sheet:race',
      operations: ops123,
      clampedCursor: 123,
      isStale: () => false,
      onHydrationEnd: () => {},
      onHydratedSavedKey: () => {},
      runRender: async (forceFull) => {
        sawFullFallback = forceFull;
        enginePartial.renderUpTo(ops123, 123, forceFull);
        return true;
      },
      deps: {
        decodeBlob: async (blob) => {
          partialIdx += 1;
          return partialIdx === 1 ? codec.decodeBlob(blob) : null;
        },
      },
    });
    expect(p3).toEqual({ hydratedFromStep: 0, completed: true, cancelled: false });
    expect(sawFullFallback).toBe(true);
    expect(codec.stats().openDrawables).toBe(0);
    refEngine.renderUpTo(ops123, 123, true, false);
    assertBuffersEqual(harness.getBuffer(enginePartial.paintCanvas), harness.getBuffer(refEngine.paintCanvas), 'partial decode fallback');

    // 4. Encode failure in persistEngineBaseSnapshot rolls back lastSavedKey so retry succeeds
    let trackedKey = '';
    let encodeAttempt = 0;
    const failedSave = await persistEngineBaseSnapshot({
      engine: enginePartial,
      artworkId: 'art-encode-retry',
      sheetKey: 'sheet:race',
      operations: ops123,
      cursor: 123,
      getLastSavedKey: () => trackedKey,
      setLastSavedKey: (k) => {
        trackedKey = k;
      },
      deps: {
        encodeCanvas: async (canvas) => {
          encodeAttempt += 1;
          // Fail the over-paint encode on the first attempt
          return encodeAttempt === 2 ? null : codec.encodeCanvas(canvas);
        },
      },
    });
    expect(failedSave.saved).toBe(false);
    expect(trackedKey).toBe(''); // rolled back cleanly!

    const retrySave = await persistEngineBaseSnapshot({
      engine: enginePartial,
      artworkId: 'art-encode-retry',
      sheetKey: 'sheet:race',
      operations: ops123,
      cursor: 123,
      getLastSavedKey: () => trackedKey,
      setLastSavedKey: (k) => {
        trackedKey = k;
      },
      deps: { encodeCanvas: codec.encodeCanvas },
    });
    expect(retrySave.saved).toBe(true);
    expect(retrySave.step).toBe(23);
    expect(trackedKey).not.toBe('');

    // 5. Mismatched renderedCount guard prevents writing stale snapshot
    const mismatched = await persistEngineBaseSnapshot({
      engine: enginePartial,
      artworkId: 'art-encode-retry',
      sheetKey: 'sheet:race',
      operations: ops123,
      cursor: 120, // enginePartial.renderedCount is 123 !== 120
      getLastSavedKey: () => '',
      setLastSavedKey: () => {},
      deps: { encodeCanvas: codec.encodeCanvas },
    });
    expect(mismatched.saved).toBe(false);

    enginePartial.dispose();
    refEngine.dispose();
  });

  it('rejects legacy v1 final-step snapshots, isolates multi-artwork switching, and supports Re-render from scratch', async () => {
    const lineArt = makeLineArt();
    const codec = harness.createCodec();
    const deps: PaintSnapshotFlowDeps = {
      encodeCanvas: codec.encodeCanvas,
      decodeBlob: codec.decodeBlob,
    };

    const opsA = buildMixedOperations(123, 1111);
    const opsB = buildMixedOperations(140, 2222);

    // 1. Seed a legacy v1 snapshot stored at step === cursor (123)
    const legacyBlob = new Blob([new Uint8Array(W * H * 4)], { type: 'image/png' });
    await writePaintSnapshot({
      artworkId: 'art-A',
      fingerprint: `v1|sheet:A|${W}x${H}|123|${opsA[0].id}|${opsA[61].id}|${opsA[122].id}`,
      width: W,
      height: H,
      cursor: 123,
      pngBlob: legacyBlob,
      updatedAtMs: Date.now(),
    });

    // Opening art-A must ignore the legacy v1 snapshot, render from scratch once, and replace it with v2 step 73
    const engine = makeEngine(lineArt);
    let lastKey = '';
    const openA = await hydrateAndRenderWithBaseSnapshot({
      engine,
      artworkId: 'art-A',
      sheetKey: 'sheet:A',
      operations: opsA,
      clampedCursor: 123,
      isStale: () => false,
      onHydrationEnd: () => {},
      onHydratedSavedKey: (k) => {
        lastKey = k;
      },
      runRender: async (forceFull) => {
        expect(forceFull).toBe(true);
        engine.renderUpTo(opsA, 123, forceFull);
        return true;
      },
      onCompleted: async () => {
        await persistEngineBaseSnapshot({
          engine,
          artworkId: 'art-A',
          sheetKey: 'sheet:A',
          operations: opsA,
          cursor: 123,
          getLastSavedKey: () => lastKey,
          setLastSavedKey: (k) => {
            lastKey = k;
          },
          deps,
        });
      },
      deps,
    });
    expect(openA.hydratedFromStep).toBe(0);
    expect((fakeIdb.storeMap.get('art-A') as { cursor: number }).cursor).toBe(23);
    expect((fakeIdb.storeMap.get('art-A') as { fingerprint: string }).fingerprint.startsWith('v4|')).toBe(true);

    // 2. Switch to art-B (140 ops) -> persists step 40
    engine.clear();
    await hydrateAndRenderWithBaseSnapshot({
      engine,
      artworkId: 'art-B',
      sheetKey: 'sheet:B',
      operations: opsB,
      clampedCursor: 140,
      isStale: () => false,
      onHydrationEnd: () => {},
      onHydratedSavedKey: (k) => {
        lastKey = k;
      },
      runRender: async (forceFull) => {
        engine.renderUpTo(opsB, 140, forceFull);
        return true;
      },
      onCompleted: async () => {
        await persistEngineBaseSnapshot({
          engine,
          artworkId: 'art-B',
          sheetKey: 'sheet:B',
          operations: opsB,
          cursor: 140,
          getLastSavedKey: () => lastKey,
          setLastSavedKey: (k) => {
            lastKey = k;
          },
          deps,
        });
      },
      deps,
    });
    expect((fakeIdb.storeMap.get('art-B') as { cursor: number }).cursor).toBe(40);

    // 3. Switch back to art-A: instant memory LRU hit at step 23, zero IDB reads, immediate Undo is 0 ops
    const getsBeforeReturn = fakeIdb.stats().getCount;
    engine.clear();
    const returnA = await hydrateAndRenderWithBaseSnapshot({
      engine,
      artworkId: 'art-A',
      sheetKey: 'sheet:A',
      operations: opsA,
      clampedCursor: 123,
      isStale: () => false,
      onHydrationEnd: () => {},
      onHydratedSavedKey: (k) => {
        lastKey = k;
      },
      runRender: async (forceFull) => {
        expect(forceFull).toBe(false);
        engine.renderUpTo(opsA, 123, forceFull);
        return true;
      },
      deps,
    });
    expect(returnA.hydratedFromStep).toBe(23);
    expect(fakeIdb.stats().getCount).toBe(getsBeforeReturn);
    engine.renderUpTo(opsA, 122, false);
    expect(engine.lastRenderStats.replayedOps).toBe(0);

    // 4. Re-render from scratch: deletePaintSnapshot + clear + full render + persist fresh v3 step 23
    lastKey = '';
    await deletePaintSnapshot('art-A');
    expect(fakeIdb.storeMap.has('art-A')).toBe(false);
    engine.clear();
    engine.renderUpTo(opsA, 123, true);
    const rebuilt = await persistEngineBaseSnapshot({
      engine,
      artworkId: 'art-A',
      sheetKey: 'sheet:A',
      operations: opsA,
      cursor: 123,
      getLastSavedKey: () => lastKey,
      setLastSavedKey: (k) => {
        lastKey = k;
      },
      deps,
    });
    expect(rebuilt.saved).toBe(true);
    expect(rebuilt.step).toBe(23);
    const expectedFp23 = computePaintSnapshotFingerprint({
      sheetKey: 'sheet:A',
      width: W,
      height: H,
      operations: opsA,
      cursor: 23,
    });
    expect((fakeIdb.storeMap.get('art-A') as { fingerprint: string }).fingerprint).toBe(expectedFp23);

    engine.dispose();
    expect(codec.stats().openDrawables).toBe(0);
  });

  it('keeps Web Worker import graphs free of React/JSX modules so @react-refresh never loads inside workers', () => {
    const libDir = path.resolve(__dirname, '..');
    const resolveLocal = (fromFile: string, spec: string): string | null => {
      if (!spec.startsWith('.')) return null;
      const base = path.resolve(path.dirname(fromFile), spec);
      for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}.js`, path.join(base, 'index.ts')]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return candidate;
        }
      }
      return null;
    };

    const visited = new Set<string>();
    const queue = [
      path.join(libDir, 'artworkRenderWorker.ts'),
      path.join(libDir, 'lineArtVectorizeWorker.ts'),
    ];
    while (queue.length > 0) {
      const file = queue.shift()!;
      if (visited.has(file)) continue;
      visited.add(file);
      expect(file.endsWith('.tsx'), `Worker transitively imported TSX file: ${file}`).toBe(false);
      const src = fs.readFileSync(file, 'utf8');
      for (const m of src.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)) {
        const spec = m[1];
        expect(spec === 'react' || spec.startsWith('react/'), `Worker imported React in ${file}`).toBe(false);
        const resolved = resolveLocal(file, spec);
        if (resolved && !visited.has(resolved)) {
          queue.push(resolved);
        }
      }
    }
    expect(visited.size).toBeGreaterThanOrEqual(8);
  });

  it('weights snapshot target step by stroke point cost so 12 mega-strokes (like 300k-pt stress file) snapshot at step 8 and replay 4 strokes', async () => {
    const makeDenseStroke = (tool: StrokeTool, pointCount: number, seed: number) =>
      createStrokeOp({
        tool,
        color: '#2563EB',
        size: 0.08,
        opacity: 0.85,
        seed,
        points: Array.from({ length: pointCount }, (_, idx) => {
          const t = pointCount > 1 ? idx / (pointCount - 1) : 0;
          return {
            x: 0.1 + t * 0.8,
            y: 0.15 + ((seed % 7) / 8) * 0.7 + Math.sin(t * Math.PI * 4) * 0.03,
            pressure: 0.8,
            tilt: 0,
            dtMs: idx === 0 ? 0 : 8,
            twist: 0,
          };
        }),
      });

    // 1. Cost estimation: normal ops = 1, mega strokes scale with point count & brush texture
    const normalFill = createFillOp({ x: 0.25, y: 0.25, color: '#EF4444', opacity: 1 });
    expect(estimateOperationRenderCost(normalFill)).toBe(1);
    expect(estimateOperationRenderCost(makeDenseStroke(StrokeTool.PEN, 500, 1))).toBe(1);
    expect(estimateOperationRenderCost(makeDenseStroke(StrokeTool.PEN, 25_000, 2))).toBe(14);
    expect(estimateOperationRenderCost(makeDenseStroke(StrokeTool.CRAYON, 25_000, 3))).toBe(32);

    // 2. Exact testdata-stress-mega-300k-pts layout (12 x 25k-pt alternating Pen/Crayon/Pencil/Marker)
    //    Tail costs: Marker(14) + Pencil(32) + Crayon(32) + Pen(14) = 92 <= 100 -> snapshot at step 8 (4-stroke tail)
    const megaTools = [StrokeTool.PEN, StrokeTool.CRAYON, StrokeTool.PENCIL, StrokeTool.MARKER];
    const megaOps = Array.from({ length: 12 }, (_, idx) =>
      makeDenseStroke(megaTools[idx % megaTools.length], 25_000, idx + 1),
    );
    expect(computePersistedSnapshotTargetStep(12, megaOps)).toBe(8);
    expect(computePersistedSnapshotTargetStep(1, megaOps)).toBe(0);
    expect(
      shouldHydrateBaseSnapshot({
        clampedCursor: 12,
        operations: megaOps,
        switchedArtwork: true,
        renderedCount: 0,
        hydratingSnapshot: false,
        hasActiveRenderJob: false,
      }),
    ).toBe(true);

    // 3. 30 heavy textured Crayon strokes (3,200 pts each = cost 5) -> 20 strokes fit in 100-unit budget -> step 10
    const crayonOps = Array.from({ length: 30 }, (_, idx) =>
      makeDenseStroke(StrokeTool.CRAYON, 3_200, idx + 100),
    );
    expect(computePersistedSnapshotTargetStep(30, crayonOps)).toBe(10);

    // 4. End-to-end persist -> cold reload -> 4-op tail replay -> 4 consecutive 0-op instant Undos + Redo
    // Use 40,000-pt Marker strokes (cost 23 each -> 4 strokes = 92 <= 100) so step 8 is persisted cleanly
    const heavyOps = Array.from({ length: 12 }, (_, idx) =>
      makeDenseStroke(StrokeTool.MARKER, 40_000, idx + 200),
    );
    expect(computePersistedSnapshotTargetStep(12, heavyOps)).toBe(8);

    const lineArt = makeLineArt();
    const codec = harness.createCodec();
    const deps: PaintSnapshotFlowDeps = {
      encodeCanvas: codec.encodeCanvas,
      decodeBlob: codec.decodeBlob,
    };

    // Cold open persists step 8
    const engine1 = makeEngine(lineArt);
    let lastKey = '';
    engine1.renderUpTo(heavyOps, 12, true);
    const saved = await persistEngineBaseSnapshot({
      engine: engine1,
      artworkId: 'art-mega-12',
      sheetKey: 'sheet:blank',
      operations: heavyOps,
      cursor: 12,
      getLastSavedKey: () => lastKey,
      setLastSavedKey: (k) => {
        lastKey = k;
      },
      deps,
    });
    expect(saved.saved).toBe(true);
    expect(saved.step).toBe(8);
    engine1.dispose();

    // Cold reload hydrates exact step 12 with 0 replayed ops AND seeds baseSnapshot at step 8 for fast Undo
    clearRenderCacheMemoryForTests();
    const engine2 = makeEngine(lineArt);
    const opened = await hydrateAndRenderWithBaseSnapshot({
      engine: engine2,
      artworkId: 'art-mega-12',
      sheetKey: 'sheet:blank',
      operations: heavyOps,
      clampedCursor: 12,
      isStale: () => false,
      onHydrationEnd: () => {},
      onHydratedSavedKey: () => {},
      runRender: async (forceFull) => {
        expect(forceFull).toBe(false);
        engine2.renderUpTo(heavyOps, 12, forceFull);
        return true;
      },
      deps,
    });
    expect(opened).toEqual({ hydratedFromStep: 12, completed: true, cancelled: false });
    expect(engine2.lastRenderStats.startIdx).toBe(12);
    expect(engine2.lastRenderStats.replayedOps).toBe(0);
    expect(engine2.getBaseSnapshotStep()).toBe(8);

    // First Undo (12 -> 11) starts from the seeded step-8 baseSnapshot (replaying 3 strokes, never from 0)
    // and caches 9, 10 so subsequent Undos (10, 9, 8) and Redo (9) are ALL 0 replayed ops!
    engine2.renderUpTo(heavyOps, 11, false);
    expect(engine2.lastRenderStats.startIdx).toBe(8);
    expect(engine2.lastRenderStats.replayedOps).toBe(3);
    for (const step of [10, 9, 8]) {
      engine2.renderUpTo(heavyOps, step, false);
      expect(engine2.lastRenderStats.replayedOps).toBe(0);
    }
    engine2.renderUpTo(heavyOps, 9, false);
    expect(engine2.lastRenderStats.replayedOps).toBe(0);

    engine2.dispose();
    expect(codec.stats().openDrawables).toBe(0);
  }, 15_000);

  it('preserves the hydration token when runCanvasRender starts after hydration so cold opens always persist their base snapshot and report hydrated startIdx', async () => {
    const coloringCanvasPath = path.resolve(__dirname, '../../components/ColoringCanvas.tsx');
    const canvasSource = fs.readFileSync(coloringCanvasPath, 'utf8');
    expect(canvasSource).toContain('preserveHydrationToken: true');
    expect(canvasSource).toContain('if (!options?.preserveHydrationToken)');
    expect(canvasSource).toContain('completed: handle.startIdx ?? 0');

    const lineArt = makeLineArt();
    const ops = buildMixedOperations(120, 777);
    const codec = harness.createCodec();
    const deps: PaintSnapshotFlowDeps = {
      encodeCanvas: codec.encodeCanvas,
      decodeBlob: codec.decodeBlob,
    };

    // Simulate ColoringCanvas's exact paintHydrationTokenRef + cancelPendingRender lifecycle
    let paintHydrationToken = 0;
    let lastSavedKey = '';
    const cancelPendingRender = (opts?: { preserveHydrationToken?: boolean }) => {
      if (!opts?.preserveHydrationToken) {
        paintHydrationToken += 1;
      }
    };

    // 1. Cold open: runRender invokes cancelPendingRender({ preserveHydrationToken: true })
    //    so onCompleted is NOT mistakenly treated as stale and step 70 is persisted to IDB.
    const engine1 = makeEngine(lineArt);
    cancelPendingRender();
    const openToken1 = ++paintHydrationToken;
    const open1 = await hydrateAndRenderWithBaseSnapshot({
      engine: engine1,
      artworkId: 'art-token-regression',
      sheetKey: 'sheet:fox',
      operations: ops,
      clampedCursor: 120,
      isStale: () => openToken1 !== paintHydrationToken,
      onHydrationEnd: () => {},
      onHydratedSavedKey: (k) => {
        lastSavedKey = k;
      },
      runRender: async (forceFull) => {
        cancelPendingRender({ preserveHydrationToken: true });
        const handle = engine1.renderUpToAsync(ops, 120, { forceFull });
        expect(handle.startIdx).toBe(0);
        return handle.promise;
      },
      onCompleted: async () => {
        await persistEngineBaseSnapshot({
          engine: engine1,
          artworkId: 'art-token-regression',
          sheetKey: 'sheet:fox',
          operations: ops,
          cursor: 120,
          getLastSavedKey: () => lastSavedKey,
          setLastSavedKey: (k) => {
            lastSavedKey = k;
          },
          deps,
        });
      },
      deps,
    });
    expect(open1).toEqual({ hydratedFromStep: 0, completed: true, cancelled: false });
    expect((fakeIdb.storeMap.get('art-token-regression') as { cursor: number } | undefined)?.cursor).toBe(20);
    engine1.dispose();

    // 2. Cold reload: hydrates step 20 from IDB and renderUpToAsync reports startIdx === 20
    clearRenderCacheMemoryForTests();
    const engine2 = makeEngine(lineArt);
    cancelPendingRender();
    const openToken2 = ++paintHydrationToken;
    let observedReloadStartIdx = -1;
    const open2 = await hydrateAndRenderWithBaseSnapshot({
      engine: engine2,
      artworkId: 'art-token-regression',
      sheetKey: 'sheet:fox',
      operations: ops,
      clampedCursor: 120,
      isStale: () => openToken2 !== paintHydrationToken,
      onHydrationEnd: () => {},
      onHydratedSavedKey: (k) => {
        lastSavedKey = k;
      },
      runRender: async (forceFull) => {
        cancelPendingRender({ preserveHydrationToken: true });
        const handle = engine2.renderUpToAsync(ops, 120, { forceFull });
        observedReloadStartIdx = handle.startIdx ?? -1;
        return handle.promise;
      },
      deps,
    });
    expect(open2).toEqual({ hydratedFromStep: 20, completed: true, cancelled: false });
    expect(observedReloadStartIdx).toBe(20);
    expect(engine2.lastRenderStats.startIdx).toBe(20);
    expect(engine2.lastRenderStats.replayedOps).toBe(100);
    engine2.dispose();

    // 3. External cancellation during render (without preserveHydrationToken) still suppresses onCompleted
    const engine3 = makeEngine(lineArt);
    cancelPendingRender();
    const openToken3 = ++paintHydrationToken;
    let completedAfterExternalCancel = false;
    const open3 = await hydrateAndRenderWithBaseSnapshot({
      engine: engine3,
      artworkId: 'art-token-cancelled',
      sheetKey: 'sheet:fox',
      operations: ops,
      clampedCursor: 120,
      isStale: () => openToken3 !== paintHydrationToken,
      onHydrationEnd: () => {},
      onHydratedSavedKey: () => {},
      runRender: async (forceFull) => {
        cancelPendingRender({ preserveHydrationToken: true });
        const handle = engine3.renderUpToAsync(ops, 120, { forceFull });
        // Simulate user switching pages mid-render
        cancelPendingRender();
        return handle.promise;
      },
      onCompleted: () => {
        completedAfterExternalCancel = true;
      },
      deps,
    });
    expect(open3.cancelled).toBe(true);
    expect(completedAfterExternalCancel).toBe(false);
    engine3.dispose();
    expect(codec.stats().openDrawables).toBe(0);
  });

  it('keeps packed worker stroke rendering draw-call-identical to object rendering, bounds dirty rects tightly, and skips outline getImageData readbacks', () => {
    const CW = 200;
    const CH = 200;

    type RecordedDraw = {
      cmd: string;
      args: number[];
      fillStyle: unknown;
      strokeStyle: unknown;
      lineWidth: number;
      lineCap: string;
      lineJoin: string;
    };

    const createRecorderCtx = () => {
      const draws: RecordedDraw[] = [];
      let fillStyle: unknown = '#000000';
      let strokeStyle: unknown = '#000000';
      let lineWidth = 1;
      let lineCap = 'butt';
      let lineJoin = 'miter';
      const push = (cmd: string, args: number[]) => {
        draws.push({ cmd, args, fillStyle, strokeStyle, lineWidth, lineCap, lineJoin });
      };
      const ctx = {
        canvas: { width: CW, height: CH },
        get fillStyle() {
          return fillStyle;
        },
        set fillStyle(v: unknown) {
          fillStyle = v;
        },
        get strokeStyle() {
          return strokeStyle;
        },
        set strokeStyle(v: unknown) {
          strokeStyle = v;
        },
        get lineWidth() {
          return lineWidth;
        },
        set lineWidth(v: number) {
          lineWidth = v;
        },
        get lineCap() {
          return lineCap;
        },
        set lineCap(v: string) {
          lineCap = v;
        },
        get lineJoin() {
          return lineJoin;
        },
        set lineJoin(v: string) {
          lineJoin = v;
        },
        beginPath: () => push('beginPath', []),
        closePath: () => push('closePath', []),
        moveTo: (x: number, y: number) => push('moveTo', [x, y]),
        lineTo: (x: number, y: number) => push('lineTo', [x, y]),
        rect: (x: number, y: number, w: number, h: number) => push('rect', [x, y, w, h]),
        fillRect: (x: number, y: number, w: number, h: number) => push('fillRect', [x, y, w, h]),
        arc: (x: number, y: number, r: number, s: number, e: number) => push('arc', [x, y, r, s, e]),
        ellipse: (x: number, y: number, rx: number, ry: number, rot: number, s: number, e: number) =>
          push('ellipse', [x, y, rx, ry, rot, s, e]),
        fill: () => push('fill', []),
        stroke: () => push('stroke', []),
      };
      return { ctx: ctx as unknown as Render2DContext, draws };
    };

    const tools = [
      StrokeTool.PEN,
      StrokeTool.MARKER,
      StrokeTool.PENCIL,
      StrokeTool.CRAYON,
      StrokeTool.ERASER,
    ];

    const strokeOps: DrawingOperation[] = [
      // Multi-point strokes across every brush tool with pressure, tilt, dtMs, and twist
      ...tools.map((tool, idx) =>
        createStrokeOp({
          tool,
          color: '#2563EB',
          opacity: 0.8,
          size: 0.04,
          seed: 1001 + idx,
          points: Array.from({ length: 12 }, (_, p) => ({
            x: 0.25 + p * 0.04,
            y: 0.3 + Math.sin(p * 0.7) * 0.12,
            pressure: 0.25 + (p / 11) * 0.7,
            tilt: (p % 3) * 0.35,
            dtMs: p === 0 ? 0 : 6 + (p % 5) * 4,
            twist: (p * 37) % 360,
          })),
        }),
      ),
      // Single-point dabs across every brush tool
      ...tools.map((tool, idx) =>
        createStrokeOp({
          tool,
          color: '#EF4444',
          opacity: 1,
          size: 0.03,
          seed: 2001 + idx,
          points: [{ x: 0.5, y: 0.5, pressure: 0.7, tilt: 0.3, dtMs: 0, twist: 45 }],
        }),
      ),
      // Corrupt stroke containing NaN alongside valid points
      createStrokeOp({
        tool: StrokeTool.PEN,
        color: '#10B981',
        opacity: 1,
        size: 0.02,
        seed: 3001,
        points: [
          { x: 0.2, y: 0.2, pressure: 0.6, tilt: 0, dtMs: 0, twist: 0 },
          { x: Number.NaN, y: 0.4, pressure: 0.6, tilt: 0, dtMs: 8, twist: 0 },
          { x: 0.6, y: 0.7, pressure: 0.8, tilt: 0.1, dtMs: 12, twist: 20 },
        ],
      }),
      // Strictly off-canvas stroke -> dirtyRect must be null and produce zero draw calls
      createStrokeOp({
        tool: StrokeTool.MARKER,
        color: '#000000',
        opacity: 1,
        size: 0.02,
        seed: 4001,
        points: [
          { x: -1.5, y: -1.5, pressure: 0.5, tilt: 0, dtMs: 0, twist: 0 },
          { x: -1.2, y: -1.2, pressure: 0.5, tilt: 0, dtMs: 8, twist: 0 },
        ],
      }),
    ];

    const packed = packWorkerOperations(strokeOps, 0, strokeOps.length);
    for (let i = 0; i < packed.ops.length; i++) {
      const op = packed.ops[i];
      if (op.kind !== 'stroke') continue;

      const unpackedPoints = unpackWorkerStrokePoints(
        packed.pointsBuffer,
        op.pointOffset,
        op.pointCount,
      );
      const recUnpacked = createRecorderCtx();
      const boundsUnpacked = renderStrokeToScratch(
        recUnpacked.ctx,
        { tool: op.tool, color: op.color, size: op.size, seed: op.seed, points: unpackedPoints },
        CW,
        CH,
      );

      const recPacked = createRecorderCtx();
      const boundsPacked = renderPackedStrokeToScratch(
        recPacked.ctx,
        { tool: op.tool, color: op.color, size: op.size, seed: op.seed },
        packed.pointsBuffer,
        op.pointOffset,
        op.pointCount,
        CW,
        CH,
      );

      // Exact draw-call-for-draw-call identity between object and flat-buffer renderers
      expect(boundsPacked).toEqual(boundsUnpacked);
      expect(recPacked.draws).toEqual(recUnpacked.draws);

      if (i === strokeOps.length - 1) {
        // Off-canvas stroke skipped completely
        expect(boundsPacked).toBeNull();
        expect(recPacked.draws.length).toBe(0);
      } else {
        expect(boundsPacked).not.toBeNull();
        const b = boundsPacked!;
        // Every drawn point must stay strictly inside the returned dirty rect
        for (const d of recPacked.draws) {
          if (d.cmd === 'moveTo' || d.cmd === 'lineTo') {
            const halfW = d.lineWidth * 0.5 + 1;
            expect(d.args[0] - halfW).toBeGreaterThanOrEqual(b.x - 1);
            expect(d.args[0] + halfW).toBeLessThanOrEqual(b.x + b.w + 1);
            expect(d.args[1] - halfW).toBeGreaterThanOrEqual(b.y - 1);
            expect(d.args[1] + halfW).toBeLessThanOrEqual(b.y + b.h + 1);
          } else if (d.cmd === 'rect' || d.cmd === 'fillRect') {
            expect(d.args[0]).toBeGreaterThanOrEqual(b.x);
            expect(d.args[0] + d.args[2]).toBeLessThanOrEqual(b.x + b.w);
            expect(d.args[1]).toBeGreaterThanOrEqual(b.y);
            expect(d.args[1] + d.args[3]).toBeLessThanOrEqual(b.y + b.h);
          }
        }
      }
    }

    // Verify compositeScratchStroke uses dirty rect (not full-canvas drawImage / clearRect)
    const drawImageCalls: number[][] = [];
    const clearRectCalls: number[][] = [];
    const fakePaintCtx = {
      save: () => {},
      restore: () => {},
      globalCompositeOperation: 'source-over',
      globalAlpha: 1,
      drawImage: (...args: unknown[]) => {
        drawImageCalls.push(args.slice(1).map(Number));
      },
    } as unknown as CanvasRenderingContext2D;
    const fakeScratchCtx = {
      clearRect: (x: number, y: number, w: number, h: number) => {
        clearRectCalls.push([x, y, w, h]);
      },
    } as unknown as CanvasRenderingContext2D;
    compositeScratchStroke(
      fakePaintCtx,
      {} as HTMLCanvasElement,
      fakeScratchCtx,
      StrokeTool.MARKER,
      0.75,
      CW,
      CH,
      '#2563EB',
      { x: 10, y: 20, w: 30, h: 40 },
    );
    expect(drawImageCalls).toEqual([[10, 20, 30, 40, 10, 20, 30, 40]]);
    expect(clearRectCalls).toEqual([[10, 20, 30, 40]]);

    // Verify computeArtworkFillRegion skips full-canvas getImageData when tapping a printed outline pixel
    let readbacks = 0;
    const fakeReadbackCtx = {
      getImageData: () => {
        readbacks++;
        return { data: new Uint8ClampedArray(16 * 16 * 4) };
      },
    } as unknown as CanvasRenderingContext2D;
    const mask = new Uint8Array(16 * 16);
    mask[8 * 16 + 8] = 1; // printed outline at (8, 8)
    const hitOutline = computeArtworkFillRegion(
      fakeReadbackCtx,
      16,
      16,
      8.2,
      8.4,
      '#FF0000',
      false,
      true, // forces dynamic path
      mask,
    );
    expect(hitOutline).toBeNull();
    expect(readbacks).toBe(0);
  });

  it('advances replay playback via applyReplayStep pixel-exact without per-step recent snapshot churn and keeps ColoringCanvas replay async-safe and blur-resilient', () => {
    const lineArt = makeLineArt();
    const ops = buildMixedOperations(120, 4242);
    const replayEngine = makeEngine(lineArt);
    const refEngine = makeEngine(lineArt);

    for (let i = 0; i < ops.length; i++) {
      replayEngine.applyReplayStep(ops[i]);
    }
    expect(replayEngine.renderedCount).toBe(120);
    // Only coarse deep checkpoints at 50 and 100 are kept; zero rolling recent/near snapshot copies per frame
    expect(replayEngine.getCheckpointState()).toEqual({
      deep: [50, 100],
      near: [],
      recent: [],
      renderedCount: 120,
    });

    refEngine.renderUpTo(ops, 120, true, false);
    assertBuffersEqual(
      harness.getBuffer(replayEngine.paintCanvas),
      harness.getBuffer(refEngine.paintCanvas),
      'applyReplayStep 120-op replay matches renderUpTo pixel-for-pixel',
    );

    // Scrubbing backward to step 70 reuses the deep checkpoint at 50 (only <= 20 ops replayed)
    replayEngine.renderUpTo(ops, 70, false);
    expect(replayEngine.lastRenderStats.startIdx).toBe(50);
    expect(replayEngine.lastRenderStats.replayedOps).toBeLessThanOrEqual(20);

    replayEngine.dispose();
    refEngine.dispose();

    const coloringCanvasPath = path.resolve(__dirname, '../../components/ColoringCanvas.tsx');
    const canvasSource = fs.readFileSync(coloringCanvasPath, 'utf8');
    expect(canvasSource).toContain('engine.applyReplayStep(op)');
    expect(canvasSource).toContain('shouldUseAsyncRender(artwork.operations, idx, nextStep)');
    expect(canvasSource).toContain('onWindowDeactivate(false)');
    expect(canvasSource).toContain('if (baseTarget > engine.renderedCount)');
  });

  it('captures full-res replay keyframes during filmstrip loading so scrubbing, playback, and exit restore stay fast and pixel-exact', async () => {
    expect(computeReplayKeyframeSteps(0)).toEqual([]);
    expect(computeReplayKeyframeSteps(1)).toEqual([1]);
    // 12-op artwork (like testdata-stress-mega-300k-pts): EVERY step gets a full-res keyframe!
    expect(computeReplayKeyframeSteps(12, 12)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    // 1000-op artwork (like testdata-stress-legacy-text-1000): 12 evenly-spaced keyframes ending at 1000
    const steps1000 = computeReplayKeyframeSteps(1000, 12);
    expect(steps1000.length).toBe(12);
    expect(steps1000[steps1000.length - 1]).toBe(1000);
    expect(steps1000[0]).toBe(83);

    const lineArt = makeLineArt();
    const ops = buildMixedOperations(120, 7171);
    const engine = makeEngine(lineArt);
    const refEngine = makeEngine(lineArt);

    // Seed normal render so baseSnapshot at step 20 exists before Replay starts
    engine.renderUpTo(ops, 120, true);
    expect(engine.getBaseSnapshotStep()).toBe(20);

    // Build filmstrip (16 frames) + 12 full-res replay keyframes into targetEngine in one pass
    const handle = renderReplayFilmstripAsync(lineArt, ops, 120, {
      maxFrames: 16,
      maxKeyframes: 12,
      thumbDim: 48,
      targetEngine: engine,
    });
    const frames = await handle.promise;
    expect(frames).not.toBeNull();
    expect(frames!.length).toBe(16);
    expect(engine.getReplayKeyframeSteps()).toEqual([10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120]);

    // Entering replay clears paint to step 0 while keeping both replayKeyframes AND baseSnapshot
    engine.clearPaintForReplay();
    expect(engine.renderedCount).toBe(0);
    expect(engine.getReplayKeyframeSteps().length).toBe(12);
    expect(engine.getBaseSnapshotStep()).toBe(20);

    // Scrubbing directly to a keyframe (step 80) is 0 replayed ops and pixel-exact
    engine.renderUpTo(ops, 80, false);
    expect(engine.lastRenderStats.startIdx).toBe(80);
    expect(engine.lastRenderStats.replayedOps).toBe(0);
    refEngine.renderUpTo(ops, 80, true, false);
    assertBuffersEqual(
      harness.getBuffer(engine.paintCanvas),
      harness.getBuffer(refEngine.paintCanvas),
      'scrub to replay keyframe 80',
    );

    // Scrubbing backward between keyframes (step 64) starts from keyframe 60 (<= 4 ops!)
    engine.renderUpTo(ops, 64, false);
    expect(engine.lastRenderStats.startIdx).toBe(60);
    expect(engine.lastRenderStats.replayedOps).toBeLessThanOrEqual(4);
    refEngine.renderUpTo(ops, 64, true, false);
    assertBuffersEqual(
      harness.getBuffer(engine.paintCanvas),
      harness.getBuffer(refEngine.paintCanvas),
      'scrub backward to step 64 from keyframe 60',
    );

    // Exiting replay via final keyframe (120) is a 0-op instant blit, then clearReplayKeyframes frees VRAM
    expect(engine.hasReplayKeyframe(120)).toBe(true);
    engine.renderUpTo(ops, 120, false);
    expect(engine.lastRenderStats.startIdx).toBe(120);
    expect(engine.lastRenderStats.replayedOps).toBe(0);
    engine.clearReplayKeyframes();
    expect(engine.getReplayKeyframeSteps()).toEqual([]);
    // Base snapshot at step 20 is still intact after exiting replay
    expect(engine.getBaseSnapshotStep()).toBe(20);

    engine.dispose();
    refEngine.dispose();
  });

  it('skips checkpoint churn and coalesces queued scrub jobs without clobbering baseSnapshot', async () => {
    const lineArt = makeLineArt();
    const ops = buildMixedOperations(160, 8282);
    const engine = makeEngine(lineArt);
    const refEngine = makeEngine(lineArt);

    // Seed normal render so baseSnapshot at step 60 exists before Replay starts
    engine.renderUpTo(ops, 160, true);
    expect(engine.getBaseSnapshotStep()).toBe(60);

    // Build replay keyframes and enter replay mode
    await renderReplayFilmstripAsync(lineArt, ops, 160, {
      maxFrames: 16,
      maxKeyframes: 12,
      thumbDim: 48,
      targetEngine: engine,
    }).promise;
    engine.clearPaintForReplay();
    expect(engine.getBaseSnapshotStep()).toBe(60);
    expect(engine.hasExactSnapshotAt(0)).toBe(true);
    expect(engine.hasExactSnapshotAt(60)).toBe(true);
    expect(engine.hasExactSnapshotAt(160)).toBe(true);
    expect(engine.hasExactSnapshotAt(77)).toBe(false);

    // Scrub forward and backward repeatedly with captureCheckpoints: false
    for (const target of [115, 77, 145, 33, 152, 41]) {
      const handle = engine.renderUpToAsync(ops, target, {
        forceFull: false,
        captureCheckpoints: false,
      });
      const completed = await handle.promise;
      expect(completed).toBe(true);
      expect(engine.renderedCount).toBe(target);
      // Scrubbing must never churn deep/near/recent checkpoints or overwrite baseSnapshot
      const cpState = engine.getCheckpointState();
      expect(cpState.deep).toEqual([]);
      expect(cpState.near).toEqual([]);
      expect(cpState.recent).toEqual([]);
      expect(engine.getBaseSnapshotStep()).toBe(60);
    }

    // Final scrubbed canvas matches full reference render pixel-for-pixel
    refEngine.renderUpTo(ops, 41, true, false);
    assertBuffersEqual(
      harness.getBuffer(engine.paintCanvas),
      harness.getBuffer(refEngine.paintCanvas),
      'scrubbing with captureCheckpoints:false matches reference pixels',
    );

    engine.dispose();
    refEngine.dispose();

    // Guard worker mailbox coalescing + rAF scrub coalescing in source
    const workerSource = fs.readFileSync(
      path.resolve(__dirname, '../artworkRenderWorker.ts'),
      'utf8',
    );
    expect(workerSource).toContain('const SLICE_BUDGET_MS = 16;');
    expect(workerSource).toContain('enqueueJobRequest(msg)');
    expect(workerSource).toContain('discardQueuedStartRequest()');

    const canvasSource = fs.readFileSync(
      path.resolve(__dirname, '../../components/ColoringCanvas.tsx'),
      'utf8',
    );
    expect(canvasSource).toContain('captureCheckpoints: false');
    expect(canvasSource).toContain('replaySeekRafRef');
    expect(canvasSource).toContain('engine.hasExactSnapshotAt(clamped)');
  });

  it('streams replay filmstrip frames and keyframes incrementally on a dedicated worker without blocking Replay UI', async () => {
    const lineArt = makeLineArt();
    const ops = buildMixedOperations(96, 9393);
    const engine = makeEngine(lineArt);

    const streamedSteps: number[] = [];
    const keyframeCountsAtEachFrame: number[] = [];
    const progressSamples: number[] = [];

    const handle = renderReplayFilmstripAsync(lineArt, ops, 96, {
      maxFrames: 16,
      maxKeyframes: 12,
      thumbDim: 48,
      targetEngine: engine,
      onFrame: (frame) => {
        streamedSteps.push(frame.step);
        keyframeCountsAtEachFrame.push(engine.getReplayKeyframeSteps().length);
      },
      onProgress: (completed) => {
        progressSamples.push(completed);
      },
    });
    const frames = await handle.promise;
    expect(frames).not.toBeNull();
    expect(streamedSteps.length).toBe(frames!.length);
    expect(streamedSteps[0]).toBe(0);
    expect(streamedSteps[streamedSteps.length - 1]).toBe(96);
    // Keyframes must populate progressively during streaming (not only after completion)
    expect(engine.getReplayKeyframeSteps().length).toBe(12);
    expect(keyframeCountsAtEachFrame[keyframeCountsAtEachFrame.length - 1]).toBeGreaterThanOrEqual(
      11,
    );
    expect(progressSamples.length).toBeGreaterThan(0);

    engine.dispose();

    // Verify dedicated background filmstrip worker and non-blocking UI wiring
    const clientSource = fs.readFileSync(
      path.resolve(__dirname, '../artworkRenderWorkerClient.ts'),
      'utf8',
    );
    expect(clientSource).toContain('export const replayFilmstripWorker = new ArtworkRenderWorkerClient()');

    const workerSource = fs.readFileSync(
      path.resolve(__dirname, '../artworkRenderWorker.ts'),
      'utf8',
    );
    expect(workerSource).toContain("type: 'filmstrip-chunk'");

    const canvasSource = fs.readFileSync(
      path.resolve(__dirname, '../../components/ColoringCanvas.tsx'),
      'utf8',
    );
    expect(canvasSource).toContain('replayFilmstripJobRef');
    expect(canvasSource).toContain('filmstripProgress={replayFilmstripProgress}');
  });

  it('never invokes onProgress synchronously before renderUpToAsync or renderReplayFilmstripAsync returns handle (no TDZ ReferenceError)', async () => {
    const lineArt = makeLineArt();
    const engine = makeEngine(lineArt);
    // Include paintOverLines so renderUpToAsync takes the main-thread runTimeSlicedFallback path
    const ops: DrawingOperation[] = [];
    for (let i = 0; i < 120; i++) {
      ops.push(
        createStrokeOp({
          tool: StrokeTool.MARKER,
          color: '#E63946',
          size: 0.04,
          opacity: 1,
          seed: i + 1,
          paintOverLines: i % 2 === 0,
          points: [
            { x: 0.1, y: 0.1 + (i % 10) * 0.07, pressure: 0.8, tilt: 0, dtMs: 0, twist: 0 },
            { x: 0.8, y: 0.1 + (i % 10) * 0.07, pressure: 0.8, tilt: 0, dtMs: 12, twist: 0 },
          ],
        }),
      );
    }

    const renderSeenHandles: boolean[] = [];
    const renderHandle = engine.renderUpToAsync(ops, ops.length, {
      forceFull: true,
      onProgress: () => {
        // Before the fix, reading `renderHandle` here threw ReferenceError (TDZ)
        renderSeenHandles.push(Boolean(renderHandle && renderHandle.isAsync));
      },
    });
    expect(await renderHandle.promise).toBe(true);
    expect(renderSeenHandles.length).toBeGreaterThan(0);
    expect(renderSeenHandles.every(Boolean)).toBe(true);

    const filmstripSeenHandles: boolean[] = [];
    const filmstripHandle = renderReplayFilmstripAsync(lineArt, ops, ops.length, {
      maxFrames: 8,
      maxKeyframes: 6,
      thumbDim: 16,
      targetEngine: engine,
      onProgress: () => {
        // Reading `filmstripHandle` here must never throw TDZ ReferenceError
        filmstripSeenHandles.push(Boolean(filmstripHandle && filmstripHandle.isAsync));
      },
    });
    const frames = await filmstripHandle.promise;
    expect(frames).not.toBeNull();
    expect(filmstripSeenHandles.length).toBeGreaterThan(0);
    expect(filmstripSeenHandles.every(Boolean)).toBe(true);

    engine.dispose();
  });

  it('persists separated exact paint/overPaint layers for instant drawing while a shadow engine warms up undo checkpoints offscreen and swaps atomically', async () => {
    const lineArt = makeLineArt();
    const ops = buildMixedOperations(84, 7171);
    // Include an over-line stroke before openCursor so both paintCanvas and overPaintCanvas are exercised
    ops[40] = createStrokeOp({
      tool: StrokeTool.MARKER,
      color: '#F59E0B',
      size: 0.045,
      opacity: 0.9,
      seed: 4040,
      paintOverLines: true,
      points: [
        { x: 0.2, y: 0.25, pressure: 0.8, tilt: 0, dtMs: 0, twist: 0 },
        { x: 0.75, y: 0.7, pressure: 0.8, tilt: 0, dtMs: 12, twist: 0 },
      ],
    });
    const openCursor = 80;
    const preOpenOps = ops.slice(0, openCursor);
    const codec = harness.createCodec();
    const deps: PaintSnapshotFlowDeps = {
      encodeCanvas: codec.encodeCanvas,
      decodeBlob: codec.decodeBlob,
    };

    // 1. Initial session renders 0..80 and persists exact separated paint + overPaint layers (includeExact: true)
    const initialEngine = makeEngine(lineArt);
    initialEngine.renderUpTo(preOpenOps, openCursor, true);
    let savedKey = '';
    const persisted = await persistEngineBaseSnapshot({
      engine: initialEngine,
      artworkId: 'art-separated-layers',
      sheetKey: 'sheet:separated',
      operations: preOpenOps,
      cursor: openCursor,
      includeExact: true,
      getLastSavedKey: () => savedKey,
      setLastSavedKey: (k) => {
        savedKey = k;
      },
      deps,
    });
    expect(persisted.saved).toBe(true);
    initialEngine.dispose();

    // 2. Cold reopen reads exact separated layers from renderCache and hydrates liveEngine immediately
    clearRenderCacheMemoryForTests();
    const cached = await readBasePaintSnapshot({
      artworkId: 'art-separated-layers',
      sheetKey: 'sheet:separated',
      width: lineArt.width,
      height: lineArt.height,
      operations: preOpenOps,
      cursor: openCursor,
    });
    expect(cached).not.toBeNull();
    expect(cached!.cursor).toBe(openCursor);
    expect(cached!.overPngBlob).toBeDefined();

    const liveEngine = makeEngine(lineArt);
    const decodedPaint = await codec.decodeBlob(cached!.pngBlob);
    const decodedOver = await codec.decodeBlob(cached!.overPngBlob!);
    liveEngine.hydrateFromPaintSnapshot(
      decodedPaint!.source,
      openCursor,
      preOpenOps,
      decodedOver!.source,
      null,
    );
    decodedPaint!.close();
    decodedOver!.close();
    expect(liveEngine.renderedCount).toBe(openCursor);
    expect(liveEngine.hasOverPaint).toBe(true);

    // 3. Start silent background shadow checkpoint warm-up of 0..80 while user continues drawing live
    const shadowEngine = makeEngine(lineArt);
    const bgHandle = shadowEngine.renderUpToAsync(preOpenOps, openCursor, {
      forceFull: true,
      captureCheckpoints: true,
      allowPreviews: false,
    });

    // User draws op[80] (under lines) and op[81] directly on liveEngine while shadowEngine warms up checkpoints
    liveEngine.applyOperation(ops[80], true);
    liveEngine.applyOperation(ops[81], true);
    expect(liveEngine.renderedCount).toBe(82);

    // Instant undo of user's own new stroke (82 -> 81) works synchronously without interrupting shadowEngine
    liveEngine.renderUpTo(ops.slice(0, 82), 81, false);
    expect(liveEngine.renderedCount).toBe(81);

    // 4. Shadow engine finishes 0..80, catches up user's surviving op[80] offscreen, then swaps atomically
    expect(await bgHandle.promise).toBe(true);
    expect(shadowEngine.renderedCount).toBe(openCursor);
    const catchupHandle = shadowEngine.renderUpToAsync(ops.slice(0, 81), 81, {
      forceFull: false,
      captureCheckpoints: true,
      allowPreviews: false,
    });
    expect(await catchupHandle.promise).toBe(true);
    expect(shadowEngine.renderedCount).toBe(81);

    liveEngine.adoptAuthoritativeStateFrom(shadowEngine);
    expect(liveEngine.renderedCount).toBe(81);
    expect(liveEngine.hasOverPaint).toBe(true);
    expect(liveEngine.getCheckpointState().deep.length).toBeGreaterThan(0);

    // 5. Both paintCanvas and overPaintCanvas match a clean from-scratch reference render of 0..81 pixel-for-pixel
    const refAt81 = makeEngine(lineArt);
    refAt81.renderUpTo(ops.slice(0, 81), 81, true, false);
    assertBuffersEqual(
      harness.getBuffer(liveEngine.paintCanvas),
      harness.getBuffer(refAt81.paintCanvas),
      'adopted authoritative paintCanvas matches from-scratch render including live ops drawn during warmup',
    );
    assertBuffersEqual(
      harness.getBuffer(liveEngine.overPaintCanvas),
      harness.getBuffer(refAt81.overPaintCanvas),
      'adopted authoritative overPaintCanvas matches from-scratch render pixel-exact',
    );

    // 6. Undo past the open step (81 -> 79) now uses authoritative checkpoints cleanly
    liveEngine.renderUpTo(ops.slice(0, 81), 79, false);
    const refAt79 = makeEngine(lineArt);
    refAt79.renderUpTo(ops.slice(0, 81), 79, true, false);
    assertBuffersEqual(
      harness.getBuffer(liveEngine.paintCanvas),
      harness.getBuffer(refAt79.paintCanvas),
      'undo past open step uses authoritative checkpoints pixel-exact',
    );
    assertBuffersEqual(
      harness.getBuffer(liveEngine.overPaintCanvas),
      harness.getBuffer(refAt79.overPaintCanvas),
      'undo past open step preserves overPaintCanvas pixel-exact',
    );

    liveEngine.dispose();
    refAt81.dispose();
    refAt79.dispose();
    expect(codec.stats().openDrawables).toBe(0);

    // Cold-rebuild backdrop marks isPartialPreview=true so cancelling and resuming cannot no-op
    const coldEngine = makeEngine(lineArt);
    const backdropCanvas = harness.createCanvas(lineArt.width, lineArt.height).canvas;
    coldEngine.seedProvisionalSnapshot(backdropCanvas, openCursor, preOpenOps);
    expect(coldEngine.isPartialPreview).toBe(true);
    coldEngine.dispose();

    const canvasSource = fs.readFileSync(
      path.resolve(__dirname, '../../components/ColoringCanvas.tsx'),
      'utf8',
    );
    expect(canvasSource).toContain("mode: 'checkpoint-warmup'");
    expect(canvasSource).toContain("mode: 'cold-rebuild'");
    expect(canvasSource).toContain('adoptAuthoritativeStateFrom');
    expect(canvasSource).toContain('promoteBackgroundCatchupForUndo');
  });
});
