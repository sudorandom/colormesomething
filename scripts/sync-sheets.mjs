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
import { generateSheetThumbs, loadSemanticRegionPlans } from './generate-sheet-thumbs.mjs';
import { compileSheets } from './compile-sheets.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SHEETS_DIR = path.join(ROOT, 'assets', 'sheets');
const MANIFEST_PATH = path.join(ROOT, 'src', 'data', 'sheets.json');
const CARD_MANIFEST_PATH = path.join(ROOT, 'src', 'data', 'card-sheets.json');
const CREDITS_PATH = path.join(ROOT, 'CREDITS.md');

const PASTELKI_BASE = 'https://raw.githubusercontent.com/tobob/pastelki-assets/main';
const PAVELKUKOV_BASE = 'https://raw.githubusercontent.com/pavelkukov/coloring-pages/master';
const POKEAPI_DREAM_BASE =
  'https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/other/dream-world';

/** @typedef {'pokemon' | 'animals' | 'dinosaurs' | 'ocean' | 'space' | 'everyday' | 'magic' | 'nature' | 'food'} Category */
/** @typedef {'easy' | 'medium' | 'detailed'} Difficulty */

const DEFAULT_LANDING_SHEET = {
  id: 'color-me-something-logo',
  title: 'Color Me Something Flower & Crayon',
  category: 'nature',
  difficulty: 'easy',
  svgUrl: '/sheets/color-me-something-logo.svg',
  suggestedColors: ['#F25C54', '#F5B731', '#4AA3E8', '#1CA89E', '#7B5CE6', '#58B957'],
  sourceName: 'colormesomething.com Original',
  author: 'colormesomething.com',
  license: 'CC0-1.0',
  licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
  sourceUrl: 'https://colormesomething.com/sheets/color-me-something-logo.svg',
  adapted: false,
};

const CUSTOM_ORIGINAL_SHEETS = [
  {
    "id": "ipad-apple",
    "title": "iPad & Apple",
    "category": "food",
    "difficulty": "easy",
    "svgUrl": "/sheets/ipad-apple.svg",
    "suggestedColors": [
      "#E63946",
      "#2B9348",
      "#FFE14D",
      "#38BDF8",
      "#8B5E3C",
      "#475569"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/ipad-apple.svg",
    "adapted": false
  },
  {
    "id": "food-sunny-banana",
    "title": "Sunny Banana",
    "category": "food",
    "difficulty": "easy",
    "svgUrl": "/sheets/food-sunny-banana.svg",
    "suggestedColors": [
      "#F6C945",
      "#9A6B4A",
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/food-sunny-banana.svg",
    "adapted": false
  },
  {
    "id": "helicopter",
    "title": "Rescue Helicopter",
    "category": "everyday",
    "difficulty": "easy",
    "svgUrl": "/sheets/helicopter.svg",
    "suggestedColors": [
      "#F6C945",
      "#E5534B",
      "#C0D8F2",
      "#A3A7AE",
      "#F77F00",
      "#2B9348"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/helicopter.svg",
    "adapted": false
  },
  {
    "id": "hedgehog",
    "title": "Woodland Hedgehog",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/hedgehog.svg",
    "suggestedColors": [
      "#D7C4B7",
      "#F4A3B4",
      "#9A6B4A",
      "#E63946",
      "#F77F00",
      "#FFE14D"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/hedgehog.svg",
    "adapted": false
  },
  {
    "id": "panda",
    "title": "Playful Panda",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/panda.svg",
    "suggestedColors": [
      "#3A3A44",
      "#FAF7F0",
      "#F4A3B4",
      "#E63946",
      "#F77F00",
      "#FFE14D"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/panda.svg",
    "adapted": false
  },
  {
    "id": "koala",
    "title": "Sleepy Koala",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/koala.svg",
    "suggestedColors": [
      "#A3A7AE",
      "#F4A3B4",
      "#F9C9D6",
      "#E3E5E8",
      "#E63946",
      "#F77F00"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/koala.svg",
    "adapted": false
  },
  {
    "id": "capybara",
    "title": "Chill Capybara",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/capybara.svg",
    "suggestedColors": [
      "#7F563B",
      "#F4A3B4",
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/capybara.svg",
    "adapted": false
  },
  {
    "id": "lion",
    "title": "Happy Lion",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/lion.svg",
    "suggestedColors": [
      "#F28C38",
      "#F6C945",
      "#F4A3B4",
      "#FBE08F",
      "#E63946",
      "#F77F00"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/lion.svg",
    "adapted": false
  },
  {
    "id": "elephant",
    "title": "Gentle Elephant",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/elephant.svg",
    "suggestedColors": [
      "#8E929A",
      "#F4A3B4",
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/elephant.svg",
    "adapted": false
  },
  {
    "id": "penguin-bow",
    "title": "Penguin with Bow",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/penguin-bow.svg",
    "suggestedColors": [
      "#F28C38",
      "#3A3A44",
      "#F29BB8",
      "#FAF7F0",
      "#E8789A",
      "#E63946"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/penguin-bow.svg",
    "adapted": false
  },
  {
    "id": "t-rex",
    "title": "Friendly T-Rex",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/t-rex.svg",
    "suggestedColors": [
      "#4FA05E",
      "#F4A3B4",
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/t-rex.svg",
    "adapted": false
  },
  {
    "id": "triceratops",
    "title": "Triceratops",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/triceratops.svg",
    "suggestedColors": [
      "#5BB36A",
      "#FFE9C7",
      "#9ED7A8",
      "#E63946",
      "#F77F00",
      "#FFE14D"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/triceratops.svg",
    "adapted": false
  },
  {
    "id": "stegosaurus",
    "title": "Stegosaurus",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/stegosaurus.svg",
    "suggestedColors": [
      "#5BB36A",
      "#F4A3B4",
      "#A9DDB1",
      "#E63946",
      "#F77F00",
      "#FFE14D"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/stegosaurus.svg",
    "adapted": false
  },
  {
    "id": "pterodactyl",
    "title": "Baby Pterodactyl",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/pterodactyl.svg",
    "suggestedColors": [
      "#5DB88A",
      "#7FCFA3",
      "#A6E0C0",
      "#CFEFDD",
      "#E63946",
      "#F77F00"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/pterodactyl.svg",
    "adapted": false
  },
  {
    "id": "parasaurolophus",
    "title": "Parasaurolophus",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/parasaurolophus.svg",
    "suggestedColors": [
      "#5BB36A",
      "#F4A3B4",
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/parasaurolophus.svg",
    "adapted": false
  },
  {
    "id": "sea-turtle",
    "title": "Sea Turtle",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/sea-turtle.svg",
    "suggestedColors": [
      "#9ED3A6",
      "#F4A3B4",
      "#5BB36A",
      "#498F55",
      "#E63946",
      "#F77F00"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/sea-turtle.svg",
    "adapted": false
  },
  {
    "id": "dolphin",
    "title": "Jumping Dolphin",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/dolphin.svg",
    "suggestedColors": [
      "#3F7BBF",
      "#F4A3B4",
      "#FFE9C7",
      "#E63946",
      "#F77F00",
      "#FFE14D"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/dolphin.svg",
    "adapted": false
  },
  {
    "id": "whale",
    "title": "Happy Whale",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/whale.svg",
    "suggestedColors": [
      "#F4A3B4",
      "#4A90D9",
      "#AECDEE",
      "#E63946",
      "#F77F00",
      "#FFE14D"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/whale.svg",
    "adapted": false
  },
  {
    "id": "narwhal",
    "title": "Friendly Narwhal",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/narwhal.svg",
    "suggestedColors": [
      "#4A90D9",
      "#F4A3B4",
      "#A9CBEE",
      "#FAF7F0",
      "#E63946",
      "#F77F00"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/narwhal.svg",
    "adapted": false
  },
  {
    "id": "seahorse",
    "title": "Curly Seahorse",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/seahorse.svg",
    "suggestedColors": [
      "#DA7E32",
      "#F4A3B4",
      "#FFE9C7",
      "#E63946",
      "#F77F00",
      "#FFE14D"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/seahorse.svg",
    "adapted": false
  },
  {
    "id": "friendly-shark",
    "title": "Smiling Shark",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/friendly-shark.svg",
    "suggestedColors": [
      "#3F7BC0",
      "#F4A3B4",
      "#DCEBFA",
      "#E63946",
      "#F77F00",
      "#FFE14D"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/friendly-shark.svg",
    "adapted": false
  },
  {
    "id": "hermit-crab",
    "title": "Hermit Crab",
    "category": "nature",
    "difficulty": "medium",
    "svgUrl": "/sheets/hermit-crab.svg",
    "suggestedColors": [
      "#F29BB8",
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348",
      "#38BDF8"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/hermit-crab.svg",
    "adapted": false
  },
  {
    "id": "snail-leaf",
    "title": "Snail on a Leaf",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/snail-leaf.svg",
    "suggestedColors": [
      "#5BB36A",
      "#F29BB8",
      "#FFE0D0",
      "#E63946",
      "#F77F00",
      "#FFE14D"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/snail-leaf.svg",
    "adapted": false
  },
  {
    "id": "nature-striped-tiger",
    "title": "Jungle Tiger",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/nature-striped-tiger.svg",
    "suggestedColors": [
      "#F28C38",
      "#F7BA88",
      "#F29BB8",
      "#4B4453",
      "#E5534B",
      "#E63946"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/nature-striped-tiger.svg",
    "adapted": false
  },
  {
    "id": "nature-happy-hippo",
    "title": "River Hippo",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/nature-happy-hippo.svg",
    "suggestedColors": [
      "#A3A7AE",
      "#4B4453",
      "#BFC2C8",
      "#F3B9C8",
      "#E63946",
      "#F77F00"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/nature-happy-hippo.svg",
    "adapted": false
  },
  {
    "id": "nature-savanna-rhino",
    "title": "Savanna Rhino",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/nature-savanna-rhino.svg",
    "suggestedColors": [
      "#9DB1C9",
      "#8497B0",
      "#F3E3C3",
      "#4B4453",
      "#E63946",
      "#F77F00"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/nature-savanna-rhino.svg",
    "adapted": false
  },
  {
    "id": "nature-tropical-parrot",
    "title": "Tropical Parrot",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/nature-tropical-parrot.svg",
    "suggestedColors": [
      "#E5534B",
      "#4B4453",
      "#4A90D9",
      "#F6C945",
      "#F9D97D",
      "#E63946"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/nature-tropical-parrot.svg",
    "adapted": false
  },
  {
    "id": "nature-graceful-swan",
    "title": "Graceful Lake Swan",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/nature-graceful-swan.svg",
    "suggestedColors": [
      "#F28C38",
      "#3A3A44",
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/nature-graceful-swan.svg",
    "adapted": false
  },
  {
    "id": "nature-coastal-pelican",
    "title": "Coastal Pelican",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/nature-coastal-pelican.svg",
    "suggestedColors": [
      "#C9CDD3",
      "#F6C945",
      "#F9DE8A",
      "#4B4453",
      "#E63946",
      "#F77F00"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/nature-coastal-pelican.svg",
    "adapted": false
  },
  {
    "id": "nature-river-beaver",
    "title": "Busy River Beaver",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/nature-river-beaver.svg",
    "suggestedColors": [
      "#C2A692",
      "#9A6B4A",
      "#4B4453",
      "#7A5238",
      "#E63946",
      "#F77F00"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/nature-river-beaver.svg",
    "adapted": false
  },
  {
    "id": "nature-forest-woodpecker",
    "title": "Forest Woodpecker",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/nature-forest-woodpecker.svg",
    "suggestedColors": [
      "#6A9FD6",
      "#A3A7AE",
      "#8CB9E8",
      "#E3D3C6",
      "#6B6B73",
      "#E5534B"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/nature-forest-woodpecker.svg",
    "adapted": false
  },
  {
    "id": "nature-white-stork",
    "title": "Meadow White Stork",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/nature-white-stork.svg",
    "suggestedColors": [
      "#3A3A44",
      "#E5534B",
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/nature-white-stork.svg",
    "adapted": false
  },
  {
    "id": "nature-meadow-deer",
    "title": "Gentle Meadow Deer",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/nature-meadow-deer.svg",
    "suggestedColors": [
      "#3A3A44",
      "#A38B78",
      "#CDBBA8",
      "#E63946",
      "#F77F00",
      "#FFE14D"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/nature-meadow-deer.svg",
    "adapted": false
  },
  {
    "id": "nature-arctic-fox",
    "title": "Snowy Arctic Fox",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/nature-arctic-fox.svg",
    "suggestedColors": [
      "#4B4453",
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348",
      "#2563EB"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/nature-arctic-fox.svg",
    "adapted": false
  },
  {
    "id": "nature-playful-monkey",
    "title": "Playful Monkey",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/nature-playful-monkey.svg",
    "suggestedColors": [
      "#C2A692",
      "#9A6B4A",
      "#4B4453",
      "#E8D2BE",
      "#E63946",
      "#F77F00"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/nature-playful-monkey.svg",
    "adapted": false
  },
  {
    "id": "nature-little-duckling",
    "title": "Little Pond Duckling",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/nature-little-duckling.svg",
    "suggestedColors": [
      "#F28C38",
      "#F6C945",
      "#4B4453",
      "#E63946",
      "#F77F00",
      "#FFE14D"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/nature-little-duckling.svg",
    "adapted": false
  },
  {
    "id": "nature-fluffy-lamb",
    "title": "Fluffy Meadow Lamb",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/nature-fluffy-lamb.svg",
    "suggestedColors": [
      "#E3D6CC",
      "#4B4453",
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/nature-fluffy-lamb.svg",
    "adapted": false
  },
  {
    "id": "nature-sea-otter",
    "title": "Floating Sea Otter",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/nature-sea-otter.svg",
    "suggestedColors": [
      "#9A6B4A",
      "#C2A692",
      "#4B4453",
      "#E63946",
      "#F77F00",
      "#FFE14D"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/nature-sea-otter.svg",
    "adapted": false
  },
  {
    "id": "nature-ocean-starfish",
    "title": "Tidepool Starfish",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/nature-ocean-starfish.svg",
    "suggestedColors": [
      "#DA7E32",
      "#4B4453",
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/nature-ocean-starfish.svg",
    "adapted": false
  },
  {
    "id": "nature-whale-shark",
    "title": "Spotted Whale Shark",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/nature-whale-shark.svg",
    "suggestedColors": [
      "#4A90D9",
      "#A9CBEE",
      "#4B4453",
      "#E63946",
      "#F77F00",
      "#FFE14D"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/nature-whale-shark.svg",
    "adapted": false
  },
  {
    "id": "nature-cool-squid",
    "title": "Ocean Giant Squid",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/nature-cool-squid.svg",
    "suggestedColors": [
      "#D5BCEB",
      "#4B4453",
      "#B792DB",
      "#E63946",
      "#F77F00",
      "#FFE14D"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/nature-cool-squid.svg",
    "adapted": false
  },
  {
    "id": "nature-sea-lion",
    "title": "Playful Sea Lion",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/nature-sea-lion.svg",
    "suggestedColors": [
      "#8E929A",
      "#4B4453",
      "#E5534B",
      "#4A90D9",
      "#E63946",
      "#F77F00"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/nature-sea-lion.svg",
    "adapted": false
  },
  {
    "id": "nature-pond-dragonfly",
    "title": "Pond Dragonfly",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/nature-pond-dragonfly.svg",
    "suggestedColors": [
      "#4A90D9",
      "#4B4453",
      "#C9DEF4",
      "#E63946",
      "#F77F00",
      "#FFE14D"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/nature-pond-dragonfly.svg",
    "adapted": false
  },
  {
    "id": "nature-glowing-firefly",
    "title": "Glowing Summer Firefly",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/nature-glowing-firefly.svg",
    "suggestedColors": [
      "#F6C945",
      "#DCEBF7",
      "#9A6B4A",
      "#4B4453",
      "#FBE9A6",
      "#E63946"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/nature-glowing-firefly.svg",
    "adapted": false
  },
  {
    "id": "nature-fuzzy-bumblebee",
    "title": "Fuzzy Bumblebee",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/nature-fuzzy-bumblebee.svg",
    "suggestedColors": [
      "#9A6B4A",
      "#F6C945",
      "#DCEBF7",
      "#4B4453",
      "#E63946",
      "#F77F00"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/nature-fuzzy-bumblebee.svg",
    "adapted": false
  },
  {
    "id": "nature-leaf-caterpillar",
    "title": "Curious Leaf Caterpillar",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/nature-leaf-caterpillar.svg",
    "suggestedColors": [
      "#5BB36A",
      "#4B4453",
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/nature-leaf-caterpillar.svg",
    "adapted": false
  },
  {
    "id": "nature-meadow-grasshopper",
    "title": "Meadow Grasshopper",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/nature-meadow-grasshopper.svg",
    "suggestedColors": [
      "#7CC688",
      "#5BB36A",
      "#F6C945",
      "#4B4453",
      "#E63946",
      "#F77F00"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/nature-meadow-grasshopper.svg",
    "adapted": false
  },
  {
    "id": "fox",
    "title": "Friendly Fox",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/fox.svg",
    "suggestedColors": [
      "#F28C38",
      "#FAF7F0",
      "#F7BA88",
      "#F4A3B4",
      "#6B5A5E",
      "#E63946"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/fox.svg",
    "adapted": false
  },
  {
    "id": "puppy-ball",
    "title": "Puppy with Ball",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/puppy-ball.svg",
    "suggestedColors": [
      "#F3E3C3",
      "#C9A57F",
      "#F4A3B4",
      "#E5534B",
      "#FFF8EC",
      "#F77F00"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/puppy-ball.svg",
    "adapted": false
  },
  {
    "id": "kangaroo-joey",
    "title": "Kangaroo & Joey",
    "category": "nature",
    "difficulty": "medium",
    "svgUrl": "/sheets/kangaroo-joey.svg",
    "suggestedColors": [
      "#D9B98E",
      "#F4A3B4",
      "#F5E6CF",
      "#E63946",
      "#F77F00",
      "#FFE14D"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/kangaroo-joey.svg",
    "adapted": false
  },
  {
    "id": "zebra",
    "title": "Striped Zebra",
    "category": "nature",
    "difficulty": "medium",
    "svgUrl": "/sheets/zebra.svg",
    "suggestedColors": [
      "#FAF7F0",
      "#6B6475",
      "#F4D9CC",
      "#3A3A44",
      "#E63946",
      "#F77F00"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/zebra.svg",
    "adapted": false
  },
  {
    "id": "long-neck-dino",
    "title": "Long-Neck Dinosaur",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/long-neck-dino.svg",
    "suggestedColors": [
      "#7FCFA3",
      "#62B88A",
      "#F4A3B4",
      "#E63946",
      "#F77F00",
      "#FFE14D"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/long-neck-dino.svg",
    "adapted": false
  },
  {
    "id": "baby-dino-egg",
    "title": "Baby Dino in an Egg",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/baby-dino-egg.svg",
    "suggestedColors": [
      "#5FAF7C",
      "#8FD6AE",
      "#F4A3B4",
      "#FFEFD0",
      "#E63946",
      "#F77F00"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/baby-dino-egg.svg",
    "adapted": false
  },
  {
    "id": "dino-balloon",
    "title": "Dinosaur with Balloon",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/dino-balloon.svg",
    "suggestedColors": [
      "#5BB36A",
      "#F29BB8",
      "#8AD097",
      "#E63946",
      "#F77F00",
      "#FFE14D"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/dino-balloon.svg",
    "adapted": false
  },
  {
    "id": "dino-flower",
    "title": "Dinosaur with Flower",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/dino-flower.svg",
    "suggestedColors": [
      "#5BB36A",
      "#F4A3B4",
      "#F6C945",
      "#E63946",
      "#F77F00",
      "#2B9348"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/dino-flower.svg",
    "adapted": false
  },
  {
    "id": "ankylosaurus",
    "title": "Ankylosaurus",
    "category": "nature",
    "difficulty": "medium",
    "svgUrl": "/sheets/ankylosaurus.svg",
    "suggestedColors": [
      "#62B88A",
      "#7FCFA3",
      "#F4A3B4",
      "#B5E8CB",
      "#E63946",
      "#F77F00"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/ankylosaurus.svg",
    "adapted": false
  },
  {
    "id": "mythical-eastern-dragon",
    "title": "Celestial Eastern Dragon",
    "category": "mythical",
    "difficulty": "medium",
    "svgUrl": "/sheets/mythical-eastern-dragon.svg",
    "suggestedColors": [
      "#E63946",
      "#FFE14D",
      "#2B9348",
      "#38BDF8",
      "#F77F00",
      "#9333EA"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/mythical-eastern-dragon.svg",
    "adapted": false
  },
  {
    "id": "mythical-wyvern",
    "title": "Mountain Wyvern",
    "category": "mythical",
    "difficulty": "medium",
    "svgUrl": "/sheets/mythical-wyvern.svg",
    "suggestedColors": [
      "#2B9348",
      "#B4693E",
      "#F77F00",
      "#FFE14D",
      "#2B2D42",
      "#94A3B8"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/mythical-wyvern.svg",
    "adapted": false
  },
  {
    "id": "mythical-ice-dragon",
    "title": "Frost Crystal Dragon",
    "category": "mythical",
    "difficulty": "detailed",
    "svgUrl": "/sheets/mythical-ice-dragon.svg",
    "suggestedColors": [
      "#38BDF8",
      "#2563EB",
      "#9333EA",
      "#E0F2FE",
      "#94A3B8",
      "#FFFFFF"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/mythical-ice-dragon.svg",
    "adapted": false
  },
  {
    "id": "mythical-fire-wyrm",
    "title": "Volcanic Fire Dragon",
    "category": "mythical",
    "difficulty": "detailed",
    "svgUrl": "/sheets/mythical-fire-wyrm.svg",
    "suggestedColors": [
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#B4693E",
      "#2B2D42",
      "#9333EA"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/mythical-fire-wyrm.svg",
    "adapted": false
  },
  {
    "id": "mythical-stained-glass-dragon",
    "title": "Stained-Glass Heraldic Dragon",
    "category": "mythical",
    "difficulty": "detailed",
    "svgUrl": "/sheets/mythical-stained-glass-dragon.svg",
    "suggestedColors": [
      "#E63946",
      "#2563EB",
      "#FFE14D",
      "#9333EA",
      "#2B9348",
      "#F77F00"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/mythical-stained-glass-dragon.svg",
    "adapted": false
  },
  {
    "id": "mythical-origami-dragon",
    "title": "Origami Paper Dragon",
    "category": "mythical",
    "difficulty": "medium",
    "svgUrl": "/sheets/mythical-origami-dragon.svg",
    "suggestedColors": [
      "#38BDF8",
      "#EC4899",
      "#FFE14D",
      "#9333EA",
      "#2B9348",
      "#F77F00"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/mythical-origami-dragon.svg",
    "adapted": false
  },
  {
    "id": "mythical-water-dragon",
    "title": "Ocean Coral Dragon",
    "category": "mythical",
    "difficulty": "medium",
    "svgUrl": "/sheets/mythical-water-dragon.svg",
    "suggestedColors": [
      "#38BDF8",
      "#2563EB",
      "#2B9348",
      "#EC4899",
      "#FFE14D",
      "#9333EA"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/mythical-water-dragon.svg",
    "adapted": false
  },
  {
    "id": "mythical-forest-dragon",
    "title": "Moss & Leaf Woodland Dragon",
    "category": "mythical",
    "difficulty": "detailed",
    "svgUrl": "/sheets/mythical-forest-dragon.svg",
    "suggestedColors": [
      "#2B9348",
      "#B4693E",
      "#FFE14D",
      "#EC4899",
      "#38BDF8",
      "#F77F00"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/mythical-forest-dragon.svg",
    "adapted": false
  },
  {
    "id": "christmas-reindeer",
    "title": "Christmas Reindeer",
    "category": "holidays",
    "difficulty": "easy",
    "svgUrl": "/sheets/christmas-reindeer.svg",
    "suggestedColors": [
      "#9A6B4A",
      "#E5534B",
      "#F4A3B4",
      "#FAF7F0",
      "#F77F00",
      "#FFE14D"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/christmas-reindeer.svg",
    "adapted": false
  },
  {
    "id": "jolly-santa",
    "title": "Jolly Santa",
    "category": "holidays",
    "difficulty": "easy",
    "svgUrl": "/sheets/jolly-santa.svg",
    "suggestedColors": [
      "#FAF7F0",
      "#E5534B",
      "#3A3A44",
      "#F6C945",
      "#F2A08A",
      "#F9C69C"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/jolly-santa.svg",
    "adapted": false
  },
  {
    "id": "winter-sled",
    "title": "Winter Sled",
    "category": "holidays",
    "difficulty": "easy",
    "svgUrl": "/sheets/winter-sled.svg",
    "suggestedColors": [
      "#E5534B",
      "#F77F00",
      "#FFE14D",
      "#2B9348",
      "#38BDF8",
      "#2563EB"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/winter-sled.svg",
    "adapted": false
  },
  {
    "id": "winter-snowflake",
    "title": "Winter Snowflake",
    "category": "holidays",
    "difficulty": "easy",
    "svgUrl": "/sheets/winter-snowflake.svg",
    "suggestedColors": [
      "#4A90D9",
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348",
      "#38BDF8"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/winter-snowflake.svg",
    "adapted": false
  },
  {
    "id": "vehicles-classic-bicycle",
    "title": "Sunny Bicycle",
    "category": "everyday",
    "difficulty": "easy",
    "svgUrl": "/sheets/vehicles-classic-bicycle.svg",
    "suggestedColors": [
      "#E63946",
      "#38BDF8",
      "#FFE14D",
      "#2B9348",
      "#B4693E",
      "#2B2D42"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/vehicles-classic-bicycle.svg",
    "adapted": false
  },
  {
    "id": "people-astronaut",
    "title": "Friendly Astronaut",
    "category": "people",
    "difficulty": "easy",
    "svgUrl": "/sheets/people-astronaut.svg",
    "suggestedColors": [
      "#38BDF8",
      "#2563EB",
      "#E63946",
      "#FFE14D",
      "#FDBA74",
      "#94A3B8"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/people-astronaut.svg",
    "adapted": false
  },
  {
    "id": "people-soccer-player",
    "title": "Soccer Player",
    "category": "people",
    "difficulty": "easy",
    "svgUrl": "/sheets/people-soccer-player.svg",
    "suggestedColors": [
      "#2B9348",
      "#2563EB",
      "#FFE14D",
      "#E63946",
      "#FDBA74",
      "#2B2D42"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/people-soccer-player.svg",
    "adapted": false
  },
  {
    "id": "people-guitar-player",
    "title": "Guitar Player",
    "category": "people",
    "difficulty": "easy",
    "svgUrl": "/sheets/people-guitar-player.svg",
    "suggestedColors": [
      "#F77F00",
      "#B4693E",
      "#38BDF8",
      "#9333EA",
      "#FDBA74",
      "#FFE14D"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/people-guitar-player.svg",
    "adapted": false
  },
  {
    "id": "people-gardener",
    "title": "Happy Gardener",
    "category": "people",
    "difficulty": "easy",
    "svgUrl": "/sheets/people-gardener.svg",
    "suggestedColors": [
      "#2B9348",
      "#FFE14D",
      "#38BDF8",
      "#EC4899",
      "#FDBA74",
      "#B4693E"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/people-gardener.svg",
    "adapted": false
  },
  {
    "id": "people-pirate",
    "title": "Friendly Pirate",
    "category": "people",
    "difficulty": "easy",
    "svgUrl": "/sheets/people-pirate.svg",
    "suggestedColors": [
      "#E63946",
      "#2B2D42",
      "#FFE14D",
      "#B4693E",
      "#38BDF8",
      "#FDBA74"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/people-pirate.svg",
    "adapted": false
  },
  {
    "id": "people-superhero",
    "title": "Little Superhero",
    "category": "people",
    "difficulty": "easy",
    "svgUrl": "/sheets/people-superhero.svg",
    "suggestedColors": [
      "#E63946",
      "#2563EB",
      "#FFE14D",
      "#38BDF8",
      "#FDBA74",
      "#9333EA"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/people-superhero.svg",
    "adapted": false
  },
  {
    "id": "people-dancer",
    "title": "Joyful Dancer",
    "category": "people",
    "difficulty": "easy",
    "svgUrl": "/sheets/people-dancer.svg",
    "suggestedColors": [
      "#EC4899",
      "#9333EA",
      "#FFE14D",
      "#38BDF8",
      "#FDBA74",
      "#B4693E"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/people-dancer.svg",
    "adapted": false
  },
  {
    "id": "people-photographer",
    "title": "Nature Photographer",
    "category": "people",
    "difficulty": "easy",
    "svgUrl": "/sheets/people-photographer.svg",
    "suggestedColors": [
      "#2B9348",
      "#B4693E",
      "#38BDF8",
      "#2B2D42",
      "#FDBA74",
      "#FFE14D"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/people-photographer.svg",
    "adapted": false
  },
  {
    "id": "people-pilot",
    "title": "Airplane Pilot",
    "category": "people",
    "difficulty": "easy",
    "svgUrl": "/sheets/people-pilot.svg",
    "suggestedColors": [
      "#B4693E",
      "#38BDF8",
      "#E63946",
      "#FFE14D",
      "#FDBA74",
      "#2563EB"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/people-pilot.svg",
    "adapted": false
  },
  {
    "id": "people-skier",
    "title": "Snowy Skier",
    "category": "people",
    "difficulty": "easy",
    "svgUrl": "/sheets/people-skier.svg",
    "suggestedColors": [
      "#38BDF8",
      "#E63946",
      "#FFE14D",
      "#2563EB",
      "#FDBA74",
      "#9333EA"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/people-skier.svg",
    "adapted": false
  },
  {
    "id": "space-planet-earth",
    "title": "Spinning Planet Earth",
    "category": "space",
    "difficulty": "easy",
    "svgUrl": "/sheets/space-planet-earth.svg",
    "suggestedColors": [
      "#4A90D9",
      "#5BB36A",
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/space-planet-earth.svg",
    "adapted": false
  },
  {
    "id": "food-flaky-croissant",
    "title": "French Butter Croissant",
    "category": "food",
    "difficulty": "easy",
    "svgUrl": "/sheets/food-flaky-croissant.svg",
    "suggestedColors": [
      "#F28C38",
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348",
      "#2563EB"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/food-flaky-croissant.svg",
    "adapted": false
  },
  {
    "id": "food-dumplings-pierogi",
    "title": "Warm Dumplings & Pierogi",
    "category": "food",
    "difficulty": "easy",
    "svgUrl": "/sheets/food-dumplings-pierogi.svg",
    "suggestedColors": [
      "#F3E3C3",
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348",
      "#2563EB"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/food-dumplings-pierogi.svg",
    "adapted": false
  },
  {
    "id": "giraffe",
    "title": "Tall Giraffe",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/giraffe.svg",
    "suggestedColors": [
      "#F6C945",
      "#9A6B4A",
      "#F4A3B4",
      "#FADF8F",
      "#E63946",
      "#F77F00"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/giraffe.svg",
    "adapted": false
  },
  {
    "id": "kitten",
    "title": "Playful Kitten",
    "category": "nature",
    "difficulty": "easy",
    "svgUrl": "/sheets/kitten.svg",
    "suggestedColors": [
      "#F28C38",
      "#F9C69C",
      "#F4A3B4",
      "#E63946",
      "#F77F00",
      "#FFE14D"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/kitten.svg",
    "adapted": false
  },
  {
    "id": "moon-rover",
    "title": "Moon Rover",
    "category": "space",
    "difficulty": "medium",
    "svgUrl": "/sheets/moon-rover.svg",
    "suggestedColors": [
      "#D3D5D9",
      "#F6C945",
      "#8DB9E8",
      "#7C8089",
      "#E63946",
      "#F77F00"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/moon-rover.svg",
    "adapted": false
  },
  {
    "id": "mythical-dragon-hatchling",
    "title": "Dragon Hatching Day",
    "category": "mythical",
    "difficulty": "easy",
    "svgUrl": "/sheets/mythical-dragon-hatchling.svg",
    "suggestedColors": [
      "#2B9348",
      "#9333EA",
      "#F77F00",
      "#FFE14D",
      "#38BDF8",
      "#EC4899"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/mythical-dragon-hatchling.svg",
    "adapted": false
  },
  {
    "id": "mythical-sleeping-dragon",
    "title": "Curled-Up Sleeping Dragon",
    "category": "mythical",
    "difficulty": "easy",
    "svgUrl": "/sheets/mythical-sleeping-dragon.svg",
    "suggestedColors": [
      "#2B9348",
      "#9333EA",
      "#F77F00",
      "#FFE14D",
      "#38BDF8",
      "#EC4899"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/mythical-sleeping-dragon.svg",
    "adapted": false
  },
  {
    "id": "mythical-flying-dragon",
    "title": "Dragon on the Breeze",
    "category": "mythical",
    "difficulty": "easy",
    "svgUrl": "/sheets/mythical-flying-dragon.svg",
    "suggestedColors": [
      "#2B9348",
      "#9333EA",
      "#F77F00",
      "#FFE14D",
      "#38BDF8",
      "#EC4899"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/mythical-flying-dragon.svg",
    "adapted": false
  },
  {
    "id": "mythical-flower-dragon",
    "title": "Dragon with a Daisy",
    "category": "mythical",
    "difficulty": "easy",
    "svgUrl": "/sheets/mythical-flower-dragon.svg",
    "suggestedColors": [
      "#2B9348",
      "#9333EA",
      "#F77F00",
      "#FFE14D",
      "#38BDF8",
      "#EC4899"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/mythical-flower-dragon.svg",
    "adapted": false
  },
  {
    "id": "magical-pony",
    "title": "Magical Pony",
    "category": "mythical",
    "difficulty": "easy",
    "svgUrl": "/sheets/magical-pony.svg",
    "suggestedColors": [
      "#F497DA",
      "#A594F9",
      "#72EFDD",
      "#FFE169",
      "#FF758F",
      "#FFFFFF"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/magical-pony.svg",
    "adapted": false
  },
  {
    "id": "mythical-storybook-dragon",
    "title": "Cozy Storybook Dragon",
    "category": "mythical",
    "difficulty": "easy",
    "svgUrl": "/sheets/mythical-storybook-dragon.svg",
    "suggestedColors": [
      "#4FA05E",
      "#F6C945",
      "#4B4453",
      "#FFE9C7",
      "#E63946",
      "#F77F00"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/mythical-storybook-dragon.svg",
    "adapted": false
  },
  {
    "id": "mythical-woodland-gnome",
    "title": "Woodland Forest Gnome",
    "category": "mythical",
    "difficulty": "easy",
    "svgUrl": "/sheets/mythical-woodland-gnome.svg",
    "suggestedColors": [
      "#4B4453",
      "#F9C69C",
      "#F29B8B",
      "#E5534B",
      "#E63946",
      "#F77F00"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/mythical-woodland-gnome.svg",
    "adapted": false
  },
  {
    "id": "mythical-griffin",
    "title": "Little Griffin",
    "category": "mythical",
    "difficulty": "easy",
    "svgUrl": "/sheets/mythical-griffin.svg",
    "suggestedColors": [
      "#9333EA",
      "#2B9348",
      "#38BDF8",
      "#FFE14D",
      "#F77F00",
      "#EC4899"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/mythical-griffin.svg",
    "adapted": false
  },
  {
    "id": "mythical-pegasus",
    "title": "Cloud-Hopping Pegasus",
    "category": "mythical",
    "difficulty": "easy",
    "svgUrl": "/sheets/mythical-pegasus.svg",
    "suggestedColors": [
      "#9333EA",
      "#2B9348",
      "#38BDF8",
      "#FFE14D",
      "#F77F00",
      "#EC4899"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/mythical-pegasus.svg",
    "adapted": false
  },
  {
    "id": "mythical-yeti",
    "title": "Snowy Mountain Yeti",
    "category": "mythical",
    "difficulty": "easy",
    "svgUrl": "/sheets/mythical-yeti.svg",
    "suggestedColors": [
      "#9333EA",
      "#2B9348",
      "#38BDF8",
      "#FFE14D",
      "#F77F00",
      "#EC4899"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/mythical-yeti.svg",
    "adapted": false
  },
  {
    "id": "mythical-cyclops",
    "title": "One-Eyed Friendly Cyclops",
    "category": "mythical",
    "difficulty": "easy",
    "svgUrl": "/sheets/mythical-cyclops.svg",
    "suggestedColors": [
      "#9333EA",
      "#2B9348",
      "#38BDF8",
      "#FFE14D",
      "#F77F00",
      "#EC4899"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/mythical-cyclops.svg",
    "adapted": false
  },
  {
    "id": "mythical-cerberus",
    "title": "Three-Headed Puppy Cerberus",
    "category": "mythical",
    "difficulty": "easy",
    "svgUrl": "/sheets/mythical-cerberus.svg",
    "suggestedColors": [
      "#9333EA",
      "#2B9348",
      "#38BDF8",
      "#FFE14D",
      "#F77F00",
      "#EC4899"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/mythical-cerberus.svg",
    "adapted": false
  },
  {
    "id": "mythical-sea-serpent",
    "title": "Gentle Sea Serpent",
    "category": "mythical",
    "difficulty": "easy",
    "svgUrl": "/sheets/mythical-sea-serpent.svg",
    "suggestedColors": [
      "#9333EA",
      "#2B9348",
      "#38BDF8",
      "#FFE14D",
      "#F77F00",
      "#EC4899"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/mythical-sea-serpent.svg",
    "adapted": false
  },
  {
    "id": "mythical-jackalope",
    "title": "Meadow Jackalope",
    "category": "mythical",
    "difficulty": "easy",
    "svgUrl": "/sheets/mythical-jackalope.svg",
    "suggestedColors": [
      "#9333EA",
      "#2B9348",
      "#38BDF8",
      "#FFE14D",
      "#F77F00",
      "#EC4899"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/mythical-jackalope.svg",
    "adapted": false
  },
  {
    "id": "mythical-gargoyle",
    "title": "Little Stone Gargoyle",
    "category": "mythical",
    "difficulty": "easy",
    "svgUrl": "/sheets/mythical-gargoyle.svg",
    "suggestedColors": [
      "#9333EA",
      "#2B9348",
      "#38BDF8",
      "#FFE14D",
      "#F77F00",
      "#EC4899"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/mythical-gargoyle.svg",
    "adapted": false
  },
  {
    "id": "mythical-three-tailed-fox",
    "title": "Three-Tailed Magic Fox",
    "category": "mythical",
    "difficulty": "easy",
    "svgUrl": "/sheets/mythical-three-tailed-fox.svg",
    "suggestedColors": [
      "#9333EA",
      "#2B9348",
      "#38BDF8",
      "#FFE14D",
      "#F77F00",
      "#EC4899"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/mythical-three-tailed-fox.svg",
    "adapted": false
  },
  {
    "id": "mythical-mushroom-sprite",
    "title": "Little Mushroom Sprite",
    "category": "mythical",
    "difficulty": "easy",
    "svgUrl": "/sheets/mythical-mushroom-sprite.svg",
    "suggestedColors": [
      "#9333EA",
      "#2B9348",
      "#38BDF8",
      "#FFE14D",
      "#F77F00",
      "#EC4899"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/mythical-mushroom-sprite.svg",
    "adapted": false
  },
  {
    "id": "everyday-kettle",
    "title": "Whistling Tea Kettle",
    "category": "everyday",
    "difficulty": "easy",
    "svgUrl": "/sheets/everyday-kettle.svg",
    "suggestedColors": [
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348",
      "#38BDF8",
      "#9333EA"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/everyday-kettle.svg",
    "adapted": false
  },
  {
    "id": "everyday-mailbox",
    "title": "You Have Mail",
    "category": "everyday",
    "difficulty": "easy",
    "svgUrl": "/sheets/everyday-mailbox.svg",
    "suggestedColors": [
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348",
      "#38BDF8",
      "#9333EA"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/everyday-mailbox.svg",
    "adapted": false
  },
  {
    "id": "everyday-birdhouse",
    "title": "Backyard Birdhouse",
    "category": "everyday",
    "difficulty": "easy",
    "svgUrl": "/sheets/everyday-birdhouse.svg",
    "suggestedColors": [
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348",
      "#38BDF8",
      "#9333EA"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/everyday-birdhouse.svg",
    "adapted": false
  },
  {
    "id": "everyday-wheelbarrow",
    "title": "Little Garden Wheelbarrow",
    "category": "everyday",
    "difficulty": "easy",
    "svgUrl": "/sheets/everyday-wheelbarrow.svg",
    "suggestedColors": [
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348",
      "#38BDF8",
      "#9333EA"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/everyday-wheelbarrow.svg",
    "adapted": false
  },
  {
    "id": "everyday-garden-trowel",
    "title": "Garden Trowel",
    "category": "everyday",
    "difficulty": "easy",
    "svgUrl": "/sheets/everyday-garden-trowel.svg",
    "suggestedColors": [
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348",
      "#38BDF8",
      "#9333EA"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/everyday-garden-trowel.svg",
    "adapted": false
  },
  {
    "id": "everyday-toolbox",
    "title": "Handy Helper Toolbox",
    "category": "everyday",
    "difficulty": "easy",
    "svgUrl": "/sheets/everyday-toolbox.svg",
    "suggestedColors": [
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348",
      "#38BDF8",
      "#9333EA"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/everyday-toolbox.svg",
    "adapted": false
  },
  {
    "id": "everyday-kite",
    "title": "Breezy Day Kite",
    "category": "everyday",
    "difficulty": "easy",
    "svgUrl": "/sheets/everyday-kite.svg",
    "suggestedColors": [
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348",
      "#38BDF8",
      "#9333EA"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/everyday-kite.svg",
    "adapted": false
  },
  {
    "id": "everyday-umbrella",
    "title": "Rainy Day Umbrella",
    "category": "everyday",
    "difficulty": "easy",
    "svgUrl": "/sheets/everyday-umbrella.svg",
    "suggestedColors": [
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348",
      "#38BDF8",
      "#9333EA"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/everyday-umbrella.svg",
    "adapted": false
  },
  {
    "id": "everyday-baseball-cap",
    "title": "Sunny Baseball Cap",
    "category": "everyday",
    "difficulty": "easy",
    "svgUrl": "/sheets/everyday-baseball-cap.svg",
    "suggestedColors": [
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348",
      "#38BDF8",
      "#9333EA"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/everyday-baseball-cap.svg",
    "adapted": false
  },
  {
    "id": "everyday-sneaker",
    "title": "Favorite Sneaker",
    "category": "everyday",
    "difficulty": "easy",
    "svgUrl": "/sheets/everyday-sneaker.svg",
    "suggestedColors": [
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348",
      "#38BDF8",
      "#9333EA"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/everyday-sneaker.svg",
    "adapted": false
  },
  {
    "id": "everyday-roller-skate",
    "title": "Roller Skate Fun",
    "category": "everyday",
    "difficulty": "easy",
    "svgUrl": "/sheets/everyday-roller-skate.svg",
    "suggestedColors": [
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348",
      "#38BDF8",
      "#9333EA"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/everyday-roller-skate.svg",
    "adapted": false
  },
  {
    "id": "everyday-tambourine",
    "title": "Shake a Tambourine",
    "category": "everyday",
    "difficulty": "easy",
    "svgUrl": "/sheets/everyday-tambourine.svg",
    "suggestedColors": [
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348",
      "#38BDF8",
      "#9333EA"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/everyday-tambourine.svg",
    "adapted": false
  },
  {
    "id": "everyday-hand-fan",
    "title": "Summer Folding Fan",
    "category": "everyday",
    "difficulty": "easy",
    "svgUrl": "/sheets/everyday-hand-fan.svg",
    "suggestedColors": [
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348",
      "#38BDF8",
      "#9333EA"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/everyday-hand-fan.svg",
    "adapted": false
  },
  {
    "id": "everyday-radio",
    "title": "Tune-In Radio",
    "category": "everyday",
    "difficulty": "easy",
    "svgUrl": "/sheets/everyday-radio.svg",
    "suggestedColors": [
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348",
      "#38BDF8",
      "#9333EA"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/everyday-radio.svg",
    "adapted": false
  },
  {
    "id": "everyday-hourglass",
    "title": "Sandy Hourglass",
    "category": "everyday",
    "difficulty": "easy",
    "svgUrl": "/sheets/everyday-hourglass.svg",
    "suggestedColors": [
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348",
      "#38BDF8",
      "#9333EA"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/everyday-hourglass.svg",
    "adapted": false
  },
  {
    "id": "everyday-magnifying-glass",
    "title": "Little Explorer Magnifying Glass",
    "category": "everyday",
    "difficulty": "easy",
    "svgUrl": "/sheets/everyday-magnifying-glass.svg",
    "suggestedColors": [
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348",
      "#38BDF8",
      "#9333EA"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/everyday-magnifying-glass.svg",
    "adapted": false
  },
  {
    "id": "everyday-binoculars",
    "title": "Birdwatching Binoculars",
    "category": "everyday",
    "difficulty": "easy",
    "svgUrl": "/sheets/everyday-binoculars.svg",
    "suggestedColors": [
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348",
      "#38BDF8",
      "#9333EA"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/everyday-binoculars.svg",
    "adapted": false
  },
  {
    "id": "everyday-paint-roller",
    "title": "Fresh-Coat Paint Roller",
    "category": "everyday",
    "difficulty": "easy",
    "svgUrl": "/sheets/everyday-paint-roller.svg",
    "suggestedColors": [
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348",
      "#38BDF8",
      "#9333EA"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/everyday-paint-roller.svg",
    "adapted": false
  },
  {
    "id": "everyday-flashlight",
    "title": "Adventure Flashlight",
    "category": "everyday",
    "difficulty": "easy",
    "svgUrl": "/sheets/everyday-flashlight.svg",
    "suggestedColors": [
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348",
      "#38BDF8",
      "#9333EA"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/everyday-flashlight.svg",
    "adapted": false
  },
  {
    "id": "everyday-key",
    "title": "My Very Own Key",
    "category": "everyday",
    "difficulty": "easy",
    "svgUrl": "/sheets/everyday-key.svg",
    "suggestedColors": [
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348",
      "#38BDF8",
      "#9333EA"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/everyday-key.svg",
    "adapted": false
  },
  {
    "id": "everyday-lunchbox",
    "title": "Picnic Lunchbox",
    "category": "everyday",
    "difficulty": "easy",
    "svgUrl": "/sheets/everyday-lunchbox.svg",
    "suggestedColors": [
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348",
      "#38BDF8",
      "#9333EA"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/everyday-lunchbox.svg",
    "adapted": false
  },
  {
    "id": "everyday-tape-measure",
    "title": "Handy Tape Measure",
    "category": "everyday",
    "difficulty": "easy",
    "svgUrl": "/sheets/everyday-tape-measure.svg",
    "suggestedColors": [
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348",
      "#38BDF8",
      "#9333EA"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/everyday-tape-measure.svg",
    "adapted": false
  },
  {
    "id": "everyday-stapler",
    "title": "School Desk Stapler",
    "category": "everyday",
    "difficulty": "easy",
    "svgUrl": "/sheets/everyday-stapler.svg",
    "suggestedColors": [
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348",
      "#38BDF8",
      "#9333EA"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/everyday-stapler.svg",
    "adapted": false
  },
  {
    "id": "everyday-camera",
    "title": "Snapshot Camera",
    "category": "everyday",
    "difficulty": "easy",
    "svgUrl": "/sheets/everyday-camera.svg",
    "suggestedColors": [
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348",
      "#38BDF8",
      "#9333EA"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/everyday-camera.svg",
    "adapted": false
  },
  {
    "id": "everyday-backpack",
    "title": "Ready-to-Go Backpack",
    "category": "everyday",
    "difficulty": "easy",
    "svgUrl": "/sheets/everyday-backpack.svg",
    "suggestedColors": [
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348",
      "#38BDF8",
      "#9333EA"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/everyday-backpack.svg",
    "adapted": false
  },
  {
    "id": "everyday-rain-boots",
    "title": "Puddle-Jumping Rain Boots",
    "category": "everyday",
    "difficulty": "easy",
    "svgUrl": "/sheets/everyday-rain-boots.svg",
    "suggestedColors": [
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348",
      "#38BDF8",
      "#9333EA"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/everyday-rain-boots.svg",
    "adapted": false
  },
  {
    "id": "everyday-watering-can",
    "title": "Garden Watering Can",
    "category": "everyday",
    "difficulty": "easy",
    "svgUrl": "/sheets/everyday-watering-can.svg",
    "suggestedColors": [
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348",
      "#38BDF8",
      "#9333EA"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/everyday-watering-can.svg",
    "adapted": false
  },
  {
    "id": "everyday-sewing-machine",
    "title": "My First Sewing Machine",
    "category": "everyday",
    "difficulty": "easy",
    "svgUrl": "/sheets/everyday-sewing-machine.svg",
    "suggestedColors": [
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348",
      "#38BDF8",
      "#9333EA"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/everyday-sewing-machine.svg",
    "adapted": false
  },
  {
    "id": "everyday-xylophone",
    "title": "Rainbow Xylophone",
    "category": "everyday",
    "difficulty": "easy",
    "svgUrl": "/sheets/everyday-xylophone.svg",
    "suggestedColors": [
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348",
      "#38BDF8",
      "#9333EA"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/everyday-xylophone.svg",
    "adapted": false
  },
  {
    "id": "everyday-badminton",
    "title": "Badminton Racket & Shuttlecock",
    "category": "everyday",
    "difficulty": "easy",
    "svgUrl": "/sheets/everyday-badminton.svg",
    "suggestedColors": [
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348",
      "#38BDF8",
      "#9333EA"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/everyday-badminton.svg",
    "adapted": false
  },
  {
    "id": "everyday-bowling",
    "title": "Bowling Ball & Pin",
    "category": "everyday",
    "difficulty": "easy",
    "svgUrl": "/sheets/everyday-bowling.svg",
    "suggestedColors": [
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348",
      "#38BDF8",
      "#9333EA"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/everyday-bowling.svg",
    "adapted": false
  },
  {
    "id": "everyday-toothbrush",
    "title": "Brush-Time Toothbrush & Paste",
    "category": "everyday",
    "difficulty": "easy",
    "svgUrl": "/sheets/everyday-toothbrush.svg",
    "suggestedColors": [
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348",
      "#38BDF8",
      "#9333EA"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/everyday-toothbrush.svg",
    "adapted": false
  },
  {
    "id": "everyday-alarm-clock",
    "title": "Rise-and-Shine Alarm Clock",
    "category": "everyday",
    "difficulty": "easy",
    "svgUrl": "/sheets/everyday-alarm-clock.svg",
    "suggestedColors": [
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348",
      "#38BDF8",
      "#9333EA"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/everyday-alarm-clock.svg",
    "adapted": false
  },
  {
    "id": "everyday-desk-lamp",
    "title": "Cozy Reading Lamp",
    "category": "everyday",
    "difficulty": "easy",
    "svgUrl": "/sheets/everyday-desk-lamp.svg",
    "suggestedColors": [
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348",
      "#38BDF8",
      "#9333EA"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/everyday-desk-lamp.svg",
    "adapted": false
  },
  {
    "id": "everyday-headphones",
    "title": "Favorite Music Headphones",
    "category": "everyday",
    "difficulty": "easy",
    "svgUrl": "/sheets/everyday-headphones.svg",
    "suggestedColors": [
      "#E63946",
      "#F77F00",
      "#FFE14D",
      "#2B9348",
      "#38BDF8",
      "#9333EA"
    ],
    "sourceName": "colormesomething.com Original",
    "author": "colormesomething.com",
    "license": "CC0-1.0",
    "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
    "sourceUrl": "https://colormesomething.com/sheets/everyday-headphones.svg",
    "adapted": false
  },
  {
    id: 'christmas-sleigh',
    title: "Santa's Sleigh & Reindeer",
    category: 'christmas',
    difficulty: 'medium',
    svgUrl: '/sheets/christmas-sleigh.svg',
    suggestedColors: ['#D62828', '#2B9348', '#F4C430', '#B4693E', '#1D4ED8', '#38BDF8'],
    sourceName: 'colormesomething.com Original',
    author: 'colormesomething.com',
    license: 'CC0-1.0',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    sourceUrl: 'https://colormesomething.com/sheets/christmas-sleigh.svg',
    adapted: false,
  },
  {
    id: 'christmas-tree-kitten',
    title: 'Christmas Tree & Kitten',
    category: 'christmas',
    difficulty: 'medium',
    svgUrl: '/sheets/christmas-tree-kitten.svg',
    suggestedColors: ['#2B9348', '#D62828', '#FFE14D', '#F4A261', '#38BDF8', '#EC4899'],
    sourceName: 'colormesomething.com Original',
    author: 'colormesomething.com',
    license: 'CC0-1.0',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    sourceUrl: 'https://colormesomething.com/sheets/christmas-tree-kitten.svg',
    adapted: false,
  },
  {
    id: 'christmas-gingerbread-house',
    title: 'Gingerbread House',
    category: 'christmas',
    difficulty: 'medium',
    svgUrl: '/sheets/christmas-gingerbread-house.svg',
    suggestedColors: ['#B4693E', '#E63946', '#2B9348', '#F9A8D4', '#38BDF8', '#FFE14D'],
    sourceName: 'colormesomething.com Original',
    author: 'colormesomething.com',
    license: 'CC0-1.0',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    sourceUrl: 'https://colormesomething.com/sheets/christmas-gingerbread-house.svg',
    adapted: false,
  },
  {
    id: 'christmas-wreath',
    title: 'Festive Christmas Wreath',
    category: 'christmas',
    difficulty: 'medium',
    svgUrl: '/sheets/christmas-wreath.svg',
    suggestedColors: ['#2B9348', '#D62828', '#F4C430', '#8AC926', '#EC4899', '#38BDF8'],
    sourceName: 'colormesomething.com Original',
    author: 'colormesomething.com',
    license: 'CC0-1.0',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    sourceUrl: 'https://colormesomething.com/sheets/christmas-wreath.svg',
    adapted: false,
  },
  {
    id: 'squirrel',
    title: 'Squirrel with Acorn',
    category: 'animals',
    difficulty: 'easy',
    svgUrl: '/sheets/squirrel.svg',
    suggestedColors: ['#C46B34', '#E6A85C', '#7C4A2D', '#4F9D4A', '#E63946', '#F4C430'],
    sourceName: 'colormesomething.com Original',
    author: 'colormesomething.com',
    license: 'CC0-1.0',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    sourceUrl: 'https://colormesomething.com/sheets/squirrel.svg',
    adapted: false,
  },
  {
    id: 'watermelon',
    title: 'Sweet Watermelon',
    category: 'food',
    difficulty: 'easy',
    svgUrl: '/sheets/watermelon.svg',
    suggestedColors: ['#E63946', '#FF758F', '#2B9348', '#8AC926', '#FFE14D', '#2B2D42'],
    sourceName: 'colormesomething.com Original',
    author: 'colormesomething.com',
    license: 'CC0-1.0',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    sourceUrl: 'https://colormesomething.com/sheets/watermelon.svg',
    adapted: false,
  },
];

const CURATED_PASTELKI = [
  // Christmas & Winter
  { id: 'christmas-tree', title: 'Christmas Tree', file: 'svg/swieta/choinka.svg', category: 'christmas', difficulty: 'easy' },
  { id: 'skating-snowman', title: 'Skating Snowman', file: 'svg/sport/balwan-na-lyzwach.svg', category: 'christmas', difficulty: 'easy' },
  { id: 'winter-fox', title: 'Winter Fox in Scarf', file: 'svg/ubrania/pomaranczowy-lis-zima-w-szaliku.svg', category: 'christmas', difficulty: 'easy' },
  { id: 'toy-rocking-horse', title: 'Toy Rocking Horse', file: 'svg/zabawki/kon-na-biegunach.svg', category: 'christmas', difficulty: 'easy' },
  { id: 'cozy-fireplace', title: 'Cozy Fireplace', file: 'svg/domki/kominek.svg', category: 'christmas', difficulty: 'easy' },
  { id: 'christmas-present', title: 'Christmas Present', file: 'svg/zabawki/gift.svg', category: 'christmas', difficulty: 'easy' },
  { id: 'holiday-bell', title: 'Holiday Bell', file: 'svg/swieta/dzwonek.svg', category: 'christmas', difficulty: 'easy' },

  // Animals

  // Dinosaurs

  // Ocean
  { id: 'submarine', title: 'Yellow Submarine', file: 'svg/morze/lodz-podwodna.svg', category: 'ocean', difficulty: 'easy' },

  // Space
  { id: 'space-rocket', title: 'Space Rocket', file: 'svg/kosmos/kosmiczna-rakieta-z-oknem.svg', category: 'space', difficulty: 'easy' },
  { id: 'alien-planet', title: 'Friendly Alien', file: 'svg/kosmos/maly-ufoludek-na-planecie.svg', category: 'space', difficulty: 'easy' },
  { id: 'ringed-planet', title: 'Ringed Planet', file: 'svg/kosmos/planeta-z-pierscieniem.svg', category: 'space', difficulty: 'easy' },
  { id: 'astronaut-bear', title: 'Astronaut Bear', file: 'svg/kosmos/astronauta-mis.svg', category: 'space', difficulty: 'easy' },
  { id: 'flying-saucer', title: 'Flying Saucer', file: 'svg/kosmos/ufo.svg', category: 'space', difficulty: 'easy' },
  { id: 'shooting-star', title: 'Shooting Star', file: 'svg/kosmos/gwiazda-spadajaca.svg', category: 'space', difficulty: 'easy' },
  { id: 'space-telescope', title: 'Star Telescope', file: 'svg/kosmos/teleskop.svg', category: 'space', difficulty: 'medium' },

  // Vehicles
  { id: 'steam-train', title: 'Steam Train', file: 'svg/pojazdy/parowoz.svg', category: 'everyday', difficulty: 'medium' },
  { id: 'fire-truck', title: 'Fire Truck', file: 'svg/pojazdy/woz-strazacki.svg', category: 'everyday', difficulty: 'medium' },
  { id: 'hot-air-balloon', title: 'Hot Air Balloon', file: 'svg/pojazdy/balon-na-gorace-powietrze.svg', category: 'everyday', difficulty: 'easy' },
  { id: 'ice-cream-truck', title: 'Ice Cream Truck', file: 'svg/pojazdy/woz-z-lodami.svg', category: 'everyday', difficulty: 'medium' },
  { id: 'excavator', title: 'Big Excavator', file: 'svg/pojazdy/koparka.svg', category: 'everyday', difficulty: 'medium' },
  { id: 'police-car', title: 'Police Car', file: 'svg/pojazdy/woz-policyjny.svg', category: 'everyday', difficulty: 'easy' },
  { id: 'tractor', title: 'Farm Tractor', file: 'svg/pojazdy/traktor.svg', category: 'everyday', difficulty: 'easy' },

  // Magic
  { id: 'pastel-unicorn', title: 'Baby Unicorn', file: 'svg/zwierzeta/jednorozec.svg', category: 'magic', difficulty: 'easy' },
  { id: 'wizard-hat', title: 'Starry Wizard Hat', file: 'svg/ubrania/kapelusz-czarodzieja-z-gwiazdkami.svg', category: 'magic', difficulty: 'easy' },

  // Nature
  { id: 'rainbow', title: 'Bright Rainbow', file: 'svg/natura/rainbow.svg', category: 'nature', difficulty: 'easy' },
  { id: 'sunflower-pot', title: 'Potted Sunflower', file: 'svg/natura/slonecznik-w-doniczce.svg', category: 'nature', difficulty: 'easy' },
  { id: 'mushroom', title: 'Forest Mushroom', file: 'svg/natura/mushroom.svg', category: 'nature', difficulty: 'easy' },

  // Food & Fun
  { id: 'ice-cream-cone', title: 'Ice Cream Cone', file: 'svg/jedzenie/lody-w-rozku.svg', category: 'food', difficulty: 'easy' },
  { id: 'pizza-slice', title: 'Cheesy Pizza Slice', file: 'svg/jedzenie/pizza.svg', category: 'food', difficulty: 'easy' },
  { id: 'cool-pineapple', title: 'Cool Pineapple', file: 'svg/jedzenie/ananas-w-okularach.svg', category: 'food', difficulty: 'easy' },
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
  { id: 'pokemon-venusaur', title: 'Venusaur', pokedexId: 3, difficulty: 'detailed' },
  { id: 'pokemon-charmander', title: 'Charmander', pokedexId: 4, difficulty: 'easy', strokePathIndices: [9], strokeWidth: 1.4 },
  { id: 'pokemon-charizard', title: 'Charizard', pokedexId: 6, difficulty: 'detailed' },
  { id: 'pokemon-squirtle', title: 'Squirtle', pokedexId: 7, difficulty: 'easy' },
  { id: 'pokemon-blastoise', title: 'Blastoise', pokedexId: 9, difficulty: 'detailed' },
  { id: 'pokemon-butterfree', title: 'Butterfree', pokedexId: 12, difficulty: 'medium' },
  { id: 'pokemon-raichu', title: 'Raichu', pokedexId: 26, difficulty: 'medium' },
  { id: 'pokemon-clefairy', title: 'Clefairy', pokedexId: 35, difficulty: 'easy' },
  { id: 'pokemon-vulpix', title: 'Vulpix', pokedexId: 37, difficulty: 'medium' },
  { id: 'pokemon-ninetales', title: 'Ninetales', pokedexId: 38, difficulty: 'detailed' },
  { id: 'pokemon-jigglypuff', title: 'Jigglypuff', pokedexId: 39, difficulty: 'easy' },
  { id: 'pokemon-oddish', title: 'Oddish', pokedexId: 43, difficulty: 'easy' },
  { id: 'pokemon-meowth', title: 'Meowth', pokedexId: 52, difficulty: 'medium' },
  { id: 'pokemon-psyduck', title: 'Psyduck', pokedexId: 54, difficulty: 'easy' },
  { id: 'pokemon-growlithe', title: 'Growlithe', pokedexId: 58, difficulty: 'medium' },
  { id: 'pokemon-arcanine', title: 'Arcanine', pokedexId: 59, difficulty: 'detailed' },
  { id: 'pokemon-poliwag', title: 'Poliwag', pokedexId: 60, difficulty: 'easy' },
  { id: 'pokemon-ponyta', title: 'Ponyta', pokedexId: 77, difficulty: 'medium' },
  { id: 'pokemon-rapidash', title: 'Rapidash', pokedexId: 78, difficulty: 'detailed' },
  { id: 'pokemon-slowpoke', title: 'Slowpoke', pokedexId: 79, difficulty: 'easy' },
  { id: 'pokemon-gengar', title: 'Gengar', pokedexId: 94, difficulty: 'easy' },
  { id: 'pokemon-cubone', title: 'Cubone', pokedexId: 104, difficulty: 'medium' },
  { id: 'pokemon-chansey', title: 'Chansey', pokedexId: 113, difficulty: 'easy' },
  { id: 'pokemon-horsea', title: 'Horsea', pokedexId: 116, difficulty: 'easy' },
  { id: 'pokemon-lapras', title: 'Lapras', pokedexId: 131, difficulty: 'medium' },
  { id: 'pokemon-ditto', title: 'Ditto', pokedexId: 132, difficulty: 'easy' },
  { id: 'pokemon-snorlax', title: 'Snorlax', pokedexId: 143, difficulty: 'easy' },
  { id: 'pokemon-dratini', title: 'Dratini', pokedexId: 147, difficulty: 'easy' },
  { id: 'pokemon-dragonite', title: 'Dragonite', pokedexId: 149, difficulty: 'medium' },
  { id: 'pokemon-mewtwo', title: 'Mewtwo', pokedexId: 150, difficulty: 'medium' },
  { id: 'pokemon-mew', title: 'Mew', pokedexId: 151, difficulty: 'easy' },

  // Johto favorites
  { id: 'pokemon-chikorita', title: 'Chikorita', pokedexId: 152, difficulty: 'easy' },
  { id: 'pokemon-cyndaquil', title: 'Cyndaquil', pokedexId: 155, difficulty: 'easy' },
  { id: 'pokemon-totodile', title: 'Totodile', pokedexId: 158, difficulty: 'easy' },
  { id: 'pokemon-pichu', title: 'Pichu', pokedexId: 172, difficulty: 'easy', strokePathIndices: [17, 18], strokeWidth: 1.4 },
  { id: 'pokemon-togepi', title: 'Togepi', pokedexId: 175, difficulty: 'easy' },
  { id: 'pokemon-ampharos', title: 'Ampharos', pokedexId: 181, difficulty: 'medium' },
  { id: 'pokemon-marill', title: 'Marill', pokedexId: 183, difficulty: 'easy' },
  { id: 'pokemon-teddiursa', title: 'Teddiursa', pokedexId: 216, difficulty: 'easy' },
  { id: 'pokemon-delibird', title: 'Delibird', pokedexId: 225, difficulty: 'easy' },
  { id: 'pokemon-phanpy', title: 'Phanpy', pokedexId: 231, difficulty: 'easy' },
  { id: 'pokemon-lugia', title: 'Lugia', pokedexId: 249, difficulty: 'detailed' },
  { id: 'pokemon-celebi', title: 'Celebi', pokedexId: 251, difficulty: 'medium' },

  // Hoenn favorites
  { id: 'pokemon-treecko', title: 'Treecko', pokedexId: 252, difficulty: 'easy' },
  { id: 'pokemon-torchic', title: 'Torchic', pokedexId: 255, difficulty: 'easy' },
  { id: 'pokemon-mudkip', title: 'Mudkip', pokedexId: 258, difficulty: 'easy' },
  { id: 'pokemon-gardevoir', title: 'Gardevoir', pokedexId: 282, difficulty: 'medium' },
  { id: 'pokemon-skitty', title: 'Skitty', pokedexId: 300, difficulty: 'easy' },
  { id: 'pokemon-swablu', title: 'Swablu', pokedexId: 333, difficulty: 'easy' },
  { id: 'pokemon-rayquaza', title: 'Rayquaza', pokedexId: 384, difficulty: 'detailed' },
  { id: 'pokemon-jirachi', title: 'Jirachi', pokedexId: 385, difficulty: 'medium' },

  // Sinnoh favorites
  { id: 'pokemon-turtwig', title: 'Turtwig', pokedexId: 387, difficulty: 'easy' },
  { id: 'pokemon-chimchar', title: 'Chimchar', pokedexId: 390, difficulty: 'easy' },
  { id: 'pokemon-piplup', title: 'Piplup', pokedexId: 393, difficulty: 'easy' },
  { id: 'pokemon-shinx', title: 'Shinx', pokedexId: 403, difficulty: 'easy' },
  { id: 'pokemon-pachirisu', title: 'Pachirisu', pokedexId: 417, difficulty: 'easy' },
  { id: 'pokemon-buneary', title: 'Buneary', pokedexId: 427, difficulty: 'easy' },
  { id: 'pokemon-riolu', title: 'Riolu', pokedexId: 447, difficulty: 'medium' },
  { id: 'pokemon-lucario', title: 'Lucario', pokedexId: 448, difficulty: 'detailed' },
  { id: 'pokemon-shaymin', title: 'Shaymin', pokedexId: 492, difficulty: 'easy' },

  // Unova favorites
  { id: 'pokemon-victini', title: 'Victini', pokedexId: 494, difficulty: 'medium' },
  { id: 'pokemon-snivy', title: 'Snivy', pokedexId: 495, difficulty: 'easy' },
  { id: 'pokemon-tepig', title: 'Tepig', pokedexId: 498, difficulty: 'easy' },
  { id: 'pokemon-oshawott', title: 'Oshawott', pokedexId: 501, difficulty: 'easy' },
  { id: 'pokemon-zorua', title: 'Zorua', pokedexId: 570, difficulty: 'medium' },
  { id: 'pokemon-minccino', title: 'Minccino', pokedexId: 572, difficulty: 'easy' },
  { id: 'pokemon-emolga', title: 'Emolga', pokedexId: 587, difficulty: 'easy' },
  { id: 'pokemon-axew', title: 'Axew', pokedexId: 610, difficulty: 'easy' },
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
  { id: 'chibi-princess', title: 'Little Princess', file: 'chibi_princess.svg', category: 'magic', difficulty: 'medium' },
  { id: 'brave-knight', title: 'Knight on Horse', file: 'knight_on_horse.svg', category: 'magic', difficulty: 'detailed' },

  // Christmas
  { id: 'santa-rudolph', title: 'Santa & Rudolph', file: 'santa_and_rudolf.svg', category: 'christmas', difficulty: 'medium' },
  { id: 'winter-snowman', title: 'Winter Snowman', file: 'snowman.svg', category: 'christmas', difficulty: 'medium' },
  { id: 'gingerbread-man', title: 'Gingerbread Man', file: 'gingerbread_man.svg', category: 'christmas', difficulty: 'easy' },

  // Nature
  { id: 'ladybug-leaf', title: 'Ladybug on a Leaf', file: 'ladybug_on_leaf.svg', category: 'nature', difficulty: 'easy' },
  { id: 'sunny-beach', title: 'Sunny Beach', file: 'summer_beach.svg', category: 'nature', difficulty: 'medium' },
  { id: 'smiling-butterfly', title: 'Smiling Butterfly', file: 'cute_butterfly.svg', category: 'nature', difficulty: 'easy' },
  { id: 'spring-flowers', title: 'Spring Bouquet', file: 'spring_flowers.svg', category: 'nature', difficulty: 'medium' },

  // Vehicles
  { id: 'airplane-a', title: 'A is for Airplane', file: 'a_is_for_airplane.svg', category: 'everyday', difficulty: 'medium' },

  // Food & Fun
  { id: 'cake-slice', title: 'C is for Cake', file: 'c_is_for_cake.svg', category: 'food', difficulty: 'easy' },
  { id: 'yummy-donut', title: 'D is for Donut', file: 'd_is_for_donut.svg', category: 'food', difficulty: 'easy' },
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

const POKEMON_INK_COLORS = new Set([
  '#0d131a',
  '#0f141b',
  '#061922',
  '#000000',
  '#000',
  'black',
]);

// Curated matching hero palettes for native black-line pavelkukov sheets
const PAVELKUKOV_PALETTES = {
  alpaca: ['#F5E6D3', '#D4A373', '#A9714B', '#E88D9E', '#7BC950', '#6EC1E4'],
  'cartoon-frog': ['#5BB347', '#A7E05F', '#F4E285', '#FF758F', '#38BDF8', '#7C5836'],
  'forest-owl': ['#8D5B3E', '#C89666', '#F3D5B5', '#F7B538', '#4F772D', '#3B5998'],
  'bear-flower': ['#9C6644', '#DDB892', '#FF6B9D', '#FFD166', '#52B788', '#74C0FC'],
  'cute-cow': ['#FFFFFF', '#3D3D4E', '#F7A8B8', '#F4C467', '#66BB6A', '#64B5F6'],
  'sleeping-cat': ['#F4A261', '#FFD8A8', '#E76F51', '#F497B6', '#8ECAE6', '#9B72CF'],
  'horse-butterfly': ['#B5653B', '#E6B88A', '#5C3A21', '#FF70A6', '#FFD166', '#60D394'],
  'bunny-eggs': ['#F8EDEB', '#F9B4C4', '#95D5B2', '#8ECAE6', '#FFD166', '#C77DFF'],
  'friendly-octopus': ['#9B5DE5', '#F15BB5', '#00BBF9', '#00F5D4', '#FEE440', '#FF8FA3'],
  'happy-jellyfish': ['#FF70A6', '#C77DFF', '#70D6FF', '#FFD670', '#72EFDD', '#4361EE'],
  'unicorn-cloud': ['#FFFFFF', '#FF99C8', '#A9DEF9', '#E4C1F9', '#FCF6BD', '#D0F4DE'],
  'friendly-dragon': ['#2B9348', '#80ED99', '#FCBF49', '#F77F00', '#E63946', '#7209B7'],
  'magical-pony': ['#F497DA', '#A594F9', '#72EFDD', '#FFE169', '#FF758F', '#FFFFFF'],
  'chibi-princess': ['#FF85A1', '#FFD166', '#C77DFF', '#74C0FC', '#FDE2C4', '#9C6644'],
  'brave-knight': ['#94A3B8', '#CBD5E1', '#DC2626', '#F59E0B', '#2563EB', '#7C4A2D'],
  'ladybug-leaf': ['#E63946', '#2B2D42', '#52B788', '#95D5B2', '#FFD166', '#38BDF8'],
  'sunny-beach': ['#38BDF8', '#0284C7', '#FDE047', '#F5D08A', '#F97316', '#22C55E'],
  'santa-rudolph': ['#D62828', '#B4693E', '#2B9348', '#F4C430', '#FDBA74', '#1C1C1E'],
  'winter-snowman': ['#FFFFFF', '#BAE6FD', '#E63946', '#F97316', '#334155', '#15803D'],
  'smiling-butterfly': ['#F72585', '#FFBE0B', '#3A86FF', '#8338EC', '#06D6A0', '#FB5607'],
  'spring-flowers': ['#FF5D8F', '#FFD166', '#9B5DE5', '#38BDF8', '#4CAF50', '#FF8C42'],
  'airplane-a': ['#EF4444', '#3B82F6', '#FACC15', '#94A3B8', '#38BDF8', '#FFFFFF'],
  'cake-slice': ['#FDE68A', '#F472B6', '#E11D48', '#92400E', '#FFFBEB', '#38BDF8'],
  'yummy-donut': ['#E6A96B', '#F472B6', '#7C3AED', '#38BDF8', '#FACC15', '#4ADE80'],
  'gingerbread-man': ['#B4693E', '#FFFFFF', '#E63946', '#2B9348', '#FACC15', '#38BDF8'],
};

const BASE_CLASSIC_COLORS = [
  '#E63946',
  '#F77F00',
  '#FFE14D',
  '#2B9348',
  '#38BDF8',
  '#2563EB',
  '#9333EA',
  '#EC4899',
  '#B4693E',
  '#2B2D42',
  '#FFFFFF',
];

function hexToRgbTuple(hex) {
  const clean = hex.replace('#', '');
  if (clean.length === 3) {
    return [
      parseInt(clean[0] + clean[0], 16),
      parseInt(clean[1] + clean[1], 16),
      parseInt(clean[2] + clean[2], 16),
    ];
  }
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function normalizeSixHex(val) {
  const low = val.trim().toLowerCase();
  if (/^#[0-9a-f]{3}$/.test(low)) {
    return `#${low[1]}${low[1]}${low[2]}${low[2]}${low[3]}${low[3]}`.toUpperCase();
  }
  if (/^#[0-9a-f]{6}$/.test(low)) {
    return low.toUpperCase();
  }
  return null;
}

function colorDistance(hexA, hexB) {
  const [r1, g1, b1] = hexToRgbTuple(hexA);
  const [r2, g2, b2] = hexToRgbTuple(hexB);
  // Weighted RGB distance approximates perceptual difference
  const rMean = (r1 + r2) / 2;
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return Math.sqrt((2 + rMean / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rMean) / 256) * db * db);
}

/**
 * Extracts the distinct hero colors from a colored source SVG (such as Pokémon Dream World
 * or Pastelki vectors), ranked by visual prominence and deduplicated perceptually.
 */
function extractSvgPalette(rawSvg, inkSet, maxHeroColors = 7) {
  // Strip Pastelki shine highlights so lighting gleams don't dominate the palette
  const cleaned = rawSvg.replace(/<[^>]*id="pk-shine[^"]*"[^>]*\/>/gi, '');
  const weights = new Map();

  // Scan fills and color strokes
  const attrRegex = /\bfill="([^"]+)"/gi;
  let match;
  while ((match = attrRegex.exec(cleaned)) !== null) {
    const norm = normalizeSixHex(match[1]);
    if (!norm) continue;
    const low = norm.toLowerCase();
    if (inkSet.has(low) || low === '#ffffff') continue;

    // Slightly prefer saturated/distinct tones while still preserving authentic dark coats (e.g. Umbreon)
    const [r, g, b] = hexToRgbTuple(norm);
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const satBoost = max > 0 ? 1 + ((max - min) / max) * 0.6 : 1;
    weights.set(norm, (weights.get(norm) || 0) + satBoost);
  }

  const ranked = Array.from(weights.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([hex]) => hex);

  const hero = [];
  for (const hex of ranked) {
    if (hero.length >= maxHeroColors) break;
    const tooClose = hero.some((existing) => colorDistance(existing, hex) < 72);
    if (!tooClose) {
      hero.push(hex);
    }
  }

  return buildSheetPalette(hero);
}

/**
 * Combines a sheet's matching hero colors at the front with classic rainbow essentials
 * (deduplicated so the quick-select bar stays clean and vibrant).
 */
function buildSheetPalette(heroColors, targetSize = 6) {
  const palette = [];
  for (const raw of heroColors) {
    const norm = normalizeSixHex(raw);
    if (norm && !palette.includes(norm)) {
      palette.push(norm);
    }
  }
  for (const classic of BASE_CLASSIC_COLORS) {
    if (palette.length >= targetSize) break;
    const tooClose = palette.some((existing) => colorDistance(existing, classic) < 68);
    if (!tooClose) {
      palette.push(classic);
    }
  }
  return palette;
}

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
 * Preserves dark ink eyes/noses, converts colored structural strokes to crisp black lines,
 * keeps double-stroke hollow tubes and rainbow bands cleanly hollow and fillable, and outlines
 * borderless distinct-color facial/accent patches (like puppy muzzles and panda eye patches).
 */
function convertPastelkiToLineArt(svg) {
  const STROKE_SCALE = 0.42;
  const getAttr = (attrs, name) => {
    const m = attrs.match(new RegExp(`\\b${name}="([^"]*)"`, 'i'));
    return m ? m[1] : null;
  };
  const setAttr = (attrs, name, value) => {
    const re = new RegExp(`\\b${name}="[^"]*"`, 'i');
    return re.test(attrs) ? attrs.replace(re, `${name}="${value}"`) : `${attrs} ${name}="${value}"`;
  };
  const normHex = (raw) => {
    if (!raw) return null;
    const low = raw.trim().toLowerCase();
    if (low === 'white') return '#ffffff';
    if (low === 'black') return '#000000';
    if (/^#[0-9a-f]{3}$/.test(low)) return `#${low[1]}${low[1]}${low[2]}${low[2]}${low[3]}${low[3]}`;
    return /^#[0-9a-f]{6}$/.test(low) ? low : null;
  };
  const fmtNum = (n) => {
    const r = Math.round(n * 100) / 100;
    return Number.isInteger(r) ? String(r) : String(r);
  };
  const geomSig = (tag, attrs) => {
    if (tag === 'path') {
      const d = getAttr(attrs, 'd');
      return d ? `path:${d.replace(/\s+/g, ' ').trim()}` : null;
    }
    if (tag === 'line') {
      const x1 = getAttr(attrs, 'x1'), y1 = getAttr(attrs, 'y1'), x2 = getAttr(attrs, 'x2'), y2 = getAttr(attrs, 'y2');
      return x1 != null && y1 != null && x2 != null && y2 != null ? `line:${x1},${y1},${x2},${y2}` : null;
    }
    if (tag === 'ellipse') {
      const cx = getAttr(attrs, 'cx'), cy = getAttr(attrs, 'cy'), rx = getAttr(attrs, 'rx'), ry = getAttr(attrs, 'ry');
      return cx != null && cy != null && rx != null && ry != null ? `ellipse:${cx},${cy},${rx},${ry}` : null;
    }
    if (tag === 'circle') {
      const cx = getAttr(attrs, 'cx'), cy = getAttr(attrs, 'cy'), r = getAttr(attrs, 'r');
      return cx != null && cy != null && r != null ? `circle:${cx},${cy},${r}` : null;
    }
    if (tag === 'polyline') {
      const pts = getAttr(attrs, 'points');
      return pts ? `polyline:${pts.replace(/\s+/g, ' ').trim()}` : null;
    }
    return null;
  };
  const isTinyDot = (tag, attrs) => {
    if (tag === 'circle') return parseFloat(getAttr(attrs, 'r') || '99') <= 4.2;
    if (tag === 'ellipse') {
      return parseFloat(getAttr(attrs, 'rx') || '99') <= 4.2 && parseFloat(getAttr(attrs, 'ry') || '99') <= 4.2;
    }
    return false;
  };
  const isBlushCheek = (tag, attrs) => {
    const id = (getAttr(attrs, 'id') || '').toLowerCase();
    if (id.startsWith('pk-shade') || id.startsWith('pk-shine')) return true;
    const fill = normHex(getAttr(attrs, 'fill'));
    const opacity = getAttr(attrs, 'opacity');
    if (fill === '#f4a3b4' && (tag === 'ellipse' || tag === 'circle' || tag === 'g')) {
      if (opacity && parseFloat(opacity) < 0.95) return true;
      if (tag === 'ellipse' && !getAttr(attrs, 'stroke')) {
        return parseFloat(getAttr(attrs, 'rx') || '99') <= 4.5 && parseFloat(getAttr(attrs, 'ry') || '99') <= 3.5;
      }
    }
    return false;
  };

  let out = svg;
  out = out.replace(/viewBox="0 0 100 100"/, 'width="120" height="120" viewBox="-10 -10 120 120"');
  out = out.replace(/<g[^>]*id="pk-(?:shine|shade)[^"]*"[^>]*>[\s\S]*?<\/g>/gi, '');
  out = out.replace(/<(path|ellipse|circle|rect|line)[^>]*id="pk-(?:shine|shade)[^"]*"[^>]*\/>/gi, '');
  out = out.replace(/<g[^>]*fill="#F4A3B4"[^>]*>[\s\S]*?<\/g>/gi, '');

  const tokens = [];
  const tagRe = /<\/?[a-zA-Z][a-zA-Z0-9:-]*(?:\s+[^<>]*)?\/?>/g;
  let lastIdx = 0;
  let m;
  while ((m = tagRe.exec(out)) !== null) {
    if (m.index > lastIdx) tokens.push({ type: 'text', raw: out.slice(lastIdx, m.index) });
    const raw = m[0];
    if (raw.startsWith('</')) {
      tokens.push({ type: 'close', tag: raw.slice(2, -1).trim().toLowerCase(), raw });
    } else {
      const selfClose = raw.endsWith('/>');
      const inner = raw.slice(1, selfClose ? -2 : -1);
      const spaceIdx = inner.search(/\s/);
      const tag = (spaceIdx === -1 ? inner : inner.slice(0, spaceIdx)).toLowerCase();
      const attrs = spaceIdx === -1 ? '' : inner.slice(spaceIdx);
      tokens.push({ type: selfClose ? 'self' : 'open', tag, attrs, raw });
    }
    lastIdx = m.index + raw.length;
  }
  if (lastIdx < out.length) tokens.push({ type: 'text', raw: out.slice(lastIdx) });

  const stack = [{ stroke: null, strokeWidth: null, fill: null, inDefs: false, inEyeGroup: false }];
  const parsed = tokens.map((tok, index) => {
    const parent = stack[stack.length - 1];
    const info = {
      index,
      tok,
      parentStroke: parent.stroke,
      parentStrokeWidth: parent.strokeWidth,
      parentFill: parent.fill,
      inDefs: parent.inDefs,
      inEyeGroup: parent.inEyeGroup,
    };
    if (tok.type === 'open') {
      const ownStroke = getAttr(tok.attrs, 'stroke');
      const ownSw = getAttr(tok.attrs, 'stroke-width');
      const ownFill = getAttr(tok.attrs, 'fill');
      const ownId = (getAttr(tok.attrs, 'id') || '').toLowerCase();
      stack.push({
        stroke: ownStroke !== null ? ownStroke : parent.stroke,
        strokeWidth: ownSw !== null ? ownSw : parent.strokeWidth,
        fill: ownFill !== null ? ownFill : parent.fill,
        inDefs: parent.inDefs || tok.tag === 'defs' || tok.tag === 'clippath' || tok.tag === 'mask',
        inEyeGroup: parent.inEyeGroup || ownId.startsWith('pk-eye'),
      });
    } else if (tok.type === 'close' && stack.length > 1) {
      stack.pop();
    }
    return info;
  });

  const lastOuterByGeom = new Map();
  const tubeOuterMap = new Map();
  const tubeInnerSw = new Map();
  const strokedBodyFills = new Set();
  let hasDarkFilledShape = false;
  let rainbowBackdropIdx = -1;

  for (const item of parsed) {
    const { tok, inDefs } = item;
    if (inDefs || tok.type === 'text' || tok.type === 'close') continue;

    const effStroke = getAttr(tok.attrs, 'stroke') ?? item.parentStroke;
    const effSw = parseFloat(getAttr(tok.attrs, 'stroke-width') ?? item.parentStrokeWidth ?? '0');
    const effFill = getAttr(tok.attrs, 'fill') ?? item.parentFill;
    const fillHex = normHex(effFill);
    const strokeHex = normHex(effStroke);

    if (fillHex && PASTELKI_INK_COLORS.has(fillHex) && (tok.tag === 'rect' || tok.tag === 'path')) {
      hasDarkFilledShape = true;
    }
    if (fillHex && fillHex !== '#ffffff' && !PASTELKI_INK_COLORS.has(fillHex) && effStroke && effStroke !== 'none') {
      strokedBodyFills.add(fillHex);
    }
    if (
      tok.tag === 'path' &&
      strokeHex &&
      (PASTELKI_INK_COLORS.has(strokeHex) || hexLuminance(strokeHex) < 95) &&
      effSw >= 25 &&
      (getAttr(tok.attrs, 'd') || '').includes('A')
    ) {
      rainbowBackdropIdx = item.index;
    }

    const sig = geomSig(tok.tag, tok.attrs);
    if (sig && effSw > 0 && effStroke && effStroke !== 'none' && (!effFill || effFill === 'none')) {
      const isDarkStroke = strokeHex && (PASTELKI_INK_COLORS.has(strokeHex) || hexLuminance(strokeHex) < 95);
      const prevOuter = lastOuterByGeom.get(sig);
      if (isDarkStroke && effSw >= 6) {
        lastOuterByGeom.set(sig, { index: item.index, sw: effSw });
      } else if (prevOuter && !isDarkStroke && prevOuter.sw > effSw) {
        const mid = (prevOuter.sw + effSw) * 0.5;
        const wall = 1.55;
        tubeOuterMap.set(prevOuter.index, fmtNum(mid + wall));
        tubeInnerSw.set(item.index, fmtNum(Math.max(1.2, mid - wall)));
        lastOuterByGeom.delete(sig);
      }
    }
  }

  const outParts = [];
  for (const item of parsed) {
    const { tok, inDefs } = item;
    if (tok.type === 'text' || tok.type === 'close' || inDefs || tok.tag === 'svg') {
      outParts.push(tok.raw);
      continue;
    }
    if (tok.type === 'self' && isBlushCheek(tok.tag, tok.attrs)) continue;

    let attrs = tok.attrs;
    const ownStroke = getAttr(attrs, 'stroke');
    const ownSwStr = getAttr(attrs, 'stroke-width');
    const ownFill = getAttr(attrs, 'fill');
    const effStroke = ownStroke !== null ? ownStroke : item.parentStroke;
    const effFill = ownFill !== null ? ownFill : item.parentFill;
    const strokeHex = normHex(ownStroke);
    const fillHex = normHex(ownFill);
    const effSw = parseFloat(ownSwStr ?? item.parentStrokeWidth ?? '0');

    if (rainbowBackdropIdx !== -1 && tok.tag === 'path') {
      if (item.index === rainbowBackdropIdx) {
        attrs = setAttr(attrs, 'stroke', '#18181B');
        outParts.push(`<${tok.tag}${attrs}${tok.type === 'self' ? '/>' : '>'}`);
        continue;
      }
      const d = getAttr(attrs, 'd') || '';
      if (item.index > rainbowBackdropIdx && d.includes('A') && effFill === 'none' && effSw >= 5) {
        const newSw = fmtNum(Math.max(3.6, effSw >= 9 ? effSw - 0.8 : effSw - 1.6));
        attrs = setAttr(attrs, 'stroke', '#FFFFFF');
        attrs = setAttr(attrs, 'stroke-width', newSw);
        outParts.push(`<${tok.tag}${attrs}${tok.type === 'self' ? '/>' : '>'}`);
        continue;
      }
      if (item.index > rainbowBackdropIdx && d.includes('A') && d.includes('Z') && !ownStroke && fillHex) {
        continue;
      }
    }

    if (tubeOuterMap.has(item.index)) {
      if (ownStroke !== null) attrs = setAttr(attrs, 'stroke', '#18181B');
      attrs = setAttr(attrs, 'stroke-width', tubeOuterMap.get(item.index));
      outParts.push(`<${tok.tag}${attrs}${tok.type === 'self' ? '/>' : '>'}`);
      continue;
    }
    if (tubeInnerSw.has(item.index)) {
      attrs = setAttr(attrs, 'stroke', '#FFFFFF');
      attrs = setAttr(attrs, 'stroke-width', tubeInnerSw.get(item.index));
      outParts.push(`<${tok.tag}${attrs}${tok.type === 'self' ? '/>' : '>'}`);
      continue;
    }

    if (tok.type === 'self' && strokeHex === '#ffffff' && (!effFill || effFill === 'none') && !hasDarkFilledShape) {
      continue;
    }

    if (ownStroke !== null && ownStroke !== 'none') {
      attrs = setAttr(attrs, 'stroke', strokeHex === '#ffffff' && hasDarkFilledShape ? '#FFFFFF' : '#18181B');
    }

    if (ownSwStr !== null) {
      const sw = parseFloat(ownSwStr);
      if (!Number.isNaN(sw) && sw > 0) {
        attrs = setAttr(attrs, 'stroke-width', fmtNum(Math.max(1.0, Math.min(2.4, sw * STROKE_SCALE))));
      }
    }

    if (ownFill !== null && ownFill !== 'none') {
      if (fillHex === '#ffffff') {
        attrs = setAttr(attrs, 'fill', '#FFFFFF');
      } else if (fillHex && PASTELKI_INK_COLORS.has(fillHex)) {
        attrs = setAttr(attrs, 'fill', '#18181B');
      } else if (
        fillHex &&
        hexLuminance(fillHex) < 75 &&
        tok.type === 'self' &&
        isTinyDot(tok.tag, attrs) &&
        (!effStroke || effStroke === 'none')
      ) {
        attrs = setAttr(attrs, 'fill', '#18181B');
      } else {
        attrs = setAttr(attrs, 'fill', '#FFFFFF');
        const isUnstroked = !effStroke || effStroke === 'none';
        const isShape = ['g', 'path', 'circle', 'ellipse', 'rect', 'polygon'].includes(tok.tag);
        const isLargeEyePatch =
          item.inEyeGroup &&
          tok.tag === 'ellipse' &&
          parseFloat(getAttr(attrs, 'rx') || '0') >= 6 &&
          parseFloat(getAttr(attrs, 'ry') || '0') >= 6;
        if (
          isUnstroked &&
          isShape &&
          fillHex &&
          fillHex !== '#ffffff' &&
          ((!item.inEyeGroup && !strokedBodyFills.has(fillHex)) || isLargeEyePatch)
        ) {
          const op = getAttr(attrs, 'opacity');
          if (!op || parseFloat(op) >= 0.9) {
            attrs = setAttr(attrs, 'stroke', '#18181B');
            attrs = setAttr(attrs, 'stroke-width', '1.26');
            attrs = setAttr(attrs, 'stroke-linecap', 'round');
            attrs = setAttr(attrs, 'stroke-linejoin', 'round');
          }
        }
      }
    }

    if (tok.type === 'self' && getAttr(attrs, 'fill') === '#FFFFFF' && getAttr(attrs, 'opacity')) {
      const op = parseFloat(getAttr(attrs, 'opacity'));
      if (op < 0.9 && (!effStroke || effStroke === 'none')) continue;
    }

    outParts.push(`<${tok.tag}${attrs}${tok.type === 'self' ? '/>' : '>'}`);
  }

  return outParts.join('');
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

  // Ensure explicit width/height attributes on root <svg> so Safari <img> never collapses to 0x0
  out = out.replace(/<svg\b([^>]*)>/i, (_m, attrs) => {
    if (/\bwidth=/i.test(attrs) && /\bheight=/i.test(attrs)) return `<svg${attrs}>`;
    const wPx = Math.max(1, Math.round(vbW * 1.12));
    const hPx = Math.max(1, Math.round(vbH * 1.12));
    const cleaned = attrs
      .replace(/\s*\bwidth="[^"]*"/gi, '')
      .replace(/\s*\bheight="[^"]*"/gi, '');
    return `<svg${cleaned} width="${wPx}" height="${hPx}">`;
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
  // Ensure explicit width/height attributes on root <svg> so Safari <img> never collapses to 0x0
  const vbMatch = out.match(/viewBox="([^"]+)"/i);
  if (vbMatch) {
    const parts = vbMatch[1].trim().split(/[\s,]+/).map(Number);
    if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
      out = out.replace(/<svg\b([^>]*)>/i, (_m, attrs) => {
        if (/\bwidth=/i.test(attrs) && /\bheight=/i.test(attrs)) return `<svg${attrs}>`;
        const wPx = Math.max(1, Math.round(parts[2]));
        const hPx = Math.max(1, Math.round(parts[3]));
        const cleaned = attrs
          .replace(/\s*\bwidth="[^"]*"/gi, '')
          .replace(/\s*\bheight="[^"]*"/gi, '');
        return `<svg${cleaned} width="${wPx}" height="${hPx}">`;
      });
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
    const suggestedColors = extractSvgPalette(rawSvg, PASTELKI_INK_COLORS, 6);
    const lineArtSvg = convertPastelkiToLineArt(rawSvg);
    await fs.writeFile(path.join(SHEETS_DIR, `${item.id}.svg`), lineArtSvg, 'utf8');

    return {
      id: item.id,
      title: item.title,
      category: item.category,
      difficulty: item.difficulty,
      svgUrl: `/sheets/${item.id}.svg`,
      suggestedColors,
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
    const suggestedColors = extractSvgPalette(rawSvg, POKEMON_INK_COLORS, 7);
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
      suggestedColors,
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
    const suggestedColors = buildSheetPalette(PAVELKUKOV_PALETTES[item.id] || []);

    return {
      id: item.id,
      title: item.title,
      category: item.category,
      difficulty: item.difficulty,
      svgUrl: `/sheets/${item.id}.svg`,
      suggestedColors,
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

  // Merge any vectorized Pokemon TCG card sheets generated by scripts/vectorize-cards.py
  let cardEntries = [];
  try {
    cardEntries = JSON.parse(await fs.readFile(CARD_MANIFEST_PATH, 'utf8'));
    console.log(`Merged ${cardEntries.length} vectorized Pokemon card sheets from src/data/card-sheets.json.`);
  } catch {
    console.log('No src/data/card-sheets.json found yet; skipping vectorized card merge.');
  }

  // Order: Custom default sheet first, then Pokémon collection, Pokémon Cards, custom originals, Pastelki & pavelkukov
  const manifest = [
    DEFAULT_LANDING_SHEET,
    ...pokemonEntries,
    ...cardEntries,
    ...CUSTOM_ORIGINAL_SHEETS,
    ...pastelkiEntries,
    ...pavelEntries,
  ];

  // Normalize bundled local sheet URLs to compiled protobuf base sheets (`/sheets/<id>.pb`)
  for (const entry of manifest) {
    if (typeof entry.svgUrl === 'string' && /^\/sheets\/[^/?#]+\.svg$/i.test(entry.svgUrl)) {
      entry.svgUrl = entry.svgUrl.replace(/\.svg$/i, '.pb');
    }
  }

  // Remove any stale .svg source files in assets/sheets/ not in the manifest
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
  console.log(`Done! Saved ${manifest.length} coloring sheets to assets/sheets/ and src/data/sheets.json.`);
  console.log('Category counts:', counts);
  await compileSheets();
  await generateSheetThumbs();

  const { plans } = loadSemanticRegionPlans();
  const missingRegionPlans = manifest.filter(
    (s) =>
      s.id !== 'color-me-something-logo' &&
      typeof s.svgUrl === 'string' &&
      /\/sheets\/[^/?#]+\.(?:svg|pb)$/i.test(s.svgUrl) &&
      (!Array.isArray(plans[s.id]) || plans[s.id].length === 0),
  );
  if (missingRegionPlans.length > 0) {
    console.log(
      `\n${missingRegionPlans.length} bundled sheet(s) do not have semantic AI region plans yet.\n` +
        `Run \`pnpm run prepare:region-maps\`, then run scripts/color-sheets-workflow.py and \`pnpm run generate:thumbs\`.`,
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
