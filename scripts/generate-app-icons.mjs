import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const FAVICON_SVG = path.join(PUBLIC_DIR, 'favicon.svg');
const ASSETS_DIR = path.join(ROOT, 'assets');
const TMP_DIR = path.join(ROOT, '.cache', 'icon-gen');

fs.mkdirSync(ASSETS_DIR, { recursive: true });
fs.mkdirSync(TMP_DIR, { recursive: true });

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
  throw new Error('Could not find Chrome/Chromium binary. Install Google Chrome or set CHROME_BIN.');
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

async function renderSvgToPng(cdp, svgMarkup, size, outPath, { transparent = false, bg = '#F6F4EE' } = {}) {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: size,
    height: size,
    deviceScaleFactor: 1,
    mobile: false,
    screenWidth: size,
    screenHeight: size,
  });
  if (transparent) {
    await cdp.send('Emulation.setDefaultBackgroundColorOverride', {
      color: { r: 0, g: 0, b: 0, a: 0 },
    });
  } else {
    await cdp.send('Emulation.setDefaultBackgroundColorOverride');
  }
  const html = `<!doctype html>
<html>
<head><meta charset="utf-8" /><style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  html, body { width: ${size}px; height: ${size}px; overflow: hidden; background: ${transparent ? 'transparent' : bg}; display: flex; align-items: center; justify-content: center; }
  svg { width: 100%; height: 100%; display: block; }
</style></head>
<body>${svgMarkup}</body>
</html>`;
  const frameId = (await cdp.send('Page.getFrameTree')).frameTree.frame.id;
  await cdp.send('Page.setDocumentContent', { frameId, html });
  await new Promise((r) => setTimeout(r, 60));
  const { data } = await cdp.send('Page.captureScreenshot', {
    format: 'png',
    omitBackground: transparent,
  });
  fs.writeFileSync(outPath, Buffer.from(data, 'base64'));
}

function buildIcoFromPngs(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: ICO
  header.writeUInt16LE(entries.length, 4);

  let offset = 6 + entries.length * 16;
  const dirBuffers = [];
  const dataBuffers = [];

  for (const { size, png } of entries) {
    const dir = Buffer.alloc(16);
    dir.writeUInt8(size >= 256 ? 0 : size, 0);
    dir.writeUInt8(size >= 256 ? 0 : size, 1);
    dir.writeUInt8(0, 2); // palette count
    dir.writeUInt8(0, 3); // reserved
    dir.writeUInt16LE(1, 4); // color planes
    dir.writeUInt16LE(32, 6); // bits per pixel
    dir.writeUInt32LE(png.length, 8);
    dir.writeUInt32LE(offset, 12);
    dirBuffers.push(dir);
    dataBuffers.push(png);
    offset += png.length;
  }

  return Buffer.concat([header, ...dirBuffers, ...dataBuffers]);
}

async function main() {
  const baseSvg = fs.readFileSync(FAVICON_SVG, 'utf8');
  // Full-bleed opaque SVG for iOS AppIcon and apple-touch-icon (no alpha corners; iOS masks it)
  const fullBleedSvg = baseSvg.replace('rx="112"', 'rx="0"');

  const bgOnlySvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
    <defs>
      <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#FFFDF8" />
        <stop offset="100%" stop-color="#F2EEE5" />
      </linearGradient>
    </defs>
    <rect x="0" y="0" width="512" height="512" fill="url(#bg)" />
  </svg>`;

  const fgOnlySvg = baseSvg
    .replace(/<rect[^>]*id="icon-bg"[^>]*\/>/, '')
    .replace(
      '<g id="icon-mark">',
      '<g id="icon-mark" transform="translate(256 256) scale(0.68) translate(-256 -256)">',
    );

  const makeSplashSvg = (bgHex) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2732 2732">
    <rect x="0" y="0" width="2732" height="2732" fill="${bgHex}" />
    <g transform="translate(1110 1110)">
      ${baseSvg.replace(/<svg[^>]*>/, '').replace(/<\/svg>/, '')}
    </g>
  </svg>`;

  const chromeBin = findChromeBinary();
  const { proc, pageWsUrl, userDataDir } = await launchChrome(chromeBin);
  const cdp = new CDPClient(pageWsUrl);

  try {
    await cdp.send('Page.enable');

    // Web favicons & PWA icons under public/
    const fav16Path = path.join(PUBLIC_DIR, 'favicon-16x16.png');
    const fav32Path = path.join(PUBLIC_DIR, 'favicon-32x32.png');
    await renderSvgToPng(cdp, baseSvg, 16, fav16Path, { transparent: true });
    await renderSvgToPng(cdp, baseSvg, 32, fav32Path, { transparent: true });
    await renderSvgToPng(cdp, fullBleedSvg, 180, path.join(PUBLIC_DIR, 'apple-touch-icon.png'), {
      transparent: false,
      bg: '#F6F4EE',
    });
    await renderSvgToPng(cdp, baseSvg, 192, path.join(PUBLIC_DIR, 'icon-192.png'), {
      transparent: true,
    });
    await renderSvgToPng(cdp, baseSvg, 512, path.join(PUBLIC_DIR, 'icon-512.png'), {
      transparent: true,
    });
    const fav48Tmp = path.join(TMP_DIR, 'favicon-48x48.png');
    await renderSvgToPng(cdp, baseSvg, 48, fav48Tmp, { transparent: true });
    fs.writeFileSync(
      path.join(PUBLIC_DIR, 'favicon.ico'),
      buildIcoFromPngs([
        { size: 16, png: fs.readFileSync(fav16Path) },
        { size: 32, png: fs.readFileSync(fav32Path) },
        { size: 48, png: fs.readFileSync(fav48Tmp) },
      ]),
    );

    // Capacitor mobile assets
    await renderSvgToPng(cdp, fullBleedSvg, 1024, path.join(ASSETS_DIR, 'icon-only.png'), {
      transparent: false,
      bg: '#F6F4EE',
    });
    await renderSvgToPng(cdp, bgOnlySvg, 1024, path.join(ASSETS_DIR, 'icon-background.png'), {
      transparent: false,
      bg: '#F6F4EE',
    });
    await renderSvgToPng(cdp, fgOnlySvg, 1024, path.join(ASSETS_DIR, 'icon-foreground.png'), {
      transparent: true,
    });
    await renderSvgToPng(cdp, makeSplashSvg('#F6F4EE'), 2732, path.join(ASSETS_DIR, 'splash.png'), {
      transparent: false,
      bg: '#F6F4EE',
    });
    await renderSvgToPng(
      cdp,
      makeSplashSvg('#1C1C1E'),
      2732,
      path.join(ASSETS_DIR, 'splash-dark.png'),
      { transparent: false, bg: '#1C1C1E' },
    );
    console.log('Wrote web icons under public/ and Capacitor source assets under assets/');
  } finally {
    cdp.close();
    proc.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 200));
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
