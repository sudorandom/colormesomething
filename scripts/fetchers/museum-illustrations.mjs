/**
 * Fetcher for curated Public Domain / CC0 museum woodblocks & classic ink book
 * illustrations from:
 *   1. Cleveland Museum of Art Open Access API (CC0 monochrome woodcuts & prints)
 *   2. Wikimedia Commons Public Domain classic children's ink illustrators
 *      (W.W. Denslow: Wizard of Oz, Vilhelm Pedersen: Hans Christian Andersen,
 *       Walter Crane: Fairy Tales, John Tenniel: Alice in Wonderland,
 *       Katsushika Hokusai: Hokusai Manga woodblock sketches)
 *
 * Applies adaptive ink extraction to lift clean line work from aged paper, filters
 * out overly dense/dark plates, and outputs PNGs + manifest for strict visual QA.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const COMMONS_API = 'https://commons.wikimedia.org/w/api.php';
const CMA_API = 'https://openaccess-api.clevelandart.org/api/artworks/';

const CLASSIC_BOOK_CATEGORIES = [
  {
    categoryTitle: 'Category:The Wonderful Wizard of Oz',
    prefix: 'classic-oz',
    author: 'W. W. Denslow (1900, Public Domain)',
    sourceName: 'Classic Storybook Illustrations (Public Domain)',
    category: 'mythical',
    maxKeep: 6,
  },
  {
    categoryTitle: 'Category:Drawings by Vilhelm Pedersen',
    prefix: 'classic-hca',
    author: 'Vilhelm Pedersen (Hans Christian Andersen, Public Domain)',
    sourceName: 'Classic Storybook Illustrations (Public Domain)',
    category: 'mythical',
    maxKeep: 6,
  },
  {
    categoryTitle: "Category:John Tenniel's illustrations of Alice's Adventures in Wonderland",
    prefix: 'classic-alice',
    author: 'John Tenniel (1865, Public Domain)',
    sourceName: 'Classic Storybook Illustrations (Public Domain)',
    category: 'mythical',
    maxKeep: 6,
  },
  {
    categoryTitle: 'Category:Hokusai manga',
    prefix: 'classic-hokusai',
    author: 'Katsushika Hokusai (1814, Public Domain)',
    sourceName: 'Classic Japanese Woodblock Studies (Public Domain)',
    category: 'animals',
    maxKeep: 6,
  },
];

const PALETTES = {
  mythical: ['#8B5CF6', '#EC4899', '#38BDF8', '#FACC15', '#22C55E', '#F97316'],
  animals: ['#F59E0B', '#22C55E', '#38BDF8', '#B4693E', '#EC4899', '#EF4444'],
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

function slugify(str) {
  return str
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 44);
}

/**
 * Extracts crisp line art from vintage ink illustrations or woodblock prints.
 * - For monochrome ink drawings: local adaptive threshold lifts black ink cleanly off cream paper.
 * - For colored prints: Sobel/DoG edge extraction isolates bold ink contours without dark color blobs.
 */
function extractMuseumLineArt(rawPath, outPngPath, isColoredPrint = false) {
  if (isColoredPrint) {
    // Difference-of-Gaussians edge extraction + dark-ink boost for color woodblock prints
    execFileSync('magick', [
      rawPath,
      '-gravity',
      'Center',
      '-shave',
      '4%x4%',
      '-colorspace',
      'Gray',
      '-resize',
      '1300x1300>',
      '(',
      '+clone',
      '-blur',
      '0x2.2',
      ')',
      '-compose',
      'DivideSrc',
      '-composite',
      '-normalize',
      '-level',
      '52%,92%',
      '-threshold',
      '72%',
      '-morphology',
      'Close',
      'Diamond:1',
      '-despeckle',
      '-trim',
      '+repage',
      '-bordercolor',
      'white',
      '-border',
      '56x56',
      outPngPath,
    ]);
  } else {
    execFileSync('magick', [
      rawPath,
      '-gravity',
      'Center',
      '-shave',
      '3%x3%',
      '-colorspace',
      'Gray',
      '-resize',
      '1300x1300>',
      '-negate',
      '-lat',
      '27x27+13%',
      '-negate',
      '-morphology',
      'Close',
      'Diamond:1',
      '-despeckle',
      '-trim',
      '+repage',
      '-bordercolor',
      'white',
      '-border',
      '56x56',
      '-threshold',
      '50%',
      outPngPath,
    ]);
  }
  const whiteFracOut = execFileSync('magick', [outPngPath, '-format', '%[fx:mean]', 'info:'], {
    encoding: 'utf8',
  }).trim();
  return 1 - (Number.parseFloat(whiteFracOut) || 0);
}

function measureColorSaturation(filePath) {
  try {
    const out = execFileSync(
      'magick',
      [
        filePath,
        '-gravity',
        'Center',
        '-crop',
        '76%x76%+0+0',
        '+repage',
        '-colorspace',
        'HSL',
        '-channel',
        'G',
        '-separate',
        '-threshold',
        '28%',
        '-format',
        '%[fx:mean]',
        'info:',
      ],
      { encoding: 'utf8' },
    ).trim();
    return Number.parseFloat(out) || 0;
  } catch {
    return 0;
  }
}

export async function fetchMuseumIllustrations(outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  const rawDir = path.join(outDir, '_raw');
  fs.mkdirSync(rawDir, { recursive: true });
  const manifest = [];

  // 1. Curated Wikimedia Commons classic public-domain ink illustrators
  for (const col of CLASSIC_BOOK_CATEGORIES) {
    let members = [];
    try {
      const data = await fetchJson(
        `${COMMONS_API}?action=query&list=categorymembers&cmtitle=${encodeURIComponent(col.categoryTitle)}&cmtype=file&cmlimit=40&format=json`,
      );
      members = (data.query?.categorymembers || [])
        .map((m) => m.title)
        .filter((t) => /\.(jpg|jpeg|png)$/i.test(t) && !/cover|title|frontispiece|page_\d+_text/i.test(t));
    } catch (e) {
      console.warn(`[classic] Failed ${col.prefix}: ${e.message}`);
      continue;
    }

    if (members.length === 0) continue;
    const picks = members.slice(0, 18);
    const info = await fetchJson(
      `${COMMONS_API}?action=query&titles=${encodeURIComponent(picks.join('|'))}&prop=imageinfo&iiprop=url|size&iiurlwidth=1300&format=json`,
    );

    let kept = 0;
    for (const p of Object.values(info.query?.pages || {})) {
      if (kept >= col.maxKeep) break;
      const ii = p.imageinfo?.[0];
      if (!ii || (ii.width && ii.width < 500)) continue;

      const cleanTitle = p.title
        .replace(/^File:/i, '')
        .replace(/\.[a-z0-9]+$/i, '')
        .replace(/_/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 48);
      const id = `${col.prefix}-${slugify(cleanTitle)}`;
      if (!id || manifest.some((m) => m.id === id)) continue;

      const rawPath = path.join(rawDir, `${id}.jpg`);
      const cleanPath = path.join(outDir, `${id}.png`);
      try {
        await downloadFile(ii.thumburl || ii.url, rawPath);
        const sat = measureColorSaturation(rawPath);
        const inkFrac = extractMuseumLineArt(rawPath, cleanPath, sat > 0.08);
        // Reject blank or heavily crosshatched/dark plates (> 25% solid ink)
        if (inkFrac < 0.02 || inkFrac > 0.25) {
          fs.unlinkSync(cleanPath);
          continue;
        }
        const wikiUrl = `https://commons.wikimedia.org/wiki/${encodeURIComponent(p.title.replace(/ /g, '_')).replace(/%3A/gi, ':')}`;
        manifest.push({
          source: cleanPath,
          id,
          title: cleanTitle,
          category: col.category,
          difficulty: 'detailed',
          suggestedColors: PALETTES[col.category] || PALETTES.mythical,
          sourceName: col.sourceName,
          author: col.author,
          license: 'Public Domain',
          licenseUrl: 'https://creativecommons.org/publicdomain/mark/1.0/',
          sourceUrl: wikiUrl,
          adapted: true,
        });
        kept++;
      } catch (e) {
        console.warn(`[classic] Skipped ${id}: ${e.message}`);
      }
    }
    console.log(`[classic] ${col.prefix}: staged ${kept}`);
  }

  // 2. Cleveland Museum of Art CC0 woodcuts & botanical/animal prints
  try {
    const cmaQueries = [
      { q: 'woodcut animal OR bird OR flower', category: 'nature', limit: 12 },
      { q: 'Hokusai OR Hiroshige bird OR flower OR wave', category: 'nature', limit: 10 },
    ];
    let keptCma = 0;
    for (const cq of cmaQueries) {
      const data = await fetchJson(
        `${CMA_API}?q=${encodeURIComponent(cq.q)}&type=Print&cc0=1&has_image=1&limit=${cq.limit}`,
      );
      for (const item of data.data || []) {
        if (keptCma >= 10) break;
        const imgUrl = item.images?.web?.url;
        if (!imgUrl) continue;
        // Skip literal wooden blocks or albums
        if (/woodblock|bound volume|fragment|album/i.test(item.title || '')) continue;
        const id = `cma-${item.id}`;
        if (manifest.some((m) => m.id === id)) continue;

        const rawPath = path.join(rawDir, `${id}.jpg`);
        const cleanPath = path.join(outDir, `${id}.png`);
        try {
          await downloadFile(imgUrl, rawPath);
          const sat = measureColorSaturation(rawPath);
          const inkFrac = extractMuseumLineArt(rawPath, cleanPath, sat > 0.08);
          if (inkFrac < 0.02 || inkFrac > 0.24) {
            fs.unlinkSync(cleanPath);
            continue;
          }
          const creator = item.creators?.[0]?.description?.replace(/\s*\([^)]*\)/g, '')?.trim() || 'Museum Artist';
          manifest.push({
            source: cleanPath,
            id,
            title: (item.title || `CMA Print ${item.id}`).replace(/,.*$/, '').trim().slice(0, 48),
            category: cq.category,
            difficulty: 'detailed',
            suggestedColors: PALETTES[cq.category] || PALETTES.nature,
            sourceName: 'Cleveland Museum of Art Open Access (CC0)',
            author: `${creator} (Cleveland Museum of Art)`,
            license: 'CC0-1.0',
            licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
            sourceUrl: item.url || `https://www.clevelandart.org/art/${item.accession_number || item.id}`,
            adapted: true,
          });
          keptCma++;
        } catch (e) {
          console.warn(`[cma] Skipped ${id}: ${e.message}`);
        }
      }
    }
    console.log(`[cma] Staged ${keptCma} CC0 museum prints`);
  } catch (e) {
    console.warn(`[cma] Failed: ${e.message}`);
  }

  return manifest;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const outDir = process.argv[2] || '/tmp/museum-staged';
  const manifest = await fetchMuseumIllustrations(outDir);
  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  console.log(`Staged ${manifest.length} museum & classic ink illustrations in ${outDir}`);
}
