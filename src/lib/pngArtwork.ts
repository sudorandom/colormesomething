import type { SavedArtwork } from '../gen/coloring/v1/artwork_pb';
import {
  decodeArtwork,
  decodeArtworkJson,
  decodeBackupBytes,
  deflateBytes,
  encodeArtwork,
  gunzipBytes,
  gzipBytes,
  inflateBytes,
} from './storage';

export const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
export const PNG_ARTWORK_KEYWORD = 'squirrel-coloring-v1';

const ZTXT_B64_PREFIX = 'ztxtb64:';
const PBGZB64_PREFIX = 'pbgzb64:';
const PBB64_PREFIX = 'pbb64:';
const GZB64_PREFIX = 'gzb64:';
const JSONB64_PREFIX = 'jsonb64:';
const JSON_PREFIX = 'json:';
const PB2_MAGIC = new Uint8Array([0x70, 0x62, 0x32, 0x3a]); // "pb2:"

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function isPngBytes(bytes: Uint8Array): boolean {
  if (bytes.length < PNG_SIGNATURE.length) return false;
  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return false;
  }
  return true;
}

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join(''));
}

export function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function readAscii(bytes: Uint8Array, start: number, end: number): string {
  const chunkSize = 0x8000;
  if (end - start <= chunkSize) {
    return String.fromCharCode(...bytes.subarray(start, end));
  }
  const parts: string[] = [];
  for (let i = start; i < end; i += chunkSize) {
    parts.push(String.fromCharCode(...bytes.subarray(i, Math.min(i + chunkSize, end))));
  }
  return parts.join('');
}

function writeAscii(target: Uint8Array, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) {
    target[offset + i] = text.charCodeAt(i) & 0xff;
  }
}

function buildTextChunk(keyword: string, text: string): Uint8Array {
  const dataLength = keyword.length + 1 + text.length;
  const chunk = new Uint8Array(12 + dataLength);
  const view = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength);

  view.setUint32(0, dataLength, false);
  writeAscii(chunk, 4, 'tEXt');
  writeAscii(chunk, 8, keyword);
  chunk[8 + keyword.length] = 0;
  writeAscii(chunk, 9 + keyword.length, text);

  const checksum = crc32(chunk, 4, 8 + dataLength);
  view.setUint32(8 + dataLength, checksum, false);
  return chunk;
}

function buildZtxtChunk(keyword: string, compressedBytes: Uint8Array): Uint8Array {
  const dataLength = keyword.length + 2 + compressedBytes.length;
  const chunk = new Uint8Array(12 + dataLength);
  const view = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength);

  view.setUint32(0, dataLength, false);
  writeAscii(chunk, 4, 'zTXt');
  writeAscii(chunk, 8, keyword);
  chunk[8 + keyword.length] = 0; // null separator
  chunk[9 + keyword.length] = 0; // compression method 0 (zlib/deflate)
  chunk.set(compressedBytes, 10 + keyword.length);

  const checksum = crc32(chunk, 4, 8 + dataLength);
  view.setUint32(8 + dataLength, checksum, false);
  return chunk;
}

function hasPb2Magic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= PB2_MAGIC.length &&
    bytes[0] === PB2_MAGIC[0] &&
    bytes[1] === PB2_MAGIC[1] &&
    bytes[2] === PB2_MAGIC[2] &&
    bytes[3] === PB2_MAGIC[3]
  );
}

async function buildArtworkChunk(artwork: SavedArtwork): Promise<Uint8Array> {
  const pbBytes = encodeArtwork(artwork);
  try {
    const framed = new Uint8Array(PB2_MAGIC.length + pbBytes.length);
    framed.set(PB2_MAGIC, 0);
    framed.set(pbBytes, PB2_MAGIC.length);
    const compressed = await deflateBytes(framed);
    return buildZtxtChunk(PNG_ARTWORK_KEYWORD, compressed);
  } catch {
    try {
      const gzBytes = await gzipBytes(pbBytes);
      return buildTextChunk(PNG_ARTWORK_KEYWORD, `${PBGZB64_PREFIX}${uint8ArrayToBase64(gzBytes)}`);
    } catch {
      return buildTextChunk(PNG_ARTWORK_KEYWORD, `${PBB64_PREFIX}${uint8ArrayToBase64(pbBytes)}`);
    }
  }
}

export async function decodeEmbeddedArtworkZtxt(compressedBytes: Uint8Array): Promise<SavedArtwork | null> {
  const inflated = await inflateBytes(compressedBytes);
  if (hasPb2Magic(inflated)) {
    return decodeArtwork(inflated.subarray(PB2_MAGIC.length));
  }
  const text = new TextDecoder().decode(inflated);
  return decodeEmbeddedArtworkText(text);
}

export function dataUrlToUint8Array(dataUrl: string): Uint8Array {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx < 0) {
    throw new Error('Invalid data URL');
  }
  return base64ToUint8Array(dataUrl.slice(commaIdx + 1));
}

/**
 * Embeds a compact zlib-compressed binary Protobuf copy of `artwork` inside a standard PNG
 * `zTXt` chunk right before `IEND`. Any prior `squirrel-coloring-v1` `tEXt` or `zTXt` chunk
 * is replaced cleanly.
 */
export async function embedArtworkInPng(
  pngBytes: Uint8Array,
  artwork: SavedArtwork,
): Promise<Uint8Array> {
  if (!isPngBytes(pngBytes)) {
    throw new Error('Input bytes are not a valid PNG image');
  }

  const artworkChunk = await buildArtworkChunk(artwork);

  const view = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
  const parts: Uint8Array[] = [PNG_SIGNATURE];
  let totalLength = PNG_SIGNATURE.length;
  let offset = PNG_SIGNATURE.length;
  let inserted = false;

  while (offset + 12 <= pngBytes.length) {
    const dataLength = view.getUint32(offset, false);
    const chunkEnd = offset + 12 + dataLength;
    if (chunkEnd > pngBytes.length) {
      throw new Error('Truncated PNG chunk');
    }

    const type = readAscii(pngBytes, offset + 4, offset + 8);
    if (type === 'tEXt' || type === 'zTXt') {
      const dataStart = offset + 8;
      const dataEnd = dataStart + dataLength;
      const nullIdx = pngBytes.indexOf(0, dataStart);
      if (nullIdx >= dataStart && nullIdx < dataEnd) {
        const keyword = readAscii(pngBytes, dataStart, nullIdx);
        if (keyword === PNG_ARTWORK_KEYWORD) {
          offset = chunkEnd;
          continue;
        }
      }
    }

    if (type === 'IEND') {
      parts.push(artworkChunk);
      totalLength += artworkChunk.length;
      const iendSlice = pngBytes.subarray(offset, chunkEnd);
      parts.push(iendSlice);
      totalLength += iendSlice.length;
      inserted = true;
      break;
    }

    const chunkSlice = pngBytes.subarray(offset, chunkEnd);
    parts.push(chunkSlice);
    totalLength += chunkSlice.length;
    offset = chunkEnd;
  }

  if (!inserted) {
    throw new Error('PNG image is missing an IEND chunk');
  }

  const out = new Uint8Array(totalLength);
  let cursor = 0;
  for (const part of parts) {
    out.set(part, cursor);
    cursor += part.length;
  }
  return out;
}

export async function embedArtworkInPngBlob(pngBlob: Blob, artwork: SavedArtwork): Promise<Blob> {
  const rawBytes = new Uint8Array(await pngBlob.arrayBuffer());
  const embedded = await embedArtworkInPng(rawBytes, artwork);
  return new Blob([new Uint8Array(embedded)], { type: 'image/png' });
}

export interface PngSizeBreakdown {
  totalByteSize: number;
  imageByteSize: number;
  metadataByteSize: number;
  width?: number;
  height?: number;
}

/**
 * Inspects a PNG byte buffer in-place (without decoding pixels) and returns total size,
 * pure image size (without text/artwork metadata chunks), embedded metadata chunk bytes,
 * and pixel dimensions from `IHDR`.
 */
export function inspectPngSizeBreakdown(pngBytes: Uint8Array): PngSizeBreakdown | null {
  if (!isPngBytes(pngBytes)) return null;

  const view = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
  let offset = PNG_SIGNATURE.length;
  let metadataByteSize = 0;
  let width: number | undefined;
  let height: number | undefined;

  while (offset + 12 <= pngBytes.length) {
    const dataLength = view.getUint32(offset, false);
    const chunkEnd = offset + 12 + dataLength;
    if (chunkEnd > pngBytes.length) return null;

    const type = readAscii(pngBytes, offset + 4, offset + 8);
    if (type === 'IHDR' && dataLength >= 8) {
      width = view.getUint32(offset + 8, false);
      height = view.getUint32(offset + 12, false);
    } else if (type === 'tEXt' || type === 'zTXt' || type === 'iTXt') {
      metadataByteSize += 12 + dataLength;
    }

    if (type === 'IEND') break;
    offset = chunkEnd;
  }

  return {
    totalByteSize: pngBytes.byteLength,
    imageByteSize: Math.max(0, pngBytes.byteLength - metadataByteSize),
    metadataByteSize,
    width,
    height,
  };
}

/**
 * Estimates the exact on-disk PNG chunk size (length + type + payload + CRC) from the
 * `embeddedText` string returned by native iOS/Android PNG listing bridges.
 */
export function estimateEmbeddedChunkBytesFromText(embeddedText: string): number {
  if (embeddedText.startsWith(ZTXT_B64_PREFIX)) {
    const b64 = embeddedText.slice(ZTXT_B64_PREFIX.length);
    const pad = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
    const compressedBytes = Math.max(0, Math.floor((b64.length * 3) / 4) - pad);
    return 12 + PNG_ARTWORK_KEYWORD.length + 2 + compressedBytes;
  }
  return 12 + PNG_ARTWORK_KEYWORD.length + 1 + embeddedText.length;
}

/**
 * Measures the exact compressed PNG `zTXt` (or fallback `tEXt`) metadata chunk byte size
 * for a `SavedArtwork`.
 */
export async function measureCompressedArtworkMetadataBytes(
  artwork: SavedArtwork,
): Promise<number> {
  const chunk = await buildArtworkChunk(artwork);
  return chunk.byteLength;
}

/**
 * Removes embedded artwork and text metadata chunks (`tEXt`, `zTXt`, `iTXt`) from a PNG,
 * returning a clean image-only PNG with identical pixels and zero edit history.
 */
export function stripArtworkFromPng(pngBytes: Uint8Array): Uint8Array {
  if (!isPngBytes(pngBytes)) {
    throw new Error('Input bytes are not a valid PNG image');
  }

  const view = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
  const parts: Uint8Array[] = [PNG_SIGNATURE];
  let totalLength = PNG_SIGNATURE.length;
  let offset = PNG_SIGNATURE.length;

  while (offset + 12 <= pngBytes.length) {
    const dataLength = view.getUint32(offset, false);
    const chunkEnd = offset + 12 + dataLength;
    if (chunkEnd > pngBytes.length) {
      throw new Error('Truncated PNG chunk');
    }

    const type = readAscii(pngBytes, offset + 4, offset + 8);
    if (type !== 'tEXt' && type !== 'zTXt' && type !== 'iTXt') {
      const chunkSlice = pngBytes.subarray(offset, chunkEnd);
      parts.push(chunkSlice);
      totalLength += chunkSlice.length;
    }

    if (type === 'IEND') break;
    offset = chunkEnd;
  }

  const out = new Uint8Array(totalLength);
  let cursor = 0;
  for (const part of parts) {
    out.set(part, cursor);
    cursor += part.length;
  }
  return out;
}

export async function decodeEmbeddedArtworkText(text: string): Promise<SavedArtwork | null> {
  if (text.startsWith(ZTXT_B64_PREFIX)) {
    const compressedBytes = base64ToUint8Array(text.slice(ZTXT_B64_PREFIX.length));
    return decodeEmbeddedArtworkZtxt(compressedBytes);
  }
  if (text.startsWith(PBGZB64_PREFIX)) {
    const gzBytes = base64ToUint8Array(text.slice(PBGZB64_PREFIX.length));
    const pbBytes = await gunzipBytes(gzBytes);
    return decodeArtwork(pbBytes);
  }
  if (text.startsWith(PBB64_PREFIX)) {
    const pbBytes = base64ToUint8Array(text.slice(PBB64_PREFIX.length));
    return decodeArtwork(pbBytes);
  }
  if (text.startsWith(GZB64_PREFIX)) {
    const gzBytes = base64ToUint8Array(text.slice(GZB64_PREFIX.length));
    const decoded = await decodeBackupBytes(gzBytes);
    return decoded[0] ?? null;
  }
  if (text.startsWith(JSONB64_PREFIX)) {
    const jsonBytes = base64ToUint8Array(text.slice(JSONB64_PREFIX.length));
    return decodeArtworkJson(new TextDecoder().decode(jsonBytes));
  }
  if (text.startsWith(JSON_PREFIX)) {
    return decodeArtworkJson(text.slice(JSON_PREFIX.length));
  }
  return decodeArtworkJson(text);
}

/**
 * Fast header-only check returning `true` when `pngBytes` carries a legacy `tEXt`
 * `squirrel-coloring-v1` chunk (and no modern `zTXt` chunk).
 */
export function hasLegacyArtworkChunk(pngBytes: Uint8Array): boolean {
  if (!isPngBytes(pngBytes)) return false;

  const view = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
  let offset = PNG_SIGNATURE.length;
  let foundLegacy = false;

  while (offset + 12 <= pngBytes.length) {
    const dataLength = view.getUint32(offset, false);
    const chunkEnd = offset + 12 + dataLength;
    if (chunkEnd > pngBytes.length) return false;

    const type = readAscii(pngBytes, offset + 4, offset + 8);
    if (type === 'zTXt' || type === 'tEXt') {
      const dataStart = offset + 8;
      const dataEnd = dataStart + dataLength;
      const nullIdx = pngBytes.indexOf(0, dataStart);
      if (nullIdx >= dataStart && nullIdx < dataEnd) {
        const keyword = readAscii(pngBytes, dataStart, nullIdx);
        if (keyword === PNG_ARTWORK_KEYWORD) {
          if (type === 'zTXt') return false;
          foundLegacy = true;
        }
      }
    }

    if (type === 'IEND') break;
    offset = chunkEnd;
  }

  return foundLegacy;
}

/**
 * Upgrades a legacy `tEXt`-embedded PNG in place to the compact `zTXt` (`PackedStrokePoints`)
 * format without touching `IDAT` pixel chunks. Returns `null` if already upgraded or non-artwork.
 */
export async function upgradeLegacyPngBytes(pngBytes: Uint8Array): Promise<Uint8Array | null> {
  if (!hasLegacyArtworkChunk(pngBytes)) return null;
  const artwork = await extractArtworkFromPng(pngBytes);
  if (!artwork) return null;
  return embedArtworkInPng(pngBytes, artwork);
}

/**
 * Extracts an embedded `SavedArtwork` from a PNG's `squirrel-coloring-v1` `zTXt` or legacy `tEXt` chunk.
 * Returns `null` for plain PNGs or non-PNG files.
 */
export async function extractArtworkFromPng(pngBytes: Uint8Array): Promise<SavedArtwork | null> {
  if (!isPngBytes(pngBytes)) return null;

  const view = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
  let offset = PNG_SIGNATURE.length;

  while (offset + 12 <= pngBytes.length) {
    const dataLength = view.getUint32(offset, false);
    const chunkEnd = offset + 12 + dataLength;
    if (chunkEnd > pngBytes.length) return null;

    const type = readAscii(pngBytes, offset + 4, offset + 8);
    if (type === 'zTXt' || type === 'tEXt') {
      const dataStart = offset + 8;
      const dataEnd = dataStart + dataLength;
      const nullIdx = pngBytes.indexOf(0, dataStart);
      if (nullIdx >= dataStart && nullIdx < dataEnd) {
        const keyword = readAscii(pngBytes, dataStart, nullIdx);
        if (keyword === PNG_ARTWORK_KEYWORD) {
          if (type === 'zTXt') {
            const methodIdx = nullIdx + 1;
            if (methodIdx < dataEnd && pngBytes[methodIdx] === 0) {
              return decodeEmbeddedArtworkZtxt(pngBytes.subarray(methodIdx + 1, dataEnd));
            }
          } else {
            const text = readAscii(pngBytes, nullIdx + 1, dataEnd);
            return decodeEmbeddedArtworkText(text);
          }
        }
      }
    }

    if (type === 'IEND') break;
    offset = chunkEnd;
  }

  return null;
}
