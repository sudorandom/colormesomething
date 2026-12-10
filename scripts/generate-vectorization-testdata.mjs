#!/usr/bin/env node
/**
 * Generates vectorized SVG outputs, legacy baseline comparisons, side-by-side
 * preview strips, manifest.json, and an interactive HTML review gallery for
 * every real-world image in `testdata/vectorization/inputs/`.
 *
 * Run via:
 *   ./node_modules/.bin/jiti scripts/generate-vectorization-testdata.mjs
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractPerceptualLineArtMask } from '../src/lib/photoLineArt.ts';
import { vectorizeBinaryMaskToSvg, vectorizeBwRgbaToSvg } from '../src/lib/vectorizeLineArt.ts';
import {
  despeckleLineArtMask,
  extractPaletteFromRgba,
  isShadedOrColoredRaster,
} from '../src/lib/lineArt.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const baseDir = path.join(repoRoot, 'testdata', 'vectorization');
const inputsDir = path.join(baseDir, 'inputs');
const outputsDir = path.join(baseDir, 'outputs');
const legacyOutputsDir = path.join(baseDir, 'outputs-legacy');
const comparisonsDir = path.join(baseDir, 'comparisons');

const MAGICK_BIN = fs.existsSync('/opt/homebrew/bin/magick') ? '/opt/homebrew/bin/magick' : 'magick';

const CASE_NOTES = {
  'photo-golden-retriever': 'Outdoor pet portrait with sunlit fur texture, grass bokeh, and dark eyes/nose.',
  'photo-tabby-cat': 'Close-up tabby cat with fine whiskers, striped coat markings, and soft depth-of-field.',
  'photo-portrait-artist': 'Natural window-light human portrait with soft skin tones, glasses, and knit sweater.',
  'photo-child-blowing-bubbles': 'Candid outdoor kid portrait with curly hair, iridescent soap bubbles, and park bokeh.',
  'photo-black-cat-sofa': 'Dark-on-dark stress test: jet-black cat on a charcoal velvet sofa with bright green eyes.',
  'photo-white-samoyed-snow': 'White-on-white stress test: fluffy white Samoyed dog sitting in bright snow.',
  'photo-sunflower-macro': 'Botanical macro with layered yellow petals, textured seed center, and green leaves.',
  'photo-lighthouse-coast': 'Coastal landscape combining crisp striped architecture with rocks, surf, and clouds.',
  'photo-vintage-locomotive': 'Dark metallic steam locomotive testing shadow lift on black iron wheels and rods.',
  'photo-vintage-beetle-street': 'Glossy pastel VW Beetle on cobblestones testing paint reflections vs body contours.',
  'photo-coral-reef-clownfish': 'Underwater clownfish in sea anemone testing hazy lighting and isoluminant hues.',
  'photo-mountain-lake-reflection': 'Wide alpine lake landscape with wooden rowboat, mountain peaks, and water reflections.',
  'photo-autumn-owl-branch': 'Camouflaged brown owl perched against rough tree bark and autumn leaves.',
  'photo-family-bicycle-park': 'Vintage bicycle with thin wheel spokes and flower basket against a textured brick wall.',
  'photo-fresh-fruit-bowl': 'Smooth curved fruit bowl (apples, bananas, grapes, orange) on textured linen.',
  'photo-stained-glass-window': 'Backlit cathedral rose stained-glass window with thick dark lead lines and vivid glass.',
  'photo-cupcakes-table': 'Still-life photo with subtle pastel frosting folds, sprinkles, and wood table grain.',
  'photo-tropical-parrot': 'High-saturation scarlet macaw testing isoluminant color boundaries and foliage.',
  'photo-monarch-butterfly': 'Macro butterfly with fine dark wing veins and bright spots on a purple flower.',
  'photo-cozy-cottage': 'Detailed half-timbered stone cottage with roof tiles, flower boxes, and cobblestones.',
  'drawing-bw-clean-scan': 'Clean anti-aliased B&W raster scan verifying crisp hairlines and zero regression.',
  'drawing-bw-shadowed-paper': 'B&W line drawing on warm paper with heavy diagonal lighting shadow and grain.',
  'drawing-pencil-sketch-shadowed': 'Phone photo of a graphite pencil drawing on warm paper with a dark diagonal shadow.',
  'drawing-pen-sketch-notebook': 'Phone photo of a black fineliner drawing on textured off-white paper in dim light.',
  'drawing-crayon-kid-house': 'Overhead photo of a child wax-crayon drawing (house, rainbow, sun, family) on white paper.',
  'drawing-colored-pencil-dragon': 'Layered colored-pencil drawing of a green dragon with scales and soft shading (no black ink).',
  'drawing-faint-pencil-portrait': 'Very light HB graphite pencil sketch of a horse head on rumpled paper in cool light.',
  'drawing-marker-doodle-page': 'Felt-tip marker doodles (robots, rockets, planets) drawn over faint blue lined notebook paper.',
  'illustration-watercolor-treehouse': 'Detailed watercolor-and-ink storybook illustration with soft washes and foliage.',
  'illustration-anime-mecha': 'Detailed colored anime illustration with dark metallic armor, glowing visor, and pipes.',
  'illustration-folk-mandala': 'Intricate colored folk-art floral mandala with dense motifs and color-on-color edges.',
  'illustration-pixel-art-castle': 'Crisp retro 16-bit pixel art scene with castle, knight, clouds, and blocky terrain.',
  'illustration-oil-painting-sailboat': 'Thick impasto oil painting of colorful harbor sailboats with heavy brushstroke texture.',
  'illustration-botanical-poster': 'Vintage scientific botanical plate with shaded mushrooms, ferns, beetles, and fine hatching.',
  'render-plush-dinosaur': 'Softly lit 3D studio render of a fuzzy pastel plush toy with low-contrast shading.',
  'render-lego-spaceship': 'Glossy interlocking plastic brick spaceship toy on white backdrop with specular studs.',
};

function classifyCategory(name) {
  if (name.startsWith('photo-')) return 'photo';
  if (name.startsWith('drawing-')) return 'sketch';
  if (name.startsWith('illustration-')) return 'illustration';
  if (name.startsWith('render-')) return 'render';
  return 'other';
}

function legacyIsShadedOrColored(rawData) {
  let opaqueCount = 0;
  let chromaticCount = 0;
  let midtoneCount = 0;
  for (let i = 0; i < rawData.length; i += 16) {
    if (rawData[i + 3] < 128) continue;
    opaqueCount++;
    const r = rawData[i];
    const g = rawData[i + 1];
    const b = rawData[i + 2];
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    const sat = maxC === 0 ? 0 : (maxC - minC) / maxC;
    if (sat > 0.22 && lum > 40 && lum < 238) chromaticCount++;
    if (lum >= 65 && lum <= 215) midtoneCount++;
  }
  return opaqueCount > 0 && (chromaticCount / opaqueCount > 0.04 || midtoneCount / opaqueCount > 0.16);
}

/**
 * Reproduces the pre-upgrade RGB-Sobel (138/68) + 3x3 Gaussian pipeline for A/B comparison.
 */
function runLegacyPipeline(rawData, w, h) {
  const total = w * h;
  if (!legacyIsShadedOrColored(rawData)) {
    const bwMask = new Uint8Array(total);
    for (let p = 0, i = 0; p < total; p++, i += 4) {
      const a = rawData[i + 3] / 255;
      const r = rawData[i] * a + 255 * (1 - a);
      const g = rawData[i + 1] * a + 255 * (1 - a);
      const b = rawData[i + 2] * a + 255 * (1 - a);
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      if ((225 - lum) / 150 >= 0.45) bwMask[p] = 1;
    }
    return { svg: vectorizeBinaryMaskToSvg(bwMask, w, h), route: 'legacy-bw', inkPixels: countInk(bwMask) };
  }

  const compR = new Float32Array(total);
  const compG = new Float32Array(total);
  const compB = new Float32Array(total);
  for (let p = 0, i = 0; p < total; p++, i += 4) {
    const af = rawData[i + 3] / 255;
    compR[p] = rawData[i] * af + 255 * (1 - af);
    compG[p] = rawData[i + 1] * af + 255 * (1 - af);
    compB[p] = rawData[i + 2] * af + 255 * (1 - af);
  }

  const tmpR = new Float32Array(total);
  const tmpG = new Float32Array(total);
  const tmpB = new Float32Array(total);
  const smR = new Float32Array(total);
  const smG = new Float32Array(total);
  const smB = new Float32Array(total);
  const smLum = new Float32Array(total);

  const blur3x3 = (sR, sG, sB, dR, dG, dB) => {
    for (let y = 0; y < h; y++) {
      const y0 = Math.max(0, y - 1) * w;
      const y1 = y * w;
      const y2 = Math.min(h - 1, y + 1) * w;
      for (let x = 0; x < w; x++) {
        const xm = Math.max(0, x - 1);
        const xp = Math.min(w - 1, x + 1);
        const idx = y1 + x;
        dR[idx] =
          (sR[y0 + xm] + 2 * sR[y0 + x] + sR[y0 + xp] +
            2 * sR[y1 + xm] + 4 * sR[idx] + 2 * sR[y1 + xp] +
            sR[y2 + xm] + 2 * sR[y2 + x] + sR[y2 + xp]) / 16;
        dG[idx] =
          (sG[y0 + xm] + 2 * sG[y0 + x] + sG[y0 + xp] +
            2 * sG[y1 + xm] + 4 * sG[idx] + 2 * sG[y1 + xp] +
            sG[y2 + xm] + 2 * sG[y2 + x] + sG[y2 + xp]) / 16;
        dB[idx] =
          (sB[y0 + xm] + 2 * sB[y0 + x] + sB[y0 + xp] +
            2 * sB[y1 + xm] + 4 * sB[idx] + 2 * sB[y1 + xp] +
            sB[y2 + xm] + 2 * sB[y2 + x] + sB[y2 + xp]) / 16;
      }
    }
  };
  blur3x3(compR, compG, compB, tmpR, tmpG, tmpB);
  blur3x3(tmpR, tmpG, tmpB, smR, smG, smB);
  for (let i = 0; i < total; i++) smLum[i] = 0.299 * smR[i] + 0.587 * smG[i] + 0.114 * smB[i];

  const gradMag = new Float32Array(total);
  const gradDir = new Uint8Array(total);
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    const rowUp = (y - 1) * w;
    const rowDn = (y + 1) * w;
    for (let x = 1; x < w - 1; x++) {
      const idx = row + x;
      const gxR = -smR[rowUp + x - 1] + smR[rowUp + x + 1] - 2 * smR[idx - 1] + 2 * smR[idx + 1] - smR[rowDn + x - 1] + smR[rowDn + x + 1];
      const gyR = -smR[rowUp + x - 1] - 2 * smR[rowUp + x] - smR[rowUp + x + 1] + smR[rowDn + x - 1] + 2 * smR[rowDn + x] + smR[rowDn + x + 1];
      const gxG = -smG[rowUp + x - 1] + smG[rowUp + x + 1] - 2 * smG[idx - 1] + 2 * smG[idx + 1] - smG[rowDn + x - 1] + smG[rowDn + x + 1];
      const gyG = -smG[rowUp + x - 1] - 2 * smG[rowUp + x] - smG[rowUp + x + 1] + smG[rowDn + x - 1] + 2 * smG[rowDn + x] + smG[rowDn + x + 1];
      const gxB = -smB[rowUp + x - 1] + smB[rowUp + x + 1] - 2 * smB[idx - 1] + 2 * smB[idx + 1] - smB[rowDn + x - 1] + smB[rowDn + x + 1];
      const gyB = -smB[rowUp + x - 1] - 2 * smB[rowUp + x] - smB[rowUp + x + 1] + smB[rowDn + x - 1] + 2 * smB[rowDn + x] + smB[rowDn + x + 1];
      const mR = Math.hypot(gxR, gyR);
      const mG = Math.hypot(gxG, gyG);
      const mB = Math.hypot(gxB, gyB);
      let mag = mR;
      let domGx = gxR;
      let domGy = gyR;
      if (mG > mag) {
        mag = mG;
        domGx = gxG;
        domGy = gyG;
      }
      if (mB > mag) {
        mag = mB;
        domGx = gxB;
        domGy = gyB;
      }
      gradMag[idx] = mag;
      let angle = (Math.atan2(domGy, domGx) * 180) / Math.PI;
      if (angle < 0) angle += 180;
      if (angle < 22.5 || angle >= 157.5) gradDir[idx] = 0;
      else if (angle < 67.5) gradDir[idx] = 1;
      else if (angle < 112.5) gradDir[idx] = 2;
      else gradDir[idx] = 3;
    }
  }

  const highThresh = 138;
  const lowThresh = 68;
  const nmsStrong = new Uint8Array(total);
  const nmsWeak = new Uint8Array(total);
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const idx = row + x;
      const m = gradMag[idx];
      if (m < lowThresh) continue;
      const dir = gradDir[idx];
      const n1 = dir === 0 ? gradMag[idx - 1] : dir === 1 ? gradMag[idx - w - 1] : dir === 2 ? gradMag[idx - w] : gradMag[idx - w + 1];
      const n2 = dir === 0 ? gradMag[idx + 1] : dir === 1 ? gradMag[idx + w + 1] : dir === 2 ? gradMag[idx + w] : gradMag[idx + w - 1];
      if (m >= n1 && m >= n2) {
        if (m >= highThresh) nmsStrong[idx] = 1;
        else nmsWeak[idx] = 1;
      }
    }
  }

  const thinMask = new Uint8Array(total);
  const stack = [];
  for (let i = 0; i < total; i++) {
    if (nmsStrong[i]) {
      thinMask[i] = 1;
      stack.push(i);
    }
  }
  while (stack.length > 0) {
    const cur = stack.pop();
    const cx = cur % w;
    const cy = (cur - cx) / w;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const nx = cx + dx;
        const ny = cy + dy;
        if (nx < 1 || nx >= w - 1 || ny < 1 || ny >= h - 1) continue;
        const nIdx = ny * w + nx;
        if (nmsWeak[nIdx] && !thinMask[nIdx]) {
          thinMask[nIdx] = 1;
          stack.push(nIdx);
        }
      }
    }
  }

  const clean = despeckleLineArtMask(thinMask, smLum, w, h);
  return { svg: vectorizeBinaryMaskToSvg(clean, w, h), route: 'legacy-sobel', inkPixels: countInk(clean) };
}

function countInk(mask) {
  let c = 0;
  for (let i = 0; i < mask.length; i++) if (mask[i]) c++;
  return c;
}

function escapeHtml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function buildHtmlGallery(items) {
  const jsonPayload = JSON.stringify(items);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Color Me Something - Vectorization Test Suite (${items.length} cases)</title>
<style>
  :root {
    --bg: #f6f7f9;
    --card: #ffffff;
    --border: #e2e5ec;
    --ink: #18181b;
    --muted: #52525b;
    --accent: #2563eb;
    --accent-soft: #dbeafe;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: var(--bg);
    color: var(--ink);
    line-height: 1.45;
  }
  header {
    position: sticky;
    top: 0;
    z-index: 20;
    background: rgba(255, 255, 255, 0.94);
    backdrop-filter: blur(8px);
    border-bottom: 1px solid var(--border);
    padding: 14px 24px;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  .title-block h1 {
    margin: 0;
    font-size: 18px;
    font-weight: 700;
  }
  .title-block p {
    margin: 2px 0 0;
    font-size: 13px;
    color: var(--muted);
  }
  .controls {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
  }
  .pill-group {
    display: inline-flex;
    background: #eef0f4;
    padding: 3px;
    border-radius: 10px;
    gap: 2px;
  }
  button.pill {
    border: 0;
    background: transparent;
    color: var(--muted);
    font-size: 12.5px;
    font-weight: 600;
    padding: 6px 11px;
    border-radius: 8px;
    cursor: pointer;
  }
  button.pill.active {
    background: #fff;
    color: var(--ink);
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
  }
  main {
    max-width: 1680px;
    margin: 0 auto;
    padding: 20px 24px 64px;
    display: flex;
    flex-direction: column;
    gap: 20px;
  }
  .case-card {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 14px;
    overflow: hidden;
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.04);
  }
  .case-head {
    padding: 12px 16px;
    border-bottom: 1px solid var(--border);
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }
  .case-title {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .case-title h2 {
    margin: 0;
    font-size: 15px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  }
  .badge {
    font-size: 11px;
    font-weight: 600;
    padding: 2px 8px;
    border-radius: 999px;
    background: #eef0f4;
    color: #3f3f46;
    text-transform: uppercase;
    letter-spacing: 0.03em;
  }
  .badge.route-photo { background: #dbeafe; color: #1d4ed8; }
  .badge.route-bw { background: #dcfce7; color: #15803d; }
  .meta-line {
    font-size: 12.5px;
    color: var(--muted);
    display: flex;
    gap: 12px;
    flex-wrap: wrap;
    align-items: center;
  }
  .swatches {
    display: inline-flex;
    gap: 4px;
    align-items: center;
  }
  .swatch {
    width: 14px;
    height: 14px;
    border-radius: 4px;
    border: 1px solid rgba(0, 0, 0, 0.16);
  }
  .case-note {
    padding: 8px 16px 0;
    margin: 0;
    font-size: 13px;
    color: var(--muted);
  }
  .panels {
    padding: 12px 16px 16px;
    display: grid;
    gap: 12px;
  }
  .panels.mode-trio { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .panels.mode-duo { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .panels.mode-svg { grid-template-columns: minmax(0, 820px); justify-content: center; }
  @media (max-width: 960px) {
    .panels.mode-trio, .panels.mode-duo { grid-template-columns: 1fr; }
  }
  figure {
    margin: 0;
    border: 1px solid var(--border);
    border-radius: 10px;
    overflow: hidden;
    background: #ffffff;
    display: flex;
    flex-direction: column;
  }
  figure figcaption {
    font-size: 12px;
    font-weight: 600;
    color: var(--muted);
    padding: 6px 10px;
    background: #f9fafb;
    border-bottom: 1px solid var(--border);
    display: flex;
    justify-content: space-between;
  }
  figure img {
    width: 100%;
    height: auto;
    display: block;
    background: #ffffff;
    cursor: zoom-in;
  }
  .slider-wrap {
    position: relative;
    max-width: 780px;
    margin: 0 auto;
    border: 1px solid var(--border);
    border-radius: 10px;
    overflow: hidden;
    background: #fff;
    user-select: none;
    touch-action: none;
    cursor: ew-resize;
  }
  .slider-wrap img.base {
    width: 100%;
    height: auto;
    display: block;
    pointer-events: none;
  }
  .slider-wrap .overlay {
    position: absolute;
    inset: 0;
    clip-path: inset(0 50% 0 0);
    pointer-events: none;
  }
  .slider-wrap .overlay img {
    width: 100%;
    height: 100%;
    display: block;
  }
  .slider-wrap .slider-divider {
    position: absolute;
    top: 0;
    bottom: 0;
    left: 50%;
    width: 2px;
    background: var(--accent);
    transform: translateX(-1px);
    pointer-events: none;
  }
  .slider-wrap .slider-handle {
    position: absolute;
    top: 50%;
    left: 50%;
    width: 28px;
    height: 28px;
    border-radius: 999px;
    background: var(--accent);
    color: #fff;
    font-size: 13px;
    font-weight: 700;
    display: flex;
    align-items: center;
    justify-content: center;
    transform: translate(-50%, -50%);
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.28);
  }
  .slider-range {
    width: 100%;
    max-width: 780px;
    margin: 10px auto 0;
    display: block;
  }
  #lightbox {
    position: fixed;
    inset: 0;
    background: rgba(15, 23, 42, 0.88);
    display: none;
    align-items: center;
    justify-content: center;
    z-index: 100;
    padding: 24px;
    cursor: zoom-out;
  }
  #lightbox.open { display: flex; }
  #lightbox img {
    max-width: 95vw;
    max-height: 92vh;
    background: #fff;
    border-radius: 10px;
    box-shadow: 0 20px 50px rgba(0, 0, 0, 0.45);
  }
</style>
</head>
<body>
<header>
  <div class="title-block">
    <h1>Color Me Something: Vectorization Visual Test Suite</h1>
    <p id="summary"></p>
  </div>
  <div class="controls">
    <div class="pill-group" id="cat-filters">
      <button class="pill active" data-cat="all">All</button>
      <button class="pill" data-cat="photo">Photos</button>
      <button class="pill" data-cat="sketch">Sketches</button>
      <button class="pill" data-cat="illustration">Illustrations</button>
      <button class="pill" data-cat="render">3D Renders</button>
    </div>
    <div class="pill-group" id="view-modes">
      <button class="pill active" data-mode="trio">Original / Legacy / New</button>
      <button class="pill" data-mode="duo">Original / New</button>
      <button class="pill" data-mode="slider">Swipe Compare</button>
      <button class="pill" data-mode="svg">New SVG Only</button>
    </div>
  </div>
</header>
<main id="gallery"></main>
<div id="lightbox"><img alt="Enlarged preview" /></div>
<script>
const ITEMS = ${jsonPayload};
let activeCat = 'all';
let activeMode = 'trio';

const gallery = document.getElementById('gallery');
const summary = document.getElementById('summary');
const lightbox = document.getElementById('lightbox');
const lightboxImg = lightbox.querySelector('img');

lightbox.addEventListener('click', () => lightbox.classList.remove('open'));
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') lightbox.classList.remove('open');
});

function openLightbox(src) {
  lightboxImg.src = src;
  lightbox.classList.add('open');
}

function render() {
  const filtered = activeCat === 'all' ? ITEMS : ITEMS.filter((it) => it.category === activeCat);
  const avgMs = filtered.length
    ? Math.round(filtered.reduce((s, x) => s + x.totalMs, 0) / filtered.length)
    : 0;
  const avgKb = filtered.length
    ? Math.round(filtered.reduce((s, x) => s + x.svgBytes, 0) / filtered.length / 1024)
    : 0;
  summary.textContent = filtered.length + ' cases shown | avg ' + avgMs + ' ms | avg ' + avgKb + ' KB SVG | click any image to zoom';

  gallery.innerHTML = '';
  for (const it of filtered) {
    const card = document.createElement('section');
    card.className = 'case-card';

    const routeLabel = it.route === 'bw-paper-normalized' ? 'Paper-Normalized B&W' : 'Perceptual Lab Edges';
    const routeClass = it.route === 'bw-paper-normalized' ? 'route-bw' : 'route-photo';
    const swatchesHtml = (it.suggestedColors || [])
      .map((hex) => '<span class="swatch" style="background:' + hex + '" title="' + hex + '"></span>')
      .join('');

    card.innerHTML =
      '<div class="case-head">' +
        '<div class="case-title">' +
          '<h2>' + it.name + '</h2>' +
          '<span class="badge">' + it.category + '</span>' +
          '<span class="badge ' + routeClass + '">' + routeLabel + '</span>' +
        '</div>' +
        '<div class="meta-line">' +
          '<span>' + it.width + 'x' + it.height + '</span>' +
          '<span>New: ' + it.totalMs + 'ms / ' + Math.round(it.svgBytes / 1024) + 'KB</span>' +
          '<span>Legacy: ' + Math.round(it.legacySvgBytes / 1024) + 'KB</span>' +
          '<span class="swatches">' + swatchesHtml + '</span>' +
        '</div>' +
      '</div>' +
      (it.note ? '<p class="case-note">' + it.note + '</p>' : '');

    const panels = document.createElement('div');
    if (activeMode === 'slider') {
      panels.className = 'panels';
      const wrap = document.createElement('div');
      wrap.innerHTML =
        '<div class="slider-wrap">' +
          '<img class="base" src="' + it.outputSvgRel + '" alt="New SVG" />' +
          '<div class="overlay"><img src="' + it.inputRel + '" alt="Original" /></div>' +
          '<div class="slider-divider"><div class="slider-handle">&#8596;</div></div>' +
        '</div>' +
        '<input class="slider-range" type="range" min="0" max="100" value="50" />';
      const sliderBox = wrap.querySelector('.slider-wrap');
      const overlay = wrap.querySelector('.overlay');
      const divider = wrap.querySelector('.slider-divider');
      const range = wrap.querySelector('.slider-range');
      const setSplit = (pct) => {
        const clamped = Math.max(0, Math.min(100, pct));
        overlay.style.clipPath = 'inset(0 ' + (100 - clamped) + '% 0 0)';
        divider.style.left = clamped + '%';
        range.value = String(Math.round(clamped));
      };
      range.addEventListener('input', () => setSplit(Number(range.value)));
      let dragging = false;
      const updateFromPointer = (ev) => {
        const rect = sliderBox.getBoundingClientRect();
        if (rect.width <= 0) return;
        setSplit(((ev.clientX - rect.left) / rect.width) * 100);
      };
      sliderBox.addEventListener('pointerdown', (ev) => {
        dragging = true;
        sliderBox.setPointerCapture(ev.pointerId);
        updateFromPointer(ev);
      });
      sliderBox.addEventListener('pointermove', (ev) => {
        if (dragging) updateFromPointer(ev);
      });
      sliderBox.addEventListener('pointerup', () => { dragging = false; });
      sliderBox.addEventListener('pointercancel', () => { dragging = false; });
      panels.appendChild(wrap);
    } else {
      panels.className = 'panels mode-' + activeMode;
      const figs = [];
      if (activeMode === 'trio' || activeMode === 'duo') {
        figs.push({ label: 'Original Input', meta: it.inputFile, src: it.inputRel });
      }
      if (activeMode === 'trio') {
        figs.push({
          label: 'Legacy Baseline (RGB Sobel 138/68)',
          meta: Math.round(it.legacySvgBytes / 1024) + ' KB',
          src: it.legacySvgRel,
        });
      }
      figs.push({
        label: 'Current Pipeline (Vectorized SVG)',
        meta: Math.round(it.svgBytes / 1024) + ' KB · ' + it.totalMs + ' ms',
        src: it.outputSvgRel,
      });

      for (const f of figs) {
        const fig = document.createElement('figure');
        fig.innerHTML =
          '<figcaption><span>' + f.label + '</span><span>' + f.meta + '</span></figcaption>' +
          '<img loading="lazy" src="' + f.src + '" alt="' + f.label + '" />';
        fig.querySelector('img').addEventListener('click', () => openLightbox(f.src));
        panels.appendChild(fig);
      }
    }

    card.appendChild(panels);
    gallery.appendChild(card);
  }
}

document.querySelectorAll('#cat-filters .pill').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('#cat-filters .pill').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    activeCat = btn.dataset.cat;
    render();
  });
});

document.querySelectorAll('#view-modes .pill').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('#view-modes .pill').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    activeMode = btn.dataset.mode;
    render();
  });
});

render();
</script>
</body>
</html>
`;
}

function main() {
  if (!fs.existsSync(inputsDir)) {
    throw new Error(`Missing inputs directory: ${inputsDir}`);
  }
  fs.mkdirSync(outputsDir, { recursive: true });
  fs.mkdirSync(legacyOutputsDir, { recursive: true });
  fs.mkdirSync(comparisonsDir, { recursive: true });

  const files = fs
    .readdirSync(inputsDir)
    .filter((f) => /\.(jpe?g|png|webp)$/i.test(f) && !f.startsWith('.'))
    .sort();

  const manifestItems = [];

  for (const file of files) {
    const inputPath = path.join(inputsDir, file);
    const name = file.replace(/\.[^.]+$/, '');
    const natDims = execFileSync(
      MAGICK_BIN,
      [inputPath, '-auto-orient', '-format', '%w %h', 'info:'],
      { encoding: 'utf8' },
    ).trim();
    const [natW, natH] = natDims.split(/\s+/).map(Number);
    const maxNat = Math.max(natW, natH);
    const targetMax = maxNat < 850 ? 900 : Math.min(1100, maxNat);
    const scale = targetMax / maxNat;
    const w = Math.max(64, Math.round(natW * scale));
    const h = Math.max(64, Math.round(natH * scale));

    const rgbaBuf = execFileSync(
      MAGICK_BIN,
      [inputPath, '-auto-orient', '-resize', `${w}x${h}!`, '-depth', '8', 'rgba:-'],
      { maxBuffer: 64 * 1024 * 1024 },
    );
    const rawData = new Uint8ClampedArray(rgbaBuf.buffer, rgbaBuf.byteOffset, rgbaBuf.byteLength);

    const suggestedColors = extractPaletteFromRgba(rawData, 6);
    const tStart = performance.now();
    const isColored = isShadedOrColoredRaster(rawData);
    let svg;
    let route;
    let inkPct = 0;

    if (!isColored) {
      route = 'bw-paper-normalized';
      svg = vectorizeBwRgbaToSvg(rawData, w, h);
    } else {
      route = 'perceptual-lab-edges';
      const mask = extractPerceptualLineArtMask(rawData, w, h);
      inkPct = Number(((100 * countInk(mask)) / (w * h)).toFixed(2));
      svg = vectorizeBinaryMaskToSvg(mask, w, h);
    }
    const totalMs = Math.round(performance.now() - tStart);

    const legacy = runLegacyPipeline(rawData, w, h);

    const outputSvgPath = path.join(outputsDir, `${name}.svg`);
    const legacySvgPath = path.join(legacyOutputsDir, `${name}.svg`);
    fs.writeFileSync(outputSvgPath, svg, 'utf8');
    fs.writeFileSync(legacySvgPath, legacy.svg, 'utf8');

    // Render compact 3-up comparison image (Original | Legacy | Current SVG) for quick Finder/IDE preview
    const tmpOrig = path.join(comparisonsDir, `.tmp-${name}-orig.png`);
    const tmpLegacy = path.join(comparisonsDir, `.tmp-${name}-legacy.png`);
    const tmpNew = path.join(comparisonsDir, `.tmp-${name}-new.png`);
    const compPath = path.join(comparisonsDir, `${name}-compare.jpg`);

    const panelMax = 520;
    const pScale = panelMax / Math.max(w, h);
    const pw = Math.round(w * pScale);
    const ph = Math.round(h * pScale);

    execFileSync(MAGICK_BIN, [inputPath, '-auto-orient', '-resize', `${pw}x${ph}!`, tmpOrig]);
    execFileSync(MAGICK_BIN, ['-background', 'white', legacySvgPath, '-resize', `${pw}x${ph}!`, '-flatten', tmpLegacy]);
    execFileSync(MAGICK_BIN, ['-background', 'white', outputSvgPath, '-resize', `${pw}x${ph}!`, '-flatten', tmpNew]);
    execFileSync(MAGICK_BIN, [
      tmpOrig,
      tmpLegacy,
      tmpNew,
      '+append',
      '-quality',
      '84',
      compPath,
    ]);
    fs.rmSync(tmpOrig, { force: true });
    fs.rmSync(tmpLegacy, { force: true });
    fs.rmSync(tmpNew, { force: true });

    const item = {
      name,
      category: classifyCategory(name),
      note: CASE_NOTES[name] || '',
      inputFile: file,
      inputRel: `inputs/${file}`,
      outputSvgRel: `outputs/${name}.svg`,
      legacySvgRel: `outputs-legacy/${name}.svg`,
      comparisonRel: `comparisons/${name}-compare.jpg`,
      width: w,
      height: h,
      route,
      totalMs,
      inkPct,
      svgBytes: Buffer.byteLength(svg, 'utf8'),
      legacySvgBytes: Buffer.byteLength(legacy.svg, 'utf8'),
      suggestedColors,
    };
    manifestItems.push(item);

    console.log(
      `${name.padEnd(34)} ${String(w + 'x' + h).padEnd(10)} ${route.padEnd(20)} ${String(totalMs + 'ms').padStart(6)}  new=${String(Math.round(item.svgBytes / 1024) + 'KB').padStart(5)}  legacy=${String(Math.round(item.legacySvgBytes / 1024) + 'KB').padStart(5)}`,
    );
  }

  fs.writeFileSync(path.join(baseDir, 'manifest.json'), JSON.stringify(manifestItems, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(baseDir, 'index.html'), buildHtmlGallery(manifestItems), 'utf8');
  console.log(`\nWrote ${manifestItems.length} cases to testdata/vectorization/index.html`);
}

main();
