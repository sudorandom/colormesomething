/**
 * Fetcher for remaining US Government Public Domain coloring sheets on Wikimedia Commons:
 *   - National Park Service (NPS) Prehistoric Life paleontology line drawings
 *   - NASA space coloring sheets
 *
 * Skips already-imported sheets, prefers "(cropped)" / unframed variants to avoid
 * baked-in captions, cleans to crisp pure B&W PNGs, and outputs a manifest for visual
 * audit + import via `scripts/import-sheets.ts`.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const COMMONS_API = 'https://commons.wikimedia.org/w/api.php';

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

function cleanLineArtToBw(rawPath, outPngPath) {
  execFileSync('magick', [
    rawPath,
    '-colorspace',
    'Gray',
    '-resize',
    '1400x1400>',
    '-level',
    '12%,88%',
    '-threshold',
    '62%',
    '-trim',
    '+repage',
    '-bordercolor',
    'white',
    '-border',
    '56x56',
    outPngPath,
  ]);
  const whiteFracOut = execFileSync('magick', [outPngPath, '-format', '%[fx:mean]', 'info:'], {
    encoding: 'utf8',
  }).trim();
  return 1 - (Number.parseFloat(whiteFracOut) || 0);
}

function slugify(str) {
  return str
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

function makeNpsTitle(fileTitle) {
  const clean = fileTitle.replace(/^File:/i, '').replace(/\.[a-z0-9]+$/i, '');
  // Extract quoted species name or leading species words
  const quoted = clean.match(/^["“]([^"”]+)["”]/);
  if (quoted) {
    // Also check if description mentions a common name like "is a prehistoric stingray"
    const descMatch = clean.match(/is an?\s+([^.,(]{4,42})/i);
    if (descMatch) {
      const common = descMatch[1]
        .replace(/^(extinct|early|small|large|primitive|ancient)\s+/i, '')
        .replace(/\b\w/g, (c) => c.toUpperCase())
        .trim();
      return `${quoted[1]} (${common})`.slice(0, 52);
    }
    return quoted[1];
  }
  return clean
    .replace(/\s*\(cropped\)/gi, '')
    .replace(/\s*[-–]?\s*National Park(?:s)? Service.*/i, '')
    .replace(/\s*life restoration.*/i, '')
    .replace(/\s*Coloring Book.*/i, '')
    .replace(/_/g, ' ')
    .trim()
    .slice(0, 48);
}

export async function fetchWikimediaUsGov(outDir, existingSourceUrls = new Set(), maxNps = 28, maxNasa = 12) {
  fs.mkdirSync(outDir, { recursive: true });
  const rawDir = path.join(outDir, '_raw');
  fs.mkdirSync(rawDir, { recursive: true });
  const manifest = [];

  // 1. Remaining NPS Prehistoric Life in Category:Coloring_pages (preferring cropped & clean images)
  let allFiles = [];
  let cmcontinue = '';
  for (let page = 0; page < 4; page++) {
    const url = `${COMMONS_API}?action=query&list=categorymembers&cmtitle=Category:Coloring_pages&cmtype=file&cmlimit=200&format=json${cmcontinue ? `&cmcontinue=${encodeURIComponent(cmcontinue)}` : ''}`;
    const data = await fetchJson(url);
    allFiles.push(...(data.query?.categorymembers || []).map((m) => m.title));
    cmcontinue = data.continue?.cmcontinue || '';
    if (!cmcontinue) break;
  }

  // Group NPS files by base name so we prefer "(cropped)" when both cropped and uncropped exist
  const npsCandidates = allFiles.filter(
    (t) =>
      /\.(jpg|jpeg|png)$/i.test(t) &&
      (/cropped/i.test(t) ||
        /National.Park|Prehistoric|Fossils.of|lived.during|restoration|extinct/i.test(t)),
  );
  const byBase = new Map();
  for (const t of npsCandidates) {
    const base = t.replace(/\s*\(cropped\)/i, '').replace(/\.[a-z]+$/i, '').toLowerCase();
    const isCropped = /\(cropped\)/i.test(t);
    const prev = byBase.get(base);
    if (!prev || (isCropped && !prev.isCropped)) {
      byBase.set(base, { title: t, isCropped });
    }
  }

  // Prefer cropped ones first (zero text captions!)
  const npsPicked = [...byBase.values()]
    .sort((a, b) => Number(b.isCropped) - Number(a.isCropped) || a.title.localeCompare(b.title))
    .map((v) => v.title);

  let keptNps = 0;
  for (let i = 0; i < npsPicked.length && keptNps < maxNps; i += 20) {
    const chunk = npsPicked.slice(i, i + 20);
    const info = await fetchJson(
      `${COMMONS_API}?action=query&titles=${encodeURIComponent(chunk.join('|'))}&prop=imageinfo&iiprop=url|size&iiurlwidth=1400&format=json`,
    );
    for (const p of Object.values(info.query?.pages || {})) {
      if (keptNps >= maxNps) break;
      const ii = p.imageinfo?.[0];
      if (!ii) continue;
      const wikiUrl = `https://commons.wikimedia.org/wiki/${encodeURIComponent(p.title.replace(/ /g, '_')).replace(/%3A/gi, ':')}`;
      if (existingSourceUrls.has(wikiUrl)) continue;
      // Also check substring match on UUID or species name against existing NPS sheets
      const uuidMatch = p.title.match(/[0-9a-f]{8}-[0-9a-f]{4}/i);
      if (uuidMatch && [...existingSourceUrls].some((u) => u.includes(uuidMatch[0]))) continue;

      const title = makeNpsTitle(p.title);
      const id = `nps-${slugify(title.replace(/\([^)]*\)/g, ''))}`;
      if (!id || id === 'nps-' || manifest.some((m) => m.id === id)) continue;

      const rawPath = path.join(rawDir, `${id}.img`);
      const cleanPath = path.join(outDir, `${id}.png`);
      try {
        await downloadFile(ii.thumburl || ii.url, rawPath);
        const inkFrac = cleanLineArtToBw(rawPath, cleanPath);
        if (inkFrac < 0.01 || inkFrac > 0.35) {
          fs.unlinkSync(cleanPath);
          continue;
        }
        manifest.push({
          source: cleanPath,
          id,
          title,
          category: 'animals',
          difficulty: inkFrac > 0.12 ? 'detailed' : 'medium',
          suggestedColors: ['#22C55E', '#F59E0B', '#38BDF8', '#B4693E', '#A855F7', '#EF4444'],
          sourceName: 'National Park Service: Prehistoric Life (Public Domain)',
          author: 'National Park Service (US Public Domain)',
          license: 'Public Domain',
          licenseUrl: 'https://creativecommons.org/publicdomain/mark/1.0/',
          sourceUrl: wikiUrl,
          adapted: true,
        });
        keptNps++;
      } catch (e) {
        console.warn(`[nps] Skipped ${id}: ${e.message}`);
      }
    }
  }
  console.log(`[usgov] Staged ${keptNps} new NPS Prehistoric Life sheets`);

  // 2. Remaining NASA coloring sheets from Category:Coloring_pages_of_NASA
  try {
    const nasaData = await fetchJson(
      `${COMMONS_API}?action=query&list=categorymembers&cmtitle=Category:Coloring_pages_of_NASA&cmtype=file&cmlimit=100&format=json`,
    );
    const nasaFiles = (nasaData.query?.categorymembers || [])
      .map((m) => m.title)
      .filter((t) => /\.(jpg|jpeg|png|pdf)$/i.test(t));

    let keptNasa = 0;
    for (let i = 0; i < nasaFiles.length && keptNasa < maxNasa; i += 20) {
      const chunk = nasaFiles.slice(i, i + 20);
      const info = await fetchJson(
        `${COMMONS_API}?action=query&titles=${encodeURIComponent(chunk.join('|'))}&prop=imageinfo&iiprop=url|size&iiurlwidth=1400&format=json`,
      );
      for (const p of Object.values(info.query?.pages || {})) {
        if (keptNasa >= maxNasa) break;
        const ii = p.imageinfo?.[0];
        if (!ii) continue;
        const wikiUrl = `https://commons.wikimedia.org/wiki/${encodeURIComponent(p.title.replace(/ /g, '_')).replace(/%3A/gi, ':')}`;
        if (existingSourceUrls.has(wikiUrl)) continue;
        // Skip multi-page coloring book PDFs (already extracted individually) and text-only sheets
        if (/Coloring_Book/i.test(p.title) && /\.pdf$/i.test(p.title)) continue;

        const cleanTitle = p.title
          .replace(/^File:/i, '')
          .replace(/\.[a-z0-9]+$/i, '')
          .replace(/\s*\(\d+\)\s*/g, '')
          .replace(/_/g, ' ')
          .replace(/\bColoring (?:Sheet|Page)\b/gi, '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 48);
        const id = `nasa-${slugify(cleanTitle)}`;
        if (!id || id === 'nasa-' || manifest.some((m) => m.id === id)) continue;

        const rawPath = path.join(rawDir, `${id}.jpg`);
        const cleanPath = path.join(outDir, `${id}.png`);
        try {
          // Wikimedia's iiurlwidth automatically renders page 1 of PDFs as JPEG!
          const dlUrl = ii.thumburl || ii.url;
          if (/\.pdf$/i.test(dlUrl)) continue;
          await downloadFile(dlUrl, rawPath);
          const inkFrac = cleanLineArtToBw(rawPath, cleanPath);
          if (inkFrac < 0.015 || inkFrac > 0.32) {
            fs.unlinkSync(cleanPath);
            continue;
          }
          manifest.push({
            source: cleanPath,
            id,
            title: cleanTitle,
            category: 'space',
            difficulty: inkFrac > 0.14 ? 'detailed' : 'medium',
            suggestedColors: ['#38BDF8', '#6366F1', '#FACC15', '#EF4444', '#22C55E', '#EC4899'],
            sourceName: 'NASA Coloring Sheets (US Public Domain)',
            author: 'NASA (US Public Domain)',
            license: 'Public Domain',
            licenseUrl: 'https://creativecommons.org/publicdomain/mark/1.0/',
            sourceUrl: wikiUrl,
            adapted: true,
          });
          keptNasa++;
        } catch (e) {
          console.warn(`[nasa] Skipped ${id}: ${e.message}`);
        }
      }
    }
    console.log(`[usgov] Staged ${keptNasa} new NASA sheets`);
  } catch (e) {
    console.warn(`[nasa] Failed: ${e.message}`);
  }

  return manifest;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const outDir = process.argv[2] || '/tmp/usgov-staged';
  const sheetsJsonPath = '/Users/kevin/Projects/games/coloring.squirrels.dk/src/data/sheets.json';
  const existing = new Set(
    JSON.parse(fs.readFileSync(sheetsJsonPath, 'utf8')).map((s) => s.sourceUrl).filter(Boolean),
  );
  const manifest = await fetchWikimediaUsGov(outDir, existing);
  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  console.log(`Staged ${manifest.length} US Gov Public Domain pages in ${outDir}`);
}
