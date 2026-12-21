import { convertColoredSvgToLineArt, parseSvgAspectRatio } from '../src/lib/svgLineArt';
import { encodeSheetLayerBytes, vectorizeCanvasToSheetLayer } from '../src/lib/sheetLayer';

declare global {
  interface Window {
    __PENDING_SHEETS__: string[];
  }
}

const CANONICAL_MAX_DIM = 1200;

function reportError(msg: string): void {
  void fetch('/error', {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: msg,
  }).catch(() => {});
}

window.addEventListener('error', (e) => reportError(`window.error: ${e.message}`));
window.addEventListener('unhandledrejection', (e) =>
  reportError(`unhandledrejection: ${String(e.reason)}`),
);

function prepareSvgForImageLoad(svgText: string, width: number, height: number): string {
  const { w: rawW, h: rawH } = parseSvgAspectRatio(svgText);
  return svgText.replace(/<svg\b([^>]*)>/i, (_match, attrs: string) => {
    const hasXmlns = /\bxmlns\s*=/i.test(attrs);
    const hasViewBox = /\bviewBox\s*=/i.test(attrs);
    const stripped = attrs
      .replace(/\s+(?:width|height|preserveAspectRatio)\s*=\s*(?:"[^"]*"|'[^']*')/gi, '')
      .trimEnd();
    const xmlnsAttr = hasXmlns ? '' : ' xmlns="http://www.w3.org/2000/svg"';
    const viewBoxAttr = hasViewBox ? '' : ` viewBox="0 0 ${rawW} ${rawH}"`;
    // Force preserveAspectRatio="none" to match lineArt.ts prepareSvgForImageLoad exactly,
    // mapping the viewBox linearly into the uniformly-padded draw rect without letterboxing
    // non-square sheets (which would otherwise shift flood-fill and stroke coordinates).
    return `<svg${stripped}${xmlnsAttr}${viewBoxAttr} width="${width}" height="${height}" preserveAspectRatio="none">`;
  });
}

function loadSvgImage(sizedSvg: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const blob = new Blob([sizedSvg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Failed to decode SVG image'));
    };
    img.src = url;
  });
}

function extractOverlayFromRaster(
  rasterCanvas: HTMLCanvasElement,
  width: number,
  height: number,
): HTMLCanvasElement {
  const rCtx = rasterCanvas.getContext('2d', { willReadFrequently: true });
  if (!rCtx) throw new Error('2D context unavailable');
  const raw = rCtx.getImageData(0, 0, width, height).data;

  const overlay = document.createElement('canvas');
  overlay.width = width;
  overlay.height = height;
  const oCtx = overlay.getContext('2d', { willReadFrequently: true });
  if (!oCtx) throw new Error('Overlay 2D context unavailable');

  const out = oCtx.createImageData(width, height);
  const dst = out.data;

  // Same luminance-to-ink curve as lineArt.ts extractLineArtFromRaster
  for (let i = 0; i < raw.length; i += 4) {
    const r = raw[i];
    const g = raw[i + 1];
    const b = raw[i + 2];
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    let alpha = 0;
    if (lum < 215) {
      const strength = Math.max(0, Math.min(1, (215 - lum) / 145));
      alpha = Math.round(strength * 255);
    }
    if (alpha > 0) {
      dst[i] = 24;
      dst[i + 1] = 24;
      dst[i + 2] = 27;
      dst[i + 3] = alpha;
    }
  }
  oCtx.putImageData(out, 0, 0);
  return overlay;
}

async function compileOne(id: string): Promise<{ ok: boolean; error?: string; bytes?: number }> {
  try {
    const res = await fetch(`/svg/${encodeURIComponent(id)}.svg`);
    if (!res.ok) {
      return { ok: false, error: `HTTP ${res.status}` };
    }
    const rawSvg = await res.text();
    const { svg, converted } = convertColoredSvgToLineArt(rawSvg);
    const svgText = converted ? svg : rawSvg;

    const { w: rawW, h: rawH } = parseSvgAspectRatio(svgText);
    const ratio = rawW / rawH;
    let width: number;
    let height: number;
    if (ratio >= 1) {
      width = CANONICAL_MAX_DIM;
      height = Math.round(CANONICAL_MAX_DIM / ratio);
    } else {
      height = CANONICAL_MAX_DIM;
      width = Math.round(CANONICAL_MAX_DIM * ratio);
    }

    const pad = Math.round(Math.min(width, height) * 0.03);
    const drawW = Math.max(1, width - pad * 2);
    const drawH = Math.max(1, height - pad * 2);

    // 3x supersampled rasterization preserves 1px hairlines, tight negative space, and >95% mean IoU
    const ss = 3;
    const ssW = width * ss;
    const ssH = height * ss;
    const ssPad = pad * ss;
    const ssDrawW = drawW * ss;
    const ssDrawH = drawH * ss;
    const sizedSvg = prepareSvgForImageLoad(svgText, ssDrawW, ssDrawH);

    const img = await loadSvgImage(sizedSvg);

    const rasterCanvas = document.createElement('canvas');
    rasterCanvas.width = ssW;
    rasterCanvas.height = ssH;
    const ctx = rasterCanvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('2D context unavailable');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, ssW, ssH);
    ctx.drawImage(img, ssPad, ssPad, ssDrawW, ssDrawH);

    const overlay = extractOverlayFromRaster(rasterCanvas, ssW, ssH);
    rasterCanvas.width = 0;
    rasterCanvas.height = 0;

    const layer = vectorizeCanvasToSheetLayer(overlay, {
      blurPasses: 0,
      isoLevel: 0.5,
      simplifyEpsilon: 0.3 * ss,
      fairingPasses: 1,
      minAreaPx: 0.375 * ss * ss,
    });
    // Store canonical 1x logical canvas dimensions and template ID
    layer.width = width;
    layer.height = height;
    layer.sheetId = id;
    overlay.width = 0;
    overlay.height = 0;

    const encoded = await encodeSheetLayerBytes(layer);

    const uploadRes = await fetch(`/upload?id=${encodeURIComponent(id)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: new Uint8Array(encoded),
    });
    if (!uploadRes.ok) {
      return { ok: false, error: `Upload HTTP ${uploadRes.status}` };
    }
    return { ok: true, bytes: encoded.byteLength };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

async function run(): Promise<void> {
  const ids = window.__PENDING_SHEETS__ ?? [];
  let written = 0;
  let failed = 0;
  let totalBytes = 0;
  const errors: Array<{ id: string; error: string }> = [];

  const concurrency = 4;
  let nextIdx = 0;

  const workers = Array.from({ length: Math.min(concurrency, Math.max(1, ids.length)) }, async () => {
    while (nextIdx < ids.length) {
      const idx = nextIdx++;
      const id = ids[idx];
      const result = await compileOne(id);
      if (result.ok) {
        written++;
        totalBytes += result.bytes ?? 0;
      } else {
        failed++;
        errors.push({ id, error: result.error ?? 'Unknown error' });
      }
      if ((written + failed) % 50 === 0 || written + failed === ids.length) {
        void fetch('/progress', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ done: written + failed, total: ids.length, written, failed }),
        }).catch(() => {});
      }
    }
  });

  await Promise.all(workers);

  await fetch('/done', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ written, failed, totalBytes, errors }),
  });
}

void run();
