const GENERIC_PASTE_NAMES = new Set([
  '',
  'image',
  'blob',
  'clipboard',
  'pasted',
  'pasted image',
  'screenshot',
]);

function extensionForImageMime(mime: string): string {
  const lower = mime.toLowerCase();
  if (lower === 'image/jpeg' || lower === 'image/jpg') return 'jpg';
  if (lower === 'image/webp') return 'webp';
  if (lower === 'image/svg+xml') return 'svg';
  if (lower === 'image/gif') return 'gif';
  if (lower === 'image/bmp') return 'bmp';
  if (lower === 'image/avif') return 'avif';
  if (lower === 'image/heic' || lower === 'image/heic-sequence') return 'heic';
  if (lower === 'image/heif' || lower === 'image/heif-sequence') return 'heif';
  if (
    lower === 'image/vnd.adobe.photoshop' ||
    lower === 'application/photoshop' ||
    lower === 'application/x-photoshop'
  ) {
    return 'psd';
  }
  if (lower === 'image/openraster') return 'ora';
  if (lower === 'application/x-krita') return 'kra';
  if (lower === 'application/pdf') return 'pdf';
  if (lower === 'application/illustrator' || lower === 'application/postscript') return 'ai';
  return 'png';
}

function isSvgMarkup(text: string): boolean {
  const trimmed = text.trim();
  return /<svg[\s>]/i.test(trimmed) && /<\/svg>/i.test(trimmed);
}

/**
 * Decodes an inline `data:image/...` URL (base64 or URL-encoded SVG) into a `File`.
 */
export function fileFromImageDataUrl(
  dataUrl: string,
  fallbackBaseName = 'pasted-image',
): File | null {
  const match = dataUrl.trim().match(/^data:(image\/[a-zA-Z0-9.+-]+)((?:;[^,]*)?),([\s\S]+)$/);
  if (!match) return null;
  const mime = match[1].toLowerCase();
  const params = match[2] ?? '';
  const payload = match[3];
  const ext = extensionForImageMime(mime);

  try {
    let bytes: Uint8Array;
    if (/;base64/i.test(params)) {
      const cleaned = payload.replace(/\s+/g, '');
      const binary = atob(cleaned);
      bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
    } else {
      const decoded = decodeURIComponent(payload);
      bytes = new TextEncoder().encode(decoded);
    }
    if (bytes.byteLength === 0) return null;
    const buffer = bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength,
    ) as ArrayBuffer;
    return new File([buffer], `${fallbackBaseName}.${ext}`, { type: mime });
  } catch {
    return null;
  }
}

export interface ClipboardDataLike {
  types?: ArrayLike<string>;
  items?: ArrayLike<{
    kind: string;
    type: string;
    getAsFile: () => File | null;
  }>;
  files?: ArrayLike<File>;
  getData?: (format: string) => string;
}

const IMPORTABLE_DRAG_MIME_TYPES = new Set([
  'application/pdf',
  'application/postscript',
  'application/illustrator',
  'application/photoshop',
  'application/x-photoshop',
  'image/vnd.adobe.photoshop',
  'application/x-krita',
  'image/openraster',
]);

/**
 * Determines whether a dragenter / dragover DataTransfer may carry an importable image,
 * SVG, PDF, PSD, Procreate/Krita/OpenRaster file, or backup file. On iPadOS Safari and
 * WKWebView, dragging from Photos or Safari frequently omits `'Files'` during dragover
 * (exposing `image/*`, `text/html`, `text/uri-list`, or even an empty `types` list until
 * `drop`), so we accept all of those.
 */
export function isLikelyImportableDrag(data: ClipboardDataLike | null | undefined): boolean {
  if (!data) return false;

  if (data.items && data.items.length > 0) {
    for (let i = 0; i < data.items.length; i++) {
      const item = data.items[i];
      const lowerType = (item.type || '').toLowerCase();
      if (
        item.kind === 'file' ||
        lowerType.startsWith('image/') ||
        IMPORTABLE_DRAG_MIME_TYPES.has(lowerType)
      ) {
        return true;
      }
    }
  }

  if (data.files && data.files.length > 0) {
    return true;
  }

  const types = data.types ? Array.from(data.types) : [];
  if (types.length === 0) {
    // iPadOS WebKit sometimes hides DataTransfer.types until the actual drop event
    return true;
  }

  return types.some((t) => {
    const lower = t.toLowerCase();
    return (
      lower === 'files' ||
      lower.startsWith('image/') ||
      IMPORTABLE_DRAG_MIME_TYPES.has(lower) ||
      lower === 'text/html' ||
      lower === 'text/uri-list' ||
      lower === 'public.image' ||
      lower === 'public.png' ||
      lower === 'public.jpeg' ||
      lower === 'public.heic' ||
      lower === 'public.svg-image' ||
      lower === 'public.file-url' ||
      lower === 'com.adobe.pdf' ||
      lower === 'com.adobe.photoshop-image'
    );
  });
}

/**
 * Extracts a direct `http(s)://` image URL from a Safari/browser drag payload
 * (`<img src="...">` in `text/html` or a URL in `text/uri-list`) when no binary file was attached.
 */
export function extractImageUrlFromTransfer(
  data: ClipboardDataLike | null | undefined,
): string | null {
  if (!data || typeof data.getData !== 'function') return null;

  const html = data.getData('text/html');
  if (html) {
    const imgMatch = html.match(/<img[^>]+src=["'](https?:\/\/[^"']+)["']/i);
    if (imgMatch) {
      return imgMatch[1].replace(/&amp;/g, '&');
    }
  }

  const uriList = data.getData('text/uri-list');
  if (uriList) {
    const lines = uriList
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith('#'));
    for (const line of lines) {
      if (/^https?:\/\/.+\.(png|jpe?g|webp|svg|gif|bmp|avif|heic|heif)(\?.*)?$/i.test(line)) {
        return line;
      }
    }
  }

  return null;
}

export interface NativeDropPayload {
  filename?: string;
  mimeType?: string;
  base64: string;
}

/**
 * Decodes a base64 file payload delivered from the native iOS/iPadOS `UIDropInteraction` bridge.
 */
export function fileFromNativeDropPayload(payload: NativeDropPayload | null | undefined): File | null {
  if (!payload || typeof payload.base64 !== 'string' || !payload.base64.trim()) return null;
  try {
    const cleaned = payload.base64.replace(/\s+/g, '');
    const binary = atob(cleaned);
    if (binary.length === 0) return null;
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    const mime = (payload.mimeType || 'image/png').trim() || 'image/png';
    const lowerMime = mime.toLowerCase();
    const ext =
      lowerMime.startsWith('image/') ||
      lowerMime === 'application/pdf' ||
      lowerMime === 'application/illustrator' ||
      lowerMime === 'application/postscript' ||
      lowerMime === 'application/photoshop' ||
      lowerMime === 'application/x-photoshop' ||
      lowerMime === 'application/x-krita'
        ? extensionForImageMime(lowerMime)
        : 'bin';
    const filename = (payload.filename || '').trim() || `dropped-image.${ext}`;
    return new File([bytes], filename, { type: mime });
  } catch {
    return null;
  }
}

/**
 * Extracts all importable `File` entries from a drag-and-drop or clipboard `DataTransfer`.
 * Falls back to inline SVG / `data:image/...` extraction when no binary files are attached.
 */
export function extractFilesFromTransferData(
  data: ClipboardDataLike | null | undefined,
): File[] {
  if (!data) return [];

  const collected: File[] = [];
  if (data.items && data.items.length > 0) {
    for (let i = 0; i < data.items.length; i++) {
      const item = data.items[i];
      if (item.kind !== 'file') continue;
      const file = item.getAsFile();
      if (file) collected.push(file);
    }
    if (collected.length > 0) {
      return collected;
    }
  }

  if (data.files && data.files.length > 0) {
    for (let i = 0; i < data.files.length; i++) {
      const file = data.files[i];
      if (file) collected.push(file);
    }
    if (collected.length > 0) {
      return collected;
    }
  }

  const single = extractFileFromClipboardData(data);
  return single ? [single] : [];
}

/**
 * Extracts an importable image, SVG, or backup `File` from a browser `ClipboardEvent.clipboardData`.
 */
export function extractFileFromClipboardData(
  data: ClipboardDataLike | null | undefined,
): File | null {
  if (!data) return null;

  // 1. Prefer image files from DataTransferItemList (screenshots, Copy Image, Photos)
  if (data.items && data.items.length > 0) {
    let fallbackFile: File | null = null;
    for (let i = 0; i < data.items.length; i++) {
      const item = data.items[i];
      if (item.kind !== 'file') continue;
      const file = item.getAsFile();
      if (!file) continue;
      if (item.type.startsWith('image/') || file.type.startsWith('image/')) {
        return file;
      }
      if (!fallbackFile) {
        fallbackFile = file;
      }
    }
    if (fallbackFile) return fallbackFile;
  }

  // 2. Fallback to DataTransfer.files
  if (data.files && data.files.length > 0) {
    for (let i = 0; i < data.files.length; i++) {
      const file = data.files[i];
      if (file.type.startsWith('image/')) return file;
    }
    return data.files[0];
  }

  if (typeof data.getData !== 'function') return null;

  // 3. Inline SVG MIME payload
  const svgMime = data.getData('image/svg+xml');
  if (svgMime && isSvgMarkup(svgMime)) {
    return new File([svgMime.trim()], 'pasted-image.svg', { type: 'image/svg+xml' });
  }

  // 4. Plain-text SVG markup or data:image/... URL
  const plain = data.getData('text/plain');
  if (plain) {
    if (isSvgMarkup(plain)) {
      return new File([plain.trim()], 'pasted-image.svg', { type: 'image/svg+xml' });
    }
    if (/^data:image\//i.test(plain.trim())) {
      const fromDataUrl = fileFromImageDataUrl(plain);
      if (fromDataUrl) return fromDataUrl;
    }
  }

  // 5. HTML snippet containing an embedded <img src="data:image/...">
  const html = data.getData('text/html');
  if (html) {
    const imgMatch = html.match(/<img[^>]+src=["'](data:image\/[^"']+)["']/i);
    if (imgMatch) {
      const fromHtmlImg = fileFromImageDataUrl(imgMatch[1]);
      if (fromHtmlImg) return fromHtmlImg;
    }
  }

  return null;
}

/**
 * Reads an image or SVG from the async Web Clipboard API (`navigator.clipboard.read()`),
 * enabling 1-tap "Paste Image" on touchscreens without a hardware keyboard.
 */
export async function readFileFromAsyncClipboard(): Promise<File | null> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.clipboard ||
    typeof navigator.clipboard.read !== 'function'
  ) {
    return null;
  }

  const items = await navigator.clipboard.read();
  for (const item of items) {
    const preferredImageTypes = [
      'image/png',
      'image/svg+xml',
      'image/webp',
      'image/jpeg',
      ...item.types.filter((t) => t.startsWith('image/')),
    ];
    for (const mime of preferredImageTypes) {
      if (!item.types.includes(mime)) continue;
      const blob = await item.getType(mime);
      if (blob.size > 0) {
        const ext = extensionForImageMime(mime);
        return new File([blob], `pasted-image.${ext}`, { type: mime });
      }
    }

    if (item.types.includes('text/plain')) {
      const blob = await item.getType('text/plain');
      const text = await blob.text();
      if (isSvgMarkup(text)) {
        return new File([text.trim()], 'pasted-image.svg', { type: 'image/svg+xml' });
      }
      if (/^data:image\//i.test(text.trim())) {
        const fromDataUrl = fileFromImageDataUrl(text);
        if (fromDataUrl) return fromDataUrl;
      }
    }

    if (item.types.includes('text/html')) {
      const blob = await item.getType('text/html');
      const html = await blob.text();
      const imgMatch = html.match(/<img[^>]+src=["'](data:image\/[^"']+)["']/i);
      if (imgMatch) {
        const fromHtmlImg = fileFromImageDataUrl(imgMatch[1]);
        if (fromHtmlImg) return fromHtmlImg;
      }
    }
  }

  return null;
}

/**
 * Produces a clean human-readable page title for a dropped or pasted image filename.
 */
export function resolveImportedSheetTitle(
  filename: string,
  source: 'drop' | 'paste',
): string {
  const cleaned = filename
    .replace(/\.[^.]+$/, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (source === 'paste' && GENERIC_PASTE_NAMES.has(cleaned.toLowerCase())) {
    return 'Pasted Page';
  }
  return cleaned || (source === 'paste' ? 'Pasted Page' : 'Custom Page');
}
