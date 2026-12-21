import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { create, toBinary } from '@bufbuild/protobuf';
import {
  DrawingOperationSchema,
  SavedArtworkSchema,
  SheetLayerSchema,
  StrokeOperationSchema,
  StrokePointSchema,
  StrokeTool,
} from '../../gen/coloring/v1/artwork_pb';
import {
  formatAppRouteUrl,
  isNoIndexRoute,
  parseAppRoute,
  resolveNativeBackAction,
} from '../appRoutes';
import {
  buildFullInspectionReportJson,
  inspectImageBytes,
  serializeArtworkToJson,
} from '../imageInspector';
import { embedArtworkInPng, stripArtworkFromPng } from '../pngArtwork';

const TESTDATA_DIR = path.resolve(process.cwd(), 'testdata');

describe('imageInspector', () => {
  it('extracts PNG chunks, IHDR, byte breakdown, and zTXt protobuf artwork from a real testdata PNG', async () => {
    const pngBytes = new Uint8Array(
      fs.readFileSync(path.join(TESTDATA_DIR, 'stress-obsessive-fills-500.png')),
    );
    const report = await inspectImageBytes(pngBytes, 'stress-obsessive-fills-500.png', 'image/png');

    expect(report.detectedFormat).toBe('PNG');
    expect(report.ihdr).toBeDefined();
    expect(report.ihdr!.width).toBeGreaterThan(0);
    expect(report.ihdr!.height).toBeGreaterThan(0);
    expect(report.pngChunks.length).toBeGreaterThanOrEqual(4);
    expect(report.pngChunks.every((c) => c.crcValid)).toBe(true);
    expect(report.warnings).toEqual([]);

    expect(report.extractedArtwork).toBeDefined();
    expect(report.extractedArtwork!.sourceChunkType).toBe('zTXt');
    expect(report.extractedArtwork!.encoding).toBe('ztxt-pb2');
    expect(report.extractedArtwork!.isLegacyChunk).toBe(false);
    expect(report.extractedArtwork!.summary.fillCount).toBeGreaterThan(0);
    expect(report.byteBreakdown!.imageByteSize + report.byteBreakdown!.metadataByteSize).toBe(
      report.totalByteSize,
    );

    const json = serializeArtworkToJson(report.extractedArtwork!.hydratedArtwork);
    expect(JSON.parse(json).id).toBe(report.extractedArtwork!.summary.id);

    const fullReport = JSON.parse(buildFullInspectionReportJson(report));
    expect(fullReport.file.name).toBe('stress-obsessive-fills-500.png');
    expect(fullReport.extractedArtwork.encoding).toBe('ztxt-pb2');
  });

  it('extracts legacy tEXt artwork chunks and flags isLegacyChunk', async () => {
    const pngBytes = new Uint8Array(
      fs.readFileSync(path.join(TESTDATA_DIR, 'stress-legacy-text-chunk-1000-strokes.png')),
    );
    const report = await inspectImageBytes(
      pngBytes,
      'stress-legacy-text-chunk-1000-strokes.png',
      'image/png',
    );

    expect(report.detectedFormat).toBe('PNG');
    expect(report.extractedArtwork).toBeDefined();
    expect(report.extractedArtwork!.sourceChunkType).toBe('tEXt');
    expect(report.extractedArtwork!.isLegacyChunk).toBe(true);
    expect(report.extractedArtwork!.summary.strokeCount).toBeGreaterThan(0);
  });

  it('inspects a plain stripped PNG with zero embedded artwork', async () => {
    const srcPng = new Uint8Array(
      fs.readFileSync(path.join(TESTDATA_DIR, 'stress-obsessive-fills-500.png')),
    );
    const stripped = stripArtworkFromPng(srcPng);
    const report = await inspectImageBytes(stripped, 'plain.png', 'image/png');

    expect(report.detectedFormat).toBe('PNG');
    expect(report.extractedArtwork).toBeUndefined();
    expect(report.byteBreakdown!.metadataByteSize).toBe(0);
    expect(report.byteBreakdown!.imageByteSize).toBe(stripped.byteLength);
  });

  it('decodes standalone protobuf SavedArtwork and SheetLayer .pb files', async () => {
    const artwork = create(SavedArtworkSchema, {
      id: 'art-inspect-1',
      sheetId: 'squirrel',
      sheetTitle: 'Squirrel with Acorn',
      cursor: 1,
      operations: [
        create(DrawingOperationSchema, {
          action: {
            case: 'stroke',
            value: create(StrokeOperationSchema, {
              tool: StrokeTool.WATERCOLOR,
              color: '#38BDF8',
              size: 16,
              opacity: 0.8,
              points: [
                create(StrokePointSchema, { x: 0.1, y: 0.2 }),
                create(StrokePointSchema, { x: 0.4, y: 0.5 }),
              ],
            }),
          },
        }),
      ],
    });

    const artBytes = toBinary(SavedArtworkSchema, artwork);
    const artReport = await inspectImageBytes(artBytes, 'sample.pb');
    expect(artReport.detectedFormat).toBe('Protobuf (SavedArtwork)');
    expect(artReport.extractedArtwork?.summary.id).toBe('art-inspect-1');
    expect(artReport.extractedArtwork?.summary.brushBreakdown).toEqual([
      { tool: 'WATERCOLOR', count: 1 },
    ]);
    expect(artReport.extractedArtwork?.userOperations).toHaveLength(1);
    const userOp = artReport.extractedArtwork!.userOperations[0];
    expect(userOp.kind).toBe('stroke');
    expect(userOp.tool).toBe('WATERCOLOR');
    expect(userOp.color).toBe('#38BDF8');
    expect(userOp.pointCount).toBe(2);
    expect(userOp.active).toBe(true);
    expect(userOp.encodedByteSize).toBeGreaterThan(0);
    expect(userOp.bounds?.minX).toBeCloseTo(0.1, 5);
    expect(userOp.bounds?.minY).toBeCloseTo(0.2, 5);
    expect(userOp.bounds?.maxX).toBeCloseTo(0.4, 5);
    expect(userOp.bounds?.maxY).toBeCloseTo(0.5, 5);

    const layer = create(SheetLayerSchema, {
      width: 1000,
      height: 1000,
      operations: artwork.operations,
    });
    const layerBytes = toBinary(SheetLayerSchema, layer);
    const layerReport = await inspectImageBytes(layerBytes, 'sheet.pb');
    expect(layerReport.detectedFormat).toBe('Protobuf (SheetLayer)');
    expect(layerReport.standaloneSheetLayer?.width).toBe(1000);
    expect(layerReport.standaloneSheetLayer?.strokeCount).toBe(1);
    expect(layerReport.standaloneSheetLayer?.operations).toHaveLength(1);

    // Inspect a real compiled catalog base sheet (.pb) with flattened contour loops
    const catalogPbPath = path.resolve(process.cwd(), 'public', 'sheets', 'squirrel.pb');
    const catalogPbBytes = new Uint8Array(fs.readFileSync(catalogPbPath));
    const catalogReport = await inspectImageBytes(catalogPbBytes, 'squirrel.pb');
    expect(catalogReport.detectedFormat).toBe('Protobuf (SheetLayer)');
    expect(catalogReport.standaloneSheetLayer?.contourCount).toBeGreaterThan(1);
    expect(catalogReport.standaloneSheetLayer?.totalVertexCount).toBeGreaterThan(0);
    const firstContour = catalogReport.standaloneSheetLayer!.operations.find(
      (o) => o.kind === 'contour',
    );
    expect(firstContour).toBeDefined();
    expect(firstContour!.loopPoints!.length).toBeGreaterThan(0);
    expect(firstContour!.pathLength).toBeGreaterThan(0);

    // Also verify round-trip embed + inspect preserves CRC validity
    const srcPng = stripArtworkFromPng(
      new Uint8Array(fs.readFileSync(path.join(TESTDATA_DIR, 'stress-obsessive-fills-500.png'))),
    );
    const embedded = await embedArtworkInPng(srcPng, artwork);
    const embeddedReport = await inspectImageBytes(embedded, 'roundtrip.png', 'image/png');
    expect(embeddedReport.extractedArtwork?.summary.id).toBe('art-inspect-1');
    expect(embeddedReport.pngChunks.every((c) => c.crcValid)).toBe(true);
  });

  it('handles empty, truncated, corrupt CRC, corrupt CMS1 .pb, and malformed operations without crashing', async () => {
    // 1. Empty 0-byte file
    const emptyReport = await inspectImageBytes(new Uint8Array(0), 'empty.png', 'image/png');
    expect(emptyReport.totalByteSize).toBe(0);
    expect(emptyReport.warnings.some((w) => /empty/i.test(w))).toBe(true);

    // 2. Truncated PNG (keep signature + IHDR + cut mid-IDAT)
    const realPng = new Uint8Array(
      fs.readFileSync(path.join(TESTDATA_DIR, 'stress-obsessive-fills-500.png')),
    );
    const truncated = realPng.slice(0, 60);
    const truncReport = await inspectImageBytes(truncated, 'truncated.png', 'image/png');
    expect(truncReport.detectedFormat).toBe('PNG');
    expect(truncReport.ihdr).toBeDefined();
    expect(truncReport.truncatedChunk).toBe(true);
    expect(truncReport.warnings.some((w) => /truncated/i.test(w))).toBe(true);

    // 3. Corrupt CRC32 on IHDR chunk
    const badCrc = new Uint8Array(realPng);
    badCrc[32] ^= 0xff; // flip a byte in IHDR CRC
    const crcReport = await inspectImageBytes(badCrc, 'bad-crc.png', 'image/png');
    expect(crcReport.pngChunks[0].crcValid).toBe(false);
    expect(crcReport.warnings.some((w) => /CRC32/i.test(w))).toBe(true);

    // 4. Corrupt CMS1-framed .pb sheet
    const badCms1 = new Uint8Array([0x43, 0x4d, 0x53, 0x31, 0xde, 0xad, 0xbe, 0xef]);
    const cms1Report = await inspectImageBytes(badCms1, 'broken.pb');
    expect(cms1Report.detectedFormat).toBe('Protobuf (SheetLayer)');
    expect(cms1Report.warnings.some((w) => /corrupt CMS1/i.test(w))).toBe(true);

    // 5. Artwork with 0-point stroke, NaN coordinates, and cursor > operations.length
    const malformed = create(SavedArtworkSchema, {
      id: 'malformed-1',
      sheetId: 'squirrel',
      cursor: 99,
      operations: [
        create(DrawingOperationSchema, {
          id: 'empty-stroke',
          action: {
            case: 'stroke',
            value: create(StrokeOperationSchema, {
              tool: StrokeTool.PENCIL,
              color: '#000000',
              size: 10,
              opacity: 1,
              points: [],
            }),
          },
        }),
        create(DrawingOperationSchema, {
          id: 'nan-stroke',
          action: {
            case: 'stroke',
            value: create(StrokeOperationSchema, {
              tool: StrokeTool.PEN,
              color: '#FF0000',
              size: 5,
              opacity: 1,
              points: [create(StrokePointSchema, { x: Number.NaN, y: 0.5 })],
            }),
          },
        }),
      ],
    });
    const malformedReport = await inspectImageBytes(
      toBinary(SavedArtworkSchema, malformed),
      'malformed.pb',
    );
    expect(malformedReport.extractedArtwork?.userOperations).toHaveLength(2);
    expect(malformedReport.extractedArtwork?.userOperations[0].corruptError).toContain('0 points');
    expect(malformedReport.extractedArtwork?.userOperations[1].corruptError).toContain('NaN');
    expect(malformedReport.warnings.some((w) => /cursor/i.test(w))).toBe(true);
    expect(malformedReport.warnings.some((w) => /missing or corrupt/i.test(w))).toBe(true);
  });

  it('routes /inspector as noindex and resolves native back action', () => {
    const route = parseAppRoute('/inspector');
    expect(route).toEqual({ view: 'inspector' });
    expect(formatAppRouteUrl(route)).toBe('/inspector');
    expect(isNoIndexRoute(route)).toBe(true);

    expect(
      resolveNativeBackAction({
        hasPendingConfirm: false,
        hasImportStudio: false,
        devLabOpen: false,
        inspectorOpen: true,
        settingsOpen: false,
        betaOpen: false,
        aboutOpen: false,
        guideOpen: false,
        galleryOpen: false,
        isReplaying: false,
        hasOpenPopoverOrPanel: false,
      }),
    ).toBe('close-inspector');
  });
});
