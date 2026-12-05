import type { SavedArtwork } from '../gen/coloring/v1/artwork_pb';
import {
  decodeArtworkJson,
  decodeBackupBytes,
  encodeArtworkGzippedJson,
  encodeArtworkJson,
} from './storage';

export const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
export const PNG_ARTWORK_KEYWORD = 'squirrel-coloring-v1';

const GZB64_PREFIX = 'gzb64:';
const JSONB64_PREFIX = 'jsonb64:';
const JSON_PREFIX = 'json:';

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

async function encodeArtworkTextPayload(artwork: SavedArtwork): Promise<string> {
  try {
    const gzBytes = await encodeArtworkGzippedJson(artwork);
    return `${GZB64_PREFIX}${uint8ArrayToBase64(gzBytes)}`;
  } catch {
    const jsonBytes = new TextEncoder().encode(encodeArtworkJson(artwork));
    return `${JSONB64_PREFIX}${uint8ArrayToBase64(jsonBytes)}`;
  }
}

export function dataUrlToUint8Array(dataUrl: string): Uint8Array {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx < 0) {
    throw new Error('Invalid data URL');
  }
  return base64ToUint8Array(dataUrl.slice(commaIdx + 1));
}

/**
 * Embeds a gzipped ProtoJSON copy of `artwork` inside a standard PNG `tEXt` chunk
 * right before `IEND`. Any prior `squirrel-coloring-v1` chunk is replaced.
 */
export async function embedArtworkInPng(
  pngBytes: Uint8Array,
  artwork: SavedArtwork,
): Promise<Uint8Array> {
  if (!isPngBytes(pngBytes)) {
    throw new Error('Input bytes are not a valid PNG image');
  }

  const payloadText = await encodeArtworkTextPayload(artwork);
  const artworkChunk = buildTextChunk(PNG_ARTWORK_KEYWORD, payloadText);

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
    if (type === 'tEXt') {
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

export async function decodeEmbeddedArtworkText(text: string): Promise<SavedArtwork | null> {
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
 * Extracts an embedded `SavedArtwork` from a PNG's `squirrel-coloring-v1` `tEXt` chunk.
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
    if (type === 'tEXt') {
      const dataStart = offset + 8;
      const dataEnd = dataStart + dataLength;
      const nullIdx = pngBytes.indexOf(0, dataStart);
      if (nullIdx >= dataStart && nullIdx < dataEnd) {
        const keyword = readAscii(pngBytes, dataStart, nullIdx);
        if (keyword === PNG_ARTWORK_KEYWORD) {
          const text = readAscii(pngBytes, nullIdx + 1, dataEnd);
          return decodeEmbeddedArtworkText(text);
        }
      }
    }

    if (type === 'IEND') break;
    offset = chunkEnd;
  }

  return null;
}
