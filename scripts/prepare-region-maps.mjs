#!/usr/bin/env node
/**
 * Generates high-contrast numbered region guide images (`.cache/region-guides/<id>.guide.png`)
 * and region metadata (`.cache/region-guides/<id>.regions.json`) for semantic AI coloring.
 *
 * Usage:
 *   node scripts/prepare-region-maps.mjs --missing
 *   node scripts/prepare-region-maps.mjs --ids=id1,id2,...
 *   node scripts/prepare-region-maps.mjs --all [--skip-existing]
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  indexColoredOverrides,
  isColoredSvgFile,
  loadSemanticRegionPlans,
} from './generate-sheet-thumbs.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SHEETS_DIR = path.join(ROOT, 'public', 'sheets');
const MANIFEST_PATH = path.join(ROOT, 'src', 'data', 'sheets.json');
const OUT_DIR = path.join(ROOT, '.cache', 'region-guides');
const TMP_PROFILE_DIR = path.join(ROOT, '.cache', 'region-map-chrome');

const WORK_MAX_DIM = 720;
const CANVAS_PAD_FRAC = 0.03;
const MAX_LABELED_REGIONS = 120;

function findChromeBinary() {
  const candidates = [
    process.env.CHROME_BIN,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].filter(Boolean);
  for (const bin of candidates) {
    if (fs.existsSync(bin)) return bin;
  }
  throw new Error('Could not find Chrome/Chromium binary.');
}

function loadTargetSheets() {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  const args = process.argv.slice(2);
  const idsArg = args.find((a) => a.startsWith('--ids='));
  const wantAll = args.includes('--all');
  const wantMissing = args.includes('--missing');
  const skipExisting = args.includes('--skip-existing');
  const wantedIds = idsArg
    ? new Set(
        idsArg
          .slice('--ids='.length)
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      )
    : null;

  const { byKey: overrides } = wantMissing ? indexColoredOverrides() : { byKey: new Map() };
  const { plans: regionPlans } = wantMissing ? loadSemanticRegionPlans() : { plans: {} };

  const items = [];
  for (const sheet of manifest) {
    if (typeof sheet?.svgUrl !== 'string') continue;
    const m = sheet.svgUrl.match(/\/sheets\/([^/?#]+\.svg)$/i);
    if (!m) continue;
    const svgName = m[1];
    const stem = svgName.replace(/\.svg$/i, '');
    if (wantedIds && !wantedIds.has(sheet.id)) continue;
    if (!wantedIds && !wantAll && !wantMissing) continue;

    if (wantMissing) {
      if (overrides.has(sheet.id.toLowerCase()) || overrides.has(stem.toLowerCase())) continue;
      if (isColoredSvgFile(path.join(SHEETS_DIR, svgName))) continue;
      if (Array.isArray(regionPlans[sheet.id]) && regionPlans[sheet.id].length > 0) continue;
    }

    if (
      skipExisting &&
      fs.existsSync(path.join(OUT_DIR, `${sheet.id}.guide.png`)) &&
      fs.existsSync(path.join(OUT_DIR, `${sheet.id}.regions.json`))
    ) {
      continue;
    }
    items.push({
      id: sheet.id,
      title: sheet.title || sheet.id,
      category: sheet.category || 'other',
      svgName,
    });
  }
  return items;
}

let preparedCount = 0;
function startServer(items) {
  let doneResolve;
  let doneReject;
  const donePromise = new Promise((resolve, reject) => {
    doneResolve = resolve;
    doneReject = reject;
  });

  const html = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Region Guide Gen</title></head>
<body>
<script>
const ITEMS = ${JSON.stringify(items)};
const WORK_MAX_DIM = ${WORK_MAX_DIM};
const CANVAS_PAD_FRAC = ${CANVAS_PAD_FRAC};
const MAX_LABELED_REGIONS = ${MAX_LABELED_REGIONS};

const TINT_HUES = [0, 32, 62, 118, 175, 212, 265, 315, 18, 92, 148, 240, 290, 342];

function hslToRgb(h, s, l) {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0, g = 0, b = 0;
  if (h < 60) { r = c; g = x; }
  else if (h < 120) { r = x; g = c; }
  else if (h < 180) { g = c; b = x; }
  else if (h < 240) { g = x; b = c; }
  else if (h < 300) { r = x; b = c; }
  else { r = c; b = x; }
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

async function loadImageUrl(url) {
  const img = new Image();
  img.decoding = 'async';
  await new Promise((resolve, reject) => {
    img.onload = resolve;
    img.onerror = () => reject(new Error('Image load failed: ' + url));
    img.src = url;
  });
  return img;
}

async function processItem(item) {
  const res = await fetch('/sheets/' + encodeURIComponent(item.svgName));
  if (!res.ok) throw new Error('HTTP ' + res.status);
  let svgText = await res.text();
  if (!/\\bxmlns=/.test(svgText)) {
    svgText = svgText.replace(/<svg\\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  }
  const vbMatch = svgText.match(/viewBox=["']\\s*([\\d.eE+-]+)[\\s,]+([\\d.eE+-]+)[\\s,]+([\\d.eE+-]+)[\\s,]+([\\d.eE+-]+)\\s*["']/i);
  let workW = WORK_MAX_DIM;
  let workH = WORK_MAX_DIM;
  if (vbMatch) {
    const vbW = parseFloat(vbMatch[3]);
    const vbH = parseFloat(vbMatch[4]);
    if (vbW > 0 && vbH > 0) {
      const scale = WORK_MAX_DIM / Math.max(vbW, vbH);
      workW = Math.max(1, Math.round(vbW * scale));
      workH = Math.max(1, Math.round(vbH * scale));
    }
  }
  const pad = Math.round(Math.min(workW, workH) * CANVAS_PAD_FRAC);
  const drawW = Math.max(1, workW - pad * 2);
  const drawH = Math.max(1, workH - pad * 2);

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
    const canvas = document.createElement('canvas');
    canvas.width = workW;
    canvas.height = workH;
    const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, workW, workH);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, pad, pad, drawW, drawH);

    const imgData = ctx.getImageData(0, 0, workW, workH);
    const rgba = imgData.data;
    const n = workW * workH;

    const wallMask = new Uint8Array(n);
    const inkAlpha = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const off = i * 4;
      const lum = 0.299 * rgba[off] + 0.587 * rgba[off + 1] + 0.114 * rgba[off + 2];
      if (lum < 176) wallMask[i] = 1;
      if (lum < 238) inkAlpha[i] = Math.min(1, (238 - lum) / 195);
    }

    // 2-pass Manhattan distance transform from walls (and canvas edges) to find each region's fattest visual center
    const dist = new Uint16Array(n);
    const INF = 65000;
    for (let y = 0; y < workH; y++) {
      const row = y * workW;
      for (let x = 0; x < workW; x++) {
        const idx = row + x;
        if (wallMask[idx] || x === 0 || y === 0 || x === workW - 1 || y === workH - 1) {
          dist[idx] = 0;
        } else {
          let d = INF;
          if (dist[idx - 1] + 1 < d) d = dist[idx - 1] + 1;
          if (dist[idx - workW] + 1 < d) d = dist[idx - workW] + 1;
          dist[idx] = d;
        }
      }
    }
    for (let y = workH - 2; y >= 1; y--) {
      const row = y * workW;
      for (let x = workW - 2; x >= 1; x--) {
        const idx = row + x;
        if (dist[idx] === 0) continue;
        let d = dist[idx];
        if (dist[idx + 1] + 1 < d) d = dist[idx + 1] + 1;
        if (dist[idx + workW] + 1 < d) d = dist[idx + workW] + 1;
        dist[idx] = d;
      }
    }

    // Connected-component BFS
    const labels = new Int32Array(n);
    const queue = new Int32Array(n);
    const rawRegions = [];
    for (let start = 0; start < n; start++) {
      if (wallMask[start] || labels[start] !== 0) continue;
      const regionId = rawRegions.length + 1;
      let head = 0, tail = 0;
      queue[tail++] = start;
      labels[start] = regionId;
      let area = 0, touchesEdge = false, sumX = 0, sumY = 0;
      let minX = workW, maxX = 0, minY = workH, maxY = 0;
      let bestDist = -1, bestX = start % workW, bestY = (start - bestX) / workW;

      while (head < tail) {
        const cur = queue[head++];
        const x = cur % workW;
        const y = (cur - x) / workW;
        area++;
        sumX += x; sumY += y;
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (x === 0 || y === 0 || x === workW - 1 || y === workH - 1) touchesEdge = true;
        const d = dist[cur];
        if (d > bestDist) {
          bestDist = d;
          bestX = x;
          bestY = y;
        }
        if (x > 0) { const nb = cur - 1; if (!wallMask[nb] && labels[nb] === 0) { labels[nb] = regionId; queue[tail++] = nb; } }
        if (x + 1 < workW) { const nb = cur + 1; if (!wallMask[nb] && labels[nb] === 0) { labels[nb] = regionId; queue[tail++] = nb; } }
        if (y > 0) { const nb = cur - workW; if (!wallMask[nb] && labels[nb] === 0) { labels[nb] = regionId; queue[tail++] = nb; } }
        if (y + 1 < workH) { const nb = cur + workW; if (!wallMask[nb] && labels[nb] === 0) { labels[nb] = regionId; queue[tail++] = nb; } }
      }
      rawRegions.push({
        rawId: regionId,
        area,
        areaPct: Number(((area / n) * 100).toFixed(2)),
        touchesEdge,
        cx: sumX / area,
        cy: sumY / area,
        minX, maxX, minY, maxY,
        w: maxX - minX + 1,
        h: maxY - minY + 1,
        seedX: bestX,
        seedY: bestY,
        inscribedRadius: bestDist,
      });
    }

    const minRegionArea = Math.max(20, Math.floor(n * 0.00012));
    // Keep interior regions (and small edge-touching regions < 35% area in case scene touches border)
    const eligible = rawRegions
      .filter((r) => (!r.touchesEdge || r.area / n < 0.35) && r.area >= minRegionArea)
      .sort((a, b) => b.area - a.area)
      .slice(0, MAX_LABELED_REGIONS);

    // Assign compact 1..K display IDs sorted top-to-bottom, left-to-right for natural reading order
    eligible.sort((a, b) => Math.floor(a.seedY / 45) - Math.floor(b.seedY / 45) || a.seedX - b.seedX);
    const rawToDisplay = new Int32Array(rawRegions.length + 1);
    eligible.forEach((r, idx) => {
      r.id = idx + 1;
      rawToDisplay[r.rawId] = r.id;
    });

    // Adjacency between labeled regions
    const adj = Array.from({ length: eligible.length + 1 }, () => new Set());
    const probeStep = Math.max(2, Math.min(6, Math.round(Math.max(workW, workH) / 140)));
    for (let y = probeStep; y < workH - probeStep; y++) {
      const row = y * workW;
      for (let x = probeStep; x < workW - probeStep; x++) {
        const idx = row + x;
        if (!wallMask[idx]) continue;
        const l = rawToDisplay[labels[idx - probeStep]];
        const r = rawToDisplay[labels[idx + probeStep]];
        if (l > 0 && r > 0 && l !== r) { adj[l].add(r); adj[r].add(l); }
        const u = rawToDisplay[labels[idx - probeStep * workW]];
        const d = rawToDisplay[labels[idx + probeStep * workW]];
        if (u > 0 && d > 0 && u !== d) { adj[u].add(d); adj[d].add(u); }
      }
    }

    // Mirror pairing
    const posTolX = workW * 0.045;
    const posTolY = workH * 0.035;
    const mirrorOf = new Int32Array(eligible.length + 1);
    for (let i = 0; i < eligible.length; i++) {
      const a = eligible[i];
      if (mirrorOf[a.id] !== 0) continue;
      if (Math.abs(a.cx - workW * 0.5) < workW * 0.03) continue;
      const targetX = workW - 1 - a.cx;
      let bestId = 0, bestD = Infinity;
      for (let j = i + 1; j < eligible.length; j++) {
        const b = eligible[j];
        if (mirrorOf[b.id] !== 0) continue;
        const ratio = a.area > b.area ? a.area / b.area : b.area / a.area;
        if (ratio > 1.35) continue;
        const dx = Math.abs(b.cx - targetX), dy = Math.abs(b.cy - a.cy);
        if (dx <= posTolX && dy <= posTolY && dx + dy < bestD) {
          bestD = dx + dy;
          bestId = b.id;
        }
      }
      if (bestId > 0) {
        mirrorOf[a.id] = bestId;
        mirrorOf[bestId] = a.id;
      }
    }

    // Paint subtle distinct pastel tint per labeled region underneath crisp dark outlines
    const tintRgb = new Array(eligible.length + 1);
    for (let id = 1; id <= eligible.length; id++) {
      const hue = TINT_HUES[(id - 1) % TINT_HUES.length];
      tintRgb[id] = hslToRgb(hue, 0.55, 0.88);
    }

    const out = new Uint8ClampedArray(rgba);
    for (let i = 0; i < n; i++) {
      const disp = rawToDisplay[labels[i]];
      if (disp <= 0) continue;
      const fill = tintRgb[disp];
      const off = i * 4;
      const ink = inkAlpha[i];
      if (ink <= 0.001) {
        out[off] = fill[0]; out[off + 1] = fill[1]; out[off + 2] = fill[2]; out[off + 3] = 255;
      } else {
        const inv = 1 - ink;
        out[off] = Math.round(fill[0] * inv + rgba[off] * ink);
        out[off + 1] = Math.round(fill[1] * inv + rgba[off + 1] * ink);
        out[off + 2] = Math.round(fill[2] * inv + rgba[off + 2] * ink);
        out[off + 3] = 255;
      }
    }
    const outData = ctx.createImageData(workW, workH);
    outData.data.set(out);
    ctx.putImageData(outData, 0, 0);

    // Stamp crisp numbered pills at each region's fattest visual center
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const r of eligible) {
      const label = String(r.id);
      const fontSize = r.inscribedRadius >= 18 ? 13 : r.inscribedRadius >= 10 ? 11 : 9.5;
      ctx.font = '700 ' + fontSize + 'px -apple-system, BlinkMacSystemFont, sans-serif';
      const tw = ctx.measureText(label).width;
      const pillW = Math.max(fontSize + 4, tw + 6);
      const pillH = fontSize + 4;
      const px = Math.max(pillW / 2 + 2, Math.min(workW - pillW / 2 - 2, r.seedX));
      const py = Math.max(pillH / 2 + 2, Math.min(workH - pillH / 2 - 2, r.seedY));

      ctx.beginPath();
      ctx.roundRect(px - pillW / 2, py - pillH / 2, pillW, pillH, 4);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
      ctx.fill();
      ctx.lineWidth = 1.1;
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.72)';
      ctx.stroke();

      ctx.fillStyle = '#0f172a';
      ctx.fillText(label, px, py + 0.5);
    }

    const pngBlob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    const pngBuf = await pngBlob.arrayBuffer();
    const bytes = new Uint8Array(pngBuf);
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode(...bytes.subarray(i, Math.min(i + chunk, bytes.length)));
    }
    const pngBase64 = btoa(bin);

    const meta = {
      id: item.id,
      title: item.title,
      category: item.category,
      width: workW,
      height: workH,
      regions: eligible.map((r) => ({
        id: r.id,
        areaPct: r.areaPct,
        touchesEdge: r.touchesEdge,
        bbox: [
          Number(((r.minX / workW) * 100).toFixed(1)),
          Number(((r.minY / workH) * 100).toFixed(1)),
          Number(((r.maxX / workW) * 100).toFixed(1)),
          Number(((r.maxY / workH) * 100).toFixed(1)),
        ],
        seedX: Number(((r.seedX + 0.5) / workW).toFixed(4)),
        seedY: Number(((r.seedY + 0.5) / workH).toFixed(4)),
        mirrorOf: mirrorOf[r.id] || null,
        neighbors: Array.from(adj[r.id]).sort((a, b) => a - b),
      })),
    };

    const up = await fetch('/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: item.id, pngBase64, meta }),
    });
    if (!up.ok) throw new Error('Upload failed: ' + up.status);
    canvas.width = 0;
    canvas.height = 0;
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

(async () => {
  for (const item of ITEMS) {
    await processItem(item);
  }
  await fetch('/done', { method: 'POST' });
})().catch(async (err) => {
  await fetch('/error', { method: 'POST', body: String(err && err.stack || err) });
});
</script>
</body>
</html>`;

  const server = http.createServer((req, res) => {
    const urlPath = (req.url || '/').split('?')[0];
    if (urlPath === '/' || urlPath === '/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }
    if (urlPath.startsWith('/sheets/')) {
      const name = path.basename(decodeURIComponent(urlPath.slice('/sheets/'.length)));
      const full = path.join(SHEETS_DIR, name);
      if (!fs.existsSync(full)) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'image/svg+xml; charset=utf-8' });
      res.end(fs.readFileSync(full));
      return;
    }
    if (urlPath === '/upload' && req.method === 'POST') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        try {
          const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          fs.mkdirSync(OUT_DIR, { recursive: true });
          fs.writeFileSync(
            path.join(OUT_DIR, `${payload.id}.guide.png`),
            Buffer.from(payload.pngBase64, 'base64'),
          );
          fs.writeFileSync(
            path.join(OUT_DIR, `${payload.id}.regions.json`),
            JSON.stringify(payload.meta, null, 2) + '\n',
            'utf8',
          );
          preparedCount += 1;
          if (preparedCount % 50 === 0 || preparedCount === items.length) {
            console.log(`  prepared ${preparedCount}/${items.length} region guides`);
          }
          res.writeHead(200);
          res.end('ok');
        } catch (err) {
          res.writeHead(500);
          res.end(String(err));
        }
      });
      return;
    }
    if (urlPath === '/done' && req.method === 'POST') {
      res.writeHead(200);
      res.end('ok');
      doneResolve();
      return;
    }
    if (urlPath === '/error' && req.method === 'POST') {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        res.writeHead(200);
        res.end('ok');
        doneReject(new Error(Buffer.concat(chunks).toString('utf8')));
      });
      return;
    }
    res.writeHead(404);
    res.end('Not found');
  });

  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port, donePromise });
    });
    server.on('error', reject);
  });
}

const items = loadTargetSheets();
if (items.length === 0) {
  if (process.argv.includes('--missing') || process.argv.includes('--skip-existing')) {
    console.log('All bundled sheets already have region plans or numbered guides.');
    process.exit(0);
  }
  console.error('No matching sheets found. Pass --missing, --ids=..., or --all.');
  process.exit(1);
}

fs.rmSync(TMP_PROFILE_DIR, { recursive: true, force: true });
fs.mkdirSync(TMP_PROFILE_DIR, { recursive: true });
const chromeBin = findChromeBinary();
const { server, port, donePromise } = await startServer(items);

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

try {
  await Promise.race([
    donePromise,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error('Timed out preparing region guides')), 300_000),
    ),
  ]);
  console.log(`Prepared ${items.length} region guides in ${OUT_DIR}`);
} finally {
  chrome.kill('SIGTERM');
  server.close();
  setTimeout(() => {
    try {
      fs.rmSync(TMP_PROFILE_DIR, { recursive: true, force: true });
    } catch {
      // ignore
    }
    process.exit(0);
  }, 200);
}
