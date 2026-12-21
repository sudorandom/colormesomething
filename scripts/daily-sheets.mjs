#!/usr/bin/env node
/**
 * Daily coloring sheet inspection & validation utility.
 *
 * Usage:
 *   node scripts/daily-sheets.mjs --check
 *   node scripts/daily-sheets.mjs --list [--upcoming] [--month YYYY-MM]
 *   node scripts/daily-sheets.mjs --next-month-window [--from YYYY-MM-DD]
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const MANIFEST_PATH = path.join(ROOT, 'src', 'data', 'sheets.json');
const SHEETS_DIR = path.join(ROOT, 'assets', 'sheets');
const THUMBS_DIR = path.join(ROOT, 'public', 'sheet-thumbs');
const COLORED_THUMBS_DIR = path.join(ROOT, 'public', 'sheet-thumbs-colored');
const REGION_PLANS_PATH = path.join(ROOT, 'assets', 'colored-sheets', 'region-plans.json');
const AI_RASTERS_DIR = path.join(ROOT, 'assets', 'colored-sheets', 'ai-rasters');
const OVERRIDES_DIR = path.join(ROOT, 'assets', 'colored-sheets');

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function isValidIsoDate(value) {
  if (typeof value !== 'string') return false;
  const m = ISO_DATE_RE.exec(value);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

function getLocalTodayIso(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function computeNextMonthWindow(fromIso = getLocalTodayIso()) {
  const m = ISO_DATE_RE.exec(fromIso);
  if (!m) throw new Error(`Invalid --from date: ${fromIso}`);
  const year = Number(m[1]);
  const month = Number(m[2]);
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  const daysInMonth = new Date(Date.UTC(nextYear, nextMonth, 0)).getUTCDate();
  const ym = `${nextYear}-${String(nextMonth).padStart(2, '0')}`;
  return {
    month: ym,
    startDate: `${ym}-01`,
    endDate: `${ym}-${String(daysInMonth).padStart(2, '0')}`,
    days: daysInMonth,
  };
}

function loadDailySheets() {
  const all = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  return all
    .filter((s) => typeof s.dailyDate === 'string' && s.dailyDate.trim().length > 0)
    .sort((a, b) => a.dailyDate.localeCompare(b.dailyDate));
}

function findColoredPreviewSource(sheetId, regionPlans, aiRasterStems, manualStems) {
  const lower = sheetId.toLowerCase();
  if (manualStems.has(lower)) return 'manual';
  if (aiRasterStems.has(lower)) return 'ai-raster';
  if (Array.isArray(regionPlans[sheetId]) && regionPlans[sheetId].length > 0) return 'region-plan';
  return 'auto-fallback';
}

function loadStems(dir) {
  const out = new Set();
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir)) {
    if (!/\.(png|jpe?g|webp)$/i.test(name)) continue;
    const stem = name.replace(/\.[^.]+$/, '').toLowerCase();
    out.add(stem);
    out.add(stem.replace(/-(?:colored|ai|my-drawing|drawing|final)$/i, ''));
  }
  return out;
}

/**
 * Detects solid black ink blobs or clumped dense foliage in a sheet SVG by rasterizing to
 * 512px grayscale and measuring local ink density in 16x16px windows (32x32px at 1024px)
 * via a 2D summed-area table. Clean coloring sheets stay well below 85% max local density
 * and < 120 dense windows; clumped pine needles / solid black patches spike above 88% / 200+.
 */
export function measureInkBlobMetrics(svgPath, threshold = 140) {
  try {
    const dim = 512;
    const raw = execFileSync(
      'magick',
      [
        '-background',
        'white',
        '-density',
        '144',
        svgPath,
        '-resize',
        `${dim}x${dim}`,
        '-gravity',
        'center',
        '-extent',
        `${dim}x${dim}`,
        '-colorspace',
        'Gray',
        '-depth',
        '8',
        'gray:-',
      ],
      { maxBuffer: dim * dim + 65536 },
    );
    const n = dim * dim;
    if (raw.length < n) return null;

    const stride = dim + 1;
    const sat = new Int32Array(stride * stride);
    let darkPixels = 0;
    for (let y = 0; y < dim; y++) {
      let rowSum = 0;
      const srcRow = y * dim;
      const dstRow = (y + 1) * stride;
      const prevRow = y * stride;
      for (let x = 0; x < dim; x++) {
        const isDark = raw[srcRow + x] < threshold ? 1 : 0;
        darkPixels += isDark;
        rowSum += isDark;
        sat[dstRow + x + 1] = sat[prevRow + x + 1] + rowSum;
      }
    }

    const win = 16; // 32x32px window on a 1024px canvas
    const winArea = win * win;
    let maxDenseFrac = 0;
    let denseWindows = 0;
    for (let y = 0; y <= dim - win; y += 2) {
      const y0 = y * stride;
      const y1 = (y + win) * stride;
      for (let x = 0; x <= dim - win; x += 2) {
        const sum = sat[y1 + x + win] - sat[y0 + x + win] - sat[y1 + x] + sat[y0 + x];
        const frac = sum / winArea;
        if (frac > maxDenseFrac) maxDenseFrac = frac;
        if (frac >= 0.72) denseWindows += 1;
      }
    }

    return {
      inkPct: Number(((darkPixels / n) * 100).toFixed(1)),
      maxDensePct: Math.round(maxDenseFrac * 100),
      denseWindows,
    };
  } catch {
    return null;
  }
}

function runCheck() {
  const daily = loadDailySheets();
  const regionPlans = fs.existsSync(REGION_PLANS_PATH)
    ? JSON.parse(fs.readFileSync(REGION_PLANS_PATH, 'utf8'))
    : {};
  const aiRasterStems = loadStems(AI_RASTERS_DIR);
  const manualStems = loadStems(OVERRIDES_DIR);

  const errors = [];
  const warnings = [];
  const seenDates = new Map();
  let totalRaw = 0;
  let totalGz = 0;
  const previewCounts = { manual: 0, 'ai-raster': 0, 'region-plan': 0, 'auto-fallback': 0 };

  for (const s of daily) {
    if (!isValidIsoDate(s.dailyDate)) {
      errors.push(`Invalid dailyDate "${s.dailyDate}" on ${s.id}`);
      continue;
    }
    if (seenDates.has(s.dailyDate)) {
      errors.push(`Duplicate dailyDate ${s.dailyDate}: ${seenDates.get(s.dailyDate)} and ${s.id}`);
    } else {
      seenDates.set(s.dailyDate, s.id);
    }

    const svgName = path.basename(s.svgUrl || '');
    const stem = svgName.replace(/\.(?:svg|pb)$/i, '');
    const svgPath = path.join(SHEETS_DIR, svgName);
    const bwThumbPath = path.join(THUMBS_DIR, `${stem}.webp`);
    const colThumbPath = path.join(COLORED_THUMBS_DIR, `${stem}.webp`);

    if (!fs.existsSync(svgPath)) {
      errors.push(`Missing SVG for ${s.dailyDate} (${s.id}): ${svgPath}`);
    } else {
      const buf = fs.readFileSync(svgPath);
      totalRaw += buf.length;
      totalGz += zlib.gzipSync(buf).length;
      const metrics = measureInkBlobMetrics(svgPath);
      if (metrics && (metrics.maxDensePct >= 86 || metrics.denseWindows >= 120 || metrics.inkPct >= 26)) {
        errors.push(
          `REJECTED dense/solid black ink on ${s.dailyDate} (${s.id}): ` +
            `ink=${metrics.inkPct}%, maxLocalDensity=${metrics.maxDensePct}%, denseWindows=${metrics.denseWindows} ` +
            `(limits: ink<26%, maxLocalDensity<86%, denseWindows<120)`,
        );
      }
    }
    if (!fs.existsSync(bwThumbPath)) {
      errors.push(`Missing B&W thumb for ${s.dailyDate} (${s.id}): ${bwThumbPath}`);
    }
    if (!fs.existsSync(colThumbPath)) {
      errors.push(`Missing colored thumb for ${s.dailyDate} (${s.id}): ${colThumbPath}`);
    }
    if (s.difficulty === 'easy') {
      warnings.push(`Daily sheet ${s.dailyDate} (${s.id}) has difficulty "easy" (target is 10+ / medium or detailed)`);
    }

    const src = findColoredPreviewSource(s.id, regionPlans, aiRasterStems, manualStems);
    previewCounts[src] += 1;
    if (src === 'auto-fallback') {
      warnings.push(`Daily sheet ${s.dailyDate} (${s.id}) has no semantic region plan or AI raster preview yet`);
    }
  }

  // Check date continuity between first and last daily sheet (allowing an evergreen leap-day 02-29 entry)
  const hasStandaloneLeapDay =
    daily.length >= 2 &&
    daily[daily.length - 1].dailyDate.endsWith('-02-29') &&
    !seenDates.has(
      new Date(Date.parse(`${daily[daily.length - 1].dailyDate}T00:00:00Z`) - 86400000)
        .toISOString()
        .slice(0, 10),
    );
  const continuityDaily = hasStandaloneLeapDay ? daily.slice(0, -1) : daily;
  if (continuityDaily.length >= 2) {
    const first = continuityDaily[0].dailyDate;
    const last = continuityDaily[continuityDaily.length - 1].dailyDate;
    const cursor = new Date(`${first}T00:00:00Z`);
    const end = new Date(`${last}T00:00:00Z`);
    while (cursor <= end) {
      const iso = cursor.toISOString().slice(0, 10);
      if (!seenDates.has(iso)) {
        errors.push(`Missing daily sheet for date ${iso} (gap between ${first} and ${last})`);
      }
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
  }

  console.log(`Daily sheets found: ${daily.length}`);
  if (daily.length > 0) {
    console.log(`Date span: ${daily[0].dailyDate} -> ${daily[daily.length - 1].dailyDate}`);
    console.log(
      `SVG size: ${(totalRaw / 1048576).toFixed(2)} MB raw, ${(totalGz / 1048576).toFixed(2)} MB gzip ` +
        `(avg ${(totalGz / 1024 / daily.length).toFixed(1)} KB gz/sheet)`,
    );
    console.log(
      `Colored previews: ${previewCounts['ai-raster']} ai-raster, ${previewCounts['region-plan']} region-plan, ` +
        `${previewCounts.manual} manual, ${previewCounts['auto-fallback']} auto-fallback`,
    );
  }
  if (warnings.length > 0) {
    console.log(`\nWarnings (${warnings.length}):`);
    for (const w of warnings) console.log(`  - ${w}`);
  }
  if (errors.length > 0) {
    console.error(`\nErrors (${errors.length}):`);
    for (const e of errors) console.error(`  - ${e}`);
    process.exit(1);
  }
  console.log('\nAll daily sheet checks passed.');
}

function runList(args) {
  const daily = loadDailySheets();
  const todayIso = getLocalTodayIso();
  const onlyUpcoming = args.includes('--upcoming');
  const monthArgIdx = args.indexOf('--month');
  const monthFilter = monthArgIdx >= 0 ? args[monthArgIdx + 1] : null;

  const filtered = daily.filter((s) => {
    if (onlyUpcoming && s.dailyDate <= todayIso) return false;
    if (monthFilter && !s.dailyDate.startsWith(monthFilter)) return false;
    return true;
  });

  if (filtered.length === 0) {
    console.log('No matching daily sheets.');
    return;
  }

  for (const s of filtered) {
    const state =
      s.dailyDate === todayIso ? 'TODAY' : s.dailyDate > todayIso ? 'SCHED' : 'LIVE ';
    console.log(
      `${s.dailyDate} [${state}] ${s.difficulty.padEnd(8)} ${s.category.padEnd(9)} ${s.id} | ${s.title}`,
    );
  }
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--next-month-window')) {
    const fromIdx = args.indexOf('--from');
    const fromIso = fromIdx >= 0 && args[fromIdx + 1] ? args[fromIdx + 1] : getLocalTodayIso();
    console.log(JSON.stringify(computeNextMonthWindow(fromIso), null, 2));
    return;
  }
  if (args.includes('--list')) {
    runList(args);
    return;
  }
  runCheck();
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
