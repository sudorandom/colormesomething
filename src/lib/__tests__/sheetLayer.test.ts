import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { SheetOpenFlight } from '../../components/SheetOpenFlight';
import { clearLineArtMemoryCache, prepareLineArt, prepareSvgForImageLoad } from '../lineArt';
import {
  computeCanonicalSheetDimensions,
  computeSheetLayerFingerprint,
  createContourOperation,
  decodeSheetLayerBytes,
  decodeSheetLayerFromBase64,
  decodeSheetLayerWithRawPbBytes,
  encodeSheetLayerBytes,
  encodeSheetLayerToBase64,
  isCompiledSheetUrl,
  packContourLoop,
  PB_BASE64_SRC_PREFIX,
  renderSheetLayerToCanvas,
  renderSheetLayerToSvg,
  unpackContourLoop,
  vectorizeInkFieldToSheetLayer,
} from '../sheetLayer';
import {
  rasterizeSheetLayerOffMainThread,
  setSheetLayerWorkerFactoryForTests,
} from '../sheetLayerWorkerClient';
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

  it('keeps compiled non-square .pb sheets aligned with prepareSvgForImageLoad (preserveAspectRatio="none")', async () => {
    // 1. Runtime SVG prep must map viewBox linearly into padded rect without letterboxing
    const sampleSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 796"><rect width="1200" height="796"/></svg>';
    const preparedSvg = prepareSvgForImageLoad(sampleSvg, 1152, 748);
    expect(preparedSvg).toContain('preserveAspectRatio="none"');
    expect(preparedSvg).not.toContain('xMidYMid');

    // 2. Build-time .pb compiler must use the exact same preserveAspectRatio="none" mapping
    const compilerSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'scripts/compile-sheets-browser.ts'),
      'utf8',
    );
    expect(compilerSrc).toContain('preserveAspectRatio="none"');
    expect(compilerSrc).not.toContain('preserveAspectRatio="xMidYMid');

    // 3. Verify a real non-square compiled sheet (1200x796) is not horizontally letterboxed
    const pbPath = path.resolve(process.cwd(), 'public/sheets/nps-giant-orthocone-squid.pb');
    const pbBytes = new Uint8Array(fs.readFileSync(pbPath));
    const layer = await decodeSheetLayerBytes(pbBytes);
    expect(layer.width).toBe(1200);
    expect(layer.height).toBe(796);
    expect(layer.operations[0]?.action.case).toBe('contour');

    const contour = layer.operations[0].action.case === 'contour' ? layer.operations[0].action.value : null;
    expect(contour).not.toBeNull();
    let minX = Infinity;
    let maxX = -Infinity;
    let foundBubbleContainingFillSeed = false;
    // Recorded user fill tap inside the tiny top-left bubble on nps-giant-orthocone-squid
    const seedX = 0.3215 * layer.width;
    const seedY = 0.085 * layer.height;

    for (const packed of contour!.loops) {
      const pts = unpackContourLoop(packed, layer.width, layer.height);
      let lx0 = Infinity;
      let lx1 = -Infinity;
      let ly0 = Infinity;
      let ly1 = -Infinity;
      for (const p of pts) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.x < lx0) lx0 = p.x;
        if (p.x > lx1) lx1 = p.x;
        if (p.y < ly0) ly0 = p.y;
        if (p.y > ly1) ly1 = p.y;
      }
      if (
        lx1 - lx0 < 15 &&
        ly1 - ly0 < 15 &&
        seedX > lx0 &&
        seedX < lx1 &&
        seedY > ly0 &&
        seedY < ly1
      ) {
        foundBubbleContainingFillSeed = true;
      }
    }

    // With preserveAspectRatio="none", squid art spans ~[65, 1134]; letterboxed v4 shrank it to ~[77, 1122]
    expect(minX).toBeLessThan(70);
    expect(maxX).toBeGreaterThan(1128);
    expect(foundBubbleContainingFillSeed).toBe(true);
  });

  afterEach(() => {
    setSheetLayerWorkerFactoryForTests(null);
    clearLineArtMemoryCache();
  });

  it('computes canonical dimensions and renders flat-array contours cleanly onto Canvas2D', () => {
    expect(computeCanonicalSheetDimensions(1200, 796)).toEqual({ width: 1200, height: 796 });
    expect(computeCanonicalSheetDimensions(2400, 1200)).toEqual({ width: 1200, height: 600 });
    expect(computeCanonicalSheetDimensions(800, 1600)).toEqual({ width: 600, height: 1200 });

    const layer = vectorizeInkFieldToSheetLayer(new Float32Array(100), 10, 10);
    layer.width = 100;
    layer.height = 100;
    layer.operations = [
      createContourOperation(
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
        { smoothCurves: true },
      ),
    ];

    const calls: string[] = [];
    const mockCtx = {
      save: () => calls.push('save'),
      restore: () => calls.push('restore'),
      beginPath: () => calls.push('beginPath'),
      moveTo: () => calls.push('moveTo'),
      lineTo: () => calls.push('lineTo'),
      quadraticCurveTo: () => calls.push('quadraticCurveTo'),
      closePath: () => calls.push('closePath'),
      fill: (rule?: string) => calls.push(`fill:${rule ?? ''}`),
      globalCompositeOperation: 'source-over',
      globalAlpha: 1,
      fillStyle: '#000000',
    };

    renderSheetLayerToCanvas(layer, mockCtx as unknown as CanvasRenderingContext2D, 100, 100);
    expect(calls[0]).toBe('save');
    expect(calls.filter((c) => c === 'quadraticCurveTo')).toHaveLength(4);
    expect(calls).toContain('fill:evenodd');
    expect(calls[calls.length - 1]).toBe('restore');
  });

  it('offloads .pb SheetLayer rasterization to worker, transfers mask & bitmap, and lazily decodes baseSheet', async () => {
    const layer = vectorizeInkFieldToSheetLayer(new Float32Array(100), 10, 10);
    layer.width = 64;
    layer.height = 48;
    layer.sheetId = 'worker-test-sheet';
    layer.operations = [
      createContourOperation(
        [
          [
            { x: 8, y: 8 },
            { x: 56, y: 8 },
            { x: 56, y: 40 },
            { x: 8, y: 40 },
          ],
        ],
        64,
        48,
      ),
    ];

    const encoded = await encodeSheetLayerBytes(layer);
    const { pbBytes } = await decodeSheetLayerWithRawPbBytes(encoded);
    let workerInvocations = 0;
    let bitmapClosed = false;

    setSheetLayerWorkerFactoryForTests(() => {
      const fakeWorker = {
        onmessage: null as ((e: MessageEvent) => void) | null,
        onerror: null as ((e: Event) => void) | null,
        postMessage(req: { jobId: number; bytes: ArrayBuffer }) {
          workerInvocations += 1;
          const mask = new Uint8Array(64 * 48);
          mask[0] = 1;
          const pbCopy = new Uint8Array(pbBytes.byteLength);
          pbCopy.set(pbBytes);
          const fakeBitmap = {
            width: 64,
            height: 48,
            close() {
              bitmapClosed = true;
            },
          };
          queueMicrotask(() => {
            fakeWorker.onmessage?.({
              data: {
                type: 'done',
                jobId: req.jobId,
                width: 64,
                height: 48,
                bitmap: fakeBitmap,
                boundaryMask: mask.buffer,
                pbBytes: pbCopy.buffer,
              },
            } as MessageEvent);
          });
        },
        terminate() {},
      };
      return fakeWorker as unknown as Worker;
    });

    const directResult = await rasterizeSheetLayerOffMainThread(encoded);
    expect(directResult).not.toBeNull();
    expect(directResult!.width).toBe(64);
    expect(directResult!.height).toBe(48);
    expect(directResult!.boundaryMask[0]).toBe(1);
    directResult!.bitmap.close();
    expect(bitmapClosed).toBe(true);
    expect(workerInvocations).toBe(1);

    // Now test prepareLineArt with mocked document + fetch so it blits bitmap onto GPU canvas and lazily decodes baseSheet
    bitmapClosed = false;
    let drawImageCalls = 0;
    let requestedWillReadFrequently: boolean | undefined;
    const origDocument = globalThis.document;
    const origFetch = globalThis.fetch;
    try {
      (globalThis as unknown as { document: unknown }).document = {
        createElement: () => ({
          width: 0,
          height: 0,
          getContext: (_type: string, opts?: { willReadFrequently?: boolean }) => {
            requestedWillReadFrequently = opts?.willReadFrequently;
            return {
              drawImage: () => {
                drawImageCalls += 1;
              },
            };
          },
        }),
      };
      (globalThis as unknown as { fetch: unknown }).fetch = async () => ({
        ok: true,
        status: 200,
        arrayBuffer: async () => encoded.slice().buffer,
      });

      const prepared = await prepareLineArt('sheet:worker-test', {
        svgUrl: '/sheets/worker-test.pb',
      });
      expect(prepared.width).toBe(64);
      expect(prepared.height).toBe(48);
      expect(prepared.boundaryMask[0]).toBe(1);
      expect(drawImageCalls).toBe(1);
      expect(requestedWillReadFrequently).toBeUndefined();
      expect(bitmapClosed).toBe(true);
      expect(workerInvocations).toBe(2);

      // baseSheet is lazily decoded on first access and matches original layer
      const lazyBase = prepared.baseSheet;
      expect(lazyBase?.sheetId).toBe('worker-test-sheet');
      expect(lazyBase?.operations).toHaveLength(1);
    } finally {
      (globalThis as unknown as { document: unknown }).document = origDocument;
      (globalThis as unknown as { fetch: unknown }).fetch = origFetch;
    }
  });

  it('renders SheetOpenFlight with GPU transform scaling and backdrop veil', () => {
    const html = renderToStaticMarkup(
      createElement(SheetOpenFlight, {
        flight: {
          id: 1,
          rect: { left: 40, top: 80, width: 160, height: 160 },
          imageUrl: '/sheet-thumbs/alpaca.webp',
          aspectRatio: 1,
        },
        canvasReady: false,
        onComplete: () => {},
      }),
    );
    expect(html).toContain('sheet-open-flight-backdrop');
    expect(html).toContain('scale(');
    expect(html).toContain('translate3d(40px, 80px, 0)');
  });
});
