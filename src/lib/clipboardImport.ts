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
  items?: ArrayLike<{
    kind: string;
    type: string;
    getAsFile: () => File | null;
  }>;
  files?: ArrayLike<File>;
  getData?: (format: string) => string;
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
