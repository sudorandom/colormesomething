import { translate } from './i18n';
import {
  detectImportFormat,
  forEachRenderedPdfPage,
  formatPdfPageSheetTitle,
  isImportableArtOrDocumentFile,
  readBlobBytes,
} from './importFormats';
import {
  convertCanvasToLineArt,
  convertSvgTextToSheetLayer,
  convertUploadedFileToLineArt,
  createImportAbortError,
  isImportAbortError,
  renderPdfPageCanvasForStudio,
  type NormalizedCropRect,
  type StudioRotationDeg,
  type VectorizeStage,
} from './lineArt';
import type { VectorizeTuning } from './rasterLineArtCore';
import { extractArtworkFromPng, isPngBytes } from './pngArtwork';
import {
  decodeSheetLayerFromBase64,
  encodeSheetLayerToBase64,
  isNonEmptySheetLayer,
  PB_BASE64_SRC_PREFIX,
} from './sheetLayer';
import {
  FALLBACK_QUICK_COLORS,
  INCLUDE_POKEMON,
  type CardCropPreset,
  type ColoringSheet,
  type SheetDifficulty,
} from '../types/sheets';

export { isImportAbortError };

export type TemplateImportStage = 'reading' | VectorizeStage;

export interface TemplateImportProgress {
  completed: number;
  total: number;
  currentTitle?: string;
  stage?: TemplateImportStage;
  /** Remaining titles (active first, then queued) so the Pages grid can show matching loading cards */
  pendingTitles?: string[];
  targetCategoryId?: string;
}

export interface SkippedImportFile {
  name: string;
  detail: string;
}

export function formatAddedTemplatesToast(
  addedSheets: readonly CustomCategorySheet[],
  categoryLabel: string,
): string {
  return addedSheets.length === 1
    ? translate('toasts.addedTemplateSingle', {
        title: addedSheets[0].title,
        category: categoryLabel,
      })
    : translate('toasts.addedTemplatesMany', {
        count: addedSheets.length,
        category: categoryLabel,
      });
}

export function formatSkippedImportFilesMessage(
  failedFiles: readonly SkippedImportFile[],
): string | null {
  if (failedFiles.length === 0) return null;
  const first = failedFiles[0];
  return failedFiles.length === 1
    ? translate('toasts.skippedFileSingle', { name: first.name, detail: first.detail })
    : translate('toasts.skippedFilesMany', {
        count: failedFiles.length,
        name: first.name,
        detail: first.detail,
      });
}

export function formatTemplateImportProgressLabel(progress: TemplateImportProgress): string {
  const stageLabel =
    progress.stage === 'reading'
      ? translate('importStudio.stageReading')
      : progress.stage === 'tracing'
        ? translate('importStudio.stageTracing')
        : progress.stage === 'vectorizing'
          ? translate('importStudio.stageVectorizing')
          : translate('importStudio.stagePreparing');
  const currentIndex = Math.min(progress.total, progress.completed + 1);
  if (progress.total > 1) {
    return translate('importStudio.stageProgressCount', {
      stage: stageLabel,
      current: currentIndex,
      total: progress.total,
    });
  }
  return progress.currentTitle
    ? translate('importStudio.stageProgressTitle', {
        stage: stageLabel,
        title: progress.currentTitle,
      })
    : `${stageLabel}...`;
}

async function svgToCustomSheetPayload(
  svg: string,
  sheetId: string,
): Promise<Pick<CustomCategorySheet, 'baseSheetB64' | 'inlineSvg'>> {
  if (typeof document !== 'undefined' && typeof Image !== 'undefined') {
    const baseSheet = await convertSvgTextToSheetLayer(svg, sheetId);
    return { baseSheetB64: encodeSheetLayerToBase64(baseSheet) };
  }
  return { inlineSvg: svg };
}

export interface CustomCategorySheet {
  id: string;
  title: string;
  difficulty: SheetDifficulty;
  /** Remote URL (for GitHub/manifest packs) or empty for local uploads */
  svgUrl: string;
  /** Base64-encoded native protobuf SheetLayer (replaces legacy inlineSvg) */
  baseSheetB64?: string;
  /** Legacy inline SVG markup (read-only fallback, auto-migrated to baseSheetB64) */
  inlineSvg?: string;
  /** Optional crop preset for remote card illustrations (full art vs standard art box) */
  cropPreset?: CardCropPreset;
  suggestedColors?: string[];
}

export interface CustomCategory {
  id: string;
  label: string;
  sourceUrl?: string;
  createdAtMs: number;
  updatedAtMs: number;
  sheets: CustomCategorySheet[];
}

export interface ParsedGitHubUrl {
  kind: 'contents' | 'raw';
  apiUrl?: string;
  rawUrl?: string;
  defaultLabel: string;
  baseRawUrl?: string;
  owner?: string;
  repo?: string;
  ref?: string;
  folderPath?: string;
}

const PACKS_DB_NAME = 'squirrel-coloring-packs-db';
const PACKS_DB_VERSION = 1;
const PACKS_STORE_NAME = 'categories';

/**
 * Clean, open-licensed sample GitHub pack URLs users can try with one tap
 * or replace with any GitHub repo / folder / pack.json URL of their own.
 */
export const SAMPLE_GITHUB_PACK_PRESETS: { label: string; categoryName: string; url: string }[] = [
  ...(INCLUDE_POKEMON
    ? [
        {
          label: 'Pokémon TCG 151 Cards',
          categoryName: 'TCG 151 Cards',
          url: 'https://github.com/PokemonTCG/pokemon-tcg-data/blob/master/cards/en/sv3pt5.json',
        },
        {
          label: 'Pokémon Official Artwork',
          categoryName: 'Pokémon Artwork',
          url: 'https://github.com/PokeAPI/sprites/tree/master/sprites/pokemon/other/official-artwork',
        },
      ]
    : []),
  {
    label: 'Free Gophers Pack (Characters)',
    categoryName: 'Gophers Characters',
    url: 'https://github.com/MariaLetta/free-gophers-pack/tree/master/characters/svg',
  },
  {
    label: 'Free Gophers Pack (Illustrations)',
    categoryName: 'Gophers Illustrations',
    url: 'https://github.com/MariaLetta/free-gophers-pack/tree/master/illustrations/svg',
  },
];

function openPacksDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(PACKS_DB_NAME, PACKS_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(PACKS_STORE_NAME)) {
        db.createObjectStore(PACKS_STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open custom categories DB'));
    req.onblocked = () => reject(new Error('Custom categories DB is blocked by another tab'));
  });
}

export async function listCustomCategories(): Promise<CustomCategory[]> {
  if (typeof indexedDB === 'undefined') return [];
  const db = await openPacksDb();
  try {
    const records = await new Promise<CustomCategory[]>((resolve, reject) => {
      const tx = db.transaction(PACKS_STORE_NAME, 'readonly');
      const req = tx.objectStore(PACKS_STORE_NAME).getAll();
      req.onsuccess = () => resolve((req.result as CustomCategory[]) ?? []);
      req.onerror = () => reject(req.error ?? new Error('Failed to list custom categories'));
      tx.onabort = () => reject(tx.error ?? new Error('Custom categories read was aborted'));
    });
    records.sort((a, b) => a.createdAtMs - b.createdAtMs);
    return records;
  } finally {
    db.close();
  }
}

export async function saveCustomCategory(category: CustomCategory): Promise<void> {
  const db = await openPacksDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(PACKS_STORE_NAME, 'readwrite');
      tx.objectStore(PACKS_STORE_NAME).put(category);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to save custom category'));
      tx.onabort = () => reject(tx.error ?? new Error('Failed to save custom category (aborted)'));
    });
  } finally {
    db.close();
  }
}

export async function deleteCustomCategory(id: string): Promise<void> {
  const db = await openPacksDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(PACKS_STORE_NAME, 'readwrite');
      tx.objectStore(PACKS_STORE_NAME).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to delete custom category'));
      tx.onabort = () => reject(tx.error ?? new Error('Failed to delete custom category (aborted)'));
    });
  } finally {
    db.close();
  }
}

export function slugifyCategoryId(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return `custom-${slug || 'pack'}-${Date.now().toString(36)}`;
}

export function humanizeFilename(filename: string): string {
  const base = filename
    .split('/')
    .pop()
    ?.replace(/\.[^.]+$/, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!base) return translate('importStudio.untitledPage');
  return base.replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

/**
 * Parses a user-supplied GitHub repository/folder URL, GitHub blob JSON URL,
 * or arbitrary direct pack manifest URL into fetchable endpoints.
 */
export function parsePackSourceUrl(rawInput: string): ParsedGitHubUrl {
  const trimmed = rawInput.trim();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error(translate('packErrors.invalidUrl'));
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error(translate('packErrors.httpOnly'));
  }

  const host = url.hostname.toLowerCase();
  const parts = url.pathname.split('/').filter(Boolean);

  if (host === 'github.com' && parts.length >= 2) {
    const owner = parts[0];
    const repo = parts[1].replace(/\.git$/i, '');

    // Direct blob link to a JSON manifest -> convert to raw.githubusercontent.com
    if (parts[2] === 'blob' && parts.length >= 5) {
      const ref = parts[3];
      const filePath = parts.slice(4).join('/');
      const rawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${ref}/${filePath}`;
      const dirParts = parts.slice(4, -1);
      const baseRawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/${ref}/${
        dirParts.length > 0 ? `${dirParts.join('/')}/` : ''
      }`;
      return {
        kind: 'raw',
        rawUrl,
        baseRawUrl,
        defaultLabel: humanizeFilename(repo),
      };
    }

    // Folder tree URL: https://github.com/owner/repo/tree/branch/sub/dir
    if (parts[2] === 'tree' && parts.length >= 4) {
      const ref = parts[3];
      const folderPath = parts.slice(4).join('/');
      const apiPath = folderPath ? `/${folderPath}` : '';
      const labelSource = parts.length > 4 ? parts[parts.length - 1] : repo;
      return {
        kind: 'contents',
        apiUrl: `https://api.github.com/repos/${owner}/${repo}/contents${apiPath}?ref=${encodeURIComponent(ref)}`,
        baseRawUrl: `https://raw.githubusercontent.com/${owner}/${repo}/${ref}/${
          folderPath ? `${folderPath}/` : ''
        }`,
        defaultLabel: humanizeFilename(labelSource),
        owner,
        repo,
        ref,
        folderPath,
      };
    }

    // Bare repo URL: https://github.com/owner/repo
    return {
      kind: 'contents',
      apiUrl: `https://api.github.com/repos/${owner}/${repo}/contents`,
      defaultLabel: humanizeFilename(repo),
      owner,
      repo,
      folderPath: '',
    };
  }

  // Any direct JSON manifest URL (raw.githubusercontent.com, GitHub Pages, custom host)
  const dirUrl = new URL('.', url).toString();
  const lastSeg = parts[parts.length - 1] || host;
  const labelFromPath =
    lastSeg.endsWith('.json') && parts.length >= 2 ? parts[parts.length - 2] : lastSeg;
  return {
    kind: 'raw',
    rawUrl: url.toString(),
    baseRawUrl: dirUrl,
    defaultLabel: humanizeFilename(labelFromPath),
  };
}

interface RawManifestItem {
  id?: string;
  title?: string;
  name?: string;
  number?: string;
  supertype?: string;
  subtypes?: string[];
  rarity?: string;
  cropPreset?: CardCropPreset;
  svgUrl?: string;
  url?: string;
  file?: string;
  images?: {
    small?: string;
    large?: string;
  };
  difficulty?: string;
  suggestedColors?: string[];
  palette?: string[];
}

const FULL_ART_RARITY_RE =
  /\b(illustration|ultra|hyper|double|secret|rainbow|shiny|amazing|radiant|trainer gallery|ace spec|full art|special)\b/i;
const FULL_ART_SUBTYPE_SET = new Set([
  'ex',
  'gx',
  'v',
  'vmax',
  'vstar',
  'v-union',
  'tag team',
  'mega',
  'break',
  'radiant',
]);

/**
 * Infers whether a Pokemon TCG card entry from pokemon-tcg-data is full-art
 * (spanning the entire card) or framed inside a standard era illustration window.
 */
export function inferTcgCardCropPreset(item: {
  id?: string;
  rarity?: string;
  subtypes?: string[];
}): CardCropPreset {
  const rarity = (item.rarity || '').trim();
  if (rarity && FULL_ART_RARITY_RE.test(rarity)) {
    return 'fullart';
  }
  if (Array.isArray(item.subtypes)) {
    for (const st of item.subtypes) {
      if (FULL_ART_SUBTYPE_SET.has(st.trim().toLowerCase())) {
        return 'fullart';
      }
    }
  }
  const setId = (item.id || '').split('-')[0].toLowerCase();
  if (/^(?:base|jungle|fossil|neo|gym|ecard)/.test(setId)) {
    return 'wotc';
  }
  if (/^(?:dp|pl|hgss|bw|xy|sm|ex)/.test(setId)) {
    return 'classic_modern';
  }
  return 'sv';
}

function resolveSheetUrl(raw: string, baseRawUrl?: string): string {
  const trimmed = raw.trim();
  if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith('data:')) {
    return trimmed;
  }
  if (!baseRawUrl) return trimmed;
  // Strip leading slash when resolving relative to a GitHub raw base
  const rel = trimmed.startsWith('/') ? trimmed.slice(1) : trimmed;
  return new URL(rel, baseRawUrl).toString();
}

function parseManifestJson(
  payload: unknown,
  categoryId: string,
  baseRawUrl?: string,
): { label?: string; sheets: CustomCategorySheet[] } {
  let label: string | undefined;
  let list: RawManifestItem[] = [];

  if (Array.isArray(payload)) {
    list = payload as RawManifestItem[];
  } else if (payload && typeof payload === 'object') {
    const obj = payload as Record<string, unknown>;
    if (typeof obj.category === 'string') label = obj.category.trim();
    else if (typeof obj.title === 'string') label = obj.title.trim();
    else if (typeof obj.name === 'string') label = obj.name.trim();

    if (Array.isArray(obj.sheets)) {
      list = obj.sheets as RawManifestItem[];
    } else if (Array.isArray(obj.pages)) {
      list = obj.pages as RawManifestItem[];
    }
  }

  const sheets: CustomCategorySheet[] = [];
  const seenNames = new Map<string, number>();
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    // Support both standard pack manifests and PokemonTCG/pokemon-tcg-data card JSON arrays
    if (item.supertype && item.supertype !== 'Pokémon' && item.images) {
      continue;
    }
    const rawUrl = item.svgUrl || item.url || item.file || item.images?.large || item.images?.small;
    if (!rawUrl || typeof rawUrl !== 'string') continue;
    const resolvedUrl = resolveSheetUrl(rawUrl, baseRawUrl);
    const baseTitle =
      typeof item.title === 'string' && item.title.trim().length > 0
        ? item.title.trim()
        : typeof item.name === 'string' && item.name.trim().length > 0
          ? item.name.trim()
          : humanizeFilename(rawUrl);
    const count = (seenNames.get(baseTitle) ?? 0) + 1;
    seenNames.set(baseTitle, count);
    const title = count > 1 && item.number ? `${baseTitle} #${item.number}` : baseTitle;
    const diff: SheetDifficulty =
      item.difficulty === 'easy' || item.difficulty === 'detailed' ? item.difficulty : 'medium';
    const colors = Array.isArray(item.suggestedColors)
      ? item.suggestedColors
      : Array.isArray(item.palette)
        ? item.palette
        : undefined;
    const isTcgCardItem = Boolean(item.images && (item.supertype || item.rarity || item.subtypes));
    const cropPreset: CardCropPreset | undefined =
      item.cropPreset ?? (isTcgCardItem ? inferTcgCardCropPreset(item) : undefined);

    sheets.push({
      id: `${categoryId}:${item.id || `item-${i}`}`,
      title,
      difficulty: diff,
      svgUrl: resolvedUrl,
      cropPreset,
      suggestedColors: colors && colors.length > 0 ? colors.slice(0, 6) : [...FALLBACK_QUICK_COLORS],
    });
  }

  return { label, sheets };
}

interface GitHubContentItem {
  name: string;
  type: 'file' | 'dir' | string;
  download_url: string | null;
}

/**
 * Fetches a remote sheet pack from a GitHub repo/folder URL or JSON manifest URL.
 */
export async function fetchRemoteCategoryPack(
  sourceUrl: string,
  customLabel?: string,
  existingId?: string,
): Promise<CustomCategory> {
  const parsed = parsePackSourceUrl(sourceUrl);
  const id = existingId || slugifyCategoryId(customLabel || parsed.defaultLabel);
  const now = Date.now();

  if (parsed.kind === 'raw' && parsed.rawUrl) {
    const res = await fetch(parsed.rawUrl);
    if (!res.ok) {
      throw new Error(translate('packErrors.manifestStatus', { status: res.status }));
    }
    const json = (await res.json()) as unknown;
    const { label, sheets } = parseManifestJson(json, id, parsed.baseRawUrl);
    if (sheets.length === 0) {
      throw new Error(translate('packErrors.noImages'));
    }
    return {
      id,
      label: customLabel?.trim() || label || parsed.defaultLabel,
      sourceUrl: sourceUrl.trim(),
      createdAtMs: now,
      updatedAtMs: now,
      sheets,
    };
  }

  if (!parsed.apiUrl) {
    throw new Error(translate('packErrors.unsupportedUrl'));
  }

  const res = await fetch(parsed.apiUrl, {
    headers: { Accept: 'application/vnd.github+json' },
  });
  if (!res.ok) {
    if (res.status === 404) {
      throw new Error(translate('packErrors.repoNotFound'));
    }
    if (res.status === 403) {
      throw new Error(translate('packErrors.rateLimit'));
    }
    throw new Error(translate('packErrors.githubStatus', { status: res.status }));
  }

  const entries = (await res.json()) as GitHubContentItem[] | GitHubContentItem;
  if (!Array.isArray(entries)) {
    throw new Error(translate('packErrors.noFolder'));
  }

  // Prefer a pack.json / sheets.json manifest if present in the folder
  const manifestFile = entries.find(
    (entry) =>
      entry.type === 'file' &&
      entry.download_url &&
      /^(?:pack|sheets)\.json$/i.test(entry.name),
  );
  if (manifestFile?.download_url) {
    const manifestRes = await fetch(manifestFile.download_url);
    if (manifestRes.ok) {
      const json = (await manifestRes.json()) as unknown;
      const base = new URL('.', manifestFile.download_url).toString();
      const { label, sheets } = parseManifestJson(json, id, base);
      if (sheets.length > 0) {
        return {
          id,
          label: customLabel?.trim() || label || parsed.defaultLabel,
          sourceUrl: sourceUrl.trim(),
          createdAtMs: now,
          updatedAtMs: now,
          sheets,
        };
      }
    }
  }

  // Otherwise collect all supported image files (.svg, .png, .jpg, .jpeg, .webp) from the folder directly
  const IMAGE_EXT_RE = /\.(svg|png|jpe?g|webp)$/i;
  const imageFiles = entries
    .filter(
      (entry) =>
        entry.type === 'file' &&
        typeof entry.download_url === 'string' &&
        IMAGE_EXT_RE.test(entry.name),
    )
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));

  if (imageFiles.length > 0) {
    const sheets: CustomCategorySheet[] = imageFiles.map((file, idx) => ({
      id: `${id}:${file.name.replace(IMAGE_EXT_RE, '') || idx}`,
      title: humanizeFilename(file.name),
      difficulty: 'medium',
      svgUrl: file.download_url!,
      suggestedColors: [...FALLBACK_QUICK_COLORS],
    }));

    return {
      id,
      label: customLabel?.trim() || parsed.defaultLabel,
      sourceUrl: sourceUrl.trim(),
      createdAtMs: now,
      updatedAtMs: now,
      sheets,
    };
  }

  // Fallback for nested repositories/folders (such as tobob/pastelki-assets): recurse via Git Trees API
  const hasSubdirs = entries.some((entry) => entry.type === 'dir');
  if (hasSubdirs && parsed.owner && parsed.repo) {
    let ref = parsed.ref;
    if (!ref) {
      const repoRes = await fetch(`https://api.github.com/repos/${parsed.owner}/${parsed.repo}`, {
        headers: { Accept: 'application/vnd.github+json' },
      });
      if (repoRes.ok) {
        const repoMeta = (await repoRes.json()) as { default_branch?: string };
        ref = repoMeta.default_branch || 'main';
      } else {
        ref = 'main';
      }
    }
    const treeRes = await fetch(
      `https://api.github.com/repos/${parsed.owner}/${parsed.repo}/git/trees/${encodeURIComponent(ref)}?recursive=1`,
      { headers: { Accept: 'application/vnd.github+json' } },
    );
    if (treeRes.ok) {
      const treeData = (await treeRes.json()) as { tree?: { path: string; type: string }[] };
      const prefix = parsed.folderPath ? `${parsed.folderPath.replace(/\/+$/, '')}/` : '';
      const nestedImages = (treeData.tree || [])
        .filter(
          (node) =>
            node.type === 'blob' &&
            node.path.startsWith(prefix) &&
            IMAGE_EXT_RE.test(node.path),
        )
        .sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true, sensitivity: 'base' }));

      if (nestedImages.length > 0) {
        const sheets: CustomCategorySheet[] = nestedImages.map((node, idx) => {
          const encodedPath = node.path.split('/').map(encodeURIComponent).join('/');
          return {
            id: `${id}:${node.path.replace(IMAGE_EXT_RE, '').replace(/\//g, '-') || idx}`,
            title: humanizeFilename(node.path),
            difficulty: 'medium',
            svgUrl: `https://raw.githubusercontent.com/${parsed.owner}/${parsed.repo}/${encodeURIComponent(ref)}/${encodedPath}`,
            suggestedColors: [...FALLBACK_QUICK_COLORS],
          };
        });
        return {
          id,
          label: customLabel?.trim() || parsed.defaultLabel,
          sourceUrl: sourceUrl.trim(),
          createdAtMs: now,
          updatedAtMs: now,
          sheets,
        };
      }
    }
  }

  throw new Error('No images found at that link');
}

/**
 * Converts uploaded local files into CustomCategorySheet entries stored offline.
 * Expands multi-page PDFs into individual sheets and preserves embedded Color Me Something SVGs.
 */
export async function buildSheetsFromFiles(
  categoryId: string,
  files: FileList | File[],
  onProgress?: (progress: TemplateImportProgress) => void,
  signal?: AbortSignal,
  options?: BuildTemplateSheetsOptions,
): Promise<CustomCategorySheet[]> {
  return buildTemplateSheetsFromFiles(categoryId, Array.from(files), onProgress, signal, options);
}

export const CUSTOM_TEMPLATES_CATEGORY_ID = 'custom-my-pages';
export const CUSTOM_TEMPLATES_CATEGORY_LABEL = 'My Templates';

/**
 * Returns true when an incoming file is an image, art file, or PDF suitable for creating a coloring page template.
 */
export function isImportableTemplateImageFile(file: Pick<File, 'name' | 'type'>): boolean {
  return isImportableArtOrDocumentFile(file);
}

/**
 * Dropping image, art, or PDF files always creates reusable coloring page templates
 * through Import Studio regardless of which tab or view is currently active
 * (while editable PNGs and backup archives always restore into My Book).
 */
export function shouldDropCreateTemplate(
  _galleryOpen?: boolean,
  _galleryTab?: 'sheets' | 'saved',
): boolean {
  return true;
}

/**
 * Resolves which editable local custom category should receive newly imported templates:
 * the currently selected local custom category if editable, otherwise "My Pages".
 */
export function resolveEditableTemplateTargetCategory(
  existingCategories: CustomCategory[],
  activeCategoryId?: string,
): CustomCategory {
  if (activeCategoryId) {
    const active = existingCategories.find((cat) => cat.id === activeCategoryId);
    if (active && !active.sourceUrl) {
      return active;
    }
  }
  const existingMyPages = existingCategories.find((cat) => cat.id === CUSTOM_TEMPLATES_CATEGORY_ID);
  if (existingMyPages) return existingMyPages;
  return {
    id: CUSTOM_TEMPLATES_CATEGORY_ID,
    label: CUSTOM_TEMPLATES_CATEGORY_LABEL,
    createdAtMs: 0,
    updatedAtMs: 0,
    sheets: [],
  };
}

/**
 * Prepends newly created templates onto a target custom category with updated timestamps.
 */
export function appendTemplatesToCustomCategory(
  target: CustomCategory,
  addedSheets: CustomCategorySheet[],
  nowMs: number = Date.now(),
): CustomCategory {
  return {
    ...target,
    createdAtMs: target.createdAtMs || nowMs,
    updatedAtMs: nowMs,
    sheets: [...addedSheets, ...target.sheets],
  };
}

/**
 * Race-free progressive merge for streaming template imports: merges `batchSheets` into the
 * latest live category snapshot from `latestCategories` (preserving any concurrent deletes or
 * renames on older sheets) without duplicating already-inserted sheets from the current batch.
 */
export function mergeStreamedBatchIntoCustomCategory(
  latestCategories: readonly CustomCategory[],
  fallbackTarget: CustomCategory,
  batchSheets: readonly CustomCategorySheet[],
  nowMs: number = Date.now(),
): CustomCategory {
  const latest =
    latestCategories.find((cat) => cat.id === fallbackTarget.id) ?? fallbackTarget;
  const batchIds = new Set(batchSheets.map((s) => s.id));
  const preservedExisting = latest.sheets.filter((s) => !batchIds.has(s.id));
  return {
    ...latest,
    createdAtMs: latest.createdAtMs || nowMs,
    updatedAtMs: nowMs,
    sheets: [...batchSheets, ...preservedExisting],
  };
}

export interface BuildTemplateSheetsOptions {
  /** Called immediately as each sheet finishes so the UI can replace its placeholder in place */
  onSheetReady?: (sheet: CustomCategorySheet) => Promise<void> | void;
  /** Called when an individual file fails in a multi-file batch without aborting remaining files */
  onFileError?: (file: File, error: unknown) => void;
  /** Optional interactive vectorization tuning applied across the imported batch */
  tuning?: VectorizeTuning;
  /** Optional normalized crop applied when importing a single image or uniform PDF */
  cropRect?: NormalizedCropRect;
  /** Optional 90-degree clockwise rotation applied across imported pages */
  rotateDeg?: StudioRotationDeg;
  /** Optional custom title for a single imported file (or base title for a single PDF) */
  titleOverride?: string;
}

/**
 * Converts uploaded or dropped image/art/PDF files into reusable CustomCategorySheet templates.
 * Exported Color Me Something PNGs with embedded line-art SVG reuse that SVG directly;
 * multi-page PDFs expand into one template per page; regular photos, drawings, PSD, Procreate,
 * Krita, OpenRaster, HEIC, and SVGs run through the line-art vectorization pipeline.
 */
export async function buildTemplateSheetsFromFiles(
  categoryId: string,
  files: readonly File[],
  onProgress?: (progress: TemplateImportProgress) => void,
  signal?: AbortSignal,
  options?: BuildTemplateSheetsOptions,
): Promise<CustomCategorySheet[]> {
  let total = files.length;
  let completed = 0;
  const titles = files.map((file, idx) =>
    idx === 0 && files.length === 1 && options?.titleOverride?.trim()
      ? options.titleOverride.trim()
      : humanizeFilename(file.name) || 'Custom Page',
  );
  const addedSheets: CustomCategorySheet[] = [];
  let firstError: unknown = null;
  const stamp = Date.now().toString(36);

  // On iOS/iPadOS WKWebView, multi-select files from cloud File Providers (Google Drive, iCloud,
  // Dropbox) can lose their temporary security-scoped handles if left unread while earlier files
  // spend seconds vectorizing. Eagerly start reading small/normal batches into memory right away
  // within a bounded 32 MB RAM budget.
  const MAX_PREFETCH_BYTES = 32 * 1024 * 1024;
  const prefetchedPromises = new Map<number, Promise<Uint8Array>>();
  if (files.length > 1) {
    let budgetedBytes = 0;
    for (let idx = 0; idx < files.length; idx += 1) {
      const f = files[idx];
      const estSize = Math.max(0, f.size || 0);
      if (estSize > 0 && budgetedBytes + estSize > MAX_PREFETCH_BYTES) {
        continue;
      }
      budgetedBytes += estSize;
      const p = readBlobBytes(f, { signal });
      // Attach no-op rejection handler so an unused/aborted prefetch never triggers unhandledrejection
      p.catch(() => {});
      prefetchedPromises.set(idx, p);
    }
  }

  for (let i = 0; i < files.length; i += 1) {
    if (signal?.aborted) throw createImportAbortError();
    const file = files[i];
    const fallbackTitle = titles[i];
    const remainingFileTitles = titles.slice(i + 1);
    const pendingTitles = [fallbackTitle, ...remainingFileTitles];
    onProgress?.({
      completed,
      total,
      currentTitle: fallbackTitle,
      stage: 'reading',
      pendingTitles,
      targetCategoryId: categoryId,
    });

    try {
      // Read the entire File ONCE with timeout + AbortSignal so iOS/iPadOS cloud File Providers
      // (Google Drive, Dropbox, iCloud) are never re-opened or allowed to hang indefinitely.
      const prefetched = prefetchedPromises.get(i);
      prefetchedPromises.delete(i);
      const bytes = prefetched ? await prefetched : await readBlobBytes(file, { signal });
      if (signal?.aborted) throw createImportAbortError();
      onProgress?.({
        completed,
        total,
        currentTitle: fallbackTitle,
        stage: 'analyzing',
        pendingTitles,
        targetCategoryId: categoryId,
      });
      const header = bytes.subarray(0, Math.min(bytes.byteLength, 64));
      const format = detectImportFormat(file, header);

      if (format === 'pdf') {
        let expandedPages = 0;
        await forEachRenderedPdfPage(
          bytes,
          async ({ pageNumber, totalPages, canvas }) => {
            const pageTitle = formatPdfPageSheetTitle(fallbackTitle, pageNumber, totalPages);
            const remainingPageTitles = Array.from(
              { length: totalPages - pageNumber + 1 },
              (_, offset) => formatPdfPageSheetTitle(fallbackTitle, pageNumber + offset, totalPages),
            );
            const pagePendingTitles = [...remainingPageTitles, ...remainingFileTitles];
            const { svg, suggestedColors } = await convertCanvasToLineArt(canvas, {
              tuning: options?.tuning,
              cropRect: options?.cropRect,
              rotateDeg: options?.rotateDeg,
              onStage: (stage) => {
                onProgress?.({
                  completed,
                  total,
                  currentTitle: pageTitle,
                  stage,
                  pendingTitles: pagePendingTitles,
                  targetCategoryId: categoryId,
                });
              },
              signal,
            });
            if (signal?.aborted) throw createImportAbortError();
            const sheetId = `${categoryId}:pdf-${stamp}-${i}-p${pageNumber}`;
            const payload = await svgToCustomSheetPayload(svg, sheetId);
            const sheet: CustomCategorySheet = {
              id: sheetId,
              title: pageTitle,
              difficulty: 'medium',
              svgUrl: '',
              ...payload,
              suggestedColors:
                suggestedColors.length >= 2 ? suggestedColors : [...FALLBACK_QUICK_COLORS],
            };
            addedSheets.push(sheet);
            await options?.onSheetReady?.(sheet);
            completed += 1;
            onProgress?.({
              completed,
              total,
              currentTitle: pageTitle,
              stage: 'vectorizing',
              pendingTitles: [...remainingPageTitles.slice(1), ...remainingFileTitles],
              targetCategoryId: categoryId,
            });
          },
          {
            signal,
            onDocumentReady: (pageCount) => {
              expandedPages = pageCount;
              if (pageCount > 1) {
                total += pageCount - 1;
              }
            },
            onPageStart: (pageNumber, totalPages) => {
              const pageTitle = formatPdfPageSheetTitle(fallbackTitle, pageNumber, totalPages);
              const remainingPageTitles = Array.from(
                { length: totalPages - pageNumber + 1 },
                (_, offset) => formatPdfPageSheetTitle(fallbackTitle, pageNumber + offset, totalPages),
              );
              onProgress?.({
                completed,
                total,
                currentTitle: pageTitle,
                stage: 'analyzing',
                pendingTitles: [...remainingPageTitles, ...remainingFileTitles],
                targetCategoryId: categoryId,
              });
            },
          },
        );
        if (expandedPages === 0) {
          completed += 1;
          onProgress?.({
            completed,
            total,
            currentTitle: fallbackTitle,
            stage: 'vectorizing',
            pendingTitles: remainingFileTitles,
            targetCategoryId: categoryId,
          });
        }
        continue;
      }

      let createdSheet: CustomCategorySheet | null = null;
      const maybePng =
        format === 'raster' &&
        (file.type === 'image/png' || file.name.toLowerCase().endsWith('.png') || !file.type);
      if (maybePng && isPngBytes(header)) {
        try {
          const embedded = await extractArtworkFromPng(bytes);
          if (embedded) {
            const sheetId = `${categoryId}:tpl-${stamp}-${i}`;
            const baseSheet = isNonEmptySheetLayer(embedded.baseSheet)
              ? embedded.baseSheet
              : embedded.customSheetSvg
                ? await convertSvgTextToSheetLayer(embedded.customSheetSvg, sheetId)
                : null;
            if (baseSheet) {
              const title = embedded.sheetTitle?.trim() || fallbackTitle;
              createdSheet = {
                id: sheetId,
                title,
                difficulty: 'medium',
                svgUrl: '',
                baseSheetB64: encodeSheetLayerToBase64(baseSheet),
                suggestedColors:
                  embedded.paletteColors.length >= 2
                    ? [...embedded.paletteColors].slice(0, 6)
                    : undefined,
              };
            }
          }
        } catch (err) {
          if (isImportAbortError(err)) throw err;
          // Fall back to standard image conversion
        }
      }

      if (!createdSheet) {
        const { svg, suggestedColors } = await convertUploadedFileToLineArt(file, {
          bytes,
          tuning: options?.tuning,
          cropRect: files.length === 1 ? options?.cropRect : undefined,
          rotateDeg: options?.rotateDeg,
          onStage: (stage) => {
            onProgress?.({
              completed,
              total,
              currentTitle: fallbackTitle,
              stage,
              pendingTitles,
              targetCategoryId: categoryId,
            });
          },
          signal,
        });
        if (signal?.aborted) throw createImportAbortError();
        const sheetId = `${categoryId}:local-${stamp}-${i}`;
        const payload = await svgToCustomSheetPayload(svg, sheetId);
        createdSheet = {
          id: sheetId,
          title: fallbackTitle,
          difficulty: 'medium',
          svgUrl: '',
          ...payload,
          suggestedColors:
            suggestedColors.length >= 2 ? suggestedColors : [...FALLBACK_QUICK_COLORS],
        };
      }

      addedSheets.push(createdSheet);
      await options?.onSheetReady?.(createdSheet);

      completed += 1;
      onProgress?.({
        completed,
        total,
        currentTitle: fallbackTitle,
        stage: 'vectorizing',
        pendingTitles: remainingFileTitles,
        targetCategoryId: categoryId,
      });
    } catch (err) {
      if (isImportAbortError(err)) throw err;
      if (firstError === null) firstError = err;
      options?.onFileError?.(file, err);
      completed += 1;
      onProgress?.({
        completed,
        total,
        currentTitle: fallbackTitle,
        stage: 'vectorizing',
        pendingTitles: remainingFileTitles,
        targetCategoryId: categoryId,
      });
    }
  }

  if (addedSheets.length === 0 && firstError !== null) {
    throw firstError;
  }

  return addedSheets;
}

export interface StudioBatchImportItem {
  file: File;
  title: string;
  tuning: VectorizeTuning;
  rotateDeg: StudioRotationDeg;
  cropRect: NormalizedCropRect | null;
  /** When set, imports only this 1-based page from a multi-page PDF */
  pdfPageNumber?: number;
  pdfBytes?: Uint8Array;
}

/**
 * Vectorizes a curated Import Studio queue where every file or PDF page carries its own
 * independent title, vectorization preset/knobs, rotation, and crop rectangle.
 */
export async function buildTemplateSheetsFromStudioItems(
  categoryId: string,
  items: readonly StudioBatchImportItem[],
  onProgress?: (progress: TemplateImportProgress) => void,
  signal?: AbortSignal,
  options?: Pick<BuildTemplateSheetsOptions, 'onSheetReady' | 'onFileError'>,
): Promise<CustomCategorySheet[]> {
  const total = items.length;
  let completed = 0;
  const addedSheets: CustomCategorySheet[] = [];
  let firstError: unknown = null;
  const stamp = Date.now().toString(36);
  const allTitles = items.map((item) => item.title || humanizeFilename(item.file.name) || 'Custom Page');

  for (let i = 0; i < items.length; i += 1) {
    if (signal?.aborted) throw createImportAbortError();
    const item = items[i];
    const itemTitle = allTitles[i];
    const pendingTitles = allTitles.slice(i);
    const remainingTitles = allTitles.slice(i + 1);
    onProgress?.({
      completed,
      total,
      currentTitle: itemTitle,
      stage: 'reading',
      pendingTitles,
      targetCategoryId: categoryId,
    });

    try {
      let svg: string;
      let suggestedColors: string[];
      if (item.pdfPageNumber && item.pdfBytes) {
        const pageCanvas = await renderPdfPageCanvasForStudio(
          item.pdfBytes,
          item.pdfPageNumber,
          signal,
        );
        try {
          const res = await convertCanvasToLineArt(pageCanvas, {
            tuning: item.tuning,
            cropRect: item.cropRect ?? undefined,
            rotateDeg: item.rotateDeg,
            signal,
            onStage: (stage) => {
              onProgress?.({
                completed,
                total,
                currentTitle: itemTitle,
                stage,
                pendingTitles,
                targetCategoryId: categoryId,
              });
            },
          });
          svg = res.svg;
          suggestedColors = res.suggestedColors;
        } finally {
          pageCanvas.width = 0;
          pageCanvas.height = 0;
        }
      } else {
        const format = await detectImportFormat(item.file);
        if (format === 'pdf') {
          const pdfBytes = await readBlobBytes(item.file, { signal });
          if (signal?.aborted) throw createImportAbortError();
          let pdfPagesAdded = 0;
          await forEachRenderedPdfPage(
            pdfBytes,
            async ({ canvas: pageCanvas, pageNumber, totalPages }) => {
              if (signal?.aborted) throw createImportAbortError();
              const pageTitle = formatPdfPageSheetTitle(itemTitle, pageNumber, totalPages);
              try {
                const res = await convertCanvasToLineArt(pageCanvas, {
                  tuning: item.tuning,
                  cropRect: item.cropRect ?? undefined,
                  rotateDeg: item.rotateDeg,
                  signal,
                  onStage: (stage) => {
                    onProgress?.({
                      completed,
                      total,
                      currentTitle: pageTitle,
                      stage,
                      pendingTitles,
                      targetCategoryId: categoryId,
                    });
                  },
                });
                if (signal?.aborted) throw createImportAbortError();
                const sheetId = `${categoryId}:studio-${stamp}-${i}-p${pageNumber}`;
                const payload = await svgToCustomSheetPayload(res.svg, sheetId);
                const pageSheet: CustomCategorySheet = {
                  id: sheetId,
                  title: pageTitle,
                  difficulty: 'medium',
                  svgUrl: '',
                  ...payload,
                  suggestedColors:
                    res.suggestedColors.length >= 2
                      ? res.suggestedColors
                      : [...FALLBACK_QUICK_COLORS],
                };
                addedSheets.push(pageSheet);
                pdfPagesAdded += 1;
                await options?.onSheetReady?.(pageSheet);
              } finally {
                pageCanvas.width = 0;
                pageCanvas.height = 0;
              }
            },
            { maxPages: 24, signal },
          );
          if (pdfPagesAdded === 0) {
            throw new Error(translate('importStudio.errorPdfNoPages'));
          }
          completed += 1;
          onProgress?.({
            completed,
            total,
            currentTitle: itemTitle,
            stage: 'vectorizing',
            pendingTitles: remainingTitles,
            targetCategoryId: categoryId,
          });
          continue;
        }
        const res = await convertUploadedFileToLineArt(item.file, {
          tuning: item.tuning,
          cropRect: item.cropRect ?? undefined,
          rotateDeg: item.rotateDeg,
          signal,
          onStage: (stage) => {
            onProgress?.({
              completed,
              total,
              currentTitle: itemTitle,
              stage,
              pendingTitles,
              targetCategoryId: categoryId,
            });
          },
        });
        svg = res.svg;
        suggestedColors = res.suggestedColors;
      }

      if (signal?.aborted) throw createImportAbortError();
      const sheetId = `${categoryId}:studio-${stamp}-${i}`;
      const payload = await svgToCustomSheetPayload(svg, sheetId);
      const sheet: CustomCategorySheet = {
        id: sheetId,
        title: itemTitle,
        difficulty: 'medium',
        svgUrl: '',
        ...payload,
        suggestedColors:
          suggestedColors.length >= 2 ? suggestedColors : [...FALLBACK_QUICK_COLORS],
      };
      addedSheets.push(sheet);
      await options?.onSheetReady?.(sheet);
      completed += 1;
      onProgress?.({
        completed,
        total,
        currentTitle: itemTitle,
        stage: 'vectorizing',
        pendingTitles: remainingTitles,
        targetCategoryId: categoryId,
      });
    } catch (err) {
      if (isImportAbortError(err)) throw err;
      if (firstError === null) firstError = err;
      options?.onFileError?.(item.file, err);
      completed += 1;
      onProgress?.({
        completed,
        total,
        currentTitle: itemTitle,
        stage: 'vectorizing',
        pendingTitles: remainingTitles,
        targetCategoryId: categoryId,
      });
    }
  }

  if (addedSheets.length === 0 && firstError !== null) {
    throw firstError;
  }
  return addedSheets;
}

/**
 * Generates a readable, collision-free title for a custom coloring page template
 * created from a user's drawing.
 */
export function buildCustomTemplateTitle(
  sheetTitle: string,
  isBlankPage: boolean,
  existingTitles: string[],
): string {
  const taken = new Set(existingTitles.map((t) => t.trim().toLowerCase()));
  const trimmed = sheetTitle.trim();
  const base =
    isBlankPage || !trimmed || /^blank page$/i.test(trimmed)
      ? 'My Drawing'
      : `${trimmed} Template`;
  if (!taken.has(base.toLowerCase())) return base;
  for (let n = 2; n < 1000; n++) {
    const candidate = `${base} ${n}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return `${base} ${Date.now().toString(36)}`;
}

/**
 * Inserts a new custom coloring page template into the dedicated "My Pages" custom category,
 * creating the category if it does not yet exist.
 */
export function upsertCustomTemplateInCategories(
  existingCategories: CustomCategory[],
  sheet: CustomCategorySheet,
  nowMs: number = Date.now(),
): { updatedCategory: CustomCategory; nextCategories: CustomCategory[] } {
  const existing = existingCategories.find((cat) => cat.id === CUSTOM_TEMPLATES_CATEGORY_ID);
  const updatedCategory: CustomCategory = existing
    ? {
        ...existing,
        updatedAtMs: nowMs,
        sheets: [sheet, ...existing.sheets],
      }
    : {
        id: CUSTOM_TEMPLATES_CATEGORY_ID,
        label: CUSTOM_TEMPLATES_CATEGORY_LABEL,
        createdAtMs: nowMs,
        updatedAtMs: nowMs,
        sheets: [sheet],
      };

  const nextCategories = existing
    ? existingCategories.map((cat) =>
        cat.id === CUSTOM_TEMPLATES_CATEGORY_ID ? updatedCategory : cat,
      )
    : [updatedCategory, ...existingCategories];

  return { updatedCategory, nextCategories };
}

/**
 * Updates metadata or artwork source for a single sheet inside a custom category.
 */
export function updateSheetInCustomCategory(
  existingCategories: CustomCategory[],
  categoryId: string,
  sheetId: string,
  patch: Partial<Pick<CustomCategorySheet, 'title' | 'svgUrl' | 'baseSheetB64' | 'inlineSvg' | 'suggestedColors'>>,
  nowMs: number = Date.now(),
): { updatedCategory: CustomCategory | null; nextCategories: CustomCategory[] } {
  const existing = existingCategories.find((cat) => cat.id === categoryId);
  if (!existing) return { updatedCategory: null, nextCategories: existingCategories };
  let matched = false;
  const nextSheets = existing.sheets.map((s) => {
    if (s.id !== sheetId) return s;
    matched = true;
    const next = { ...s, ...patch };
    if (patch.baseSheetB64) {
      delete next.inlineSvg;
    }
    return next;
  });
  if (!matched) return { updatedCategory: null, nextCategories: existingCategories };
  const updatedCategory: CustomCategory = {
    ...existing,
    updatedAtMs: nowMs,
    sheets: nextSheets,
  };
  const nextCategories = existingCategories.map((cat) =>
    cat.id === categoryId ? updatedCategory : cat,
  );
  return { updatedCategory, nextCategories };
}

/**
 * Removes a single sheet from a custom category without deleting the category itself.
 */
export function removeSheetFromCustomCategory(
  existingCategories: CustomCategory[],
  categoryId: string,
  sheetId: string,
  nowMs: number = Date.now(),
): { updatedCategory: CustomCategory | null; nextCategories: CustomCategory[] } {
  const existing = existingCategories.find((cat) => cat.id === categoryId);
  if (!existing) return { updatedCategory: null, nextCategories: existingCategories };
  const updatedCategory: CustomCategory = {
    ...existing,
    updatedAtMs: nowMs,
    sheets: existing.sheets.filter((s) => s.id !== sheetId),
  };
  const nextCategories = existingCategories.map((cat) =>
    cat.id === categoryId ? updatedCategory : cat,
  );
  return { updatedCategory, nextCategories };
}

/**
 * Merges imported custom template categories into existing categories without duplicating sheet IDs.
 */
export async function mergeImportedCustomCategories(
  existingCategories: readonly CustomCategory[],
  importedCategories: readonly CustomCategory[],
): Promise<{ nextCategories: CustomCategory[]; addedSheets: number; savedCategories: number }> {
  const byId = new Map<string, CustomCategory>();
  for (const cat of existingCategories) {
    byId.set(cat.id, cat);
  }
  let addedSheets = 0;
  let savedCategories = 0;
  const now = Date.now();

  for (const rawCat of importedCategories) {
    if (!rawCat || typeof rawCat.id !== 'string' || !rawCat.id.trim()) continue;
    const validSheets = Array.isArray(rawCat.sheets)
      ? rawCat.sheets.filter(
          (s): s is CustomCategorySheet =>
            Boolean(s) &&
            typeof s.id === 'string' &&
            s.id.trim().length > 0 &&
            (typeof s.baseSheetB64 === 'string' || typeof s.inlineSvg === 'string' || typeof s.svgUrl === 'string'),
        )
      : [];
    if (validSheets.length === 0) continue;

    const existing = byId.get(rawCat.id);
    if (existing) {
      const seen = new Set(existing.sheets.map((s) => s.id));
      const novel = validSheets.filter((s) => !seen.has(s.id));
      if (novel.length === 0) continue;
      const merged: CustomCategory = {
        ...existing,
        sheets: [...novel, ...existing.sheets],
        updatedAtMs: now,
      };
      await saveCustomCategory(merged);
      byId.set(merged.id, merged);
      addedSheets += novel.length;
      savedCategories += 1;
    } else {
      const created: CustomCategory = {
        id: rawCat.id.trim(),
        label: (typeof rawCat.label === 'string' && rawCat.label.trim()) || CUSTOM_TEMPLATES_CATEGORY_LABEL,
        sourceUrl: typeof rawCat.sourceUrl === 'string' ? rawCat.sourceUrl : undefined,
        createdAtMs: typeof rawCat.createdAtMs === 'number' && rawCat.createdAtMs > 0 ? rawCat.createdAtMs : now,
        updatedAtMs: now,
        sheets: validSheets,
      };
      await saveCustomCategory(created);
      byId.set(created.id, created);
      addedSheets += validSheets.length;
      savedCategories += 1;
    }
  }

  return {
    nextCategories: Array.from(byId.values()),
    addedSheets,
    savedCategories,
  };
}

/**
 * Migrates any legacy `inlineSvg` custom template sheets inside `categories` to native
 * protobuf `baseSheetB64`, removes `inlineSvg`, and persists updated categories.
 */
export async function migrateCustomCategoriesToBaseSheet(
  categories: readonly CustomCategory[],
): Promise<{ nextCategories: CustomCategory[]; migratedSheets: number }> {
  let migratedSheets = 0;
  const nextCategories: CustomCategory[] = [];

  for (const cat of categories) {
    let catChanged = false;
    const nextSheets: CustomCategorySheet[] = [];

    for (const sheet of cat.sheets) {
      if (sheet.baseSheetB64) {
        if (sheet.inlineSvg) {
          const cleaned: CustomCategorySheet = { ...sheet };
          delete cleaned.inlineSvg;
          nextSheets.push(cleaned);
          catChanged = true;
          migratedSheets += 1;
        } else {
          nextSheets.push(sheet);
        }
        continue;
      }

      if (sheet.inlineSvg) {
        try {
          const layer = await convertSvgTextToSheetLayer(sheet.inlineSvg, sheet.id);
          const migrated: CustomCategorySheet = {
            ...sheet,
            baseSheetB64: encodeSheetLayerToBase64(layer),
          };
          delete migrated.inlineSvg;
          nextSheets.push(migrated);
          catChanged = true;
          migratedSheets += 1;
          continue;
        } catch {
          // Keep unreadable legacy sheet untouched rather than losing it
        }
      }

      nextSheets.push(sheet);
    }

    if (catChanged) {
      const updatedCat: CustomCategory = {
        ...cat,
        sheets: nextSheets,
      };
      try {
        await saveCustomCategory(updatedCat);
      } catch {
        // Ignore storage write errors in private/restricted environments
      }
      nextCategories.push(updatedCat);
    } else {
      nextCategories.push(cat);
    }
  }

  return { nextCategories, migratedSheets };
}

/**
 * Converts a CustomCategorySheet into the standard ColoringSheet shape used by the gallery.
 */
export function customSheetToColoringSheet(
  category: CustomCategory,
  sheet: CustomCategorySheet,
): ColoringSheet {
  const baseSheet = sheet.baseSheetB64
    ? decodeSheetLayerFromBase64(sheet.baseSheetB64) ?? undefined
    : undefined;
  const previewSrc =
    baseSheet && sheet.baseSheetB64 && !sheet.svgUrl
      ? `${PB_BASE64_SRC_PREFIX}${sheet.baseSheetB64}`
      : sheet.inlineSvg && !sheet.svgUrl
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(sheet.inlineSvg)}`
        : sheet.svgUrl;
  return {
    id: sheet.id,
    title: sheet.title,
    category: category.id,
    difficulty: sheet.difficulty,
    svgUrl: previewSrc,
    baseSheet,
    inlineSvg: baseSheet ? undefined : sheet.inlineSvg,
    cropPreset: sheet.cropPreset,
    suggestedColors: sheet.suggestedColors ?? [...FALLBACK_QUICK_COLORS],
    ...(category.updatedAtMs > 0
      ? { addedAt: new Date(category.updatedAtMs).toISOString() }
      : {}),
    sourceName: category.label,
    author: 'Custom Category',
    license: 'Custom',
    licenseUrl: '',
    sourceUrl: category.sourceUrl ?? '',
    adapted: false,
  };
}
