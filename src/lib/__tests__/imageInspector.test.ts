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

    // Also verify round-trip embed + inspect preserves CRC validity
    const srcPng = stripArtworkFromPng(
      new Uint8Array(fs.readFileSync(path.join(TESTDATA_DIR, 'stress-obsessive-fills-500.png'))),
    );
    const embedded = await embedArtworkInPng(srcPng, artwork);
    const embeddedReport = await inspectImageBytes(embedded, 'roundtrip.png', 'image/png');
    expect(embeddedReport.extractedArtwork?.summary.id).toBe('art-inspect-1');
    expect(embeddedReport.pngChunks.every((c) => c.crcValid)).toBe(true);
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
