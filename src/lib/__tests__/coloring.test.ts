import { describe, expect, it } from 'vitest';
import { create } from '@bufbuild/protobuf';
import { SavedArtworkSchema, StrokeTool } from '../../gen/coloring/v1/artwork_pb';
import { hexToHsv, hexToRgb, hsvToHex, normalizeHex, rgbToHex } from '../color';
import { computeDynamicFloodFill, computeFloodFillRegion } from '../floodFill';
import {
  computeThumbnailKey,
  countArtworkOps,
  createFillOp,
  createNewArtwork,
  createStrokeOp,
  decodeArchive,
  decodeArchiveOrArtworkJson,
  decodeArtwork,
  decodeArtworkJson,
  decodeBackupBytes,
  encodeArchive,
  encodeArchiveGzippedJson,
  encodeArtwork,
  encodeArtworkGzippedJson,
  encodeArtworkJson,
  isGzipBytes,
} from '../storage';
import { createSeededRng } from '../strokeRenderer';
import {
  BLANK_SHEET,
  BLANK_SHEET_ID,
  getDefaultPaletteForSheet,
  getSheetById,
  isBlankSheetId,
} from '../../types/sheets';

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
      operations: [
        pencilStroke,
        createFillOp({ x: 0.3, y: 0.35, color: '#007AFF', opacity: 0.9, dynamicBoundary: true }),
      ],
      cursor: 2,
    });
    const decoded = decodeArtwork(encodeArtwork(saved));
    expect(decoded.traceMode).toBe(true);
    expect(decoded.operations[0].action.case).toBe('stroke');
    if (decoded.operations[0].action.case === 'stroke') {
      expect(decoded.operations[0].action.value.tool).toBe(StrokeTool.PENCIL);
    }
    expect(decoded.operations[1].action.case).toBe('fill');
    if (decoded.operations[1].action.case === 'fill') {
      expect(decoded.operations[1].action.value.dynamicBoundary).toBe(true);
      expect(decoded.operations[1].action.value.color).toBe('#007AFF');
    }
  });

  it('round-trips custom per-page quick-select palette colors in protobuf and provides sheet defaults', () => {
    const glaceonDefaults = getDefaultPaletteForSheet('pokemon-glaceon');
    expect(glaceonDefaults).toHaveLength(6);
    expect(glaceonDefaults[0]).toBe('#007A95'); // Glaceon icy teal hero swatch

    const cardGlaceonDefaults = getDefaultPaletteForSheet('card-glaceon-prismatic');
    expect(cardGlaceonDefaults).toHaveLength(6);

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

  it('exports and imports human-readable canonical ProtoJSON stroke logs', () => {
    const base = createNewArtwork({
      sheetId: 'pokemon-glaceon',
      sheetTitle: 'Glaceon',
      traceMode: true,
    });
    const stroke = createStrokeOp({
      tool: StrokeTool.PENCIL,
      color: '#1C1C1E',
      opacity: 0.9,
      size: 0.016,
      seed: 12,
      points: [{ x: 0.2, y: 0.3, pressure: 0.7, tilt: 0.1 }],
    });
    const fill = createFillOp({
      x: 0.5,
      y: 0.5,
      color: '#007A95',
      opacity: 1,
      dynamicBoundary: true,
    });
    const artwork = create(SavedArtworkSchema, {
      ...base,
      operations: [stroke, fill],
      cursor: 2,
    });

    const json = encodeArtworkJson(artwork);
    // Pretty-printed readable ProtoJSON with canonical camelCase keys and enum names
    expect(json).toContain('\n  "sheetId": "pokemon-glaceon"');
    expect(json).toContain('"STROKE_TOOL_PENCIL"');
    expect(json).toContain('"dynamicBoundary": true');

    const decoded = decodeArtworkJson(json);
    expect(decoded.sheetId).toBe('pokemon-glaceon');
    expect(decoded.traceMode).toBe(true);
    expect(decoded.operations).toHaveLength(2);

    const importedList = decodeArchiveOrArtworkJson(json);
    expect(importedList).toHaveLength(1);
    expect(importedList[0].id).toBe(artwork.id);
  });

  it('round-trips gzipped ProtoJSON backups and auto-detects .json.gz, .json, and legacy .pb on import', async () => {
    const a1 = createNewArtwork({ sheetId: 'squirrel', sheetTitle: 'Squirrel' });
    const a2 = create(SavedArtworkSchema, {
      ...createNewArtwork({ sheetId: 'pokemon-glaceon', sheetTitle: 'Glaceon', traceMode: true }),
      operations: [createFillOp({ x: 0.5, y: 0.5, color: '#007A95', opacity: 1, dynamicBoundary: true })],
      cursor: 1,
    });

    // Gzipped single-drawing ProtoJSON backup
    const singleGz = await encodeArtworkGzippedJson(a2);
    expect(isGzipBytes(singleGz)).toBe(true);
    const fromSingleGz = await decodeBackupBytes(singleGz);
    expect(fromSingleGz).toHaveLength(1);
    expect(fromSingleGz[0].id).toBe(a2.id);

    // Gzipped ProtoJSON book backup
    const gz = await encodeArchiveGzippedJson([a1, a2]);
    expect(isGzipBytes(gz)).toBe(true);
    const fromGz = await decodeBackupBytes(gz);
    expect(fromGz.map((a) => a.sheetId)).toEqual(['squirrel', 'pokemon-glaceon']);
    expect(fromGz[1].traceMode).toBe(true);

    // Plain single-artwork ProtoJSON
    const plainJsonBytes = new TextEncoder().encode(encodeArtworkJson(a2));
    const fromJson = await decodeBackupBytes(plainJsonBytes);
    expect(fromJson).toHaveLength(1);
    expect(fromJson[0].id).toBe(a2.id);

    // Legacy binary .pb archive still decodes cleanly
    const legacyPb = encodeArchive([a1, a2]);
    const fromPb = await decodeBackupBytes(legacyPb);
    expect(fromPb.map((a) => a.id)).toEqual([a1.id, a2.id]);
  });

  it('invalidates thumbnail cache key when strokes/cursor/traceMode change but preserves it on palette edits', () => {
    const base = createNewArtwork({ sheetId: 'squirrel', sheetTitle: 'Squirrel' });
    const k0 = computeThumbnailKey(base);

    const paletteChanged = create(SavedArtworkSchema, {
      ...base,
      paletteColors: ['#000000', '#FFFFFF'],
    });
    expect(computeThumbnailKey(paletteChanged)).toBe(k0);

    const withFill = create(SavedArtworkSchema, {
      ...base,
      operations: [createFillOp({ x: 0.5, y: 0.5, color: '#FF0000', opacity: 1 })],
      cursor: 1,
    });
    const k1 = computeThumbnailKey(withFill);
    expect(k1).not.toBe(k0);

    const toggledTrace = create(SavedArtworkSchema, {
      ...withFill,
      traceMode: true,
    });
    expect(computeThumbnailKey(toggledTrace)).not.toBe(k1);
  });

  it('supports blank-page free-draw artworks with default palette and dynamic flood fill', () => {
    expect(isBlankSheetId(BLANK_SHEET_ID)).toBe(true);
    expect(isBlankSheetId('squirrel')).toBe(false);
    expect(getSheetById(BLANK_SHEET_ID)).toEqual(BLANK_SHEET);

    const palette = getDefaultPaletteForSheet(BLANK_SHEET_ID);
    expect(palette).toHaveLength(6);
    expect(palette[0]).toBe('#1C1C1E');

    const base = createNewArtwork({
      sheetId: BLANK_SHEET_ID,
      sheetTitle: BLANK_SHEET.title,
      traceMode: false,
      paletteColors: palette,
    });
    const stroke = createStrokeOp({
      tool: StrokeTool.PENCIL,
      color: '#1C1C1E',
      opacity: 1,
      size: 0.016,
      seed: 9,
      points: [
        { x: 0.2, y: 0.2, pressure: 0.65, tilt: 0 },
        { x: 0.6, y: 0.6, pressure: 0.65, tilt: 0 },
      ],
    });
    const fill = createFillOp({
      x: 0.5,
      y: 0.5,
      color: '#38BDF8',
      opacity: 1,
      dynamicBoundary: true,
    });
    const saved = create(SavedArtworkSchema, {
      ...base,
      operations: [stroke, fill],
      cursor: 2,
    });

    const decoded = decodeArtwork(encodeArtwork(saved));
    expect(decoded.sheetId).toBe(BLANK_SHEET_ID);
    expect(decoded.sheetTitle).toBe('Blank Page');
    expect(decoded.traceMode).toBe(false);
    expect(decoded.operations).toHaveLength(2);
    if (decoded.operations[1].action.case === 'fill') {
      expect(decoded.operations[1].action.value.dynamicBoundary).toBe(true);
    }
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

  it('dynamically discovers sections from drawn strokes in Trace mode without bleeding outside thin strokes', () => {
    // 12x12 RGBA buffer with a 1px-thick charcoal outline square at x/y in [3..8]
    const w = 12;
    const h = 12;
    const rgba = new Uint8ClampedArray(w * h * 4);
    const setPx = (x: number, y: number, r: number, g: number, b: number, a: number) => {
      const o = (y * w + x) * 4;
      rgba[o] = r;
      rgba[o + 1] = g;
      rgba[o + 2] = b;
      rgba[o + 3] = a;
    };

    for (let y = 3; y <= 8; y++) {
      for (let x = 3; x <= 8; x++) {
        if (x === 3 || x === 8 || y === 3 || y === 8) {
          setPx(x, y, 28, 28, 30, 255);
        }
      }
    }

    // 1) Tapping inside the empty traced square discovers the 4x4 interior and slips underneath strokes
    const fill1 = computeDynamicFloodFill(rgba, w, h, 5, 5, '#007AFF');
    expect(fill1).not.toBeNull();
    expect(fill1!.compositeMode).toBe('destination-over');
    expect(fill1!.pixelCount).toBe(16);

    // Interior pixel (5, 5) must be colored #007AFF
    const inIdx = ((5 - fill1!.minY) * fill1!.boxWidth + (5 - fill1!.minX)) * 4;
    expect(fill1!.data[inIdx]).toBe(0x00);
    expect(fill1!.data[inIdx + 1]).toBe(0x7a);
    expect(fill1!.data[inIdx + 2]).toBe(0xff);
    expect(fill1!.data[inIdx + 3]).toBe(255);

    // Adjacent stroke pixel (3, 5) gets under-bleed dilation (hidden under opaque ink by destination-over)
    const edgeIdx = ((5 - fill1!.minY) * fill1!.boxWidth + (3 - fill1!.minX)) * 4;
    expect(fill1!.data[edgeIdx + 3]).toBe(255);

    // Empty pixel immediately OUTSIDE the 1px stroke at (2, 5) must remain completely transparent (no bleed-through)
    const outsideIdx = ((5 - fill1!.minY) * fill1!.boxWidth + (2 - fill1!.minX)) * 4;
    expect(fill1!.data[outsideIdx + 3]).toBe(0);

    // 2) Now paint the interior blue and tap it again to recolor red
    for (let y = 4; y <= 7; y++) {
      for (let x = 4; x <= 7; x++) {
        setPx(x, y, 0x00, 0x7a, 0xff, 255);
      }
    }
    const fill2 = computeDynamicFloodFill(rgba, w, h, 5, 5, '#FF3B30');
    expect(fill2).not.toBeNull();
    expect(fill2!.compositeMode).toBe('source-over');
    expect(fill2!.pixelCount).toBe(16);
    expect(fill2!.minX).toBe(4);
    expect(fill2!.minY).toBe(4);
    expect(fill2!.boxWidth).toBe(4);
    expect(fill2!.boxHeight).toBe(4);
    expect(fill2!.data[0]).toBe(0xff);
    expect(fill2!.data[1]).toBe(0x3b);
    expect(fill2!.data[2]).toBe(0x30);
    expect(fill2!.data[3]).toBe(255);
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
