#!/usr/bin/env node
/**
 * Cross-Browser Determinism Verification Suite (Chromium/Chrome vs Firefox)
 *
 * Launches real headless Chromium/Chrome and headless Firefox against a local Vite server
 * and asserts coordinate, boundaryMask, flood-fill, brush, worker-parity, and fixture replay
 * determinism across:
 *   1. Representative non-square, ultra-thin, large (>262KB Blob), and physical-unit catalog SVGs
 *   2. Synthetic edge-case SVGs (missing viewBox, root stroke-width, % dims, fractional viewBox)
 *   3. All 16 stroke brush renderers + main-thread vs OffscreenCanvas worker parity
 *   4. Real embedded PNG fixtures in testdata/
 *
 * Usage:
 *   pnpm run test:xbrowser
 *   CHROME_BIN=... FIREFOX_BIN=... node scripts/verify-cross-browser-determinism.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TESTDATA_DIR = path.join(ROOT, 'testdata');
const SHEETS_DIR = path.join(ROOT, 'public', 'sheets');

const CATALOG_SHEETS = [
  { id: 'nps-ancient-stromatolite-reef', minIoU: 0.99 },
  { id: 'nps-giant-orthocone-squid', minIoU: 0.99 },
  { id: 'coco-train', minIoU: 0.99 },
  { id: 'coco-feather', minIoU: 0.99 },
  { id: 'shapes-op-art-spiral', minIoU: 0.99 },
  { id: 'color-me-something-logo', minIoU: 0.985 },
  { id: 'mythical-classic-dragon', minIoU: 0.98 },
  { id: 'nature-paisley-bouquet', minIoU: 0.98 },
  { id: 'mythical-hamsa-talisman', minIoU: 0.985 },
  { id: 'everyday-fineline-amsterdam-canal', minIoU: 0.985 },
  { id: 'people-greenhouse-botanist', minIoU: 0.975 },
].filter((s) => fs.existsSync(path.join(SHEETS_DIR, `${s.id}.pb`)));

const FIXTURES = [
  { file: 'stress-obsessive-fills-500.png', maxMae: 0.1, maxBigDiffPct: 0.25 },
  { file: 'stress-obsessive-dynamic-fills-1000.png', maxMae: 0.1, maxBigDiffPct: 0.25 },
  { file: 'stress-new-brushes-showcase-all-16.png', maxMae: 1.5, maxBigDiffPct: 2.5 },
  { file: 'stress-smudge-matrix-all-tools.png', maxMae: 1.2, maxBigDiffPct: 2.0 },
].filter((f) => fs.existsSync(path.join(TESTDATA_DIR, f.file)));

function findExecutable(candidates) {
  for (const candidate of candidates) {
    if (!candidate) continue;
    if (path.isAbsolute(candidate)) {
      if (fs.existsSync(candidate)) return candidate;
      continue;
    }
    try {
      const resolved = execFileSync('which', [candidate], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      if (resolved && fs.existsSync(resolved)) return resolved;
    } catch {
      // Not on PATH
    }
  }
  return null;
}

function findPlaywrightBinary(kind) {
  const roots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright'),
    path.join(os.homedir(), '.cache', 'ms-playwright'),
  ].filter(Boolean);
  for (const dir of roots) {
    if (!fs.existsSync(dir)) continue;
    const entries = fs.readdirSync(dir).filter((e) => e.startsWith(`${kind}-`)).sort().reverse();
    for (const entry of entries) {
      const sub = path.join(dir, entry);
      const candidates =
        kind === 'chromium'
          ? [
              path.join(sub, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
              path.join(sub, 'chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
              path.join(sub, 'chrome-linux', 'chrome'),
              path.join(sub, 'chrome-linux64', 'chrome'),
            ]
          : [
              path.join(sub, 'firefox', 'Nightly.app', 'Contents', 'MacOS', 'firefox'),
              path.join(sub, 'firefox', 'firefox'),
            ];
      for (const c of candidates) {
        if (fs.existsSync(c)) return c;
      }
    }
  }
  return null;
}

const CHROME_BIN =
  findExecutable([
    process.env.CHROME_BIN,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    'google-chrome',
    'google-chrome-stable',
    'chromium',
    'chromium-browser',
  ]) || findPlaywrightBinary('chromium');

const FIREFOX_BIN =
  findExecutable([
    process.env.FIREFOX_BIN,
    '/Applications/Firefox.app/Contents/MacOS/firefox',
    'firefox',
  ]) || findPlaywrightBinary('firefox');

if (!CHROME_BIN || !FIREFOX_BIN) {
  console.error('Cross-browser verification requires both Chromium/Chrome and Firefox.');
  console.error('Detected CHROME_BIN:', CHROME_BIN);
  console.error('Detected FIREFOX_BIN:', FIREFOX_BIN);
  process.exit(1);
}

const HARNESS_HTML = `<!doctype html>
<html>
<head><meta charset="utf-8" /></head>
<body>
<script>
window.addEventListener('error', (e) => {
  fetch('/__report', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ error: 'window.error: ' + e.message + ' (' + e.filename + ':' + e.lineno + ')' }),
  });
});
window.addEventListener('unhandledrejection', (e) => {
  fetch('/__report', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ error: 'unhandledrejection: ' + String((e.reason && e.reason.stack) || e.reason) }),
  });
});
</script>
<script type="module">
import { prepareLineArt, clearLineArtMemoryCache, resolveLineArtCacheSpec } from '/src/lib/lineArt.ts';
import { ArtworkEngine } from '/src/lib/artworkEngine.ts';
import { computeArtworkFillRegion } from '/src/lib/artworkOpPrimitives.ts';
import { extractArtworkFromPng } from '/src/lib/pngArtwork.ts';
import { createStrokeOp, createFillOp } from '/src/lib/storage.ts';
import { StrokeTool } from '/src/gen/coloring/v1/artwork_pb.ts';
import { ALL_CONCRETE_STROKE_TOOLS } from '/src/lib/brushes/runtimeRegistry.ts';

const SHEETS = ${JSON.stringify(CATALOG_SHEETS)};
const FIXTURES = ${JSON.stringify(FIXTURES)};

const SYNTHETIC_SVGS = [
  {
    id: 'synth-no-viewbox',
    minIoU: 0.99,
    svg: '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect x="20" y="20" width="360" height="260" fill="none" stroke="#18181B" stroke-width="6"/><circle cx="200" cy="150" r="70" fill="none" stroke="#18181B" stroke-width="6"/></svg>',
  },
  {
    id: 'synth-root-stroke-width',
    minIoU: 0.99,
    svg: '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300" viewBox="0 0 400 300" stroke-width="6" stroke="#18181B" fill="none"><rect x="24" y="24" width="352" height="252"/><line x1="200" y1="24" x2="200" y2="276"/></svg>',
  },
  {
    id: 'synth-percent-dims',
    minIoU: 0.99,
    svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 500" width="100%" height="100%"><rect x="40" y="40" width="720" height="420" fill="none" stroke="#18181B" stroke-width="8"/></svg>',
  },
  {
    id: 'synth-fractional-vb',
    minIoU: 0.99,
    svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="-10.5 5.25 600.5 400.25"><rect x="20" y="30" width="540" height="340" fill="none" stroke="#18181B" stroke-width="8"/></svg>',
  },
];

function packBitsetBase64(mask) {
  const bytes = new Uint8Array(Math.ceil(mask.length / 8));
  for (let i = 0; i < mask.length; i++) {
    if (mask[i]) bytes[i >>> 3] |= 1 << (i & 7);
  }
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function maskStats(mask, w, h) {
  let ones = 0, minX = w, minY = h, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (mask[row + x]) {
        ones++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  return { ones, bbox: [minX, minY, maxX, maxY] };
}

function sampleCompositedGrid(engine, lineArt, gridN = 64) {
  const c = document.createElement('canvas');
  c.width = lineArt.width;
  c.height = lineArt.height;
  const ctx = c.getContext('2d', { willReadFrequently: true, colorSpace: 'srgb' }) || c.getContext('2d', { willReadFrequently: true });
  engine.compositeForExport(ctx, { traceMode: false });
  const rgba = ctx.getImageData(0, 0, c.width, c.height).data;
  const out = new Array(gridN * gridN * 3);
  let k = 0;
  for (let gy = 0; gy < gridN; gy++) {
    const y = Math.min(c.height - 1, Math.floor(((gy + 0.5) / gridN) * c.height));
    for (let gx = 0; gx < gridN; gx++) {
      const x = Math.min(c.width - 1, Math.floor(((gx + 0.5) / gridN) * c.width));
      const off = (y * c.width + x) << 2;
      out[k++] = rgba[off];
      out[k++] = rgba[off + 1];
      out[k++] = rgba[off + 2];
    }
  }
  return out;
}

function sampleCanvasDiff(canvasA, canvasB) {
  const w = canvasA.width, h = canvasA.height;
  const a = canvasA.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
  const b = canvasB.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
  let diffPx = 0, maxCh = 0;
  for (let i = 0; i < a.length; i += 4) {
    const d = Math.max(
      Math.abs(a[i] - b[i]),
      Math.abs(a[i + 1] - b[i + 1]),
      Math.abs(a[i + 2] - b[i + 2]),
      Math.abs(a[i + 3] - b[i + 3]),
    );
    if (d > 0) diffPx++;
    if (d > maxCh) maxCh = d;
  }
  return { diffPx, maxCh, totalPx: w * h };
}

(async () => {
  try {
    clearLineArtMemoryCache();
    const sheetResults = [];
    const dummyCanvas = document.createElement('canvas');
    dummyCanvas.width = 4;
    dummyCanvas.height = 4;
    const dummyCtx = dummyCanvas.getContext('2d', { willReadFrequently: true });

    const allSheets = [
      ...SHEETS.map((s) => ({ id: s.id, minIoU: s.minIoU, source: { svgUrl: '/sheets/' + s.id + '.pb' } })),
      ...SYNTHETIC_SVGS.map((s) => ({ id: s.id, minIoU: s.minIoU, source: { inlineSvg: s.svg } })),
    ];

    for (const item of allSheets) {
      let art;
      try {
        art = await prepareLineArt('xb:' + item.id, item.source);
      } catch (e) {
        throw new Error('prepareLineArt failed on sheet ' + item.id + ': ' + (e && e.message || e));
      }
      const st = maskStats(art.boundaryMask, art.width, art.height);

      // 15x15 deterministic replay fill grid (with allowBoundaryEdgeSnap: true).
      // Record both the fill pixel count and whether the seed is safely >=2px inside an open region
      // (so blind grid points landing on top of thick black outlines are distinguished from true interior seeds).
      const gridN = 15;
      const fills = [];
      const interiorFlags = [];
      for (let gy = 1; gy <= gridN; gy++) {
        for (let gx = 1; gx <= gridN; gx++) {
          const px = (gx / (gridN + 1)) * art.width;
          const py = (gy / (gridN + 1)) * art.height;
          const sx = Math.floor(px);
          const sy = Math.floor(py);
          let isDeepInterior = true;
          for (let dy = -1; dy <= 1 && isDeepInterior; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              const nx = sx + dx;
              const ny = sy + dy;
              if (nx < 0 || nx >= art.width || ny < 0 || ny >= art.height || art.boundaryMask[ny * art.width + nx] !== 0) {
                isDeepInterior = false;
                break;
              }
            }
          }
          interiorFlags.push(isDeepInterior ? 1 : 0);
          const region = computeArtworkFillRegion(
            dummyCtx,
            art.width,
            art.height,
            px,
            py,
            '#7C3AED',
            false,
            false,
            art.boundaryMask,
            true,
          );
          if (!region) {
            fills.push(0);
          } else {
            let count = 0;
            for (let p = 3; p < region.data.length; p += 4) {
              if (region.data[p] > 0) count++;
            }
            fills.push(count);
          }
        }
      }

      sheetResults.push({
        id: item.id,
        minIoU: item.minIoU,
        width: art.width,
        height: art.height,
        ones: st.ones,
        bbox: st.bbox,
        maskB64: packBitsetBase64(art.boundaryMask),
        fills,
        interiorFlags,
      });
    }

    // All 16 brushes + main-thread vs worker parity (intentionally omitting maskKey to verify H2)
    const brushSvg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400" viewBox="0 0 600 400">' +
      '<rect x="16" y="16" width="568" height="368" fill="none" stroke="#18181B" stroke-width="6"/>' +
      '<line x1="300" y1="16" x2="300" y2="384" stroke="#18181B" stroke-width="6"/>' +
      '</svg>';
    const brushLineArt = await prepareLineArt('xb:brushes', { inlineSvg: brushSvg });
    const brushResults = [];
    for (let tIdx = 0; tIdx < ALL_CONCRETE_STROKE_TOOLS.length; tIdx++) {
      const tool = ALL_CONCRETE_STROKE_TOOLS[tIdx];
      const baseFill = createFillOp({ x: 0.25, y: 0.5, color: '#FDE68A', opacity: 1 });
      const pts = [];
      for (let i = 0; i < 24; i++) {
        const u = i / 23;
        pts.push({
          x: 0.14 + u * 0.72,
          y: 0.35 + Math.sin(u * Math.PI * 2) * 0.18,
          pressure: 0.35 + 0.5 * Math.sin(u * Math.PI),
          tilt: 0.45,
          dtMs: i === 0 ? 0 : 16,
          twist: u * 180,
          azimuth: 0.65,
        });
      }
      const stroke = createStrokeOp({
        tool,
        color: '#2563EB',
        opacity: 0.85,
        size: 0.045,
        seed: 1337 + tIdx * 17,
        points: pts,
        clipToRegion: tool !== StrokeTool.ERASER,
      });
      const ops = [baseFill, stroke];

      const mainEngine = new ArtworkEngine(brushLineArt);
      mainEngine.renderUpTo(ops, ops.length, true, false);

      const workerEngine = new ArtworkEngine(brushLineArt);
      const handle = workerEngine.renderUpToAsync(ops, ops.length, {
        forceFull: true,
        captureCheckpoints: false,
      });
      await handle.promise;

      const workerDiff = sampleCanvasDiff(mainEngine.paintCanvas, workerEngine.paintCanvas);
      const grid = sampleCompositedGrid(mainEngine, brushLineArt, 48);
      brushResults.push({
        tool,
        workerDiff,
        grid,
      });
      mainEngine.dispose();
      workerEngine.dispose();
    }

    // Real testdata/*.png fixture replays
    const fixtureResults = [];
    for (const fx of FIXTURES) {
      const bytes = new Uint8Array(await (await fetch('/__testdata/' + fx.file)).arrayBuffer());
      const art = await extractArtworkFromPng(bytes);
      const spec = resolveLineArtCacheSpec({
        sheetId: art.sheetId,
        baseSheet: art.baseSheet,
        customSheetSvg: art.customSheetSvg || undefined,
        sheetSvgUrl: art.sheetId ? '/sheets/' + art.sheetId + '.pb' : undefined,
      });
      let lineArt;
      try {
        lineArt = await prepareLineArt('xb:fx:' + fx.file, spec.source);
      } catch (e) {
        throw new Error('prepareLineArt failed on fixture ' + fx.file + ' (sheetId=' + art.sheetId + ', hasBaseSheet=' + Boolean(art.baseSheet) + ', hasCustomSvg=' + Boolean(art.customSheetSvg) + '): ' + (e && e.message || e));
      }
      const engine = new ArtworkEngine(lineArt);
      const handle = engine.renderUpToAsync(art.operations, art.cursor, {
        forceFull: true,
        captureCheckpoints: false,
        maskKey: 'xb:fx:' + fx.file,
      });
      await handle.promise;
      const grid = sampleCompositedGrid(engine, lineArt, 64);
      fixtureResults.push({
        file: fx.file,
        maxMae: fx.maxMae,
        maxBigDiffPct: fx.maxBigDiffPct,
        width: lineArt.width,
        height: lineArt.height,
        grid,
      });
      engine.dispose();
    }

    await fetch('/__report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ua: navigator.userAgent,
        sheetResults,
        brushResults,
        fixtureResults,
      }),
    });
  } catch (err) {
    await fetch('/__report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: String((err && err.stack) || err) }),
    });
  }
})();
</script>
</body>
</html>`;

function decodeBitset(b64, len) {
  const buf = Buffer.from(b64, 'base64');
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = (buf[i >>> 3] >>> (i & 7)) & 1;
  }
  return out;
}

function compareGrids(a, b) {
  let absSum = 0;
  let maxCh = 0;
  let bigDiffPx = 0;
  const pxCount = a.length / 3;
  for (let i = 0; i < a.length; i += 3) {
    const dr = Math.abs(a[i] - b[i]);
    const dg = Math.abs(a[i + 1] - b[i + 1]);
    const db = Math.abs(a[i + 2] - b[i + 2]);
    absSum += dr + dg + db;
    const m = Math.max(dr, dg, db);
    if (m > maxCh) maxCh = m;
    if (m > 10) bigDiffPx++;
  }
  return {
    mae: absSum / a.length,
    maxCh,
    bigDiffPct: (bigDiffPx / pxCount) * 100,
  };
}

async function runBrowser(kind, binPath, port) {
  return new Promise((resolve, reject) => {
    const profDir = fs.mkdtempSync(path.join(os.tmpdir(), `cms-xb-${kind}-`));
    const url = `http://127.0.0.1:${port}/__xb.html?browser=${kind}`;
    const args =
      kind === 'firefox'
        ? ['-headless', '-no-remote', '-profile', profDir, url]
        : ['--headless=new', `--user-data-dir=${profDir}`, '--no-first-run', '--no-sandbox', '--disable-gpu-sandbox', url];

    const child = spawn(binPath, args, { stdio: 'ignore' });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      fs.rmSync(profDir, { recursive: true, force: true });
      reject(new Error(`${kind} timed out after 120s`));
    }, 120_000);

    pendingReports.set(kind, (payload) => {
      clearTimeout(timer);
      child.kill('SIGTERM');
      setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // already exited
        }
        fs.rmSync(profDir, { recursive: true, force: true });
      }, 300);
      if (payload.error) {
        reject(new Error(`${kind} error: ${payload.error}`));
      } else {
        resolve(payload);
      }
    });
  });
}

const pendingReports = new Map();

const server = await createServer({
  root: ROOT,
  server: { host: '127.0.0.1', port: 43000 + Math.floor(Math.random() * 10000), strictPort: false },
  logLevel: 'error',
  plugins: [
    {
      name: 'xbrowser-determinism-harness',
      configureServer(srv) {
        srv.middlewares.use(async (req, res, next) => {
          const parsed = new URL(req.url || '/', 'http://127.0.0.1');
          if (parsed.pathname === '/__xb.html') {
            const html = await srv.transformIndexHtml('/__xb.html', HARNESS_HTML);
            res.setHeader('Content-Type', 'text/html');
            res.end(html);
            return;
          }
          if (parsed.pathname.startsWith('/__testdata/')) {
            const name = path.basename(parsed.pathname);
            const full = path.join(TESTDATA_DIR, name);
            if (!fs.existsSync(full)) {
              res.statusCode = 404;
              res.end('Not found');
              return;
            }
            res.setHeader('Content-Type', 'image/png');
            fs.createReadStream(full).pipe(res);
            return;
          }
          if (parsed.pathname === '/__report' && req.method === 'POST') {
            let body = '';
            req.on('data', (chunk) => {
              body += chunk;
            });
            req.on('end', () => {
              res.end('ok');
              const payload = JSON.parse(body);
              const isFx = (payload.ua || '').includes('Firefox');
              const kind = isFx ? 'firefox' : 'chrome';
              const handler = pendingReports.get(kind) || [...pendingReports.values()][0];
              if (handler) {
                pendingReports.delete(kind);
                handler(payload);
              }
            });
            return;
          }
          next();
        });
      },
    },
  ],
});

await server.listen();
const port = server.httpServer.address().port;
console.log(`Cross-browser harness running on http://127.0.0.1:${port}`);
console.log(`  Chrome:  ${CHROME_BIN}`);
console.log(`  Firefox: ${FIREFOX_BIN}`);

let failures = [];
try {
  const [chrome, firefox] = await Promise.all([
    runBrowser('chrome', CHROME_BIN, port),
    runBrowser('firefox', FIREFOX_BIN, port),
  ]);

  console.log('\n[1/3] Sheet rasterization & 15x15 replay flood-fill parity:');
  for (let i = 0; i < chrome.sheetResults.length; i++) {
    const c = chrome.sheetResults[i];
    const f = firefox.sheetResults[i];
    if (c.width !== f.width || c.height !== f.height) {
      failures.push(`${c.id}: dimension mismatch chrome=${c.width}x${c.height} vs firefox=${f.width}x${f.height}`);
      continue;
    }
    if (c.ones === 0 || f.ones === 0) {
      failures.push(`${c.id}: blank boundaryMask detected (chrome=${c.ones}, firefox=${f.ones})`);
      continue;
    }
    const maxBboxDelta = Math.max(
      Math.abs(c.bbox[0] - f.bbox[0]),
      Math.abs(c.bbox[1] - f.bbox[1]),
      Math.abs(c.bbox[2] - f.bbox[2]),
      Math.abs(c.bbox[3] - f.bbox[3]),
    );
    const mc = decodeBitset(c.maskB64, c.width * c.height);
    const mf = decodeBitset(f.maskB64, f.width * f.height);
    let inter = 0;
    let union = 0;
    for (let p = 0; p < mc.length; p++) {
      if (mc[p] && mf[p]) inter++;
      if (mc[p] || mf[p]) union++;
    }
    const iou = union > 0 ? inter / union : 1;

    let droppedInterior = 0;
    let droppedEdge = 0;
    let leaked = 0;
    for (let s = 0; s < c.fills.length; s++) {
      const a = c.fills[s];
      const b = f.fills[s];
      const deepInterior = c.interiorFlags[s] === 1 || f.interiorFlags[s] === 1;
      if ((a === 0) !== (b === 0)) {
        if (deepInterior) droppedInterior++;
        else droppedEdge++;
      } else if (a > 0 && b > 0) {
        const ratio = Math.max(a, b) / Math.min(a, b);
        if (Math.abs(a - b) > 20 && ratio > 1.15) {
          if (deepInterior) leaked++;
        }
      }
    }

    const maxAllowedLeaks = c.id === 'people-greenhouse-botanist' ? 2 : 0;
    const ok =
      maxBboxDelta <= 1 &&
      iou >= c.minIoU &&
      droppedInterior === 0 &&
      droppedEdge <= 3 &&
      leaked <= maxAllowedLeaks;
    const status = ok ? 'PASS' : 'FAIL';
    console.log(
      `  ${status} ${c.id.padEnd(36)} ${c.width}x${c.height} bboxDelta=${maxBboxDelta} IoU=${iou.toFixed(4)} dropped=${droppedInterior}(edge=${droppedEdge}) leaked=${leaked}`,
    );
    if (!ok) {
      failures.push(
        `${c.id}: bboxDelta=${maxBboxDelta} (<=1), IoU=${iou.toFixed(4)} (>=${c.minIoU}), droppedInterior=${droppedInterior}, droppedEdge=${droppedEdge}, leaked=${leaked}`,
      );
    }
  }

  console.log('\n[2/3] All 16 brushes (Chrome vs Firefox + main-thread vs worker parity):');
  for (let i = 0; i < chrome.brushResults.length; i++) {
    const c = chrome.brushResults[i];
    const f = firefox.brushResults[i];
    const cmp = compareGrids(c.grid, f.grid);
    const workerOk = c.workerDiff.maxCh <= 1 && f.workerDiff.maxCh <= 1;
    const crossOk = c.tool === 12 ? cmp.maxCh === 0 : cmp.mae <= 1.2;
    const ok = workerOk && crossOk;
    console.log(
      `  ${ok ? 'PASS' : 'FAIL'} tool=${String(c.tool).padEnd(2)} workerDiff(C=${c.workerDiff.diffPx}/${c.workerDiff.maxCh}, F=${f.workerDiff.diffPx}/${f.workerDiff.maxCh}) xbrowserMAE=${cmp.mae.toFixed(3)} maxCh=${cmp.maxCh}`,
    );
    if (!ok) {
      failures.push(
        `brush tool=${c.tool}: workerDiff C=${c.workerDiff.maxCh} F=${f.workerDiff.maxCh}, xbrowser MAE=${cmp.mae.toFixed(3)} maxCh=${cmp.maxCh}`,
      );
    }
  }

  console.log('\n[3/3] Embedded PNG testdata fixture replay (Chrome vs Firefox):');
  for (let i = 0; i < chrome.fixtureResults.length; i++) {
    const c = chrome.fixtureResults[i];
    const f = firefox.fixtureResults[i];
    const cmp = compareGrids(c.grid, f.grid);
    const ok = cmp.mae <= c.maxMae && cmp.bigDiffPct <= c.maxBigDiffPct;
    console.log(
      `  ${ok ? 'PASS' : 'FAIL'} ${c.file.padEnd(42)} MAE=${cmp.mae.toFixed(3)} maxCh=${cmp.maxCh} bigDiff=${cmp.bigDiffPct.toFixed(2)}%`,
    );
    if (!ok) {
      failures.push(
        `fixture ${c.file}: MAE=${cmp.mae.toFixed(3)} (<=${c.maxMae}), bigDiff=${cmp.bigDiffPct.toFixed(2)}% (<=${c.maxBigDiffPct}%)`,
      );
    }
  }
} finally {
  await server.close();
}

if (failures.length > 0) {
  console.error('\nCross-browser determinism check FAILED:');
  for (const msg of failures) console.error('  -', msg);
  process.exit(1);
}
console.log('\nAll cross-browser determinism checks PASSED.');
