import rawSheets from '../data/sheets.json';
import { openArchiveSheets, pastelkiSheets, pokemonSheets } from 'virtual:external-catalogs';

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
  | 'mythical'
  | 'vehicles'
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

export const COLORING_SHEETS: ColoringSheet[] = [
  ...LOCAL_SHEETS,
  ...(INCLUDE_POKEMON ? pokemonSheets : []),
  ...openArchiveSheets,
  ...pastelkiSheets,
];

export const SHEET_CATEGORIES: { id: BuiltInCategory; label: string }[] = [
  { id: 'all', label: 'All Pages' },
  ...(INCLUDE_POKEMON ? [{ id: 'pokemon' as const, label: 'Pokémon' }] : []),
  { id: 'shapes', label: 'Shapes' },
  { id: 'holidays', label: 'Holidays' },
  { id: 'nature', label: 'Nature' },
  { id: 'food', label: 'Food' },
  { id: 'space', label: 'Space' },
  { id: 'people', label: 'People' },
  { id: 'mythical', label: 'Mythical' },
  { id: 'vehicles', label: 'Vehicles' },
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

export function getSheetById(id: string): ColoringSheet | undefined {
  if (id === BLANK_SHEET_ID) return BLANK_SHEET;
  return COLORING_SHEETS.find((s) => s.id === id);
}

export function getDefaultPaletteForSheet(sheetId: string): string[] {
  const sheet = getSheetById(sheetId);
  if (sheet?.suggestedColors && sheet.suggestedColors.length > 0) {
    return sheet.suggestedColors.slice(0, DEFAULT_QUICK_COLOR_COUNT);
  }
  return [...FALLBACK_QUICK_COLORS];
}
