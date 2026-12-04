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
};

const OPEN_ARCHIVE_SKIP = new Set([
  'blank.svg',
  // Still under copyright in US/EU
  'peace_dove_by_picasso.svg',
]);

function formatTitleFromSlug(slug) {
  return slug
    .replace(/\.[^.]+$/, '')
    .replace(/[_-]+/g, ' ')
    .trim()
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function formatPokemonName(slug) {
  if (SPECIAL_POKEMON_NAMES[slug]) return SPECIAL_POKEMON_NAMES[slug];
  return slug
    .split('-')
    .map((part) => (part ? part[0].toUpperCase() + part.slice(1) : ''))
    .join(' ');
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
  const speciesData = await fetchJsonCached(
    'pokeapi-species.json',
    'https://pokeapi.co/api/v2/pokemon-species?limit=649',
    options,
  );
  const dwContents = await fetchJsonCached(
    'dreamworld-contents.json',
    'https://api.github.com/repos/PokeAPI/sprites/contents/sprites/pokemon/other/dream-world?ref=master',
    options,
  );

  const availableIds = new Set();
  if (Array.isArray(dwContents)) {
    for (const entry of dwContents) {
      const m = typeof entry?.name === 'string' && entry.name.match(/^(\d+)\.svg$/);
      if (m) {
        const id = Number(m[1]);
        if (id >= 1 && id <= 649) availableIds.add(id);
      }
    }
  }
  // Fallback if GitHub API was unavailable in CI: Pokédex #1..#649 all have Dream World SVGs
  if (availableIds.size === 0) {
    for (let id = 1; id <= 649; id++) availableIds.add(id);
  }

  const speciesNames = new Map();
  if (Array.isArray(speciesData?.results)) {
    speciesData.results.forEach((item, index) => {
      if (typeof item?.name === 'string') {
        speciesNames.set(index + 1, formatPokemonName(item.name));
      }
    });
  }

  const sortedIds = Array.from(availableIds).sort((a, b) => a - b);
  return sortedIds.map((dexId) => {
    const title = speciesNames.get(dexId) ?? `Pokémon #${dexId}`;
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
      category: 'open-archive',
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
      category: 'pastelki',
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
