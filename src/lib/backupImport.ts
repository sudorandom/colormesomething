import type { SavedArtwork } from '../gen/coloring/v1/artwork_pb';
import type { CustomCategory } from './customPacks';
import { embedArtworkInPng, extractArtworkFromPng, isPngBytes } from './pngArtwork';
import { deleteStoredPngById, withArtworkPngLock } from './pngStore';
import {
  decodeBackupBytes,
  saveArtwork,
  saveArtworkPngFile,
  stampArtworkRead,
} from './storage';
import { deletePaintSnapshot } from './renderCache';
import { deleteStoredStudioToolState } from './studioPrefs';
import { extractZipArchive } from './zipArchive';

export const CUSTOM_TEMPLATES_BACKUP_FILENAME = 'custom-templates.json';

export interface ImportedArtworkEntry {
  artwork: SavedArtwork;
  pngBytes?: Uint8Array;
}

export interface ZipBackupExtractResult {
  artworks: ImportedArtworkEntry[];
  customCategories: CustomCategory[];
  skippedCount: number;
}

function tryParseCustomTemplatesManifest(data: Uint8Array): CustomCategory[] | null {
  try {
    const parsed = JSON.parse(new TextDecoder().decode(data)) as {
      version?: unknown;
      categories?: unknown;
    };
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.categories)) {
      return null;
    }
    const valid = parsed.categories.filter(
      (cat): cat is CustomCategory =>
        Boolean(cat) &&
        typeof cat === 'object' &&
        typeof (cat as CustomCategory).id === 'string' &&
        Array.isArray((cat as CustomCategory).sheets),
    );
    return valid.length > 0 ? valid : null;
  } catch {
    return null;
  }
}

/**
 * Extracts all embedded PNG artworks, protobuf/JSON backup records, and bundled custom
 * template categories (`custom-templates.json`) from a backup ZIP archive while counting
 * skipped/unreadable entries cleanly.
 */
export async function extractBackupBundleFromZip(
  bytes: Uint8Array,
): Promise<ZipBackupExtractResult> {
  const entries = await extractZipArchive(bytes);
  const artworks: ImportedArtworkEntry[] = [];
  const customCategories: CustomCategory[] = [];
  let skippedCount = 0;

  for (const entry of entries) {
    const baseName = entry.name.split('/').pop()?.toLowerCase() ?? '';
    if (baseName === CUSTOM_TEMPLATES_BACKUP_FILENAME) {
      const parsedCats = tryParseCustomTemplatesManifest(entry.data);
      if (parsedCats) {
        customCategories.push(...parsedCats);
      } else {
        skippedCount += 1;
      }
      continue;
    }
    if (isPngBytes(entry.data) || (/\.png$/i.test(baseName) && !baseName.startsWith('._'))) {
      try {
        const embedded = await extractArtworkFromPng(entry.data);
        if (embedded) {
          artworks.push({ artwork: embedded, pngBytes: entry.data });
        } else {
          skippedCount += 1;
        }
      } catch {
        skippedCount += 1;
      }
    } else if (/\.(json|gz|pb|bin)$/i.test(entry.name)) {
      try {
        const decoded = await decodeBackupBytes(entry.data);
        if (decoded.length === 0) {
          skippedCount += 1;
        } else {
          for (const item of decoded) artworks.push({ artwork: item });
        }
      } catch {
        skippedCount += 1;
      }
    }
  }
  return { artworks, customCategories, skippedCount };
}

/**
 * Extracts all embedded PNG artworks and protobuf/JSON backup records from a backup ZIP archive,
 * skipping unreadable or non-artwork sibling entries cleanly.
 */
export async function extractArtworksFromZipBackup(
  bytes: Uint8Array,
): Promise<ImportedArtworkEntry[]> {
  const bundle = await extractBackupBundleFromZip(bytes);
  return bundle.artworks;
}

/**
 * Stamps, attaches canonical base SVG, saves to PNG or journal storage, and clears any
 * stale per-drawing tool state overrides for each imported artwork entry.
 * Isolates per-entry failures so one broken entry never aborts an entire backup batch.
 */
export async function persistImportedArtworkEntries(
  entries: readonly ImportedArtworkEntry[],
  attachBaseSvgForPersistence: (artwork: SavedArtwork) => Promise<SavedArtwork>,
  options?: { onEntryError?: (artwork: SavedArtwork, err: unknown) => void },
): Promise<SavedArtwork[]> {
  const saved: SavedArtwork[] = [];
  let firstError: unknown = null;
  for (const { artwork, pngBytes } of entries) {
    try {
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
      await deletePaintSnapshot(enriched.id).catch(() => {});
      deleteStoredStudioToolState(enriched.id);
      saved.push(enriched);
    } catch (err) {
      if (firstError === null) firstError = err;
      options?.onEntryError?.(artwork, err);
    }
  }
  if (saved.length === 0 && firstError !== null) {
    throw firstError;
  }
  return saved;
}
