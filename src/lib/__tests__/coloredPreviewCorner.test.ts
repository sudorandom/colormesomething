import { describe, expect, it } from 'vitest';
import {
  colorizeLineArtBuffer,
  computeAutoColorFillSeeds,
  extractSketchLineArt,
  isColoredPixelBuffer,
} from '../coloredPreviewCorner';
import {
  CURATED_COLORING_PALETTES,
  getCuratedPaletteById,
  resolveFallbackCuratedPalette,
} from '../coloringPalettes';
import {
  normalizeSvgForThumb,
  resolvePrecomputedColoredSheetThumbUrl,
  resolvePrecomputedSheetThumbUrl,
  ThumbLoadScheduler,
} from '../sheetThumbCache';
import { convertColoredSvgToLineArt } from '../svgLineArt';

function makeSolidBuffer(w: number, h: number, r: number, g: number, b: number): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const off = i * 4;
    buf[off] = r;
    buf[off + 1] = g;
    buf[off + 2] = b;
    buf[off + 3] = 255;
  }
  return buf;
}

describe('coloredPreviewCorner', () => {
  it('detects colored vs monochrome pixel buffers accurately', () => {
    const bw = makeSolidBuffer(40, 40, 255, 255, 255);
    // Draw a black outline rectangle
    for (let x = 8; x < 32; x++) {
      for (const y of [8, 31]) {
        const off = (y * 40 + x) * 4;
        bw[off] = bw[off + 1] = bw[off + 2] = 0;
      }
    }
    expect(isColoredPixelBuffer(bw, 40, 40)).toBe(false);

    const colored = new Uint8ClampedArray(bw);
    for (let y = 10; y < 30; y++) {
      for (let x = 10; x < 30; x++) {
        const off = (y * 40 + x) * 4;
        colored[off] = 56;
        colored[off + 1] = 189;
        colored[off + 2] = 248;
      }
    }
    expect(isColoredPixelBuffer(colored, 40, 40)).toBe(true);
  });

  it('extracts crisp monochrome sketch outlines from colored artwork', () => {
    const w = 48;
    const h = 48;
    const img = makeSolidBuffer(w, h, 255, 255, 255);
    // Colored square in center
    for (let y = 12; y < 36; y++) {
      for (let x = 12; x < 36; x++) {
        const off = (y * w + x) * 4;
        img[off] = 230;
        img[off + 1] = 57;
        img[off + 2] = 70;
      }
    }
    const sketch = extractSketchLineArt(img, w, h);
    expect(isColoredPixelBuffer(sketch, w, h)).toBe(false);
    // Edge pixel at (12, 24) should be darkened into an outline; interior (24, 24) stays white
    const edgeOff = (24 * w + 12) * 4;
    const centerOff = (24 * w + 24) * 4;
    expect(sketch[edgeOff]).toBeLessThan(180);
    expect(sketch[centerOff]).toBeGreaterThan(240);
  });

  it('colors enclosed regions with distinct colors for adjacent cells and matching colors for mirrored pairs', () => {
    const w = 80;
    const h = 60;
    const img = makeSolidBuffer(w, h, 255, 255, 255);
    const drawBox = (x0: number, y0: number, x1: number, y1: number) => {
      for (let x = x0; x <= x1; x++) {
        for (const y of [y0, y1]) {
          const off = (y * w + x) * 4;
          img[off] = img[off + 1] = img[off + 2] = 0;
        }
      }
      for (let y = y0; y <= y1; y++) {
        for (const x of [x0, x1]) {
          const off = (y * w + x) * 4;
          img[off] = img[off + 1] = img[off + 2] = 0;
        }
      }
    };

    // Two mirrored left/right boxes (wings) plus a central box touching neither
    drawBox(8, 16, 24, 42);
    drawBox(55, 16, 71, 42);
    drawBox(30, 14, 49, 44);
    // Split central box horizontally into two adjacent cells sharing a 1px wall at y = 29
    for (let x = 30; x <= 49; x++) {
      const off = (29 * w + x) * 4;
      img[off] = img[off + 1] = img[off + 2] = 0;
    }

    const colored = colorizeLineArtBuffer(
      img,
      w,
      h,
      ['#E63946', '#38BDF8', '#2B9348', '#F77F00'],
      'symmetry-test',
    );
    expect(isColoredPixelBuffer(colored, w, h)).toBe(true);

    // Outer background stays white
    expect(colored[0]).toBe(255);
    expect(colored[1]).toBe(255);
    expect(colored[2]).toBe(255);

    const rgbAt = (x: number, y: number) => {
      const off = (y * w + x) * 4;
      return `${colored[off]},${colored[off + 1]},${colored[off + 2]}`;
    };

    // Mirrored left and right boxes share the exact same fill color
    expect(rgbAt(16, 28)).toBe(rgbAt(63, 28));
    expect(rgbAt(16, 28)).not.toBe('255,255,255');

    // Adjacent top and bottom halves of central box receive distinct colors
    expect(rgbAt(40, 20)).not.toBe(rgbAt(40, 36));
  });

  it('maps bundled sheet SVG URLs and precomputed external catalog IDs to local WebP URLs', () => {
    expect(resolvePrecomputedSheetThumbUrl('/sheets/squirrel.svg')).toBe(
      '/sheet-thumbs/squirrel.webp',
    );
    expect(resolvePrecomputedColoredSheetThumbUrl('/sheets/squirrel.svg')).toBe(
      '/sheet-thumbs-colored/squirrel.webp',
    );
    expect(resolvePrecomputedColoredSheetThumbUrl('./sheets/cat.svg?v=2')).toBe(
      './sheet-thumbs-colored/cat.webp',
    );
    expect(
      resolvePrecomputedSheetThumbUrl(
        'https://raw.githubusercontent.com/pastelki/pastelki-assets/main/svg/natura/acorn.svg',
        'pastelki-natura-acorn',
      ),
    ).toBe('/sheet-thumbs/pastelki-natura-acorn.webp');
    expect(
      resolvePrecomputedColoredSheetThumbUrl(
        'https://raw.githubusercontent.com/pastelki/pastelki-assets/main/svg/natura/acorn.svg',
        'pastelki-natura-acorn',
      ),
    ).toBe('/sheet-thumbs-colored/pastelki-natura-acorn.webp');
    expect(
      resolvePrecomputedSheetThumbUrl(
        'https://raw.githubusercontent.com/open-coloring-archive/coloring-pages/main/svg/a.svg',
        'open-archive-a-is-for-airplane',
      ),
    ).toBe('/sheet-thumbs/open-archive-a-is-for-airplane.webp');
    expect(
      resolvePrecomputedColoredSheetThumbUrl(
        'https://raw.githubusercontent.com/open-coloring-archive/coloring-pages/main/svg/a.svg',
        'open-archive-a-is-for-airplane',
      ),
    ).toBe('/sheet-thumbs-colored/open-archive-a-is-for-airplane.webp');
    expect(
      resolvePrecomputedSheetThumbUrl('https://example.com/poke.svg', 'pokemon-001'),
    ).toBeNull();
    expect(resolvePrecomputedColoredSheetThumbUrl('https://example.com/cat.svg')).toBeNull();
  });

  it('exposes valid curated palettes with deterministic fallback lookup', () => {
    expect(CURATED_COLORING_PALETTES.length).toBeGreaterThanOrEqual(20);
    for (const p of CURATED_COLORING_PALETTES) {
      expect(p.colors.length).toBe(6);
      expect(getCuratedPaletteById(p.id)).toBe(p);
    }
    const a = resolveFallbackCuratedPalette('sheet-a', 'animals');
    const b = resolveFallbackCuratedPalette('sheet-a', 'animals');
    expect(a.id).toBe(b.id);
    expect(a.colors.length).toBe(6);
  });

  it('computes valid open interior FillOp seeds from a canonical boundaryMask', () => {
    const w = 80;
    const h = 60;
    const mask = new Uint8Array(w * h);
    const drawWallBox = (x0: number, y0: number, x1: number, y1: number) => {
      for (let x = x0; x <= x1; x++) {
        mask[y0 * w + x] = 1;
        mask[y1 * w + x] = 1;
      }
      for (let y = y0; y <= y1; y++) {
        mask[y * w + x0] = 1;
        mask[y * w + x1] = 1;
      }
    };
    drawWallBox(8, 16, 24, 42);
    drawWallBox(55, 16, 71, 42);
    drawWallBox(30, 14, 49, 44);
    for (let x = 30; x <= 49; x++) mask[29 * w + x] = 1;

    const palette = ['#5BA4CF', '#4DB6AC', '#7CC6D4', '#3D7EA6', '#F28482', '#F6BD60'];
    const seeds = computeAutoColorFillSeeds(mask, w, h, palette, 'seed-test');
    expect(seeds.length).toBe(4);
    for (const s of seeds) {
      const px = Math.floor(s.x * w);
      const py = Math.floor(s.y * h);
      expect(mask[py * w + px]).toBe(0);
      expect(s.color).toMatch(/^#[0-9a-f]{6}$/i);
    }
    // Mirrored left/right boxes should receive identical colors
    const leftSeed = seeds.find((s) => s.x < 0.35);
    const rightSeed = seeds.find((s) => s.x > 0.65);
    expect(leftSeed?.color).toBe(rightSeed?.color);
    // Adjacent top/bottom boxes in center should have distinct colors
    const centerTop = seeds.find((s) => s.x >= 0.35 && s.x <= 0.65 && s.y < 0.5);
    const centerBottom = seeds.find((s) => s.x >= 0.35 && s.x <= 0.65 && s.y >= 0.5);
    expect(centerTop?.color).not.toBe(centerBottom?.color);
  });

  it('normalizes dimension-less viewBox SVGs with explicit pixel width and height for Gecko', () => {
    const pastelki = '<svg viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg"><circle cx="50" cy="50" r="40"/></svg>';
    const normSq = normalizeSvgForThumb(pastelki, 280);
    expect(normSq).not.toBeNull();
    expect(normSq?.width).toBe(280);
    expect(normSq?.height).toBe(280);
    expect(normSq?.svg).toContain('width="280" height="280"');

    const tall = '<svg viewBox="0 0 600 800" width="100%" height="100%"><rect width="600" height="800"/></svg>';
    const normTall = normalizeSvgForThumb(tall, 280);
    expect(normTall).not.toBeNull();
    expect(normTall?.width).toBe(210);
    expect(normTall?.height).toBe(280);
    expect(normTall?.svg).toContain('width="210" height="280"');
    expect(normTall?.svg).not.toContain('100%');
  });

  it('does not Sobel-dilate dark ink strokes into neighboring white pixels in extractSketchLineArt', () => {
    const w = 20;
    const h = 20;
    const rgba = new Uint8ClampedArray(w * h * 4);
    rgba.fill(255);
    // Draw a crisp 2px vertical dark line at x = 9..10
    for (let y = 3; y <= 16; y++) {
      for (const x of [9, 10]) {
        const off = (y * w + x) * 4;
        rgba[off] = 20;
        rgba[off + 1] = 20;
        rgba[off + 2] = 20;
      }
    }
    const sketch = extractSketchLineArt(rgba, w, h);
    // Stroke pixels remain dark
    expect(sketch[(10 * w + 9) * 4]).toBeLessThan(80);
    expect(sketch[(10 * w + 10) * 4]).toBeLessThan(80);
    // Adjacent white pixels on both sides stay clean white instead of bloating the line
    expect(sketch[(10 * w + 8) * 4]).toBeGreaterThan(240);
    expect(sketch[(10 * w + 11) * 4]).toBeGreaterThan(240);
  });

  it('scales synthesized accent and mask stroke-widths by element transform matrix (e.g. Armarouge)', () => {
    const svg = `<svg viewBox="0 0 300 300" xmlns="http://www.w3.org/2000/svg">
      <path d="M10 10 H290 V290 H10 Z" fill="#18181B"/>
      <path transform="matrix(13.753 0 0 -13.753 100 100)" d="M0 0 H5 V5 H0 Z" fill="#f8b62b"/>
      <path transform="matrix(13.753 0 0 -13.753 120 120)" d="M0 0 H5 V5 H0 Z" fill="#e83421"/>
      <path transform="matrix(13.753 0 0 -13.753 140 140)" d="M0 0 H5 V5 H0 Z" fill="#e83421"/>
    </svg>`;
    const { svg: out, converted } = convertColoredSvgToLineArt(svg);
    expect(converted).toBe(true);
    const widths = Array.from(out.matchAll(/stroke-width="([0-9.]+)"/g), (m) => Number(m[1]));
    expect(widths.length).toBeGreaterThan(0);
    // Every transformed path and mask shape must divide stroke-width by ~13.753 (~0.12-0.14), not ~1.73
    for (const w of widths) {
      expect(w).toBeLessThan(0.25);
      expect(w).toBeGreaterThan(0.05);
    }
  });

  it('never starts low-priority off-screen prefetch jobs while visible high-priority jobs are running', async () => {
    const events: string[] = [];
    let releaseHigh!: () => void;
    const highGate = new Promise<void>((resolve) => {
      releaseHigh = resolve;
    });

    const scheduler = new ThumbLoadScheduler({
      maxConcurrent: 4,
      lowPriorityDelayMs: 30,
    });

    scheduler.enqueue({
      key: 'offscreen-1',
      priority: 'low',
      run: async () => {
        events.push('low-start');
      },
    });
    scheduler.enqueue({
      key: 'visible-1',
      priority: 'high',
      run: async () => {
        events.push('high-start');
        await highGate;
        events.push('high-end');
      },
    });

    await new Promise((r) => setTimeout(r, 25));
    // Even though 3 of 4 concurrency slots are free, low-priority prefetch waits for visible job
    expect(events).toEqual(['high-start']);

    releaseHigh();
    await new Promise((r) => setTimeout(r, 15));
    expect(events).toEqual(['high-start', 'high-end']);

    // After lowPriorityDelayMs elapses with no active visible jobs, prefetch runs
    await new Promise((r) => setTimeout(r, 40));
    expect(events).toEqual(['high-start', 'high-end', 'low-start']);
    scheduler.dispose();
  });
});
