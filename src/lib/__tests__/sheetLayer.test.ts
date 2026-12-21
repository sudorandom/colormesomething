import { describe, expect, it } from 'vitest';
import {
  computeSheetLayerFingerprint,
  createContourOperation,
  decodeSheetLayerBytes,
  decodeSheetLayerFromBase64,
  encodeSheetLayerBytes,
  encodeSheetLayerToBase64,
  isCompiledSheetUrl,
  packContourLoop,
  PB_BASE64_SRC_PREFIX,
  renderSheetLayerToSvg,
  unpackContourLoop,
  vectorizeInkFieldToSheetLayer,
} from '../sheetLayer';
import {
  customSheetToColoringSheet,
  updateSheetInCustomCategory,
  type CustomCategory,
} from '../customPacks';
import { createNewArtwork, decodeArtwork, encodeArtwork, needsBaseSheetBackfill, withEmbeddedBaseSheet } from '../storage';
import { resolvePrecomputedColoredSheetThumbUrl, resolvePrecomputedSheetThumbUrl } from '../sheetThumbCache';

describe('SheetLayer protobuf encoding, contours, and SVG reconstruction', () => {
  it('round-trips contour loops through PackedStrokePoints with sub-pixel precision', () => {
    const loop = [
      { x: 100, y: 120 },
      { x: 500, y: 120 },
      { x: 500, y: 600 },
      { x: 100, y: 600 },
    ];
    const packed = packContourLoop(loop, 1200, 1200);
    const unpacked = unpackContourLoop(packed, 1200, 1200);

    expect(unpacked).toHaveLength(loop.length);
    for (let i = 0; i < loop.length; i++) {
      expect(Math.abs(unpacked[i].x - loop[i].x)).toBeLessThan(1.0);
      expect(Math.abs(unpacked[i].y - loop[i].y)).toBeLessThan(1.0);
    }
  });

  it('vectorizes an ink field into a SheetLayer, encodes/decodes CMS1 .pb bytes, and renders back to SVG', async () => {
    const w = 80;
    const h = 80;
    const ink = new Float32Array(w * h);
    // Draw a 4px black border square
    for (let y = 10; y < 70; y++) {
      for (let x = 10; x < 70; x++) {
        if (x < 14 || x >= 66 || y < 14 || y >= 66) {
          ink[y * w + x] = 1;
        }
      }
    }

    const layer = vectorizeInkFieldToSheetLayer(ink, w, h, {
      blurPasses: 1,
      isoLevel: 0.45,
      simplifyEpsilon: 0.5,
      fairingPasses: 1,
    });
    expect(layer.width).toBe(w);
    expect(layer.height).toBe(h);
    expect(layer.operations).toHaveLength(1);
    expect(layer.operations[0].action.case).toBe('contour');

    const encoded = await encodeSheetLayerBytes(layer);
    expect(encoded.byteLength).toBeGreaterThan(4);
    expect(String.fromCharCode(...encoded.subarray(0, 4))).toBe('CMS1');

    const decoded = await decodeSheetLayerBytes(encoded);
    expect(decoded.width).toBe(w);
    expect(decoded.height).toBe(h);
    expect(computeSheetLayerFingerprint(decoded)).toBe(computeSheetLayerFingerprint(layer));

    const svg = renderSheetLayerToSvg(decoded, { includeWhiteBackground: true });
    expect(svg).toContain('<svg ');
    expect(svg).toContain(`viewBox="0 0 ${w} ${h}"`);
    expect(svg).toContain('fill-rule="evenodd"');
    expect(svg).toContain('<path ');
  });

  it('embeds baseSheet on SavedArtwork and clears legacy customSheetSvg on save', () => {
    const op = createContourOperation(
      [
        [
          { x: 10, y: 10 },
          { x: 90, y: 10 },
          { x: 90, y: 90 },
          { x: 10, y: 90 },
        ],
      ],
      100,
      100,
    );
    const layer = vectorizeInkFieldToSheetLayer(new Float32Array(100), 10, 10);
    layer.width = 100;
    layer.height = 100;
    layer.operations = [op];

    const art = createNewArtwork({
      sheetId: 'alpaca',
      sheetTitle: 'Alpaca',
      customSheetSvg: '<svg viewBox="0 0 100 100"><rect width="100" height="100"/></svg>',
    });
    expect(needsBaseSheetBackfill(art)).toBe(true);

    const upgraded = withEmbeddedBaseSheet(art, layer);
    expect(upgraded.customSheetSvg).toBe('');
    expect(upgraded.baseSheet?.width).toBe(100);
    expect(upgraded.baseSheet?.sheetId).toBe('alpaca');
    expect(upgraded.baseSheet?.operations).toHaveLength(1);
    expect(needsBaseSheetBackfill(upgraded)).toBe(false);

    const roundTripped = decodeArtwork(encodeArtwork(upgraded));
    expect(roundTripped.customSheetSvg).toBe('');
    expect(roundTripped.baseSheet?.width).toBe(100);
    expect(roundTripped.baseSheet?.sheetId).toBe('alpaca');
    expect(roundTripped.baseSheet?.operations).toHaveLength(1);

    // Even trace-mode drawings carrying legacy customSheetSvg are flagged for migration
    const legacyTrace = createNewArtwork({
      sheetId: 'alpaca',
      sheetTitle: 'Alpaca',
      traceMode: true,
      customSheetSvg: '<svg viewBox="0 0 100 100"/>',
    });
    expect(needsBaseSheetBackfill(legacyTrace)).toBe(true);
    const cleanedTrace = withEmbeddedBaseSheet(legacyTrace, undefined);
    expect(cleanedTrace.customSheetSvg).toBe('');
    expect(needsBaseSheetBackfill(cleanedTrace)).toBe(false);
  });

  it('recognizes .pb sheet URLs and maps them to precomputed webp thumbnails', () => {
    expect(isCompiledSheetUrl('/sheets/alpaca.pb')).toBe(true);
    expect(isCompiledSheetUrl('/sheets/alpaca.pb?v=1')).toBe(true);
    expect(isCompiledSheetUrl('/sheets/alpaca.svg')).toBe(false);
    expect(resolvePrecomputedSheetThumbUrl('/sheets/alpaca.pb')).toBe('/sheet-thumbs/alpaca.webp');
    expect(resolvePrecomputedColoredSheetThumbUrl('/sheets/alpaca.pb')).toBe(
      '/sheet-thumbs-colored/alpaca.webp',
    );
  });

  it('stores custom My Pages templates as base64 protobuf SheetLayer without inlineSvg', () => {
    const op = createContourOperation(
      [
        [
          { x: 10, y: 10 },
          { x: 90, y: 10 },
          { x: 90, y: 90 },
          { x: 10, y: 90 },
        ],
      ],
      100,
      100,
    );
    const layer = vectorizeInkFieldToSheetLayer(new Float32Array(100), 10, 10);
    layer.width = 100;
    layer.height = 100;
    layer.sheetId = 'custom:tpl-1';
    layer.operations = [op];

    const b64 = encodeSheetLayerToBase64(layer);
    const decoded = decodeSheetLayerFromBase64(b64);
    expect(decoded?.sheetId).toBe('custom:tpl-1');
    expect(decoded?.operations).toHaveLength(1);

    const cat: CustomCategory = {
      id: 'my-pages',
      label: 'My Pages',
      createdAtMs: 1,
      updatedAtMs: 2,
      sheets: [
        {
          id: 'custom:tpl-1',
          title: 'Test Page',
          difficulty: 'medium',
          svgUrl: '',
          baseSheetB64: b64,
        },
      ],
    };

    const sheet = customSheetToColoringSheet(cat, cat.sheets[0]);
    expect(sheet.baseSheet?.sheetId).toBe('custom:tpl-1');
    expect(sheet.inlineSvg).toBeUndefined();
    expect(sheet.svgUrl.startsWith(PB_BASE64_SRC_PREFIX)).toBe(true);

    // Updating a legacy inlineSvg sheet with baseSheetB64 clears inlineSvg
    const legacyCat: CustomCategory = {
      ...cat,
      sheets: [
        {
          id: 'custom:tpl-1',
          title: 'Legacy Page',
          difficulty: 'medium',
          svgUrl: '',
          inlineSvg: '<svg viewBox="0 0 10 10"/>',
        },
      ],
    };
    const { updatedCategory } = updateSheetInCustomCategory(
      [legacyCat],
      'my-pages',
      'custom:tpl-1',
      { baseSheetB64: b64 },
    );
    expect(updatedCategory?.sheets[0].baseSheetB64).toBe(b64);
    expect(updatedCategory?.sheets[0].inlineSvg).toBeUndefined();
  });
});
