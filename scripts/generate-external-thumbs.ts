/**
 * Precomputes local B&W + colored WebP thumbnails for external catalogs included in the
 * mobile and web app (Pastelki + Open Coloring Archive) so /pages loads 100% locally
 * without live raw.githubusercontent.com fetches or main-thread canvas rasterization.
 *
 * Usage:
 *   npx jiti scripts/generate-external-thumbs.ts [--force]
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadExternalCatalogs } from './fetch-catalogs.mjs';
import { convertColoredSvgToLineArt, parseSvgAspectRatio } from '../src/lib/svgLineArt';
import { resolveFallbackCuratedPalette } from '../src/lib/coloringPalettes';
import { colorizeLineArtBuffer } from '../src/lib/coloredPreviewCorner';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const THUMBS_DIR = path.join(ROOT, 'public', 'sheet-thumbs');
const COLORED_THUMBS_DIR = path.join(ROOT, 'public', 'sheet-thumbs-colored');
const SVG_CACHE_DIR = path.join(ROOT, '.cache', 'external-svgs');
const TMP_PROFILE_DIR = path.join(ROOT, '.cache', 'ext-thumb-gen-chrome');

const MAX_DIM = 240;
const WORK_SCALE = 2;
const WEBP_QUALITY = 0.72;
const CANVAS_PAD_FRAC = 0.03;
const FETCH_CONCURRENCY = 24;

interface ExternalSheetEntry {
  id: string;
  svgUrl: string;
  category: string;
  suggestedColors?: string[];
  kind: 'pastelki' | 'open-archive';
}

function findChromeBinary(): string {
  const candidates = [
    process.env.CHROME_BIN,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean) as string[];
  for (const bin of candidates) {
    if (fs.existsSync(bin)) return bin;
  }
  throw new Error('Could not find Chrome/Chromium binary.');
}

function normalizeSvgDimensions(svgText: string, maxDim: number): { svg: string; width: number; height: number } {
  const { w: rawW, h: rawH } = parseSvgAspectRatio(svgText);
  const safeW = rawW > 0 ? rawW : 100;
  const safeH = rawH > 0 ? rawH : 100;
  const scale = maxDim / Math.max(safeW, safeH);
  const width = Math.max(1, Math.round(safeW * scale));
  const height = Math.max(1, Math.round(safeH * scale));
  const svg = svgText.replace(/<svg\b([^>]*)>/i, (_m, attrs: string) => {
    const hasViewBox = /(?:^|\s)viewBox\s*=/i.test(attrs);
    const stripped = attrs
      .replace(/(^|\s)width\s*=\s*["'][^"']*["']/gi, '')
      .replace(/(^|\s)height\s*=\s*["'][^"']*["']/gi, '')
      .replace(/(^|\s)preserveAspectRatio\s*=\s*["'][^"']*["']/gi, '');
    const xmlnsAttr = /(?:^|\s)xmlns\s*=/i.test(stripped) ? '' : ' xmlns="http://www.w3.org/2000/svg"';
    const viewBoxAttr = hasViewBox ? '' : ` viewBox="0 0 ${safeW} ${safeH}"`;
    return `<svg${stripped}${xmlnsAttr}${viewBoxAttr} width="${width}" height="${height}" preserveAspectRatio="xMidYMid meet">`;
  });
  return { svg, width, height };
}

async function fetchWithRetry(url: string, retries = 3): Promise<string> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'ColorMeSomething-ThumbGen/1.0' } });
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      const text = await res.text();
      if (!/<svg\b/i.test(text)) throw new Error(`Not an SVG: ${url}`);
      return text;
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
    }
  }
  throw lastErr;
}

async function ensureCachedSvgs(entries: ExternalSheetEntry[]): Promise<Map<string, string>> {
  fs.mkdirSync(SVG_CACHE_DIR, { recursive: true });
  const svgMap = new Map<string, string>();
  const toFetch: ExternalSheetEntry[] = [];

  for (const e of entries) {
    const cacheFile = path.join(SVG_CACHE_DIR, `${e.id}.svg`);
    if (fs.existsSync(cacheFile)) {
      svgMap.set(e.id, fs.readFileSync(cacheFile, 'utf8'));
    } else {
      toFetch.push(e);
    }
  }

  if (toFetch.length > 0) {
    console.log(`Fetching ${toFetch.length} external SVGs (${svgMap.size} cached)...`);
    let idx = 0;
    let fetched = 0;
    let failed = 0;
    const workers = Array.from({ length: Math.min(FETCH_CONCURRENCY, toFetch.length) }, async () => {
      while (idx < toFetch.length) {
        const cur = toFetch[idx++];
        try {
          const text = await fetchWithRetry(cur.svgUrl);
          fs.writeFileSync(path.join(SVG_CACHE_DIR, `${cur.id}.svg`), text, 'utf8');
          svgMap.set(cur.id, text);
          fetched++;
        } catch (err) {
          failed++;
          console.error(`Failed fetching ${cur.id}:`, err instanceof Error ? err.message : err);
        }
      }
    });
    await Promise.all(workers);
    console.log(`Fetched ${fetched} SVGs${failed > 0 ? `, ${failed} failed` : ''}.`);
  }

  return svgMap;
}

interface PendingJob {
  id: string;
  kind: 'pastelki' | 'open-archive';
  bwSvg: string;
  colorSvg: string | null;
  width: number;
  height: number;
  suggestedColors: string[];
}

function buildHtmlHarness(jobsMeta: Array<{ id: string; kind: string; width: number; height: number; hasColorSvg: boolean; suggestedColors: string[] }>): string {
  const colorizeSrc = colorizeLineArtBuffer.toString();
  // Minimal standalone helpers referenced by colorizeLineArtBuffer
  return `<!doctype html>
<html>
<head><meta charset="utf-8"><title>External Thumb Gen</title></head>
<body>
<script>
const JOBS = ${JSON.stringify(jobsMeta)};
const MAX_DIM = ${MAX_DIM};
const WORK_SCALE = ${WORK_SCALE};
const WEBP_QUALITY = ${WEBP_QUALITY};
const CANVAS_PAD_FRAC = ${CANVAS_PAD_FRAC};

function loadImg(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = (e) => reject(new Error('Image load failed: ' + url));
    img.src = url;
  });
}

function canvasToWebpBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob && blob.size > 0) resolve(blob);
      else reject(new Error('toBlob returned empty'));
    }, 'image/webp', WEBP_QUALITY);
  });
}

function renderSvgToCanvas(img, outW, outH) {
  const workW = outW * WORK_SCALE;
  const workH = outH * WORK_SCALE;
  const pad = Math.round(Math.min(workW, workH) * CANVAS_PAD_FRAC);
  const work = document.createElement('canvas');
  work.width = workW;
  work.height = workH;
  const wctx = work.getContext('2d', { willReadFrequently: true });
  wctx.fillStyle = '#ffffff';
  wctx.fillRect(0, 0, workW, workH);
  wctx.imageSmoothingEnabled = true;
  wctx.imageSmoothingQuality = 'high';
  wctx.drawImage(img, pad, pad, Math.max(1, workW - pad * 2), Math.max(1, workH - pad * 2));
  return work;
}

function downscaleCanvas(src, outW, outH) {
  const out = document.createElement('canvas');
  out.width = outW;
  out.height = outH;
  const ctx = out.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, outW, outH);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, outW, outH);
  return out;
}

async function processJob(job) {
  const bwImg = await loadImg('/svg-bw/' + encodeURIComponent(job.id) + '.svg');
  const bwWork = renderSvgToCanvas(bwImg, job.width, job.height);
  const bwOut = downscaleCanvas(bwWork, job.width, job.height);
  const bwBlob = await canvasToWebpBlob(bwOut);
  bwOut.width = 0; bwOut.height = 0;

  let colorBlob;
  if (job.hasColorSvg) {
    const colorImg = await loadImg('/svg-color/' + encodeURIComponent(job.id) + '.svg');
    const colorWork = renderSvgToCanvas(colorImg, job.width, job.height);
    const colorOut = downscaleCanvas(colorWork, job.width, job.height);
    colorBlob = await canvasToWebpBlob(colorOut);
    colorWork.width = 0; colorWork.height = 0;
    colorOut.width = 0; colorOut.height = 0;
  } else {
    // Send raw RGBA to server for exact Node-side colorizeLineArtBuffer or return bwWork
    const wctx = bwWork.getContext('2d', { willReadFrequently: true });
    const imgData = wctx.getImageData(0, 0, bwWork.width, bwWork.height);
    const resp = await fetch('/colorize/' + encodeURIComponent(job.id) + '?w=' + bwWork.width + '&h=' + bwWork.height, {
      method: 'POST',
      body: imgData.data.buffer,
    });
    const coloredBuf = await resp.arrayBuffer();
    const coloredData = new ImageData(new Uint8ClampedArray(coloredBuf), bwWork.width, bwWork.height);
    wctx.putImageData(coloredData, 0, 0);
    const colorOut = downscaleCanvas(bwWork, job.width, job.height);
    colorBlob = await canvasToWebpBlob(colorOut);
    colorOut.width = 0; colorOut.height = 0;
  }
  bwWork.width = 0; bwWork.height = 0;

  await Promise.all([
    fetch('/upload/bw/' + encodeURIComponent(job.id), { method: 'POST', body: bwBlob }),
    fetch('/upload/color/' + encodeURIComponent(job.id), { method: 'POST', body: colorBlob }),
  ]);
}

(async () => {
  let errCount = 0;
  let nextIdx = 0;
  const CONCURRENCY = 8;
  const workers = Array.from({ length: Math.min(CONCURRENCY, JOBS.length) }, async () => {
    while (nextIdx < JOBS.length) {
      const job = JOBS[nextIdx++];
      try {
        await processJob(job);
      } catch (err) {
        errCount++;
        await fetch('/log?msg=' + encodeURIComponent(job.id + ': ' + (err && err.message ? err.message : String(err))), { method: 'POST' });
      }
    }
  });
  await Promise.all(workers);
  await fetch('/done?err=' + errCount, { method: 'POST' });
})().catch((err) => {
  fetch('/error?msg=' + encodeURIComponent(String(err)), { method: 'POST' });
});
</script>
</body>
</html>`;
}

async function main() {
  const force = process.argv.includes('--force');
  fs.mkdirSync(THUMBS_DIR, { recursive: true });
  fs.mkdirSync(COLORED_THUMBS_DIR, { recursive: true });

  const catalogs = await loadExternalCatalogs({ includePokemon: false });
  const allEntries: ExternalSheetEntry[] = [
    ...catalogs.openArchiveSheets.map((s: any) => ({
      id: s.id as string,
      svgUrl: s.svgUrl as string,
      category: s.category as string,
      suggestedColors: s.suggestedColors as string[] | undefined,
      kind: 'open-archive' as const,
    })),
    ...catalogs.pastelkiSheets.map((s: any) => ({
      id: s.id as string,
      svgUrl: s.svgUrl as string,
      category: s.category as string,
      suggestedColors: s.suggestedColors as string[] | undefined,
      kind: 'pastelki' as const,
    })),
  ];

  const validExternalIds = new Set(allEntries.map((e) => e.id));
  // Prune any retired pastelki-* or open-archive-* webps no longer in catalogs
  for (const dir of [THUMBS_DIR, COLORED_THUMBS_DIR]) {
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith('.webp')) continue;
      if (!file.startsWith('pastelki-') && !file.startsWith('open-archive-')) continue;
      const id = file.slice(0, -'.webp'.length);
      if (!validExternalIds.has(id)) {
        fs.rmSync(path.join(dir, file), { force: true });
      }
    }
  }

  const pendingEntries = allEntries.filter((e) => {
    if (force) return true;
    const bwPath = path.join(THUMBS_DIR, `${e.id}.webp`);
    const colorPath = path.join(COLORED_THUMBS_DIR, `${e.id}.webp`);
    return !fs.existsSync(bwPath) || !fs.existsSync(colorPath);
  });

  if (pendingEntries.length === 0) {
    console.log(`All ${allEntries.length} external sheet thumbnails are up to date.`);
    return;
  }

  const svgMap = await ensureCachedSvgs(pendingEntries);
  const jobs = new Map<string, PendingJob>();
  const jobsMeta: Array<{ id: string; kind: string; width: number; height: number; hasColorSvg: boolean; suggestedColors: string[] }> = [];

  for (const entry of pendingEntries) {
    const rawSvg = svgMap.get(entry.id);
    if (!rawSvg) continue;

    const palette =
      entry.suggestedColors && entry.suggestedColors.length >= 3
        ? entry.suggestedColors
        : resolveFallbackCuratedPalette(entry.id, entry.category).colors;

    if (entry.kind === 'pastelki') {
      const converted = convertColoredSvgToLineArt(rawSvg);
      // Match viewBox padding applied by convertColoredSvgToLineArt (0 0 100 100 -> -10 -10 120 120)
      // so toggling between Colored and Outlines aligns pixel-for-pixel with zero size shift.
      const alignedRawSvg =
        /viewBox="-10 -10 120 120"/.test(converted.svg) && /viewBox="0 0 100 100"/.test(rawSvg)
          ? rawSvg.replace(/viewBox="0 0 100 100"/, 'viewBox="-10 -10 120 120"')
          : rawSvg;
      const normColor = normalizeSvgDimensions(alignedRawSvg, MAX_DIM * WORK_SCALE);
      const normBw = normalizeSvgDimensions(converted.svg, MAX_DIM * WORK_SCALE);
      const outW = Math.max(1, Math.round(normColor.width / WORK_SCALE));
      const outH = Math.max(1, Math.round(normColor.height / WORK_SCALE));
      jobs.set(entry.id, {
        id: entry.id,
        kind: entry.kind,
        bwSvg: normBw.svg,
        colorSvg: normColor.svg,
        width: outW,
        height: outH,
        suggestedColors: palette,
      });
      jobsMeta.push({
        id: entry.id,
        kind: entry.kind,
        width: outW,
        height: outH,
        hasColorSvg: true,
        suggestedColors: palette,
      });
    } else {
      const converted = convertColoredSvgToLineArt(rawSvg);
      const normBw = normalizeSvgDimensions(converted.converted ? converted.svg : rawSvg, MAX_DIM * WORK_SCALE);
      const normColor = converted.converted ? normalizeSvgDimensions(rawSvg, MAX_DIM * WORK_SCALE) : null;
      const outW = Math.max(1, Math.round(normBw.width / WORK_SCALE));
      const outH = Math.max(1, Math.round(normBw.height / WORK_SCALE));
      jobs.set(entry.id, {
        id: entry.id,
        kind: entry.kind,
        bwSvg: normBw.svg,
        colorSvg: normColor ? normColor.svg : null,
        width: outW,
        height: outH,
        suggestedColors: palette,
      });
      jobsMeta.push({
        id: entry.id,
        kind: entry.kind,
        width: outW,
        height: outH,
        hasColorSvg: Boolean(normColor),
        suggestedColors: palette,
      });
    }
  }

  console.log(`Rendering ${jobsMeta.length} external B&W + colored WebP thumbnail pairs...`);
  const html = buildHtmlHarness(jobsMeta);
  let writtenBw = 0;
  let writtenColor = 0;

  let doneResolve!: (v: { failed: number }) => void;
  let doneReject!: (e: Error) => void;
  const donePromise = new Promise<{ failed: number }>((res, rej) => {
    doneResolve = res;
    doneReject = rej;
  });

  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }
    if (req.method === 'GET' && url.pathname.startsWith('/svg-bw/')) {
      const id = decodeURIComponent(url.pathname.slice('/svg-bw/'.length).replace(/\.svg$/, ''));
      const job = jobs.get(id);
      if (!job) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'Content-Type': 'image/svg+xml; charset=utf-8' });
      res.end(job.bwSvg);
      return;
    }
    if (req.method === 'GET' && url.pathname.startsWith('/svg-color/')) {
      const id = decodeURIComponent(url.pathname.slice('/svg-color/'.length).replace(/\.svg$/, ''));
      const job = jobs.get(id);
      if (!job || !job.colorSvg) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'Content-Type': 'image/svg+xml; charset=utf-8' });
      res.end(job.colorSvg);
      return;
    }
    if (req.method === 'POST' && url.pathname.startsWith('/colorize/')) {
      const id = decodeURIComponent(url.pathname.slice('/colorize/'.length));
      const w = Number(url.searchParams.get('w') || '0');
      const h = Number(url.searchParams.get('h') || '0');
      const job = jobs.get(id);
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const raw = Buffer.concat(chunks);
        const rgba = new Uint8ClampedArray(raw.buffer, raw.byteOffset, raw.byteLength);
        const colored = colorizeLineArtBuffer(rgba, w, h, job?.suggestedColors, id);
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        res.end(Buffer.from(colored.buffer, colored.byteOffset, colored.byteLength));
      });
      return;
    }
    if (req.method === 'POST' && url.pathname.startsWith('/upload/')) {
      const rest = url.pathname.slice('/upload/'.length);
      const slash = rest.indexOf('/');
      const kind = rest.slice(0, slash);
      const id = decodeURIComponent(rest.slice(slash + 1));
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const buf = Buffer.concat(chunks);
        const dir = kind === 'bw' ? THUMBS_DIR : COLORED_THUMBS_DIR;
        fs.writeFileSync(path.join(dir, `${id}.webp`), buf);
        if (kind === 'bw') writtenBw++;
        else writtenColor++;
        res.writeHead(200);
        res.end('ok');
      });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/log') {
      console.warn('[chrome]', url.searchParams.get('msg'));
      res.writeHead(200);
      res.end('ok');
      return;
    }
    if (req.method === 'POST' && url.pathname === '/done') {
      const failed = Number(url.searchParams.get('err') || '0');
      res.writeHead(200);
      res.end('ok');
      doneResolve({ failed });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/error') {
      res.writeHead(200);
      res.end('ok');
      doneReject(new Error(url.searchParams.get('msg') || 'Unknown error'));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => resolve());
    server.on('error', reject);
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Failed to bind server');

  const chromeBin = findChromeBinary();
  fs.rmSync(TMP_PROFILE_DIR, { recursive: true, force: true });
  fs.mkdirSync(TMP_PROFILE_DIR, { recursive: true });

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
      `http://127.0.0.1:${addr.port}/`,
    ],
    { stdio: 'ignore' },
  );

  const chromeExited = new Promise<never>((_, reject) => {
    chrome.once('exit', (code, signal) => reject(new Error(`Chrome exited early (${code}/${signal})`)));
  });

  try {
    const res = await Promise.race([
      donePromise,
      chromeExited,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Timed out')), 240_000)),
    ]);
    console.log(
      `Generated ${writtenBw} B&W and ${writtenColor} colored external WebPs (${res.failed} failed).`,
    );
  } finally {
    chrome.kill('SIGTERM');
    await new Promise((r) => {
      if (chrome.exitCode !== null) return r(undefined);
      chrome.once('exit', () => r(undefined));
      setTimeout(() => r(undefined), 2000);
    });
    server.close();
    server.closeAllConnections?.();
    fs.rmSync(TMP_PROFILE_DIR, { recursive: true, force: true });
  }
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
