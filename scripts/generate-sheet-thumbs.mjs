import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadExternalCatalogs } from './fetch-catalogs.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SHEETS_DIR = path.join(ROOT, 'assets', 'sheets');
const THUMBS_DIR = path.join(ROOT, 'public', 'sheet-thumbs');
const COLORED_THUMBS_DIR = path.join(ROOT, 'public', 'sheet-thumbs-colored');
const COLORED_OVERRIDES_DIR = path.join(ROOT, 'assets', 'colored-sheets');
const AI_RASTERS_DIR = path.join(COLORED_OVERRIDES_DIR, 'ai-rasters');
const MANIFEST_PATH = path.join(ROOT, 'src', 'data', 'sheets.json');
const CURATED_PALETTES_PATH = path.join(ROOT, 'src', 'data', 'coloringPalettes.json');
const SHEET_PALETTE_MAP_PATH = path.join(COLORED_OVERRIDES_DIR, 'palettes.json');
const REGION_PLANS_PATH = path.join(COLORED_OVERRIDES_DIR, 'region-plans.json');
const ACCEPTED_SHEETS_PATH = path.join(COLORED_OVERRIDES_DIR, 'accepted.json');
const REPORT_MD_PATH = path.join(COLORED_OVERRIDES_DIR, 'PROGRESS.md');
const TMP_PROFILE_DIR = path.join(ROOT, '.cache', 'thumb-gen-chrome');
const STYLE_STATE_PATH = path.join(ROOT, '.cache', 'sheet-thumbs-style.json');

/** Bump whenever thumbnail rendering style (padding, size, colorizer, palettes) changes. */
const THUMB_STYLE_VERSION = 4;
const MAX_DIM = 240;
const WORK_SCALE = 2;
const WEBP_QUALITY = 0.72;
const CANVAS_PAD_FRAC = 0.03;
const FALLBACK_COLORS = ['#E63946', '#F77F00', '#FCBF49', '#2B9348', '#38BDF8', '#9333EA'];

function findChromeBinary() {
  const candidates = [
    process.env.CHROME_BIN,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  for (const bin of candidates) {
    if (fs.existsSync(bin)) return bin;
  }
  throw new Error(
    'Could not find Chrome/Chromium binary. Install Google Chrome or set CHROME_BIN.',
  );
}

/**
 * Lightweight zero-dep reader for field #2 (`string sheet_id`) in a Color Me Something PNG's
 * embedded `squirrel-coloring-v1` `zTXt` chunk. Returns `null` for plain/non-CMS images.
 */
export function readEmbeddedSheetIdFromPng(filePath) {
  if (!filePath.toLowerCase().endsWith('.png')) return null;
  try {
    const buf = fs.readFileSync(filePath);
    if (buf.length < 24 || buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) {
      return null;
    }
    let off = 8;
    while (off + 12 <= buf.length) {
      const len = buf.readUInt32BE(off);
      const end = off + 12 + len;
      if (end > buf.length) break;
      const type = buf.toString('ascii', off + 4, off + 8);
      if (type === 'zTXt') {
        const data = buf.subarray(off + 8, off + 8 + len);
        const nul = data.indexOf(0);
        if (nul > 0 && data.toString('ascii', 0, nul) === 'squirrel-coloring-v1' && nul + 2 < data.length) {
          const inflated = zlib.inflateSync(data.subarray(nul + 2));
          if (inflated.length > 4 && inflated.toString('ascii', 0, 4) === 'pb2:') {
            const pb = inflated.subarray(4);
            let p = 0;
            const readVarint = () => {
              let res = 0n;
              let shift = 0n;
              while (p < pb.length) {
                const b = pb[p++];
                res |= BigInt(b & 0x7f) << shift;
                if ((b & 0x80) === 0) break;
                shift += 7n;
              }
              return Number(res);
            };
            while (p < pb.length) {
              const tag = readVarint();
              const fieldNo = tag >>> 3;
              const wireType = tag & 7;
              if (wireType === 2) {
                const strLen = readVarint();
                if (fieldNo === 2 && p + strLen <= pb.length) {
                  return pb.subarray(p, p + strLen).toString('utf8').trim() || null;
                }
                p += strLen;
              } else if (wireType === 0) {
                readVarint();
              } else if (wireType === 1) {
                p += 8;
              } else if (wireType === 5) {
                p += 4;
              } else {
                break;
              }
            }
          }
        }
      }
      if (type === 'IEND') break;
      off = end;
    }
  } catch {
    // Fall back to filename matching
  }
  return null;
}

export function loadManifestSheets() {
  if (!fs.existsSync(MANIFEST_PATH)) return [];
  try {
    const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
    return Array.isArray(manifest) ? manifest : [];
  } catch (err) {
    console.warn('Warning: could not parse src/data/sheets.json:', err.message);
    return [];
  }
}

export function loadCuratedPaletteRegistry() {
  const byId = new Map();
  let list = [];
  let assignments = {};
  let latestMtimeMs = 0;

  if (fs.existsSync(CURATED_PALETTES_PATH)) {
    try {
      latestMtimeMs = Math.max(latestMtimeMs, fs.statSync(CURATED_PALETTES_PATH).mtimeMs);
      const parsed = JSON.parse(fs.readFileSync(CURATED_PALETTES_PATH, 'utf8'));
      if (Array.isArray(parsed)) {
        list = parsed;
        for (const p of parsed) {
          if (p && typeof p.id === 'string' && Array.isArray(p.colors)) {
            byId.set(p.id, p);
          }
        }
      }
    } catch (err) {
      console.warn('Warning: could not parse src/data/coloringPalettes.json:', err.message);
    }
  }

  if (fs.existsSync(SHEET_PALETTE_MAP_PATH)) {
    try {
      latestMtimeMs = Math.max(latestMtimeMs, fs.statSync(SHEET_PALETTE_MAP_PATH).mtimeMs);
      const parsed = JSON.parse(fs.readFileSync(SHEET_PALETTE_MAP_PATH, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        assignments = parsed;
      }
    } catch (err) {
      console.warn('Warning: could not parse assets/colored-sheets/palettes.json:', err.message);
    }
  }

  const resolveForSheet = (sheetId) => {
    const pid = assignments[sheetId];
    if (pid && byId.has(pid)) return byId.get(pid);
    if (list.length === 0) return null;
    let h = 2166136261 >>> 0;
    const s = String(sheetId || '');
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return list[h % list.length];
  };

  return { list, byId, assignments, latestMtimeMs, resolveForSheet };
}

export function loadSemanticRegionPlans() {
  let plans = {};
  let mtimeMs = 0;
  if (fs.existsSync(REGION_PLANS_PATH)) {
    try {
      mtimeMs = fs.statSync(REGION_PLANS_PATH).mtimeMs;
      const parsed = JSON.parse(fs.readFileSync(REGION_PLANS_PATH, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        plans = parsed;
      }
    } catch (err) {
      console.warn('Warning: could not parse assets/colored-sheets/region-plans.json:', err.message);
    }
  }
  return { plans, mtimeMs };
}

function readRegionAreaPct(sheetId) {
  const regPath = path.join(ROOT, '.cache', 'region-guides', `${sheetId}.regions.json`);
  if (!fs.existsSync(regPath)) return null;
  try {
    const meta = JSON.parse(fs.readFileSync(regPath, 'utf8'));
    if (!Array.isArray(meta?.regions)) return null;
    const sum = meta.regions.reduce((acc, r) => acc + (Number(r?.areaPct) || 0), 0);
    return Number(sum.toFixed(1));
  } catch {
    return null;
  }
}

export function loadAcceptedColoredSheetIds() {
  const accepted = new Set();
  if (fs.existsSync(ACCEPTED_SHEETS_PATH)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(ACCEPTED_SHEETS_PATH, 'utf8'));
      if (Array.isArray(parsed)) {
        for (const id of parsed) {
          if (typeof id === 'string' && id.trim()) {
            accepted.add(id.trim());
          }
        }
      }
    } catch (err) {
      console.warn('Warning: could not parse assets/colored-sheets/accepted.json:', err.message);
    }
  }
  return accepted;
}

/**
 * Indexes manual hand-colored backfill images in `assets/colored-sheets/`.
 * Matches by embedded `sheet_id` inside Color Me Something PNGs first, then filename stem
 * (`<id>.png`, `<id>-colored.png`, `<id>-my-drawing.png`, `<svg-basename>.png`).
 */
export function indexColoredOverrides() {
  const byKey = new Map();
  const allFiles = [];
  if (!fs.existsSync(COLORED_OVERRIDES_DIR)) return { byKey, allFiles };
  const exts = new Set(['.png', '.webp', '.jpg', '.jpeg']);
  const entries = fs
    .readdirSync(COLORED_OVERRIDES_DIR)
    .filter((f) => exts.has(path.extname(f).toLowerCase()))
    .sort();

  for (const filename of entries) {
    const fullPath = path.join(COLORED_OVERRIDES_DIR, filename);
    const stat = fs.statSync(fullPath);
    if (!stat.isFile() || stat.size <= 0) continue;

    const stem = filename.replace(/\.[^.]+$/, '');
    const stripped = stem.replace(/-(?:colored|my-drawing|drawing|final)$/i, '');
    const embeddedId = readEmbeddedSheetIdFromPng(fullPath);
    const record = { filename, fullPath, mtimeMs: stat.mtimeMs, embeddedId };
    allFiles.push(record);

    if (embeddedId) {
      byKey.set(embeddedId.toLowerCase(), record);
    }
    if (!byKey.has(stem.toLowerCase())) {
      byKey.set(stem.toLowerCase(), record);
    }
    if (stripped && !byKey.has(stripped.toLowerCase())) {
      byKey.set(stripped.toLowerCase(), record);
    }
  }
  return { byKey, allFiles };
}

/**
 * Indexes AI-colored raster previews in `assets/colored-sheets/ai-rasters/` (used for
 * open-stroke sketches where flood-fill cannot reach unenclosed interiors).
 * Unlike manual hand-colored PNGs in `assets/colored-sheets/`, these keep the sheet's
 * review status (`auto` or `accepted`) so they remain inspectable and overridable.
 */
export function indexAiRasters() {
  const byKey = new Map();
  const allFiles = [];
  if (!fs.existsSync(AI_RASTERS_DIR)) return { byKey, allFiles };
  const exts = new Set(['.png', '.webp', '.jpg', '.jpeg']);
  const entries = fs
    .readdirSync(AI_RASTERS_DIR)
    .filter((f) => exts.has(path.extname(f).toLowerCase()))
    .sort();

  for (const filename of entries) {
    const fullPath = path.join(AI_RASTERS_DIR, filename);
    const stat = fs.statSync(fullPath);
    if (!stat.isFile() || stat.size <= 0) continue;

    const stem = filename.replace(/\.[^.]+$/, '');
    const stripped = stem.replace(/-(?:colored|ai)$/i, '');
    const record = { filename, fullPath, mtimeMs: stat.mtimeMs };
    allFiles.push(record);
    if (!byKey.has(stem.toLowerCase())) {
      byKey.set(stem.toLowerCase(), record);
    }
    if (stripped && !byKey.has(stripped.toLowerCase())) {
      byKey.set(stripped.toLowerCase(), record);
    }
  }
  return { byKey, allFiles };
}

const SVG_NAMED_GRAYS = new Set([
  'none',
  'transparent',
  'currentcolor',
  'inherit',
  'black',
  'white',
  'gray',
  'grey',
  'darkgray',
  'darkgrey',
  'lightgray',
  'lightgrey',
  'dimgray',
  'dimgrey',
  'silver',
  'gainsboro',
  'whitesmoke',
  'snow',
  'ivory',
  'ghostwhite',
  'floralwhite',
]);

const SVG_NAMED_COLORS = new Set([
  'red',
  'blue',
  'green',
  'yellow',
  'orange',
  'purple',
  'pink',
  'brown',
  'cyan',
  'magenta',
  'lime',
  'teal',
  'indigo',
  'violet',
  'gold',
  'coral',
  'salmon',
  'crimson',
  'navy',
  'olive',
  'maroon',
  'aqua',
  'fuchsia',
  'turquoise',
  'skyblue',
  'deepskyblue',
  'dodgerblue',
  'royalblue',
  'steelblue',
  'forestgreen',
  'limegreen',
  'seagreen',
  'yellowgreen',
  'khaki',
  'tan',
  'peru',
  'sienna',
  'chocolate',
  'firebrick',
  'tomato',
  'orangered',
  'darkorange',
  'goldenrod',
  'plum',
  'orchid',
  'hotpink',
  'deeppink',
  'mediumvioletred',
  'slateblue',
  'blueviolet',
  'mediumpurple',
  'cornflowerblue',
  'aquamarine',
  'springgreen',
  'chartreuse',
  'beige',
  'wheat',
  'peachpuff',
  'moccasin',
  'bisque',
  'navajowhite',
  'lavender',
  'thistle',
  'mistyrose',
  'lightpink',
  'lightblue',
  'lightgreen',
  'lightyellow',
  'lightcoral',
  'lightsalmon',
  'lightseagreen',
  'lightskyblue',
  'lightsteelblue',
  'palegreen',
  'paleturquoise',
  'palevioletred',
  'mediumblue',
  'mediumseagreen',
  'mediumslateblue',
  'mediumturquoise',
  'darkblue',
  'darkcyan',
  'darkgoldenrod',
  'darkgreen',
  'darkkhaki',
  'darkmagenta',
  'darkolivegreen',
  'darkorchid',
  'darkred',
  'darksalmon',
  'darkseagreen',
  'darkslateblue',
  'darkslategray',
  'darkturquoise',
  'darkviolet',
]);

function isSaturatedHexString(hex) {
  let r;
  let g;
  let b;
  if (hex.length === 3) {
    r = parseInt(hex[0] + hex[0], 16);
    g = parseInt(hex[1] + hex[1], 16);
    b = parseInt(hex[2] + hex[2], 16);
  } else if (hex.length === 6) {
    r = parseInt(hex.slice(0, 2), 16);
    g = parseInt(hex.slice(2, 4), 16);
    b = parseInt(hex.slice(4, 6), 16);
  } else {
    return false;
  }
  return Math.max(r, g, b) - Math.min(r, g, b) >= 34;
}

/**
 * Checks whether a bundled SVG file already contains saturated source colors
 * (as opposed to black/white/grayscale coloring line art).
 */
export function isColoredSvgFile(svgPath) {
  try {
    if (!fs.existsSync(svgPath)) return false;
    const text = fs.readFileSync(svgPath, 'utf8');
    const propRe = /(?:fill|stroke|stop-color)\s*[:=]\s*['"]?\s*([^;'"\s>)]+)/gi;
    let m;
    while ((m = propRe.exec(text)) !== null) {
      const val = m[1].trim().toLowerCase();
      if (!val || val.startsWith('url(') || SVG_NAMED_GRAYS.has(val)) continue;
      if (val.startsWith('#')) {
        if (isSaturatedHexString(val.slice(1))) return true;
      } else if (SVG_NAMED_COLORS.has(val)) {
        return true;
      }
    }
    const rgbRe = /rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)/gi;
    while ((m = rgbRe.exec(text)) !== null) {
      const r = Number(m[1]);
      const g = Number(m[2]);
      const b = Number(m[3]);
      if (Math.max(r, g, b) - Math.min(r, g, b) >= 34) return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Computes colored preview coverage across bundled and external coloring sheets.
 * Already-colored source sheets (such as bundled colored SVGs and Pokemon sheets)
 * are counted as covered alongside manual hand-colored sheets in `assets/colored-sheets/`.
 */
export async function buildColoredCoverageReport({
  writeMarkdown = false,
  includeExternal = true,
} = {}) {
  const manifest = loadManifestSheets();
  const paletteReg = loadCuratedPaletteRegistry();
  const { plans: regionPlans } = loadSemanticRegionPlans();
  const acceptedIds = loadAcceptedColoredSheetIds();
  const { byKey, allFiles } = indexColoredOverrides();
  const { byKey: aiRastersByKey } = indexAiRasters();
  const matchedFilenames = new Set();

  const categories = new Map();
  const entries = [];

  const registerEntry = (entry) => {
    entries.push(entry);
    if (!categories.has(entry.category)) {
      categories.set(entry.category, {
        category: entry.category,
        total: 0,
        covered: 0,
        manual: 0,
        sourceColored: 0,
        accepted: 0,
        missing: [],
        done: [],
      });
    }
    const cat = categories.get(entry.category);
    cat.total += 1;
    if (entry.source === 'manual') {
      cat.manual += 1;
      cat.covered += 1;
      cat.done.push(entry);
    } else if (entry.source === 'source-colored') {
      cat.sourceColored += 1;
      cat.covered += 1;
      cat.done.push(entry);
    } else if (entry.source === 'accepted') {
      cat.accepted += 1;
      cat.covered += 1;
      cat.done.push(entry);
    } else {
      cat.missing.push(entry);
    }
  };

  for (const sheet of manifest) {
    if (typeof sheet?.svgUrl !== 'string') continue;
    const m = sheet.svgUrl.match(/\/sheets\/([^/?#]+)\.(?:svg|pb)$/i);
    if (!m) continue;
    const stem = m[1];
    const svgName = `${stem}.svg`;
    const id = typeof sheet.id === 'string' ? sheet.id : stem;
    const title = typeof sheet.title === 'string' ? sheet.title : id;
    const category = typeof sheet.category === 'string' ? sheet.category : 'other';
    const override =
      byKey.get(id.toLowerCase()) || byKey.get(stem.toLowerCase()) || null;
    if (override) {
      matchedFilenames.add(override.filename);
    }
    const sourceColored = !override && isColoredSvgFile(path.join(SHEETS_DIR, svgName));
    const isAccepted = !override && !sourceColored && acceptedIds.has(id);
    const source = override
      ? 'manual'
      : sourceColored
        ? 'source-colored'
        : isAccepted
          ? 'accepted'
          : 'auto';
    const assignedPalette = paletteReg.resolveForSheet(id);
    const hasRegionPlan = Array.isArray(regionPlans[id]) && regionPlans[id].length > 0;
    const aiRaster =
      !override && !sourceColored
        ? aiRastersByKey.get(id.toLowerCase()) || aiRastersByKey.get(stem.toLowerCase()) || null
        : null;
    const enclosedAreaPct = readRegionAreaPct(id);
    const isLowFill =
      source !== 'manual' &&
      source !== 'source-colored' &&
      !aiRaster &&
      (enclosedAreaPct !== null
        ? enclosedAreaPct <= 8
        : !hasRegionPlan || (Array.isArray(regionPlans[id]) && regionPlans[id].length <= 3));

    registerEntry({
      id,
      title,
      category,
      origin: 'bundled',
      dailyDate: typeof sheet.dailyDate === 'string' ? sheet.dailyDate : null,
      svgName,
      svgUrl: sheet.svgUrl,
      thumbBwUrl: `/sheet-thumbs/${stem}.webp`,
      thumbColoredUrl: `/sheet-thumbs-colored/${stem}.webp`,
      source,
      covered: source !== 'auto',
      hasRegionPlan,
      enclosedAreaPct,
      isLowFill,
      overrideFile: override ? override.filename : null,
      aiRasterFile: aiRaster ? aiRaster.filename : null,
      paletteId: assignedPalette ? assignedPalette.id : null,
      paletteName: assignedPalette ? assignedPalette.name : null,
      paletteColors: assignedPalette ? assignedPalette.colors : null,
    });
  }

  if (includeExternal) {
    try {
      const catalogs = await loadExternalCatalogs({ includePokemon: true });
      const externalGroups = [
        { list: catalogs.pokemonSheets || [], origin: 'pokemon', defaultSourceColored: true },
        { list: catalogs.openArchiveSheets || [], origin: 'open-archive', defaultSourceColored: false },
        { list: catalogs.pastelkiSheets || [], origin: 'pastelki', defaultSourceColored: false },
      ];
      for (const group of externalGroups) {
        for (const sheet of group.list) {
          if (!sheet || typeof sheet.id !== 'string') continue;
          const id = sheet.id;
          const title = typeof sheet.title === 'string' ? sheet.title : id;
          const category = typeof sheet.category === 'string' ? sheet.category : 'other';
          const override = byKey.get(id.toLowerCase()) || null;
          if (override) {
            matchedFilenames.add(override.filename);
          }
          const isAccepted = !override && !group.defaultSourceColored && acceptedIds.has(id);
          const source = override
            ? 'manual'
            : group.defaultSourceColored
              ? 'source-colored'
              : isAccepted
                ? 'accepted'
                : 'auto';

          registerEntry({
            id,
            title,
            category,
            origin: group.origin,
            svgName: null,
            svgUrl: typeof sheet.svgUrl === 'string' ? sheet.svgUrl : '',
            thumbBwUrl: typeof sheet.svgUrl === 'string' ? sheet.svgUrl : null,
            thumbColoredUrl:
              source === 'source-colored' && typeof sheet.svgUrl === 'string'
                ? sheet.svgUrl
                : null,
            source,
            covered: source !== 'auto',
            overrideFile: override ? override.filename : null,
          });
        }
      }
    } catch (err) {
      console.warn('Warning: could not load external catalogs for coverage report:', err?.message || err);
    }
  }

  const unmatchedFiles = allFiles
    .filter((f) => !matchedFilenames.has(f.filename))
    .map((f) => f.filename);

  const summarize = (list) => {
    const t = list.length;
    const man = list.filter((e) => e.source === 'manual').length;
    const srcCol = list.filter((e) => e.source === 'source-colored').length;
    const acc = list.filter((e) => e.source === 'accepted').length;
    const cov = man + srcCol + acc;
    const miss = t - cov;
    return {
      total: t,
      covered: cov,
      manual: man,
      sourceColored: srcCol,
      accepted: acc,
      missing: miss,
      pct: t > 0 ? Number(((cov / t) * 100).toFixed(1)) : 0,
    };
  };

  const overall = summarize(entries);
  const bundled = summarize(entries.filter((e) => e.origin === 'bundled'));

  const sortedCategories = Array.from(categories.values()).sort((a, b) =>
    a.category.localeCompare(b.category),
  );

  if (writeMarkdown && fs.existsSync(COLORED_OVERRIDES_DIR)) {
    const lines = [
      '# Colored Sheet Coverage Report',
      '',
      `Overall coverage: **${overall.covered} / ${overall.total}** sheets (**${overall.pct.toFixed(1)}%**) counted as covered (**${overall.manual}** hand-colored + **${overall.sourceColored}** already-colored source + **${overall.accepted}** accepted auto-colored), **${overall.missing}** remaining.`,
      '',
      `Bundled sheets: **${bundled.covered} / ${bundled.total}** (**${bundled.pct.toFixed(1)}%**: **${bundled.manual}** hand-colored + **${bundled.sourceColored}** source-colored + **${bundled.accepted}** accepted), **${bundled.missing}** remaining.`,
      '',
      'Drop finished Color Me Something PNGs into `assets/colored-sheets/` and run `pnpm run generate:thumbs` to update thumbnails and refresh this report.',
      '',
      '## Category Summary',
      '',
      '| Category | Hand-Colored | Source-Colored | Accepted | Covered | Missing | Total | Progress |',
      '| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    ];

    for (const cat of sortedCategories) {
      const catPct = cat.total > 0 ? ((cat.covered / cat.total) * 100).toFixed(1) : '0.0';
      lines.push(
        `| ${cat.category} | ${cat.manual} | ${cat.sourceColored} | ${cat.accepted} | ${cat.covered} | ${cat.missing.length} | ${cat.total} | ${catPct}% |`,
      );
    }

    if (unmatchedFiles.length > 0) {
      lines.push('', '## Unmatched Files in `assets/colored-sheets/`', '');
      for (const f of unmatchedFiles) {
        lines.push(`- \`${f}\` (did not match any sheet \`id\` or SVG filename)`);
      }
    }

    lines.push('', '## Hand-Colored Sheets', '');
    const manualEntries = entries.filter((e) => e.source === 'manual');
    if (manualEntries.length === 0) {
      lines.push('_None yet._');
    } else {
      for (const e of manualEntries) {
        lines.push(`- [x] \`${e.id}\` (${e.title}) -> \`${e.overrideFile}\``);
      }
    }

    lines.push('', '## Already-Colored Source Sheets (Counted as Covered)', '');
    const bundledSourceColored = entries.filter(
      (e) => e.origin === 'bundled' && e.source === 'source-colored',
    );
    const externalSourceColoredCount = entries.filter(
      (e) => e.origin !== 'bundled' && e.source === 'source-colored',
    ).length;
    for (const e of bundledSourceColored) {
      lines.push(`- [x] \`${e.id}\` (${e.title}) [bundled SVG]`);
    }
    if (externalSourceColoredCount > 0) {
      lines.push(
        `- [x] **${externalSourceColoredCount}** external source-colored sheets (Pokemon Dream World & official artwork)`,
      );
    }

    lines.push('', '## Bundled Sheets Missing Hand-Colored Examples', '');
    for (const cat of sortedCategories) {
      const bundledMissing = cat.missing.filter((e) => e.origin === 'bundled');
      if (bundledMissing.length === 0) continue;
      lines.push(`### ${cat.category} (${bundledMissing.length} bundled remaining)`, '');
      for (const e of bundledMissing) {
        lines.push(`- [ ] \`${e.id}\` - ${e.title}`);
      }
      lines.push('');
    }

    fs.writeFileSync(REPORT_MD_PATH, lines.join('\n'), 'utf8');
  }

  return {
    ...overall,
    bundled,
    categories: sortedCategories,
    entries,
    unmatchedFiles,
    reportPath: REPORT_MD_PATH,
  };
}

function readStyleVersionState() {
  try {
    if (!fs.existsSync(STYLE_STATE_PATH)) return 0;
    const data = JSON.parse(fs.readFileSync(STYLE_STATE_PATH, 'utf8'));
    return Number(data?.version || 0);
  } catch {
    return 0;
  }
}

function writeStyleVersionState() {
  fs.mkdirSync(path.dirname(STYLE_STATE_PATH), { recursive: true });
  fs.writeFileSync(
    STYLE_STATE_PATH,
    JSON.stringify({ version: THUMB_STYLE_VERSION, updatedAt: new Date().toISOString() }, null, 2),
    'utf8',
  );
}

function collectPendingSheets(force) {
  fs.mkdirSync(THUMBS_DIR, { recursive: true });
  fs.mkdirSync(COLORED_THUMBS_DIR, { recursive: true });

  const manifest = loadManifestSheets();
  const paletteReg = loadCuratedPaletteRegistry();
  const manifestBySvg = new Map();
  for (const sheet of manifest) {
    if (typeof sheet?.svgUrl !== 'string') continue;
    const m = sheet.svgUrl.match(/\/sheets\/([^/?#]+)\.(?:svg|pb)$/i);
    if (!m) continue;
    const id = typeof sheet.id === 'string' ? sheet.id : m[1];
    const svgName = `${m[1]}.svg`;
    const curated = paletteReg.resolveForSheet(id);
    manifestBySvg.set(svgName, {
      id,
      suggestedColors:
        curated && Array.isArray(curated.colors) && curated.colors.length >= 3
          ? curated.colors
          : Array.isArray(sheet.suggestedColors)
            ? sheet.suggestedColors.filter((c) => typeof c === 'string')
            : FALLBACK_COLORS,
    });
  }

  const { byKey: coloredOverrides } = indexColoredOverrides();
  const { byKey: aiRasters } = indexAiRasters();
  const { plans: regionPlans, mtimeMs: regionPlansMtimeMs } = loadSemanticRegionPlans();
  const prevStyleVersion = readStyleVersionState();
  const effectiveForce = force || prevStyleVersion !== THUMB_STYLE_VERSION;

  const svgFiles = fs
    .readdirSync(SHEETS_DIR)
    .filter((f) => f.endsWith('.svg'))
    .sort();
  const validThumbNames = new Set(svgFiles.map((f) => f.replace(/\.svg$/i, '.webp')));

  // Remove orphaned bundled thumbnails whose source SVG was deleted
  // (preserve precomputed external catalog thumbnails: pastelki-* and open-archive-*)
  let pruned = 0;
  for (const dir of [THUMBS_DIR, COLORED_THUMBS_DIR]) {
    for (const existing of fs.readdirSync(dir)) {
      if (
        existing.endsWith('.webp') &&
        !validThumbNames.has(existing) &&
        !existing.startsWith('pastelki-') &&
        !existing.startsWith('open-archive-')
      ) {
        fs.rmSync(path.join(dir, existing), { force: true });
        pruned += 1;
      }
    }
  }

  let overrideCount = 0;
  const pending = [];
  for (const svgName of svgFiles) {
    const webpName = svgName.replace(/\.svg$/i, '.webp');
    const stem = svgName.replace(/\.svg$/i, '');
    const meta = manifestBySvg.get(svgName);
    const sheetId = meta?.id ?? stem;
    const suggestedColors = meta?.suggestedColors?.length ? meta.suggestedColors : FALLBACK_COLORS;
    const override =
      coloredOverrides.get(sheetId.toLowerCase()) ||
      coloredOverrides.get(stem.toLowerCase()) ||
      null;
    if (override) overrideCount += 1;

    const srcPath = path.join(SHEETS_DIR, svgName);
    const aiRaster =
      !override && !isColoredSvgFile(srcPath)
        ? aiRasters.get(sheetId.toLowerCase()) || aiRasters.get(stem.toLowerCase()) || null
        : null;
    const regionFills =
      !override && !aiRaster && Array.isArray(regionPlans[sheetId]) && regionPlans[sheetId].length > 0
        ? regionPlans[sheetId]
        : null;

    const bwDstPath = path.join(THUMBS_DIR, webpName);
    const colorDstPath = path.join(COLORED_THUMBS_DIR, webpName);
    if (!effectiveForce && fs.existsSync(bwDstPath) && fs.existsSync(colorDstPath)) {
      const srcStat = fs.statSync(srcPath);
      const bwStat = fs.statSync(bwDstPath);
      const colorStat = fs.statSync(colorDstPath);
      const latestInputMtime = Math.max(
        srcStat.mtimeMs,
        override
          ? override.mtimeMs
          : aiRaster
            ? aiRaster.mtimeMs
            : regionFills
              ? regionPlansMtimeMs
              : paletteReg.latestMtimeMs,
      );
      if (
        bwStat.size > 0 &&
        colorStat.size > 0 &&
        bwStat.mtimeMs >= srcStat.mtimeMs &&
        colorStat.mtimeMs >= latestInputMtime
      ) {
        continue;
      }
    }

    pending.push({
      svgName,
      webpName,
      sheetId,
      suggestedColors,
      coloredOverride: override ? override.filename : null,
      aiRaster: aiRaster ? aiRaster.filename : null,
      regionFills,
    });
  }
  return { total: svgFiles.length, pending, pruned, overrideCount };
}

function startLocalServer(pending) {
  let doneResolve;
  let doneReject;
  const donePromise = new Promise((resolve, reject) => {
    doneResolve = resolve;
    doneReject = reject;
  });

  let written = 0;
  let failed = 0;

  const html = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Thumb Gen</title></head>
<body>
<script>
const FILES = ${JSON.stringify(pending)};
const MAX_DIM = ${MAX_DIM};
const WORK_SCALE = ${WORK_SCALE};
const QUALITY = ${WEBP_QUALITY};
const CANVAS_PAD_FRAC = ${CANVAS_PAD_FRAC};
const FALLBACK_COLORS = ${JSON.stringify(FALLBACK_COLORS)};

function parseHexRgb(hex) {
  const clean = String(hex || '').trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(clean)) {
    return {
      r: parseInt(clean[0] + clean[0], 16),
      g: parseInt(clean[1] + clean[1], 16),
      b: parseInt(clean[2] + clean[2], 16),
    };
  }
  if (/^[0-9a-f]{6}$/i.test(clean)) {
    return {
      r: parseInt(clean.slice(0, 2), 16),
      g: parseInt(clean.slice(2, 4), 16),
      b: parseInt(clean.slice(4, 6), 16),
    };
  }
  return null;
}

function hashString(input) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function blendTowardWhite(c, amount) {
  return {
    r: Math.round(c.r + (255 - c.r) * amount),
    g: Math.round(c.g + (255 - c.g) * amount),
    b: Math.round(c.b + (255 - c.b) * amount),
  };
}

function blendTowardDark(c, amount) {
  return {
    r: Math.round(c.r * (1 - amount)),
    g: Math.round(c.g * (1 - amount)),
    b: Math.round(c.b * (1 - amount)),
  };
}

function isColoredPixelBuffer(rgba, width, height) {
  const total = width * height;
  if (total <= 0) return false;
  const stride = total > 80000 ? 4 : 1;
  let sampled = 0;
  let nonWhite = 0;
  let colored = 0;
  for (let i = 0; i < total; i += stride) {
    const off = i * 4;
    if (rgba[off + 3] < 128) continue;
    sampled++;
    const r = rgba[off], g = rgba[off + 1], b = rgba[off + 2];
    const max = r > g ? (r > b ? r : b) : (g > b ? g : b);
    const min = r < g ? (r < b ? r : b) : (g < b ? g : b);
    if (max < 245 || min < 235) nonWhite++;
    if (max - min >= 34) colored++;
  }
  if (sampled === 0) return false;
  return colored / sampled >= 0.006 || (nonWhite > 20 && colored / nonWhite >= 0.025);
}

function extractSketchLineArt(rgba, width, height) {
  const n = width * height;
  const luma = new Float32Array(n);
  const rCh = new Float32Array(n);
  const gCh = new Float32Array(n);
  const bCh = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const off = i * 4;
    const a = rgba[off + 3] / 255;
    const r = rgba[off] * a + 255 * (1 - a);
    const g = rgba[off + 1] * a + 255 * (1 - a);
    const b = rgba[off + 2] * a + 255 * (1 - a);
    rCh[i] = r; gCh[i] = g; bCh[i] = b;
    luma[i] = 0.299 * r + 0.587 * g + 0.114 * b;
  }
  const out = new Uint8ClampedArray(n * 4);
  out.fill(255);
  const sobelAt = (buf, x, y) => {
    const row0 = (y - 1) * width, row1 = y * width, row2 = (y + 1) * width;
    const gx = -buf[row0 + x - 1] + buf[row0 + x + 1] - 2 * buf[row1 + x - 1] + 2 * buf[row1 + x + 1] - buf[row2 + x - 1] + buf[row2 + x + 1];
    const gy = -buf[row0 + x - 1] - 2 * buf[row0 + x] - buf[row0 + x + 1] + buf[row2 + x - 1] + 2 * buf[row2 + x] + buf[row2 + x + 1];
    return Math.hypot(gx, gy) * 0.25;
  };
  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const idx = row + x;
      const lum = luma[idx];
      const darkInk = lum < 96 ? Math.min(1, (96 - lum) / 56) : 0;
      const gradL = sobelAt(luma, x, y);
      const gradColor = Math.max(sobelAt(rCh, x, y), sobelAt(gCh, x, y), sobelAt(bCh, x, y)) * 0.72;
      const edge = Math.max(gradL, gradColor);
      const edgeInk = edge > 24 ? Math.min(1, (edge - 24) / 48) : 0;
      const ink = Math.max(darkInk, edgeInk);
      const gray = Math.round(255 - ink * 235);
      const off = idx * 4;
      out[off] = gray; out[off + 1] = gray; out[off + 2] = gray; out[off + 3] = 255;
    }
  }
  return out;
}

function colorizeLineArtBuffer(rgba, width, height, suggestedColors, seedKey) {
  const n = width * height;
  const out = new Uint8ClampedArray(rgba);
  if (n <= 4) return out;

  const basePalette = [];
  const srcHexes = suggestedColors && suggestedColors.length > 0 ? suggestedColors : FALLBACK_COLORS;
  for (const hex of srcHexes) {
    const rgb = parseHexRgb(hex);
    if (!rgb) continue;
    const lum = 0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b;
    if (lum < 28 || lum > 246) continue;
    basePalette.push(rgb);
  }
  if (basePalette.length < 3) {
    for (const hex of FALLBACK_COLORS) {
      const rgb = parseHexRgb(hex);
      if (rgb) basePalette.push(rgb);
    }
  }

  const seedHash = hashString(seedKey || '');
  const palette = [...basePalette];
  if (palette.length >= 2 && (seedHash & 1) === 1) {
    const tmp = palette[0]; palette[0] = palette[1]; palette[1] = tmp;
  }
  if (palette.length >= 4 && ((seedHash >>> 1) & 1) === 1) {
    const tmp = palette[2]; palette[2] = palette[3]; palette[3] = tmp;
  }
  if (palette.length >= 6 && ((seedHash >>> 2) & 1) === 1) {
    const tmp = palette[4]; palette[4] = palette[5]; palette[5] = tmp;
  }
  const extendedPalette = [
    ...palette,
    ...palette.map((c) => blendTowardWhite(c, 0.30)),
    ...palette.slice(0, 3).map((c) => blendTowardDark(c, 0.14)),
  ];

  const wallMask = new Uint8Array(n);
  const inkAlpha = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const off = i * 4;
    const a = rgba[off + 3] / 255;
    const lum = (0.299 * rgba[off] + 0.587 * rgba[off + 1] + 0.114 * rgba[off + 2]) * a + 255 * (1 - a);
    if (lum < 176) wallMask[i] = 1;
    if (lum < 238) inkAlpha[i] = Math.min(1, (238 - lum) / 195);
  }

  const labels = new Int32Array(n);
  const queue = new Int32Array(n);
  const regions = [];
  for (let start = 0; start < n; start++) {
    if (wallMask[start] || labels[start] !== 0) continue;
    const regionId = regions.length + 1;
    let head = 0, tail = 0;
    queue[tail++] = start;
    labels[start] = regionId;
    let area = 0, touchesEdge = false, sumX = 0, sumY = 0;
    let minX = width, maxX = 0, minY = height, maxY = 0;
    while (head < tail) {
      const cur = queue[head++];
      const x = cur % width;
      const y = (cur - x) / width;
      area++;
      sumX += x; sumY += y;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) touchesEdge = true;
      if (x > 0) { const nb = cur - 1; if (!wallMask[nb] && labels[nb] === 0) { labels[nb] = regionId; queue[tail++] = nb; } }
      if (x + 1 < width) { const nb = cur + 1; if (!wallMask[nb] && labels[nb] === 0) { labels[nb] = regionId; queue[tail++] = nb; } }
      if (y > 0) { const nb = cur - width; if (!wallMask[nb] && labels[nb] === 0) { labels[nb] = regionId; queue[tail++] = nb; } }
      if (y + 1 < height) { const nb = cur + width; if (!wallMask[nb] && labels[nb] === 0) { labels[nb] = regionId; queue[tail++] = nb; } }
    }
    regions.push({ id: regionId, area, touchesEdge, cx: sumX / area, cy: sumY / area, w: maxX - minX + 1, h: maxY - minY + 1 });
  }

  const regionCount = regions.length;
  if (regionCount === 0) return out;

  const minRegionArea = Math.max(6, Math.floor(n * 0.00004));
  const tinyHighlightMaxArea = Math.max(10, Math.floor(n * 0.00035));
  const adj = Array.from({ length: regionCount + 1 }, () => new Set());
  const probeStep = Math.max(2, Math.min(4, Math.round(Math.max(width, height) / 140)));

  for (let y = probeStep; y < height - probeStep; y++) {
    const row = y * width;
    for (let x = probeStep; x < width - probeStep; x++) {
      const idx = row + x;
      if (!wallMask[idx]) continue;
      const left = labels[idx - probeStep], right = labels[idx + probeStep];
      if (left > 0 && right > 0 && left !== right) { adj[left].add(right); adj[right].add(left); }
      const up = labels[idx - probeStep * width], down = labels[idx + probeStep * width];
      if (up > 0 && down > 0 && up !== down) { adj[up].add(down); adj[down].add(up); }
    }
  }

  const interior = regions.filter((r) => !r.touchesEdge && r.area >= minRegionArea);
  const mirrorPartner = new Int32Array(regionCount + 1);
  const posTolX = width * 0.04, posTolY = height * 0.035;

  for (let i = 0; i < interior.length; i++) {
    const a = interior[i];
    if (mirrorPartner[a.id] !== 0) continue;
    if (Math.abs(a.cx - width * 0.5) < width * 0.03) continue;
    const targetX = width - 1 - a.cx;
    let bestId = 0, bestDist = Infinity;
    for (let j = i + 1; j < interior.length; j++) {
      const b = interior[j];
      if (mirrorPartner[b.id] !== 0) continue;
      const ratio = a.area > b.area ? a.area / b.area : b.area / a.area;
      if (ratio > 1.32) continue;
      const dx = Math.abs(b.cx - targetX), dy = Math.abs(b.cy - a.cy);
      if (dx <= posTolX && dy <= posTolY && dx + dy < bestDist) {
        bestDist = dx + dy;
        bestId = b.id;
      }
    }
    if (bestId > 0) {
      mirrorPartner[a.id] = bestId;
      mirrorPartner[bestId] = a.id;
    }
  }

  interior.sort((a, b) => b.area - a.area);
  const assignedColorIdx = new Int32Array(regionCount + 1).fill(-1);
  const colorUsage = new Int32Array(extendedPalette.length);

  for (const r of interior) {
    if (assignedColorIdx[r.id] >= 0) continue;
    if (r.area <= tinyHighlightMaxArea && Math.max(r.w, r.h) / Math.max(1, Math.min(r.w, r.h)) < 2.2) continue;
    const partnerId = mirrorPartner[r.id];
    const forbidden = new Set();
    for (const nb of adj[r.id]) {
      if (assignedColorIdx[nb] >= 0) forbidden.add(assignedColorIdx[nb]);
    }
    if (partnerId > 0 && !adj[r.id].has(partnerId)) {
      for (const nb of adj[partnerId]) {
        if (assignedColorIdx[nb] >= 0) forbidden.add(assignedColorIdx[nb]);
      }
    }
    const areaFrac = r.area / n;
    const scorePrimary = (c) => {
      const tier = c < 2 ? 0 : c < 4 ? 1 : 2;
      const usageWeight = tier === 0 ? 1.0 : tier === 1 ? 1.25 : 1.75;
      let sizeBias = 0;
      if (areaFrac >= 0.035) {
        sizeBias = tier === 0 ? 0 : tier === 1 ? 1.8 : 4.2;
      } else if (areaFrac >= 0.008) {
        sizeBias = tier === 0 ? 0.4 : tier === 1 ? 0 : 1.4;
      } else {
        sizeBias = tier === 0 ? 1.6 : tier === 1 ? 0.6 : 0;
      }
      return colorUsage[c] * usageWeight + sizeBias;
    };
    let chosen = -1, bestScore = Infinity;
    for (let c = 0; c < palette.length; c++) {
      if (!forbidden.has(c)) {
        const sc = scorePrimary(c);
        if (sc < bestScore) { bestScore = sc; chosen = c; }
      }
    }
    if (chosen < 0) {
      for (let c = palette.length; c < extendedPalette.length; c++) {
        if (!forbidden.has(c)) {
          const sc = colorUsage[c] * 1.15 + (c - palette.length) * 0.08;
          if (sc < bestScore) { bestScore = sc; chosen = c; }
        }
      }
    }
    if (chosen < 0) chosen = r.id % palette.length;
    assignedColorIdx[r.id] = chosen;
    colorUsage[chosen]++;
    if (partnerId > 0 && assignedColorIdx[partnerId] < 0 && !adj[r.id].has(partnerId)) {
      assignedColorIdx[partnerId] = chosen;
      colorUsage[chosen]++;
    }
  }

  const regionRgb = new Array(regionCount + 1).fill(null);
  for (const r of regions) {
    const cIdx = assignedColorIdx[r.id];
    if (cIdx < 0) continue;
    const base = extendedPalette[cIdx];
    const areaFrac = r.area / n;
    regionRgb[r.id] = areaFrac > 0.14 ? blendTowardWhite(base, 0.28) : areaFrac > 0.055 ? blendTowardWhite(base, 0.10) : base;
  }

  for (let i = 0; i < n; i++) {
    const lbl = labels[i];
    const fill = lbl > 0 ? regionRgb[lbl] : null;
    if (!fill) continue;
    const off = i * 4;
    const ink = inkAlpha[i];
    if (ink <= 0.001) {
      out[off] = fill.r; out[off + 1] = fill.g; out[off + 2] = fill.b; out[off + 3] = 255;
    } else {
      const inv = 1 - ink;
      out[off] = Math.round(fill.r * inv + rgba[off] * ink);
      out[off + 1] = Math.round(fill.g * inv + rgba[off + 1] * ink);
      out[off + 2] = Math.round(fill.b * inv + rgba[off + 2] * ink);
      out[off + 3] = 255;
    }
  }
  return out;
}

function colorizeFromRegionPlan(rgba, width, height, regionFills, fallbackHexes) {
  const n = width * height;
  const out = new Uint8ClampedArray(rgba);
  if (n <= 4 || !Array.isArray(regionFills) || regionFills.length === 0) return out;

  const wallMask = new Uint8Array(n);
  const inkAlpha = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const off = i * 4;
    const a = rgba[off + 3] / 255;
    const lum = (0.299 * rgba[off] + 0.587 * rgba[off + 1] + 0.114 * rgba[off + 2]) * a + 255 * (1 - a);
    if (lum < 176) wallMask[i] = 1;
    if (lum < 238) inkAlpha[i] = Math.min(1, (238 - lum) / 195);
  }

  const labels = new Int32Array(n);
  const queue = new Int32Array(n);
  const regions = [];
  for (let start = 0; start < n; start++) {
    if (wallMask[start] || labels[start] !== 0) continue;
    const lbl = regions.length + 1;
    let head = 0, tail = 0;
    queue[tail++] = start;
    labels[start] = lbl;
    let area = 0, touchesEdge = false;
    let minX = width, maxX = 0, minY = height, maxY = 0;
    while (head < tail) {
      const cur = queue[head++];
      const x = cur % width;
      const y = (cur - x) / width;
      area++;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) touchesEdge = true;
      if (x > 0) { const nb = cur - 1; if (!wallMask[nb] && labels[nb] === 0) { labels[nb] = lbl; queue[tail++] = nb; } }
      if (x + 1 < width) { const nb = cur + 1; if (!wallMask[nb] && labels[nb] === 0) { labels[nb] = lbl; queue[tail++] = nb; } }
      if (y > 0) { const nb = cur - width; if (!wallMask[nb] && labels[nb] === 0) { labels[nb] = lbl; queue[tail++] = nb; } }
      if (y + 1 < height) { const nb = cur + width; if (!wallMask[nb] && labels[nb] === 0) { labels[nb] = lbl; queue[tail++] = nb; } }
    }
    regions.push({ id: lbl, area, touchesEdge, w: maxX - minX + 1, h: maxY - minY + 1 });
  }

  const regionCount = regions.length;
  const regionRgb = new Array(regionCount + 1).fill(null);
  const aiPalette = [];
  const seenHex = new Set();

  for (const tuple of regionFills) {
    if (!Array.isArray(tuple) || tuple.length < 3) continue;
    const hex = String(tuple[2]).trim().toUpperCase();
    const rgb = parseHexRgb(hex);
    if (!rgb) continue;
    const sx = Math.max(0, Math.min(width - 1, Math.floor(Number(tuple[0]) * width)));
    const sy = Math.max(0, Math.min(height - 1, Math.floor(Number(tuple[1]) * height)));
    let lbl = labels[sy * width + sx];
    if (lbl === 0) {
      outer: for (let rad = 1; rad <= 3; rad++) {
        for (let dy = -rad; dy <= rad; dy++) {
          for (let dx = -rad; dx <= rad; dx++) {
            const nx = sx + dx, ny = sy + dy;
            if (nx >= 0 && nx < width && ny >= 0 && ny < height) {
              const cand = labels[ny * width + nx];
              if (cand > 0) { lbl = cand; break outer; }
            }
          }
        }
      }
    }
    if (lbl > 0) regionRgb[lbl] = rgb;
    const lum = 0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b;
    const chroma = Math.max(rgb.r, rgb.g, rgb.b) - Math.min(rgb.r, rgb.g, rgb.b);
    if (!seenHex.has(hex) && lum > 42 && lum < 242 && chroma >= 16) {
      seenHex.add(hex);
      aiPalette.push(rgb);
    }
  }

  // On dense sheets (e.g. stained glass / mandalas with > 120 panes), fill any remaining
  // unnumbered interior panes using the sheet's own AI-chosen palette so zero patchy white gaps remain.
  if (regionFills.length >= 90) {
    if (aiPalette.length < 3 && Array.isArray(fallbackHexes)) {
      for (const hex of fallbackHexes) {
        const rgb = parseHexRgb(hex);
        if (rgb) aiPalette.push(rgb);
      }
    }
    if (aiPalette.length > 0) {
      const minArea = Math.max(6, Math.floor(n * 0.00004));
      // Keep small compact pockets (eyes, sclera, glasses lenses, teeth, stars) clean white
      // instead of filling them with mismatched palette colors that look like an eyepatch.
      const tinyHighlight = Math.max(16, Math.floor(n * 0.0012));
      const smallRegionThreshold = Math.floor(n * 0.006);
      const softPalette = aiPalette.filter(
        (rgb) => 0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b >= 115,
      );
      const adj = Array.from({ length: regionCount + 1 }, () => new Set());
      const probeStep = Math.max(2, Math.min(4, Math.round(Math.max(width, height) / 140)));
      for (let y = probeStep; y < height - probeStep; y++) {
        const row = y * width;
        for (let x = probeStep; x < width - probeStep; x++) {
          const idx = row + x;
          if (!wallMask[idx]) continue;
          const l = labels[idx - probeStep], r = labels[idx + probeStep];
          if (l > 0 && r > 0 && l !== r) { adj[l].add(r); adj[r].add(l); }
          const u = labels[idx - probeStep * width], d = labels[idx + probeStep * width];
          if (u > 0 && d > 0 && u !== d) { adj[u].add(d); adj[d].add(u); }
        }
      }
      const usage = new Int32Array(aiPalette.length);
      for (const r of regions) {
        if (r.touchesEdge || r.area < minArea || regionRgb[r.id] !== null) continue;
        if (r.area <= tinyHighlight && Math.max(r.w, r.h) / Math.max(1, Math.min(r.w, r.h)) < 2.4) continue;
        const nbColors = new Set();
        for (const nb of adj[r.id]) {
          const c = regionRgb[nb];
          if (c) nbColors.add((c.r << 16) | (c.g << 8) | c.b);
        }
        const candidates =
          r.area < smallRegionThreshold && softPalette.length >= 2 ? softPalette : aiPalette;
        let chosenRgb = null, chosenIdx = -1, bestU = Infinity;
        for (let c = 0; c < candidates.length; c++) {
          const rgb = candidates[c];
          const palIdx = aiPalette.indexOf(rgb);
          const u = palIdx >= 0 ? usage[palIdx] : c;
          const key = (rgb.r << 16) | (rgb.g << 8) | rgb.b;
          if (!nbColors.has(key) && u < bestU) { bestU = u; chosenRgb = rgb; chosenIdx = palIdx; }
        }
        if (!chosenRgb) {
          chosenRgb = candidates[r.id % candidates.length];
          chosenIdx = aiPalette.indexOf(chosenRgb);
        }
        regionRgb[r.id] = chosenRgb;
        if (chosenIdx >= 0) usage[chosenIdx]++;
      }
    }
  }

  for (let i = 0; i < n; i++) {
    const lbl = labels[i];
    const fill = lbl > 0 ? regionRgb[lbl] : null;
    if (!fill) continue;
    const off = i * 4;
    const ink = inkAlpha[i];
    if (ink <= 0.001) {
      out[off] = fill.r; out[off + 1] = fill.g; out[off + 2] = fill.b; out[off + 3] = 255;
    } else {
      const inv = 1 - ink;
      out[off] = Math.round(fill.r * inv + rgba[off] * ink);
      out[off + 1] = Math.round(fill.g * inv + rgba[off + 1] * ink);
      out[off + 2] = Math.round(fill.b * inv + rgba[off + 2] * ink);
      out[off + 3] = 255;
    }
  }
  return out;
}

async function loadImageUrl(url) {
  const img = new Image();
  img.decoding = 'async';
  await new Promise((resolve, reject) => {
    img.onload = resolve;
    img.onerror = () => reject(new Error('Image load failed: ' + url));
    img.src = url;
  });
  if (typeof img.decode === 'function') {
    await img.decode().catch(() => {});
  }
  return img;
}

async function encodeScaledWebp(srcCanvas, outW, outH) {
  const outCanvas = document.createElement('canvas');
  outCanvas.width = outW;
  outCanvas.height = outH;
  const outCtx = outCanvas.getContext('2d', { alpha: false });
  outCtx.fillStyle = '#ffffff';
  outCtx.fillRect(0, 0, outW, outH);
  outCtx.imageSmoothingEnabled = true;
  outCtx.imageSmoothingQuality = 'high';
  outCtx.drawImage(srcCanvas, 0, 0, outW, outH);
  const blob = await new Promise((resolve) => outCanvas.toBlob(resolve, 'image/webp', QUALITY));
  outCanvas.width = 0;
  outCanvas.height = 0;
  if (!blob) throw new Error('WebP encode returned null');
  return blob;
}

async function renderOne(item) {
  const res = await fetch('/sheets/' + encodeURIComponent(item.svgName));
  if (!res.ok) throw new Error('HTTP ' + res.status);
  let svgText = await res.text();
  if (!/\\bxmlns=/.test(svgText)) {
    svgText = svgText.replace(/<svg\\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  }
  const vbMatch = svgText.match(/viewBox=["']\\s*([\\d.eE+-]+)[\\s,]+([\\d.eE+-]+)[\\s,]+([\\d.eE+-]+)[\\s,]+([\\d.eE+-]+)\\s*["']/i);
  let outW = MAX_DIM;
  let outH = MAX_DIM;
  if (vbMatch) {
    const vbW = parseFloat(vbMatch[3]);
    const vbH = parseFloat(vbMatch[4]);
    if (vbW > 0 && vbH > 0) {
      const scale = MAX_DIM / Math.max(vbW, vbH);
      outW = Math.max(1, Math.round(vbW * scale));
      outH = Math.max(1, Math.round(vbH * scale));
    }
  }

  const workW = outW * WORK_SCALE;
  const workH = outH * WORK_SCALE;
  const pad = Math.round(Math.min(workW, workH) * CANVAS_PAD_FRAC);
  const drawW = Math.max(1, workW - pad * 2);
  const drawH = Math.max(1, workH - pad * 2);

  // Size root SVG explicitly to padded inner dimensions matching lineArt.ts 1:1
  svgText = svgText.replace(/<svg\\b([^>]*)>/i, (m, attrs) => {
    const cleaned = attrs
      .replace(/\\swidth=["'][^"']*["']/gi, '')
      .replace(/\\sheight=["'][^"']*["']/gi, '')
      .replace(/\\spreserveAspectRatio=["'][^"']*["']/gi, '');
    return '<svg' + cleaned + ' width="' + drawW + '" height="' + drawH + '" preserveAspectRatio="none">';
  });

  const blobUrl = URL.createObjectURL(new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' }));
  try {
    const img = await loadImageUrl(blobUrl);

    const bwCanvas = document.createElement('canvas');
    bwCanvas.width = workW;
    bwCanvas.height = workH;
    const bwCtx = bwCanvas.getContext('2d', { alpha: false, willReadFrequently: true });
    bwCtx.fillStyle = '#ffffff';
    bwCtx.fillRect(0, 0, workW, workH);
    bwCtx.imageSmoothingEnabled = true;
    bwCtx.imageSmoothingQuality = 'high';
    bwCtx.drawImage(img, pad, pad, drawW, drawH);

    const colorCanvas = document.createElement('canvas');
    colorCanvas.width = workW;
    colorCanvas.height = workH;
    const colorCtx = colorCanvas.getContext('2d', { alpha: false });

    function drawAspectMatched(ctx, img, targetW, targetH) {
      const srcW = img.naturalWidth || img.width || targetW;
      const srcH = img.naturalHeight || img.height || targetH;
      const srcAspect = srcW / srcH;
      const dstAspect = targetW / targetH;
      if (Math.abs(srcAspect - dstAspect) < 0.01) {
        ctx.drawImage(img, 0, 0, targetW, targetH);
        return;
      }
      if (srcAspect > dstAspect) {
        // Source is wider than target (e.g. 1:1 square AI raster with white left/right pillarboxes)
        const cropW = srcH * dstAspect;
        const cropX = (srcW - cropW) / 2;
        ctx.drawImage(img, cropX, 0, cropW, srcH, 0, 0, targetW, targetH);
      } else {
        // Source is taller than target (e.g. 1:1 square AI raster with white top/bottom letterboxes)
        const cropH = srcW / dstAspect;
        const cropY = (srcH - cropH) / 2;
        ctx.drawImage(img, 0, cropY, srcW, cropH, 0, 0, targetW, targetH);
      }
    }

    let hasColored = false;
    if (item.coloredOverride) {
      try {
        const overrideImg = await loadImageUrl('/colored/' + encodeURIComponent(item.coloredOverride));
        colorCtx.fillStyle = '#ffffff';
        colorCtx.fillRect(0, 0, workW, workH);
        colorCtx.imageSmoothingEnabled = true;
        colorCtx.imageSmoothingQuality = 'high';
        drawAspectMatched(colorCtx, overrideImg, workW, workH);
        hasColored = true;
      } catch (err) {
        console.warn('Override load failed, falling back to auto-color:', item.coloredOverride, err);
      }
    }

    if (!hasColored && item.aiRaster) {
      try {
        const aiImg = await loadImageUrl('/ai-raster/' + encodeURIComponent(item.aiRaster));
        colorCtx.fillStyle = '#ffffff';
        colorCtx.fillRect(0, 0, workW, workH);
        colorCtx.imageSmoothingEnabled = true;
        colorCtx.imageSmoothingQuality = 'high';
        drawAspectMatched(colorCtx, aiImg, workW, workH);
        hasColored = true;
      } catch (err) {
        console.warn('AI raster load failed, falling back to auto-color:', item.aiRaster, err);
      }
    }

    if (!hasColored) {
      const imgData = bwCtx.getImageData(0, 0, workW, workH);
      if (isColoredPixelBuffer(imgData.data, workW, workH)) {
        colorCtx.putImageData(imgData, 0, 0);
        const sketchRgba = extractSketchLineArt(imgData.data, workW, workH);
        const sketchData = bwCtx.createImageData(workW, workH);
        sketchData.data.set(sketchRgba);
        bwCtx.putImageData(sketchData, 0, 0);
      } else if (item.regionFills && item.regionFills.length > 0) {
        const coloredRgba = colorizeFromRegionPlan(
          imgData.data,
          workW,
          workH,
          item.regionFills,
          item.suggestedColors,
        );
        const coloredData = colorCtx.createImageData(workW, workH);
        coloredData.data.set(coloredRgba);
        colorCtx.putImageData(coloredData, 0, 0);
      } else {
        const coloredRgba = colorizeLineArtBuffer(
          imgData.data,
          workW,
          workH,
          item.suggestedColors,
          item.sheetId,
        );
        const coloredData = colorCtx.createImageData(workW, workH);
        coloredData.data.set(coloredRgba);
        colorCtx.putImageData(coloredData, 0, 0);
      }
    }

    const [bwBlob, colorBlob] = await Promise.all([
      encodeScaledWebp(bwCanvas, outW, outH),
      encodeScaledWebp(colorCanvas, outW, outH),
    ]);
    bwCanvas.width = 0; bwCanvas.height = 0;
    colorCanvas.width = 0; colorCanvas.height = 0;

    const [bwRes, colorRes] = await Promise.all([
      fetch('/upload-bw/' + encodeURIComponent(item.webpName), {
        method: 'POST',
        headers: { 'Content-Type': 'image/webp' },
        body: bwBlob,
      }),
      fetch('/upload-colored/' + encodeURIComponent(item.webpName), {
        method: 'POST',
        headers: { 'Content-Type': 'image/webp' },
        body: colorBlob,
      }),
    ]);
    if (!bwRes.ok || !colorRes.ok) throw new Error('Upload failed');
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

async function run() {
  const CONCURRENCY = 6;
  let cursor = 0;
  let ok = 0;
  let err = 0;
  async function worker() {
    while (cursor < FILES.length) {
      const idx = cursor++;
      const item = FILES[idx];
      try {
        await renderOne(item);
        ok++;
      } catch (e) {
        err++;
        console.error('Failed:', item.svgName, e);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, FILES.length) }, worker));
  await fetch('/done?ok=' + ok + '&err=' + err, { method: 'POST' });
}

run().catch((e) => {
  fetch('/error?msg=' + encodeURIComponent(String(e)), { method: 'POST' });
});
</script>
</body>
</html>`;

  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }
    if (req.method === 'GET' && url.pathname.startsWith('/sheets/')) {
      const name = path.basename(decodeURIComponent(url.pathname.slice('/sheets/'.length)));
      const filePath = path.join(SHEETS_DIR, name);
      if (!fs.existsSync(filePath)) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'image/svg+xml; charset=utf-8' });
      fs.createReadStream(filePath).pipe(res);
      return;
    }
    if (req.method === 'GET' && url.pathname.startsWith('/colored/')) {
      const name = path.basename(decodeURIComponent(url.pathname.slice('/colored/'.length)));
      const filePath = path.join(COLORED_OVERRIDES_DIR, name);
      if (!fs.existsSync(filePath)) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const ext = path.extname(name).toLowerCase();
      const mime =
        ext === '.webp'
          ? 'image/webp'
          : ext === '.jpg' || ext === '.jpeg'
            ? 'image/jpeg'
            : 'image/png';
      res.writeHead(200, { 'Content-Type': mime });
      fs.createReadStream(filePath).pipe(res);
      return;
    }
    if (req.method === 'GET' && url.pathname.startsWith('/ai-raster/')) {
      const name = path.basename(decodeURIComponent(url.pathname.slice('/ai-raster/'.length)));
      const filePath = path.join(AI_RASTERS_DIR, name);
      if (!fs.existsSync(filePath)) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const ext = path.extname(name).toLowerCase();
      const mime =
        ext === '.webp'
          ? 'image/webp'
          : ext === '.jpg' || ext === '.jpeg'
            ? 'image/jpeg'
            : 'image/png';
      res.writeHead(200, { 'Content-Type': mime });
      fs.createReadStream(filePath).pipe(res);
      return;
    }
    if (req.method === 'POST' && (url.pathname.startsWith('/upload-bw/') || url.pathname.startsWith('/upload-colored/'))) {
      const isColored = url.pathname.startsWith('/upload-colored/');
      const prefix = isColored ? '/upload-colored/' : '/upload-bw/';
      const name = path.basename(decodeURIComponent(url.pathname.slice(prefix.length)));
      const dstDir = isColored ? COLORED_THUMBS_DIR : THUMBS_DIR;
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const buf = Buffer.concat(chunks);
        fs.writeFileSync(path.join(dstDir, name), buf);
        if (isColored) written += 1;
        res.writeHead(200);
        res.end('ok');
      });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/done') {
      failed = Number(url.searchParams.get('err') || '0');
      res.writeHead(200);
      res.end('ok');
      doneResolve({ written, failed });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/error') {
      const msg = url.searchParams.get('msg') || 'Unknown browser error';
      res.writeHead(200);
      res.end('ok');
      doneReject(new Error(msg));
      return;
    }
    res.writeHead(404);
    res.end('Not found');
  });

  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Failed to bind local server'));
        return;
      }
      resolve({ server, port: addr.port, donePromise });
    });
    server.on('error', reject);
  });
}

export async function generateSheetThumbs({ force = false, silent = false } = {}) {
  const { total, pending, pruned, overrideCount } = collectPendingSheets(force);
  const report = await buildColoredCoverageReport({ writeMarkdown: true });

  if (pending.length === 0) {
    if (!silent) {
      console.log(
        `Sheet thumbnails up to date (${total} bundled sheets: ${report.bundled.covered} covered [${report.bundled.manual} hand-colored + ${report.bundled.sourceColored} source-colored], ${report.bundled.missing} auto-colored${pruned > 0 ? `, pruned ${pruned}` : ''}).`,
      );
    }
    return { total, written: 0, failed: 0, pruned, overrideCount, report };
  }

  const chromeBin = findChromeBinary();
  fs.rmSync(TMP_PROFILE_DIR, { recursive: true, force: true });
  fs.mkdirSync(TMP_PROFILE_DIR, { recursive: true });

  const { server, port, donePromise } = await startLocalServer(pending);
  const chrome = spawn(
    chromeBin,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--no-first-run',
      '--no-default-browser-check',
      `--user-data-dir=${TMP_PROFILE_DIR}`,
      `http://127.0.0.1:${port}/`,
    ],
    { stdio: 'ignore' },
  );

  const chromeExited = new Promise((_, reject) => {
    chrome.once('exit', (code, signal) => {
      reject(new Error(`Chrome exited early (code=${code}, signal=${signal})`));
    });
  });

  try {
    const result = await Promise.race([
      donePromise,
      chromeExited,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Timed out generating thumbnails')), 240_000),
      ),
    ]);
    if (result.failed === 0) {
      writeStyleVersionState();
    }
    if (!silent) {
      console.log(
        `Generated ${result.written}/${pending.length} B&W + colored sheet thumbnail pairs (${overrideCount} hand-colored overrides, ${report.missing} missing` +
          (result.failed > 0 ? `, ${result.failed} failed` : '') +
          (pruned > 0 ? `, pruned ${pruned}` : '') +
          `). Updated assets/colored-sheets/PROGRESS.md.`,
      );
    }
    return { total, ...result, pruned, overrideCount, report };
  } finally {
    chrome.kill('SIGTERM');
    await new Promise((resolve) => {
      if (chrome.exitCode !== null) {
        resolve();
        return;
      }
      chrome.once('exit', () => resolve());
      setTimeout(resolve, 2000);
    });
    server.close();
    try {
      fs.rmSync(TMP_PROFILE_DIR, { recursive: true, force: true });
    } catch {
      // Ignore leftover Chrome lock files on fast exit
    }
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const force = process.argv.includes('--force');
  generateSheetThumbs({ force })
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
