import type { SavedArtwork } from '../gen/coloring/v1/artwork_pb';
import { embedArtworkInPng, extractArtworkFromPng, isPngBytes } from './pngArtwork';
import { deleteStoredPngById, withArtworkPngLock } from './pngStore';
import {
  decodeBackupBytes,
  saveArtwork,
  saveArtworkPngFile,
  stampArtworkRead,
} from './storage';
import { deleteStoredStudioToolState } from './studioPrefs';
import { extractZipArchive } from './zipArchive';

export interface ImportedArtworkEntry {
  artwork: SavedArtwork;
  pngBytes?: Uint8Array;
}

/**
 * Extracts all embedded PNG artworks and protobuf/JSON backup records from a backup ZIP archive,
 * skipping unreadable or non-artwork sibling entries cleanly.
 */
export async function extractArtworksFromZipBackup(
  bytes: Uint8Array,
): Promise<ImportedArtworkEntry[]> {
  const entries = await extractZipArchive(bytes);
  const imported: ImportedArtworkEntry[] = [];
  for (const entry of entries) {
    if (isPngBytes(entry.data)) {
      try {
        const embedded = await extractArtworkFromPng(entry.data);
        if (embedded) imported.push({ artwork: embedded, pngBytes: entry.data });
      } catch {
        // Skip unreadable PNG entries
      }
    } else if (/\.(json|gz|pb|bin)$/i.test(entry.name)) {
      try {
        const decoded = await decodeBackupBytes(entry.data);
        for (const item of decoded) imported.push({ artwork: item });
      } catch {
        // Skip non-backup entries
      }
    }
  }
  return imported;
}

/**
 * Stamps, attaches canonical base SVG, saves to PNG or journal storage, and clears any
 * stale per-drawing tool state overrides for each imported artwork entry.
 */
export async function persistImportedArtworkEntries(
  entries: readonly ImportedArtworkEntry[],
  attachBaseSvgForPersistence: (artwork: SavedArtwork) => Promise<SavedArtwork>,
): Promise<SavedArtwork[]> {
  const saved: SavedArtwork[] = [];
  for (const { artwork, pngBytes } of entries) {
    const enriched = await attachBaseSvgForPersistence(stampArtworkRead(artwork));
    if (pngBytes) {
      const patched = await embedArtworkInPng(pngBytes, enriched);
      await saveArtworkPngFile(enriched, patched, { forceClearJournal: true });
    } else {
      await withArtworkPngLock(enriched.id, async () => {
        await deleteStoredPngById(enriched.id).catch(() => {});
        await saveArtwork(enriched, { skipWriteStamp: true });
      });
    }
    deleteStoredStudioToolState(enriched.id);
    saved.push(enriched);
  }
  return saved;
}
