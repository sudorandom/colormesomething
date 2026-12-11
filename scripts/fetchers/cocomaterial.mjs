/**
 * Fetcher for CocoMaterial (CC0 1.0 Public Domain, cocomaterial.com/api/vectors/).
 *
 * Queries the CocoMaterial REST API across coloring-friendly topic tags, filters out
 * UI icons, arrows, text/letter symbols, and solid-silhouette variants, deduplicates
 * numbered variants ("Rabbit 3" vs "Rabbit 4"), normalizes viewBox/padding, and writes
 * staged SVGs + manifest for visual audit and import.
 */
import fs from 'node:fs';
import path from 'node:path';

const API_BASE = 'https://cocomaterial.com/api/vectors/';

/** Topic tag queries mapped to our built-in categories */
const TOPIC_QUERIES = [
  { tag: 'animals', category: 'animals', maxPages: 8 },
  { tag: 'bird', category: 'animals', maxPages: 4 },
  { tag: 'dinosaur', category: 'animals', maxPages: 3 },
  { tag: 'fish', category: 'animals', maxPages: 3 },
  { tag: 'insect', category: 'animals', maxPages: 3 },
  { tag: 'flower', category: 'nature', maxPages: 4 },
  { tag: 'plant', category: 'nature', maxPages: 4 },
  { tag: 'tree', category: 'nature', maxPages: 3 },
  { tag: 'nature', category: 'nature', maxPages: 4 },
  { tag: 'food', category: 'food', maxPages: 5 },
  { tag: 'fruit', category: 'food', maxPages: 4 },
  { tag: 'space', category: 'space', maxPages: 4 },
  { tag: 'transport', category: 'vehicles', maxPages: 4 },
  { tag: 'vehicle', category: 'vehicles', maxPages: 4 },
  { tag: 'boat', category: 'vehicles', maxPages: 3 },
  { tag: 'christmas', category: 'holidays', maxPages: 4 },
  { tag: 'halloween', category: 'holidays', maxPages: 4 },
  { tag: 'fantasy', category: 'mythical', maxPages: 4 },
  { tag: 'magic', category: 'mythical', maxPages: 4 },
  { tag: 'music', category: 'everyday', maxPages: 4 },
  { tag: 'sport', category: 'everyday', maxPages: 3 },
  { tag: 'building', category: 'everyday', maxPages: 4 },
  { tag: 'character', category: 'people', maxPages: 5 },
];

const REJECT_TAG_OR_NAME =
  /\b(sign|symbol|arrow|icon|ui|button|menu|check|cross|plus|minus|logo|badge|gender|male|female|letter|alphabet|number|digit|currency|euro|dollar|virus|covid|corona|syringe|pill|vaccine|blood|dead|death|kill|gun|weapon|bomb|war|bloody|grave|coffin|skull|nude|naked|beer|wine|alcohol|cigarette|smoke|smoking|drug|toilet|poop|pee|vomit|sick|fever|hospital|doctor|anatomy|organ|brain|lung|kidney|chart|graph|diagram|wireframe|cursor|mouse pointer|checkbox|toggle|slider|notification|alert|warning|error|loading|spinner|qr|barcode|wifi|bluetooth|battery|signal|volume|mute|pause|play|stop|rewind|forward|eject|zoom|search|filter|sort|edit|delete|trash|bin|folder|file|document|clipboard|copy|paste|cut|undo|redo|refresh|sync|upload|download|share|link|lock|unlock|key|shield|gear|settings|wrench|hammer|screwdriver|calendar|clock|timer|alarm|mail|email|envelope|message|chat|comment|phone|call|mobile|tablet|laptop|desktop|screen|monitor|keyboard|printer|server|database|cloud|code|terminal|bug|git)\b/i;

const CATEGORY_PALETTES = {
  animals: ['#F59E0B', '#22C55E', '#38BDF8', '#EC4899', '#A855F7', '#EF4444'],
  nature: ['#22C55E', '#16A34A', '#FACC15', '#38BDF8', '#EC4899', '#F97316'],
  vehicles: ['#EF4444', '#3B82F6', '#F59E0B', '#22C55E', '#64748B', '#F97316'],
  space: ['#6366F1', '#38BDF8', '#FACC15', '#EC4899', '#A855F7', '#22C55E'],
  food: ['#EF4444', '#F59E0B', '#22C55E', '#EC4899', '#FACC15', '#8B5CF6'],
  people: ['#38BDF8', '#EC4899', '#F59E0B', '#22C55E', '#A855F7', '#EF4444'],
  everyday: ['#3B82F6', '#F59E0B', '#10B981', '#EC4899', '#8B5CF6', '#EF4444'],
  mythical: ['#8B5CF6', '#EC4899', '#38BDF8', '#FACC15', '#22C55E', '#F97316'],
  holidays: ['#EF4444', '#22C55E', '#F59E0B', '#EC4899', '#8B5CF6', '#38BDF8'],
};

function baseNameKey(name) {
  return name
    .replace(/\s*\d+\s*$/, '')
    .replace(/\s*\([^)]*\)\s*/g, '')
    .trim()
    .toLowerCase();
}

function cleanDisplayTitle(name) {
  const stripped = name
    .replace(/\s+\d+$/, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return stripped.replace(/\b\w/g, (ch) => ch.toUpperCase());
}

/**
 * Scores a CocoMaterial SVG for coloring suitability:
 * - Prefers illustrations with multiple interior white-fill knockout paths (colorable regions!)
 * - Rejects tiny simple icons (< 4 KB) or ultra-heavy tangled meshes (> 95 KB)
 * - Rejects solid black silhouettes (zero white interior paths)
 */
function scoreColoringSuitability(svgContent) {
  if (!svgContent || !svgContent.includes('<svg')) return -1;
  const len = svgContent.length;
  if (len < 4500 || len > 95000) return -1;
  // Require at least one white interior fill region (indicates enclosed colorable cells, not a black silhouette!)
  const whiteFills = (svgContent.match(/fill\s*=\s*["'](?:#fff|#ffffff|white)["']/gi) || []).length;
  const pathCount = (svgContent.match(/<path\b/gi) || []).length;
  if (whiteFills === 0) return -1;
  // Sweet spot: rich hand-drawn illustrations (8KB-45KB) with multiple enclosed white regions
  const sizeScore = len >= 8000 && len <= 45000 ? 40 : 20;
  return sizeScore + Math.min(whiteFills * 12, 60) + Math.min(pathCount * 2, 30);
}

function normalizeCocoSvg(svgContent) {
  let svg = svgContent
    .replace(/<\?xml[^>]*\?>\s*/i, '')
    .replace(/<!--[\s\S]*?-->/g, '');

  const vbMatch = svg.match(/viewBox="([^"]+)"/i);
  if (!vbMatch) return null;
  const parts = vbMatch[1].trim().split(/[\s,]+/).map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n)) || parts[2] <= 0 || parts[3] <= 0) {
    return null;
  }
  const [x, y, w, h] = parts;
  const pad = Math.max(w, h) * 0.08;
  const nx = Number((x - pad).toFixed(2));
  const ny = Number((y - pad).toFixed(2));
  const nw = Number((w + pad * 2).toFixed(2));
  const nh = Number((h + pad * 2).toFixed(2));

  // Normalize root <svg> dimensions to clean pixels (target ~1000px longest side)
  const scale = 1000 / Math.max(nw, nh);
  const pxW = Math.round(nw * scale);
  const pxH = Math.round(nh * scale);

  svg = svg.replace(
    /<svg\b[^>]*>/i,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${pxW}" height="${pxH}" viewBox="${nx} ${ny} ${nw} ${nh}">\n  <rect x="${nx}" y="${ny}" width="${nw}" height="${nh}" fill="#FFFFFF"/>`,
  );
  return svg;
}

async function fetchTopicVectors(tag, maxPages, cacheDir) {
  fs.mkdirSync(cacheDir, { recursive: true });
  const cacheFile = path.join(cacheDir, `coco-tag-${tag}.json`);
  if (fs.existsSync(cacheFile) && Date.now() - fs.statSync(cacheFile).mtimeMs < 7 * 86400 * 1000) {
    return JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
  }

  const all = [];
  let nextUrl = `${API_BASE}?tags=${encodeURIComponent(tag)}&page=1`;
  for (let p = 0; p < maxPages && nextUrl; p++) {
    const res = await fetch(nextUrl, {
      signal: AbortSignal.timeout(12000),
      headers: { 'User-Agent': 'ColorMeSomething-Fetcher/1.0' },
    });
    if (!res.ok) break;
    const data = await res.json();
    if (Array.isArray(data.results)) all.push(...data.results);
    nextUrl = data.next;
  }
  fs.writeFileSync(cacheFile, JSON.stringify(all), 'utf8');
  return all;
}

export async function fetchCocoMaterial(outDir, cacheDir, maxPerCategory = 16) {
  fs.mkdirSync(outDir, { recursive: true });

  // Deduplicate by baseNameKey across all queried topics, keeping the highest-scoring outline variant
  const bestByKey = new Map();

  for (const { tag, category, maxPages } of TOPIC_QUERIES) {
    const items = await fetchTopicVectors(tag, maxPages, cacheDir);
    for (const item of items) {
      const name = (item.name || '').trim();
      const tags = (item.tags || '').trim();
      if (!name || REJECT_TAG_OR_NAME.test(`${name} ${tags}`)) continue;
      const score = scoreColoringSuitability(item.svgContent);
      if (score < 0) continue;

      const key = baseNameKey(name);
      if (!key || key.length < 3) continue;
      const existing = bestByKey.get(key);
      if (!existing || score > existing.score) {
        bestByKey.set(key, { item, category, score, key });
      }
    }
  }

  // Pick top-scoring entries per category for balanced variety
  const byCategory = new Map();
  for (const entry of bestByKey.values()) {
    const list = byCategory.get(entry.category) || [];
    list.push(entry);
    byCategory.set(entry.category, list);
  }

  const manifest = [];
  const usedIds = new Set();

  for (const [category, entries] of byCategory.entries()) {
    entries.sort((a, b) => b.score - a.score || a.item.id - b.item.id);
    let kept = 0;
    for (const { item, key } of entries) {
      if (kept >= maxPerCategory) break;
      const cleaned = normalizeCocoSvg(item.svgContent);
      if (!cleaned) continue;

      const slug = key.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
      const id = `coco-${slug}`;
      if (!slug || usedIds.has(id)) continue;
      usedIds.add(id);

      const outPath = path.join(outDir, `${id}.svg`);
      fs.writeFileSync(outPath, cleaned, 'utf8');
      const difficulty = cleaned.length > 28000 ? 'detailed' : cleaned.length > 13000 ? 'medium' : 'easy';

      manifest.push({
        id,
        title: cleanDisplayTitle(item.name),
        category,
        difficulty,
        suggestedColors: CATEGORY_PALETTES[category] || CATEGORY_PALETTES.everyday,
        svgFile: outPath,
        sourceName: 'CocoMaterial (CC0 Hand-Drawn Illustrations)',
        author: 'CocoMaterial Contributors',
        license: 'CC0-1.0',
        licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
        sourceUrl: `https://cocomaterial.com/vector/${item.id}`,
        adapted: true,
      });
      kept++;
    }
  }

  return manifest;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const outDir = process.argv[2] || '/tmp/cocomaterial-staged';
  const cacheDir = process.argv[3] || '/Users/kevin/Projects/games/coloring.squirrels.dk/.cache/catalogs';
  const manifest = await fetchCocoMaterial(outDir, cacheDir, 15);
  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  console.log(`Fetched ${manifest.length} CocoMaterial SVGs into ${outDir}`);
}
