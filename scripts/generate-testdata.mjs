import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'testdata');
const TMP_DIR = path.join(ROOT, '.cache', 'testdata-gen');
const SKIP_RENDER = process.argv.includes('--skip-render');

fs.mkdirSync(OUT_DIR, { recursive: true });

// Deterministic Mulberry32 PRNG so regenerated testdata files are byte-reproducible
function createRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// CRC32 table for pure-Node PNG chunk assembly
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes, start = 0, end = bytes.length) {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, data) {
  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) chunk[4 + i] = type.charCodeAt(i);
  chunk.set(data, 8);
  view.setUint32(8 + data.length, crc32(chunk, 4, 8 + data.length), false);
  return chunk;
}

/**
 * Generates a real RGB PNG image (valid IHDR/IDAT/IEND) with a recognizable visual pattern
 * so each testdata file is distinguishable in Finder and My Book thumbnails.
 */
function createPatternPng(width, height, pixelFn) {
  const stride = 1 + width * 3;
  const raw = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const rowOff = y * stride;
    raw[rowOff] = 0; // filter type None
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixelFn(x, y, width, height);
      const pxOff = rowOff + 1 + x * 3;
      raw[pxOff] = r & 0xff;
      raw[pxOff + 1] = g & 0xff;
      raw[pxOff + 2] = b & 0xff;
    }
  }

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idatData = zlib.deflateSync(raw, { level: 6 });
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const chunks = [
    sig,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', new Uint8Array(idatData.buffer, idatData.byteOffset, idatData.byteLength)),
    makePngChunk('IEND', new Uint8Array(0)),
  ];

  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

function insertRawChunkBeforeIend(pngBytes, chunkType, chunkData) {
  const sigLen = 8;
  const view = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
  let offset = sigLen;
  const newChunk = makePngChunk(chunkType, chunkData);

  while (offset + 12 <= pngBytes.length) {
    const len = view.getUint32(offset, false);
    const type = String.fromCharCode(
      pngBytes[offset + 4],
      pngBytes[offset + 5],
      pngBytes[offset + 6],
      pngBytes[offset + 7],
    );
    if (type === 'IEND') {
      const before = pngBytes.subarray(0, offset);
      const after = pngBytes.subarray(offset);
      const out = new Uint8Array(before.length + newChunk.length + after.length);
      out.set(before, 0);
      out.set(newChunk, before.length);
      out.set(after, before.length + newChunk.length);
      return out;
    }
    offset += 12 + len;
  }
  throw new Error('Missing IEND chunk');
}

function buildTextChunkData(keyword, text) {
  const kwBytes = Buffer.from(keyword, 'latin1');
  const textBytes = Buffer.from(text, 'latin1');
  const data = new Uint8Array(kwBytes.length + 1 + textBytes.length);
  data.set(kwBytes, 0);
  data[kwBytes.length] = 0;
  data.set(textBytes, kwBytes.length + 1);
  return data;
}

function buildZtxtChunkData(keyword, payloadBytes) {
  const kwBytes = Buffer.from(keyword, 'latin1');
  const data = new Uint8Array(kwBytes.length + 2 + payloadBytes.length);
  data.set(kwBytes, 0);
  data[kwBytes.length] = 0;
  data[kwBytes.length + 1] = 0; // zlib/deflate compression method
  data.set(payloadBytes, kwBytes.length + 2);
  return data;
}

function hexToRgbTuple(hex) {
  const h = hex.replace('#', '');
  return [
    parseInt(h.slice(0, 2), 16),
    parseInt(h.slice(2, 4), 16),
    parseInt(h.slice(4, 6), 16),
  ];
}

function makeRadialBurstPng(size, paletteHex) {
  const colors = paletteHex.map(hexToRgbTuple);
  return createPatternPng(size, size, (x, y, w, h) => {
    const dx = x - w / 2;
    const dy = y - h / 2;
    const angle = Math.atan2(dy, dx) + Math.PI;
    const dist = Math.hypot(dx, dy);
    const ring = Math.floor(dist / 24);
    const wedge = Math.floor((angle / (Math.PI * 2)) * colors.length * 2);
    const c = colors[(wedge + ring) % colors.length];
    return c;
  });
}

function makeCheckerboardPng(size, paletteHex) {
  const colors = paletteHex.map(hexToRgbTuple);
  return createPatternPng(size, size, (x, y) => {
    const gx = Math.floor(x / 32);
    const gy = Math.floor(y / 32);
    if (x % 32 < 2 || y % 32 < 2) return [24, 24, 27];
    return colors[(gx * 3 + gy * 5) % colors.length];
  });
}

function makeSpiralRingsPng(size, paletteHex) {
  const colors = paletteHex.map(hexToRgbTuple);
  return createPatternPng(size, size, (x, y, w, h) => {
    const dx = x - w / 2;
    const dy = y - h / 2;
    const dist = Math.hypot(dx, dy);
    const angle = Math.atan2(dy, dx);
    const band = Math.floor(dist / 12 + (angle / Math.PI) * 3);
    const idx = ((band % colors.length) + colors.length) % colors.length;
    return colors[idx];
  });
}

function makeHazardStripePng(size, accentRgb = [245, 194, 17]) {
  return createPatternPng(size, size, (x, y, w, h) => {
    const border = x < 16 || y < 16 || x >= w - 16 || y >= h - 16;
    const stripe = Math.floor((x + y) / 22) % 2 === 0;
    if (border) return stripe ? accentRgb : [24, 24, 27];
    const diag = Math.floor((x - y + h) / 28) % 2 === 0;
    return diag ? [36, 36, 42] : accentRgb;
  });
}

function buildGridSvg(cols, rows, width = 800, height = 800) {
  const lines = [];
  const dx = width / cols;
  const dy = height / rows;
  for (let i = 0; i <= cols; i++) {
    const x = (i * dx).toFixed(2);
    lines.push(`<line x1="${x}" y1="0" x2="${x}" y2="${height}" />`);
  }
  for (let j = 0; j <= rows; j++) {
    const y = (j * dy).toFixed(2);
    lines.push(`<line x1="0" y1="${y}" x2="${width}" y2="${y}" />`);
  }
  // Add diagonals inside alternating cells for a stained-glass lattice feel
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if ((r + c) % 3 === 0) {
        const x0 = (c * dx).toFixed(2);
        const y0 = (r * dy).toFixed(2);
        const x1 = ((c + 1) * dx).toFixed(2);
        const y1 = ((r + 1) * dy).toFixed(2);
        lines.push(`<line x1="${x0}" y1="${y0}" x2="${x1}" y2="${y1}" />`);
      }
    }
  }
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<rect x="0" y="0" width="${width}" height="${height}" fill="#FFFFFF"/>`,
    `<g fill="none" stroke="#18181B" stroke-width="5" stroke-linecap="round">`,
    ...lines,
    '</g>',
    '</svg>',
  ].join('\n');
}

const PALETTE = [
  '#E63946',
  '#FF6B6B',
  '#F77F00',
  '#FCBF49',
  '#FFE14D',
  '#8AC926',
  '#2B9348',
  '#00A896',
  '#38BDF8',
  '#2563EB',
  '#4F46E5',
  '#9333EA',
  '#EC4899',
  '#F9A8D4',
  '#FDBA74',
];

const BASE_TIMESTAMP = 1765123200000n;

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
  return null;
}

class CDPClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve);
      this.ws.addEventListener('error', reject);
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });
  }
  async send(method, params = {}) {
    await this.ready;
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

async function launchChrome(chromeBin) {
  fs.mkdirSync(TMP_DIR, { recursive: true });
  const userDataDir = path.join(TMP_DIR, `.chrome-${Date.now()}`);
  fs.mkdirSync(userDataDir, { recursive: true });
  const proc = spawn(
    chromeBin,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      '--hide-scrollbars',
      'about:blank',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const wsUrl = await new Promise((resolve, reject) => {
    let stderr = '';
    const timer = setTimeout(() => reject(new Error(`Chrome startup timeout: ${stderr}`)), 15000);
    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      const match = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited early (${code}): ${stderr}`));
    });
  });
  const debugPort = wsUrl.match(/127\.0\.0\.1:(\d+)/)[1];
  const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
  const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
  return { proc, pageWsUrl: pageTarget.webSocketDebuggerUrl, userDataDir };
}

function replacePngPixelsPreservingArtworkChunk(renderedPngBytes, originalPngBytes, keyword) {
  // Extract the original squirrel-coloring-v1 zTXt or tEXt chunk verbatim so legacy tEXt format is preserved
  const view = new DataView(
    originalPngBytes.buffer,
    originalPngBytes.byteOffset,
    originalPngBytes.byteLength,
  );
  let offset = 8;
  let preservedType = null;
  let preservedData = null;

  while (offset + 12 <= originalPngBytes.length) {
    const len = view.getUint32(offset, false);
    const end = offset + 12 + len;
    const type = String.fromCharCode(
      originalPngBytes[offset + 4],
      originalPngBytes[offset + 5],
      originalPngBytes[offset + 6],
      originalPngBytes[offset + 7],
    );
    if (type === 'zTXt' || type === 'tEXt') {
      const dataStart = offset + 8;
      const dataEnd = dataStart + len;
      const nullIdx = originalPngBytes.indexOf(0, dataStart);
      if (nullIdx >= dataStart && nullIdx < dataEnd) {
        const kw = Buffer.from(originalPngBytes.subarray(dataStart, nullIdx)).toString('latin1');
        if (kw === keyword) {
          preservedType = type;
          preservedData = originalPngBytes.subarray(dataStart, dataEnd);
          break;
        }
      }
    }
    if (type === 'IEND') break;
    offset = end;
  }

  if (!preservedType || !preservedData) {
    throw new Error('Original PNG missing artwork chunk');
  }
  return insertRawChunkBeforeIend(renderedPngBytes, preservedType, preservedData);
}

async function renderStressPngsWithChrome(filenames, keyword) {
  const chromeBin = findChromeBinary();
  if (!chromeBin) {
    console.warn('Chrome binary not found; keeping placeholder PNG rasters.');
    return;
  }

  const server = await createServer({
    root: ROOT,
    server: { host: '127.0.0.1', port: 0, strictPort: false },
    logLevel: 'silent',
    plugins: [
      {
        name: 'testdata-renderer-middleware',
        configureServer(srv) {
          srv.middlewares.use(async (req, res, next) => {
            if (req.url === '/__testdata_runner.html') {
              res.statusCode = 200;
              res.setHeader('Content-Type', 'text/html; charset=utf-8');
              res.end(`<!doctype html>
<html><head><meta charset="utf-8" /></head>
<body>
<script type="module">
import { extractArtworkFromPng } from '/src/lib/pngArtwork.ts';
import { prepareLineArt } from '/src/lib/lineArt.ts';
import { ArtworkEngine } from '/src/lib/artworkEngine.ts';
import { isBlankSheetId } from '/src/types/sheets.ts';

window.__renderFixture = async (filename, maxDim = 600) => {
  const resp = await fetch('/__testdata_read/' + encodeURIComponent(filename));
  if (!resp.ok) throw new Error('Failed to fetch ' + filename);
  const bytes = new Uint8Array(await resp.arrayBuffer());
  const artwork = await extractArtworkFromPng(bytes);
  if (!artwork) throw new Error('No embedded artwork in ' + filename);

  const isBlank = !artwork.customSheetSvg && isBlankSheetId(artwork.sheetId);
  const lineArt = await prepareLineArt('testdata:' + filename, {
    inlineSvg: artwork.customSheetSvg || undefined,
    blank: isBlank,
  });

  const engine = new ArtworkEngine(lineArt);
  engine.renderUpTo(artwork.operations, artwork.cursor, true);

  const fullCanvas = document.createElement('canvas');
  fullCanvas.width = lineArt.width;
  fullCanvas.height = lineArt.height;
  const fullCtx = fullCanvas.getContext('2d');
  engine.compositeForExport(fullCtx, { traceMode: artwork.traceMode });

  const scale = Math.min(1, maxDim / Math.max(lineArt.width, lineArt.height));
  const outW = Math.max(1, Math.round(lineArt.width * scale));
  const outH = Math.max(1, Math.round(lineArt.height * scale));
  const outCanvas = document.createElement('canvas');
  outCanvas.width = outW;
  outCanvas.height = outH;
  const outCtx = outCanvas.getContext('2d');
  outCtx.imageSmoothingEnabled = true;
  outCtx.imageSmoothingQuality = 'high';
  outCtx.drawImage(fullCanvas, 0, 0, outW, outH);

  const blob = await new Promise((resolve) => outCanvas.toBlob(resolve, 'image/png'));
  const ab = await blob.arrayBuffer();
  const postRes = await fetch('/__testdata_write/' + encodeURIComponent(filename), {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: ab,
  });
  if (!postRes.ok) throw new Error('Failed to write ' + filename);

  fullCanvas.width = 0;
  fullCanvas.height = 0;
  outCanvas.width = 0;
  outCanvas.height = 0;
  engine.dispose();
  return { width: outW, height: outH, ops: artwork.cursor };
};
window.__runnerReady = true;
</script>
</body></html>`);
              return;
            }
            if (req.url?.startsWith('/__testdata_read/')) {
              const name = decodeURIComponent(req.url.slice('/__testdata_read/'.length));
              const fullPath = path.join(OUT_DIR, path.basename(name));
              res.statusCode = 200;
              res.setHeader('Content-Type', 'application/octet-stream');
              res.end(fs.readFileSync(fullPath));
              return;
            }
            if (req.url?.startsWith('/__testdata_write/') && req.method === 'POST') {
              const name = decodeURIComponent(req.url.slice('/__testdata_write/'.length));
              const fullPath = path.join(OUT_DIR, path.basename(name));
              const chunks = [];
              for await (const chunk of req) chunks.push(chunk);
              const renderedPng = new Uint8Array(Buffer.concat(chunks));
              const originalPng = new Uint8Array(fs.readFileSync(fullPath));
              const merged = replacePngPixelsPreservingArtworkChunk(
                renderedPng,
                originalPng,
                keyword,
              );
              fs.writeFileSync(fullPath, merged);
              res.statusCode = 200;
              res.end('ok');
              return;
            }
            next();
          });
        },
      },
    ],
  });

  await server.listen();
  const address = server.httpServer.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const { proc, pageWsUrl, userDataDir } = await launchChrome(chromeBin);
  const cdp = new CDPClient(pageWsUrl);

  try {
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Page.navigate', { url: `${baseUrl}/__testdata_runner.html` });

    // Wait for module script to initialize
    for (let attempt = 0; attempt < 100; attempt++) {
      const check = await cdp.send('Runtime.evaluate', {
        expression: 'Boolean(window.__runnerReady)',
        returnByValue: true,
      });
      if (check?.result?.value === true) break;
      await new Promise((r) => setTimeout(r, 100));
    }

    console.log('\nRasterizing actual canvas previews into stress-*.png via headless Chrome...');
    for (const filename of filenames) {
      const t0 = performance.now();
      const evalRes = await cdp.send('Runtime.evaluate', {
        expression: `window.__renderFixture(${JSON.stringify(filename)}, 600)`,
        awaitPromise: true,
        returnByValue: true,
      });
      if (evalRes.exceptionDetails) {
        throw new Error(
          `Chrome render failed for ${filename}: ${evalRes.exceptionDetails.exception?.description || evalRes.exceptionDetails.text}`,
        );
      }
      const info = evalRes.result?.value;
      const ms = Math.round(performance.now() - t0);
      console.log(`  rendered ${filename} (${info?.width}x${info?.height}, ${info?.ops} ops) in ${ms}ms`);
    }
  } finally {
    cdp.close();
    proc.kill('SIGTERM');
    await new Promise((resolve) => {
      const t = setTimeout(resolve, 1500);
      proc.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
    });
    await server.close();
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch {
      // Ignore transient Chrome profile cleanup locks
    }
  }
}

async function main() {
  const vite = await createServer({
    root: ROOT,
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });

  try {
    const pb = await vite.ssrLoadModule('/src/gen/coloring/v1/artwork_pb.ts');
    const pngMod = await vite.ssrLoadModule('/src/lib/pngArtwork.ts');
    const lineArtMod = await vite.ssrLoadModule('/src/lib/lineArt.ts');
    const protoMod = await import('@bufbuild/protobuf');

    const { create, toBinary, toJsonString } = protoMod;
    const {
      DrawingOperationSchema,
      FillOperationSchema,
      PackedStrokePointsSchema,
      SavedArtworkSchema,
      SaveMetadataSchema,
      StrokeOperationSchema,
      StrokePointSchema,
      StrokeTool,
      ToolStateSchema,
      DockTool,
    } = pb;
    const {
      embedArtworkInPng,
      extractArtworkFromPng,
      hasLegacyArtworkChunk,
      inspectPngSizeBreakdown,
      isPngBytes,
      PNG_ARTWORK_KEYWORD,
    } = pngMod;
    const strokeRendererMod = await vite.ssrLoadModule('/src/lib/strokeRenderer.ts');
    const { renderStrokeToScratch } = strokeRendererMod;

    const rawLogoSvg = fs.readFileSync(
      path.join(ROOT, 'public/sheets/color-me-something-logo.svg'),
      'utf8',
    );
    const logoSvg = lineArtMod.convertColoredSvgToLineArt(rawLogoSvg).svg;
    const octagonSvg = fs.readFileSync(
      path.join(ROOT, 'public/sheets/shapes-octagon.svg'),
      'utf8',
    );
    const artDecoFanSvg = fs.readFileSync(
      path.join(ROOT, 'public/sheets/shapes-art-deco-fan.svg'),
      'utf8',
    );
    const tesseractSvg = fs.readFileSync(
      path.join(ROOT, 'public/sheets/shapes-3d-tesseract.svg'),
      'utf8',
    );

    const makeMeta = (tag) =>
      create(SaveMetadataSchema, {
        createdByVersion: 'testdata-gen',
        lastWrittenByVersion: 'testdata-gen',
        lastReadByVersion: 'testdata-gen',
        lastReadAtMs: BASE_TIMESTAMP,
        saveCount: 1,
        lastWrittenPlatform: `testdata-generator (${tag})`,
        seenVersions: ['testdata-gen'],
      });

    const makeFill = (idx, x, y, color, opacity = 1, dynamicBoundary = false) =>
      create(DrawingOperationSchema, {
        id: `fill-${idx}`,
        timestampMs: BASE_TIMESTAMP + BigInt(idx * 25),
        action: {
          case: 'fill',
          value: create(FillOperationSchema, {
            x,
            y,
            color,
            opacity,
            dynamicBoundary,
          }),
        },
      });

    const makeStroke = (
      idx,
      { tool, color, opacity, size, seed, points, clipToRegion = false, paintOverLines = false },
    ) =>
      create(DrawingOperationSchema, {
        id: `stroke-${idx}`,
        timestampMs: BASE_TIMESTAMP + BigInt(idx * 25),
        action: {
          case: 'stroke',
          value: create(StrokeOperationSchema, {
            tool,
            color,
            opacity,
            size,
            seed: seed >>> 0,
            clipToRegion,
            paintOverLines,
            points: points.map((pt) =>
              create(StrokePointSchema, {
                x: pt.x,
                y: pt.y,
                pressure: pt.pressure ?? 0.65,
                tilt: pt.tilt ?? 0,
                dtMs: pt.dtMs ?? 0,
                twist: pt.twist ?? 0,
              }),
            ),
          }),
        },
      });

    const manifest = [];

    async function writeEmbeddedPng(filename, basePng, artwork, summary) {
      const outBytes = await embedArtworkInPng(basePng, artwork);
      const fullPath = path.join(OUT_DIR, filename);
      fs.writeFileSync(fullPath, outBytes);
      manifest.push({
        filename,
        bytes: outBytes.byteLength,
        ops: artwork.operations.length,
        summary,
      });
    }

    function writeRawPng(filename, pngBytes, summary, opsLabel = 'N/A') {
      const fullPath = path.join(OUT_DIR, filename);
      fs.writeFileSync(fullPath, pngBytes);
      manifest.push({
        filename,
        bytes: pngBytes.byteLength,
        ops: opsLabel,
        summary,
      });
    }

    // =========================================================================
    // 1. stress-obsessive-fills-500.png
    // 500 flood fills cycling across every fillable region of color-me-something-logo
    // =========================================================================
    {
      // Normalized seed points carefully placed inside open white regions of the 800x800 logo SVG
      const regions = [
        [0.1, 0.1], // background
        [0.4, 0.25], // top-left petal
        [0.29, 0.4], // left petal
        [0.42, 0.52], // bottom petal
        [0.57, 0.46], // bottom-right petal
        [0.55, 0.28], // top-right petal
        [0.452, 0.394], // flower center hub
        [0.32, 0.74], // left leaf
        [0.58, 0.7], // right leaf
        [0.445, 0.74], // stem
        [0.88, 0.12], // background top-right
        [0.12, 0.88], // background bottom-left
      ];
      const ops = [];
      for (let i = 0; i < 500; i++) {
        const [x, y] = regions[i % regions.length];
        const color = PALETTE[(i * 3 + Math.floor(i / regions.length)) % PALETTE.length];
        const opacity = i % 7 === 0 ? 0.65 : 1;
        ops.push(makeFill(i, x, y, color, opacity, false));
      }
      const artwork = create(SavedArtworkSchema, {
        id: 'testdata-stress-fills-500',
        sheetId: 'color-me-something-logo',
        sheetTitle: '[STRESS] 500 Obsessive Fills (Logo)',
        customSheetSvg: logoSvg,
        operations: ops,
        cursor: ops.length,
        createdAtMs: BASE_TIMESTAMP,
        updatedAtMs: BASE_TIMESTAMP + 50000n,
        traceMode: false,
        paletteColors: PALETTE.slice(0, 6),
        metadata: makeMeta('stress-fills-500'),
        toolState: create(ToolStateSchema, {
          activeTool: DockTool.FILL,
          color: '#E63946',
          fillOpacity: 1,
        }),
      });
      await writeEmbeddedPng(
        'stress-obsessive-fills-500.png',
        makeRadialBurstPng(320, PALETTE.slice(0, 6)),
        artwork,
        '500 flood fills on color-me-something-logo (499 full-canvas GPU readbacks + CPU flood fills)',
      );
    }

    // =========================================================================
    // 2. stress-obsessive-dynamic-fills-1000.png
    // Blank page with hand-drawn 12x12 grid strokes + 1,000 dynamicBoundary fills
    // =========================================================================
    {
      const ops = [];
      const gridN = 12;
      const margin = 0.06;
      const span = 1 - margin * 2;
      let opIdx = 0;

      // Draw crisp enclosing vertical & horizontal ink lines to create 144 cells
      for (let i = 0; i <= gridN; i++) {
        const t = margin + (i / gridN) * span;
        ops.push(
          makeStroke(opIdx++, {
            tool: StrokeTool.MARKER,
            color: '#18181B',
            opacity: 1,
            size: 0.008,
            seed: 100 + i,
            points: [
              { x: t, y: margin, pressure: 0.8 },
              { x: t, y: 1 - margin, pressure: 0.8 },
            ],
          }),
        );
        ops.push(
          makeStroke(opIdx++, {
            tool: StrokeTool.MARKER,
            color: '#18181B',
            opacity: 1,
            size: 0.008,
            seed: 200 + i,
            points: [
              { x: margin, y: t, pressure: 0.8 },
              { x: 1 - margin, y: t, pressure: 0.8 },
            ],
          }),
        );
      }

      // Now hammer 1,000 dynamicBoundary fills across cells + outer margin
      const cellSize = span / gridN;
      for (let k = 0; k < 1000; k++) {
        const isOuter = k % 25 === 0;
        let x, y;
        if (isOuter) {
          x = 0.02;
          y = 0.02;
        } else {
          const cell = k % (gridN * gridN);
          const cx = cell % gridN;
          const cy = Math.floor(cell / gridN);
          x = margin + (cx + 0.5) * cellSize;
          y = margin + (cy + 0.5) * cellSize;
        }
        const color = PALETTE[(k * 5 + Math.floor(k / 144)) % PALETTE.length];
        ops.push(makeFill(opIdx++, x, y, color, 1, true));
      }

      const artwork = create(SavedArtworkSchema, {
        id: 'testdata-stress-dynamic-fills-1000',
        sheetId: 'blank-page',
        sheetTitle: '[STRESS] 1,000 Dynamic Fills (Blank Grid)',
        customSheetSvg: '',
        operations: ops,
        cursor: ops.length,
        createdAtMs: BASE_TIMESTAMP,
        updatedAtMs: BASE_TIMESTAMP + 90000n,
        traceMode: false,
        paletteColors: PALETTE.slice(0, 6),
        metadata: makeMeta('stress-dynamic-fills-1000'),
        toolState: create(ToolStateSchema, {
          activeTool: DockTool.FILL,
          color: '#38BDF8',
          fillOpacity: 1,
        }),
      });
      await writeEmbeddedPng(
        'stress-obsessive-dynamic-fills-1000.png',
        makeCheckerboardPng(320, PALETTE.slice(4, 12)),
        artwork,
        '26 grid marker strokes + 1,000 dynamicBoundary fills on blank-page (1,000 GPU readbacks + 2-pass dilation)',
      );
    }

    // =========================================================================
    // 3. stress-obsessive-strokes-3000-mixed.png
    // 3,000 strokes (~150,000 points) across all 5 tools forming a dense spirograph
    // =========================================================================
    {
      const rng = createRng(30001);
      const tools = [
        StrokeTool.MARKER,
        StrokeTool.PEN,
        StrokeTool.PENCIL,
        StrokeTool.CRAYON,
        StrokeTool.PEN,
        StrokeTool.MARKER,
        StrokeTool.ERASER,
      ];
      const ops = [];
      const strokeCount = 3000;
      const ptsPerStroke = 50;

      for (let s = 0; s < strokeCount; s++) {
        const tool = s % 15 === 14 ? StrokeTool.ERASER : tools[s % (tools.length - 1)];
        const baseAngle = (s / strokeCount) * Math.PI * 24;
        const radiusA = 0.08 + (s % 19) * 0.02;
        const radiusB = 0.04 + ((s * 7) % 13) * 0.015;
        const freq = 2 + (s % 5);
        const points = [];
        for (let p = 0; p < ptsPerStroke; p++) {
          const u = p / (ptsPerStroke - 1);
          const theta = baseAngle + u * Math.PI * 1.35;
          const x = 0.5 + Math.cos(theta) * radiusA + Math.cos(theta * freq) * radiusB;
          const y = 0.5 + Math.sin(theta) * radiusA + Math.sin(theta * freq) * radiusB;
          points.push({
            x: Math.max(0.03, Math.min(0.97, x)),
            y: Math.max(0.03, Math.min(0.97, y)),
            pressure: 0.25 + 0.65 * Math.sin(u * Math.PI),
            tilt: tool === StrokeTool.CRAYON || tool === StrokeTool.PENCIL ? 0.2 + u * 0.55 : 0.1,
            dtMs: tool === StrokeTool.PEN ? (p === 0 ? 0 : 8 + Math.round(rng() * 14)) : 0,
            twist: tool === StrokeTool.PEN ? (s * 17 + p * 3) % 360 : 0,
          });
        }
        ops.push(
          makeStroke(s, {
            tool,
            color: PALETTE[s % PALETTE.length],
            opacity: tool === StrokeTool.ERASER ? 0.35 : 0.45 + (s % 5) * 0.12,
            size: tool === StrokeTool.ERASER ? 0.018 : 0.008 + (s % 6) * 0.004,
            seed: (s + 1) * 7919,
            points,
          }),
        );
      }

      const artwork = create(SavedArtworkSchema, {
        id: 'testdata-stress-strokes-3000',
        sheetId: 'shapes-octagon',
        sheetTitle: '[STRESS] 3,000 Mixed Strokes (~150k pts)',
        customSheetSvg: octagonSvg,
        operations: ops,
        cursor: ops.length,
        createdAtMs: BASE_TIMESTAMP,
        updatedAtMs: BASE_TIMESTAMP + 120000n,
        traceMode: false,
        paletteColors: PALETTE.slice(0, 6),
        metadata: makeMeta('stress-strokes-3000'),
        toolState: create(ToolStateSchema, {
          activeTool: DockTool.PEN,
          color: '#9333EA',
          penSize: 0.014,
          penOpacity: 0.9,
        }),
      });
      await writeEmbeddedPng(
        'stress-obsessive-strokes-3000-mixed.png',
        makeSpiralRingsPng(320, ['#E63946', '#F77F00', '#FFE14D', '#2B9348', '#2563EB', '#9333EA']),
        artwork,
        '3,000 strokes (~150,000 points) across Marker, Pen, Pencil, Crayon, and Eraser on shapes-octagon',
      );
    }

    // =========================================================================
    // 4. stress-obsessive-crayon-pencil-800.png
    // 800 long, wide, tilted Pencil & Crayon strokes (~120,000 points)
    // =========================================================================
    {
      const rng = createRng(80088);
      const ops = [];
      const strokeCount = 800;
      const ptsPerStroke = 150;

      for (let s = 0; s < strokeCount; s++) {
        const isPencil = s % 2 === 0;
        const tool = isPencil ? StrokeTool.PENCIL : StrokeTool.CRAYON;
        const yBase = 0.05 + ((s * 0.61803398875) % 1) * 0.9;
        const amp = 0.03 + rng() * 0.06;
        const cycles = 4 + (s % 6);
        const dir = s % 4 < 2 ? 1 : -1;
        const points = [];
        for (let p = 0; p < ptsPerStroke; p++) {
          const u = p / (ptsPerStroke - 1);
          const x = dir > 0 ? 0.04 + u * 0.92 : 0.96 - u * 0.92;
          const y = yBase + Math.sin(u * Math.PI * 2 * cycles + s) * amp;
          points.push({
            x: Math.max(0.02, Math.min(0.98, x)),
            y: Math.max(0.02, Math.min(0.98, y)),
            pressure: 0.45 + 0.5 * Math.abs(Math.sin(u * Math.PI * 3)),
            tilt: 0.6 + 0.35 * Math.cos(u * Math.PI * 2),
            dtMs: 0,
            twist: 0,
          });
        }
        ops.push(
          makeStroke(s, {
            tool,
            color: PALETTE[(s * 2) % PALETTE.length],
            opacity: 0.55 + (s % 4) * 0.12,
            size: isPencil ? 0.045 + (s % 4) * 0.01 : 0.05 + (s % 4) * 0.01,
            seed: (s + 17) * 104729,
            points,
          }),
        );
      }

      const artwork = create(SavedArtworkSchema, {
        id: 'testdata-stress-crayon-pencil-800',
        sheetId: 'blank-page',
        sheetTitle: '[STRESS] 800 Wide Crayon & Pencil Strokes (~120k pts)',
        customSheetSvg: '',
        operations: ops,
        cursor: ops.length,
        createdAtMs: BASE_TIMESTAMP,
        updatedAtMs: BASE_TIMESTAMP + 150000n,
        traceMode: false,
        paletteColors: PALETTE.slice(0, 6),
        metadata: makeMeta('stress-crayon-pencil-800'),
        toolState: create(ToolStateSchema, {
          activeTool: DockTool.CRAYON,
          color: '#F77F00',
          crayonSize: 0.06,
          crayonOpacity: 0.85,
        }),
      });
      await writeEmbeddedPng(
        'stress-obsessive-crayon-pencil-800.png',
        makeSpiralRingsPng(320, ['#FF6B6B', '#FCBF49', '#8AC926', '#00A896', '#EC4899']),
        artwork,
        '800 wide tilted Pencil + Crayon full-canvas zigzags (~120,000 points; hammers grain buckets & wax ribs)',
      );
    }

    // =========================================================================
    // 5. stress-obsessive-mega-strokes-300k-points.png
    // 12 colossal single strokes x 25,000 points each = 300,000 total points
    // =========================================================================
    {
      const ops = [];
      const strokeTools = [
        StrokeTool.PEN,
        StrokeTool.CRAYON,
        StrokeTool.PENCIL,
        StrokeTool.MARKER,
      ];
      const strokeCount = 12;
      const ptsPerStroke = 25000;

      for (let s = 0; s < strokeCount; s++) {
        const tool = strokeTools[s % strokeTools.length];
        const fx = 5 + s * 2;
        const fy = 7 + s * 3;
        const phase = (s * Math.PI) / 7;
        const points = new Array(ptsPerStroke);
        for (let p = 0; p < ptsPerStroke; p++) {
          const u = p / (ptsPerStroke - 1);
          const env = 0.08 + 0.37 * u;
          const t = u * Math.PI * 2 * 18;
          const x = 0.5 + Math.sin(t * (fx / 18) + phase) * env;
          const y = 0.5 + Math.cos(t * (fy / 18)) * env;
          points[p] = {
            x,
            y,
            pressure: 0.25 + 0.7 * (0.5 + 0.5 * Math.sin(u * Math.PI * 40)),
            tilt: 0.1 + 0.6 * (0.5 + 0.5 * Math.cos(u * Math.PI * 20)),
            dtMs: tool === StrokeTool.PEN ? (p === 0 ? 0 : 4 + (p % 13)) : 0,
            twist: tool === StrokeTool.PEN ? Math.floor((u * 3600) % 360) : 0,
          };
        }
        ops.push(
          makeStroke(s, {
            tool,
            color: PALETTE[(s * 2) % PALETTE.length],
            opacity: 0.85,
            size: tool === StrokeTool.PEN ? 0.012 : 0.018,
            seed: 9001 + s * 313,
            points,
          }),
        );
      }

      const artwork = create(SavedArtworkSchema, {
        id: 'testdata-stress-mega-300k-pts',
        sheetId: 'blank-page',
        sheetTitle: '[STRESS] 12 Mega-Strokes (300,000 Points)',
        customSheetSvg: '',
        operations: ops,
        cursor: ops.length,
        createdAtMs: BASE_TIMESTAMP,
        updatedAtMs: BASE_TIMESTAMP + 180000n,
        traceMode: false,
        paletteColors: PALETTE.slice(0, 6),
        metadata: makeMeta('stress-mega-300k'),
        toolState: create(ToolStateSchema, {
          activeTool: DockTool.PEN,
          color: '#2563EB',
          penSize: 0.012,
          penOpacity: 0.85,
        }),
      });
      await writeEmbeddedPng(
        'stress-obsessive-mega-strokes-300k-points.png',
        makeRadialBurstPng(320, ['#2563EB', '#4F46E5', '#9333EA', '#EC4899', '#38BDF8']),
        artwork,
        '12 continuous Lissajous strokes x 25,000 points each (300,000 points total; tests decode, unpack & huge single-op render)',
      );
    }

    // =========================================================================
    // 6. stress-obsessive-kitchen-sink-2500.png
    // Custom 16x16 stained-glass lattice SVG + 2,500 interleaved fills & strokes + redo tail
    // =========================================================================
    {
      const rng = createRng(250025);
      const gridN = 16;
      const latticeSvg = buildGridSvg(gridN, gridN, 800, 800);
      const ops = [];
      const totalOps = 2500;
      const cellStep = 1 / gridN;
      const tools = [
        StrokeTool.MARKER,
        StrokeTool.CRAYON,
        StrokeTool.PENCIL,
        StrokeTool.PEN,
        StrokeTool.ERASER,
      ];

      for (let i = 0; i < totalOps; i++) {
        // Interleave ~700 fills throughout 1,800 strokes so GPU readbacks happen repeatedly mid-stroke
        if (i % 7 === 0 || i % 7 === 3) {
          const cell = (i * 11) % (gridN * gridN);
          const cx = cell % gridN;
          const cy = Math.floor(cell / gridN);
          // Offset slightly off diagonal line so seed always hits an open interior
          const x = (cx + 0.28) * cellStep;
          const y = (cy + 0.72) * cellStep;
          ops.push(
            makeFill(i, x, y, PALETTE[i % PALETTE.length], i % 10 === 0 ? 0.7 : 1, false),
          );
        } else {
          const tool = tools[i % tools.length];
          const x0 = 0.05 + rng() * 0.9;
          const y0 = 0.05 + rng() * 0.9;
          const angle = rng() * Math.PI * 2;
          const len = 0.1 + rng() * 0.3;
          const pts = [];
          for (let p = 0; p < 30; p++) {
            const u = p / 29;
            const wiggle = Math.sin(u * Math.PI * 4) * 0.025;
            const x = x0 + Math.cos(angle) * len * u - Math.sin(angle) * wiggle;
            const y = y0 + Math.sin(angle) * len * u + Math.cos(angle) * wiggle;
            pts.push({
              x: Math.max(0.02, Math.min(0.98, x)),
              y: Math.max(0.02, Math.min(0.98, y)),
              pressure: 0.3 + 0.6 * u,
              tilt: tool === StrokeTool.PENCIL || tool === StrokeTool.CRAYON ? 0.5 : 0.1,
              dtMs: tool === StrokeTool.PEN ? (p === 0 ? 0 : 10) : 0,
              twist: tool === StrokeTool.PEN ? (p * 12) % 360 : 0,
            });
          }
          ops.push(
            makeStroke(i, {
              tool,
              color: PALETTE[(i * 3) % PALETTE.length],
              opacity: tool === StrokeTool.ERASER ? 0.4 : 0.85,
              size: 0.012 + (i % 5) * 0.006,
              seed: 5555 + i,
              points: pts,
            }),
          );
        }
      }

      const artwork = create(SavedArtworkSchema, {
        id: 'testdata-stress-kitchen-sink-2500',
        sheetId: 'custom-stained-glass-lattice',
        sheetTitle: '[STRESS] Kitchen Sink (2,500 Interleaved Ops + 200 Redo)',
        customSheetSvg: latticeSvg,
        operations: ops,
        cursor: 2300, // 200 redo ops sitting ahead of cursor
        createdAtMs: BASE_TIMESTAMP,
        updatedAtMs: BASE_TIMESTAMP + 210000n,
        traceMode: false,
        paletteColors: PALETTE.slice(0, 6),
        metadata: makeMeta('stress-kitchen-sink-2500'),
        toolState: create(ToolStateSchema, {
          activeTool: DockTool.MARKER,
          color: '#00A896',
          markerSize: 0.025,
          markerOpacity: 0.9,
        }),
      });
      await writeEmbeddedPng(
        'stress-obsessive-kitchen-sink-2500.png',
        makeCheckerboardPng(320, ['#E63946', '#F77F00', '#FFE14D', '#00A896', '#2563EB', '#EC4899']),
        artwork,
        '2,500 interleaved strokes (~715 fills + ~1,785 strokes) on custom 16x16 lattice SVG with cursor=2300 (200 redo ops)',
      );
    }

    // =========================================================================
    // 7. stress-legacy-text-chunk-1000-strokes.png
    // Legacy tEXt (pbgzb64:) format with 1,000 raw unpacked strokes (~50k points)
    // =========================================================================
    {
      const ops = [];
      for (let s = 0; s < 1000; s++) {
        const pts = [];
        const cx = 0.2 + ((s * 0.381966) % 0.6);
        const cy = 0.2 + ((s * 0.618034) % 0.6);
        const r = 0.05 + (s % 10) * 0.015;
        for (let p = 0; p < 50; p++) {
          const theta = (p / 49) * Math.PI * 2;
          pts.push({
            x: cx + Math.cos(theta) * r,
            y: cy + Math.sin(theta) * r,
            pressure: 0.55,
            tilt: 0.25,
            dtMs: 0,
            twist: 0,
          });
        }
        ops.push(
          makeStroke(s, {
            tool: s % 3 === 0 ? StrokeTool.CRAYON : s % 3 === 1 ? StrokeTool.PENCIL : StrokeTool.MARKER,
            color: PALETTE[s % PALETTE.length],
            opacity: 0.75,
            size: 0.015,
            seed: 4242 + s,
            points: pts,
          }),
        );
      }

      const artwork = create(SavedArtworkSchema, {
        id: 'testdata-stress-legacy-text-1000',
        sheetId: 'color-me-something-logo',
        sheetTitle: '[STRESS] Legacy tEXt Chunk (1,000 Unpacked Strokes)',
        customSheetSvg: logoSvg,
        operations: ops,
        cursor: ops.length,
        createdAtMs: BASE_TIMESTAMP,
        updatedAtMs: BASE_TIMESTAMP + 240000n,
        traceMode: false,
        paletteColors: PALETTE.slice(0, 6),
        metadata: makeMeta('stress-legacy-text-1000'),
      });

      // Intentionally serialize raw unpacked protobuf (no PackedStrokePoints) into legacy tEXt pbgzb64:
      const rawPb = toBinary(SavedArtworkSchema, artwork);
      const gzPb = zlib.gzipSync(rawPb);
      const textPayload = `pbgzb64:${gzPb.toString('base64')}`;
      const basePng = makeRadialBurstPng(320, ['#FCBF49', '#2B9348', '#38BDF8', '#9333EA']);
      const legacyPng = insertRawChunkBeforeIend(
        basePng,
        'tEXt',
        buildTextChunkData(PNG_ARTWORK_KEYWORD, textPayload),
      );
      writeRawPng(
        'stress-legacy-text-chunk-1000-strokes.png',
        legacyPng,
        'Legacy tEXt pbgzb64: chunk with 1,000 unpacked strokes (~50k points); tests legacy decode & zTXt upgrade on import',
        ops.length,
      );
    }

    // =========================================================================
    // 7b. stress-obsessive-over-lines-4000.png
    // 4,000 ops mixing under-lines fills, clipToRegion strokes, and paintOverLines strokes
    // =========================================================================
    {
      const rng = createRng(400041);
      const ops = [];
      const overHighlightColors = ['#FFFFFF', '#FFE14D', '#38BDF8', '#EC4899', '#FCBF49', '#F9A8D4'];
      const tools = [
        StrokeTool.MARKER,
        StrokeTool.PEN,
        StrokeTool.CRAYON,
        StrokeTool.PENCIL,
        StrokeTool.ERASER,
      ];

      for (let i = 0; i < 4000; i++) {
        if (i < 600 && i % 2 === 0) {
          // 300 under-lines fills fanning across the Art Deco arches
          const angle = Math.PI + ((i / 600) * Math.PI);
          const radius = 0.08 + ((i * 7) % 19) * 0.022;
          const x = Math.max(0.06, Math.min(0.94, 0.5 + Math.cos(angle) * radius));
          const y = Math.max(0.06, Math.min(0.94, 0.78 + Math.sin(angle) * radius * 0.85));
          ops.push(
            makeFill(i, x, y, PALETTE[i % PALETTE.length], i % 5 === 0 ? 0.65 : 1, false),
          );
          continue;
        }

        const isEraser = i % 19 === 18;
        const tool = isEraser ? StrokeTool.ERASER : tools[i % 4];
        const paintOverLines = i >= 600 && (i % 9 < 4);
        const clipToRegion = !paintOverLines && !isEraser && i % 5 === 0;
        const ptsPerStroke = 24;
        const baseAngle = (i / 4000) * Math.PI * 30;
        const rStart = 0.06 + ((i * 13) % 23) * 0.017;
        const rEnd = Math.min(0.46, rStart + 0.08 + rng() * 0.14);
        const pts = [];
        for (let p = 0; p < ptsPerStroke; p++) {
          const u = p / (ptsPerStroke - 1);
          const r = rStart + (rEnd - rStart) * u;
          const theta = baseAngle + u * (paintOverLines ? 0.65 : 1.15);
          const x = 0.5 + Math.cos(theta) * r;
          const y = 0.5 + Math.sin(theta) * r;
          pts.push({
            x: Math.max(0.03, Math.min(0.97, x)),
            y: Math.max(0.03, Math.min(0.97, y)),
            pressure: 0.3 + 0.65 * Math.sin(u * Math.PI),
            tilt: tool === StrokeTool.CRAYON || tool === StrokeTool.PENCIL ? 0.35 + u * 0.45 : 0.1,
            dtMs: tool === StrokeTool.PEN ? (p === 0 ? 0 : 7 + (p % 9)) : 0,
            twist: tool === StrokeTool.PEN ? (i * 11 + p * 5) % 360 : 0,
          });
        }
        ops.push(
          makeStroke(i, {
            tool,
            color: paintOverLines
              ? overHighlightColors[i % overHighlightColors.length]
              : PALETTE[(i * 3) % PALETTE.length],
            opacity: isEraser ? 0.45 : paintOverLines ? 0.82 : 0.72,
            size: paintOverLines ? 0.006 + (i % 4) * 0.003 : 0.01 + (i % 5) * 0.004,
            seed: 41000 + i,
            points: pts,
            clipToRegion,
            paintOverLines,
          }),
        );
      }

      const artwork = create(SavedArtworkSchema, {
        id: 'testdata-stress-over-lines-4000',
        sheetId: 'shapes-art-deco-fan',
        sheetTitle: '[STRESS] 4,000 Mixed Under & Over-Lines (Art Deco Fan)',
        customSheetSvg: artDecoFanSvg,
        operations: ops,
        cursor: ops.length,
        createdAtMs: BASE_TIMESTAMP,
        updatedAtMs: BASE_TIMESTAMP + 270000n,
        traceMode: false,
        paletteColors: PALETTE.slice(0, 6),
        metadata: makeMeta('stress-over-lines-4000'),
        toolState: create(ToolStateSchema, {
          activeTool: DockTool.PEN,
          color: '#FFFFFF',
          penSize: 0.01,
          penOpacity: 0.9,
          paintOverLines: true,
        }),
      });
      await writeEmbeddedPng(
        'stress-obsessive-over-lines-4000.png',
        makeRadialBurstPng(320, ['#FCBF49', '#FFFFFF', '#38BDF8', '#EC4899', '#4F46E5']),
        artwork,
        '4,000 ops (300 fills + 3,700 strokes, ~1,510 paintOverLines + ~370 clipToRegion) on shapes-art-deco-fan',
      );
    }

    // =========================================================================
    // 7c. stress-obsessive-10k-strokes-mixed-layers.png
    // 10,000 strokes (~200,000 points) mixing under-lines, clipToRegion, and paintOverLines
    // =========================================================================
    {
      const rng = createRng(100001);
      const ops = [];
      const strokeCount = 10000;
      const ptsPerStroke = 20;
      const drawTools = [
        StrokeTool.MARKER,
        StrokeTool.PEN,
        StrokeTool.PENCIL,
        StrokeTool.CRAYON,
      ];
      const overColors = ['#FFFFFF', '#FFE14D', '#38BDF8', '#F9A8D4', '#8AC926', '#FDBA74'];

      for (let s = 0; s < strokeCount; s++) {
        const isEraser = s % 25 === 24;
        const tool = isEraser ? StrokeTool.ERASER : drawTools[s % drawTools.length];
        const paintOverLines = s % 10 < 3 || (s >= 8500 && s % 2 === 0);
        const clipToRegion = !paintOverLines && !isEraser && s % 7 === 0;

        const baseAngle = (s / strokeCount) * Math.PI * 56;
        const radiusA = 0.05 + (s % 29) * 0.013;
        const radiusB = 0.025 + ((s * 11) % 17) * 0.008;
        const freq = 2 + (s % 6);
        const pts = new Array(ptsPerStroke);
        for (let p = 0; p < ptsPerStroke; p++) {
          const u = p / (ptsPerStroke - 1);
          const theta = baseAngle + u * (paintOverLines ? 0.55 : 0.9);
          const x = 0.5 + Math.cos(theta) * radiusA + Math.cos(theta * freq) * radiusB;
          const y = 0.5 + Math.sin(theta) * radiusA + Math.sin(theta * freq) * radiusB;
          pts[p] = {
            x: Math.max(0.03, Math.min(0.97, x)),
            y: Math.max(0.03, Math.min(0.97, y)),
            pressure: 0.25 + 0.65 * Math.sin(u * Math.PI),
            tilt: tool === StrokeTool.CRAYON || tool === StrokeTool.PENCIL ? 0.25 + u * 0.5 : 0.1,
            dtMs: tool === StrokeTool.PEN ? (p === 0 ? 0 : 6 + Math.round(rng() * 10)) : 0,
            twist: tool === StrokeTool.PEN ? (s * 13 + p * 4) % 360 : 0,
          };
        }
        ops.push(
          makeStroke(s, {
            tool,
            color: paintOverLines ? overColors[s % overColors.length] : PALETTE[s % PALETTE.length],
            opacity: isEraser ? 0.35 : paintOverLines ? 0.78 : 0.55 + (s % 4) * 0.12,
            size: isEraser ? 0.014 : paintOverLines ? 0.005 + (s % 3) * 0.003 : 0.007 + (s % 5) * 0.003,
            seed: 100003 + s * 37,
            points: pts,
            clipToRegion,
            paintOverLines,
          }),
        );
      }

      const artwork = create(SavedArtworkSchema, {
        id: 'testdata-stress-10k-strokes-mixed',
        sheetId: 'shapes-3d-tesseract',
        sheetTitle: '[STRESS] 10,000 Strokes Mixed Under/Over Lines (~200k pts)',
        customSheetSvg: tesseractSvg,
        operations: ops,
        cursor: ops.length,
        createdAtMs: BASE_TIMESTAMP,
        updatedAtMs: BASE_TIMESTAMP + 300000n,
        traceMode: false,
        paletteColors: PALETTE.slice(0, 6),
        metadata: makeMeta('stress-10k-strokes-mixed'),
        toolState: create(ToolStateSchema, {
          activeTool: DockTool.PEN,
          color: '#38BDF8',
          penSize: 0.009,
          penOpacity: 0.85,
          paintOverLines: true,
        }),
      });
      await writeEmbeddedPng(
        'stress-obsessive-10k-strokes-mixed-layers.png',
        makeSpiralRingsPng(320, ['#2563EB', '#38BDF8', '#FFFFFF', '#EC4899', '#FFE14D', '#9333EA']),
        artwork,
        '10,000 strokes (~200,000 points) across all 5 tools mixing under-lines, clipToRegion, and ~3,525 paintOverLines on shapes-3d-tesseract',
      );
    }

    // =========================================================================
    // 7d. stress-obsessive-10k-fills-and-over-lines.png
    // 10,000 ops (~3,500 fills + ~6,500 mixed under/over-lines strokes) on 24x24 lattice + 400 redo
    // =========================================================================
    {
      const rng = createRng(100009);
      const gridN = 24;
      const latticeSvg = buildGridSvg(gridN, gridN, 800, 800);
      const ops = [];
      const totalOps = 10000;
      const cellStep = 1 / gridN;
      const tools = [
        StrokeTool.MARKER,
        StrokeTool.CRAYON,
        StrokeTool.PENCIL,
        StrokeTool.PEN,
        StrokeTool.ERASER,
      ];
      const overColors = ['#FFFFFF', '#FFE14D', '#F77F00', '#38BDF8', '#EC4899'];

      for (let i = 0; i < totalOps; i++) {
        // 7 out of every 20 ops (35% = 3,500 ops) are flood fills across 576+ lattice regions
        if (i % 20 < 7) {
          const cell = (i * 19 + Math.floor(i / 20)) % (gridN * gridN);
          const cx = cell % gridN;
          const cy = Math.floor(cell / gridN);
          const x = (cx + 0.26) * cellStep;
          const y = (cy + 0.74) * cellStep;
          ops.push(
            makeFill(i, x, y, PALETTE[i % PALETTE.length], i % 4 === 0 ? 0.65 : 1, false),
          );
        } else {
          const tool = tools[i % tools.length];
          const isEraser = tool === StrokeTool.ERASER;
          const paintOverLines = i % 5 < 2;
          const clipToRegion = !paintOverLines && !isEraser && i % 4 === 0;
          const x0 = 0.04 + rng() * 0.92;
          const y0 = 0.04 + rng() * 0.92;
          const angle = rng() * Math.PI * 2;
          const len = 0.06 + rng() * 0.18;
          const pts = new Array(16);
          for (let p = 0; p < 16; p++) {
            const u = p / 15;
            const wiggle = Math.sin(u * Math.PI * 3) * 0.015;
            const x = x0 + Math.cos(angle) * len * u - Math.sin(angle) * wiggle;
            const y = y0 + Math.sin(angle) * len * u + Math.cos(angle) * wiggle;
            pts[p] = {
              x: Math.max(0.02, Math.min(0.98, x)),
              y: Math.max(0.02, Math.min(0.98, y)),
              pressure: 0.35 + 0.55 * u,
              tilt: tool === StrokeTool.PENCIL || tool === StrokeTool.CRAYON ? 0.5 : 0.1,
              dtMs: tool === StrokeTool.PEN ? (p === 0 ? 0 : 9) : 0,
              twist: tool === StrokeTool.PEN ? (p * 18) % 360 : 0,
            };
          }
          ops.push(
            makeStroke(i, {
              tool,
              color: paintOverLines
                ? overColors[i % overColors.length]
                : PALETTE[(i * 5) % PALETTE.length],
              opacity: isEraser ? 0.4 : paintOverLines ? 0.85 : 0.75,
              size: paintOverLines ? 0.006 + (i % 3) * 0.003 : 0.009 + (i % 4) * 0.004,
              seed: 200000 + i,
              points: pts,
              clipToRegion,
              paintOverLines,
            }),
          );
        }
      }

      const artwork = create(SavedArtworkSchema, {
        id: 'testdata-stress-10k-fills-over-lines',
        sheetId: 'custom-stained-glass-lattice-24x24',
        sheetTitle: '[STRESS] 10,000 Ops (3.5k Fills + 6.5k Over/Under Strokes + 400 Redo)',
        customSheetSvg: latticeSvg,
        operations: ops,
        cursor: 9600,
        createdAtMs: BASE_TIMESTAMP,
        updatedAtMs: BASE_TIMESTAMP + 330000n,
        traceMode: false,
        paletteColors: PALETTE.slice(0, 6),
        metadata: makeMeta('stress-10k-fills-over-lines'),
        toolState: create(ToolStateSchema, {
          activeTool: DockTool.MARKER,
          color: '#FFE14D',
          markerSize: 0.015,
          markerOpacity: 0.85,
          paintOverLines: true,
        }),
      });
      await writeEmbeddedPng(
        'stress-obsessive-10k-fills-and-over-lines.png',
        makeCheckerboardPng(320, ['#E63946', '#FFE14D', '#00A896', '#38BDF8', '#EC4899', '#FFFFFF']),
        artwork,
        '10,000 ops (3,500 fills + 6,500 strokes with ~2,600 paintOverLines) on 24x24 stained-glass lattice with cursor=9600 (400 redo)',
      );
    }

    // =========================================================================
    // 7e. stress-obsessive-10k-under-lines-worker.png
    // 10,000 pure under-lines ops (2,000 fills + 8,000 strokes) exercising Web Worker OffscreenCanvas path
    // =========================================================================
    {
      const rng = createRng(100077);
      const ops = [];
      const totalOps = 10000;
      const tools = [
        StrokeTool.MARKER,
        StrokeTool.PEN,
        StrokeTool.PENCIL,
        StrokeTool.CRAYON,
        StrokeTool.ERASER,
      ];

      for (let i = 0; i < totalOps; i++) {
        // 20% = 2,000 fills targeting the octagon interior & surrounding margin
        if (i % 5 === 0) {
          const isOuter = i % 25 === 0;
          const x = isOuter ? 0.06 : 0.35 + rng() * 0.3;
          const y = isOuter ? 0.06 : 0.35 + rng() * 0.3;
          ops.push(
            makeFill(i, x, y, PALETTE[(i * 3) % PALETTE.length], i % 10 === 0 ? 0.6 : 1, false),
          );
        } else {
          const tool = tools[i % tools.length];
          const isEraser = tool === StrokeTool.ERASER;
          const clipToRegion = !isEraser && i % 6 === 1;
          const baseAngle = (i / totalOps) * Math.PI * 48;
          const r0 = 0.06 + (i % 23) * 0.016;
          const pts = new Array(18);
          for (let p = 0; p < 18; p++) {
            const u = p / 17;
            const theta = baseAngle + u * 0.85;
            const r = r0 + Math.sin(u * Math.PI) * 0.05;
            pts[p] = {
              x: Math.max(0.03, Math.min(0.97, 0.5 + Math.cos(theta) * r)),
              y: Math.max(0.03, Math.min(0.97, 0.5 + Math.sin(theta) * r)),
              pressure: 0.3 + 0.6 * Math.sin(u * Math.PI),
              tilt: tool === StrokeTool.PENCIL || tool === StrokeTool.CRAYON ? 0.4 : 0.1,
              dtMs: tool === StrokeTool.PEN ? (p === 0 ? 0 : 8) : 0,
              twist: tool === StrokeTool.PEN ? (i * 7 + p * 6) % 360 : 0,
            };
          }
          ops.push(
            makeStroke(i, {
              tool,
              color: PALETTE[i % PALETTE.length],
              opacity: isEraser ? 0.3 : 0.72,
              size: isEraser ? 0.015 : 0.008 + (i % 4) * 0.003,
              seed: 300000 + i,
              points: pts,
              clipToRegion,
              paintOverLines: false,
            }),
          );
        }
      }

      const artwork = create(SavedArtworkSchema, {
        id: 'testdata-stress-10k-under-worker',
        sheetId: 'shapes-octagon',
        sheetTitle: '[STRESS] 10,000 Under-Lines Ops (Worker Path: 2k Fills + 8k Strokes)',
        customSheetSvg: octagonSvg,
        operations: ops,
        cursor: ops.length,
        createdAtMs: BASE_TIMESTAMP,
        updatedAtMs: BASE_TIMESTAMP + 360000n,
        traceMode: false,
        paletteColors: PALETTE.slice(0, 6),
        metadata: makeMeta('stress-10k-under-worker'),
        toolState: create(ToolStateSchema, {
          activeTool: DockTool.MARKER,
          color: '#2563EB',
          markerSize: 0.014,
          markerOpacity: 0.85,
          paintOverLines: false,
        }),
      });
      await writeEmbeddedPng(
        'stress-obsessive-10k-under-lines-worker.png',
        makeRadialBurstPng(320, ['#2563EB', '#00A896', '#8AC926', '#FCBF49', '#E63946']),
        artwork,
        '10,000 pure under-lines ops (2,000 fills + 8,000 strokes, ~144k pts, zero paintOverLines) on shapes-octagon; hammers the Web Worker OffscreenCanvas path',
      );
    }

    // =========================================================================
    // 8. nonsensical-out-of-bounds-nan-extreme.png
    // Valid PNG + valid raw protobuf filled with NaN, Infinity, out-of-bounds,
    // invalid colors, empty strokes, empty oneof, oversized cursor, unknown enums
    // =========================================================================
    {
      const ops = [];
      let idx = 0;

      // Start with 5 real visible strokes so you can tell the canvas actually opened & rendered
      for (let v = 0; v < 5; v++) {
        ops.push(
          makeStroke(idx++, {
            tool: StrokeTool.MARKER,
            color: PALETTE[v],
            opacity: 1,
            size: 0.02,
            seed: v + 1,
            points: [
              { x: 0.1 + v * 0.15, y: 0.15, pressure: 0.7 },
              { x: 0.25 + v * 0.15, y: 0.85, pressure: 0.7 },
            ],
          }),
        );
      }

      const weirdColors = [
        '',
        'not-a-color',
        '#ZZZZZZ',
        '#12',
        '#1234567890',
        'rgb(999, -50, 0)',
        '🦄🔥💀',
        'transparent',
        '   ',
      ];
      const weirdNums = [NaN, Infinity, -Infinity, -9999, 9999, 0, -0.5, 1.5, 1e20, -1e20];

      // 150 nonsensical fills
      for (let i = 0; i < 150; i++) {
        ops.push(
          create(DrawingOperationSchema, {
            id: i % 5 === 0 ? '' : 'duplicate-op-id',
            timestampMs: i % 2 === 0 ? -999999n : 99999999999999n,
            action: {
              case: 'fill',
              value: create(FillOperationSchema, {
                x: weirdNums[i % weirdNums.length],
                y: weirdNums[(i * 3 + 1) % weirdNums.length],
                color: weirdColors[i % weirdColors.length],
                opacity: weirdNums[(i * 5) % weirdNums.length],
                dynamicBoundary: i % 2 === 0,
              }),
            },
          }),
        );
      }

      // 200 nonsensical strokes (0 pts, 1 pt, NaN/Inf coords, giant sizes, unknown tools)
      const weirdTools = [StrokeTool.UNSPECIFIED, StrokeTool.MARKER, StrokeTool.CRAYON, StrokeTool.PENCIL, StrokeTool.PEN, StrokeTool.ERASER, 99, 42];
      for (let i = 0; i < 200; i++) {
        const mode = i % 5;
        let pts = [];
        if (mode === 0) {
          pts = []; // zero points
        } else if (mode === 1) {
          pts = [{ x: NaN, y: Infinity, pressure: -5, tilt: 99, dtMs: -100, twist: 72000 }];
        } else if (mode === 2) {
          pts = [
            { x: -50, y: 50, pressure: NaN, tilt: Infinity, dtMs: -9999, twist: NaN },
            { x: 50, y: -50, pressure: 999, tilt: -999, dtMs: Infinity, twist: -72000 },
            { x: 0.5, y: 0.5, pressure: 0, tilt: 0, dtMs: 0, twist: 0 },
          ];
        } else if (mode === 3) {
          // 40 wild teleporting points bouncing off-canvas and back
          for (let p = 0; p < 40; p++) {
            pts.push({
              x: p % 4 === 0 ? NaN : (p % 2 === 0 ? -12.5 : 13.5),
              y: p % 5 === 0 ? Infinity : (p % 2 === 0 ? 8.2 : -7.4),
              pressure: p % 3 === 0 ? -2 : 4,
              tilt: p % 2 === 0 ? 5 : -3,
              dtMs: p % 2 === 0 ? -500 : 999999,
              twist: p * 1234,
            });
          }
        } else {
          // Single valid point with absurd size & color
          pts = [{ x: 0.5, y: 0.5, pressure: 0.8, tilt: 0.5, dtMs: 16, twist: 45 }];
        }

        ops.push(
          create(DrawingOperationSchema, {
            id: i % 4 === 0 ? '' : `weird-stroke-${i % 3}`,
            timestampMs: -BigInt(i * 1000),
            action: {
              case: 'stroke',
              value: create(StrokeOperationSchema, {
                tool: weirdTools[i % weirdTools.length],
                color: weirdColors[i % weirdColors.length],
                opacity: weirdNums[i % weirdNums.length],
                size: mode === 4 ? 15 : weirdNums[(i * 7) % weirdNums.length],
                seed: 0,
                points: pts.map((pt) => create(StrokePointSchema, pt)),
              }),
            },
          }),
        );
      }

      // 45 empty-oneof operations (action unset)
      for (let i = 0; i < 45; i++) {
        ops.push(
          create(DrawingOperationSchema, {
            id: `empty-action-${i}`,
            timestampMs: 0n,
          }),
        );
      }

      // Finish with 5 more valid visible strokes to check recovery after nonsense ops
      for (let v = 0; v < 5; v++) {
        ops.push(
          makeStroke(idx++, {
            tool: StrokeTool.PEN,
            color: PALETTE[v + 6],
            opacity: 1,
            size: 0.018,
            seed: 999 + v,
            points: [
              { x: 0.15, y: 0.15 + v * 0.15, pressure: 0.7, dtMs: 0 },
              { x: 0.85, y: 0.25 + v * 0.15, pressure: 0.7, dtMs: 12 },
            ],
          }),
        );
      }

      const artwork = create(SavedArtworkSchema, {
        id: 'testdata-nonsensical-oob-nan',
        sheetId: 'blank-page',
        sheetTitle: '[NONSENSICAL] Out-of-Bounds, NaN/Inf, Bad Colors & Unknown Tools',
        customSheetSvg: '',
        operations: ops,
        cursor: 999999, // intentionally way past operations.length
        createdAtMs: -123456789n,
        updatedAtMs: 99999999999999n,
        traceMode: false,
        paletteColors: ['', 'banana', '#ZZZZZZ', '#E63946', 'rgb(1,2,3)', '🌈'],
        metadata: makeMeta('nonsensical-oob-nan'),
        toolState: create(ToolStateSchema, {
          activeTool: 99,
          color: 'not-a-hex',
          pencilSize: -5,
          penSize: 999,
          markerSize: NaN,
          crayonSize: Infinity,
          eraserSize: 0,
          fillOpacity: -2,
          pencilOpacity: 50,
          guideOpacity: -9,
          guideStrokeDelta: 9999,
        }),
      });

      // Encode directly with toBinary (bypassing compactArtworkForStorage) so NaN/Inf/-50/50 survive verbatim
      const rawPb = toBinary(SavedArtworkSchema, artwork);
      const pb2Framed = Buffer.concat([Buffer.from('pb2:', 'ascii'), Buffer.from(rawPb)]);
      const deflated = zlib.deflateSync(pb2Framed);
      const basePng = makeHazardStripePng(320, [245, 194, 17]);
      const outPng = insertRawChunkBeforeIend(
        basePng,
        'zTXt',
        buildZtxtChunkData(PNG_ARTWORK_KEYWORD, deflated),
      );
      writeRawPng(
        'nonsensical-out-of-bounds-nan-extreme.png',
        outPng,
        '[NONSENSICAL] Valid PNG/proto with 400+ NaN/Infinity/OOB/bad-color/empty-action/unknown-enum ops & cursor=999999',
        ops.length,
      );
    }

    // =========================================================================
    // 9. nonsensical-corrupt-packed-points-and-metadata.png
    // Valid PNG + valid proto with truncated PackedStrokePoints, zero scales,
    // exploding 2nd-order deltas, giant 400-char emoji title, max uint32 saveCount
    // =========================================================================
    {
      const ops = [];
      let idx = 0;

      // Interleave 250 chaotic valid strokes with 150 broken PackedStrokePoints strokes
      for (let i = 0; i < 400; i++) {
        if (i % 3 === 0) {
          // Truncated packed points (claims count=50000, only has 2 ddx/ddy values)
          ops.push(
            create(DrawingOperationSchema, {
              id: `broken-packed-trunc-${idx++}`,
              timestampMs: BASE_TIMESTAMP + BigInt(i),
              action: {
                case: 'stroke',
                value: create(StrokeOperationSchema, {
                  tool: StrokeTool.CRAYON,
                  color: '#E63946',
                  opacity: 0.9,
                  size: 0.02,
                  seed: i,
                  packedPoints: create(PackedStrokePointsSchema, {
                    coordScale: 16384,
                    attrScale: 1000,
                    count: 50000,
                    ddx: [8192, 10],
                    ddy: [8192, -10],
                  }),
                }),
              },
            }),
          );
        } else if (i % 3 === 1) {
          // Zero coordScale / attrScale + exploding 2nd-order deltas
          ops.push(
            create(DrawingOperationSchema, {
              id: `broken-packed-explode-${idx++}`,
              timestampMs: BASE_TIMESTAMP + BigInt(i),
              action: {
                case: 'stroke',
                value: create(StrokeOperationSchema, {
                  tool: StrokeTool.PENCIL,
                  color: '#9333EA',
                  opacity: 0.8,
                  size: 0.015,
                  seed: i + 1,
                  packedPoints: create(PackedStrokePointsSchema, {
                    coordScale: 0,
                    attrScale: 0,
                    count: 10,
                    ddx: [8000, 500000, -1000000, 2000000, -3000000, 500000, 500000, 500000, 500000, 500000],
                    ddy: [8000, -500000, 1000000, -2000000, 3000000, -500000, -500000, -500000, -500000, -500000],
                    dp: [99999, -99999, 50000, -50000, 10, 10, 10, 10, 10, 10],
                    dtilt: [99999, -99999, 0, 0, 0, 0, 0, 0, 0, 0],
                    defaultPressure: 999999,
                    defaultTilt: 999999,
                  }),
                }),
              },
            }),
          );
        } else {
          // Valid chaotic scribble stroke so you can see valid ops still survive
          const angle = i * 0.41;
          const cx = 0.15 + ((i * 0.193) % 0.7);
          const cy = 0.15 + ((i * 0.271) % 0.7);
          ops.push(
            makeStroke(idx++, {
              tool: StrokeTool.MARKER,
              color: PALETTE[i % PALETTE.length],
              opacity: 0.85,
              size: 0.014,
              seed: i + 7,
              points: [
                { x: cx, y: cy, pressure: 0.7 },
                { x: cx + Math.cos(angle) * 0.09, y: cy + Math.sin(angle) * 0.09, pressure: 0.7 },
              ],
            }),
          );
        }
      }

      const absurdTitle =
        '[NONSENSICAL] Corrupt PackedPoints & Giant Title ' +
        '🐿️🖍️💥⚡🌀'.repeat(25) +
        ' AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

      const artwork = create(SavedArtworkSchema, {
        id: 'testdata-nonsensical-packed-meta',
        sheetId: 'blank-page',
        sheetTitle: absurdTitle,
        customSheetSvg: '',
        operations: ops,
        cursor: ops.length,
        createdAtMs: 0n,
        updatedAtMs: BASE_TIMESTAMP,
        traceMode: true,
        paletteColors: Array.from({ length: 40 }, (_, k) => PALETTE[k % PALETTE.length]),
        metadata: create(SaveMetadataSchema, {
          createdByVersion: 'v999.999.999-time-travel',
          lastWrittenByVersion: '???',
          lastReadByVersion: 'v0.0.0-prehistoric',
          lastReadAtMs: -1n,
          saveCount: 4294967295,
          lastWrittenPlatform: 'ToasterOS 99 / Lynx (0x0 @999x)',
          seenVersions: Array.from({ length: 50 }, (_, k) => `nonsense-ver-${k}`),
        }),
      });

      // Preserve our intentionally broken packedPoints verbatim (skip compactArtworkForStorage)
      const rawPb = toBinary(SavedArtworkSchema, artwork);
      const pb2Framed = Buffer.concat([Buffer.from('pb2:', 'ascii'), Buffer.from(rawPb)]);
      const deflated = zlib.deflateSync(pb2Framed);
      const basePng = makeHazardStripePng(320, [236, 72, 153]);
      const outPng = insertRawChunkBeforeIend(
        basePng,
        'zTXt',
        buildZtxtChunkData(PNG_ARTWORK_KEYWORD, deflated),
      );
      writeRawPng(
        'nonsensical-corrupt-packed-points-and-metadata.png',
        outPng,
        '[NONSENSICAL] Truncated PackedStrokePoints (count=50000 w/ 2 deltas), coordScale=0, exploding deltas, 400-char title & uint32-max saveCount',
        ops.length,
      );
    }

    // =========================================================================
    // 10. nonsensical-missing-sheet-and-broken-svg.png
    // Unknown sheetId + nonsensical non-SVG markup in customSheetSvg
    // =========================================================================
    {
      const ops = [
        makeFill(0, 0.5, 0.5, '#EC4899', 1, false),
        makeStroke(1, {
          tool: StrokeTool.MARKER,
          color: '#2563EB',
          opacity: 1,
          size: 0.03,
          seed: 42,
          points: [
            { x: 0.1, y: 0.1, pressure: 0.8 },
            { x: 0.9, y: 0.9, pressure: 0.8 },
          ],
        }),
      ];
      const artwork = create(SavedArtworkSchema, {
        id: 'testdata-nonsensical-broken-svg',
        sheetId: 'does-not-exist-in-any-catalog-404',
        sheetTitle: '[NONSENSICAL] Missing Sheet ID & Broken SVG Markup',
        customSheetSvg: '<definitely-not-an-svg><<<broken xml & nonsense>>></nope>',
        operations: ops,
        cursor: ops.length,
        createdAtMs: BASE_TIMESTAMP,
        updatedAtMs: BASE_TIMESTAMP,
        traceMode: false,
        paletteColors: ['#EC4899', '#2563EB'],
        metadata: makeMeta('nonsensical-broken-svg'),
      });
      await writeEmbeddedPng(
        'nonsensical-missing-sheet-and-broken-svg.png',
        makeHazardStripePng(320, [249, 115, 22]),
        artwork,
        '[NONSENSICAL] Unknown sheetId paired with malformed non-SVG customSheetSvg string',
      );
    }

    // =========================================================================
    // 11. nonsensical-corrupt-ztxt-garbage.png
    // Valid PNG with squirrel-coloring-v1 zTXt chunk containing non-zlib random garbage
    // =========================================================================
    {
      const rng = createRng(0xdeadbeef);
      const garbage = new Uint8Array(4096);
      for (let i = 0; i < garbage.length; i++) {
        garbage[i] = Math.floor(rng() * 256);
      }
      // Guarantee first bytes are NOT valid zlib header (0x78)
      garbage[0] = 0xff;
      garbage[1] = 0x00;
      const basePng = makeHazardStripePng(320, [239, 68, 68]);
      const outPng = insertRawChunkBeforeIend(
        basePng,
        'zTXt',
        buildZtxtChunkData(PNG_ARTWORK_KEYWORD, garbage),
      );
      writeRawPng(
        'nonsensical-corrupt-ztxt-garbage.png',
        outPng,
        '[NONSENSICAL] Valid PNG with valid CRC, but squirrel-coloring-v1 zTXt chunk contains non-zlib random garbage (should fail gracefully)',
        'corrupt',
      );
    }

    // =========================================================================
    // 12. nonsensical-corrupt-protobuf-in-ztxt.png
    // Valid PNG + valid zlib + valid "pb2:" magic, followed by corrupt protobuf bytes
    // =========================================================================
    {
      const badProto = new Uint8Array([
        0x70, 0x62, 0x32, 0x3a, // "pb2:"
        0x0a, 0xff, 0xff, 0xff, 0xff, 0x0f, // absurd length-delimited string header (truncated)
        0xde, 0xad, 0xbe, 0xef, 0x00, 0x99, 0x88, 0x77,
      ]);
      const deflated = zlib.deflateSync(badProto);
      const basePng = makeHazardStripePng(320, [168, 85, 247]);
      const outPng = insertRawChunkBeforeIend(
        basePng,
        'zTXt',
        buildZtxtChunkData(PNG_ARTWORK_KEYWORD, deflated),
      );
      writeRawPng(
        'nonsensical-corrupt-protobuf-in-ztxt.png',
        outPng,
        '[NONSENSICAL] Passes PNG + zlib + pb2: magic, then fails protobuf wire decoding on truncated/corrupt bytes',
        'corrupt',
      );
    }

    // =========================================================================
    // 13. nonsensical-legacy-json-unknown-fields.png
    // Legacy tEXt json: chunk stuffed with unknown nonsensical JSON keys + 200 fills
    // =========================================================================
    {
      const ops = [];
      for (let i = 0; i < 200; i++) {
        ops.push(
          makeFill(
            i,
            0.2 + ((i * 0.13) % 0.6),
            0.2 + ((i * 0.21) % 0.6),
            PALETTE[i % PALETTE.length],
            1,
            false,
          ),
        );
      }
      const artwork = create(SavedArtworkSchema, {
        id: 'testdata-nonsensical-legacy-json',
        sheetId: 'color-me-something-logo',
        sheetTitle: '[NONSENSICAL] Legacy JSON + Unknown Fields + 200 Fills',
        customSheetSvg: logoSvg,
        operations: ops,
        cursor: ops.length,
        createdAtMs: BASE_TIMESTAMP,
        updatedAtMs: BASE_TIMESTAMP,
        traceMode: false,
        paletteColors: PALETTE.slice(0, 6),
        metadata: makeMeta('nonsensical-legacy-json'),
      });
      const baseJson = JSON.parse(toJsonString(SavedArtworkSchema, artwork));
      const augmented = {
        ...baseJson,
        nonsenseBanner: 'THIS FILE INTENTIONALLY CONTAINS UNKNOWN NONSENSICAL JSON FIELDS',
        squirrelCount: 9999999,
        favoriteCheese: ['cheddar', 'brie', 'gouda'],
        nestedGibberish: { deeply: { nested: { void: null, flags: [true, false, 'maybe'] } } },
      };
      const textPayload = `json:${JSON.stringify(augmented)}`;
      const basePng = makeHazardStripePng(320, [56, 189, 248]);
      const outPng = insertRawChunkBeforeIend(
        basePng,
        'tEXt',
        buildTextChunkData(PNG_ARTWORK_KEYWORD, textPayload),
      );
      writeRawPng(
        'nonsensical-legacy-json-unknown-fields.png',
        outPng,
        '[NONSENSICAL] Legacy tEXt json: chunk with extra unknown nonsensical JSON fields + 200 fills (tests ignoreUnknownFields)',
        ops.length,
      );
    }

    if (!SKIP_RENDER) {
      const stressFiles = manifest
        .map((m) => m.filename)
        .filter((name) => name.startsWith('stress-'));
      await renderStressPngsWithChrome(stressFiles, PNG_ARTWORK_KEYWORD);
    }

    console.log('\nGenerated & verified testdata files in testdata/:');
    let totalBytes = 0;

    const mockCtx = {
      canvas: { width: 1200, height: 1200 },
      fillStyle: '#000000',
      strokeStyle: '#000000',
      lineWidth: 1,
      lineCap: 'round',
      lineJoin: 'round',
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      ellipse() {},
      rect() {},
      fill() {},
      stroke() {},
      fillRect() {},
    };

    const expectCorrupt = new Set([
      'nonsensical-corrupt-ztxt-garbage.png',
      'nonsensical-corrupt-protobuf-in-ztxt.png',
    ]);
    const expectLegacy = new Set([
      'stress-legacy-text-chunk-1000-strokes.png',
      'nonsensical-legacy-json-unknown-fields.png',
    ]);

    for (const item of manifest) {
      const fullPath = path.join(OUT_DIR, item.filename);
      const fileBytes = new Uint8Array(fs.readFileSync(fullPath));
      if (!isPngBytes(fileBytes)) {
        throw new Error(`${item.filename} failed PNG signature check`);
      }
      const breakdown = inspectPngSizeBreakdown(fileBytes);
      if (!breakdown || !breakdown.width || !breakdown.height) {
        throw new Error(`${item.filename} failed IHDR inspection`);
      }
      const isLegacy = hasLegacyArtworkChunk(fileBytes);
      if (isLegacy !== expectLegacy.has(item.filename)) {
        throw new Error(
          `${item.filename} hasLegacyArtworkChunk=${isLegacy}, expected ${expectLegacy.has(item.filename)}`,
        );
      }

      const t0 = performance.now();
      let status = '';
      if (expectCorrupt.has(item.filename)) {
        let threw = false;
        try {
          await extractArtworkFromPng(fileBytes);
        } catch {
          threw = true;
        }
        if (!threw) {
          throw new Error(`${item.filename} was expected to fail decode, but succeeded`);
        }
        status = 'decode-error (expected)';
      } else {
        const decoded = await extractArtworkFromPng(fileBytes);
        if (!decoded) {
          throw new Error(`${item.filename} returned null from extractArtworkFromPng`);
        }
        const decodeMs = (performance.now() - t0).toFixed(1);
        let totalPoints = 0;
        let fillCount = 0;
        let strokeCount = 0;
        let overLineCount = 0;
        const r0 = performance.now();
        for (const op of decoded.operations) {
          if (op.action.case === 'fill') fillCount++;
          else if (op.action.case === 'stroke') {
            strokeCount++;
            if (op.action.value.paintOverLines) overLineCount++;
            totalPoints += op.action.value.points.length;
            if (item.filename.startsWith('nonsensical-')) {
              renderStrokeToScratch(mockCtx, op.action.value, 1200, 1200);
            }
          }
        }
        const renderSuffix = item.filename.startsWith('nonsensical-')
          ? `, ${(performance.now() - r0).toFixed(1)}ms mock-render`
          : '';
        const overSuffix = overLineCount > 0 ? `, ${overLineCount} over-lines` : '';
        status = `ok (${decodeMs}ms decode${renderSuffix}, ${fillCount} fills, ${strokeCount} strokes${overSuffix}, ${totalPoints.toLocaleString()} pts)`;
      }

      item.bytes = fileBytes.byteLength;
      totalBytes += item.bytes;
      const kb = (item.bytes / 1024).toFixed(1).padStart(7);
      console.log(`  ${kb} KB | ${item.filename.padEnd(50)} | ${status}`);
    }
    console.log(`\nTotal: ${manifest.length} files, ${(totalBytes / 1024).toFixed(1)} KB`);
  } finally {
    await vite.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
