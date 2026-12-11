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
    author === 'colormesomething.com' ||
    sheet.license === 'CC0-1.0'
  ) {
    return 'originals';
  }
  if (source.includes('pastelki-assets') || source.startsWith('Pastelki')) {
    return 'pastelki';
  }
  if (source.includes('pavelkukov/coloring-pages')) {
    return 'open-archive';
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

  const orderedIds = ['originals', 'pastelki', 'open-archive', 'pokeapi', 'pokemon-tcg'];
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
          ? `Original illustrations created for Color Me Something are dedicated to the public domain under CC0-1.0. Includes ${fanArtCount} hand-drawn fan-art ${fanArtCount === 1 ? 'sheet' : 'sheets'} for personal, non-commercial use.`
          : 'Original illustrations created for Color Me Something are dedicated to the public domain under CC0-1.0.';
      groups.push({
        id,
        name: 'Color Me Something Originals',
        count: list.length,
        authors: ['colormesomething.com'],
        license: 'CC0-1.0',
        licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
        sourceLabel: 'colormesomething.com',
        sourceUrl: 'https://colormesomething.com',
        note,
      });
    } else if (id === 'pastelki') {
      groups.push({
        id,
        name: 'Pastelki Assets',
        count: list.length,
        authors: ['tobob / Pastelki Assets'],
        license: 'MIT',
        licenseUrl: 'https://github.com/tobob/pastelki-assets/blob/main/LICENSE',
        sourceLabel: 'tobob/pastelki-assets',
        sourceUrl: 'https://github.com/tobob/pastelki-assets',
        note: 'MIT-licensed vector coloring sheets. The Pastelki name and logo belong to pastelki.club.',
      });
    } else if (id === 'open-archive') {
      const sortedSheets = [...list].sort((a, b) => a.title.localeCompare(b.title));
      groups.push({
        id,
        name: 'Open Coloring Archive',
        count: list.length,
        authors: collectSortedAuthors(list, true),
        license: 'CC-BY-SA-4.0 / Public Domain',
        licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
        sourceLabel: 'pavelkukov/coloring-pages',
        sourceUrl: 'https://github.com/pavelkukov/coloring-pages',
        note: 'Public domain and CC-BY-SA-4.0 vector drawings adapted into coloring sheets.',
        expandableSheets: sortedSheets,
      });
    } else if (id === 'pokeapi') {
      groups.push({
        id,
        name: 'Pokémon Artwork (via PokéAPI)',
        count: list.length,
        authors: ['Nintendo, Creatures Inc., and GAME FREAK inc.'],
        license: 'Fan / Non-Commercial',
        licenseUrl: 'https://github.com/PokeAPI/sprites',
        sourceLabel: 'PokeAPI/sprites',
        sourceUrl: 'https://github.com/PokeAPI/sprites',
        copyrightNotice:
          'Pokémon and Pokémon character names and artwork are trademarks and copyright of Nintendo, Creatures Inc., and GAME FREAK inc. Color Me Something is unofficial and is not affiliated with or endorsed by them.',
        note: 'Vector sprites sourced via PokéAPI and adapted on-device into line art for personal, non-commercial coloring.',
      });
    } else if (id === 'pokemon-tcg') {
      groups.push({
        id,
        name: 'Pokémon TCG Card Art',
        count: list.length,
        authors: ['Nintendo, Creatures Inc., and GAME FREAK inc.'],
        license: 'Fan / Non-Commercial',
        licenseUrl: 'https://github.com/PokemonTCG/pokemon-tcg-data',
        sourceLabel: 'PokemonTCG/pokemon-tcg-data',
        sourceUrl: 'https://github.com/PokemonTCG/pokemon-tcg-data',
        copyrightNotice:
          'Pokémon and Pokémon character names and artwork are trademarks and copyright of Nintendo, Creatures Inc., and GAME FREAK inc. Color Me Something is unofficial and is not affiliated with or endorsed by them.',
        note: 'Trading card illustrations adapted into line art for personal, non-commercial coloring.',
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
