#!/usr/bin/env node
/**
 * Reusable coloring-sheet import & SVG optimization pipeline.
 *
 * Usage:
 *   pnpm run import:sheets -- <manifest.json> [--overwrite] [--max-dim 1200] [--epsilon 0.72]
 *   pnpm run import:sheets -- --compact <file1.svg> [file2.svg ...]
 *   pnpm run import:sheets -- --optimize <file1.svg> [file2.svg ...] [--min-savings-bytes 1024]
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
import {
  loopToSmoothSvgPath,
  polygonAreaAbs,
  simplifyClosedLoop,
  vectorizeBwRgbaToSvg,
} from '../src/lib/vectorizeLineArt';

const REPO_ROOT = path.resolve(__dirname, '..');
const SHEETS_DIR = path.join(REPO_ROOT, 'public', 'sheets');
const SHEETS_JSON_PATH = path.join(REPO_ROOT, 'src', 'data', 'sheets.json');
const CREDITS_PATH = path.join(REPO_ROOT, 'CREDITS.md');

const VALID_CATEGORIES = new Set([
  'animals',
  'nature',
  'vehicles',
  'food',
  'space',
  'people',
  'everyday',
  'mythical',
  'holidays',
  'patterns',
  'shapes',
]);
const VALID_DIFFICULTIES = new Set(['easy', 'medium', 'detailed']);

const DEFAULT_MAX_DIM = 1200;
const DEFAULT_EPSILON = 0.95;
const DEFAULT_MIN_AREA_PX = 4.0;

/** Hard ink-density thresholds to reject clumped foliage or solid black ink blobs. */
export const MAX_LOCAL_DENSITY_PCT = 86;
export const MAX_DENSE_WINDOWS = 120;
export const MAX_TOTAL_INK_PCT = 26;

export interface InkDensityReport {
  inkPct: number;
  maxDensePct: number;
  denseWindows: number;
  passed: boolean;
}

/**
 * Measures local ink density on a decoded RGBA line-art raster by downsampling to 512px
 * and scanning 16x16px windows (32x32px at 1024px) via a 2D summed-area table.
 */
export function measureRgbaInkDensity(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
): InkDensityReport {
  const dim = 512;
  const stride = dim + 1;
  const sat = new Int32Array(stride * stride);
  let darkPixels = 0;

  for (let dy = 0; dy < dim; dy++) {
    const sy = Math.min(height - 1, Math.floor((dy * height) / dim));
    const srcRow = sy * width;
    const dstRow = (dy + 1) * stride;
    const prevRow = dy * stride;
    let rowSum = 0;
    for (let dx = 0; dx < dim; dx++) {
      const sx = Math.min(width - 1, Math.floor((dx * width) / dim));
      const off = (srcRow + sx) * 4;
      const a = pixels[off + 3] / 255;
      const lum = (0.299 * pixels[off] + 0.587 * pixels[off + 1] + 0.114 * pixels[off + 2]) * a + 255 * (1 - a);
      const isDark = lum < 190 ? 1 : 0;
      darkPixels += isDark;
      rowSum += isDark;
      sat[dstRow + dx + 1] = sat[prevRow + dx + 1] + rowSum;
    }
  }

  const win = 16;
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

  const inkPct = Number(((darkPixels / (dim * dim)) * 100).toFixed(1));
  const maxDensePct = Math.round(maxDenseFrac * 100);
  const passed =
    inkPct < MAX_TOTAL_INK_PCT &&
    maxDensePct < MAX_LOCAL_DENSITY_PCT &&
    denseWindows < MAX_DENSE_WINDOWS;
  return { inkPct, maxDensePct, denseWindows, passed };
}

interface ImportSheetSpec {
  source: string;
  id: string;
  title: string;
  category: string;
  difficulty: 'easy' | 'medium' | 'detailed';
  suggestedColors?: string[];
  addedAt?: string;
  /** Optional local release date (`YYYY-MM-DD`) for Daily Coloring Pages */
  dailyDate?: string;
  sourceName?: string;
  author?: string;
  license?: string;
  licenseUrl?: string;
  sourceUrl?: string;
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
  dailyDate?: string;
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

/**
 * Optimizes vectorized `fill-rule="evenodd"` SVGs emitted by older versions of `vectorizeLineArt`
 * (`M ... l/q ... Z` with 0.1px decimals): recovers the exact simplified contour vertices from
 * each quadratic fillet's control point, drops sub-2px dust specks (`< minAreaPx`), applies
 * gentle closed-loop RDP simplification, and re-emits via `loopToSmoothSvgPath` using integer
 * coordinates, `h`/`v` shorthands, and flat-fillet collapse. Idempotent on already-optimized paths.
 */
export function optimizeVectorizedSvg(
  orig: string,
  options?: { simplifyEpsilon?: number; minAreaPx?: number },
): string {
  if (!orig.includes('fill-rule="evenodd"')) return orig;
  const vbMatch = orig.match(/viewBox="([^"]+)"/);
  if (!vbMatch) return orig;
  const vb = vbMatch[1]
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  if (vb.length !== 4 || !vb.every(Number.isFinite) || vb[0] !== 0 || vb[1] !== 0) {
    return orig;
  }
  const maxW = vb[2];
  const maxH = vb[3];
  if (Math.max(maxW, maxH) < 300) return orig;

  const pathMatches = [...orig.matchAll(/<path\b[^>]*\bd="([^"]+)"[^>]*\/?>/g)];
  if (pathMatches.length !== 1) return orig;
  const d = pathMatches[0][1];
  // Only re-emit legacy l/q vectorized paths (idempotent: already-optimized paths use h/v or ints)
  if (!d.includes('q') || /[HhVvCcSsTtAa]/.test(d) || !/\.\d/.test(d)) {
    return orig;
  }

  const tokens = d.match(/[MmLlQqZz]|-?(?:\d+\.?\d*|\.\d+)/g);
  if (!tokens || tokens.length === 0) return orig;

  const polys: Array<Array<{ x: number; y: number }>> = [];
  let cur: Array<{ x: number; y: number }> = [];
  let x = 0;
  let y = 0;
  let cmd = '';
  let i = 0;
  while (i < tokens.length) {
    const tok = tokens[i];
    if (/^[A-Za-z]$/.test(tok)) {
      cmd = tok;
      i++;
      if (cmd === 'Z' || cmd === 'z') {
        if (cur.length >= 3) polys.push(cur);
        cur = [];
        continue;
      }
    }
    if (cmd === 'M') {
      if (i + 2 > tokens.length) return orig;
      x = Number(tokens[i++]);
      y = Number(tokens[i++]);
      cmd = 'L';
    } else if (cmd === 'l') {
      if (i + 2 > tokens.length) return orig;
      x += Number(tokens[i++]);
      y += Number(tokens[i++]);
    } else if (cmd === 'q') {
      if (i + 4 > tokens.length) return orig;
      const dx1 = Number(tokens[i++]);
      const dy1 = Number(tokens[i++]);
      const dx = Number(tokens[i++]);
      const dy = Number(tokens[i++]);
      cur.push({ x: x + dx1, y: y + dy1 });
      x += dx;
      y += dy;
    } else {
      return orig;
    }
  }
  if (polys.length === 0) return orig;

  const simplifyEpsilon = options?.simplifyEpsilon ?? 1.0;
  const minAreaPx = options?.minAreaPx ?? DEFAULT_MIN_AREA_PX;
  const subpaths: string[] = [];
  for (const poly of polys) {
    if (polygonAreaAbs(poly) < minAreaPx) continue;
    const simplified = simplifyClosedLoop(poly, simplifyEpsilon);
    if (simplified.length < 3) continue;
    const emitted = loopToSmoothSvgPath(simplified, maxW, maxH);
    if (emitted) subpaths.push(emitted);
  }
  if (subpaths.length === 0) return orig;

  const newD = subpaths.join('');
  const updated = orig.replace(`d="${d}"`, `d="${newD}"`);
  return updated.length < orig.length ? updated : orig;
}

/**
 * Losslessly optimizes an existing SVG (e.g. Inkscape / Illustrator exports) without re-vectorizing:
 *   - Strips XML declarations, comments, `<metadata>`, `<sodipodi:namedview>`, empty `<defs/>`,
 *     and editor-only `inkscape:*` / `sodipodi:*` attributes.
 *   - Rounds path `d="..."` coordinates to scale-appropriate precision (0-3 decimals) with an exact
 *     dual-cursor tracker so relative commands (`c`, `s`, `q`, `t`, `l`, `h`, `v`) accumulate
 *     ZERO rounding drift across long paths.
 *   - Collapses redundant repeated path command letters, axis-aligned `l` -> `h`/`v`, and whitespace.
 */
export function optimizeSvgLossless(orig: string): string {
  const vbMatch = orig.match(/viewBox="([^"]+)"/);
  let minDim = 1000;
  if (vbMatch) {
    const nums = vbMatch[1]
      .trim()
      .split(/[\s,]+/)
      .map(Number)
      .filter(Number.isFinite);
    if (nums.length === 4) {
      minDim = Math.min(Math.abs(nums[2]), Math.abs(nums[3]));
    }
  }
  const hasScaleOrMatrix = /\b(?:scale|matrix)\s*\(/.test(orig);
  const decimals = hasScaleOrMatrix
    ? 2
    : minDim >= 600
      ? 0
      : minDim >= 300
        ? 1
        : minDim >= 50
          ? 2
          : 3;
  const factor = Math.pow(10, decimals);
  const roundTo = (v: number): number => {
    const r = Math.round(v * factor) / factor;
    return Object.is(r, -0) ? 0 : r;
  };
  const fmtNum = (n: number): string => {
    const r = roundTo(n);
    if (r === 0) return '0';
    if (Number.isInteger(r)) return String(r);
    let s = r.toFixed(decimals).replace(/0+$/, '').replace(/\.$/, '');
    if (s.startsWith('0.')) s = s.slice(1);
    else if (s.startsWith('-0.')) s = '-' + s.slice(2);
    return s;
  };

  let out = orig
    .replace(/<\?xml[\s\S]*?\?>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<metadata[\s\S]*?<\/metadata>/gi, '')
    .replace(/<sodipodi:namedview[\s\S]*?(?:\/>|<\/sodipodi:namedview>)/gi, '')
    .replace(/<defs\s*\/>/g, '')
    .replace(/<defs\s*><\/defs>/g, '')
    .replace(
      /\s+(?:xmlns:(?:dc|cc|rdf|svg|sodipodi|inkscape)|inkscape:[a-zA-Z0-9_-]+|sodipodi:[a-zA-Z0-9_-]+)="[^"]*"/g,
      '',
    );

  // Param counts per SVG path command
  const ARITY: Record<string, number> = {
    M: 2,
    m: 2,
    L: 2,
    l: 2,
    H: 1,
    h: 1,
    V: 1,
    v: 1,
    C: 6,
    c: 6,
    S: 4,
    s: 4,
    Q: 4,
    q: 4,
    T: 2,
    t: 2,
    Z: 0,
    z: 0,
  };

  out = out.replace(/\bd="([^"]+)"/g, (_m, d: string) => {
    if (/[Aa]/.test(d)) {
      return `d="${d.replace(/\s+/g, ' ').trim()}"`;
    }
    const tokens = d.match(/[MmLlHhVvCcSsQqTtZz]|-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/gi);
    if (!tokens || tokens.length === 0) return _m;

    let res = '';
    let idx = 0;
    let cmd = '';
    let emittedCmd = '';
    let ex = 0;
    let ey = 0;
    let sx = 0;
    let sy = 0;
    let qx = 0;
    let qy = 0;
    let sqx = 0;
    let sqy = 0;

    let lastNumHadDecimal = false;
    const pushNum = (val: number, forceNoLeadingSpace: boolean) => {
      const s = fmtNum(val);
      const c0 = s.charCodeAt(0);
      if (!forceNoLeadingSpace && c0 !== 45 && !(c0 === 46 && lastNumHadDecimal)) {
        res += ' ';
      }
      res += s;
      lastNumHadDecimal = s.includes('.');
    };

    while (idx < tokens.length) {
      const tok = tokens[idx];
      if (/^[A-Za-z]$/.test(tok)) {
        cmd = tok;
        idx++;
        if (cmd === 'Z' || cmd === 'z') {
          res += cmd;
          emittedCmd = cmd;
          ex = sx;
          ey = sy;
          qx = sqx;
          qy = sqy;
          continue;
        }
      } else if (!cmd) {
        return _m;
      }

      const arity = ARITY[cmd];
      if (arity === undefined || arity === 0 || idx + arity > tokens.length) {
        return _m;
      }

      const args: number[] = [];
      for (let k = 0; k < arity; k++) {
        const num = Number(tokens[idx + k]);
        if (!Number.isFinite(num)) return _m;
        args.push(num);
      }
      idx += arity;

      const isRel = cmd === cmd.toLowerCase();
      const outArgs: number[] = [];

      if (cmd === 'H' || cmd === 'h') {
        const nextEx = isRel ? ex + args[0] : args[0];
        const nextQx = roundTo(nextEx);
        outArgs.push(isRel ? roundTo(nextQx - qx) : nextQx);
        ex = nextEx;
        qx = nextQx;
      } else if (cmd === 'V' || cmd === 'v') {
        const nextEy = isRel ? ey + args[0] : args[0];
        const nextQy = roundTo(nextEy);
        outArgs.push(isRel ? roundTo(nextQy - qy) : nextQy);
        ey = nextEy;
        qy = nextQy;
      } else {
        // Control points (all pairs before the final endpoint pair)
        for (let k = 0; k < arity - 2; k += 2) {
          const cx = isRel ? ex + args[k] : args[k];
          const cy = isRel ? ey + args[k + 1] : args[k + 1];
          const rcx = roundTo(cx);
          const rcy = roundTo(cy);
          outArgs.push(isRel ? roundTo(rcx - qx) : rcx, isRel ? roundTo(rcy - qy) : rcy);
        }
        const nextEx = isRel ? ex + args[arity - 2] : args[arity - 2];
        const nextEy = isRel ? ey + args[arity - 1] : args[arity - 1];
        const nextQx = roundTo(nextEx);
        const nextQy = roundTo(nextEy);
        outArgs.push(isRel ? roundTo(nextQx - qx) : nextQx, isRel ? roundTo(nextQy - qy) : nextQy);
        ex = nextEx;
        ey = nextEy;
        qx = nextQx;
        qy = nextQy;
        if (cmd === 'M' || cmd === 'm') {
          sx = ex;
          sy = ey;
          sqx = qx;
          sqy = qy;
        }
      }

      let emitCmd = cmd;
      let emitArgs = outArgs;
      if (cmd === 'l' && outArgs.length === 2) {
        if (outArgs[0] === 0 && outArgs[1] === 0) {
          continue;
        }
        if (outArgs[1] === 0) {
          emitCmd = 'h';
          emitArgs = [outArgs[0]];
        } else if (outArgs[0] === 0) {
          emitCmd = 'v';
          emitArgs = [outArgs[1]];
        }
      } else if ((cmd === 'h' || cmd === 'v') && outArgs[0] === 0) {
        continue;
      }

      const needCmdLetter = emitCmd !== emittedCmd || emitCmd === 'M' || emitCmd === 'm';
      if (needCmdLetter) {
        res += emitCmd;
        emittedCmd = emitCmd;
        lastNumHadDecimal = false;
      }
      for (let k = 0; k < emitArgs.length; k++) {
        pushNum(emitArgs[k], needCmdLetter && k === 0);
      }

      // Per SVG spec, subsequent coordinate pairs after M/m are implicit L/l
      if (cmd === 'M') cmd = 'L';
      else if (cmd === 'm') cmd = 'l';
    }

    return `d="${res}"`;
  });

  out = out
    .replace(/\s*\n\s*/g, ' ')
    .replace(/>\s+</g, '><')
    .replace(/\s{2,}/g, ' ')
    .trim();

  return out.length < orig.length ? out : orig;
}

function runOptimizeMode(fileArgs: string[], minSavingsBytes: number): void {
  let beforeRaw = 0;
  let afterRaw = 0;
  let beforeGz = 0;
  let afterGz = 0;
  let changed = 0;

  for (const filePath of fileArgs) {
    const absPath = path.resolve(filePath);
    const orig = fs.readFileSync(absPath, 'utf8');
    const origBuf = Buffer.from(orig, 'utf8');
    const vecOpt = optimizeVectorizedSvg(orig);
    const next = vecOpt !== orig ? vecOpt : optimizeSvgLossless(orig);
    const nextBuf = Buffer.from(next, 'utf8');
    const origGz = zlib.gzipSync(origBuf).length;
    beforeRaw += origBuf.length;
    beforeGz += origGz;

    if (origBuf.length - nextBuf.length >= minSavingsBytes) {
      fs.writeFileSync(absPath, nextBuf);
      afterRaw += nextBuf.length;
      afterGz += zlib.gzipSync(nextBuf).length;
      changed++;
    } else {
      afterRaw += origBuf.length;
      afterGz += origGz;
    }
  }

  console.log(
    `Optimized ${changed}/${fileArgs.length} SVGs (min savings ${minSavingsBytes}B) | raw: ${(beforeRaw / 1048576).toFixed(2)} MB -> ${(afterRaw / 1048576).toFixed(2)} MB | gzip: ${(beforeGz / 1048576).toFixed(2)} MB -> ${(afterGz / 1048576).toFixed(2)} MB`,
  );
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
  options: { overwrite: boolean; maxDim: number; epsilon: number; allowDense: boolean },
): void {
  const specs: ImportSheetSpec[] = JSON.parse(fs.readFileSync(path.resolve(manifestPath), 'utf8'));
  if (!Array.isArray(specs) || specs.length === 0) {
    throw new Error('Manifest must be a non-empty JSON array');
  }

  const existing: CatalogSheet[] = JSON.parse(fs.readFileSync(SHEETS_JSON_PATH, 'utf8'));
  const existingById = new Map(existing.map((s) => [s.id, s]));
  const existingDailyDates = new Map<string, string>();
  for (const s of existing) {
    if (s.dailyDate) existingDailyDates.set(s.dailyDate, s.id);
  }
  const seenInBatch = new Set<string>();
  const seenDailyDatesInBatch = new Set<string>();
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
    if (s.dailyDate !== undefined) {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s.dailyDate);
      if (!m) {
        throw new Error(`Invalid dailyDate "${s.dailyDate}" for "${s.id}" (expected YYYY-MM-DD)`);
      }
      const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
      if (
        dt.getUTCFullYear() !== Number(m[1]) ||
        dt.getUTCMonth() !== Number(m[2]) - 1 ||
        dt.getUTCDate() !== Number(m[3])
      ) {
        throw new Error(`Non-existent calendar dailyDate "${s.dailyDate}" for "${s.id}"`);
      }
      if (seenDailyDatesInBatch.has(s.dailyDate)) {
        throw new Error(`Duplicate dailyDate "${s.dailyDate}" in manifest for "${s.id}"`);
      }
      seenDailyDatesInBatch.add(s.dailyDate);
      const conflictId = existingDailyDates.get(s.dailyDate);
      if (conflictId && conflictId !== s.id) {
        throw new Error(
          `dailyDate "${s.dailyDate}" for "${s.id}" conflicts with existing sheet "${conflictId}"`,
        );
      }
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
    const density = measureRgbaInkDensity(pixels, width, height);
    if (!density.passed && !options.allowDense && s.dailyDate) {
      throw new Error(
        `Rejected "${s.id}" (${s.dailyDate}) due to overly dense/solid black ink ` +
          `(ink=${density.inkPct}%, maxLocalDensity=${density.maxDensePct}%, denseWindows=${density.denseWindows}; ` +
          `limits: ink<${MAX_TOTAL_INK_PCT}%, maxLocalDensity<${MAX_LOCAL_DENSITY_PCT}%, denseWindows<${MAX_DENSE_WINDOWS}). ` +
          `Regenerate with open, un-clumped line art (or pass --allow-dense to override).`,
      );
    }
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
      addedAt: s.addedAt ?? s.dailyDate ?? todayIso,
      ...(s.dailyDate ? { dailyDate: s.dailyDate } : {}),
      sourceName: s.sourceName ?? 'colormesomething.com Original',
      author: s.author ?? 'Color Me Something',
      license: s.license ?? 'CC0-1.0',
      licenseUrl: s.licenseUrl ?? 'https://creativecommons.org/publicdomain/zero/1.0/',
      sourceUrl: s.sourceUrl ?? `https://colormesomething.com/sheets/${s.id}.svg`,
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
  const importedIdsArg = importedEntries.map((s) => s.id).join(',');
  try {
    execFileSync(
      process.execPath,
      [path.join(REPO_ROOT, 'scripts', 'prepare-region-maps.mjs'), `--ids=${importedIdsArg}`],
      { stdio: 'inherit' },
    );
  } catch (err) {
    console.warn('Warning: could not prepare numbered region guides for AI coloring:', err);
  }
  try {
    execFileSync(process.execPath, [path.join(REPO_ROOT, 'scripts', 'generate-sheet-thumbs.mjs')], {
      stdio: 'inherit',
    });
  } catch (err) {
    console.warn('Warning: could not refresh precomputed sheet thumbnails:', err);
  }
  console.log(
    `\nNext step for colored previews:\n` +
      `  1. Run scripts/color-sheets-workflow.py to generate semantic AI region plans for the ${importedEntries.length} new sheet(s)\n` +
      `  2. Run \`pnpm run generate:thumbs\` to render their AI-colored WebP previews\n` +
      `  3. Review, accept, or hand-edit them at http://localhost:5173/dev/colored`,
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

  if (args[0] === '--optimize') {
    let minSavingsBytes = 1024;
    const files: string[] = [];
    for (let i = 1; i < args.length; i++) {
      if (args[i] === '--min-savings-bytes' && args[i + 1]) {
        minSavingsBytes = Number(args[++i]);
      } else {
        files.push(args[i]);
      }
    }
    runOptimizeMode(files, minSavingsBytes);
    return;
  }

  let manifestPath = '';
  let overwrite = false;
  let allowDense = false;
  let maxDim = DEFAULT_MAX_DIM;
  let epsilon = DEFAULT_EPSILON;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--overwrite') {
      overwrite = true;
    } else if (arg === '--allow-dense') {
      allowDense = true;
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

  runImportMode(manifestPath, { overwrite, maxDim, epsilon, allowDense });
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedPath.endsWith(`${path.sep}import-sheets.ts`)) {
  main();
}
