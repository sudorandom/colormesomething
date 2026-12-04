import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DIST_DIR = path.join(ROOT, 'dist-app');
const CAPTURE_DIR = path.join(ROOT, '.cache', 'store-captures');
const STORE_DIR = path.join(ROOT, 'store-assets');
const PUBLIC_DIR = path.join(ROOT, 'public');

const SKIP_CAPTURE = process.argv.includes('--skip-capture');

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

async function findFillTargets(cdp, maxRegions = 110) {
  return evalJs(
    cdp,
    `(() => {
      const outline = document.querySelectorAll('canvas')[0];
      if (!outline) return [];
      const rect = outline.getBoundingClientRect();
      const w = outline.width;
      const h = outline.height;
      const ctx = outline.getContext('2d', { willReadFrequently: true });
      if (!ctx) return [];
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

      const visited = new Uint8Array(gw * gh);
      const regions = [];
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
          let bestPt = start;
          while (head < tail) {
            const cur = queue[head++];
            const cx = cur % gw;
            const cy = (cur - cx) / gw;
            if (cx <= 2 || cy <= 2 || cx >= gw - 3 || cy >= gh - 3) touchesEdge = true;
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
          if (touchesEdge || count < 5) continue;
          const meanX = sumX / count;
          const meanY = sumY / count;
          let bestDist = Infinity;
          for (let i = 0; i < tail; i++) {
            const p = queue[i];
            const px = p % gw;
            const py = (p - px) / gw;
            const d = (px - meanX) ** 2 + (py - meanY) ** 2;
            if (d < bestDist) {
              bestDist = d;
              bestPt = p;
            }
          }
          const bx = bestPt % gw;
          const by = (bestPt - bx) / gw;
          regions.push({
            count,
            gx: bx / gw,
            gy: by / gh,
            x: rect.left + ((bx + 0.5) / gw) * rect.width,
            y: rect.top + ((by + 0.5) / gh) * rect.height,
          });
        }
      }

      regions.sort((a, b) => b.count - a.count);
      return regions.slice(0, ${maxRegions});
    })()`,
  );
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
      const outline = document.querySelectorAll('canvas')[0];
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

      const els = Array.from(svg.querySelectorAll('path, circle, ellipse, rect, polygon, polyline, line'));
      const strokes = [];

      // Deterministic subtle hand-drawn pencil tremor
      let seed = 42;
      const rand = () => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return (seed / 0xffffffff) - 0.5;
      };

      const toScreen = (pt, ctm) => {
        const x = ctm ? ctm.a * pt.x + ctm.c * pt.y + ctm.e : pt.x;
        const y = ctm ? ctm.b * pt.x + ctm.d * pt.y + ctm.f : pt.y;
        const nx = (x - vbX) / vbW;
        const ny = (y - vbY) / vbH;
        // prepareLineArt applies a 3% margin pad around the SVG
        const u = 0.03 + nx * 0.94;
        const v = 0.03 + ny * 0.94;
        return {
          x: rect.left + u * rect.width + rand() * 1.4,
          y: rect.top + v * rect.height + rand() * 1.4,
        };
      };

      for (const el of els) {
        if (typeof el.getTotalLength !== 'function') continue;
        const len = el.getTotalLength();
        if (!Number.isFinite(len) || len < 14) continue;
        const rootCtm = svg.getScreenCTM();
        const elCtm = el.getScreenCTM();
        const relCtm = rootCtm && elCtm ? rootCtm.inverse().multiply(elCtm) : null;

        // Check centroid: trace the central apple + leaves + face (~interior of sheet)
        // leaving outer tablet border in crisp pale blue so Trace Mode's magic is instantly legible!
        const mid = el.getPointAtLength(len * 0.5);
        const mx = relCtm ? relCtm.a * mid.x + relCtm.c * mid.y + relCtm.e : mid.x;
        const my = relCtm ? relCtm.b * mid.x + relCtm.d * mid.y + relCtm.f : mid.y;
        const nx = (mx - vbX) / vbW;
        const ny = (my - vbY) / vbH;

        // Keep strokes in the center apple region (and skip the outer tablet rectangle)
        if (nx < 0.25 || nx > 0.72 || ny < 0.20 || ny > 0.78) continue;

        const steps = Math.max(24, Math.min(90, Math.round(len / 3)));
        let currentSegment = [];
        let prevPt = null;
        for (let i = 0; i <= steps; i++) {
          const p = el.getPointAtLength((len * i) / steps);
          const sp = toScreen(p, relCtm);
          // Lift the pen on subpath discontinuities (SVG M jumps) so we never draw stray chords
          if (prevPt && Math.hypot(sp.x - prevPt.x, sp.y - prevPt.y) > 18) {
            if (currentSegment.length >= 4) strokes.push(currentSegment);
            currentSegment = [];
          }
          currentSegment.push(sp);
          prevPt = sp;
        }
        if (currentSegment.length >= 4) strokes.push(currentSegment);
      }

      holder.remove();
      return strokes;
    })()`,
  );
}

async function capturePng(cdp, outPath) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(outPath, Buffer.from(data, 'base64'));
}

async function captureViewportSuite(cdp, baseUrl, profile) {
  const { name, width, height, dpr, mobile } = profile;
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: dpr,
    mobile,
    screenWidth: width,
    screenHeight: height,
  });

  await cdp.send('Page.navigate', { url: `${baseUrl}/sheet/nature-stained-glass-monarch` });
  await sleep(500);
  await evalJs(
    cdp,
    `(() => {
      localStorage.clear();
      return new Promise((resolve) => {
        const req = indexedDB.deleteDatabase('squirrel-coloring-db');
        req.onsuccess = req.onerror = req.onblocked = () => resolve(true);
      });
    })()`,
  );

  // --- SCENE 1: Vibrantly colored Stained-Glass Monarch Butterfly ---
  await cdp.send('Page.navigate', { url: `${baseUrl}/sheet/nature-stained-glass-monarch` });
  await waitForCanvasReady(cdp);

  const monarchRegions = await findFillTargets(cdp, 95);
  console.log(`  [${name}] Filling Monarch Butterfly (${monarchRegions.length} cells)`);
  for (let i = 0; i < monarchRegions.length; i++) {
    const r = monarchRegions[i];
    const dx = Math.abs(r.gx - 0.5);
    const dy = r.gy - 0.5;
    const dist = Math.hypot(dx, dy);
    let key;
    if (dx < 0.045 && r.gy > 0.36 && r.gy < 0.68) {
      key = r.gy < 0.44 ? '6' : '5';
    } else if (dx < 0.34 && r.gy > 0.30 && r.gy < 0.72 && dist < 0.34) {
      key =
        r.count < 45
          ? '2'
          : Math.floor((dx + r.gy) * 10) % 3 === 0
            ? '6'
            : Math.floor(r.gy * 12) % 2 === 0
              ? '1'
              : '2';
    } else if (dist > 0.40 || r.gy > 0.76) {
      const seg = Math.floor((Math.atan2(dy, r.gx - 0.5) + Math.PI) * 3.5);
      key = ['4', '5', '3', '2'][Math.abs(seg) % 4];
    } else {
      key = (Math.floor(dx * 14) + Math.floor(r.gy * 10)) % 2 === 0 ? '3' : '4';
    }
    await pressKey(cdp, key);
    await clickPoint(cdp, r.x, r.y);
    await sleep(16);
  }
  await pressKey(cdp, '1');
  await sleep(420);
  await capturePng(cdp, path.join(CAPTURE_DIR, `${name}-1-color.png`));
  await sleep(450);

  // --- SCENE 2: Replay Steps visual filmstrip timeline ---
  await evalJs(
    cdp,
    `(() => {
      const moreBtn = document.querySelector('button[aria-label="More options"]');
      if (moreBtn) moreBtn.click();
    })()`,
  );
  await sleep(220);
  const clickedReplay = await evalJs(
    cdp,
    `(() => {
      const btns = Array.from(document.querySelectorAll('button'));
      const replay = btns.find((el) => /replay steps/i.test(el.textContent || ''));
      if (replay) {
        replay.click();
        return true;
      }
      return false;
    })()`,
  );
  console.log(`  [${name}] Opened Replay Timeline:`, clickedReplay);
  await sleep(900);
  // Pause replay and scrub filmstrip to ~66% so partially filled butterfly + Restore Here button shine
  await evalJs(
    cdp,
    `(() => {
      const pauseBtn = document.querySelector('button[aria-label="Pause replay"]');
      if (pauseBtn) pauseBtn.click();
    })()`,
  );
  await sleep(200);
  const trackPt = await evalJs(
    cdp,
    `(() => {
      const track = document.querySelector('.replay-filmstrip-track');
      if (!track) return null;
      const r = track.getBoundingClientRect();
      return { x: r.left + r.width * 0.64, y: r.top + r.height * 0.5 };
    })()`,
  );
  if (trackPt) {
    await clickPoint(cdp, trackPt.x, trackPt.y);
  }
  await sleep(350);
  await capturePng(cdp, path.join(CAPTURE_DIR, `${name}-2-replay.png`));

  await evalJs(
    cdp,
    `(() => {
      const doneBtn = document.querySelector('.replay-done-btn');
      if (doneBtn) doneBtn.click();
    })()`,
  );
  await sleep(220);

  // --- SCENE 3: Trace Mode (Learn-to-Draw non-photo blue lightbox + smooth traced apple) ---
  await cdp.send('Page.navigate', { url: `${baseUrl}/sheet/ipad-apple?mode=trace` });
  await waitForCanvasReady(cdp);

  const traceStrokes = await sampleSvgTraceStrokes(cdp, '/sheets/ipad-apple.svg');
  console.log(`  [${name}] Tracing iPad & Apple (${traceStrokes.length} smooth guide strokes)`);
  for (const pts of traceStrokes) {
    await dragStroke(cdp, pts);
    await sleep(16);
  }
  await sleep(420);
  await capturePng(cdp, path.join(CAPTURE_DIR, `${name}-3-trace.png`));

  // --- SCENE 4: Vibrant Sunflower stained glass (for social/store variety + My Book) ---
  await cdp.send('Page.navigate', { url: `${baseUrl}/sheet/nature-stained-glass-sunflower` });
  await waitForCanvasReady(cdp);

  const sunRegions = await findFillTargets(cdp, 115);
  console.log(`  [${name}] Filling Sunflower Window (${sunRegions.length} cells)`);
  for (let i = 0; i < sunRegions.length; i++) {
    const r = sunRegions[i];
    const dx = Math.abs(r.gx - 0.5);
    const dy = Math.abs(r.gy - 0.5);
    const dist = Math.hypot(dx, dy);
    let key;
    if (dist < 0.175) {
      key = i % 3 === 0 ? '6' : '4';
    } else if (dist < 0.34) {
      key = i % 3 === 0 ? '2' : i % 3 === 1 ? '1' : '6';
    } else if (dx > 0.22 && dy > 0.22 && dist < 0.48) {
      key = '3';
    } else {
      key = '5';
    }
    await pressKey(cdp, key);
    await clickPoint(cdp, r.x, r.y);
    await sleep(14);
  }
  await pressKey(cdp, '1');
  await sleep(450);
  await capturePng(cdp, path.join(CAPTURE_DIR, `${name}-4-sunflower.png`));

  // --- SCENE 5: Pages Gallery (1,000+ Pages browser) ---
  await evalJs(
    cdp,
    `(() => {
      const btn = document.querySelector('.notes-pages-btn');
      if (btn) btn.click();
    })()`,
  );
  await sleep(650);
  await capturePng(cdp, path.join(CAPTURE_DIR, `${name}-5-pages.png`));
}

function readDataUri(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const mime = ext === '.svg' ? 'image/svg+xml' : 'image/png';
  const b64 = fs.readFileSync(filePath).toString('base64');
  return `data:${mime};base64,${b64}`;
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

const SLIDES = [
  {
    slug: '01-color',
    captureSuffix: '1-color',
    eyebrow: 'NO ADS  ·  NO UPSELLS  ·  NO ACCOUNTS',
    headline: 'Peaceful coloring,\nzero distractions.',
    subtitle: 'Tap to fill stained-glass shapes or color freely with Pencil, Ink Pen, Marker, and waxy Crayon.',
    bg: 'radial-gradient(circle at 18% 15%, #FFF2D6 0%, #F6F3EC 48%, #EEF4FA 100%)',
    accent: '#D97706',
    pillBg: 'rgba(217, 119, 6, 0.11)',
  },
  {
    slug: '02-replay',
    captureSuffix: '2-replay',
    eyebrow: 'VISUAL FILMSTRIP TIMELINE',
    headline: 'Replay every stroke.\nRestore any step.',
    subtitle: 'Every tap and stroke is saved as compact vector history. Scrub back anytime or branch a fresh copy.',
    bg: 'radial-gradient(circle at 82% 16%, #E5F0FF 0%, #F5F3EE 46%, #F8F0FA 100%)',
    accent: '#2563EB',
    pillBg: 'rgba(37, 99, 235, 0.11)',
  },
  {
    slug: '03-trace',
    captureSuffix: '3-trace',
    eyebrow: 'LEARN-TO-DRAW LIGHTBOX',
    headline: 'Turn any page into\na tracing guide.',
    subtitle: 'Switch to Trace mode for an adjustable non-photo blue guide with Apple Pencil pressure and tilt.',
    bg: 'radial-gradient(circle at 20% 82%, #DBEAFE 0%, #F5F5F2 50%, #F0FDF4 100%)',
    accent: '#1D4ED8',
    pillBg: 'rgba(29, 78, 216, 0.11)',
  },
  {
    slug: '04-pages',
    captureSuffix: '5-pages',
    eyebrow: '1,000+ CURATED PAGES',
    headline: 'Explore collections\nor import your own.',
    subtitle: 'Browse Holidays, Nature, Space, Mythical, Vehicles, and Blank Page, or bring in any photo or SVG.',
    bg: 'radial-gradient(circle at 80% 82%, #DCFCE7 0%, #F6F4EE 48%, #FEF3C7 100%)',
    accent: '#15803D',
    pillBg: 'rgba(21, 128, 61, 0.11)',
  },
  {
    slug: '05-portable',
    captureSuffix: '4-sunflower',
    eyebrow: 'EDITABLE PNGS  ·  1-CLICK PRINT',
    headline: 'Every saved PNG\nstays fully editable.',
    subtitle: 'Exported pictures carry your full strokes and base outlines inside the file. Print or back up to ZIP anytime.',
    bg: 'radial-gradient(circle at 18% 20%, #FEF3C7 0%, #F6F3EC 48%, #E0F2FE 100%)',
    accent: '#B45309',
    pillBg: 'rgba(180, 83, 9, 0.11)',
  },
];

function buildPortraitStoreHtml({ width, height, slide, imgDataUri, iconDataUri, isIphone }) {
  const padX = Math.round(width * 0.065);
  const topPad = Math.round(height * 0.044);
  const bottomPad = Math.round(height * 0.038);
  const titleSize = Math.round(width * 0.072);
  const subSize = Math.round(width * 0.030);
  const eyebrowSize = Math.round(width * 0.021);
  const frameRadius = Math.round(width * 0.072);
  const bezel = Math.round(width * 0.017);
  const statusBarH = Math.round(height * (isIphone ? 0.022 : 0.014));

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
    background: ${slide.bg};
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", Roboto, sans-serif;
    color: #18181B;
    display: flex;
    flex-direction: column;
    align-items: center;
    padding: ${topPad}px ${padX}px ${bottomPad}px;
  }
  .brand-row {
    display: flex;
    align-items: center;
    gap: ${Math.round(width * 0.018)}px;
    margin-bottom: ${Math.round(height * 0.014)}px;
  }
  .brand-icon {
    width: ${Math.round(width * 0.048)}px;
    height: ${Math.round(width * 0.048)}px;
    border-radius: ${Math.round(width * 0.012)}px;
    box-shadow: 0 6px 16px rgba(24, 24, 27, 0.12);
  }
  .eyebrow {
    font-size: ${eyebrowSize}px;
    font-weight: 800;
    letter-spacing: 0.09em;
    color: ${slide.accent};
    background: ${slide.pillBg};
    padding: ${Math.round(height * 0.005)}px ${Math.round(width * 0.026)}px;
    border-radius: 999px;
  }
  h1 {
    font-size: ${titleSize}px;
    line-height: 1.06;
    font-weight: 800;
    letter-spacing: -0.03em;
    text-align: center;
    white-space: pre-line;
    margin-bottom: ${Math.round(height * 0.013)}px;
    color: #141417;
  }
  .subtitle {
    font-size: ${subSize}px;
    line-height: 1.4;
    font-weight: 500;
    color: #4B4B55;
    text-align: center;
    max-width: ${Math.round(width * 0.84)}px;
    margin-bottom: ${Math.round(height * 0.026)}px;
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
    max-width: ${Math.round(width * 0.86)}px;
    background: #1C1C1F;
    padding: ${bezel}px;
    border-radius: ${frameRadius}px;
    box-shadow:
      0 36px 90px rgba(20, 20, 28, 0.22),
      0 10px 28px rgba(20, 20, 28, 0.12),
      inset 0 2px 0 rgba(255, 255, 255, 0.18);
    display: flex;
    flex-direction: column;
  }
  .screen {
    flex: 1;
    min-height: 0;
    border-radius: ${frameRadius - bezel}px;
    overflow: hidden;
    background: #F5F3EE;
    display: flex;
    flex-direction: column;
  }
  .status-bar {
    height: ${statusBarH}px;
    background: #F5F3EE;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }
  .island {
    width: ${Math.round(width * 0.18)}px;
    height: ${Math.round(statusBarH * 0.56)}px;
    background: #141416;
    border-radius: 999px;
  }
  .screen img {
    display: block;
    flex: 1;
    min-height: 0;
    height: 100%;
    width: auto;
    max-width: 100%;
    object-fit: contain;
  }
</style>
</head>
<body>
  <div class="brand-row">
    <img class="brand-icon" src="${iconDataUri}" alt="" />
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
  const topPad = Math.round(height * 0.044);
  const titleSize = Math.round(height * 0.054);
  const subSize = Math.round(height * 0.021);
  const eyebrowSize = Math.round(height * 0.015);
  const isMac = frameStyle === 'mac';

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
    background: ${slide.bg};
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", Roboto, sans-serif;
    color: #18181B;
    display: flex;
    flex-direction: column;
    align-items: center;
    padding: ${topPad}px ${padX}px ${Math.round(height * 0.042)}px;
  }
  .header {
    width: 100%;
    max-width: ${Math.round(width * 0.88)}px;
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    gap: ${Math.round(width * 0.04)}px;
    margin-bottom: ${Math.round(height * 0.030)}px;
  }
  .header-left {
    display: flex;
    flex-direction: column;
    gap: ${Math.round(height * 0.011)}px;
  }
  .brand-row {
    display: flex;
    align-items: center;
    gap: ${Math.round(height * 0.014)}px;
  }
  .brand-icon {
    width: ${Math.round(height * 0.036)}px;
    height: ${Math.round(height * 0.036)}px;
    border-radius: ${Math.round(height * 0.009)}px;
    box-shadow: 0 4px 12px rgba(24, 24, 27, 0.12);
  }
  .eyebrow {
    font-size: ${eyebrowSize}px;
    font-weight: 800;
    letter-spacing: 0.09em;
    color: ${slide.accent};
    background: ${slide.pillBg};
    padding: ${Math.round(height * 0.005)}px ${Math.round(height * 0.018)}px;
    border-radius: 999px;
  }
  h1 {
    font-size: ${titleSize}px;
    line-height: 1.05;
    font-weight: 800;
    letter-spacing: -0.03em;
    color: #141417;
  }
  .subtitle {
    font-size: ${subSize}px;
    line-height: 1.42;
    font-weight: 500;
    color: #4B4B55;
    max-width: ${Math.round(width * 0.36)}px;
    text-align: right;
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
    width: auto;
    max-width: ${Math.round(width * 0.88)}px;
    background: ${isMac ? '#FFFFFF' : '#1A1A1E'};
    padding: ${isMac ? '0' : `${Math.round(height * 0.016)}px`};
    border-radius: ${isMac ? `${Math.round(height * 0.016)}px` : `${Math.round(height * 0.034)}px`};
    box-shadow:
      0 42px 100px rgba(20, 20, 28, 0.22),
      0 12px 30px rgba(20, 20, 28, 0.12),
      0 0 0 1px rgba(24, 24, 27, 0.08);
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
    background: #F5F3EE;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .screen img {
    display: block;
    height: 100%;
    width: auto;
    max-width: 100%;
    object-fit: contain;
  }
</style>
</head>
<body>
  <div class="header">
    <div class="header-left">
      <div class="brand-row">
        <img class="brand-icon" src="${iconDataUri}" alt="" />
        <span class="eyebrow">${slide.eyebrow}</span>
      </div>
      <h1>${slide.headline.replace(/\n/g, ' ')}</h1>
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

function buildSocialOgHtml({ width, height, iconDataUri, colorImgUri, sunflowerImgUri, traceImgUri, isFeatureGraphic = false }) {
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
    gap: ${Math.round(10 * scale)}px;
    align-self: flex-start;
    background: rgba(255, 255, 255, 0.92);
    border: 1px solid rgba(24, 24, 27, 0.08);
    padding: ${Math.round(8 * scale)}px ${Math.round(16 * scale)}px ${Math.round(8 * scale)}px ${Math.round(10 * scale)}px;
    border-radius: 999px;
    box-shadow: 0 6px 18px rgba(24, 24, 27, 0.07);
  }
  .pill img {
    width: ${Math.round(28 * scale)}px;
    height: ${Math.round(28 * scale)}px;
    border-radius: ${Math.round(7 * scale)}px;
  }
  .pill span {
    font-size: ${Math.round(16 * scale)}px;
    font-weight: 700;
    color: #27272A;
    letter-spacing: -0.01em;
  }
  h1 {
    font-size: ${Math.round((isFeatureGraphic ? 56 : 62) * scale)}px;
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
      <img src="${iconDataUri}" alt="" />
      <span>${isFeatureGraphic ? 'Zero ads · Zero upsells' : 'colormesomething.com'}</span>
    </div>
    <h1>Color Me<br/>Something</h1>
    <p class="tagline">
      ${
        isFeatureGraphic
          ? 'Fill, draw, trace, and replay every stroke across 1,000+ pages.'
          : 'No ads, no upsells, no accounts. Fill, draw, trace, and replay every stroke.'
      }
    </p>
    <div class="chips">
      <span class="chip"><span class="dot" style="background:#F97316"></span>1,000+ Pages</span>
      <span class="chip"><span class="dot" style="background:#2563EB"></span>Trace Lightbox</span>
      <span class="chip"><span class="dot" style="background:#16A34A"></span>Replay Timeline</span>
      <span class="chip"><span class="dot" style="background:#9333EA"></span>Editable PNGs</span>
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
    <div class="badge-float">iOS · iPad · Mac · Windows · Linux · Android</div>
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
    gap: 12px;
    background: rgba(255, 255, 255, 0.94);
    border: 1px solid rgba(24, 24, 27, 0.08);
    padding: 10px 20px 10px 12px;
    border-radius: 999px;
    box-shadow: 0 6px 18px rgba(24, 24, 27, 0.07);
    margin-bottom: 22px;
  }
  .pill img {
    width: 34px;
    height: 34px;
    border-radius: 8px;
  }
  .pill span {
    font-size: 20px;
    font-weight: 700;
    color: #27272A;
  }
  h1 {
    font-size: 84px;
    line-height: 1.02;
    font-weight: 800;
    letter-spacing: -0.035em;
    margin-bottom: 18px;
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
    <img src="${iconDataUri}" alt="" />
    <span>colormesomething.com</span>
  </div>
  <h1>Color Me Something</h1>
  <p class="tagline">No ads, no upsells, no accounts. Fill, draw, trace, and replay every stroke.</p>
  <div class="chips">
    <span class="chip"><span class="dot" style="background:#F97316"></span>1,000+ Pages</span>
    <span class="chip"><span class="dot" style="background:#2563EB"></span>Trace Lightbox</span>
    <span class="chip"><span class="dot" style="background:#16A34A"></span>Replay Timeline</span>
    <span class="chip"><span class="dot" style="background:#9333EA"></span>Editable PNGs</span>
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
      console.log('1/2 Capturing live app screens across desktop, iPad, and phone...');
      await captureViewportSuite(cdp, baseUrl, {
        name: 'desktop',
        width: 1280,
        height: 800,
        dpr: 2,
        mobile: false,
      });
      await captureViewportSuite(cdp, baseUrl, {
        name: 'ipad',
        width: 1366,
        height: 1024,
        dpr: 2,
        mobile: true,
      });
      await captureViewportSuite(cdp, baseUrl, {
        name: 'phone',
        width: 430,
        height: 932,
        dpr: 3,
        mobile: true,
      });
    }

    console.log('2/2 Composing social OG image and store screenshots...');
    const iconDataUri = readDataUri(path.join(PUBLIC_DIR, 'icon-512.png'));
    const desktopColorUri = readDataUri(path.join(CAPTURE_DIR, 'desktop-1-color.png'));
    const desktopReplayUri = readDataUri(path.join(CAPTURE_DIR, 'desktop-2-replay.png'));
    const desktopSunflowerUri = readDataUri(path.join(CAPTURE_DIR, 'desktop-4-sunflower.png'));
    const desktopTraceUri = readDataUri(path.join(CAPTURE_DIR, 'desktop-3-trace.png'));

    // Social Open Graph image (1200x630)
    await renderHtmlToPng(
      cdp,
      buildSocialOgHtml({
        width: 1200,
        height: 630,
        iconDataUri,
        colorImgUri: desktopColorUri,
        sunflowerImgUri: desktopSunflowerUri,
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
        sunflowerImgUri: desktopSunflowerUri,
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
        traceImgUri: desktopTraceUri,
      }),
      1200,
      1200,
      path.join(PUBLIC_DIR, 'og-image-square.png'),
    );
    console.log('  Wrote public/og-image-square.png (1200x1200)');

    // Google Play Feature Graphic (1024x500)
    await renderHtmlToPng(
      cdp,
      buildSocialOgHtml({
        width: 1024,
        height: 500,
        iconDataUri,
        colorImgUri: desktopColorUri,
        sunflowerImgUri: desktopSunflowerUri,
        traceImgUri: desktopTraceUri,
        isFeatureGraphic: true,
      }),
      1024,
      500,
      path.join(STORE_DIR, 'android-feature-graphic.png'),
    );
    console.log('  Wrote store-assets/android-feature-graphic.png (1024x500)');

    // App Store Connect Product Page Header (3840x1646, 21:9 opaque PNG)
    await renderHtmlToPng(
      cdp,
      buildAppStoreHeaderHtml({
        width: 3840,
        height: 1646,
        colorImgUri: desktopColorUri,
        sunflowerImgUri: desktopSunflowerUri,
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
        sunflowerImgUri: desktopSunflowerUri,
        traceImgUri: desktopTraceUri,
      }),
      3840,
      2560,
      path.join(STORE_DIR, 'ios-search-results.png'),
    );
    console.log('  Wrote store-assets/ios-search-results.png (3840x2560)');

    for (const slide of SLIDES) {
      const phoneImgUri = readDataUri(path.join(CAPTURE_DIR, `phone-${slide.captureSuffix}.png`));
      const ipadImgUri = readDataUri(path.join(CAPTURE_DIR, `ipad-${slide.captureSuffix}.png`));
      const desktopImgUri = readDataUri(path.join(CAPTURE_DIR, `desktop-${slide.captureSuffix}.png`));

      // iOS iPhone 6.7"/6.9" App Store (1290x2796)
      await renderHtmlToPng(
        cdp,
        buildPortraitStoreHtml({
          width: 1290,
          height: 2796,
          slide,
          imgDataUri: phoneImgUri,
          iconDataUri,
          isIphone: true,
        }),
        1290,
        2796,
        path.join(STORE_DIR, 'ios-iphone', `${slide.slug}.png`),
      );

      // Android Google Play Phone (1080x1920)
      await renderHtmlToPng(
        cdp,
        buildPortraitStoreHtml({
          width: 1080,
          height: 1920,
          slide,
          imgDataUri: phoneImgUri,
          iconDataUri,
          isIphone: false,
        }),
        1080,
        1920,
        path.join(STORE_DIR, 'android-phone', `${slide.slug}.png`),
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
        path.join(STORE_DIR, 'ios-ipad', `${slide.slug}.png`),
      );

      // Android Tablet / Chromebook (2560x1600)
      await renderHtmlToPng(
        cdp,
        buildLandscapeStoreHtml({
          width: 2560,
          height: 1600,
          slide,
          imgDataUri: ipadImgUri,
          iconDataUri,
          frameStyle: 'tablet',
        }),
        2560,
        1600,
        path.join(STORE_DIR, 'android-tablet', `${slide.slug}.png`),
      );

      // Mac App Store / Windows / Linux Desktop (2560x1600)
      await renderHtmlToPng(
        cdp,
        buildLandscapeStoreHtml({
          width: 2560,
          height: 1600,
          slide,
          imgDataUri: desktopImgUri,
          iconDataUri,
          frameStyle: 'mac',
        }),
        2560,
        1600,
        path.join(STORE_DIR, 'desktop', `${slide.slug}.png`),
      );

      console.log(`  Composed store slides for ${slide.slug}`);
    }

    console.log('Done! Generated social image and all store screenshot sets.');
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
