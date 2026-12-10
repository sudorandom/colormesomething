import { extractZipArchive, isZipBytes } from './zipArchive';

export type ImportFormat =
  | 'svg'
  | 'pdf'
  | 'psd'
  | 'procreate'
  | 'kra'
  | 'ora'
  | 'heic'
  | 'raster';

export const TEMPLATE_IMPORT_ACCEPT =
  'image/*,.svg,.pdf,.ai,.psd,.procreate,.kra,.ora,.heic,.heif';

export const ALL_APP_IMPORT_ACCEPT =
  '.png,.jpg,.jpeg,.webp,.svg,.gif,.bmp,.avif,.heic,.heif,.pdf,.ai,.psd,.procreate,.kra,.ora,.zip,.json,.gz,.json.gz,.pb,.bin,image/*,application/pdf,application/zip,application/json,application/gzip';

export const MAX_PDF_IMPORT_PAGES = 40;
const PDF_TARGET_MAX_DIM_PX = 1600;
const PSD_TARGET_MAX_DIM_PX = 1600;
const FILE_READ_TIMEOUT_MS = 30_000;
const PDF_OPEN_TIMEOUT_MS = 25_000;
const PDF_PAGE_TIMEOUT_MS = 25_000;
const HEIC_DECODE_TIMEOUT_MS = 30_000;

function makeAbortError(): Error {
  const err = new Error('Import cancelled');
  err.name = 'AbortError';
  return err;
}

/**
 * Races an async operation against both an AbortSignal (for immediate Cancel responsiveness)
 * and a hard timeout so stalled cloud file providers or WebKit workers can never hang forever.
 */
export function raceWithTimeoutAndAbort<T>(
  promise: Promise<T>,
  timeoutMs: number,
  timeoutMessage: string,
  signal?: AbortSignal,
  onTimeoutOrAbort?: () => void,
): Promise<T> {
  if (signal?.aborted) {
    onTimeoutOrAbort?.();
    return Promise.reject(makeAbortError());
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (cb: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (signal && onAbort) {
        signal.removeEventListener('abort', onAbort);
      }
      cb();
    };
    const onAbort = () => {
      onTimeoutOrAbort?.();
      finish(() => reject(makeAbortError()));
    };
    const timer = setTimeout(() => {
      onTimeoutOrAbort?.();
      finish(() => reject(new Error(timeoutMessage)));
    }, timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });

    promise.then(
      (value) => finish(() => resolve(value)),
      (err) => finish(() => reject(err)),
    );
  });
}

/**
 * Infers a concrete raster MIME type from leading magic bytes or filename so in-memory Blobs
 * built from cloud File Providers (which often omit `file.type` on iOS/iPadOS) decode reliably.
 */
export function inferRasterMimeFromBytes(
  bytes: Uint8Array,
  filename?: string,
  fallbackType?: string,
): string {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return 'image/png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  if (bytes.length >= 4 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    return 'image/gif';
  }
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return 'image/bmp';
  }
  if (isHeicBytes(bytes)) {
    return 'image/heic';
  }
  if (fallbackType && fallbackType.startsWith('image/')) {
    return fallbackType;
  }
  const lower = (filename || '').toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.bmp')) return 'image/bmp';
  if (lower.endsWith('.avif')) return 'image/avif';
  if (lower.endsWith('.heic')) return 'image/heic';
  if (lower.endsWith('.heif')) return 'image/heif';
  return 'image/png';
}

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d] as const; // %PDF-
const PSD_MAGIC = [0x38, 0x42, 0x50, 0x53] as const; // 8BPS

function matchesMagic(bytes: Uint8Array | undefined, sig: readonly number[]): boolean {
  if (!bytes || bytes.length < sig.length) return false;
  for (let i = 0; i < sig.length; i++) {
    if (bytes[i] !== sig[i]) return false;
  }
  return true;
}

export function isPdfBytes(bytes: Uint8Array | undefined): boolean {
  if (!bytes || bytes.length < 5) return false;
  // Allow small leading whitespace or BOM before %PDF- (common in some PDF-compatible .ai exports)
  const limit = Math.min(bytes.length - 5, 64);
  for (let offset = 0; offset <= limit; offset++) {
    if (
      bytes[offset] === PDF_MAGIC[0] &&
      bytes[offset + 1] === PDF_MAGIC[1] &&
      bytes[offset + 2] === PDF_MAGIC[2] &&
      bytes[offset + 3] === PDF_MAGIC[3] &&
      bytes[offset + 4] === PDF_MAGIC[4]
    ) {
      return true;
    }
  }
  return false;
}

export function isPsdBytes(bytes: Uint8Array | undefined): boolean {
  return matchesMagic(bytes, PSD_MAGIC);
}

export function isHeicBytes(bytes: Uint8Array | undefined): boolean {
  if (!bytes || bytes.length < 12) return false;
  // ISO BMFF header: bytes 4..7 === "ftyp", bytes 8..11 === major brand
  if (bytes[4] !== 0x66 || bytes[5] !== 0x74 || bytes[6] !== 0x79 || bytes[7] !== 0x70) {
    return false;
  }
  const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]).toLowerCase();
  return (
    brand === 'heic' ||
    brand === 'heix' ||
    brand === 'hevc' ||
    brand === 'hevx' ||
    brand === 'heim' ||
    brand === 'heis' ||
    brand === 'mif1' ||
    brand === 'msf1'
  );
}

/**
 * Returns true for ZIP-backed creative art containers whose flattened preview PNG
 * can be extracted directly (Procreate, Krita, OpenRaster).
 */
export function isArtArchiveFile(file: Pick<File, 'name' | 'type'>): boolean {
  const lower = (file.name || '').toLowerCase();
  const mime = (file.type || '').toLowerCase();
  return (
    /\.(procreate|kra|ora)$/i.test(lower) ||
    mime === 'application/x-krita' ||
    mime === 'image/openraster'
  );
}

/**
 * Detects the concrete import format from filename, MIME type, and optional leading header bytes.
 */
export function detectImportFormat(
  file: Pick<File, 'name' | 'type'>,
  headerBytes?: Uint8Array,
): ImportFormat {
  const lower = (file.name || '').toLowerCase();
  const mime = (file.type || '').toLowerCase();

  if (mime === 'image/svg+xml' || lower.endsWith('.svg')) {
    return 'svg';
  }
  if (lower.endsWith('.procreate')) {
    return 'procreate';
  }
  if (lower.endsWith('.kra') || mime === 'application/x-krita') {
    return 'kra';
  }
  if (lower.endsWith('.ora') || mime === 'image/openraster') {
    return 'ora';
  }
  if (
    isPsdBytes(headerBytes) ||
    lower.endsWith('.psd') ||
    mime === 'image/vnd.adobe.photoshop' ||
    mime === 'application/photoshop' ||
    mime === 'application/x-photoshop'
  ) {
    return 'psd';
  }
  if (
    isPdfBytes(headerBytes) ||
    lower.endsWith('.pdf') ||
    lower.endsWith('.ai') ||
    mime === 'application/pdf' ||
    mime === 'application/postscript' ||
    mime === 'application/illustrator'
  ) {
    return 'pdf';
  }
  if (
    isHeicBytes(headerBytes) ||
    /\.(heic|heif)$/i.test(lower) ||
    mime === 'image/heic' ||
    mime === 'image/heif' ||
    mime === 'image/heic-sequence' ||
    mime === 'image/heif-sequence'
  ) {
    return 'heic';
  }
  return 'raster';
}

export function isImportableArtOrDocumentFile(file: Pick<File, 'name' | 'type'>): boolean {
  const lower = (file.name || '').toLowerCase();
  const mime = (file.type || '').toLowerCase();
  return (
    mime.startsWith('image/') ||
    mime === 'application/pdf' ||
    mime === 'application/postscript' ||
    mime === 'application/illustrator' ||
    mime === 'application/photoshop' ||
    mime === 'application/x-photoshop' ||
    mime === 'application/x-krita' ||
    /\.(png|jpe?g|webp|svg|gif|bmp|avif|heic|heif|pdf|ai|psd|procreate|kra|ora)$/i.test(lower)
  );
}

function normalizeZipEntryPath(name: string): string {
  return name.replace(/^[./\\]+/, '').replace(/\\/g, '/').toLowerCase();
}

/**
 * Extracts the embedded flattened preview PNG/JPEG from a `.procreate`, `.kra` (Krita),
 * or `.ora` (OpenRaster) ZIP container using our built-in ZIP reader.
 * Only inflates matching preview/image entries so large archives with hundreds of layer
 * chunks do not exhaust memory on iPad/mobile.
 */
export async function extractArtArchivePreviewBlob(
  bytes: Uint8Array,
  format: 'procreate' | 'kra' | 'ora',
): Promise<Blob> {
  if (!isZipBytes(bytes)) {
    throw new Error(`This .${format} file is not a valid archive.`);
  }

  const preferredPaths =
    format === 'procreate'
      ? ['quicklook/thumbnail.png', 'quicklook/thumbnail.jpg', 'quicklook/thumbnail.jpeg']
      : format === 'kra'
        ? ['mergedimage.png', 'preview.png']
        : ['mergedimage.png', 'thumbnails/thumbnail.png'];
  const preferredSet = new Set(preferredPaths);

  // Fast path: only decompress the exact preferred preview entry (avoids inflating huge layer chunks)
  const preferredEntries = await extractZipArchive(bytes, (name) =>
    preferredSet.has(normalizeZipEntryPath(name)),
  );
  const normalizedPreferred = preferredEntries.map((entry) => ({
    entry,
    path: normalizeZipEntryPath(entry.name),
  }));

  for (const target of preferredPaths) {
    const exact = normalizedPreferred.find(
      (item) => item.path === target && item.entry.data.byteLength > 0,
    );
    if (exact) {
      const mime = exact.path.endsWith('.jpg') || exact.path.endsWith('.jpeg') ? 'image/jpeg' : 'image/png';
      const copy = new Uint8Array(exact.entry.data.byteLength);
      copy.set(exact.entry.data);
      return new Blob([copy], { type: mime });
    }
  }

  // Fallback: only decompress PNG or JPEG image entries inside the archive and pick the largest
  const imageEntries = await extractZipArchive(bytes, (name) => {
    const p = normalizeZipEntryPath(name);
    return p.endsWith('.png') || p.endsWith('.jpg') || p.endsWith('.jpeg');
  });

  let largest: { data: Uint8Array; mime: string } | null = null;
  for (const entry of imageEntries) {
    if (entry.data.byteLength === 0) continue;
    const p = normalizeZipEntryPath(entry.name);
    const isPng = p.endsWith('.png');
    if (!largest || entry.data.byteLength > largest.data.byteLength) {
      largest = {
        data: entry.data,
        mime: isPng ? 'image/png' : 'image/jpeg',
      };
    }
  }

  if (largest) {
    const copy = new Uint8Array(largest.data.byteLength);
    copy.set(largest.data);
    return new Blob([copy], { type: largest.mime });
  }

  throw new Error(`No flattened preview image was found inside this .${format} file.`);
}

interface PsdLayerLike {
  hidden?: boolean;
  opacity?: number;
  left?: number;
  top?: number;
  canvas?: HTMLCanvasElement;
  children?: PsdLayerLike[];
}

function compositePsdLayers(
  ctx: CanvasRenderingContext2D,
  layers: PsdLayerLike[],
  scale: number,
): void {
  for (const layer of layers) {
    if (layer.hidden) continue;
    const layerAlpha = typeof layer.opacity === 'number' ? Math.max(0, Math.min(1, layer.opacity)) : 1;
    if (layerAlpha <= 0) continue;
    if (layer.children && layer.children.length > 0) {
      ctx.save();
      ctx.globalAlpha *= layerAlpha;
      compositePsdLayers(ctx, layer.children, scale);
      ctx.restore();
    } else if (layer.canvas && layer.canvas.width > 0 && layer.canvas.height > 0) {
      ctx.save();
      ctx.globalAlpha *= layerAlpha;
      const dx = (layer.left ?? 0) * scale;
      const dy = (layer.top ?? 0) * scale;
      const dw = layer.canvas.width * scale;
      const dh = layer.canvas.height * scale;
      if (scale === 1) {
        ctx.drawImage(layer.canvas, dx, dy);
      } else {
        ctx.drawImage(layer.canvas, dx, dy, dw, dh);
      }
      ctx.restore();
    }
  }
}

function releasePsdLayerCanvases(layers?: PsdLayerLike[]): void {
  if (!layers) return;
  for (const layer of layers) {
    if (layer.canvas) {
      layer.canvas.width = 0;
      layer.canvas.height = 0;
    }
    if (layer.children) {
      releasePsdLayerCanvases(layer.children);
    }
  }
}

function isUniformOrEmptyCanvas(canvas: HTMLCanvasElement): boolean {
  if (canvas.width <= 0 || canvas.height <= 0) return true;
  // Probe a small downscaled copy for huge canvases so we never allocate a 100 MB ImageData buffer
  let probe: HTMLCanvasElement = canvas;
  let temporaryProbe = false;
  if (Math.max(canvas.width, canvas.height) > 256) {
    const scale = 128 / Math.max(canvas.width, canvas.height);
    const pw = Math.max(1, Math.round(canvas.width * scale));
    const ph = Math.max(1, Math.round(canvas.height * scale));
    const p = document.createElement('canvas');
    p.width = pw;
    p.height = ph;
    const pCtx = p.getContext('2d', { willReadFrequently: true });
    if (pCtx) {
      pCtx.drawImage(canvas, 0, 0, pw, ph);
      probe = p;
      temporaryProbe = true;
    }
  }
  try {
    const ctx = probe.getContext('2d', { willReadFrequently: true });
    if (!ctx) return true;
    const { data } = ctx.getImageData(0, 0, probe.width, probe.height);
    if (data.length < 4) return true;
    const r0 = data[0];
    const g0 = data[1];
    const b0 = data[2];
    const a0 = data[3];
    for (let i = 4; i < data.length; i += 4) {
      if (
        data[i] !== r0 ||
        data[i + 1] !== g0 ||
        data[i + 2] !== b0 ||
        data[i + 3] !== a0
      ) {
        return false;
      }
    }
    return true;
  } finally {
    if (temporaryProbe) {
      probe.width = 0;
      probe.height = 0;
    }
  }
}

/**
 * Decodes a Photoshop `.psd` file into a white-backed canvas using `ag-psd` (loaded lazily).
 * Caps output dimensions at 1600px to keep iPad RAM low, uses the flattened composite image
 * when present and non-blank, or composites visible layers as a fallback.
 */
export async function decodePsdToCanvas(bytes: Uint8Array): Promise<HTMLCanvasElement> {
  const { initializeCanvas, readPsd } = await import('ag-psd');
  if (typeof document !== 'undefined') {
    initializeCanvas((w, h) => {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      return c;
    });
  }
  const psd = readPsd(bytes, { skipThumbnail: true });
  try {
    const srcW = Math.max(1, Math.round(psd.width || psd.canvas?.width || 0));
    const srcH = Math.max(1, Math.round(psd.height || psd.canvas?.height || 0));
    if (srcW <= 0 || srcH <= 0) {
      throw new Error('Could not read dimensions from this PSD file.');
    }

    const maxSrc = Math.max(srcW, srcH);
    const scale = maxSrc > PSD_TARGET_MAX_DIM_PX ? PSD_TARGET_MAX_DIM_PX / maxSrc : 1;
    const outW = Math.max(1, Math.round(srcW * scale));
    const outH = Math.max(1, Math.round(srcH * scale));

    const out = document.createElement('canvas');
    out.width = outW;
    out.height = outH;
    const ctx = out.getContext('2d');
    if (!ctx) throw new Error('2D canvas context unavailable');

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, outW, outH);

    const hasChildren = Boolean(psd.children && psd.children.length > 0);
    if (
      psd.canvas &&
      psd.canvas.width > 0 &&
      psd.canvas.height > 0 &&
      (!hasChildren || !isUniformOrEmptyCanvas(psd.canvas))
    ) {
      ctx.drawImage(psd.canvas, 0, 0, outW, outH);
      return out;
    }

    if (hasChildren) {
      compositePsdLayers(ctx, psd.children as PsdLayerLike[], scale);
      return out;
    }

    throw new Error('This PSD file has no readable composite image or visible pixel layers.');
  } finally {
    if (psd.canvas) {
      psd.canvas.width = 0;
      psd.canvas.height = 0;
    }
    releasePsdLayerCanvases(psd.children as PsdLayerLike[] | undefined);
  }
}

let pdfWorkerConfigured = false;

function shouldUseInProcessPdfWorker(): boolean {
  if (typeof window === 'undefined' || typeof Worker === 'undefined') {
    return true;
  }
  const proto = window.location?.protocol ?? '';
  // Capacitor iOS/Android WebViews (capacitor://, app://, file://) stall on ES module Workers
  return proto !== 'http:' && proto !== 'https:';
}

async function loadPdfJs() {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  if (!pdfWorkerConfigured) {
    if (shouldUseInProcessPdfWorker()) {
      try {
        const workerMod = await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs');
        (globalThis as unknown as { pdfjsWorker?: unknown }).pdfjsWorker = workerMod;
      } catch {
        // Fall through to workerSrc fallback below
      }
    } else {
      try {
        const workerUrlMod = await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url');
        if (workerUrlMod.default) {
          pdfjs.GlobalWorkerOptions.workerSrc = workerUrlMod.default;
        }
      } catch {
        try {
          const workerMod = await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs');
          (globalThis as unknown as { pdfjsWorker?: unknown }).pdfjsWorker = workerMod;
        } catch {
          // Ignore fallback load failure
        }
      }
    }
    pdfWorkerConfigured = true;
  }
  return pdfjs;
}

export interface RenderedPdfPage {
  pageNumber: number;
  totalPages: number;
  canvas: HTMLCanvasElement;
}

export function formatPdfPageSheetTitle(
  baseTitle: string,
  pageNumber: number,
  totalPages: number,
): string {
  const clean = baseTitle.trim() || 'Untitled Page';
  return totalPages > 1 ? `${clean} (Page ${pageNumber})` : clean;
}

/**
 * Streams rendered PDF pages one by one and releases each temporary canvas immediately
 * after `onPage` finishes, keeping memory usage low for multi-page coloring book PDFs on iPad.
 */
export async function forEachRenderedPdfPage(
  bytes: Uint8Array,
  onPage: (page: RenderedPdfPage) => Promise<void>,
  options?: {
    maxPages?: number;
    onDocumentReady?: (totalPages: number) => void;
    onPageStart?: (pageNumber: number, totalPages: number) => void;
    signal?: AbortSignal;
  },
): Promise<number> {
  if (options?.signal?.aborted) {
    throw makeAbortError();
  }
  const pdfjs = await raceWithTimeoutAndAbort(
    loadPdfJs(),
    PDF_OPEN_TIMEOUT_MS,
    'Timed out loading PDF reader.',
    options?.signal,
  );
  const dataCopy = new Uint8Array(bytes.byteLength);
  dataCopy.set(bytes);

  const loadingTask = pdfjs.getDocument({
    data: dataCopy,
    useSystemFonts: true,
  });

  const doc = await raceWithTimeoutAndAbort(
    loadingTask.promise,
    PDF_OPEN_TIMEOUT_MS,
    'Timed out opening PDF document.',
    options?.signal,
    () => {
      void loadingTask.destroy().catch(() => {});
    },
  );
  try {
    const maxPages = Math.max(1, options?.maxPages ?? MAX_PDF_IMPORT_PAGES);
    const pageCount = Math.min(doc.numPages, maxPages);
    options?.onDocumentReady?.(pageCount);

    for (let pageNumber = 1; pageNumber <= pageCount; pageNumber++) {
      if (options?.signal?.aborted) {
        throw makeAbortError();
      }
      options?.onPageStart?.(pageNumber, pageCount);
      const page = await raceWithTimeoutAndAbort(
        doc.getPage(pageNumber),
        PDF_PAGE_TIMEOUT_MS,
        `Timed out reading PDF page ${pageNumber}.`,
        options?.signal,
      );
      const canvas = document.createElement('canvas');
      try {
        const baseViewport = page.getViewport({ scale: 1 });
        const maxSide = Math.max(1, baseViewport.width, baseViewport.height);
        const scale = Math.min(3, Math.max(1, PDF_TARGET_MAX_DIM_PX / maxSide));
        const viewport = page.getViewport({ scale });

        canvas.width = Math.max(1, Math.round(viewport.width));
        canvas.height = Math.max(1, Math.round(viewport.height));
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('2D canvas context unavailable');

        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        const renderTask = page.render({ canvas, canvasContext: ctx, viewport });
        await raceWithTimeoutAndAbort(
          renderTask.promise,
          PDF_PAGE_TIMEOUT_MS,
          `Timed out rendering PDF page ${pageNumber}.`,
          options?.signal,
          () => {
            try {
              renderTask.cancel();
            } catch {
              // Ignore cancel errors
            }
          },
        );
        if (options?.signal?.aborted) {
          throw makeAbortError();
        }
        await onPage({ pageNumber, totalPages: pageCount, canvas });
      } finally {
        canvas.width = 0;
        canvas.height = 0;
        page.cleanup();
      }
    }

    return pageCount;
  } finally {
    await doc.cleanup().catch(() => {});
    await loadingTask.destroy().catch(() => {});
  }
}

/**
 * Rasterizes one or more pages of a PDF (or PDF-compatible `.ai` file) onto white-backed
 * canvases via `pdfjs-dist` (loaded lazily on demand).
 */
export async function renderPdfPagesToCanvases(
  bytes: Uint8Array,
  options?: {
    maxPages?: number;
    onPageStart?: (pageNumber: number, totalPages: number) => void;
    signal?: AbortSignal;
  },
): Promise<RenderedPdfPage[]> {
  if (options?.signal?.aborted) {
    throw makeAbortError();
  }
  const pdfjs = await raceWithTimeoutAndAbort(
    loadPdfJs(),
    PDF_OPEN_TIMEOUT_MS,
    'Timed out loading PDF reader.',
    options?.signal,
  );
  const dataCopy = new Uint8Array(bytes.byteLength);
  dataCopy.set(bytes);

  const loadingTask = pdfjs.getDocument({
    data: dataCopy,
    useSystemFonts: true,
  });

  const doc = await raceWithTimeoutAndAbort(
    loadingTask.promise,
    PDF_OPEN_TIMEOUT_MS,
    'Timed out opening PDF document.',
    options?.signal,
    () => {
      void loadingTask.destroy().catch(() => {});
    },
  );
  try {
    const maxPages = Math.max(1, options?.maxPages ?? MAX_PDF_IMPORT_PAGES);
    const pageCount = Math.min(doc.numPages, maxPages);
    const rendered: RenderedPdfPage[] = [];

    for (let pageNumber = 1; pageNumber <= pageCount; pageNumber++) {
      if (options?.signal?.aborted) {
        throw makeAbortError();
      }
      options?.onPageStart?.(pageNumber, pageCount);
      const page = await raceWithTimeoutAndAbort(
        doc.getPage(pageNumber),
        PDF_PAGE_TIMEOUT_MS,
        `Timed out reading PDF page ${pageNumber}.`,
        options?.signal,
      );
      try {
        const baseViewport = page.getViewport({ scale: 1 });
        const maxSide = Math.max(1, baseViewport.width, baseViewport.height);
        const scale = Math.min(3, Math.max(1, PDF_TARGET_MAX_DIM_PX / maxSide));
        const viewport = page.getViewport({ scale });

        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(viewport.width));
        canvas.height = Math.max(1, Math.round(viewport.height));
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('2D canvas context unavailable');

        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        const renderTask = page.render({ canvas, canvasContext: ctx, viewport });
        await raceWithTimeoutAndAbort(
          renderTask.promise,
          PDF_PAGE_TIMEOUT_MS,
          `Timed out rendering PDF page ${pageNumber}.`,
          options?.signal,
          () => {
            try {
              renderTask.cancel();
            } catch {
              // Ignore cancel errors
            }
          },
        );
        rendered.push({ pageNumber, totalPages: pageCount, canvas });
      } finally {
        page.cleanup();
      }
    }

    return rendered;
  } finally {
    await doc.cleanup().catch(() => {});
    await loadingTask.destroy().catch(() => {});
  }
}

/**
 * Decodes a HEIC/HEIF photo into a PNG Blob on browsers without native HEIC support
 * (e.g. desktop Chrome/Firefox) using `heic-to` (loaded lazily on demand).
 */
export async function decodeHeicToPngBlob(
  file: Blob,
  signal?: AbortSignal,
): Promise<Blob> {
  if (signal?.aborted) throw makeAbortError();
  const { heicTo } = await raceWithTimeoutAndAbort(
    import('heic-to'),
    HEIC_DECODE_TIMEOUT_MS,
    'Timed out loading HEIC decoder.',
    signal,
  );
  const blob = await raceWithTimeoutAndAbort(
    heicTo({ blob: file, type: 'image/png' }),
    HEIC_DECODE_TIMEOUT_MS,
    'Timed out decoding HEIC image.',
    signal,
  );
  if (!blob || blob.size === 0) {
    throw new Error('Could not decode this HEIC image.');
  }
  return blob;
}

function readBlobWithFileReader(
  blob: Blob,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  if (signal?.aborted) return Promise.reject(makeAbortError());
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    let settled = false;
    const finish = (cb: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      cb();
    };
    const cancelReader = () => {
      try {
        reader.abort();
      } catch {
        // Ignore abort errors
      }
    };
    const onAbort = () => {
      cancelReader();
      finish(() => reject(makeAbortError()));
    };
    const timer = setTimeout(() => {
      cancelReader();
      finish(() => reject(new Error('Timed out reading file from storage. Check your connection and try again.')));
    }, timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    reader.onload = () => {
      const result = reader.result;
      if (result instanceof ArrayBuffer) {
        finish(() => resolve(new Uint8Array(result)));
      } else {
        finish(() => reject(new Error('Could not read file bytes.')));
      }
    };
    reader.onerror = () => {
      finish(() => reject(new Error('Could not read file from storage.')));
    };
    reader.readAsArrayBuffer(blob);
  });
}

/**
 * Reads a File/Blob into an in-memory Uint8Array ONCE with a hard timeout and immediate
 * AbortSignal cancellation. Crucial on iOS/iPadOS WKWebView where cloud File Providers
 * (Google Drive, Dropbox, OneDrive) can stall indefinitely or drop handles on repeated reads.
 */
export async function readBlobBytes(
  file: Blob,
  options?: { timeoutMs?: number; signal?: AbortSignal },
): Promise<Uint8Array> {
  const timeoutMs = options?.timeoutMs ?? FILE_READ_TIMEOUT_MS;
  const signal = options?.signal;
  if (signal?.aborted) throw makeAbortError();

  if (typeof file.arrayBuffer === 'function') {
    try {
      const ab = await raceWithTimeoutAndAbort(
        file.arrayBuffer(),
        timeoutMs,
        'Timed out reading file from storage. Check your connection and try again.',
        signal,
      );
      return new Uint8Array(ab);
    } catch (err) {
      if (err instanceof Error && (err.name === 'AbortError' || err.message.startsWith('Timed out'))) {
        throw err;
      }
      if (typeof FileReader !== 'undefined') {
        return readBlobWithFileReader(file, timeoutMs, signal);
      }
      throw err;
    }
  }

  return readBlobWithFileReader(file, timeoutMs, signal);
}

/**
 * Reads the first `maxBytes` of a File/Blob safely for magic-byte sniffing.
 */
export async function readFileHeaderBytes(
  file: Blob,
  maxBytes = 64,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  const slice = file.slice(0, Math.min(file.size, maxBytes));
  return readBlobBytes(slice, { timeoutMs: FILE_READ_TIMEOUT_MS, signal });
}
