import type { SheetLayer } from '../gen/coloring/v1/artwork_pb';
import rawSheets from '../data/sheets.json';
import {
  filterAvailableSheets,
  getLocalDateIso,
  isSheetAvailableOnDate,
} from '../lib/dailyDate';
import {
  legacyCardSheets,
  openArchiveSheets,
  pastelkiSheets,
  pokemonSheets,
} from 'virtual:external-catalogs';

export const INCLUDE_POKEMON: boolean =
  typeof __INCLUDE_POKEMON__ === 'boolean' ? __INCLUDE_POKEMON__ : true;

export type BuiltInCategory =
  | 'all'
  | 'animals'
  | 'nature'
  | 'vehicles'
  | 'space'
  | 'food'
  | 'people'
  | 'everyday'
  | 'mythical'
  | 'holidays'
  | 'patterns'
  | 'shapes'
  | 'pokemon';

export type SheetCategory = BuiltInCategory | (string & {});

export type SheetDifficulty = 'easy' | 'medium' | 'detailed';

export type CardCropPreset = 'fullart' | 'wotc' | 'classic_modern' | 'sv' | 'none';

export interface ColoringSheet {
  id: string;
  title: string;
  category: Exclude<SheetCategory, 'all'>;
  difficulty: SheetDifficulty;
  svgUrl: string;
  /** Native protobuf base sheet for locally uploaded custom category sheets */
  baseSheet?: SheetLayer;
  /** Legacy inline SVG fallback for unmigrated custom sheets (read-only) */
  inlineSvg?: string;
  /** Optional crop preset for remote trading card images (standard art window vs full art) */
  cropPreset?: CardCropPreset;
  suggestedColors?: string[];
  /** Optional ISO date string (e.g. '2026-12-08') so newly added pages surface first */
  addedAt?: string;
  /**
   * Optional local calendar release date (`YYYY-MM-DD`) for Daily Coloring Pages.
   * Sheets with a future `dailyDate` stay hidden from the public catalog until that local day.
   */
  dailyDate?: string;
  sourceName: string;
  author: string;
  license: string;
  licenseUrl: string;
  sourceUrl: string;
  originalSource?: string;
  adapted: boolean;
}

const LOCAL_SHEETS: ColoringSheet[] = (rawSheets as ColoringSheet[]).filter(
  (sheet) => INCLUDE_POKEMON || sheet.category !== 'pokemon',
);

const ALL_ROUND_ROBIN_ORDER: BuiltInCategory[] = [
  'animals',
  'nature',
  'vehicles',
  'food',
  'space',
  'holidays',
  'mythical',
  'people',
  'everyday',
  'patterns',
  ...(INCLUDE_POKEMON ? (['pokemon'] as BuiltInCategory[]) : []),
  'shapes',
];

function createDeterministicRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashCategorySeed(label: string, salt: number): number {
  let h = salt >>> 0;
  for (let i = 0; i < label.length; i++) {
    h = Math.imul(h ^ label.charCodeAt(i), 16777619) >>> 0;
  }
  return h || 1;
}

function deterministicShuffle<T>(items: readonly T[], seed: number): T[] {
  const out = items.slice();
  const rng = createDeterministicRng(seed);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

function spreadStainedGlass(list: ColoringSheet[]): ColoringSheet[] {
  const regular: ColoringSheet[] = [];
  const stained: ColoringSheet[] = [];
  for (const sheet of list) {
    if (sheet.id.includes('stained-glass')) stained.push(sheet);
    else regular.push(sheet);
  }
  if (stained.length === 0 || regular.length === 0) return list;
  const out: ColoringSheet[] = [];
  let r = 0;
  let s = 0;
  while (r < regular.length || s < stained.length) {
    // Emit 3 regular illustrations for every 1 stained-glass sheet so neither clusters
    for (let k = 0; k < 3 && r < regular.length; k++) {
      out.push(regular[r++]);
    }
    if (s < stained.length) {
      out.push(stained[s++]);
    }
  }
  return out;
}

export const FEATURED_ALL_IDS_BY_CATEGORY: Partial<Record<BuiltInCategory, readonly string[]>> = {
  animals: ['nature-splashing-baby-elephant', 'animals-nordic-ocean-whale'],
  nature: ['color-me-something-logo', 'nature-stained-glass-sunflower'],
  vehicles: ['everyday-happy-steam-train', 'vehicles-cozy-pine-camper'],
  food: ['food-cozy-tiny-bakery', 'food-sushi-platter'],
  ...(INCLUDE_POKEMON ? { pokemon: ['pokemon-dw-25', 'pokemon-dw-471'] } : {}),
  patterns: ['shapes-cathedral-rose-window', 'patterns-stained-glass-sun-moon'],
  shapes: ['shapes-bold-shape-castle', 'shapes-octagon'],
  holidays: ['holidays-lunar-new-year-dragon', 'holiday-valentine-bear'],
  space: ['space-nordic-mars-poster', 'space-black-hole'],
  people: ['people-soccer-player', 'chibi-princess'],
  everyday: ['everyday-cozy-rainy-window', 'everyday-sunny-treehouse'],
  mythical: ['mythical-sleeping-dragon', 'mythical-three-tailed-fox'],
};

/**
 * Builds an organic, random-feeling `All` ordering with a curated top showcase:
 * - Pins the starter page (`color-me-something-logo`) first.
 * - Emits the curated featured picks (2 per core category) across the top showcase rows
 *   in shuffled category order without back-to-back category repeats.
 * - Deterministically shuffles the remaining items inside every category (so numbered or
 *   alphabetical series like Pokémon or Open Archive never march in sequential order in `All`).
 * - Shuffles category order on every subsequent round with an anti-adjacent guard.
 */
function buildInterleavedSheets(all: ColoringSheet[]): ColoringSheet[] {
  const byId = new Map<string, ColoringSheet>();
  for (const sheet of all) {
    if (!byId.has(sheet.id)) byId.set(sheet.id, sheet);
  }

  const usedIds = new Set<string>();
  const result: ColoringSheet[] = [];

  const starter = byId.get('color-me-something-logo');
  if (starter) {
    result.push(starter);
    usedIds.add(starter.id);
  }

  // Emit curated featured picks across the top showcase rounds (1 per category in round 0,
  // 2nd pick per category in round 1) so every featured page sits near the top of "All".
  const featuredEntries = Object.entries(FEATURED_ALL_IDS_BY_CATEGORY) as [
    BuiltInCategory,
    readonly string[],
  ][];
  const featuredQueues = new Map<string, ColoringSheet[]>();
  for (const [cat, ids] of featuredEntries) {
    const queue: ColoringSheet[] = [];
    for (const id of ids) {
      if (usedIds.has(id)) continue;
      const sheet = byId.get(id);
      if (sheet) {
        queue.push(sheet);
        usedIds.add(sheet.id);
      }
    }
    if (queue.length > 0) {
      featuredQueues.set(cat, queue);
    }
  }

  const emitShuffledRound = (
    keys: string[],
    seed: number,
    pullNext: (key: string) => ColoringSheet | undefined,
  ): boolean => {
    if (keys.length === 0) return false;
    const roundOrder = deterministicShuffle(keys, seed);
    const lastCat = result.length > 0 ? result[result.length - 1].category : null;
    if (lastCat && roundOrder.length > 1 && roundOrder[0] === lastCat) {
      const swapIdx = roundOrder.findIndex((k) => k !== lastCat);
      if (swapIdx > 0) {
        const tmp = roundOrder[0];
        roundOrder[0] = roundOrder[swapIdx];
        roundOrder[swapIdx] = tmp;
      }
    }
    let emitted = false;
    for (const key of roundOrder) {
      const next = pullNext(key);
      if (next) {
        result.push(next);
        emitted = true;
      }
    }
    return emitted;
  };

  // Round 0 of featured showcase: every featured category that hasn't emitted its first pick yet
  const starterCategory = starter?.category ?? null;
  const featuredRound0Keys = Array.from(featuredQueues.keys()).filter((k) => k !== starterCategory);
  emitShuffledRound(featuredRound0Keys, 0x517cc1b7, (key) => featuredQueues.get(key)?.shift());

  // Remaining featured showcase rounds (including food's 2nd pick `food-sushi-platter`)
  let featuredRound = 1;
  while (true) {
    const remainingFeaturedKeys = Array.from(featuredQueues.keys()).filter(
      (k) => (featuredQueues.get(k)?.length ?? 0) > 0,
    );
    if (remainingFeaturedKeys.length === 0) break;
    emitShuffledRound(
      remainingFeaturedKeys,
      (0x517cc1b7 ^ Math.imul(featuredRound + 1, 0x9e3779b1)) >>> 0,
      (key) => featuredQueues.get(key)?.shift(),
    );
    featuredRound++;
  }

  // Remaining non-featured sheets across all categories
  const buckets = new Map<string, ColoringSheet[]>();
  for (const cat of ALL_ROUND_ROBIN_ORDER) {
    buckets.set(cat, []);
  }
  for (const sheet of all) {
    if (usedIds.has(sheet.id)) continue;
    const bucket = buckets.get(sheet.category);
    if (bucket) bucket.push(sheet);
    else buckets.set(sheet.category, [sheet]);
  }

  for (const [cat, list] of buckets.entries()) {
    const shuffled = deterministicShuffle(list, hashCategorySeed(cat, 0x9e3779b9));
    buckets.set(cat, spreadStainedGlass(shuffled));
  }

  const orderedKeys = Array.from(buckets.keys());
  const cursors = new Map<string, number>(orderedKeys.map((k) => [k, 0]));

  let round = 0;
  while (true) {
    const eligibleKeys = orderedKeys.filter(
      (key) => (cursors.get(key) ?? 0) < (buckets.get(key)?.length ?? 0),
    );
    if (eligibleKeys.length === 0) break;

    emitShuffledRound(
      eligibleKeys,
      (0x27d4eb2d ^ Math.imul(round + 1, 0x85ebca6b)) >>> 0,
      (key) => {
        const list = buckets.get(key)!;
        const idx = cursors.get(key)!;
        if (idx >= list.length) return undefined;
        cursors.set(key, idx + 1);
        return list[idx];
      },
    );
    round++;
  }

  return result;
}

const RAW_COLORING_SHEETS: ColoringSheet[] = [
  ...LOCAL_SHEETS,
  ...(INCLUDE_POKEMON ? pokemonSheets : []),
  ...openArchiveSheets,
  ...pastelkiSheets,
];

/** Complete catalog including future-scheduled daily pages (for midnight live-unlock & Dev Lab) */
export const ALL_RAW_COLORING_SHEETS: ColoringSheet[] = RAW_COLORING_SHEETS;

export function getAvailableCategoryOrderedSheets(
  todayIso: string = getLocalDateIso(),
): ColoringSheet[] {
  return filterAvailableSheets(RAW_COLORING_SHEETS, todayIso);
}

export function getAvailableColoringSheets(
  todayIso: string = getLocalDateIso(),
): ColoringSheet[] {
  return buildInterleavedSheets(getAvailableCategoryOrderedSheets(todayIso));
}

/** Natural per-category sheet order (e.g. Pokédex order inside the Pokémon tab), excluding future daily sheets */
export const CATEGORY_ORDERED_SHEETS: ColoringSheet[] = getAvailableCategoryOrderedSheets();

export const COLORING_SHEETS: ColoringSheet[] = getAvailableColoringSheets();

export const SHEET_CATEGORIES: { id: BuiltInCategory; label: string }[] = [
  { id: 'all', label: 'All Pages' },
  { id: 'animals', label: 'Animals' },
  { id: 'nature', label: 'Nature' },
  { id: 'vehicles', label: 'Vehicles' },
  { id: 'space', label: 'Space' },
  { id: 'food', label: 'Food' },
  { id: 'people', label: 'People' },
  { id: 'everyday', label: 'Everyday' },
  { id: 'mythical', label: 'Mythical' },
  { id: 'holidays', label: 'Holidays' },
  { id: 'patterns', label: 'Patterns' },
  { id: 'shapes', label: 'Shapes' },
  ...(INCLUDE_POKEMON ? [{ id: 'pokemon' as const, label: 'Pokémon' }] : []),
];

export interface PaletteSwatch {
  name: string;
  hex: string;
}

export const KID_PALETTE: PaletteSwatch[] = [
  { name: 'Cherry Red', hex: '#E63946' },
  { name: 'Coral', hex: '#FF6B6B' },
  { name: 'Tangerine', hex: '#F77F00' },
  { name: 'Marigold', hex: '#FCBF49' },
  { name: 'Sunflower', hex: '#FFE14D' },
  { name: 'Lime', hex: '#8AC926' },
  { name: 'Meadow Green', hex: '#2B9348' },
  { name: 'Teal', hex: '#00A896' },
  { name: 'Sky Blue', hex: '#38BDF8' },
  { name: 'Cobalt Blue', hex: '#2563EB' },
  { name: 'Indigo', hex: '#4F46E5' },
  { name: 'Grape', hex: '#9333EA' },
  { name: 'Berry Pink', hex: '#EC4899' },
  { name: 'Blossom', hex: '#F9A8D4' },
  { name: 'Warm Peach', hex: '#FDBA74' },
  { name: 'Caramel', hex: '#B4693E' },
  { name: 'Chestnut', hex: '#6F4518' },
  { name: 'Charcoal', hex: '#2B2D42' },
  { name: 'Cloud White', hex: '#FFFFFF' },
];

export const DEFAULT_QUICK_COLOR_COUNT = 6;

export const FALLBACK_QUICK_COLORS: string[] = [
  '#1C1C1E',
  '#E63946',
  '#F77F00',
  '#FFE14D',
  '#2B9348',
  '#2563EB',
];

export const BLANK_SHEET_ID = 'blank-page';

export const BLANK_SHEET: ColoringSheet = {
  id: BLANK_SHEET_ID,
  title: 'Blank Page',
  category: 'nature',
  difficulty: 'easy',
  svgUrl: '',
  suggestedColors: [...FALLBACK_QUICK_COLORS],
  sourceName: 'Free Draw',
  author: 'You',
  license: 'Free Draw',
  licenseUrl: '',
  sourceUrl: '',
  adapted: false,
};

export function isBlankSheetId(sheetId: string): boolean {
  return sheetId === BLANK_SHEET_ID;
}

function normalizeSheetSlug(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9]/g, '');
}

const LEGACY_POKEMON_BY_SLUG: Map<string, ColoringSheet> = (() => {
  const map = new Map<string, ColoringSheet>();
  if (!INCLUDE_POKEMON) return map;
  for (const sheet of pokemonSheets) {
    map.set(normalizeSheetSlug(sheet.title), sheet);
  }
  return map;
})();

const LEGACY_CARD_BY_ID: Map<string, ColoringSheet> = (() => {
  const map = new Map<string, ColoringSheet>();
  if (!INCLUDE_POKEMON) return map;
  for (const sheet of legacyCardSheets) {
    map.set(sheet.id, sheet);
  }
  return map;
})();

const SHEET_BY_ID: Map<string, ColoringSheet> = (() => {
  const map = new Map<string, ColoringSheet>();
  for (const sheet of RAW_COLORING_SHEETS) {
    if (!map.has(sheet.id)) {
      map.set(sheet.id, sheet);
    }
  }
  return map;
})();

/**
 * Optional redirect table for renamed or consolidated template IDs so older
 * saved artworks continue matching their active catalog template.
 */
export const SHEET_ID_ALIASES: Readonly<Record<string, string>> = {};

export function resolveCanonicalSheetId(id: string): string {
  if (!id || id === BLANK_SHEET_ID) return id;
  const aliased = SHEET_ID_ALIASES[id] ?? id;
  if (SHEET_BY_ID.has(aliased)) return aliased;

  if (INCLUDE_POKEMON && aliased.startsWith('pokemon-')) {
    const slug = normalizeSheetSlug(aliased.slice('pokemon-'.length));
    const matched = LEGACY_POKEMON_BY_SLUG.get(slug);
    if (matched) return matched.id;
  }

  return aliased;
}

const KNOWN_CATEGORY_PREFIXES: readonly [string, BuiltInCategory][] = [
  ['animals-', 'animals'],
  ['nature-', 'nature'],
  ['vehicles-', 'vehicles'],
  ['space-', 'space'],
  ['food-', 'food'],
  ['people-', 'people'],
  ['everyday-', 'everyday'],
  ['mythical-', 'mythical'],
  ['holidays-', 'holidays'],
  ['holiday-', 'holidays'],
  ['patterns-', 'patterns'],
  ['shapes-', 'shapes'],
  ['pokemon-', 'pokemon'],
  ['card-', 'pokemon'],
];

export function inferCategoryFromSheetId(sheetId: string): string | undefined {
  const lower = sheetId.toLowerCase();
  for (const [prefix, cat] of KNOWN_CATEGORY_PREFIXES) {
    if (lower.startsWith(prefix)) {
      if (cat === 'pokemon' && !INCLUDE_POKEMON) return undefined;
      return cat;
    }
  }
  return undefined;
}

export interface GetSheetByIdOptions {
  /** Allow resolving future-scheduled daily pages before their release date (e.g. Dev Lab review) */
  includeScheduled?: boolean;
  todayIso?: string;
}

export function getSheetById(
  id: string,
  options?: GetSheetByIdOptions,
): ColoringSheet | undefined {
  if (id === BLANK_SHEET_ID) return BLANK_SHEET;
  const canonicalId = resolveCanonicalSheetId(id);
  const direct = SHEET_BY_ID.get(canonicalId);
  if (direct) {
    if (options?.includeScheduled || isSheetAvailableOnDate(direct, options?.todayIso)) {
      return direct;
    }
    return undefined;
  }

  if (INCLUDE_POKEMON) {
    // Backwards compatibility for previously saved `card-*` TCG drawings
    const legacyCard = LEGACY_CARD_BY_ID.get(canonicalId);
    if (legacyCard) return legacyCard;
  }

  return undefined;
}

export function getDefaultPaletteForSheet(sheetId: string): string[] {
  const sheet = getSheetById(sheetId);
  if (sheet?.suggestedColors && sheet.suggestedColors.length > 0) {
    return sheet.suggestedColors.slice(0, DEFAULT_QUICK_COLOR_COUNT);
  }
  return [...FALLBACK_QUICK_COLORS];
}
