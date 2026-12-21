import { create } from '@bufbuild/protobuf';
import { SavedArtworkSchema, type SavedArtwork } from '../gen/coloring/v1/artwork_pb';
import type { ColoringCanvasHandle } from '../components/ColoringCanvas';
import type { ExportFormat, SheetExportFormat } from '../components/ExportFormatPopover';
import { renderArtworkPreviewCanvas } from './artworkEngine';
import { CUSTOM_TEMPLATES_BACKUP_FILENAME } from './backupImport';
import { translate, translatePlural } from './i18n';
import { customSheetToColoringSheet, type CustomCategory } from './customPacks';
import { prepareLineArt, resolveLineArtCacheSpec, resolveSheetLayer } from './lineArt';
import {
  isCompiledSheetUrl,
  isNonEmptySheetLayer,
  renderSheetLayerToSvg,
} from './sheetLayer';
import {
  shareFileIfSupported,
  sharePngIfSupported,
  type PopoverAnchor,
} from './nativeBridge';
import {
  dataUrlToUint8Array,
  embedArtworkInPng,
  stripArtworkFromPng,
} from './pngArtwork';
import {
  exportStoredBookZipNatively,
  isNativePngStorageAvailable,
  readStoredPngByFilename,
  shareStoredPngNatively,
} from './pngStore';
import {
  backfillArtworkBaseSheet,
  backfillArtworkBaseSvg,
  needsBaseSheetBackfill,
  needsBaseSvgBackfill,
  saveArtworkPngFile,
  type SavedArtworkListItem,
} from './storage';
import {
  buildProtoToolState,
  isProtoToolStateEqual,
  type StoredStudioToolState,
} from './studioPrefs';
import { exportArtworkToSvg, exportLineArtToSvg } from './svgExport';
import { createZipArchive, type ZipEntry } from './zipArchive';
import { getSheetById, isBlankSheetId, type ColoringSheet } from '../types/sheets';

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Keep object URL alive for 60s so iPadOS Safari's download confirmation dialog never races revocation
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function slugifyExportFilename(text: string | undefined, fallback: string): string {
  return (
    (text || fallback)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || fallback
  );
}

async function deliverExportedBlob(options: {
  blob: Blob;
  filename: string;
  title: string;
  anchor?: PopoverAnchor;
  isPng?: boolean;
  fallbackToast: string;
  onToast: (message: string) => void;
}): Promise<void> {
  const { blob, filename, title, anchor, isPng = false, fallbackToast, onToast } = options;
  const shareResult = isPng
    ? await sharePngIfSupported(blob, filename, title, anchor)
    : await shareFileIfSupported(blob, filename, title, anchor);
  if (shareResult === 'shared' || shareResult === 'cancelled') {
    return;
  }
  downloadBlob(blob, filename);
  onToast(fallbackToast);
}

export async function exportCanvasArtwork(options: {
  canvas: ColoringCanvasHandle | null;
  artwork: SavedArtwork;
  isBlankPage: boolean;
  traceMode: boolean;
  hideTraceGuide: boolean;
  anchor?: PopoverAnchor;
  format: ExportFormat;
  currentTool: StoredStudioToolState;
  attachBaseSvgForPersistence: (art: SavedArtwork) => Promise<SavedArtwork>;
  onToast: (message: string) => void;
}): Promise<void> {
  const {
    canvas,
    artwork,
    isBlankPage,
    traceMode,
    hideTraceGuide,
    anchor,
    format,
    currentTool,
    attachBaseSvgForPersistence,
    onToast,
  } = options;

  const suffix = isBlankPage
    ? 'drawing'
    : traceMode
      ? hideTraceGuide
        ? 'my-drawing'
        : 'traced'
      : 'colored';
  const shareTitle = artwork.sheetTitle || 'Color Me Something';

  if (format === 'svg') {
    const svgText = canvas?.exportSvgString();
    if (!svgText) return;
    const filename = `${artwork.sheetId}-${suffix}.svg`;
    const svgBlob = new Blob([svgText], { type: 'image/svg+xml' });
    await deliverExportedBlob({
      blob: svgBlob,
      filename,
      title: shareTitle,
      anchor,
      fallbackToast: translate('toasts.savedVectorSvg'),
      onToast,
    });
    return;
  }

  const filename = `${artwork.sheetId}-${suffix}.png`;

  if (format === 'png-plain') {
    let plainBlob = await canvas?.exportPngBlob({ hideTraceGuide });
    if (!plainBlob) {
      const dataUrl = canvas?.exportPngDataUrl({ hideTraceGuide });
      if (!dataUrl) return;
      plainBlob = new Blob([new Uint8Array(dataUrlToUint8Array(dataUrl))], {
        type: 'image/png',
      });
    }
    await deliverExportedBlob({
      blob: plainBlob,
      filename,
      title: shareTitle,
      anchor,
      isPng: true,
      fallbackToast: translate('toasts.savedPlainPng'),
      onToast,
    });
    return;
  }

  const effectiveTrace = isBlankPage ? false : traceMode;
  const artworkWithSettings =
    artwork.traceMode === effectiveTrace && isProtoToolStateEqual(artwork.toolState, currentTool)
      ? artwork
      : create(SavedArtworkSchema, {
          ...artwork,
          traceMode: effectiveTrace,
          toolState: buildProtoToolState(currentTool),
        });
  const artworkToEmbed = await attachBaseSvgForPersistence(artworkWithSettings);
  if (needsBaseSheetBackfill(artwork) && isNonEmptySheetLayer(artworkToEmbed.baseSheet)) {
    void backfillArtworkBaseSheet(artwork.id, artworkToEmbed.baseSheet).catch(() => {
      // Ignore background backfill errors gracefully
    });
  } else if (needsBaseSvgBackfill(artwork) && artworkToEmbed.customSheetSvg) {
    void backfillArtworkBaseSvg(artwork.id, artworkToEmbed.customSheetSvg).catch(() => {
      // Ignore background backfill errors gracefully
    });
  }

  let finalBlob: Blob | null = null;
  let embeddedBytes: Uint8Array | null = null;
  const rawBlob = await canvas?.exportPngBlob({ hideTraceGuide });
  if (rawBlob) {
    try {
      const rawBytes = new Uint8Array(await rawBlob.arrayBuffer());
      embeddedBytes = await embedArtworkInPng(rawBytes, artworkToEmbed);
      finalBlob = new Blob([new Uint8Array(embeddedBytes)], { type: 'image/png' });
    } catch {
      finalBlob = rawBlob;
    }
  } else {
    const dataUrl = canvas?.exportPngDataUrl({ hideTraceGuide });
    if (!dataUrl) return;
    const rawBytes = dataUrlToUint8Array(dataUrl);
    try {
      embeddedBytes = await embedArtworkInPng(rawBytes, artworkToEmbed);
      finalBlob = new Blob([new Uint8Array(embeddedBytes)], { type: 'image/png' });
    } catch {
      finalBlob = new Blob([new Uint8Array(rawBytes)], { type: 'image/png' });
    }
  }

  // Keep canonical stored PNG fresh when exporting the standard representation
  const isCanonicalExport = !traceMode || hideTraceGuide;
  if (embeddedBytes && isCanonicalExport && artworkToEmbed.operations.length > 0) {
    try {
      const stored = await saveArtworkPngFile(artworkToEmbed, embeddedBytes);
      if (isNativePngStorageAvailable()) {
        const nativeResult = await shareStoredPngNatively(stored.filename, filename, anchor);
        if (nativeResult === 'shared' || nativeResult === 'cancelled') {
          return;
        }
      }
    } catch {
      // Fall through to standard share/download path
    }
  }

  await deliverExportedBlob({
    blob: finalBlob,
    filename,
    title: shareTitle,
    anchor,
    isPng: true,
    fallbackToast:
      isBlankPage || hideTraceGuide
        ? translate('toasts.savedDrawing')
        : translate('toasts.savedPicture'),
    onToast,
  });
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + chunk, bytes.length)));
  }
  return btoa(binary);
}

/**
 * Local-dev helper: renders the current artwork into an editable Color Me Something PNG
 * (with embedded `squirrel-coloring-v1` metadata) plus a 240px WebP thumbnail matching
 * `scripts/generate-sheet-thumbs.mjs` so Dev Lab can persist hand-colored previews straight to disk.
 */
export async function buildEditableArtworkPngAndThumb(options: {
  canvas: ColoringCanvasHandle | null;
  artwork: SavedArtwork;
  currentTool: StoredStudioToolState;
  attachBaseSvgForPersistence: (art: SavedArtwork) => Promise<SavedArtwork>;
}): Promise<{ pngBase64: string; thumbWebpBase64: string } | null> {
  const { canvas, artwork, currentTool, attachBaseSvgForPersistence } = options;
  if (!canvas) return null;

  const rawBlob = await canvas.exportPngBlob({ hideTraceGuide: false });
  if (!rawBlob) return null;
  const rawBytes = new Uint8Array(await rawBlob.arrayBuffer());

  const artworkWithSettings = create(SavedArtworkSchema, {
    ...artwork,
    traceMode: false,
    toolState: buildProtoToolState(currentTool),
  });
  const artworkToEmbed = await attachBaseSvgForPersistence(artworkWithSettings);
  const embeddedBytes = await embedArtworkInPng(rawBytes, artworkToEmbed).catch(() => rawBytes);
  const pngBase64 = uint8ArrayToBase64(embeddedBytes);

  // Build 240px WebP preview matching scripts/generate-sheet-thumbs.mjs (MAX_DIM=240, q=0.72)
  let thumbWebpBase64 = '';
  const objectUrl = URL.createObjectURL(rawBlob);
  try {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Failed to decode artwork PNG for thumbnail'));
      img.src = objectUrl;
    });
    const natW = img.naturalWidth || 1024;
    const natH = img.naturalHeight || 1024;
    const scale = 240 / Math.max(natW, natH);
    const outW = Math.max(1, Math.round(natW * scale));
    const outH = Math.max(1, Math.round(natH * scale));
    const thumbCanvas = document.createElement('canvas');
    thumbCanvas.width = outW;
    thumbCanvas.height = outH;
    const ctx = thumbCanvas.getContext('2d', { alpha: false });
    if (ctx) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, outW, outH);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, outW, outH);
      const webpBlob = await new Promise<Blob | null>((resolve) =>
        thumbCanvas.toBlob(resolve, 'image/webp', 0.72),
      );
      if (webpBlob) {
        thumbWebpBase64 = uint8ArrayToBase64(new Uint8Array(await webpBlob.arrayBuffer()));
      }
    }
    thumbCanvas.width = 0;
    thumbCanvas.height = 0;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }

  return { pngBase64, thumbWebpBase64 };
}

export async function exportSheetDownload(options: {
  sheet: ColoringSheet;
  anchor?: PopoverAnchor;
  format: SheetExportFormat;
  onToast: (message: string) => void;
}): Promise<void> {
  const { sheet, anchor, format, onToast } = options;
  try {
    const slug = slugifyExportFilename(sheet.title || sheet.id, 'coloring-page');

    if (format === 'original') {
      let blob: Blob | null = null;
      let ext = 'svg';

      if (isNonEmptySheetLayer(sheet.baseSheet)) {
        const svgText = renderSheetLayerToSvg(sheet.baseSheet, { includeWhiteBackground: true });
        blob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
        ext = 'svg';
      } else if (sheet.inlineSvg && (!sheet.svgUrl || sheet.svgUrl.startsWith('data:'))) {
        blob = new Blob([sheet.inlineSvg], { type: 'image/svg+xml;charset=utf-8' });
        ext = 'svg';
      } else if (sheet.svgUrl && isCompiledSheetUrl(sheet.svgUrl)) {
        const layer = await resolveSheetLayer(sheet.svgUrl);
        const svgText = renderSheetLayerToSvg(layer, { includeWhiteBackground: true });
        blob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
        ext = 'svg';
      } else if (sheet.svgUrl) {
        const urlPath = sheet.svgUrl.split('?')[0].split('#')[0].toLowerCase();
        const extMatch = urlPath.match(/\.(svg|png|jpe?g|webp)$/);
        if (extMatch) {
          ext = extMatch[1] === 'jpeg' ? 'jpg' : extMatch[1];
        }
        const res = await fetch(sheet.svgUrl);
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const rawBlob = await res.blob();
        const mimeFromRes = (rawBlob.type || res.headers.get('content-type') || '')
          .split(';')[0]
          .trim()
          .toLowerCase();
        if (!extMatch) {
          if (mimeFromRes.includes('svg')) ext = 'svg';
          else if (mimeFromRes.includes('png')) ext = 'png';
          else if (mimeFromRes.includes('jpeg') || mimeFromRes.includes('jpg')) ext = 'jpg';
          else if (mimeFromRes.includes('webp')) ext = 'webp';
        }
        const resolvedMime =
          mimeFromRes && mimeFromRes !== 'application/octet-stream'
            ? mimeFromRes
            : ext === 'svg'
              ? 'image/svg+xml'
              : ext === 'png'
                ? 'image/png'
                : ext === 'jpg'
                  ? 'image/jpeg'
                  : 'image/webp';
        blob =
          rawBlob.type === resolvedMime
            ? rawBlob
            : new Blob([rawBlob], { type: resolvedMime });
      }

      if (!blob) {
        throw new Error('No source file available');
      }

      await deliverExportedBlob({
        blob,
        filename: `${slug}.${ext}`,
        title: sheet.title,
        anchor,
        fallbackToast: translate('toasts.savedTitle', { title: sheet.title }),
        onToast,
      });
      return;
    }

    const spec = resolveLineArtCacheSpec({
      sheetId: sheet.id,
      sheetBaseSheet: sheet.baseSheet,
      sheetSvgUrl: sheet.svgUrl,
      sheetInlineSvg: sheet.inlineSvg,
      cropPreset: sheet.cropPreset,
    });
    const prepared = await prepareLineArt(spec.cacheKey, spec.source);

    if (format === 'lineart-svg') {
      const svgText = exportLineArtToSvg(prepared);
      const svgBlob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
      await deliverExportedBlob({
        blob: svgBlob,
        filename: `${slug}-lineart.svg`,
        title: sheet.title,
        anchor,
        fallbackToast: translate('toasts.savedLineArtSvg', { title: sheet.title }),
        onToast,
      });
      return;
    }

    const canvas = renderArtworkPreviewCanvas(prepared, [], 0, 1600, false);
    let blob: Blob | null = null;
    try {
      blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob((b) => resolve(b), 'image/png'),
      );
      if (!blob) {
        const bytes = dataUrlToUint8Array(canvas.toDataURL('image/png'));
        blob = new Blob([new Uint8Array(bytes)], { type: 'image/png' });
      }
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
    await deliverExportedBlob({
      blob,
      filename: `${slug}-lineart.png`,
      title: sheet.title,
      anchor,
      isPng: true,
      fallbackToast: translate('toasts.savedLineArtPng', { title: sheet.title }),
      onToast,
    });
  } catch {
    onToast(translate('toasts.couldNotDownload', { title: sheet.title }));
  }
}

export async function exportSavedArtworkDownload(options: {
  item: SavedArtworkListItem;
  anchor?: PopoverAnchor;
  format: ExportFormat;
  customCategories: CustomCategory[];
  renderArtworkToEmbeddedPngBytes: (
    art: SavedArtwork,
    categories?: CustomCategory[],
  ) => Promise<{ artwork: SavedArtwork; pngBytes: Uint8Array }>;
  onToast: (message: string) => void;
}): Promise<void> {
  const {
    item,
    anchor,
    format,
    customCategories,
    renderArtworkToEmbeddedPngBytes,
    onToast,
  } = options;
  const title = item.artwork.sheetTitle || 'drawing';
  try {
    const slug = slugifyExportFilename(item.artwork.sheetTitle || item.artwork.sheetId, 'drawing');

    if (format === 'svg') {
      const isBlank =
        !isNonEmptySheetLayer(item.artwork.baseSheet) &&
        !item.artwork.customSheetSvg &&
        isBlankSheetId(item.artwork.sheetId);
      let sheet = getSheetById(item.artwork.sheetId);
      if (!sheet) {
        for (const cat of customCategories) {
          const customSheet = cat.sheets.find((s) => s.id === item.artwork.sheetId);
          if (customSheet) {
            sheet = customSheetToColoringSheet(cat, customSheet);
            break;
          }
        }
      }
      const spec = resolveLineArtCacheSpec({
        sheetId: item.artwork.sheetId,
        baseSheet: item.artwork.baseSheet,
        sheetBaseSheet: sheet?.baseSheet,
        customSheetSvg: item.artwork.customSheetSvg,
        sheetSvgUrl: sheet?.svgUrl,
        sheetInlineSvg: sheet?.inlineSvg,
        cropPreset: sheet?.cropPreset,
        traceMode: item.artwork.traceMode,
      });
      const prepared = await prepareLineArt(spec.cacheKey, spec.source);
      const svgText = exportArtworkToSvg(
        prepared,
        item.artwork.operations,
        item.artwork.cursor,
        {
          traceMode: !isBlank && item.artwork.traceMode,
        },
      );
      const svgBlob = new Blob([svgText], { type: 'image/svg+xml' });
      await deliverExportedBlob({
        blob: svgBlob,
        filename: `${slug}.svg`,
        title,
        anchor,
        fallbackToast: translate('toasts.savedTitleAsSvg', { title }),
        onToast,
      });
      return;
    }

    const filename = `${slug}.png`;

    if (format === 'png-plain') {
      let rawPngBytes: Uint8Array | null = null;
      if (!item.needsPngSync && item.pngFilename && !needsBaseSheetBackfill(item.artwork)) {
        rawPngBytes = await readStoredPngByFilename(item.pngFilename);
      }
      if (!rawPngBytes) {
        const { pngBytes } = await renderArtworkToEmbeddedPngBytes(
          item.artwork,
          customCategories,
        );
        rawPngBytes = pngBytes;
      }
      const plainBytes = stripArtworkFromPng(rawPngBytes);
      const blob = new Blob([new Uint8Array(plainBytes)], { type: 'image/png' });
      await deliverExportedBlob({
        blob,
        filename,
        title,
        anchor,
        isPng: true,
        fallbackToast: translate('toasts.savedPlainPngTitle', { title }),
        onToast,
      });
      return;
    }

    if (!item.needsPngSync && item.pngFilename && !needsBaseSheetBackfill(item.artwork)) {
      if (isNativePngStorageAvailable()) {
        const nativeResult = await shareStoredPngNatively(item.pngFilename, filename, anchor);
        if (nativeResult === 'shared' || nativeResult === 'cancelled') {
          return;
        }
      }
      const storedBytes = await readStoredPngByFilename(item.pngFilename);
      if (storedBytes) {
        const blob = new Blob([new Uint8Array(storedBytes)], { type: 'image/png' });
        await deliverExportedBlob({
          blob,
          filename,
          title,
          anchor,
          isPng: true,
          fallbackToast: translate('toasts.savedTitle', { title }),
          onToast,
        });
        return;
      }
    }

    const { artwork: enriched, pngBytes } = await renderArtworkToEmbeddedPngBytes(
      item.artwork,
      customCategories,
    );
    const stored = await saveArtworkPngFile(enriched, pngBytes);
    if (isNativePngStorageAvailable()) {
      const nativeResult = await shareStoredPngNatively(stored.filename, filename, anchor);
      if (nativeResult === 'shared' || nativeResult === 'cancelled') {
        return;
      }
    }
    const blob = new Blob([new Uint8Array(pngBytes)], { type: 'image/png' });
    await deliverExportedBlob({
      blob,
      filename,
      title,
      anchor,
      isPng: true,
      fallbackToast: translate('toasts.savedTitle', { title }),
      onToast,
    });
  } catch {
    onToast(translate('toasts.couldNotDownload', { title }));
  }
}

export { CUSTOM_TEMPLATES_BACKUP_FILENAME };

export async function exportArtworkArchiveZip(options: {
  sourceItems: SavedArtworkListItem[];
  customCategories?: readonly CustomCategory[];
  anchor?: PopoverAnchor;
  renderArtworkToEmbeddedPngBytes: (
    art: SavedArtwork,
    categories?: CustomCategory[],
  ) => Promise<{ artwork: SavedArtwork; pngBytes: Uint8Array }>;
  onRefreshSavedList: () => Promise<SavedArtworkListItem[]>;
  onToast: (message: string) => void;
}): Promise<void> {
  const {
    sourceItems,
    customCategories = [],
    anchor,
    renderArtworkToEmbeddedPngBytes,
    onRefreshSavedList,
    onToast,
  } = options;
  const exportableCategories = customCategories.filter((cat) => cat.sheets.length > 0);
  const templateCount = exportableCategories.reduce((sum, cat) => sum + cat.sheets.length, 0);
  if (sourceItems.length === 0 && templateCount === 0) return;

  const needsRenderCount = sourceItems.filter(
    (item) => item.needsPngSync || !item.pngFilename || needsBaseSheetBackfill(item.artwork),
  ).length;
  if (needsRenderCount > 0) {
    onToast(translatePlural('toasts.preparingZip', sourceItems.length));
  }

  const usedNames = new Set<string>();
  const makeUniqueFilename = (art: SavedArtwork): string => {
    const base = slugifyExportFilename(art.sheetTitle || art.sheetId, 'drawing');
    let candidate = `${base}.png`;
    let n = 2;
    while (usedNames.has(candidate)) {
      candidate = `${base}-${n}.png`;
      n += 1;
    }
    usedNames.add(candidate);
    return candidate;
  };

  try {
    const readyItems: Array<{
      artwork: SavedArtwork;
      storedFilename: string;
      archiveName: string;
      bytes?: Uint8Array;
    }> = [];
    let skippedCount = 0;

    for (const item of sourceItems) {
      try {
        if (!item.needsPngSync && item.pngFilename && !needsBaseSheetBackfill(item.artwork)) {
          readyItems.push({
            artwork: item.artwork,
            storedFilename: item.pngFilename,
            archiveName: makeUniqueFilename(item.artwork),
          });
          continue;
        }
        const { artwork: enriched, pngBytes } = await renderArtworkToEmbeddedPngBytes(
          item.artwork,
        );
        const stored = await saveArtworkPngFile(enriched, pngBytes);
        readyItems.push({
          artwork: enriched,
          storedFilename: stored.filename,
          archiveName: makeUniqueFilename(enriched),
          bytes: pngBytes,
        });
      } catch {
        // Skip any single broken/offline entry rather than failing the whole ZIP backup
        skippedCount += 1;
      }
    }

    if (readyItems.length === 0 && templateCount === 0) {
      onToast(translate('toasts.zipCreateFailed'));
      return;
    }

    if (needsRenderCount > 0) {
      void onRefreshSavedList();
    }

    // Native iOS/iPadOS & macOS: stream PNG files straight from Documents/ into a ZIP on disk
    // when there are no custom template categories to bundle alongside them.
    if (isNativePngStorageAvailable() && exportableCategories.length === 0 && readyItems.length > 0) {
      const nativeResult = await exportStoredBookZipNatively(
        readyItems.map((entry) => ({
          filename: entry.storedFilename,
          archiveName: entry.archiveName,
        })),
        'coloring-book.zip',
        anchor,
      );
      if (nativeResult === 'shared' || nativeResult === 'cancelled') {
        if (nativeResult === 'shared' && skippedCount > 0) {
          onToast(translate('toasts.zipExportedSkipped', { skipped: skippedCount }));
        }
        return;
      }
    }

    // Package already-rendered PNG bytes + optional custom-templates.json manifest
    const zipEntries: ZipEntry[] = [];
    for (const entry of readyItems) {
      const data = entry.bytes ?? (await readStoredPngByFilename(entry.storedFilename));
      if (!data || data.byteLength === 0) {
        skippedCount += 1;
        continue;
      }
      const updatedMs = Number(entry.artwork.updatedAtMs);
      zipEntries.push({
        name: entry.archiveName,
        data,
        modifiedAt:
          Number.isFinite(updatedMs) && updatedMs > 0 ? new Date(updatedMs) : new Date(),
      });
    }

    if (exportableCategories.length > 0) {
      const payload = JSON.stringify({
        version: 1,
        exportedAt: new Date().toISOString(),
        categories: exportableCategories,
      });
      zipEntries.push({
        name: CUSTOM_TEMPLATES_BACKUP_FILENAME,
        data: new TextEncoder().encode(payload),
        modifiedAt: new Date(),
      });
    }

    if (zipEntries.length === 0) {
      onToast(translate('toasts.zipCreateFailed'));
      return;
    }

    const zipBytes = createZipArchive(zipEntries);
    const zipBlob = new Blob([new Uint8Array(zipBytes)], { type: 'application/zip' });
    const drawingCount = readyItems.length;
    let fallbackToast: string;
    if (drawingCount > 0 && templateCount > 0) {
      fallbackToast =
        skippedCount > 0
          ? translate('toasts.zipSavedBackupBothSkipped', {
              drawings: drawingCount,
              templates: templateCount,
              skipped: skippedCount,
            })
          : translate('toasts.zipSavedBackupBoth', {
              drawings: drawingCount,
              templates: templateCount,
            });
    } else if (drawingCount > 0) {
      fallbackToast =
        skippedCount > 0
          ? translatePlural('toasts.zipSavedBackupDrawingsSkipped', drawingCount, {
              skipped: skippedCount,
            })
          : translatePlural('toasts.zipSavedBackupDrawings', drawingCount);
    } else {
      fallbackToast = translatePlural('toasts.zipSavedBackupTemplates', templateCount);
    }
    await deliverExportedBlob({
      blob: zipBlob,
      filename: 'coloring-book.zip',
      title: 'Color Me Something Book',
      anchor,
      fallbackToast,
      onToast,
    });
  } catch {
    onToast(translate('toasts.zipCreateFailed'));
  }
}
