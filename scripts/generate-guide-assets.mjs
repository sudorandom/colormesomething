#!/usr/bin/env node
/**
 * Captures real screenshots and animated WebP clips from the store-safe Color Me Something build
 * (`dist-app/`, built via `pnpm run build:mobile` / `just build-app-web`) for the visual guide
 * (`/guide`), saving them to `public/guide/`.
 *
 * Usage:
 *   pnpm run generate:guide-assets
 *   # or:
 *   just guide-assets
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const dirArgIdx = process.argv.indexOf('--dir');
const DIST_DIR =
  dirArgIdx >= 0 && process.argv[dirArgIdx + 1]
    ? path.resolve(ROOT, process.argv[dirArgIdx + 1])
    : fs.existsSync(path.join(ROOT, 'dist-app'))
      ? path.join(ROOT, 'dist-app')
      : path.join(ROOT, 'dist');
const OUT_DIR = path.join(ROOT, 'public', 'guide');
const TMP_DIR = path.join(ROOT, '.cache', 'guide-captures');

const VIEW_W = 960;
const VIEW_H = 600;
const ANIM_W = 760;
const ANIM_H = 475;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
};

function findBinary(name, fallbacks = []) {
  const candidates = [...fallbacks, `/opt/homebrew/bin/${name}`, `/usr/local/bin/${name}`, `/usr/bin/${name}`];
  for (const bin of candidates) {
    if (bin && fs.existsSync(bin)) return bin;
  }
  return name;
}

const CHROME = findBinary('Google Chrome', [
  process.env.CHROME_BIN,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
]);
const CWEBP = findBinary('cwebp');
const IMG2WEBP = findBinary('img2webp');
const MAGICK = findBinary('magick');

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
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 1;
    this.pending = new Map();
    this.ready = new Promise((res, rej) => {
      this.ws.addEventListener('open', res);
      this.ws.addEventListener('error', rej);
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { res, rej } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) rej(new Error(msg.error.message));
        else res(msg.result);
      }
    });
  }
  async send(method, params = {}) {
    await this.ready;
    const id = this.id++;
    return new Promise((res, rej) => {
      this.pending.set(id, { res, rej });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expr) {
    const res = await this.send('Runtime.evaluate', {
      expression: expr,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        res.exceptionDetails.text + ': ' + JSON.stringify(res.exceptionDetails.exception),
      );
    }
    return res.result?.value;
  }
  async screenshotPng(outPath) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(outPath, Buffer.from(data, 'base64'));
  }
  async mouseMove(x, y, buttons = 0) {
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x,
      y,
      button: buttons ? 'left' : 'none',
      buttons,
    });
  }
  async mouseDown(x, y) {
    await this.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x,
      y,
      button: 'left',
      buttons: 1,
      clickCount: 1,
    });
  }
  async mouseUp(x, y) {
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x,
      y,
      button: 'left',
      buttons: 0,
      clickCount: 1,
    });
  }
  async click(x, y) {
    await this.mouseMove(x, y, 0);
    await this.mouseDown(x, y);
    await sleep(30);
    await this.mouseUp(x, y);
  }
  async keyDown(key, code) {
    await this.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key,
      code: code || key,
      windowsVirtualKeyCode: key === 'Shift' ? 16 : 0,
    });
  }
  async keyUp(key, code) {
    await this.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key,
      code: code || key,
      windowsVirtualKeyCode: key === 'Shift' ? 16 : 0,
    });
  }
  close() {
    try {
      this.ws.close();
    } catch {}
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function saveStaticWebp(pngPath, outName, width = VIEW_W) {
  const outPath = path.join(OUT_DIR, outName);
  execFileSync(CWEBP, ['-q', '84', '-resize', String(width), '0', pngPath, '-o', outPath], {
    stdio: 'ignore',
  });
  const kb = (fs.statSync(outPath).size / 1024).toFixed(1);
  console.log(`  wrote ${outName} (${kb} KB)`);
}

function buildAnimatedWebp(frames, outName, staticName) {
  const resizedDir = path.join(TMP_DIR, `resized-${outName.replace(/\W+/g, '_')}`);
  fs.rmSync(resizedDir, { recursive: true, force: true });
  fs.mkdirSync(resizedDir, { recursive: true });

  const args = ['-loop', '0'];
  const resizedPaths = [];
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    const resized = path.join(resizedDir, `f${String(i).padStart(3, '0')}.png`);
    execFileSync(MAGICK, [f.path, '-resize', `${ANIM_W}x${ANIM_H}!`, resized], {
      stdio: 'ignore',
    });
    resizedPaths.push(resized);
    args.push('-d', String(f.delayMs), '-lossy', '-q', '78', '-m', '4', resized);
  }
  const outPath = path.join(OUT_DIR, outName);
  args.push('-o', outPath);
  execFileSync(IMG2WEBP, args, { stdio: 'ignore' });
  const kb = (fs.statSync(outPath).size / 1024).toFixed(1);
  console.log(`  wrote ${outName} (${frames.length} frames, ${kb} KB)`);

  if (staticName) {
    // Use the most informative poster frame (default: last or marked poster frame)
    const posterIdx = frames.findIndex((f) => f.poster);
    const posterSrc = frames[posterIdx >= 0 ? posterIdx : Math.floor(frames.length * 0.65)].path;
    saveStaticWebp(posterSrc, staticName, ANIM_W);
  }
}

if (!fs.existsSync(DIST_DIR)) {
  throw new Error('Built bundle not found (expected dist-app/ or dist/). Run `pnpm run build:mobile` first.');
}
console.log(`Serving app bundle from ${path.relative(ROOT, DIST_DIR)}/`);

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.rmSync(TMP_DIR, { recursive: true, force: true });
fs.mkdirSync(TMP_DIR, { recursive: true });

const { server, port } = await startStaticServer();
const profileDir = path.join(TMP_DIR, 'chrome-profile');
fs.mkdirSync(profileDir, { recursive: true });

const chrome = spawn(
  CHROME,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    `--window-size=${VIEW_W},${VIEW_H}`,
    '--remote-debugging-port=0',
    `--user-data-dir=${profileDir}`,
    'about:blank',
  ],
  { stdio: ['ignore', 'pipe', 'pipe'] },
);

let wsUrl = '';
await new Promise((resolve, reject) => {
  chrome.stderr.on('data', (d) => {
    const m = d.toString().match(/DevTools listening on (ws:\/\/[^\s]+)/);
    if (m) {
      wsUrl = m[1];
      resolve();
    }
  });
  chrome.on('exit', (c) => reject(new Error(`Chrome exited ${c}`)));
});

const browserPort = new URL(wsUrl).port;
const targets = await (await fetch(`http://127.0.0.1:${browserPort}/json/list`)).json();
const pageTarget = targets.find((t) => t.type === 'page');
const cdp = new CDP(pageTarget.webSocketDebuggerUrl);

async function setViewport() {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: VIEW_W,
    height: VIEW_H,
    deviceScaleFactor: 2,
    mobile: false,
  });
}

async function openUrl(relUrl, waitMs = 1300) {
  await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}${relUrl}` });
  await sleep(waitMs);
  // Wait for canvas line art to finish loading if on canvas view
  await cdp.eval(`(async () => {
    for (let i = 0; i < 40; i++) {
      const busy = document.querySelector('.canvas-status-overlay');
      if (!busy) break;
      await new Promise((r) => setTimeout(r, 100));
    }
  })()`);
  await sleep(250);
}

async function getRect(selector) {
  return cdp.eval(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
  })()`);
}

async function clickSelector(selector) {
  const r = await getRect(selector);
  if (!r) throw new Error(`Selector not found: ${selector}`);
  await cdp.click(r.cx, r.cy);
  await sleep(160);
  return r;
}

async function getPaperRect() {
  return cdp.eval(`(() => {
    const el = document.querySelector('.canvas-layer-paint');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
  })()`);
}

async function drawStroke(points, opts = {}) {
  const stepMs = opts.stepMs ?? 12;
  const start = points[0];
  await cdp.mouseMove(start[0], start[1], 0);
  await cdp.mouseDown(start[0], start[1]);
  await sleep(stepMs);
  for (let i = 1; i < points.length; i++) {
    await cdp.mouseMove(points[i][0], points[i][1], 1);
    await sleep(stepMs);
    if (opts.onPoint) await opts.onPoint(i, points[i]);
  }
  if (!opts.holdDown) {
    const end = points[points.length - 1];
    await cdp.mouseUp(end[0], end[1]);
    await sleep(60);
  }
}

// Helper to render crisp animated touch rings / badges on top of the real canvas during gesture demos
async function showGestureOverlay(dots, label) {
  await cdp.eval(`(() => {
    let host = document.getElementById('__guide_gesture_overlay');
    if (!host) {
      host = document.createElement('div');
      host.id = '__guide_gesture_overlay';
      host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:99999;';
      document.body.appendChild(host);
    }
    const dots = ${JSON.stringify(dots)};
    const label = ${JSON.stringify(label || '')};
    host.innerHTML = dots.map((d) => \`
      <div style="
        position:fixed;left:\${d.x - 22}px;top:\${d.y - 22}px;width:44px;height:44px;border-radius:999px;
        background:rgba(0,122,255,0.22);border:3px solid rgba(0,122,255,0.92);
        box-shadow:0 4px 16px rgba(0,122,255,0.35), inset 0 0 0 4px rgba(255,255,255,0.55);
      "></div>
    \`).join('') + (label ? \`
      <div style="
        position:fixed;left:50%;top:64px;transform:translateX(-50%);
        padding:6px 14px;border-radius:999px;
        background:rgba(28,28,30,0.88);color:#fff;
        font:600 13px/1.2 -apple-system,BlinkMacSystemFont,sans-serif;
        letter-spacing:-0.01em;box-shadow:0 6px 20px rgba(0,0,0,0.24);
      ">\${label}</div>
    \` : '');
  })()`);
}

async function clearGestureOverlay() {
  await cdp.eval(`document.getElementById('__guide_gesture_overlay')?.remove()`);
}

let frameCounter = 0;
async function grabFrame(delayMs, poster = false) {
  const p = path.join(TMP_DIR, `cap_${String(++frameCounter).padStart(4, '0')}.png`);
  await cdp.screenshotPng(p);
  return { path: p, delayMs, poster };
}

try {
  await setViewport();

  // =========================================================================
  // 1. ASTRONAUT BEAR: Color it nicely, capture Tools Popover, Color Picker,
  //    Color/Eyedropper animation, Sheet Modes, Modes Demo, Gestures, Replay
  // =========================================================================
  console.log('1) Capturing Tools, Color Picker, Modes, Gestures, and Replay...');
  await openUrl('/sheet/space-bold-moon-rover');
  // Dismiss any web beta banner in storage and mute sounds
  await cdp.eval(`(() => {
    try { localStorage.setItem('cms.webBetaBannerDismissed.v1', '1'); } catch {}
  })()`);

  const paper = await getPaperRect();
  if (!paper) throw new Error('Paper canvas not found');

  // Pick a vibrant cell from the Color Picker grid by (row 0..9 hue, col 1..6 brightness)
  const pickSwatch = async (row, col = 4) => {
    await clickSelector('.pk-wheel-btn');
    await sleep(180);
    await clickSelector('button[role="tab"][aria-label="Grid"]');
    await sleep(120);
    await cdp.eval(`(() => {
      const cells = Array.from(document.querySelectorAll('.color-grid-cell')).map((el) => {
        const r = el.getBoundingClientRect();
        return { el, x: Math.round(r.left), y: Math.round(r.top) };
      });
      const ys = Array.from(new Set(cells.map((c) => c.y))).sort((a, b) => a - b);
      const xs = Array.from(new Set(cells.map((c) => c.x))).sort((a, b) => a - b);
      const ty = ys[Math.min(${row}, ys.length - 1)];
      const tx = xs[Math.min(${col}, xs.length - 1)];
      const hit = cells.find((c) => c.y === ty && c.x === tx) || cells[0];
      hit?.el.click();
    })()`);
    await sleep(420);
    const closeBtn = await getRect('button[aria-label="Close color palette"]');
    if (closeBtn) {
      await cdp.click(closeBtn.cx, closeBtn.cy);
      await sleep(140);
    }
  };

  // Fill regions of astronaut-bear with vibrant colors so every screenshot pops
  await pickSwatch(1, 3); // warm golden amber for bear face
  await cdp.click(paper.x + paper.w * 0.50, paper.y + paper.h * 0.42);
  await sleep(120);
  await pickSwatch(6, 3); // sky blue for helmet ring
  await cdp.click(paper.x + paper.w * 0.50, paper.y + paper.h * 0.27);
  await sleep(120);
  await pickSwatch(0, 4); // bright coral-red for spacesuit body & arms
  await cdp.click(paper.x + paper.w * 0.42, paper.y + paper.h * 0.61);
  await sleep(100);
  await cdp.click(paper.x + paper.w * 0.30, paper.y + paper.h * 0.61);
  await sleep(100);
  await cdp.click(paper.x + paper.w * 0.70, paper.y + paper.h * 0.61);
  await sleep(120);
  await pickSwatch(2, 4); // sunny yellow for chest circle
  await cdp.click(paper.x + paper.w * 0.50, paper.y + paper.h * 0.60);
  await sleep(120);
  await pickSwatch(7, 4); // royal indigo for boots
  await cdp.click(paper.x + paper.w * 0.40, paper.y + paper.h * 0.70);
  await sleep(100);
  await cdp.click(paper.x + paper.w * 0.60, paper.y + paper.h * 0.70);
  await sleep(160);

  // Helper: open the Tools & Brushes popover and select a category tab (0=Recent, 1=Sketch, 2=Ink, 3=Paint, 4=Fun)
  const openBrushPickerTab = async (tabIndex = 4) => {
    await cdp.eval(`(() => {
      if (!document.querySelector('.brush-picker-popover')) {
        const primary = document.querySelector('.pk-tool-primary');
        if (primary && !primary.classList.contains('selected')) {
          primary.click();
        }
        primary?.click();
      }
    })()`);
    await sleep(220);
    await cdp.eval(`(() => {
      const tabs = Array.from(document.querySelectorAll('.brush-picker-rail-btn'));
      tabs[${tabIndex}]?.click();
    })()`);
    await sleep(220);
  };

  const selectBrush = async (tabIndex, cardIndex) => {
    await openBrushPickerTab(tabIndex);
    await cdp.eval(`(() => {
      const cards = Array.from(document.querySelectorAll('.brush-picker-card'));
      cards[${cardIndex}]?.click();
    })()`);
    await sleep(180);
  };

  const setEdgeSlider = async (kind, fracFromBottom) => {
    const rect = await getRect(`.edge-slider-${kind}`);
    if (rect) {
      await cdp.click(rect.cx, rect.y + rect.h * (1 - fracFromBottom));
      await sleep(120);
    }
  };

  // Draw expressive Neon & Glitter accents so Replay and Brush Picker screenshots pop
  await selectBrush(4, 1); // Fun -> Neon
  await setEdgeSlider('size', 0.36);
  await pickSwatch(5, 4); // bright teal
  await drawStroke([
    [paper.x + paper.w * 0.17, paper.y + paper.h * 0.25],
    [paper.x + paper.w * 0.23, paper.y + paper.h * 0.19],
    [paper.x + paper.w * 0.29, paper.y + paper.h * 0.26],
  ]);
  await selectBrush(4, 0); // Fun -> Glitter
  await setEdgeSlider('size', 0.42);
  await pickSwatch(9, 4); // vivid magenta
  await drawStroke([
    [paper.x + paper.w * 0.71, paper.y + paper.h * 0.22],
    [paper.x + paper.w * 0.77, paper.y + paper.h * 0.28],
    [paper.x + paper.w * 0.83, paper.y + paper.h * 0.22],
  ]);
  await sleep(200);

  // --- 1a. Static Screenshot: Brush Picker Popover & Vertical Edge Sliders ---
  await openBrushPickerTab(4); // Fun tab showing Glitter, Neon, Rainbow, Splatter live previews
  await sleep(280);
  const toolsPng = path.join(TMP_DIR, 'tools-popover.png');
  await cdp.screenshotPng(toolsPng);
  saveStaticWebp(toolsPng, 'tools-popover.webp');
  // Close popover by tapping stage corner
  await cdp.click(40, 120);
  await sleep(180);

  // --- 1b. Animated WebP: Switching tools/brushes & moving compact dock to edges ---
  console.log('2) Capturing dock-move.webp...');
  const dockFrames = [];
  dockFrames.push(await grabFrame(650));
  await selectBrush(3, 0); // Paint -> Fill Bucket
  dockFrames.push(await grabFrame(340));
  await selectBrush(3, 1); // Paint -> Watercolor
  dockFrames.push(await grabFrame(380, true));
  await selectBrush(4, 1); // Fun -> Neon
  dockFrames.push(await grabFrame(340));
  await clickSelector('.pk-tool-eraser');
  dockFrames.push(await grabFrame(340));
  await clickSelector('.pk-tool-primary');
  dockFrames.push(await grabFrame(320));

  const dragDockSmooth = async (targetX, targetY, steps = 7) => {
    const handle = await getRect('.pk-drag-handle');
    if (!handle) return;
    await cdp.mouseMove(handle.cx, handle.cy, 0);
    await cdp.mouseDown(handle.cx, handle.cy);
    await sleep(40);
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      const ease = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      const x = handle.cx + (targetX - handle.cx) * ease;
      const y = handle.cy + (targetY - handle.cy) * ease;
      await cdp.mouseMove(x, y, 1);
      await sleep(35);
      dockFrames.push(await grabFrame(95));
    }
    await cdp.mouseUp(targetX, targetY);
    await sleep(160);
    dockFrames.push(await grabFrame(120));
    await sleep(160);
    dockFrames.push(await grabFrame(680));
  };

  await dragDockSmooth(VIEW_W - 44, VIEW_H * 0.5, 7);
  await dragDockSmooth(44, VIEW_H * 0.5, 8);
  await dragDockSmooth(VIEW_W * 0.5 - 220, VIEW_H - 42, 7);
  buildAnimatedWebp(dockFrames, 'dock-move.webp', 'dock-move-static.webp');

  // --- 1c. Static Screenshot & Animated WebP: Color Picker + Eyedropper ---
  console.log('3) Capturing color-picker.webp & color-eyedropper.webp...');
  const colorFrames = [];
  await clickSelector('.pk-wheel-btn');
  await sleep(260);
  // Ensure Grid tab is active for static screenshot
  await clickSelector('button[role="tab"][aria-label="Grid"]');
  await sleep(220);
  const colorPickerPng = path.join(TMP_DIR, 'color-picker.png');
  await cdp.screenshotPng(colorPickerPng);
  saveStaticWebp(colorPickerPng, 'color-picker.webp');

  colorFrames.push(await grabFrame(700, true));
  for (const tab of ['Disc', 'Sliders', 'Harmonies']) {
    await clickSelector(`button[role="tab"][aria-label="${tab}"]`);
    // Grab mid-slide + settled frame so the tab indicator animation looks fluid
    await sleep(90);
    colorFrames.push(await grabFrame(100));
    await sleep(180);
    colorFrames.push(await grabFrame(620));
  }
  // Click Eyedropper and sweep smoothly across multiple painted regions!
  await clickSelector('button[aria-label="Sample color from canvas"]');
  await sleep(200);
  const sampleWaypoints = [
    [paper.x + paper.w * 0.50, paper.y + paper.h * 0.27], // red helmet
    [paper.x + paper.w * 0.50, paper.y + paper.h * 0.42], // orange bear face
    [paper.x + paper.w * 0.50, paper.y + paper.h * 0.58], // blue spacesuit
    [paper.x + paper.w * 0.24, paper.y + paper.h * 0.24], // teal accent
    [paper.x + paper.w * 0.50, paper.y + paper.h * 0.42], // settle on orange face
  ];
  await cdp.mouseMove(sampleWaypoints[0][0], sampleWaypoints[0][1], 0);
  await sleep(100);
  await cdp.mouseDown(sampleWaypoints[0][0], sampleWaypoints[0][1]);
  await sleep(100);
  colorFrames.push(await grabFrame(260));
  for (let w = 0; w < sampleWaypoints.length - 1; w++) {
    const [x0, y0] = sampleWaypoints[w];
    const [x1, y1] = sampleWaypoints[w + 1];
    const subSteps = 3;
    for (let s = 1; s <= subSteps; s++) {
      const t = s / subSteps;
      await cdp.mouseMove(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, 1);
      await sleep(45);
      colorFrames.push(await grabFrame(s === subSteps ? 220 : 95));
    }
  }
  const lastSample = sampleWaypoints[sampleWaypoints.length - 1];
  await cdp.mouseUp(lastSample[0], lastSample[1]);
  // Capture the color droplet flying into the dock swatch!
  for (let f = 0; f < 5; f++) {
    await sleep(75);
    colorFrames.push(await grabFrame(95));
  }
  await sleep(220);
  colorFrames.push(await grabFrame(800));
  buildAnimatedWebp(colorFrames, 'color-eyedropper.webp', 'color-eyedropper-static.webp');

  // --- 1d. Static Screenshot & Animated WebP: Sheet Modes (Under / Inside / Over / Trace) ---
  console.log('4) Capturing sheet-modes.webp & modes-demo.webp...');
  // Wait for the eyedropper "Picked #..." toast to fade so it doesn't overlap the Sheet Mode popover
  await sleep(2600);
  const modeFrames = [];
  await clickSelector('.notes-sheet-mode-btn');
  await sleep(260);
  const sheetModesPng = path.join(TMP_DIR, 'sheet-modes.png');
  await cdp.screenshotPng(sheetModesPng);
  saveStaticWebp(sheetModesPng, 'sheet-modes.webp');
  modeFrames.push(await grabFrame(800, true));

  // Switch to Inside mode
  await cdp.eval(`(() => {
    const btns = Array.from(document.querySelectorAll('.sheet-mode-popover button'));
    const inside = btns.find((b) => /inside/i.test(b.textContent || ''));
    inside?.click();
  })()`);
  await sleep(260);
  modeFrames.push(await grabFrame(650));

  // Close popover & draw a smooth, multi-point marker stroke across the face to show Inside clipping live
  await clickSelector('button[aria-label="Close sheet mode options"]');
  await sleep(160);
  await selectBrush(2, 3); // Ink -> Marker
  await setEdgeSlider('size', 0.34);
  await pickSwatch(2, 4); // sunny yellow so clipping against the orange bear face is crystal clear
  modeFrames.push(await grabFrame(320));
  const insidePts = [];
  for (let i = 0; i <= 14; i++) {
    const t = i / 14;
    insidePts.push([
      paper.x + paper.w * (0.40 + t * 0.28),
      paper.y + paper.h * (0.35 + Math.sin(t * Math.PI) * 0.08),
    ]);
  }
  await drawStroke(insidePts, {
    stepMs: 18,
    onPoint: async (i) => {
      if (i % 2 === 0) modeFrames.push(await grabFrame(95));
    },
  });
  modeFrames.push(await grabFrame(700));

  // Switch to Trace mode!
  await clickSelector('.notes-sheet-mode-btn');
  await sleep(220);
  modeFrames.push(await grabFrame(380));
  await cdp.eval(`(() => {
    const btns = Array.from(document.querySelectorAll('.sheet-mode-popover button'));
    const trace = btns.find((b) => /trace/i.test(b.textContent || ''));
    trace?.click();
  })()`);
  await sleep(280);
  modeFrames.push(await grabFrame(750));
  await clickSelector('button[aria-label="Close sheet mode options"]');
  await sleep(220);
  modeFrames.push(await grabFrame(950));
  // Switch back to Color mode for next captures
  await clickSelector('.notes-sheet-mode-btn');
  await sleep(200);
  await cdp.eval(`(() => {
    const btns = Array.from(document.querySelectorAll('.sheet-mode-popover button'));
    const colorBtn = btns.find((b) => /^color$/i.test((b.textContent || '').trim()) || b.classList.contains('mode-color'));
    colorBtn?.click();
  })()`);
  await sleep(220);
  await clickSelector('button[aria-label="Close sheet mode options"]');
  await sleep(160);
  buildAnimatedWebp(modeFrames, 'modes-demo.webp', 'modes-demo-static.webp');

  // --- 1e. Static Screenshot: More menu & Animated WebP: Replay & Time-Travel ---
  console.log('5) Capturing more-menu.webp & replay-demo.webp...');
  const replayFrames = [];
  await clickSelector('button[aria-label="More options"]');
  await sleep(260);
  const moreMenuPng = path.join(TMP_DIR, 'more-menu.png');
  await cdp.screenshotPng(moreMenuPng);
  saveStaticWebp(moreMenuPng, 'more-menu.webp');
  replayFrames.push(await grabFrame(600));
  await cdp.eval(`(() => {
    const btns = Array.from(document.querySelectorAll('.menu-popover button'));
    const replay = btns.find((b) => /replay/i.test(b.textContent || ''));
    replay?.click();
  })()`);
  await sleep(300);
  // Capture smooth playback frames as strokes and fills replay automatically
  for (let i = 0; i < 18; i++) {
    replayFrames.push(await grabFrame(160, i === 12));
    await sleep(140);
  }
  // Pause replay and scrub back across several filmstrip steps so time-travel is unmistakable
  await cdp.eval(`document.querySelector('button[aria-label="Pause replay"]')?.click()`);
  await sleep(160);
  const thumbCount = await cdp.eval(`document.querySelectorAll('.replay-filmstrip-frame').length`);
  if (thumbCount >= 4) {
    const targets = [
      thumbCount - 2,
      Math.max(1, Math.floor(thumbCount * 0.65)),
      Math.max(1, Math.floor(thumbCount * 0.45)),
      Math.max(1, Math.floor(thumbCount * 0.25)),
      Math.max(1, Math.floor(thumbCount * 0.5)),
    ];
    for (let tIdx = 0; tIdx < targets.length; tIdx++) {
      await cdp.eval(`document.querySelectorAll('.replay-filmstrip-frame')[${targets[tIdx]}]?.click()`);
      await sleep(160);
      replayFrames.push(await grabFrame(tIdx === targets.length - 1 ? 1050 : 280));
    }
  }
  // Exit replay
  await cdp.eval(`(() => {
    const done = document.querySelector('.replay-done-btn, button[aria-label="Close replay"]');
    done?.click();
  })()`);
  await sleep(250);
  buildAnimatedWebp(replayFrames, 'replay-demo.webp', 'replay-demo-static.webp');

  // --- 1f. Animated WebP: Touch Gestures (2-finger Undo, 3-finger Redo, Pinch/Rotate) ---
  console.log('6) Capturing gestures-undo.webp...');
  const gestureFrames = [];
  await selectBrush(2, 1); // Ink -> Brush Pen
  await setEdgeSlider('size', 0.32);
  await pickSwatch(8, 4); // vivid purple-pink
  gestureFrames.push(await grabFrame(420));
  const gestureStrokePts = [];
  for (let i = 0; i <= 12; i++) {
    const t = i / 12;
    gestureStrokePts.push([
      paper.x + paper.w * (0.18 + t * 0.34),
      paper.y + paper.h * (0.72 + Math.sin(t * Math.PI * 2) * 0.05),
    ]);
  }
  await drawStroke(gestureStrokePts, {
    stepMs: 16,
    onPoint: async (i) => {
      if (i % 3 === 0) gestureFrames.push(await grabFrame(95));
    },
  });
  await sleep(120);
  gestureFrames.push(await grabFrame(480));

  // Show 2-finger tap visual overlay & trigger real Undo
  await showGestureOverlay(
    [
      { x: paper.cx - 32, y: paper.cy },
      { x: paper.cx + 32, y: paper.cy - 10 },
    ],
    '2-finger tap · Undo',
  );
  gestureFrames.push(await grabFrame(480, true));
  await clickSelector('button[aria-label="Undo"]');
  await sleep(140);
  gestureFrames.push(await grabFrame(620));
  await clearGestureOverlay();
  gestureFrames.push(await grabFrame(360));

  // Show 3-finger tap visual overlay & trigger real Redo
  await showGestureOverlay(
    [
      { x: paper.cx - 52, y: paper.cy + 4 },
      { x: paper.cx, y: paper.cy - 12 },
      { x: paper.cx + 52, y: paper.cy + 4 },
    ],
    '3-finger tap · Redo',
  );
  gestureFrames.push(await grabFrame(480));
  await clickSelector('button[aria-label="Redo"]');
  await sleep(140);
  gestureFrames.push(await grabFrame(620));
  await clearGestureOverlay();
  gestureFrames.push(await grabFrame(300));

  // Smooth pinch-zoom in across 6 steps with expanding touch rings
  for (let z = 0; z < 6; z++) {
    const spread = 42 + z * 14;
    await showGestureOverlay(
      [
        { x: paper.cx - spread, y: paper.cy + spread * 0.38 },
        { x: paper.cx + spread, y: paper.cy - spread * 0.38 },
      ],
      'Pinch & twist · Zoom & rotate',
    );
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      x: paper.cx,
      y: paper.cy,
      deltaX: 0,
      deltaY: -75,
      modifiers: 2, // Ctrl+wheel = zoom
    });
    await sleep(90);
    gestureFrames.push(await grabFrame(z === 5 ? 650 : 105));
  }
  await clearGestureOverlay();
  // Reset view by clicking zoom pill
  await cdp.eval(`document.querySelector('.canvas-zoom-pill button')?.click()`);
  await sleep(140);
  gestureFrames.push(await grabFrame(120));
  await sleep(160);
  gestureFrames.push(await grabFrame(650));
  buildAnimatedWebp(gestureFrames, 'gestures-undo.webp', 'gestures-undo-static.webp');

  // =========================================================================
  // 2. BLANK PAGE: QuickShape (Shape Snapping) live recording!
  // =========================================================================
  console.log('7) Capturing quickshape-demo.webp on Blank Page...');
  await sleep(1000); // let Astronaut Bear flush to My Book first
  await openUrl('/sheet/blank-page');
  const blankPaper = await getPaperRect();
  if (!blankPaper) throw new Error('Blank paper not found');
  await selectBrush(2, 2); // Ink -> Monoline (crisp uniform line for snapped shapes)
  await setEdgeSlider('size', 0.36);
  await pickSwatch(6, 4); // vivid cobalt blue

  const qsFrames = [];
  qsFrames.push(await grabFrame(420));

  // Draw a gently hand-sketched oval on the left side (natural human wobble that snaps cleanly)
  const cx1 = blankPaper.x + blankPaper.w * 0.33;
  const cy1 = blankPaper.y + blankPaper.h * 0.48;
  const rx = blankPaper.w * 0.13;
  const ry = blankPaper.h * 0.18;
  const circlePts = [];
  const steps = 40;
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    const wobble = Math.sin(a * 3) * 3.5 + Math.cos(a * 2) * 2.5;
    circlePts.push([
      cx1 + Math.cos(a) * (rx + wobble),
      cy1 + Math.sin(a) * (ry + wobble * 0.7),
    ]);
  }
  await drawStroke(circlePts, {
    stepMs: 12,
    holdDown: true,
    onPoint: async (i) => {
      if (i % 4 === 0) {
        qsFrames.push(await grabFrame(85));
      }
    },
  });
  await sleep(100);
  qsFrames.push(await grabFrame(460)); // rough wobbly oval before snap

  // Tap Shift (same as second-finger tap!) -> snaps to crisp oval!
  await showGestureOverlay([{ x: cx1 + rx + 56, y: cy1 + 10 }], 'Tap 2nd finger (or Shift) · Snap shape');
  await cdp.keyDown('Shift', 'ShiftLeft');
  await sleep(90);
  await cdp.keyUp('Shift', 'ShiftLeft');
  await sleep(150);
  qsFrames.push(await grabFrame(620)); // crisp snapped oval + QuickShape badge!

  // Smoothly drag handle to resize & tilt across 5 frames
  const dragStart = circlePts[circlePts.length - 1];
  const dragEnd = [cx1 + rx * 1.18, cy1 - 18];
  for (let s = 1; s <= 5; s++) {
    const t = s / 5;
    await cdp.mouseMove(
      dragStart[0] + (dragEnd[0] - dragStart[0]) * t,
      dragStart[1] + (dragEnd[1] - dragStart[1]) * t,
      1,
    );
    await sleep(55);
    qsFrames.push(await grabFrame(100));
  }

  // Tap Shift again -> locks perfect circle!
  await showGestureOverlay([{ x: cx1 + rx + 64, y: cy1 + 10 }], 'Tap again · Lock perfect circle');
  await cdp.keyDown('Shift', 'ShiftLeft');
  await sleep(90);
  await cdp.keyUp('Shift', 'ShiftLeft');
  await sleep(160);
  qsFrames.push(await grabFrame(760)); // perfect locked circle!
  await clearGestureOverlay();
  await cdp.mouseUp(dragEnd[0], dragEnd[1]);
  await sleep(180);
  qsFrames.push(await grabFrame(460));

  // Second shape: rough hand-drawn triangle on the right side -> snap!
  await pickSwatch(0, 4); // warm coral-red
  const tx = blankPaper.x + blankPaper.w * 0.68;
  const ty = blankPaper.y + blankPaper.h * 0.46;
  const tr = blankPaper.w * 0.14;
  const triCorners = [
    [tx, ty - tr * 0.95],
    [tx + tr * 0.92, ty + tr * 0.78],
    [tx - tr * 0.92, ty + tr * 0.74],
    [tx + 6, ty - tr * 0.90],
  ];
  const triPts = [];
  for (let seg = 0; seg < 3; seg++) {
    const [x0, y0] = triCorners[seg];
    const [x1, y1] = triCorners[seg + 1];
    for (let k = 0; k < 12; k++) {
      const t = k / 12;
      const wob = Math.sin(t * Math.PI * 3 + seg) * 7;
      triPts.push([x0 + (x1 - x0) * t + wob, y0 + (y1 - y0) * t - wob * 0.7]);
    }
  }
  triPts.push(triCorners[3]);
  await drawStroke(triPts, {
    stepMs: 12,
    holdDown: true,
    onPoint: async (i) => {
      if (i % 4 === 0) qsFrames.push(await grabFrame(85));
    },
  });
  await sleep(100);
  qsFrames.push(await grabFrame(440)); // rough wobbly triangle
  await showGestureOverlay([{ x: tx + tr + 40, y: ty }], 'Tap 2nd finger (or Shift) · Snap triangle');
  await cdp.keyDown('Shift', 'ShiftLeft');
  await sleep(90);
  await cdp.keyUp('Shift', 'ShiftLeft');
  await sleep(180);
  qsFrames.push(await grabFrame(780, true)); // crisp snapped circle + triangle!
  await clearGestureOverlay();
  await cdp.mouseUp(triCorners[3][0], triCorners[3][1]);
  await sleep(200);
  qsFrames.push(await grabFrame(1000));

  buildAnimatedWebp(qsFrames, 'quickshape-demo.webp', 'quickshape-demo-static.webp');

  // --- 3. Static Screenshots: My Book (/saved) and Pages (/pages) ---
  console.log('8) Capturing pages-book.webp & pages-browse.webp...');
  await sleep(1200);
  await clickSelector('.notes-pages-btn');
  await sleep(700);
  await cdp.eval(`(() => {
    const bookBtn =
      document.querySelector('.gallery-view .category-pill-my-book') ||
      Array.from(document.querySelectorAll('.gallery-tab, button[role="tab"]')).find((b) =>
        /my book/i.test(b.textContent || ''),
      );
    bookBtn?.click();
  })()`);
  await sleep(1400);
  const bookPng = path.join(TMP_DIR, 'pages-book.png');
  await cdp.screenshotPng(bookPng);
  saveStaticWebp(bookPng, 'pages-book.webp');

  await cdp.eval(`(() => {
    const pills = Array.from(document.querySelectorAll('.gallery-view .category-pill'));
    const allPill = pills.find((el) => {
      const label = el.querySelector('.category-pill-label');
      return /^all$/i.test(((label ? label.textContent : el.textContent) || '').trim());
    });
    if (allPill) {
      allPill.click();
      return;
    }
    const tabs = Array.from(document.querySelectorAll('.gallery-tab, button[role="tab"]'));
    const pagesTab = tabs.find((b) => /pages/i.test(b.textContent || ''));
    pagesTab?.click();
  })()`);
  await sleep(1800);
  // Keep guide screenshots free of third-party Pokémon trademarks
  await cdp.eval(`(() => {
    const btns = Array.from(document.querySelectorAll('button'));
    for (const btn of btns) {
      if (/pok[eé]mon/i.test(btn.textContent || '')) {
        btn.style.display = 'none';
      }
    }
  })()`);
  await sleep(150);
  const browsePng = path.join(TMP_DIR, 'pages-browse.png');
  await cdp.screenshotPng(browsePng);
  saveStaticWebp(browsePng, 'pages-browse.webp');

  console.log('\nAll guide screenshots and animations captured successfully!');
} finally {
  cdp.close();
  chrome.kill('SIGKILL');
  server.close();
  await sleep(450);
  try {
    fs.rmSync(TMP_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  } catch {
    // Ignore transient Chrome profile lock cleanup errors
  }
}
