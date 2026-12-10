#!/usr/bin/env node
/**
 * Deterministically generates real, spec-compliant sample files for every supported
 * import format into `testdata/import-formats/`:
 *   - Single-page PDF (.pdf)
 *   - Multi-page 3-page coloring book PDF (.pdf)
 *   - PDF-compatible Adobe Illustrator (.ai)
 *   - Photoshop PSD with flattened composite (.psd)
 *   - Photoshop PSD with layers only & hidden guide layer (.psd)
 *   - Procreate archive (.procreate)
 *   - Krita archive (.kra)
 *   - OpenRaster archive (.ora)
 *   - HEIC and HEIF photos (.heic, .heif) via macOS `sips`
 *   - Colored SVG (.svg) and WebP (.webp)
 *
 * Run via:
 *   node scripts/generate-import-format-testdata.mjs
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writePsdUint8Array } from 'ag-psd';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const outDir = path.join(repoRoot, 'testdata', 'import-formats');
const vecInputsDir = path.join(repoRoot, 'testdata', 'vectorization', 'inputs');
const MAGICK_BIN = fs.existsSync('/opt/homebrew/bin/magick') ? '/opt/homebrew/bin/magick' : 'magick';

fs.mkdirSync(outDir, { recursive: true });

// ---------------------------------------------------------------------------
// Minimal stored-ZIP writer (matches src/lib/zipArchive.ts, standard ZIP spec)
// ---------------------------------------------------------------------------
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZip(entries) {
  const enc = new TextEncoder();
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name);
    const data = entry.data instanceof Uint8Array ? entry.data : enc.encode(entry.data);
    const crc = crc32(data);

    const local = Buffer.alloc(30 + nameBytes.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8); // store
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    Buffer.from(nameBytes).copy(local, 30);

    const central = Buffer.alloc(46 + nameBytes.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    Buffer.from(nameBytes).copy(central, 46);

    localParts.push(local, Buffer.from(data));
    centralParts.push(central);
    offset += local.length + data.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

// ---------------------------------------------------------------------------
// Spec-compliant PDF 1.4 builder with vector coloring-page art
// ---------------------------------------------------------------------------
function pdfCircleOps(cx, cy, r) {
  const k = r * 0.55228475;
  return [
    `${(cx + r).toFixed(2)} ${cy.toFixed(2)} m`,
    `${(cx + r).toFixed(2)} ${(cy + k).toFixed(2)} ${(cx + k).toFixed(2)} ${(cy + r).toFixed(2)} ${cx.toFixed(2)} ${(cy + r).toFixed(2)} c`,
    `${(cx - k).toFixed(2)} ${(cy + r).toFixed(2)} ${(cx - r).toFixed(2)} ${(cy + k).toFixed(2)} ${(cx - r).toFixed(2)} ${cy.toFixed(2)} c`,
    `${(cx - r).toFixed(2)} ${(cy - k).toFixed(2)} ${(cx - k).toFixed(2)} ${(cy - r).toFixed(2)} ${cx.toFixed(2)} ${(cy - r).toFixed(2)} c`,
    `${(cx + k).toFixed(2)} ${(cy - r).toFixed(2)} ${(cx + r).toFixed(2)} ${(cy - k).toFixed(2)} ${(cx + r).toFixed(2)} ${cy.toFixed(2)} c`,
    'h',
  ].join('\n');
}

function pdfStarOps(cx, cy, outerR, innerR, points = 5) {
  const lines = [];
  for (let i = 0; i < points * 2; i++) {
    const angle = Math.PI / 2 + (i * Math.PI) / points;
    const r = i % 2 === 0 ? outerR : innerR;
    const x = cx + Math.cos(angle) * r;
    const y = cy + Math.sin(angle) * r;
    lines.push(`${x.toFixed(2)} ${y.toFixed(2)} ${i === 0 ? 'm' : 'l'}`);
  }
  lines.push('h');
  return lines.join('\n');
}

function buildPdfDocument(pageStreams, options = {}) {
  const width = options.width ?? 612;
  const height = options.height ?? 792;
  const headerComment = options.headerComment ?? '';
  const creator = options.creator ?? 'Color Me Something Testdata Generator';
  const title = options.title ?? 'Coloring Book Sample';

  // Object numbering:
  // 1: Catalog
  // 2: Pages
  // 3: Info
  // For each page i (0..N-1):
  //   pageObjId = 4 + i * 2
  //   contentObjId = 5 + i * 2
  const objects = [];
  const pageIds = pageStreams.map((_, i) => 4 + i * 2);

  objects.push({
    id: 1,
    body: `<< /Type /Catalog /Pages 2 0 R >>`,
  });
  objects.push({
    id: 2,
    body: `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`,
  });
  objects.push({
    id: 3,
    body: `<< /Title (${title}) /Creator (${creator}) >>`,
  });

  pageStreams.forEach((streamStr, i) => {
    const pageId = 4 + i * 2;
    const contentId = 5 + i * 2;
    const streamBytes = Buffer.from(streamStr, 'utf8');
    objects.push({
      id: pageId,
      body: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Contents ${contentId} 0 R /Resources << >> >>`,
    });
    objects.push({
      id: contentId,
      body: `<< /Length ${streamBytes.length} >>\nstream\n${streamStr}\nendstream`,
    });
  });

  const chunks = [];
  const head = `%PDF-1.4\n%\xE2\xE3\xCF\xD3\n${headerComment}`;
  chunks.push(Buffer.from(head, 'latin1'));
  let byteOffset = chunks[0].length;
  const offsets = new Map();

  for (const obj of objects) {
    offsets.set(obj.id, byteOffset);
    const serialized = `${obj.id} 0 obj\n${obj.body}\nendobj\n`;
    const buf = Buffer.from(serialized, 'utf8');
    chunks.push(buf);
    byteOffset += buf.length;
  }

  const xrefOffset = byteOffset;
  const maxId = objects.length;
  const xrefLines = [`xref`, `0 ${maxId + 1}`, `0000000000 65535 f `];
  for (let id = 1; id <= maxId; id++) {
    const off = offsets.get(id) ?? 0;
    xrefLines.push(`${String(off).padStart(10, '0')} 00000 n `);
  }
  const trailer = [
    ...xrefLines,
    `trailer`,
    `<< /Size ${maxId + 1} /Root 1 0 R /Info 3 0 R >>`,
    `startxref`,
    `${xrefOffset}`,
    `%%EOF`,
    '',
  ].join('\n');
  chunks.push(Buffer.from(trailer, 'utf8'));

  return Buffer.concat(chunks);
}

// Page art streams (crisp black outlines on white background)
const HOUSE_PAGE_STREAM = [
  'q',
  '1 1 1 rg 0 0 612 792 re f',
  '0 0 0 RG 5 w 1 J 1 j',
  // Ground horizon
  '40 160 m 572 160 l S',
  // House body
  '160 160 220 200 re S',
  // Roof triangle
  '130 360 m 270 500 l 410 360 l h S',
  // Chimney
  '330 440 m 330 505 l 370 505 l 370 400 l S',
  // Door + knob
  '240 160 60 110 re S',
  `${pdfCircleOps(286, 215, 5)} S`,
  // Left & right windows with cross panes
  '180 265 45 55 re S',
  '202.5 265 m 202.5 320 l S',
  '180 292.5 m 225 292.5 l S',
  '315 265 45 55 re S',
  '337.5 265 m 337.5 320 l S',
  '315 292.5 m 360 292.5 l S',
  // Tree on the right
  '465 160 32 130 re S',
  `${pdfCircleOps(481, 345, 68)} S`,
  // Sun with rays
  `${pdfCircleOps(120, 660, 48)} S`,
  ...Array.from({ length: 10 }, (_, idx) => {
    const a = (idx * Math.PI * 2) / 10;
    const x1 = 120 + Math.cos(a) * 62;
    const y1 = 660 + Math.sin(a) * 62;
    const x2 = 120 + Math.cos(a) * 86;
    const y2 = 660 + Math.sin(a) * 86;
    return `${x1.toFixed(1)} ${y1.toFixed(1)} m ${x2.toFixed(1)} ${y2.toFixed(1)} l S`;
  }),
  // Puffy cloud
  `${pdfCircleOps(380, 660, 34)} S`,
  `${pdfCircleOps(420, 675, 40)} S`,
  `${pdfCircleOps(465, 660, 32)} S`,
  'Q',
].join('\n');

const ROCKET_PAGE_STREAM = [
  'q',
  '1 1 1 rg 0 0 612 792 re f',
  '0 0 0 RG 5 w 1 J 1 j',
  // Rocket body & nosecone
  '306 670 m 236 530 236 330 246 250 c 366 250 l 376 330 376 530 306 670 c h S',
  // Nose divider & base stripe
  '254 550 m 358 550 l S',
  '246 310 m 366 310 l S',
  // Porthole window
  `${pdfCircleOps(306, 445, 44)} S`,
  `${pdfCircleOps(306, 445, 28)} S`,
  // Left and right fins
  '246 340 m 170 250 l 195 215 l 246 250 l h S',
  '366 340 m 442 250 l 417 215 l 366 250 l h S',
  // Exhaust flame
  '268 250 m 255 180 l 306 115 l 357 180 l 344 250 l S',
  '286 250 m 280 200 l 306 160 l 332 200 l 326 250 l S',
  // Planet with ring
  `${pdfCircleOps(130, 620, 44)} S`,
  '66 608 m 130 582 194 632 194 632 c S',
  // Stars
  `${pdfStarOps(485, 635, 34, 15)} S`,
  `${pdfStarOps(120, 400, 26, 12)} S`,
  `${pdfStarOps(495, 420, 28, 12)} S`,
  'Q',
].join('\n');

const SAILBOAT_PAGE_STREAM = [
  'q',
  '1 1 1 rg 0 0 612 792 re f',
  '0 0 0 RG 5 w 1 J 1 j',
  // Boat hull
  '115 265 m 495 265 l 450 185 l 160 185 l h S',
  '140 225 m 472 225 l S',
  // Mast
  '300 265 m 300 625 l S',
  // Main sail & jib sail
  '300 610 m 300 285 l 475 285 l h S',
  '290 565 m 290 285 l 150 285 l h S',
  // Flag on mast
  '300 625 m 365 605 l 300 585 l h S',
  // Waves
  '40 165 m 110 205 180 125 250 165 c 320 205 390 125 460 165 c 515 195 555 150 572 165 c S',
  '40 115 m 110 155 180 75 250 115 c 320 155 390 75 460 115 c 515 145 555 100 572 115 c S',
  // Sun
  `${pdfCircleOps(495, 675, 42)} S`,
  'Q',
].join('\n');

const BUTTERFLY_PAGE_STREAM = [
  'q',
  '1 1 1 rg 0 0 612 792 re f',
  '0 0 0 RG 5 w 1 J 1 j',
  // Butterfly body & head
  '288 300 36 220 re S',
  `${pdfCircleOps(306, 550, 28)} S`,
  // Antennae
  '292 575 m 255 640 230 645 225 630 c S',
  '320 575 m 357 640 382 645 387 630 c S',
  // Upper wings
  '288 500 m 120 630 65 440 175 405 c 245 385 288 420 288 420 c S',
  '324 500 m 492 630 547 440 437 405 c 367 385 324 420 324 420 c S',
  // Lower wings
  '288 415 m 130 390 135 235 235 280 c 275 298 288 335 288 335 c S',
  '324 415 m 482 390 477 235 377 280 c 337 298 324 335 324 335 c S',
  // Wing spots
  `${pdfCircleOps(195, 485, 34)} S`,
  `${pdfCircleOps(417, 485, 34)} S`,
  `${pdfCircleOps(215, 330, 22)} S`,
  `${pdfCircleOps(397, 330, 22)} S`,
  // Flower below
  '306 90 m 306 205 l S',
  `${pdfCircleOps(306, 205, 22)} S`,
  ...Array.from({ length: 6 }, (_, idx) => {
    const a = (idx * Math.PI * 2) / 6;
    return `${pdfCircleOps(306 + Math.cos(a) * 38, 205 + Math.sin(a) * 38, 18)} S`;
  }),
  'Q',
].join('\n');

const OWL_AI_STREAM = [
  'q',
  '1 1 1 rg 0 0 600 600 re f',
  '0 0 0 RG 5 w 1 J 1 j',
  // Branch
  '55 110 m 545 110 l S',
  // Owl body
  `${pdfCircleOps(300, 265, 135)} S`,
  // Belly scallops
  `${pdfCircleOps(300, 220, 78)} S`,
  // Ear tufts
  '195 365 m 170 465 l 250 405 l h S',
  '405 365 m 430 465 l 350 405 l h S',
  // Big eyes
  `${pdfCircleOps(245, 340, 44)} S`,
  `${pdfCircleOps(245, 340, 18)} S`,
  `${pdfCircleOps(355, 340, 44)} S`,
  `${pdfCircleOps(355, 340, 18)} S`,
  // Beak diamond
  '300 325 m 278 292 l 300 258 l 322 292 l h S',
  // Wings
  '172 285 m 110 210 145 135 205 170 c S',
  '428 285 m 490 210 455 135 395 170 c S',
  // Moon & stars
  `${pdfCircleOps(105, 505, 36)} S`,
  `${pdfStarOps(495, 505, 30, 13)} S`,
  'Q',
].join('\n');

// ---------------------------------------------------------------------------
// ImageMagick helpers to decode existing corpus images to raw RGBA or PNG/WebP
// ---------------------------------------------------------------------------
function readImageAsRgba(srcPath, maxSize) {
  const dimsRaw = execFileSync(
    MAGICK_BIN,
    [srcPath, '-resize', `${maxSize}x${maxSize}>`, '-format', '%w %h', 'info:'],
    { encoding: 'utf8' },
  ).trim();
  const [wStr, hStr] = dimsRaw.split(/\s+/);
  const width = Number(wStr);
  const height = Number(hStr);
  const raw = execFileSync(
    MAGICK_BIN,
    [srcPath, '-resize', `${width}x${height}!`, '-alpha', 'on', '-depth', '8', 'rgba:-'],
    { maxBuffer: 64 * 1024 * 1024 },
  );
  return {
    width,
    height,
    data: new Uint8ClampedArray(raw.buffer, raw.byteOffset, raw.byteLength),
  };
}

function convertImageBuffer(srcPath, format, maxSize) {
  return execFileSync(
    MAGICK_BIN,
    [srcPath, '-resize', `${maxSize}x${maxSize}>`, '-strip', `${format}:-`],
    { maxBuffer: 32 * 1024 * 1024 },
  );
}

// ---------------------------------------------------------------------------
// 1. Single-page PDF, Multi-page PDF, and PDF-compatible .ai
// ---------------------------------------------------------------------------
fs.writeFileSync(
  path.join(outDir, 'sample-single-page.pdf'),
  buildPdfDocument([HOUSE_PAGE_STREAM], { title: 'Sunny House Coloring Page' }),
);

fs.writeFileSync(
  path.join(outDir, 'sample-coloring-book-3pages.pdf'),
  buildPdfDocument([ROCKET_PAGE_STREAM, SAILBOAT_PAGE_STREAM, BUTTERFLY_PAGE_STREAM], {
    title: 'Adventure Coloring Book (3 Pages)',
  }),
);

fs.writeFileSync(
  path.join(outDir, 'sample-illustrator-compatible.ai'),
  buildPdfDocument([OWL_AI_STREAM], {
    width: 600,
    height: 600,
    title: 'Night Owl Vector Illustration',
    creator: 'Adobe Illustrator (PDF-Compatible)',
    headerComment: '%AI12_FileFormat 10\n',
  }),
);

// ---------------------------------------------------------------------------
// 2. Photoshop .psd (Flattened Composite + Layers-Only without Composite)
// ---------------------------------------------------------------------------
const scanRgba = readImageAsRgba(path.join(vecInputsDir, 'drawing-bw-clean-scan.png'), 640);
const compositePsd = writePsdUint8Array({
  width: scanRgba.width,
  height: scanRgba.height,
  imageData: scanRgba,
  children: [
    {
      name: 'Line Art',
      left: 0,
      top: 0,
      imageData: scanRgba,
    },
  ],
});
fs.writeFileSync(path.join(outDir, 'sample-photoshop-composite.psd'), compositePsd);

// Layers-only PSD (512x512): visible soft sky wash + visible thick black star/mountain ink
// + a HIDDEN red X guide layer (must NOT appear when decoded!)
const LW = 512;
const LH = 512;

function makeRgbaLayer(drawFn) {
  const data = new Uint8ClampedArray(LW * LH * 4);
  drawFn(data, LW, LH);
  return { width: LW, height: LH, data };
}

function drawThickLine(data, w, h, x0, y0, x1, y1, radius, r, g, b, a = 255) {
  const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0)));
  const r2 = radius * radius;
  for (let s = 0; s <= steps; s++) {
    const cx = x0 + ((x1 - x0) * s) / steps;
    const cy = y0 + ((y1 - y0) * s) / steps;
    const minX = Math.max(0, Math.floor(cx - radius));
    const maxX = Math.min(w - 1, Math.ceil(cx + radius));
    const minY = Math.max(0, Math.floor(cy - radius));
    const maxY = Math.min(h - 1, Math.ceil(cy + radius));
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        if ((x - cx) * (x - cx) + (y - cy) * (y - cy) <= r2) {
          const i = (y * w + x) * 4;
          data[i] = r;
          data[i + 1] = g;
          data[i + 2] = b;
          data[i + 3] = a;
        }
      }
    }
  }
}

function drawCircleOutline(data, w, h, cx, cy, rad, thickness, r, g, b) {
  const inner2 = (rad - thickness) * (rad - thickness);
  const outer2 = (rad + thickness) * (rad + thickness);
  for (let y = Math.max(0, Math.floor(cy - rad - thickness)); y <= Math.min(h - 1, Math.ceil(cy + rad + thickness)); y++) {
    for (let x = Math.max(0, Math.floor(cx - rad - thickness)); x <= Math.min(w - 1, Math.ceil(cx + rad + thickness)); x++) {
      const d2 = (x - cx) * (x - cx) + (y - cy) * (y - cy);
      if (d2 >= inner2 && d2 <= outer2) {
        const i = (y * w + x) * 4;
        data[i] = r;
        data[i + 1] = g;
        data[i + 2] = b;
        data[i + 3] = 255;
      }
    }
  }
}

const washLayer = makeRgbaLayer((data, w, h) => {
  // Soft pale sky tint in top half
  for (let y = 24; y < 250; y++) {
    for (let x = 24; x < w - 24; x++) {
      const i = (y * w + x) * 4;
      data[i] = 186;
      data[i + 1] = 230;
      data[i + 2] = 253;
      data[i + 3] = 90;
    }
  }
});

const inkLayer = makeRgbaLayer((data, w, h) => {
  // Border frame
  drawThickLine(data, w, h, 36, 36, w - 36, 36, 4, 15, 23, 42);
  drawThickLine(data, w, h, w - 36, 36, w - 36, h - 36, 4, 15, 23, 42);
  drawThickLine(data, w, h, w - 36, h - 36, 36, h - 36, 4, 15, 23, 42);
  drawThickLine(data, w, h, 36, h - 36, 36, 36, 4, 15, 23, 42);
  // Twin mountains
  drawThickLine(data, w, h, 36, 380, 185, 165, 5, 15, 23, 42);
  drawThickLine(data, w, h, 185, 165, 315, 380, 5, 15, 23, 42);
  drawThickLine(data, w, h, 245, 380, 365, 200, 5, 15, 23, 42);
  drawThickLine(data, w, h, 365, 200, 476, 380, 5, 15, 23, 42);
  drawThickLine(data, w, h, 36, 380, 476, 380, 4, 15, 23, 42);
  // Sun
  drawCircleOutline(data, w, h, 390, 120, 42, 4.5, 15, 23, 42);
});

const hiddenGuideLayer = makeRgbaLayer((data, w, h) => {
  // Bold red X across the canvas that MUST stay hidden
  drawThickLine(data, w, h, 20, 20, w - 20, h - 20, 14, 220, 38, 38);
  drawThickLine(data, w, h, w - 20, 20, 20, h - 20, 14, 220, 38, 38);
});

const layersOnlyPsd = writePsdUint8Array(
  {
    width: LW,
    height: LH,
    children: [
      { name: 'Sky Wash', left: 0, top: 0, imageData: washLayer },
      { name: 'Mountain Ink', left: 0, top: 0, imageData: inkLayer },
      { name: 'Hidden Guide X', left: 0, top: 0, hidden: true, imageData: hiddenGuideLayer },
    ],
  },
  { noBackground: true, invalidateTextLayers: false },
);
fs.writeFileSync(path.join(outDir, 'sample-photoshop-layers-only.psd'), layersOnlyPsd);

// ---------------------------------------------------------------------------
// 3. Procreate (.procreate), Krita (.kra), and OpenRaster (.ora) ZIP archives
// ---------------------------------------------------------------------------
const procreateThumbPng = convertImageBuffer(
  path.join(vecInputsDir, 'drawing-pencil-sketch-shadowed.jpg'),
  'png',
  640,
);
fs.writeFileSync(
  path.join(outDir, 'sample-procreate-sketch.procreate'),
  buildZip([
    { name: 'Document.archive', data: 'bplist00-placeholder-procreate-metadata' },
    { name: 'QuickLook/Thumbnail.png', data: procreateThumbPng },
  ]),
);

const kritaMergedPng = convertImageBuffer(
  path.join(vecInputsDir, 'illustration-watercolor-treehouse.jpg'),
  'png',
  640,
);
const kritaTinyPreviewPng = convertImageBuffer(
  path.join(vecInputsDir, 'illustration-watercolor-treehouse.jpg'),
  'png',
  128,
);
fs.writeFileSync(
  path.join(outDir, 'sample-krita-painting.kra'),
  buildZip([
    { name: 'mimetype', data: 'application/x-krita' },
    { name: 'maindoc.xml', data: '<?xml version="1.0" encoding="UTF-8"?><DOC mime="application/x-krita"/>' },
    { name: 'preview.png', data: kritaTinyPreviewPng },
    { name: 'mergedimage.png', data: kritaMergedPng },
  ]),
);

const oraMergedPng = convertImageBuffer(
  path.join(vecInputsDir, 'illustration-pixel-art-castle.jpg'),
  'png',
  640,
);
const oraThumbPng = convertImageBuffer(
  path.join(vecInputsDir, 'illustration-pixel-art-castle.jpg'),
  'png',
  160,
);
fs.writeFileSync(
  path.join(outDir, 'sample-openraster-layers.ora'),
  buildZip([
    { name: 'mimetype', data: 'image/openraster' },
    {
      name: 'stack.xml',
      data: '<?xml version="1.0" encoding="UTF-8"?><image w="640" h="640"><stack><layer name="Artwork" src="data/layer0.png"/></stack></image>',
    },
    { name: 'mergedimage.png', data: oraMergedPng },
    { name: 'Thumbnails/thumbnail.png', data: oraThumbPng },
    { name: 'data/layer0.png', data: oraMergedPng },
  ]),
);

// ---------------------------------------------------------------------------
// 4. Colored SVG (.svg) and WebP (.webp)
// ---------------------------------------------------------------------------
const COLORED_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 600" width="600" height="600">
  <rect width="600" height="600" fill="#E0F2FE"/>
  <circle cx="485" cy="115" r="56" fill="#FACC15" stroke="#1E293B" stroke-width="6"/>
  <path d="M0 440 Q150 385 300 440 T600 440 L600 600 L0 600 Z" fill="#86EFAC" stroke="#1E293B" stroke-width="6"/>
  <rect x="190" y="275" width="220" height="175" rx="14" fill="#FDE68A" stroke="#1E293B" stroke-width="6"/>
  <polygon points="160,285 300,155 440,285" fill="#F87171" stroke="#1E293B" stroke-width="6" stroke-linejoin="round"/>
  <rect x="272" y="345" width="56" height="105" rx="6" fill="#92400E" stroke="#1E293B" stroke-width="6"/>
  <circle cx="236" cy="340" r="24" fill="#93C5FD" stroke="#1E293B" stroke-width="6"/>
  <circle cx="364" cy="340" r="24" fill="#93C5FD" stroke="#1E293B" stroke-width="6"/>
</svg>
`;
fs.writeFileSync(path.join(outDir, 'sample-colored-vector.svg'), COLORED_SVG, 'utf8');

const webpBuf = convertImageBuffer(
  path.join(vecInputsDir, 'photo-tropical-parrot.jpg'),
  'webp',
  640,
);
fs.writeFileSync(path.join(outDir, 'sample-photo.webp'), webpBuf);

// ---------------------------------------------------------------------------
// 5. Real Apple HEIC & HEIF via macOS `sips` (skipped cleanly if unavailable)
// ---------------------------------------------------------------------------
const heicTargets = [
  {
    src: path.join(vecInputsDir, 'photo-golden-retriever.jpg'),
    out: path.join(outDir, 'sample-photo.heic'),
  },
  {
    src: path.join(vecInputsDir, 'photo-monarch-butterfly.jpg'),
    out: path.join(outDir, 'sample-photo.heif'),
  },
];

for (const { src, out } of heicTargets) {
  try {
    execFileSync('/usr/bin/sips', ['-s', 'format', 'heic', '-Z', '640', src, '--out', out], {
      stdio: 'pipe',
    });
  } catch (err) {
    console.warn(`Warning: could not encode ${path.basename(out)} via sips:`, err.message);
  }
}

// Print summary table
const files = fs.readdirSync(outDir).sort();
console.log(`Generated ${files.length} files in ${path.relative(repoRoot, outDir)}/:`);
for (const name of files) {
  const sizeKb = (fs.statSync(path.join(outDir, name)).size / 1024).toFixed(1);
  console.log(`  - ${name} (${sizeKb} KB)`);
}
