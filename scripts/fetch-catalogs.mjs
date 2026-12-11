/**
 * Build-time cached catalog builder for external coloring collections:
 *   - PokeAPI Dream World (web-only; skipped when VITE_MOBILE_BUILD=true / VITE_EXCLUDE_POKEMON=true)
 *   - Open Coloring Archive (pavelkukov/coloring-pages)
 *   - Pastelki Assets (tobob/pastelki-assets, MIT)
 *
 * Caches upstream metadata in `.cache/catalogs/` (gitignored, 7-day TTL) and gracefully
 * falls back to cached files when offline. Can be imported by Vite (`loadExternalCatalogs`)
 * or run directly via `node scripts/fetch-catalogs.mjs [--refresh]`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CACHE_DIR = path.join(ROOT, '.cache', 'catalogs');
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const DREAMWORLD_RAW_BASE =
  'https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/other/dream-world';
const OPEN_ARCHIVE_RAW_BASE =
  'https://raw.githubusercontent.com/pavelkukov/coloring-pages/master/images';
const PASTELKI_RAW_BASE = 'https://raw.githubusercontent.com/tobob/pastelki-assets/main';

const SPECIAL_POKEMON_NAMES = {
  'nidoran-f': 'Nidoran♀',
  'nidoran-m': 'Nidoran♂',
  'farfetchd': "Farfetch'd",
  'mr-mime': 'Mr. Mime',
  'ho-oh': 'Ho-Oh',
  'mime-jr': 'Mime Jr.',
  'porygon-z': 'Porygon-Z',
  'porygon2': 'Porygon2',
  'deoxys-normal': 'Deoxys',
  'wormadam-plant': 'Wormadam',
  'giratina-altered': 'Giratina',
  'shaymin-land': 'Shaymin',
  'basculin-red-striped': 'Basculin',
  'darmanitan-standard': 'Darmanitan',
  'tornadus-incarnate': 'Tornadus',
  'thundurus-incarnate': 'Thundurus',
  'landorus-incarnate': 'Landorus',
  'keldeo-ordinary': 'Keldeo',
  'meloetta-aria': 'Meloetta',
  'meowstic-male': 'Meowstic',
  'aegislash-shield': 'Aegislash',
  'pumpkaboo-average': 'Pumpkaboo',
  'gourgeist-average': 'Gourgeist',
  'zygarde-50': 'Zygarde',
  'oricorio-baile': 'Oricorio',
  'lycanroc-midday': 'Lycanroc',
  'wishiwashi-solo': 'Wishiwashi',
  'minior-red-meteor': 'Minior',
  'mimikyu-disguised': 'Mimikyu',
  'type-null': 'Type: Null',
  'jangmo-o': 'Jangmo-o',
  'hakamo-o': 'Hakamo-o',
  'kommo-o': 'Kommo-o',
  'flabebe': 'Flabébé',
  'sirfetchd': "Sirfetch'd",
  'mr-rime': 'Mr. Rime',
  'toxtricity-amped': 'Toxtricity',
  'eiscue-ice': 'Eiscue',
  'indeedee-male': 'Indeedee',
  'morpeko-full-belly': 'Morpeko',
  'urshifu-single-strike': 'Urshifu',
  'basculegion-male': 'Basculegion',
  'enamorus-incarnate': 'Enamorus',
  'oinkologne-male': 'Oinkologne',
  'maushold-family-of-four': 'Maushold',
  'squawkabilly-green-plumage': 'Squawkabilly',
  'palafin-zero': 'Palafin',
  'tatsugiri-curly': 'Tatsugiri',
  'dudunsparce-two-segment': 'Dudunsparce',
  'wo-chien': 'Wo-Chien',
  'chien-pao': 'Chien-Pao',
  'ting-lu': 'Ting-Lu',
  'chi-yu': 'Chi-Yu',
};

const OPEN_ARCHIVE_SKIP = new Set([
  'blank.svg',
  // Still under copyright in US/EU
  'peace_dove_by_picasso.svg',
  // Already bundled locally (and rotated upright where needed) in src/data/sheets.json
  'alpaca.svg',
  'bear_with_flower.svg',
  'bunny_and_eggs.svg',
  'camel.svg',
  'cartoon_frog.svg',
  'celtic_ornament_book_of_kells.svg',
  'chibi_princess.svg',
  'creazilla_dragon.svg',
  'cute_cow.svg',
  'cute_horse.svg',
  'dove.svg',
  'dragon.svg',
  'flowers_with_paisley_patterns.svg',
  'girl_with_a_pearl_earring.svg',
  'grape.svg',
  'hasma.svg',
  'jellyfish.svg',
  'juice_and_cake.svg',
  'ladybug_on_leaf.svg',
  'mosaic_heart.svg',
  'octo.svg',
  'owl.svg',
  'poppies_coloring_page.svg',
  'spring_bird.svg',
  'spring_flowers.svg',
  'sun_mandala.svg',
  'sun_mandala_2.svg',
  'zentangle_fruits_and_chalice.svg',
  // Sideways 90deg-rotated A4 print layouts upstream
  'trees.svg',
  's_s_edmund_fitzgerald.svg',
]);

/** Explicit category overrides for pavelkukov/coloring-pages entries */
const OPEN_ARCHIVE_CATEGORY_OVERRIDES = {
  // Animals
  'octo.svg': 'animals',
  'owl.svg': 'animals',
  'shark_jaws.svg': 'animals',
  'fishing_fish.svg': 'animals',
  'donkey.svg': 'animals',
  'horse_caricature.svg': 'animals',
  'dove.svg': 'animals',
  'bear_with_flower.svg': 'animals',
  'camel.svg': 'animals',
  'cute_butterfly.svg': 'animals',
  'cute_butterfly_flies_over_pumpkin.svg': 'animals',
  'cute_cow.svg': 'animals',
  'ladybug_on_leaf.svg': 'animals',
  'spring_bird.svg': 'animals',
  'b_is_for_bird.svg': 'animals',
  'jellyfish.svg': 'animals',
  'cartoon_frog.svg': 'animals',
  'alpaca.svg': 'animals',
  'octopus.svg': 'animals',
  'cute_horse.svg': 'animals',
  'hummingbird.svg': 'animals',
  'sleeping_cat.svg': 'animals',
  'butterfly_tattoo.svg': 'animals',
  // Nature
  'spring_flowers.svg': 'nature',
  'spring_rain.svg': 'nature',
  'summer_beach.svg': 'nature',
  'trees.svg': 'nature',
  'poppies_coloring_page.svg': 'nature',
  // Vehicles
  'a_is_for_airplane.svg': 'vehicles',
  's_s_edmund_fitzgerald.svg': 'vehicles',
  // Food
  'pumpkin.svg': 'food',
  'c_is_for_cake.svg': 'food',
  'd_is_for_donut.svg': 'food',
  'bitten_apple.svg': 'food',
  'grape.svg': 'food',
  'juice_and_cake.svg': 'food',
  'zentangle_fruits_and_chalice.svg': 'food',
  // People
  'boy_surfer.svg': 'people',
  'chibi_princess.svg': 'people',
  'p_is_for_princess.svg': 'people',
  'knight_on_horse.svg': 'people',
  'girl_with_a_pearl_earring.svg': 'people',
  // Mythical
  'little_pony.svg': 'mythical',
  'dragon.svg': 'mythical',
  'creazilla_dragon.svg': 'mythical',
  'kawaii_unicorn_cloud.svg': 'mythical',
  'fairy_tattoo.svg': 'mythical',
  // Holidays
  'santa_and_rudolf.svg': 'holidays',
  'bunny_and_eggs.svg': 'holidays',
  'easter_basket.svg': 'holidays',
  'easter_egg.svg': 'holidays',
  'easter_egg_with_stars.svg': 'holidays',
  'two_easter_bunnies.svg': 'holidays',
  'e_is_for_egg.svg': 'holidays',
  'gingerbread_man.svg': 'holidays',
  'snowman.svg': 'holidays',
  // Shapes
  'five_pointed_star.svg': 'shapes',
  'square.svg': 'shapes',
  'heart.svg': 'shapes',
  // Patterns
  'flowers_with_paisley_patterns.svg': 'patterns',
  'hasma.svg': 'patterns',
  'mosaic_heart.svg': 'patterns',
  'tessellation_with_triangle_and_square.svg': 'patterns',
  'celtic_ornament_book_of_kells.svg': 'patterns',
  'locked_heart.svg': 'patterns',
  'abstract_mandala.svg': 'patterns',
  'abstract_mandala_1.svg': 'patterns',
  'celtic_mandala.svg': 'patterns',
  'elephant_mandala.svg': 'patterns',
  'mandala_pattern_1.svg': 'patterns',
  'mandala_pattern_2.svg': 'patterns',
  'sun_mandala.svg': 'patterns',
  'sun_mandala_2.svg': 'patterns',
};

function classifyOpenArchiveCategory(filename, meta) {
  if (OPEN_ARCHIVE_CATEGORY_OVERRIDES[filename]) {
    return OPEN_ARCHIVE_CATEGORY_OVERRIDES[filename];
  }
  const tags = new Set(
    Array.isArray(meta?.categories) ? meta.categories.map((c) => String(c).toLowerCase()) : [],
  );
  const slug = filename.toLowerCase();
  if (tags.has('mandala') || tags.has('mosaic') || tags.has('paisley') || tags.has('zentangle') || tags.has('celtic')) {
    return 'patterns';
  }
  if (tags.has('shapes')) return 'shapes';
  if (tags.has('christmas') || tags.has('easter') || tags.has('halloween') || tags.has('snow')) {
    return 'holidays';
  }
  if (tags.has('magic-animals') || tags.has('dragon') || tags.has('unicorn') || slug.includes('fairy')) {
    return 'mythical';
  }
  if (tags.has('ships') || slug.includes('airplane') || slug.includes('train') || slug.includes('car')) {
    return 'vehicles';
  }
  if (tags.has('space') || slug.includes('rocket') || slug.includes('planet')) {
    return 'space';
  }
  if (tags.has('fruits') || tags.has('vegetables') || tags.has('cake') || slug.includes('donut')) {
    return 'food';
  }
  if (tags.has('animals') || tags.has('insects') || tags.has('birds') || tags.has('sea')) {
    return 'animals';
  }
  if (tags.has('flowers') || tags.has('trees') || tags.has('beach') || tags.has('spring')) {
    return 'nature';
  }
  if (tags.has('princess') || tags.has('knight') || tags.has('boy') || tags.has('vermeer')) {
    return 'people';
  }
  return 'everyday';
}

function formatTitleFromSlug(slug) {
  return slug
    .replace(/\.[^.]+$/, '')
    .replace(/[_-]+/g, ' ')
    .trim()
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function formatPokemonName(slug) {
  if (SPECIAL_POKEMON_NAMES[slug]) return SPECIAL_POKEMON_NAMES[slug];
  const titleWords = (s) =>
    s
      .split('-')
      .map((part) => (part ? part[0].toUpperCase() + part.slice(1) : ''))
      .join(' ');

  const regionalPrefixes = [
    ['-alola', 'Alolan'],
    ['-galar', 'Galarian'],
    ['-hisui', 'Hisuian'],
    ['-paldea', 'Paldean'],
  ];
  for (const [suffix, prefix] of regionalPrefixes) {
    if (slug.endsWith(suffix)) {
      const baseSlug = slug.slice(0, -suffix.length);
      const base = SPECIAL_POKEMON_NAMES[baseSlug] ?? titleWords(baseSlug);
      return `${prefix} ${base}`;
    }
  }
  if (slug.endsWith('-mega')) {
    const baseSlug = slug.slice(0, -5);
    return `Mega ${SPECIAL_POKEMON_NAMES[baseSlug] ?? titleWords(baseSlug)}`;
  }
  if (slug.endsWith('-mega-x') || slug.endsWith('-mega-y')) {
    const variant = slug.slice(-1).toUpperCase();
    const baseSlug = slug.slice(0, -7);
    return `Mega ${SPECIAL_POKEMON_NAMES[baseSlug] ?? titleWords(baseSlug)} ${variant}`;
  }
  if (slug.endsWith('-gmax')) {
    const baseSlug = slug.slice(0, -5);
    return `Gigantamax ${SPECIAL_POKEMON_NAMES[baseSlug] ?? titleWords(baseSlug)}`;
  }
  return titleWords(slug);
}

function isCacheFresh(filePath, forceRefresh) {
  if (forceRefresh || !fs.existsSync(filePath)) return false;
  try {
    const stat = fs.statSync(filePath);
    return Date.now() - stat.mtimeMs < CACHE_TTL_MS && stat.size > 2;
  } catch {
    return false;
  }
}

async function fetchJsonCached(cacheFilename, url, { forceRefresh = false } = {}) {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const cachePath = path.join(CACHE_DIR, cacheFilename);

  if (isCacheFresh(cachePath, forceRefresh)) {
    return JSON.parse(fs.readFileSync(cachePath, 'utf8'));
  }

  const headers = {
    Accept: 'application/json',
    'User-Agent': 'color-me-something-build',
  };
  if (url.includes('api.github.com') && process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }

  try {
    const res = await fetch(url, { headers });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} for ${url}`);
    }
    const text = await res.text();
    const parsed = JSON.parse(text);
    fs.writeFileSync(cachePath, text, 'utf8');
    return parsed;
  } catch (err) {
    if (fs.existsSync(cachePath)) {
      return JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    }
    console.warn(`[fetch-catalogs] Could not load ${cacheFilename}: ${err.message}`);
    return null;
  }
}

async function buildPokemonDreamWorldSheets(options) {
  // Fetch all Pokémon entries (1..1025 standard + 10001+ regional/alternate forms)
  const pokemonListData = await fetchJsonCached(
    'pokeapi-pokemon.json',
    'https://pokeapi.co/api/v2/pokemon?limit=2000',
    options,
  );
  // Use GitHub Git Trees API on the dream-world subtree to avoid the 1,000-item /contents/ cap
  const otherDirEntries = await fetchJsonCached(
    'dreamworld-parent.json',
    'https://api.github.com/repos/PokeAPI/sprites/contents/sprites/pokemon/other?ref=master',
    options,
  );
  const dwDirSha = Array.isArray(otherDirEntries)
    ? otherDirEntries.find((entry) => entry?.name === 'dream-world')?.sha
    : null;
  const dwTree = dwDirSha
    ? await fetchJsonCached(
        'dreamworld-tree.json',
        `https://api.github.com/repos/PokeAPI/sprites/git/trees/${dwDirSha}`,
        options,
      )
    : null;

  const availableIds = new Set();
  if (Array.isArray(dwTree?.tree)) {
    for (const entry of dwTree.tree) {
      const m = typeof entry?.path === 'string' && entry.path.match(/^(\d+)\.svg$/);
      if (m) {
        const id = Number(m[1]);
        if (id >= 1) availableIds.add(id);
      }
    }
  }
  // Fallback to legacy cached contents if Git Trees API was unavailable
  if (availableIds.size === 0) {
    const dwContents = await fetchJsonCached(
      'dreamworld-contents.json',
      'https://api.github.com/repos/PokeAPI/sprites/contents/sprites/pokemon/other/dream-world?ref=master',
      options,
    );
    if (Array.isArray(dwContents)) {
      for (const entry of dwContents) {
        const m = typeof entry?.name === 'string' && entry.name.match(/^(\d+)\.svg$/);
        if (m) {
          const id = Number(m[1]);
          if (id >= 1) availableIds.add(id);
        }
      }
    }
  }
  // Offline fallback: Pokédex #1..#649 all have Dream World SVGs
  if (availableIds.size === 0) {
    for (let id = 1; id <= 649; id++) availableIds.add(id);
  }

  const pokemonNames = new Map();
  if (Array.isArray(pokemonListData?.results)) {
    for (const item of pokemonListData.results) {
      if (typeof item?.name !== 'string' || typeof item?.url !== 'string') continue;
      const idMatch = item.url.match(/\/pokemon\/(\d+)\/?$/);
      if (idMatch) {
        pokemonNames.set(Number(idMatch[1]), formatPokemonName(item.name));
      }
    }
  }
  // Offline fallback to legacy species cache if pokeapi-pokemon.json wasn't fetched
  if (pokemonNames.size === 0) {
    const legacySpeciesPath = path.join(CACHE_DIR, 'pokeapi-species.json');
    if (fs.existsSync(legacySpeciesPath)) {
      const speciesData = JSON.parse(fs.readFileSync(legacySpeciesPath, 'utf8'));
      if (Array.isArray(speciesData?.results)) {
        speciesData.results.forEach((item, index) => {
          if (typeof item?.name === 'string') {
            pokemonNames.set(index + 1, formatPokemonName(item.name));
          }
        });
      }
    }
  }

  const sortedIds = Array.from(availableIds).sort((a, b) => a - b);
  return sortedIds.map((dexId) => {
    const title = pokemonNames.get(dexId) ?? `Pokémon #${dexId}`;
    return {
      id: `pokemon-dw-${dexId}`,
      title,
      category: 'pokemon',
      difficulty: 'medium',
      svgUrl: `${DREAMWORLD_RAW_BASE}/${dexId}.svg`,
      sourceName: 'PokéAPI Dream World (PokeAPI/sprites)',
      author: 'PokeAPI / Creatures Inc.',
      license: 'Fan / Non-Commercial',
      licenseUrl: 'https://github.com/PokeAPI/sprites',
      sourceUrl: `https://github.com/PokeAPI/sprites/blob/master/sprites/pokemon/other/dream-world/${dexId}.svg`,
      adapted: false,
    };
  });
}

async function buildOpenArchiveSheets(options) {
  const collection = await fetchJsonCached(
    'pavel-collection.json',
    'https://raw.githubusercontent.com/pavelkukov/coloring-pages/master/collection.json',
    options,
  );
  if (!collection || typeof collection !== 'object') return [];

  const sheets = [];
  for (const [filename, meta] of Object.entries(collection)) {
    if (!filename.endsWith('.svg') || OPEN_ARCHIVE_SKIP.has(filename)) continue;
    const slug = filename.replace(/\.svg$/i, '');
    const author =
      typeof meta?.author === 'string' && meta.author.trim()
        ? meta.author.trim()
        : 'Open Coloring Archive';
    const isPublicDomain = author.toLowerCase() === 'public domain';
    const diffNum = Number(meta?.difficulty?.difficultyNumber ?? 0);
    const difficulty = diffNum >= 45 ? 'detailed' : diffNum >= 16 ? 'medium' : 'easy';

    sheets.push({
      id: `open-archive-${slug.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`,
      title: formatTitleFromSlug(slug),
      category: classifyOpenArchiveCategory(filename, meta),
      difficulty,
      svgUrl: `${OPEN_ARCHIVE_RAW_BASE}/${encodeURIComponent(filename)}`,
      sourceName: 'Open Coloring Archive (pavelkukov/coloring-pages)',
      author,
      license: isPublicDomain ? 'Public Domain' : 'CC-BY-SA-4.0',
      licenseUrl: isPublicDomain
        ? 'https://creativecommons.org/publicdomain/zero/1.0/'
        : 'https://creativecommons.org/licenses/by-sa/4.0/',
      sourceUrl: `https://github.com/pavelkukov/coloring-pages/blob/master/images/${encodeURIComponent(filename)}`,
      ...(typeof meta?.source === 'string' && meta.source ? { originalSource: meta.source } : {}),
      adapted: false,
    });
  }

  sheets.sort((a, b) => a.title.localeCompare(b.title));
  return sheets;
}

const PASTELKI_FOLDER_CATEGORIES = {
  zwierzeta: 'animals',
  dinozaury: 'animals',
  owady: 'animals',
  maluchy: 'animals',
  buzki: 'animals',
  morze: 'animals',
  natura: 'nature',
  pojazdy: 'vehicles',
  kosmos: 'space',
  jedzenie: 'food',
  swieta: 'holidays',
  emocje: 'people',
  dom: 'everyday',
  domki: 'everyday',
  muzyka: 'everyday',
  sport: 'everyday',
  ubrania: 'everyday',
  zabawki: 'everyday',
};

const PASTELKI_FILE_OVERRIDES = {
  'kuter-rybacki.svg': 'vehicles',
  'lodz-podwodna.svg': 'vehicles',
  'statek.svg': 'vehicles',
  'fala.svg': 'nature',
  'kotwica.svg': 'everyday',
  'smutna-chmurka.svg': 'nature',
  'smutny-deszczowy-obloczek.svg': 'nature',
  'usmiechnieta-chmurka.svg': 'nature',
  'emotikon-zdziwiona-gwiazdka.svg': 'space',
  'zyrafa-z-korona.svg': 'animals',
};

function classifyPastelkiCategory(folder, fileName) {
  const lowerFile = fileName.toLowerCase();
  if (PASTELKI_FILE_OVERRIDES[lowerFile]) {
    return PASTELKI_FILE_OVERRIDES[lowerFile];
  }
  const lowerFolder = folder.toLowerCase();
  return PASTELKI_FOLDER_CATEGORIES[lowerFolder] || 'everyday';
}

async function buildPastelkiSheets(options) {
  const tree = await fetchJsonCached(
    'pastelki-tree.json',
    'https://api.github.com/repos/tobob/pastelki-assets/git/trees/main?recursive=1',
    options,
  );
  if (!Array.isArray(tree?.tree)) return [];

  const sheets = [];
  const usedIds = new Set();

  for (const entry of tree.tree) {
    if (entry?.type !== 'blob' || typeof entry.path !== 'string') continue;
    if (!entry.path.toLowerCase().endsWith('.svg')) continue;
    const segments = entry.path.split('/');
    const fileName = segments[segments.length - 1];
    const folder = segments.length > 2 ? segments[segments.length - 2] : '';
    const baseSlug = entry.path
      .replace(/^svg\//i, '')
      .replace(/\.svg$/i, '')
      .replace(/[^a-z0-9]+/gi, '-')
      .replace(/^-+|-+$/g, '')
      .toLowerCase();
    let id = `pastelki-${baseSlug}`;
    let n = 2;
    while (usedIds.has(id)) {
      id = `pastelki-${baseSlug}-${n++}`;
    }
    usedIds.add(id);

    const encodedPath = entry.path
      .split('/')
      .map((s) => encodeURIComponent(s))
      .join('/');

    sheets.push({
      id,
      title: formatTitleFromSlug(fileName),
      category: classifyPastelkiCategory(folder, fileName),
      difficulty: 'easy',
      svgUrl: `${PASTELKI_RAW_BASE}/${encodedPath}`,
      sourceName: 'Pastelki Assets (tobob/pastelki-assets)',
      author: folder ? `Pastelki (${folder})` : 'tobob / Pastelki Assets',
      license: 'MIT',
      licenseUrl: 'https://github.com/tobob/pastelki-assets/blob/main/LICENSE',
      sourceUrl: `https://github.com/tobob/pastelki-assets/blob/main/${encodedPath}`,
      adapted: false,
    });
  }

  sheets.sort((a, b) => a.title.localeCompare(b.title));
  return sheets;
}

function buildLegacyCardSheets() {
  const cardConfigPath = path.join(ROOT, 'scripts', 'card-sheets.json');
  if (!fs.existsSync(cardConfigPath)) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(cardConfigPath, 'utf8'));
    if (!Array.isArray(raw)) return [];
    const cards = [];
    for (const item of raw) {
      if (typeof item?.id !== 'string' || typeof item?.cardId !== 'string') continue;
      const dashIdx = item.cardId.lastIndexOf('-');
      if (dashIdx <= 0) continue;
      const setId = item.cardId.slice(0, dashIdx);
      const num = item.cardId.slice(dashIdx + 1);
      const lowerSet = setId.toLowerCase();
      const cropPreset = /^(base|gym|neo|ecard|si|pop)/.test(lowerSet)
        ? 'wotc'
        : /^(sv|me)/.test(lowerSet)
          ? 'sv'
          : 'classic_modern';
      cards.push({
        id: item.id,
        title: typeof item.title === 'string' ? item.title : item.id,
        category: 'pokemon',
        difficulty: item.difficulty === 'easy' || item.difficulty === 'detailed' ? item.difficulty : 'medium',
        svgUrl: `https://images.pokemontcg.io/${encodeURIComponent(setId)}/${encodeURIComponent(num)}_hires.png`,
        cropPreset,
        sourceName: `Pokémon TCG Card (${item.cardId})`,
        author: 'Pokémon TCG',
        license: 'Fan / Non-Commercial',
        licenseUrl: 'https://github.com/PokemonTCG/pokemon-tcg-data',
        sourceUrl: `https://images.pokemontcg.io/${encodeURIComponent(setId)}/${encodeURIComponent(num)}_hires.png`,
        adapted: true,
      });
    }
    return cards;
  } catch {
    return [];
  }
}

export async function loadExternalCatalogs({
  includePokemon = true,
  forceRefresh = false,
} = {}) {
  const options = { forceRefresh };
  const [openArchiveSheets, pastelkiSheets, pokemonSheets] = await Promise.all([
    buildOpenArchiveSheets(options),
    buildPastelkiSheets(options),
    includePokemon ? buildPokemonDreamWorldSheets(options) : Promise.resolve([]),
  ]);
  const legacyCardSheets = includePokemon ? buildLegacyCardSheets() : [];

  return {
    openArchiveSheets,
    pastelkiSheets,
    pokemonSheets,
    legacyCardSheets,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const forceRefresh = process.argv.includes('--refresh');
  const includePokemon =
    process.env.VITE_MOBILE_BUILD !== 'true' && process.env.VITE_EXCLUDE_POKEMON !== 'true';
  loadExternalCatalogs({ includePokemon, forceRefresh }).then(
    ({ openArchiveSheets, pastelkiSheets, pokemonSheets }) => {
      console.log(
        `Catalogs ready: Open Archive (${openArchiveSheets.length}), Pastelki (${pastelkiSheets.length}), Dream World (${pokemonSheets.length})`,
      );
    },
  );
}
