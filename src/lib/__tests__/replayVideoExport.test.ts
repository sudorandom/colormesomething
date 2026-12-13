import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  formatReplaySpeed,
  REPLAY_SPEED_OPTIONS,
  ReplayTimeline,
} from '../../components/ReplayTimeline';
import { StrokeTool } from '../../gen/coloring/v1/artwork_pb';
import {
  ArtworkEngine,
  renderReplayFilmstripAsync,
} from '../artworkEngine';
import { AnimatedGifEncoder, buildAdaptiveGifPalette } from '../gifEncoder';
import {
  buildProgressiveExportSteps,
  buildReplayExportSchedule,
  computeReplayExportDimensions,
  exportReplayMedia,
} from '../replayVideoExport';
import { createFillOp, createStrokeOp } from '../storage';

/**
 * Minimal GIF89a parser + LZW decoder used to verify that AnimatedGifEncoder produces
 * 100% spec-compliant frames, dirty rects, and variable-width (9..12-bit) LZW streams.
 */
function parseAndDecodeGif(bytes: Uint8Array): {
  header: string;
  width: number;
  height: number;
  hasNetscapeLoop: boolean;
  frames: Array<{
    left: number;
    top: number;
    width: number;
    height: number;
    delayCs: number;
    indices: Uint8Array;
  }>;
} {
  const header = String.fromCharCode(...bytes.subarray(0, 6));
  const width = bytes[6] | (bytes[7] << 8);
  const height = bytes[8] | (bytes[9] << 8);
  const packed = bytes[10];
  const gctSize = packed & 0x80 ? 3 * (1 << ((packed & 0x07) + 1)) : 0;
  let pos = 13 + gctSize;
  let hasNetscapeLoop = false;
  let pendingDelayCs = 0;
  const frames: Array<{
    left: number;
    top: number;
    width: number;
    height: number;
    delayCs: number;
    indices: Uint8Array;
  }> = [];

  const readSubBlocks = (): Uint8Array => {
    const chunks: Uint8Array[] = [];
    let totalLen = 0;
    while (pos < bytes.length) {
      const len = bytes[pos++];
      if (len === 0) break;
      chunks.push(bytes.subarray(pos, pos + len));
      pos += len;
      totalLen += len;
    }
    const merged = new Uint8Array(totalLen);
    let off = 0;
    for (const c of chunks) {
      merged.set(c, off);
      off += c.length;
    }
    return merged;
  };

  const decodeLzw = (minCodeSize: number, stream: Uint8Array, expectedPixels: number): Uint8Array => {
    const clearCode = 1 << minCodeSize;
    const eoiCode = clearCode + 1;
    let codeSize = minCodeSize + 1;
    let nextCode = eoiCode + 1;
    let codeLimit = 1 << codeSize;

    const prefixes = new Int32Array(4096);
    const suffixes = new Uint8Array(4096);
    const firstByte = new Uint8Array(4096);
    for (let i = 0; i < clearCode; i++) {
      prefixes[i] = -1;
      suffixes[i] = i;
      firstByte[i] = i;
    }

    const out = new Uint8Array(expectedPixels);
    let outPos = 0;
    const stack = new Uint8Array(4096);

    let bitPos = 0;
    const readCode = (): number => {
      let code = 0;
      for (let b = 0; b < codeSize; b++) {
        const byteIdx = bitPos >>> 3;
        const bitIdx = bitPos & 7;
        if (byteIdx < stream.length) {
          code |= ((stream[byteIdx] >>> bitIdx) & 1) << b;
        }
        bitPos++;
      }
      return code;
    };

    let prevCode = -1;
    while (bitPos < stream.length * 8) {
      const code = readCode();
      if (code === clearCode) {
        codeSize = minCodeSize + 1;
        nextCode = eoiCode + 1;
        codeLimit = 1 << codeSize;
        prevCode = -1;
        continue;
      }
      if (code === eoiCode) break;

      let stackTop = 0;
      let cur = code;
      if (cur === nextCode && prevCode !== -1) {
        stack[stackTop++] = firstByte[prevCode];
        cur = prevCode;
      }
      while (cur >= clearCode) {
        stack[stackTop++] = suffixes[cur];
        cur = prefixes[cur];
      }
      stack[stackTop++] = suffixes[cur];
      const decodedFirst = suffixes[cur];

      while (stackTop > 0 && outPos < expectedPixels) {
        out[outPos++] = stack[--stackTop];
      }

      if (prevCode !== -1 && nextCode < 4096) {
        prefixes[nextCode] = prevCode;
        suffixes[nextCode] = decodedFirst;
        firstByte[nextCode] = firstByte[prevCode];
        nextCode++;
        if (nextCode === codeLimit && codeSize < 12) {
          codeSize++;
          codeLimit = 1 << codeSize;
        }
      }
      prevCode = code;
    }

    expect(outPos).toBe(expectedPixels);
    return out;
  };

  while (pos < bytes.length) {
    const intro = bytes[pos++];
    if (intro === 0x3b) break; // Trailer
    if (intro === 0x21) {
      const label = bytes[pos++];
      if (label === 0xf9) {
        const size = bytes[pos++];
        expect(size).toBe(4);
        pendingDelayCs = bytes[pos + 1] | (bytes[pos + 2] << 8);
        pos += size + 1; // + block terminator
      } else if (label === 0xff) {
        const size = bytes[pos++];
        const appId = String.fromCharCode(...bytes.subarray(pos, pos + size));
        pos += size;
        if (appId === 'NETSCAPE2.0') hasNetscapeLoop = true;
        readSubBlocks();
      } else {
        readSubBlocks();
      }
    } else if (intro === 0x2c) {
      const left = bytes[pos] | (bytes[pos + 1] << 8);
      const top = bytes[pos + 2] | (bytes[pos + 3] << 8);
      const fw = bytes[pos + 4] | (bytes[pos + 5] << 8);
      const fh = bytes[pos + 6] | (bytes[pos + 7] << 8);
      const fPacked = bytes[pos + 8];
      pos += 9;
      if (fPacked & 0x80) {
        pos += 3 * (1 << ((fPacked & 0x07) + 1));
      }
      const minCodeSize = bytes[pos++];
      const lzwData = readSubBlocks();
      const indices = decodeLzw(minCodeSize, lzwData, fw * fh);
      frames.push({ left, top, width: fw, height: fh, delayCs: pendingDelayCs, indices });
    }
  }

  return { header, width, height, hasNetscapeLoop, frames };
}

describe('Replay video & animated GIF export', () => {
  it('computes even video/GIF export dimensions and well-paced timelapse schedules', () => {
    expect(computeReplayExportDimensions(1200, 1600, 1080)).toEqual({ width: 810, height: 1080 });
    expect(computeReplayExportDimensions(1001, 751, 480)).toEqual({ width: 480, height: 360 });
    expect(computeReplayExportDimensions(300, 400, 1080)).toEqual({ width: 300, height: 400 });

    // Short video schedule (12 ops like mega-300k-pts): includes every step 0..12 with start & end hold
    const video12 = buildReplayExportSchedule(12, 'video');
    expect(video12[0]).toEqual({ step: 0, holdMs: 350 });
    expect(video12[video12.length - 1]).toEqual({ step: 12, holdMs: 1500 });
    expect(video12.length).toBe(13);

    // Long video schedule (1000 ops): monotonic, ends at 1000, total duration <= 12.5s
    const video1000 = buildReplayExportSchedule(1000, 'video');
    expect(video1000[0].step).toBe(0);
    expect(video1000[video1000.length - 1]).toEqual({ step: 1000, holdMs: 1500 });
    const totalVideoMs = video1000.reduce((sum, f) => sum + f.holdMs, 0);
    expect(totalVideoMs).toBeGreaterThanOrEqual(9000);
    expect(totalVideoMs).toBeLessThanOrEqual(13000);
    for (let i = 1; i < video1000.length; i++) {
      expect(video1000[i].step).toBeGreaterThan(video1000[i - 1].step);
    }

    // Compact GIF schedule (1000 ops): capped at 48 animation frames + step 0 = 49 frames
    const gif1000 = buildReplayExportSchedule(1000, 'gif');
    expect(gif1000.length).toBeLessThanOrEqual(49);
    expect(gif1000[0]).toEqual({ step: 0, holdMs: 400 });
    expect(gif1000[gif1000.length - 1]).toEqual({ step: 1000, holdMs: 1600 });

    // Progressive export expansion gives marathon mega-strokes smooth 30fps sub-frames
    const megaOps = Array.from({ length: 12 }, (_, s) =>
      createStrokeOp({
        tool: StrokeTool.PEN,
        color: '#2563EB',
        size: 0.015,
        opacity: 1,
        seed: s + 1,
        points: Array.from({ length: 400 }, (_, p) => ({
          x: 0.5 + Math.sin((p / 400) * Math.PI * 12) * 0.4,
          y: 0.5 + Math.cos((p / 400) * Math.PI * 16) * 0.4,
          pressure: 0.7,
          tilt: 0,
        })),
      }),
    );
    const expandedVideo = buildProgressiveExportSteps(video12, megaOps, 'video');
    expect(expandedVideo.length).toBe(13);
    for (let i = 1; i <= 12; i++) {
      expect(expandedVideo[i].subFrames).toBeGreaterThanOrEqual(20);
      expect(expandedVideo[i].subHoldMs).toBeGreaterThanOrEqual(28);
      expect(expandedVideo[i].subHoldMs).toBeLessThanOrEqual(40);
    }
    expect(expandedVideo[12].finalHoldMs).toBe(1500);
  });

  it('encodes spec-compliant GIF89a with adaptive palette, dirty-rect sub-frames, and LZW >4096 code reset', () => {
    const W = 96;
    const H = 96;
    // Frame 0: noisy gradient pattern (forces LZW table past 512, 1024, 2048, and 4096 clear-code reset!)
    const frame0 = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const off = (y * W + x) * 4;
        const hash = ((x * 73856093) ^ (y * 19349663)) >>> 0;
        frame0[off] = hash & 0xff;
        frame0[off + 1] = (hash >>> 8) & 0xff;
        frame0[off + 2] = (hash >>> 16) & 0xff;
        frame0[off + 3] = 255;
      }
    }

    // Frame 1: change ONLY a tight 12x10 rectangle at (20, 30) to bright coral #E63946
    const frame1 = new Uint8ClampedArray(frame0);
    for (let y = 30; y < 40; y++) {
      for (let x = 20; x < 32; x++) {
        const off = (y * W + x) * 4;
        frame1[off] = 0xe6;
        frame1[off + 1] = 0x39;
        frame1[off + 2] = 0x46;
        frame1[off + 3] = 255;
      }
    }

    const palette = buildAdaptiveGifPalette(frame1);
    const encoder = new AnimatedGifEncoder(W, H, palette);
    encoder.addFrame(frame0, 200);
    encoder.addFrame(frame1, 1500);
    const gifBytes = encoder.finish();

    expect(gifBytes[gifBytes.length - 1]).toBe(0x3b); // GIF trailer
    const parsed = parseAndDecodeGif(gifBytes);
    expect(parsed.header).toBe('GIF89a');
    expect(parsed.width).toBe(W);
    expect(parsed.height).toBe(H);
    expect(parsed.hasNetscapeLoop).toBe(true);
    expect(parsed.frames.length).toBe(2);

    // Frame 0 is full canvas, decoded pixel-for-pixel identically to quantized frame0
    expect(parsed.frames[0].left).toBe(0);
    expect(parsed.frames[0].top).toBe(0);
    expect(parsed.frames[0].width).toBe(W);
    expect(parsed.frames[0].height).toBe(H);
    expect(parsed.frames[0].delayCs).toBe(20);
    for (let i = 0; i < W * H; i++) {
      const off = i << 2;
      const expectedIdx =
        palette.lut[((frame0[off] >>> 3) << 10) | ((frame0[off + 1] >>> 3) << 5) | (frame0[off + 2] >>> 3)];
      expect(parsed.frames[0].indices[i]).toBe(expectedIdx);
    }

    // Frame 1 uses tight dirty rect strictly within [20..31] x [30..39]
    const f1 = parsed.frames[1];
    expect(f1.left).toBeGreaterThanOrEqual(20);
    expect(f1.top).toBeGreaterThanOrEqual(30);
    expect(f1.left + f1.width).toBeLessThanOrEqual(32);
    expect(f1.top + f1.height).toBeLessThanOrEqual(40);
    expect(f1.delayCs).toBe(150);
  });

  it('exports an animated GIF replay end-to-end reusing sourceEngine keyframes and respects AbortSignal', async () => {
    const W = 24;
    const H = 24;
    const origDocument = globalThis.document;
    const origImageData = globalThis.ImageData;

    const createSimpleCanvas = (cw: number, ch: number) => {
      const state = { width: cw, height: ch, rgba: new Uint8ClampedArray(cw * ch * 4) };
      const canvas: Record<string, unknown> = {
        get width() {
          return state.width;
        },
        set width(v: number) {
          state.width = v;
          state.rgba = new Uint8ClampedArray(Math.max(0, state.width * state.height * 4));
        },
        get height() {
          return state.height;
        },
        set height(v: number) {
          state.height = v;
          state.rgba = new Uint8ClampedArray(Math.max(0, state.width * state.height * 4));
        },
        toDataURL: () => 'data:image/jpeg;base64,ok',
      };
      const ctx = {
        canvas,
        globalAlpha: 1,
        globalCompositeOperation: 'source-over',
        fillStyle: '#000000',
        strokeStyle: '#000000',
        lineWidth: 2,
        lineCap: 'round',
        lineJoin: 'round',
        save: () => {},
        restore: () => {},
        clearRect: (x: number, y: number, rw: number, rh: number) => {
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
        fillRect: (x: number, y: number, rw: number, rh: number) => {
          const hex = String(ctx.fillStyle);
          const m = hex.match(/^#([0-9a-f]{6})$/i);
          const r = m ? parseInt(m[1].slice(0, 2), 16) : 255;
          const g = m ? parseInt(m[1].slice(2, 4), 16) : 255;
          const b = m ? parseInt(m[1].slice(4, 6), 16) : 255;
          const x0 = Math.max(0, Math.floor(x));
          const y0 = Math.max(0, Math.floor(y));
          const x1 = Math.min(state.width, Math.ceil(x + rw));
          const y1 = Math.min(state.height, Math.ceil(y + rh));
          for (let py = y0; py < y1; py++) {
            for (let px = x0; px < x1; px++) {
              const idx = (py * state.width + px) * 4;
              state.rgba[idx] = r;
              state.rgba[idx + 1] = g;
              state.rgba[idx + 2] = b;
              state.rgba[idx + 3] = 255;
            }
          }
        },
        beginPath: () => {},
        closePath: () => {},
        moveTo: () => {},
        lineTo: () => {},
        arc: () => {},
        ellipse: () => {},
        rect: () => {},
        fill: () => {},
        stroke: () => {},
        getImageData: () => ({ data: new Uint8ClampedArray(state.rgba), width: state.width, height: state.height }),
        putImageData: (img: { data: Uint8ClampedArray; width: number; height: number }, dx: number, dy: number) => {
          for (let py = 0; py < img.height; py++) {
            const ty = dy + py;
            if (ty < 0 || ty >= state.height) continue;
            for (let px = 0; px < img.width; px++) {
              const tx = dx + px;
              if (tx < 0 || tx >= state.width) continue;
              const sIdx = (py * img.width + px) * 4;
              const dIdx = (ty * state.width + tx) * 4;
              state.rgba[dIdx] = img.data[sIdx];
              state.rgba[dIdx + 1] = img.data[sIdx + 1];
              state.rgba[dIdx + 2] = img.data[sIdx + 2];
              state.rgba[dIdx + 3] = img.data[sIdx + 3];
            }
          }
        },
        drawImage: (src: { __rgba?: () => Uint8ClampedArray; width: number; height: number }) => {
          const srcRgba = src.__rgba?.();
          if (!srcRgba || src.width !== state.width || src.height !== state.height) return;
          for (let i = 0; i < state.rgba.length; i += 4) {
            if (srcRgba[i + 3] > 0) {
              state.rgba[i] = srcRgba[i];
              state.rgba[i + 1] = srcRgba[i + 1];
              state.rgba[i + 2] = srcRgba[i + 2];
              state.rgba[i + 3] = srcRgba[i + 3];
            }
          }
        },
      };
      canvas.getContext = () => ctx;
      canvas.__rgba = () => state.rgba;
      return canvas as unknown as HTMLCanvasElement;
    };

    (globalThis as unknown as { document: unknown }).document = {
      createElement: () => createSimpleCanvas(W, H),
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

    try {
      const boundaryMask = new Uint8Array(W * H);
      for (let i = 0; i < W; i++) {
        boundaryMask[12 * W + i] = 1;
        boundaryMask[i * W + 12] = 1;
      }
      const lineArt = {
        width: W,
        height: H,
        lineOverlayCanvas: createSimpleCanvas(W, H),
        traceGuideCanvas: createSimpleCanvas(W, H),
        boundaryMask,
      };
      const ops = [
        createFillOp({ x: 0.25, y: 0.25, color: '#E63946', opacity: 1 }),
        createFillOp({ x: 0.75, y: 0.25, color: '#2563EB', opacity: 1 }),
        createFillOp({ x: 0.25, y: 0.75, color: '#2B9348', opacity: 1 }),
        createStrokeOp({
          tool: StrokeTool.MARKER,
          color: '#FCBF49',
          size: 0.08,
          opacity: 1,
          seed: 7,
          points: [
            { x: 0.6, y: 0.6, pressure: 0.8, tilt: 0, dtMs: 0, twist: 0 },
            { x: 0.85, y: 0.85, pressure: 0.8, tilt: 0, dtMs: 12, twist: 0 },
          ],
        }),
      ];

      const sourceEngine = new ArtworkEngine(lineArt);
      await renderReplayFilmstripAsync(lineArt, ops, ops.length, {
        maxFrames: 16,
        maxKeyframes: 12,
        thumbDim: 16,
        targetEngine: sourceEngine,
      }).promise;
      expect(sourceEngine.getReplayKeyframeSteps()).toEqual([1, 2, 3, 4]);

      const progressUpdates: Array<[number, number]> = [];
      const result = await exportReplayMedia({
        lineArt,
        operations: ops,
        total: ops.length,
        format: 'gif',
        traceMode: false,
        guideOpacity: 0,
        guideStrokeDelta: 0,
        sourceEngine,
        onProgress: (c, t) => progressUpdates.push([c, t]),
      });

      expect(result).not.toBeNull();
      expect(result!.extension).toBe('gif');
      expect(result!.mimeType).toBe('image/gif');
      expect(result!.width).toBe(W);
      expect(result!.height).toBe(H);
      // step 0 + 3 fills + progressive stroke sub-frames (>5 total frames)
      expect(result!.frameCount).toBeGreaterThan(5);
      expect(progressUpdates[progressUpdates.length - 1]).toEqual([
        result!.frameCount,
        result!.frameCount,
      ]);

      const gifBytes = new Uint8Array(await result!.blob.arrayBuffer());
      const parsed = parseAndDecodeGif(gifBytes);
      expect(parsed.header).toBe('GIF89a');
      expect(parsed.frames.length).toBe(result!.frameCount);
      expect(parsed.frames[parsed.frames.length - 1].delayCs).toBe(160);

      // Aborted signal returns null cleanly
      const aborted = new AbortController();
      aborted.abort();
      const cancelled = await exportReplayMedia({
        lineArt,
        operations: ops,
        total: ops.length,
        format: 'gif',
        traceMode: false,
        guideOpacity: 0,
        guideStrokeDelta: 0,
        sourceEngine,
        signal: aborted.signal,
      });
      expect(cancelled).toBeNull();

      sourceEngine.dispose();
    } finally {
      (globalThis as unknown as { document: unknown }).document = origDocument;
      (globalThis as unknown as { ImageData: unknown }).ImageData = origImageData;
    }
  });

  it('exposes 1x, 2x, 5x, 10x, and MAX (∞) replay speed options and renders the speed trigger cleanly', () => {
    expect(REPLAY_SPEED_OPTIONS).toEqual([1, 2, 5, 10, 'max']);
    expect(REPLAY_SPEED_OPTIONS.map(formatReplaySpeed)).toEqual(['1x', '2x', '5x', '10x', '∞']);

    const maxHtml = renderToStaticMarkup(
      React.createElement(ReplayTimeline, {
        step: 3,
        total: 10,
        playing: true,
        speed: 'max',
        frames: [],
        operations: [],
        onSeek: () => {},
        onTogglePlay: () => {},
        onChangeSpeed: () => {},
        onRestoreStep: () => {},
        onClose: () => {},
      }),
    );
    expect(maxHtml).toContain('replay-speed-btn');
    expect(maxHtml).toContain('is-max');
    expect(maxHtml).toContain('>∞<');
    expect(maxHtml).toContain('aria-haspopup="dialog"');
  });
});
