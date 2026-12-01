#!/usr/bin/env node
/**
 * Fetches curated, child-friendly SVG coloring sheets from:
 *   1. tobob/pastelki-assets (MIT License): converted cleanly to black-line coloring pages
 *   2. pavelkukov/coloring-pages (CC-BY-SA-4.0 / Public Domain): native black-line coloring pages
 *   3. PokeAPI/sprites (Dream World SVGs): converted cleanly to black-line coloring pages
 *
 * Writes:
 *   - public/sheets/<id>.svg
 *   - src/data/sheets.json
 *   - CREDITS.md
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SHEETS_DIR = path.join(ROOT, 'public', 'sheets');
const MANIFEST_PATH = path.join(ROOT, 'src', 'data', 'sheets.json');
const CREDITS_PATH = path.join(ROOT, 'CREDITS.md');

const PASTELKI_BASE = 'https://raw.githubusercontent.com/tobob/pastelki-assets/main';
const PAVELKUKOV_BASE = 'https://raw.githubusercontent.com/pavelkukov/coloring-pages/master';
const POKEAPI_DREAM_BASE =
  'https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/other/dream-world';

/** @typedef {'pokemon' | 'animals' | 'dinosaurs' | 'ocean' | 'space' | 'vehicles' | 'magic' | 'nature' | 'food'} Category */
/** @typedef {'easy' | 'medium' | 'detailed'} Difficulty */

const CURATED_PASTELKI = [
  // Animals (keep 'squirrel' first as the default landing page)
  { id: 'squirrel', title: 'Squirrel with Acorn', file: 'svg/zwierzeta/squirrel.svg', category: 'animals', difficulty: 'easy' },
  { id: 'hedgehog', title: 'Woodland Hedgehog', file: 'svg/zwierzeta/hedgehog.svg', category: 'animals', difficulty: 'easy' },
  { id: 'fox', title: 'Friendly Fox', file: 'svg/zwierzeta/fox.svg', category: 'animals', difficulty: 'easy' },
  { id: 'panda', title: 'Playful Panda', file: 'svg/zwierzeta/panda.svg', category: 'animals', difficulty: 'easy' },
  { id: 'koala', title: 'Sleepy Koala', file: 'svg/zwierzeta/koala.svg', category: 'animals', difficulty: 'easy' },
  { id: 'capybara', title: 'Chill Capybara', file: 'svg/zwierzeta/kapibara-2.svg', category: 'animals', difficulty: 'easy' },
  { id: 'lion', title: 'Happy Lion', file: 'svg/zwierzeta/lew.svg', category: 'animals', difficulty: 'easy' },
  { id: 'elephant', title: 'Gentle Elephant', file: 'svg/zwierzeta/slon.svg', category: 'animals', difficulty: 'easy' },
  { id: 'giraffe', title: 'Tall Giraffe', file: 'svg/zwierzeta/giraffe.svg', category: 'animals', difficulty: 'easy' },
  { id: 'penguin-bow', title: 'Penguin with Bow', file: 'svg/zwierzeta/pingwinek-z-kokardka.svg', category: 'animals', difficulty: 'easy' },
  { id: 'kitten', title: 'Playful Kitten', file: 'svg/maluchy/kitten.svg', category: 'animals', difficulty: 'easy' },
  { id: 'puppy-ball', title: 'Puppy with Ball', file: 'svg/maluchy/maly-pies-szczeniak-z-pilka.svg', category: 'animals', difficulty: 'easy' },
  { id: 'kangaroo-joey', title: 'Kangaroo & Joey', file: 'svg/maluchy/kangurek-z-mama.svg', category: 'animals', difficulty: 'medium' },
  { id: 'zebra', title: 'Striped Zebra', file: 'svg/zwierzeta/zebra-2.svg', category: 'animals', difficulty: 'medium' },
  { id: 'flamingo', title: 'Pink Flamingo', file: 'svg/zwierzeta/flamingo.svg', category: 'animals', difficulty: 'easy' },

  // Dinosaurs
  { id: 'long-neck-dino', title: 'Long-Neck Dinosaur', file: 'svg/dinozaury/dinozaur-z-dluga-szyja.svg', category: 'dinosaurs', difficulty: 'easy' },
  { id: 'baby-dino-egg', title: 'Baby Dino in an Egg', file: 'svg/dinozaury/dinozaurek-w-skorupce.svg', category: 'dinosaurs', difficulty: 'easy' },
  { id: 'dino-balloon', title: 'Dinosaur with Balloon', file: 'svg/dinozaury/dinozaurek-z-balonikiem.svg', category: 'dinosaurs', difficulty: 'easy' },
  { id: 'dino-flower', title: 'Dinosaur with Flower', file: 'svg/dinozaury/dinozaurek-z-kwiatkiem.svg', category: 'dinosaurs', difficulty: 'easy' },
  { id: 't-rex', title: 'Friendly T-Rex', file: 'svg/dinozaury/tyranozaur.svg', category: 'dinosaurs', difficulty: 'easy' },
  { id: 'triceratops', title: 'Triceratops', file: 'svg/dinozaury/triceratops.svg', category: 'dinosaurs', difficulty: 'easy' },
  { id: 'stegosaurus', title: 'Stegosaurus', file: 'svg/dinozaury/stegozaur.svg', category: 'dinosaurs', difficulty: 'easy' },
  { id: 'ankylosaurus', title: 'Ankylosaurus', file: 'svg/dinozaury/ankylozaur.svg', category: 'dinosaurs', difficulty: 'medium' },
  { id: 'pterodactyl', title: 'Baby Pterodactyl', file: 'svg/dinozaury/maly-pterodaktyl.svg', category: 'dinosaurs', difficulty: 'easy' },
  { id: 'parasaurolophus', title: 'Parasaurolophus', file: 'svg/dinozaury/parazaurolof.svg', category: 'dinosaurs', difficulty: 'easy' },

  // Ocean
  { id: 'sea-turtle', title: 'Sea Turtle', file: 'svg/morze/zolw-morski.svg', category: 'ocean', difficulty: 'easy' },
  { id: 'dolphin', title: 'Jumping Dolphin', file: 'svg/zwierzeta/delfin.svg', category: 'ocean', difficulty: 'easy' },
  { id: 'whale', title: 'Happy Whale', file: 'svg/zwierzeta/whale.svg', category: 'ocean', difficulty: 'easy' },
  { id: 'narwhal', title: 'Friendly Narwhal', file: 'svg/morze/narwal.svg', category: 'ocean', difficulty: 'easy' },
  { id: 'seahorse', title: 'Curly Seahorse', file: 'svg/morze/konik-morski.svg', category: 'ocean', difficulty: 'easy' },
  { id: 'friendly-shark', title: 'Smiling Shark', file: 'svg/morze/rekin.svg', category: 'ocean', difficulty: 'easy' },
  { id: 'submarine', title: 'Yellow Submarine', file: 'svg/morze/lodz-podwodna.svg', category: 'ocean', difficulty: 'easy' },
  { id: 'hermit-crab', title: 'Hermit Crab', file: 'svg/morze/rak-pustelnik.svg', category: 'ocean', difficulty: 'medium' },

  // Space
  { id: 'space-rocket', title: 'Space Rocket', file: 'svg/kosmos/kosmiczna-rakieta-z-oknem.svg', category: 'space', difficulty: 'easy' },
  { id: 'alien-planet', title: 'Friendly Alien', file: 'svg/kosmos/maly-ufoludek-na-planecie.svg', category: 'space', difficulty: 'easy' },
  { id: 'ringed-planet', title: 'Ringed Planet', file: 'svg/kosmos/planeta-z-pierscieniem.svg', category: 'space', difficulty: 'easy' },
  { id: 'astronaut-bear', title: 'Astronaut Bear', file: 'svg/kosmos/astronauta-mis.svg', category: 'space', difficulty: 'easy' },
  { id: 'moon-rover', title: 'Moon Rover', file: 'svg/kosmos/ksiezycowy-lazik.svg', category: 'space', difficulty: 'easy' },
  { id: 'flying-saucer', title: 'Flying Saucer', file: 'svg/kosmos/ufo.svg', category: 'space', difficulty: 'easy' },
  { id: 'shooting-star', title: 'Shooting Star', file: 'svg/kosmos/gwiazda-spadajaca.svg', category: 'space', difficulty: 'easy' },
  { id: 'space-telescope', title: 'Star Telescope', file: 'svg/kosmos/teleskop.svg', category: 'space', difficulty: 'medium' },

  // Vehicles
  { id: 'steam-train', title: 'Steam Train', file: 'svg/pojazdy/parowoz.svg', category: 'vehicles', difficulty: 'medium' },
  { id: 'fire-truck', title: 'Fire Truck', file: 'svg/pojazdy/woz-strazacki.svg', category: 'vehicles', difficulty: 'medium' },
  { id: 'hot-air-balloon', title: 'Hot Air Balloon', file: 'svg/pojazdy/balon-na-gorace-powietrze.svg', category: 'vehicles', difficulty: 'easy' },
  { id: 'ice-cream-truck', title: 'Ice Cream Truck', file: 'svg/pojazdy/woz-z-lodami.svg', category: 'vehicles', difficulty: 'medium' },
  { id: 'excavator', title: 'Big Excavator', file: 'svg/pojazdy/koparka.svg', category: 'vehicles', difficulty: 'medium' },
  { id: 'police-car', title: 'Police Car', file: 'svg/pojazdy/woz-policyjny.svg', category: 'vehicles', difficulty: 'easy' },
  { id: 'tractor', title: 'Farm Tractor', file: 'svg/pojazdy/traktor.svg', category: 'vehicles', difficulty: 'easy' },
  { id: 'helicopter', title: 'Rescue Helicopter', file: 'svg/pojazdy/helikopter.svg', category: 'vehicles', difficulty: 'easy' },

  // Magic
  { id: 'pastel-unicorn', title: 'Baby Unicorn', file: 'svg/zwierzeta/jednorozec.svg', category: 'magic', difficulty: 'easy' },
  { id: 'wizard-hat', title: 'Starry Wizard Hat', file: 'svg/ubrania/kapelusz-czarodzieja-z-gwiazdkami.svg', category: 'magic', difficulty: 'easy' },

  // Nature
  { id: 'rainbow', title: 'Bright Rainbow', file: 'svg/natura/rainbow.svg', category: 'nature', difficulty: 'easy' },
  { id: 'sunflower-pot', title: 'Potted Sunflower', file: 'svg/natura/slonecznik-w-doniczce.svg', category: 'nature', difficulty: 'easy' },
  { id: 'mushroom', title: 'Forest Mushroom', file: 'svg/natura/mushroom.svg', category: 'nature', difficulty: 'easy' },
  { id: 'snail-leaf', title: 'Snail on a Leaf', file: 'svg/owady/slimak-w-muszli-na-lisciu.svg', category: 'nature', difficulty: 'easy' },

  // Food & Fun
  { id: 'ice-cream-cone', title: 'Ice Cream Cone', file: 'svg/jedzenie/lody-w-rozku.svg', category: 'food', difficulty: 'easy' },
  { id: 'pizza-slice', title: 'Cheesy Pizza Slice', file: 'svg/jedzenie/pizza.svg', category: 'food', difficulty: 'easy' },
  { id: 'cool-pineapple', title: 'Cool Pineapple', file: 'svg/jedzenie/ananas-w-okularach.svg', category: 'food', difficulty: 'easy' },
  { id: 'watermelon', title: 'Sweet Watermelon', file: 'svg/jedzenie/watermelon.svg', category: 'food', difficulty: 'easy' },
  { id: 'birthday-cake', title: 'Birthday Cake', file: 'svg/jedzenie/cake.svg', category: 'food', difficulty: 'easy' },
  { id: 'treehouse', title: 'Backyard Treehouse', file: 'svg/domki/domek-na-drzewie.svg', category: 'food', difficulty: 'medium' },
  { id: 'sandcastle', title: 'Beach Sandcastle', file: 'svg/domki/zamek-z-piasku.svg', category: 'food', difficulty: 'medium' },
];

const CURATED_POKEMON = [
  // Featured trio first: Eevee, Pikachu, Glaceon
  { id: 'pokemon-eevee', title: 'Eevee', pokedexId: 133, difficulty: 'easy', strokePathIndices: [4], strokeWidth: 1.4 },
  { id: 'pokemon-pikachu', title: 'Pikachu', pokedexId: 25, difficulty: 'easy', strokePathIndices: [28, 29], strokeWidth: 1.5 },
  { id: 'pokemon-glaceon', title: 'Glaceon', pokedexId: 471, difficulty: 'medium' },

  // Complete Eeveelutions collection
  { id: 'pokemon-vaporeon', title: 'Vaporeon', pokedexId: 134, difficulty: 'medium' },
  { id: 'pokemon-jolteon', title: 'Jolteon', pokedexId: 135, difficulty: 'medium' },
  { id: 'pokemon-flareon', title: 'Flareon', pokedexId: 136, difficulty: 'medium' },
  { id: 'pokemon-espeon', title: 'Espeon', pokedexId: 196, difficulty: 'easy' },
  { id: 'pokemon-umbreon', title: 'Umbreon', pokedexId: 197, difficulty: 'medium' },
  { id: 'pokemon-leafeon', title: 'Leafeon', pokedexId: 470, difficulty: 'detailed' },
  { id: 'pokemon-sylveon', title: 'Sylveon', pokedexId: 700, difficulty: 'detailed', strokePathIndices: [7, 8], strokeWidth: 1.1 },

  // Classic starters & kid favorites
  { id: 'pokemon-bulbasaur', title: 'Bulbasaur', pokedexId: 1, difficulty: 'easy' },
  { id: 'pokemon-charmander', title: 'Charmander', pokedexId: 4, difficulty: 'easy', strokePathIndices: [9], strokeWidth: 1.4 },
  { id: 'pokemon-squirtle', title: 'Squirtle', pokedexId: 7, difficulty: 'easy' },
  { id: 'pokemon-jigglypuff', title: 'Jigglypuff', pokedexId: 39, difficulty: 'easy' },
  { id: 'pokemon-snorlax', title: 'Snorlax', pokedexId: 143, difficulty: 'easy' },
  { id: 'pokemon-psyduck', title: 'Psyduck', pokedexId: 54, difficulty: 'easy' },
  { id: 'pokemon-togepi', title: 'Togepi', pokedexId: 175, difficulty: 'easy' },
  { id: 'pokemon-piplup', title: 'Piplup', pokedexId: 393, difficulty: 'easy' },
  { id: 'pokemon-mew', title: 'Mew', pokedexId: 151, difficulty: 'easy' },
  { id: 'pokemon-pichu', title: 'Pichu', pokedexId: 172, difficulty: 'easy', strokePathIndices: [17, 18], strokeWidth: 1.4 },
  { id: 'pokemon-lapras', title: 'Lapras', pokedexId: 131, difficulty: 'medium' },
  { id: 'pokemon-torchic', title: 'Torchic', pokedexId: 255, difficulty: 'easy' },
];

const CURATED_PAVELKUKOV = [
  // Animals
  { id: 'alpaca', title: 'Fluffy Alpaca', file: 'alpaca.svg', category: 'animals', difficulty: 'easy' },
  { id: 'cartoon-frog', title: 'Happy Frog', file: 'cartoon_frog.svg', category: 'animals', difficulty: 'easy' },
  { id: 'forest-owl', title: 'Forest Owl', file: 'owl.svg', category: 'animals', difficulty: 'medium' },
  { id: 'bear-flower', title: 'Bear with Flower', file: 'bear_with_flower.svg', category: 'animals', difficulty: 'easy' },
  { id: 'cute-cow', title: 'Friendly Cow', file: 'cute_cow.svg', category: 'animals', difficulty: 'easy' },
  { id: 'sleeping-cat', title: 'Sleeping Cat', file: 'sleeping_cat.svg', category: 'animals', difficulty: 'easy' },
  { id: 'horse-butterfly', title: 'Horse & Butterfly', file: 'cute_horse.svg', category: 'animals', difficulty: 'medium' },
  { id: 'bunny-eggs', title: 'Bunny & Basket Eggs', file: 'bunny_and_eggs.svg', category: 'animals', difficulty: 'medium' },

  // Ocean
  { id: 'friendly-octopus', title: 'Friendly Octopus', file: 'octopus.svg', category: 'ocean', difficulty: 'detailed' },
  { id: 'happy-jellyfish', title: 'Happy Jellyfish', file: 'jellyfish.svg', category: 'ocean', difficulty: 'easy' },

  // Magic
  { id: 'unicorn-cloud', title: 'Unicorn on a Cloud', file: 'kawaii_unicorn_cloud.svg', category: 'magic', difficulty: 'easy' },
  { id: 'friendly-dragon', title: 'Friendly Dragon', file: 'creazilla_dragon.svg', category: 'magic', difficulty: 'medium' },
  { id: 'magical-pony', title: 'Magical Pony', file: 'little_pony.svg', category: 'magic', difficulty: 'detailed' },
  { id: 'chibi-princess', title: 'Little Princess', file: 'chibi_princess.svg', category: 'magic', difficulty: 'medium' },
  { id: 'brave-knight', title: 'Knight on Horse', file: 'knight_on_horse.svg', category: 'magic', difficulty: 'detailed' },

  // Nature
  { id: 'ladybug-leaf', title: 'Ladybug on a Leaf', file: 'ladybug_on_leaf.svg', category: 'nature', difficulty: 'easy' },
  { id: 'sunny-beach', title: 'Sunny Beach', file: 'summer_beach.svg', category: 'nature', difficulty: 'medium' },
  { id: 'winter-snowman', title: 'Winter Snowman', file: 'snowman.svg', category: 'nature', difficulty: 'medium' },
  { id: 'smiling-butterfly', title: 'Smiling Butterfly', file: 'cute_butterfly.svg', category: 'nature', difficulty: 'easy' },
  { id: 'spring-flowers', title: 'Spring Bouquet', file: 'spring_flowers.svg', category: 'nature', difficulty: 'medium' },

  // Vehicles
  { id: 'airplane-a', title: 'A is for Airplane', file: 'a_is_for_airplane.svg', category: 'vehicles', difficulty: 'medium' },

  // Food & Fun
  { id: 'cake-slice', title: 'C is for Cake', file: 'c_is_for_cake.svg', category: 'food', difficulty: 'easy' },
  { id: 'yummy-donut', title: 'D is for Donut', file: 'd_is_for_donut.svg', category: 'food', difficulty: 'easy' },
  { id: 'gingerbread-man', title: 'Gingerbread Man', file: 'gingerbread_man.svg', category: 'food', difficulty: 'easy' },
];

const PASTELKI_INK_COLORS = new Set([
  '#4b4453',
  '#3b3542',
  '#2d2a32',
  '#2b2730',
  '#222222',
  '#111111',
  '#000000',
  '#333333',
  '#3e3846',
  '#4a4453',
  '#524859',
]);

const POKEMON_INK_COLORS = new Set(['#0d131a', '#000000', '#000', 'black']);

function hexLuminance(hex) {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return 255;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * Converts a Pastelki colored illustration SVG into a crisp black-line coloring sheet.
 * Preserves shape layering using opaque white fills so overlapping shapes occlude cleanly.
 */
function convertPastelkiToLineArt(svg) {
  let out = svg;

  // Expand viewBox slightly for comfortable page margins
  out = out.replace(/viewBox="0 0 100 100"/, 'viewBox="-10 -10 120 120"');

  // Remove highlight/shine strokes and blush cheeks (both individual and grouped)
  out = out.replace(/<(path|ellipse|circle|rect)[^>]*id="pk-(?:shine|shade)[^"]*"[^>]*\/>/gi, '');
  out = out.replace(/<g[^>]*fill="#F4A3B4"[^>]*>[\s\S]*?<\/g>/gi, '');
  out = out.replace(/<(ellipse|circle)[^>]*fill="#F4A3B4"[^>]*\/>/gi, '');

  // Normalize dark outline strokes vs colored inner cover strokes
  out = out.replace(/stroke="#([0-9a-fA-F]{6})"/g, (_m, hex) => {
    const low = `#${hex.toLowerCase()}`;
    if (PASTELKI_INK_COLORS.has(low) || hexLuminance(low) < 95) {
      return 'stroke="#18181B"';
    }
    // Colored inner cover strokes (e.g. dinosaur neck/tail inner fill) become white masks
    return 'stroke="#FFFFFF"';
  });

  // Process both <g> and shape tags so grouped fills (like stegosaurus plates or rover wheels) convert cleanly
  // Keep exact Pastelki ink fills (eyes/pupils/noses) as crisp #18181B; convert colored fills (including dark
  // tires or panda limbs) into #FFFFFF so kids can fill them inside their outlines.
  out = out.replace(
    /<(g|path|ellipse|circle|rect|polygon|polyline)\b([^>]*?)(\/?)>/gi,
    (full, tag, attrs, selfClose) => {
      const fillMatch = attrs.match(/\bfill="([^"]+)"/i);
      if (!fillMatch) return full;

      const fillVal = fillMatch[1].trim().toLowerCase();
      if (fillVal === 'none' || fillVal === '#ffffff' || fillVal === '#fff' || fillVal === 'white') {
        return full;
      }

      if (PASTELKI_INK_COLORS.has(fillVal)) {
        const updated = attrs.replace(/\bfill="[^"]+"/i, 'fill="#18181B"');
        return `<${tag}${updated}${selfClose}>`;
      }

      const updated = attrs.replace(/\bfill="[^"]+"/i, 'fill="#FFFFFF"');
      return `<${tag}${updated}${selfClose}>`;
    },
  );

  return out;
}

/**
 * Converts a PokeAPI Dream World SVG into crisp black-line coloring book art.
 * Dream World SVGs separate `#0d131a` ink linework/pupils from flat colored body paths.
 * Optional `strokePathIndices` adds clean matching outlines to borderless accent features
 * (such as Pikachu's cheeks, Eevee's fluffy tail tip, or Charmander's belly).
 */
function convertPokemonDreamWorldToLineArt(svg, options = {}) {
  const { strokePathIndices = [], strokeWidth = 1.4 } = options;
  let vbW = 200;
  let vbH = 200;

  let out = svg.replace(/viewBox="([^"]+)"/i, (match, vb) => {
    const parts = vb.trim().split(/[\s,]+/).map(Number);
    if (parts.length !== 4 || parts.some(Number.isNaN)) return match;
    const [x, y, w, h] = parts;
    vbW = w;
    vbH = h;
    const pad = Math.max(w, h) * 0.06;
    return `viewBox="${(x - pad).toFixed(2)} ${(y - pad).toFixed(2)} ${(w + pad * 2).toFixed(2)} ${(h + pad * 2).toFixed(2)}"`;
  });

  const scaledStrokeWidth = ((strokeWidth * Math.max(vbW, vbH)) / 160).toFixed(2);
  const strokeSet = new Set(strokePathIndices);

  const normalizeFill = (val) => {
    const low = val.trim().toLowerCase();
    if (low === 'none') return 'none';
    if (POKEMON_INK_COLORS.has(low)) return '#18181B';
    return '#FFFFFF';
  };

  // Convert group-level fills (used by Gen 6+ Dream World SVGs like Sylveon)
  out = out.replace(/<g\b([^>]*)>/gi, (full) =>
    full.replace(/\bfill="([^"]+)"/gi, (_m, val) => `fill="${normalizeFill(val)}"`),
  );

  // Convert path fills and add crisp outlines for any borderless accent features
  let pathIdx = 0;
  out = out.replace(/<path\b([^>]*?)(\/?)>/gi, (_full, attrs, selfClose) => {
    const idx = pathIdx++;
    let updated = attrs.replace(/\bfill="([^"]+)"/gi, (_m, val) => `fill="${normalizeFill(val)}"`);
    if (strokeSet.has(idx)) {
      // Remove any existing stroke attributes to avoid duplicates
      updated = updated
        .replace(/\s*\bstroke="[^"]*"/gi, '')
        .replace(/\s*\bstroke-width="[^"]*"/gi, '')
        .replace(/\s*\bstroke-opacity="[^"]*"/gi, '')
        .replace(/\s*\bstroke-linejoin="[^"]*"/gi, '')
        .replace(/\s*\bstroke-linecap="[^"]*"/gi, '');
      updated =
        ` stroke="#18181B" stroke-opacity="1" stroke-width="${scaledStrokeWidth}" stroke-linejoin="round" stroke-linecap="round"` +
        updated;
    }
    return `<path${updated}${selfClose}>`;
  });

  return out;
}

/**
 * Ensures pavelkukov SVGs have an explicit viewBox while preserving exact geometry.
 */
function cleanPavelkukovSvg(svg) {
  let out = svg;
  if (!/viewBox=/i.test(out)) {
    const wMatch = out.match(/width="([0-9.]+)/i);
    const hMatch = out.match(/height="([0-9.]+)/i);
    if (wMatch && hMatch) {
      out = out.replace(/<svg\b/i, `<svg viewBox="0 0 ${wMatch[1]} ${hMatch[1]}"`);
    }
  }
  // Remove full-page Inkscape frame rectangle if present (e.g. cute_horse.svg)
  out = out.replace(/<rect\b[^>]*id="rect814"[^>]*\/>/gis, '');
  return out;
}

async function fetchText(url) {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to fetch ${url}: ${res.status} ${res.statusText}`);
  }
  return res.text();
}

async function mapConcurrent(items, concurrency, worker) {
  const results = new Array(items.length);
  let nextIdx = 0;
  async function runWorker() {
    while (nextIdx < items.length) {
      const idx = nextIdx++;
      results[idx] = await worker(items[idx], idx);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, runWorker));
  return results;
}

async function main() {
  await fs.mkdir(SHEETS_DIR, { recursive: true });
  await fs.mkdir(path.dirname(MANIFEST_PATH), { recursive: true });

  console.log('Fetching pavelkukov/coloring-pages collection.json...');
  const pavelCollection = JSON.parse(await fetchText(`${PAVELKUKOV_BASE}/collection.json`));

  console.log(`Downloading ${CURATED_PASTELKI.length} Pastelki sheets...`);
  const pastelkiEntries = await mapConcurrent(CURATED_PASTELKI, 8, async (item) => {
    const rawUrl = `${PASTELKI_BASE}/${item.file}`;
    const rawSvg = await fetchText(rawUrl);
    const lineArtSvg = convertPastelkiToLineArt(rawSvg);
    await fs.writeFile(path.join(SHEETS_DIR, `${item.id}.svg`), lineArtSvg, 'utf8');

    return {
      id: item.id,
      title: item.title,
      category: item.category,
      difficulty: item.difficulty,
      svgUrl: `/sheets/${item.id}.svg`,
      sourceName: 'Pastelki Assets (tobob/pastelki-assets)',
      author: 'Pastelki / tobob',
      license: 'MIT',
      licenseUrl: 'https://github.com/tobob/pastelki-assets/blob/main/LICENSE',
      sourceUrl: `https://github.com/tobob/pastelki-assets/blob/main/${item.file}`,
      adapted: true,
    };
  });

  console.log(`Downloading ${CURATED_POKEMON.length} Pokemon sheets...`);
  const pokemonEntries = await mapConcurrent(CURATED_POKEMON, 8, async (item) => {
    const rawUrl = `${POKEAPI_DREAM_BASE}/${item.pokedexId}.svg`;
    const rawSvg = await fetchText(rawUrl);
    const lineArtSvg = convertPokemonDreamWorldToLineArt(rawSvg, {
      strokePathIndices: item.strokePathIndices || [],
      strokeWidth: item.strokeWidth ?? 1.4,
    });
    await fs.writeFile(path.join(SHEETS_DIR, `${item.id}.svg`), lineArtSvg, 'utf8');

    return {
      id: item.id,
      title: item.title,
      category: 'pokemon',
      difficulty: item.difficulty,
      svgUrl: `/sheets/${item.id}.svg`,
      sourceName: 'PokéAPI Sprites (PokeAPI/sprites)',
      author: 'The Pokémon Company / PokéAPI Sprites',
      license: 'Fan / Non-Commercial',
      licenseUrl: 'https://github.com/PokeAPI/sprites',
      sourceUrl: `https://github.com/PokeAPI/sprites/blob/master/sprites/pokemon/other/dream-world/${item.pokedexId}.svg`,
      adapted: true,
    };
  });

  console.log(`Downloading ${CURATED_PAVELKUKOV.length} pavelkukov sheets...`);
  const pavelEntries = await mapConcurrent(CURATED_PAVELKUKOV, 8, async (item) => {
    const rawUrl = `${PAVELKUKOV_BASE}/images/${item.file}`;
    const rawSvg = await fetchText(rawUrl);
    const cleaned = cleanPavelkukovSvg(rawSvg);
    await fs.writeFile(path.join(SHEETS_DIR, `${item.id}.svg`), cleaned, 'utf8');

    const meta = pavelCollection[item.file] || {};
    const author = meta.author || 'Pavel Kukov / Contributors';

    return {
      id: item.id,
      title: item.title,
      category: item.category,
      difficulty: item.difficulty,
      svgUrl: `/sheets/${item.id}.svg`,
      sourceName: 'Vector Coloring Pages (pavelkukov/coloring-pages)',
      author,
      license:
        author.toLowerCase() === 'public domain' ? 'Public Domain / CC-BY-SA-4.0' : 'CC-BY-SA-4.0',
      licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
      sourceUrl: `https://github.com/pavelkukov/coloring-pages/blob/master/images/${item.file}`,
      originalSource: meta.source || undefined,
      adapted: false,
    };
  });

  // Order: Squirrel first (default sheet), then Pokémon trio & collection, then Pastelki & pavelkukov
  const [squirrelSheet, ...restPastelki] = pastelkiEntries;
  const manifest = [squirrelSheet, ...pokemonEntries, ...restPastelki, ...pavelEntries];

  // Remove any stale .svg files in public/sheets/ not in the manifest
  const validFilenames = new Set(manifest.map((s) => `${s.id}.svg`));
  const existingFiles = await fs.readdir(SHEETS_DIR);
  for (const file of existingFiles) {
    if (file.endsWith('.svg') && !validFilenames.has(file)) {
      await fs.unlink(path.join(SHEETS_DIR, file));
    }
  }

  await fs.writeFile(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  // Generate CREDITS.md for transparent attribution
  const creditsLines = [
    '# Coloring Sheet Credits & Licenses',
    '',
    'Bundled coloring sheets are curated from open-licensed vector repositories and PokéAPI Dream World vectors with child-friendly themes.',
    '',
    '| Sheet | Category | Author | License | Source |',
    '| --- | --- | --- | --- | --- |',
    ...manifest.map(
      (s) =>
        `| ${s.title} | ${s.category} | ${s.author} | [${s.license}](${s.licenseUrl}) | [${s.sourceName}](${s.sourceUrl}) |`,
    ),
    '',
    'Sheets from `tobob/pastelki-assets` (MIT) are converted from filled pastel vectors to black-line coloring pages by `scripts/sync-sheets.mjs`.',
    'Sheets from `pavelkukov/coloring-pages` are distributed under CC-BY-SA-4.0 (with individual drawings marked Public Domain where applicable).',
    'Pokémon Dream World vector illustrations are sourced from `PokeAPI/sprites` and converted into black-line coloring pages for personal, non-commercial coloring. Pokémon and all character names are trademarks of Nintendo, Creatures Inc., and GAME FREAK Inc.',
    '',
  ];
  await fs.writeFile(CREDITS_PATH, creditsLines.join('\n'), 'utf8');

  const counts = {};
  for (const s of manifest) {
    counts[s.category] = (counts[s.category] || 0) + 1;
  }
  console.log(`Done! Saved ${manifest.length} coloring sheets to public/sheets/ and src/data/sheets.json.`);
  console.log('Category counts:', counts);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
