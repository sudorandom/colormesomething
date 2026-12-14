import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadExternalCatalogs } from './fetch-catalogs.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

export const CANONICAL_ORIGIN = 'https://colormesomething.com';

const STATIC_ROUTES = [
  { path: '/', changefreq: 'weekly', priority: '1.0' },
  { path: '/pages', changefreq: 'weekly', priority: '0.9' },
  { path: '/guide', changefreq: 'monthly', priority: '0.8' },
  { path: '/beta', changefreq: 'weekly', priority: '0.8' },
  { path: '/sheet/blank-page', changefreq: 'monthly', priority: '0.7' },
  { path: '/about', changefreq: 'monthly', priority: '0.7' },
  { path: '/support/', changefreq: 'monthly', priority: '0.6' },
  { path: '/privacy/', changefreq: 'monthly', priority: '0.5' },
  { path: '/credits', changefreq: 'monthly', priority: '0.4' },
];

function escapeXml(value) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Builds a valid XML sitemap for colormesomething.com including all static pages and
 * individual `/sheet/<id>` coloring pages.
 */
export function buildSitemapXml({ localSheetIds = [], externalSheetIds = [] } = {}) {
  const seen = new Set();
  const entries = [];

  const addEntry = (routePath, changefreq, priority) => {
    const loc = `${CANONICAL_ORIGIN}${routePath}`;
    if (seen.has(loc)) return;
    seen.add(loc);
    entries.push(
      `  <url>\n` +
        `    <loc>${escapeXml(loc)}</loc>\n` +
        `    <changefreq>${changefreq}</changefreq>\n` +
        `    <priority>${priority}</priority>\n` +
        `  </url>`,
    );
  };

  for (const route of STATIC_ROUTES) {
    addEntry(route.path, route.changefreq, route.priority);
  }

  for (const id of localSheetIds) {
    if (typeof id !== 'string' || !id.trim()) continue;
    addEntry(`/sheet/${encodeURIComponent(id.trim())}`, 'monthly', '0.7');
  }

  for (const id of externalSheetIds) {
    if (typeof id !== 'string' || !id.trim()) continue;
    addEntry(`/sheet/${encodeURIComponent(id.trim())}`, 'monthly', '0.6');
  }

  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
    `${entries.join('\n')}\n` +
    `</urlset>\n`
  );
}

/**
 * Loads all bundled and external sheet IDs and returns the generated sitemap XML.
 */
export async function generateProjectSitemapXml({
  includePokemon = true,
  todayIso = new Date().toISOString().slice(0, 10),
} = {}) {
  const localRaw = fs.readFileSync(path.join(ROOT, 'src', 'data', 'sheets.json'), 'utf8');
  const localSheets = JSON.parse(localRaw);
  const localSheetIds = localSheets
    .filter((sheet) => includePokemon || sheet.category !== 'pokemon')
    .filter((sheet) => !sheet.dailyDate || sheet.dailyDate <= todayIso)
    .map((sheet) => sheet.id);

  const catalogs = await loadExternalCatalogs({ includePokemon });
  const externalSheetIds = [
    ...(includePokemon ? catalogs.pokemonSheets : []),
    ...catalogs.openArchiveSheets,
    ...catalogs.pastelkiSheets,
  ].map((sheet) => sheet.id);

  return buildSitemapXml({ localSheetIds, externalSheetIds });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const xml = await generateProjectSitemapXml({ includePokemon: true });
  const target = path.join(ROOT, 'public', 'sitemap.xml');
  fs.writeFileSync(target, xml, 'utf8');
  const count = (xml.match(/<url>/g) || []).length;
  console.log(`Wrote ${target} with ${count} URLs.`);
}
