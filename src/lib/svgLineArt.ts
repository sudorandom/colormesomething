/**
 * Colored SVG palette extraction and SVG-to-outline coloring sheet conversion.
 */

/**
 * Bump whenever SVG-to-line-art conversion output changes so cached IndexedDB line-art
 * rasters and boundary masks automatically invalidate and re-convert.
 */
export const SVG_LINE_ART_VERSION = 3;

const SVG_CSS_UNIT_TO_PX: Record<string, number> = {
  '': 1,
  px: 1,
  in: 96,
  cm: 96 / 2.54,
  mm: 96 / 25.4,
  pt: 96 / 72,
  pc: 16,
};

function extractRootSvgOpenTagAttrs(svgMarkup: string): string {
  const withoutComments = svgMarkup.replace(/<!--[\s\S]*?-->/g, '');
  const rootMatch = withoutComments.match(/<svg\b([^>]*)>/i);
  return rootMatch ? rootMatch[1] : '';
}

function parseRootSvgCssLength(attrs: string, attrName: 'width' | 'height'): number | null {
  const re = new RegExp(`(?:^|\\s)${attrName}\\s*=\\s*["']\\s*([0-9]+(?:\\.[0-9]+)?|\\.[0-9]+)\\s*([a-z%]*)\\s*["']`, 'i');
  const match = attrs.match(re);
  if (!match) return null;
  const val = parseFloat(match[1]);
  const unit = (match[2] || '').toLowerCase();
  if (!Number.isFinite(val) || val <= 0 || unit === '%') return null;
  const scale = SVG_CSS_UNIT_TO_PX[unit];
  if (!scale) return null;
  return val * scale;
}

export function parseSvgAspectRatio(svgMarkup: string): { w: number; h: number } {
  const rootAttrs = extractRootSvgOpenTagAttrs(svgMarkup);
  if (rootAttrs) {
    const vbMatch = rootAttrs.match(/(?:^|\s)viewBox\s*=\s*["']([^"']+)["']/i);
    if (vbMatch) {
      const parts = vbMatch[1]
        .trim()
        .split(/[\s,]+/)
        .map(Number);
      if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
        return { w: parts[2], h: parts[3] };
      }
    }
    const w = parseRootSvgCssLength(rootAttrs, 'width');
    const h = parseRootSvgCssLength(rootAttrs, 'height');
    if (w && h) {
      return { w, h };
    }
  }
  return { w: 1, h: 1 };
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return (
    '#' +
    [clamp(r), clamp(g), clamp(b)]
      .map((n) => n.toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  );
}

function parseColorStringToRgb(raw: string): [number, number, number] | null {
  const val = raw.trim().toLowerCase();
  if (!val || val === 'none' || val === 'transparent' || val === 'currentcolor') return null;
  if (val === 'white') return [255, 255, 255];
  if (val === 'black') return [0, 0, 0];

  const hexMatch = val.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hexMatch) {
    const h = hexMatch[1];
    if (h.length === 3) {
      return [
        parseInt(h[0] + h[0], 16),
        parseInt(h[1] + h[1], 16),
        parseInt(h[2] + h[2], 16),
      ];
    }
    return [
      parseInt(h.slice(0, 2), 16),
      parseInt(h.slice(2, 4), 16),
      parseInt(h.slice(4, 6), 16),
    ];
  }

  const rgbMatch = val.match(/^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)/i);
  if (rgbMatch) {
    return [Number(rgbMatch[1]), Number(rgbMatch[2]), Number(rgbMatch[3])];
  }

  return null;
}

function rgbLuminance(r: number, g: number, b: number): number {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

function rgbSaturation(r: number, g: number, b: number): number {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max === 0) return 0;
  return (max - min) / max;
}

function rgbChroma(r: number, g: number, b: number): number {
  return Math.max(r, g, b) - Math.min(r, g, b);
}

/**
 * Identifies true dark ink (black / charcoal / deep navy-black like #0d131a)
 * without misclassifying saturated dark color fills (like #542400 brown shadow or #b50005 dark red).
 */
function isDarkInkRgb(r: number, g: number, b: number): boolean {
  const lum = rgbLuminance(r, g, b);
  const chroma = rgbChroma(r, g, b);
  return lum <= 45 && chroma <= 24;
}

function colorDistance(a: [number, number, number], b: [number, number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function pickDistinctPalette(
  entries: { rgb: [number, number, number]; weight: number }[],
  maxColors = 6,
): string[] {
  const sorted = [...entries].sort((a, b) => b.weight - a.weight);
  const picked: [number, number, number][] = [];
  for (const item of sorted) {
    if (picked.length >= maxColors) break;
    if (picked.some((p) => colorDistance(p, item.rgb) < 48)) continue;
    picked.push(item.rgb);
  }
  return picked.map(([r, g, b]) => rgbToHex(r, g, b));
}

/**
 * Extracts a vivid suggested coloring palette from an SVG's fill colors.
 */
export function extractPaletteFromSvg(svgText: string, maxColors = 6): string[] {
  const counts = new Map<string, { rgb: [number, number, number]; weight: number }>();
  const colorRegex = /(?:fill\s*=\s*["']([^"']+)["']|fill\s*:\s*([^;"'\s}]+))/gi;
  let match: RegExpExecArray | null;
  while ((match = colorRegex.exec(svgText)) !== null) {
    const raw = match[1] || match[2];
    const rgb = parseColorStringToRgb(raw);
    if (!rgb) continue;
    const lum = rgbLuminance(rgb[0], rgb[1], rgb[2]);
    const sat = rgbSaturation(rgb[0], rgb[1], rgb[2]);
    // Skip near-white paper and dark ink outlines
    if (lum > 240 || lum < 36) continue;
    if (sat < 0.14 && lum < 75) continue;
    const key = rgbToHex(rgb[0], rgb[1], rgb[2]);
    const prev = counts.get(key);
    const boost = 1 + sat * 2;
    counts.set(key, { rgb, weight: (prev?.weight ?? 0) + boost });
  }
  return pickDistinctPalette(Array.from(counts.values()), maxColors);
}

function rgbHueDegrees(r: number, g: number, b: number): number {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  if (d === 0) return 0;
  let h = 0;
  if (max === rn) h = (((gn - bn) / d) % 6) * 60;
  else if (max === gn) h = ((bn - rn) / d + 2) * 60;
  else h = ((rn - gn) / d + 4) * 60;
  return h < 0 ? h + 360 : h;
}

function hueDistanceDegrees(h1: number, h2: number): number {
  const d = Math.abs(h1 - h2);
  return Math.min(d, 360 - d);
}

function parseTransformScale(attrs: string): number {
  const transformAttr = attrs.match(/\btransform\s*=\s*["']([^"']+)["']/i)?.[1];
  if (!transformAttr) return 1;
  let scale = 1;
  const fnRe = /\b(matrix|scale)\s*\(([^)]+)\)/gi;
  let m: RegExpExecArray | null;
  while ((m = fnRe.exec(transformAttr)) !== null) {
    const fn = m[1].toLowerCase();
    const nums = m[2]
      .trim()
      .split(/[\s,]+/)
      .map(Number)
      .filter(Number.isFinite);
    if (fn === 'matrix' && nums.length >= 4) {
      const sx = Math.hypot(nums[0], nums[1]);
      const sy = Math.hypot(nums[2], nums[3]);
      const s = (sx + sy) * 0.5;
      if (s > 1e-4) scale *= s;
    } else if (fn === 'scale' && nums.length >= 1) {
      const sx = Math.abs(nums[0]);
      const sy = nums.length >= 2 ? Math.abs(nums[1]) : sx;
      const s = (sx + sy) * 0.5;
      if (s > 1e-4) scale *= s;
    }
  }
  return scale;
}

function measureSvgPathGeometry(
  attrs: string,
  scale = 1,
): { area: number; perim: number; thickness: number; slenderness: number } | null {
  const d = attrs.match(/\bd\s*=\s*["']([^"']+)["']/i)?.[1];
  if (!d) return null;
  const tokens = d.match(/[a-zA-Z]|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/g);
  if (!tokens || tokens.length < 3) return null;

  let i = 0;
  let cmd = '';
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  const subpaths: Array<Array<[number, number]>> = [];
  let cur: Array<[number, number]> = [];
  const push = (x: number, y: number) => {
    if (Number.isFinite(x) && Number.isFinite(y)) cur.push([x, y]);
  };
  const finish = () => {
    if (cur.length >= 3) subpaths.push(cur);
    cur = [];
  };
  const readNum = (): number => (i < tokens.length ? parseFloat(tokens[i++]) : NaN);

  while (i < tokens.length) {
    if (/^[a-zA-Z]$/.test(tokens[i])) {
      cmd = tokens[i++];
      if (cmd === 'z' || cmd === 'Z') {
        push(sx, sy);
        finish();
        cx = sx;
        cy = sy;
      }
      continue;
    }
    if (cmd === 'M' || cmd === 'm') {
      finish();
      const x = readNum();
      const y = readNum();
      cx = cmd === 'm' ? cx + x : x;
      cy = cmd === 'm' ? cy + y : y;
      sx = cx;
      sy = cy;
      push(cx, cy);
      cmd = cmd === 'm' ? 'l' : 'L';
    } else if (cmd === 'L' || cmd === 'l') {
      const x = readNum();
      const y = readNum();
      cx = cmd === 'l' ? cx + x : x;
      cy = cmd === 'l' ? cy + y : y;
      push(cx, cy);
    } else if (cmd === 'H' || cmd === 'h') {
      const x = readNum();
      cx = cmd === 'h' ? cx + x : x;
      push(cx, cy);
    } else if (cmd === 'V' || cmd === 'v') {
      const y = readNum();
      cy = cmd === 'v' ? cy + y : y;
      push(cx, cy);
    } else if (cmd === 'C' || cmd === 'c') {
      const x1 = readNum();
      const y1 = readNum();
      const x2 = readNum();
      const y2 = readNum();
      const x = readNum();
      const y = readNum();
      const ax1 = cmd === 'c' ? cx + x1 : x1;
      const ay1 = cmd === 'c' ? cy + y1 : y1;
      const ax2 = cmd === 'c' ? cx + x2 : x2;
      const ay2 = cmd === 'c' ? cy + y2 : y2;
      const ax = cmd === 'c' ? cx + x : x;
      const ay = cmd === 'c' ? cy + y : y;
      for (const t of [0.33, 0.67, 1]) {
        const mt = 1 - t;
        push(
          mt * mt * mt * cx + 3 * mt * mt * t * ax1 + 3 * mt * t * t * ax2 + t * t * t * ax,
          mt * mt * mt * cy + 3 * mt * mt * t * ay1 + 3 * mt * t * t * ay2 + t * t * t * ay,
        );
      }
      cx = ax;
      cy = ay;
    } else if (cmd === 'S' || cmd === 's' || cmd === 'Q' || cmd === 'q') {
      const x1 = readNum();
      const y1 = readNum();
      const x = readNum();
      const y = readNum();
      const ax = cmd === 's' || cmd === 'q' ? cx + x : x;
      const ay = cmd === 's' || cmd === 'q' ? cy + y : y;
      void x1;
      void y1;
      push((cx + ax) * 0.5, (cy + ay) * 0.5);
      push(ax, ay);
      cx = ax;
      cy = ay;
    } else if (cmd === 'T' || cmd === 't') {
      const x = readNum();
      const y = readNum();
      cx = cmd === 't' ? cx + x : x;
      cy = cmd === 't' ? cy + y : y;
      push(cx, cy);
    } else if (cmd === 'A' || cmd === 'a') {
      readNum();
      readNum();
      readNum();
      readNum();
      readNum();
      const x = readNum();
      const y = readNum();
      const ax = cmd === 'a' ? cx + x : x;
      const ay = cmd === 'a' ? cy + y : y;
      push((cx + ax) * 0.5, (cy + ay) * 0.5);
      push(ax, ay);
      cx = ax;
      cy = ay;
    } else {
      i++;
    }
  }
  finish();

  let signedArea = 0;
  let perim = 0;
  for (const pts of subpaths) {
    let a = 0;
    for (let j = 0; j < pts.length; j++) {
      const [x1, y1] = pts[j];
      const [x2, y2] = pts[(j + 1) % pts.length];
      a += x1 * y2 - x2 * y1;
      perim += Math.hypot(x2 - x1, y2 - y1);
    }
    signedArea += a * 0.5;
  }
  const area = Math.abs(signedArea) * scale * scale;
  const scaledPerim = perim * scale;
  if (scaledPerim <= 0.5) return null;
  return {
    area,
    perim: scaledPerim,
    thickness: (2 * area) / scaledPerim,
    slenderness: area > 0 ? (scaledPerim * scaledPerim) / (4 * Math.PI * area) : 0,
  };
}

function estimateSvgShapeArea(tag: string, attrs: string): number {
  const t = tag.toLowerCase();
  if (t === 'circle') {
    const r = parseFloat(attrs.match(/\br\s*=\s*["']([0-9.]+)["']/i)?.[1] || '0');
    return Number.isFinite(r) ? Math.PI * r * r : 0;
  }
  if (t === 'ellipse') {
    const rx = parseFloat(attrs.match(/\brx\s*=\s*["']([0-9.]+)["']/i)?.[1] || '0');
    const ry = parseFloat(attrs.match(/\bry\s*=\s*["']([0-9.]+)["']/i)?.[1] || '0');
    return Number.isFinite(rx) && Number.isFinite(ry) ? Math.PI * rx * ry : 0;
  }
  if (t === 'rect') {
    const w = parseFloat(attrs.match(/\bwidth\s*=\s*["']([0-9.]+)["']/i)?.[1] || '0');
    const h = parseFloat(attrs.match(/\bheight\s*=\s*["']([0-9.]+)["']/i)?.[1] || '0');
    return Number.isFinite(w) && Number.isFinite(h) ? w * h : 0;
  }
  const d = attrs.match(/\b(?:d|points)\s*=\s*["']([^"']+)["']/i)?.[1];
  if (!d) return 100;

  // Handle simple relative h/v/l commands as well as absolute M/L/Q/C coordinates
  const tokens = d.match(/[a-zA-Z]|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/g);
  if (!tokens || tokens.length < 3) return 100;
  let cmd = '';
  let cx = 0;
  let cy = 0;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  const record = (x: number, y: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };
  let i = 0;
  while (i < tokens.length) {
    if (/^[a-zA-Z]$/.test(tokens[i])) {
      cmd = tokens[i++];
      continue;
    }
    const n1 = parseFloat(tokens[i]);
    if (cmd === 'h') {
      cx += n1;
      record(cx, cy);
      i += 1;
    } else if (cmd === 'H') {
      cx = n1;
      record(cx, cy);
      i += 1;
    } else if (cmd === 'v') {
      cy += n1;
      record(cx, cy);
      i += 1;
    } else if (cmd === 'V') {
      cy = n1;
      record(cx, cy);
      i += 1;
    } else if (i + 1 < tokens.length && !/^[a-zA-Z]$/.test(tokens[i + 1])) {
      const n2 = parseFloat(tokens[i + 1]);
      if (cmd >= 'a' && cmd <= 'z') {
        cx += n1;
        cy += n2;
      } else {
        cx = n1;
        cy = n2;
      }
      record(cx, cy);
      i += 2;
    } else {
      i += 1;
    }
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return 100;
  return Math.max(1, (maxX - minX) * (maxY - minY));
}

const PASTELKI_INK_HEX = new Set([
  '#4b4453',
  '#3b3542',
  '#2d2a32',
  '#2b2730',
  '#222222',
  '#111111',
  '#000000',
  '#333333',
  '#3e3846',
  '#4a4453',
  '#524859',
]);

function isPastelkiColoredSvg(svgText: string): boolean {
  if (!/viewBox\s*=\s*["']0\s+0\s+100\s+100["']/i.test(svgText)) return false;
  return /#4b4453|#3b3542|id\s*=\s*["']pk-/i.test(svgText);
}

/**
 * Dedicated converter for Pastelki colored SVGs (tobob/pastelki-assets) loaded at runtime.
 * Preserves #4B4453 ink eyes/nostrils/noses, turns colored structural strokes crisp #18181B,
 * keeps double-stroke hollow tubes and rainbow arcs hollow, and outlines unstroked accent patches
 * (such as cow spots, puppy muzzles, panda eye patches, and inner ears).
 */
function convertPastelkiSvgToLineArt(svg: string): string {
  const STROKE_SCALE = 0.42;
  const getAttr = (attrs: string, name: string): string | null => {
    const m = attrs.match(new RegExp(`\\b${name}="([^"]*)"`, 'i'));
    return m ? m[1] : null;
  };
  const setAttr = (attrs: string, name: string, value: string): string => {
    const re = new RegExp(`\\b${name}="[^"]*"`, 'i');
    return re.test(attrs) ? attrs.replace(re, `${name}="${value}"`) : `${attrs} ${name}="${value}"`;
  };
  const normHex = (raw: string | null): string | null => {
    if (!raw) return null;
    const low = raw.trim().toLowerCase();
    if (low === 'white') return '#ffffff';
    if (low === 'black') return '#000000';
    if (/^#[0-9a-f]{3}$/.test(low)) {
      return `#${low[1]}${low[1]}${low[2]}${low[2]}${low[3]}${low[3]}`;
    }
    return /^#[0-9a-f]{6}$/.test(low) ? low : null;
  };
  const hexLum = (hex: string): number => {
    const rgb = parseColorStringToRgb(hex);
    return rgb ? rgbLuminance(rgb[0], rgb[1], rgb[2]) : 255;
  };
  const fmtNum = (n: number): string => {
    const r = Math.round(n * 100) / 100;
    return Number.isInteger(r) ? String(r) : String(r);
  };
  const geomSig = (tag: string, attrs: string): string | null => {
    if (tag === 'path') {
      const d = getAttr(attrs, 'd');
      return d ? `path:${d.replace(/\s+/g, ' ').trim()}` : null;
    }
    if (tag === 'line') {
      const x1 = getAttr(attrs, 'x1');
      const y1 = getAttr(attrs, 'y1');
      const x2 = getAttr(attrs, 'x2');
      const y2 = getAttr(attrs, 'y2');
      return x1 != null && y1 != null && x2 != null && y2 != null
        ? `line:${x1},${y1},${x2},${y2}`
        : null;
    }
    if (tag === 'ellipse') {
      const cx = getAttr(attrs, 'cx');
      const cy = getAttr(attrs, 'cy');
      const rx = getAttr(attrs, 'rx');
      const ry = getAttr(attrs, 'ry');
      return cx != null && cy != null && rx != null && ry != null
        ? `ellipse:${cx},${cy},${rx},${ry}`
        : null;
    }
    if (tag === 'circle') {
      const cx = getAttr(attrs, 'cx');
      const cy = getAttr(attrs, 'cy');
      const r = getAttr(attrs, 'r');
      return cx != null && cy != null && r != null ? `circle:${cx},${cy},${r}` : null;
    }
    if (tag === 'polyline') {
      const pts = getAttr(attrs, 'points');
      return pts ? `polyline:${pts.replace(/\s+/g, ' ').trim()}` : null;
    }
    return null;
  };
  const isTinyDot = (tag: string, attrs: string): boolean => {
    if (tag === 'circle') return parseFloat(getAttr(attrs, 'r') || '99') <= 4.2;
    if (tag === 'ellipse') {
      return (
        parseFloat(getAttr(attrs, 'rx') || '99') <= 4.2 &&
        parseFloat(getAttr(attrs, 'ry') || '99') <= 4.2
      );
    }
    return false;
  };
  const isBlushCheek = (tag: string, attrs: string): boolean => {
    const id = (getAttr(attrs, 'id') || '').toLowerCase();
    if (id.startsWith('pk-shade') || id.startsWith('pk-shine')) return true;
    const fill = normHex(getAttr(attrs, 'fill'));
    const opacity = getAttr(attrs, 'opacity');
    if (fill === '#f4a3b4' && (tag === 'ellipse' || tag === 'circle' || tag === 'g')) {
      if (opacity && parseFloat(opacity) < 0.95) return true;
      if (tag === 'ellipse' && !getAttr(attrs, 'stroke')) {
        return (
          parseFloat(getAttr(attrs, 'rx') || '99') <= 4.5 &&
          parseFloat(getAttr(attrs, 'ry') || '99') <= 3.5
        );
      }
    }
    return false;
  };

  let out = svg;
  out = out.replace(/viewBox="0 0 100 100"/, 'width="120" height="120" viewBox="-10 -10 120 120"');
  out = out.replace(/<g[^>]*id="pk-(?:shine|shade)[^"]*"[^>]*>[\s\S]*?<\/g>/gi, '');
  out = out.replace(/<(path|ellipse|circle|rect|line)[^>]*id="pk-(?:shine|shade)[^"]*"[^>]*\/>/gi, '');
  out = out.replace(/<g[^>]*fill="#F4A3B4"[^>]*>[\s\S]*?<\/g>/gi, '');

  type SvgToken =
    | { type: 'text'; raw: string }
    | { type: 'close'; tag: string; raw: string }
    | { type: 'open' | 'self'; tag: string; attrs: string; raw: string };

  const tokens: SvgToken[] = [];
  const tagRe = /<\/?[a-zA-Z][a-zA-Z0-9:-]*(?:\s+[^<>]*)?\/?>/g;
  let lastIdx = 0;
  let tm: RegExpExecArray | null;
  while ((tm = tagRe.exec(out)) !== null) {
    if (tm.index > lastIdx) tokens.push({ type: 'text', raw: out.slice(lastIdx, tm.index) });
    const raw = tm[0];
    if (raw.startsWith('</')) {
      tokens.push({ type: 'close', tag: raw.slice(2, -1).trim().toLowerCase(), raw });
    } else {
      const selfClose = raw.endsWith('/>');
      const inner = raw.slice(1, selfClose ? -2 : -1);
      const spaceIdx = inner.search(/\s/);
      const tag = (spaceIdx === -1 ? inner : inner.slice(0, spaceIdx)).toLowerCase();
      const attrs = spaceIdx === -1 ? '' : inner.slice(spaceIdx);
      tokens.push({ type: selfClose ? 'self' : 'open', tag, attrs, raw });
    }
    lastIdx = tm.index + raw.length;
  }
  if (lastIdx < out.length) tokens.push({ type: 'text', raw: out.slice(lastIdx) });

  const stack: Array<{
    stroke: string | null;
    strokeWidth: string | null;
    fill: string | null;
    inDefs: boolean;
    inEyeGroup: boolean;
  }> = [{ stroke: null, strokeWidth: null, fill: null, inDefs: false, inEyeGroup: false }];

  const parsed = tokens.map((tok, index) => {
    const parent = stack[stack.length - 1];
    const info = {
      index,
      tok,
      parentStroke: parent.stroke,
      parentStrokeWidth: parent.strokeWidth,
      parentFill: parent.fill,
      inDefs: parent.inDefs,
      inEyeGroup: parent.inEyeGroup,
    };
    if (tok.type === 'open') {
      const ownStroke = getAttr(tok.attrs, 'stroke');
      const ownSw = getAttr(tok.attrs, 'stroke-width');
      const ownFill = getAttr(tok.attrs, 'fill');
      const ownId = (getAttr(tok.attrs, 'id') || '').toLowerCase();
      stack.push({
        stroke: ownStroke !== null ? ownStroke : parent.stroke,
        strokeWidth: ownSw !== null ? ownSw : parent.strokeWidth,
        fill: ownFill !== null ? ownFill : parent.fill,
        inDefs: parent.inDefs || tok.tag === 'defs' || tok.tag === 'clippath' || tok.tag === 'mask',
        inEyeGroup: parent.inEyeGroup || ownId.startsWith('pk-eye'),
      });
    } else if (tok.type === 'close' && stack.length > 1) {
      stack.pop();
    }
    return info;
  });

  const lastOuterByGeom = new Map<string, { index: number; sw: number }>();
  const tubeOuterMap = new Map<number, string>();
  const tubeInnerSw = new Map<number, string>();
  const strokedBodyFills = new Set<string>();
  let hasDarkFilledShape = false;
  let rainbowBackdropIdx = -1;

  for (const item of parsed) {
    const { tok, inDefs } = item;
    if (inDefs || tok.type === 'text' || tok.type === 'close') continue;

    const effStroke = getAttr(tok.attrs, 'stroke') ?? item.parentStroke;
    const effSw = parseFloat(getAttr(tok.attrs, 'stroke-width') ?? item.parentStrokeWidth ?? '0');
    const effFill = getAttr(tok.attrs, 'fill') ?? item.parentFill;
    const fillHex = normHex(effFill);
    const strokeHex = normHex(effStroke);

    if (fillHex && PASTELKI_INK_HEX.has(fillHex) && (tok.tag === 'rect' || tok.tag === 'path')) {
      hasDarkFilledShape = true;
    }
    if (
      fillHex &&
      fillHex !== '#ffffff' &&
      !PASTELKI_INK_HEX.has(fillHex) &&
      effStroke &&
      effStroke !== 'none'
    ) {
      strokedBodyFills.add(fillHex);
    }
    if (
      tok.tag === 'path' &&
      strokeHex &&
      (PASTELKI_INK_HEX.has(strokeHex) || hexLum(strokeHex) < 95) &&
      effSw >= 25 &&
      (getAttr(tok.attrs, 'd') || '').includes('A')
    ) {
      rainbowBackdropIdx = item.index;
    }

    const sig = geomSig(tok.tag, tok.attrs);
    if (sig && effSw > 0 && effStroke && effStroke !== 'none' && (!effFill || effFill === 'none')) {
      const isDarkStroke = strokeHex && (PASTELKI_INK_HEX.has(strokeHex) || hexLum(strokeHex) < 95);
      const prevOuter = lastOuterByGeom.get(sig);
      if (isDarkStroke && effSw >= 6) {
        lastOuterByGeom.set(sig, { index: item.index, sw: effSw });
      } else if (prevOuter && !isDarkStroke && prevOuter.sw > effSw) {
        const mid = (prevOuter.sw + effSw) * 0.5;
        const wall = 1.55;
        tubeOuterMap.set(prevOuter.index, fmtNum(mid + wall));
        tubeInnerSw.set(item.index, fmtNum(Math.max(1.2, mid - wall)));
        lastOuterByGeom.delete(sig);
      }
    }
  }

  const outParts: string[] = [];
  for (const item of parsed) {
    const { tok, inDefs } = item;
    if (tok.type === 'text' || tok.type === 'close' || inDefs || tok.tag === 'svg') {
      outParts.push(tok.raw);
      continue;
    }
    if (tok.type === 'self' && isBlushCheek(tok.tag, tok.attrs)) continue;

    let attrs = tok.attrs;
    const ownStroke = getAttr(attrs, 'stroke');
    const ownSwStr = getAttr(attrs, 'stroke-width');
    const ownFill = getAttr(attrs, 'fill');
    const effStroke = ownStroke !== null ? ownStroke : item.parentStroke;
    const effFill = ownFill !== null ? ownFill : item.parentFill;
    const strokeHex = normHex(ownStroke);
    const fillHex = normHex(ownFill);
    const effSw = parseFloat(ownSwStr ?? item.parentStrokeWidth ?? '0');

    if (rainbowBackdropIdx !== -1 && tok.tag === 'path') {
      if (item.index === rainbowBackdropIdx) {
        attrs = setAttr(attrs, 'stroke', '#18181B');
        outParts.push(`<${tok.tag}${attrs}${tok.type === 'self' ? '/>' : '>'}`);
        continue;
      }
      const d = getAttr(attrs, 'd') || '';
      if (item.index > rainbowBackdropIdx && d.includes('A') && effFill === 'none' && effSw >= 5) {
        const newSw = fmtNum(Math.max(3.6, effSw >= 9 ? effSw - 0.8 : effSw - 1.6));
        attrs = setAttr(attrs, 'stroke', '#FFFFFF');
        attrs = setAttr(attrs, 'stroke-width', newSw);
        outParts.push(`<${tok.tag}${attrs}${tok.type === 'self' ? '/>' : '>'}`);
        continue;
      }
      if (item.index > rainbowBackdropIdx && d.includes('A') && d.includes('Z') && !ownStroke && fillHex) {
        continue;
      }
    }

    if (tubeOuterMap.has(item.index)) {
      if (ownStroke !== null) attrs = setAttr(attrs, 'stroke', '#18181B');
      attrs = setAttr(attrs, 'stroke-width', tubeOuterMap.get(item.index)!);
      outParts.push(`<${tok.tag}${attrs}${tok.type === 'self' ? '/>' : '>'}`);
      continue;
    }
    if (tubeInnerSw.has(item.index)) {
      attrs = setAttr(attrs, 'stroke', '#FFFFFF');
      attrs = setAttr(attrs, 'stroke-width', tubeInnerSw.get(item.index)!);
      outParts.push(`<${tok.tag}${attrs}${tok.type === 'self' ? '/>' : '>'}`);
      continue;
    }

    if (
      tok.type === 'self' &&
      strokeHex === '#ffffff' &&
      (!effFill || effFill === 'none') &&
      !hasDarkFilledShape
    ) {
      continue;
    }

    if (ownStroke !== null && ownStroke !== 'none') {
      attrs = setAttr(
        attrs,
        'stroke',
        strokeHex === '#ffffff' && hasDarkFilledShape ? '#FFFFFF' : '#18181B',
      );
    }

    if (ownSwStr !== null) {
      const sw = parseFloat(ownSwStr);
      if (!Number.isNaN(sw) && sw > 0) {
        attrs = setAttr(attrs, 'stroke-width', fmtNum(Math.max(1.0, Math.min(2.4, sw * STROKE_SCALE))));
      }
    }

    if (ownFill !== null && ownFill !== 'none') {
      if (fillHex === '#ffffff') {
        attrs = setAttr(attrs, 'fill', '#FFFFFF');
      } else if (fillHex && PASTELKI_INK_HEX.has(fillHex)) {
        attrs = setAttr(attrs, 'fill', '#18181B');
      } else if (
        fillHex &&
        hexLum(fillHex) < 75 &&
        tok.type === 'self' &&
        isTinyDot(tok.tag, attrs) &&
        (!effStroke || effStroke === 'none')
      ) {
        attrs = setAttr(attrs, 'fill', '#18181B');
      } else {
        attrs = setAttr(attrs, 'fill', '#FFFFFF');
        const isUnstroked = !effStroke || effStroke === 'none';
        const isShape = ['g', 'path', 'circle', 'ellipse', 'rect', 'polygon'].includes(tok.tag);
        const isLargeEyePatch =
          item.inEyeGroup &&
          tok.tag === 'ellipse' &&
          parseFloat(getAttr(attrs, 'rx') || '0') >= 6 &&
          parseFloat(getAttr(attrs, 'ry') || '0') >= 6;
        if (
          isUnstroked &&
          isShape &&
          fillHex &&
          fillHex !== '#ffffff' &&
          ((!item.inEyeGroup && !strokedBodyFills.has(fillHex)) || isLargeEyePatch)
        ) {
          const op = getAttr(attrs, 'opacity');
          if (!op || parseFloat(op) >= 0.9) {
            attrs = setAttr(attrs, 'stroke', '#18181B');
            attrs = setAttr(attrs, 'stroke-width', '1.26');
            attrs = setAttr(attrs, 'stroke-linecap', 'round');
            attrs = setAttr(attrs, 'stroke-linejoin', 'round');
          }
        }
      }
    }

    if (tok.type === 'self' && getAttr(attrs, 'fill') === '#FFFFFF' && getAttr(attrs, 'opacity')) {
      const op = parseFloat(getAttr(attrs, 'opacity')!);
      if (op < 0.9 && (!effStroke || effStroke === 'none')) continue;
    }

    outParts.push(`<${tok.tag}${attrs}${tok.type === 'self' ? '/>' : '>'}`);
  }

  return outParts.join('');
}

/**
 * Detects colored vector illustrations (such as PokéAPI Dream World or Pastelki SVGs)
 * and converts them into crisp black-and-white coloring sheets while preserving linework
 * and extracting a suggested color palette from the original fills.
 */
export function convertColoredSvgToLineArt(svgText: string): {
  svg: string;
  suggestedColors: string[];
  converted: boolean;
} {
  const suggestedColors = extractPaletteFromSvg(svgText, 6);

  if (isPastelkiColoredSvg(svgText)) {
    return {
      svg: convertPastelkiSvgToLineArt(svgText),
      suggestedColors,
      converted: true,
    };
  }

  const stripExistingStrokeAttrs = (attrText: string): string =>
    attrText
      .replace(/\s*\bstroke(?:-(?:width|linejoin|linecap))?\s*=\s*["'][^"']*["']/gi, '')
      .replace(/\bstroke(?:-(?:width|linejoin|linecap))?\s*:\s*[^;"']*;?/gi, '');

  const extractDirectFill = (attrs: string, classFillMap: Map<string, string>): string | null => {
    const direct =
      attrs.match(/\bfill\s*=\s*["']([^"']+)["']/i)?.[1] ||
      attrs.match(/\bfill\s*:\s*([^;"'\s}]+)/i)?.[1];
    if (direct) return direct.trim();
    if (classFillMap.size > 0) {
      const clsAttr = attrs.match(/\bclass\s*=\s*["']([^"']+)["']/i)?.[1];
      if (clsAttr) {
        for (const cls of clsAttr.trim().split(/\s+/)) {
          const mapped = classFillMap.get(cls);
          if (mapped) return mapped.trim();
        }
      }
    }
    return null;
  };

  const extractDirectOpacity = (attrs: string): number | null => {
    const raw =
      attrs.match(/\bfill-opacity\s*=\s*["']([0-9.]+)["']/i)?.[1] ||
      attrs.match(/\bfill-opacity\s*:\s*([0-9.]+)/i)?.[1] ||
      attrs.match(/\bopacity\s*=\s*["']([0-9.]+)["']/i)?.[1] ||
      attrs.match(/(?:^|[;\s])opacity\s*:\s*([0-9.]+)/i)?.[1];
    if (raw == null) return null;
    const n = parseFloat(raw);
    return Number.isFinite(n) ? n : null;
  };

  // Parse CSS class fill rules from any <style> blocks (e.g. Adobe Illustrator exports)
  const cssClassFill = new Map<string, string>();
  const styleBlockScan = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
  let sm: RegExpExecArray | null;
  while ((sm = styleBlockScan.exec(svgText)) !== null) {
    const css = sm[1];
    const ruleScan = /([^{}]+)\{([^{}]+)\}/g;
    let rm: RegExpExecArray | null;
    while ((rm = ruleScan.exec(css)) !== null) {
      const selectors = rm[1];
      const body = rm[2];
      const fillMatch = body.match(/(?:^|;)\s*fill\s*:\s*([^;!\s]+)/i);
      if (!fillMatch) continue;
      const fillVal = fillMatch[1].trim();
      const clsScan = /\.([a-zA-Z0-9_-]+)/g;
      let cm: RegExpExecArray | null;
      while ((cm = clsScan.exec(selectors)) !== null) {
        cssClassFill.set(cm[1], fillVal);
      }
    }
  }

  // Walk SVG tags with <g> fill/opacity inheritance so implicit default black fills
  // (e.g. Inkscape-exported Dream World SVGs like 10103.svg) and group-level fills are seen.
  const walkShapes = (
    markup: string,
    onShape: (info: {
      tag: string;
      attrs: string;
      effectiveFill: string;
      effectiveOpacity: number;
      effectiveScale: number;
    }) => void,
  ) => {
    const tokenRe =
      /<(\/?)(defs|clipPath|mask|pattern|marker|symbol|g|path|ellipse|circle|rect|polygon|polyline)\b([^>]*?)(\/?)>/gi;
    let tm: RegExpExecArray | null;
    let skippedDepth = 0;
    const gStack: Array<{ fill: string | null; opacity: number; scale: number }> = [];
    while ((tm = tokenRe.exec(markup)) !== null) {
      const isClose = tm[1] === '/';
      const tagLower = tm[2].toLowerCase();
      const attrs = tm[3];
      const isSelfClose = tm[4] === '/';
      if (
        tagLower === 'defs' ||
        tagLower === 'clippath' ||
        tagLower === 'mask' ||
        tagLower === 'pattern' ||
        tagLower === 'marker' ||
        tagLower === 'symbol'
      ) {
        if (isClose) skippedDepth = Math.max(0, skippedDepth - 1);
        else if (!isSelfClose) skippedDepth++;
        continue;
      }
      if (skippedDepth > 0) continue;
      if (tagLower === 'g') {
        if (isClose) {
          gStack.pop();
        } else if (!isSelfClose) {
          const parentFill = gStack.length > 0 ? gStack[gStack.length - 1].fill : null;
          const parentOp = gStack.length > 0 ? gStack[gStack.length - 1].opacity : 1;
          const parentScale = gStack.length > 0 ? gStack[gStack.length - 1].scale : 1;
          const ownFill = extractDirectFill(attrs, cssClassFill);
          const ownOp = extractDirectOpacity(attrs);
          gStack.push({
            fill: ownFill ?? parentFill,
            opacity: parentOp * (ownOp ?? 1),
            scale: parentScale * parseTransformScale(attrs),
          });
        }
        continue;
      }
      if (isClose) continue;
      const parentFill = gStack.length > 0 ? gStack[gStack.length - 1].fill : null;
      const parentOp = gStack.length > 0 ? gStack[gStack.length - 1].opacity : 1;
      const parentScale = gStack.length > 0 ? gStack[gStack.length - 1].scale : 1;
      const ownFill = extractDirectFill(attrs, cssClassFill);
      const ownOp = extractDirectOpacity(attrs);
      const effectiveFill = ownFill ?? parentFill ?? '#000000';
      const effectiveOpacity = parentOp * (ownOp ?? 1);
      const effectiveScale = parentScale * parseTransformScale(attrs);
      onShape({ tag: tagLower, attrs, effectiveFill, effectiveOpacity, effectiveScale });
    }
  };

  // Inspect whether this SVG contains non-trivial colored fills or gradients
  let chromaticFillCount = 0;
  let darkInkCount = 0;
  walkShapes(svgText, ({ effectiveFill, effectiveOpacity }) => {
    const raw = effectiveFill.trim().toLowerCase();
    if (raw === 'none' || raw === 'transparent') return;
    if (raw.startsWith('url(')) {
      chromaticFillCount++;
      return;
    }
    const rgb = parseColorStringToRgb(raw);
    if (!rgb) return;
    const lum = rgbLuminance(rgb[0], rgb[1], rgb[2]);
    const sat = rgbSaturation(rgb[0], rgb[1], rgb[2]);
    if (isDarkInkRgb(rgb[0], rgb[1], rgb[2])) {
      if (effectiveOpacity >= 0.65) {
        darkInkCount++;
      }
    } else if (lum < 238 && (sat >= 0.12 || lum < 215)) {
      chromaticFillCount++;
    }
  });
  let m: RegExpExecArray | null;

  let out = svgText;

  // Ensure root <svg> has explicit width/height and viewBox for crisp cross-browser rasterization
  const { w: rawW, h: rawH } = parseSvgAspectRatio(out);
  out = out.replace(/<svg\b([^>]*)>/i, (_full, attrs: string) => {
    const hasViewBox = /(?:^|\s)viewBox\s*=/i.test(attrs);
    const hasWidth = /(?:^|\s)width\s*=/i.test(attrs);
    const hasHeight = /(?:^|\s)height\s*=/i.test(attrs);
    let nextAttrs = attrs;
    if (!hasViewBox) {
      nextAttrs = ` viewBox="0 0 ${rawW} ${rawH}"${nextAttrs}`;
    }
    if (!hasWidth || !hasHeight) {
      nextAttrs = nextAttrs
        .replace(/(^|\s)(?:width|height)\s*=\s*["'][^"']*["']/gi, '')
        .concat(` width="${Math.max(1, Math.round(rawW))}" height="${Math.max(1, Math.round(rawH))}"`);
    }
    return `<svg${nextAttrs}>`;
  });

  // Strip drop-shadow / SVG filter references even on B&W line art so Gecko/Blink/WebKit render identically
  const withoutFilters = out.replace(/(^|\s)filter\s*=\s*["']url\([^)]+\)["']/gi, '$1');
  const strippedBwFilter = withoutFilters !== out;
  out = withoutFilters;

  // Already a black-and-white line-art sheet: leave geometry and styling intact
  if (chromaticFillCount === 0) {
    return { svg: out, suggestedColors: [], converted: strippedBwFilter };
  }

  // Strip decorative color-only layers (e.g. reference strokes, highlights)
  out = out
    .replace(/<g\b[^>]*\bdata-cm-color-only=["']1["'][^>]*>[\s\S]*?<\/g>/gi, '')
    .replace(/<[a-z0-9_-]+\b[^>]*\bdata-cm-color-only=["']1["'][^>]*\/>/gi, '');

  let darkStrokeCount = 0;
  const strokeScan = /(?:stroke\s*=\s*["']([^"']+)["']|stroke\s*:\s*([^;"'\s}]+))/gi;
  while ((m = strokeScan.exec(out)) !== null) {
    const rgb = parseColorStringToRgb(m[1] || m[2] || '');
    if (!rgb) continue;
    if (rgbLuminance(rgb[0], rgb[1], rgb[2]) < 105) {
      darkStrokeCount++;
    }
  }

  // Distinguish full filled-ink outline illustrations (e.g. Dream World Pokémon, hand-inked doodles)
  // from flat-color illustrations that merely contain small black eyes/pupils (e.g. Noto Emoji)
  let darkInkArea = 0;
  let chromaticArea = 0;
  if (darkInkCount > 0 && darkStrokeCount === 0) {
    walkShapes(out, ({ tag, attrs, effectiveFill, effectiveOpacity, effectiveScale }) => {
      const low = effectiveFill.trim().toLowerCase();
      if (low === 'none' || low === 'transparent') return;
      const area = estimateSvgShapeArea(tag, attrs) * effectiveScale * effectiveScale;
      if (low.startsWith('url(')) {
        chromaticArea += area;
        return;
      }
      const rgb = parseColorStringToRgb(low);
      if (!rgb) return;
      const lum = rgbLuminance(rgb[0], rgb[1], rgb[2]);
      const sat = rgbSaturation(rgb[0], rgb[1], rgb[2]);
      if (isDarkInkRgb(rgb[0], rgb[1], rgb[2])) {
        if (effectiveOpacity >= 0.65) {
          darkInkArea += area;
        }
      } else if (lum < 238 && (sat >= 0.12 || lum < 215)) {
        chromaticArea += area;
      }
    });
  }

  const maxDim = Math.max(1, Math.max(rawW, rawH));
  const hasStructuralInkOutlines =
    darkInkCount > 0 &&
    (darkStrokeCount > 0 || chromaticArea === 0 || darkInkArea >= chromaticArea * 0.12);
  const hasExistingOutlines = hasStructuralInkOutlines || darkStrokeCount > 0;
  const isFilledInkIllustration = hasStructuralInkOutlines && darkStrokeCount === 0;
  const fallbackStrokeWidth = Math.max(0.8, maxDim / 155).toFixed(2);
  const accentStrokeWidth = Math.max(0.75, maxDim / 180).toFixed(2);
  const canUseSameColorMasks = isFilledInkIllustration && !/<g\b[^>]*\btransform\s*=/i.test(out);

  const vbMatch = out.match(/viewBox\s*=\s*["']([^"']+)["']/i);
  const vbParts = vbMatch ? vbMatch[1].trim().split(/[\s,]+/).map(Number) : [];
  const vbX = vbParts.length === 4 && Number.isFinite(vbParts[0]) ? vbParts[0] : 0;
  const vbY = vbParts.length === 4 && Number.isFinite(vbParts[1]) ? vbParts[1] : 0;
  const vbW = vbParts.length === 4 && Number.isFinite(vbParts[2]) && vbParts[2] > 0 ? vbParts[2] : rawW;
  const vbH = vbParts.length === 4 && Number.isFinite(vbParts[3]) && vbParts[3] > 0 ? vbParts[3] : rawH;
  const maskX = vbX - maxDim;
  const maskY = vbY - maxDim;
  const maskW = vbW + maxDim * 2;
  const maskH = vbH + maxDim * 2;

  // For filled-ink cel-shaded illustrations (like PokéAPI Dream World SVGs), unstroked color
  // regions (e.g. Pikachu's red cheeks, Rattata's purple snout over cream cheeks, white eye
  // glints, Eevee's cream tail tip) meet without dark ink outlines, while cel-shading shadow
  // tones sometimes sit directly over a solid black silhouette (e.g. Fearow's neck/tail).
  // Map each cel-shadow tone to its parent base color so shadows still paint opaque white over
  // black silhouettes, internal shadow seams are masked out against their parent base color,
  // and true color-to-color boundaries get crisp full-thickness outlines.
  const celShadowParent = new Map<string, string>();
  const coloredInkHexes = new Set<string>();
  let dominantBaseHex: string | null = null;

  if (isFilledInkIllustration) {
    const colorArea = new Map<string, { rgb: [number, number, number]; area: number }>();
    const colorRibbonStats = new Map<
      string,
      { count: number; thinCount: number; totalArea: number; totalPerim: number }
    >();
    let hasWhiteFill = false;
    walkShapes(out, ({ tag, attrs, effectiveFill, effectiveScale }) => {
      const rgb = parseColorStringToRgb(effectiveFill);
      if (!rgb) return;
      const lum = rgbLuminance(rgb[0], rgb[1], rgb[2]);
      const sat = rgbSaturation(rgb[0], rgb[1], rgb[2]);
      if (lum > 245 && sat < 0.06) {
        hasWhiteFill = true;
        return;
      }
      if (isDarkInkRgb(rgb[0], rgb[1], rgb[2])) return;
      const hex = rgbToHex(rgb[0], rgb[1], rgb[2]);
      const area = estimateSvgShapeArea(tag, attrs) * effectiveScale * effectiveScale;
      const prev = colorArea.get(hex);
      if (prev) {
        prev.area += area;
      } else {
        colorArea.set(hex, { rgb, area });
      }
      if (tag === 'path') {
        const pm = measureSvgPathGeometry(attrs, effectiveScale);
        if (pm) {
          const st = colorRibbonStats.get(hex) ?? {
            count: 0,
            thinCount: 0,
            totalArea: 0,
            totalPerim: 0,
          };
          st.count++;
          st.totalArea += pm.area;
          st.totalPerim += pm.perim;
          if (pm.slenderness >= 12 && pm.thickness / maxDim <= 0.015) {
            st.thinCount++;
          }
          colorRibbonStats.set(hex, st);
        }
      }
    });

    // Detect colored ink outline colors (e.g. Galarian Ponyta's purple #B979B0 mane/tail outlines):
    // thin filled stroke ribbons with razor-thin average thickness and high perimeter.
    for (const [hex, st] of colorRibbonStats.entries()) {
      if (st.count < 3 || st.thinCount < 3 || st.totalPerim < maxDim * 1.5) continue;
      const avgThick = (2 * st.totalArea) / st.totalPerim;
      if (avgThick / maxDim <= 0.012 && st.thinCount / st.count >= 0.25) {
        coloredInkHexes.add(hex);
      }
    }

    const paletteEntries = Array.from(colorArea.entries())
      .filter(([hex]) => !coloredInkHexes.has(hex))
      .map(([hex, info]) => ({
        hex,
        area: info.area,
        lum: rgbLuminance(info.rgb[0], info.rgb[1], info.rgb[2]),
        sat: rgbSaturation(info.rgb[0], info.rgb[1], info.rgb[2]),
        hue: rgbHueDegrees(info.rgb[0], info.rgb[1], info.rgb[2]),
      }));

    for (const c of paletteEntries) {
      // Neutral light gray shading over white areas (e.g. claws, fangs, sclera)
      if (hasWhiteFill && c.sat < 0.12 && c.lum > 155 && c.lum < 242) {
        celShadowParent.set(c.hex, '#FFFFFF');
        continue;
      }
      let bestParent: (typeof paletteEntries)[number] | null = null;
      let bestScore = Infinity;
      for (const b of paletteEntries) {
        if (b.hex === c.hex || b.lum <= c.lum) continue;
        const ratio = c.lum / b.lum;
        const hDist = hueDistanceDegrees(c.hue, b.hue);
        const sDist = Math.abs(c.sat - b.sat);
        if (hDist <= 16 && sDist <= 0.25 && ratio >= 0.52 && ratio <= 0.96) {
          const score = hDist + sDist * 40 + (1 - ratio) * 20;
          if (score < bestScore) {
            bestScore = score;
            bestParent = b;
          }
        }
      }
      if (bestParent) {
        celShadowParent.set(c.hex, bestParent.hex);
      }
    }

    // Resolve multi-level shadow chains (e.g. deep shadow -> mid shadow -> lit base)
    for (const hex of Array.from(celShadowParent.keys())) {
      let cur = celShadowParent.get(hex)!;
      let hops = 0;
      while (celShadowParent.has(cur) && hops < 5) {
        cur = celShadowParent.get(cur)!;
        hops++;
      }
      celShadowParent.set(hex, cur);
    }

    const baseColors = paletteEntries
      .filter((c) => !celShadowParent.has(c.hex))
      .sort((a, b) => b.area - a.area);
    if (baseColors.length >= 2) {
      dominantBaseHex = baseColors[0].hex;
    }
  }

  const normalizeFillColor = (
    raw: string,
  ): { next: string; accentOutline: boolean; colorKey: string | null } => {
    const low = raw.trim().toLowerCase();
    if (low === 'none' || low === 'transparent') {
      return { next: low, accentOutline: false, colorKey: null };
    }
    if (low.startsWith('url(')) {
      return { next: '#FFFFFF', accentOutline: false, colorKey: null };
    }
    const rgb = parseColorStringToRgb(low);
    if (!rgb) return { next: '#FFFFFF', accentOutline: false, colorKey: null };
    if (isDarkInkRgb(rgb[0], rgb[1], rgb[2])) {
      return { next: '#18181B', accentOutline: false, colorKey: '__INK__' };
    }
    const lum = rgbLuminance(rgb[0], rgb[1], rgb[2]);
    const sat = rgbSaturation(rgb[0], rgb[1], rgb[2]);
    if (lum > 245 && sat < 0.06) {
      return { next: '#FFFFFF', accentOutline: false, colorKey: '#FFFFFF' };
    }

    if (isFilledInkIllustration) {
      const hex = rgbToHex(rgb[0], rgb[1], rgb[2]);
      if (coloredInkHexes.has(hex)) {
        return { next: '#18181B', accentOutline: false, colorKey: '__INK__' };
      }
      const shadowParent = celShadowParent.get(hex);
      if (shadowParent) {
        return { next: '#FFFFFF', accentOutline: false, colorKey: shadowParent };
      }
      if (dominantBaseHex && hex !== dominantBaseHex) {
        return { next: '#FFFFFF', accentOutline: true, colorKey: hex };
      }
      return { next: '#FFFFFF', accentOutline: false, colorKey: hex };
    }
    return { next: '#FFFFFF', accentOutline: false, colorKey: null };
  };

  const normalizeStrokeColor = (raw: string): string => {
    const low = raw.trim().toLowerCase();
    if (low === 'none' || low === 'transparent') return low;
    const rgb = parseColorStringToRgb(low);
    if (!rgb) return hasExistingOutlines ? '#FFFFFF' : '#18181B';
    const lum = rgbLuminance(rgb[0], rgb[1], rgb[2]);
    if (lum < 105 || !hasExistingOutlines) return '#18181B';
    return '#FFFFFF';
  };

  // Strip decorative highlight/blush elements when present (e.g. Pastelki)
  out = out.replace(/<(path|ellipse|circle|rect)[^>]*id="pk-(?:shine|shade)[^"]*"[^>]*\/>/gi, '');

  const paintedHistory: Array<{
    tag: string;
    geom: string;
    colorKey: string;
    localAccentSw: string;
  }> = [];
  const maskDefs: string[] = [];
  let maskCounter = 0;

  // Rewrite fill/stroke declarations inside <style> blocks (e.g. Adobe Illustrator exports)
  out = out.replace(/<style\b([^>]*)>([\s\S]*?)<\/style>/gi, (_full, sAttrs: string, css: string) => {
    const nextCss = css.replace(/([^{}]+)\{([^{}]+)\}/g, (_rf, sel: string, body: string) => {
      let ruleHadColoredFill = false;
      const hasRealStroke = /(?:^|;)\s*stroke\s*:\s*(?!none\b|transparent\b)/i.test(body);
      let nextBody = body
        .replace(/(\bfill\s*:\s*)([^;]+)/gi, (_fm, prefix: string, val: string) => {
          const { next } = normalizeFillColor(val);
          const low = val.trim().toLowerCase();
          if (next === '#FFFFFF' && low !== '#ffffff' && low !== '#fff' && low !== 'white') {
            ruleHadColoredFill = true;
          }
          return `${prefix}${next}`;
        })
        .replace(/(\bstroke\s*:\s*)([^;]+)/gi, (_sm, prefix: string, val: string) => {
          return `${prefix}${normalizeStrokeColor(val)}`;
        });
      if (!hasExistingOutlines && ruleHadColoredFill && !hasRealStroke) {
        nextBody = nextBody.replace(/(?:^|;)\s*stroke\s*:\s*(?:none|transparent)\s*;?/gi, ';');
        const sep = nextBody.trim().endsWith(';') || !nextBody.trim() ? '' : ';';
        nextBody += `${sep}stroke:#18181B;stroke-width:${fallbackStrokeWidth};stroke-linejoin:round;stroke-linecap:round;`;
      }
      return `${sel}{${nextBody}}`;
    });
    return `<style${sAttrs}>${nextCss}</style>`;
  });

  // Rewrite fill/stroke attributes and inline style declarations across vector elements,
  // tracking inherited <g> fill/opacity so Inkscape-style group fills and implicit black
  // fills are handled cleanly without emitting duplicate stroke-width attributes.
  let rewriteSkippedDepth = 0;
  const rewriteGroupStack: Array<{ fill: string | null; opacity: number; scale: number }> = [];
  out = out.replace(
    /<(\/?)(defs|clipPath|mask|pattern|marker|symbol|g|path|ellipse|circle|rect|polygon|polyline)\b([^>]*?)(\/?)>/gi,
    (_full, slash: string, tag: string, attrs: string, selfClose: string) => {
      const isClose = slash === '/';
      const lowerTag = tag.toLowerCase();

      if (
        lowerTag === 'defs' ||
        lowerTag === 'clippath' ||
        lowerTag === 'mask' ||
        lowerTag === 'pattern' ||
        lowerTag === 'marker' ||
        lowerTag === 'symbol'
      ) {
        if (isClose) rewriteSkippedDepth = Math.max(0, rewriteSkippedDepth - 1);
        else if (!selfClose) rewriteSkippedDepth++;
        return _full;
      }
      if (rewriteSkippedDepth > 0) return _full;

      if (lowerTag === 'g') {
        if (isClose) {
          rewriteGroupStack.pop();
          return _full;
        }
        const parentFill =
          rewriteGroupStack.length > 0 ? rewriteGroupStack[rewriteGroupStack.length - 1].fill : null;
        const parentOp =
          rewriteGroupStack.length > 0 ? rewriteGroupStack[rewriteGroupStack.length - 1].opacity : 1;
        const parentScale =
          rewriteGroupStack.length > 0 ? rewriteGroupStack[rewriteGroupStack.length - 1].scale : 1;
        const ownFill = extractDirectFill(attrs, cssClassFill);
        const ownOp = extractDirectOpacity(attrs);
        if (!selfClose) {
          rewriteGroupStack.push({
            fill: ownFill ?? parentFill,
            opacity: parentOp * (ownOp ?? 1),
            scale: parentScale * parseTransformScale(attrs),
          });
        }
      } else if (isClose) {
        return _full;
      }

      const parentFill =
        rewriteGroupStack.length > 0 ? rewriteGroupStack[rewriteGroupStack.length - 1].fill : null;
      const parentOp =
        rewriteGroupStack.length > 0 ? rewriteGroupStack[rewriteGroupStack.length - 1].opacity : 1;
      const parentScale =
        rewriteGroupStack.length > 0 ? rewriteGroupStack[rewriteGroupStack.length - 1].scale : 1;
      const ownDirectFill = extractDirectFill(attrs, cssClassFill);
      const ownDirectOp = extractDirectOpacity(attrs);
      const effectiveOp = parentOp * (ownDirectOp ?? 1);
      const effectiveScale = parentScale * parseTransformScale(attrs);
      const localFallbackSw = Math.max(0.01, parseFloat(fallbackStrokeWidth) / effectiveScale).toFixed(3);
      const localAccentSw = Math.max(0.01, parseFloat(accentStrokeWidth) / effectiveScale).toFixed(3);

      let updated = attrs;
      let hadColoredFill = false;
      let needsAccentOutline = false;
      let resolvedColorKey: string | null = null;
      let hadExplicitFillAttr = false;

      updated = updated.replace(/\bfill\s*=\s*["']([^"']+)["']/gi, (_m, val: string) => {
        hadExplicitFillAttr = true;
        const { next, accentOutline, colorKey } = normalizeFillColor(val);
        if (
          next === '#FFFFFF' &&
          val.trim().toLowerCase() !== '#ffffff' &&
          val.trim().toLowerCase() !== '#fff'
        ) {
          hadColoredFill = true;
        }
        if (accentOutline) needsAccentOutline = true;
        if (colorKey) resolvedColorKey = colorKey;
        return `fill="${next}"`;
      });

      updated = updated.replace(/\bstroke\s*=\s*["']([^"']+)["']/gi, (_m, val: string) => {
        return `stroke="${normalizeStrokeColor(val)}"`;
      });

      updated = updated.replace(/\bstyle\s*=\s*["']([^"']+)["']/gi, (_m, styleText: string) => {
        const nextStyle = styleText
          .replace(/(\bfill\s*:\s*)([^;]+)/gi, (_sm, prefix: string, val: string) => {
            hadExplicitFillAttr = true;
            const { next, accentOutline, colorKey } = normalizeFillColor(val);
            if (next === '#FFFFFF') hadColoredFill = true;
            if (accentOutline) needsAccentOutline = true;
            if (colorKey) resolvedColorKey = colorKey;
            return `${prefix}${next}`;
          })
          .replace(/(\bstroke\s*:\s*)([^;]+)/gi, (_sm, prefix: string, val: string) => {
            return `${prefix}${normalizeStrokeColor(val)}`;
          });
        return `style="${nextStyle}"`;
      });

      const isShape = lowerTag !== 'g';

      // When a shape inherits its fill from a parent <g> (or relies on SVG's implicit
      // default #000000 black fill), resolve its color metadata from the effective fill.
      if (isShape && !hadExplicitFillAttr) {
        const inherited = ownDirectFill ?? parentFill ?? '#000000';
        const { next, accentOutline, colorKey } = normalizeFillColor(inherited);
        if (
          next === '#FFFFFF' &&
          inherited.trim().toLowerCase() !== '#ffffff' &&
          inherited.trim().toLowerCase() !== '#fff'
        ) {
          hadColoredFill = true;
        }
        if (accentOutline) needsAccentOutline = true;
        if (colorKey) resolvedColorKey = colorKey;
        if (resolvedColorKey === '__INK__' && effectiveOp < 0.65) {
          // Drop translucent black cel-shadow overlays (e.g. opacity="0.33" shadow blobs)
          const cleanedShadow = stripExistingStrokeAttrs(updated).replace(
            /\s*\b(?:fill-)?opacity\s*=\s*["'][^"']*["']/gi,
            '',
          );
          return `<${tag}${cleanedShadow} fill="none" opacity="0"${selfClose}>`;
        }
        if (resolvedColorKey === '__INK__' && !ownDirectFill && !parentFill) {
          updated += ' fill="#18181B"';
        }
      } else if (isShape && resolvedColorKey === '__INK__' && effectiveOp < 0.65) {
        const cleanedShadow = stripExistingStrokeAttrs(updated)
          .replace(/\s*\bfill\s*=\s*["'][^"']*["']/gi, '')
          .replace(/\s*\b(?:fill-)?opacity\s*=\s*["'][^"']*["']/gi, '');
        return `<${tag}${cleanedShadow} fill="none" opacity="0"${selfClose}>`;
      }

      const hasStrokeAttr =
        /\bstroke\s*=\s*["'](?!none\b|transparent\b)/i.test(updated) ||
        /\bstroke\s*:\s*(?!none\b|transparent\b)/i.test(updated);
      if (isShape && !hasStrokeAttr) {
        if (!hasExistingOutlines && hadColoredFill) {
          // Pure flat-color SVG with no outlines at all: outline each converted colored shape
          updated = stripExistingStrokeAttrs(updated);
          updated += ` stroke="#18181B" stroke-width="${localFallbackSw}" stroke-linejoin="round" stroke-linecap="round"`;
        } else if (canUseSameColorMasks && resolvedColorKey) {
          const geomOnly = stripExistingStrokeAttrs(updated)
            .replace(/\s*\bfill\s*=\s*["'][^"']*["']/gi, '')
            .replace(/\s*\bstyle\s*=\s*["'][^"']*["']/gi, '')
            .replace(/\s*\bid\s*=\s*["'][^"']*["']/gi, '')
            .trim();
          const isFullCanvasWhiteBg =
            resolvedColorKey === '#FFFFFF' &&
            lowerTag === 'rect' &&
            estimateSvgShapeArea(lowerTag, attrs) >= vbW * vbH * 0.75;

          if (resolvedColorKey === '__INK__' || isFullCanvasWhiteBg) {
            paintedHistory.push({
              tag: lowerTag,
              geom: geomOnly,
              colorKey: resolvedColorKey,
              localAccentSw,
            });
          } else {
            const hasEarlierDiffColor = paintedHistory.some(
              (h) => h.colorKey !== resolvedColorKey && h.colorKey !== '__INK__',
            );
            const firstSameIdx = paintedHistory.findIndex((h) => h.colorKey === resolvedColorKey);
            let resultTag: string;

            if (!hasEarlierDiffColor) {
              resultTag = `<${tag}${updated}${selfClose}>`;
            } else if (firstSameIdx === -1) {
              const cleaned = stripExistingStrokeAttrs(updated);
              resultTag = `<${tag}${cleaned} stroke="#18181B" stroke-width="${localAccentSw}" stroke-linejoin="round" stroke-linecap="round"${selfClose}>`;
            } else {
              const maskId = `cm-m-${++maskCounter}`;
              const maskShapes = paintedHistory
                .slice(firstSameIdx)
                .map((h) =>
                  h.colorKey === resolvedColorKey
                    ? `<${h.tag} ${h.geom} fill="#000000" stroke="#000000" stroke-width="${h.localAccentSw}"/>`
                    : `<${h.tag} ${h.geom} fill="#FFFFFF"/>`,
                )
                .join('');
              maskDefs.push(
                `<mask id="${maskId}" maskUnits="userSpaceOnUse" x="${maskX}" y="${maskY}" width="${maskW}" height="${maskH}"><rect x="${maskX}" y="${maskY}" width="${maskW}" height="${maskH}" fill="#FFFFFF"/>${maskShapes}</mask>`,
              );
              const strokeAttrs = `${geomOnly ? ` ${geomOnly}` : ''} fill="none" stroke="#18181B" stroke-width="${localAccentSw}" stroke-linejoin="round" stroke-linecap="round" mask="url(#${maskId})"`;
              resultTag = `<${tag}${updated}/><${tag}${strokeAttrs}${selfClose}>`;
            }

            paintedHistory.push({
              tag: lowerTag,
              geom: geomOnly,
              colorKey: resolvedColorKey,
              localAccentSw,
            });
            return resultTag;
          }
        } else if (needsAccentOutline) {
          // Unstroked accent marking in a filled-ink SVG with group transforms
          updated = stripExistingStrokeAttrs(updated);
          updated += ` stroke="#18181B" stroke-width="${localAccentSw}" stroke-linejoin="round" stroke-linecap="round"`;
        }
      }

      return `<${tag}${updated}${selfClose}>`;
    },
  );

  if (isFilledInkIllustration) {
    out = out.replace(/<svg\b([^>]*)>/i, (_full, attrs: string) => {
      if (/\bdata-cm-hollow-thick\s*=/i.test(attrs)) return `<svg${attrs}>`;
      return `<svg${attrs} data-cm-hollow-thick="1">`;
    });
  }

  if (maskDefs.length > 0) {
    out = out.replace(/<svg\b([^>]*)>/i, `<svg$1><defs>${maskDefs.join('')}</defs>`);
  }

  // Slim overly heavy icon-style outlines (e.g. Pastelki SVGs authored with stroke-width="4" on a 100-120px viewBox)
  const sampledStrokeWidths: number[] = [];
  const swScan = /\bstroke-width\s*=\s*["']([0-9.]+)["']/gi;
  while ((m = swScan.exec(out)) !== null) {
    const val = parseFloat(m[1]);
    if (Number.isFinite(val) && val > 0 && val / maxDim <= 0.06) {
      sampledStrokeWidths.push(val);
    }
  }
  if (sampledStrokeWidths.length > 0) {
    sampledStrokeWidths.sort((a, b) => a - b);
    const medianRatio = sampledStrokeWidths[Math.floor(sampledStrokeWidths.length / 2)] / maxDim;
    if (medianRatio >= 0.022) {
      const targetWall = Math.max(1.0, +(maxDim * 0.013).toFixed(2));
      const scaleFactor = 0.42;
      // Preserve paired hollow-tube strokes (outer dark stroke + inner white stroke) with crisp walls
      out = out.replace(
        /(<(?:path|line|polyline)\b[^>]*\b(?:d|points)=["']([^"']+)["'][^>]*\bstroke-width=["'])([0-9.]+)(["'][^>]*\/>)(\s*<(?:path|line|polyline)\b[^>]*\b(?:d|points)=["']\2["'][^>]*\bstroke=["']#FFFFFF["'][^>]*\bstroke-width=["'])([0-9.]+)(["'][^>]*\/>)/gi,
        (_full, pre1: string, _geom: string, w1Str: string, post1: string, pre2: string, w2Str: string, post2: string) => {
          const w1 = parseFloat(w1Str);
          const w2 = parseFloat(w2Str);
          if (w1 > w2 && w1 / maxDim >= 0.05) {
            const targetOuter = Math.max(targetWall * 3, +(w1 - targetWall * 1.4).toFixed(2));
            const targetInner = Math.max(targetWall, +(targetOuter - targetWall * 2).toFixed(2));
            return `${pre1}__KEEP_${targetOuter}__${post1}${pre2}__KEEP_${targetInner}__${post2}`;
          }
          return _full;
        },
      );
      const minSw = Math.max(0.9, +(maxDim * 0.0085).toFixed(2));
      const maxSw = Math.max(1.8, +(maxDim * 0.019).toFixed(2));
      out = out.replace(/\bstroke-width\s*=\s*["']([^"']+)["']/gi, (_full, rawVal: string) => {
        if (rawVal.startsWith('__KEEP_')) {
          return `stroke-width="${rawVal.slice(7, -2)}"`;
        }
        const n = parseFloat(rawVal);
        if (!Number.isFinite(n) || n <= 0) return _full;
        if (n / maxDim > 0.055) {
          return `stroke-width="${Math.max(maxSw, +(n * 0.45).toFixed(2))}"`;
        }
        const scaled = Math.max(minSw, Math.min(maxSw, +(n * scaleFactor).toFixed(2)));
        return `stroke-width="${scaled}"`;
      });
    }
  }

  return { svg: out, suggestedColors, converted: true };
}
