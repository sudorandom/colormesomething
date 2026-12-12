import { crc32 } from './pngArtwork';

export interface ZipEntry {
  name: string;
  data: Uint8Array;
  modifiedAt?: Date;
}

const LOCAL_FILE_HEADER_SIG = 0x04034b50;
const CENTRAL_DIR_HEADER_SIG = 0x02014b50;
const END_OF_CENTRAL_DIR_SIG = 0x06054b50;
const UTF8_FLAG = 0x0800;

export function isZipBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false;
  return (
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    ((bytes[2] === 0x03 && bytes[3] === 0x04) || (bytes[2] === 0x05 && bytes[3] === 0x06))
  );
}

function toDosDateTime(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, Math.min(2107, date.getFullYear()));
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const seconds = Math.floor(date.getSeconds() / 2);

  const dosTime = (hours << 11) | (minutes << 5) | seconds;
  const dosDate = ((year - 1980) << 9) | (month << 5) | day;
  return { dosTime, dosDate };
}

/**
 * Builds a standard uncompressed (STORE) ZIP archive in memory.
 * PNG files are already deflate-compressed, so STORE avoids wasted CPU and produces
 * universal ZIP files compatible with macOS Finder, Windows Explorer, and iPadOS Files.
 */
export function createZipArchive(entries: ZipEntry[]): Uint8Array {
  const encoder = new TextEncoder();
  const encodedEntries = entries.map((entry) => {
    const nameBytes = encoder.encode(entry.name);
    const checksum = crc32(entry.data);
    const { dosTime, dosDate } = toDosDateTime(entry.modifiedAt ?? new Date());
    return {
      nameBytes,
      data: entry.data,
      checksum,
      dosTime,
      dosDate,
      localHeaderOffset: 0,
    };
  });

  let localSectionSize = 0;
  let centralDirSize = 0;
  for (const item of encodedEntries) {
    item.localHeaderOffset = localSectionSize;
    localSectionSize += 30 + item.nameBytes.length + item.data.length;
    centralDirSize += 46 + item.nameBytes.length;
  }

  const totalSize = localSectionSize + centralDirSize + 22;
  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);

  let offset = 0;
  for (const item of encodedEntries) {
    view.setUint32(offset, LOCAL_FILE_HEADER_SIG, true);
    view.setUint16(offset + 4, 20, true); // version needed to extract (2.0)
    view.setUint16(offset + 6, UTF8_FLAG, true);
    view.setUint16(offset + 8, 0, true); // method 0 = STORE
    view.setUint16(offset + 10, item.dosTime, true);
    view.setUint16(offset + 12, item.dosDate, true);
    view.setUint32(offset + 14, item.checksum, true);
    view.setUint32(offset + 18, item.data.length, true);
    view.setUint32(offset + 22, item.data.length, true);
    view.setUint16(offset + 26, item.nameBytes.length, true);
    view.setUint16(offset + 28, 0, true); // extra field length
    out.set(item.nameBytes, offset + 30);
    offset += 30 + item.nameBytes.length;
    out.set(item.data, offset);
    offset += item.data.length;
  }

  const centralDirOffset = offset;
  for (const item of encodedEntries) {
    view.setUint32(offset, CENTRAL_DIR_HEADER_SIG, true);
    view.setUint16(offset + 4, 20, true); // version made by
    view.setUint16(offset + 6, 20, true); // version needed
    view.setUint16(offset + 8, UTF8_FLAG, true);
    view.setUint16(offset + 10, 0, true); // method 0 = STORE
    view.setUint16(offset + 12, item.dosTime, true);
    view.setUint16(offset + 14, item.dosDate, true);
    view.setUint32(offset + 16, item.checksum, true);
    view.setUint32(offset + 20, item.data.length, true);
    view.setUint32(offset + 24, item.data.length, true);
    view.setUint16(offset + 28, item.nameBytes.length, true);
    view.setUint16(offset + 30, 0, true); // extra length
    view.setUint16(offset + 32, 0, true); // comment length
    view.setUint16(offset + 34, 0, true); // disk number start
    view.setUint16(offset + 36, 0, true); // internal attrs
    view.setUint32(offset + 38, 0, true); // external attrs
    view.setUint32(offset + 42, item.localHeaderOffset, true);
    out.set(item.nameBytes, offset + 46);
    offset += 46 + item.nameBytes.length;
  }

  view.setUint32(offset, END_OF_CENTRAL_DIR_SIG, true);
  view.setUint16(offset + 4, 0, true); // disk number
  view.setUint16(offset + 6, 0, true); // central dir disk
  view.setUint16(offset + 8, encodedEntries.length, true);
  view.setUint16(offset + 10, encodedEntries.length, true);
  view.setUint32(offset + 12, centralDirSize, true);
  view.setUint32(offset + 16, centralDirOffset, true);
  view.setUint16(offset + 20, 0, true); // comment length

  return out;
}

const MAX_ZIP_ENTRIES = 1000;
const MAX_ZIP_ENTRY_BYTES = 32 * 1024 * 1024;
const MAX_ZIP_TOTAL_BYTES = 256 * 1024 * 1024;

async function readStreamWithLimit(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number,
): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error('ZIP entry exceeds maximum safe size');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

async function inflateRawBytes(bytes: Uint8Array, maxBytes: number): Promise<Uint8Array> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return readStreamWithLimit(stream as ReadableStream<Uint8Array>, maxBytes);
}

/**
 * Extracts file entries from a ZIP archive (supports both STORE method 0 and DEFLATE method 8).
 * Skips directories, macOS Finder metadata files (`__MACOSX/`, `._*`), CRC-corrupt entries,
 * and entries exceeding safe decompression limits.
 * Pass an optional `filter` predicate to avoid decompressing unrelated large entries
 * (for example when pulling only `QuickLook/Thumbnail.png` out of a 150 MB `.procreate` archive).
 */
export async function extractZipArchive(
  zipBytes: Uint8Array,
  filter?: (entryName: string) => boolean,
): Promise<ZipEntry[]> {
  if (!isZipBytes(zipBytes) || zipBytes.length < 22) {
    throw new Error('Not a valid ZIP archive');
  }

  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);

  // Locate End of Central Directory (EOCD) scanning backward (handles optional trailing comments)
  const minEocdOffset = Math.max(0, zipBytes.length - 65557);
  let eocdOffset = -1;
  for (let pos = zipBytes.length - 22; pos >= minEocdOffset; pos--) {
    if (view.getUint32(pos, true) === END_OF_CENTRAL_DIR_SIG) {
      eocdOffset = pos;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('ZIP archive is missing End of Central Directory');
  }

  const entryCount = view.getUint16(eocdOffset + 10, true);
  const centralDirOffset = view.getUint32(eocdOffset + 16, true);
  const decoder = new TextDecoder('utf-8');

  const results: ZipEntry[] = [];
  let cursor = centralDirOffset;
  let totalExtractedBytes = 0;

  for (let i = 0; i < entryCount; i++) {
    if (results.length >= MAX_ZIP_ENTRIES) break;
    if (cursor + 46 > zipBytes.length) break;
    if (view.getUint32(cursor, true) !== CENTRAL_DIR_HEADER_SIG) break;

    const method = view.getUint16(cursor + 10, true);
    const expectedCrc = view.getUint32(cursor + 16, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);

    const nameStart = cursor + 46;
    const name = decoder.decode(zipBytes.subarray(nameStart, nameStart + nameLen));
    cursor = nameStart + nameLen + extraLen + commentLen;

    // Skip directories and macOS Archive Utility resource forks
    if (name.endsWith('/') || name.startsWith('__MACOSX/') || /(^|\/)\._/.test(name)) {
      continue;
    }
    if (filter && !filter(name)) {
      continue;
    }
    if (uncompressedSize > MAX_ZIP_ENTRY_BYTES) {
      continue;
    }
    const remainingBudget = MAX_ZIP_TOTAL_BYTES - totalExtractedBytes;
    if (remainingBudget <= 0) {
      break;
    }
    const entryLimit = Math.min(MAX_ZIP_ENTRY_BYTES, remainingBudget);

    if (localHeaderOffset + 30 > zipBytes.length) continue;
    if (view.getUint32(localHeaderOffset, true) !== LOCAL_FILE_HEADER_SIG) continue;
    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > zipBytes.length) continue;

    const rawSlice = zipBytes.subarray(dataStart, dataEnd);
    if (method === 0) {
      if (rawSlice.byteLength > entryLimit) continue;
      const copy = new Uint8Array(rawSlice.byteLength);
      copy.set(rawSlice);
      if (expectedCrc !== 0 && crc32(copy) !== expectedCrc) {
        continue;
      }
      totalExtractedBytes += copy.byteLength;
      results.push({ name, data: copy });
    } else if (method === 8) {
      try {
        const inflated = await inflateRawBytes(rawSlice, entryLimit);
        if (expectedCrc !== 0 && crc32(inflated) !== expectedCrc) {
          continue;
        }
        totalExtractedBytes += inflated.byteLength;
        results.push({ name, data: inflated });
      } catch {
        // Skip corrupt or oversized deflated entries rather than aborting extraction of valid sibling entries
      }
    }
  }

  return results;
}
