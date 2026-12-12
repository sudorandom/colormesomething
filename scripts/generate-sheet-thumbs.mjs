import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SHEETS_DIR = path.join(ROOT, 'public', 'sheets');
const THUMBS_DIR = path.join(ROOT, 'public', 'sheet-thumbs');
const TMP_PROFILE_DIR = path.join(ROOT, '.cache', 'thumb-gen-chrome');
const MAX_DIM = 220;
const WEBP_QUALITY = 0.62;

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

function collectPendingSheets(force) {
  fs.mkdirSync(THUMBS_DIR, { recursive: true });
  const svgFiles = fs
    .readdirSync(SHEETS_DIR)
    .filter((f) => f.endsWith('.svg'))
    .sort();
  const validThumbNames = new Set(svgFiles.map((f) => f.replace(/\.svg$/i, '.webp')));

  // Remove orphaned thumbnails whose source SVG was deleted
  let pruned = 0;
  for (const existing of fs.readdirSync(THUMBS_DIR)) {
    if (existing.endsWith('.webp') && !validThumbNames.has(existing)) {
      fs.rmSync(path.join(THUMBS_DIR, existing), { force: true });
      pruned += 1;
    }
  }

  const pending = [];
  for (const svgName of svgFiles) {
    const webpName = svgName.replace(/\.svg$/i, '.webp');
    const srcPath = path.join(SHEETS_DIR, svgName);
    const dstPath = path.join(THUMBS_DIR, webpName);
    if (!force && fs.existsSync(dstPath)) {
      const srcStat = fs.statSync(srcPath);
      const dstStat = fs.statSync(dstPath);
      if (dstStat.size > 0 && dstStat.mtimeMs >= srcStat.mtimeMs) {
        continue;
      }
    }
    pending.push({ svgName, webpName });
  }
  return { total: svgFiles.length, pending, pruned };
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
const QUALITY = ${WEBP_QUALITY};

async function renderOne(item) {
  const res = await fetch('/sheets/' + encodeURIComponent(item.svgName));
  if (!res.ok) throw new Error('HTTP ' + res.status);
  let svgText = await res.text();
  if (!/\\bxmlns=/.test(svgText)) {
    svgText = svgText.replace(/<svg\\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  }
  // Ensure explicit viewBox dimensions so small-viewBox SVGs rasterize cleanly at high res
  const vbMatch = svgText.match(/viewBox=["']\\s*([\\d.eE+-]+)[\\s,]+([\\d.eE+-]+)[\\s,]+([\\d.eE+-]+)[\\s,]+([\\d.eE+-]+)\\s*["']/i);
  let targetW = MAX_DIM;
  let targetH = MAX_DIM;
  if (vbMatch) {
    const vbW = parseFloat(vbMatch[3]);
    const vbH = parseFloat(vbMatch[4]);
    if (vbW > 0 && vbH > 0) {
      const scale = MAX_DIM / Math.max(vbW, vbH);
      targetW = Math.max(1, Math.round(vbW * scale));
      targetH = Math.max(1, Math.round(vbH * scale));
      svgText = svgText.replace(/<svg\\b([^>]*)>/i, (m, attrs) => {
        const cleaned = attrs
          .replace(/\\swidth=["'][^"']*["']/gi, '')
          .replace(/\\sheight=["'][^"']*["']/gi, '');
        return '<svg' + cleaned + ' width="' + (targetW * 2) + '" height="' + (targetH * 2) + '">';
      });
    }
  }

  const blobUrl = URL.createObjectURL(new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' }));
  try {
    const img = new Image();
    img.decoding = 'async';
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = () => reject(new Error('Image load failed'));
      img.src = blobUrl;
    });
    if (typeof img.decode === 'function') {
      await img.decode().catch(() => {});
    }
    const natW = img.naturalWidth || targetW;
    const natH = img.naturalHeight || targetH;
    const scale = Math.min(MAX_DIM / natW, MAX_DIM / natH);
    const outW = Math.max(1, Math.round(natW * scale));
    const outH = Math.max(1, Math.round(natH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, outW, outH);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, outW, outH);

    const webpBlob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', QUALITY));
    canvas.width = 0;
    canvas.height = 0;
    if (!webpBlob) throw new Error('WebP encode returned null');

    const uploadRes = await fetch('/upload/' + encodeURIComponent(item.webpName), {
      method: 'POST',
      headers: { 'Content-Type': 'image/webp' },
      body: webpBlob,
    });
    if (!uploadRes.ok) throw new Error('Upload failed ' + uploadRes.status);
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
    if (req.method === 'POST' && url.pathname.startsWith('/upload/')) {
      const name = path.basename(decodeURIComponent(url.pathname.slice('/upload/'.length)));
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const buf = Buffer.concat(chunks);
        fs.writeFileSync(path.join(THUMBS_DIR, name), buf);
        written += 1;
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
  const { total, pending, pruned } = collectPendingSheets(force);
  if (pending.length === 0) {
    if (!silent) {
      console.log(
        `Sheet thumbnails up to date (${total} sheets${pruned > 0 ? `, pruned ${pruned}` : ''}).`,
      );
    }
    return { total, written: 0, failed: 0, pruned };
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
        setTimeout(() => reject(new Error('Timed out generating thumbnails')), 180_000),
      ),
    ]);
    if (!silent) {
      console.log(
        `Generated ${result.written}/${pending.length} sheet thumbnails` +
          (result.failed > 0 ? ` (${result.failed} failed)` : '') +
          (pruned > 0 ? `, pruned ${pruned}` : '') +
          `.`,
      );
    }
    return { total, ...result, pruned };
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

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  const force = process.argv.includes('--force');
  generateSheetThumbs({ force }).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
