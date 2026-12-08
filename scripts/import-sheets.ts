#!/usr/bin/env node
/**
 * Reusable coloring-sheet import & SVG optimization pipeline.
 *
 * Usage:
 *   pnpm run import:sheets -- <manifest.json> [--overwrite] [--max-dim 1200] [--epsilon 0.72]
 *   pnpm run import:sheets -- --compact <file1.svg> [file2.svg ...]
 *
 * Manifest format (JSON array):
 *   [
 *     {
 *       "source": "/path/to/image.jpeg",
 *       "id": "nature-cozy-fox",
 *       "title": "Cozy Woodland Fox",
 *       "category": "nature",
 *       "difficulty": "medium",
 *       "suggestedColors": ["#F77F00", "#2B9348", "#FFE14D", "#38BDF8", "#B4693E", "#E63946"],
 *       "addedAt": "2026-12-09"
 *     }
 *   ]
 *
 * What it guarantees:
 *   - Aspect-ratio-preserving resize within maxDim (default 1200px) via ImageMagick
 *   - Compact relative quadratic Bezier SVG output (`M...q...Z`) via `src/lib/vectorizeLineArt.ts`
 *   - Validated categories, collision-free IDs, and non-empty SVG paths
 *   - Inserts new sheets right after `color-me-something-logo` in `src/data/sheets.json`
 *     so newest artwork always leads its individual category tab
 *   - Appends deduplicated CC0-1.0 credit rows to `CREDITS.md`
 *   - Reports raw and gzipped sizes per sheet and in total
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { vectorizeBwRgbaToSvg } from '../src/lib/vectorizeLineArt';

const REPO_ROOT = path.resolve(__dirname, '..');
const SHEETS_DIR = path.join(REPO_ROOT, 'public', 'sheets');
const SHEETS_JSON_PATH = path.join(REPO_ROOT, 'src', 'data', 'sheets.json');
const CREDITS_PATH = path.join(REPO_ROOT, 'CREDITS.md');

const VALID_CATEGORIES = new Set([
  'nature',
  'food',
  'space',
  'people',
  'everyday',
  'mythical',
  'holidays',
  'shapes',
]);
const VALID_DIFFICULTIES = new Set(['easy', 'medium', 'detailed']);

const DEFAULT_MAX_DIM = 1200;
const DEFAULT_EPSILON = 0.72;
const DEFAULT_MIN_AREA_PX = 2.5;

interface ImportSheetSpec {
  source: string;
  id: string;
  title: string;
  category: string;
  difficulty: 'easy' | 'medium' | 'detailed';
  suggestedColors?: string[];
  addedAt?: string;
  sourceName?: string;
  author?: string;
  license?: string;
  licenseUrl?: string;
  adapted?: boolean;
  /** Optional override for simplification tolerance on ultra-detailed or ultra-simple art */
  simplifyEpsilon?: number;
}

interface CatalogSheet {
  id: string;
  title: string;
  category: string;
  difficulty: string;
  suggestedColors?: string[];
  svgUrl: string;
  addedAt?: string;
  sourceName: string;
  author: string;
  license: string;
  licenseUrl: string;
  sourceUrl: string;
  adapted: boolean;
}

function roundTenth(v: number): number {
  const r = Math.round(v * 10) / 10;
  return Object.is(r, -0) ? 0 : r;
}

function fmtCoord(v: number): string {
  const r = roundTenth(v);
  if (r === 0) return '0';
  if (Number.isInteger(r)) return String(r);
  const s = r.toFixed(1);
  if (s.startsWith('0.')) return s.slice(1);
  if (s.startsWith('-0.')) return '-' + s.slice(2);
  return s;
}

function joinCoord(next: string): string {
  return next.charCodeAt(0) === 45 ? next : ` ${next}`;
}

/**
 * Compacts legacy absolute `M x y Q cx cy x y ... Z` quadratic Bezier paths emitted by older
 * versions of `vectorizeLineArt` into compact implicit relative `M x y q dx1 dy1 dx dy ... Z`.
 */
export function compactAbsoluteQuadraticPathD(d: string): string {
  const tokens = d.match(/[MmQqZz]|-?\d*\.?\d+/g);
  if (!tokens || tokens.length === 0) return d;

  // Only rewrite paths composed strictly of M, Q, Z commands
  for (const tok of tokens) {
    if (/^[A-Za-z]$/.test(tok) && tok !== 'M' && tok !== 'Q' && tok !== 'Z') {
      return d;
    }
  }

  const out: string[] = [];
  let i = 0;
  let cx = 0;
  let cy = 0;
  let inQ = false;

  while (i < tokens.length) {
    const cmd = tokens[i];
    if (cmd === 'M') {
      cx = roundTenth(Number(tokens[i + 1]));
      cy = roundTenth(Number(tokens[i + 2]));
      const sx = fmtCoord(cx);
      const sy = fmtCoord(cy);
      out.push(`M${sx}${joinCoord(sy)}`);
      inQ = false;
      i += 3;
    } else if (cmd === 'Q') {
      const qx = roundTenth(Number(tokens[i + 1]));
      const qy = roundTenth(Number(tokens[i + 2]));
      const mx = roundTenth(Number(tokens[i + 3]));
      const my = roundTenth(Number(tokens[i + 4]));

      const dx1 = roundTenth(qx - cx);
      const dy1 = roundTenth(qy - cy);
      const dx = roundTenth(mx - cx);
      const dy = roundTenth(my - cy);

      const sDx1 = fmtCoord(dx1);
      const sDy1 = fmtCoord(dy1);
      const sDx = fmtCoord(dx);
      const sDy = fmtCoord(dy);

      if (!inQ) {
        out.push(`q${sDx1}${joinCoord(sDy1)}${joinCoord(sDx)}${joinCoord(sDy)}`);
        inQ = true;
      } else {
        out.push(`${joinCoord(sDx1)}${joinCoord(sDy1)}${joinCoord(sDx)}${joinCoord(sDy)}`);
      }
      cx = roundTenth(cx + dx);
      cy = roundTenth(cy + dy);
      i += 5;
    } else if (cmd === 'Z') {
      out.push('Z');
      inQ = false;
      i += 1;
    } else {
      return d;
    }
  }
  return out.join('');
}

function decodeRasterToRgba(
  sourcePath: string,
  maxDim: number,
): { pixels: Uint8ClampedArray; width: number; height: number } {
  const dimStr = execFileSync(
    'magick',
    [sourcePath, '-resize', `${maxDim}x${maxDim}>`, '-format', '%w %h', 'info:'],
    { encoding: 'utf8' },
  ).trim();
  const [width, height] = dimStr.split(/\s+/).map(Number);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error(`Could not determine dimensions for ${sourcePath} (got "${dimStr}")`);
  }

  const rawRgba = execFileSync(
    'magick',
    [sourcePath, '-resize', `${width}x${height}!`, '-depth', '8', 'rgba:-'],
    { maxBuffer: width * height * 4 + 1024 * 1024 },
  );
  const pixels = new Uint8ClampedArray(rawRgba.buffer, rawRgba.byteOffset, rawRgba.byteLength);
  return { pixels, width, height };
}

function runCompactMode(fileArgs: string[]): void {
  let beforeRaw = 0;
  let afterRaw = 0;
  let beforeGz = 0;
  let afterGz = 0;
  let changed = 0;

  for (const filePath of fileArgs) {
    const absPath = path.resolve(filePath);
    const orig = fs.readFileSync(absPath, 'utf8');
    const origBuf = Buffer.from(orig, 'utf8');
    const next = orig.replace(/d="([^"]+)"/g, (_match, d: string) => {
      return `d="${compactAbsoluteQuadraticPathD(d)}"`;
    });
    const nextBuf = Buffer.from(next, 'utf8');
    beforeRaw += origBuf.length;
    beforeGz += zlib.gzipSync(origBuf).length;
    if (nextBuf.length < origBuf.length) {
      fs.writeFileSync(absPath, nextBuf);
      afterRaw += nextBuf.length;
      afterGz += zlib.gzipSync(nextBuf).length;
      changed++;
    } else {
      afterRaw += origBuf.length;
      afterGz += zlib.gzipSync(origBuf).length;
    }
  }

  console.log(
    `Compacted ${changed}/${fileArgs.length} SVGs | raw: ${(beforeRaw / 1048576).toFixed(2)} MB -> ${(afterRaw / 1048576).toFixed(2)} MB | gzip: ${(beforeGz / 1048576).toFixed(2)} MB -> ${(afterGz / 1048576).toFixed(2)} MB`,
  );
}

function runImportMode(
  manifestPath: string,
  options: { overwrite: boolean; maxDim: number; epsilon: number },
): void {
  const specs: ImportSheetSpec[] = JSON.parse(fs.readFileSync(path.resolve(manifestPath), 'utf8'));
  if (!Array.isArray(specs) || specs.length === 0) {
    throw new Error('Manifest must be a non-empty JSON array');
  }

  const existing: CatalogSheet[] = JSON.parse(fs.readFileSync(SHEETS_JSON_PATH, 'utf8'));
  const existingById = new Map(existing.map((s) => [s.id, s]));
  const seenInBatch = new Set<string>();
  const todayIso = new Date().toISOString().slice(0, 10);

  for (const s of specs) {
    if (!s.id || !/^[a-z0-9-]+$/.test(s.id)) {
      throw new Error(`Invalid sheet id "${s.id}" (must be lowercase kebab-case)`);
    }
    if (seenInBatch.has(s.id)) {
      throw new Error(`Duplicate sheet id in manifest: "${s.id}"`);
    }
    seenInBatch.add(s.id);
    if (!options.overwrite && existingById.has(s.id)) {
      throw new Error(`Sheet id "${s.id}" already exists in sheets.json (pass --overwrite to replace)`);
    }
    if (!VALID_CATEGORIES.has(s.category)) {
      throw new Error(`Invalid category "${s.category}" for "${s.id}"`);
    }
    if (!VALID_DIFFICULTIES.has(s.difficulty)) {
      throw new Error(`Invalid difficulty "${s.difficulty}" for "${s.id}"`);
    }
    if (!fs.existsSync(s.source)) {
      throw new Error(`Source image not found for "${s.id}": ${s.source}`);
    }
  }

  const startedAt = Date.now();
  let totalRaw = 0;
  let totalGz = 0;
  const importedEntries: CatalogSheet[] = [];

  for (let i = 0; i < specs.length; i++) {
    const s = specs[i];
    const { pixels, width, height } = decodeRasterToRgba(s.source, options.maxDim);
    const svg = vectorizeBwRgbaToSvg(pixels, width, height, {
      simplifyEpsilon: s.simplifyEpsilon ?? options.epsilon,
      minAreaPx: DEFAULT_MIN_AREA_PX,
    });
    const svgBuf = Buffer.from(svg, 'utf8');
    if (svgBuf.length < 500 || !svg.includes('<path')) {
      throw new Error(`Vectorized SVG for "${s.id}" appears empty (${svgBuf.length} bytes)`);
    }

    const outPath = path.join(SHEETS_DIR, `${s.id}.svg`);
    fs.writeFileSync(outPath, svgBuf);
    const gzLen = zlib.gzipSync(svgBuf).length;
    totalRaw += svgBuf.length;
    totalGz += gzLen;

    importedEntries.push({
      id: s.id,
      title: s.title,
      category: s.category,
      difficulty: s.difficulty,
      suggestedColors: s.suggestedColors,
      svgUrl: `/sheets/${s.id}.svg`,
      addedAt: s.addedAt ?? todayIso,
      sourceName: s.sourceName ?? 'colormesomething.com Original',
      author: s.author ?? 'colormesomething.com',
      license: s.license ?? 'CC0-1.0',
      licenseUrl: s.licenseUrl ?? 'https://creativecommons.org/publicdomain/zero/1.0/',
      sourceUrl: `https://colormesomething.com/sheets/${s.id}.svg`,
      adapted: s.adapted ?? false,
    });

    if ((i + 1) % 10 === 0 || i === specs.length - 1) {
      console.log(
        `[${i + 1}/${specs.length}] ${s.id}.svg (${width}x${height} | ${(svgBuf.length / 1024).toFixed(1)} KB raw, ${(gzLen / 1024).toFixed(1)} KB gzip)`,
      );
    }
  }

  // Update sheets.json: preserve existing ordering if overwriting in-place, or insert new sheets
  // right after `color-me-something-logo` so newest artwork leads each individual category tab.
  const importedById = new Map(importedEntries.map((s) => [s.id, s]));
  const updatedExisting = existing.map((s) => importedById.get(s.id) ?? s);
  const brandNew = importedEntries.filter((s) => !existingById.has(s.id));

  let merged = updatedExisting;
  if (brandNew.length > 0) {
    const logo = updatedExisting.find((s) => s.id === 'color-me-something-logo');
    const rest = updatedExisting.filter((s) => s.id !== 'color-me-something-logo');
    merged = logo ? [logo, ...brandNew, ...rest] : [...brandNew, ...rest];
  }
  fs.writeFileSync(SHEETS_JSON_PATH, JSON.stringify(merged, null, 2) + '\n', 'utf8');

  // Append any missing credit rows to CREDITS.md
  let credits = fs.readFileSync(CREDITS_PATH, 'utf8');
  const creditLines: string[] = [];
  for (const s of importedEntries) {
    if (!credits.includes(s.sourceUrl)) {
      creditLines.push(
        `| ${s.title} | ${s.category} | ${s.author} | [${s.license}](${s.licenseUrl}) | [${s.sourceName}](${s.sourceUrl}) |`,
      );
    }
  }
  if (creditLines.length > 0) {
    credits = credits.trimEnd() + '\n' + creditLines.join('\n') + '\n';
    fs.writeFileSync(CREDITS_PATH, credits, 'utf8');
  }

  console.log(
    `Imported ${importedEntries.length} sheets in ${((Date.now() - startedAt) / 1000).toFixed(1)}s | ` +
      `total ${(totalRaw / 1048576).toFixed(2)} MB raw, ${(totalGz / 1048576).toFixed(2)} MB gzip | ` +
      `catalog total: ${merged.length} sheets`,
  );
}

function main(): void {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    console.log(
      'Usage:\n' +
        '  pnpm run import:sheets -- <manifest.json> [--overwrite] [--max-dim 1200] [--epsilon 0.72]\n' +
        '  pnpm run import:sheets -- --compact <file1.svg> [file2.svg ...]',
    );
    return;
  }

  if (args[0] === '--compact') {
    runCompactMode(args.slice(1));
    return;
  }

  let manifestPath = '';
  let overwrite = false;
  let maxDim = DEFAULT_MAX_DIM;
  let epsilon = DEFAULT_EPSILON;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--overwrite') {
      overwrite = true;
    } else if (arg === '--max-dim' && args[i + 1]) {
      maxDim = Number(args[++i]);
    } else if (arg === '--epsilon' && args[i + 1]) {
      epsilon = Number(args[++i]);
    } else if (!arg.startsWith('-') && !manifestPath) {
      manifestPath = arg;
    }
  }

  if (!manifestPath) {
    throw new Error('Missing <manifest.json> argument');
  }

  runImportMode(manifestPath, { overwrite, maxDim, epsilon });
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedPath.endsWith(`${path.sep}import-sheets.ts`)) {
  main();
}
