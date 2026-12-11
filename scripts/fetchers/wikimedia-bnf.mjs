/**
 * Fetcher for BnF 1920s French Public Domain Coloring Books via Wikimedia Commons API.
 *
 * Queries Wikimedia Commons categories for vintage BnF coloring albums (Jean Matet,
 * Gaston Maréchaux, André Hellé), skips already-imported pages, uses ImageMagick
 * saturation analysis to pick only the black-and-white line-art coloring pages
 * (skipping colored reference plates and book covers), and cleans aged cream paper
 * into crisp B&W PNGs ready for `scripts/import-sheets.ts`.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const COMMONS_API = 'https://commons.wikimedia.org/w/api.php';

/** Curated high-craft BnF 1920s coloring albums (Jean Matet & Gaston Maréchaux) */
const BNF_ALBUMS = [
  {
    categoryTitle: 'Category:Aux champs - Ill. Jean Matet - btv1b105800155',
    author: 'Jean Matet (BnF, c. 1920s)',
    defaultCategory: 'animals',
    prefix: 'bnf-champs',
    maxKeep: 5,
  },
  {
    categoryTitle: 'Category:Co-co-ri-co - Ill. Jean Matet - btv1b10574021v',
    author: 'Jean Matet (BnF, c. 1920s)',
    defaultCategory: 'animals',
    prefix: 'bnf-cocorico',
    maxKeep: 5,
  },
  {
    categoryTitle: 'Category:Bon voyage - Gaston Maréchaux - btv1b10509238q',
    author: 'Gaston Maréchaux (BnF, c. 1920s)',
    defaultCategory: 'vehicles',
    prefix: 'bnf-voyage',
    maxKeep: 6,
  },
  {
    categoryTitle: 'Category:Champions à 4 pattes - Gaston Maréchaux - btv1b10509240j',
    author: 'Gaston Maréchaux (BnF, c. 1920s)',
    defaultCategory: 'animals',
    prefix: 'bnf-champions',
    maxKeep: 6,
  },
  {
    categoryTitle: 'Category:Coloriages - Gaston Maréchaux - btv1b10509285f',
    author: 'Gaston Maréchaux (BnF, c. 1920s)',
    defaultCategory: 'everyday',
    prefix: 'bnf-coloriages',
    maxKeep: 6,
  },
  {
    categoryTitle: 'Category:Animaux sauvages - ll. de Jean Matet - btv1b10573583s',
    author: 'Jean Matet (BnF, c. 1920s)',
    defaultCategory: 'animals',
    prefix: 'bnf-sauvages',
    maxKeep: 4,
  },
  {
    categoryTitle: 'Category:Simples jouets - Ill. par Jean Matet - btv1b10573572x',
    author: 'Jean Matet (BnF, c. 1920s)',
    defaultCategory: 'everyday',
    prefix: 'bnf-jouets',
    maxKeep: 4,
  },
];

const PALETTES = {
  animals: ['#F59E0B', '#22C55E', '#38BDF8', '#EC4899', '#B4693E', '#EF4444'],
  vehicles: ['#EF4444', '#3B82F6', '#F59E0B', '#22C55E', '#64748B', '#F97316'],
  everyday: ['#3B82F6', '#F59E0B', '#10B981', '#EC4899', '#8B5CF6', '#EF4444'],
  nature: ['#22C55E', '#16A34A', '#FACC15', '#38BDF8', '#EC4899', '#F97316'],
};

async function fetchJson(url) {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(15000),
    headers: { 'User-Agent': 'ColorMeSomething-Fetcher/1.0 (https://colormesomething.com)' },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

async function downloadFile(url, dest) {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(20000),
    headers: { 'User-Agent': 'ColorMeSomething-Fetcher/1.0 (https://colormesomething.com)' },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  fs.writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
}

/** Measures CIELAB chroma variance (stddev of a* + b*) to distinguish colored plates from B&W line art on yellowed paper */
function analyzeScan(filePath) {
  try {
    const labStdOut = execFileSync(
      'magick',
      [
        filePath,
        '-gravity',
        'Center',
        '-crop',
        '76%x76%+0+0',
        '+repage',
        '-resize',
        '320x320>',
        '-colorspace',
        'Lab',
        '-format',
        '%[fx:standard_deviation.g+standard_deviation.b]',
        'info:',
      ],
      { encoding: 'utf8' },
    ).trim();
    const chromaStd = Number.parseFloat(labStdOut) || 0;
    return { chromaStd };
  } catch {
    return { chromaStd: 1 };
  }
}

/** Cleans aged 1920s cream paper scan into crisp B&W line art with clean white margin */
function cleanVintageScanToBw(rawPath, outPngPath) {
  // Shave scanner dark outer edges (8% margin), adaptive local threshold removes uneven yellowing cleanly
  execFileSync('magick', [
    rawPath,
    '-gravity',
    'Center',
    '-shave',
    '7%x7%',
    '-colorspace',
    'Gray',
    '-resize',
    '1400x1400>',
    // Local adaptive threshold handles yellowed paper gradients without losing thin ink lines
    '-negate',
    '-lat',
    '31x31+11%',
    '-negate',
    '-morphology',
    'Close',
    'Diamond:1',
    // Remove tiny scan speckles
    '-despeckle',
    '-trim',
    '+repage',
    '-bordercolor',
    'white',
    '-border',
    '60x60',
    '-threshold',
    '50%',
    outPngPath,
  ]);

  // Verify final ink density is reasonable (not blank, not solid black blotch)
  const whiteFracOut = execFileSync(
    'magick',
    [outPngPath, '-format', '%[fx:mean]', 'info:'],
    { encoding: 'utf8' },
  ).trim();
  const whiteFrac = Number.parseFloat(whiteFracOut) || 0;
  return 1 - whiteFrac; // inkFraction
}

export async function fetchWikimediaBnf(outDir, existingSourceUrls = new Set()) {
  fs.mkdirSync(outDir, { recursive: true });
  const rawDir = path.join(outDir, '_raw');
  fs.mkdirSync(rawDir, { recursive: true });
  const manifest = [];

  for (const album of BNF_ALBUMS) {
    let members;
    try {
      const data = await fetchJson(
        `${COMMONS_API}?action=query&list=categorymembers&cmtitle=${encodeURIComponent(album.categoryTitle)}&cmtype=file&cmlimit=60&format=json`,
      );
      members = (data.query?.categorymembers || []).map((m) => m.title);
    } catch (e) {
      console.warn(`[bnf] Failed album ${album.categoryTitle}: ${e.message}`);
      continue;
    }

    // Skip cover (pages 1-2) and back cover (last 2 pages)
    const innerPages = members.length > 5 ? members.slice(2, -2) : members;
    if (innerPages.length === 0) continue;

    // Fetch imageinfo in chunks of 20
    const pageInfos = [];
    for (let i = 0; i < innerPages.length; i += 20) {
      const chunk = innerPages.slice(i, i + 20);
      const info = await fetchJson(
        `${COMMONS_API}?action=query&titles=${encodeURIComponent(chunk.join('|'))}&prop=imageinfo&iiprop=url|size&iiurlwidth=1500&format=json`,
      );
      for (const p of Object.values(info.query?.pages || {})) {
        const ii = p.imageinfo?.[0];
        if (!ii) continue;
        pageInfos.push({
          title: p.title,
          downloadUrl: ii.thumburl || ii.url,
          wikiUrl: `https://commons.wikimedia.org/wiki/${encodeURIComponent(p.title.replace(/ /g, '_')).replace(/%3A/gi, ':')}`,
        });
      }
    }
    pageInfos.sort((a, b) => a.title.localeCompare(b.title));

    let keptForAlbum = 0;
    for (const page of pageInfos) {
      if (keptForAlbum >= album.maxKeep) break;
      if (existingSourceUrls.has(page.wikiUrl)) continue;

      const pageNumMatch = page.title.match(/\((\d+)\s+of\s+\d+\)/i);
      const pageNum = pageNumMatch ? pageNumMatch[1] : String(keptForAlbum + 1);
      const id = `${album.prefix}-p${pageNum}`;
      const rawPath = path.join(rawDir, `${id}.jpg`);
      const cleanPath = path.join(outDir, `${id}.png`);

      try {
        await downloadFile(page.downloadUrl, rawPath);
        const { chromaStd } = analyzeScan(rawPath);
        // Monochrome ink on aged cream paper has low Lab a*+b* variance (< 0.045); colored plates have high variance (> 0.06)
        if (chromaStd > 0.045) {
          continue;
        }
        const inkFrac = cleanVintageScanToBw(rawPath, cleanPath);
        // Reject nearly-blank pages (< 1.2% ink) or heavy text/dark-plate pages (> 24% ink)
        if (inkFrac < 0.012 || inkFrac > 0.24) {
          fs.unlinkSync(cleanPath);
          continue;
        }

        manifest.push({
          source: cleanPath,
          id,
          title: `${album.prefix.replace(/^bnf-/, '').replace(/\b\w/g, (c) => c.toUpperCase())} Plate ${pageNum}`,
          category: album.defaultCategory,
          difficulty: inkFrac > 0.09 ? 'detailed' : 'medium',
          suggestedColors: PALETTES[album.defaultCategory] || PALETTES.everyday,
          sourceName: 'BnF Gallica Vintage Coloring Books (Wikimedia Commons)',
          author: album.author,
          license: 'Public Domain',
          licenseUrl: 'https://creativecommons.org/publicdomain/mark/1.0/',
          sourceUrl: page.wikiUrl,
          adapted: true,
        });
        keptForAlbum++;
      } catch (e) {
        console.warn(`[bnf] Skipped ${id}: ${e.message}`);
      }
    }
    console.log(`[bnf] ${album.prefix}: kept ${keptForAlbum} B&W plates`);
  }

  return manifest;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const outDir = process.argv[2] || '/tmp/bnf-staged';
  const sheetsJsonPath = '/Users/kevin/Projects/games/coloring.squirrels.dk/src/data/sheets.json';
  const existing = new Set(
    JSON.parse(fs.readFileSync(sheetsJsonPath, 'utf8')).map((s) => s.sourceUrl).filter(Boolean),
  );
  const manifest = await fetchWikimediaBnf(outDir, existing);
  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  console.log(`Staged ${manifest.length} BnF vintage B&W pages in ${outDir}`);
}
