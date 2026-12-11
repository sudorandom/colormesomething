/**
 * Registers pre-cleaned direct SVG coloring sheets (e.g. Open Doodles, CocoMaterial)
 * into `public/sheets/`, `src/data/sheets.json`, and `CREDITS.md`.
 *
 * Usage:
 *   node scripts/fetchers/register-direct-svgs.mjs <curated-svg-manifest.json>
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const SHEETS_DIR = path.join(REPO_ROOT, 'public', 'sheets');
const SHEETS_JSON_PATH = path.join(REPO_ROOT, 'src', 'data', 'sheets.json');
const CREDITS_PATH = path.join(REPO_ROOT, 'CREDITS.md');

const manifestPath = process.argv[2];
if (!manifestPath) {
  console.error('Usage: node scripts/fetchers/register-direct-svgs.mjs <manifest.json>');
  process.exit(1);
}

const specs = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const existingSheets = JSON.parse(fs.readFileSync(SHEETS_JSON_PATH, 'utf8'));
const existingIds = new Set(existingSheets.map((s) => s.id));
let creditsMd = fs.readFileSync(CREDITS_PATH, 'utf8');

const added = [];
const creditLines = [];

for (const spec of specs) {
  if (!spec.id || !spec.svgFile || !fs.existsSync(spec.svgFile)) continue;
  const destSvg = path.join(SHEETS_DIR, `${spec.id}.svg`);
  fs.copyFileSync(spec.svgFile, destSvg);

  const entry = {
    id: spec.id,
    title: spec.title,
    category: spec.category,
    difficulty: spec.difficulty || 'medium',
    suggestedColors: spec.suggestedColors,
    svgUrl: `/sheets/${spec.id}.svg`,
    addedAt: spec.addedAt || new Date().toISOString().slice(0, 10),
    sourceName: spec.sourceName,
    author: spec.author,
    license: spec.license || 'CC0-1.0',
    licenseUrl: spec.licenseUrl || 'https://creativecommons.org/publicdomain/zero/1.0/',
    sourceUrl: spec.sourceUrl || '',
    adapted: Boolean(spec.adapted),
  };

  if (existingIds.has(spec.id)) {
    const idx = existingSheets.findIndex((s) => s.id === spec.id);
    if (idx >= 0) existingSheets[idx] = entry;
  } else {
    added.push(entry);
    existingIds.add(spec.id);
  }

  const rowPrefix = `| ${entry.title} | ${entry.category} |`;
  if (!creditsMd.includes(rowPrefix)) {
    creditLines.push(
      `| ${entry.title} | ${entry.category} | ${entry.author} | [${entry.license}](${entry.licenseUrl}) | [${entry.sourceName}](${entry.sourceUrl}) |`,
    );
  }
}

// Insert after starter logo sheet so newest entries appear cleanly
const logoIdx = existingSheets.findIndex((s) => s.id === 'color-me-something-logo');
const insertIdx = logoIdx >= 0 ? logoIdx + 1 : 0;
existingSheets.splice(insertIdx, 0, ...added);
fs.writeFileSync(SHEETS_JSON_PATH, JSON.stringify(existingSheets, null, 2) + '\n', 'utf8');

if (creditLines.length > 0) {
  const trimmed = creditsMd.trimEnd();
  fs.writeFileSync(CREDITS_PATH, `${trimmed}\n${creditLines.join('\n')}\n`, 'utf8');
}

console.log(`Registered ${added.length} new direct SVGs (total local catalog: ${existingSheets.length})`);
