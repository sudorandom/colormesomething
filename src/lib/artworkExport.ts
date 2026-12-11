import { create } from '@bufbuild/protobuf';
import { SavedArtworkSchema, type SavedArtwork } from '../gen/coloring/v1/artwork_pb';
import type { ColoringCanvasHandle } from '../components/ColoringCanvas';
import type { ExportFormat, SheetExportFormat } from '../components/ExportFormatPopover';
import { renderArtworkPreviewCanvas } from './artworkEngine';
import { customSheetToColoringSheet, type CustomCategory } from './customPacks';
import { prepareLineArt } from './lineArt';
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
  backfillArtworkBaseSvg,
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
      fallbackToast: 'Saved vector SVG',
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
      fallbackToast: 'Saved plain PNG',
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
  if (needsBaseSvgBackfill(artwork) && artworkToEmbed.customSheetSvg) {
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
    fallbackToast: isBlankPage || hideTraceGuide ? 'Saved drawing' : 'Saved picture',
    onToast,
  });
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

      if (sheet.inlineSvg && (!sheet.svgUrl || sheet.svgUrl.startsWith('data:'))) {
        blob = new Blob([sheet.inlineSvg], { type: 'image/svg+xml;charset=utf-8' });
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
        fallbackToast: `Saved "${sheet.title}"`,
        onToast,
      });
      return;
    }

    const prepared = await prepareLineArt(`sheet:${sheet.id}`, {
      svgUrl: sheet.inlineSvg ? undefined : sheet.svgUrl,
      inlineSvg: sheet.inlineSvg,
      cropPreset: sheet.cropPreset,
    });

    if (format === 'lineart-svg') {
      const svgText = exportLineArtToSvg(prepared);
      const svgBlob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
      await deliverExportedBlob({
        blob: svgBlob,
        filename: `${slug}-lineart.svg`,
        title: sheet.title,
        anchor,
        fallbackToast: `Saved "${sheet.title}" line art SVG`,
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
      fallbackToast: `Saved "${sheet.title}" line art PNG`,
      onToast,
    });
  } catch {
    onToast(`Could not download "${sheet.title}"`);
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
      const isBlank = !item.artwork.customSheetSvg && isBlankSheetId(item.artwork.sheetId);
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
      const cacheKey = item.artwork.customSheetSvg
        ? `export:${item.artwork.id}:${item.artwork.customSheetSvg.length}`
        : isBlank
          ? 'blank'
          : `sheet:${item.artwork.sheetId}`;
      const prepared = await prepareLineArt(cacheKey, {
        svgUrl: item.artwork.customSheetSvg ? undefined : sheet?.svgUrl,
        inlineSvg: item.artwork.customSheetSvg || sheet?.inlineSvg || undefined,
        blank: isBlank,
        cropPreset: sheet?.cropPreset,
      });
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
        fallbackToast: `Saved "${title}" as SVG`,
        onToast,
      });
      return;
    }

    const filename = `${slug}.png`;

    if (format === 'png-plain') {
      let rawPngBytes: Uint8Array | null = null;
      if (!item.needsPngSync && item.pngFilename) {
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
        fallbackToast: `Saved plain PNG for "${title}"`,
        onToast,
      });
      return;
    }

    if (!item.needsPngSync && item.pngFilename) {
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
          fallbackToast: `Saved "${title}"`,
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
      fallbackToast: `Saved "${title}"`,
      onToast,
    });
  } catch {
    onToast(`Could not download "${title}"`);
  }
}

export async function exportArtworkArchiveZip(options: {
  sourceItems: SavedArtworkListItem[];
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
    anchor,
    renderArtworkToEmbeddedPngBytes,
    onRefreshSavedList,
    onToast,
  } = options;
  if (sourceItems.length === 0) return;

  const needsRenderCount = sourceItems.filter(
    (item) => item.needsPngSync || !item.pngFilename,
  ).length;
  if (needsRenderCount > 0) {
    onToast(
      `Preparing ${sourceItems.length} PNG${sourceItems.length === 1 ? '' : 's'} for ZIP...`,
    );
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

    for (const item of sourceItems) {
      try {
        if (!item.needsPngSync && item.pngFilename) {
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
      }
    }

    if (readyItems.length === 0) {
      onToast('Could not create ZIP backup');
      return;
    }

    if (needsRenderCount > 0) {
      void onRefreshSavedList();
    }

    // Native iOS/iPadOS & macOS: stream PNG files straight from Documents/ into a ZIP on disk
    if (isNativePngStorageAvailable()) {
      const nativeResult = await exportStoredBookZipNatively(
        readyItems.map((entry) => ({
          filename: entry.storedFilename,
          archiveName: entry.archiveName,
        })),
        'coloring-book.zip',
        anchor,
      );
      if (nativeResult === 'shared' || nativeResult === 'cancelled') {
        return;
      }
    }

    // Web (OPFS / IndexedDB PNG store): package already-rendered PNG bytes with zero canvas work
    const zipEntries: ZipEntry[] = [];
    for (const entry of readyItems) {
      const data = entry.bytes ?? (await readStoredPngByFilename(entry.storedFilename));
      if (!data || data.byteLength === 0) continue;
      const updatedMs = Number(entry.artwork.updatedAtMs);
      zipEntries.push({
        name: entry.archiveName,
        data,
        modifiedAt:
          Number.isFinite(updatedMs) && updatedMs > 0 ? new Date(updatedMs) : new Date(),
      });
    }

    if (zipEntries.length === 0) {
      onToast('Could not create ZIP backup');
      return;
    }

    const zipBytes = createZipArchive(zipEntries);
    const zipBlob = new Blob([new Uint8Array(zipBytes)], { type: 'application/zip' });
    await deliverExportedBlob({
      blob: zipBlob,
      filename: 'coloring-book.zip',
      title: 'Color Me Something Book',
      anchor,
      fallbackToast: `Saved ${zipEntries.length} drawing${zipEntries.length === 1 ? '' : 's'} (.zip)`,
      onToast,
    });
  } catch {
    onToast('Could not create ZIP backup');
  }
}
