/**
 * Lightweight, zero-dependency GIF89a animated encoder with:
 * - Adaptive 256-color palette (128 popularity-sampled artwork colors + 128 uniform/grayscale base)
 *   backed by a 15-bit RGB555 lookup table for ~1ms/frame quantization.
 * - Tight dirty-rect sub-frame encoding (disposal = 1) so incremental strokes only encode the
 *   pixels that actually changed between consecutive replay frames.
 * - Spec-compliant variable-width LZW compression (minCodeSize = 8, max 12-bit codes) and
 *   NETSCAPE2.0 infinite loop extension.
 */

export interface GifFrameInput {
  rgba: Uint8ClampedArray;
  delayMs: number;
}

export interface GifPalette {
  /** Flat RGB triples: 256 * 3 = 768 bytes */
  rgb: Uint8Array;
  /** 15-bit RGB555 (32768 entries) -> palette index [0..255] */
  lut: Uint8Array;
}

/**
 * Builds a 256-color palette tailored to an artwork's final RGBA frame:
 * - Slots 0..127: 4x4x4 RGB cube (64 colors) + 64-step grayscale ramp (crisp line art & shading).
 * - Slots 128..255: Top 128 most frequent RGB555 buckets from `sampleRgba` (averaged to true RGB)
 *   so the drawing's actual pigment hues reproduce cleanly without muddy quantization.
 */
export function buildAdaptiveGifPalette(sampleRgba: Uint8ClampedArray): GifPalette {
  const rgb = new Uint8Array(256 * 3);
  let count = 0;

  // 1. 4x4x4 uniform RGB cube (64 colors)
  const levels4 = [0, 85, 170, 255];
  for (let r = 0; r < 4; r++) {
    for (let g = 0; g < 4; g++) {
      for (let b = 0; b < 4; b++) {
        const off = count * 3;
        rgb[off] = levels4[r];
        rgb[off + 1] = levels4[g];
        rgb[off + 2] = levels4[b];
        count++;
      }
    }
  }

  // 2. 64-step grayscale ramp (ensures smooth anti-aliased black outlines and graphite shading)
  for (let i = 0; i < 64; i++) {
    const v = Math.round((i / 63) * 255);
    const off = count * 3;
    rgb[off] = v;
    rgb[off + 1] = v;
    rgb[off + 2] = v;
    count++;
  }

  // 3. Popularity histogram in RGB555 space from the sample frame
  const bucketCounts = new Uint32Array(32768);
  const bucketR = new Uint32Array(32768);
  const bucketG = new Uint32Array(32768);
  const bucketB = new Uint32Array(32768);
  const pixelCount = sampleRgba.length >>> 2;
  const stride = pixelCount > 250_000 ? 2 : 1;

  for (let p = 0; p < pixelCount; p += stride) {
    const off = p << 2;
    const r = sampleRgba[off];
    const g = sampleRgba[off + 1];
    const b = sampleRgba[off + 2];
    const key = ((r >>> 3) << 10) | ((g >>> 3) << 5) | (b >>> 3);
    bucketCounts[key] += 1;
    bucketR[key] += r;
    bucketG[key] += g;
    bucketB[key] += b;
  }

  // Collect non-empty buckets and pick top 128 by frequency
  const activeBuckets: number[] = [];
  for (let k = 0; k < 32768; k++) {
    if (bucketCounts[k] > 0) activeBuckets.push(k);
  }
  activeBuckets.sort((a, b) => bucketCounts[b] - bucketCounts[a]);

  const maxAdaptive = 256 - count;
  for (let i = 0; i < activeBuckets.length && i < maxAdaptive; i++) {
    const k = activeBuckets[i];
    const c = bucketCounts[k];
    const off = count * 3;
    rgb[off] = Math.round(bucketR[k] / c);
    rgb[off + 1] = Math.round(bucketG[k] / c);
    rgb[off + 2] = Math.round(bucketB[k] / c);
    count++;
  }

  // Fill any remaining unused slots with white
  while (count < 256) {
    const off = count * 3;
    rgb[off] = 255;
    rgb[off + 1] = 255;
    rgb[off + 2] = 255;
    count++;
  }

  // Precompute RGB555 -> nearest palette index LUT for O(1) pixel indexing
  const lut = new Uint8Array(32768);
  for (let r5 = 0; r5 < 32; r5++) {
    const r = (r5 << 3) | (r5 >>> 2);
    for (let g5 = 0; g5 < 32; g5++) {
      const g = (g5 << 3) | (g5 >>> 2);
      for (let b5 = 0; b5 < 32; b5++) {
        const b = (b5 << 3) | (b5 >>> 2);
        let bestIdx = 0;
        let bestDist = 0x7fffffff;
        for (let i = 0; i < 256; i++) {
          const off = i * 3;
          const dr = r - rgb[off];
          const dg = g - rgb[off + 1];
          const db = b - rgb[off + 2];
          // Perceptually weighted squared RGB distance
          const dist = dr * dr * 2 + dg * dg * 4 + db * db;
          if (dist < bestDist) {
            bestDist = dist;
            bestIdx = i;
            if (dist === 0) break;
          }
        }
        lut[(r5 << 10) | (g5 << 5) | b5] = bestIdx;
      }
    }
  }

  return { rgb, lut };
}

class ByteWriter {
  private buf: Uint8Array;
  private len = 0;

  constructor(initialCapacity = 65536) {
    this.buf = new Uint8Array(initialCapacity);
  }

  private ensure(extra: number): void {
    const needed = this.len + extra;
    if (needed <= this.buf.length) return;
    let nextCap = this.buf.length;
    while (nextCap < needed) nextCap *= 2;
    const next = new Uint8Array(nextCap);
    next.set(this.buf.subarray(0, this.len));
    this.buf = next;
  }

  writeByte(b: number): void {
    this.ensure(1);
    this.buf[this.len++] = b & 0xff;
  }

  writeU16LE(v: number): void {
    this.ensure(2);
    this.buf[this.len++] = v & 0xff;
    this.buf[this.len++] = (v >>> 8) & 0xff;
  }

  writeBytes(bytes: ArrayLike<number>): void {
    const n = bytes.length;
    this.ensure(n);
    this.buf.set(bytes, this.len);
    this.len += n;
  }

  writeAscii(str: string): void {
    const n = str.length;
    this.ensure(n);
    for (let i = 0; i < n; i++) {
      this.buf[this.len++] = str.charCodeAt(i) & 0xff;
    }
  }

  toUint8Array(): Uint8Array<ArrayBuffer> {
    const out = new Uint8Array(this.len);
    out.set(this.buf.subarray(0, this.len));
    return out;
  }
}

/**
 * Encodes an indexed pixel array into GIF LZW sub-blocks (minCodeSize = 8).
 * Uses a flat open-addressed hash table (size 8192) for zero-allocation O(N) compression.
 */
function writeLzwSubBlocks(out: ByteWriter, indices: Uint8Array): void {
  const minCodeSize = 8;
  const clearCode = 1 << minCodeSize; // 256
  const eoiCode = clearCode + 1; // 257
  const maxCode = 4095;

  out.writeByte(minCodeSize);

  const HASH_SIZE = 8192; // power of 2, > 2 * 4096
  const HASH_MASK = HASH_SIZE - 1;
  const hashKeys = new Int32Array(HASH_SIZE).fill(-1);
  const hashVals = new Int16Array(HASH_SIZE);

  const subBlock = new Uint8Array(255);
  let subLen = 0;
  let bitBuf = 0;
  let bitCount = 0;

  const flushSubBlock = () => {
    if (subLen > 0) {
      out.writeByte(subLen);
      out.writeBytes(subBlock.subarray(0, subLen));
      subLen = 0;
    }
  };

  const emitCode = (code: number, width: number) => {
    bitBuf |= code << bitCount;
    bitCount += width;
    while (bitCount >= 8) {
      subBlock[subLen++] = bitBuf & 0xff;
      bitBuf >>>= 8;
      bitCount -= 8;
      if (subLen === 255) {
        flushSubBlock();
      }
    }
  };

  let codeSize = minCodeSize + 1; // 9
  let nextCode = eoiCode + 1; // 258
  let codeLimit = 1 << codeSize; // 512

  const resetTable = () => {
    hashKeys.fill(-1);
    codeSize = minCodeSize + 1;
    nextCode = eoiCode + 1;
    codeLimit = 1 << codeSize;
  };

  emitCode(clearCode, codeSize);

  if (indices.length > 0) {
    let prefix = indices[0];
    for (let i = 1; i < indices.length; i++) {
      const k = indices[i];
      const key = (prefix << 8) | k;
      let slot = ((prefix << 5) ^ k) & HASH_MASK;
      let found = -1;
      while (hashKeys[slot] !== -1) {
        if (hashKeys[slot] === key) {
          found = hashVals[slot];
          break;
        }
        slot = (slot + 1) & HASH_MASK;
      }

      if (found !== -1) {
        prefix = found;
      } else {
        emitCode(prefix, codeSize);
        if (nextCode === codeLimit && codeSize < 12) {
          codeSize++;
          codeLimit = 1 << codeSize;
        }
        if (nextCode <= maxCode) {
          hashKeys[slot] = key;
          hashVals[slot] = nextCode;
          nextCode++;
        } else {
          emitCode(clearCode, codeSize);
          resetTable();
        }
        prefix = k;
      }
    }
    emitCode(prefix, codeSize);
    if (nextCode === codeLimit && codeSize < 12) {
      codeSize++;
      codeLimit = 1 << codeSize;
    }
  }

  emitCode(eoiCode, codeSize);
  if (bitCount > 0) {
    subBlock[subLen++] = bitBuf & 0xff;
    if (subLen === 255) {
      flushSubBlock();
    }
  }
  flushSubBlock();
  out.writeByte(0); // Block terminator
}

/**
 * Streaming GIF89a animated image builder. Call `addFrame(rgba, delayMs)` for each frame,
 * then `finish()` to retrieve the complete GIF bytes.
 */
export class AnimatedGifEncoder {
  readonly width: number;
  readonly height: number;
  private readonly palette: GifPalette;
  private readonly out: ByteWriter;
  private readonly prevIndices: Uint8Array;
  private readonly currIndices: Uint8Array;
  private frameCount = 0;
  private finished = false;

  constructor(width: number, height: number, palette: GifPalette) {
    this.width = Math.max(1, Math.floor(width));
    this.height = Math.max(1, Math.floor(height));
    this.palette = palette;
    this.out = new ByteWriter(Math.max(65536, this.width * this.height));
    this.prevIndices = new Uint8Array(this.width * this.height);
    this.currIndices = new Uint8Array(this.width * this.height);

    // Header
    this.out.writeAscii('GIF89a');
    // Logical Screen Descriptor: Global Color Table Flag (1) | Color Res (7) | Sort (0) | Size (7 => 256)
    this.out.writeU16LE(this.width);
    this.out.writeU16LE(this.height);
    this.out.writeByte(0xf7);
    this.out.writeByte(0); // Background color index
    this.out.writeByte(0); // Pixel aspect ratio
    // Global Color Table (768 bytes)
    this.out.writeBytes(palette.rgb);
    // NETSCAPE2.0 Application Extension for infinite looping
    this.out.writeByte(0x21);
    this.out.writeByte(0xff);
    this.out.writeByte(11);
    this.out.writeAscii('NETSCAPE2.0');
    this.out.writeByte(3);
    this.out.writeByte(1);
    this.out.writeU16LE(0); // Loop count 0 = infinite
    this.out.writeByte(0);
  }

  addFrame(rgba: Uint8ClampedArray, delayMs: number): void {
    if (this.finished) return;
    const { width, height, prevIndices, currIndices } = this;
    const lut = this.palette.lut;
    const totalPixels = width * height;

    for (let i = 0; i < totalPixels; i++) {
      const off = i << 2;
      const key =
        ((rgba[off] >>> 3) << 10) | ((rgba[off + 1] >>> 3) << 5) | (rgba[off + 2] >>> 3);
      currIndices[i] = lut[key];
    }

    let left = 0;
    let top = 0;
    let frameW = width;
    let frameH = height;

    if (this.frameCount > 0) {
      let minX = width;
      let minY = height;
      let maxX = -1;
      let maxY = -1;
      for (let y = 0; y < height; y++) {
        const row = y * width;
        for (let x = 0; x < width; x++) {
          const idx = row + x;
          if (currIndices[idx] !== prevIndices[idx]) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      if (maxX < minX) {
        // Identical frame: emit a 1x1 unchanged pixel to preserve timing delay cheaply
        left = 0;
        top = 0;
        frameW = 1;
        frameH = 1;
      } else {
        left = minX;
        top = minY;
        frameW = maxX - minX + 1;
        frameH = maxY - minY + 1;
      }
    }

    // Graphic Control Extension (disposal = 1: do not dispose, no transparency)
    const delayCs = Math.max(2, Math.min(65535, Math.round(delayMs / 10)));
    this.out.writeByte(0x21);
    this.out.writeByte(0xf9);
    this.out.writeByte(4);
    this.out.writeByte(0x04); // disposal method 1
    this.out.writeU16LE(delayCs);
    this.out.writeByte(0); // transparent color index (unused)
    this.out.writeByte(0); // block terminator

    // Image Descriptor
    this.out.writeByte(0x2c);
    this.out.writeU16LE(left);
    this.out.writeU16LE(top);
    this.out.writeU16LE(frameW);
    this.out.writeU16LE(frameH);
    this.out.writeByte(0x00); // No local color table, non-interlaced

    // Slice dirty sub-rectangle indices for LZW compression
    let frameIndices: Uint8Array;
    if (left === 0 && top === 0 && frameW === width && frameH === height) {
      frameIndices = currIndices;
    } else {
      frameIndices = new Uint8Array(frameW * frameH);
      for (let y = 0; y < frameH; y++) {
        const srcStart = (top + y) * width + left;
        frameIndices.set(currIndices.subarray(srcStart, srcStart + frameW), y * frameW);
      }
    }

    writeLzwSubBlocks(this.out, frameIndices);
    prevIndices.set(currIndices);
    this.frameCount++;
  }

  finish(): Uint8Array<ArrayBuffer> {
    if (!this.finished) {
      this.finished = true;
      this.out.writeByte(0x3b); // GIF trailer
    }
    return this.out.toUint8Array();
  }
}
