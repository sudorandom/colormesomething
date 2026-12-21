#!/usr/bin/env node
/**
 * Compiles source SVG coloring sheets from `assets/sheets/*.svg` into compact, deterministic
 * `CMS1`-framed zlib-deflated protobuf `SheetLayer` binaries in `public/sheets/<id>.pb`.
 *
 * Source `.svg` files stay in `assets/sheets/` (never shipped to clients); the app loads
 * precompiled `.pb` base sheets directly and reconstructs SVGs on demand when users download.
 */

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SOURCE_SVGS_DIR = path.join(ROOT, 'assets', 'sheets');
const OUT_PB_DIR = path.join(ROOT, 'public', 'sheets');
const CACHE_DIR = path.join(ROOT, '.cache', 'compile-sheets');
const TMP_PROFILE_DIR = path.join(CACHE_DIR, 'chrome-profile');
const WORKER_OUT_DIR = path.join(CACHE_DIR, 'bundle');
const WORKER_BUNDLE_PATH = path.join(WORKER_OUT_DIR, 'compile-sheets-worker.js');
const STATE_PATH = path.join(CACHE_DIR, 'compiler-version.json');

/** Bump whenever SheetLayer vectorization or encoding format changes. */
const COMPILER_VERSION = 5;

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

function readCompilerVersion() {
  if (!fs.existsSync(STATE_PATH)) return 0;
  try {
    const parsed = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
    return Number(parsed?.version) || 0;
  } catch {
    return 0;
  }
}

function writeCompilerVersion() {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  fs.writeFileSync(STATE_PATH, JSON.stringify({ version: COMPILER_VERSION }, null, 2) + '\n', 'utf8');
}

async function bundleBrowserWorker() {
  fs.mkdirSync(WORKER_OUT_DIR, { recursive: true });
  await build({
    root: ROOT,
    configFile: false,
    publicDir: false,
    logLevel: 'warn',
    define: {
      __INCLUDE_POKEMON__: 'true',
      __APP_VERSION__: '"compiler"',
    },
    plugins: [
      {
        name: 'stub-virtual-external-catalogs',
        resolveId(id) {
          if (id === 'virtual:external-catalogs') return '\0virtual:external-catalogs';
          return null;
        },
        load(id) {
          if (id === '\0virtual:external-catalogs') {
            return 'export const legacyCardSheets = []; export const openArchiveSheets = []; export const pastelkiSheets = []; export const pokemonSheets = [];';
          }
          return null;
        },
      },
    ],
    build: {
      outDir: WORKER_OUT_DIR,
      emptyOutDir: true,
      lib: {
        entry: path.join(ROOT, 'scripts', 'compile-sheets-browser.ts'),
        formats: ['es'],
        fileName: () => 'compile-sheets-worker.js',
      },
      rollupOptions: {
        output: {
          inlineDynamicImports: true,
        },
      },
    },
  });
}

function startLocalServer(pendingIds) {
  const workerCode = fs.readFileSync(WORKER_BUNDLE_PATH, 'utf8');
  let resolveDone;
  let rejectDone;
  const donePromise = new Promise((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });

  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');

    if (req.method === 'GET' && url.pathname === '/') {
      const html = `<!doctype html><html><head><meta charset="utf-8"></head><body>
<script>window.__PENDING_SHEETS__ = ${JSON.stringify(pendingIds)};</script>
<script type="module" src="/worker.js"></script>
</body></html>`;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/error') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const msg = Buffer.concat(chunks).toString('utf8');
        console.error('Browser worker error:', msg);
        res.writeHead(200);
        res.end('ok');
        rejectDone(new Error(msg));
      });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/worker.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      res.end(workerCode);
      return;
    }

    if (req.method === 'GET' && url.pathname.startsWith('/svg/')) {
      const filename = path.basename(decodeURIComponent(url.pathname.slice('/svg/'.length)));
      const svgPath = path.join(SOURCE_SVGS_DIR, filename);
      if (!fs.existsSync(svgPath)) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'image/svg+xml; charset=utf-8' });
      res.end(fs.readFileSync(svgPath));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/upload') {
      const id = path.basename(url.searchParams.get('id') || '');
      if (!id) {
        res.writeHead(400);
        res.end('Missing id');
        return;
      }
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        try {
          const buf = Buffer.concat(chunks);
          // Re-deflate CMS1 payload with zlib level 9 for smallest on-disk / app-bundle size
          const finalBuf =
            buf.length > 4 && buf.subarray(0, 4).toString('ascii') === 'CMS1'
              ? Buffer.concat([
                  buf.subarray(0, 4),
                  zlib.deflateSync(zlib.inflateSync(buf.subarray(4)), { level: 9 }),
                ])
              : buf;
          fs.writeFileSync(path.join(OUT_PB_DIR, `${id}.pb`), finalBuf);
          res.writeHead(200);
          res.end('ok');
        } catch (err) {
          res.writeHead(500);
          res.end(String(err));
        }
      });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/progress') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        try {
          const info = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          console.log(
            `Compiled ${info.done}/${info.total} sheets (${info.written} ok, ${info.failed} failed)...`,
          );
        } catch {
          // ignore
        }
        res.writeHead(200);
        res.end('ok');
      });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/done') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        try {
          const result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          res.writeHead(200);
          res.end('ok');
          resolveDone(result);
        } catch (err) {
          res.writeHead(500);
          res.end(String(err));
          rejectDone(err);
        }
      });
      return;
    }

    res.writeHead(404);
    res.end('Not found');
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port, donePromise });
    });
  });
}

export async function compileSheets({ force = false, sheetId = null, silent = false } = {}) {
  if (!fs.existsSync(SOURCE_SVGS_DIR)) {
    throw new Error(`Source SVG directory not found: ${SOURCE_SVGS_DIR}`);
  }
  fs.mkdirSync(OUT_PB_DIR, { recursive: true });

  const allSourceFiles = fs
    .readdirSync(SOURCE_SVGS_DIR)
    .filter((f) => f.toLowerCase().endsWith('.svg'))
    .sort();
  const validIds = new Set(allSourceFiles.map((f) => f.slice(0, -4)));

  // Remove stale .pb files not in assets/sheets/
  let pruned = 0;
  if (!sheetId) {
    for (const existing of fs.readdirSync(OUT_PB_DIR)) {
      if (existing.endsWith('.pb')) {
        const id = existing.slice(0, -3);
        if (!validIds.has(id)) {
          fs.rmSync(path.join(OUT_PB_DIR, existing), { force: true });
          pruned++;
        }
      }
    }
  }

  const versionMismatch = readCompilerVersion() !== COMPILER_VERSION;
  const targetIds = sheetId ? [sheetId] : [...validIds];
  const pending = [];

  for (const id of targetIds) {
    const svgPath = path.join(SOURCE_SVGS_DIR, `${id}.svg`);
    if (!fs.existsSync(svgPath)) {
      throw new Error(`Source SVG not found: ${svgPath}`);
    }
    const pbPath = path.join(OUT_PB_DIR, `${id}.pb`);
    if (force || versionMismatch || !fs.existsSync(pbPath)) {
      pending.push(id);
      continue;
    }
    const svgStat = fs.statSync(svgPath);
    const pbStat = fs.statSync(pbPath);
    if (pbStat.size === 0 || svgStat.mtimeMs > pbStat.mtimeMs) {
      pending.push(id);
    }
  }

  if (pending.length === 0) {
    if (!silent) {
      console.log(`All ${targetIds.length} protobuf base sheets are up to date (pruned ${pruned}).`);
    }
    return { total: targetIds.length, written: 0, failed: 0, pruned };
  }

  if (!silent) {
    console.log(`Compiling ${pending.length}/${targetIds.length} SVG sheets to protobuf (.pb)...`);
  }

  await bundleBrowserWorker();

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
    const timeoutMs = Math.max(60_000, pending.length * 1000);
    const result = await Promise.race([
      donePromise,
      chromeExited,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Timed out compiling sheets')), timeoutMs),
      ),
    ]);

    if (result.failed === 0 && !sheetId) {
      writeCompilerVersion();
    }
    if (!silent) {
      const mb = (result.totalBytes / (1024 * 1024)).toFixed(2);
      console.log(
        `Compiled ${result.written}/${pending.length} protobuf base sheets (${mb} MB written` +
          (result.failed > 0 ? `, ${result.failed} failed` : '') +
          (pruned > 0 ? `, pruned ${pruned}` : '') +
          ').',
      );
      if (result.errors?.length) {
        for (const e of result.errors.slice(0, 20)) {
          console.error(`  FAILED ${e.id}: ${e.error}`);
        }
      }
    }
    if (result.failed > 0) {
      throw new Error(`${result.failed} sheet(s) failed to compile`);
    }
    return { total: targetIds.length, ...result, pruned };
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
      // Ignore leftover lock files
    }
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const force = process.argv.includes('--force');
  const sheetIdx = process.argv.indexOf('--sheet');
  const sheetId = sheetIdx >= 0 ? process.argv[sheetIdx + 1] : null;
  compileSheets({ force, sheetId })
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
