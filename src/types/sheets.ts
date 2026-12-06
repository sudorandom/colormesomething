import rawSheets from '../data/sheets.json';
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
  | 'pokemon'
  | 'shapes'
  | 'holidays'
  | 'nature'
  | 'food'
  | 'space'
  | 'people'
  | 'everyday'
  | 'mythical'
  | 'open-archive'
  | 'pastelki';

export type SheetCategory = BuiltInCategory | (string & {});

export type SheetDifficulty = 'easy' | 'medium' | 'detailed';

export type CardCropPreset = 'fullart' | 'wotc' | 'classic_modern' | 'sv' | 'none';

export interface ColoringSheet {
  id: string;
  title: string;
  category: Exclude<SheetCategory, 'all'>;
  difficulty: SheetDifficulty;
  svgUrl: string;
  /** Optional inline SVG for locally uploaded custom category sheets */
  inlineSvg?: string;
  /** Optional crop preset for remote trading card images (standard art window vs full art) */
  cropPreset?: CardCropPreset;
  suggestedColors?: string[];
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
  'nature',
  'food',
  'space',
  'holidays',
  'mythical',
  'people',
  'everyday',
  'pastelki',
  'open-archive',
  ...(INCLUDE_POKEMON ? (['pokemon'] as BuiltInCategory[]) : []),
  'shapes',
];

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

/**
 * Builds a balanced, varied `All` ordering by pinning the default starter page first,
 * spreading stained-glass sheets inside each category, and round-robin interleaving
 * across categories so no single theme (e.g. dragons or basic shapes) dominates the top.
 */
function buildInterleavedSheets(all: ColoringSheet[]): ColoringSheet[] {
  const starterIdx = all.findIndex((s) => s.id === 'ipad-apple');
  const starter = starterIdx >= 0 ? all[starterIdx] : null;

  const buckets = new Map<string, ColoringSheet[]>();
  for (const cat of ALL_ROUND_ROBIN_ORDER) {
    buckets.set(cat, []);
  }
  for (let i = 0; i < all.length; i++) {
    if (i === starterIdx) continue;
    const sheet = all[i];
    const bucket = buckets.get(sheet.category);
    if (bucket) bucket.push(sheet);
    else buckets.set(sheet.category, [sheet]);
  }

  for (const [cat, list] of buckets.entries()) {
    buckets.set(cat, spreadStainedGlass(list));
  }

  const orderedKeys = Array.from(buckets.keys());
  const cursors = new Map<string, number>(orderedKeys.map((k) => [k, 0]));
  const result: ColoringSheet[] = starter ? [starter] : [];

  let round = 0;
  let progressed = true;
  while (progressed) {
    progressed = false;
    for (const key of orderedKeys) {
      // Keep basic geometric shapes out of the first 2 showcase rounds of "All"
      if (key === 'shapes' && round < 2) continue;
      const list = buckets.get(key)!;
      const idx = cursors.get(key)!;
      if (idx < list.length) {
        result.push(list[idx]);
        cursors.set(key, idx + 1);
        progressed = true;
      }
    }
    round++;
  }

  // Append any deferred shapes if all other buckets were smaller than 2 rounds
  for (const key of orderedKeys) {
    const list = buckets.get(key)!;
    let idx = cursors.get(key)!;
    while (idx < list.length) {
      result.push(list[idx++]);
    }
  }

  return result;
}

export const COLORING_SHEETS: ColoringSheet[] = buildInterleavedSheets([
  ...LOCAL_SHEETS,
  ...(INCLUDE_POKEMON ? pokemonSheets : []),
  ...openArchiveSheets,
  ...pastelkiSheets,
]);

export const SHEET_CATEGORIES: { id: BuiltInCategory; label: string }[] = [
  { id: 'all', label: 'All Pages' },
  ...(INCLUDE_POKEMON ? [{ id: 'pokemon' as const, label: 'Pokémon' }] : []),
  { id: 'shapes', label: 'Shapes' },
  { id: 'holidays', label: 'Holidays' },
  { id: 'nature', label: 'Nature' },
  { id: 'food', label: 'Food' },
  { id: 'space', label: 'Space' },
  { id: 'people', label: 'People' },
  { id: 'everyday', label: 'Everyday' },
  { id: 'mythical', label: 'Mythical' },
  { id: 'open-archive', label: 'Open Archive' },
  { id: 'pastelki', label: 'Pastelki' },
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

export function getSheetById(id: string): ColoringSheet | undefined {
  if (id === BLANK_SHEET_ID) return BLANK_SHEET;
  const direct = COLORING_SHEETS.find((s) => s.id === id);
  if (direct) return direct;

  if (INCLUDE_POKEMON) {
    // Backwards compatibility for previously saved `pokemon-<name>` drawings
    if (id.startsWith('pokemon-')) {
      const slug = normalizeSheetSlug(id.slice('pokemon-'.length));
      const matched = LEGACY_POKEMON_BY_SLUG.get(slug);
      if (matched) return matched;
    }
    // Backwards compatibility for previously saved `card-*` TCG drawings
    const legacyCard = LEGACY_CARD_BY_ID.get(id);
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
