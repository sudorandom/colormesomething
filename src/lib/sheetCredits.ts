import { translate, translatePlural } from './i18n';
import type { ColoringSheet } from '../types/sheets';

export interface CreditCollectionGroup {
  id: string;
  name: string;
  count: number;
  authors: string[];
  license: string;
  licenseUrl: string;
  sourceLabel: string;
  sourceUrl: string;
  note?: string;
  copyrightNotice?: string;
  /** Optional individual sheets for collections with per-work CC-BY-SA attribution */
  expandableSheets?: readonly ColoringSheet[];
}

function classifyCollectionId(sheet: ColoringSheet): string {
  const source = sheet.sourceName || '';
  const author = sheet.author || '';
  if (
    source.includes('Original') ||
    author === 'Color Me Something' ||
    author === 'colormesomething.com'
  ) {
    return 'originals';
  }
  if (source.includes('pastelki-assets') || source.startsWith('Pastelki')) {
    return 'pastelki';
  }
  if (source.includes('pavelkukov/coloring-pages')) {
    return 'open-archive';
  }
  if (source.includes('Open Doodles')) {
    return 'open-doodles';
  }
  if (source.includes('CocoMaterial')) {
    return 'cocomaterial';
  }
  if (source.includes('BnF Gallica')) {
    return 'bnf-gallica';
  }
  if (source.includes('National Park Service')) {
    return 'nps-paleontology';
  }
  if (source.includes('NASA')) {
    return 'nasa';
  }
  if (source.includes('FreeSVG') || source.includes('Coloring Book Gallery')) {
    return 'freesvg';
  }
  if (source.includes('Classic Storybook')) {
    return 'classic-storybook';
  }
  if (source.includes('PokeAPI') || source.includes('PokéAPI')) {
    return 'pokeapi';
  }
  if (source.startsWith('Pokémon TCG Card') || author === 'Pokémon TCG') {
    return 'pokemon-tcg';
  }
  return `other:${source || author || 'unknown'}`;
}

function collectSortedAuthors(sheets: readonly ColoringSheet[], excludeGeneric = false): string[] {
  const counts = new Map<string, number>();
  for (const sheet of sheets) {
    const name = (sheet.author || '').trim();
    if (!name) continue;
    if (excludeGeneric && name.toLowerCase() === 'public domain') continue;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([name]) => name);
}

/**
 * Groups coloring sheets by collection/source so the Credits & Licenses page stays concise
 * while still preserving license notices and individual CC-BY-SA contributor attributions.
 */
export function groupSheetCredits(sheets: readonly ColoringSheet[]): CreditCollectionGroup[] {
  const buckets = new Map<string, ColoringSheet[]>();
  for (const sheet of sheets) {
    const id = classifyCollectionId(sheet);
    const list = buckets.get(id);
    if (list) list.push(sheet);
    else buckets.set(id, [sheet]);
  }

  const orderedIds = [
    'originals',
    'pastelki',
    'open-archive',
    'cocomaterial',
    'open-doodles',
    'nps-paleontology',
    'bnf-gallica',
    'nasa',
    'freesvg',
    'classic-storybook',
    'pokeapi',
    'pokemon-tcg',
  ];
  for (const id of buckets.keys()) {
    if (!orderedIds.includes(id)) orderedIds.push(id);
  }

  const groups: CreditCollectionGroup[] = [];

  for (const id of orderedIds) {
    const list = buckets.get(id);
    if (!list || list.length === 0) continue;

    if (id === 'originals') {
      const fanArtCount = list.filter((s) => s.license === 'Fan Art').length;
      const note =
        fanArtCount > 0
          ? translatePlural('credits.originalsNoteFanArt', fanArtCount)
          : translate('credits.originalsNote');
      groups.push({
        id,
        name: translate('credits.originalsName'),
        count: list.length,
        authors: ['Color Me Something'],
        license: 'CC0-1.0',
        licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
        sourceLabel: 'colormesomething.com',
        sourceUrl: 'https://colormesomething.com',
        note,
      });
    } else if (id === 'pastelki') {
      groups.push({
        id,
        name: translate('credits.pastelkiName'),
        count: list.length,
        authors: ['tobob / Pastelki Assets'],
        license: 'MIT',
        licenseUrl: 'https://github.com/tobob/pastelki-assets/blob/main/LICENSE',
        sourceLabel: 'tobob/pastelki-assets',
        sourceUrl: 'https://github.com/tobob/pastelki-assets',
        note: translate('credits.pastelkiNote'),
      });
    } else if (id === 'open-archive') {
      const sortedSheets = [...list].sort((a, b) => a.title.localeCompare(b.title));
      groups.push({
        id,
        name: translate('credits.openArchiveName'),
        count: list.length,
        authors: collectSortedAuthors(list, true),
        license: 'CC-BY-SA-4.0 / Public Domain',
        licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
        sourceLabel: 'pavelkukov/coloring-pages',
        sourceUrl: 'https://github.com/pavelkukov/coloring-pages',
        note: translate('credits.openArchiveNote'),
        expandableSheets: sortedSheets,
      });
    } else if (id === 'cocomaterial') {
      groups.push({
        id,
        name: 'CocoMaterial Hand-Drawn Illustrations',
        count: list.length,
        authors: ['CocoMaterial Contributors'],
        license: 'CC0-1.0',
        licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
        sourceLabel: 'cocomaterial.com',
        sourceUrl: 'https://cocomaterial.com',
      });
    } else if (id === 'open-doodles') {
      groups.push({
        id,
        name: 'Open Doodles',
        count: list.length,
        authors: ['Pablo Stanley'],
        license: 'CC0-1.0',
        licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
        sourceLabel: 'opendoodles.com',
        sourceUrl: 'https://www.opendoodles.com',
      });
    } else if (id === 'nps-paleontology') {
      groups.push({
        id,
        name: 'National Park Service: Prehistoric Life',
        count: list.length,
        authors: ['National Park Service (US Public Domain)'],
        license: 'Public Domain',
        licenseUrl: 'https://creativecommons.org/publicdomain/mark/1.0/',
        sourceLabel: 'Wikimedia Commons / NPS',
        sourceUrl: 'https://commons.wikimedia.org/wiki/Category:Coloring_pages',
      });
    } else if (id === 'bnf-gallica') {
      groups.push({
        id,
        name: 'BnF Gallica 1920s French Coloring Books',
        count: list.length,
        authors: collectSortedAuthors(list, true),
        license: 'Public Domain',
        licenseUrl: 'https://creativecommons.org/publicdomain/mark/1.0/',
        sourceLabel: 'BnF Gallica / Wikimedia Commons',
        sourceUrl: 'https://commons.wikimedia.org/wiki/Category:Coloring_books',
      });
    } else if (id === 'nasa') {
      groups.push({
        id,
        name: 'NASA Public Domain Coloring Books',
        count: list.length,
        authors: ['NASA (US Public Domain)'],
        license: 'Public Domain',
        licenseUrl: 'https://creativecommons.org/publicdomain/mark/1.0/',
        sourceLabel: 'Wikimedia Commons / NASA',
        sourceUrl: 'https://commons.wikimedia.org/wiki/Category:Coloring_pages_of_NASA',
      });
    } else if (id === 'freesvg') {
      groups.push({
        id,
        name: 'FreeSVG / Coloring Book Gallery',
        count: list.length,
        authors: collectSortedAuthors(list, true),
        license: 'CC0-1.0',
        licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
        sourceLabel: 'niccokunzmann/coloring-book-gallery',
        sourceUrl: 'https://github.com/niccokunzmann/coloring-book-gallery',
      });
    } else if (id === 'classic-storybook') {
      groups.push({
        id,
        name: 'Classic Storybook Illustrations',
        count: list.length,
        authors: collectSortedAuthors(list, true),
        license: 'Public Domain',
        licenseUrl: 'https://creativecommons.org/publicdomain/mark/1.0/',
        sourceLabel: 'Wikimedia Commons',
        sourceUrl: 'https://commons.wikimedia.org/',
      });
    } else if (id === 'pokeapi') {
      groups.push({
        id,
        name: translate('credits.pokeapiName'),
        count: list.length,
        authors: ['Nintendo, Creatures Inc., and GAME FREAK inc.'],
        license: 'Fan / Non-Commercial',
        licenseUrl: 'https://github.com/PokeAPI/sprites',
        sourceLabel: 'PokeAPI/sprites',
        sourceUrl: 'https://github.com/PokeAPI/sprites',
        copyrightNotice: translate('credits.pokemonCopyright'),
        note: translate('credits.pokeapiNote'),
      });
    } else if (id === 'pokemon-tcg') {
      groups.push({
        id,
        name: translate('credits.pokemonTcgName'),
        count: list.length,
        authors: ['Nintendo, Creatures Inc., and GAME FREAK inc.'],
        license: 'Fan / Non-Commercial',
        licenseUrl: 'https://github.com/PokemonTCG/pokemon-tcg-data',
        sourceLabel: 'PokemonTCG/pokemon-tcg-data',
        sourceUrl: 'https://github.com/PokemonTCG/pokemon-tcg-data',
        copyrightNotice: translate('credits.pokemonCopyright'),
        note: translate('credits.pokemonTcgNote'),
      });
    } else {
      const first = list[0];
      groups.push({
        id,
        name: first.sourceName || 'Other Sources',
        count: list.length,
        authors: collectSortedAuthors(list),
        license: first.license || 'See source',
        licenseUrl: first.licenseUrl || '',
        sourceLabel: first.sourceName || first.author || 'Source',
        sourceUrl: first.sourceUrl || '',
      });
    }
  }

  return groups;
}
