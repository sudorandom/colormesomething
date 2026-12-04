import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const FAVICON_SVG = path.join(ROOT, 'public', 'favicon.svg');
const BUILD_DIR = path.join(ROOT, 'build');
const ASSETS_DIR = path.join(ROOT, 'assets');
const TMP_DIR = path.join(ROOT, '.cache', 'icon-gen');

fs.mkdirSync(BUILD_DIR, { recursive: true });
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

async function main() {
  const baseSvg = fs.readFileSync(FAVICON_SVG, 'utf8');
  // Full-bleed opaque SVG for iOS AppIcon (no alpha corners; iOS masks it)
  const fullBleedSvg = baseSvg.replace('rx="112"', 'rx="0"');
  // macOS squircle with Apple HIG ~8.5% outer breathing room + subtle drop shadow
  const macSvg = baseSvg
    .replace(
      '<defs>',
      `<defs><filter id="macShadow" x="-15%" y="-15%" width="130%" height="130%"><feDropShadow dx="0" dy="10" stdDeviation="14" flood-color="#18181B" flood-opacity="0.18" /></filter>`,
    )
    .replace(
      '<!-- Rounded tile background -->',
      '<g transform="translate(256 256) scale(0.83) translate(-256 -256)" filter="url(#macShadow)"><!-- Rounded tile background -->',
    )
    .replace('</svg>', '</g></svg>');

  const bgOnlySvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
    <defs>
      <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#FFFDF8" />
        <stop offset="100%" stop-color="#F2EFE8" />
      </linearGradient>
    </defs>
    <rect x="0" y="0" width="512" height="512" fill="url(#bg)" />
  </svg>`;

  const fgOnlySvg = baseSvg
    .replace(/<rect x="0" y="0" width="512" height="512" rx="112" fill="url\(#bg\)" \/>/, '')
    .replace(
      '<!-- Colorful segmented palette arc behind pencil -->',
      '<g transform="translate(256 256) scale(0.68) translate(-256 -256)"><!-- Colorful segmented palette arc behind pencil -->',
    )
    .replace('</svg>', '</g></svg>');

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

    const desktopPng = path.join(BUILD_DIR, 'icon.png');
    await renderSvgToPng(cdp, macSvg, 1024, desktopPng, { transparent: true });
    console.log('Wrote build/icon.png (1024x1024)');

    // Also render clean 256/128/64/48/32/16 PNGs for Windows .ico
    const icoPngs = [];
    for (const sz of [256, 128, 64, 48, 32, 16]) {
      const p = path.join(TMP_DIR, `win-${sz}.png`);
      await renderSvgToPng(cdp, baseSvg, sz, p, { transparent: true });
      icoPngs.push(p);
    }
    execFileSync('magick', [...icoPngs, path.join(BUILD_DIR, 'icon.ico')], { stdio: 'inherit' });
    console.log('Wrote build/icon.ico');

    // Generate macOS .icns using native iconutil (with clean 8-bit PNGs from Chrome!)
    const iconsetDir = path.join(TMP_DIR, 'icon.iconset');
    fs.rmSync(iconsetDir, { recursive: true, force: true });
    fs.mkdirSync(iconsetDir, { recursive: true });
    const icnsEntries = [
      ['icon_16x16.png', 16],
      ['icon_16x16@2x.png', 32],
      ['icon_32x32.png', 32],
      ['icon_32x32@2x.png', 64],
      ['icon_128x128.png', 128],
      ['icon_128x128@2x.png', 256],
      ['icon_256x256.png', 256],
      ['icon_256x256@2x.png', 512],
      ['icon_512x512.png', 512],
      ['icon_512x512@2x.png', 1024],
    ];
    for (const [name, sz] of icnsEntries) {
      await renderSvgToPng(cdp, macSvg, sz, path.join(iconsetDir, name), { transparent: true });
    }
    try {
      execFileSync('iconutil', ['-c', 'icns', iconsetDir, '-o', path.join(BUILD_DIR, 'icon.icns')], {
        stdio: 'inherit',
      });
      console.log('Wrote build/icon.icns');
    } catch {
      console.warn('iconutil unavailable; electron-builder will build .icns from build/icon.png');
    }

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
    console.log('Wrote Capacitor source assets under assets/');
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
