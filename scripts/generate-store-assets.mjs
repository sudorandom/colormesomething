import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DIST_DIR = path.join(ROOT, 'dist-app');
const CAPTURE_DIR = path.join(ROOT, '.cache', 'store-captures');
const STORE_DIR = path.join(ROOT, 'store-assets');
const PUBLIC_DIR = path.join(ROOT, 'public');
const README_SCREENSHOTS_DIR = path.join(ROOT, 'docs', 'screenshots');

const SKIP_CAPTURE = process.argv.includes('--skip-capture');
const VIEWPORTS_ARG = process.argv.find((arg) => arg.startsWith('--viewports='));
const SELECTED_VIEWPORTS = VIEWPORTS_ARG
  ? new Set(
      VIEWPORTS_ARG.slice('--viewports='.length)
        .split(',')
        .map((v) => v.trim().toLowerCase())
        .filter(Boolean),
    )
  : null;
const ALL_STORE_LOCALES = ['en', 'da', 'de', 'es', 'fr'];
const LOCALES_ARG = process.argv.find((arg) => arg.startsWith('--locales='));
const STORE_LOCALES = LOCALES_ARG
  ? LOCALES_ARG.slice('--locales='.length)
      .split(',')
      .map((v) => v.trim().toLowerCase())
      .filter((v) => ALL_STORE_LOCALES.includes(v))
  : ALL_STORE_LOCALES;
if (STORE_LOCALES.length === 0) {
  throw new Error(`No valid locales in ${LOCALES_ARG}. Supported: ${ALL_STORE_LOCALES.join(', ')}`);
}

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

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
};

function startStaticServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
      let relPath = decodeURIComponent(urlObj.pathname);
      if (relPath === '/') relPath = '/index.html';
      let filePath = path.join(DIST_DIR, relPath);
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(DIST_DIR, 'index.html');
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port });
    });
  });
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
  const userDataDir = path.join(CAPTURE_DIR, `.chrome-profile-${Date.now()}`);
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
      '--mute-audio',
      '--disable-background-networking',
      '--disable-default-apps',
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function evalJs(cdp, expression) {
  const res = await cdp.send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (res.exceptionDetails) {
    throw new Error(res.exceptionDetails.text || JSON.stringify(res.exceptionDetails));
  }
  return res.result?.value;
}

async function waitForCanvasReady(cdp) {
  for (let i = 0; i < 60; i++) {
    const ready = await evalJs(
      cdp,
      `(() => {
        const canvases = Array.from(document.querySelectorAll('canvas'));
        if (canvases.length < 2) return false;
        const rect = canvases[0].getBoundingClientRect();
        const loading = document.querySelector('.canvas-loading, .canvas-spinner');
        return rect.width > 100 && rect.height > 100 && !loading;
      })()`,
    );
    if (ready) {
      await sleep(320);
      return;
    }
    await sleep(120);
  }
}

async function clickPoint(cdp, x, y) {
  await cdp.send('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x,
    y,
    button: 'none',
    buttons: 0,
  });
  await cdp.send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x,
    y,
    button: 'left',
    buttons: 1,
    clickCount: 1,
  });
  await sleep(18);
  await cdp.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x,
    y,
    button: 'left',
    buttons: 0,
    clickCount: 1,
  });
}

async function dragStroke(cdp, points) {
  if (points.length < 2) return;
  const [first, ...rest] = points;
  await cdp.send('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: first.x,
    y: first.y,
    button: 'none',
    buttons: 0,
  });
  await cdp.send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: first.x,
    y: first.y,
    button: 'left',
    buttons: 1,
    clickCount: 1,
  });
  for (const pt of rest) {
    await sleep(8);
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: pt.x,
      y: pt.y,
      button: 'left',
      buttons: 1,
    });
  }
  await sleep(12);
  const last = rest[rest.length - 1];
  await cdp.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: last.x,
    y: last.y,
    button: 'left',
    buttons: 0,
    clickCount: 1,
  });
}

async function pressKey(cdp, key) {
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key,
    text: key.length === 1 ? key : '',
  });
  await sleep(14);
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key });
}

async function findFillTargetsWithBg(cdp, maxRegions = 110) {
  return evalJs(
    cdp,
    `(() => {
      const outline =
        document.querySelector('canvas.canvas-layer-line') ||
        document.querySelectorAll('canvas')[2] ||
        document.querySelectorAll('canvas')[0];
      if (!outline) return { interior: [], background: [] };
      const rect = outline.getBoundingClientRect();
      const w = outline.width;
      const h = outline.height;
      const ctx = outline.getContext('2d', { willReadFrequently: true });
      if (!ctx) return { interior: [], background: [] };
      const img = ctx.getImageData(0, 0, w, h).data;

      const gw = 200;
      const gh = Math.round(200 * (h / w));
      const blocked = new Uint8Array(gw * gh);
      for (let gy = 0; gy < gh; gy++) {
        for (let gx = 0; gx < gw; gx++) {
          const sx = Math.floor(((gx + 0.5) / gw) * w);
          const sy = Math.floor(((gy + 0.5) / gh) * h);
          const idx = (sy * w + sx) * 4;
          const a = img[idx + 3];
          const lum = 0.299 * img[idx] + 0.587 * img[idx + 1] + 0.114 * img[idx + 2];
          if (a > 60 && lum < 190) blocked[gy * gw + gx] = 1;
        }
      }

      const safe = new Uint8Array(gw * gh);
      for (let gy = 0; gy < gh; gy++) {
        for (let gx = 0; gx < gw; gx++) {
          let hit = 0;
          for (let dy = -1; dy <= 1 && !hit; dy++) {
            for (let dx = -1; dx <= 1 && !hit; dx++) {
              const nx = gx + dx, ny = gy + dy;
              if (nx < 0 || ny < 0 || nx >= gw || ny >= gh || blocked[ny * gw + nx]) hit = 1;
            }
          }
          safe[gy * gw + gx] = hit ? 0 : 1;
        }
      }

      const dockRects = Array.from(
        document.querySelectorAll('.pk-dock, .notes-top-bar'),
      ).map((el) => el.getBoundingClientRect());
      const isOccluded = (sx, sy) =>
        dockRects.some(
          (r) =>
            r.width > 0 &&
            r.height > 0 &&
            sx >= r.left - 8 &&
            sx <= r.right + 8 &&
            sy >= r.top - 8 &&
            sy <= r.bottom + 8,
        );

      const visited = new Uint8Array(gw * gh);
      const interior = [];
      const background = [];
      const queue = new Int32Array(gw * gh);

      for (let gy = 2; gy < gh - 2; gy++) {
        for (let gx = 2; gx < gw - 2; gx++) {
          const start = gy * gw + gx;
          if (!safe[start] || visited[start]) continue;
          let head = 0, tail = 0;
          queue[tail++] = start;
          visited[start] = 1;
          let sumX = 0, sumY = 0, count = 0;
          let touchesEdge = false;
          while (head < tail) {
            const cur = queue[head++];
            const cx = cur % gw;
            const cy = (cur - cx) / gw;
            if (cx <= 4 || cy <= 4 || cx >= gw - 5 || cy >= gh - 5) touchesEdge = true;
            sumX += cx;
            sumY += cy;
            count++;
            const dirs = [cur - 1, cur + 1, cur - gw, cur + gw];
            for (const nxt of dirs) {
              if (nxt >= 0 && nxt < gw * gh && safe[nxt] && !visited[nxt]) {
                visited[nxt] = 1;
                queue[tail++] = nxt;
              }
            }
          }
          if (count < 5) continue;

          // Pick a representative unoccluded point inside the region:
          // - interior regions: closest pixel to centroid
          // - background regions touching edge: closest pixel to top-left open margin (0.06, 0.08)
          const targetX = touchesEdge ? gw * 0.06 : sumX / count;
          const targetY = touchesEdge ? gh * 0.08 : sumY / count;
          let bestPt = -1;
          let bestDist = Infinity;
          for (let i = 0; i < tail; i++) {
            const p = queue[i];
            const px = p % gw;
            const py = (p - px) / gw;
            const sx = rect.left + ((px + 0.5) / gw) * rect.width;
            const sy = rect.top + ((py + 0.5) / gh) * rect.height;
            if (isOccluded(sx, sy)) continue;
            const d = (px - targetX) ** 2 + (py - targetY) ** 2;
            if (d < bestDist) {
              bestDist = d;
              bestPt = p;
            }
          }
          if (bestPt === -1) continue;
          const bx = bestPt % gw;
          const by = (bestPt - bx) / gw;
          const screenX = rect.left + ((bx + 0.5) / gw) * rect.width;
          const screenY = rect.top + ((by + 0.5) / gh) * rect.height;
          const entry = {
            count,
            touchesEdge,
            gx: bx / gw,
            gy: by / gh,
            x: screenX,
            y: screenY,
          };
          if (touchesEdge) background.push(entry);
          else interior.push(entry);
        }
      }

      interior.sort((a, b) => b.count - a.count);
      background.sort((a, b) => b.count - a.count);
      return {
        interior: interior.slice(0, ${maxRegions}),
        background: background.slice(0, 6),
      };
    })()`,
  );
}

async function findFillTargets(cdp, maxRegions = 110) {
  const { interior } = await findFillTargetsWithBg(cdp, maxRegions);
  return interior;
}

async function setDockAnchor(cdp, anchor) {
  await evalJs(
    cdp,
    `localStorage.setItem('color-me-something-dock-v1', ${JSON.stringify(JSON.stringify(anchor))})`,
  );
}

async function waitForGalleryThumbsReady(cdp, minImages = 4) {
  for (let i = 0; i < 60; i++) {
    const ready = await evalJs(
      cdp,
      `(() => {
        const root = document.querySelector('.gallery-view');
        if (!root) return false;
        const placeholders = root.querySelectorAll('.thumb-placeholder');
        if (placeholders.length > 0) return false;
        const imgs = Array.from(root.querySelectorAll('img'));
        if (imgs.length < ${minImages}) return false;
        return imgs.every((img) => img.complete && img.naturalWidth > 0);
      })()`,
    );
    if (ready) {
      await sleep(260);
      return;
    }
    await sleep(140);
  }
}

/**
 * Samples smooth vector geometry directly from the sheet's SVG file using the
 * browser's native SVGGeometryElement.getPointAtLength() so Trace Mode captures
 * show crisp, natural hand-traced strokes hugging the non-photo blue guide.
 */
async function sampleSvgTraceStrokes(cdp, svgPathUrl) {
  return evalJs(
    cdp,
    `(async () => {
      const outline =
        document.querySelector('canvas.canvas-layer-line') ||
        document.querySelectorAll('canvas')[2] ||
        document.querySelectorAll('canvas')[0];
      if (!outline) return [];
      const rect = outline.getBoundingClientRect();
      const resp = await fetch(${JSON.stringify(svgPathUrl)});
      const svgText = await resp.text();
      const holder = document.createElement('div');
      holder.style.position = 'fixed';
      holder.style.left = '-9999px';
      holder.style.top = '-9999px';
      holder.style.visibility = 'hidden';
      holder.innerHTML = svgText;
      document.body.appendChild(holder);

      const svg = holder.querySelector('svg');
      if (!svg) {
        holder.remove();
        return [];
      }
      const vb = (svg.getAttribute('viewBox') || '0 0 100 100').trim().split(/[\\s,]+/).map(Number);
      const [vbX, vbY, vbW, vbH] = vb.length === 4 ? vb : [0, 0, 100, 100];

      const els = Array.from(svg.querySelectorAll('path'));
      const strokes = [];

      // Authentic kid-drawn tracing wobble: smooth low-frequency drift off the blue guide,
      // occasional hand corrections, slight stroke overlaps/gaps, and playful overshoots
      let seed = 137;
      const rand = () => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return (seed / 0xffffffff) - 0.5;
      };

      const wobbleBase = rect.width * 0.0125;

      const toScreenRaw = (pt, ctm) => {
        const x = ctm ? ctm.a * pt.x + ctm.c * pt.y + ctm.e : pt.x;
        const y = ctm ? ctm.b * pt.x + ctm.d * pt.y + ctm.f : pt.y;
        const nx = (x - vbX) / vbW;
        const ny = (y - vbY) / vbH;
        // prepareLineArt applies a 3% margin pad around the SVG
        const u = 0.03 + nx * 0.94;
        const v = 0.03 + ny * 0.94;
        return {
          x: rect.left + u * rect.width,
          y: rect.top + v * rect.height,
        };
      };

      const addKidWobble = (rawPts, ampScale = 1.0) => {
        const amp = wobbleBase * ampScale;
        const p1 = rand() * Math.PI * 2;
        const p2 = rand() * Math.PI * 2;
        const p3 = rand() * Math.PI * 2;
        const p4 = rand() * Math.PI * 2;
        let driftX = rand() * amp * 0.6;
        let driftY = rand() * amp * 0.6;
        return rawPts.map((pt, i) => {
          const t = rawPts.length > 1 ? i / (rawPts.length - 1) : 0;
          driftX = driftX * 0.86 + rand() * amp * 0.42;
          driftY = driftY * 0.86 + rand() * amp * 0.42;
          const waveX =
            Math.sin(t * 9.5 + p1) * amp * 0.65 +
            Math.sin(t * 21.0 + p2) * amp * 0.25 +
            driftX;
          const waveY =
            Math.cos(t * 8.2 + p3) * amp * 0.65 +
            Math.sin(t * 19.5 + p4) * amp * 0.25 +
            driftY;
          return {
            x: pt.x + waveX,
            y: pt.y + waveY,
          };
        });
      };

      // Trace the actual apple FIRST: outer silhouette of apple + stem + leaves (index 8),
      // split into 4 slightly overlapping kid strokes with natural pencil lifts,
      // followed by the cute eyes (15, 16) and smile (17). Outer tablet & stylus stay pale blue.
      const svgNs = 'http://www.w3.org/2000/svg';
      const buildProbe = (idx) => {
        const el = els[idx];
        if (!el) return null;
        const fullD = el.getAttribute('d') || '';
        const outerD = fullD.split(/[Zz]/)[0].trim();
        if (!outerD) return null;
        const probe = document.createElementNS(svgNs, 'path');
        probe.setAttribute('d', outerD + 'Z');
        svg.appendChild(probe);
        return probe;
      };

      // 1) Main apple body + stem + leaves in 4 overlapping kid-drawn strokes
      const appleProbe = buildProbe(8);
      if (appleProbe) {
        const len = appleProbe.getTotalLength();
        const rootCtm = svg.getScreenCTM();
        const elCtm = appleProbe.getScreenCTM();
        const relCtm = rootCtm && elCtm ? rootCtm.inverse().multiply(elCtm) : null;
        const spans = [
          [0.0, 0.29],
          [0.26, 0.56],
          [0.53, 0.81],
          [0.78, 1.03],
        ];
        for (const [s0, s1] of spans) {
          const steps = 42;
          const raw = [];
          for (let i = 0; i <= steps; i++) {
            const frac = (s0 + ((s1 - s0) * i) / steps) % 1;
            const p = appleProbe.getPointAtLength(len * frac);
            raw.push(toScreenRaw(p, relCtm));
          }
          strokes.push(addKidWobble(raw, 1.15));
        }
        appleProbe.remove();
      }

      // 2) Cute eyes & smile (slightly wobbly kid circles & grin)
      for (const idx of [15, 16, 17]) {
        const probe = buildProbe(idx);
        if (!probe) continue;
        const len = probe.getTotalLength();
        if (!Number.isFinite(len) || len < 14) {
          probe.remove();
          continue;
        }
        const rootCtm = svg.getScreenCTM();
        const elCtm = probe.getScreenCTM();
        const relCtm = rootCtm && elCtm ? rootCtm.inverse().multiply(elCtm) : null;
        const steps = 28;
        const raw = [];
        for (let i = 0; i <= steps; i++) {
          const p = probe.getPointAtLength((len * i) / steps);
          raw.push(toScreenRaw(p, relCtm));
        }
        strokes.push(addKidWobble(raw, 0.72));
        probe.remove();
      }

      holder.remove();
      return strokes;
    })()`,
  );
}

async function readCornerAlpha(cdp) {
  return evalJs(
    cdp,
    `(() => {
      const paint =
        document.querySelector('canvas.canvas-layer-paint') ||
        document.querySelectorAll('canvas')[0];
      if (!paint) return 0;
      const ctx = paint.getContext('2d', { willReadFrequently: true });
      if (!ctx) return 0;
      return ctx.getImageData(4, 4, 1, 1).data[3];
    })()`,
  );
}

/**
 * Clicks an interior region safely: if a hairline SVG gap causes the flood fill
 * to leak into the canvas corner background, immediately clicks Undo so interior
 * coloring never accidentally floods the outer background.
 */
async function fillInteriorSafely(cdp, colorKey, x, y) {
  const before = await readCornerAlpha(cdp);
  await pressKey(cdp, colorKey);
  await clickPoint(cdp, x, y);
  await sleep(16);
  if (before === 0) {
    const after = await readCornerAlpha(cdp);
    if (after > 0) {
      await evalJs(
        cdp,
        `(() => {
          const btn = document.querySelector('button[aria-label="Undo"]');
          if (btn) btn.click();
        })()`,
      );
      await sleep(18);
      return false;
    }
  }
  return true;
}

async function moveMouseOffCanvas(cdp) {
  await cdp.send('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: -20,
    y: -20,
    button: 'none',
    buttons: 0,
  });
  await sleep(40);
}

async function getPaperRect(cdp) {
  return evalJs(
    cdp,
    `(() => {
      const canvases = Array.from(document.querySelectorAll('canvas'));
      const c = canvases.find((el) => el.getBoundingClientRect().width > 120);
      if (!c) return null;
      const r = c.getBoundingClientRect();
      return { x: r.left, y: r.top, w: r.width, h: r.height };
    })()`,
  );
}

async function selectFillTool(cdp) {
  await evalJs(
    cdp,
    `(() => {
      if (!document.querySelector('.brush-picker-popover')) {
        document.querySelector('.pk-tools-menu-btn')?.click();
      }
    })()`,
  );
  await sleep(180);
  await evalJs(
    cdp,
    `(() => {
      const tabs = Array.from(document.querySelectorAll('.brush-picker-rail-btn'));
      tabs[3]?.click(); // Paint tab includes Fill Bucket at top
    })()`,
  );
  await sleep(140);
  await evalJs(
    cdp,
    `(() => {
      document.querySelector('.brush-picker-card-fill')?.click();
    })()`,
  );
  await sleep(140);
}

async function openBrushPicker(cdp, tabIndex = 4) {
  await evalJs(
    cdp,
    `(() => {
      if (!document.querySelector('.brush-picker-popover')) {
        document.querySelector('.pk-tools-menu-btn')?.click();
      }
    })()`,
  );
  await sleep(220);
  await evalJs(
    cdp,
    `(() => {
      const tabs = Array.from(document.querySelectorAll('.brush-picker-rail-btn'));
      tabs[${tabIndex}]?.click();
    })()`,
  );
  await sleep(240);
}

async function selectBrushFromPicker(cdp, tabIndex, cardIndex) {
  await openBrushPicker(cdp, tabIndex);
  await evalJs(
    cdp,
    `(() => {
      const cards = Array.from(document.querySelectorAll('.brush-picker-card'));
      cards[${cardIndex}]?.click();
    })()`,
  );
  await sleep(180);
}

async function setEdgeSlider(cdp, kind, fracFromBottom) {
  const rect = await evalJs(
    cdp,
    `(() => {
      const el = document.querySelector('.edge-slider-${kind}');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width * 0.5, y: r.bottom - r.height * ${fracFromBottom} };
    })()`,
  );
  if (rect) {
    await clickPoint(cdp, rect.x, rect.y);
    await sleep(100);
  }
}

async function drawArcStroke(cdp, paper, u0, v0, u1, v1, bendV, steps = 16) {
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const u = u0 + (u1 - u0) * t;
    const v = v0 + (v1 - v0) * t + Math.sin(t * Math.PI) * bendV;
    pts.push({
      x: paper.x + paper.w * u,
      y: paper.y + paper.h * v,
    });
  }
  await dragStroke(cdp, pts);
  await sleep(60);
}

async function paintSpacePupBrushShowcase(cdp, name) {
  const pupTargets = await findFillTargetsWithBg(cdp, 70);
  console.log(
    `  [${name}] Filling & painting Space Pup Brush Showcase (${pupTargets.interior.length} cells + ${pupTargets.background.length} bg)`,
  );
  await selectFillTool(cdp);
  for (let i = 0; i < pupTargets.interior.length; i++) {
    const r = pupTargets.interior[i];
    const dist = Math.hypot(r.gx - 0.5, r.gy - 0.46);
    const key =
      dist < 0.22
        ? i % 3 === 0
          ? '3'
          : '4'
        : r.gy > 0.62
          ? i % 3 === 0
            ? '6'
            : '5'
          : i % 2 === 0
            ? '1'
            : '5';
    await pressKey(cdp, key);
    await clickPoint(cdp, r.x, r.y);
    await sleep(11);
  }
  // Fill deep cosmic sky background (darken swatch 2 once for rich midnight contrast)
  await pressKey(cdp, '2');
  await evalJs(
    cdp,
    `(() => {
      const darkBtn = document.querySelector('.pk-shade-dot-darker');
      darkBtn?.click();
    })()`,
  );
  await sleep(80);
  for (const bg of pupTargets.background) {
    await clickPoint(cdp, bg.x, bg.y);
    await sleep(12);
  }
  await sleep(160);

  const paper = await getPaperRect(cdp);
  if (paper) {
    // 1. Soft Watercolor nebula glow across upper-left cosmic sky (Paint tab 3, card 1 = Watercolor)
    await selectBrushFromPicker(cdp, 3, 1);
    await setEdgeSlider(cdp, 'size', 0.62);
    await setEdgeSlider(cdp, 'opacity', 0.62);
    await pressKey(cdp, '1');
    await drawArcStroke(cdp, paper, 0.08, 0.24, 0.40, 0.14, -0.05, 16);

    // 2. Luminous Neon orbital arc framing upper sky (Fun tab 4, card 1 = Neon)
    await selectBrushFromPicker(cdp, 4, 1);
    await setEdgeSlider(cdp, 'size', 0.34);
    await setEdgeSlider(cdp, 'opacity', 0.95);
    await pressKey(cdp, '4');
    await drawArcStroke(cdp, paper, 0.10, 0.17, 0.88, 0.15, -0.08, 18);

    // 3. Sparkling Glitter stardust swoop across upper-right sky (Fun tab 4, card 0 = Glitter)
    await selectBrushFromPicker(cdp, 4, 0);
    await setEdgeSlider(cdp, 'size', 0.44);
    await setEdgeSlider(cdp, 'opacity', 0.95);
    await pressKey(cdp, '4');
    await drawArcStroke(cdp, paper, 0.58, 0.14, 0.92, 0.30, -0.04, 16);

    // 4. Warm Oil Pastel glow near lower-left ground (Sketch tab 1, card 3 = Oil Pastel)
    await selectBrushFromPicker(cdp, 1, 3);
    await setEdgeSlider(cdp, 'size', 0.36);
    await pressKey(cdp, '6');
    await drawArcStroke(cdp, paper, 0.10, 0.84, 0.34, 0.88, -0.03, 14);
  }
  await sleep(220);
}

async function capturePng(cdp, outPath) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(outPath, Buffer.from(data, 'base64'));
}

async function setAppLocale(cdp, locale) {
  await evalJs(
    cdp,
    `(() => {
      try {
        window.localStorage.setItem('cms.language.v1', ${JSON.stringify(locale)});
        window.dispatchEvent(new StorageEvent('storage', { key: 'cms.language.v1', newValue: ${JSON.stringify(locale)} }));
      } catch {}
    })()`,
  );
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    const lang = await evalJs(cdp, `document.documentElement.lang`);
    if (lang === locale) break;
    await sleep(35);
  }
  await evalJs(
    cdp,
    `new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))`,
  );
  await sleep(60);
}

async function captureLocalizedScene(cdp, name, suffix) {
  for (const locale of STORE_LOCALES) {
    await setAppLocale(cdp, locale);
    const locPath = path.join(CAPTURE_DIR, `${name}-${suffix}-${locale}.png`);
    await capturePng(cdp, locPath);
    if (locale === 'en') {
      fs.copyFileSync(locPath, path.join(CAPTURE_DIR, `${name}-${suffix}.png`));
    }
  }
  if (STORE_LOCALES[STORE_LOCALES.length - 1] !== 'en') {
    await setAppLocale(cdp, 'en');
  }
}

async function captureViewportSuite(cdp, baseUrl, profile) {
  const { name, width, height, dpr, mobile } = profile;
  await cdp.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-color-scheme', value: 'dark' }],
  });
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: dpr,
    mobile,
    screenWidth: width,
    screenHeight: height,
  });

  // Atomically clear all origin storage (IndexedDB + localStorage + caches) while off-origin
  await cdp.send('Page.navigate', { url: 'about:blank' });
  await sleep(160);
  await cdp.send('Storage.clearDataForOrigin', {
    origin: baseUrl,
    storageTypes: 'all',
  });
  await sleep(140);
  await cdp.send('Page.navigate', { url: `${baseUrl}/sheet/nature-stained-glass-mountain` });
  await waitForCanvasReady(cdp);

  // --- SCENE 1 (Hero): Partially-done Squirrel with Acorn (bottom dock), then finished w/ sunny bg for My Book ---
  // Palette: 1=#C46B34 (auburn), 2=#E6A85C (belly/tail accent), 3=#7C4A2D (acorn/branch), 4=#4F9D4A (leaves), 5=#E63946 (mushrooms), 6=#F4C430 (warm sunny bg)
  await setDockAnchor(cdp, { rx: 0.5, ry: 1, edge: 'bottom', orientation: 'horizontal' });
  await cdp.send('Page.navigate', { url: `${baseUrl}/sheet/squirrel` });
  await waitForCanvasReady(cdp);

  const squirrelTargets = await findFillTargetsWithBg(cdp, 80);
  const squirrelColorKey = (r, i) => {
    if (r.gy > 0.72) return r.count < 40 ? '5' : '4';
    if (r.gx > 0.55 && r.gy > 0.40 && r.gy < 0.72) return i % 2 === 0 ? '3' : '2';
    if (r.gx < 0.42 && r.gy < 0.68) return i % 3 === 0 ? '2' : '1';
    return i % 3 === 0 ? '2' : '1';
  };
  // Partially done: squirrel body, tail, and acorn colored; lower branch, leaves, mushrooms & bg crisp white
  const squirrelPartial = squirrelTargets.interior.filter((r) => r.gy < 0.66);
  const squirrelRest = squirrelTargets.interior.filter((r) => !(r.gy < 0.66));
  console.log(
    `  [${name}] Filling Squirrel with Acorn (${squirrelPartial.length} partial + ${squirrelRest.length} finish + ${squirrelTargets.background.length} bg)`,
  );
  for (let i = 0; i < squirrelPartial.length; i++) {
    const r = squirrelPartial[i];
    await fillInteriorSafely(cdp, squirrelColorKey(r, i), r.x, r.y);
  }
  await pressKey(cdp, '1');
  await moveMouseOffCanvas(cdp);
  await sleep(360);
  await captureLocalizedScene(cdp, name, '1-hero');

  // Finish Squirrel completely (leaves, branch, mushrooms + warm sunny yellow background) for My Book
  for (let i = 0; i < squirrelRest.length; i++) {
    const r = squirrelRest[i];
    await fillInteriorSafely(cdp, squirrelColorKey(r, i + squirrelPartial.length), r.x, r.y);
  }
  for (const bg of squirrelTargets.background) {
    await pressKey(cdp, '6');
    await clickPoint(cdp, bg.x, bg.y);
    await sleep(14);
  }
  await sleep(480);

  // --- SCENE 2 (Framed Brushes Showcase): Space Pup with Watercolor, Neon, Glitter, Oil Pastel + Brush Picker open ---
  const isLandscapeViewport = width > height;
  await setDockAnchor(
    cdp,
    isLandscapeViewport
      ? { rx: 1, ry: 0.5, edge: 'right', orientation: 'vertical' }
      : { rx: 0.5, ry: 1, edge: 'bottom', orientation: 'horizontal' },
  );
  await cdp.send('Page.navigate', { url: `${baseUrl}/sheet/space-bold-moon-rover` });
  await waitForCanvasReady(cdp);
  await paintSpacePupBrushShowcase(cdp, name);
  // Pick vivid sky cyan so live brush previews pop in the Brush Picker (Fun tab: Glitter, Neon, Rainbow, Splatter)
  await pressKey(cdp, '1');
  await openBrushPicker(cdp, 4);
  await moveMouseOffCanvas(cdp);
  await sleep(360);
  await captureLocalizedScene(cdp, name, '2-brushes');
  await selectFillTool(cdp);
  await sleep(240);

  // --- SCENE 3 (Full-bleed Coloring): Mountain Waterfall with Watercolor & Glitter touches ---
  // On large screens (desktop/iPad), show the movable right-edge vertical dock;
  // on small phone screens (<= 680px), keep the fixed bottom horizontal dock that users actually see.
  // Palette: 1=#38BDF8 (sky/waterfall), 2=#2563EB (deep water/peaks), 3=#2B9348 (pines), 4=#FFE14D (sun), 5=#8AC926 (meadow), 6=#94A3B8 (rocks)
  const canMoveDock = width > 680;
  await setDockAnchor(
    cdp,
    canMoveDock
      ? { rx: 1, ry: 0.5, edge: 'right', orientation: 'vertical' }
      : { rx: 0.5, ry: 1, edge: 'bottom', orientation: 'horizontal' },
  );
  await cdp.send('Page.navigate', { url: `${baseUrl}/sheet/nature-mountain-waterfall` });
  await waitForCanvasReady(cdp);
  await selectFillTool(cdp);

  const waterfallRegions = await findFillTargets(cdp, 120);
  const waterfallPartial = waterfallRegions.filter((r) => r.gy < 0.62 || r.gx < 0.48);
  console.log(
    `  [${name}] Filling Mountain Waterfall partially with moved dock (${waterfallPartial.length}/${waterfallRegions.length} cells)`,
  );
  for (let i = 0; i < waterfallPartial.length; i++) {
    const r = waterfallPartial[i];
    let key;
    if (r.gy < 0.28 && r.gx > 0.62) {
      key = '4';
    } else if (r.gy < 0.34) {
      key = r.count < 35 ? '4' : '1';
    } else if (r.gy < 0.56) {
      key = Math.abs(r.gx - 0.5) < 0.16 ? '1' : i % 3 === 0 ? '6' : '2';
    } else if (r.gx < 0.34 || r.gx > 0.68) {
      key = i % 2 === 0 ? '3' : '5';
    } else {
      key = r.count > 70 ? '1' : '2';
    }
    await fillInteriorSafely(cdp, key, r.x, r.y);
  }
  // Subtle Watercolor sky wash & Glitter waterfall mist accents (with Watercolor active so Edge Sliders show active state)
  const wfPaper = await getPaperRect(cdp);
  if (wfPaper) {
    await selectBrushFromPicker(cdp, 4, 0); // Glitter mist on waterfall splash
    await setEdgeSlider(cdp, 'size', 0.32);
    await pressKey(cdp, '1');
    await drawArcStroke(cdp, wfPaper, 0.43, 0.64, 0.57, 0.64, -0.02, 12);

    await selectBrushFromPicker(cdp, 3, 1); // Watercolor sky wash behind top sky
    await setEdgeSlider(cdp, 'size', 0.58);
    await setEdgeSlider(cdp, 'opacity', 0.48);
    await pressKey(cdp, '1');
    await drawArcStroke(cdp, wfPaper, 0.14, 0.16, 0.52, 0.14, -0.02, 14);
  }
  await moveMouseOffCanvas(cdp);
  await sleep(460);
  await captureLocalizedScene(cdp, name, '2-color');
  await selectFillTool(cdp);
  await sleep(240);

  // --- SCENE 3 (Full-bleed Replay): Completed Dragon Hatching Day (w/ sky background!) scrubbed to 50% ---
  // Palette: 1=#2B9348 (dragon green), 2=#9333EA (wing/scales), 3=#F77F00 (belly/horns), 4=#FFE14D (egg/accents), 5=#38BDF8 (sky background), 6=#EC4899 (cheeks/stars)
  await setDockAnchor(cdp, { rx: 0.5, ry: 1, edge: 'bottom', orientation: 'horizontal' });
  await cdp.send('Page.navigate', { url: `${baseUrl}/sheet/mythical-dragon-hatchling` });
  await waitForCanvasReady(cdp);

  const dragonTargets = await findFillTargetsWithBg(cdp, 125);
  // Sort interior regions center-outward so Replay builds dragon -> egg -> sky cleanly
  dragonTargets.interior.sort((a, b) => {
    const da = Math.hypot(a.gx - 0.5, a.gy - 0.5);
    const db = Math.hypot(b.gx - 0.5, b.gy - 0.5);
    if (Math.abs(da - db) > 0.04) return da - db;
    return a.gy - b.gy;
  });
  console.log(
    `  [${name}] Filling Dragon Hatching Day completely (${dragonTargets.interior.length} cells + ${dragonTargets.background.length} bg)`,
  );
  for (let i = 0; i < dragonTargets.interior.length; i++) {
    const r = dragonTargets.interior[i];
    let key;
    if (r.gy > 0.58) {
      key = r.count > 80 ? '4' : i % 3 === 0 ? '3' : '4';
    } else if (Math.abs(r.gx - 0.5) > 0.24) {
      key = i % 2 === 0 ? '2' : '6';
    } else if (r.count < 28) {
      key = i % 3 === 0 ? '3' : i % 3 === 1 ? '6' : '4';
    } else {
      key = i % 4 === 0 ? '3' : '1';
    }
    await fillInteriorSafely(cdp, key, r.x, r.y);
  }
  // Color the full sky background LAST so at 50% replay the canvas is clean white and at 100% it has bright blue sky
  for (const bg of dragonTargets.background) {
    await pressKey(cdp, '5');
    await clickPoint(cdp, bg.x, bg.y);
    await sleep(14);
  }
  await pressKey(cdp, '1');
  await moveMouseOffCanvas(cdp);
  await sleep(500);
  await capturePng(cdp, path.join(CAPTURE_DIR, `${name}-dragon-done.png`));

  // Open Replay Steps, pause, and scrub to 50% halfway through the completed Dragon
  await evalJs(
    cdp,
    `(() => {
      const moreBtn = document.querySelector('button[aria-label="More options"]');
      if (moreBtn) moreBtn.click();
    })()`,
  );
  await sleep(240);
  const clickedReplay = await evalJs(
    cdp,
    `(() => {
      const btns = Array.from(document.querySelectorAll('button'));
      const replay = btns.find((el) => /^replay/i.test((el.textContent || '').trim()));
      if (replay) {
        replay.click();
        return true;
      }
      return false;
    })()`,
  );
  console.log(`  [${name}] Opened Replay Timeline:`, clickedReplay);
  await sleep(950);
  await evalJs(
    cdp,
    `(() => {
      const pauseBtn = document.querySelector('button[aria-label="Pause replay"]');
      if (pauseBtn) pauseBtn.click();
    })()`,
  );
  await sleep(220);
  const trackPt = await evalJs(
    cdp,
    `(() => {
      const track = document.querySelector('.replay-filmstrip-track');
      if (!track) return null;
      const r = track.getBoundingClientRect();
      return { x: r.left + r.width * 0.50, y: r.top + r.height * 0.5 };
    })()`,
  );
  if (trackPt) {
    await clickPoint(cdp, trackPt.x, trackPt.y);
  }
  await moveMouseOffCanvas(cdp);
  await sleep(420);
  await captureLocalizedScene(cdp, name, '3-replay');

  await evalJs(
    cdp,
    `(() => {
      const doneBtn = document.querySelector('.replay-done-btn');
      if (doneBtn) doneBtn.click();
    })()`,
  );
  await sleep(280);

  // --- SCENE 4 (Framed Trace Mode): Actual apple traced first over iPad & Apple guide ---
  await cdp.send('Page.navigate', { url: `${baseUrl}/sheet/ipad-apple?mode=trace` });
  await waitForCanvasReady(cdp);

  const traceStrokes = await sampleSvgTraceStrokes(cdp, '/sheets/ipad-apple.svg');
  console.log(`  [${name}] Tracing iPad & Apple (${traceStrokes.length} apple strokes)`);
  for (const pts of traceStrokes) {
    await dragStroke(cdp, pts);
    await sleep(16);
  }
  await moveMouseOffCanvas(cdp);
  await sleep(480);
  await captureLocalizedScene(cdp, name, '4-trace');

  // --- EXTRA ARTWORK 5 (for My Book): Completed Birthday Cake & Drink (with sky blue background!) ---
  // (Space Pup was already painted with cosmic Watercolor/Neon/Glitter in Scene 2!)
  // Palette: 1=#EC4899 (frosting), 2=#FFE14D (cake/lemon), 3=#38BDF8 (sky bg), 4=#E63946 (cherry/stripe), 5=#F77F00 (drink), 6=#8AC926 (leaf/lime)
  await selectFillTool(cdp);
  await cdp.send('Page.navigate', { url: `${baseUrl}/sheet/food-cake-and-juice` });
  await waitForCanvasReady(cdp);
  await selectFillTool(cdp);

  const cakeTargets = await findFillTargetsWithBg(cdp, 95);
  console.log(
    `  [${name}] Filling Birthday Cake & Drink completely (${cakeTargets.interior.length} cells + ${cakeTargets.background.length} bg)`,
  );
  for (let i = 0; i < cakeTargets.interior.length; i++) {
    const r = cakeTargets.interior[i];
    const key =
      r.gx > 0.58
        ? i % 3 === 0
          ? '5'
          : i % 3 === 1
            ? '6'
            : '2'
        : r.gy < 0.45
          ? i % 2 === 0
            ? '4'
            : '2'
          : i % 3 === 0
            ? '1'
            : i % 3 === 1
              ? '2'
              : '4';
    await pressKey(cdp, key);
    await clickPoint(cdp, r.x, r.y);
    await sleep(11);
  }
  for (const bg of cakeTargets.background) {
    await pressKey(cdp, '3');
    await clickPoint(cdp, bg.x, bg.y);
    await sleep(12);
  }
  await sleep(460);

  // --- EXTRA ARTWORK 7 (for My Book): Partially-done Spring Easter Basket ---
  // Palette: 1=#FFE14D (yellow), 2=#F9A8D4 (pink), 3=#38BDF8 (blue), 4=#8AC926 (green), 5=#9333EA (lavender), 6=#B4693E (basket)
  await cdp.send('Page.navigate', { url: `${baseUrl}/sheet/holiday-easter-basket` });
  await waitForCanvasReady(cdp);

  const basketRegions = await findFillTargets(cdp, 95);
  const basketPartial = basketRegions.filter((r) => r.gy < 0.56);
  console.log(
    `  [${name}] Filling Spring Easter Basket partially (${basketPartial.length}/${basketRegions.length} cells)`,
  );
  for (let i = 0; i < basketPartial.length; i++) {
    const r = basketPartial[i];
    const key = ['1', '2', '3', '4', '5'][i % 5];
    await fillInteriorSafely(cdp, key, r.x, r.y);
  }
  await sleep(460);

  // --- EXTRA ARTWORK 8 (for My Book): Completed Backyard Birdhouse (with sky blue background!) ---
  // Palette: 1=#E63946 (roof), 2=#F77F00 (trim), 3=#FFE14D (house), 4=#2B9348 (grass/post), 5=#38BDF8 (sky bg), 6=#9333EA (accent)
  await cdp.send('Page.navigate', { url: `${baseUrl}/sheet/everyday-cozy-rainy-window` });
  await waitForCanvasReady(cdp);

  const birdhouseTargets = await findFillTargetsWithBg(cdp, 55);
  console.log(
    `  [${name}] Filling Backyard Birdhouse completely (${birdhouseTargets.interior.length} cells + ${birdhouseTargets.background.length} bg)`,
  );
  for (let i = 0; i < birdhouseTargets.interior.length; i++) {
    const r = birdhouseTargets.interior[i];
    const key = r.gy < 0.38 ? '1' : r.gy < 0.68 ? (i % 2 === 0 ? '3' : '2') : '4';
    await fillInteriorSafely(cdp, key, r.x, r.y);
  }
  for (const bg of birdhouseTargets.background) {
    await pressKey(cdp, '5');
    await clickPoint(cdp, bg.x, bg.y);
    await sleep(12);
  }
  await sleep(460);

  // --- EXTRA ARTWORK 9 (for My Book): Partially-done Surfer Riding a Big Wave ---
  // Palette: 1=#2563EB (deep wave), 2=#38BDF8 (surf), 3=#00A896 (teal), 4=#F77F00 (surfboard), 5=#FFE14D (sun), 6=#E63946 (swimwear)
  await cdp.send('Page.navigate', { url: `${baseUrl}/sheet/people-cozy-artist-loft` });
  await waitForCanvasReady(cdp);

  const surferRegions = await findFillTargets(cdp, 95);
  const surferPartial = surferRegions.filter((r) => r.gy < 0.58 || r.gx < 0.46);
  console.log(
    `  [${name}] Filling Surfer Riding a Wave partially (${surferPartial.length}/${surferRegions.length} cells)`,
  );
  for (let i = 0; i < surferPartial.length; i++) {
    const r = surferPartial[i];
    const key =
      r.gx > 0.34 && r.gx < 0.64 && r.gy > 0.25 && r.gy < 0.64
        ? i % 3 === 0
          ? '4'
          : i % 3 === 1
            ? '6'
            : '5'
        : i % 3 === 0
          ? '1'
          : i % 3 === 1
            ? '2'
            : '3';
    await pressKey(cdp, key);
    await clickPoint(cdp, r.x, r.y);
    await sleep(11);
  }
  await sleep(460);

  // --- EXTRA ARTWORK 10 (for My Book): Partially-done Monarch Butterfly (1 stained-glass accent) ---
  await cdp.send('Page.navigate', { url: `${baseUrl}/sheet/animals-nordic-ocean-whale` });
  await waitForCanvasReady(cdp);

  const monarchRegions = await findFillTargets(cdp, 110);
  const monarchPartial = monarchRegions.filter((r) => r.gx + r.gy * 0.72 < 1.0);
  console.log(
    `  [${name}] Filling Monarch Butterfly partially (${monarchPartial.length}/${monarchRegions.length} cells)`,
  );
  for (let i = 0; i < monarchPartial.length; i++) {
    const r = monarchPartial[i];
    const dx = Math.abs(r.gx - 0.5);
    const dy = r.gy - 0.5;
    const dist = Math.hypot(dx, dy);
    let key;
    if (dx < 0.045 && r.gy > 0.36 && r.gy < 0.68) {
      key = r.gy < 0.44 ? '6' : '5';
    } else if (dx < 0.34 && r.gy > 0.30 && r.gy < 0.72 && dist < 0.34) {
      key = r.count < 45 ? '2' : i % 3 === 0 ? '6' : '1';
    } else {
      key = i % 2 === 0 ? '3' : '4';
    }
    await pressKey(cdp, key);
    await clickPoint(cdp, r.x, r.y);
    await sleep(11);
  }
  await sleep(550);

  // --- SCENE 5 (Full-bleed Gallery): Interleaved "All" Pages browser ---
  await evalJs(
    cdp,
    `(() => {
      const btn = document.querySelector('.notes-pages-btn');
      if (btn) btn.click();
    })()`,
  );
  await sleep(450);
  await evalJs(
    cdp,
    `(() => {
      const pills = Array.from(document.querySelectorAll('.category-pill'));
      const allPill = pills.find((el) => {
        const label = el.querySelector('.category-pill-label');
        return /^all$/i.test(((label ? label.textContent : el.textContent) || '').trim());
      });
      if (allPill) allPill.click();
    })()`,
  );
  await sleep(320);
  await waitForGalleryThumbsReady(cdp, 6);
  await captureLocalizedScene(cdp, name, '5-pages');

  // --- SCENE 6 (Full-bleed My Book): Selection of 10 varied completed & partially-done drawings ---
  await evalJs(
    cdp,
    `(() => {
      const tabs = Array.from(document.querySelectorAll('.gallery-view .gallery-tab'));
      const bookTab = tabs.find((el) => /my book/i.test(el.textContent || ''));
      if (bookTab) bookTab.click();
    })()`,
  );
  await sleep(450);
  await waitForGalleryThumbsReady(cdp, 10);
  await captureLocalizedScene(cdp, name, '6-my-book');
}

/**
 * Captures the 4 desktop README screenshots under docs/screenshots/ (1440x900)
 * covering light mode, dark mode with right-docked vertical palette, Trace Mode
 * with the Tracing Guide popover open, and the interleaved Pages gallery.
 */
async function captureReadmeScreenshots(cdp, baseUrl) {
  fs.mkdirSync(README_SCREENSHOTS_DIR, { recursive: true });
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
    screenWidth: 1440,
    screenHeight: 900,
  });

  // Start from a clean origin so saved counts and dock state are deterministic
  await cdp.send('Page.navigate', { url: 'about:blank' });
  await sleep(140);
  await cdp.send('Storage.clearDataForOrigin', {
    origin: baseUrl,
    storageTypes: 'all',
  });
  await sleep(120);

  // 1) Light mode coloring studio (Squirrel with Acorn, bottom dock)
  await cdp.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-color-scheme', value: 'light' }],
  });
  await cdp.send('Page.navigate', { url: `${baseUrl}/sheet/squirrel` });
  await waitForCanvasReady(cdp);
  await setDockAnchor(cdp, { rx: 0.5, ry: 1, edge: 'bottom', orientation: 'horizontal' });
  await cdp.send('Page.navigate', { url: `${baseUrl}/sheet/squirrel` });
  await waitForCanvasReady(cdp);

  const squirrelTargets = await findFillTargetsWithBg(cdp, 80);
  const squirrelPartial = squirrelTargets.interior.filter((r) => r.gy < 0.66);
  console.log(`  [readme] Capturing coloring-light.png (${squirrelPartial.length} cells)`);
  for (let i = 0; i < squirrelPartial.length; i++) {
    const r = squirrelPartial[i];
    const key =
      r.gy > 0.72
        ? r.count < 40
          ? '5'
          : '4'
        : r.gx > 0.55 && r.gy > 0.40 && r.gy < 0.72
          ? i % 2 === 0
            ? '3'
            : '2'
          : i % 3 === 0
            ? '2'
            : '1';
    await fillInteriorSafely(cdp, key, r.x, r.y);
  }
  await pressKey(cdp, '1');
  await moveMouseOffCanvas(cdp);
  await sleep(360);
  await capturePng(cdp, path.join(README_SCREENSHOTS_DIR, 'coloring-light.png'));

  // 2) Dark mode with right-docked vertical palette + subtle Watercolor & Glitter touches (Mountain Waterfall)
  await cdp.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-color-scheme', value: 'dark' }],
  });
  await setDockAnchor(cdp, { rx: 1, ry: 0.5, edge: 'right', orientation: 'vertical' });
  await cdp.send('Page.navigate', { url: `${baseUrl}/sheet/nature-mountain-waterfall` });
  await waitForCanvasReady(cdp);
  await selectFillTool(cdp);

  const waterfallRegions = await findFillTargets(cdp, 120);
  const waterfallPartial = waterfallRegions.filter((r) => r.gy < 0.62 || r.gx < 0.48);
  console.log(`  [readme] Capturing coloring-dark.png (${waterfallPartial.length} cells)`);
  for (let i = 0; i < waterfallPartial.length; i++) {
    const r = waterfallPartial[i];
    let key;
    if (r.gy < 0.28 && r.gx > 0.62) {
      key = '4';
    } else if (r.gy < 0.34) {
      key = r.count < 35 ? '4' : '1';
    } else if (r.gy < 0.56) {
      key = Math.abs(r.gx - 0.5) < 0.16 ? '1' : i % 3 === 0 ? '6' : '2';
    } else if (r.gx < 0.34 || r.gx > 0.68) {
      key = i % 2 === 0 ? '3' : '5';
    } else {
      key = r.count > 70 ? '1' : '2';
    }
    await fillInteriorSafely(cdp, key, r.x, r.y);
  }
  const readmeWfPaper = await getPaperRect(cdp);
  if (readmeWfPaper) {
    await selectBrushFromPicker(cdp, 4, 0); // Glitter waterfall splash
    await setEdgeSlider(cdp, 'size', 0.32);
    await pressKey(cdp, '1');
    await drawArcStroke(cdp, readmeWfPaper, 0.43, 0.64, 0.57, 0.64, -0.02, 12);

    await selectBrushFromPicker(cdp, 3, 1); // Watercolor sky wash
    await setEdgeSlider(cdp, 'size', 0.58);
    await setEdgeSlider(cdp, 'opacity', 0.48);
    await pressKey(cdp, '1');
    await drawArcStroke(cdp, readmeWfPaper, 0.14, 0.16, 0.52, 0.14, -0.02, 14);
  }
  await moveMouseOffCanvas(cdp);
  await sleep(360);
  await capturePng(cdp, path.join(README_SCREENSHOTS_DIR, 'coloring-dark.png'));

  // 2b) Dark mode Brushes & Brush Picker Showcase (Space Pup with Watercolor, Neon, Glitter, Oil Pastel)
  await setDockAnchor(cdp, { rx: 1, ry: 0.5, edge: 'right', orientation: 'vertical' });
  await cdp.send('Page.navigate', { url: `${baseUrl}/sheet/space-bold-moon-rover` });
  await waitForCanvasReady(cdp);
  await paintSpacePupBrushShowcase(cdp, 'readme');
  await pressKey(cdp, '1');
  await openBrushPicker(cdp, 4);
  await moveMouseOffCanvas(cdp);
  await sleep(340);
  console.log('  [readme] Capturing brushes-picker.png');
  await capturePng(cdp, path.join(README_SCREENSHOTS_DIR, 'brushes-picker.png'));

  // Also refresh public/beta-preview-light.webp and public/beta-preview-dark.webp from fresh README captures
  try {
    const cwebpBin = ['/opt/homebrew/bin/cwebp', '/usr/local/bin/cwebp', '/usr/bin/cwebp'].find((b) =>
      fs.existsSync(b),
    ) || 'cwebp';
    execFileSync(
      cwebpBin,
      ['-q', '84', '-resize', '960', '0', path.join(README_SCREENSHOTS_DIR, 'coloring-light.png'), '-o', path.join(PUBLIC_DIR, 'beta-preview-light.webp')],
      { stdio: 'ignore' },
    );
    execFileSync(
      cwebpBin,
      ['-q', '84', '-resize', '960', '0', path.join(README_SCREENSHOTS_DIR, 'coloring-dark.png'), '-o', path.join(PUBLIC_DIR, 'beta-preview-dark.webp')],
      { stdio: 'ignore' },
    );
    console.log('  [readme] Updated public/beta-preview-light.webp & public/beta-preview-dark.webp');
  } catch (err) {
    console.warn('  [readme] Skipped beta-preview WebP update (cwebp unavailable):', err.message);
  }

  // 3) Light mode Trace Mode with adjustable Tracing Guide popover open
  await cdp.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-color-scheme', value: 'light' }],
  });
  await setDockAnchor(cdp, { rx: 0.5, ry: 1, edge: 'bottom', orientation: 'horizontal' });
  await cdp.send('Page.navigate', { url: `${baseUrl}/sheet/ipad-apple?mode=trace` });
  await waitForCanvasReady(cdp);

  const traceStrokes = await sampleSvgTraceStrokes(cdp, '/sheets/ipad-apple.svg');
  console.log(`  [readme] Capturing trace-mode.png (${traceStrokes.length} strokes)`);
  for (const pts of traceStrokes) {
    await dragStroke(cdp, pts);
    await sleep(16);
  }
  await evalJs(
    cdp,
    `(() => {
      const btn = document.querySelector('button.notes-sheet-mode-btn');
      if (btn) btn.click();
    })()`,
  );
  await moveMouseOffCanvas(cdp);
  await sleep(320);
  await capturePng(cdp, path.join(README_SCREENSHOTS_DIR, 'trace-mode.png'));

  // 4) Light mode Pages gallery (interleaved All collection + My Pages special pill)
  await evalJs(
    cdp,
    `(() => {
      const btn = document.querySelector('.notes-pages-btn');
      if (btn) btn.click();
    })()`,
  );
  await sleep(420);
  await evalJs(
    cdp,
    `(() => {
      const pills = Array.from(document.querySelectorAll('.category-pill'));
      const allPill = pills.find((el) => {
        const label = el.querySelector('.category-pill-label');
        return /^all$/i.test(((label ? label.textContent : el.textContent) || '').trim());
      });
      if (allPill) allPill.click();
    })()`,
  );
  await sleep(280);
  await waitForGalleryThumbsReady(cdp, 6);
  console.log('  [readme] Capturing pages-gallery.png');
  await capturePng(cdp, path.join(README_SCREENSHOTS_DIR, 'pages-gallery.png'));
}

function readDataUri(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const mime = ext === '.svg' ? 'image/svg+xml' : 'image/png';
  const b64 = fs.readFileSync(filePath).toString('base64');
  return `data:${mime};base64,${b64}`;
}

function readLogoMarkDataUri(svgPath) {
  const raw = fs.readFileSync(svgPath, 'utf8');
  // Strip the rounded-square tile background and crop tightly around the flower + crayon mark
  const markOnly = raw
    .replace(/viewBox="0 0 512 512"/, 'viewBox="14 36 470 450"')
    .replace(/<rect[^>]*id="icon-bg"[^>]*\/>/, '');
  return `data:image/svg+xml;base64,${Buffer.from(markOnly).toString('base64')}`;
}

async function renderHtmlToPng(cdp, html, width, height, outPath) {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
    screenWidth: width,
    screenHeight: height,
  });
  await cdp.send('Page.setDocumentContent', {
    frameId: (await cdp.send('Page.getFrameTree')).frameTree.frame.id,
    html,
  });
  await evalJs(
    cdp,
    `Promise.all(
      Array.from(document.images).map((img) =>
        img.complete ? Promise.resolve() : new Promise((r) => { img.onload = img.onerror = r; })
      )
    )`,
  );
  await sleep(80);
  await capturePng(cdp, outPath);
}

const SLIDE_COPY_BY_LOCALE = {
  en: {
    '01-hero': {
      eyebrow: '1,000+ PAGES  ·  15+ BRUSHES  ·  TRACE',
      headline: 'Just open and\nstart coloring.',
      subtitle: 'Tap to fill, or paint with watercolor, pastel, charcoal, neon, and glitter.',
    },
    '02-brushes': {
      eyebrow: '15+ EXPRESSIVE BRUSHES',
      headline: 'Watercolor, pastel,\nneon & glitter.',
      subtitle: 'Pick from realistic brushes with live previews, edge sliders, and smooth smudging.',
    },
    '05-trace': {
      eyebrow: 'TRACE MODE',
      headline: 'Learn to draw\nany page.',
      subtitle: 'Fade any outline into a soft blue guide and trace over it at your own pace.',
    },
  },
  da: {
    '01-hero': {
      eyebrow: '1.000+ SIDER  ·  15+ PENSLER  ·  TEGN AF',
      headline: 'Åbn og begynd\nat farvelægge.',
      subtitle: 'Tryk for at fylde, eller mal med akvarel, pastel, kul, neon og glimmer.',
    },
    '02-brushes': {
      eyebrow: '15+ UDTRYKSFULDE PENSLER',
      headline: 'Akvarel, pastel,\nneon & glimmer.',
      subtitle: 'Vælg realistiske pensler med live-forhåndsvisning, kantskydere og blød udtværing.',
    },
    '05-trace': {
      eyebrow: 'TEGN AF',
      headline: 'Lær at tegne\nenhver side.',
      subtitle: 'Dæmp stregerne til en blød blå guide og tegn af i dit eget tempo.',
    },
  },
  de: {
    '01-hero': {
      eyebrow: '1.000+ SEITEN  ·  15+ PINSEL  ·  ABPAUSEN',
      headline: 'Öffnen und\ndirekt ausmalen.',
      subtitle: 'Tippen zum Füllen oder malen mit Aquarell, Pastell, Kohle, Neon und Glitzer.',
    },
    '02-brushes': {
      eyebrow: '15+ AUSDRUCKSSTARKE PINSEL',
      headline: 'Aquarell, Pastell,\nNeon & Glitzer.',
      subtitle: 'Wähle realistische Pinsel mit Live-Vorschau, Randreglern und weichem Verwischen.',
    },
    '05-trace': {
      eyebrow: 'ABPAUSEN',
      headline: 'Lerne jede\nSeite zu zeichnen.',
      subtitle: 'Verwandle Linien in eine sanfte blaue Vorlage und pause in deinem eigenen Tempo ab.',
    },
  },
  es: {
    '01-hero': {
      eyebrow: '1.000+ PÁGINAS  ·  15+ PINCELES  ·  CALCAR',
      headline: 'Solo abre y\nempieza a colorear.',
      subtitle: 'Toca para rellenar o pinta con acuarela, pastel, carbón, neón y purpurina.',
    },
    '02-brushes': {
      eyebrow: '15+ PINCELES EXPRESIVOS',
      headline: 'Acuarela, pastel,\nneón y purpurina.',
      subtitle: 'Elige pinceles realistas con vistas previas, controles laterales y difuminado suave.',
    },
    '05-trace': {
      eyebrow: 'MODO CALCAR',
      headline: 'Aprende a dibujar\ncada página.',
      subtitle: 'Convierte cualquier contorno en una guía azul suave y calca a tu propio ritmo.',
    },
  },
  fr: {
    '01-hero': {
      eyebrow: '1 000+ PAGES  ·  15+ PINCEAUX  ·  DÉCALQUER',
      headline: 'Ouvrez et\ncommencez à colorier.',
      subtitle: 'Touchez pour remplir ou peignez à l’aquarelle, au pastel, au néon et aux paillettes.',
    },
    '02-brushes': {
      eyebrow: '15+ PINCEAUX EXPRESSIFS',
      headline: 'Aquarelle, pastel,\nnéon & paillettes.',
      subtitle: 'Choisissez des pinceaux réalistes avec aperçu en direct, curseurs latéraux et estompe.',
    },
    '05-trace': {
      eyebrow: 'DÉCALQUER',
      headline: 'Apprenez à dessiner\nchaque page.',
      subtitle: 'Transformez chaque tracé en guide bleu doux et décalquez à votre rythme.',
    },
  },
};

const FEATURE_GRAPHIC_COPY_BY_LOCALE = {
  en: {
    pill: '1,000+ Pages · 15+ Brushes · Works Offline',
    tagline: 'Color, paint, and trace across 1,000+ pages or import your own photos.',
    chips: ['15+ Brushes', '1,000+ Pages', 'Trace Mode', 'Stroke Replay'],
  },
  da: {
    pill: '1.000+ sider · 15+ pensler · Virker offline',
    tagline: 'Farvelæg, mal og tegn af på 1.000+ sider eller importer dine egne fotos.',
    chips: ['15+ pensler', '1.000+ sider', 'Tegn af', 'Afspil streger'],
  },
  de: {
    pill: '1.000+ Seiten · 15+ Pinsel · Offline nutzbar',
    tagline: 'Ausmalen, malen und abpausen auf 1.000+ Seiten oder eigene Fotos importieren.',
    chips: ['15+ Pinsel', '1.000+ Seiten', 'Abpausen', 'Wiedergabe'],
  },
  es: {
    pill: '1.000+ páginas · 15+ pinceles · Sin conexión',
    tagline: 'Colorea, pinta y calca en más de 1.000 páginas o importa tus propias fotos.',
    chips: ['15+ pinceles', '1.000+ páginas', 'Calcar', 'Reproducir'],
  },
  fr: {
    pill: '1 000+ pages · 15+ pinceaux · Hors ligne',
    tagline: 'Coloriez, peignez et décalquez sur plus de 1 000 pages ou importez vos photos.',
    chips: ['15+ pinceaux', '1 000+ pages', 'Décalquer', 'Revoir'],
  },
};

function resolveLocalizedSlide(slide, locale) {
  if (!slide.framed) return slide;
  const localized = SLIDE_COPY_BY_LOCALE[locale]?.[slide.slug] ?? SLIDE_COPY_BY_LOCALE.en[slide.slug];
  return { ...slide, ...localized };
}

function getLocaleStoreDirs(locale) {
  if (locale === 'en') {
    return {
      iphone: path.join(STORE_DIR, 'ios-iphone'),
      androidPhone: path.join(STORE_DIR, 'android-phone'),
      ipad: path.join(STORE_DIR, 'ios-ipad'),
      androidTablet: path.join(STORE_DIR, 'android-tablet'),
      featureGraphic: path.join(STORE_DIR, 'android-feature-graphic.png'),
    };
  }
  const base = path.join(STORE_DIR, 'localized', locale);
  return {
    iphone: path.join(base, 'ios-iphone'),
    androidPhone: path.join(base, 'android-phone'),
    ipad: path.join(base, 'ios-ipad'),
    androidTablet: path.join(base, 'android-tablet'),
    featureGraphic: path.join(base, 'android-feature-graphic.png'),
  };
}

function resolveCapturePath(viewportName, suffix, locale) {
  const localizedPath = path.join(CAPTURE_DIR, `${viewportName}-${suffix}-${locale}.png`);
  if (fs.existsSync(localizedPath)) return localizedPath;
  return path.join(CAPTURE_DIR, `${viewportName}-${suffix}.png`);
}

const SLIDES = [
  {
    slug: '01-hero',
    captureSuffix: '1-hero',
    framed: true,
    eyebrow: '1,000+ PAGES  ·  15+ BRUSHES  ·  TRACE',
    headline: 'Just open and\nstart coloring.',
    subtitle: 'Tap to fill, or paint with watercolor, pastel, charcoal, neon, and glitter.',
    bg: 'radial-gradient(circle at 18% 12%, rgba(245, 158, 11, 0.18) 0%, rgba(245, 158, 11, 0) 48%), linear-gradient(180deg, #141519 0%, #0D0E12 100%)',
    accent: '#FDE047',
    pillBg: 'rgba(251, 191, 36, 0.16)',
    pillBorder: 'rgba(253, 224, 71, 0.34)',
  },
  {
    slug: '02-brushes',
    captureSuffix: '2-brushes',
    framed: true,
    eyebrow: '15+ EXPRESSIVE BRUSHES',
    headline: 'Watercolor, pastel,\nneon & glitter.',
    subtitle: 'Pick from realistic brushes with live previews, edge sliders, and smooth smudging.',
    bg: 'radial-gradient(circle at 82% 14%, rgba(168, 85, 247, 0.22) 0%, rgba(168, 85, 247, 0) 50%), linear-gradient(180deg, #15141C 0%, #0D0E12 100%)',
    accent: '#D8B4FE',
    pillBg: 'rgba(168, 85, 247, 0.18)',
    pillBorder: 'rgba(216, 180, 254, 0.36)',
  },
  {
    slug: '03-color',
    captureSuffix: '2-color',
    framed: false,
  },
  {
    slug: '04-replay',
    captureSuffix: '3-replay',
    framed: false,
  },
  {
    slug: '05-trace',
    captureSuffix: '4-trace',
    framed: true,
    eyebrow: 'TRACE MODE',
    headline: 'Learn to draw\nany page.',
    subtitle: 'Fade any outline into a soft blue guide and trace over it at your own pace.',
    bg: 'radial-gradient(circle at 80% 14%, rgba(59, 130, 246, 0.20) 0%, rgba(59, 130, 246, 0) 48%), linear-gradient(180deg, #13151B 0%, #0C0E13 100%)',
    accent: '#93C5FD',
    pillBg: 'rgba(96, 165, 250, 0.16)',
    pillBorder: 'rgba(147, 197, 253, 0.34)',
  },
  {
    slug: '06-pages',
    captureSuffix: '5-pages',
    framed: false,
  },
  {
    slug: '07-my-book',
    captureSuffix: '6-my-book',
    framed: false,
  },
];

function clearPngsInDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  for (const file of fs.readdirSync(dir)) {
    if (file.endsWith('.png')) {
      fs.unlinkSync(path.join(dir, file));
    }
  }
}

function buildPortraitStoreHtml({ width, height, slide, imgDataUri, iconDataUri, isIphone }) {
  const padX = Math.round(width * 0.065);
  const topPad = Math.round(height * 0.030);
  const bottomPad = Math.round(height * 0.035);
  const titleSize = Math.round(width * 0.070);
  const subSize = Math.round(width * 0.029);
  const eyebrowSize = Math.round(width * 0.021);
  const logoSize = Math.round(width * 0.165);
  const frameRadius = Math.round(width * 0.072);
  const bezel = Math.round(width * 0.017);
  const statusBarH = Math.round(height * (isIphone ? 0.022 : 0.014));

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html { background: #0D0E12; }
  body {
    width: ${width}px;
    height: ${height}px;
    overflow: hidden;
    background: ${slide.bg};
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", Roboto, sans-serif;
    color: #F4F4F5;
    display: flex;
    flex-direction: column;
    align-items: center;
    padding: ${topPad}px ${padX}px ${bottomPad}px;
  }
  .brand-lockup {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: ${Math.round(height * 0.010)}px;
    margin-bottom: ${Math.round(height * 0.012)}px;
  }
  .brand-mark {
    width: ${logoSize}px;
    height: ${logoSize}px;
    object-fit: contain;
    filter:
      drop-shadow(0 0 2px rgba(255, 253, 248, 0.55))
      drop-shadow(0 12px 28px rgba(0, 0, 0, 0.50));
  }
  .eyebrow {
    font-size: ${eyebrowSize}px;
    font-weight: 800;
    letter-spacing: 0.09em;
    color: ${slide.accent};
    background: ${slide.pillBg};
    border: 1px solid ${slide.pillBorder || 'rgba(255, 255, 255, 0.14)'};
    padding: ${Math.round(height * 0.005)}px ${Math.round(width * 0.026)}px;
    border-radius: 999px;
  }
  h1 {
    font-size: ${titleSize}px;
    line-height: 1.05;
    font-weight: 800;
    letter-spacing: -0.03em;
    text-align: center;
    white-space: pre-line;
    margin-bottom: ${Math.round(height * 0.011)}px;
    color: #FAFAFA;
  }
  .subtitle {
    font-size: ${subSize}px;
    line-height: 1.38;
    font-weight: 500;
    color: #D4D4D8;
    text-align: center;
    text-wrap: balance;
    max-width: ${Math.round(width * 0.84)}px;
    margin-bottom: ${Math.round(height * 0.022)}px;
  }
  .device-wrap {
    flex: 1;
    min-height: 0;
    width: 100%;
    display: flex;
    justify-content: center;
    align-items: center;
  }
  .device {
    height: 100%;
    aspect-ratio: ${width} / ${height};
    max-width: ${Math.round(width * 0.86)}px;
    background: #232429;
    padding: ${bezel}px;
    border-radius: ${frameRadius}px;
    box-shadow:
      0 36px 96px rgba(0, 0, 0, 0.62),
      0 12px 30px rgba(0, 0, 0, 0.42),
      0 0 0 2px rgba(255, 255, 255, 0.10),
      inset 0 2px 0 rgba(255, 255, 255, 0.14);
    display: flex;
    flex-direction: column;
  }
  .screen {
    flex: 1;
    min-height: 0;
    border-radius: ${frameRadius - bezel}px;
    overflow: hidden;
    background: #141416;
    display: flex;
    flex-direction: column;
  }
  .status-bar {
    height: ${statusBarH}px;
    background: #141416;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }
  .island {
    width: ${Math.round(width * 0.18)}px;
    height: ${Math.round(statusBarH * 0.56)}px;
    background: #000000;
    border-radius: 999px;
  }
  .screen img {
    display: block;
    flex: 1;
    min-height: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
</style>
</head>
<body>
  <div class="brand-lockup">
    <img class="brand-mark" src="${iconDataUri}" alt="" />
    <span class="eyebrow">${slide.eyebrow}</span>
  </div>
  <h1>${slide.headline}</h1>
  <p class="subtitle">${slide.subtitle}</p>
  <div class="device-wrap">
    <div class="device">
      <div class="screen">
        <div class="status-bar">${isIphone ? '<div class="island"></div>' : ''}</div>
        <img src="${imgDataUri}" alt="" />
      </div>
    </div>
  </div>
</body>
</html>`;
}

function buildLandscapeStoreHtml({ width, height, slide, imgDataUri, iconDataUri, frameStyle }) {
  const padX = Math.round(width * 0.055);
  const topPad = Math.round(height * 0.036);
  const titleSize = Math.round(height * 0.054);
  const subSize = Math.round(height * 0.021);
  const eyebrowSize = Math.round(height * 0.015);
  const logoSize = Math.round(height * 0.125);
  const isMac = frameStyle === 'mac';

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html { background: #0D0E12; }
  body {
    width: ${width}px;
    height: ${height}px;
    overflow: hidden;
    background: ${slide.bg};
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", Roboto, sans-serif;
    color: #F4F4F5;
    display: flex;
    flex-direction: column;
    align-items: center;
    padding: ${topPad}px ${padX}px ${Math.round(height * 0.040)}px;
  }
  .header {
    width: 100%;
    max-width: ${Math.round(width * 0.88)}px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: ${Math.round(width * 0.035)}px;
    margin-bottom: ${Math.round(height * 0.026)}px;
  }
  .header-left {
    display: flex;
    align-items: center;
    gap: ${Math.round(height * 0.024)}px;
  }
  .brand-mark {
    width: ${logoSize}px;
    height: ${logoSize}px;
    object-fit: contain;
    flex-shrink: 0;
    filter:
      drop-shadow(0 0 2px rgba(255, 253, 248, 0.55))
      drop-shadow(0 10px 26px rgba(0, 0, 0, 0.50));
  }
  .header-copy {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: ${Math.round(height * 0.011)}px;
  }
  .eyebrow {
    font-size: ${eyebrowSize}px;
    font-weight: 800;
    letter-spacing: 0.09em;
    color: ${slide.accent};
    background: ${slide.pillBg};
    border: 1px solid ${slide.pillBorder || 'rgba(255, 255, 255, 0.14)'};
    padding: ${Math.round(height * 0.005)}px ${Math.round(height * 0.018)}px;
    border-radius: 999px;
  }
  h1 {
    font-size: ${titleSize}px;
    line-height: 1.05;
    font-weight: 800;
    letter-spacing: -0.03em;
    color: #FAFAFA;
  }
  .subtitle {
    font-size: ${subSize}px;
    line-height: 1.42;
    font-weight: 500;
    color: #D4D4D8;
    max-width: ${Math.round(width * 0.38)}px;
    text-align: right;
    text-wrap: balance;
    padding-bottom: ${Math.round(height * 0.005)}px;
  }
  .stage {
    flex: 1;
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 0;
  }
  .frame {
    height: 100%;
    aspect-ratio: ${width} / ${height};
    max-width: ${Math.round(width * 0.88)}px;
    background: ${isMac ? '#232429' : '#232429'};
    padding: ${isMac ? '0' : `${Math.round(height * 0.016)}px`};
    border-radius: ${isMac ? `${Math.round(height * 0.016)}px` : `${Math.round(height * 0.034)}px`};
    box-shadow:
      0 42px 110px rgba(0, 0, 0, 0.65),
      0 14px 36px rgba(0, 0, 0, 0.45),
      0 0 0 2px rgba(255, 255, 255, 0.10),
      inset 0 2px 0 rgba(255, 255, 255, 0.14);
    overflow: hidden;
    display: flex;
    flex-direction: column;
  }
  .mac-bar {
    height: ${Math.round(height * 0.026)}px;
    background: linear-gradient(180deg, #FBFBF9 0%, #F1EFEA 100%);
    border-bottom: 1px solid rgba(24, 24, 27, 0.08);
    display: flex;
    align-items: center;
    padding: 0 ${Math.round(height * 0.014)}px;
    gap: ${Math.round(height * 0.008)}px;
    flex-shrink: 0;
  }
  .dot {
    width: ${Math.round(height * 0.010)}px;
    height: ${Math.round(height * 0.010)}px;
    border-radius: 50%;
  }
  .mac-title {
    margin-left: auto;
    margin-right: auto;
    font-size: ${Math.round(height * 0.0125)}px;
    font-weight: 600;
    color: #52525B;
    transform: translateX(-${Math.round(height * 0.018)}px);
  }
  .screen {
    flex: 1;
    min-height: 0;
    overflow: hidden;
    border-radius: ${isMac ? '0' : `${Math.round(height * 0.020)}px`};
    background: #141416;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .screen img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
</style>
</head>
<body>
  <div class="header">
    <div class="header-left">
      <img class="brand-mark" src="${iconDataUri}" alt="" />
      <div class="header-copy">
        <span class="eyebrow">${slide.eyebrow}</span>
        <h1>${slide.headline.replace(/\n/g, ' ')}</h1>
      </div>
    </div>
    <p class="subtitle">${slide.subtitle}</p>
  </div>
  <div class="stage">
    <div class="frame">
      ${
        isMac
          ? `<div class="mac-bar">
              <span class="dot" style="background:#FF5F57"></span>
              <span class="dot" style="background:#FEBC2E"></span>
              <span class="dot" style="background:#28C840"></span>
              <span class="mac-title">Color Me Something</span>
            </div>`
          : ''
      }
      <div class="screen">
        <img src="${imgDataUri}" alt="" />
      </div>
    </div>
  </div>
</body>
</html>`;
}

function buildSocialOgHtml({
  width,
  height,
  iconDataUri,
  colorImgUri,
  sunflowerImgUri,
  traceImgUri,
  isFeatureGraphic = false,
  featureCopy = FEATURE_GRAPHIC_COPY_BY_LOCALE.en,
}) {
  const scale = width / 1200;
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    width: ${width}px;
    height: ${height}px;
    overflow: hidden;
    background:
      radial-gradient(circle at 14% 18%, rgba(254, 215, 170, 0.55) 0%, transparent 45%),
      radial-gradient(circle at 86% 84%, rgba(186, 230, 253, 0.55) 0%, transparent 48%),
      radial-gradient(circle at 76% 18%, rgba(233, 213, 255, 0.42) 0%, transparent 42%),
      #F6F4EE;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", Roboto, sans-serif;
    color: #18181B;
    display: flex;
    align-items: center;
    padding: ${Math.round(52 * scale)}px ${Math.round(58 * scale)}px;
    position: relative;
  }
  .left {
    width: ${Math.round(515 * scale)}px;
    z-index: 3;
    display: flex;
    flex-direction: column;
    gap: ${Math.round(18 * scale)}px;
  }
  .pill {
    display: inline-flex;
    align-items: center;
    align-self: flex-start;
    background: rgba(255, 255, 255, 0.92);
    border: 1px solid rgba(24, 24, 27, 0.08);
    padding: ${Math.round(7 * scale)}px ${Math.round(16 * scale)}px;
    border-radius: 999px;
    box-shadow: 0 6px 18px rgba(24, 24, 27, 0.07);
  }
  .pill span {
    font-size: ${Math.round(15.5 * scale)}px;
    font-weight: 700;
    color: #27272A;
    letter-spacing: -0.01em;
  }
  .title-lockup {
    display: flex;
    align-items: center;
    gap: ${Math.round(18 * scale)}px;
  }
  .brand-mark {
    width: ${Math.round((isFeatureGraphic ? 112 : 122) * scale)}px;
    height: ${Math.round((isFeatureGraphic ? 112 : 122) * scale)}px;
    object-fit: contain;
    flex-shrink: 0;
    filter: drop-shadow(0 10px 20px rgba(24, 24, 27, 0.14));
  }
  h1 {
    font-size: ${Math.round((isFeatureGraphic ? 54 : 60) * scale)}px;
    line-height: 1.02;
    font-weight: 800;
    letter-spacing: -0.035em;
    color: #141417;
  }
  .tagline {
    font-size: ${Math.round((isFeatureGraphic ? 21 : 23) * scale)}px;
    line-height: 1.38;
    font-weight: 500;
    color: #464652;
    max-width: ${Math.round(470 * scale)}px;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: ${Math.round(9 * scale)}px;
    margin-top: ${Math.round(6 * scale)}px;
  }
  .chip {
    background: rgba(255, 255, 255, 0.9);
    border: 1px solid rgba(24, 24, 27, 0.08);
    padding: ${Math.round(8 * scale)}px ${Math.round(14 * scale)}px;
    border-radius: 999px;
    font-size: ${Math.round(14.5 * scale)}px;
    font-weight: 700;
    color: #27272A;
    box-shadow: 0 4px 12px rgba(24, 24, 27, 0.05);
    display: inline-flex;
    align-items: center;
    gap: ${Math.round(7 * scale)}px;
  }
  .dot {
    width: ${Math.round(9 * scale)}px;
    height: ${Math.round(9 * scale)}px;
    border-radius: 50%;
  }
  .showcase {
    position: absolute;
    right: ${Math.round(36 * scale)}px;
    top: 50%;
    transform: translateY(-50%);
    width: ${Math.round(605 * scale)}px;
    height: ${Math.round(520 * scale)}px;
  }
  .card {
    position: absolute;
    background: #FFFFFF;
    border-radius: ${Math.round(20 * scale)}px;
    overflow: hidden;
    box-shadow:
      0 28px 65px rgba(24, 24, 27, 0.18),
      0 8px 20px rgba(24, 24, 27, 0.09),
      0 0 0 1px rgba(24, 24, 27, 0.08);
  }
  .card img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .card-back-top {
    width: ${Math.round(340 * scale)}px;
    height: ${Math.round(220 * scale)}px;
    right: ${Math.round(6 * scale)}px;
    top: ${Math.round(14 * scale)}px;
    transform: rotate(4.2deg);
    z-index: 1;
  }
  .card-back-bottom {
    width: ${Math.round(320 * scale)}px;
    height: ${Math.round(210 * scale)}px;
    right: ${Math.round(18 * scale)}px;
    bottom: ${Math.round(16 * scale)}px;
    transform: rotate(-3.5deg);
    z-index: 2;
  }
  .card-hero {
    width: ${Math.round(485 * scale)}px;
    height: ${Math.round(325 * scale)}px;
    left: ${Math.round(16 * scale)}px;
    top: 50%;
    transform: translateY(-50%) rotate(-1.6deg);
    z-index: 4;
    border: ${Math.round(5 * scale)}px solid #FFFFFF;
  }
  .badge-float {
    position: absolute;
    left: ${Math.round(38 * scale)}px;
    bottom: ${Math.round(54 * scale)}px;
    z-index: 6;
    background: #18181B;
    color: #FFFFFF;
    padding: ${Math.round(9 * scale)}px ${Math.round(16 * scale)}px;
    border-radius: 999px;
    font-size: ${Math.round(13.5 * scale)}px;
    font-weight: 700;
    letter-spacing: 0.01em;
    box-shadow: 0 14px 28px rgba(24, 24, 27, 0.25);
  }
</style>
</head>
<body>
  <div class="left">
    <div class="pill">
      <span>${isFeatureGraphic ? featureCopy.pill : 'colormesomething.com'}</span>
    </div>
    <div class="title-lockup">
      <img class="brand-mark" src="${iconDataUri}" alt="" />
      <h1>Color Me<br/>Something</h1>
    </div>
    <p class="tagline">
      ${
        isFeatureGraphic
          ? featureCopy.tagline
          : 'A coloring and drawing studio with 1,000+ pages, 15+ expressive brushes, trace mode, and photo import.'
      }
    </p>
    <div class="chips">
      <span class="chip"><span class="dot" style="background:#F97316"></span>${isFeatureGraphic ? featureCopy.chips[0] : '15+ Brushes'}</span>
      <span class="chip"><span class="dot" style="background:#2563EB"></span>${isFeatureGraphic ? featureCopy.chips[1] : '1,000+ Pages'}</span>
      <span class="chip"><span class="dot" style="background:#16A34A"></span>${isFeatureGraphic ? featureCopy.chips[2] : 'Trace Mode'}</span>
      <span class="chip"><span class="dot" style="background:#9333EA"></span>${isFeatureGraphic ? featureCopy.chips[3] : 'Stroke Replay'}</span>
    </div>
  </div>
  <div class="showcase">
    <div class="card card-back-top">
      <img src="${traceImgUri}" alt="" />
    </div>
    <div class="card card-back-bottom">
      <img src="${sunflowerImgUri}" alt="" />
    </div>
    <div class="card card-hero">
      <img src="${colorImgUri}" alt="" />
    </div>
    <div class="badge-float">Web · iOS · iPad · Android</div>
  </div>
</body>
</html>`;
}

function buildSquareSocialHtml({ width, height, iconDataUri, colorImgUri, traceImgUri }) {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    width: ${width}px;
    height: ${height}px;
    overflow: hidden;
    background:
      radial-gradient(circle at 18% 16%, rgba(254, 215, 170, 0.58) 0%, transparent 45%),
      radial-gradient(circle at 84% 86%, rgba(186, 230, 253, 0.58) 0%, transparent 48%),
      #F6F4EE;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", Roboto, sans-serif;
    color: #18181B;
    display: flex;
    flex-direction: column;
    align-items: center;
    padding: 64px 72px 54px;
    text-align: center;
  }
  .pill {
    display: inline-flex;
    align-items: center;
    background: rgba(255, 255, 255, 0.94);
    border: 1px solid rgba(24, 24, 27, 0.08);
    padding: 9px 22px;
    border-radius: 999px;
    box-shadow: 0 6px 18px rgba(24, 24, 27, 0.07);
    margin-bottom: 18px;
  }
  .pill span {
    font-size: 20px;
    font-weight: 700;
    color: #27272A;
  }
  .title-lockup {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 24px;
    margin-bottom: 18px;
  }
  .brand-mark {
    width: 126px;
    height: 126px;
    object-fit: contain;
    flex-shrink: 0;
    filter: drop-shadow(0 12px 24px rgba(24, 24, 27, 0.14));
  }
  h1 {
    font-size: 80px;
    line-height: 1.02;
    font-weight: 800;
    letter-spacing: -0.035em;
    color: #141417;
  }
  .tagline {
    font-size: 28px;
    line-height: 1.38;
    font-weight: 500;
    color: #464652;
    max-width: 860px;
    margin-bottom: 26px;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 12px;
    margin-bottom: 36px;
  }
  .chip {
    background: rgba(255, 255, 255, 0.92);
    border: 1px solid rgba(24, 24, 27, 0.08);
    padding: 10px 18px;
    border-radius: 999px;
    font-size: 19px;
    font-weight: 700;
    color: #27272A;
    box-shadow: 0 4px 12px rgba(24, 24, 27, 0.05);
    display: inline-flex;
    align-items: center;
    gap: 9px;
  }
  .dot {
    width: 11px;
    height: 11px;
    border-radius: 50%;
  }
  .stage {
    position: relative;
    flex: 1;
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .card {
    position: absolute;
    background: #FFFFFF;
    border-radius: 26px;
    overflow: hidden;
    box-shadow:
      0 32px 76px rgba(24, 24, 27, 0.2),
      0 10px 26px rgba(24, 24, 27, 0.1),
      0 0 0 1px rgba(24, 24, 27, 0.08);
  }
  .card img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .card-back {
    width: 580px;
    height: 365px;
    right: 12px;
    top: 26px;
    transform: rotate(4.2deg);
    z-index: 1;
  }
  .card-front {
    width: 820px;
    height: 515px;
    left: 38px;
    bottom: 8px;
    transform: rotate(-1.5deg);
    border: 6px solid #FFFFFF;
    z-index: 3;
  }
</style>
</head>
<body>
  <div class="pill">
    <span>colormesomething.com</span>
  </div>
  <div class="title-lockup">
    <img class="brand-mark" src="${iconDataUri}" alt="" />
    <h1>Color Me Something</h1>
  </div>
  <p class="tagline">A coloring and drawing studio with 1,000+ pages, 15+ expressive brushes, trace mode, and photo import.</p>
  <div class="chips">
    <span class="chip"><span class="dot" style="background:#F97316"></span>15+ Brushes</span>
    <span class="chip"><span class="dot" style="background:#2563EB"></span>1,000+ Pages</span>
    <span class="chip"><span class="dot" style="background:#16A34A"></span>Trace Mode</span>
    <span class="chip"><span class="dot" style="background:#9333EA"></span>Stroke Replay</span>
  </div>
  <div class="stage">
    <div class="card card-back"><img src="${traceImgUri}" alt="" /></div>
    <div class="card card-front"><img src="${colorImgUri}" alt="" /></div>
  </div>
</body>
</html>`;
}

function buildAppStoreHeaderHtml({ width, height, colorImgUri, sunflowerImgUri, traceImgUri, replayImgUri }) {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    width: ${width}px;
    height: ${height}px;
    overflow: hidden;
    background:
      radial-gradient(circle at 18% 22%, rgba(254, 215, 170, 0.72) 0%, transparent 44%),
      radial-gradient(circle at 82% 24%, rgba(186, 230, 253, 0.72) 0%, transparent 46%),
      radial-gradient(circle at 52% 88%, rgba(233, 213, 255, 0.55) 0%, transparent 48%),
      #F6F4EE;
    position: relative;
  }
  .card {
    position: absolute;
    background: #FFFFFF;
    border-radius: 52px;
    overflow: hidden;
    box-shadow:
      0 64px 150px rgba(24, 24, 27, 0.22),
      0 18px 46px rgba(24, 24, 27, 0.11),
      0 0 0 2px rgba(24, 24, 27, 0.08);
    border: 14px solid #FFFFFF;
  }
  .card img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .left-back {
    width: 1180px;
    height: 760px;
    left: 140px;
    top: 230px;
    transform: rotate(-6.5deg);
    z-index: 1;
  }
  .right-back {
    width: 1180px;
    height: 760px;
    right: 140px;
    top: 230px;
    transform: rotate(6.2deg);
    z-index: 1;
  }
  .left-mid {
    width: 1220px;
    height: 780px;
    left: 620px;
    top: 340px;
    transform: rotate(-3.2deg);
    z-index: 2;
  }
  .hero {
    width: 1520px;
    height: 970px;
    left: 50%;
    top: 150px;
    transform: translateX(-50%) rotate(1.2deg);
    z-index: 4;
  }
</style>
</head>
<body>
  <div class="card left-back"><img src="${traceImgUri}" alt="" /></div>
  <div class="card right-back"><img src="${sunflowerImgUri}" alt="" /></div>
  <div class="card left-mid"><img src="${replayImgUri}" alt="" /></div>
  <div class="card hero"><img src="${colorImgUri}" alt="" /></div>
</body>
</html>`;
}

function buildAppStoreSearchHtml({ width, height, colorImgUri, sunflowerImgUri, traceImgUri }) {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    width: ${width}px;
    height: ${height}px;
    overflow: hidden;
    background:
      radial-gradient(circle at 16% 18%, rgba(254, 215, 170, 0.72) 0%, transparent 48%),
      radial-gradient(circle at 86% 82%, rgba(186, 230, 253, 0.72) 0%, transparent 50%),
      radial-gradient(circle at 80% 16%, rgba(233, 213, 255, 0.52) 0%, transparent 44%),
      #F6F4EE;
    position: relative;
  }
  .card {
    position: absolute;
    background: #FFFFFF;
    border-radius: 68px;
    overflow: hidden;
    box-shadow:
      0 78px 180px rgba(24, 24, 27, 0.24),
      0 22px 54px rgba(24, 24, 27, 0.12),
      0 0 0 2px rgba(24, 24, 27, 0.08);
    border: 18px solid #FFFFFF;
  }
  .card img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .back-top {
    width: 1860px;
    height: 1200px;
    right: 170px;
    top: 160px;
    transform: rotate(5.2deg);
    z-index: 1;
  }
  .back-bottom {
    width: 1840px;
    height: 1180px;
    right: 210px;
    bottom: 140px;
    transform: rotate(-4.5deg);
    z-index: 2;
  }
  .hero {
    width: 2480px;
    height: 1580px;
    left: 220px;
    top: 50%;
    transform: translateY(-50%) rotate(-1.8deg);
    z-index: 4;
  }
</style>
</head>
<body>
  <div class="card back-top"><img src="${traceImgUri}" alt="" /></div>
  <div class="card back-bottom"><img src="${sunflowerImgUri}" alt="" /></div>
  <div class="card hero"><img src="${colorImgUri}" alt="" /></div>
</body>
</html>`;
}

async function main() {
  if (!fs.existsSync(DIST_DIR)) {
    throw new Error(
      `Missing ${DIST_DIR}. Run "VITE_MOBILE_BUILD=true VITE_OUT_DIR=dist-app pnpm vite build" first.`,
    );
  }

  fs.mkdirSync(CAPTURE_DIR, { recursive: true });
  fs.mkdirSync(STORE_DIR, { recursive: true });

  const chromeBin = findChromeBinary();
  const { server, port } = await startStaticServer();
  const baseUrl = `http://127.0.0.1:${port}`;
  const { proc, pageWsUrl, userDataDir } = await launchChrome(chromeBin);
  const cdp = new CDPClient(pageWsUrl);

  try {
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');

    if (!SKIP_CAPTURE) {
      const profiles = [
        { name: 'desktop', width: 1280, height: 800, dpr: 2, mobile: false },
        { name: 'ipad', width: 1366, height: 1024, dpr: 2, mobile: true },
        { name: 'iphone', width: 430, height: 932, dpr: 3, mobile: true },
        { name: 'android-phone', width: 432, height: 768, dpr: 2.5, mobile: true },
      ].filter((p) => !SELECTED_VIEWPORTS || SELECTED_VIEWPORTS.has(p.name));

      console.log(`1/3 Capturing live app screens across: ${profiles.map((p) => p.name).join(', ')}...`);
      for (const profile of profiles) {
        await captureViewportSuite(cdp, baseUrl, profile);
      }

      if (!SELECTED_VIEWPORTS || SELECTED_VIEWPORTS.has('readme')) {
        console.log('2/3 Capturing desktop README screenshots (docs/screenshots/)...');
        await captureReadmeScreenshots(cdp, baseUrl);
      }
    }

    console.log('3/3 Composing social OG images and store screenshots...');
    const iconDataUri = readLogoMarkDataUri(path.join(PUBLIC_DIR, 'favicon.svg'));
    const desktopColorUri = readDataUri(path.join(CAPTURE_DIR, 'desktop-2-color.png'));
    const desktopBrushesUri = readDataUri(path.join(CAPTURE_DIR, 'desktop-2-brushes.png'));
    const desktopReplayUri = readDataUri(path.join(CAPTURE_DIR, 'desktop-3-replay.png'));
    const desktopTraceUri = readDataUri(path.join(CAPTURE_DIR, 'desktop-4-trace.png'));

    // Social Open Graph image (1200x630)
    await renderHtmlToPng(
      cdp,
      buildSocialOgHtml({
        width: 1200,
        height: 630,
        iconDataUri,
        colorImgUri: desktopColorUri,
        sunflowerImgUri: desktopBrushesUri,
        traceImgUri: desktopTraceUri,
        isFeatureGraphic: false,
      }),
      1200,
      630,
      path.join(PUBLIC_DIR, 'og-image.png'),
    );
    console.log('  Wrote public/og-image.png (1200x630)');

    // Twitter / X summary_large_image (1200x600 exact 2:1 ratio)
    await renderHtmlToPng(
      cdp,
      buildSocialOgHtml({
        width: 1200,
        height: 600,
        iconDataUri,
        colorImgUri: desktopColorUri,
        sunflowerImgUri: desktopBrushesUri,
        traceImgUri: desktopTraceUri,
        isFeatureGraphic: false,
      }),
      1200,
      600,
      path.join(PUBLIC_DIR, 'twitter-image.png'),
    );
    console.log('  Wrote public/twitter-image.png (1200x600)');

    // Square Open Graph / messaging share card (1200x1200)
    await renderHtmlToPng(
      cdp,
      buildSquareSocialHtml({
        width: 1200,
        height: 1200,
        iconDataUri,
        colorImgUri: desktopColorUri,
        traceImgUri: desktopBrushesUri,
      }),
      1200,
      1200,
      path.join(PUBLIC_DIR, 'og-image-square.png'),
    );
    console.log('  Wrote public/og-image-square.png (1200x1200)');

    // App Store Connect Product Page Header (3840x1646, 21:9 opaque PNG)
    await renderHtmlToPng(
      cdp,
      buildAppStoreHeaderHtml({
        width: 3840,
        height: 1646,
        colorImgUri: desktopColorUri,
        sunflowerImgUri: desktopBrushesUri,
        traceImgUri: desktopTraceUri,
        replayImgUri: desktopReplayUri,
      }),
      3840,
      1646,
      path.join(STORE_DIR, 'ios-header.png'),
    );
    console.log('  Wrote store-assets/ios-header.png (3840x1646)');

    // App Store Connect Search Results Card (3840x2560, 3:2 opaque PNG)
    await renderHtmlToPng(
      cdp,
      buildAppStoreSearchHtml({
        width: 3840,
        height: 2560,
        colorImgUri: desktopColorUri,
        sunflowerImgUri: desktopBrushesUri,
        traceImgUri: desktopTraceUri,
      }),
      3840,
      2560,
      path.join(STORE_DIR, 'ios-search-results.png'),
    );
    console.log('  Wrote store-assets/ios-search-results.png (3840x2560)');

    for (const locale of STORE_LOCALES) {
      const dirs = getLocaleStoreDirs(locale);
      clearPngsInDir(dirs.iphone);
      clearPngsInDir(dirs.androidPhone);
      clearPngsInDir(dirs.ipad);
      clearPngsInDir(dirs.androidTablet);

      // Google Play Feature Graphic (1024x500), localized per store language
      const localeDesktopColorUri = readDataUri(resolveCapturePath('desktop', '2-color', locale));
      const localeDesktopBrushesUri = readDataUri(resolveCapturePath('desktop', '2-brushes', locale));
      const localeDesktopTraceUri = readDataUri(resolveCapturePath('desktop', '4-trace', locale));
      await renderHtmlToPng(
        cdp,
        buildSocialOgHtml({
          width: 1024,
          height: 500,
          iconDataUri,
          colorImgUri: localeDesktopColorUri,
          sunflowerImgUri: localeDesktopBrushesUri,
          traceImgUri: localeDesktopTraceUri,
          isFeatureGraphic: true,
          featureCopy: FEATURE_GRAPHIC_COPY_BY_LOCALE[locale] ?? FEATURE_GRAPHIC_COPY_BY_LOCALE.en,
        }),
        1024,
        500,
        dirs.featureGraphic,
      );
      console.log(`  [${locale}] Wrote ${path.relative(ROOT, dirs.featureGraphic)} (1024x500)`);

      for (const baseSlide of SLIDES) {
        const slide = resolveLocalizedSlide(baseSlide, locale);
        const iphoneCapture = resolveCapturePath('iphone', slide.captureSuffix, locale);
        const androidPhoneCapture = resolveCapturePath(
          'android-phone',
          slide.captureSuffix,
          locale,
        );
        const ipadCapture = resolveCapturePath('ipad', slide.captureSuffix, locale);
        const tabletCapture = resolveCapturePath('desktop', slide.captureSuffix, locale);

        const iphoneOut = path.join(dirs.iphone, `${slide.slug}.png`);
        const androidPhoneOut = path.join(dirs.androidPhone, `${slide.slug}.png`);
        const ipadOut = path.join(dirs.ipad, `${slide.slug}.png`);
        const tabletOut = path.join(dirs.androidTablet, `${slide.slug}.png`);

        if (!slide.framed) {
          fs.copyFileSync(iphoneCapture, iphoneOut);
          fs.copyFileSync(androidPhoneCapture, androidPhoneOut);
          fs.copyFileSync(ipadCapture, ipadOut);
          fs.copyFileSync(tabletCapture, tabletOut);
          console.log(`  [${locale}] Copied full-bleed store slides for ${slide.slug}`);
          continue;
        }

        const iphoneImgUri = readDataUri(iphoneCapture);
        const androidPhoneImgUri = readDataUri(androidPhoneCapture);
        const ipadImgUri = readDataUri(ipadCapture);
        const tabletImgUri = readDataUri(tabletCapture);

        // iOS iPhone 6.7"/6.9" App Store (1290x2796)
        await renderHtmlToPng(
          cdp,
          buildPortraitStoreHtml({
            width: 1290,
            height: 2796,
            slide,
            imgDataUri: iphoneImgUri,
            iconDataUri,
            isIphone: true,
          }),
          1290,
          2796,
          iphoneOut,
        );

        // Android Google Play Phone (1080x1920)
        await renderHtmlToPng(
          cdp,
          buildPortraitStoreHtml({
            width: 1080,
            height: 1920,
            slide,
            imgDataUri: androidPhoneImgUri,
            iconDataUri,
            isIphone: false,
          }),
          1080,
          1920,
          androidPhoneOut,
        );

        // iPad Pro 12.9"/13" App Store Landscape (2732x2048)
        await renderHtmlToPng(
          cdp,
          buildLandscapeStoreHtml({
            width: 2732,
            height: 2048,
            slide,
            imgDataUri: ipadImgUri,
            iconDataUri,
            frameStyle: 'tablet',
          }),
          2732,
          2048,
          ipadOut,
        );

        // Android Tablet / Chromebook (2560x1600)
        await renderHtmlToPng(
          cdp,
          buildLandscapeStoreHtml({
            width: 2560,
            height: 1600,
            slide,
            imgDataUri: tabletImgUri,
            iconDataUri,
            frameStyle: 'tablet',
          }),
          2560,
          1600,
          tabletOut,
        );

        console.log(`  [${locale}] Composed framed store slides for ${slide.slug}`);
      }
    }

    console.log('Done! Generated social images, README screenshots, and all store screenshot sets.');
  } finally {
    cdp.close();
    proc.kill('SIGTERM');
    server.close();
    await sleep(250);
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
