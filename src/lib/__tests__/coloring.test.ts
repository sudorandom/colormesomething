import { describe, expect, it } from 'vitest';
import { create } from '@bufbuild/protobuf';
import { SavedArtworkSchema, StrokeTool } from '../../gen/coloring/v1/artwork_pb';
import { hexToHsv, hexToRgb, hsvToHex, normalizeHex, rgbToHex } from '../color';
import { computeFloodFillRegion } from '../floodFill';
import {
  countArtworkOps,
  createFillOp,
  createNewArtwork,
  createStrokeOp,
  decodeArchive,
  decodeArtwork,
  encodeArchive,
  encodeArtwork,
} from '../storage';
import { createSeededRng } from '../strokeRenderer';
import { getDefaultPaletteForSheet } from '../../types/sheets';

describe('Protobuf operation-log save model', () => {
  it('round-trips ordered strokes, fills, opacity, pressure, tilt, and undo cursor', () => {
    const base = createNewArtwork({
      sheetId: 'squirrel',
      sheetTitle: 'Squirrel with Acorn',
    });

    const fill1 = createFillOp({ x: 0.42, y: 0.38, color: '#F77F00', opacity: 0.85 });
    const stroke1 = createStrokeOp({
      tool: StrokeTool.CRAYON,
      color: '#2B9348',
      opacity: 0.6,
      size: 0.032,
      seed: 123456789,
      points: [
        { x: 0.1, y: 0.2, pressure: 0.4, tilt: 0.1 },
        { x: 0.15, y: 0.25, pressure: 0.85, tilt: 0.65 },
        { x: 0.22, y: 0.28, pressure: 0.7, tilt: 0.5 },
      ],
    });
    const stroke2 = createStrokeOp({
      tool: StrokeTool.ERASER,
      color: '#000000',
      opacity: 1.0,
      size: 0.04,
      seed: 42,
      points: [{ x: 0.15, y: 0.25, pressure: 0.5, tilt: 0 }],
    });

    const artwork = create(SavedArtworkSchema, {
      ...base,
      operations: [fill1, stroke1, stroke2],
      cursor: 2, // Simulate one Undo persisted in the protobuf log
    });

    const binary = encodeArtwork(artwork);
    expect(binary.byteLength).toBeGreaterThan(20);
    expect(binary.byteLength).toBeLessThan(1024);

    const decoded = decodeArtwork(binary);
    expect(decoded.id).toBe(artwork.id);
    expect(decoded.sheetId).toBe('squirrel');
    expect(decoded.cursor).toBe(2);
    expect(decoded.operations).toHaveLength(3);

    // Check exact ordering and fields
    expect(decoded.operations[0].action.case).toBe('fill');
    if (decoded.operations[0].action.case === 'fill') {
      expect(decoded.operations[0].action.value.color).toBe('#F77F00');
      expect(decoded.operations[0].action.value.opacity).toBeCloseTo(0.85, 5);
    }

    expect(decoded.operations[1].action.case).toBe('stroke');
    if (decoded.operations[1].action.case === 'stroke') {
      const s = decoded.operations[1].action.value;
      expect(s.tool).toBe(StrokeTool.CRAYON);
      expect(s.seed).toBe(123456789);
      expect(s.points).toHaveLength(3);
      expect(s.points[1].pressure).toBeCloseTo(0.85, 5);
      expect(s.points[1].tilt).toBeCloseTo(0.65, 5);
    }

    // Active op counts respect the undo cursor
    expect(countArtworkOps(decoded)).toEqual({ fills: 1, strokes: 1 });
  });

  it('round-trips Trace mode flag and Tracing Pencil strokes in protobuf', () => {
    const base = createNewArtwork({
      sheetId: 'squirrel',
      sheetTitle: 'Squirrel with Acorn',
      traceMode: true,
    });
    const pencilStroke = createStrokeOp({
      tool: StrokeTool.PENCIL,
      color: '#2B2D42',
      opacity: 0.9,
      size: 0.018,
      seed: 77,
      points: [
        { x: 0.25, y: 0.3, pressure: 0.5, tilt: 0.2 },
        { x: 0.35, y: 0.4, pressure: 0.8, tilt: 0.4 },
      ],
    });
    const saved = create(SavedArtworkSchema, {
      ...base,
      operations: [pencilStroke],
      cursor: 1,
    });
    const decoded = decodeArtwork(encodeArtwork(saved));
    expect(decoded.traceMode).toBe(true);
    expect(decoded.operations[0].action.case).toBe('stroke');
    if (decoded.operations[0].action.case === 'stroke') {
      expect(decoded.operations[0].action.value.tool).toBe(StrokeTool.PENCIL);
    }
  });

  it('round-trips custom per-page quick-select palette colors in protobuf and provides sheet defaults', () => {
    const glaceonDefaults = getDefaultPaletteForSheet('pokemon-glaceon');
    expect(glaceonDefaults.length).toBeGreaterThanOrEqual(8);
    expect(glaceonDefaults[0]).toBe('#007A95'); // Glaceon icy teal hero swatch

    const cardGlaceonDefaults = getDefaultPaletteForSheet('card-glaceon-prismatic');
    expect(cardGlaceonDefaults.length).toBeGreaterThanOrEqual(8);

    const customPalette = ['#00A0CF', '#D2ECFA', '#FF99C8', '#2B2D42'];
    const base = createNewArtwork({
      sheetId: 'pokemon-glaceon',
      sheetTitle: 'Glaceon',
      paletteColors: customPalette,
    });
    const decoded = decodeArtwork(encodeArtwork(base));
    expect(decoded.paletteColors).toEqual(customPalette);
  });

  it('round-trips a multi-artwork ColoringBookArchive', () => {
    const a1 = createNewArtwork({ sheetId: 'squirrel', sheetTitle: 'Squirrel' });
    const a2 = createNewArtwork({ sheetId: 'alpaca', sheetTitle: 'Fluffy Alpaca' });
    const bytes = encodeArchive([a1, a2]);
    const list = decodeArchive(bytes);
    expect(list).toHaveLength(2);
    expect(list.map((a) => a.sheetId)).toEqual(['squirrel', 'alpaca']);
  });
});

describe('Scanline flood fill on line-art boundary mask', () => {
  it('fills an enclosed region without leaking outside black outlines and dilates 1px under outline', () => {
    // 10x10 grid with a closed square boundary at x/y in [2..7]
    const w = 10;
    const h = 10;
    const mask = new Uint8Array(w * h);
    for (let y = 2; y <= 7; y++) {
      for (let x = 2; x <= 7; x++) {
        if (x === 2 || x === 7 || y === 2 || y === 7) {
          mask[y * w + x] = 1;
        }
      }
    }

    // Tapping directly on the black outline returns null
    expect(computeFloodFillRegion(mask, w, h, 2, 2, '#E63946')).toBeNull();

    // Tapping inside (4, 4) fills the 4x4 interior (16 pixels) and dilates 1px into the outline
    const res = computeFloodFillRegion(mask, w, h, 4, 4, '#E63946');
    expect(res).not.toBeNull();
    expect(res!.pixelCount).toBe(16);
    expect(res!.minX).toBe(2);
    expect(res!.minY).toBe(2);
    expect(res!.boxWidth).toBe(6);
    expect(res!.boxHeight).toBe(6);

    // Interior pixel (4,4) -> box offset (2,2) must have RGB = #E63946 and alpha = 255
    const centerIdx = ((4 - res!.minY) * res!.boxWidth + (4 - res!.minX)) * 4;
    expect(res!.data[centerIdx]).toBe(0xe6);
    expect(res!.data[centerIdx + 1]).toBe(0x39);
    expect(res!.data[centerIdx + 2]).toBe(0x46);
    expect(res!.data[centerIdx + 3]).toBe(255);

    // Corner outline pixel (2,2) has no orthogonal interior neighbor so it stays transparent
    expect(res!.data[3]).toBe(0);
  });
});

describe('Color and deterministic RNG helpers', () => {
  it('converts hex <-> rgb <-> hsv accurately', () => {
    expect(normalizeHex('#abc')).toBe('#AABBCC');
    expect(hexToRgb('#2563EB')).toEqual({ r: 37, g: 99, b: 235 });
    expect(rgbToHex(37, 99, 235)).toBe('#2563EB');
    const hsv = hexToHsv('#E63946');
    const back = hsvToHex(hsv.h, hsv.s, hsv.v);
    expect(hexToRgb(back).r).toBeCloseTo(0xe6, -1);
    expect(hexToRgb(back).g).toBeCloseTo(0x39, -1);
    expect(hexToRgb(back).b).toBeCloseTo(0x46, -1);
  });

  it('produces identical sequences from createSeededRng for deterministic crayon replay', () => {
    const r1 = createSeededRng(98765);
    const r2 = createSeededRng(98765);
    const seq1 = Array.from({ length: 10 }, () => r1());
    const seq2 = Array.from({ length: 10 }, () => r2());
    expect(seq1).toEqual(seq2);
  });
});
