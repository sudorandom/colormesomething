import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { create } from '@bufbuild/protobuf';
import {
  CompletionStatus,
  PackedStrokePointsSchema,
  SavedArtworkSchema,
  SaveMetadataSchema,
  StrokeOperationSchema,
  StrokePointSchema,
  StrokeTool,
  type DrawingOperation,
} from '../../gen/coloring/v1/artwork_pb';
import {
  ArtworkEngine,
  CHECKPOINT_INTERVAL,
  computeFilmstripSampleSteps,
  computePersistedSnapshotTargetStep,
  MAX_CHECKPOINTS,
  MAX_NEAR_CHECKPOINTS,
  MAX_RECENT_SNAPSHOTS,
  NEAR_CHECKPOINT_INTERVAL,
  PERSISTED_SNAPSHOT_OFFSET,
  renderArtworkPreviewCanvasAsync,
} from '../artworkEngine';
import {
  computeRegionClipMask,
  getStrokeCompositeOperation,
  MARKER_MULTIPLY_MAX_OPACITY,
  resolveReplayBoundaryEdgeSeed,
} from '../artworkOpPrimitives';
import {
  classifySnapshotTier,
  packWorkerOperations,
  shouldCaptureBaseSnapshot,
  shouldCaptureCoarseCheckpoint,
  shouldCaptureNearCheckpoint,
  shouldCaptureTailSnapshot,
  shouldUseAsyncRender,
  unpackWorkerStrokePoints,
} from '../artworkRenderWorkerProtocol';
import {
  buildAutoPaletteSwatches,
  COLOR_PICKER_GRID,
  colorDistance,
  discToSv,
  getHarmoniesForColor,
  hexToHsl,
  hexToHsv,
  hexToRgb,
  hslToHex,
  hsvToHex,
  hueToRingPoint,
  normalizeHex,
  parseColorPickerPrefs,
  rgbToHex,
  ringPointToHue,
  suggestComplementaryColors,
  svToDisc,
} from '../color';
import { formatAppRouteUrl, parseAppRoute, resolveNativeBackAction } from '../appRoutes';
import {
  ANDROID_BETA_URL,
  detectVisitorMobilePlatform,
  IOS_BETA_URL,
} from '../betaLinks';
import { AboutView } from '../../components/AboutView';
import { AppOverflowMenu } from '../../components/AppOverflowMenu';
import { BetaInstallView } from '../../components/BetaInstallView';
import { CanvasInfoDetails } from '../../components/CanvasInfoDetails';
import { GuideView } from '../../components/GuideView';
import {
  clearRenderCacheMemoryForTests,
  computeLineArtSourceFingerprint,
  computePaintSnapshotFingerprint,
  deletePaintSnapshot,
  packBinaryMask,
  readBasePaintSnapshot,
  readPaintSnapshot,
  RENDER_CACHE_DB_NAME,
  resetRenderCacheDb,
  unpackBinaryMask,
  writePaintSnapshot,
} from '../renderCache';
import { formatAppVersionDisplay } from '../appVersion';
import { groupSheetCredits } from '../sheetCredits';
import {
  ACTIVE_SHEET_MIN_OPS,
  resetReportedActiveSheetsForTests,
  trackActiveSheetUsage,
} from '../analytics';
import {
  advancePinchRotation,
  canvasToStagePoint,
  computePinchRotateView,
  computeZoomAdaptiveRotationThresholds,
  createPinchRotationState,
  PINCH_ROTATION_MIN_DIST_PX,
  rotateViewAroundPivot,
  snapCardinalAngle,
  stageToCanvasPoint,
} from '../canvasTransform';
import {
  computeDynamicFloodFill,
  computeFloodFillRegion,
  computeRedundantFillSkipMask,
  getBoundaryCellLabels,
} from '../floodFill';
import {
  ALL_APP_IMPORT_ACCEPT,
  decodePsdToCanvas,
  detectImportFormat,
  extractArtArchivePreviewBlob,
  formatPdfPageSheetTitle,
  inferRasterMimeFromBytes,
  isArtArchiveFile,
  isHeicBytes,
  isImportableArtOrDocumentFile,
  isPdfBytes,
  isPsdBytes,
  raceWithTimeoutAndAbort,
  readBlobBytes,
  TEMPLATE_IMPORT_ACCEPT,
} from '../importFormats';
import {
  applyTraceGuideStrokeDelta,
  computeTraceGuideSdf,
  convertColoredSvgToLineArt,
  despeckleLineArtMask,
  extractPaletteFromSvg,
  hollowThickDarkRegions,
  isShadedOrColoredRaster,
  prepareSvgForImageLoad,
  resolveLineArtCacheSpec,
} from '../lineArt';
import { parseSvgAspectRatio, SVG_LINE_ART_VERSION } from '../svgLineArt';
import {
  formatAppError,
  reportAppError,
  resetErrorReporterForTests,
  shouldIgnoreAppError,
  subscribeAppErrors,
  type AppErrorReport,
} from '../errorReporter';
import { clearAllWebAppData, WEB_INDEXED_DB_NAMES, WEB_OPFS_DIR_NAME } from '../webDataReset';
import {
  crc32,
  decodeEmbeddedArtworkText,
  embedArtworkInPng,
  estimateEmbeddedChunkBytesFromText,
  extractArtworkFromPng,
  hasLegacyArtworkChunk,
  inspectPngSizeBreakdown,
  isPngBytes,
  measureCompressedArtworkMetadataBytes,
  PNG_ARTWORK_KEYWORD,
  PNG_SIGNATURE,
  stripArtworkFromPng,
  uint8ArrayToBase64,
  upgradeLegacyPngBytes,
} from '../pngArtwork';
import { computeAnchoredPopoverPosition } from '../popoverPosition';
import { buildStrokeSvgElement, exportArtworkToSvg } from '../svgExport';
import {
  compactArtworkForStorage,
  hydrateArtworkFromStorage,
  packStrokePoints,
  simplifyStrokePoints,
  unpackStrokePoints,
} from '../strokeCompression';
import {
  buildCanonicalPngFilename,
  bumpArtworkDeleteEpoch,
  clearKnownPngFilenameIndex,
  copyPreviousStorageFolderPngs,
  deleteStoredPngById,
  didLastNativeListFail,
  disambiguateDuplicateArtworkIds,
  getArtworkDeleteEpoch,
  getLastPendingCloudDownloads,
  getNativeStorageLocation,
  listStoredPngArtworks,
  normalizeNativeStorageLocation,
  pickNativeStorageFolder,
  resetNativeStorageFolder,
  resetPngStoreCachesForTests,
  withArtworkPngLock,
  writeStoredPngArtwork,
} from '../pngStore';
import { createZipArchive, extractZipArchive, isZipBytes } from '../zipArchive';
import { resolveTheme } from '../theme';
import {
  clearSheetThumbCacheForTests,
  getCachedSheetThumbSrc,
  MAX_RASTER_THUMB_CACHE,
  resolvePrecomputedSheetThumbUrl,
  setCachedSheetThumbSrc,
  ThumbLoadScheduler,
} from '../sheetThumbCache';
import { recordCategoryUsage, sortCategoriesByRecency } from '../categoryOrder';
import {
  buildProtoToolState,
  colorLineModeToFlags,
  DEFAULT_TOOL_OPACITIES,
  DEFAULT_TOOL_SIZES,
  deleteStoredStudioToolState,
  getStudioPrefsKey,
  isProtoToolStateEqual,
  parseProtoToolState,
  pickFreshestToolState,
  pickFreshestTraceMode,
  readStoredStudioToolState,
  resolveColorLineMode,
  resolveRestoredToolAndColor,
  writeStoredStudioToolState,
} from '../studioPrefs';
import {
  BRUSH_VOLUME_SCALE,
  computeColorSelectPitchHz,
  computeQuickShapeTickAcoustic,
  computeStrokeAcousticTargets,
  InstrumentSoundEngine,
  instrumentSound,
  strokeToolToSoundInstrument,
  TOOL_SELECT_SOUND_PROFILES,
} from '../soundEffects';
import {
  COLLAGE_MAX_WIDTH_PX,
  COLLAGE_MIN_WIDTH_PX,
  computeCollagePagePose,
  computeFridgeCollageLayout,
  computeTrimmedArtworkRect,
  computeVirtualGridWindow,
  GalleryModal,
  isTouchPeekMoveCancelled,
} from '../../components/GalleryModal';
import { SheetInfoPopover } from '../../components/SheetInfoPopover';
import {
  anchorFromDragCenter,
  computeClampedDockRect,
  computeCrossOrientationPressure,
  computePopoverStyleForDock,
  computePopoverStyleForPoint,
  detectDockEdgeForDrag,
  detectDockEdgeForPoint,
  DOCK_EDGE_FLIP_PRESSURE_PX,
  DOCK_FLIP_COOLDOWN_MS,
  DOCK_FLIP_ESCAPE_PX,
  isPointerInOppositeAxisZone,
} from '../dockLayout';
import {
  clearArtworkOpenedRecordsForTests,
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
  deflateBytes,
  deleteArtworkOpenedRecord,
  encodeArchive,
  encodeArchiveGzippedJson,
  encodeArchiveJson,
  encodeArtwork,
  encodeArtworkGzippedJson,
  encodeArtworkJson,
  extractArtworkUsedColors,
  isGzipBytes,
  isJournalNewerThanPng,
  listArtworks,
  MAX_ARTWORK_TITLE_LENGTH,
  mergeStoredPngsAndJournal,
  normalizeArtworkTitle,
  normalizeBlankArtworkTitle,
  recordArtworkOpened,
  sortSavedArtworks,
  stampArtworkRead,
  stampArtworkWrite,
  needsBaseSvgBackfill,
  withEmbeddedBaseSvg,
} from '../storage';
import {
  advanceInkSpeed,
  computeCrayonTileAlpha,
  computeInkNibOffset,
  computeInkSpeedScale,
  computeStraightLineEndpoint,
  CRAYON_TIER_SPECS,
  createSeededRng,
  getStrokePreviewDiameterPx,
  INK_DEFAULT_SPEED,
  INK_NIB_ANGLE,
  renderStrokeToScratch,
  resolveNibAngle,
  sampleCrayonPaperTooth,
  samplePaperTooth,
  shouldSnapStrokeToLine,
  stabilizeStrokePoint,
} from '../strokeRenderer';
import { buildQuickShapeStrokePoints, recognizeQuickShape } from '../quickShape';
import {
  BLANK_SHEET,
  BLANK_SHEET_ID,
  CATEGORY_ORDERED_SHEETS,
  COLORING_SHEETS,
  FEATURED_ALL_IDS_BY_CATEGORY,
  getDefaultPaletteForSheet,
  getSheetById,
  INCLUDE_POKEMON,
  isBlankSheetId,
  SHEET_CATEGORIES,
} from '../../types/sheets';
import {
  appendTemplatesToCustomCategory,
  buildCustomTemplateTitle,
  buildTemplateSheetsFromFiles,
  CUSTOM_TEMPLATES_CATEGORY_ID,
  CUSTOM_TEMPLATES_CATEGORY_LABEL,
  formatTemplateImportProgressLabel,
  humanizeFilename,
  inferTcgCardCropPreset,
  isImportableTemplateImageFile,
  mergeStreamedBatchIntoCustomCategory,
  parsePackSourceUrl,
  removeSheetFromCustomCategory,
  resolveEditableTemplateTargetCategory,
  shouldDropCreateTemplate,
  updateSheetInCustomCategory,
  upsertCustomTemplateInCategories,
} from '../customPacks';
import {
  extractFileFromClipboardData,
  extractFilesFromTransferData,
  extractImageUrlFromTransfer,
  fileFromImageDataUrl,
  fileFromNativeDropPayload,
  isLikelyImportableDrag,
  resolveImportedSheetTitle,
} from '../clipboardImport';
import {
  reinforceThinBinaryStrokes,
  vectorizeBinaryMaskToSvg,
  vectorizeBwRgbaToSvg,
} from '../vectorizeLineArt';
import { extractPerceptualLineArtMask } from '../photoLineArt';
import {
  isImportAbortError,
  setLineArtWorkerFactoryForTests,
  vectorizeRasterOffMainThread,
} from '../lineArtVectorizeWorkerClient';
import {
  canStartHoldEyedropper,
  computePenTiltAndAzimuth,
  computeRangeValueFromClientX,
  HOLD_EYEDROPPER_MAX_TRAVEL_PX,
  HOLD_EYEDROPPER_MOVE_TOL_PX,
  HOLD_EYEDROPPER_MS,
  isPalmLikeTouch,
  isWithinHoldEyedropperTolerance,
  mapPenPressure,
  PALM_CONTACT_PX,
  PEN_LOCKOUT_MS,
  RELAXED_PALM_CONTACT_PX,
  resolveNativePencilAction,
  shouldDismissPopoversOnOutsidePointerDown,
  shouldDropCanvasTouch,
  shouldIgnoreControlTouch,
  shouldSuppressCanvasTouch,
  shouldTakeControlPointer,
} from '../pencilInteraction';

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
    const sleighDefaults = getDefaultPaletteForSheet('christmas-sleigh');
    expect(sleighDefaults).toHaveLength(6);
    expect(sleighDefaults[0]).toBe('#D62828');

    const pumpkinDefaults = getDefaultPaletteForSheet('holiday-halloween-pumpkin');
    expect(pumpkinDefaults).toHaveLength(6);
    expect(pumpkinDefaults[0]).toBe('#F77F00');

    const customPalette = ['#00A0CF', '#D2ECFA', '#FF99C8', '#2B2D42'];
    const base = createNewArtwork({
      sheetId: 'christmas-sleigh',
      sheetTitle: "Santa's Sleigh & Reindeer",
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
  it('round-trips Ink Pen strokes in binary protobuf and ProtoJSON', () => {
    const base = createNewArtwork({
      sheetId: 'squirrel',
      sheetTitle: 'Squirrel with Acorn',
    });
    const inkStroke = createStrokeOp({
      tool: StrokeTool.PEN,
      color: '#1C1C1E',
      opacity: 0.95,
      size: 0.022,
      seed: 314,
      points: [
        { x: 0.2, y: 0.25, pressure: 0.35, tilt: 0.1, dtMs: 0 },
        { x: 0.32, y: 0.45, pressure: 0.9, tilt: 0.2, dtMs: 42 },
      ],
    });
    const saved = create(SavedArtworkSchema, {
      ...base,
      operations: [inkStroke],
      cursor: 1,
    });

    const decodedBin = decodeArtwork(encodeArtwork(saved));
    expect(decodedBin.operations[0].action.case).toBe('stroke');
    if (decodedBin.operations[0].action.case === 'stroke') {
      expect(decodedBin.operations[0].action.value.tool).toBe(StrokeTool.PEN);
      expect(decodedBin.operations[0].action.value.points[1].dtMs).toBeCloseTo(42, 4);
    }

    const json = encodeArtworkJson(saved);
    expect(json).toContain('"STROKE_TOOL_PEN"');
    const decodedJson = decodeArtworkJson(json);
    expect(decodedJson.operations[0].action.case).toBe('stroke');
    if (decodedJson.operations[0].action.case === 'stroke') {
      expect(decodedJson.operations[0].action.value.tool).toBe(StrokeTool.PEN);
    }
  });

  it('tracks debugging metadata (creator, writer, reader versions, saveCount, seenVersions, archive version)', () => {
    const fresh = createNewArtwork({
      sheetId: 'squirrel',
      sheetTitle: 'Squirrel with Acorn',
    });
    expect(fresh.metadata).toBeDefined();
    expect(fresh.metadata!.createdByVersion.length).toBeGreaterThan(0);
    expect(fresh.metadata!.saveCount).toBe(0);

    const written = stampArtworkWrite(fresh, {
      version: 'v1.2.0',
      platform: 'iPadOS / Safari (1024x1366 @2x)',
    });
    expect(written.metadata!.lastWrittenByVersion).toBe('v1.2.0');
    expect(written.metadata!.saveCount).toBe(1);
    expect(written.metadata!.lastWrittenPlatform).toBe('iPadOS / Safari (1024x1366 @2x)');

    const readLater = stampArtworkRead(written, { version: 'abc1234', nowMs: 1700000000000 });
    expect(readLater.metadata!.lastReadByVersion).toBe('abc1234');
    expect(readLater.metadata!.lastReadAtMs).toBe(1700000000000n);
    // Reading must preserve lastWrittenByVersion, saveCount, and updatedAtMs
    expect(readLater.metadata!.lastWrittenByVersion).toBe('v1.2.0');
    expect(readLater.metadata!.saveCount).toBe(1);
    expect(readLater.updatedAtMs).toBe(written.updatedAtMs);
    expect(readLater.metadata!.seenVersions).toContain('v1.2.0');
    expect(readLater.metadata!.seenVersions).toContain('abc1234');

    // Round-trips cleanly through binary protobuf and ProtoJSON
    const decodedBin = decodeArtwork(encodeArtwork(readLater));
    expect(decodedBin.metadata?.lastReadByVersion).toBe('abc1234');
    expect(decodedBin.metadata?.lastWrittenByVersion).toBe('v1.2.0');
    expect(decodedBin.metadata?.saveCount).toBe(1);

    const archiveJson = encodeArchiveJson([readLater]);
    expect(archiveJson).toContain('"exportedByVersion"');
    expect(archiveJson).toContain('"lastReadByVersion": "abc1234"');
  });

  it('embeds the base sheet SVG in protobuf when not in tracing mode and skips it for trace or blank pages', () => {
    const sampleSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="30"/></svg>';
    const coloringArt = createNewArtwork({
      sheetId: 'christmas-hot-cocoa',
      sheetTitle: 'Christmas Hot Cocoa & Cookies',
      traceMode: false,
    });
    expect(needsBaseSvgBackfill(coloringArt)).toBe(true);
    const embedded = withEmbeddedBaseSvg(coloringArt, sampleSvg);
    expect(needsBaseSvgBackfill(embedded)).toBe(false);
    expect(withEmbeddedBaseSvg(embedded, '<svg/>')).toBe(embedded);
    const roundTripped = decodeArtwork(encodeArtwork(embedded));
    expect(roundTripped.customSheetSvg).toBe(sampleSvg);

    const traceArt = createNewArtwork({
      sheetId: 'christmas-hot-cocoa',
      sheetTitle: 'Christmas Hot Cocoa & Cookies',
      traceMode: true,
    });
    expect(needsBaseSvgBackfill(traceArt)).toBe(false);
    expect(withEmbeddedBaseSvg(traceArt, sampleSvg).customSheetSvg).toBe('');

    const blankArt = createNewArtwork({
      sheetId: BLANK_SHEET_ID,
      sheetTitle: 'Blank Page',
      traceMode: false,
    });
    expect(needsBaseSvgBackfill(blankArt)).toBe(false);
    expect(withEmbeddedBaseSvg(blankArt, sampleSvg).customSheetSvg).toBe('');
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

  it('respects both printed sheet outlines and hand-drawn strokes in Color mode without painting over strokes', () => {
    // 12x12 canvas with a printed black box at x/y in [2..9] and a hand-drawn vertical line at x=5
    const w = 12;
    const h = 12;
    const boundaryMask = new Uint8Array(w * h);
    for (let y = 2; y <= 9; y++) {
      for (let x = 2; x <= 9; x++) {
        if (x === 2 || x === 9 || y === 2 || y === 9) {
          boundaryMask[y * w + x] = 1;
        }
      }
    }

    const rgba = new Uint8ClampedArray(w * h * 4);
    const setPx = (x: number, y: number, r: number, g: number, b: number, a: number) => {
      const o = (y * w + x) * 4;
      rgba[o] = r;
      rgba[o + 1] = g;
      rgba[o + 2] = b;
      rgba[o + 3] = a;
    };
    // Hand-drawn vertical charcoal divider at x = 5 inside the box (y in [3..8])
    for (let y = 3; y <= 8; y++) {
      setPx(5, y, 28, 28, 30, 255);
    }

    // Tapping directly on a printed outline returns null
    expect(computeDynamicFloodFill(rgba, w, h, 2, 5, '#F25C54', 48, boundaryMask)).toBeNull();

    // Tapping left half (3, 5) fills only x in [3..4], y in [3..8] (12 interior pixels),
    // stops at BOTH printed outline (x=2) AND drawn line (x=5), slips under drawn line via destination-over
    const leftFill = computeDynamicFloodFill(rgba, w, h, 3, 5, '#F25C54', 48, boundaryMask);
    expect(leftFill).not.toBeNull();
    expect(leftFill!.compositeMode).toBe('destination-over');
    expect(leftFill!.pixelCount).toBe(12);

    // Must dilate 1px into printed outline at (2, 5)
    const printedEdge = ((5 - leftFill!.minY) * leftFill!.boxWidth + (2 - leftFill!.minX)) * 4;
    expect(leftFill!.data[printedEdge + 3]).toBe(255);

    // Must NOT leak into the right half (x=6, y=5) across the drawn divider
    if (6 >= leftFill!.minX && 6 < leftFill!.minX + leftFill!.boxWidth) {
      const rightSide = ((5 - leftFill!.minY) * leftFill!.boxWidth + (6 - leftFill!.minX)) * 4;
      expect(leftFill!.data[rightSide + 3]).toBe(0);
    }

    // Now simulate that left half painted Coral, then recolor it Teal:
    // must still stop at the drawn divider (x=5) and dilate 1px into printed outline (x=2)
    for (let y = 3; y <= 8; y++) {
      for (let x = 3; x <= 4; x++) {
        setPx(x, y, 0xf2, 0x5c, 0x54, 255);
      }
    }
    const recolor = computeDynamicFloodFill(rgba, w, h, 3, 5, '#1CA89E', 48, boundaryMask);
    expect(recolor).not.toBeNull();
    expect(recolor!.compositeMode).toBe('source-over');
    expect(recolor!.pixelCount).toBe(12);
    // Printed outline pixel (2, 5) gets 1px under-bleed even on recolor so old Coral doesn't fringe
    const recolorPrintedEdge = ((5 - recolor!.minY) * recolor!.boxWidth + (2 - recolor!.minX)) * 4;
    expect(recolor!.data[recolorPrintedEdge + 3]).toBe(255);
    // Drawn divider pixel (5, 5) is NOT overwritten by source-over recolor
    if (5 >= recolor!.minX && 5 < recolor!.minX + recolor!.boxWidth) {
      const dividerIdx = ((5 - recolor!.minY) * recolor!.boxWidth + (5 - recolor!.minX)) * 4;
      expect(recolor!.data[dividerIdx + 3]).toBe(0);
    }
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

  it('maps Color Disc SV coordinates bijectively inside the unit circle and aligns hue ring angles', () => {
    // Pure white (0, 100), pure vivid hue (100, 100), and black (0..100, 0) stay on the unit disc rim
    const white = svToDisc(0, 100);
    expect(white.u).toBeLessThan(0);
    expect(white.v).toBeLessThan(0);
    expect(Math.hypot(white.u, white.v)).toBeCloseTo(1, 5);

    const vivid = svToDisc(100, 100);
    expect(vivid.u).toBeGreaterThan(0);
    expect(vivid.v).toBeLessThan(0);
    expect(Math.hypot(vivid.u, vivid.v)).toBeCloseTo(1, 5);

    const black = svToDisc(50, 0);
    expect(black.v).toBeCloseTo(1, 5);

    // Round-trip across interior and boundary SV pairs
    for (const [s, v] of [
      [0, 100],
      [100, 100],
      [0, 0],
      [100, 0],
      [50, 50],
      [25, 80],
      [85, 35],
      [10, 95],
    ]) {
      const pt = svToDisc(s, v);
      expect(Math.hypot(pt.u, pt.v)).toBeLessThanOrEqual(1 + 1e-6);
      const back = discToSv(pt.u, pt.v);
      expect(back.s).toBeCloseTo(s, 3);
      expect(back.v).toBeCloseTo(v, 3);
    }

    // Out-of-disc drags clamp cleanly onto the unit rim
    const clamped = discToSv(3, -3);
    expect(clamped.s).toBeCloseTo(100, 3);
    expect(clamped.v).toBeCloseTo(100, 3);

    // Hue ring puts 0 deg (red) at 12 o'clock and rotates clockwise
    const top = hueToRingPoint(0, 100);
    expect(top.x).toBeCloseTo(0, 5);
    expect(top.y).toBeCloseTo(-100, 5);
    expect(ringPointToHue(top.x, top.y)).toBeCloseTo(0, 4);

    const right = hueToRingPoint(90, 100);
    expect(right.x).toBeCloseTo(100, 5);
    expect(right.y).toBeCloseTo(0, 5);
    expect(ringPointToHue(right.x, right.y)).toBeCloseTo(90, 4);

    const left = hueToRingPoint(270, 100);
    expect(left.x).toBeCloseTo(-100, 5);
    expect(left.y).toBeCloseTo(0, 5);
    expect(ringPointToHue(left.x, left.y)).toBeCloseTo(270, 4);
  });

  it('builds deduplicated auto-populated swatches prioritized by recent, picture, and sheet colors', () => {
    const swatches = buildAutoPaletteSwatches(
      ['#ff0000', '#00ff00'],
      ['#FF0000', '#112233', '#445566'],
      ['#00FF00', '#778899'],
      12,
    );
    expect(swatches).toEqual(['#FF0000', '#00FF00', '#778899', '#112233', '#445566']);

    const capped = buildAutoPaletteSwatches(
      ['#111111', '#222222'],
      ['#333333', '#444444', '#555555', '#666666'],
      ['#777777'],
      4,
    );
    expect(capped).toEqual(['#111111', '#222222', '#777777', '#333333']);
  });

  it('produces identical sequences from createSeededRng for deterministic crayon replay', () => {
    const r1 = createSeededRng(98765);
    const r2 = createSeededRng(98765);
    const seq1 = Array.from({ length: 10 }, () => r1());
    const seq2 = Array.from({ length: 10 }, () => r2());
    expect(seq1).toEqual(seq2);
  });

  it('computes calligraphic ink nib offsets with thick downstrokes and thin hairlines', () => {
    const nibAngle = -0.63;
    const major = 10;
    const minor = 3.4;

    // Moving parallel to the nib angle produces a thin hairline
    const parallel = computeInkNibOffset(Math.cos(nibAngle), Math.sin(nibAngle), major, minor);
    expect(Math.hypot(parallel.x, parallel.y)).toBeCloseTo(minor, 4);

    // Moving perpendicular to the nib angle produces the full broad downstroke
    const perp = computeInkNibOffset(-Math.sin(nibAngle), Math.cos(nibAngle), major, minor);
    expect(Math.hypot(perp.x, perp.y)).toBeCloseTo(major, 4);
    expect(Math.hypot(perp.x, perp.y)).toBeGreaterThan(Math.hypot(parallel.x, parallel.y) * 2.5);
  });

  it('gives Marker a steady round tip, Ink Pen a finer nib, and Pencil tight paper tooth plus tilt shading', () => {
    const markerLow = getStrokePreviewDiameterPx(0.02, 1000, StrokeTool.MARKER, 0.2, 0);
    const markerHigh = getStrokePreviewDiameterPx(0.02, 1000, StrokeTool.MARKER, 0.9, 0);
    expect(markerHigh).toBeGreaterThan(markerLow);
    expect(markerLow).toBeGreaterThan(14);

    // Ink pen stays noticeably finer than Marker at the same brush size
    const penDiam = getStrokePreviewDiameterPx(0.02, 1000, StrokeTool.PEN, 0.65, 0);
    const markerDiam = getStrokePreviewDiameterPx(0.02, 1000, StrokeTool.MARKER, 0.65, 0);
    expect(penDiam).toBeLessThan(markerDiam * 0.65);

    // Pencil paper tooth is deterministic at the same canvas coordinate and varies across paper
    const toothA = samplePaperTooth(123.4, 567.8);
    expect(toothA).toBe(samplePaperTooth(123.4, 567.8));
    expect(toothA).toBeGreaterThanOrEqual(0);
    expect(toothA).toBeLessThanOrEqual(1);
    const samples = new Set(Array.from({ length: 20 }, (_, i) => samplePaperTooth(i * 7.3, i * 11.1)));
    expect(samples.size).toBeGreaterThan(10);

    // Crayon cold-press paper tooth is deterministic, tileable (256px), and smoothly varied in [0, 1]
    const crayonA = sampleCrayonPaperTooth(123.4, 567.8);
    expect(crayonA).toBe(sampleCrayonPaperTooth(123.4, 567.8));
    expect(crayonA).toBe(sampleCrayonPaperTooth(123.4 + 256, 567.8 + 256));
    expect(crayonA).toBeGreaterThanOrEqual(0);
    expect(crayonA).toBeLessThanOrEqual(1);
    const crayonSamples = new Set(
      Array.from({ length: 24 }, (_, i) => Math.round(sampleCrayonPaperTooth(i * 9.7, i * 13.3) * 1000)),
    );
    expect(crayonSamples.size).toBeGreaterThan(12);

    // Tilting Pencil widens it substantially for side shading
    const uprightPencil = getStrokePreviewDiameterPx(0.02, 1000, StrokeTool.PENCIL, 0.5, 0);
    const tiltedPencil = getStrokePreviewDiameterPx(0.02, 1000, StrokeTool.PENCIL, 0.5, 0.8);
    expect(tiltedPencil).toBeGreaterThan(uprightPencil * 2.2);
  });

  it('makes ink pen thicker when moving slowly and thinner when moving quickly', () => {
    const slowScale = computeInkSpeedScale(0.04);
    const baseScale = computeInkSpeedScale(INK_DEFAULT_SPEED);
    const fastScale = computeInkSpeedScale(2.5);

    expect(slowScale).toBeGreaterThan(baseScale * 1.4);
    expect(baseScale).toBeCloseTo(1, 3);
    expect(fastScale).toBeLessThan(baseScale * 0.55);

    const p0 = { x: 0.2, y: 0.2, pressure: 0.65, tilt: 0, dtMs: 0 };
    const slowPt = { x: 0.205, y: 0.2, pressure: 0.65, tilt: 0, dtMs: 120 };
    const fastPt = { x: 0.32, y: 0.2, pressure: 0.65, tilt: 0, dtMs: 16 };
    const legacyPt = { x: 0.25, y: 0.2, pressure: 0.65, tilt: 0, dtMs: 0 };

    const afterSlow = advanceInkSpeed(INK_DEFAULT_SPEED, p0, slowPt);
    const afterFast = advanceInkSpeed(INK_DEFAULT_SPEED, p0, fastPt);
    const afterLegacy = advanceInkSpeed(INK_DEFAULT_SPEED, p0, legacyPt);

    expect(afterSlow).toBeLessThan(INK_DEFAULT_SPEED);
    expect(afterFast).toBeGreaterThan(INK_DEFAULT_SPEED);
    expect(afterLegacy).toBe(INK_DEFAULT_SPEED);
    expect(computeInkSpeedScale(afterSlow)).toBeGreaterThan(computeInkSpeedScale(afterFast));
  });

  it('maps canvas coordinates accurately under arbitrary rotation and keeps 2-finger pinch pivot locked', () => {
    const view = { x: 140, y: 95, scale: 1.45, rotation: 0.64 };
    const stagePt = canvasToStagePoint(312, 488, view);
    const back = stageToCanvasPoint(stagePt.sx, stagePt.sy, view);
    expect(back.px).toBeCloseTo(312, 5);
    expect(back.py).toBeCloseTo(488, 5);

    // Combined 2-finger pinch + rotate + pan keeps the exact canvas point locked under the midpoint
    const startMidX = 420;
    const startMidY = 310;
    const beforeCanvas = stageToCanvasPoint(startMidX, startMidY, view);
    const nextView = computePinchRotateView({
      startView: view,
      startDist: 160,
      startMidX,
      startMidY,
      currDist: 240,
      currMidX: 485,
      currMidY: 365,
      nextRotation: 1.25,
      minScale: 0.2,
      maxScale: 6,
    });
    const afterCanvas = stageToCanvasPoint(485, 365, nextView);
    expect(afterCanvas.px).toBeCloseTo(beforeCanvas.px, 4);
    expect(afterCanvas.py).toBeCloseTo(beforeCanvas.py, 4);

    // Pinch rotation guardrails: tight pinch crossing, 180-deg flip spikes, and mild wrist twist at fit zoom stay upright
    const state = createPinchRotationState(0, 0, 140);
    // 6 deg natural wrist drift while zooming at fit-to-screen stays locked at 0
    expect(advancePinchRotation(state, (6 * Math.PI) / 180, 120, 1)).toBe(0);
    // Tight pinch (< 48px) crossing over by 180 deg never flips upside down
    expect(advancePinchRotation(state, Math.PI, PINCH_ROTATION_MIN_DIST_PX - 12, 1)).toBe(0);
    expect(advancePinchRotation(state, Math.PI, 120, 1)).toBe(0);
    // Sudden single-frame 180 deg angle jump (e.g. swapped finger vector) is rejected
    expect(advancePinchRotation(state, 0, 120, 1)).toBe(0);
    // Intentional smooth rotation past 8 deg unlocks cleanly without jumping
    // (+6 deg prior drift + 40 deg smooth twist = 46 deg accumulated, minus 8 deg deadzone = 38 deg)
    let rot = 0;
    for (let deg = 5; deg <= 40; deg += 5) {
      rot = advancePinchRotation(state, (deg * Math.PI) / 180, 140, 1);
    }
    expect(rot).toBeCloseTo((38 * Math.PI) / 180, 4);

    // Zoomed-in rotation (>= 1.8x fit): zero upright deadzone and zero magnetic snap
    const zoomedThresholds = computeZoomAdaptiveRotationThresholds(2.0);
    expect(zoomedThresholds.unlockRad).toBe(0);
    expect(zoomedThresholds.snapRad).toBe(0);
    const zoomedState = createPinchRotationState(0, 0, 140);
    expect(advancePinchRotation(zoomedState, (3 * Math.PI) / 180, 140, 2.0)).toBeCloseTo(
      (3 * Math.PI) / 180,
      5,
    );

    // Resetting rotation around a pivot keeps that pivot's canvas point stationary
    const straightened = rotateViewAroundPivot(nextView, 0, 500, 400);
    const pivotBefore = stageToCanvasPoint(500, 400, nextView);
    const pivotAfter = stageToCanvasPoint(500, 400, straightened);
    expect(pivotAfter.px).toBeCloseTo(pivotBefore.px, 4);
    expect(pivotAfter.py).toBeCloseTo(pivotBefore.py, 4);

    // Gentle magnetic cardinal snap at fit zoom (2.5 deg): snaps 2 deg & 91.5 deg, leaves 4 deg free
    expect(snapCardinalAngle((2 * Math.PI) / 180)).toBe(0);
    expect(snapCardinalAngle((91.5 * Math.PI) / 180)).toBeCloseTo(Math.PI / 2, 6);
    expect(snapCardinalAngle((4 * Math.PI) / 180)).toBeCloseTo((4 * Math.PI) / 180, 6);
    expect(snapCardinalAngle((32 * Math.PI) / 180)).toBeCloseTo((32 * Math.PI) / 180, 6);
  });

  it('computes per-tool brush preview diameters proportional to size and canvas width', () => {
    const smallMarker = getStrokePreviewDiameterPx(0.02, 1000, StrokeTool.MARKER);
    const largeMarker = getStrokePreviewDiameterPx(0.06, 1000, StrokeTool.MARKER);
    expect(largeMarker).toBeCloseTo(smallMarker * 3, 4);

    const pencil = getStrokePreviewDiameterPx(0.04, 1000, StrokeTool.PENCIL);
    const marker = getStrokePreviewDiameterPx(0.04, 1000, StrokeTool.MARKER);
    const eraser = getStrokePreviewDiameterPx(0.04, 1000, StrokeTool.ERASER);
    expect(pencil).toBeLessThan(marker);
    expect(marker).toBeLessThan(eraser);
  });

  it('parses and formats browser history routes for pages, sheets, and saved drawings', () => {
    expect(formatAppRouteUrl({ view: 'pages', tab: 'sheets' })).toBe('/pages');
    expect(formatAppRouteUrl({ view: 'pages', tab: 'saved' })).toBe('/pages?tab=saved');
    expect(formatAppRouteUrl({ view: 'credits' })).toBe('/credits');
    expect(formatAppRouteUrl({ view: 'about' })).toBe('/about');
    expect(formatAppRouteUrl({ view: 'sheet', sheetId: 'christmas-hot-cocoa' })).toBe(
      '/sheet/christmas-hot-cocoa',
    );
    expect(
      formatAppRouteUrl({ view: 'sheet', sheetId: 'christmas-hot-cocoa', traceMode: true }),
    ).toBe('/sheet/christmas-hot-cocoa?mode=trace');
    expect(formatAppRouteUrl({ view: 'drawing', artworkId: 'art-123' })).toBe('/drawing/art-123');

    expect(parseAppRoute('/pages')).toEqual({ view: 'pages', tab: 'sheets' });
    expect(parseAppRoute('/saved')).toEqual({ view: 'pages', tab: 'saved' });
    expect(parseAppRoute('/pages', '?tab=saved')).toEqual({ view: 'pages', tab: 'saved' });
    expect(parseAppRoute('/credits')).toEqual({ view: 'credits' });
    expect(parseAppRoute('/about')).toEqual({ view: 'about' });
    expect(parseAppRoute('/pages', '?tab=credits')).toEqual({ view: 'credits' });
    expect(parseAppRoute('/sheet/christmas-hot-cocoa')).toEqual({
      view: 'sheet',
      sheetId: 'christmas-hot-cocoa',
      traceMode: false,
    });
    expect(parseAppRoute('/sheet/christmas-hot-cocoa', '?mode=trace')).toEqual({
      view: 'sheet',
      sheetId: 'christmas-hot-cocoa',
      traceMode: true,
    });
    expect(parseAppRoute('/drawing/art-123')).toEqual({ view: 'drawing', artworkId: 'art-123' });
    expect(parseAppRoute('/')).toEqual({ view: 'home' });

    const rootBackState = {
      hasPendingConfirm: false,
      hasImportStudio: false,
      devLabOpen: false,
      settingsOpen: false,
      betaOpen: false,
      aboutOpen: false,
      guideOpen: false,
      galleryOpen: false,
      isReplaying: false,
      hasOpenPopoverOrPanel: false,
    };
    expect(resolveNativeBackAction(rootBackState)).toBe('exit-app');
    expect(resolveNativeBackAction({ ...rootBackState, galleryOpen: true })).toBe('close-gallery');
    expect(resolveNativeBackAction({ ...rootBackState, settingsOpen: true, galleryOpen: true })).toBe(
      'close-settings',
    );
    expect(resolveNativeBackAction({ ...rootBackState, guideOpen: true })).toBe('close-guide');
    expect(resolveNativeBackAction({ ...rootBackState, isReplaying: true })).toBe('stop-replay');
    expect(resolveNativeBackAction({ ...rootBackState, hasOpenPopoverOrPanel: true })).toBe(
      'close-popovers',
    );
    expect(
      resolveNativeBackAction({
        ...rootBackState,
        galleryOpen: true,
        hasPendingConfirm: true,
      }),
    ).toBe('dismiss-confirm');
  });

  it('computes evenly spaced replay filmstrip sample steps from 0 to total', () => {
    expect(computeFilmstripSampleSteps(0)).toEqual([0]);
    expect(computeFilmstripSampleSteps(1)).toEqual([0, 1]);
    expect(computeFilmstripSampleSteps(4, 10)).toEqual([0, 1, 2, 3, 4]);
    const sampled = computeFilmstripSampleSteps(50, 10);
    expect(sampled).toHaveLength(10);
    expect(sampled[0]).toBe(0);
    expect(sampled[sampled.length - 1]).toBe(50);
    for (let i = 1; i < sampled.length; i++) {
      expect(sampled[i]).toBeGreaterThan(sampled[i - 1]);
    }
  });

  it('caches crayon patterns per context and skips crayon pattern setup for non-crayon tools', () => {
    let createPatternCalls = 0;
    const mockCtx = {
      lineCap: 'round',
      lineJoin: 'round',
      lineWidth: 1,
      strokeStyle: '',
      fillStyle: '',
      createPattern: () => {
        createPatternCalls += 1;
        return {} as CanvasPattern;
      },
      beginPath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      rect: () => {},
      arc: () => {},
      stroke: () => {},
      fill: () => {},
      fillRect: () => {},
    } as unknown as CanvasRenderingContext2D;

    const points = Array.from({ length: 20 }, (_, i) => ({
      x: 0.1 + (i / 19) * 0.5,
      y: 0.5 + Math.sin(i * 0.2) * 0.08,
      pressure: 0.65,
      tilt: 0.1,
      dtMs: 8,
    }));

    // Non-crayon strokes never allocate crayon patterns
    const markerOp = createStrokeOp({
      tool: StrokeTool.MARKER,
      color: '#38BDF8',
      opacity: 1,
      size: 0.03,
      seed: 99,
      points,
    });
    if (markerOp.action.case !== 'stroke') throw new Error('Expected stroke');
    renderStrokeToScratch(mockCtx, markerOp.action.value, 1200, 1200);
    expect(createPatternCalls).toBe(0);

    // Repeated crayon strokes with the same color reuse cached patterns instead of rebuilding them
    const crayonOp = createStrokeOp({
      tool: StrokeTool.CRAYON,
      color: '#EC4899',
      opacity: 1,
      size: 0.04,
      seed: 42,
      points,
    });
    if (crayonOp.action.case !== 'stroke') throw new Error('Expected stroke');
    renderStrokeToScratch(mockCtx, crayonOp.action.value, 1200, 1200);
    const afterFirstCrayon = createPatternCalls;
    renderStrokeToScratch(mockCtx, crayonOp.action.value, 1200, 1200);
    expect(createPatternCalls).toBe(afterFirstCrayon);
  });

  it('preserves per-segment crayon replay, source-over compositing, raw crayon points, and valley build-up', () => {
    let strokeCalls = 0;
    let currentGco = 'source-over';
    const compositeOps: string[] = [];
    const mockCtx = {
      lineCap: 'round',
      lineJoin: 'round',
      lineWidth: 1,
      strokeStyle: '',
      fillStyle: '',
      get globalCompositeOperation() {
        return currentGco;
      },
      set globalCompositeOperation(v: string) {
        currentGco = v;
        compositeOps.push(v);
      },
      createPattern: () => ({}) as CanvasPattern,
      beginPath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      rect: () => {},
      arc: () => {},
      stroke: () => {
        strokeCalls += 1;
      },
      fill: () => {},
      fillRect: () => {},
    } as unknown as CanvasRenderingContext2D;

    const collinearCrayonPoints = Array.from({ length: 60 }, (_, i) => ({
      x: 0.1 + (i / 59) * 0.7,
      y: 0.5,
      pressure: 0.65,
      tilt: 0.15,
      dtMs: 8,
    }));

    // Crayon skips point simplification so per-segment wax overlap matches live drawing identically
    const afterSimplify = simplifyStrokePoints(collinearCrayonPoints, StrokeTool.CRAYON);
    expect(afterSimplify).toHaveLength(60);

    // Replay issues per-segment strokes (never collapsed into one flat non-compounding batch)
    // and never mutates globalCompositeOperation away from source-over
    const crayonOp = createStrokeOp({
      tool: StrokeTool.CRAYON,
      color: '#F77F00',
      opacity: 0.9,
      size: 0.04,
      seed: 123,
      points: afterSimplify,
    });
    if (crayonOp.action.case !== 'stroke') throw new Error('Expected stroke');
    renderStrokeToScratch(mockCtx, crayonOp.action.value, 1200, 1200);
    expect(strokeCalls).toBeGreaterThan(200);
    expect(compositeOps.every((op) => op === 'source-over')).toBe(true);

    // Compact delta encode/decode preserves crayon metadata and point count faithfully
    const art = create(SavedArtworkSchema, {
      ...createNewArtwork({ sheetId: 'shapes-torus', sheetTitle: 'Torus' }),
      operations: [crayonOp],
      cursor: 1,
    });
    const roundTripped = decodeArtwork(encodeArtwork(art));
    expect(roundTripped.operations).toHaveLength(1);
    const rtAction = roundTripped.operations[0].action;
    expect(rtAction.case).toBe('stroke');
    if (rtAction.case === 'stroke') {
      expect(rtAction.value.tool).toBe(StrokeTool.CRAYON);
      expect(rtAction.value.color).toBe('#F77F00');
      expect(rtAction.value.opacity).toBeCloseTo(0.9, 4);
      expect(rtAction.value.seed).toBe(123);
      expect(rtAction.value.points).toHaveLength(60);
      expect(rtAction.value.points[10].tilt).toBeCloseTo(0.15, 3);
    }

    // Crayon paper-tooth tiers keep crisp valley-vs-peak texture on 1 pass AND fill valleys
    // solidly when stroked over repeatedly (no permanent zero-alpha white pinholes)
    for (let t = 0; t < CRAYON_TIER_SPECS.length; t++) {
      const tier = t as 0 | 1 | 2 | 3;
      const valley = computeCrayonTileAlpha(tier, 0);
      const peak = computeCrayonTileAlpha(tier, 1);
      expect(valley).toBeGreaterThan(0);
      expect(peak).toBeGreaterThan(valley * 3);
    }
    // Inner wax wash (tier 1) builds up smoothly in deep paper valleys to >95% coverage over repeated passes
    const tier1Valley = computeCrayonTileAlpha(1, 0);
    const singleStrokeValley = 1 - Math.pow(1 - tier1Valley, 4);
    expect(singleStrokeValley).toBeLessThan(0.5); // visible paper grain on a single stroke
    const multiPassValley = 1 - Math.pow(1 - singleStrokeValley, 8);
    expect(multiPassValley).toBeGreaterThan(0.95); // fills white spaces solidly when re-stroked
  });

  it('parses GitHub repo, folder, blob, and raw manifest URLs for custom category packs', () => {
    const tree = parsePackSourceUrl('https://github.com/octocat/sheets/tree/main/holidays');
    expect(tree.kind).toBe('contents');
    expect(tree.apiUrl).toBe('https://api.github.com/repos/octocat/sheets/contents/holidays?ref=main');
    expect(tree.defaultLabel).toBe('Holidays');

    const blob = parsePackSourceUrl('https://github.com/octocat/sheets/blob/main/packs/pack.json');
    expect(blob.kind).toBe('raw');
    expect(blob.rawUrl).toBe('https://raw.githubusercontent.com/octocat/sheets/main/packs/pack.json');

    const repo = parsePackSourceUrl('https://github.com/octocat/my-coloring-pack');
    expect(repo.kind).toBe('contents');
    expect(repo.apiUrl).toBe('https://api.github.com/repos/octocat/my-coloring-pack/contents');
    expect(repo.defaultLabel).toBe('My Coloring Pack');

    expect(humanizeFilename('spooky_haunted-house.svg')).toBe('Spooky Haunted House');
    expect(() => parsePackSourceUrl('not-a-url')).toThrow();

    expect(
      inferTcgCardCropPreset({ id: 'sv3pt5-166', rarity: 'Illustration Rare', subtypes: ['Basic'] }),
    ).toBe('fullart');
    expect(
      inferTcgCardCropPreset({ id: 'sv3pt5-199', rarity: 'Special Illustration Rare', subtypes: ['Stage 2', 'ex'] }),
    ).toBe('fullart');
    expect(
      inferTcgCardCropPreset({ id: 'swsh7-125', rarity: 'Rare Holo VMAX', subtypes: ['VMAX'] }),
    ).toBe('fullart');
    expect(
      inferTcgCardCropPreset({ id: 'base1-58', rarity: 'Common', subtypes: ['Basic'] }),
    ).toBe('wotc');
    expect(
      inferTcgCardCropPreset({ id: 'xy3-19', rarity: 'Rare', subtypes: ['Stage 1'] }),
    ).toBe('classic_modern');
    expect(
      inferTcgCardCropPreset({ id: 'sv3pt5-1', rarity: 'Common', subtypes: ['Basic'] }),
    ).toBe('sv');
  });

  it('converts colored SVGs into B&W line art with extracted palettes while leaving B&W SVGs untouched', () => {
    const coloredSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
      <path d="M10 10h80v80H10z" fill="#FFE100" />
      <path d="M60 10h30v80H60z" fill="#F9BE00" />
      <path d="M12 12h20v20H12z" fill="#763A00" />
      <path d="M12 12h10v10H12z" fill="#542400" />
      <circle cx="30" cy="55" r="8" fill="#E50012" />
      <path d="M10 10h80v80H10z" fill="#0d131a" />
    </svg>`;
    const palette = extractPaletteFromSvg(coloredSvg, 6);
    expect(palette).toContain('#FFE100');
    expect(palette).toContain('#E50012');

    const converted = convertColoredSvgToLineArt(coloredSvg);
    expect(converted.converted).toBe(true);
    expect(converted.svg).toContain('fill="#FFFFFF"');
    expect(converted.svg).toContain('fill="#18181B"');
    // Dominant yellow body stays unstroked so dark ink (#0d131a) does not double up;
    // cel-shading shadows (#F9BE00, #542400) map to their parent base color as opaque white
    // (covering any underlying black silhouette like Fearow's neck while masking out internal seams);
    // distinct accent markings (red cheek #E50012, brown tail stripe #763A00) keep crisp outlines
    expect(converted.svg).toContain('<path d="M10 10h80v80H10z" fill="#FFFFFF" />');
    expect(converted.svg).toContain('<path d="M60 10h30v80H60z" fill="#FFFFFF" />');
    expect(converted.svg).toMatch(/<circle cx="30" cy="55" r="8" fill="#FFFFFF"\s+stroke="#18181B"/);
    expect(converted.svg).toMatch(/<path d="M12 12h20v20H12z" fill="#FFFFFF"\s+stroke="#18181B"/);
    expect(converted.svg).not.toContain('#542400');
    expect(converted.svg).not.toContain('#FFE100');
    expect(converted.suggestedColors.length).toBeGreaterThanOrEqual(2);

    const flatNoOutlineSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
      <circle cx="50" cy="50" r="40" fill="#38BDF8" />
    </svg>`;
    const flatConverted = convertColoredSvgToLineArt(flatNoOutlineSvg);
    expect(flatConverted.converted).toBe(true);
    expect(flatConverted.svg).toContain('stroke="#18181B"');

    const bwSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
      <path d="M10 10h80" stroke="#000000" fill="none" />
    </svg>`;
    const untouched = convertColoredSvgToLineArt(bwSvg);
    expect(untouched.converted).toBe(false);
    expect(untouched.svg).toContain('fill="none"');

    // Rattata + Fearow layering: pale cream (#FFFBDA, lum > 245 with sat > 0.06) underneath purple
    // snout (#914897), cel-shadow (#DCD9BD) painted opaque white over ink silhouettes (masked against
    // parent base color so no shadow seam appears), and white eye glint (#FFFFFF) over red iris (#BA0031)
    const rattataStyleSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
      <path d="M10 10h80v80H10z" fill="#0d131a" />
      <path d="M10 10h40v40H10z" fill="#914897" />
      <path d="M20 40h60v40H20z" fill="#FFFBDA" />
      <path d="M25 60h20v10H25z" fill="#DCD9BD" />
      <path d="M20 20h50v30H20z" fill="#914897" />
      <circle cx="50" cy="35" r="10" fill="#BA0031" />
      <circle cx="52" cy="33" r="3" fill="#FFFFFF" />
    </svg>`;
    const rattataConv = convertColoredSvgToLineArt(rattataStyleSvg);
    expect(rattataConv.converted).toBe(true);
    // Cel-shadow (#DCD9BD) stays opaque white (so it covers underlying #0d131a silhouettes) and is masked against parent #FFFBDA
    expect(rattataConv.svg).toContain('<path d="M25 60h20v10H25z" fill="#FFFFFF" />');
    expect(rattataConv.svg).toContain('mask="url(#cm-m-1)"');
    // Second purple shape over cream gets a same-color mask so snout line draws without same-color seams
    expect(rattataConv.svg).toContain('<defs><mask id="cm-m-1"');
    expect(rattataConv.svg).toContain('mask="url(#cm-m-2)"');
    // White eye glint over red iris keeps a crisp outline
    expect(rattataConv.svg).toMatch(/<circle cx="52" cy="33" r="3" fill="#FFFFFF"\s+stroke="#18181B"/);
    expect(rattataConv.svg).toContain('data-cm-hollow-thick="1"');

    // Runtime Pastelki SVG (like pastelki-buzki-calf): preserves #4B4453 eyes/nostrils as #18181B,
    // outlines unstroked #3A3A44 cow spots, and strips translucent pink blush cheeks
    const pastelkiCalfSvg = `<svg viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg">
      <ellipse cx="50" cy="40" rx="30" ry="28" fill="#FAF7F0" stroke="#4B4453" stroke-width="4" />
      <path d="M61 14 C70 16 77 24 77 32 C69 32 60 25 61 14 Z" fill="#3A3A44" />
      <ellipse cx="29" cy="47" rx="4" ry="2.8" fill="#F4A3B4" opacity="0.7" />
      <g id="pk-eye-l"><circle cx="39" cy="38" r="5" fill="#4B4453" /></g>
      <g id="pk-eye-r"><circle cx="61" cy="38" r="5" fill="#4B4453" /></g>
      <g id="pk-eye-l-2"><circle cx="40.75" cy="36.25" r="1.6" fill="#FFFFFF" /></g>
    </svg>`;
    const calfConv = convertColoredSvgToLineArt(pastelkiCalfSvg);
    expect(calfConv.converted).toBe(true);
    expect(calfConv.svg).toContain('<g id="pk-eye-l"><circle cx="39" cy="38" r="5" fill="#18181B" /></g>');
    expect(calfConv.svg).toContain('<g id="pk-eye-r"><circle cx="61" cy="38" r="5" fill="#18181B" /></g>');
    expect(calfConv.svg).toMatch(/M61 14[^"]+Z" fill="#FFFFFF"\s+stroke="#18181B"/);
    expect(calfConv.svg).not.toContain('#F4A3B4');

    // Adobe Illustrator <style> class fills (like mega-doodles-pack): rewrite CSS rules cleanly
    const styleClassSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 600">
      <defs><style>.cls-1{fill:#f7941e;}.cls-2{fill:#231f20;}</style></defs>
      <rect class="cls-1" x="50" y="50" width="500" height="500" />
      <rect class="cls-2" x="50" y="50" width="500" height="500" />
    </svg>`;
    const styleClassConv = convertColoredSvgToLineArt(styleClassSvg);
    expect(styleClassConv.converted).toBe(true);
    expect(styleClassConv.svg).toContain('.cls-1{fill:#FFFFFF;}');
    expect(styleClassConv.svg).toContain('.cls-2{fill:#18181B;}');

    // Flat-color SVG with small dark eyes (like Noto Emoji): main colored shape still gets outlined
    const flatEmojiSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
      <circle cx="64" cy="64" r="52" style="fill:#FFC022;" />
      <circle cx="44" cy="56" r="5" style="fill:#000200;" />
      <circle cx="84" cy="56" r="5" style="fill:#000200;" />
    </svg>`;
    const flatEmojiConv = convertColoredSvgToLineArt(flatEmojiSvg);
    expect(flatEmojiConv.converted).toBe(true);
    expect(flatEmojiConv.svg).toMatch(/r="52"[^>]*stroke="#18181B"/);

    // Large viewBox flat SVG (like country-flags): stroke-width scales proportionally beyond 4px
    const largeVbSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-2100 -1470 4200 2940">
      <rect x="-2100" y="-1470" width="4200" height="2940" fill="#009b3a" />
      <circle r="735" fill="#002776" />
    </svg>`;
    const largeVbConv = convertColoredSvgToLineArt(largeVbSvg);
    const swMatch = largeVbConv.svg.match(/stroke-width="([0-9.]+)"/);
    expect(swMatch).not.toBeNull();
    expect(parseFloat(swMatch![1])).toBeGreaterThan(20);

    // Strips color-only reference layers and drop-shadow filters while preserving crisp B&W outlines
    const logoSheetSample = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 800">
      <g stroke="#18181B" stroke-width="14">
        <path d="M10 10 L90 10 L90 90 Z" fill="#F25C54" />
        <g data-cm-color-only="1"><path d="M20 20 L80 80" stroke="#7B5CE6" stroke-width="30" /></g>
      </g>
      <g filter="url(#crayonDrop)" stroke="#18181B">
        <rect x="40" y="40" width="20" height="40" fill="#7B5CE6" />
        <line x1="45" y1="45" x2="45" y2="55" stroke="#FFFFFF" data-cm-color-only="1" />
      </g>
    </svg>`;
    const logoConv = convertColoredSvgToLineArt(logoSheetSample);
    expect(logoConv.converted).toBe(true);
    expect(logoConv.svg).not.toContain('data-cm-color-only');
    expect(logoConv.svg).not.toContain('#7B5CE6');
    expect(logoConv.svg).not.toContain('#F25C54');
    expect(logoConv.svg).not.toContain('filter="url(#crayonDrop)"');
    expect(logoConv.svg).toContain('fill="#FFFFFF"');
    expect(COLORING_SHEETS.some((s) => s.id === 'color-me-something-logo')).toBe(true);

    // Inkscape Dream World SVGs (e.g. 10103 Alolan Vulpix & 10106 Alolan Dugtrio) use implicit
    // default black fill on outline groups, group-level fills, stray stroke-width attributes on
    // unstroked filled paths, and translucent black shadow shapes. Conversion must never emit
    // duplicate stroke-width XML attributes, must preserve implicit ink outlines, and must drop
    // translucent black shadow blobs.
    const inkscapePokemonSvg = `<svg viewBox="0 0 338 362" xmlns="http://www.w3.org/2000/svg">
      <path d="M10 10 L300 10 L300 300 L10 300 Z" fill="#fff" stroke-width="24.713"/>
      <g fill="#5794c1" stroke-width="24.713">
        <path d="M40 40 L120 40 L120 120 L40 120 Z"/>
      </g>
      <path d="M150 150 L220 150 L220 220 L150 220 Z" fill="#a0d8e5" stroke-width="1.7813"/>
      <path d="M60 220 L110 220 L110 260 L60 260 Z" opacity=".33448" stroke-width="1.7813"/>
      <g stroke-width="24.713">
        <path d="M10 10 L300 10 L300 300 L10 300 Z M20 20 L290 20 L290 290 L20 290 Z"/>
      </g>
    </svg>`;
    const inkscapeConv = convertColoredSvgToLineArt(inkscapePokemonSvg);
    expect(inkscapeConv.converted).toBe(true);
    expect(inkscapeConv.svg).toContain('data-cm-hollow-thick="1"');
    expect(inkscapeConv.svg).not.toMatch(/<[^>]+stroke-width=[^>]+stroke-width=/i);
    // Implicit black outline path in the final <g> must stay dark ink
    expect(inkscapeConv.svg).toContain('fill="#18181B"');
    // Translucent black shadow blob must be hidden rather than rendered as gray mud
    expect(inkscapeConv.svg).toContain('fill="none" opacity="0"');

    // Colored-ink outline ribbons (e.g. 10162 Galarian Ponyta's purple #b979b0 mane/tail outlines)
    // inside a scaled <g transform="matrix(...)"> must be preserved as dark ink rather than erased
    // to white, accent strokes must be scaled inversely by the group transform, and thick colored
    // shapes (like smoke clouds) must remain white fills.
    const coloredInkTransformSvg = `<svg viewBox="0 0 180 180" xmlns="http://www.w3.org/2000/svg">
      <g transform="matrix(1.8 0 0 -1.8 0 180)">
        <path id="body-fill" d="M10 10 L70 10 L70 50 L10 50 Z" fill="#e4c1db"/>
        <path id="mint-tuft" d="M15 55 L45 55 L45 80 L15 80 Z" fill="#bde0d5"/>
        <path id="thick-cloud-1" d="M55 55 L85 55 L85 75 L55 75 Z" fill="#664497"/>
        <path id="thick-cloud-2" d="M55 25 L85 25 L85 45 L55 45 Z" fill="#664497"/>
        <path id="thick-cloud-3" d="M25 25 L50 25 L50 45 L25 45 Z" fill="#664497"/>
        <path id="body-ink" d="M10 10 L70 10 L70 50 L10 50 Z M11 11 L69 11 L69 49 L11 49 Z" fill="#0f141b"/>
        <path id="mane-ink-1" d="M5 10 L95 10 L95 10.6 L5 10.6 Z" fill="#b979b0"/>
        <path id="mane-ink-2" d="M5 25 L95 25 L95 25.6 L5 25.6 Z" fill="#b979b0"/>
        <path id="mane-ink-3" d="M5 40 L95 40 L95 40.6 L5 40.6 Z" fill="#b979b0"/>
      </g>
    </svg>`;
    const coloredInkConv = convertColoredSvgToLineArt(coloredInkTransformSvg);
    expect(coloredInkConv.converted).toBe(true);
    // Colored purple ink ribbons become dark ink (#18181B)
    expect(coloredInkConv.svg).toMatch(/id="mane-ink-1"[^>]*fill="#18181B"/);
    expect(coloredInkConv.svg).toMatch(/id="mane-ink-2"[^>]*fill="#18181B"/);
    expect(coloredInkConv.svg).toMatch(/id="mane-ink-3"[^>]*fill="#18181B"/);
    // Thick colored clouds stay white fills rather than turning solid black
    expect(coloredInkConv.svg).toMatch(/id="thick-cloud-1"[^>]*fill="#FFFFFF"/);
    // Accent stroke inside scale(1.8) group is scaled inversely so final rendered width stays balanced
    const mintTag = coloredInkConv.svg.match(/<path[^>]*id="mint-tuft"[^>]*>/i)?.[0] ?? '';
    const mintSw = parseFloat(mintTag.match(/stroke-width="([^"]+)"/i)?.[1] ?? '99');
    expect(mintSw).toBeGreaterThan(0.2);
    expect(mintSw).toBeLessThan(0.65);
  });

  it('hollows thick solid-black regions into colorable outlines while leaving thin strokes intact', () => {
    const w = 120;
    const h = 120;
    const mask = new Uint8Array(w * h);

    // Thin 6px horizontal line (radius 3 < corePx 11): must stay completely untouched
    for (let y = 10; y < 16; y++) {
      for (let x = 10; x < 110; x++) {
        mask[y * w + x] = 1;
      }
    }

    // Thick 44x44 solid black block (like Pichu's black ear tip): interior must be hollowed
    for (let y = 40; y < 84; y++) {
      for (let x = 38; x < 82; x++) {
        mask[y * w + x] = 1;
      }
    }

    const hollowed = hollowThickDarkRegions(mask, w, h);

    // Thin line stays solid ink
    expect(hollowed[12 * w + 60]).toBe(0);
    expect(mask[12 * w + 60]).toBe(1);

    // Center of thick black block is hollowed out and now tap-to-fill colorable (mask = 0)
    expect(hollowed[62 * w + 60]).toBe(1);
    expect(mask[62 * w + 60]).toBe(0);

    // Outer rim of thick black block remains a crisp outline (mask = 1)
    expect(hollowed[41 * w + 60]).toBe(0);
    expect(mask[41 * w + 60]).toBe(1);
  });

  it('routes shaded gray illustrations to edge extraction and despeckles floating spots', () => {
    // Gray stone illustration (like Rhyhorn/Rhydon/Onix): low saturation, high mid-tone gray ratio
    const grayRgba = new Uint8ClampedArray(64 * 64 * 4);
    for (let i = 0; i < grayRgba.length; i += 4) {
      grayRgba[i] = 135;
      grayRgba[i + 1] = 142;
      grayRgba[i + 2] = 152;
      grayRgba[i + 3] = 255;
    }
    expect(isShadedOrColoredRaster(grayRgba)).toBe(true);

    // Bimodal B&W coloring scan (white paper + black ink lines): stays on B&W scan path
    const bwRgba = new Uint8ClampedArray(64 * 64 * 4);
    for (let p = 0; p < 64 * 64; p++) {
      const v = p % 16 === 0 ? 20 : 252;
      bwRgba[p * 4] = v;
      bwRgba[p * 4 + 1] = v;
      bwRgba[p * 4 + 2] = v;
      bwRgba[p * 4 + 3] = 255;
    }
    expect(isShadedOrColoredRaster(bwRgba)).toBe(false);

    // Despeckling removes 1px & small faint islands while keeping main contours and dark pupils
    const w = 80;
    const h = 80;
    const mask = new Uint8Array(w * h);
    const lum = new Float32Array(w * h).fill(180);
    // 1px floating speck
    mask[10 * w + 10] = 1;
    // 4px faint shading fleck
    mask[20 * w + 20] = 1;
    mask[20 * w + 21] = 1;
    mask[21 * w + 20] = 1;
    mask[21 * w + 21] = 1;
    // Long 30px contour line
    for (let x = 30; x < 60; x++) {
      mask[50 * w + x] = 1;
      lum[50 * w + x] = 40;
    }
    // 6px dark eye pupil
    for (let y = 30; y < 32; y++) {
      for (let x = 15; x < 18; x++) {
        mask[y * w + x] = 1;
        lum[y * w + x] = 25;
      }
    }

    const cleaned = despeckleLineArtMask(mask, lum, w, h);
    expect(cleaned[10 * w + 10]).toBe(0);
    expect(cleaned[20 * w + 20]).toBe(0);
    expect(cleaned[50 * w + 45]).toBe(1);
    expect(cleaned[30 * w + 16]).toBe(1);
  });

  it('organizes all bundled sheets into consolidated categories with strong coverage each', () => {
    const validCategories = new Set(SHEET_CATEGORIES.filter((c) => c.id !== 'all').map((c) => c.id));
    const counts = new Map<string, number>();
    for (const sheet of COLORING_SHEETS) {
      expect(validCategories.has(sheet.category as never)).toBe(true);
      counts.set(sheet.category, (counts.get(sheet.category) ?? 0) + 1);
    }
    for (const cat of validCategories) {
      expect(counts.get(cat) ?? 0).toBeGreaterThanOrEqual(18);
    }
    if (INCLUDE_POKEMON) {
      expect(SHEET_CATEGORIES[1].id).toBe('animals');
      expect(SHEET_CATEGORIES[SHEET_CATEGORIES.length - 1].id).toBe('pokemon');
      const pikachu = getSheetById('pokemon-dw-25');
      expect(pikachu?.title).toBe('Pikachu');
      expect(pikachu?.svgUrl).toContain('PokeAPI/sprites/master/sprites/pokemon/other/dream-world/25.svg');
      const alolanVulpix = getSheetById('pokemon-dw-10103');
      const alolanDugtrio = getSheetById('pokemon-dw-10106');
      expect(alolanVulpix?.title).toBe('Alolan Vulpix');
      expect(alolanDugtrio?.title).toBe('Alolan Dugtrio');
      // Legacy saved Pokémon & TCG card IDs resolve seamlessly
      expect(getSheetById('pokemon-pikachu')?.svgUrl).toContain('dream-world/25.svg');
      expect(getSheetById('pokemon-glaceon')?.svgUrl).toContain('dream-world/471.svg');
      expect(getSheetById('card-pikachu-151')?.svgUrl).toContain('sv3pt5/25_hires.png');
    } else {
      expect(SHEET_CATEGORIES.some((c) => c.id === 'pokemon')).toBe(false);
      expect(COLORING_SHEETS.some((s) => s.category === 'pokemon')).toBe(false);
      expect(getSheetById('pokemon-pikachu')).toBeUndefined();
      expect(getSheetById('card-pikachu-151')).toBeUndefined();
    }
    expect(SHEET_CATEGORIES.some((c) => (c.id as string) === 'open-archive')).toBe(false);
    expect(COLORING_SHEETS.some((s) => s.category === 'open-archive')).toBe(false);
    expect(SHEET_CATEGORIES.some((c) => (c.id as string) === 'pastelki')).toBe(false);
    expect(COLORING_SHEETS.some((s) => s.category === 'pastelki')).toBe(false);
    const openArchiveCount = COLORING_SHEETS.filter((s) =>
      s.sourceName.includes('pavelkukov/coloring-pages'),
    ).length;
    expect(openArchiveCount).toBeGreaterThanOrEqual(40);
    expect(getSheetById('open-archive-camel')).toBeUndefined();
    expect(getSheetById('nasa-astronaut-visor-moon')).toBeUndefined();
    expect(getSheetById('open-archive-santa-and-rudolf')?.category).toBe('holidays');
    expect(getSheetById('open-archive-a-is-for-airplane')?.category).toBe('vehicles');
    expect(getSheetById('open-archive-celtic-mandala')?.category).toBe('patterns');
    expect(getSheetById('open-archive-five-pointed-star')?.category).toBe('shapes');
    const pastelkiCount = COLORING_SHEETS.filter((s) =>
      s.sourceName.includes('pastelki-assets'),
    ).length;
    expect(pastelkiCount).toBeGreaterThanOrEqual(600);
    expect(getSheetById('pastelki-zwierzeta-alpaka')?.category).toBe('animals');
    expect(getSheetById('pastelki-pojazdy-airplane')?.category).toBe('vehicles');
    expect(getSheetById('pastelki-kosmos-jowisz')?.category).toBe('space');
    expect(getSheetById('pastelki-jedzenie-apple')?.category).toBe('food');
    expect(getSheetById('pastelki-swieta-choinka')?.category).toBe('holidays');
    expect(getSheetById('archive-animal-folk-mandala')).toBeUndefined();
    expect(getSheetById('archive-botanical-star-mandala')).toBeUndefined();
    expect(getSheetById('shapes-circle')?.category).toBe('shapes');
    expect(getSheetById('shapes-cathedral-rose-window')?.category).toBe('patterns');
    expect(getSheetById('holiday-halloween-pumpkin')?.category).toBe('holidays');
    expect(getSheetById('food-stained-glass-citrus')?.category).toBe('food');
    expect(getSheetById('space-stained-glass-saturn')?.category).toBe('space');
    expect(getSheetById('people-cozy-artist-loft')?.category).toBe('people');
    expect(getSheetById('mythical-stained-glass-phoenix')?.category).toBe('mythical');
    expect(getSheetById('vehicles-stained-glass-sailboat')?.category).toBe('vehicles');
    expect(getSheetById('patterns-stained-glass-sun-moon')?.category).toBe('patterns');
    expect(getSheetById('animals-bold-happy-brontosaurus')?.category).toBe('animals');
    expect(getSheetById('ipad-apple')?.category).toBe('everyday');
    expect(getSheetById('people-astronaut')?.category).toBe('space');
  });
});

function buildMinimal1x1Png(): Uint8Array {
  // Valid 1x1 RGBA white PNG
  return new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41, 0x54,
    0x78, 0x9c, 0x63, 0xf8, 0xcf, 0xc0, 0xf0, 0x1f,
    0x00, 0x05, 0x00, 0x01, 0xff, 0x89, 0x99, 0x3d, 0x1d,
    0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44,
    0xae, 0x42, 0x60, 0x82,
  ]);
}

describe('PNG embedded stroke data', () => {
  it('embeds and round-trips SavedArtwork inside a valid PNG zTXt chunk before IEND', async () => {
    const basePng = buildMinimal1x1Png();
    expect(isPngBytes(basePng)).toBe(true);
    expect(await extractArtworkFromPng(basePng)).toBeNull();
    expect(await extractArtworkFromPng(new Uint8Array([1, 2, 3, 4]))).toBeNull();

    const base = createNewArtwork({
      sheetId: 'custom-dragon',
      sheetTitle: 'My Dragon 🐉',
      customSheetSvg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" fill="none" stroke="#000"/></svg>',
      traceMode: true,
      paletteColors: ['#E63946', '#2A9D8F', '#F4A261'],
    });
    const stroke = createStrokeOp({
      tool: StrokeTool.PEN,
      color: '#1C1C1E',
      opacity: 0.9,
      size: 0.025,
      seed: 77,
      points: [
        { x: 0.1, y: 0.2, pressure: 0.5, tilt: 0.1, dtMs: 0 },
        { x: 0.4, y: 0.6, pressure: 0.85, tilt: 0.2, dtMs: 18 },
      ],
    });
    const fill = createFillOp({
      x: 0.5,
      y: 0.5,
      color: '#2A9D8F',
      opacity: 1,
      dynamicBoundary: true,
    });
    const artwork = stampArtworkWrite(
      create(SavedArtworkSchema, {
        ...base,
        operations: [stroke, fill],
        cursor: 2,
      }),
      { version: 'v2.0.0', platform: 'macOS / Chrome' },
    );

    const embeddedPng = await embedArtworkInPng(basePng, artwork);
    expect(isPngBytes(embeddedPng)).toBe(true);

    // Walk every chunk in the output PNG and verify structure, ordering, and CRC32
    const view = new DataView(embeddedPng.buffer, embeddedPng.byteOffset, embeddedPng.byteLength);
    const chunkTypes: string[] = [];
    let offset = PNG_SIGNATURE.length;
    while (offset < embeddedPng.length) {
      const len = view.getUint32(offset, false);
      const type = String.fromCharCode(...embeddedPng.subarray(offset + 4, offset + 8));
      const storedCrc = view.getUint32(offset + 8 + len, false);
      const computedCrc = crc32(embeddedPng, offset + 4, offset + 8 + len);
      expect(storedCrc).toBe(computedCrc);
      chunkTypes.push(type);
      offset += 12 + len;
    }
    expect(offset).toBe(embeddedPng.length);
    expect(chunkTypes).toEqual(['IHDR', 'IDAT', 'zTXt', 'IEND']);

    const extracted = await extractArtworkFromPng(embeddedPng);
    expect(extracted).not.toBeNull();
    expect(extracted!.id).toBe(artwork.id);
    expect(extracted!.sheetId).toBe('custom-dragon');
    expect(extracted!.sheetTitle).toBe('My Dragon 🐉');
    expect(extracted!.traceMode).toBe(true);
    expect(extracted!.paletteColors).toEqual(['#E63946', '#2A9D8F', '#F4A261']);
    expect(extracted!.customSheetSvg).toContain('<circle');
    expect(extracted!.cursor).toBe(2);
    expect(extracted!.operations).toHaveLength(2);
    expect(extracted!.metadata?.lastWrittenByVersion).toBe('v2.0.0');
    if (extracted!.operations[0].action.case === 'stroke') {
      expect(extracted!.operations[0].action.value.tool).toBe(StrokeTool.PEN);
      expect(extracted!.operations[0].action.value.points).toHaveLength(2);
    }

    // Re-embedding replaces the existing chunk rather than duplicating it
    const updated = create(SavedArtworkSchema, {
      ...artwork,
      sheetTitle: 'Updated Dragon',
    });
    const reEmbedded = await embedArtworkInPng(embeddedPng, updated);
    const decodedText = new TextDecoder('latin1').decode(reEmbedded);
    expect(decodedText.split(PNG_ARTWORK_KEYWORD).length - 1).toBe(1);
    const extractedAgain = await extractArtworkFromPng(reEmbedded);
    expect(extractedAgain?.sheetTitle).toBe('Updated Dragon');
  });

  it('packs and extracts a ZIP archive of multiple embedded-artwork PNGs', async () => {
    const basePng = buildMinimal1x1Png();
    const art1 = createNewArtwork({
      sheetId: 'christmas-hot-cocoa',
      sheetTitle: 'Christmas Hot Cocoa & Cookies',
    });
    const art2 = createNewArtwork({
      sheetId: 'christmas-puppy-gift',
      sheetTitle: 'Christmas Puppy in a Gift Box',
    });

    const png1 = await embedArtworkInPng(basePng, art1);
    const png2 = await embedArtworkInPng(basePng, art2);

    const zipBytes = createZipArchive([
      { name: 'christmas-hot-cocoa.png', data: png1 },
      { name: 'christmas-puppy-gift.png', data: png2 },
      { name: '__MACOSX/._christmas-hot-cocoa.png', data: new Uint8Array([1, 2, 3]) },
    ]);
    expect(isZipBytes(zipBytes)).toBe(true);

    const extracted = await extractZipArchive(zipBytes);
    expect(extracted).toHaveLength(2);
    expect(extracted.map((e) => e.name)).toEqual([
      'christmas-hot-cocoa.png',
      'christmas-puppy-gift.png',
    ]);

    const restored1 = await extractArtworkFromPng(extracted[0].data);
    const restored2 = await extractArtworkFromPng(extracted[1].data);
    expect(restored1?.id).toBe(art1.id);
    expect(restored1?.sheetTitle).toBe('Christmas Hot Cocoa & Cookies');
    expect(restored2?.id).toBe(art2.id);
    expect(restored2?.sheetTitle).toBe('Christmas Puppy in a Gift Box');
  });

  it('resolves light, dark, and system theme preferences', () => {
    expect(resolveTheme('light', 'dark')).toBe('light');
    expect(resolveTheme('dark', 'light')).toBe('dark');
    expect(resolveTheme('system', 'dark')).toBe('dark');
    expect(resolveTheme('system', 'light')).toBe('light');
  });

  it('switches dock orientation near edges and clamps expanded dock and popovers on-screen', () => {
    const vp = { width: 1024, height: 768 };

    // Dragging near left/right flips to vertical; near top/bottom flips to horizontal
    expect(detectDockEdgeForPoint(30, 380, vp, 'bottom')).toBe('left');
    expect(detectDockEdgeForPoint(990, 380, vp, 'bottom')).toBe('right');
    expect(detectDockEdgeForPoint(512, 70, vp, 'left')).toBe('top');
    expect(detectDockEdgeForPoint(512, 740, vp, 'right')).toBe('bottom');
    // Bar must touch the side AND pointer must enter the edge band; corners stay stable with zero oscillation
    // Floating mid-canvas never flips cross-orientation before touching a side
    expect(detectDockEdgeForDrag(120, 420, 700, 66, 200, 453, vp, 'bottom')).toBe('bottom');
    expect(detectDockEdgeForDrag(200, 140, 66, 560, 233, 200, vp, 'left')).toBe('left');
    // Touching left/right side while closer to side flips to vertical; touching top/bottom while closer to top/bottom flips to horizontal
    expect(detectDockEdgeForDrag(12, 350, 700, 66, 200, 383, vp, 'bottom')).toBe('left');
    expect(detectDockEdgeForDrag(312, 350, 700, 66, 820, 383, vp, 'bottom')).toBe('right');
    expect(detectDockEdgeForDrag(12, 56, 66, 560, 500, 140, vp, 'left')).toBe('top');
    expect(detectDockEdgeForDrag(12, 196, 66, 560, 500, 660, vp, 'left')).toBe('bottom');
    // Sliding along the bottom edge into the left wall stays horizontal (closer to bottom than left)
    expect(detectDockEdgeForDrag(12, 690, 700, 66, 320, 720, vp, 'bottom')).toBe('bottom');
    // Sliding along the left wall into the bottom edge stays vertical (closer to left than bottom)
    expect(detectDockEdgeForDrag(12, 196, 66, 560, 45, 500, vp, 'left')).toBe('left');
    // Wall pressure: pushing the horizontal bar's right edge firmly against the right wall flips
    // vertical even when the cursor is still on the far-left drag handle
    expect(
      detectDockEdgeForDrag(312, 350, 700, 66, 330, 383, vp, 'bottom', {
        right: DOCK_EDGE_FLIP_PRESSURE_PX,
      }),
    ).toBe('right');
    // Wall pressure: pushing a vertical bar's bottom edge firmly into the bottom wall flips
    // horizontal even while grabbing the top drag handle
    expect(
      detectDockEdgeForDrag(946, 196, 66, 560, 975, 210, vp, 'right', {
        bottom: DOCK_EDGE_FLIP_PRESSURE_PX,
      }),
    ).toBe('bottom');
    // Corner stability under wall pressure: pushing harder down than right keeps horizontal bottom
    expect(
      detectDockEdgeForDrag(312, 690, 700, 66, 600, 720, vp, 'bottom', {
        right: DOCK_EDGE_FLIP_PRESSURE_PX,
        bottom: DOCK_EDGE_FLIP_PRESSURE_PX + 10,
      }),
    ).toBe('bottom');
    // Cross-orientation pressure helper reports normalized visual feedback ratio
    expect(
      computeCrossOrientationPressure('bottom', {
        left: 0,
        right: DOCK_EDGE_FLIP_PRESSURE_PX / 2,
        top: 0,
        bottom: 40,
      }),
    ).toEqual({ edge: 'right', ratio: 0.5 });
    // Dragging into bottom-right corner keeps current orientation (diagonal hysteresis prevents ping-pong)
    expect(detectDockEdgeForDrag(312, 690, 700, 66, 1002, 748, vp, 'bottom')).toBe('bottom');
    expect(detectDockEdgeForDrag(946, 196, 66, 560, 1002, 748, vp, 'right')).toBe('right');
    // Vertical bar flips left <-> right when dragged past horizontal center of the screen
    expect(detectDockEdgeForDrag(600, 100, 66, 560, 633, 380, vp, 'left')).toBe('right');
    expect(detectDockEdgeForDrag(350, 100, 66, 560, 383, 380, vp, 'right')).toBe('left');
    // Horizontal bar flips bottom <-> top when dragged past vertical center of the screen
    expect(detectDockEdgeForDrag(160, 260, 700, 66, 510, 293, vp, 'bottom')).toBe('top');
    expect(detectDockEdgeForDrag(160, 480, 700, 66, 510, 513, vp, 'top')).toBe('bottom');

    // Anti-oscillation: right after a wall-pressure flip (e.g. vertical right -> horizontal bottom
    // while holding the top handle near the right edge), immediate frames cannot snap back
    expect(isPointerInOppositeAxisZone(975, 210, vp, 'bottom')).toBe(true);
    expect(
      detectDockEdgeForDrag(312, 177, 700, 66, 975, 211, vp, 'bottom', undefined, {
        lastFlipAt: 1000,
        lastFlipX: 975,
        lastFlipY: 210,
        now: 1016,
        suppressProximityFlip: true,
      }),
    ).toBe('top'); // stays horizontal (no vertical snap-back!)
    // Even after cooldown + travel, rebound guard keeps it horizontal until leaving the side zone
    expect(
      detectDockEdgeForDrag(312, 500, 700, 66, 975, 530, vp, 'bottom', undefined, {
        lastFlipAt: 1000,
        lastFlipX: 975,
        lastFlipY: 210,
        now: 1000 + DOCK_FLIP_COOLDOWN_MS + 100,
        suppressProximityFlip: true,
      }),
    ).toBe('bottom');
    // Within cooldown or escape radius, proximity cannot strobe back across orientations
    expect(
      detectDockEdgeForDrag(12, 350, 700, 66, 200, 383, vp, 'bottom', undefined, {
        lastFlipAt: 1000,
        lastFlipX: 200,
        lastFlipY: 383,
        now: 1000 + DOCK_FLIP_COOLDOWN_MS - 10,
      }),
    ).toBe('top');
    expect(
      detectDockEdgeForDrag(12, 350, 700, 66, 200 + DOCK_FLIP_ESCAPE_PX - 10, 383, vp, 'bottom', undefined, {
        lastFlipAt: 1000,
        lastFlipX: 200,
        lastFlipY: 383,
        now: 1000 + DOCK_FLIP_COOLDOWN_MS + 100,
      }),
    ).toBe('top');
    // Narrow iPhone full-width bar stays horizontal while dragging vertically away from side edges
    const iphoneVp = { width: 390, height: 844 };
    expect(detectDockEdgeForDrag(12, 460, 366, 66, 140, 493, iphoneVp, 'bottom')).toBe('bottom');

    // Dragging collapsed bubble into extreme bottom-right corner clamps cleanly inside viewport
    const cornerAnchor = anchorFromDragCenter(1018, 420, vp, 'bottom', true);
    expect(cornerAnchor.edge).toBe('right');
    expect(cornerAnchor.orientation).toBe('vertical');
    const expandedRect = computeClampedDockRect(cornerAnchor, 68, 620, vp);
    expect(expandedRect.left + expandedRect.width).toBeLessThanOrEqual(vp.width - 12);
    expect(expandedRect.top).toBeGreaterThanOrEqual(56);
    expect(expandedRect.top + expandedRect.height).toBeLessThanOrEqual(vp.height - 12);

    // Popover anchored beside right-edge vertical dock sits cleanly to the left of the dock
    const popPos = computePopoverStyleForDock(expandedRect, 'right', 300, 260, vp);
    expect(popPos.left + 300).toBeLessThanOrEqual(expandedRect.left);
    expect(popPos.left).toBeGreaterThanOrEqual(12);
    expect(popPos.top).toBeGreaterThanOrEqual(56);
  });

  it('computes distinct, velocity- and pressure-responsive acoustic targets per drawing instrument', () => {
    expect(strokeToolToSoundInstrument(StrokeTool.PENCIL)).toBe('pencil');
    expect(strokeToolToSoundInstrument(StrokeTool.PEN)).toBe('pen');
    expect(strokeToolToSoundInstrument(StrokeTool.MARKER)).toBe('marker');
    expect(strokeToolToSoundInstrument(StrokeTool.CRAYON)).toBe('crayon');
    expect(strokeToolToSoundInstrument(StrokeTool.ERASER)).toBe('eraser');

    // Near-zero speed gates smoothly to silence so stationary holds produce no noise
    const still = computeStrokeAcousticTargets(StrokeTool.PENCIL, 5, 0.5, 0.015);
    expect(still.primaryGain).toBe(0);
    expect(still.secondaryGain).toBe(0);

    // Distinct spectral characters: eraser < crayon < marker < pen < pencil (wet ink glides softer & warmer than dry graphite)
    const eraser = computeStrokeAcousticTargets(StrokeTool.ERASER, 400, 0.6, 0.025);
    const crayon = computeStrokeAcousticTargets(StrokeTool.CRAYON, 400, 0.6, 0.025);
    const marker = computeStrokeAcousticTargets(StrokeTool.MARKER, 400, 0.6, 0.025);
    const pencil = computeStrokeAcousticTargets(StrokeTool.PENCIL, 400, 0.6, 0.025);
    const pen = computeStrokeAcousticTargets(StrokeTool.PEN, 400, 0.6, 0.025);

    expect(eraser.primaryFreq).toBeLessThan(crayon.primaryFreq);
    expect(crayon.primaryFreq).toBeLessThan(marker.primaryFreq);
    expect(marker.primaryFreq).toBeLessThan(pen.primaryFreq);
    expect(pen.primaryFreq).toBeLessThan(pencil.primaryFreq);
    expect(pen.primaryGain).toBeLessThan(pencil.primaryGain * 0.6);

    // Faster strokes and higher pressure increase brightness, texture rate, & volume noticeably
    const slowPencil = computeStrokeAcousticTargets(StrokeTool.PENCIL, 120, 0.4, 0.015);
    const fastPencil = computeStrokeAcousticTargets(StrokeTool.PENCIL, 1000, 0.9, 0.015);
    expect(fastPencil.primaryFreq).toBeGreaterThan(slowPencil.primaryFreq * 1.35);
    expect(fastPencil.playbackRate).toBeGreaterThan(slowPencil.playbackRate * 1.3);
    expect(fastPencil.primaryGain).toBeGreaterThan(slowPencil.primaryGain * 2);
    // Controlled reduced ceiling so all brush sounds stay gentle without harshness
    expect(BRUSH_VOLUME_SCALE).toBeLessThan(0.6);
    expect(fastPencil.primaryGain).toBeLessThanOrEqual(0.25);
    const fastEraser = computeStrokeAcousticTargets(StrokeTool.ERASER, 1200, 1, 0.04);
    expect(fastEraser.primaryGain).toBeLessThanOrEqual(0.25);

    // Undo / Redo cues are safe to invoke even in headless environments without Web Audio
    expect(() => instrumentSound.playUndoSound()).not.toThrow();
    expect(() => instrumentSound.playRedoSound()).not.toThrow();
  });

  it('computes deterministic, effort-scaled refrigerator poses for My Book collage pages', () => {
    const range = { minLogOps: Math.log1p(2), maxLogOps: Math.log1p(120) };
    const small1 = computeCollagePagePose('art-cat-001', 0, 2, range);
    const small2 = computeCollagePagePose('art-cat-001', 0, 2, range);
    const large = computeCollagePagePose('art-rocket-002', 1, 120, range);

    expect(small1).toEqual(small2);
    expect(Math.abs(small1.rotateDeg)).toBeGreaterThanOrEqual(2.4);
    expect(Math.abs(small1.rotateDeg)).toBeLessThanOrEqual(10.2);
    expect(Math.abs(large.rotateDeg)).toBeGreaterThanOrEqual(2.4);
    expect(Math.abs(large.rotateDeg)).toBeLessThanOrEqual(10.2);
    expect(Math.abs(small1.offsetX)).toBeLessThanOrEqual(10);
    expect(Math.abs(small1.offsetY)).toBeLessThanOrEqual(12);
    expect(small1.zIndex).toBeGreaterThanOrEqual(1);
    expect(small1.zIndex).toBeLessThanOrEqual(5);

    // Drawings with far more fills/strokes appear noticeably larger on the fridge
    expect(small1.widthPx).toBeGreaterThanOrEqual(COLLAGE_MIN_WIDTH_PX);
    expect(large.widthPx).toBeLessThanOrEqual(COLLAGE_MAX_WIDTH_PX);
    expect(large.widthPx).toBeGreaterThan(small1.widthPx + 60);
    expect(['magnet', 'double-magnet', 'tape']).toContain(small1.fastener);
    expect(['magnet', 'double-magnet', 'tape']).toContain(large.fastener);

    // 2D skyline refrigerator layout breaks uniform rows, packs densely, and keeps all pages inside bounds
    const sampleOps = [2, 80, 10, 45, 5, 110, 18, 60, 25, 95, 8, 40];
    const sampleEntries = sampleOps.map((ops, idx) => ({
      id: `fridge-${idx}`,
      pose: computeCollagePagePose(`fridge-${idx}`, idx, ops, range),
      aspectRatio: idx % 3 === 0 ? 0.78 : idx % 3 === 1 ? 1.12 : 0.96,
    }));
    const layout = computeFridgeCollageLayout(sampleEntries, 960);
    expect(layout.items).toHaveLength(sampleEntries.length);
    expect(layout.totalHeight).toBeGreaterThan(300);
    const distinctYs = new Set(layout.items.map((p) => Math.round(p.y / 8)));
    expect(distinctYs.size).toBeGreaterThanOrEqual(5);
    let totalCardArea = 0;
    for (const placed of layout.items) {
      expect(placed.x).toBeGreaterThanOrEqual(0);
      expect(placed.x + placed.width).toBeLessThanOrEqual(960);
      expect(placed.y).toBeGreaterThanOrEqual(12);
      totalCardArea += placed.width * placed.estimatedHeight;
    }
    const coverageRatio = totalCardArea / (960 * (layout.totalHeight - 44));
    expect(coverageRatio).toBeGreaterThanOrEqual(0.65);

    // Pages stay dense without heavily covering neighboring drawings or opening a vertical canyon
    for (let i = 0; i < layout.items.length; i++) {
      const a = layout.items[i];
      for (let j = i + 1; j < layout.items.length; j++) {
        const b = layout.items[j];
        const ox = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
        const oy = Math.max(
          0,
          Math.min(a.y + a.estimatedHeight, b.y + b.estimatedHeight) - Math.max(a.y, b.y),
        );
        const minArea = Math.min(a.width * a.estimatedHeight, b.width * b.estimatedHeight);
        expect((ox * oy) / minArea).toBeLessThan(0.08);
      }
    }

    // No interior vertical strip should remain completely empty top-to-bottom across the collage
    const minX = Math.min(...layout.items.map((p) => p.x));
    const maxX = Math.max(...layout.items.map((p) => p.x + p.width));
    let maxEmptyStripPx = 0;
    let curEmptyStripPx = 0;
    for (let x = minX; x < maxX; x += 4) {
      const covered = layout.items.some((p) => x >= p.x && x <= p.x + p.width);
      if (covered) {
        curEmptyStripPx = 0;
      } else {
        curEmptyStripPx += 4;
        if (curEmptyStripPx > maxEmptyStripPx) maxEmptyStripPx = curEmptyStripPx;
      }
    }
    expect(maxEmptyStripPx).toBeLessThanOrEqual(24);

    // Excess white margins around collage thumbnails trim cleanly while preserving a slim paper border
    const w = 100;
    const h = 100;
    const blank = new Uint8ClampedArray(w * h * 4).fill(255);
    expect(computeTrimmedArtworkRect(blank, w, h)).toBeNull();

    const padded = new Uint8ClampedArray(w * h * 4).fill(255);
    for (let y = 25; y < 75; y++) {
      for (let x = 25; x < 75; x++) {
        const off = (y * w + x) * 4;
        padded[off] = 30;
        padded[off + 1] = 120;
        padded[off + 2] = 220;
      }
    }
    const trim = computeTrimmedArtworkRect(padded, w, h);
    expect(trim).not.toBeNull();
    expect(trim!.sx).toBeGreaterThanOrEqual(20);
    expect(trim!.sy).toBeGreaterThanOrEqual(20);
    expect(trim!.sw).toBeLessThanOrEqual(60);
    expect(trim!.sh).toBeLessThanOrEqual(60);
  });

  it('builds readable collision-free PNG filenames and merges canonical PNGs with dirty journal entries', async () => {
    const baseA = create(SavedArtworkSchema, {
      ...createNewArtwork({ sheetId: 'sleeping-cat', sheetTitle: 'Sleeping Cat!' }),
      id: 'artwork-1111-2222-abcd1234',
      updatedAtMs: 1000n,
    });
    const baseB = create(SavedArtworkSchema, {
      ...createNewArtwork({ sheetId: 'rocket', sheetTitle: 'Space Rocket' }),
      id: 'artwork-9999-8888-ef567890',
      updatedAtMs: 2000n,
    });
    const baseC = create(SavedArtworkSchema, {
      ...createNewArtwork({ sheetId: 'dino', sheetTitle: 'Happy Dino' }),
      id: 'artwork-4444-3333-00112233',
      updatedAtMs: 1500n,
    });

    expect(buildCanonicalPngFilename(baseA)).toBe('sleeping-cat-abcd1234.png');
    expect(buildCanonicalPngFilename(baseB)).toBe('space-rocket-ef567890.png');

    // Newer journal edit (e.g. crash mid-scribble before PNG idle flush) overrides stale PNG
    const newerJournalA = create(SavedArtworkSchema, {
      ...baseA,
      operations: [createFillOp({ x: 0.5, y: 0.5, color: '#FF0000', opacity: 1 })],
      cursor: 1,
      updatedAtMs: 3000n,
    });
    expect(isJournalNewerThanPng(newerJournalA, baseA)).toBe(true);
    expect(isJournalNewerThanPng(baseA, newerJournalA)).toBe(false);
    expect(isJournalNewerThanPng(baseA, baseA)).toBe(false);

    const merged = mergeStoredPngsAndJournal(
      [
        {
          filename: 'sleeping-cat-abcd1234.png',
          artwork: baseA,
          byteSize: 120_000,
          modifiedAtMs: 1000,
          previewUrl: 'app://colormesomething/__artworks/sleeping-cat-abcd1234.png?v=1000',
        },
        {
          filename: 'space-rocket-ef567890.png',
          artwork: baseB,
          byteSize: 180_000,
          modifiedAtMs: 2000,
          previewUrl: 'app://colormesomething/__artworks/space-rocket-ef567890.png?v=2000',
        },
      ],
      [
        {
          artwork: newerJournalA,
          byteSize: 2048,
          thumbnailDataUrl: 'data:image/jpeg;base64,thumb',
          needsPngSync: true,
        },
        {
          artwork: baseC,
          byteSize: 1024,
          needsPngSync: true,
        },
      ],
    );

    // Sorted newest-first: newerJournalA (3000) -> baseB (2000) -> baseC (1500)
    expect(merged.map((m) => m.artwork.id)).toEqual([baseA.id, baseB.id, baseC.id]);
    expect(merged[0].needsPngSync).toBe(true);
    expect(merged[0].artwork.cursor).toBe(1);
    expect(merged[0].pngFilename).toBe('sleeping-cat-abcd1234.png');
    expect(merged[1].needsPngSync).toBe(false);
    expect(merged[1].pngPreviewUrl).toContain('space-rocket-ef567890.png');
    expect(merged[2].needsPngSync).toBe(true);
    expect(merged[2].pngFilename).toBeUndefined();

    // Verify embedded PNG tEXt payload decoded directly via decodeEmbeddedArtworkText matches Swift bridge format
    const minPng = new Uint8Array([
      ...PNG_SIGNATURE,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
      0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
      0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde,
      0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44,
      0xae, 0x42, 0x60, 0x82,
    ]);
    const embeddedPng = await embedArtworkInPng(minPng, newerJournalA);
    const decoded = await extractArtworkFromPng(embeddedPng);
    expect(decoded?.id).toBe(newerJournalA.id);
    expect(decoded?.cursor).toBe(1);

    // Extract raw zTXt payload as Swift's NativePngStorage.extractEmbeddedText does (`ztxtb64:<b64>`)
    const view = new DataView(embeddedPng.buffer, embeddedPng.byteOffset, embeddedPng.byteLength);
    let offset = 8;
    let rawText = '';
    while (offset + 12 <= embeddedPng.length) {
      const len = view.getUint32(offset, false);
      const type = String.fromCharCode(...embeddedPng.subarray(offset + 4, offset + 8));
      if (type === 'zTXt') {
        const data = embeddedPng.subarray(offset + 8, offset + 8 + len);
        const nullIdx = data.indexOf(0);
        const kw = String.fromCharCode(...data.subarray(0, nullIdx));
        if (kw === PNG_ARTWORK_KEYWORD && data[nullIdx + 1] === 0) {
          rawText = `ztxtb64:${uint8ArrayToBase64(data.subarray(nullIdx + 2))}`;
        }
      }
      offset += 12 + len;
    }
    expect(rawText.startsWith('ztxtb64:')).toBe(true);
    const fromText = await decodeEmbeddedArtworkText(rawText);
    expect(fromText?.id).toBe(newerJournalA.id);
    expect(fromText?.operations.length).toBe(1);
  });
});

describe('Apple Pencil only mode & wrist-rejection interaction rules', () => {
  it('suppresses resting wrist touches on the canvas while popovers, eyedropper, or pencil are active', () => {
    expect(isPalmLikeTouch('touch', PALM_CONTACT_PX + 1, 20)).toBe(true);
    expect(isPalmLikeTouch('touch', 30, 30)).toBe(false);
    expect(isPalmLikeTouch('pen', 120, 120)).toBe(false);

    // Resting wrist while Tool Options or Color Picker popover is open in Apple Pencil Only mode
    expect(
      shouldSuppressCanvasTouch({
        pencilOnly: true,
        controlsOpen: true,
        eyedropperActive: false,
        penActive: false,
        lastPenUpAt: 0,
        now: 5000,
        width: 1,
        height: 1,
        activeTouchCount: 0,
      }),
    ).toBe(true);

    // Resting wrist while Eyedropper is active in Apple Pencil Only mode
    expect(
      shouldSuppressCanvasTouch({
        pencilOnly: true,
        controlsOpen: false,
        eyedropperActive: true,
        penActive: false,
        lastPenUpAt: 0,
        now: 5000,
        width: 1,
        height: 1,
        activeTouchCount: 0,
      }),
    ).toBe(true);

    // Resting wrist while Apple Pencil is down anywhere on screen or within lockout grace window
    expect(
      shouldSuppressCanvasTouch({
        pencilOnly: true,
        controlsOpen: false,
        eyedropperActive: false,
        penActive: true,
        lastPenUpAt: 0,
        now: 5000,
        width: 1,
        height: 1,
        activeTouchCount: 0,
      }),
    ).toBe(true);
    expect(
      shouldSuppressCanvasTouch({
        pencilOnly: true,
        controlsOpen: false,
        eyedropperActive: false,
        penActive: false,
        lastPenUpAt: 4900,
        now: 4900 + PEN_LOCKOUT_MS - 10,
        width: 20,
        height: 20,
        activeTouchCount: 0,
      }),
    ).toBe(true);

    // Intentional finger pan/pinch in Apple Pencil Only mode still works when no popover or pen is active,
    // including thumbs and angled fingertips on iPadOS (often 55-85px contact width)
    expect(
      shouldSuppressCanvasTouch({
        pencilOnly: true,
        controlsOpen: false,
        eyedropperActive: false,
        penActive: false,
        lastPenUpAt: 1000,
        now: 1000 + PEN_LOCKOUT_MS + 100,
        width: 24,
        height: 24,
        activeTouchCount: 0,
      }),
    ).toBe(false);
    expect(
      shouldSuppressCanvasTouch({
        pencilOnly: true,
        controlsOpen: false,
        eyedropperActive: false,
        penActive: false,
        lastPenUpAt: 1000,
        now: 1000 + PEN_LOCKOUT_MS + 100,
        width: 78,
        height: 78,
        activeTouchCount: 0,
      }),
    ).toBe(false);

    // Massive flat palm (>96px) is still dropped outright in Pencil Only mode
    expect(
      shouldDropCanvasTouch({
        pencilOnly: true,
        controlsOpen: false,
        eyedropperActive: false,
        penActive: false,
        lastPenUpAt: 0,
        now: 5000,
        width: RELAXED_PALM_CONTACT_PX + 10,
        height: 80,
        activeTouchCount: 0,
      }),
    ).toBe(true);

    // During open popovers or brief post-pen lockout, pointers are NOT dropped outright so a 2nd
    // finger can still promote directly into a 2-finger pinch-to-zoom, while pen-active touches are dropped
    expect(
      shouldDropCanvasTouch({
        pencilOnly: true,
        controlsOpen: true,
        eyedropperActive: false,
        penActive: false,
        lastPenUpAt: 0,
        now: 5000,
        width: 72,
        height: 72,
        activeTouchCount: 0,
      }),
    ).toBe(false);
    expect(
      shouldDropCanvasTouch({
        pencilOnly: true,
        controlsOpen: false,
        eyedropperActive: false,
        penActive: false,
        lastPenUpAt: 4900,
        now: 4900 + PEN_LOCKOUT_MS - 10,
        width: 72,
        height: 72,
        activeTouchCount: 0,
      }),
    ).toBe(false);
    expect(
      shouldDropCanvasTouch({
        pencilOnly: true,
        controlsOpen: false,
        eyedropperActive: false,
        penActive: true,
        lastPenUpAt: 0,
        now: 5000,
        width: 24,
        height: 24,
        activeTouchCount: 0,
      }),
    ).toBe(true);
  });

  it('prevents resting wrist touches from dismissing popovers or hijacking controls', () => {
    // In Apple Pencil Only mode, touch on canvas never dismisses open popovers, while pen and mouse do
    expect(
      shouldDismissPopoversOnOutsidePointerDown({
        pencilOnly: true,
        pointerType: 'touch',
        width: 1,
        height: 1,
        penActive: false,
      }),
    ).toBe(false);
    expect(
      shouldDismissPopoversOnOutsidePointerDown({
        pencilOnly: true,
        pointerType: 'pen',
        width: 1,
        height: 1,
        penActive: true,
      }),
    ).toBe(true);
    expect(
      shouldDismissPopoversOnOutsidePointerDown({
        pencilOnly: true,
        pointerType: 'mouse',
        width: 1,
        height: 1,
        penActive: false,
      }),
    ).toBe(true);

    // When Apple Pencil Only mode is OFF, deliberate finger taps dismiss popovers, but palms do not
    expect(
      shouldDismissPopoversOnOutsidePointerDown({
        pencilOnly: false,
        pointerType: 'touch',
        width: 24,
        height: 24,
        penActive: false,
      }),
    ).toBe(true);
    expect(
      shouldDismissPopoversOnOutsidePointerDown({
        pencilOnly: false,
        pointerType: 'touch',
        width: 72,
        height: 72,
        penActive: false,
      }),
    ).toBe(false);

    // Controls always accept pen, ignore touch during pen activity/lockout, and still allow deliberate finger taps
    expect(
      shouldIgnoreControlTouch({
        pencilOnly: true,
        pointerType: 'pen',
        width: 1,
        height: 1,
        penActive: true,
        lastPenUpAt: 0,
        now: 1000,
      }),
    ).toBe(false);
    expect(
      shouldIgnoreControlTouch({
        pencilOnly: true,
        pointerType: 'touch',
        width: 20,
        height: 20,
        penActive: true,
        lastPenUpAt: 0,
        now: 1000,
      }),
    ).toBe(true);
    expect(
      shouldIgnoreControlTouch({
        pencilOnly: true,
        pointerType: 'touch',
        width: 72,
        height: 72,
        penActive: false,
        lastPenUpAt: 1000,
        now: 1000 + PEN_LOCKOUT_MS + 50,
      }),
    ).toBe(false);
    expect(
      shouldIgnoreControlTouch({
        pencilOnly: true,
        pointerType: 'touch',
        width: 110,
        height: 110,
        penActive: false,
        lastPenUpAt: 0,
        now: 1000,
      }),
    ).toBe(true);

    // A fresh stylus or primary touch pointerdown recovers cleanly from stale pointers,
    // while secondary/stray finger touches never hijack an active pointer on color pickers or sliders
    expect(shouldTakeControlPointer(null, { id: 1, type: 'touch', isPrimary: true })).toBe(true);
    expect(shouldTakeControlPointer({ id: 1, type: 'touch' }, { id: 2, type: 'pen', isPrimary: true })).toBe(true);
    expect(shouldTakeControlPointer({ id: 2, type: 'pen' }, { id: 3, type: 'pen', isPrimary: true })).toBe(true);
    expect(shouldTakeControlPointer({ id: 2, type: 'pen' }, { id: 4, type: 'touch', isPrimary: true })).toBe(false);
    expect(shouldTakeControlPointer({ id: 1, type: 'touch' }, { id: 5, type: 'touch', isPrimary: false })).toBe(false);
    expect(shouldTakeControlPointer({ id: 1, type: 'touch' }, { id: 5, type: 'touch', isPrimary: true })).toBe(true);
  });

  it('arms press-and-hold eyedropper on a single spot for touch, mouse, and pen while cancelling on movement', () => {
    expect(HOLD_EYEDROPPER_MS).toBeGreaterThanOrEqual(850);
    expect(HOLD_EYEDROPPER_MOVE_TOL_PX).toBe(6);
    expect(HOLD_EYEDROPPER_MAX_TRAVEL_PX).toBeGreaterThanOrEqual(HOLD_EYEDROPPER_MOVE_TOL_PX);

    // Touch, primary mouse click, and stylus tip inside target arm the hold-eyedropper
    expect(
      canStartHoldEyedropper({
        pointerType: 'touch',
        button: 0,
        insideTarget: true,
        eyedropperActive: false,
      }),
    ).toBe(true);
    expect(
      canStartHoldEyedropper({
        pointerType: 'mouse',
        button: 0,
        insideTarget: true,
        eyedropperActive: false,
      }),
    ).toBe(true);
    expect(
      canStartHoldEyedropper({
        pointerType: 'pen',
        button: 0,
        insideTarget: true,
        eyedropperActive: false,
      }),
    ).toBe(true);
    expect(
      canStartHoldEyedropper({
        pointerType: 'pen',
        button: -1,
        insideTarget: true,
        eyedropperActive: false,
      }),
    ).toBe(true);

    // Secondary buttons, outside canvas, active eyedropper/render, Space pan, or Shift straight-line never arm it
    expect(
      canStartHoldEyedropper({
        pointerType: 'mouse',
        button: 2,
        insideTarget: true,
        eyedropperActive: false,
      }),
    ).toBe(false);
    expect(
      canStartHoldEyedropper({
        pointerType: 'pen',
        button: 2,
        insideTarget: true,
        eyedropperActive: false,
      }),
    ).toBe(false);
    expect(
      canStartHoldEyedropper({
        pointerType: 'mouse',
        button: 0,
        insideTarget: false,
        eyedropperActive: false,
      }),
    ).toBe(false);
    expect(
      canStartHoldEyedropper({
        pointerType: 'mouse',
        button: 0,
        insideTarget: true,
        eyedropperActive: true,
      }),
    ).toBe(false);
    expect(
      canStartHoldEyedropper({
        pointerType: 'mouse',
        button: 0,
        insideTarget: true,
        eyedropperActive: false,
        renderActive: true,
      }),
    ).toBe(false);
    expect(
      canStartHoldEyedropper({
        pointerType: 'mouse',
        button: 0,
        insideTarget: true,
        eyedropperActive: false,
        spacePressed: true,
      }),
    ).toBe(false);
    expect(
      canStartHoldEyedropper({
        pointerType: 'mouse',
        button: 0,
        insideTarget: true,
        eyedropperActive: false,
        shiftPressed: true,
      }),
    ).toBe(false);

    // Staying within tolerance preserves the hold; dragging past it cancels
    expect(isWithinHoldEyedropperTolerance(100, 100, 100, 100)).toBe(true);
    expect(isWithinHoldEyedropperTolerance(100, 100, 104, 104)).toBe(true);
    expect(isWithinHoldEyedropperTolerance(100, 100, 100 + HOLD_EYEDROPPER_MOVE_TOL_PX, 100)).toBe(true);
    expect(isWithinHoldEyedropperTolerance(100, 100, 100 + HOLD_EYEDROPPER_MOVE_TOL_PX + 1, 100)).toBe(false);
    expect(isWithinHoldEyedropperTolerance(100, 100, 106, 106)).toBe(false);
  });

  it('maps pointer-driven range slider positions cleanly to stepped brush size and opacity values', () => {
    // Brush size slider: min 0.008, max 0.085, step 0.002, track width 224px with 12px thumb radius (usable 200px)
    expect(
      computeRangeValueFromClientX({
        clientX: 112,
        rectLeft: 100,
        rectWidth: 224,
        min: 0.008,
        max: 0.085,
        step: 0.002,
        thumbRadiusPx: 12,
      }),
    ).toBe(0.008);
    expect(
      computeRangeValueFromClientX({
        clientX: 312,
        rectLeft: 100,
        rectWidth: 224,
        min: 0.008,
        max: 0.085,
        step: 0.002,
        thumbRadiusPx: 12,
      }),
    ).toBe(0.085);
    expect(
      computeRangeValueFromClientX({
        clientX: 212,
        rectLeft: 100,
        rectWidth: 224,
        min: 0.008,
        max: 0.085,
        step: 0.002,
        thumbRadiusPx: 12,
      }),
    ).toBe(0.046);

    // Opacity slider: min 0.1, max 1, step 0.05 (no float drift like 0.30000000000000004)
    expect(
      computeRangeValueFromClientX({
        clientX: 100 + 12 + 200 * ((0.3 - 0.1) / 0.9),
        rectLeft: 100,
        rectWidth: 224,
        min: 0.1,
        max: 1,
        step: 0.05,
        thumbRadiusPx: 12,
      }),
    ).toBe(0.3);
  });
});

describe('Mathematical complementary color suggestions & picture color extraction', () => {
  it('round-trips HSL and computes mathematically complementary suggestions distinct from existing colors', () => {
    const hsl = hexToHsl('#E63946');
    expect(colorDistance(hslToHex(hsl.h, hsl.s, hsl.l), '#E63946')).toBeLessThan(3);
    expect(COLOR_PICKER_GRID).toHaveLength(70);

    // Pure warm red (#FF3333, hue ~0°) -> first suggestion must be its 180° cyan complement (~180°)
    const fromRed = suggestComplementaryColors(['#FF3333'], { count: 8 });
    expect(fromRed).toHaveLength(8);
    const firstHue = hexToHsl(fromRed[0].hex).h;
    expect(Math.abs(firstHue - 180)).toBeLessThan(6);

    // Palette + picture suggestions never duplicate excluded existing colors and stay mutually distinct
    const existingPalette = ['#E63946', '#F4A261', '#E9C46A', '#2A9D8F', '#264653', '#FFFFFF'];
    const suggestions = suggestComplementaryColors(existingPalette, {
      excludeColors: existingPalette,
      count: 8,
    });
    expect(suggestions).toHaveLength(8);
    for (const s of suggestions) {
      expect(existingPalette).not.toContain(s.hex);
    }
    const uniqueHexes = new Set(suggestions.map((s) => s.hex));
    expect(uniqueHexes.size).toBe(8);

    // Live single-color harmonies start with the exact 180° complement
    const blueHarmonies = getHarmoniesForColor('#2563EB');
    expect(blueHarmonies.length).toBeGreaterThanOrEqual(6);
    const blueHue = hexToHsl('#2563EB').h;
    const compHue = hexToHsl(blueHarmonies[0].hex).h;
    const hueDiff = Math.abs((((compHue - blueHue) % 360) + 360) % 360 - 180);
    expect(hueDiff).toBeLessThan(5);

    // Neutral-only sources still return a full set of vibrant complementary accents
    expect(suggestComplementaryColors(['#1C1C1E', '#FFFFFF'], { count: 6 })).toHaveLength(6);

    // Persisted color picker view preferences parse cleanly and fall back safely on invalid values
    expect(parseColorPickerPrefs(JSON.stringify({ mode: 'suggested', suggestionSource: 'page' }))).toEqual({
      mode: 'suggested',
      suggestionSource: 'page',
    });
    expect(parseColorPickerPrefs(JSON.stringify({ mode: 'sliders', suggestionSource: 'palette' }))).toEqual({
      mode: 'sliders',
      suggestionSource: 'palette',
    });
    expect(parseColorPickerPrefs('{"mode":"invalid","suggestionSource":"nope"}')).toEqual({
      mode: 'grid',
      suggestionSource: 'auto',
    });
    expect(parseColorPickerPrefs(null)).toEqual({
      mode: 'grid',
      suggestionSource: 'auto',
    });
  });

  it('extracts colors used on the picture weighted by fills, ignoring eraser strokes and undone ops', () => {
    const base = createNewArtwork({ sheetId: 'squirrel', sheetTitle: 'Squirrel' });
    const artwork = create(SavedArtworkSchema, {
      ...base,
      operations: [
        createStrokeOp({
          tool: StrokeTool.PENCIL,
          color: '#2B9348',
          opacity: 1,
          size: 0.02,
          seed: 1,
          points: [{ x: 0.2, y: 0.2, pressure: 0.5, tilt: 0 }],
        }),
        createFillOp({ x: 0.5, y: 0.5, color: '#E63946', opacity: 1 }),
        createStrokeOp({
          tool: StrokeTool.ERASER,
          color: '#000000',
          opacity: 1,
          size: 0.04,
          seed: 2,
          points: [{ x: 0.3, y: 0.3, pressure: 0.5, tilt: 0 }],
        }),
        // Undone op beyond cursor (should be ignored)
        createFillOp({ x: 0.6, y: 0.6, color: '#8338EC', opacity: 1 }),
      ],
      cursor: 3,
    });

    const used = extractArtworkUsedColors(artwork);
    // Fill (#E63946, weight 2) ranks ahead of Pencil (#2B9348, weight 1); Eraser and undone op excluded
    expect(used).toEqual(['#E63946', '#2B9348']);
  });
});

describe('Clipboard image paste extraction', () => {
  it('extracts image files, inline SVG text, and HTML data-URL images from clipboard data', async () => {
    const samplePng = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'image.png', {
      type: 'image/png',
    });

    // 1. Direct image item in clipboardData.items (e.g. screenshot or Copy Image)
    const fromItems = extractFileFromClipboardData({
      items: [{ kind: 'file', type: 'image/png', getAsFile: () => samplePng }],
    });
    expect(fromItems).toBe(samplePng);

    // 1b. Multi-file drag extraction returns all dropped files in order
    const secondPng = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d])], 'second.png', {
      type: 'image/png',
    });
    const multiFromItems = extractFilesFromTransferData({
      items: [
        { kind: 'file', type: 'image/png', getAsFile: () => samplePng },
        { kind: 'string', type: 'text/plain', getAsFile: () => null },
        { kind: 'file', type: 'image/png', getAsFile: () => secondPng },
      ],
    });
    expect(multiFromItems).toEqual([samplePng, secondPng]);
    expect(extractFilesFromTransferData({ files: [samplePng, secondPng] })).toEqual([
      samplePng,
      secondPng,
    ]);

    // 2. Inline SVG markup pasted as plain text
    const svgText = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>';
    const fromSvgText = extractFileFromClipboardData({
      getData: (fmt) => (fmt === 'text/plain' ? svgText : ''),
    });
    expect(fromSvgText?.type).toBe('image/svg+xml');
    expect(await fromSvgText?.text()).toBe(svgText);

    // 3. HTML <img src="data:image/png;base64,..."> fallback
    const b64Png = 'iVBORw0KGgo=';
    const fromHtml = extractFileFromClipboardData({
      getData: (fmt) =>
        fmt === 'text/html' ? `<img src="data:image/png;base64,${b64Png}" alt="copy" />` : '',
    });
    expect(fromHtml?.type).toBe('image/png');
    expect(fromHtml?.size).toBe(8);

    // 4. Plain non-image text returns null (does not hijack normal text paste)
    expect(
      extractFileFromClipboardData({
        getData: (fmt) => (fmt === 'text/plain' ? 'just some text' : ''),
      }),
    ).toBeNull();

    // 5. Direct data URL decoding & clean title normalization
    const decoded = fileFromImageDataUrl(`data:image/webp;base64,${b64Png}`);
    expect(decoded?.name).toBe('pasted-image.webp');
    expect(resolveImportedSheetTitle('image.png', 'paste')).toBe('Pasted Page');
    expect(resolveImportedSheetTitle('happy_dragon.png', 'paste')).toBe('happy dragon');
    expect(resolveImportedSheetTitle('', 'drop')).toBe('Custom Page');

    // 6. iPadOS dragover detection accepts Photos/Safari MIME types and empty types lists
    expect(isLikelyImportableDrag({ types: ['Files'] })).toBe(true);
    expect(isLikelyImportableDrag({ types: ['image/png'] })).toBe(true);
    expect(isLikelyImportableDrag({ types: ['text/html'] })).toBe(true);
    expect(isLikelyImportableDrag({ types: ['public.heic'] })).toBe(true);
    expect(isLikelyImportableDrag({ types: [] })).toBe(true);
    expect(isLikelyImportableDrag({ types: ['text/plain'] })).toBe(false);

    // 7. Remote Safari dragged <img src="https://..."> and uri-list extraction
    expect(
      extractImageUrlFromTransfer({
        getData: (fmt) =>
          fmt === 'text/html'
            ? '<img src="https://example.com/art/dragon.png?size=large&amp;v=2" />'
            : '',
      }),
    ).toBe('https://example.com/art/dragon.png?size=large&v=2');
    expect(
      extractImageUrlFromTransfer({
        getData: (fmt) =>
          fmt === 'text/uri-list' ? '# comment\nhttps://example.com/cat.webp\n' : '',
      }),
    ).toBe('https://example.com/cat.webp');

    // 8. Native iOS UIDropInteraction base64 payload decoding
    const nativeFile = fileFromNativeDropPayload({
      filename: 'IMG_1234.png',
      mimeType: 'image/png',
      base64: b64Png,
    });
    expect(nativeFile?.name).toBe('IMG_1234.png');
    expect(nativeFile?.type).toBe('image/png');
    expect(nativeFile?.size).toBe(8);
  });
});

describe('Marching Squares Bezier line-art vectorization', () => {
  it('reinforces 1px hairlines without bloating thick shapes and traces unbroken smooth Bezier contours', () => {
    // 32x32 mask containing a 1px diagonal line and a 7x7 solid square
    const w = 32;
    const h = 32;
    const mask = new Uint8Array(w * h);
    for (let i = 4; i <= 14; i++) {
      mask[i * w + i] = 1; // 1px diagonal
    }
    for (let y = 20; y <= 26; y++) {
      for (let x = 20; x <= 26; x++) {
        mask[y * w + x] = 1; // 7x7 solid square
      }
    }

    const reinforced = reinforceThinBinaryStrokes(mask, w, h);
    // 1px diagonal gets 4-neighbor reinforcement
    expect(reinforced[8 * w + 9]).toBe(1);
    expect(reinforced[9 * w + 8]).toBe(1);
    // 7x7 solid square stays strictly bounded (pixel just outside at (19, 23) stays 0)
    expect(reinforced[23 * w + 19]).toBe(0);

    const svg = vectorizeBinaryMaskToSvg(mask, w, h);
    expect(svg).toContain('fill-rule="evenodd"');
    expect(svg).toMatch(/[Qq]/);
    expect(svg).not.toContain('<image');
    // Exactly 2 closed contours: one unbroken diagonal stroke + one rounded square
    const subpathCount = (svg.match(/Z/g) || []).length;
    expect(subpathCount).toBe(2);
  });

  it('preserves nested hollow rings with evenodd topology and vectorizes B&W scans smoothly', () => {
    // 48x48 hollow circle ring (outer radius 18, inner radius 13)
    const w = 48;
    const h = 48;
    const ring = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const d = Math.hypot(x - 24, y - 24);
        if (d >= 13 && d <= 18) ring[y * w + x] = 1;
      }
    }

    const ringSvg = vectorizeBinaryMaskToSvg(ring, w, h);
    // Outer contour + inner hole contour = 2 closed Bezier subpaths
    expect((ringSvg.match(/Z/g) || []).length).toBe(2);

    // Anti-aliased B&W RGBA scan of the same ring -> smooth Bezier SVG
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const d = Math.hypot(x - 24, y - 24);
        const edgeDist = Math.abs(d - 15.5);
        const ink = Math.max(0, Math.min(1, 2.5 - edgeDist));
        const gray = Math.round(255 * (1 - ink));
        const o = (y * w + x) * 4;
        rgba[o] = gray;
        rgba[o + 1] = gray;
        rgba[o + 2] = gray;
        rgba[o + 3] = 255;
      }
    }
    const bwSvg = vectorizeBwRgbaToSvg(rgba, w, h);
    expect(bwSvg).toContain('fill-rule="evenodd"');
    expect(bwSvg).toMatch(/[Qq]/);
    expect((bwSvg.match(/Z/g) || []).length).toBe(2);

    // Pure white RGBA buffer produces a clean empty SVG without throwing
    const blank = new Uint8ClampedArray(16 * 16 * 4).fill(255);
    const blankSvg = vectorizeBwRgbaToSvg(blank, 16, 16);
    expect(blankSvg).toContain('<svg');
    expect(blankSvg).not.toContain('<path');
  });

  it('computes Shift-constrained straight-line endpoints with gentle cardinal snap', () => {
    const anchor = { x: 0.2, y: 0.3 };
    // Nearly horizontal (~1.1 deg) snaps cleanly to exact horizontal
    expect(computeStraightLineEndpoint(anchor, 0.7, 0.31, 1000, 1000)).toEqual({
      x: 0.7,
      y: 0.3,
    });
    // Nearly vertical (~1.1 deg) snaps cleanly to exact vertical
    expect(computeStraightLineEndpoint(anchor, 0.21, 0.8, 1000, 1000)).toEqual({
      x: 0.2,
      y: 0.8,
    });
    // Arbitrary diagonal stays unconstrained at the exact target
    expect(computeStraightLineEndpoint(anchor, 0.65, 0.55, 1000, 1000)).toEqual({
      x: 0.65,
      y: 0.55,
    });
  });

  it('pins curated featured picks at the top of All and leads individual category tabs with new artwork', () => {
    expect(COLORING_SHEETS.length).toBe(CATEGORY_ORDERED_SHEETS.length);
    expect(new Set(COLORING_SHEETS.map((s) => s.id)).size).toBe(COLORING_SHEETS.length);
    expect(COLORING_SHEETS[0].id).toBe('color-me-something-logo');

    const expectedFeaturedIds = Object.values(FEATURED_ALL_IDS_BY_CATEGORY).flat();
    const showcase = COLORING_SHEETS.slice(0, expectedFeaturedIds.length);
    const showcaseIds = new Set(showcase.map((s) => s.id));
    for (const id of expectedFeaturedIds) {
      expect(showcaseIds.has(id), `featured sheet ${id} should be pinned in the top showcase`).toBe(true);
    }

    // Logo leads nature; newly added artwork leads every individual category tab (after logo in nature)
    expect(CATEGORY_ORDERED_SHEETS.find((s) => s.category === 'nature')?.id).toBe(
      'color-me-something-logo',
    );
    for (const cat of [
      'animals',
      'nature',
      'vehicles',
      'people',
      'everyday',
      'mythical',
      'holidays',
      'space',
      'food',
      'patterns',
      'shapes',
    ] as const) {
      const inCat = CATEGORY_ORDERED_SHEETS.filter((s) => s.category === cat);
      const firstNonLogo = inCat.find((s) => s.id !== 'color-me-something-logo');
      expect(firstNonLogo?.addedAt, `newest artwork should lead ${cat}`).toBeTruthy();
    }

    // Never place two sheets from the same category back-to-back in the top rows
    const top24 = COLORING_SHEETS.slice(0, 24);
    for (let i = 1; i < top24.length; i++) {
      expect(top24[i].category).not.toBe(top24[i - 1].category);
    }

    // When Pokémon are enabled, Pikachu and Glaceon lead All and remaining Pokémon are not sequential
    if (INCLUDE_POKEMON) {
      const allPokemonInAll = COLORING_SHEETS.filter((s) => s.category === 'pokemon');
      expect(allPokemonInAll.slice(0, 2).map((s) => s.id)).toEqual([
        'pokemon-dw-25',
        'pokemon-dw-471',
      ]);
      const nextFiveTitles = allPokemonInAll.slice(2, 7).map((s) => s.title.toLowerCase());
      expect(nextFiveTitles).not.toEqual([
        'bulbasaur',
        'ivysaur',
        'venusaur',
        'charmander',
        'charmeleon',
      ]);
    }
  });

  it('resolves native Apple Pencil double-tap, squeeze, and barrel-roll nib angles cleanly', () => {
    // Double-tap switchEraser toggles between active tool and eraser
    expect(
      resolveNativePencilAction({
        action: 'switchEraser',
        activeTool: 'pencil',
        previousTool: 'fill',
        previousNonEraserTool: 'pencil',
        dockCollapsed: false,
        colorPickerOpen: false,
        toolOptionsOpen: false,
      }),
    ).toEqual({ type: 'selectTool', tool: 'eraser' });
    expect(
      resolveNativePencilAction({
        action: 'switchEraser',
        activeTool: 'eraser',
        previousTool: 'pencil',
        previousNonEraserTool: 'pencil',
        dockCollapsed: false,
        colorPickerOpen: false,
        toolOptionsOpen: false,
      }),
    ).toEqual({ type: 'selectTool', tool: 'pencil' });

    // Switch previous toggles between any two recent tools
    expect(
      resolveNativePencilAction({
        action: 'switchPrevious',
        activeTool: 'marker',
        previousTool: 'pen',
        previousNonEraserTool: 'marker',
        dockCollapsed: false,
        colorPickerOpen: false,
        toolOptionsOpen: false,
      }),
    ).toEqual({ type: 'selectTool', tool: 'pen' });

    // Squeeze contextual palette expands collapsed dock, closes open popovers, or opens options
    expect(
      resolveNativePencilAction({
        action: 'showContextualPalette',
        activeTool: 'pen',
        previousTool: 'pencil',
        previousNonEraserTool: 'pen',
        dockCollapsed: true,
        colorPickerOpen: false,
        toolOptionsOpen: false,
      }),
    ).toEqual({ type: 'expandAndOpenColorPicker' });
    expect(
      resolveNativePencilAction({
        action: 'showContextualPalette',
        activeTool: 'pen',
        previousTool: 'pencil',
        previousNonEraserTool: 'pen',
        dockCollapsed: false,
        colorPickerOpen: true,
        toolOptionsOpen: false,
      }),
    ).toEqual({ type: 'closePopovers' });
    expect(
      resolveNativePencilAction({
        action: 'showContextualPalette',
        activeTool: 'pen',
        previousTool: 'pencil',
        previousNonEraserTool: 'pen',
        dockCollapsed: false,
        colorPickerOpen: false,
        toolOptionsOpen: false,
      }),
    ).toEqual({ type: 'toggleToolOptions' });

    // Barrel roll rotates Ink Pen & Marker nib angles cleanly and round-trips through Protobuf
    expect(resolveNibAngle(INK_NIB_ANGLE, 0)).toBe(INK_NIB_ANGLE);
    expect(resolveNibAngle(INK_NIB_ANGLE, 90)).toBeCloseTo(INK_NIB_ANGLE + Math.PI / 2, 5);
    const defaultNib = computeInkNibOffset(10, 0, 10);
    const rolledNib = computeInkNibOffset(10, 0, 10, undefined, resolveNibAngle(INK_NIB_ANGLE, 90));
    expect(Math.hypot(rolledNib.x - defaultNib.x, rolledNib.y - defaultNib.y)).toBeGreaterThan(2);

    const art = createNewArtwork({ sheetId: 'squirrel', sheetTitle: 'Squirrel' });
    art.operations.push(
      createStrokeOp({
        tool: StrokeTool.PEN,
        color: '#18181B',
        opacity: 1,
        size: 0.02,
        seed: 7,
        points: [
          { x: 0.2, y: 0.2, pressure: 0.7, tilt: 0.1, dtMs: 0, twist: 45 },
          { x: 0.4, y: 0.4, pressure: 0.7, tilt: 0.1, dtMs: 16, twist: 135 },
        ],
      }),
    );
    const roundTripped = decodeArtwork(encodeArtwork(art));
    const op = roundTripped.operations[0].action;
    expect(op.case).toBe('stroke');
    if (op.case === 'stroke') {
      expect(op.value.points[0].twist).toBeCloseTo(45, 2);
      expect(op.value.points[1].twist).toBeCloseTo(135, 2);
    }
  });

  it('builds collision-free titles and upserts custom coloring page templates into My Pages', () => {
    expect(buildCustomTemplateTitle('Blank Page', true, [])).toBe('My Drawing');
    expect(buildCustomTemplateTitle('Blank Page', true, ['My Drawing'])).toBe('My Drawing 2');
    expect(buildCustomTemplateTitle('Friendly Fox', false, [])).toBe('Friendly Fox Template');
    expect(
      buildCustomTemplateTitle('Friendly Fox', false, ['Friendly Fox Template']),
    ).toBe('Friendly Fox Template 2');

    const first = upsertCustomTemplateInCategories(
      [],
      {
        id: 't1',
        title: 'My Drawing',
        difficulty: 'medium',
        svgUrl: '',
        inlineSvg: '<svg viewBox="0 0 100 100"></svg>',
      },
      1000,
    );
    expect(first.updatedCategory.id).toBe(CUSTOM_TEMPLATES_CATEGORY_ID);
    expect(first.updatedCategory.label).toBe(CUSTOM_TEMPLATES_CATEGORY_LABEL);
    expect(first.nextCategories).toHaveLength(1);
    expect(first.updatedCategory.sheets.map((s) => s.id)).toEqual(['t1']);

    const second = upsertCustomTemplateInCategories(
      first.nextCategories,
      {
        id: 't2',
        title: 'My Drawing 2',
        difficulty: 'medium',
        svgUrl: '',
        inlineSvg: '<svg viewBox="0 0 100 100"></svg>',
      },
      2000,
    );
    expect(second.nextCategories).toHaveLength(1);
    expect(second.updatedCategory.sheets.map((s) => s.id)).toEqual(['t2', 't1']);

    const afterEdit = updateSheetInCustomCategory(
      second.nextCategories,
      CUSTOM_TEMPLATES_CATEGORY_ID,
      't1',
      { title: 'Renamed Template' },
      2500,
    );
    expect(afterEdit.updatedCategory?.sheets.find((s) => s.id === 't1')?.title).toBe(
      'Renamed Template',
    );

    const afterDelete = removeSheetFromCustomCategory(
      afterEdit.nextCategories,
      CUSTOM_TEMPLATES_CATEGORY_ID,
      't2',
      3000,
    );
    expect(afterDelete.updatedCategory?.sheets.map((s) => s.id)).toEqual(['t1']);
    expect(afterDelete.nextCategories).toHaveLength(1);
  });

  it('tracks active built-in sheet usage once on web and stays disabled on native/custom sheets', () => {
    resetReportedActiveSheetsForTests();
    const sent: Array<{ name: string; options?: { props?: Record<string, string> } }> = [];
    const client = {
      sendEvent: (name: string, options?: { props?: Record<string, string> }) => {
        sent.push({ name, options });
      },
    };

    // Below threshold does not fire
    expect(
      trackActiveSheetUsage(
        {
          artworkId: 'art-1',
          sheetId: 'space-black-hole',
          hasCustomSheet: false,
          operationCount: ACTIVE_SHEET_MIN_OPS - 1,
          traceMode: false,
        },
        { enabled: true, isNative: false, client },
      ),
    ).toBe(false);
    expect(sent).toHaveLength(0);

    // Fires once when hitting active threshold on web
    expect(
      trackActiveSheetUsage(
        {
          artworkId: 'art-1',
          sheetId: 'space-black-hole',
          hasCustomSheet: false,
          operationCount: ACTIVE_SHEET_MIN_OPS,
          traceMode: true,
        },
        { enabled: true, isNative: false, client },
      ),
    ).toBe(true);
    expect(sent).toEqual([
      {
        name: 'sheet_active',
        options: {
          props: {
            sheet: 'space-black-hole',
            category: 'space',
            mode: 'trace',
          },
        },
      },
    ]);

    // Subsequent strokes on the same drawing do not duplicate
    expect(
      trackActiveSheetUsage(
        {
          artworkId: 'art-1',
          sheetId: 'space-black-hole',
          hasCustomSheet: false,
          operationCount: ACTIVE_SHEET_MIN_OPS + 5,
          traceMode: true,
        },
        { enabled: true, isNative: false, client },
      ),
    ).toBe(false);
    expect(sent).toHaveLength(1);

    // Disabled on native / store builds and skipped for custom uploaded sheets
    expect(
      trackActiveSheetUsage(
        {
          artworkId: 'art-2',
          sheetId: 'space-black-hole',
          hasCustomSheet: false,
          operationCount: 10,
          traceMode: false,
        },
        { enabled: false, isNative: false, client },
      ),
    ).toBe(false);
    expect(
      trackActiveSheetUsage(
        {
          artworkId: 'art-3',
          sheetId: 'space-black-hole',
          hasCustomSheet: false,
          operationCount: 10,
          traceMode: false,
        },
        { enabled: true, isNative: true, client },
      ),
    ).toBe(false);
    expect(
      trackActiveSheetUsage(
        {
          artworkId: 'art-4',
          sheetId: 'custom-upload-1',
          hasCustomSheet: true,
          operationCount: 10,
          traceMode: false,
        },
        { enabled: true, isNative: false, client },
      ),
    ).toBe(false);
    expect(sent).toHaveLength(1);
  });
});

describe('Compact stroke compression, delta packing, and legacy PNG compatibility', () => {
  it('simplifies dense collinear strokes while preserving corners, pressure spikes, and Pen timing', () => {
    // 100-point straight line with a pressure spike in the middle
    const pts = Array.from({ length: 100 }, (_, i) => ({
      x: 0.1 + (i / 99) * 0.8,
      y: 0.5,
      pressure: i === 50 ? 0.95 : 0.4,
      tilt: 0.1,
      dtMs: i === 0 ? 0 : 8,
      twist: 0,
    }));

    const simplified = simplifyStrokePoints(pts, StrokeTool.PEN);
    expect(simplified.length).toBeLessThan(15);
    expect(simplified[0].x).toBeCloseTo(0.1, 6);
    expect(simplified[simplified.length - 1].x).toBeCloseTo(0.9, 6);
    // Preserves the pressure peak at x = 0.5
    expect(simplified.some((p) => p.pressure > 0.9)).toBe(true);
    // Preserves total elapsed time across dropped intermediate points
    const totalDtBefore = pts.reduce((acc, p) => acc + p.dtMs, 0);
    const totalDtAfter = simplified.reduce((acc, p) => acc + (p.dtMs ?? 0), 0);
    expect(totalDtAfter).toBeCloseTo(totalDtBefore, 3);
  });

  it('packs and unpacks 2nd-order delta coordinates accurately and elides unused/constant streams', () => {
    const markerPts = Array.from({ length: 60 }, (_, i) => ({
      x: 0.1 + Math.cos(i * 0.08) * 0.25 + 0.3,
      y: 0.5 + Math.sin(i * 0.08) * 0.25,
      pressure: 0.65,
      tilt: 0.3,
      dtMs: 12,
      twist: 45,
    }));

    const packedMarker = packStrokePoints(markerPts, StrokeTool.MARKER);
    expect(packedMarker.count).toBe(60);
    expect(packedMarker.dp).toHaveLength(0); // constant pressure elided
    expect(packedMarker.dtilt).toHaveLength(0); // marker ignores tilt
    expect(packedMarker.dtMs).toHaveLength(0); // marker ignores dtMs
    expect(packedMarker.dtwist).toHaveLength(0); // marker ignores twist

    const unpacked = unpackStrokePoints(packedMarker);
    expect(unpacked).toHaveLength(60);
    for (let i = 0; i < markerPts.length; i++) {
      expect(Math.abs(unpacked[i].x - markerPts[i].x)).toBeLessThan(1 / 16384);
      expect(Math.abs(unpacked[i].y - markerPts[i].y)).toBeLessThan(1 / 16384);
      expect(unpacked[i].pressure).toBeCloseTo(0.65, 3);
    }

    // Pen preserves tilt, dtMs, and barrel roll twist
    const penPts = [
      { x: 0.2, y: 0.2, pressure: 0.3, tilt: 0.15, dtMs: 0, twist: 350 },
      { x: 0.3, y: 0.25, pressure: 0.7, tilt: 0.45, dtMs: 14, twist: 10 },
      { x: 0.45, y: 0.35, pressure: 0.5, tilt: 0.25, dtMs: 22, twist: 30 },
    ];
    const unpackedPen = unpackStrokePoints(packStrokePoints(penPts, StrokeTool.PEN));
    expect(unpackedPen[0].twist).toBe(350);
    expect(unpackedPen[1].twist).toBe(10);
    expect(unpackedPen[2].twist).toBe(30);
    expect(unpackedPen[1].dtMs).toBe(14);
    expect(unpackedPen[2].dtMs).toBe(22);
    expect(unpackedPen[1].tilt).toBeCloseTo(0.45, 3);
  });

  it('shrinks dense stroke PNGs dramatically vs legacy gzb64 ProtoJSON and still decodes legacy chunks', async () => {
    const basePng = buildMinimal1x1Png();
    const base = createNewArtwork({ sheetId: 'blank-page', sheetTitle: 'Dense Drawing' });
    const ops = Array.from({ length: 12 }, (_, s) => {
      const points = Array.from({ length: 400 }, (_, i) => {
        const t = i / 399;
        return {
          x: 0.1 + t * 0.8,
          y: 0.1 + s * 0.06 + Math.sin(t * Math.PI * 4) * 0.03,
          pressure: 0.5 + Math.sin(t * Math.PI) * 0.35,
          tilt: 0.2,
          dtMs: i === 0 ? 0 : 8,
          twist: 0,
        };
      });
      return createStrokeOp({
        tool: StrokeTool.PENCIL,
        color: '#1C1C1E',
        opacity: 1,
        size: 0.02,
        seed: 100 + s,
        points,
      });
    });

    const artwork = create(SavedArtworkSchema, {
      ...base,
      operations: ops,
      cursor: ops.length,
    });

    // Compare compact zTXt PNG vs legacy gzb64 ProtoJSON size
    const legacyGz = await encodeArtworkGzippedJson(artwork);
    const legacyB64Len = Math.ceil((legacyGz.byteLength * 4) / 3);
    const embeddedPng = await embedArtworkInPng(basePng, artwork);
    const ztxtOverhead = embeddedPng.byteLength - basePng.byteLength;
    expect(ztxtOverhead).toBeLessThan(legacyB64Len / 4);

    // Round-trip compact storage and hydrate seamlessly
    const compact = compactArtworkForStorage(artwork);
    const hydrated = hydrateArtworkFromStorage(compact);
    expect(hydrated.operations).toHaveLength(12);
    if (hydrated.operations[0].action.case === 'stroke') {
      expect(hydrated.operations[0].action.value.points).toHaveLength(400);
    }

    // Legacy gzb64 tEXt text payload remains decodable
    const legacyText = `gzb64:${uint8ArrayToBase64(legacyGz)}`;
    const fromLegacy = await decodeEmbeddedArtworkText(legacyText);
    expect(fromLegacy?.id).toBe(artwork.id);
    expect(fromLegacy?.operations).toHaveLength(12);

    // Build a genuine legacy tEXt PNG and verify automatic in-place upgrade to zTXt preserves pixels
    const kwBytes = new TextEncoder().encode(PNG_ARTWORK_KEYWORD);
    const valBytes = new TextEncoder().encode(legacyText);
    const textLen = kwBytes.length + 1 + valBytes.length;
    const legacyChunk = new Uint8Array(12 + textLen);
    const legacyView = new DataView(legacyChunk.buffer);
    legacyView.setUint32(0, textLen, false);
    legacyChunk.set(new TextEncoder().encode('tEXt'), 4);
    legacyChunk.set(kwBytes, 8);
    legacyChunk[8 + kwBytes.length] = 0;
    legacyChunk.set(valBytes, 9 + kwBytes.length);
    legacyView.setUint32(8 + textLen, crc32(legacyChunk, 4, 8 + textLen), false);

    // Splice legacyChunk right before IEND (last 12 bytes of basePng)
    const iendOffset = basePng.length - 12;
    const legacyPng = new Uint8Array(basePng.length + legacyChunk.length);
    legacyPng.set(basePng.subarray(0, iendOffset), 0);
    legacyPng.set(legacyChunk, iendOffset);
    legacyPng.set(basePng.subarray(iendOffset), iendOffset + legacyChunk.length);

    expect(hasLegacyArtworkChunk(legacyPng)).toBe(true);
    const upgraded = await upgradeLegacyPngBytes(legacyPng);
    expect(upgraded).not.toBeNull();
    expect(hasLegacyArtworkChunk(upgraded!)).toBe(false);
    expect(upgraded!.byteLength).toBeLessThan(legacyPng.byteLength / 3);
    // Re-running upgrade on an already-migrated zTXt PNG is a no-op
    expect(await upgradeLegacyPngBytes(upgraded!)).toBeNull();
    // Pixel prefix (IHDR + IDAT) is untouched byte-for-byte
    expect(upgraded!.subarray(0, iendOffset)).toEqual(basePng.subarray(0, iendOffset));
    const upgradedArt = await extractArtworkFromPng(upgraded!);
    expect(upgradedArt?.id).toBe(artwork.id);
    expect(upgradedArt?.operations).toHaveLength(12);
  });

  it('omits trademarked cartoon characters and includes curated multi-style original sheets', () => {
    const ids = new Set(COLORING_SHEETS.map((s) => s.id));
    expect(ids.has('people-powerpuff-bubbles')).toBe(false);
    expect(ids.has('people-powerpuff-buttercup')).toBe(false);
    expect(ids.has('people-powerpuff-blossom')).toBe(false);
    expect(ids.has('everyday-cozy-rainy-window')).toBe(true);
    expect(ids.has('space-nordic-mars-poster')).toBe(true);
    expect(ids.has('patterns-stained-glass-sun-moon')).toBe(true);
  });

  it('persists and restores selected dock tool, color, swatch index, sizes, and opacities per drawing', () => {
    const store = new Map<string, string>();
    const mockStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    };

    const keyA = getStudioPrefsKey({ id: 'art-torus', sheetId: 'shapes-torus', hasEdits: true });
    const keyB = getStudioPrefsKey({ id: 'art-bubbles', sheetId: 'people-powerpuff-bubbles', hasEdits: true });
    const keyFresh = getStudioPrefsKey({ id: 'tmp-1', sheetId: 'ipad-apple', hasEdits: false });

    expect(keyA).toBe('art:art-torus');
    expect(keyFresh).toBe('sheet:ipad-apple');
    expect(readStoredStudioToolState(keyA, mockStorage)).toBeNull();

    writeStoredStudioToolState(
      keyA,
      {
        dockTool: 'crayon',
        color: '#38bdf8',
        toolSizes: { ...DEFAULT_TOOL_SIZES, crayon: 0.062 },
        toolOpacities: { ...DEFAULT_TOOL_OPACITIES, crayon: 0.9 },
        paletteColors: ['#e63946', '#38bdf8', '#ffe14d'],
        traceMode: true,
        isBlankPage: false,
      },
      mockStorage,
    );
    writeStoredStudioToolState(
      keyB,
      {
        dockTool: 'fill',
        color: '#ec4899',
        toolSizes: { ...DEFAULT_TOOL_SIZES },
        toolOpacities: { ...DEFAULT_TOOL_OPACITIES },
      },
      mockStorage,
    );

    const storedA = readStoredStudioToolState(keyA, mockStorage);
    const storedB = readStoredStudioToolState(keyB, mockStorage);
    expect(storedA?.dockTool).toBe('crayon');
    expect(storedA?.color).toBe('#38BDF8');
    expect(storedA?.toolSizes.crayon).toBeCloseTo(0.062, 5);
    expect(storedA?.toolOpacities.crayon).toBeCloseTo(0.9, 5);
    expect(storedA?.paletteColors).toEqual(['#E63946', '#38BDF8', '#FFE14D']);
    expect(storedA?.traceMode).toBe(true);
    expect(storedA?.isBlankPage).toBe(false);
    expect(storedB?.dockTool).toBe('fill');
    expect(storedB?.color).toBe('#EC4899');
    expect(readStoredStudioToolState(keyFresh, mockStorage)).toBeNull();

    // Matches swatch index when stored color is in the restored page's palette
    const matched = resolveRestoredToolAndColor({
      palette: ['#E63946', '#38BDF8', '#FFE14D'],
      fallbackTool: 'fill',
      fallbackColor: '#E63946',
      fallbackSwatchIndex: 0,
      stored: storedA,
    });
    expect(matched).toEqual({ dockTool: 'crayon', color: '#38BDF8', selectedSwatchIndex: 1 });

    // Deleting a drawing cleans up its stored prefs without affecting others
    deleteStoredStudioToolState('art-torus', mockStorage);
    expect(readStoredStudioToolState(keyA, mockStorage)).toBeNull();
    expect(readStoredStudioToolState(keyB, mockStorage)?.color).toBe('#EC4899');

    // ToolState embeds inside SavedArtwork Protobuf & PNGs for cross-device persistence
    const toolStateObj = {
      dockTool: 'crayon' as const,
      color: '#38BDF8',
      toolSizes: { ...DEFAULT_TOOL_SIZES, crayon: 0.068 },
      toolOpacities: { ...DEFAULT_TOOL_OPACITIES, crayon: 0.85 },
    };
    const protoTool = buildProtoToolState(toolStateObj);
    expect(isProtoToolStateEqual(protoTool, toolStateObj)).toBe(true);
    const artWithTool = create(SavedArtworkSchema, {
      ...createNewArtwork({ sheetId: 'shapes-torus', sheetTitle: 'Torus' }),
      toolState: protoTool,
    });
    const decodedArt = decodeArtwork(encodeArtwork(artWithTool));
    const parsedTool = parseProtoToolState(decodedArt.toolState);
    expect(parsedTool).not.toBeNull();
    expect(parsedTool!.dockTool).toBe('crayon');
    expect(parsedTool!.color).toBe('#38BDF8');
    expect(parsedTool!.toolSizes.crayon).toBeCloseTo(0.068, 4);
    expect(parsedTool!.toolOpacities.crayon).toBeCloseTo(0.85, 4);

    // Instant refresh before async PNG flush: fresher local entry beats older embedded proto toolState
    const freshLocal = {
      ...toolStateObj,
      dockTool: 'marker' as const,
      color: '#E63946',
      traceMode: true,
      savedAtMs: 2000,
    };
    expect(pickFreshestToolState(protoTool, 1000n, freshLocal)?.dockTool).toBe('marker');
    expect(pickFreshestToolState(protoTool, 1000n, freshLocal)?.color).toBe('#E63946');
    expect(pickFreshestTraceMode(false, 1000n, freshLocal)).toBe(true);
    // Newer cross-device PNG (updatedAtMs > local savedAtMs) or fresh device (no local entry) uses proto state
    expect(pickFreshestToolState(protoTool, 3000n, freshLocal)?.dockTool).toBe('crayon');
    expect(pickFreshestToolState(protoTool, 1000n, null)?.dockTool).toBe('crayon');
    expect(pickFreshestTraceMode(false, 3000n, freshLocal)).toBe(false);
    expect(pickFreshestTraceMode(true, 1000n, null)).toBe(true);
  });

  it('formats, buffers, deduplicates, and filters global unhandled app errors', () => {
    resetErrorReporterForTests();

    const formattedErr = formatAppError(new TypeError('Cannot read properties of null'));
    expect(formattedErr.summary).toBe('TypeError: Cannot read properties of null');
    expect(formattedErr.detail).toContain('Cannot read properties of null');

    expect(shouldIgnoreAppError('ResizeObserver loop completed with undelivered notifications.')).toBe(true);
    expect(shouldIgnoreAppError('TypeError: Failed to fetch')).toBe(false);

    // Buffered before UI subscribes, then replayed once subscribed
    const buffered = reportAppError('Startup', new Error('IndexedDB unavailable'), 1000);
    expect(buffered).not.toBeNull();
    // Duplicate within 3s dedupe window is dropped
    expect(reportAppError('Startup', new Error('IndexedDB unavailable'), 2000)).toBeNull();
    // Ignored ResizeObserver noise returns null
    expect(
      reportAppError('Error', 'ResizeObserver loop limit exceeded', 2500),
    ).toBeNull();

    const seen: AppErrorReport[] = [];
    const unsubscribe = subscribeAppErrors((report) => seen.push(report));
    expect(seen).toHaveLength(1);
    expect(seen[0].source).toBe('Startup');
    expect(seen[0].summary).toBe('IndexedDB unavailable');

    // After dedupe window expires, identical error is reported again
    reportAppError('Startup', new Error('IndexedDB unavailable'), 5000);
    expect(seen).toHaveLength(2);

    unsubscribe();
    resetErrorReporterForTests();
  });

  it('ensures SVG markup includes xmlns, explicit pixel dimensions, and preserveAspectRatio="none" for Firefox parity', () => {
    const missingXmlns = '<svg viewBox="0 0 100 200" width="100%" height="100%"><circle cx="50" cy="100" r="40"/></svg>';
    const prepared = prepareSvgForImageLoad(missingXmlns, 600, 1200);
    expect(prepared).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(prepared).toContain('width="600"');
    expect(prepared).toContain('height="1200"');
    expect(prepared).toContain('preserveAspectRatio="none"');
    expect(prepared).not.toContain('100%');

    const withXmlns =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 796" preserveAspectRatio="xMidYMid meet"><rect width="10" height="10"/></svg>';
    const preparedExisting = prepareSvgForImageLoad(withXmlns, 1200, 796);
    expect((preparedExisting.match(/xmlns=/g) || []).length).toBe(1);
    expect((preparedExisting.match(/preserveAspectRatio=/g) || []).length).toBe(1);
    expect(preparedExisting).toContain('width="1200" height="796" preserveAspectRatio="none"');
    expect(preparedExisting).not.toContain('xMidYMid');

    // Preserves stroke-width on root <svg> and synthesizes missing viewBox from root width/height
    const withStrokeWidth =
      '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300" stroke-width="4"><rect width="400" height="300"/></svg>';
    const preparedStroke = prepareSvgForImageLoad(withStrokeWidth, 1152, 864);
    expect(preparedStroke).toContain('stroke-width="4"');
    expect(preparedStroke).toContain('viewBox="0 0 400 300"');
    expect(preparedStroke).toContain('width="1152" height="864" preserveAspectRatio="none"');
    expect(preparedStroke).not.toContain('stroke- ');

    // parseSvgAspectRatio only inspects the root <svg> tag, ignores percentages, and normalizes CSS units
    const nestedSymbol =
      '<!-- viewBox="0 0 999 1" --><svg width="210mm" height="297mm"><symbol viewBox="0 0 50 50"/><rect width="10" height="20"/></svg>';
    const mmAspect = parseSvgAspectRatio(nestedSymbol);
    expect(mmAspect.w / mmAspect.h).toBeCloseTo(210 / 297, 4);
    expect(parseSvgAspectRatio('<svg width="100%" height="100%"><rect width="800" height="400"/></svg>')).toEqual({
      w: 1,
      h: 1,
    });
  });

  it('snaps replayed fill seeds across 1px AA edges without ever crossing a 1px thin outline', () => {
    const w = 7;
    const h = 7;
    // Solid left wall (x <= 2 is boundary, x >= 3 is open): (2, 3) is an unambiguous 1px edge
    const edgeMask = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x <= 2; x++) edgeMask[y * w + x] = 1;
    }
    expect(resolveReplayBoundaryEdgeSeed(edgeMask, w, h, 2, 3)).toEqual({ x: 3, y: 3 });
    // Deep interior boundary pixel (0, 3) has no open neighbors -> null
    expect(resolveReplayBoundaryEdgeSeed(edgeMask, w, h, 0, 3)).toBeNull();

    // 1px horizontal wall at y === 3 separating top and bottom regions -> ambiguous -> null
    const thinWallMask = new Uint8Array(w * h);
    for (let x = 0; x < w; x++) thinWallMask[3 * w + x] = 1;
    expect(resolveReplayBoundaryEdgeSeed(thinWallMask, w, h, 3, 3)).toBeNull();

    // 1px diagonal wall separating upper-left and lower-right regions -> ambiguous -> null
    const diagWallMask = new Uint8Array(w * h);
    for (let i = 0; i < w; i++) diagWallMask[i * w + i] = 1;
    expect(resolveReplayBoundaryEdgeSeed(diagWallMask, w, h, 3, 3)).toBeNull();
  });

  it('preserves Pencil azimuth across simplifyStrokePoints and normalizes stroke points to Float32', () => {
    const pts = [
      { x: 0.1, y: 0.2, pressure: 0.5, tilt: 0.6, dtMs: 0, twist: 0, azimuth: 0.35 },
      { x: 0.2, y: 0.2, pressure: 0.5, tilt: 0.6, dtMs: 16, twist: 0, azimuth: 0.35 },
      { x: 0.3, y: 0.2, pressure: 0.5, tilt: 0.6, dtMs: 16, twist: 0, azimuth: 1.45 },
      { x: 0.4, y: 0.2, pressure: 0.5, tilt: 0.6, dtMs: 16, twist: 0, azimuth: 1.45 },
    ];
    const simplified = simplifyStrokePoints(pts, StrokeTool.PENCIL);
    expect(simplified.some((p) => Math.abs((p.azimuth ?? 0) - 0.35) < 1e-3)).toBe(true);
    expect(simplified.some((p) => Math.abs((p.azimuth ?? 0) - 1.45) < 1e-3)).toBe(true);

    const op = createStrokeOp({
      tool: StrokeTool.PENCIL,
      color: '#111111',
      opacity: 0.9,
      size: 0.03,
      seed: 42,
      points: [
        { x: 0.123456789012345, y: 0.987654321098765, pressure: 0.3333333333, tilt: 0.6666666666, azimuth: 1.23456789 },
      ],
    });
    if (op.action.case !== 'stroke') throw new Error('Expected stroke op');
    const pt = op.action.value.points[0];
    expect(pt.x).toBe(Math.fround(0.123456789012345));
    expect(pt.y).toBe(Math.fround(0.987654321098765));
    expect(pt.pressure).toBe(Math.fround(0.3333333333));
    expect(pt.tilt).toBe(Math.fround(0.6666666666));
    expect(pt.azimuth).toBe(Math.fround(1.23456789));
  });

  it('clears localStorage, sessionStorage, IndexedDB, OPFS, and Cache Storage during web reset', async () => {
    let lsCleared = false;
    let ssCleared = false;
    const deletedDbs: string[] = [];
    const removedOpfs: Array<{ name: string; recursive?: boolean }> = [];
    const deletedCaches: string[] = [];

    const mockIdb = {
      databases: async () => [{ name: 'extra-legacy-db' }],
      deleteDatabase(name: string) {
        deletedDbs.push(name);
        const req = {} as IDBOpenDBRequest;
        queueMicrotask(() => {
          req.onsuccess?.call(req, new Event('success'));
        });
        return req;
      },
    } as unknown as IDBFactory;

    const result = await clearAllWebAppData({
      localStorage: {
        clear() {
          lsCleared = true;
        },
      },
      sessionStorage: {
        clear() {
          ssCleared = true;
        },
      },
      indexedDB: mockIdb,
      getOpfsDirectory: async () => ({
        async removeEntry(name: string, options?: { recursive?: boolean }) {
          removedOpfs.push({ name, recursive: options?.recursive });
        },
      }),
      caches: {
        keys: async () => ['v1-cache'],
        delete: async (k: string) => {
          deletedCaches.push(k);
          return true;
        },
      },
    });

    expect(lsCleared).toBe(true);
    expect(ssCleared).toBe(true);
    expect(result.clearedLocalStorage).toBe(true);
    expect(result.clearedSessionStorage).toBe(true);
    expect(result.clearedOpfs).toBe(true);
    expect(result.clearedCaches).toBe(true);
    expect(result.errors).toEqual([]);
    for (const dbName of WEB_INDEXED_DB_NAMES) {
      expect(deletedDbs).toContain(dbName);
    }
    expect(deletedDbs).toContain('extra-legacy-db');
    expect(removedOpfs).toEqual([{ name: WEB_OPFS_DIR_NAME, recursive: true }]);
    expect(deletedCaches).toEqual(['v1-cache']);
  });

  it('grows and shrinks trace guide strokes via SDF while preserving thin hairlines', () => {
    const w = 48;
    const h = 48;
    const alpha = new Uint8Array(w * h);

    // Draw a 10px thick vertical bar (x = 8..17, y = 6..41)
    for (let y = 6; y <= 41; y++) {
      for (let x = 8; x <= 17; x++) {
        alpha[y * w + x] = 255;
      }
    }
    // Draw a thin 2px vertical hairline (x = 34..35, y = 6..41)
    for (let y = 6; y <= 41; y++) {
      alpha[y * w + 34] = 255;
      alpha[y * w + 35] = 255;
    }

    const sdf = computeTraceGuideSdf(alpha, w, h);
    const out = new Uint8Array(w * h);

    const countInkInCols = (buf: Uint8Array, x0: number, x1: number) => {
      let n = 0;
      for (let y = 12; y <= 35; y++) {
        for (let x = x0; x <= x1; x++) {
          if (buf[y * w + x] >= 128) n++;
        }
      }
      return n;
    };

    // Delta 0 preserves exact original alpha
    applyTraceGuideStrokeDelta(sdf, 0, out);
    expect(Array.from(out)).toEqual(Array.from(alpha));

    const origThick = countInkInCols(alpha, 0, 24);
    const origThin = countInkInCols(alpha, 28, 42);

    // Growing (+3px) expands both thick and thin strokes cleanly
    applyTraceGuideStrokeDelta(sdf, 3, out);
    expect(countInkInCols(out, 0, 24)).toBeGreaterThan(origThick * 1.4);
    expect(countInkInCols(out, 28, 42)).toBeGreaterThan(origThin * 2);

    // Shrinking (-3px) slims the 10px bar down while keeping the 2px hairline unbroken
    applyTraceGuideStrokeDelta(sdf, -3, out);
    const shrunkThick = countInkInCols(out, 0, 24);
    const shrunkThin = countInkInCols(out, 28, 42);
    expect(shrunkThick).toBeLessThan(origThick * 0.65);
    expect(shrunkThick).toBeGreaterThan(0);
    expect(shrunkThin).toBeGreaterThanOrEqual(24);
  });

  it('persists trace guide opacity, visibility, and stroke delta in Protobuf ToolState, PNG zTXt, and localStorage', async () => {
    const tracePrefs = {
      dockTool: 'pencil' as const,
      color: '#1C1C1E',
      toolSizes: { ...DEFAULT_TOOL_SIZES, pencil: 0.02 },
      toolOpacities: { ...DEFAULT_TOOL_OPACITIES, pencil: 0.9 },
      traceMode: true,
      guideOpacity: 0.52,
      guideVisible: false,
      guideStrokeDelta: -3,
    };

    const protoTool = buildProtoToolState(tracePrefs);
    expect(protoTool.guideOpacity).toBeCloseTo(0.52, 4);
    expect(protoTool.guideHidden).toBe(true);
    expect(protoTool.guideStrokeDelta).toBeCloseTo(-3, 4);

    // Equality check detects changes to any guide setting
    expect(isProtoToolStateEqual(protoTool, tracePrefs)).toBe(true);
    expect(isProtoToolStateEqual(protoTool, { ...tracePrefs, guideOpacity: 0.75 })).toBe(false);
    expect(isProtoToolStateEqual(protoTool, { ...tracePrefs, guideVisible: true })).toBe(false);
    expect(isProtoToolStateEqual(protoTool, { ...tracePrefs, guideStrokeDelta: 4.5 })).toBe(false);

    // Full PNG zTXt round-trip preserves trace guide settings alongside the image
    const artwork = create(SavedArtworkSchema, {
      ...createNewArtwork({ sheetId: 'ipad-apple', sheetTitle: 'iPad & Apple', traceMode: true }),
      toolState: protoTool,
    });
    const pngBytes = await embedArtworkInPng(buildMinimal1x1Png(), artwork);
    const extracted = await extractArtworkFromPng(pngBytes);
    expect(extracted).not.toBeNull();
    const parsedFromPng = parseProtoToolState(extracted!.toolState);
    expect(parsedFromPng).not.toBeNull();
    expect(parsedFromPng!.guideOpacity).toBeCloseTo(0.52, 4);
    expect(parsedFromPng!.guideVisible).toBe(false);
    expect(parsedFromPng!.guideStrokeDelta).toBeCloseTo(-3, 4);

    // Positive stroke delta round-trip
    const boldTool = buildProtoToolState({ ...tracePrefs, guideVisible: true, guideStrokeDelta: 4.5 });
    const boldParsed = parseProtoToolState(
      decodeArtwork(encodeArtwork(create(SavedArtworkSchema, { ...artwork, toolState: boldTool }))).toolState,
    );
    expect(boldParsed!.guideVisible).toBe(true);
    expect(boldParsed!.guideStrokeDelta).toBeCloseTo(4.5, 4);

    // Legacy ToolState without guide fields defaults cleanly (0.28, visible, 0)
    const legacyProto = buildProtoToolState({
      dockTool: 'fill',
      color: '#E63946',
      toolSizes: DEFAULT_TOOL_SIZES,
      toolOpacities: DEFAULT_TOOL_OPACITIES,
    });
    legacyProto.guideOpacity = 0;
    legacyProto.guideHidden = false;
    legacyProto.guideStrokeDelta = 0;
    const legacyParsed = parseProtoToolState(legacyProto);
    expect(legacyParsed!.guideOpacity).toBeCloseTo(0.28, 4);
    expect(legacyParsed!.guideVisible).toBe(true);
    expect(legacyParsed!.guideStrokeDelta).toBe(0);

    // localStorage snapshot preserves all three trace guide settings
    const mem = new Map<string, string>();
    const mockStorage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => {
        mem.set(k, v);
      },
    };
    writeStoredStudioToolState('art:trace-guide-test', tracePrefs, mockStorage);
    const fromStorage = readStoredStudioToolState('art:trace-guide-test', mockStorage);
    expect(fromStorage?.guideOpacity).toBeCloseTo(0.52, 4);
    expect(fromStorage?.guideVisible).toBe(false);
    expect(fromStorage?.guideStrokeDelta).toBeCloseTo(-3, 4);
  });

  it('advances renderedCount during renderUpTo so replayed Color-mode fills respect prior drawn strokes', () => {
    const w = 16;
    const h = 16;
    const paintPixels = new Uint8ClampedArray(w * h * 4);
    let readbackCount = 0;
    const stubCtx = {
      globalCompositeOperation: 'source-over',
      globalAlpha: 1,
      strokeStyle: '#000',
      fillStyle: '#000',
      lineWidth: 1,
      lineCap: 'round',
      lineJoin: 'round',
      save() {},
      restore() {},
      clearRect() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      fill() {},
      fillRect() {},
      stroke() {},
      drawImage() {},
      putImageData() {},
      getImageData() {
        readbackCount += 1;
        return { data: paintPixels, width: w, height: h };
      },
    };
    const makeStubCanvas = () =>
      ({
        width: w,
        height: h,
        getContext: () => stubCtx,
      }) as unknown as HTMLCanvasElement;

    const origImageData = globalThis.ImageData;
    if (typeof globalThis.ImageData === 'undefined') {
      (globalThis as unknown as { ImageData: unknown }).ImageData = class {
        data: Uint8ClampedArray;
        width: number;
        height: number;
        constructor(data: Uint8ClampedArray, width: number, height: number) {
          this.data = data;
          this.width = width;
          this.height = height;
        }
      };
    }

    try {
      const lineArt = {
        width: w,
        height: h,
        lineOverlayCanvas: makeStubCanvas(),
        traceGuideCanvas: makeStubCanvas(),
        boundaryMask: new Uint8Array(w * h),
      };
      const engine = new ArtworkEngine(lineArt, makeStubCanvas(), makeStubCanvas());
      const strokeOp = createStrokeOp({
        tool: StrokeTool.MARKER,
        color: '#9333EA',
        opacity: 1,
        size: 0.05,
        seed: 1,
        points: [
          { x: 0.5, y: 0.1, pressure: 0.5, tilt: 0, dtMs: 0 },
          { x: 0.5, y: 0.9, pressure: 0.5, tilt: 0, dtMs: 16 },
        ],
      });
      const colorFillOp = createFillOp({
        x: 0.2,
        y: 0.5,
        color: '#EC4899',
        opacity: 1,
        dynamicBoundary: false,
      });

      // Full replay from op 0: op 0 is a stroke, so op 1 (Color-mode fill) MUST read paintCanvas
      // via computeDynamicFloodFill instead of mistakenly taking the renderedCount === 0 fast path.
      engine.renderUpTo([strokeOp, colorFillOp], 2, true);
      expect(engine.renderedCount).toBe(2);
      expect(readbackCount).toBe(1);
    } finally {
      if (typeof origImageData === 'undefined') {
        delete (globalThis as unknown as { ImageData?: unknown }).ImageData;
      }
    }
  });

  it('strips embedded artwork metadata for Plain PNG export and builds clean vector SVG strokes', async () => {
    const basePng = buildMinimal1x1Png();
    const artwork = createNewArtwork({
      sheetId: 'shapes-3d-torus',
      sheetTitle: '3D Torus',
      traceMode: false,
    });
    const editablePng = await embedArtworkInPng(basePng, artwork);
    expect(await extractArtworkFromPng(editablePng)).not.toBeNull();

    const plainPng = stripArtworkFromPng(editablePng);
    expect(isPngBytes(plainPng)).toBe(true);
    expect(plainPng.length).toBeLessThan(editablePng.length);
    expect(await extractArtworkFromPng(plainPng)).toBeNull();

    // Single-point dot -> <circle>
    const dotStroke = createStrokeOp({
      tool: StrokeTool.PENCIL,
      color: '#1C1C1E',
      opacity: 0.75,
      size: 0.02,
      seed: 1,
      points: [{ x: 0.5, y: 0.5, pressure: 0.65, tilt: 0, dtMs: 0 }],
    });
    const dotSvg = buildStrokeSvgElement(
      dotStroke.action.value as Extract<typeof dotStroke.action, { case: 'stroke' }>['value'],
      1000,
      1000,
    );
    expect(dotSvg).toContain('<circle ');
    expect(dotSvg).toContain('fill="#1C1C1E"');
    expect(dotSvg).toContain('fill-opacity="0.75"');

    // Marker stroke -> smooth stroked Bezier <path>
    const markerStroke = createStrokeOp({
      tool: StrokeTool.MARKER,
      color: '#38BDF8',
      opacity: 1,
      size: 0.03,
      seed: 2,
      points: [
        { x: 0.1, y: 0.2, pressure: 0.5, tilt: 0, dtMs: 0 },
        { x: 0.5, y: 0.3, pressure: 0.5, tilt: 0, dtMs: 16 },
        { x: 0.8, y: 0.7, pressure: 0.5, tilt: 0, dtMs: 16 },
      ],
    });
    const markerSvg = buildStrokeSvgElement(
      markerStroke.action.value as Extract<typeof markerStroke.action, { case: 'stroke' }>['value'],
      1000,
      1000,
    );
    expect(markerSvg).toContain('stroke="#38BDF8"');
    expect(markerSvg).toContain('stroke-linecap="round"');
    expect(markerSvg).toContain('Q');

    // Variable-pressure Ink Pen stroke -> filled closed vector ribbon <path>
    const penStroke = createStrokeOp({
      tool: StrokeTool.PEN,
      color: '#111827',
      opacity: 1,
      size: 0.04,
      seed: 3,
      points: [
        { x: 0.1, y: 0.1, pressure: 0.15, tilt: 0, dtMs: 0 },
        { x: 0.3, y: 0.25, pressure: 0.95, tilt: 0, dtMs: 120 },
        { x: 0.7, y: 0.6, pressure: 0.2, tilt: 0, dtMs: 8 },
      ],
    });
    const penSvg = buildStrokeSvgElement(
      penStroke.action.value as Extract<typeof penStroke.action, { case: 'stroke' }>['value'],
      1000,
      1000,
    );
    expect(penSvg).toContain('fill="#111827"');
    expect(penSvg).toContain('Z"');
    expect(penSvg).not.toContain('metadata');
  });

  it('inspects PNG size breakdown (image + compressed metadata) and anchors popovers near cursor', async () => {
    const basePng = buildMinimal1x1Png();
    const artwork = createNewArtwork({
      sheetId: 'shapes-3d-torus',
      sheetTitle: '3D Torus',
      traceMode: false,
    });
    const editablePng = await embedArtworkInPng(basePng, artwork);
    const plainPng = stripArtworkFromPng(editablePng);
    const breakdown = inspectPngSizeBreakdown(editablePng);

    expect(breakdown).not.toBeNull();
    expect(breakdown!.totalByteSize).toBe(editablePng.byteLength);
    expect(breakdown!.imageByteSize).toBe(plainPng.byteLength);
    expect(breakdown!.metadataByteSize).toBe(editablePng.byteLength - plainPng.byteLength);
    expect(breakdown!.width).toBe(1);
    expect(breakdown!.height).toBe(1);

    const measuredMeta = await measureCompressedArtworkMetadataBytes(artwork);
    expect(measuredMeta).toBe(breakdown!.metadataByteSize);

    // Native ztxtb64 estimation matches on-disk zTXt chunk length
    const fakeCompressed = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const estimated = estimateEmbeddedChunkBytesFromText(
      `ztxtb64:${uint8ArrayToBase64(fakeCompressed)}`,
    );
    expect(estimated).toBe(12 + PNG_ARTWORK_KEYWORD.length + 2 + fakeCompressed.length);

    // Cursor-anchored popover opens right-below when room exists
    const desktopVp = { width: 1280, height: 800, safeTop: 0, safeBottom: 0, safeLeft: 0, safeRight: 0 };
    const nearLeft = computeAnchoredPopoverPosition({
      anchor: { x: 220, y: 180 },
      preferredWidth: 256,
      height: 210,
      viewport: desktopVp,
    });
    expect(nearLeft.left).toBe(230);
    expect(nearLeft.top).toBe(190);
    expect(nearLeft.transformOrigin).toBe('top left');

    // Flips left when cursor is near the right edge (e.g. top-right Share button)
    const nearRight = computeAnchoredPopoverPosition({
      anchor: { x: 1180, y: 42 },
      preferredWidth: 256,
      height: 210,
      viewport: desktopVp,
    });
    expect(nearRight.left).toBe(1180 - 256 - 10);
    expect(nearRight.top).toBe(52);
    expect(nearRight.transformOrigin).toBe('top right');

    // Flips above when cursor is near the bottom edge
    const nearBottom = computeAnchoredPopoverPosition({
      anchor: { x: 520, y: 740 },
      preferredWidth: 256,
      height: 210,
      viewport: desktopVp,
    });
    expect(nearBottom.left).toBe(530);
    expect(nearBottom.top).toBe(740 - 210 - 10);
    expect(nearBottom.transformOrigin).toBe('bottom left');

    // Drawing title normalization (blank pages and template fallbacks)
    expect(normalizeBlankArtworkTitle('   Sunset   Robot  ')).toBe('Sunset Robot');
    expect(normalizeBlankArtworkTitle('   ')).toBe('Blank Page');
    expect(normalizeArtworkTitle('   ', 'Sleeping Dragon')).toBe('Sleeping Dragon');
    expect(normalizeArtworkTitle('a'.repeat(120)).length).toBe(MAX_ARTWORK_TITLE_LENGTH);
  });

  it('safely clamps corrupt PackedStrokePoints, bounds adversarial Pencil rendering, and caps uint32 saveCount', () => {
    // 1. Exploding 2nd-order deltas and zero scales unpack safely within [-2, 3]
    const exploding = create(PackedStrokePointsSchema, {
      coordScale: 0,
      attrScale: 0,
      count: 6,
      ddx: [8000, 500000, -1000000, 2000000, -3000000, 500000],
      ddy: [8000, -500000, 1000000, -2000000, 3000000, -500000],
      defaultPressure: 999999,
      defaultTilt: 999999,
    });
    const unpacked = unpackStrokePoints(exploding);
    expect(unpacked.length).toBe(6);
    for (const pt of unpacked) {
      expect(Number.isFinite(pt.x)).toBe(true);
      expect(Number.isFinite(pt.y)).toBe(true);
      expect(pt.x).toBeGreaterThanOrEqual(-2);
      expect(pt.x).toBeLessThanOrEqual(3);
      expect(pt.y).toBeGreaterThanOrEqual(-2);
      expect(pt.y).toBeLessThanOrEqual(3);
      expect(pt.pressure).toBeLessThanOrEqual(1);
      expect(pt.tilt).toBeLessThanOrEqual(1);
    }

    // 2. Truncated packed points return empty array instead of throwing
    const truncated = create(PackedStrokePointsSchema, {
      coordScale: 16384,
      attrScale: 1000,
      count: 50000,
      ddx: [8192, 10],
      ddy: [8192, -10],
    });
    expect(unpackStrokePoints(truncated)).toEqual([]);

    // 3. Adversarial Pencil stroke with NaN, Infinity, giant size, and wild coords renders with bounded rect batches
    let maxRectsPerFill = 0;
    let currentRects = 0;
    let totalFills = 0;
    const mockCtx = {
      canvas: { width: 1200, height: 1200 },
      fillStyle: '#000000',
      strokeStyle: '#000000',
      lineWidth: 1,
      lineCap: 'round',
      lineJoin: 'round',
      beginPath() {
        currentRects = 0;
      },
      closePath() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      ellipse() {},
      rect() {
        currentRects++;
      },
      fill() {
        totalFills++;
        if (currentRects > maxRectsPerFill) maxRectsPerFill = currentRects;
        currentRects = 0;
      },
      stroke() {},
      fillRect() {},
    } as unknown as CanvasRenderingContext2D;

    const wildPencil = create(StrokeOperationSchema, {
      tool: StrokeTool.PENCIL,
      color: 'not-a-hex',
      opacity: NaN,
      size: 999,
      seed: 0,
      points: [
        create(StrokePointSchema, { x: NaN, y: Infinity, pressure: -5, tilt: 99 }),
        create(StrokePointSchema, { x: -50, y: 50, pressure: 1, tilt: 0.5 }),
        create(StrokePointSchema, { x: 50, y: -50, pressure: 1, tilt: 0.5 }),
        create(StrokePointSchema, { x: 0.5, y: 0.5, pressure: 0.8, tilt: 0.2 }),
      ],
    });
    expect(() => renderStrokeToScratch(mockCtx, wildPencil, 1200, 1200)).not.toThrow();
    expect(totalFills).toBeGreaterThan(0);
    // Chunked flushing keeps each single Canvas2D fill path well under a few thousand rects
    expect(maxRectsPerFill).toBeLessThan(5000);

    // 4. stampArtworkWrite caps saveCount at uint32 max so encodeArtwork never throws
    const maxSavesArt = create(SavedArtworkSchema, {
      id: 'max-saves',
      sheetId: 'blank-page',
      sheetTitle: 'Max Saves',
      metadata: create(SaveMetadataSchema, {
        saveCount: 0xffffffff,
      }),
    });
    const stamped = stampArtworkWrite(maxSavesArt, { version: 'test', platform: 'test' });
    expect(stamped.metadata?.saveCount).toBe(0xffffffff);
    expect(() => encodeArtwork(stamped)).not.toThrow();
  });

  it('decides async worker thresholds, packs/unpacks transferable worker operations, and supports cancellable async rendering', async () => {
    const makeSmallMarker = (n: number) =>
      createStrokeOp({
        tool: StrokeTool.MARKER,
        color: '#2563EB',
        opacity: 0.9,
        size: 0.02,
        seed: n + 1,
        points: [
          { x: 0.1, y: 0.1, pressure: 0.5, tilt: 0.1, dtMs: 0, twist: 15 },
          { x: 0.4, y: 0.4, pressure: 0.75, tilt: 0.2, dtMs: 12, twist: 45 },
        ],
      });

    // Small single-op or short undo stays synchronous
    const smallOps = [makeSmallMarker(0), makeSmallMarker(1), createFillOp({ x: 0.5, y: 0.5, color: '#E63946', opacity: 1 })];
    expect(shouldUseAsyncRender(smallOps, 0, smallOps.length)).toBe(false);

    // >2 fills triggers async worker rendering
    const manyFills = Array.from({ length: 4 }, () =>
      createFillOp({ x: 0.5, y: 0.5, color: '#E63946', opacity: 1 }),
    );
    expect(shouldUseAsyncRender(manyFills, 0, manyFills.length)).toBe(true);

    // >24 ops triggers async worker rendering
    const manyStrokes = Array.from({ length: 30 }, (_, i) => makeSmallMarker(i));
    expect(shouldUseAsyncRender(manyStrokes, 0, manyStrokes.length)).toBe(true);

    // Single dense Pencil stroke (>600 points) triggers async worker rendering
    const densePencil = createStrokeOp({
      tool: StrokeTool.PENCIL,
      color: '#18181B',
      opacity: 0.85,
      size: 0.03,
      seed: 7,
      points: Array.from({ length: 700 }, (_, i) => ({
        x: i / 700,
        y: 0.5,
        pressure: 0.6,
        tilt: 0.4,
      })),
    });
    expect(shouldUseAsyncRender([densePencil], 0, 1)).toBe(true);

    // Zero-copy Float32Array worker packing round-trips all point attributes and boundary flag
    const packed = packWorkerOperations(smallOps, 0, smallOps.length);
    expect(packed.hasBoundaryFill).toBe(true);
    expect(packed.ops.length).toBe(3);
    expect(packed.ops[0].kind).toBe('stroke');
    if (packed.ops[0].kind === 'stroke') {
      const pts = unpackWorkerStrokePoints(
        packed.pointsBuffer,
        packed.ops[0].pointOffset,
        packed.ops[0].pointCount,
      );
      expect(pts.length).toBe(2);
      expect(pts[1].x).toBeCloseTo(0.4, 5);
      expect(pts[1].pressure).toBeCloseTo(0.75, 5);
      expect(pts[1].dtMs).toBe(12);
      expect(pts[1].twist).toBe(45);
    }

    // Async fallback in ArtworkEngine reports progress and supports clean cancellation
    const makeStubCanvas = (): HTMLCanvasElement => {
      const ctx = {
        clearRect() {},
        drawImage() {},
        save() {},
        restore() {},
        beginPath() {},
        closePath() {},
        moveTo() {},
        lineTo() {},
        arc() {},
        ellipse() {},
        rect() {},
        fill() {},
        stroke() {},
        fillRect() {},
        putImageData() {},
        getImageData: () => ({ data: new Uint8ClampedArray(16 * 16 * 4) }),
        globalCompositeOperation: 'source-over',
        globalAlpha: 1,
        fillStyle: '#000000',
        strokeStyle: '#000000',
        lineWidth: 1,
        lineCap: 'round',
        lineJoin: 'round',
      };
      const canvas = {
        width: 16,
        height: 16,
        getContext: () => ctx,
      };
      (ctx as unknown as { canvas: unknown }).canvas = canvas;
      return canvas as unknown as HTMLCanvasElement;
    };

    const lineArt = {
      width: 16,
      height: 16,
      lineOverlayCanvas: makeStubCanvas(),
      traceGuideCanvas: makeStubCanvas(),
      boundaryMask: new Uint8Array(16 * 16),
    };
    const engine = new ArtworkEngine(lineArt, makeStubCanvas(), makeStubCanvas());
    const progressCalls: Array<[number, number]> = [];
    const job = engine.renderUpToAsync(manyStrokes, manyStrokes.length, {
      forceFull: true,
      onProgress: (completed, total) => progressCalls.push([completed, total]),
    });
    expect(job.isAsync).toBe(true);
    const finished = await job.promise;
    expect(finished).toBe(true);
    expect(engine.renderedCount).toBe(manyStrokes.length);
    expect(progressCalls[progressCalls.length - 1]).toEqual([manyStrokes.length, manyStrokes.length]);

    // Cancelling immediately resolves false without advancing to target
    const cancelJob = engine.renderUpToAsync(manyStrokes, manyStrokes.length, { forceFull: true });
    cancelJob.cancel();
    const cancelledResult = await cancelJob.promise;
    expect(cancelledResult).toBe(false);
    expect(engine.renderedCount).toBe(0);
  });

  it('skips provably redundant opaque Color-mode fills while respecting barriers, strokes, and low-alpha fills', () => {
    const w = 16;
    const h = 16;
    // Vertical outline wall at x = 8 splitting left cell (x: 0..7) and right cell (x: 9..15)
    const boundaryMask = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      boundaryMask[y * w + 8] = 1;
    }

    const labels = getBoundaryCellLabels(boundaryMask, w, h);
    expect(labels[4 * w + 2]).toBeGreaterThan(0);
    expect(labels[4 * w + 12]).toBeGreaterThan(0);
    expect(labels[4 * w + 2]).not.toBe(labels[4 * w + 12]);
    expect(labels[4 * w + 8]).toBe(0);

    const fillLeft = (color: string, opacity = 1, dynamicBoundary = false) =>
      createFillOp({ x: 0.2, y: 0.5, color, opacity, dynamicBoundary });
    const fillRight = (color: string, opacity = 1) =>
      createFillOp({ x: 0.8, y: 0.5, color, opacity, dynamicBoundary: false });
    const stroke = createStrokeOp({
      tool: StrokeTool.MARKER,
      color: '#111111',
      opacity: 1,
      size: 0.04,
      seed: 1,
      points: [
        { x: 0.1, y: 0.2, pressure: 0.5, tilt: 0, dtMs: 0 },
        { x: 0.4, y: 0.8, pressure: 0.5, tilt: 0, dtMs: 16 },
      ],
    });

    // 1. Multiple fills on left cell + 1 fill on right cell -> earlier left fills skipped
    const ops1 = [
      fillLeft('#FF0000', 1),
      fillRight('#00FF00', 1),
      fillLeft('#0000FF', 0.6),
      fillLeft('#FFFF00', 1),
    ];
    const mask1 = computeRedundantFillSkipMask(ops1, 0, ops1.length, boundaryMask, w, h);
    expect(mask1).not.toBeNull();
    expect(Array.from(mask1!)).toEqual([1, 0, 1, 0]);

    // 2. Checkpoint barrier at step 2 preserves op 0 (captured in checkpoint 2) while skipping op 2
    const maskBarrier = computeRedundantFillSkipMask(
      ops1,
      0,
      ops1.length,
      boundaryMask,
      w,
      h,
      new Set([2]),
    );
    expect(maskBarrier).not.toBeNull();
    expect(Array.from(maskBarrier!)).toEqual([0, 0, 1, 0]);

    // 3. Stroke stops skipping past the stroke, while still skipping redundant fills before it
    const opsStroke = [
      fillLeft('#FF0000', 1),
      fillLeft('#0000FF', 1),
      stroke,
      fillLeft('#00FF00', 1),
    ];
    const maskStroke = computeRedundantFillSkipMask(
      opsStroke,
      0,
      opsStroke.length,
      boundaryMask,
      w,
      h,
    );
    expect(maskStroke).not.toBeNull();
    expect(Array.from(maskStroke!)).toEqual([1, 0, 0, 0]);

    // 4. Low-alpha (<0.4) fill on left cell taints only left cell (destination-over hazard),
    // while right cell can still skip its overwritten fill
    const opsLowAlpha = [
      fillLeft('#FF0000', 0.2),
      fillLeft('#0000FF', 1),
      fillRight('#111111', 1),
      fillRight('#222222', 1),
    ];
    const maskLowAlpha = computeRedundantFillSkipMask(
      opsLowAlpha,
      0,
      opsLowAlpha.length,
      boundaryMask,
      w,
      h,
    );
    expect(maskLowAlpha).not.toBeNull();
    expect(Array.from(maskLowAlpha!)).toEqual([0, 0, 1, 0]);

    // 5. shouldUseAsyncRender & packWorkerOperations respect skipMask
    const eightRedundant = Array.from({ length: 8 }, (_, idx) =>
      fillLeft(idx % 2 === 0 ? '#FF0000' : '#0000FF', 1),
    );
    const skipEight = computeRedundantFillSkipMask(
      eightRedundant,
      0,
      eightRedundant.length,
      boundaryMask,
      w,
      h,
    );
    expect(shouldUseAsyncRender(eightRedundant, 0, eightRedundant.length)).toBe(true);
    expect(shouldUseAsyncRender(eightRedundant, 0, eightRedundant.length, skipEight)).toBe(false);
    const packed = packWorkerOperations(eightRedundant, 0, eightRedundant.length, skipEight);
    expect(packed.ops.slice(0, 7).every((op) => op.kind === 'noop')).toBe(true);
    expect(packed.ops[7].kind).toBe('fill');
  });

  it('uses rolling GPU snapshots for O(1) Undo/Redo and skips getImageData readbacks for stroke-free Color fills', async () => {
    const w = 16;
    const h = 16;
    const boundaryMask = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      boundaryMask[y * w + 8] = 1;
    }

    let paintClearCount = 0;
    let paintReadbackCount = 0;
    let scratchPutCount = 0;
    let strokeDrawCalls = 0;

    const makeCtx = (role: 'paint' | 'scratch' | 'snap') => ({
      globalCompositeOperation: 'source-over',
      globalAlpha: 1,
      strokeStyle: '#000',
      fillStyle: '#000',
      lineWidth: 1,
      lineCap: 'round',
      lineJoin: 'round',
      save() {},
      restore() {},
      clearRect() {
        if (role === 'paint') paintClearCount++;
      },
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      arc() {
        if (role === 'scratch') strokeDrawCalls++;
      },
      fill() {},
      fillRect() {},
      stroke() {
        if (role === 'scratch') strokeDrawCalls++;
      },
      drawImage() {},
      putImageData() {
        if (role === 'scratch') scratchPutCount++;
      },
      getImageData() {
        if (role === 'paint') paintReadbackCount++;
        return { data: new Uint8ClampedArray(w * h * 4), width: w, height: h };
      },
    });

    const makeCanvas = (role: 'paint' | 'scratch' | 'snap') => {
      const ctx = makeCtx(role);
      return {
        width: w,
        height: h,
        getContext: () => ctx,
      } as unknown as HTMLCanvasElement;
    };

    const origDocument = globalThis.document;
    const origImageData = globalThis.ImageData;
    (globalThis as unknown as { document: unknown }).document = {
      createElement: () => makeCanvas('snap'),
    };
    if (typeof globalThis.ImageData === 'undefined') {
      (globalThis as unknown as { ImageData: unknown }).ImageData = class {
        data: Uint8ClampedArray;
        width: number;
        height: number;
        constructor(data: Uint8ClampedArray, width: number, height: number) {
          this.data = data;
          this.width = width;
          this.height = height;
        }
      };
    }

    try {
      const lineArt = {
        width: w,
        height: h,
        lineOverlayCanvas: makeCanvas('snap'),
        traceGuideCanvas: makeCanvas('snap'),
        boundaryMask,
      };
      const engine = new ArtworkEngine(lineArt, makeCanvas('paint'), makeCanvas('scratch'));

      const fill1 = createFillOp({ x: 0.2, y: 0.5, color: '#EF4444', opacity: 1 });
      const fill2 = createFillOp({ x: 0.8, y: 0.5, color: '#3B82F6', opacity: 1 });
      const fill3 = createFillOp({ x: 0.2, y: 0.5, color: '#10B981', opacity: 1 });
      const stroke4 = createStrokeOp({
        tool: StrokeTool.MARKER,
        color: '#111827',
        opacity: 1,
        size: 0.05,
        seed: 2,
        points: [
          { x: 0.1, y: 0.1, pressure: 0.5, tilt: 0, dtMs: 0 },
          { x: 0.9, y: 0.9, pressure: 0.5, tilt: 0, dtMs: 16 },
        ],
      });
      const fill5 = createFillOp({ x: 0.8, y: 0.5, color: '#F59E0B', opacity: 1 });
      const ops = [fill1, fill2, fill3, stroke4, fill5];

      // Commit 3 Color-mode fills interactively: 0 getImageData GPU readbacks!
      expect(engine.applyOperation(fill1, true)).toBe(true);
      expect(engine.applyOperation(fill2, true)).toBe(true);
      expect(engine.applyOperation(fill3, true)).toBe(true);
      expect(paintReadbackCount).toBe(0);

      // Commit stroke4, then fill5: fill5 MUST read back paintCanvas to respect stroke4
      engine.commitLiveScratchStroke(StrokeTool.MARKER, 1);
      expect(engine.applyOperation(fill5, true)).toBe(true);
      expect(engine.renderedCount).toBe(5);
      expect(paintReadbackCount).toBe(1);

      // Reset operation replay counters and verify O(1) snapshot Undo (5 -> 4 -> 3 -> 2) and Redo (2 -> 3 -> 4 -> 5)
      scratchPutCount = 0;
      strokeDrawCalls = 0;
      paintReadbackCount = 0;

      for (const target of [4, 3, 2, 3, 4, 5]) {
        const handle = engine.renderUpToAsync(ops, target, { forceFull: false });
        expect(handle.isAsync).toBe(false);
        await handle.promise;
        expect(engine.renderedCount).toBe(target);
      }
      // Every single Undo & Redo step restored directly from rolling GPU snapshots with ZERO replayed ops!
      expect(scratchPutCount).toBe(0);
      expect(strokeDrawCalls).toBe(0);
      expect(paintReadbackCount).toBe(0);

      // Undo deeper than MAX_RECENT_SNAPSHOTS (from step 5 to step 0) and Redo back to step 1 still works cleanly
      expect(MAX_RECENT_SNAPSHOTS).toBeGreaterThanOrEqual(4);
      const undoToZero = engine.renderUpToAsync(ops, 0, { forceFull: false });
      expect(undoToZero.isAsync).toBe(false);
      await undoToZero.promise;
      expect(engine.renderedCount).toBe(0);

      // Full replay of redundant fills skips overwritten ones (fill1 overwritten by fill3)
      scratchPutCount = 0;
      paintClearCount = 0;
      engine.renderUpTo([fill1, fill2, fill3], 3, true);
      expect(scratchPutCount).toBe(2); // fill1 skipped, only fill2 + fill3 rendered
      expect(paintReadbackCount).toBe(0);
      expect(paintClearCount).toBe(1);

      // renderArtworkPreviewCanvasAsync renders heavy artworks asynchronously and honors AbortSignal
      const heavyOps = Array.from({ length: 30 }, (_, idx) =>
        createStrokeOp({
          tool: StrokeTool.MARKER,
          color: '#2563EB',
          opacity: 0.8,
          size: 0.02,
          seed: idx + 1,
          points: [
            { x: 0.1, y: 0.2, pressure: 0.5, tilt: 0, dtMs: 0 },
            { x: 0.8, y: 0.7, pressure: 0.5, tilt: 0, dtMs: 16 },
          ],
        }),
      );
      const previewCanvas = await renderArtworkPreviewCanvasAsync(
        lineArt,
        heavyOps,
        heavyOps.length,
        16,
        false,
      );
      expect(previewCanvas).not.toBeNull();
      expect(previewCanvas?.width).toBe(16);

      const abortedController = new AbortController();
      abortedController.abort();
      const abortedCanvas = await renderArtworkPreviewCanvasAsync(
        lineArt,
        heavyOps,
        heavyOps.length,
        16,
        false,
        { signal: abortedController.signal },
      );
      expect(abortedCanvas).toBeNull();
    } finally {
      (globalThis as unknown as { document: unknown }).document = origDocument;
      if (typeof origImageData === 'undefined') {
        delete (globalThis as unknown as { ImageData?: unknown }).ImageData;
      }
    }
  });

  it('formats app version, store build number, and commit hash cleanly across tag, describe, and CI builds', () => {
    expect(formatAppVersionDisplay('v1.0.1-81-g5c00e60', '5c00e60', '1.0.1', null)).toEqual({
      label: 'v1.0.1-81-g5c00e60',
      commit: '5c00e60',
      commitUrl: 'https://github.com/sudorandom/colormesomething/commit/5c00e60',
      buildNumber: null,
    });

    expect(formatAppVersionDisplay('v1.0.2', '5c00e60', '1.0.2', null)).toEqual({
      label: 'v1.0.2 (5c00e60)',
      commit: '5c00e60',
      commitUrl: 'https://github.com/sudorandom/colormesomething/commit/5c00e60',
      buildNumber: null,
    });

    expect(formatAppVersionDisplay('5c00e60', '5c00e60', '1.0.1', null)).toEqual({
      label: 'v1.0.1 (5c00e60)',
      commit: '5c00e60',
      commitUrl: 'https://github.com/sudorandom/colormesomething/commit/5c00e60',
      buildNumber: null,
    });

    // Store CI shallow clone with shared APP_BUILD_NUMBER
    expect(formatAppVersionDisplay('5c00e60', '5c00e60', '1.0.1', '481')).toEqual({
      label: 'v1.0.1 (481) · 5c00e60',
      commit: '5c00e60',
      commitUrl: 'https://github.com/sudorandom/colormesomething/commit/5c00e60',
      buildNumber: '481',
    });

    // Tagged release with shared APP_BUILD_NUMBER
    expect(formatAppVersionDisplay('v1.0.2', '5c00e60', '1.0.2', '481')).toEqual({
      label: 'v1.0.2 (481) · 5c00e60',
      commit: '5c00e60',
      commitUrl: 'https://github.com/sudorandom/colormesomething/commit/5c00e60',
      buildNumber: '481',
    });

    // Local full git checkout with APP_BUILD_NUMBER
    expect(formatAppVersionDisplay('v1.0.1-81-g5c00e60', '5c00e60', '1.0.1', '481')).toEqual({
      label: 'v1.0.1-81-g5c00e60 · build 481',
      commit: '5c00e60',
      commitUrl: 'https://github.com/sudorandom/colormesomething/commit/5c00e60',
      buildNumber: '481',
    });

    expect(formatAppVersionDisplay('dev', null, null, null)).toEqual({
      label: 'dev',
      commit: null,
      commitUrl: null,
      buildNumber: null,
    });
  });

  it('groups coloring sheet credits by collection with an originals catch-all and CC-BY-SA contributors', () => {
    const groups = groupSheetCredits([
      {
        id: 'orig-1',
        title: 'Happy Squirrel',
        category: 'nature',
        difficulty: 'easy',
        svgUrl: '/sheets/orig-1.svg',
        sourceName: 'colormesomething.com Original',
        author: 'colormesomething.com',
        license: 'CC0-1.0',
        licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
        sourceUrl: '',
        adapted: false,
      },
      {
        id: 'orig-fan',
        title: 'Powerpuff',
        category: 'people',
        difficulty: 'medium',
        svgUrl: '/sheets/orig-fan.svg',
        sourceName: 'Hand-Drawn Original',
        author: 'colormesomething.com',
        license: 'Fan Art',
        licenseUrl: '',
        sourceUrl: '',
        adapted: false,
      },
      {
        id: 'pastelki-1',
        title: 'Cat',
        category: 'animals',
        difficulty: 'easy',
        svgUrl: '/sheets/pastelki-1.svg',
        sourceName: 'Pastelki Assets (tobob/pastelki-assets)',
        author: 'Pastelki / tobob',
        license: 'MIT',
        licenseUrl: 'https://github.com/tobob/pastelki-assets/blob/main/LICENSE',
        sourceUrl: 'https://github.com/tobob/pastelki-assets',
        adapted: false,
      },
      {
        id: 'oa-1',
        title: 'Dragon',
        category: 'mythical',
        difficulty: 'detailed',
        svgUrl: '/sheets/oa-1.svg',
        sourceName: 'Vector Coloring Pages (pavelkukov/coloring-pages)',
        author: 'Lena London',
        license: 'CC-BY-SA-4.0',
        licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
        sourceUrl: 'https://github.com/pavelkukov/coloring-pages',
        adapted: true,
      },
      {
        id: 'oa-2',
        title: 'Owl',
        category: 'animals',
        difficulty: 'medium',
        svgUrl: '/sheets/oa-2.svg',
        sourceName: 'Open Coloring Archive (pavelkukov/coloring-pages)',
        author: 'Public domain',
        license: 'Public Domain',
        licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
        sourceUrl: 'https://github.com/pavelkukov/coloring-pages',
        adapted: true,
      },
      {
        id: 'poke-1',
        title: 'Bulbasaur',
        category: 'pokemon',
        difficulty: 'medium',
        svgUrl: '/sheets/poke-1.svg',
        sourceName: 'PokéAPI Dream World',
        author: 'PokeAPI',
        license: 'Fan / Non-Commercial',
        licenseUrl: 'https://github.com/PokeAPI/sprites',
        sourceUrl: 'https://github.com/PokeAPI/sprites',
        adapted: true,
      },
      {
        id: 'tcg-1',
        title: 'Pikachu',
        category: 'pokemon',
        difficulty: 'detailed',
        svgUrl: '/sheets/tcg-1.svg',
        sourceName: 'Pokémon TCG Card (base1-58)',
        author: 'Pokémon TCG',
        license: 'Fan / Non-Commercial',
        licenseUrl: 'https://github.com/PokemonTCG/pokemon-tcg-data',
        sourceUrl: 'https://images.pokemontcg.io/base1/58_hires.png',
        adapted: true,
      },
    ]);

    expect(groups.map((g) => [g.id, g.count])).toEqual([
      ['originals', 2],
      ['pastelki', 1],
      ['open-archive', 2],
      ['pokeapi', 1],
      ['pokemon-tcg', 1],
    ]);
    expect(groups[0].authors).toEqual(['Color Me Something']);
    expect(groups[0].note).toContain('1 hand-drawn fan-art sheet');
    expect(groups[2].authors).toEqual(['Lena London']);
    expect(groups[2].expandableSheets?.map((s) => s.title)).toEqual(['Dragon', 'Owl']);
    for (const pokeGroup of [groups[3], groups[4]]) {
      expect(pokeGroup.copyrightNotice).toContain('Nintendo, Creatures Inc., and GAME FREAK inc.');
      expect(pokeGroup.copyrightNotice).toContain('unofficial');
      expect(pokeGroup.copyrightNotice).toContain('not affiliated with or endorsed by them');
    }
  });

  it('maps Apple Pencil pressure, tilt azimuth, Squeeze hover anchoring, and QuickShape straight-line snap', () => {
    // 1. Pressure curve matches touch's 0.65 baseline at normal writing force (~0.25) while keeping feather-light taper
    expect(mapPenPressure(0)).toBe(0.65);
    expect(mapPenPressure(0.02)).toBeLessThan(0.14);
    expect(mapPenPressure(0.25)).toBeCloseTo(0.65, 1);
    expect(mapPenPressure(0.5)).toBeGreaterThan(0.8);
    expect(mapPenPressure(1)).toBe(1);

    // 2. Normal writing posture (<= 42 deg) stays tilt = 0 so tip width matches touch; flat shading ramps smoothly
    const upright = computePenTiltAndAzimuth(2, 3, 0);
    expect(upright.tilt).toBe(0);
    expect(upright.azimuthRad).toBeNull();

    const normalWriting = computePenTiltAndAzimuth(28, 28, 0);
    expect(normalWriting.tilt).toBe(0);
    expect(normalWriting.azimuthRad).not.toBeNull();

    const tiltedRight = computePenTiltAndAzimuth(60, 0, Math.PI / 2);
    expect(tiltedRight.tilt).toBeGreaterThan(0.5);
    expect(tiltedRight.azimuthRad).toBeCloseTo(-Math.PI / 2, 4);

    // 3. Squeeze hover popover anchors above tip and flips below near top edge while clamping in viewport
    const vp = { width: 1024, height: 768, safeTop: 0, safeBottom: 0, safeLeft: 0, safeRight: 0 };
    const midPos = computePopoverStyleForPoint({ x: 500, y: 500 }, 310, 260, vp);
    expect(midPos.left).toBe(345);
    expect(midPos.top).toBe(220);

    const topEdgePos = computePopoverStyleForPoint({ x: 40, y: 90 }, 310, 260, vp);
    expect(topEdgePos.left).toBe(12);
    expect(topEdgePos.top).toBe(114);

    // 4. QuickShape snaps long straight-ish strokes but never collapses short strokes or closed loops
    const straightPts = [
      { x: 0.1, y: 0.2 },
      { x: 0.2, y: 0.205 },
      { x: 0.3, y: 0.198 },
      { x: 0.4, y: 0.202 },
    ];
    expect(shouldSnapStrokeToLine(straightPts, 1000, 1000)).toBe(true);

    const loopPts = [
      { x: 0.2, y: 0.2 },
      { x: 0.35, y: 0.2 },
      { x: 0.35, y: 0.35 },
      { x: 0.2, y: 0.35 },
      { x: 0.21, y: 0.22 },
    ];
    expect(shouldSnapStrokeToLine(loopPts, 1000, 1000)).toBe(false);

    const tinyPts = [
      { x: 0.2, y: 0.2 },
      { x: 0.204, y: 0.2 },
      { x: 0.208, y: 0.2 },
      { x: 0.212, y: 0.2 },
    ];
    expect(shouldSnapStrokeToLine(tinyPts, 1000, 1000)).toBe(false);
  });

  it('uses multiply blend for translucent Marker, clips Stay Inside Lines strokes, and stabilizes Ink Pen and Pencil', () => {
    // 1. Marker multiply threshold: translucent tinted layers blend optically; white/near-white and opaque marker stay source-over
    expect(getStrokeCompositeOperation(StrokeTool.MARKER, 0.75, '#FEF08A')).toBe('multiply');
    expect(getStrokeCompositeOperation(StrokeTool.MARKER, 0.75, '#EF4444')).toBe('multiply');
    expect(getStrokeCompositeOperation(StrokeTool.MARKER, 0.75, '#FFFFFF')).toBe('source-over');
    expect(getStrokeCompositeOperation(StrokeTool.MARKER, 0.75, '#E5E5EA')).toBe('source-over');
    expect(getStrokeCompositeOperation(StrokeTool.MARKER, MARKER_MULTIPLY_MAX_OPACITY - 0.01)).toBe(
      'multiply',
    );
    expect(getStrokeCompositeOperation(StrokeTool.MARKER, 1, '#EF4444')).toBe('source-over');
    expect(getStrokeCompositeOperation(StrokeTool.MARKER, 1, '#FFFFFF')).toBe('source-over');
    expect(getStrokeCompositeOperation(StrokeTool.ERASER, 0.5)).toBe('destination-out');
    expect(getStrokeCompositeOperation(StrokeTool.PEN, 0.6)).toBe('source-over');
    expect(getStrokeCompositeOperation(StrokeTool.PENCIL, 0.6)).toBe('source-over');
    expect(getStrokeCompositeOperation(StrokeTool.CRAYON, 0.6)).toBe('source-over');

    // 2. Stay Inside Lines region lookup: finds interior cell and snaps from a 1px outline pixel
    const w = 24;
    const h = 24;
    const mask = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (x === 10 || y === 10) {
          mask[y * w + x] = 1;
        }
      }
    }
    const insideRegion = computeRegionClipMask(mask, w, h, 4, 4);
    expect(insideRegion).not.toBeNull();
    expect(insideRegion!.minX).toBe(0);
    expect(insideRegion!.minY).toBe(0);
    // 10x10 open quadrant + 1px anti-halo bleed into line at x=10, y=10
    expect(insideRegion!.boxWidth).toBe(11);
    expect(insideRegion!.boxHeight).toBe(11);

    // Starting directly on the 1px black line snaps to an adjacent open quadrant
    const lineStartRegion = computeRegionClipMask(mask, w, h, 10, 4);
    expect(lineStartRegion).not.toBeNull();

    // Solid black mask returns null (no open pixel within 4px spiral)
    const solidMask = new Uint8Array(w * h).fill(1);
    expect(computeRegionClipMask(solidMask, w, h, 12, 12)).toBeNull();

    // 3. Protobuf + delta compression + worker packing preserve clipToRegion and stayInLines
    const clippedStroke = createStrokeOp({
      tool: StrokeTool.MARKER,
      color: '#F5B731',
      opacity: 0.75,
      size: 0.03,
      seed: 42,
      clipToRegion: true,
      points: [
        { x: 0.2, y: 0.2, pressure: 0.7, tilt: 0 },
        { x: 0.7, y: 0.2, pressure: 0.7, tilt: 0 },
      ],
    });
    const baseArtwork = createNewArtwork({ sheetId: 'butterfly', sheetTitle: 'Butterfly' });
    const toolState = buildProtoToolState({
      dockTool: 'marker',
      color: '#F5B731',
      toolSizes: { ...DEFAULT_TOOL_SIZES },
      toolOpacities: { ...DEFAULT_TOOL_OPACITIES },
      stayInLines: true,
    });
    const saved = create(SavedArtworkSchema, {
      ...baseArtwork,
      operations: [clippedStroke],
      cursor: 1,
      toolState,
    });
    const decoded = decodeArtwork(encodeArtwork(saved));
    expect(decoded.operations[0].action.case).toBe('stroke');
    if (decoded.operations[0].action.case === 'stroke') {
      expect(decoded.operations[0].action.value.clipToRegion).toBe(true);
    }
    expect(parseProtoToolState(decoded.toolState)?.stayInLines).toBe(true);
    expect(
      isProtoToolStateEqual(decoded.toolState, {
        dockTool: 'marker',
        color: '#F5B731',
        toolSizes: { ...DEFAULT_TOOL_SIZES },
        toolOpacities: { ...DEFAULT_TOOL_OPACITIES },
        stayInLines: false,
      }),
    ).toBe(false);

    const packed = packWorkerOperations(decoded.operations, 0, 1);
    expect(packed.hasBoundaryFill).toBe(true);
    expect(packed.ops[0].kind).toBe('stroke');
    if (packed.ops[0].kind === 'stroke') {
      expect(packed.ops[0].clipToRegion).toBe(true);
    }

    // 4. Velocity-adaptive stabilization dampens slow Pen/Pencil moves, ramps on fast sweeps, ignores Marker
    const prevPt = { x: 0.5, y: 0.5 };
    const slowPen = stabilizeStrokePoint(prevPt, 0.502, 0.5, StrokeTool.PEN, 1000, 1000, 40);
    const fastPen = stabilizeStrokePoint(prevPt, 0.512, 0.5, StrokeTool.PEN, 1000, 1000, 10);
    const slowRatio = (slowPen.x - prevPt.x) / 0.002;
    const fastRatio = (fastPen.x - prevPt.x) / 0.012;
    expect(slowRatio).toBeCloseTo(0.46, 2);
    expect(fastRatio).toBeCloseTo(0.88, 2);

    const slowPencil = stabilizeStrokePoint(prevPt, 0.502, 0.5, StrokeTool.PENCIL, 1000, 1000, 40);
    expect((slowPencil.x - prevPt.x) / 0.002).toBeCloseTo(0.62, 2);

    const markerRaw = stabilizeStrokePoint(prevPt, 0.502, 0.504, StrokeTool.MARKER, 1000, 1000, 40);
    expect(markerRaw).toEqual({ x: 0.502, y: 0.504 });
  });

  it('normalizes native storage locations and bridges folder pick/reset/copy/pending downloads', async () => {
    expect(normalizeNativeStorageLocation(null)).toEqual({
      isCustom: false,
      label: 'On This Device',
      available: true,
    });
    expect(
      normalizeNativeStorageLocation({
        isCustom: true,
        label: '  iCloud Drive / Drawings  ',
        available: false,
        pendingDownloads: 3.8,
      }),
    ).toEqual({
      isCustom: true,
      label: 'iCloud Drive / Drawings',
      available: false,
      pendingDownloads: 3,
    });
    expect(
      normalizeNativeStorageLocation({
        isCustom: true,
        label: '',
        available: true,
        pendingDownloads: 0,
      }),
    ).toEqual({
      isCustom: true,
      label: 'Custom Folder',
      available: true,
    });

    // Web (no native bridge): all native folder helpers return null / 0 gracefully
    expect(await getNativeStorageLocation()).toBeNull();
    expect(await pickNativeStorageFolder()).toBeNull();
    expect(await resetNativeStorageFolder()).toBeNull();
    expect(await copyPreviousStorageFolderPngs()).toBe(0);

    // Mock iOS WKWebView colorMeStorage bridge
    const sentMessages: unknown[] = [];
    const globalWithWin = globalThis as unknown as {
      window?: {
        webkit?: {
          messageHandlers?: {
            colorMeStorage?: { postMessage: (body: unknown) => Promise<unknown> };
          };
        };
      };
    };
    const prevWindow = globalWithWin.window;
    const mockHandler = {
      postMessage: async (body: unknown) => {
        sentMessages.push(body);
        const action = (body as { action?: string }).action;
        if (action === 'getStorageLocation') {
          return { location: { isCustom: false, label: 'On My iPad', available: true } };
        }
        if (action === 'pickStorageFolder') {
          return {
            cancelled: false,
            location: { isCustom: true, label: 'iCloud Drive', available: true },
            previousLabel: 'On My iPad',
            previousCount: 4,
          };
        }
        if (action === 'copyPreviousFolderPngs') {
          return { copied: 4 };
        }
        if (action === 'resetStorageFolder') {
          return {
            location: { isCustom: false, label: 'On My iPad', available: true },
            previousLabel: 'iCloud Drive',
            previousCount: 2,
          };
        }
        if (action === 'listPngs') {
          return { entries: [], pendingDownloads: 5 };
        }
        return {};
      },
    };
    globalWithWin.window = {
      webkit: { messageHandlers: { colorMeStorage: mockHandler } },
    };

    try {
      clearKnownPngFilenameIndex();
      expect(await getNativeStorageLocation()).toEqual({
        isCustom: false,
        label: 'On My iPad',
        available: true,
      });

      const picked = await pickNativeStorageFolder({ x: 120, y: 80 });
      expect(picked).toEqual({
        cancelled: false,
        location: { isCustom: true, label: 'iCloud Drive', available: true },
        previousLabel: 'On My iPad',
        previousCount: 4,
      });
      expect(sentMessages.at(-1)).toEqual({
        action: 'pickStorageFolder',
        anchorX: 120,
        anchorY: 80,
      });

      expect(await copyPreviousStorageFolderPngs()).toBe(4);

      const reset = await resetNativeStorageFolder();
      expect(reset).toEqual({
        location: { isCustom: false, label: 'On My iPad', available: true },
        previousLabel: 'iCloud Drive',
        previousCount: 2,
      });

      const listed = await listStoredPngArtworks();
      expect(listed).toEqual([]);
      expect(getLastPendingCloudDownloads()).toBe(5);
      expect(didLastNativeListFail()).toBe(false);
    } finally {
      globalWithWin.window = prevWindow;
    }
  });

  it('disambiguates iCloud conflict copy PNGs, recovers from unavailable folders, and clears filename cache on folder switch', async () => {
    const baseArt = createNewArtwork({ sheetId: 'butterfly', sheetTitle: 'Butterfly' });
    const olderArt = create(SavedArtworkSchema, {
      ...baseArt,
      updatedAtMs: 1000n,
    });
    const newerArt = create(SavedArtworkSchema, {
      ...baseArt,
      updatedAtMs: 2000n,
    });

    const encodeZtxt = async (art: typeof baseArt) => {
      const pbBytes = encodeArtwork(art);
      const magic = new TextEncoder().encode('pb2:');
      const framed = new Uint8Array(magic.length + pbBytes.length);
      framed.set(magic, 0);
      framed.set(pbBytes, magic.length);
      return `ztxtb64:${uint8ArrayToBase64(await deflateBytes(framed))}`;
    };

    const olderZtxt = await encodeZtxt(olderArt);
    const newerZtxt = await encodeZtxt(newerArt);

    // Direct disambiguation check: canonical keeps ID, conflict copy gets deterministic derived ID + (Copy)
    const direct = disambiguateDuplicateArtworkIds([
      {
        filename: 'butterfly-copy-9f2a.png',
        artwork: olderArt,
        byteSize: 1200,
        modifiedAtMs: 1000,
      },
      {
        filename: 'butterfly-orig.png',
        artwork: newerArt,
        byteSize: 1400,
        modifiedAtMs: 2000,
      },
    ]);
    expect(direct).toHaveLength(2);
    expect(direct[0].filename).toBe('butterfly-orig.png');
    expect(direct[0].artwork.id).toBe(baseArt.id);
    expect(direct[0].artwork.sheetTitle).toBe('Butterfly');
    expect(direct[1].filename).toBe('butterfly-copy-9f2a.png');
    expect(direct[1].artwork.id).not.toBe(baseArt.id);
    expect(direct[1].artwork.id).toContain('-copy-');
    expect(direct[1].artwork.sheetTitle).toBe('Butterfly (Copy)');

    // End-to-end native storage mock: conflict editing, deletion, folder unavailability, and switch vs cancel
    let folderAvailable = true;
    let cancelNextPick = true;
    const writtenCalls: Array<{ filename: string; replaceFilename?: string }> = [];
    const deletedFilenames: string[] = [];

    const globalWithWin = globalThis as unknown as {
      window?: {
        webkit?: {
          messageHandlers?: {
            colorMeStorage?: { postMessage: (body: unknown) => Promise<unknown> };
          };
        };
      };
    };
    const prevWindow = globalWithWin.window;
    globalWithWin.window = {
      webkit: {
        messageHandlers: {
          colorMeStorage: {
            postMessage: async (body: unknown) => {
              const req = body as Record<string, unknown>;
              if (req.action === 'listPngs') {
                if (!folderAvailable) {
                  throw new Error('Selected storage folder could not be found.');
                }
                return {
                  entries: [
                    {
                      filename: 'My Custom Butterfly.png',
                      byteSize: 1400,
                      modifiedAtMs: 2000,
                      embeddedText: newerZtxt,
                    },
                    {
                      filename: 'My Custom Butterfly-copy-1a2b.png',
                      byteSize: 1200,
                      modifiedAtMs: 1000,
                      embeddedText: olderZtxt,
                    },
                  ],
                  pendingDownloads: 0,
                };
              }
              if (req.action === 'writePng') {
                writtenCalls.push({
                  filename: String(req.filename),
                  replaceFilename:
                    typeof req.replaceFilename === 'string' ? req.replaceFilename : undefined,
                });
                return {
                  filename: String(req.filename),
                  byteSize: 1500,
                  modifiedAtMs: 3000,
                };
              }
              if (req.action === 'deletePng') {
                deletedFilenames.push(String(req.filename));
                return { ok: true };
              }
              if (req.action === 'pickStorageFolder') {
                if (cancelNextPick) return { cancelled: true };
                return {
                  cancelled: false,
                  location: { isCustom: true, label: 'Family iCloud', available: true },
                  previousLabel: 'On This iPad',
                  previousCount: 2,
                };
              }
              return {};
            },
          },
        },
      },
    };

    try {
      clearKnownPngFilenameIndex();
      const listed = await listStoredPngArtworks();
      expect(listed).toHaveLength(2);
      const primary = listed.find((i) => i.filename === 'My Custom Butterfly.png')!;
      const conflictCopy = listed.find((i) => i.filename === 'My Custom Butterfly-copy-1a2b.png')!;
      expect(primary.artwork.id).toBe(baseArt.id);
      expect(conflictCopy.artwork.id).not.toBe(baseArt.id);

      // Editing the conflict copy writes back to the conflict copy's filename, never clobbering primary
      const dummyPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      await writeStoredPngArtwork(conflictCopy.artwork, dummyPng);
      expect(writtenCalls.at(-1)?.filename).toBe('My Custom Butterfly-copy-1a2b.png');

      // Deleting the conflict copy removes only the conflict copy
      await deleteStoredPngById(conflictCopy.artwork.id);
      expect(deletedFilenames).toEqual(['My Custom Butterfly-copy-1a2b.png']);

      // Cancelling folder picker keeps the known custom filename for primary intact
      const cancelled = await pickNativeStorageFolder();
      expect(cancelled?.cancelled).toBe(true);
      await writeStoredPngArtwork(primary.artwork, dummyPng);
      expect(writtenCalls.at(-1)?.filename).toBe('My Custom Butterfly.png');

      // Switching to a new folder clears stale filename cache so primary writes with a canonical filename
      cancelNextPick = false;
      const switched = await pickNativeStorageFolder();
      expect(switched?.cancelled).toBe(false);
      await writeStoredPngArtwork(primary.artwork, dummyPng);
      expect(writtenCalls.at(-1)?.filename).toBe(buildCanonicalPngFilename(primary.artwork));

      // Unavailable folder sets didLastNativeListFail() and listArtworks() stays crash-free
      folderAvailable = false;
      await expect(listStoredPngArtworks()).rejects.toThrow();
      expect(didLastNativeListFail()).toBe(true);
      const fallbackItems = await listArtworks();
      expect(Array.isArray(fallbackItems)).toBe(true);

      // Recovery clears didLastNativeListFail()
      folderAvailable = true;
      const recovered = await listStoredPngArtworks();
      expect(recovered).toHaveLength(2);
      expect(didLastNativeListFail()).toBe(false);
    } finally {
      globalWithWin.window = prevWindow;
    }
  });

  it('renders My Book storage folder controls only on native and shows sync, unavailable, and migration banners', () => {
    const noop = () => {};
    const noopAsync = async () => {};
    const baseProps = {
      viewState: {
        tab: 'saved' as const,
        category: 'all' as const,
        searchQuery: '',
        scrollTop: 0,
        savedLayout: 'grid' as const,
      },
      onChangeViewState: noop,
      savedArtworks: [],
      savedArtworksLoaded: true,
      savedCountHint: 0,
      customCategories: [],
      activeArtworkId: '',
      onSelectSheet: noop,
      onDownloadSheet: noopAsync,
      onStartBlankPage: noop,
      onSelectSaved: noop,
      onDownloadSaved: noopAsync,
      onRenameSaved: noopAsync,
      onDeleteSaved: noop,
      onUploadCustomSheet: noop,
      onSaveCustomCategory: noopAsync,
      onDeleteCustomCategory: noopAsync,
      onExportArchive: noop,
      onImportArchive: noop,
      onCacheThumbnail: noop,
      onClose: noop,
    };

    // 1. Web: no storageLocation -> standard text, no native folder pill or banners, consistent header actions
    const webHtml = renderToStaticMarkup(React.createElement(GalleryModal, baseProps));
    expect(webHtml).toContain('category-pill-my-book');
    expect(webHtml).toContain('sidebar-my-book-card');
    expect(webHtml).toContain('my-book-header-emblem');
    expect(webHtml).toContain('my-book-empty-emblem');
    expect(webHtml.indexOf('sidebar-my-book-card')).toBeLessThan(
      webHtml.indexOf('category-pill-my-pages'),
    );
    expect(webHtml.indexOf('category-pill-my-pages')).toBeLessThan(
      webHtml.indexOf('gallery-sidebar-divider'),
    );
    expect(webHtml.indexOf('gallery-sidebar-divider')).toBeLessThan(
      webHtml.indexOf('<span class="category-pill-label">All</span>'),
    );
    expect(webHtml).toContain('My Templates');
    expect(webHtml).not.toContain('Saved on this device.');
    expect(webHtml).toContain('gallery-blank-btn');
    expect(webHtml).toContain('gallery-import-btn');
    expect(webHtml).toContain('multiple=""');
    expect(webHtml).toContain('.pdf');
    expect(webHtml).toContain('.zip');
    expect(webHtml.indexOf('gallery-blank-btn')).toBeLessThan(
      webHtml.indexOf('gallery-import-btn'),
    );
    expect(webHtml).toContain('gallery-count-pill');
    expect(webHtml).toContain('gallery-menu-trigger');
    expect(webHtml).toContain('aria-label="Sort drawings: Last Opened"');
    expect(webHtml).not.toContain('gallery-reshuffle-btn');
    expect(webHtml).toContain('saved-layout-toggle');
    expect(webHtml).toContain('aria-label="Grid"');
    expect(webHtml).toContain('aria-label="Collage"');
    expect(webHtml).not.toContain('storage-folder-pill');
    expect(webHtml).not.toContain('storage-banner');

    // Populated My Book renders fanned recent thumbnails in sidebar and completed count badge in header
    const populatedBookHtml = renderToStaticMarkup(
      React.createElement(GalleryModal, {
        ...baseProps,
        savedCountHint: 2,
        savedArtworks: [
          {
            artwork: create(SavedArtworkSchema, {
              id: 'art-1',
              sheetId: 'animals-cat',
              sheetTitle: 'Cat',
              completionStatus: CompletionStatus.COMPLETED,
              updatedAtMs: 2000n,
            }),
            thumbnailDataUrl: 'data:image/png;base64,AAA',
            byteSize: 1024,
          },
          {
            artwork: create(SavedArtworkSchema, {
              id: 'art-2',
              sheetId: 'animals-dog',
              sheetTitle: 'Dog',
              updatedAtMs: 1000n,
            }),
            thumbnailDataUrl: 'data:image/png;base64,BBB',
            byteSize: 1024,
          },
        ],
      }),
    );
    expect(populatedBookHtml).toContain('sidebar-my-book-stack');
    expect(populatedBookHtml).toContain('sidebar-my-book-thumb-d0');
    expect(populatedBookHtml).toContain('sidebar-my-book-thumb-d1');
    expect(populatedBookHtml).toContain('my-book-completed-pill');
    expect(populatedBookHtml).toContain('1 Completed');

    // Compact dropdown pills reflect active sort/layout in both My Book and Pages tabs
    const collageMixedHtml = renderToStaticMarkup(
      React.createElement(GalleryModal, {
        ...baseProps,
        viewState: {
          ...baseProps.viewState,
          savedSort: 'mixed',
          savedLayout: 'collage',
        },
      }),
    );
    expect(collageMixedHtml).toContain('aria-label="Sort drawings: Mixed"');
    expect(collageMixedHtml).toContain('gallery-reshuffle-btn');
    expect(collageMixedHtml).toContain('saved-layout-btn active" aria-pressed="true" aria-label="Collage"');

    const sheetsSortHtml = renderToStaticMarkup(
      React.createElement(GalleryModal, {
        ...baseProps,
        viewState: {
          ...baseProps.viewState,
          tab: 'sheets',
          sheetSort: 'used',
        },
      }),
    );
    expect(sheetsSortHtml).toContain('gallery-count-pill');
    expect(sheetsSortHtml).toContain('gallery-menu-trigger');
    expect(sheetsSortHtml).toContain('aria-label="Sort coloring pages: Recently Used"');
    expect(sheetsSortHtml).toContain('.zip');
    expect(sheetsSortHtml).not.toContain('gallery-preview-toggle');
    expect(sheetsSortHtml).not.toContain('class="category-pill-count"');
    expect(sheetsSortHtml).toContain('is-reveal-bw');
    expect(sheetsSortHtml).not.toContain('is-reveal-color');
    expect(sheetsSortHtml).toContain('data-sheet-peek-id=');
    expect(sheetsSortHtml).not.toContain('saved-layout-toggle');

    // Touch press-and-hold peek cancels immediately when the user scrolls beyond slop threshold
    expect(isTouchPeekMoveCancelled(0, 0)).toBe(false);
    expect(isTouchPeekMoveCancelled(6, 6)).toBe(false);
    expect(isTouchPeekMoveCancelled(0, 10)).toBe(true);
    expect(isTouchPeekMoveCancelled(7, 7)).toBe(true);

    // 2. Native default folder: shows pill with label, no refresh button or banners
    const defaultNativeHtml = renderToStaticMarkup(
      React.createElement(GalleryModal, {
        ...baseProps,
        storageLocation: { isCustom: false, label: 'On This iPad', available: true },
        onPickStorageFolder: noop,
        onRefreshStorage: noop,
      }),
    );
    expect(defaultNativeHtml).toContain('storage-folder-pill');
    expect(defaultNativeHtml).toContain('On This iPad');
    expect(defaultNativeHtml).not.toContain('storage-refresh-btn');
    expect(defaultNativeHtml).not.toContain('storage-banner');

    // 3. Native custom folder with pending iCloud downloads + migration prompt
    const customSyncHtml = renderToStaticMarkup(
      React.createElement(GalleryModal, {
        ...baseProps,
        storageLocation: {
          isCustom: true,
          label: 'iCloud Drive',
          available: true,
          pendingDownloads: 3,
        },
        pendingFolderMigration: {
          previousLabel: 'On This iPad',
          previousCount: 5,
          targetLabel: 'iCloud Drive',
        },
        onPickStorageFolder: noop,
        onResetStorageFolder: noop,
        onCopyPreviousFolder: noop,
        onDismissFolderMigration: noop,
        onRefreshStorage: noop,
      }),
    );
    expect(customSyncHtml).toContain('iCloud Drive');
    expect(customSyncHtml).toContain('storage-refresh-btn');
    expect(customSyncHtml).toContain('Downloading 3 from iCloud...');
    expect(customSyncHtml).toContain('Copy 5 drawings from');
    expect(customSyncHtml).toContain('Copy Drawings');
    expect(customSyncHtml).toContain('Keep Separate');

    // 4. Unavailable custom folder warning banner
    const unavailableHtml = renderToStaticMarkup(
      React.createElement(GalleryModal, {
        ...baseProps,
        storageLocation: { isCustom: true, label: 'USB Drive', available: false },
        onPickStorageFolder: noop,
        onResetStorageFolder: noop,
      }),
    );
    expect(unavailableHtml).toContain('storage-banner-warn');
    expect(unavailableHtml).toContain('USB Drive');
    expect(unavailableHtml).toContain('Reconnect Folder...');
    expect(unavailableHtml).toContain('Use Default Storage');
  });

  it('pauses thumbnail decoding during fast scrolls, cancels offscreen jobs, and caches thumbnails in an LRU', async () => {
    clearSheetThumbCacheForTests();

    // 1. LRU cache stores, refreshes recency, and evicts oldest beyond MAX_RASTER_THUMB_CACHE
    for (let i = 0; i < MAX_RASTER_THUMB_CACHE + 5; i += 1) {
      setCachedSheetThumbSrc(`/sheets/s-${i}.svg`, `blob:thumb-${i}`, false);
    }
    expect(getCachedSheetThumbSrc('/sheets/s-0.svg')).toBeNull();
    expect(getCachedSheetThumbSrc(`/sheets/s-${MAX_RASTER_THUMB_CACHE + 4}.svg`)).toBe(
      `blob:thumb-${MAX_RASTER_THUMB_CACHE + 4}`,
    );

    // 2. Scroll-velocity scheduler pauses on fast flick, skips cancelled offscreen cards, and respects concurrency
    const scheduler = new ThumbLoadScheduler({
      maxConcurrent: 2,
      fastVelocityThreshold: 0.9,
      settleDelayMs: 25,
    });
    const started: string[] = [];
    let active = 0;
    let peakActive = 0;

    // Simulate a fast flick: 0 -> 150px in 20ms (7.5 px/ms)
    scheduler.notifyScroll(0, 1000);
    scheduler.notifyScroll(150, 1020);
    expect(scheduler.isPaused()).toBe(true);

    const makeJob = (id: string) => ({
      key: id,
      run: async () => {
        started.push(id);
        active += 1;
        peakActive = Math.max(peakActive, active);
        await new Promise((r) => setTimeout(r, 15));
        active -= 1;
      },
    });

    scheduler.enqueue(makeJob('passed-1'));
    scheduler.enqueue(makeJob('visible-1'));
    scheduler.enqueue(makeJob('visible-2'));
    scheduler.enqueue(makeJob('visible-3'));
    // Card scrolled past viewport before settle -> cancel removes it
    scheduler.cancel('passed-1');

    // While paused, nothing should have started yet
    await new Promise((r) => setTimeout(r, 10));
    expect(started).toEqual([]);

    // Wait for scroll settle + jobs to drain
    await new Promise((r) => setTimeout(r, 90));
    expect(scheduler.isPaused()).toBe(false);
    expect(started).toEqual(['visible-1', 'visible-2', 'visible-3']);
    expect(peakActive).toBeLessThanOrEqual(2);

    // React 18 StrictMode double-mount cycle: dispose() followed by activate() must resume accepting jobs
    scheduler.dispose();
    scheduler.activate();
    scheduler.enqueue(makeJob('after-strictmode-remount'));
    await new Promise((r) => setTimeout(r, 40));
    expect(started).toContain('after-strictmode-remount');
    scheduler.dispose();

    // Two-tier priority queue: high-priority visible cards run before low-priority lookahead prefetches,
    // and promoting a queued prefetch card to high priority moves it ahead of remaining prefetches.
    const prioOrder: string[] = [];
    const prioScheduler = new ThumbLoadScheduler({ maxConcurrent: 1, settleDelayMs: 10 });
    const makePrioJob = (id: string, priority: 'high' | 'low') => ({
      key: id,
      priority,
      run: async () => {
        prioOrder.push(id);
        await new Promise((r) => setTimeout(r, 5));
      },
    });
    prioScheduler.enqueue(makePrioJob('prefetch-1', 'low'));
    prioScheduler.enqueue(makePrioJob('prefetch-2', 'low'));
    prioScheduler.enqueue(makePrioJob('visible-first', 'high'));
    // Promote prefetch-2 to high priority
    prioScheduler.enqueue(makePrioJob('prefetch-2', 'high'));
    await new Promise((r) => setTimeout(r, 60));
    expect(prioOrder).toEqual(['visible-first', 'prefetch-2', 'prefetch-1']);
    prioScheduler.dispose();

    // Mid-scroll loading: fast-path scheduler keeps high-priority visible cards decoding during
    // fast flicks while holding low-priority lookahead, and unpauses as soon as velocity eases.
    const liveStarted: string[] = [];
    const liveScheduler = new ThumbLoadScheduler({
      maxConcurrent: 2,
      fastVelocityThreshold: 2.0,
      settleDelayMs: 500,
      pauseHighOnFastScroll: false,
    });
    liveScheduler.notifyScroll(0, 1000);
    liveScheduler.notifyScroll(120, 1020); // 6.0 px/ms -> fast flick
    expect(liveScheduler.isPaused()).toBe(true);
    liveScheduler.enqueue({
      key: 'low-lookahead',
      priority: 'low',
      run: async () => {
        liveStarted.push('low-lookahead');
      },
    });
    liveScheduler.enqueue({
      key: 'high-visible',
      priority: 'high',
      run: async () => {
        liveStarted.push('high-visible');
      },
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(liveStarted).toEqual(['high-visible']);

    // Slow down mid-scroll (0.2 px/ms < 2.0 * 0.6) -> unpauses immediately without waiting 500ms
    liveScheduler.notifyScroll(124, 1040);
    expect(liveScheduler.isPaused()).toBe(false);
    await new Promise((r) => setTimeout(r, 10));
    expect(liveStarted).toEqual(['high-visible', 'low-lookahead']);
    liveScheduler.dispose();

    // 3. Pages gallery renders placeholder icons immediately for unloaded cards
    clearSheetThumbCacheForTests();
    const noop = () => {};
    const noopAsync = async () => {};
    const pagesHtml = renderToStaticMarkup(
      React.createElement(GalleryModal, {
        viewState: {
          tab: 'sheets',
          category: 'all',
          searchQuery: '',
          scrollTop: 0,
          savedLayout: 'grid',
        },
        onChangeViewState: noop,
        savedArtworks: [],
        savedArtworksLoaded: true,
        customCategories: [],
        activeArtworkId: '',
        onSelectSheet: noop,
        onDownloadSheet: noopAsync,
        onStartBlankPage: noop,
        onSelectSaved: noop,
        onDownloadSaved: noopAsync,
        onRenameSaved: noopAsync,
        onDeleteSaved: noop,
        onUploadCustomSheet: noop,
        onSaveCustomCategory: noopAsync,
        onDeleteCustomCategory: noopAsync,
        onExportArchive: noop,
        onImportArchive: noop,
        onCacheThumbnail: noop,
        onClose: noop,
      }),
    );
    expect(pagesHtml).toContain('thumb-placeholder');
    expect(pagesHtml).toContain('thumb-placeholder-icon');
    expect(pagesHtml).toContain('gallery-sidebar');
    expect(pagesHtml).toContain('gallery-blank-btn');
    expect(pagesHtml.indexOf('gallery-blank-btn')).toBeLessThan(
      pagesHtml.indexOf('gallery-import-btn'),
    );

    // 4. Precomputed WebP thumbnail resolution maps bundled SVGs only and covers all local sheets
    expect(resolvePrecomputedSheetThumbUrl('/sheets/alien-planet.svg')).toBe(
      '/sheet-thumbs/alien-planet.webp',
    );
    expect(resolvePrecomputedSheetThumbUrl('./sheets/cat.svg?v=1')).toBe(
      './sheet-thumbs/cat.webp',
    );
    expect(resolvePrecomputedSheetThumbUrl('https://example.com/sheets/cat.svg')).toBeNull();
    expect(resolvePrecomputedSheetThumbUrl('data:image/svg+xml;utf8,<svg/>')).toBeNull();

    const fs = await import('node:fs');
    const path = await import('node:path');
    const sheetsDir = path.resolve(process.cwd(), 'public', 'sheets');
    const thumbsDir = path.resolve(process.cwd(), 'public', 'sheet-thumbs');
    const svgFiles = fs.readdirSync(sheetsDir).filter((f: string) => f.endsWith('.svg'));
    const missing = svgFiles.filter((f: string) => {
      const thumbPath = path.join(thumbsDir, f.replace(/\.svg$/i, '.webp'));
      return !fs.existsSync(thumbPath) || fs.statSync(thumbPath).size === 0;
    });
    expect(missing).toEqual([]);

    // 5. Category recency sorting puts most recently used categories first while preserving default order for others
    const cats = [{ id: 'animals' }, { id: 'nature' }, { id: 'space' }, { id: 'food' }];
    let recency = recordCategoryUsage({}, 'space', 1000);
    recency = recordCategoryUsage(recency, 'food', 2000);
    expect(sortCategoriesByRecency(cats, recency).map((c) => c.id)).toEqual([
      'food',
      'space',
      'animals',
      'nature',
    ]);
    // Selecting an already-seen category again bumps it to the top even with an equal clock tick
    recency = recordCategoryUsage(recency, 'space', 2000);
    expect(sortCategoriesByRecency(cats, recency).map((c) => c.id)).toEqual([
      'space',
      'food',
      'animals',
      'nature',
    ]);

    // 6. SheetInfoPopover renders the same inline title rename UI as ArtworkInfoPopover for editable custom pages
    const customSheet = {
      id: 'custom-my-pages:1',
      title: 'My Dragon',
      category: 'custom-my-pages',
      difficulty: 'medium' as const,
      svgUrl: 'data:image/svg+xml;utf8,<svg/>',
      author: 'Custom Category',
      license: '',
      licenseUrl: '',
      sourceName: '',
      sourceUrl: '',
      adapted: false,
    };
    const editablePopoverHtml = renderToStaticMarkup(
      React.createElement(SheetInfoPopover, {
        sheet: customSheet,
        categories: ['My Pages'],
        anchor: { x: 100, y: 100 },
        pinned: true,
        onClose: noop,
        onRename: noop,
        onReplaceImage: noop,
      }),
    );
    expect(editablePopoverHtml).toContain('artwork-info-title-btn');
    expect(editablePopoverHtml).toContain('artwork-title-edit-btn');
    expect(editablePopoverHtml).toContain('Replace Image');

    const readOnlyPopoverHtml = renderToStaticMarkup(
      React.createElement(SheetInfoPopover, {
        sheet: customSheet,
        categories: ['Animals'],
        anchor: { x: 100, y: 100 },
        pinned: true,
        onClose: noop,
      }),
    );
    expect(readOnlyPopoverHtml).not.toContain('artwork-info-title-btn');
    expect(readOnlyPopoverHtml).not.toContain('Replace Image');
  });

  it('extracts perceptual edges from low-contrast photos, isoluminant colors, dark ink lines, and shadowed paper sketches', async () => {
    // 1. Low-contrast shaded photo step (RGB 108 vs 144 -> ΔL ≈ 15) is cleanly detected
    const w = 160;
    const h = 160;
    const lowContrast = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const inside = x >= 45 && x < 115 && y >= 45 && y < 115;
        const v = inside ? 108 : 146;
        lowContrast[i] = v;
        lowContrast[i + 1] = v + 2;
        lowContrast[i + 2] = v + 5;
        lowContrast[i + 3] = 255;
      }
    }
    const lowMask = extractPerceptualLineArtMask(lowContrast, w, h);
    let leftBorderHits = 0;
    for (let y = 55; y < 105; y++) {
      if (lowMask[y * w + 44] || lowMask[y * w + 45] || lowMask[y * w + 46]) {
        leftBorderHits++;
      }
    }
    expect(leftBorderHits).toBeGreaterThan(40);
    // Flat interior stays clean paper (no solid fill)
    expect(lowMask[80 * w + 80]).toBe(0);

    // 2. Isoluminant chromatic boundary (saturated red vs saturated green of matching luminance ~128)
    const iso = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const inside = (x - 80) * (x - 80) + (y - 80) * (y - 80) <= 36 * 36;
        if (inside) {
          iso[i] = 220;
          iso[i + 1] = 85;
          iso[i + 2] = 85;
        } else {
          iso[i] = 65;
          iso[i + 1] = 168;
          iso[i + 2] = 85;
        }
        iso[i + 3] = 255;
      }
    }
    const isoMask = extractPerceptualLineArtMask(iso, w, h);
    let circleBoundaryHits = 0;
    for (let deg = 0; deg < 360; deg += 5) {
      const rad = (deg * Math.PI) / 180;
      const cx = Math.round(80 + Math.cos(rad) * 36);
      const cy = Math.round(80 + Math.sin(rad) * 36);
      let found = false;
      for (let dy = -2; dy <= 2 && !found; dy++) {
        for (let dx = -2; dx <= 2 && !found; dx++) {
          if (isoMask[(cy + dy) * w + (cx + dx)]) found = true;
        }
      }
      if (found) circleBoundaryHits++;
    }
    expect(circleBoundaryHits).toBeGreaterThan(60);
    expect(isoMask[80 * w + 80]).toBe(0);

    // 3. Dark ink line on colored background fills as a single solid line (not hollow railroad tracks)
    // while a broad dark block outlines only its perimeter without filling its center solid black
    const inkTest = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const onStroke = y >= 33 && y <= 36 && x >= 24 && x <= 136; // 4px wide dark stroke
        const onDarkBlock = x >= 50 && x <= 110 && y >= 85 && y <= 135; // 60x50 dark shape
        if (onStroke || onDarkBlock) {
          inkTest[i] = 18;
          inkTest[i + 1] = 20;
          inkTest[i + 2] = 24;
        } else {
          inkTest[i] = 185;
          inkTest[i + 1] = 205;
          inkTest[i + 2] = 235;
        }
        inkTest[i + 3] = 255;
      }
    }
    const inkMask = extractPerceptualLineArtMask(inkTest, w, h);
    // Center of 4px ink stroke is filled solid
    expect(inkMask[34 * w + 80]).toBe(1);
    expect(inkMask[35 * w + 80]).toBe(1);
    // Center of 60x50 dark block stays hollow white fillable paper
    expect(inkMask[110 * w + 80]).toBe(0);

    // 4. Photographed B&W sketch on warm, unevenly shadowed paper stays on local-paper-normalized B&W path
    const sketchW = 140;
    const sketchH = 140;
    const sketchRgba = new Uint8ClampedArray(sketchW * sketchH * 4);
    for (let y = 0; y < sketchH; y++) {
      for (let x = 0; x < sketchW; x++) {
        const i = (y * sketchW + x) * 4;
        // Paper darkens from ~232 (top-left) down to ~148 (bottom-right) with warm paper tint
        const paperBase = 232 - 84 * ((x / sketchW) * 0.5 + (y / sketchH) * 0.5);
        const onBox =
          ((x >= 25 && x <= 115 && (Math.abs(y - 25) <= 2 || Math.abs(y - 115) <= 2)) ||
            (y >= 25 && y <= 115 && (Math.abs(x - 25) <= 2 || Math.abs(x - 115) <= 2)));
        const lum = onBox ? 35 : paperBase;
        sketchRgba[i] = Math.round(lum);
        sketchRgba[i + 1] = Math.round(lum * 0.96);
        sketchRgba[i + 2] = Math.round(lum * 0.9);
        sketchRgba[i + 3] = 255;
      }
    }
    expect(isShadedOrColoredRaster(sketchRgba)).toBe(false);
    const sketchSvg = vectorizeBwRgbaToSvg(sketchRgba, sketchW, sketchH);
    expect(sketchSvg).toContain('<path');
    // Shadowed bottom-right corner outside the drawn box must not become a filled solid blob
    const pathMatch = sketchSvg.match(/d="([^"]+)"/);
    expect(pathMatch).toBeTruthy();
    // Subpath count should reflect the clean box outline (outer + inner loop), not dozens of shadow artifacts
    const subpaths = (pathMatch![1].match(/M\d/g) || []).length;
    expect(subpaths).toBeGreaterThanOrEqual(2);
    expect(subpaths).toBeLessThanOrEqual(6);

    // 5. Vectorization testdata suite manifest, inputs, outputs, and gallery stay present and valid
    const fs = await import('node:fs');
    const path = await import('node:path');
    const vecDir = path.resolve(process.cwd(), 'testdata', 'vectorization');
    const manifestPath = path.join(vecDir, 'manifest.json');
    expect(fs.existsSync(manifestPath)).toBe(true);
    expect(fs.existsSync(path.join(vecDir, 'index.html'))).toBe(true);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Array<{
      name: string;
      route: string;
      inputRel: string;
      outputSvgRel: string;
      comparisonRel: string;
      svgBytes: number;
    }>;
    expect(manifest.length).toBeGreaterThanOrEqual(36);
    for (const entry of manifest) {
      expect(fs.existsSync(path.join(vecDir, entry.inputRel))).toBe(true);
      expect(fs.existsSync(path.join(vecDir, entry.outputSvgRel))).toBe(true);
      expect(fs.existsSync(path.join(vecDir, entry.comparisonRel))).toBe(true);
      expect(entry.svgBytes).toBeGreaterThan(1000);
    }
    const byName = new Map(manifest.map((m) => [m.name, m]));
    expect(byName.get('drawing-bw-clean-scan')?.route).toBe('bw-paper-normalized');
    expect(byName.get('drawing-bw-shadowed-paper')?.route).toBe('bw-paper-normalized');
    expect(byName.get('render-plush-dinosaur')?.route).toBe('perceptual-lab-edges');
    expect(byName.get('photo-portrait-artist')?.route).toBe('perceptual-lab-edges');

    // 6. Drag/drop routes image files to coloring book templates consistently regardless of tab/view
    expect(shouldDropCreateTemplate(true, 'sheets')).toBe(true);
    expect(shouldDropCreateTemplate(true, 'saved')).toBe(true);
    expect(shouldDropCreateTemplate(false, 'sheets')).toBe(true);

    expect(isImportableTemplateImageFile({ name: 'photo.jpg', type: 'image/jpeg' })).toBe(true);
    expect(isImportableTemplateImageFile({ name: 'sketch.svg', type: '' })).toBe(true);
    expect(isImportableTemplateImageFile({ name: 'backup.zip', type: 'application/zip' })).toBe(false);

    const localPack = {
      id: 'custom-dinosaurs',
      label: 'Dinosaurs',
      createdAtMs: 100,
      updatedAtMs: 100,
      sheets: [],
    };
    const remotePack = {
      id: 'custom-remote',
      label: 'Remote Pack',
      sourceUrl: 'https://example.com/pack.json',
      createdAtMs: 100,
      updatedAtMs: 100,
      sheets: [],
    };
    // Viewing an editable local custom category adds templates there
    expect(
      resolveEditableTemplateTargetCategory([localPack, remotePack], 'custom-dinosaurs').id,
    ).toBe('custom-dinosaurs');
    // Viewing a built-in or remote category falls back to My Pages
    expect(
      resolveEditableTemplateTargetCategory([localPack, remotePack], 'custom-remote').id,
    ).toBe(CUSTOM_TEMPLATES_CATEGORY_ID);
    expect(resolveEditableTemplateTargetCategory([localPack], 'animals').label).toBe(
      CUSTOM_TEMPLATES_CATEGORY_LABEL,
    );

    const appended = appendTemplatesToCustomCategory(
      resolveEditableTemplateTargetCategory([], 'all'),
      [
        {
          id: 'custom-my-pages:tpl-1',
          title: 'Golden Retriever',
          difficulty: 'medium',
          svgUrl: '',
          inlineSvg: '<svg/>',
        },
      ],
      5000,
    );
    expect(appended.id).toBe(CUSTOM_TEMPLATES_CATEGORY_ID);
    expect(appended.createdAtMs).toBe(5000);
    expect(appended.sheets).toHaveLength(1);
    expect(appended.sheets[0].title).toBe('Golden Retriever');

    // 7. Off-main-thread raster vectorization fallback emits progress stages and formats labels
    expect(
      formatTemplateImportProgressLabel({
        completed: 0,
        total: 1,
        currentTitle: 'Sunset',
        stage: 'tracing',
      }),
    ).toBe('Tracing outlines: Sunset');
    expect(
      formatTemplateImportProgressLabel({
        completed: 1,
        total: 4,
        currentTitle: 'Cat',
        stage: 'vectorizing',
      }),
    ).toBe('Vectorizing paths (2 of 4)');

    const stages: string[] = [];
    const workerFallbackRes = await vectorizeRasterOffMainThread(iso, w, h, {
      onStage: (stage) => stages.push(stage),
    });
    expect(stages).toEqual(['analyzing', 'tracing', 'vectorizing']);
    expect(workerFallbackRes.svg).toContain('<svg');
    expect(workerFallbackRes.svg).toContain('<path');

    // 8. Worker crash automatically falls back to main thread, and AbortSignal cancels & terminates busy worker
    try {
      let crashTerminated = false;
      setLineArtWorkerFactoryForTests(
        () =>
          ({
            onmessage: null,
            onerror: null,
            onmessageerror: null,
            postMessage() {
              setTimeout(() => {
                (this as unknown as { onerror?: (ev: Event) => void }).onerror?.(
                  new Event('error'),
                );
              }, 0);
            },
            terminate() {
              crashTerminated = true;
            },
          }) as unknown as Worker,
      );
      const recovered = await vectorizeRasterOffMainThread(iso, w, h);
      expect(crashTerminated).toBe(true);
      expect(recovered.svg).toContain('<svg');

      let cancelTerminated = false;
      setLineArtWorkerFactoryForTests(
        () =>
          ({
            onmessage: null,
            onerror: null,
            onmessageerror: null,
            postMessage() {
              // Simulate a busy worker that has not responded yet
            },
            terminate() {
              cancelTerminated = true;
            },
          }) as unknown as Worker,
      );
      const ac = new AbortController();
      const pendingPromise = vectorizeRasterOffMainThread(iso, w, h, { signal: ac.signal });
      ac.abort();
      await expect(pendingPromise).rejects.toSatisfy((err: unknown) => isImportAbortError(err));
      expect(cancelTerminated).toBe(true);
    } finally {
      setLineArtWorkerFactoryForTests(null);
    }
  });
});

describe('Multi-tier undo/redo checkpoint engine (pixel-exact & bounded VRAM)', () => {
  interface PixelCanvasMock {
    canvas: HTMLCanvasElement;
    rgba: Uint8ClampedArray;
    released: boolean;
  }

  function parseCssColor(style: string): [number, number, number, number] {
    const s = style.trim();
    if (s.startsWith('#')) {
      const hex = s.slice(1);
      if (hex.length === 3) {
        return [
          parseInt(hex[0] + hex[0], 16),
          parseInt(hex[1] + hex[1], 16),
          parseInt(hex[2] + hex[2], 16),
          255,
        ];
      }
      if (hex.length === 6) {
        return [
          parseInt(hex.slice(0, 2), 16),
          parseInt(hex.slice(2, 4), 16),
          parseInt(hex.slice(4, 6), 16),
          255,
        ];
      }
    }
    const rgbaMatch = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(
      s,
    );
    if (rgbaMatch) {
      return [
        Math.max(0, Math.min(255, Math.round(Number(rgbaMatch[1])))),
        Math.max(0, Math.min(255, Math.round(Number(rgbaMatch[2])))),
        Math.max(0, Math.min(255, Math.round(Number(rgbaMatch[3])))),
        rgbaMatch[4] !== undefined
          ? Math.max(0, Math.min(255, Math.round(Number(rgbaMatch[4]) * 255)))
          : 255,
      ];
    }
    return [0, 0, 0, 255];
  }

  function createPixelCanvasHarness(w: number, h: number) {
    const allocated: PixelCanvasMock[] = [];
    const bufferByCanvas = new WeakMap<object, Uint8ClampedArray>();

    const blendPixel = (
      dst: Uint8ClampedArray,
      idx: number,
      sr: number,
      sg: number,
      sb: number,
      sa: number,
      op: GlobalCompositeOperation,
    ) => {
      if (op === 'copy') {
        dst[idx] = sr;
        dst[idx + 1] = sg;
        dst[idx + 2] = sb;
        dst[idx + 3] = sa;
        return;
      }
      const dr = dst[idx];
      const dg = dst[idx + 1];
      const db = dst[idx + 2];
      const da = dst[idx + 3];
      const aSrc = sa / 255;
      const aDst = da / 255;

      if (op === 'destination-out') {
        const outA = aDst * (1 - aSrc);
        if (outA <= 1e-4) {
          dst[idx] = 0;
          dst[idx + 1] = 0;
          dst[idx + 2] = 0;
          dst[idx + 3] = 0;
        } else {
          dst[idx + 3] = Math.round(outA * 255);
        }
        return;
      }
      if (op === 'destination-in') {
        const outA = aDst * aSrc;
        if (outA <= 1e-4) {
          dst[idx] = 0;
          dst[idx + 1] = 0;
          dst[idx + 2] = 0;
          dst[idx + 3] = 0;
        } else {
          dst[idx + 3] = Math.round(outA * 255);
        }
        return;
      }
      if (sa === 0) return;

      if (op === 'destination-over') {
        const outA = aDst + aSrc * (1 - aDst);
        if (outA <= 1e-4) return;
        dst[idx] = Math.round((dr * aDst + sr * aSrc * (1 - aDst)) / outA);
        dst[idx + 1] = Math.round((dg * aDst + sg * aSrc * (1 - aDst)) / outA);
        dst[idx + 2] = Math.round((db * aDst + sb * aSrc * (1 - aDst)) / outA);
        dst[idx + 3] = Math.round(outA * 255);
        return;
      }

      if (op === 'multiply') {
        const mr = Math.round((sr * dr) / 255);
        const mg = Math.round((sg * dg) / 255);
        const mb = Math.round((sb * db) / 255);
        const outA = aSrc + aDst * (1 - aSrc);
        if (outA <= 1e-4) return;
        const mixR = sr * (1 - aDst) + mr * aDst;
        const mixG = sg * (1 - aDst) + mg * aDst;
        const mixB = sb * (1 - aDst) + mb * aDst;
        dst[idx] = Math.round((mixR * aSrc + dr * aDst * (1 - aSrc)) / outA);
        dst[idx + 1] = Math.round((mixG * aSrc + dg * aDst * (1 - aSrc)) / outA);
        dst[idx + 2] = Math.round((mixB * aSrc + db * aDst * (1 - aSrc)) / outA);
        dst[idx + 3] = Math.round(outA * 255);
        return;
      }

      // Default source-over
      const outA = aSrc + aDst * (1 - aSrc);
      if (outA <= 1e-4) return;
      dst[idx] = Math.round((sr * aSrc + dr * aDst * (1 - aSrc)) / outA);
      dst[idx + 1] = Math.round((sg * aSrc + dg * aDst * (1 - aSrc)) / outA);
      dst[idx + 2] = Math.round((sb * aSrc + db * aDst * (1 - aSrc)) / outA);
      dst[idx + 3] = Math.round(outA * 255);
    };

    const createCanvas = (cw = w, ch = h): PixelCanvasMock => {
      let curW = cw;
      let curH = ch;
      let rgba = new Uint8ClampedArray(Math.max(0, cw * ch * 4));

      let globalAlpha = 1;
      let globalCompositeOperation: GlobalCompositeOperation = 'source-over';
      let fillStyle = '#000000';
      let strokeStyle = '#000000';
      let lineWidth = 1;
      let pathPts: Array<{ x: number; y: number }> = [];
      let arcCircles: Array<{ x: number; y: number; r: number }> = [];
      const stack: Array<{
        globalAlpha: number;
        globalCompositeOperation: GlobalCompositeOperation;
        fillStyle: string;
        strokeStyle: string;
        lineWidth: number;
      }> = [];

      const paintDisc = (cx: number, cy: number, radius: number, color: string) => {
        if (curW <= 0 || curH <= 0) return;
        const [cr, cg, cb, ca] = parseCssColor(color);
        const effA = Math.max(0, Math.min(255, Math.round((ca / 255) * globalAlpha * 255)));
        const r = Math.max(0.6, radius);
        const minX = Math.max(0, Math.floor(cx - r));
        const maxX = Math.min(curW - 1, Math.ceil(cx + r));
        const minY = Math.max(0, Math.floor(cy - r));
        const maxY = Math.min(curH - 1, Math.ceil(cy + r));
        const r2 = r * r;
        for (let py = minY; py <= maxY; py++) {
          for (let px = minX; px <= maxX; px++) {
            const dx = px + 0.5 - cx;
            const dy = py + 0.5 - cy;
            if (dx * dx + dy * dy <= r2) {
              blendPixel(rgba, (py * curW + px) * 4, cr, cg, cb, effA, globalCompositeOperation);
            }
          }
        }
      };

      const paintSegment = (
        x0: number,
        y0: number,
        x1: number,
        y1: number,
        color: string,
        radius: number,
      ) => {
        const dist = Math.hypot(x1 - x0, y1 - y0);
        const steps = Math.max(1, Math.ceil(dist));
        const rad = Math.max(0.6, radius);
        for (let s = 0; s <= steps; s++) {
          const t = s / steps;
          paintDisc(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, rad, color);
        }
      };

      const ctx = {
        get globalAlpha() {
          return globalAlpha;
        },
        set globalAlpha(v: number) {
          globalAlpha = v;
        },
        get globalCompositeOperation() {
          return globalCompositeOperation;
        },
        set globalCompositeOperation(v: GlobalCompositeOperation) {
          globalCompositeOperation = v;
        },
        get fillStyle() {
          return fillStyle;
        },
        set fillStyle(v: string) {
          fillStyle = String(v);
        },
        get strokeStyle() {
          return strokeStyle;
        },
        set strokeStyle(v: string) {
          strokeStyle = String(v);
        },
        get lineWidth() {
          return lineWidth;
        },
        set lineWidth(v: number) {
          lineWidth = v;
        },
        lineCap: 'round',
        lineJoin: 'round',
        createImageData(rw: number, rh: number) {
          return {
            data: new Uint8ClampedArray(Math.max(0, rw * rh * 4)),
            width: rw,
            height: rh,
          };
        },
        createPattern(_source: unknown, _rep?: string) {
          return '#4B5563';
        },
        translate() {},
        rotate() {},
        scale() {},
        setTransform() {},
        save() {
          stack.push({
            globalAlpha,
            globalCompositeOperation,
            fillStyle,
            strokeStyle,
            lineWidth,
          });
        },
        restore() {
          const prev = stack.pop();
          if (prev) {
            globalAlpha = prev.globalAlpha;
            globalCompositeOperation = prev.globalCompositeOperation;
            fillStyle = prev.fillStyle;
            strokeStyle = prev.strokeStyle;
            lineWidth = prev.lineWidth;
          }
        },
        clearRect(rx = 0, ry = 0, rw = curW, rh = curH) {
          const x0 = Math.max(0, Math.floor(rx));
          const y0 = Math.max(0, Math.floor(ry));
          const x1 = Math.min(curW, Math.ceil(rx + rw));
          const y1 = Math.min(curH, Math.ceil(ry + rh));
          for (let py = y0; py < y1; py++) {
            rgba.fill(0, (py * curW + x0) * 4, (py * curW + x1) * 4);
          }
        },
        fillRect(rx: number, ry: number, rw: number, rh: number) {
          const [cr, cg, cb, ca] = parseCssColor(fillStyle);
          const effA = Math.max(0, Math.min(255, Math.round((ca / 255) * globalAlpha * 255)));
          const x0 = Math.max(0, Math.floor(rx));
          const y0 = Math.max(0, Math.floor(ry));
          const x1 = Math.min(curW, Math.ceil(rx + rw));
          const y1 = Math.min(curH, Math.ceil(ry + rh));
          for (let py = y0; py < y1; py++) {
            for (let px = x0; px < x1; px++) {
              blendPixel(rgba, (py * curW + px) * 4, cr, cg, cb, effA, globalCompositeOperation);
            }
          }
        },
        beginPath() {
          pathPts = [];
          arcCircles = [];
        },
        closePath() {},
        moveTo(x: number, y: number) {
          pathPts.push({ x, y });
        },
        lineTo(x: number, y: number) {
          pathPts.push({ x, y });
        },
        quadraticCurveTo(_cx: number, _cy: number, x: number, y: number) {
          pathPts.push({ x, y });
        },
        arc(x: number, y: number, r: number) {
          arcCircles.push({ x, y, r });
        },
        ellipse(x: number, y: number, rx: number, ry: number) {
          arcCircles.push({ x, y, r: (rx + ry) * 0.5 });
        },
        fill() {
          for (const c of arcCircles) {
            paintDisc(c.x, c.y, c.r, fillStyle);
          }
          if (pathPts.length >= 2) {
            for (let i = 1; i < pathPts.length; i++) {
              paintSegment(
                pathPts[i - 1].x,
                pathPts[i - 1].y,
                pathPts[i].x,
                pathPts[i].y,
                fillStyle,
                0.75,
              );
            }
          } else if (pathPts.length === 1) {
            paintDisc(pathPts[0].x, pathPts[0].y, 0.75, fillStyle);
          }
        },
        stroke() {
          for (let i = 1; i < pathPts.length; i++) {
            paintSegment(
              pathPts[i - 1].x,
              pathPts[i - 1].y,
              pathPts[i].x,
              pathPts[i].y,
              strokeStyle,
              lineWidth * 0.5,
            );
          }
          for (const c of arcCircles) {
            paintDisc(c.x, c.y, c.r, strokeStyle);
          }
        },
        putImageData(img: ImageData, dx = 0, dy = 0) {
          const sx0 = Math.floor(dx);
          const sy0 = Math.floor(dy);
          for (let py = 0; py < img.height; py++) {
            const ty = sy0 + py;
            if (ty < 0 || ty >= curH) continue;
            for (let px = 0; px < img.width; px++) {
              const tx = sx0 + px;
              if (tx < 0 || tx >= curW) continue;
              const sIdx = (py * img.width + px) * 4;
              const dIdx = (ty * curW + tx) * 4;
              rgba[dIdx] = img.data[sIdx];
              rgba[dIdx + 1] = img.data[sIdx + 1];
              rgba[dIdx + 2] = img.data[sIdx + 2];
              rgba[dIdx + 3] = img.data[sIdx + 3];
            }
          }
        },
        getImageData(rx = 0, ry = 0, rw = curW, rh = curH) {
          const out = new Uint8ClampedArray(rw * rh * 4);
          const sx0 = Math.floor(rx);
          const sy0 = Math.floor(ry);
          for (let py = 0; py < rh; py++) {
            const sy = sy0 + py;
            if (sy < 0 || sy >= curH) continue;
            for (let px = 0; px < rw; px++) {
              const sx = sx0 + px;
              if (sx < 0 || sx >= curW) continue;
              const sIdx = (sy * curW + sx) * 4;
              const dIdx = (py * rw + px) * 4;
              out[dIdx] = rgba[sIdx];
              out[dIdx + 1] = rgba[sIdx + 1];
              out[dIdx + 2] = rgba[sIdx + 2];
              out[dIdx + 3] = rgba[sIdx + 3];
            }
          }
          return { data: out, width: rw, height: rh };
        },
        drawImage(
          source: object,
          a1 = 0,
          a2 = 0,
          a3?: number,
          a4?: number,
          a5?: number,
          a6?: number,
          a7?: number,
          a8?: number,
        ) {
          const srcRgba = bufferByCanvas.get(source);
          if (!srcRgba) return;
          const srcCanvas = source as { width: number; height: number };
          const swFull = srcCanvas.width;
          const shFull = srcCanvas.height;
          if (swFull <= 0 || shFull <= 0 || curW <= 0 || curH <= 0) return;

          let sx0 = 0;
          let sy0 = 0;
          let sw = swFull;
          let sh = shFull;
          let dx = a1;
          let dy = a2;
          let dw = a3 ?? swFull;
          let dh = a4 ?? shFull;
          if (a5 !== undefined && a6 !== undefined && a7 !== undefined && a8 !== undefined) {
            sx0 = a1;
            sy0 = a2;
            sw = a3 ?? swFull;
            sh = a4 ?? shFull;
            dx = a5;
            dy = a6;
            dw = a7;
            dh = a8;
          }
          if (sw <= 0 || sh <= 0 || dw <= 0 || dh <= 0) return;

          if (
            globalCompositeOperation === 'copy' &&
            globalAlpha >= 0.999 &&
            sx0 === 0 &&
            sy0 === 0 &&
            dx === 0 &&
            dy === 0 &&
            sw === curW &&
            sh === curH &&
            dw === curW &&
            dh === curH &&
            swFull === curW &&
            shFull === curH
          ) {
            rgba.set(srcRgba);
            return;
          }
          const ox = Math.floor(dx);
          const oy = Math.floor(dy);
          for (let py = 0; py < dh; py++) {
            const ty = oy + py;
            if (ty < 0 || ty >= curH) continue;
            const sy = Math.min(shFull - 1, Math.max(0, Math.floor(sy0 + (py * sh) / dh)));
            for (let px = 0; px < dw; px++) {
              const tx = ox + px;
              if (tx < 0 || tx >= curW) continue;
              const sx = Math.min(swFull - 1, Math.max(0, Math.floor(sx0 + (px * sw) / dw)));
              const sIdx = (sy * swFull + sx) * 4;
              const effA = Math.round(srcRgba[sIdx + 3] * globalAlpha);
              blendPixel(
                rgba,
                (ty * curW + tx) * 4,
                srcRgba[sIdx],
                srcRgba[sIdx + 1],
                srcRgba[sIdx + 2],
                effA,
                globalCompositeOperation,
              );
            }
          }
        },
      };

      const entry: PixelCanvasMock = {
        canvas: null as unknown as HTMLCanvasElement,
        rgba,
        released: false,
      };
      const canvasObj = {
        get width() {
          return curW;
        },
        set width(next: number) {
          curW = next;
          entry.released = curW === 0 || curH === 0;
          rgba = new Uint8ClampedArray(Math.max(0, curW * curH * 4));
          entry.rgba = rgba;
          bufferByCanvas.set(canvasObj, rgba);
        },
        get height() {
          return curH;
        },
        set height(next: number) {
          curH = next;
          entry.released = curW === 0 || curH === 0;
          rgba = new Uint8ClampedArray(Math.max(0, curW * curH * 4));
          entry.rgba = rgba;
          bufferByCanvas.set(canvasObj, rgba);
        },
        getContext: () => ctx,
      } as unknown as HTMLCanvasElement;

      entry.canvas = canvasObj;
      bufferByCanvas.set(canvasObj, rgba);
      allocated.push(entry);
      return entry;
    };

    return {
      createCanvas,
      allocated,
      getBuffer: (c: object) => bufferByCanvas.get(c),
    };
  }

  function makeFourCellBoundaryMask(w: number, h: number): Uint8Array {
    // 2x2 grid of interior cells separated by 2px black outlines + outer border
    const mask = new Uint8Array(w * h);
    const midX = Math.floor(w / 2);
    const midY = Math.floor(h / 2);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (x === 0 || y === 0 || x === w - 1 || y === h - 1 || x === midX || y === midY) {
          mask[y * w + x] = 1;
        }
      }
    }
    return mask;
  }

  function buildMixedOperations(count: number, seedStart = 1): DrawingOperation[] {
    const rng = createSeededRng(seedStart * 7919);
    const palette = [
      '#EF4444',
      '#F59E0B',
      '#10B981',
      '#3B82F6',
      '#8B5CF6',
      '#EC4899',
      '#14B8A6',
      '#1C1C1E',
    ];
    const cells = [
      { x: 0.25, y: 0.25 },
      { x: 0.75, y: 0.25 },
      { x: 0.25, y: 0.75 },
      { x: 0.75, y: 0.75 },
    ];
    const ops: DrawingOperation[] = [];
    for (let i = 0; i < count; i++) {
      const color = palette[Math.floor(rng() * palette.length)];
      const kindRoll = rng();
      if (kindRoll < 0.35) {
        const cell = cells[Math.floor(rng() * cells.length)];
        const dynamicBoundary = rng() < 0.35;
        const opacity = rng() < 0.25 ? 0.55 : 1;
        ops.push(
          createFillOp({
            x: cell.x,
            y: cell.y,
            color,
            opacity,
            dynamicBoundary,
          }),
        );
      } else {
        const tools = [
          StrokeTool.MARKER,
          StrokeTool.PENCIL,
          StrokeTool.PEN,
          StrokeTool.CRAYON,
          StrokeTool.ERASER,
        ];
        const tool = tools[Math.floor(rng() * tools.length)];
        const opacity = tool === StrokeTool.MARKER && rng() < 0.5 ? 0.65 : 1;
        const x0 = 0.1 + rng() * 0.8;
        const y0 = 0.1 + rng() * 0.8;
        const x1 = 0.1 + rng() * 0.8;
        const y1 = 0.1 + rng() * 0.8;
        ops.push(
          createStrokeOp({
            tool,
            color,
            opacity,
            size: 0.08 + rng() * 0.08,
            seed: i + seedStart * 1000 + 1,
            clipToRegion: tool !== StrokeTool.ERASER && rng() < 0.35,
            points: [
              { x: x0, y: y0, pressure: 0.6, tilt: 0, dtMs: 0 },
              { x: x1, y: y1, pressure: 0.6, tilt: 0, dtMs: 16 },
            ],
          }),
        );
      }
    }
    return ops;
  }

  function assertBuffersEqual(
    actual: Uint8ClampedArray | undefined,
    expected: Uint8ClampedArray | undefined,
    context: string,
  ): void {
    expect(actual, `${context}: missing actual buffer`).toBeDefined();
    expect(expected, `${context}: missing expected buffer`).toBeDefined();
    expect(actual!.length, `${context}: length mismatch`).toBe(expected!.length);
    let diffCount = 0;
    let firstDiff = '';
    for (let i = 0; i < actual!.length; i++) {
      if (actual![i] !== expected![i]) {
        if (diffCount === 0) {
          firstDiff = `byte ${i} actual=${actual![i]} expected=${expected![i]}`;
        }
        diffCount++;
      }
    }
    expect(diffCount, `${context}: ${diffCount} mismatched RGBA bytes (${firstDiff})`).toBe(0);
  }

  function assertCheckpointInvariants(engine: ArtworkEngine, maxValidStep: number): void {
    const state = engine.getCheckpointState();
    expect(state.deep.length).toBeLessThanOrEqual(MAX_CHECKPOINTS);
    expect(state.near.length).toBeLessThanOrEqual(MAX_NEAR_CHECKPOINTS);
    expect(state.recent.length).toBeLessThanOrEqual(MAX_RECENT_SNAPSHOTS);

    const all = [...state.deep, ...state.near, ...state.recent];
    expect(new Set(all).size).toBe(all.length); // Zero duplicates across pools
    for (const s of state.deep) {
      expect(s % CHECKPOINT_INTERVAL).toBe(0);
      expect(s).toBeGreaterThan(0);
      expect(s).toBeLessThanOrEqual(maxValidStep);
    }
    for (const s of state.near) {
      expect(s % NEAR_CHECKPOINT_INTERVAL).toBe(0);
      expect(s % CHECKPOINT_INTERVAL).not.toBe(0);
      expect(s).toBeGreaterThan(0);
      expect(s).toBeLessThanOrEqual(maxValidStep);
    }
    for (const s of state.recent) {
      expect(s).toBeGreaterThan(0);
      expect(s).toBeLessThanOrEqual(maxValidStep);
    }
  }

  it('classifies deep (50), near (15), and tail snapshots without duplicating paintCanvas or overlapping tiers', () => {
    expect(CHECKPOINT_INTERVAL).toBe(50);
    expect(MAX_CHECKPOINTS).toBe(4);
    expect(NEAR_CHECKPOINT_INTERVAL).toBe(15);
    expect(MAX_NEAR_CHECKPOINTS).toBe(2);
    expect(MAX_RECENT_SNAPSHOTS).toBe(6);

    const policy = {
      checkpointInterval: CHECKPOINT_INTERVAL,
      maxCheckpoints: MAX_CHECKPOINTS,
      nearCheckpointInterval: NEAR_CHECKPOINT_INTERVAL,
      maxNearCheckpoints: MAX_NEAR_CHECKPOINTS,
      tailSnapshotCount: 3,
    };

    // Never captures step === target (paintCanvas already holds target)
    expect(shouldCaptureCoarseCheckpoint(250, 250, 50, 4)).toBe(false);
    expect(shouldCaptureNearCheckpoint(150, 150, 15, 2, 50)).toBe(false);
    expect(shouldCaptureTailSnapshot(250, 250, 3)).toBe(false);
    expect(classifySnapshotTier(250, 250, policy)).toBeNull();

    // At target = 250: deep captures 50, 100, 150, 200 (all 4 slots strictly < 250!)
    const deepAt250: number[] = [];
    const nearAt250: number[] = [];
    const recentAt250: number[] = [];
    for (let s = 1; s <= 250; s++) {
      const tier = classifySnapshotTier(s, 250, policy);
      if (tier === 'deep') deepAt250.push(s);
      else if (tier === 'near') nearAt250.push(s);
      else if (tier === 'recent') recentAt250.push(s);
    }
    expect(deepAt250).toEqual([50, 100, 150, 200]);
    expect(nearAt250).toEqual([210, 225, 240]); // bounded to last 2 ([225, 240]) in cache
    expect(recentAt250).toEqual([247, 248, 249]);

    // Step 150 is divisible by both 15 and 50: must route strictly to 'deep', never 'near'
    expect(classifySnapshotTier(150, 160, policy)).toBe('deep');
    expect(shouldCaptureNearCheckpoint(150, 160, 15, 2, 50)).toBe(false);
    expect(classifySnapshotTier(135, 160, policy)).toBe('near');
  });

  it('maintains deep (50), near (15), and recent checkpoints across 260 live ops with bounded replay and pixel-exact undo', async () => {
    const w = 16;
    const h = 16;
    const harness = createPixelCanvasHarness(w, h);
    const origDocument = globalThis.document;
    const origImageData = globalThis.ImageData;
    (globalThis as unknown as { document: unknown }).document = {
      createElement: () => harness.createCanvas(w, h).canvas,
    };
    if (typeof globalThis.ImageData === 'undefined') {
      (globalThis as unknown as { ImageData: unknown }).ImageData = class {
        data: Uint8ClampedArray;
        width: number;
        height: number;
        constructor(data: Uint8ClampedArray, width: number, height: number) {
          this.data = data;
          this.width = width;
          this.height = height;
        }
      };
    }

    try {
      const boundaryMask = makeFourCellBoundaryMask(w, h);
      const lineArt = {
        width: w,
        height: h,
        lineOverlayCanvas: harness.createCanvas(w, h).canvas,
        traceGuideCanvas: harness.createCanvas(w, h).canvas,
        boundaryMask,
      };
      const engine = new ArtworkEngine(
        lineArt,
        harness.createCanvas(w, h).canvas,
        harness.createCanvas(w, h).canvas,
      );
      const refEngine = new ArtworkEngine(
        lineArt,
        harness.createCanvas(w, h).canvas,
        harness.createCanvas(w, h).canvas,
      );

      const ops = buildMixedOperations(260, 11);
      for (const op of ops) {
        expect(engine.applyOperation(op, true)).toBe(true);
      }

      expect(engine.renderedCount).toBe(260);
      assertCheckpointInvariants(engine, 260);
      expect(engine.getCheckpointState()).toEqual({
        deep: [100, 150, 200, 250],
        near: [240, 255],
        recent: [253, 254, 256, 257, 258, 259],
        renderedCount: 260,
      });

      // Step backward 1-by-1 across 160 consecutive undos (260 -> 100):
      // First 7 undos (259..253) are O(1) zero-replay hits (recent + near[255]); NEVER replays from 0 in [100..260]!
      const pixelVerifySteps = new Set([
        259, 255, 254, 250, 249, 240, 239, 225, 200, 199, 196, 150, 149, 100, 99, 50, 49, 15, 1, 0,
      ]);
      for (let target = 259; target >= 0; target--) {
        engine.renderUpTo(ops, target, false);
        expect(engine.renderedCount).toBe(target);
        assertCheckpointInvariants(engine, 260);

        if (target >= 256 || target === 254) {
          // 6 consecutive immediate undos (259, 258, 257, 256, 255 [near], 254) hit cache with 0 ops replayed
          expect(engine.lastRenderStats.replayedOps).toBe(0);
          expect(engine.lastRenderStats.restoredFrom).toBe('recent');
        } else if (target === 255) {
          expect(engine.lastRenderStats.replayedOps).toBe(0);
          expect(engine.lastRenderStats.restoredFrom).toBe('near');
        } else if (target === 250 || target === 200 || target === 150 || target === 100) {
          expect(engine.lastRenderStats.replayedOps).toBe(0);
          expect(engine.lastRenderStats.restoredFrom).toBe('deep');
        } else if (target >= 100) {
          // Every single undo across 160 strokes back starts from a checkpoint (>= 100), never 0
          expect(engine.lastRenderStats.startIdx).toBeGreaterThanOrEqual(100);
          expect(engine.lastRenderStats.replayedOps).toBeLessThanOrEqual(49);
        }

        // Crossing 200 -> 199 automatically repopulates recent tail [196, 197, 198] so next 3 undos are 0 ops!
        if (target === 198 || target === 197 || target === 196) {
          expect(engine.lastRenderStats.replayedOps).toBe(0);
          expect(engine.lastRenderStats.restoredFrom).toBe('recent');
        }

        if (pixelVerifySteps.has(target)) {
          refEngine.renderUpTo(ops, target, true, false);
          assertBuffersEqual(
            harness.getBuffer(engine.paintCanvas),
            harness.getBuffer(refEngine.paintCanvas),
            `step ${target} during 260->0 undo walk`,
          );
        }
      }

      // Check VRAM cleanup on dispose
      engine.dispose();
      refEngine.dispose();
      const unreleasedSnapshots = harness.allocated.filter(
        (c) =>
          !c.released &&
          c.canvas.width === w &&
          c.canvas.height === h &&
          c.canvas !== lineArt.lineOverlayCanvas &&
          c.canvas !== lineArt.traceGuideCanvas &&
          c.canvas !== engine.paintCanvas &&
          c.canvas !== engine.scratchCanvas &&
          c.canvas !== refEngine.paintCanvas &&
          c.canvas !== refEngine.scratchCanvas,
      );
      expect(unreleasedSnapshots.length).toBe(0);
    } finally {
      (globalThis as unknown as { document: unknown }).document = origDocument;
      (globalThis as unknown as { ImageData: unknown }).ImageData = origImageData;
    }
  });

  it('stays bit-for-bit pixel-exact across 120 randomized undo, redo, and branching edits on checkpoint boundaries', () => {
    const w = 16;
    const h = 16;
    const harness = createPixelCanvasHarness(w, h);
    const origDocument = globalThis.document;
    const origImageData = globalThis.ImageData;
    (globalThis as unknown as { document: unknown }).document = {
      createElement: () => harness.createCanvas(w, h).canvas,
    };
    if (typeof globalThis.ImageData === 'undefined') {
      (globalThis as unknown as { ImageData: unknown }).ImageData = class {
        data: Uint8ClampedArray;
        width: number;
        height: number;
        constructor(data: Uint8ClampedArray, width: number, height: number) {
          this.data = data;
          this.width = width;
          this.height = height;
        }
      };
    }

    try {
      const boundaryMask = makeFourCellBoundaryMask(w, h);
      const lineArt = {
        width: w,
        height: h,
        lineOverlayCanvas: harness.createCanvas(w, h).canvas,
        traceGuideCanvas: harness.createCanvas(w, h).canvas,
        boundaryMask,
      };
      const engine = new ArtworkEngine(
        lineArt,
        harness.createCanvas(w, h).canvas,
        harness.createCanvas(w, h).canvas,
      );
      const refEngine = new ArtworkEngine(
        lineArt,
        harness.createCanvas(w, h).canvas,
        harness.createCanvas(w, h).canvas,
      );

      let ops: DrawingOperation[] = [];
      let cursor = 0;
      let opSeed = 100;
      const rng = createSeededRng(424242);

      const drawBurst = (n: number) => {
        if (cursor < ops.length) {
          ops = ops.slice(0, cursor);
        }
        const batch = buildMixedOperations(n, opSeed++);
        for (const op of batch) {
          if (engine.applyOperation(op, true)) {
            ops.push(op);
            cursor = ops.length;
          }
        }
      };

      // Explicit boundary branching tests first:
      // 1. Draw 115 ops, undo to exact deep boundary (50), branch new stroke (51)
      drawBurst(115);
      cursor = 50;
      engine.renderUpTo(ops, cursor, false);
      expect(engine.lastRenderStats.replayedOps).toBe(0);
      expect(engine.lastRenderStats.restoredFrom).toBe('deep');
      drawBurst(1);
      refEngine.renderUpTo(ops, cursor, true, false);
      assertBuffersEqual(
        harness.getBuffer(engine.paintCanvas),
        harness.getBuffer(refEngine.paintCanvas),
        'branch at exact 50 boundary',
      );
      assertCheckpointInvariants(engine, ops.length);
      expect(engine.getCheckpointState().deep).toEqual([50]);

      // 2. Draw past 100, undo to 49 (1 below 50), branch new ops
      drawBurst(60); // cursor = 111
      cursor = 49;
      engine.renderUpTo(ops, cursor, false);
      drawBurst(2); // cursor = 51 (rebuilds 50 with NEW content!)
      refEngine.renderUpTo(ops, cursor, true, false);
      assertBuffersEqual(
        harness.getBuffer(engine.paintCanvas),
        harness.getBuffer(refEngine.paintCanvas),
        'branch at 49 then cross 50 with new content',
      );
      // Undo back to the NEW step 50: must match NEW content, not stale pre-branch 50!
      cursor = 50;
      engine.renderUpTo(ops, cursor, false);
      refEngine.renderUpTo(ops, cursor, true, false);
      assertBuffersEqual(
        harness.getBuffer(engine.paintCanvas),
        harness.getBuffer(refEngine.paintCanvas),
        'undo to rebuilt 50 after branching at 49',
      );

      // 3. 120 randomized draw / undo / redo / branch actions verifying pixel equality after EVERY action
      for (let action = 0; action < 120; action++) {
        const prevCursor = cursor;
        const prevTotal = ops.length;
        let actionKind = '';
        const roll = rng();
        if (ops.length < 30 || roll < 0.38) {
          // Draw 1..25 new operations (branches automatically if cursor < ops.length)
          const count = 1 + Math.floor(rng() * 25);
          actionKind = `draw(${count})`;
          drawBurst(count);
        } else if (roll < 0.76 && cursor > 0) {
          // Undo 1..70 steps
          const stepBack = rng() < 0.5 ? 1 + Math.floor(rng() * 6) : 1 + Math.floor(rng() * 70);
          cursor = Math.max(0, cursor - stepBack);
          actionKind = `undo(${stepBack})`;
          engine.renderUpTo(ops, cursor, false);
        } else if (cursor < ops.length) {
          // Redo 1..40 steps
          const stepForward = rng() < 0.5 ? 1 + Math.floor(rng() * 6) : 1 + Math.floor(rng() * 40);
          cursor = Math.min(ops.length, cursor + stepForward);
          actionKind = `redo(${stepForward})`;
          engine.renderUpTo(ops, cursor, false);
        } else {
          actionKind = 'draw(3)';
          drawBurst(3);
        }

        expect(engine.renderedCount).toBe(cursor);
        assertCheckpointInvariants(engine, ops.length);
        refEngine.renderUpTo(ops, cursor, true, false);
        assertBuffersEqual(
          harness.getBuffer(engine.paintCanvas),
          harness.getBuffer(refEngine.paintCanvas),
          `random walk action #${action} ${actionKind} (prev=${prevCursor}/${prevTotal} -> ${cursor}/${ops.length}, stats=${JSON.stringify(engine.lastRenderStats)})`,
        );
      }

      engine.dispose();
      refEngine.dispose();
    } finally {
      (globalThis as unknown as { document: unknown }).document = origDocument;
      (globalThis as unknown as { ImageData: unknown }).ImageData = origImageData;
    }
  });

  it('preserves distance-aware checkpoints, skip-mask barriers, async fallback, and worker bitmap handoff', async () => {
    const w = 16;
    const h = 16;
    const harness = createPixelCanvasHarness(w, h);
    const origDocument = globalThis.document;
    const origImageData = globalThis.ImageData;
    (globalThis as unknown as { document: unknown }).document = {
      createElement: () => harness.createCanvas(w, h).canvas,
    };
    if (typeof globalThis.ImageData === 'undefined') {
      (globalThis as unknown as { ImageData: unknown }).ImageData = class {
        data: Uint8ClampedArray;
        width: number;
        height: number;
        constructor(data: Uint8ClampedArray, width: number, height: number) {
          this.data = data;
          this.width = width;
          this.height = height;
        }
      };
    }

    try {
      const boundaryMask = makeFourCellBoundaryMask(w, h);
      const lineArt = {
        width: w,
        height: h,
        lineOverlayCanvas: harness.createCanvas(w, h).canvas,
        traceGuideCanvas: harness.createCanvas(w, h).canvas,
        boundaryMask,
      };
      const engine = new ArtworkEngine(
        lineArt,
        harness.createCanvas(w, h).canvas,
        harness.createCanvas(w, h).canvas,
      );
      const refEngine = new ArtworkEngine(
        lineArt,
        harness.createCanvas(w, h).canvas,
        harness.createCanvas(w, h).canvas,
      );

      // 1. Skip-mask barrier integrity: 110 pure Color-mode opaque fills overwriting the same cell
      const fillColors = ['#EF4444', '#3B82F6', '#10B981', '#F59E0B', '#8B5CF6'];
      const pureFillOps = Array.from({ length: 110 }, (_, idx) =>
        createFillOp({
          x: 0.25,
          y: 0.25,
          color: fillColors[idx % fillColors.length],
          opacity: 1,
          dynamicBoundary: false,
        }),
      );
      const asyncLoad = engine.renderUpToAsync(pureFillOps, 110, { forceFull: true });
      expect(asyncLoad.isAsync).toBe(true);
      expect(await asyncLoad.promise).toBe(true);
      expect(engine.getCheckpointState().deep).toEqual([50, 100]);
      expect(engine.getCheckpointState().near).toEqual([90, 105]);
      expect(engine.getCheckpointState().recent).toEqual([107, 108, 109]);

      // Undoing to 109, 108, 107, 105, 100, 90, 50 must all be 0-op hits AND exact color matches!
      for (const step of [109, 108, 107, 105, 100, 90, 50]) {
        engine.renderUpTo(pureFillOps, step, false);
        expect(engine.lastRenderStats.replayedOps).toBe(0);
        refEngine.renderUpTo(pureFillOps, step, true, false);
        assertBuffersEqual(
          harness.getBuffer(engine.paintCanvas),
          harness.getBuffer(refEngine.paintCanvas),
          `skip-mask barrier checkpoint at step ${step}`,
        );
      }

      // 2. Distance-aware eviction: load 260 ops -> deep=[100,150,200,250] -> undo to 80
      // Capturing 50 must evict 250 (farthest from 80), NOT 100 (closest to 80)!
      const ops260 = buildMixedOperations(260, 77);
      const load260 = engine.renderUpToAsync(ops260, 260, { forceFull: true });
      expect(await load260.promise).toBe(true);
      expect(engine.getCheckpointState().deep).toEqual([100, 150, 200, 250]);

      const undoTo80 = engine.renderUpToAsync(ops260, 80, { forceFull: false });
      expect(await undoTo80.promise).toBe(true);
      expect(engine.getCheckpointState().deep).toEqual([50, 100, 150, 200]);
      refEngine.renderUpTo(ops260, 80, true, false);
      assertBuffersEqual(
        harness.getBuffer(engine.paintCanvas),
        harness.getBuffer(refEngine.paintCanvas),
        'distance-aware eviction after undo to 80',
      );

      // Redoing from 80 -> 120 now hits preserved deep checkpoint 100 (only 20 ops, not 40!)
      engine.renderUpTo(ops260, 120, false);
      expect(engine.lastRenderStats.startIdx).toBe(100);
      expect(engine.lastRenderStats.restoredFrom).toBe('deep');
      expect(engine.lastRenderStats.replayedOps).toBe(20);

      // 3. Stepping backward from exact 50 multiple (250 -> 249) must NOT evict deep checkpoint 50
      const load250 = engine.renderUpToAsync(ops260, 250, { forceFull: true });
      expect(await load250.promise).toBe(true);
      expect(engine.getCheckpointState().deep).toEqual([50, 100, 150, 200]);
      engine.renderUpTo(ops260, 249, false);
      expect(engine.lastRenderStats.replayedOps).toBe(0);
      expect(engine.getCheckpointState().deep).toEqual([50, 100, 150, 200]);
      expect(engine.getCheckpointState().recent).toContain(250);
      // Immediate Redo 249 -> 250 is O(1) from recentSnapshots!
      engine.renderUpTo(ops260, 250, false);
      expect(engine.lastRenderStats.replayedOps).toBe(0);

      // 4. applyRenderedBitmap routes worker-tagged deep/near/recent snapshots and closes every bitmap
      engine.clear();
      const closedBitmaps: number[] = [];
      const makeMockBitmap = (tag: number, step: number): ImageBitmap => {
        refEngine.renderUpTo(ops260, step, true, false);
        const snap = harness.createCanvas(w, h);
        snap.rgba.set(harness.getBuffer(refEngine.paintCanvas)!);
        const bmp = snap.canvas as unknown as ImageBitmap & { close: () => void };
        bmp.close = () => {
          closedBitmaps.push(tag);
        };
        return bmp;
      };
      engine.applyRenderedBitmap(
        makeMockBitmap(999, 120),
        120,
        [
          { step: 50, bitmap: makeMockBitmap(50, 50), tier: 'deep' },
          { step: 100, bitmap: makeMockBitmap(100, 100), tier: 'deep' },
          { step: 105, bitmap: makeMockBitmap(105, 105), tier: 'near' },
          { step: 118, bitmap: makeMockBitmap(118, 118), tier: 'recent' },
          { step: 119, bitmap: makeMockBitmap(119, 119), tier: 'recent' },
        ],
        ops260,
      );
      expect(closedBitmaps.sort((a, b) => a - b)).toEqual([50, 100, 105, 118, 119, 999]);
      expect(engine.getCheckpointState()).toEqual({
        deep: [50, 100],
        near: [105],
        recent: [118, 119],
        renderedCount: 120,
      });
      for (const step of [119, 118, 105, 100, 50]) {
        engine.renderUpTo(ops260, step, false);
        expect(engine.lastRenderStats.replayedOps).toBe(0);
        refEngine.renderUpTo(ops260, step, true, false);
        assertBuffersEqual(
          harness.getBuffer(engine.paintCanvas),
          harness.getBuffer(refEngine.paintCanvas),
          `worker bitmap handoff undo to step ${step}`,
        );
      }

      engine.dispose();
      refEngine.dispose();
    } finally {
      (globalThis as unknown as { document: unknown }).document = origDocument;
      (globalThis as unknown as { ImageData: unknown }).ImageData = origImageData;
    }
  });

  it('persists a cursor-100 base snapshot and replays only the final 100 ops on load so immediate undo never replays from scratch', () => {
    expect(PERSISTED_SNAPSHOT_OFFSET).toBe(100);
    expect(computePersistedSnapshotTargetStep(0)).toBe(0);
    expect(computePersistedSnapshotTargetStep(100)).toBe(0);
    expect(computePersistedSnapshotTargetStep(101)).toBe(1);
    expect(computePersistedSnapshotTargetStep(173)).toBe(73);
    expect(computePersistedSnapshotTargetStep(250)).toBe(150);
    expect(shouldCaptureBaseSnapshot(73, 173, 73)).toBe(true);
    expect(shouldCaptureBaseSnapshot(173, 173, 173)).toBe(false);

    const w = 16;
    const h = 16;
    const harness = createPixelCanvasHarness(w, h);
    const origDocument = globalThis.document;
    const origImageData = globalThis.ImageData;
    (globalThis as unknown as { document: unknown }).document = {
      createElement: () => harness.createCanvas(w, h).canvas,
    };
    if (typeof globalThis.ImageData === 'undefined') {
      (globalThis as unknown as { ImageData: unknown }).ImageData = class {
        data: Uint8ClampedArray;
        width: number;
        height: number;
        constructor(data: Uint8ClampedArray, width: number, height: number) {
          this.data = data;
          this.width = width;
          this.height = height;
        }
      };
    }

    try {
      const boundaryMask = makeFourCellBoundaryMask(w, h);
      const lineArt = {
        width: w,
        height: h,
        lineOverlayCanvas: harness.createCanvas(w, h).canvas,
        traceGuideCanvas: harness.createCanvas(w, h).canvas,
        boundaryMask,
      };

      const ops173 = buildMixedOperations(173, 77);
      const refEngine = new ArtworkEngine(
        lineArt,
        harness.createCanvas(w, h).canvas,
        harness.createCanvas(w, h).canvas,
      );

      // 1. Fresh render of 173 ops captures exact cursor-100 (step 73) as persisted base snapshot
      const engine1 = new ArtworkEngine(
        lineArt,
        harness.createCanvas(w, h).canvas,
        harness.createCanvas(w, h).canvas,
      );
      engine1.renderUpTo(ops173, 173, true);
      const candidate173 = engine1.getPersistedSnapshotCandidate(173);
      expect(candidate173?.step).toBe(73);
      expect(engine1.getBaseSnapshotStep()).toBe(73);
      refEngine.renderUpTo(ops173, 73, true, false);
      assertBuffersEqual(
        harness.getBuffer(candidate173!.paint),
        harness.getBuffer(refEngine.paintCanvas),
        'persisted base snapshot at step 73 (173 - 100)',
      );

      // Copy step-73 pixels to simulate decoding a cached PNG from IndexedDB on reload
      const cachedBase = harness.createCanvas(w, h);
      cachedBase.rgba.set(harness.getBuffer(candidate173!.paint)!);

      // 2. Reload on a brand-new ArtworkEngine: hydrate step 73, then replay only the final 100 ops
      const engine2 = new ArtworkEngine(
        lineArt,
        harness.createCanvas(w, h).canvas,
        harness.createCanvas(w, h).canvas,
      );
      engine2.hydrateFromPaintSnapshot(cachedBase.canvas, 73, ops173);
      expect(engine2.renderedCount).toBe(73);
      expect(engine2.getBaseSnapshotStep()).toBe(73);

      engine2.renderUpTo(ops173, 173, false);
      expect(engine2.renderedCount).toBe(173);
      expect(engine2.lastRenderStats.startIdx).toBe(73);
      expect(engine2.lastRenderStats.replayedOps).toBeLessThanOrEqual(100);
      refEngine.renderUpTo(ops173, 173, true, false);
      assertBuffersEqual(
        harness.getBuffer(engine2.paintCanvas),
        harness.getBuffer(refEngine.paintCanvas),
        'reloaded artwork at step 173 after base snapshot hydration + 100-op tail replay',
      );

      // 3. Pressing Undo 100 consecutive times right after load NEVER replays from step 0
      const verifySteps = new Set([172, 171, 170, 165, 150, 149, 120, 100, 74, 73]);
      for (let target = 172; target >= 73; target--) {
        engine2.renderUpTo(ops173, target, false);
        expect(engine2.renderedCount).toBe(target);
        expect(engine2.lastRenderStats.startIdx).toBeGreaterThanOrEqual(73);
        expect(engine2.lastRenderStats.replayedOps).toBeLessThanOrEqual(49);
        if (target === 172 || target === 171 || target === 170) {
          expect(engine2.lastRenderStats.replayedOps).toBe(0);
          expect(engine2.lastRenderStats.restoredFrom).toBe('recent');
        } else if (target === 165) {
          expect(engine2.lastRenderStats.replayedOps).toBe(0);
          expect(engine2.lastRenderStats.restoredFrom).toBe('near');
        } else if (target === 73) {
          expect(engine2.lastRenderStats.replayedOps).toBe(0);
        }
        if (verifySteps.has(target)) {
          refEngine.renderUpTo(ops173, target, true, false);
          assertBuffersEqual(
            harness.getBuffer(engine2.paintCanvas),
            harness.getBuffer(refEngine.paintCanvas),
            `post-reload undo to step ${target}`,
          );
        }
      }

      // 4. Interactive drawing candidate selection: <= 100 returns null, 125 falls back to 50, 200 uses 100
      const interactiveEngine = new ArtworkEngine(
        lineArt,
        harness.createCanvas(w, h).canvas,
        harness.createCanvas(w, h).canvas,
      );
      const ops200 = buildMixedOperations(200, 88);
      for (let i = 0; i < 100; i++) {
        interactiveEngine.applyOperation(ops200[i], true);
      }
      expect(interactiveEngine.getPersistedSnapshotCandidate(100)).toBeNull();
      for (let i = 100; i < 125; i++) {
        interactiveEngine.applyOperation(ops200[i], true);
      }
      expect(interactiveEngine.getPersistedSnapshotCandidate(125)?.step).toBe(50);
      for (let i = 125; i < 200; i++) {
        interactiveEngine.applyOperation(ops200[i], true);
      }
      expect(interactiveEngine.getPersistedSnapshotCandidate(200)?.step).toBe(100);

      // 5. Worker handoff for non-multiple-of-50 base snapshot stores and closes bitmap cleanly
      const closedTags: number[] = [];
      const mockBmpCanvases: HTMLCanvasElement[] = [];
      const makeBmp = (tag: number, step: number): ImageBitmap => {
        refEngine.renderUpTo(ops173, step, true, false);
        const snap = harness.createCanvas(w, h);
        snap.rgba.set(harness.getBuffer(refEngine.paintCanvas)!);
        mockBmpCanvases.push(snap.canvas);
        const bmp = snap.canvas as unknown as ImageBitmap & { close: () => void };
        bmp.close = () => {
          closedTags.push(tag);
        };
        return bmp;
      };
      engine1.clear();
      engine1.applyRenderedBitmap(
        makeBmp(173, 173),
        173,
        [
          { step: 73, bitmap: makeBmp(73, 73), isBaseSnapshot: true },
          { step: 150, bitmap: makeBmp(150, 150), tier: 'deep' },
        ],
        ops173,
      );
      expect(closedTags.sort((a, b) => a - b)).toEqual([73, 150, 173]);
      expect(engine1.getPersistedSnapshotCandidate(173)?.step).toBe(73);

      // 6. All snapshot canvases (including baseSnapshot) are released on dispose()
      engine1.dispose();
      engine2.dispose();
      interactiveEngine.dispose();
      refEngine.dispose();
      const retained = new Set<HTMLCanvasElement>([
        lineArt.lineOverlayCanvas,
        lineArt.traceGuideCanvas,
        cachedBase.canvas,
        ...mockBmpCanvases,
        engine1.paintCanvas,
        engine1.scratchCanvas,
        engine2.paintCanvas,
        engine2.scratchCanvas,
        interactiveEngine.paintCanvas,
        interactiveEngine.scratchCanvas,
        refEngine.paintCanvas,
        refEngine.scratchCanvas,
      ]);
      const unreleased = harness.allocated.filter(
        (c) => !c.released && c.canvas.width === w && c.canvas.height === h && !retained.has(c.canvas),
      );
      expect(unreleased.length).toBe(0);
    } finally {
      (globalThis as unknown as { document: unknown }).document = origDocument;
      (globalThis as unknown as { ImageData: unknown }).ImageData = origImageData;
    }
  });
});

describe('Broad import formats: PDF, AI, PSD, Procreate, Krita, OpenRaster, HEIC', () => {
  it('sniffs magic bytes, extensions, MIME types, and drag types accurately without confusing art archives with backup ZIPs', () => {
    // PDF magic bytes (including small leading whitespace / BOM common in some PDF-compatible .ai files)
    expect(isPdfBytes(new TextEncoder().encode('%PDF-1.7\n'))).toBe(true);
    expect(isPdfBytes(new Uint8Array([0xef, 0xbb, 0xbf, 0x20, 0x25, 0x50, 0x44, 0x46, 0x2d]))).toBe(
      true,
    );
    expect(isPdfBytes(new TextEncoder().encode('NOT_A_PDF'))).toBe(false);

    // PSD magic bytes ("8BPS")
    expect(isPsdBytes(new Uint8Array([0x38, 0x42, 0x50, 0x53, 0x00, 0x01]))).toBe(true);
    expect(isPsdBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe(false);

    // HEIC / HEIF ISO BMFF ftyp brands
    expect(
      isHeicBytes(new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63])),
    ).toBe(true);
    expect(
      isHeicBytes(new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x69, 0x66, 0x31])),
    ).toBe(true);
    expect(
      isHeicBytes(new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d])),
    ).toBe(false);

    // Art ZIP containers must never be confused with backup .zip archives
    expect(isArtArchiveFile({ name: 'Dragon.procreate', type: '' })).toBe(true);
    expect(isArtArchiveFile({ name: 'Castle.kra', type: 'application/x-krita' })).toBe(true);
    expect(isArtArchiveFile({ name: 'Forest.ora', type: '' })).toBe(true);
    expect(isArtArchiveFile({ name: 'backup.zip', type: 'application/zip' })).toBe(false);

    // Concrete format detection via extension, MIME, or magic bytes alone
    expect(detectImportFormat({ name: 'book.pdf', type: '' })).toBe('pdf');
    expect(detectImportFormat({ name: 'vector.ai', type: '' })).toBe('pdf');
    expect(detectImportFormat({ name: 'unnamed', type: '' }, new TextEncoder().encode('%PDF-1.6'))).toBe(
      'pdf',
    );
    expect(detectImportFormat({ name: 'layers.psd', type: '' })).toBe('psd');
    expect(
      detectImportFormat({ name: 'unnamed', type: '' }, new Uint8Array([0x38, 0x42, 0x50, 0x53])),
    ).toBe('psd');
    expect(detectImportFormat({ name: 'sketch.procreate', type: '' })).toBe('procreate');
    expect(detectImportFormat({ name: 'paint.kra', type: '' })).toBe('kra');
    expect(detectImportFormat({ name: 'layers.ora', type: '' })).toBe('ora');
    expect(detectImportFormat({ name: 'IMG_1024.HEIC', type: '' })).toBe('heic');
    expect(detectImportFormat({ name: 'photo.heif', type: 'image/heif' })).toBe('heic');
    expect(detectImportFormat({ name: 'outline.svg', type: '' })).toBe('svg');
    expect(detectImportFormat({ name: 'photo.png', type: 'image/png' })).toBe('raster');

    // Template & app import acceptance
    for (const name of [
      'book.pdf',
      'art.ai',
      'sheet.psd',
      'sketch.procreate',
      'scene.kra',
      'layers.ora',
      'IMG_001.heic',
      'photo.heif',
      'cat.webp',
      'line.svg',
    ]) {
      expect(isImportableArtOrDocumentFile({ name, type: '' })).toBe(true);
      expect(isImportableTemplateImageFile({ name, type: '' })).toBe(true);
    }
    for (const rejected of ['backup.zip', 'save.json', 'data.pb', 'notes.txt']) {
      expect(isImportableArtOrDocumentFile({ name: rejected, type: '' })).toBe(false);
      expect(isImportableTemplateImageFile({ name: rejected, type: '' })).toBe(false);
    }

    // File picker accept strings include every newly supported extension
    for (const ext of ['.pdf', '.ai', '.psd', '.procreate', '.kra', '.ora', '.heic', '.heif']) {
      expect(TEMPLATE_IMPORT_ACCEPT).toContain(ext);
      expect(ALL_APP_IMPORT_ACCEPT).toContain(ext);
    }

    // Multi-page PDF page titles
    expect(formatPdfPageSheetTitle('Dinosaur Book', 1, 1)).toBe('Dinosaur Book');
    expect(formatPdfPageSheetTitle('Dinosaur Book', 2, 12)).toBe('Dinosaur Book (Page 2)');

    // Drag detection recognizes PDF, PSD, Krita, and OpenRaster MIME / UTI types
    expect(isLikelyImportableDrag({ types: ['application/pdf'] })).toBe(true);
    expect(isLikelyImportableDrag({ types: ['com.adobe.pdf'] })).toBe(true);
    expect(isLikelyImportableDrag({ types: ['image/vnd.adobe.photoshop'] })).toBe(true);
    expect(isLikelyImportableDrag({ types: ['com.adobe.photoshop-image'] })).toBe(true);
    expect(isLikelyImportableDrag({ types: ['application/x-krita'] })).toBe(true);
    expect(isLikelyImportableDrag({ types: ['image/openraster'] })).toBe(true);
  });

  it('extracts embedded flattened previews from .procreate, .kra, and .ora ZIP archives', async () => {
    const pngA = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
    const pngB = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9, 8, 7, 6, 5, 4, 3, 2]);
    const dummyMeta = new TextEncoder().encode('meta');

    // Procreate: QuickLook/Thumbnail.png
    const procreateZip = createZipArchive([
      { name: 'Document.archive', data: dummyMeta },
      { name: 'QuickLook/Thumbnail.png', data: pngA },
    ]);
    expect(isZipBytes(procreateZip)).toBe(true);
    const procreateBlob = await extractArtArchivePreviewBlob(procreateZip, 'procreate');
    expect(procreateBlob.type).toBe('image/png');
    expect(new Uint8Array(await procreateBlob.arrayBuffer())).toEqual(pngA);

    // Krita: prefers mergedimage.png over preview.png
    const kraZip = createZipArchive([
      { name: 'preview.png', data: pngA },
      { name: 'mergedimage.png', data: pngB },
      { name: 'maindoc.xml', data: dummyMeta },
    ]);
    const kraBlob = await extractArtArchivePreviewBlob(kraZip, 'kra');
    expect(new Uint8Array(await kraBlob.arrayBuffer())).toEqual(pngB);

    // OpenRaster: falls back to Thumbnails/thumbnail.png when mergedimage.png is absent
    const oraZip = createZipArchive([
      { name: 'mimetype', data: new TextEncoder().encode('image/openraster') },
      { name: 'Thumbnails/thumbnail.png', data: pngA },
    ]);
    const oraBlob = await extractArtArchivePreviewBlob(oraZip, 'ora');
    expect(new Uint8Array(await oraBlob.arrayBuffer())).toEqual(pngA);

    // Fallback: picks largest PNG/JPEG when standard preview paths are missing
    const fallbackZip = createZipArchive([
      { name: 'nested/small.png', data: pngA },
      { name: 'nested/large.jpg', data: pngB },
    ]);
    const fallbackBlob = await extractArtArchivePreviewBlob(fallbackZip, 'procreate');
    expect(fallbackBlob.type).toBe('image/jpeg');
    expect(new Uint8Array(await fallbackBlob.arrayBuffer())).toEqual(pngB);

    // Rejects invalid / empty archives cleanly
    await expect(
      extractArtArchivePreviewBlob(new Uint8Array([1, 2, 3, 4]), 'procreate'),
    ).rejects.toThrow(/valid archive/i);
    const noImageZip = createZipArchive([{ name: 'readme.txt', data: dummyMeta }]);
    await expect(extractArtArchivePreviewBlob(noImageZip, 'kra')).rejects.toThrow(
      /No flattened preview/i,
    );
  });

  it('decodes real Photoshop .psd files (flattened composite and visible-layer fallback) onto white paper', async () => {
    const { writePsdUint8Array } = await import('ag-psd');
    const origDocument = globalThis.document;
    const origImageData = globalThis.ImageData;

    // Minimal pixel-backed Canvas2D mock supporting ag-psd readPsd/writePsd and decodePsdToCanvas
    const buffers = new WeakMap<object, { width: number; height: number; rgba: Uint8ClampedArray }>();
    class MockImageData {
      width: number;
      height: number;
      data: Uint8ClampedArray;
      constructor(dataOrW: Uint8ClampedArray | number, wOrH: number, maybeH?: number) {
        if (typeof dataOrW === 'number') {
          this.width = dataOrW;
          this.height = wOrH;
          this.data = new Uint8ClampedArray(dataOrW * wOrH * 4);
        } else {
          this.data = dataOrW;
          this.width = wOrH;
          this.height = maybeH ?? Math.floor(dataOrW.length / (4 * wOrH));
        }
      }
    }

    function createMockCanvas(): HTMLCanvasElement {
      let w = 0;
      let h = 0;
      let rgba = new Uint8ClampedArray(0);
      let fillStyle = '#000000';
      let globalAlpha = 1;
      const stack: Array<{ fillStyle: string; globalAlpha: number }> = [];

      const resize = (nw: number, nh: number) => {
        w = Math.max(0, Math.round(nw));
        h = Math.max(0, Math.round(nh));
        rgba = new Uint8ClampedArray(w * h * 4);
        buffers.set(canvas, { width: w, height: h, rgba });
      };

      const ctx = {
        get fillStyle() {
          return fillStyle;
        },
        set fillStyle(v: string) {
          fillStyle = v;
        },
        get globalAlpha() {
          return globalAlpha;
        },
        set globalAlpha(v: number) {
          globalAlpha = v;
        },
        save() {
          stack.push({ fillStyle, globalAlpha });
        },
        restore() {
          const prev = stack.pop();
          if (prev) {
            fillStyle = prev.fillStyle;
            globalAlpha = prev.globalAlpha;
          }
        },
        createImageData(iw: number, ih: number) {
          return new MockImageData(iw, ih);
        },
        putImageData(img: MockImageData, dx = 0, dy = 0) {
          for (let py = 0; py < img.height; py++) {
            const ty = dy + py;
            if (ty < 0 || ty >= h) continue;
            for (let px = 0; px < img.width; px++) {
              const tx = dx + px;
              if (tx < 0 || tx >= w) continue;
              const s = (py * img.width + px) * 4;
              const d = (ty * w + tx) * 4;
              rgba[d] = img.data[s];
              rgba[d + 1] = img.data[s + 1];
              rgba[d + 2] = img.data[s + 2];
              rgba[d + 3] = img.data[s + 3];
            }
          }
        },
        getImageData(rx = 0, ry = 0, rw = w, rh = h) {
          const out = new MockImageData(rw, rh);
          for (let py = 0; py < rh; py++) {
            const sy = ry + py;
            if (sy < 0 || sy >= h) continue;
            for (let px = 0; px < rw; px++) {
              const sx = rx + px;
              if (sx < 0 || sx >= w) continue;
              const s = (sy * w + sx) * 4;
              const d = (py * rw + px) * 4;
              out.data[d] = rgba[s];
              out.data[d + 1] = rgba[s + 1];
              out.data[d + 2] = rgba[s + 2];
              out.data[d + 3] = rgba[s + 3];
            }
          }
          return out;
        },
        fillRect(rx: number, ry: number, rw: number, rh: number) {
          const hex = fillStyle.replace('#', '');
          const r = parseInt(hex.slice(0, 2), 16) || 0;
          const g = parseInt(hex.slice(2, 4), 16) || 0;
          const b = parseInt(hex.slice(4, 6), 16) || 0;
          for (let py = Math.max(0, ry); py < Math.min(h, ry + rh); py++) {
            for (let px = Math.max(0, rx); px < Math.min(w, rx + rw); px++) {
              const d = (py * w + px) * 4;
              rgba[d] = r;
              rgba[d + 1] = g;
              rgba[d + 2] = b;
              rgba[d + 3] = 255;
            }
          }
        },
        drawImage(src: object, dx = 0, dy = 0) {
          const sb = buffers.get(src);
          if (!sb) return;
          for (let py = 0; py < sb.height; py++) {
            const ty = dy + py;
            if (ty < 0 || ty >= h) continue;
            for (let px = 0; px < sb.width; px++) {
              const tx = dx + px;
              if (tx < 0 || tx >= w) continue;
              const s = (py * sb.width + px) * 4;
              const d = (ty * w + tx) * 4;
              const sa = (sb.rgba[s + 3] / 255) * globalAlpha;
              if (sa <= 0) continue;
              const inv = 1 - sa;
              rgba[d] = Math.round(sb.rgba[s] * sa + rgba[d] * inv);
              rgba[d + 1] = Math.round(sb.rgba[s + 1] * sa + rgba[d + 1] * inv);
              rgba[d + 2] = Math.round(sb.rgba[s + 2] * sa + rgba[d + 2] * inv);
              rgba[d + 3] = 255;
            }
          }
        },
      };

      const canvas = {
        get width() {
          return w;
        },
        set width(v: number) {
          resize(v, h);
        },
        get height() {
          return h;
        },
        set height(v: number) {
          resize(w, v);
        },
        getContext() {
          return ctx;
        },
      } as unknown as HTMLCanvasElement;
      buffers.set(canvas, { width: 0, height: 0, rgba });
      return canvas;
    }

    (globalThis as unknown as { ImageData: unknown }).ImageData = MockImageData;
    (globalThis as unknown as { document: unknown }).document = {
      createElement: (tag: string) => {
        if (tag === 'canvas') return createMockCanvas();
        throw new Error(`Unexpected tag ${tag}`);
      },
    };

    try {
      // Case A: PSD with composite image (transparent background + 4x4 red square at (2, 2))
      const compCanvas = createMockCanvas();
      compCanvas.width = 8;
      compCanvas.height = 8;
      const compCtx = compCanvas.getContext('2d')!;
      compCtx.fillStyle = '#E11D48';
      compCtx.fillRect(2, 2, 4, 4);

      const psdWithComposite = writePsdUint8Array({
        width: 8,
        height: 8,
        canvas: compCanvas,
      });
      expect(isPsdBytes(psdWithComposite)).toBe(true);

      const decodedComp = await decodePsdToCanvas(psdWithComposite);
      const compBuf = buffers.get(decodedComp)!;
      expect(compBuf.width).toBe(8);
      expect(compBuf.height).toBe(8);
      // Corner (0, 0) was transparent in PSD -> backed by pure white paper
      expect(Array.from(compBuf.rgba.slice(0, 4))).toEqual([255, 255, 255, 255]);
      // Center (3, 3) has the red square
      const centerIdx = (3 * 8 + 3) * 4;
      expect(Array.from(compBuf.rgba.slice(centerIdx, centerIdx + 4))).toEqual([0xe1, 0x1d, 0x48, 255]);

      // Case B: Layers-only PSD (visible blue layer + hidden green layer, no composite image)
      const visLayer = createMockCanvas();
      visLayer.width = 4;
      visLayer.height = 4;
      visLayer.getContext('2d')!.fillStyle = '#2563EB';
      visLayer.getContext('2d')!.fillRect(0, 0, 4, 4);

      const hidLayer = createMockCanvas();
      hidLayer.width = 8;
      hidLayer.height = 8;
      hidLayer.getContext('2d')!.fillStyle = '#16A34A';
      hidLayer.getContext('2d')!.fillRect(0, 0, 8, 8);

      const psdLayersOnly = writePsdUint8Array(
        {
          width: 8,
          height: 8,
          children: [
            { name: 'Visible Ink', left: 2, top: 2, canvas: visLayer },
            { name: 'Hidden Ref', left: 0, top: 0, hidden: true, canvas: hidLayer },
          ],
        },
        { noBackground: true, invalidateTextLayers: false },
      );

      const decodedLayers = await decodePsdToCanvas(psdLayersOnly);
      const layerBuf = buffers.get(decodedLayers)!;
      // Corner (0, 0) must stay white (hidden green layer skipped!)
      expect(Array.from(layerBuf.rgba.slice(0, 4))).toEqual([255, 255, 255, 255]);
      // Inside visible layer (3, 3) must be blue
      expect(Array.from(layerBuf.rgba.slice(centerIdx, centerIdx + 4))).toEqual([0x25, 0x63, 0xeb, 255]);
    } finally {
      (globalThis as unknown as { document: unknown }).document = origDocument;
      (globalThis as unknown as { ImageData: unknown }).ImageData = origImageData;
    }
  });

  it('validates every real fixture file in testdata/import-formats/ end-to-end', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const corpusDir = path.resolve(process.cwd(), 'testdata', 'import-formats');

    const expectedFormats: Array<[string, ReturnType<typeof detectImportFormat>]> = [
      ['sample-single-page.pdf', 'pdf'],
      ['sample-coloring-book-3pages.pdf', 'pdf'],
      ['sample-illustrator-compatible.ai', 'pdf'],
      ['sample-photoshop-composite.psd', 'psd'],
      ['sample-photoshop-layers-only.psd', 'psd'],
      ['sample-procreate-sketch.procreate', 'procreate'],
      ['sample-krita-painting.kra', 'kra'],
      ['sample-openraster-layers.ora', 'ora'],
      ['sample-photo.heic', 'heic'],
      ['sample-photo.heif', 'heic'],
      ['sample-colored-vector.svg', 'svg'],
      ['sample-photo.webp', 'raster'],
    ];

    for (const [filename, expected] of expectedFormats) {
      const fullPath = path.join(corpusDir, filename);
      expect(fs.existsSync(fullPath), `Missing corpus fixture ${filename}`).toBe(true);
      const bytes = new Uint8Array(fs.readFileSync(fullPath));
      expect(bytes.byteLength).toBeGreaterThan(100);
      expect(isImportableTemplateImageFile({ name: filename, type: '' })).toBe(true);
      expect(detectImportFormat({ name: filename, type: '' }, bytes.slice(0, 64))).toBe(expected);
    }

    // 1. Verify HEIC & HEIF magic bytes directly on disk
    for (const name of ['sample-photo.heic', 'sample-photo.heif']) {
      const bytes = new Uint8Array(fs.readFileSync(path.join(corpusDir, name)));
      expect(isHeicBytes(bytes)).toBe(true);
    }

    // 2. Verify PDF & PDF-compatible .ai open cleanly in pdfjs-dist with exact page counts
    const pdfjs = await import('pdfjs-dist');
    const pdfExpectations: Array<[string, number]> = [
      ['sample-single-page.pdf', 1],
      ['sample-coloring-book-3pages.pdf', 3],
      ['sample-illustrator-compatible.ai', 1],
    ];
    for (const [name, expectedPages] of pdfExpectations) {
      const bytes = new Uint8Array(fs.readFileSync(path.join(corpusDir, name)));
      expect(isPdfBytes(bytes)).toBe(true);
      const task = pdfjs.getDocument({ data: bytes, disableFontFace: true });
      const doc = await task.promise;
      expect(doc.numPages).toBe(expectedPages);
      await doc.cleanup();
      await task.destroy();
    }

    // 3. Verify .procreate, .kra, and .ora extract real PNG previews and are guarded from backup-ZIP routing
    const archiveCases: Array<[string, 'procreate' | 'kra' | 'ora']> = [
      ['sample-procreate-sketch.procreate', 'procreate'],
      ['sample-krita-painting.kra', 'kra'],
      ['sample-openraster-layers.ora', 'ora'],
    ];
    for (const [name, fmt] of archiveCases) {
      const bytes = new Uint8Array(fs.readFileSync(path.join(corpusDir, name)));
      expect(isZipBytes(bytes)).toBe(true);
      expect(isArtArchiveFile({ name, type: '' })).toBe(true);
      const preview = await extractArtArchivePreviewBlob(bytes, fmt);
      expect(preview.type).toBe('image/png');
      const pngBytes = new Uint8Array(await preview.arrayBuffer());
      expect(isPngBytes(pngBytes)).toBe(true);
      expect(pngBytes.byteLength).toBeGreaterThan(20_000);
    }

    // 4. Verify colored SVG converts cleanly to outline SVG with extracted palette
    const rawSvg = fs.readFileSync(path.join(corpusDir, 'sample-colored-vector.svg'), 'utf8');
    const convertedSvg = convertColoredSvgToLineArt(rawSvg);
    expect(convertedSvg.svg).toContain('<svg');
    expect(convertedSvg.suggestedColors.length).toBeGreaterThanOrEqual(3);

    // 5. Verify both real PSD fixtures decode cleanly via ag-psd without leaking the hidden red X
    const { readPsd } = await import('ag-psd');
    const compBytes = new Uint8Array(
      fs.readFileSync(path.join(corpusDir, 'sample-photoshop-composite.psd')),
    );
    expect(isPsdBytes(compBytes)).toBe(true);
    const compPsd = readPsd(compBytes, { useImageData: true, skipThumbnail: true });
    expect(compPsd.width).toBe(452);
    expect(compPsd.height).toBe(640);
    expect(compPsd.imageData?.data.byteLength).toBe(452 * 640 * 4);

    const layersBytes = new Uint8Array(
      fs.readFileSync(path.join(corpusDir, 'sample-photoshop-layers-only.psd')),
    );
    expect(isPsdBytes(layersBytes)).toBe(true);
    const layersPsd = readPsd(layersBytes, { useImageData: true, skipThumbnail: true });
    expect(layersPsd.width).toBe(512);
    expect(layersPsd.height).toBe(512);
    expect(layersPsd.children?.map((c) => [c.name, Boolean(c.hidden)])).toEqual([
      ['Sky Wash', false],
      ['Mountain Ink', false],
      ['Hidden Guide X', true],
    ]);
  });

  it('isolates batch import errors, streams sheets race-free, filters ZIP entries, and maps native drop MIMEs', async () => {
    // 1. Filtered ZIP extraction ignores unrelated sibling entries
    const pngData = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
    const bigArchive = createZipArchive([
      { name: 'layers/chunk-001.bin', data: new Uint8Array(2048).fill(0xaa) },
      { name: 'QuickLook/Thumbnail.png', data: pngData },
      { name: 'layers/chunk-002.bin', data: new Uint8Array(2048).fill(0xbb) },
    ]);
    const filteredOnly = await extractZipArchive(bigArchive, (n) => n.endsWith('.png'));
    expect(filteredOnly.map((e) => e.name)).toEqual(['QuickLook/Thumbnail.png']);
    expect(filteredOnly[0].data).toEqual(pngData);

    // 2. Race-free streaming merge preserves concurrent deletes/renames and avoids duplicates
    const existingOld1 = { id: 'old-1', title: 'Old One', difficulty: 'easy' as const, svgUrl: '' };
    const existingOld2 = { id: 'old-2', title: 'Old Two', difficulty: 'easy' as const, svgUrl: '' };
    const initialCat = {
      id: CUSTOM_TEMPLATES_CATEGORY_ID,
      label: CUSTOM_TEMPLATES_CATEGORY_LABEL,
      createdAtMs: 1000,
      updatedAtMs: 1000,
      sheets: [existingOld1, existingOld2],
    };
    const batch1 = { id: 'new-1', title: 'Book (Page 1)', difficulty: 'medium' as const, svgUrl: '' };
    const batch2 = { id: 'new-2', title: 'Book (Page 2)', difficulty: 'medium' as const, svgUrl: '' };

    const afterFirst = mergeStreamedBatchIntoCustomCategory([initialCat], initialCat, [batch1], 2000);
    expect(afterFirst.sheets.map((s) => s.id)).toEqual(['new-1', 'old-1', 'old-2']);

    // Simulate user deleting old-1 and renaming old-2 while page 2 is still vectorizing
    const liveAfterUserEdit = {
      ...afterFirst,
      sheets: [batch1, { ...existingOld2, title: 'Renamed Two' }],
    };
    const afterSecond = mergeStreamedBatchIntoCustomCategory(
      [liveAfterUserEdit],
      initialCat,
      [batch1, batch2],
      3000,
    );
    expect(afterSecond.sheets.map((s) => [s.id, s.title])).toEqual([
      ['new-1', 'Book (Page 1)'],
      ['new-2', 'Book (Page 2)'],
      ['old-2', 'Renamed Two'],
    ]);

    // 3. Batch error isolation keeps valid files and reports failed file via onFileError
    const validSvgA = new File(
      ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" fill="none" stroke="#000" stroke-width="4"/></svg>'],
      'good-a.svg',
      { type: 'image/svg+xml' },
    );
    const badProcreate = new File([new Uint8Array([1, 2, 3, 4, 5])], 'corrupt.procreate', {
      type: 'application/octet-stream',
    });
    const validSvgB = new File(
      ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect x="10" y="10" width="80" height="80" fill="none" stroke="#000" stroke-width="4"/></svg>'],
      'good-b.svg',
      { type: 'image/svg+xml' },
    );
    const streamedTitles: string[] = [];
    const erroredNames: string[] = [];
    const sheets = await buildTemplateSheetsFromFiles(
      CUSTOM_TEMPLATES_CATEGORY_ID,
      [validSvgA, badProcreate, validSvgB],
      undefined,
      undefined,
      {
        onSheetReady: (sheet) => {
          streamedTitles.push(sheet.title);
        },
        onFileError: (file) => {
          erroredNames.push(file.name);
        },
      },
    );
    expect(sheets.map((s) => s.title)).toEqual(['Good A', 'Good B']);
    expect(streamedTitles).toEqual(['Good A', 'Good B']);
    expect(erroredNames).toEqual(['corrupt.procreate']);

    // When ALL files fail, buildTemplateSheetsFromFiles rejects with the failure
    await expect(
      buildTemplateSheetsFromFiles(CUSTOM_TEMPLATES_CATEGORY_ID, [badProcreate]),
    ).rejects.toThrow(/valid archive/i);

    // 4. Native drop payloads without filenames resolve extensions for new art/document MIMEs
    const b64 = Buffer.from('%PDF-1.4\n').toString('base64');
    expect(fileFromNativeDropPayload({ mimeType: 'application/pdf', base64: b64 })?.name).toBe(
      'dropped-image.pdf',
    );
    expect(
      fileFromNativeDropPayload({ mimeType: 'image/vnd.adobe.photoshop', base64: b64 })?.name,
    ).toBe('dropped-image.psd');
    expect(fileFromNativeDropPayload({ mimeType: 'image/heic', base64: b64 })?.name).toBe(
      'dropped-image.heic',
    );
    expect(fileFromNativeDropPayload({ mimeType: 'application/x-krita', base64: b64 })?.name).toBe(
      'dropped-image.kra',
    );
    expect(fileFromNativeDropPayload({ mimeType: 'image/openraster', base64: b64 })?.name).toBe(
      'dropped-image.ora',
    );
  });

  it('bounds stalled cloud file reads with hard timeouts, instant AbortSignal cancellation, and magic-byte MIME inference', async () => {
    // 1. raceWithTimeoutAndAbort rejects immediately on abort and invokes cleanup
    const neverResolves = new Promise<string>(() => {});
    const ac = new AbortController();
    let cleanedUp = false;
    const abortedPromise = raceWithTimeoutAndAbort(
      neverResolves,
      5000,
      'Timed out',
      ac.signal,
      () => {
        cleanedUp = true;
      },
    );
    ac.abort();
    await expect(abortedPromise).rejects.toMatchObject({ name: 'AbortError' });
    expect(cleanedUp).toBe(true);

    // 2. raceWithTimeoutAndAbort rejects cleanly on timeout
    let timedOutCleanup = false;
    await expect(
      raceWithTimeoutAndAbort(neverResolves, 25, 'Cloud read timed out', undefined, () => {
        timedOutCleanup = true;
      }),
    ).rejects.toThrow('Cloud read timed out');
    expect(timedOutCleanup).toBe(true);

    // 3. readBlobBytes unblocks stalled cloud File Provider handles on timeout and on Cancel
    const hangingFile = {
      size: 1024,
      arrayBuffer: () => new Promise<ArrayBuffer>(() => {}),
    } as unknown as Blob;
    await expect(readBlobBytes(hangingFile, { timeoutMs: 25 })).rejects.toThrow(/Timed out/i);

    const cancelController = new AbortController();
    const cancelRead = readBlobBytes(hangingFile, {
      timeoutMs: 5000,
      signal: cancelController.signal,
    });
    cancelController.abort();
    await expect(cancelRead).rejects.toMatchObject({ name: 'AbortError' });

    // Normal Blob reads cleanly
    const okBytes = await readBlobBytes(new Blob([new Uint8Array([1, 2, 3, 4])]));
    expect(Array.from(okBytes)).toEqual([1, 2, 3, 4]);

    // 4. Magic-byte MIME inference recovers missing file.type from cloud providers
    expect(inferRasterMimeFromBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(
      'image/png',
    );
    expect(inferRasterMimeFromBytes(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(
      inferRasterMimeFromBytes(
        new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63]),
      ),
    ).toBe('image/heic');
    expect(inferRasterMimeFromBytes(new Uint8Array([0, 0]), 'photo.webp', '')).toBe('image/webp');
    expect(
      formatTemplateImportProgressLabel({
        completed: 0,
        total: 3,
        currentTitle: 'Photo 1',
        stage: 'reading',
      }),
    ).toBe('Reading file (1 of 3)');
  });
});

describe('QuickShape recognition and live adjustment', () => {
  const W = 1000;
  const H = 1000;

  function samplePolygon(
    vertices: Array<{ x: number; y: number }>,
    stepsPerEdge = 16,
    wobblePx = 0,
    opts?: { underCloseRatio?: number; overdrawEdges?: number },
  ) {
    const pts: Array<{ x: number; y: number; pressure: number }> = [];
    const n = vertices.length;
    const totalEdges = n + (opts?.overdrawEdges ?? 0);
    for (let e = 0; e < totalEdges; e++) {
      const a = vertices[e % n];
      const b = vertices[(e + 1) % n];
      const isLast = e === totalEdges - 1;
      const limit = isLast && opts?.underCloseRatio ? Math.floor(stepsPerEdge * (1 - opts.underCloseRatio)) : stepsPerEdge;
      for (let s = 0; s < limit; s++) {
        const t = s / stepsPerEdge;
        const idx = pts.length;
        const jx = wobblePx * Math.sin(idx * 1.7);
        const jy = wobblePx * Math.cos(idx * 2.3);
        pts.push({
          x: (a.x + (b.x - a.x) * t + jx) / W,
          y: (a.y + (b.y - a.y) * t + jy) / H,
          pressure: 0.65,
        });
      }
    }
    if (!opts?.underCloseRatio && !opts?.overdrawEdges) {
      pts.push({ x: vertices[0].x / W, y: vertices[0].y / H, pressure: 0.65 });
    }
    return pts;
  }

  it('reliably recognizes wobbly, mildly bowed, and jittery straight lines while rejecting curves and L-shapes', () => {
    // Mildly bowed + hand-jittered freehand line (previously failed strict 0.78 path ratio)
    const wobblyLine = Array.from({ length: 40 }, (_, i) => {
      const t = i / 39;
      const x = 150 + t * 500;
      const bow = Math.sin(t * Math.PI) * 32; // ~6.4% arc sag
      const jitter = (i % 2 === 0 ? 1 : -1) * 7; // high-frequency hand tremor
      return { x: x / W, y: (300 + bow + jitter) / H, pressure: 0.6 };
    });
    expect(shouldSnapStrokeToLine(wobblyLine, W, H)).toBe(true);
    const recognized = recognizeQuickShape(wobblyLine, W, H);
    expect(recognized?.kind).toBe('line');

    // Live endpoint drag adjustment snaps near-horizontal cleanly
    const adjusted = buildQuickShapeStrokePoints(recognized!, W, H, { x: 0.85, y: 0.305 });
    expect(adjusted).toHaveLength(2);
    expect(adjusted[0].y).toBeCloseTo(adjusted[1].y, 3);

    // Semicircle arc must NOT snap to a straight line (it recognizes as a clean circular arc!)
    const semicircle = Array.from({ length: 32 }, (_, i) => {
      const ang = (i / 31) * Math.PI;
      return { x: (500 + Math.cos(ang) * 180) / W, y: (500 + Math.sin(ang) * 180) / H };
    });
    expect(shouldSnapStrokeToLine(semicircle, W, H)).toBe(false);
    const semiShape = recognizeQuickShape(semicircle, W, H);
    expect(semiShape?.kind).toBe('arc');

    // S-curve with inflection must NOT snap to a line or arc
    const sCurve = Array.from({ length: 40 }, (_, i) => {
      const t = i / 39;
      return {
        x: (150 + t * 500) / W,
        y: (500 + Math.sin(t * Math.PI * 2) * 90) / H,
      };
    });
    expect(shouldSnapStrokeToLine(sCurve, W, H)).toBe(false);
    expect(recognizeQuickShape(sCurve, W, H)).toBeNull();

    // 90-degree L-shape must NOT snap to a straight line or arc
    const lShape = [
      ...Array.from({ length: 16 }, (_, i) => ({ x: 0.2, y: 0.2 + (i / 15) * 0.3 })),
      ...Array.from({ length: 16 }, (_, i) => ({ x: 0.2 + (i / 15) * 0.3, y: 0.5 })),
    ];
    expect(shouldSnapStrokeToLine(lShape, W, H)).toBe(false);
    expect(recognizeQuickShape(lShape, W, H)).toBeNull();
  });

  it('recognizes ovals and arcs and applies Procreate Shift/finger perfect-shape constraints', () => {
    // 1. Wide 2:1 Oval recognizes as 'ellipse', and constrainPerfect turns it into a perfect Circle
    const ovalPts = Array.from({ length: 56 }, (_, i) => {
      const a = (i / 55) * Math.PI * 2;
      const wobble = 4 * Math.sin(a * 3);
      return {
        x: (500 + Math.cos(a) * 210 + wobble) / W,
        y: (480 + Math.sin(a) * 105 + wobble) / H,
        pressure: 0.7,
      };
    });
    const oval = recognizeQuickShape(ovalPts, W, H);
    expect(oval?.kind).toBe('ellipse');
    if (oval?.kind === 'ellipse') {
      const freePts = buildQuickShapeStrokePoints(oval, W, H);
      const freeXs = freePts.map((p) => p.x * W);
      const freeYs = freePts.map((p) => p.y * H);
      const freeW = Math.max(...freeXs) - Math.min(...freeXs);
      const freeH = Math.max(...freeYs) - Math.min(...freeYs);
      expect(freeW / freeH).toBeGreaterThan(1.7);

      const perfectCirclePts = buildQuickShapeStrokePoints(oval, W, H, undefined, {
        constrainPerfect: true,
      });
      const cXs = perfectCirclePts.map((p) => p.x * W);
      const cYs = perfectCirclePts.map((p) => p.y * H);
      const cW = Math.max(...cXs) - Math.min(...cXs);
      const cH = Math.max(...cYs) - Math.min(...cYs);
      expect(Math.abs(cW - cH)).toBeLessThan(2);
    }

    // 2. Rectangle with constrainPerfect snaps into a perfect Square
    const rectPts = samplePolygon(
      [
        { x: 180, y: 340 },
        { x: 640, y: 344 },
        { x: 638, y: 545 },
        { x: 182, y: 540 },
      ],
      16,
      5,
    );
    const rect = recognizeQuickShape(rectPts, W, H);
    expect(rect?.kind).toBe('rectangle');
    const constrainedSquare = buildQuickShapeStrokePoints(rect!, W, H, undefined, {
      constrainPerfect: true,
    });
    expect(constrainedSquare).toHaveLength(5);
    const sqSideA = Math.hypot(
      (constrainedSquare[1].x - constrainedSquare[0].x) * W,
      (constrainedSquare[1].y - constrainedSquare[0].y) * H,
    );
    const sqSideB = Math.hypot(
      (constrainedSquare[2].x - constrainedSquare[1].x) * W,
      (constrainedSquare[2].y - constrainedSquare[1].y) * H,
    );
    expect(Math.abs(sqSideA - sqSideB)).toBeLessThan(1.5);

    // 3. Triangle with constrainPerfect snaps into an Equilateral Triangle
    const triPts = samplePolygon(
      [
        { x: 420, y: 220 },
        { x: 680, y: 560 },
        { x: 260, y: 556 },
      ],
      18,
      5,
    );
    const tri = recognizeQuickShape(triPts, W, H);
    expect(tri?.kind).toBe('triangle');
    const eqPts = buildQuickShapeStrokePoints(tri!, W, H, undefined, { constrainPerfect: true });
    const e0 = Math.hypot((eqPts[1].x - eqPts[0].x) * W, (eqPts[1].y - eqPts[0].y) * H);
    const e1 = Math.hypot((eqPts[2].x - eqPts[1].x) * W, (eqPts[2].y - eqPts[1].y) * H);
    const e2 = Math.hypot((eqPts[3].x - eqPts[2].x) * W, (eqPts[3].y - eqPts[2].y) * H);
    expect(Math.abs(e0 - e1)).toBeLessThan(2);
    expect(Math.abs(e1 - e2)).toBeLessThan(2);

    // 4. Line with constrainPerfect snaps to exact 15-degree increments (e.g. ~33 deg -> 30 deg)
    const linePts = [
      { x: 0.2, y: 0.2 },
      { x: 0.45, y: 0.36 },
    ];
    const line = recognizeQuickShape(linePts, W, H);
    expect(line?.kind).toBe('line');
    const snapped15 = buildQuickShapeStrokePoints(
      line!,
      W,
      H,
      { x: 0.2 + 0.3 * Math.cos((33 * Math.PI) / 180), y: 0.2 + 0.3 * Math.sin((33 * Math.PI) / 180) },
      { constrainPerfect: true },
    );
    const angleDeg =
      (Math.atan2((snapped15[1].y - snapped15[0].y) * H, (snapped15[1].x - snapped15[0].x) * W) *
        180) /
      Math.PI;
    expect(angleDeg).toBeCloseTo(30, 1);

    // 5. Open smile arc recognizes as 'arc' and adjusts smoothly when dragging endpoint
    const smileArc = Array.from({ length: 36 }, (_, i) => {
      const a = Math.PI * 0.2 + (i / 35) * Math.PI * 0.6;
      return {
        x: (500 + Math.cos(a) * 200) / W,
        y: (350 + Math.sin(a) * 200) / H,
        pressure: 0.6,
      };
    });
    const arc = recognizeQuickShape(smileArc, W, H);
    expect(arc?.kind).toBe('arc');
    const arcPts = buildQuickShapeStrokePoints(arc!, W, H, { x: 0.72, y: 0.5 });
    expect(arcPts.length).toBeGreaterThan(20);

    // 6. Shapes extending beyond the page edge keep their true geometry (never squished flat onto x=0 or x=1)
    const edgeCircle = recognizeQuickShape(
      Array.from({ length: 48 }, (_, i) => {
        const a = (i / 47) * Math.PI * 2;
        return { x: (80 + Math.cos(a) * 140) / W, y: (500 + Math.sin(a) * 140) / H, pressure: 0.6 };
      }),
      W,
      H,
    );
    expect(edgeCircle?.kind).toBe('circle');
    const edgePts = buildQuickShapeStrokePoints(edgeCircle!, W, H);
    const minX = Math.min(...edgePts.map((p) => p.x));
    expect(minX).toBeLessThan(-0.04);
  });

  it('recognizes hand-drawn circles (including slight wobble, under-closure, and over-draw) and adjusts radius live', () => {
    const makeCircle = (opts?: { wobble?: number; rx?: number; ry?: number; endAngle?: number }) => {
      const rx = opts?.rx ?? 140;
      const ry = opts?.ry ?? 140;
      const wobble = opts?.wobble ?? 7;
      const endAngle = opts?.endAngle ?? Math.PI * 2;
      return Array.from({ length: 56 }, (_, i) => {
        const a = (i / 55) * endAngle;
        const rMod = 1 + (wobble / rx) * Math.sin(a * 3.5);
        return {
          x: (500 + Math.cos(a) * rx * rMod) / W,
          y: (480 + Math.sin(a) * ry * rMod) / H,
          pressure: 0.7,
        };
      });
    };

    // Standard wobbly circle
    const c1 = recognizeQuickShape(makeCircle({ wobble: 9 }), W, H);
    expect(c1?.kind).toBe('circle');
    if (c1?.kind === 'circle') {
      expect(c1.radius).toBeGreaterThan(125);
      expect(c1.radius).toBeLessThan(155);
      // Zero-jump live radius adjustment outward by +60px
      const grown = buildQuickShapeStrokePoints(c1, W, H, {
        x: (c1.center.x + c1.dragRefDist + 60) / W,
        y: c1.center.y / H,
      });
      expect(grown.length).toBeGreaterThan(60);
      const firstDist = Math.hypot(
        grown[0].x * W - c1.center.x,
        grown[0].y * H - c1.center.y,
      );
      expect(firstDist).toBeCloseTo(c1.radius + 60, 0);
    }

    // Slightly under-closed circle (ends 25 deg short)
    const c2 = recognizeQuickShape(makeCircle({ endAngle: Math.PI * 1.86 }), W, H);
    expect(c2?.kind).toBe('circle');

    // Over-drawn circle (loops 45 deg past start)
    const c3 = recognizeQuickShape(makeCircle({ endAngle: Math.PI * 2.25 }), W, H);
    expect(c3?.kind).toBe('circle');
  });

  it('recognizes hand-drawn squares, rectangles, and triangles and supports center scale + rotate adjustment', () => {
    // 1. Hand-drawn upright Square (slightly soft/wobbly)
    const squarePts = samplePolygon(
      [
        { x: 300, y: 300 },
        { x: 520, y: 308 },
        { x: 515, y: 518 },
        { x: 296, y: 512 },
      ],
      16,
      5,
    );
    const sq = recognizeQuickShape(squarePts, W, H);
    expect(sq?.kind).toBe('square');
    if (sq?.kind === 'square') {
      const sqOut = buildQuickShapeStrokePoints(sq, W, H);
      expect(sqOut).toHaveLength(5);
      // Equal side lengths
      const sideA = Math.hypot((sqOut[1].x - sqOut[0].x) * W, (sqOut[1].y - sqOut[0].y) * H);
      const sideB = Math.hypot((sqOut[2].x - sqOut[1].x) * W, (sqOut[2].y - sqOut[1].y) * H);
      expect(Math.abs(sideA - sideB)).toBeLessThan(1.5);
    }

    // 2. Hand-drawn wide Rectangle (2.2:1)
    const rectPts = samplePolygon(
      [
        { x: 180, y: 340 },
        { x: 640, y: 346 },
        { x: 636, y: 545 },
        { x: 184, y: 540 },
      ],
      16,
      6,
    );
    const rect = recognizeQuickShape(rectPts, W, H);
    expect(rect?.kind).toBe('rectangle');
    if (rect?.kind === 'rectangle') {
      // Scale up by 1.5x along drag direction without tilting
      const scaled = buildQuickShapeStrokePoints(rect, W, H, {
        x: (rect.center.x + Math.cos(rect.dragRefAngle) * rect.dragRefDist * 1.5) / W,
        y: (rect.center.y + Math.sin(rect.dragRefAngle) * rect.dragRefDist * 1.5) / H,
      });
      const basePts = buildQuickShapeStrokePoints(rect, W, H);
      const baseW = Math.hypot((basePts[1].x - basePts[0].x) * W, (basePts[1].y - basePts[0].y) * H);
      const scaledW = Math.hypot((scaled[1].x - scaled[0].x) * W, (scaled[1].y - scaled[0].y) * H);
      expect(scaledW / baseW).toBeCloseTo(1.5, 1);
    }

    // 3. Hand-drawn Triangle (equilateral + right triangle)
    const triPts = samplePolygon(
      [
        { x: 500, y: 220 },
        { x: 690, y: 560 },
        { x: 310, y: 552 },
      ],
      18,
      6,
    );
    const tri = recognizeQuickShape(triPts, W, H);
    expect(tri?.kind).toBe('triangle');
    if (tri?.kind === 'triangle') {
      const triOut = buildQuickShapeStrokePoints(tri, W, H);
      expect(triOut).toHaveLength(4);
      // Base edge within ±6° of horizontal is leveled cleanly
      const minEdgeDy = Math.min(
        Math.abs(triOut[0].y - triOut[1].y) * H,
        Math.abs(triOut[1].y - triOut[2].y) * H,
        Math.abs(triOut[2].y - triOut[0].y) * H,
      );
      expect(minEdgeDy).toBeLessThan(2);
    }

    const rightTriPts = samplePolygon(
      [
        { x: 250, y: 260 },
        { x: 254, y: 580 },
        { x: 560, y: 575 },
      ],
      18,
      5,
    );
    expect(recognizeQuickShape(rightTriPts, W, H)?.kind).toBe('triangle');

    // 4. Tilted 35° Square still recognized cleanly as Square
    const angle = (35 * Math.PI) / 180;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const tiltedVerts = [
      { x: -110, y: -110 },
      { x: 110, y: -110 },
      { x: 110, y: 110 },
      { x: -110, y: 110 },
    ].map((v) => ({ x: 500 + v.x * cos - v.y * sin, y: 500 + v.x * sin + v.y * cos }));
    const tiltedSquare = recognizeQuickShape(samplePolygon(tiltedVerts, 16, 4), W, H);
    expect(tiltedSquare?.kind).toBe('square');
  });

  it('packs and unpacks binary boundary masks losslessly and fingerprints snapshots accurately', () => {
    // Include non-multiple-of-8 pixel count to exercise tail bits
    const raw = new Uint8Array(1237);
    for (let i = 0; i < raw.length; i++) {
      raw[i] = i % 7 === 0 || i % 13 === 0 ? 1 : 0;
    }
    const packed = packBinaryMask(raw);
    expect(packed.length).toBe(Math.ceil(raw.length / 8));
    const unpacked = unpackBinaryMask(packed, raw.length);
    expect(unpacked.length).toBe(raw.length);
    expect(Array.from(unpacked)).toEqual(Array.from(raw));

    const ops: DrawingOperation[] = [
      createFillOp({ x: 0.25, y: 0.25, color: '#E11D48', opacity: 1 }),
      createFillOp({ x: 0.75, y: 0.75, color: '#2563EB', opacity: 1 }),
      createFillOp({ x: 0.5, y: 0.5, color: '#16A34A', opacity: 1 }),
    ];

    const fpA = computePaintSnapshotFingerprint({
      sheetKey: 'sheet:cat',
      width: 1200,
      height: 1200,
      operations: ops,
      cursor: 3,
    });
    const fpSame = computePaintSnapshotFingerprint({
      sheetKey: 'sheet:cat',
      width: 1200,
      height: 1200,
      operations: ops,
      cursor: 3,
    });
    const fpCursorChanged = computePaintSnapshotFingerprint({
      sheetKey: 'sheet:cat',
      width: 1200,
      height: 1200,
      operations: ops,
      cursor: 2,
    });
    const fpSheetChanged = computePaintSnapshotFingerprint({
      sheetKey: 'sheet:dog',
      width: 1200,
      height: 1200,
      operations: ops,
      cursor: 3,
    });
    expect(fpA).toBe(fpSame);
    expect(fpA).not.toBe(fpCursorChanged);
    expect(fpA).not.toBe(fpSheetChanged);

    const svgFp1 = computeLineArtSourceFingerprint({
      inlineSvg: '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="40"/></svg>',
    });
    const svgFp2 = computeLineArtSourceFingerprint({
      inlineSvg: '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="41"/></svg>',
    });
    expect(svgFp1).not.toBe(svgFp2);
    expect(svgFp1).toContain(`:la${SVG_LINE_ART_VERSION}|`);
    expect(computeLineArtSourceFingerprint({ svgUrl: 'https://example.com/10162.svg' })).toContain(
      `:la${SVG_LINE_ART_VERSION}|`,
    );
    expect(WEB_INDEXED_DB_NAMES).toContain(RENDER_CACHE_DB_NAME);
  });

  it('hydrates ArtworkEngine from a paint snapshot with zero replayed ops and supports subsequent undo/redo', () => {
    const w = 16;
    const h = 16;
    const boundaryMask = new Uint8Array(w * h);
    // Vertical wall down x=8 splitting left and right halves
    for (let y = 0; y < h; y++) {
      boundaryMask[y * w + 8] = 1;
    }

    const createMiniCanvas = () => {
      const buf = new Uint8ClampedArray(w * h * 4);
      const canvas = {
        width: w,
        height: h,
        _buf: buf,
        getContext() {
          return ctx;
        },
      };
      const ctx = {
        globalCompositeOperation: 'source-over',
        globalAlpha: 1,
        fillStyle: '#000000',
        save() {},
        restore() {},
        clearRect() {
          buf.fill(0);
        },
        fillRect(rx: number, ry: number, rw: number, rh: number) {
          const hex = String(this.fillStyle);
          const m = /^#?([0-9a-f]{6})$/i.exec(hex);
          const r = m ? parseInt(m[1].slice(0, 2), 16) : 0;
          const g = m ? parseInt(m[1].slice(2, 4), 16) : 0;
          const b = m ? parseInt(m[1].slice(4, 6), 16) : 0;
          const x0 = Math.max(0, Math.floor(rx));
          const y0 = Math.max(0, Math.floor(ry));
          const x1 = Math.min(w, Math.ceil(rx + rw));
          const y1 = Math.min(h, Math.ceil(ry + rh));
          for (let y = y0; y < y1; y++) {
            for (let x = x0; x < x1; x++) {
              const i = (y * w + x) * 4;
              buf[i] = r;
              buf[i + 1] = g;
              buf[i + 2] = b;
              buf[i + 3] = 255;
            }
          }
        },
        createImageData(iw: number, ih: number) {
          return { width: iw, height: ih, data: new Uint8ClampedArray(iw * ih * 4) };
        },
        getImageData() {
          return { width: w, height: h, data: new Uint8ClampedArray(buf) };
        },
        putImageData(img: { width: number; height: number; data: Uint8ClampedArray }, dx = 0, dy = 0) {
          for (let py = 0; py < img.height; py++) {
            const ty = dy + py;
            if (ty < 0 || ty >= h) continue;
            for (let px = 0; px < img.width; px++) {
              const tx = dx + px;
              if (tx < 0 || tx >= w) continue;
              const s = (py * img.width + px) * 4;
              const d = (ty * w + tx) * 4;
              buf[d] = img.data[s];
              buf[d + 1] = img.data[s + 1];
              buf[d + 2] = img.data[s + 2];
              buf[d + 3] = img.data[s + 3];
            }
          }
        },
        drawImage(src: { _buf?: Uint8ClampedArray }) {
          if (!src._buf) return;
          if (this.globalCompositeOperation === 'copy') {
            buf.set(src._buf);
            return;
          }
          for (let i = 0; i < buf.length; i += 4) {
            const a = src._buf[i + 3];
            if (a > 0) {
              buf[i] = src._buf[i];
              buf[i + 1] = src._buf[i + 1];
              buf[i + 2] = src._buf[i + 2];
              buf[i + 3] = a;
            }
          }
        },
      };
      return canvas;
    };

    const prevDoc = globalThis.document;
    const prevImageData = globalThis.ImageData;
    class MiniImageData {
      data: Uint8ClampedArray;
      width: number;
      height: number;
      constructor(data: Uint8ClampedArray, width: number, height: number) {
        this.data = data;
        this.width = width;
        this.height = height;
      }
    }
    (globalThis as unknown as { ImageData: unknown }).ImageData = MiniImageData;
    (globalThis as unknown as { document: unknown }).document = {
      createElement: () => createMiniCanvas(),
    };

    try {
      const lineArt = {
        width: w,
        height: h,
        lineOverlayCanvas: createMiniCanvas() as unknown as HTMLCanvasElement,
        traceGuideCanvas: createMiniCanvas() as unknown as HTMLCanvasElement,
        boundaryMask,
      };
      const ops: DrawingOperation[] = [
        createFillOp({ x: 0.25, y: 0.5, color: '#E11D48', opacity: 1 }),
        createFillOp({ x: 0.75, y: 0.5, color: '#2563EB', opacity: 1 }),
      ];

      // First render deterministically to produce a ground-truth snapshot
      const refPaint = createMiniCanvas();
      const refScratch = createMiniCanvas();
      const refEngine = new ArtworkEngine(
        lineArt,
        refPaint as unknown as HTMLCanvasElement,
        refScratch as unknown as HTMLCanvasElement,
      );
      refEngine.renderUpTo(ops, 2);
      const snapshotCanvas = createMiniCanvas();
      snapshotCanvas._buf.set(refPaint._buf);
      refEngine.dispose();

      // Hydrate a fresh engine directly from the cached snapshot (0 replayed ops)
      const paint = createMiniCanvas();
      const scratch = createMiniCanvas();
      const engine = new ArtworkEngine(
        lineArt,
        paint as unknown as HTMLCanvasElement,
        scratch as unknown as HTMLCanvasElement,
      );
      engine.hydrateFromPaintSnapshot(snapshotCanvas as unknown as CanvasImageSource, 2, ops);
      expect(engine.renderedCount).toBe(2);
      expect(engine.lastRenderStats.replayedOps).toBe(0);
      expect(engine.lastRenderStats.restoredFrom).toBe('paint');
      expect(Array.from(paint._buf)).toEqual(Array.from(snapshotCanvas._buf));

      // Undo back to step 1 replays cleanly and preserves step 2 in recentSnapshots for O(1) redo
      engine.renderUpTo(ops, 1);
      expect(engine.renderedCount).toBe(1);
      // Right half (x=12, y=8) should now be clear, left half (x=3, y=8) still red
      const leftIdx = (8 * w + 3) * 4;
      const rightIdx = (8 * w + 12) * 4;
      expect(Array.from(paint._buf.slice(leftIdx, leftIdx + 4))).toEqual([0xe1, 0x1d, 0x48, 255]);
      expect(paint._buf[rightIdx + 3]).toBe(0);

      // Redo back to step 2 hits recentSnapshots with 0 replayed ops
      engine.renderUpTo(ops, 2);
      expect(engine.renderedCount).toBe(2);
      expect(engine.lastRenderStats.replayedOps).toBe(0);
      expect(engine.lastRenderStats.restoredFrom).toBe('recent');
      expect(Array.from(paint._buf.slice(rightIdx, rightIdx + 4))).toEqual([0x25, 0x63, 0xeb, 255]);
      engine.dispose();
    } finally {
      (globalThis as unknown as { document: unknown }).document = prevDoc;
      (globalThis as unknown as { ImageData: unknown }).ImageData = prevImageData;
    }
  });

  it('persists per-stroke paintOverLines, preserves over strokes when switching modes, and exports mixed layers in PNG and SVG', () => {
    const baseState = {
      dockTool: 'marker' as const,
      color: '#E11D48',
      toolSizes: { ...DEFAULT_TOOL_SIZES },
      toolOpacities: { ...DEFAULT_TOOL_OPACITIES },
      stayInLines: true,
      paintOverLines: false,
    };
    const overState = { ...baseState, paintOverLines: true };

    const protoOff = buildProtoToolState(baseState);
    const protoOn = buildProtoToolState(overState);
    expect(protoOff.paintOverLines).toBe(false);
    expect(protoOff.stayInLines).toBe(true);
    expect(protoOn.paintOverLines).toBe(true);
    // Inside and Over are mutually exclusive: paintOverLines=true normalizes stayInLines to false
    expect(protoOn.stayInLines).toBe(false);
    expect(parseProtoToolState(protoOff)?.paintOverLines).toBe(false);
    expect(parseProtoToolState(protoOff)?.stayInLines).toBe(true);
    expect(parseProtoToolState(protoOn)?.paintOverLines).toBe(true);
    expect(parseProtoToolState(protoOn)?.stayInLines).toBe(false);
    expect(isProtoToolStateEqual(protoOff, overState)).toBe(false);
    expect(isProtoToolStateEqual(protoOn, overState)).toBe(true);

    // Mutually exclusive ColorLineMode helpers
    expect(resolveColorLineMode(false, false)).toBe('under');
    expect(resolveColorLineMode(true, false)).toBe('inside');
    expect(resolveColorLineMode(false, true)).toBe('over');
    expect(resolveColorLineMode(true, true)).toBe('over');
    expect(colorLineModeToFlags('under')).toEqual({ stayInLines: false, paintOverLines: false });
    expect(colorLineModeToFlags('inside')).toEqual({ stayInLines: true, paintOverLines: false });
    expect(colorLineModeToFlags('over')).toEqual({ stayInLines: false, paintOverLines: true });

    // Local studioPrefs storage round-trip preserves mutual exclusivity
    const mem = new Map<string, string>();
    const fakeStorage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => {
        mem.set(k, v);
      },
      removeItem: (k: string) => {
        mem.delete(k);
      },
    };
    const prevStorage = (globalThis as unknown as { localStorage?: unknown }).localStorage;
    (globalThis as unknown as { localStorage: unknown }).localStorage = fakeStorage;
    try {
      const key = getStudioPrefsKey({
        id: 'paint-over-test-artwork',
        sheetId: 'shapes-circle',
        hasEdits: true,
      });
      writeStoredStudioToolState(key, overState);
      const restored = readStoredStudioToolState(key);
      expect(restored?.paintOverLines).toBe(true);
      expect(restored?.stayInLines).toBe(false);
      deleteStoredStudioToolState(key);
    } finally {
      (globalThis as unknown as { localStorage?: unknown }).localStorage = prevStorage;
    }

    // Per-stroke paintOverLines round-trips through compactArtworkForStorage / hydrateArtworkFromStorage
    const underStrokeOp = createStrokeOp({
      tool: StrokeTool.MARKER,
      color: '#2563EB',
      size: 0.25,
      opacity: 1,
      seed: 1,
      paintOverLines: false,
      points: [
        { x: 0.25, y: 0.3, pressure: 0.7, tilt: 0 },
        { x: 0.75, y: 0.3, pressure: 0.7, tilt: 0 },
      ],
    });
    const overStrokeOp = createStrokeOp({
      tool: StrokeTool.MARKER,
      color: '#E11D48',
      size: 0.25,
      opacity: 1,
      seed: 2,
      clipToRegion: true, // should normalize to false when paintOverLines=true
      paintOverLines: true,
      points: [
        { x: 0.25, y: 0.7, pressure: 0.7, tilt: 0 },
        { x: 0.75, y: 0.7, pressure: 0.7, tilt: 0 },
      ],
    });
    expect(overStrokeOp.action.case).toBe('stroke');
    if (overStrokeOp.action.case === 'stroke') {
      expect(overStrokeOp.action.value.paintOverLines).toBe(true);
      expect(overStrokeOp.action.value.clipToRegion).toBe(false);
    }

    const mixedArtwork = create(SavedArtworkSchema, {
      id: 'paint-over-mixed-test',
      sheetId: 'shapes-circle',
      sheetTitle: 'Circle',
      traceMode: false,
      operations: [underStrokeOp, overStrokeOp],
      cursor: 2,
      toolState: protoOff,
    });
    const hydratedMixed = hydrateArtworkFromStorage(compactArtworkForStorage(mixedArtwork));
    expect(hydratedMixed.operations[0].action.case === 'stroke' && hydratedMixed.operations[0].action.value.paintOverLines).toBe(false);
    expect(hydratedMixed.operations[1].action.case === 'stroke' && hydratedMixed.operations[1].action.value.paintOverLines).toBe(true);
    expect(computeThumbnailKey(mixedArtwork)).toContain(overStrokeOp.id);

    // Composite, eyedropper, undo/redo & SVG layer ordering with BOTH under-line and over-line strokes
    const w = 24;
    const h = 24;
    const createMiniCanvas = () => {
      const buf = new Uint8ClampedArray(w * h * 4);
      const canvas = {
        width: w,
        height: h,
        _buf: buf,
        getContext() {
          return ctx;
        },
      };
      const ctx = {
        globalCompositeOperation: 'source-over',
        globalAlpha: 1,
        fillStyle: '#000000',
        strokeStyle: '#000000',
        lineWidth: 1,
        lineCap: 'round',
        lineJoin: 'round',
        save() {},
        restore() {},
        beginPath() {},
        closePath() {},
        moveTo() {},
        lineTo() {},
        quadraticCurveTo() {},
        arc() {},
        fill() {},
        stroke() {},
        clearRect() {
          buf.fill(0);
        },
        fillRect(rx: number, ry: number, rw: number, rh: number) {
          const hex = String(this.fillStyle);
          const m = /^#?([0-9a-f]{6})$/i.exec(hex);
          const r = m ? parseInt(m[1].slice(0, 2), 16) : 0;
          const g = m ? parseInt(m[1].slice(2, 4), 16) : 0;
          const b = m ? parseInt(m[1].slice(4, 6), 16) : 0;
          const x0 = Math.max(0, Math.floor(rx));
          const y0 = Math.max(0, Math.floor(ry));
          const x1 = Math.min(w, Math.ceil(rx + rw));
          const y1 = Math.min(h, Math.ceil(ry + rh));
          for (let y = y0; y < y1; y++) {
            for (let x = x0; x < x1; x++) {
              const i = (y * w + x) * 4;
              buf[i] = r;
              buf[i + 1] = g;
              buf[i + 2] = b;
              buf[i + 3] = 255;
            }
          }
        },
        getImageData(sx = 0, sy = 0, sw = w, sh = h) {
          const out = new Uint8ClampedArray(sw * sh * 4);
          for (let py = 0; py < sh; py++) {
            for (let px = 0; px < sw; px++) {
              const s = ((sy + py) * w + (sx + px)) * 4;
              const d = (py * sw + px) * 4;
              out[d] = buf[s];
              out[d + 1] = buf[s + 1];
              out[d + 2] = buf[s + 2];
              out[d + 3] = buf[s + 3];
            }
          }
          return { width: sw, height: sh, data: out };
        },
        putImageData(img: { width: number; height: number; data: Uint8ClampedArray }, dx = 0, dy = 0) {
          for (let py = 0; py < img.height; py++) {
            const ty = dy + py;
            if (ty < 0 || ty >= h) continue;
            for (let px = 0; px < img.width; px++) {
              const tx = dx + px;
              if (tx < 0 || tx >= w) continue;
              const s = (py * img.width + px) * 4;
              const d = (ty * w + tx) * 4;
              buf[d] = img.data[s];
              buf[d + 1] = img.data[s + 1];
              buf[d + 2] = img.data[s + 2];
              buf[d + 3] = img.data[s + 3];
            }
          }
        },
        drawImage(src: { _buf?: Uint8ClampedArray }) {
          if (!src._buf) return;
          if (this.globalCompositeOperation === 'copy') {
            buf.set(src._buf);
            return;
          }
          if (this.globalCompositeOperation === 'destination-out') {
            for (let i = 0; i < buf.length; i += 4) {
              if (src._buf[i + 3] > 0) {
                buf[i] = 0;
                buf[i + 1] = 0;
                buf[i + 2] = 0;
                buf[i + 3] = 0;
              }
            }
            return;
          }
          for (let i = 0; i < buf.length; i += 4) {
            const a = src._buf[i + 3];
            if (a > 0) {
              buf[i] = src._buf[i];
              buf[i + 1] = src._buf[i + 1];
              buf[i + 2] = src._buf[i + 2];
              buf[i + 3] = a;
            }
          }
        },
      };
      return canvas;
    };

    const prevDoc = globalThis.document;
    const prevImageData = globalThis.ImageData;
    class MiniImageData {
      data: Uint8ClampedArray;
      width: number;
      height: number;
      constructor(data: Uint8ClampedArray, width: number, height: number) {
        this.data = data;
        this.width = width;
        this.height = height;
      }
    }
    (globalThis as unknown as { ImageData: unknown }).ImageData = MiniImageData;
    (globalThis as unknown as { document: unknown }).document = {
      createElement: () => createMiniCanvas(),
    };

    try {
      const lineOverlay = createMiniCanvas();
      // Black vertical outline band across x=[8..15], y=[2..22]
      for (let y = 2; y < 22; y++) {
        for (let x = 8; x < 16; x++) {
          const idx = (y * w + x) * 4;
          lineOverlay._buf[idx] = 0x18;
          lineOverlay._buf[idx + 1] = 0x18;
          lineOverlay._buf[idx + 2] = 0x1b;
          lineOverlay._buf[idx + 3] = 255;
        }
      }

      const lineArt = {
        width: w,
        height: h,
        lineOverlayCanvas: lineOverlay as unknown as HTMLCanvasElement,
        traceGuideCanvas: createMiniCanvas() as unknown as HTMLCanvasElement,
        boundaryMask: new Uint8Array(w * h),
      };

      const paint = createMiniCanvas();
      const scratch = createMiniCanvas();
      const overPaint = createMiniCanvas();
      const engine = new ArtworkEngine(
        lineArt,
        paint as unknown as HTMLCanvasElement,
        scratch as unknown as HTMLCanvasElement,
        overPaint as unknown as HTMLCanvasElement,
      );

      // Step 1: Under-line stroke (blue) across top half y=[4..10]
      scratch.getContext().fillStyle = '#2563EB';
      scratch.getContext().fillRect(4, 4, 16, 6);
      engine.commitLiveScratchStroke(StrokeTool.MARKER, 1, '#2563EB', false);

      // Step 2: Over-line stroke (red) across bottom half y=[14..20]
      scratch.getContext().fillStyle = '#E11D48';
      scratch.getContext().fillRect(4, 14, 16, 6);
      engine.commitLiveScratchStroke(StrokeTool.MARKER, 1, '#E11D48', true);

      // Step 3: Switch back to Under-line (green) across y=[14..20] — existing red Over stroke must stay on top!
      scratch.getContext().fillStyle = '#10B981';
      scratch.getContext().fillRect(4, 14, 16, 6);
      engine.commitLiveScratchStroke(StrokeTool.MARKER, 1, '#10B981', false);

      const exported = createMiniCanvas();
      engine.compositeForExport(exported.getContext() as unknown as CanvasRenderingContext2D, {
        traceMode: false,
      });

      const topLineIdx = (7 * w + 12) * 4;
      const bottomLineIdx = (17 * w + 12) * 4;
      // Top overlap (Under blue stroke): black outline stays on top of blue paint
      expect(Array.from(exported._buf.slice(topLineIdx, topLineIdx + 4))).toEqual([0x18, 0x18, 0x1b, 255]);
      // Bottom overlap (Over red stroke + later Under green stroke): red Over paint stays on top of black outline!
      expect(Array.from(exported._buf.slice(bottomLineIdx, bottomLineIdx + 4))).toEqual([0xe1, 0x1d, 0x48, 255]);
      // Eyedropper samples the visible Over color on top of Under paint
      expect(engine.sampleColorAt(6, 17)).toBe('#E11D48');
      expect(engine.sampleColorAt(6, 7)).toBe('#2563EB');

      // Step 4: Eraser clears BOTH under-line and over-line paint cleanly
      scratch.getContext().fillStyle = '#000000';
      scratch.getContext().fillRect(4, 14, 16, 6);
      engine.commitLiveScratchStroke(StrokeTool.ERASER, 1, '#FFFFFF', false);
      const afterErase = createMiniCanvas();
      engine.compositeForExport(afterErase.getContext() as unknown as CanvasRenderingContext2D, {
        traceMode: false,
      });
      // Black outline is revealed intact after erasing the Over red stroke
      expect(Array.from(afterErase._buf.slice(bottomLineIdx, bottomLineIdx + 4))).toEqual([0x18, 0x18, 0x1b, 255]);

      // Hydration restores both paintCanvas and overPaintCanvas
      const hydratedPaint = createMiniCanvas();
      const hydratedOver = createMiniCanvas();
      const engine2 = new ArtworkEngine(
        lineArt,
        hydratedPaint as unknown as HTMLCanvasElement,
        createMiniCanvas() as unknown as HTMLCanvasElement,
        hydratedOver as unknown as HTMLCanvasElement,
      );
      engine2.hydrateFromPaintSnapshot(
        paint as unknown as CanvasImageSource,
        2,
        [underStrokeOp, overStrokeOp],
        overPaint as unknown as CanvasImageSource,
      );
      expect(engine2.hasOverPaint).toBe(true);
      engine2.dispose();
      engine.dispose();

      // SVG export puts Under stroke (#2563EB) before outline (#18181B) and Over stroke (#E11D48) after outline
      const svgMixed = exportArtworkToSvg(lineArt, [underStrokeOp, overStrokeOp], 2, {
        traceMode: false,
      });
      const underPos = svgMixed.indexOf('#2563EB');
      const outlinePos = svgMixed.indexOf('#18181B');
      const overPos = svgMixed.indexOf('#E11D48');
      expect(underPos).toBeGreaterThan(-1);
      expect(outlinePos).toBeGreaterThan(underPos);
      expect(overPos).toBeGreaterThan(outlinePos);
    } finally {
      (globalThis as unknown as { document: unknown }).document = prevDoc;
      (globalThis as unknown as { ImageData: unknown }).ImageData = prevImageData;
    }
  });

  it('computes distinct geometric QuickShape dial acoustics and safely triggers QuickShape audio cues', () => {
    const slowFree = computeQuickShapeTickAcoustic(80, false);
    const fastFree = computeQuickShapeTickAcoustic(1100, false);
    const fastLocked = computeQuickShapeTickAcoustic(1100, true);

    expect(fastFree.toneFreq).toBeGreaterThan(slowFree.toneFreq);
    expect(fastFree.toneGain).toBeGreaterThan(slowFree.toneGain);
    expect(fastLocked.toneFreq).toBeGreaterThan(fastFree.toneFreq);
    expect(fastLocked.clickFreq).toBeGreaterThan(fastFree.clickFreq);
    expect(fastLocked.durationSec).toBeGreaterThan(0);

    // Ensure QuickShape audio helpers and all 6 distinct tool-select foley profiles work safely
    const instruments = ['fill', 'marker', 'pen', 'pencil', 'crayon', 'eraser'] as const;
    const distinctCharacters = new Set(instruments.map((id) => TOOL_SELECT_SOUND_PROFILES[id].character));
    expect(distinctCharacters.size).toBe(instruments.length);
    for (const id of instruments) {
      expect(TOOL_SELECT_SOUND_PROFILES[id].anchorFreqHz).toBeGreaterThan(0);
      expect(TOOL_SELECT_SOUND_PROFILES[id].durationMs).toBeGreaterThan(0);
    }

    expect(computeColorSelectPitchHz('#FFFFFF')).toBeGreaterThan(
      computeColorSelectPitchHz('#111111'),
    );
    expect(computeColorSelectPitchHz('invalid')).toBe(590);

    expect(() => {
      for (const id of instruments) {
        instrumentSound.playToolSelectSound(id);
      }
      instrumentSound.prime();
      instrumentSound.playColorSelectSound('#F25C54');
      instrumentSound.playPageFlipSound();
      instrumentSound.playBookOpenSound();
      instrumentSound.playQuickShapeSnapSound();
      instrumentSound.playQuickShapeConstraintSound(true);
      instrumentSound.playQuickShapeConstraintSound(false);
      instrumentSound.playQuickShapeAdjustTick(420, false);
      instrumentSound.playQuickShapeCommitSound();
    }).not.toThrow();
  });

  it('keeps Pages virtual grid scrollHeight invariant across scroll positions and bounds mounted cards', () => {
    const top = computeVirtualGridWindow({
      totalItems: 1166,
      containerWidth: 960,
      viewportHeight: 800,
      scrollTop: 0,
    });
    const mid = computeVirtualGridWindow({
      totalItems: 1166,
      containerWidth: 960,
      viewportHeight: 800,
      scrollTop: 14_500,
    });
    const bottom = computeVirtualGridWindow({
      totalItems: 1166,
      containerWidth: 960,
      viewportHeight: 800,
      scrollTop: 999_999,
    });

    expect(top.columns).toBe(5);
    expect(top.gap).toBe(12);
    expect(top.totalHeight).toBeGreaterThan(40_000);
    expect(mid.totalHeight).toBe(top.totalHeight);
    expect(bottom.totalHeight).toBe(top.totalHeight);

    expect(top.startRow).toBe(0);
    expect(top.offsetY).toBe(0);
    expect(top.endIndex - top.startIndex).toBeLessThan(80);
    expect(mid.startRow).toBeGreaterThan(0);
    expect(mid.offsetY).toBe(mid.startRow * mid.rowStride);
    expect(mid.endIndex - mid.startIndex).toBeLessThan(90);
    expect(bottom.endIndex).toBe(1166);
    expect(bottom.endRow).toBe(bottom.totalRows);

    const compact = computeVirtualGridWindow({
      totalItems: 1166,
      containerWidth: 366,
      viewportHeight: 700,
      scrollTop: 600,
      isCompact: true,
    });
    expect(compact.columns).toBe(2);
    expect(compact.gap).toBe(10);
    expect(compact.totalRows).toBe(Math.ceil(1166 / 2));

    const empty = computeVirtualGridWindow({
      totalItems: 0,
      containerWidth: 960,
      viewportHeight: 800,
      scrollTop: 200,
    });
    expect(empty.totalRows).toBe(0);
    expect(empty.totalHeight).toBe(0);
    expect(empty.startIndex).toBe(0);
    expect(empty.endIndex).toBe(0);
    expect(empty.offsetY).toBe(0);
  });

  it('recovers Web Audio cleanly after sleep/wake, WebKit interrupted state, and stalled audio clocks', async () => {
    const prevWindow = (globalThis as unknown as { window?: unknown }).window;
    const createdContexts: FakeAudioContext[] = [];

    const makeParam = () => ({
      value: 0,
      setValueAtTime() {},
      linearRampToValueAtTime() {},
      exponentialRampToValueAtTime() {},
      setTargetAtTime() {},
      cancelScheduledValues() {},
    });

    class FakeAudioContext {
      state: string = 'running';
      sampleRate = 48000;
      currentTime = 1.0;
      destination = {};
      closed = false;
      resumeCalls = 0;
      oscillatorStarts = 0;
      private listeners = new Map<string, Set<() => void>>();

      constructor() {
        createdContexts.push(this);
      }

      addEventListener(type: string, cb: () => void) {
        let set = this.listeners.get(type);
        if (!set) {
          set = new Set();
          this.listeners.set(type, set);
        }
        set.add(cb);
      }

      removeEventListener(type: string, cb: () => void) {
        this.listeners.get(type)?.delete(cb);
      }

      emitStateChange(nextState: string) {
        this.state = nextState;
        for (const cb of this.listeners.get('statechange') ?? []) {
          cb();
        }
      }

      createBiquadFilter() {
        return { type: 'lowpass', frequency: makeParam(), Q: makeParam(), connect() {} };
      }

      createGain() {
        return { gain: makeParam(), connect() {}, disconnect() {} };
      }

      createDynamicsCompressor() {
        return {
          threshold: makeParam(),
          knee: makeParam(),
          ratio: makeParam(),
          attack: makeParam(),
          release: makeParam(),
          connect() {},
        };
      }

      createBuffer(_channels: number, length: number) {
        const data = new Float32Array(length);
        return { duration: length / this.sampleRate, getChannelData: () => data };
      }

      createOscillator() {
        return {
          type: 'sine',
          frequency: makeParam(),
          connect() {},
          start: () => {
            this.oscillatorStarts += 1;
          },
          stop() {},
        };
      }

      createBufferSource() {
        return {
          buffer: null,
          loop: false,
          playbackRate: makeParam(),
          connect() {},
          disconnect() {},
          start() {},
          stop() {},
        };
      }

      resume() {
        this.resumeCalls += 1;
        if (this.state === 'suspended') {
          this.state = 'running';
        }
        return Promise.resolve();
      }

      close() {
        this.closed = true;
        this.state = 'closed';
        return Promise.resolve();
      }
    }

    const listeners = new Map<string, Set<(e: unknown) => void>>();
    const fakeWindow = {
      AudioContext: FakeAudioContext,
      addEventListener: (type: string, cb: (e: unknown) => void) => {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(cb);
      },
      removeEventListener: (type: string, cb: (e: unknown) => void) => {
        listeners.get(type)?.delete(cb);
      },
    };

    (globalThis as unknown as { window: unknown }).window = fakeWindow;
    try {
      const engine = new InstrumentSoundEngine();
      engine.setEnabled(true);
      expect(createdContexts).toHaveLength(1);
      const firstCtx = createdContexts[0];
      engine.playQuickShapeSnapSound();
      expect(firstCtx.oscillatorStarts).toBeGreaterThan(0);

      // 1. Sleep / background tears down context; next cue after wake builds a fresh context
      engine.handleAppBackgrounded();
      expect(firstCtx.closed).toBe(true);
      engine.handleAppResumed();
      engine.playQuickShapeSnapSound();
      expect(createdContexts).toHaveLength(2);
      const secondCtx = createdContexts[1];
      expect(secondCtx.oscillatorStarts).toBeGreaterThan(0);

      // 2. WebKit 'interrupted' state (e.g. Siri / alarm / lock screen) triggers fresh context rebuild
      secondCtx.emitStateChange('interrupted');
      engine.playQuickShapeSnapSound();
      expect(createdContexts).toHaveLength(3);
      expect(secondCtx.closed).toBe(true);
      const thirdCtx = createdContexts[2];
      expect(thirdCtx.oscillatorStarts).toBeGreaterThan(0);

      // 3. Zombie 'running' context with frozen currentTime (>350ms wall time) self-heals
      await new Promise((r) => setTimeout(r, 380));
      // thirdCtx.currentTime stayed stuck at 1.0 -> should rebuild automatically
      engine.playQuickShapeSnapSound();
      expect(createdContexts).toHaveLength(4);
      expect(thirdCtx.closed).toBe(true);
      expect(createdContexts[3].oscillatorStarts).toBeGreaterThan(0);

      engine.resetContext();
    } finally {
      (globalThis as unknown as { window: unknown }).window = prevWindow;
    }
  });

  it('reopens renderCache IndexedDB cleanly after iOS/Safari closes the connection during sleep', async () => {
    const prevIdb = (globalThis as unknown as { indexedDB?: unknown }).indexedDB;
    const storeMap = new Map<string, unknown>();
    let openCount = 0;
    const openedDbs: Array<{
      closed: boolean;
      failNextTransaction: boolean;
      onclose: (() => void) | null;
      onabort: (() => void) | null;
      onversionchange: (() => void) | null;
      close: () => void;
      transaction: (storeName: string, mode: string) => unknown;
    }> = [];

    const makeFakeDb = () => {
      const db = {
        closed: false,
        failNextTransaction: false,
        onclose: null as (() => void) | null,
        onabort: null as (() => void) | null,
        onversionchange: null as (() => void) | null,
        objectStoreNames: { contains: () => true },
        close() {
          this.closed = true;
        },
        transaction(_storeName: string, _mode: string) {
          if (this.closed || this.failNextTransaction) {
            throw new DOMException('Connection to IndexedDB server lost', 'InvalidStateError');
          }
          const tx = {
            error: null as Error | null,
            oncomplete: null as (() => void) | null,
            onerror: null as (() => void) | null,
            onabort: null as (() => void) | null,
            objectStore: () => ({
              put: (rec: { artworkId: string }) => {
                storeMap.set(rec.artworkId, rec);
                queueMicrotask(() => tx.oncomplete?.());
              },
              get: (key: string) => {
                const req = {
                  result: storeMap.get(key),
                  error: null as Error | null,
                  onsuccess: null as (() => void) | null,
                  onerror: null as (() => void) | null,
                };
                queueMicrotask(() => req.onsuccess?.());
                return req;
              },
              count: () => {
                const req = {
                  result: storeMap.size,
                  onsuccess: null as (() => void) | null,
                };
                queueMicrotask(() => {
                  req.onsuccess?.();
                  tx.oncomplete?.();
                });
                return req;
              },
              index: () => ({
                openCursor: () => {
                  const req = {
                    result: null,
                    onsuccess: null as (() => void) | null,
                  };
                  queueMicrotask(() => req.onsuccess?.());
                  return req;
                },
              }),
            }),
          };
          return tx;
        },
      };
      openedDbs.push(db);
      return db;
    };

    const fakeIdb = {
      open: () => {
        openCount += 1;
        const db = makeFakeDb();
        const req = {
          result: db,
          error: null as Error | null,
          onupgradeneeded: null as (() => void) | null,
          onsuccess: null as (() => void) | null,
          onerror: null as (() => void) | null,
          onblocked: null as (() => void) | null,
        };
        queueMicrotask(() => req.onsuccess?.());
        return req;
      },
    };

    (globalThis as unknown as { indexedDB: unknown }).indexedDB = fakeIdb;
    clearRenderCacheMemoryForTests();
    resetRenderCacheDb();
    try {
      const pngBlob = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' });
      await writePaintSnapshot({
        artworkId: 'sleep-art-1',
        fingerprint: 'fp-1',
        cursor: 4,
        width: 100,
        height: 100,
        pngBlob,
        updatedAtMs: Date.now(),
      });
      expect(openCount).toBe(1);
      // Verify Uint8Array bytes (not raw Blob) are persisted for WKWebView IDB reliability
      const storedRaw = storeMap.get('sleep-art-1') as { pngBytes?: unknown; pngBlob?: unknown };
      expect(storedRaw.pngBytes).toBeInstanceOf(Uint8Array);
      expect(storedRaw.pngBlob).toBeUndefined();

      // 0. Recently opened drawings hit in-memory LRU without even touching IndexedDB
      openedDbs[0].failNextTransaction = true;
      const fromMemory = await readPaintSnapshot('sleep-art-1', 'fp-1');
      expect(fromMemory?.pngBlob.size).toBe(4);
      expect(openCount).toBe(1);
      openedDbs[0].failNextTransaction = false;

      // 1. Simulate cold start + iOS/Safari firing db.onclose during sleep -> next read reopens cleanly
      clearRenderCacheMemoryForTests();
      openedDbs[0].closed = true;
      openedDbs[0].onclose?.();
      const afterOnClose = await readPaintSnapshot('sleep-art-1', 'fp-1');
      expect(afterOnClose?.pngBlob.size).toBe(4);
      expect(openCount).toBe(2);

      // 2. Simulate cold start + silent connection death without onclose (InvalidStateError on transaction)
      clearRenderCacheMemoryForTests();
      openedDbs[1].failNextTransaction = true;
      const afterSilentDeath = await readPaintSnapshot('sleep-art-1', 'fp-1');
      expect(afterSilentDeath?.pngBlob.size).toBe(4);
      expect(openCount).toBe(3);
    } finally {
      clearRenderCacheMemoryForTests();
      resetRenderCacheDb();
      (globalThis as unknown as { indexedDB: unknown }).indexedDB = prevIdb;
    }
  });

  it('routes /beta and /install to the beta landing view with store badges and platform detection', () => {
    expect(parseAppRoute('/beta')).toEqual({ view: 'beta' });
    expect(parseAppRoute('/beta/')).toEqual({ view: 'beta' });
    expect(parseAppRoute('/install')).toEqual({ view: 'beta' });
    expect(parseAppRoute('/install/')).toEqual({ view: 'beta' });
    expect(formatAppRouteUrl({ view: 'beta' })).toBe('/beta');

    expect(
      detectVisitorMobilePlatform(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)',
        'iPhone',
        5,
      ),
    ).toBe('ios');
    expect(
      detectVisitorMobilePlatform(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15',
        'MacIntel',
        5,
      ),
    ).toBe('ios');
    expect(
      detectVisitorMobilePlatform(
        'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36',
        'Linux armv8l',
        5,
      ),
    ).toBe('android');
    expect(
      detectVisitorMobilePlatform(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
        'MacIntel',
        0,
      ),
    ).toBe('desktop');

    const html = renderToStaticMarkup(
      React.createElement(BetaInstallView, {
        onOpenAbout: () => {},
        onClose: () => {},
      }),
    );
    expect(html).toContain(IOS_BETA_URL);
    expect(html).toContain(ANDROID_BETA_URL);
    expect(html).toContain('App Store');
    expect(html).toContain('Google Play');
    expect(html).toContain('store-beta-tag');
    expect(html).toContain('/beta-preview-light.webp');
    expect(html).toContain('/beta-preview-dark.webp');
  });

  it('unifies line-art cache keys across callers and keeps catalog fingerprints stable after SVG backfill', () => {
    const catalogBefore = resolveLineArtCacheSpec({
      sheetId: 'shapes-octagon',
      sheetSvgUrl: '/sheets/shapes-octagon.svg',
    });
    const catalogAfterBackfill = resolveLineArtCacheSpec({
      sheetId: 'shapes-octagon',
      sheetSvgUrl: '/sheets/shapes-octagon.svg',
      customSheetSvg: '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="40"/></svg>',
    });
    expect(catalogBefore.cacheKey).toBe('sheet:shapes-octagon');
    expect(catalogAfterBackfill.cacheKey).toBe('sheet:shapes-octagon');
    expect(computeLineArtSourceFingerprint(catalogBefore.source)).toBe(
      computeLineArtSourceFingerprint(catalogAfterBackfill.source),
    );

    const customSpecA = resolveLineArtCacheSpec({
      sheetId: 'custom-1',
      customSheetSvg: '<svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg>',
    });
    const customSpecB = resolveLineArtCacheSpec({
      sheetId: 'custom-2',
      sheetInlineSvg: '<svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg>',
    });
    expect(customSpecA.cacheKey).toBe(customSpecB.cacheKey);
    expect(customSpecA.cacheKey.startsWith('custom:')).toBe(true);

    const blankSpec = resolveLineArtCacheSpec({ sheetId: BLANK_SHEET_ID });
    expect(blankSpec.isBlankPage).toBe(true);
    expect(blankSpec.cacheKey).toBe('sheet:blank');
  });

  it('prevents in-flight paint snapshot writes from resurrecting deleted snapshots and serializes per-artwork PNG locks', async () => {
    const prevIdb = (globalThis as unknown as { indexedDB?: unknown }).indexedDB;
    const storeMap = new Map<string, unknown>();

    const makeFakeDb = () => ({
      objectStoreNames: { contains: () => true },
      createObjectStore: () => ({ createIndex: () => {} }),
      close: () => {},
      transaction: () => {
        const tx: {
          oncomplete: (() => void) | null;
          onerror: (() => void) | null;
          onabort: (() => void) | null;
          objectStore: () => unknown;
        } = {
          oncomplete: null,
          onerror: null,
          onabort: null,
          objectStore: () => ({
            get: (key: string) => {
              const req: { result: unknown; onsuccess: (() => void) | null } = {
                result: undefined,
                onsuccess: null,
              };
              queueMicrotask(() => {
                req.result = storeMap.get(key);
                req.onsuccess?.();
              });
              return req;
            },
            put: (val: { artworkId: string }) => {
              storeMap.set(val.artworkId, val);
              queueMicrotask(() => tx.oncomplete?.());
            },
            delete: (key: string) => {
              storeMap.delete(key);
              queueMicrotask(() => tx.oncomplete?.());
            },
            count: () => {
              const req: { result: number; onsuccess: (() => void) | null } = {
                result: storeMap.size,
                onsuccess: null,
              };
              queueMicrotask(() => {
                req.onsuccess?.();
                tx.oncomplete?.();
              });
              return req;
            },
          }),
        };
        return tx;
      },
    });

    (globalThis as unknown as { indexedDB: unknown }).indexedDB = {
      open: () => {
        const req: { result: unknown; onsuccess: (() => void) | null } = {
          result: makeFakeDb(),
          onsuccess: null,
        };
        queueMicrotask(() => req.onsuccess?.());
        return req;
      },
    };

    try {
      resetRenderCacheDb();
      clearRenderCacheMemoryForTests();

      // Simulate a slow blob.arrayBuffer() whose write gets superseded by deletePaintSnapshot
      let resolveSlowBuf!: (buf: ArrayBuffer) => void;
      const slowBlob = {
        size: 4,
        arrayBuffer: () =>
          new Promise<ArrayBuffer>((resolve) => {
            resolveSlowBuf = resolve;
          }),
      } as unknown as Blob;

      const staleWrite = writePaintSnapshot({
        artworkId: 'race-art-1',
        fingerprint: 'fp-stale',
        width: 100,
        height: 100,
        cursor: 10,
        pngBlob: slowBlob,
        updatedAtMs: Date.now(),
      });
      await deletePaintSnapshot('race-art-1');
      resolveSlowBuf(new Uint8Array([1, 2, 3, 4]).buffer);
      await staleWrite;

      expect(storeMap.has('race-art-1')).toBe(false);
      expect(await readPaintSnapshot('race-art-1', 'fp-stale')).toBeNull();

      // Verify per-artwork PNG lock runs same-ID operations strictly in order
      const events: string[] = [];
      let releaseFirst!: () => void;
      let markFirstStarted!: () => void;
      const firstStarted = new Promise<void>((resolve) => {
        markFirstStarted = resolve;
      });
      const first = withArtworkPngLock('art-lock-1', async () => {
        events.push('start-1');
        markFirstStarted();
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
        events.push('end-1');
      });
      const second = withArtworkPngLock('art-lock-1', async () => {
        events.push('start-2');
        events.push('end-2');
      });
      await firstStarted;
      await Promise.resolve();
      expect(events).toEqual(['start-1']);
      releaseFirst();
      await Promise.all([first, second]);
      expect(events).toEqual(['start-1', 'end-1', 'start-2', 'end-2']);

      const epochBefore = getArtworkDeleteEpoch('art-lock-1');
      expect(bumpArtworkDeleteEpoch('art-lock-1')).toBe(epochBefore + 1);
      expect(getArtworkDeleteEpoch('art-lock-1')).toBe(epochBefore + 1);
    } finally {
      clearRenderCacheMemoryForTests();
      resetRenderCacheDb();
      (globalThis as unknown as { indexedDB: unknown }).indexedDB = prevIdb;
    }
  });

  it('renders Re-render from scratch debug action in CanvasInfoDetails', () => {
    const emptyArt = createNewArtwork({ sheetId: 'shapes-octagon', sheetTitle: 'Octagon' });
    const emptyHtml = renderToStaticMarkup(
      React.createElement(CanvasInfoDetails, {
        artwork: emptyArt,
        isBlankPage: false,
        expanded: true,
        onToggleExpanded: () => {},
        onRegenerateCanvas: () => {},
      }),
    );
    expect(emptyHtml).toContain('Re-render from scratch');
    expect(emptyHtml).toContain('disabled=""');

    const withStroke = create(SavedArtworkSchema, {
      ...emptyArt,
      operations: [
        createStrokeOp({
          tool: StrokeTool.PEN,
          color: '#111111',
          opacity: 1,
          size: 0.02,
          seed: 1,
          points: [
            { x: 0.2, y: 0.2, pressure: 0.5, tilt: 0 },
            { x: 0.5, y: 0.5, pressure: 0.5, tilt: 0 },
          ],
        }),
      ],
      cursor: 1,
    });
    const activeHtml = renderToStaticMarkup(
      React.createElement(CanvasInfoDetails, {
        artwork: withStroke,
        isBlankPage: false,
        expanded: true,
        onToggleExpanded: () => {},
        onRegenerateCanvas: () => {},
      }),
    );
    expect(activeHtml).toContain('Re-render from scratch');
    expect(activeHtml).not.toContain('disabled=""');
  });

  it('preserves live blob URLs across OPFS + IDB fallback listings and matches OPFS lastModified on write', async () => {
    const prevNav = (globalThis as unknown as { navigator?: unknown }).navigator;
    const prevIdb = (globalThis as unknown as { indexedDB?: unknown }).indexedDB;
    const prevFsHandle = (globalThis as unknown as { FileSystemFileHandle?: unknown })
      .FileSystemFileHandle;
    const prevCreateObjectUrl = URL.createObjectURL;
    const prevRevokeObjectUrl = URL.revokeObjectURL;

    const opfsFiles = new Map<string, { bytes: Uint8Array; lastModified: number }>();
    const idbRecords = new Map<
      string,
      { filename: string; artworkId: string; byteSize: number; modifiedAtMs: number; pngBytes: Uint8Array }
    >();
    let nextBlobSeq = 1;
    const liveBlobUrls = new Set<string>();
    const revokedBlobUrls: string[] = [];

    const makeOpfsFileHandle = (name: string) => ({
      kind: 'file' as const,
      name,
      async getFile() {
        const rec = opfsFiles.get(name);
        if (!rec) throw new DOMException('Not found', 'NotFoundError');
        const copy = new Uint8Array(rec.bytes.byteLength);
        copy.set(rec.bytes);
        return {
          size: copy.byteLength,
          lastModified: rec.lastModified,
          async arrayBuffer() {
            return copy.buffer;
          },
          slice(start?: number, end?: number) {
            const sub = copy.slice(start, end);
            return new Blob([sub]);
          },
        };
      },
      async createWritable() {
        let written = new Uint8Array(0);
        return {
          async write(data: Uint8Array) {
            written = new Uint8Array(data.byteLength);
            written.set(data);
          },
          async close() {
            // Simulate a distinct filesystem mtime different from Date.now()
            opfsFiles.set(name, { bytes: written, lastModified: 1700000123456 });
          },
        };
      },
    });

    const fakeArtworksDir = {
      async getFileHandle(name: string, opts?: { create?: boolean }) {
        if (!opfsFiles.has(name) && !opts?.create) {
          throw new DOMException('Not found', 'NotFoundError');
        }
        return makeOpfsFileHandle(name);
      },
      async removeEntry(name: string) {
        if (!opfsFiles.delete(name)) {
          throw new DOMException('Not found', 'NotFoundError');
        }
      },
      async *values() {
        for (const name of opfsFiles.keys()) {
          yield makeOpfsFileHandle(name);
        }
      },
    };

    const fakeRootDir = {
      async getDirectoryHandle() {
        return fakeArtworksDir;
      },
    };

    const makeFakeIdb = () => ({
      objectStoreNames: { contains: () => true },
      createObjectStore: () => ({ createIndex: () => {} }),
      close: () => {},
      transaction: () => {
        const tx: {
          oncomplete: (() => void) | null;
          onerror: (() => void) | null;
          objectStore: () => unknown;
        } = {
          oncomplete: null,
          onerror: null,
          objectStore: () => ({
            getAll: () => {
              const req: { result: unknown; onsuccess: (() => void) | null } = {
                result: undefined,
                onsuccess: null,
              };
              queueMicrotask(() => {
                req.result = Array.from(idbRecords.values());
                req.onsuccess?.();
              });
              return req;
            },
            delete: (filename: string) => {
              idbRecords.delete(filename);
              queueMicrotask(() => tx.oncomplete?.());
            },
          }),
        };
        return tx;
      },
    });

    const minimalPng = new Uint8Array([
      137, 80, 78, 71, 13, 10, 26, 10,
      0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0, 144, 119, 83, 222,
      0, 0, 0, 12, 73, 68, 65, 84, 8, 215, 99, 248, 207, 192, 0, 0, 3, 1, 1, 0, 24, 221, 141, 176,
      0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
    ]);

    try {
      resetPngStoreCachesForTests();
      URL.createObjectURL = () => {
        const url = `blob:test://png-${nextBlobSeq++}`;
        liveBlobUrls.add(url);
        return url;
      };
      URL.revokeObjectURL = (url: string) => {
        liveBlobUrls.delete(url);
        revokedBlobUrls.push(url);
      };
      (globalThis as unknown as { FileSystemFileHandle?: unknown }).FileSystemFileHandle =
        class FakeFileSystemFileHandle {
          createWritable() {}
        };
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: {
          storage: {
            getDirectory: async () => fakeRootDir,
          },
        },
      });
      (globalThis as unknown as { indexedDB: unknown }).indexedDB = {
        open: () => {
          const req: { result: unknown; onsuccess: (() => void) | null } = {
            result: makeFakeIdb(),
            onsuccess: null,
          };
          queueMicrotask(() => req.onsuccess?.());
          return req;
        },
      };

      // 1. Write to OPFS: must stamp actual file.lastModified (1700000123456) and reuse its blob URL on list
      const artOpfs = createNewArtwork({ sheetId: 'fox', sheetTitle: 'OPFS Fox' });
      const opfsPngBytes = await embedArtworkInPng(minimalPng, artOpfs);
      const written = await writeStoredPngArtwork(artOpfs, opfsPngBytes);
      expect(written.modifiedAtMs).toBe(1700000123456);
      expect(written.previewUrl).toBeTruthy();

      // 2. Listing OPFS while IDB fallback is empty must NOT revoke the OPFS blob URL
      const listed1 = await listStoredPngArtworks();
      expect(listed1).toHaveLength(1);
      expect(listed1[0].previewUrl).toBe(written.previewUrl);
      expect(liveBlobUrls.has(written.previewUrl!)).toBe(true);
      expect(revokedBlobUrls).toEqual([]);

      // 3. Merging an IDB fallback PNG alongside OPFS keeps BOTH tiers' blob URLs alive
      const artIdb = createNewArtwork({ sheetId: 'owl', sheetTitle: 'IDB Owl' });
      const idbPngBytes = await embedArtworkInPng(minimalPng, artIdb);
      idbRecords.set('idb-owl.png', {
        filename: 'idb-owl.png',
        artworkId: artIdb.id,
        byteSize: idbPngBytes.byteLength,
        modifiedAtMs: 1700000999000,
        pngBytes: idbPngBytes,
      });
      const listed2 = await listStoredPngArtworks();
      expect(listed2).toHaveLength(2);
      const opfsEntry = listed2.find((e) => e.artwork.id === artOpfs.id);
      const idbEntry = listed2.find((e) => e.artwork.id === artIdb.id);
      expect(opfsEntry?.previewUrl).toBe(written.previewUrl);
      expect(idbEntry?.previewUrl).toBeTruthy();
      expect(liveBlobUrls.has(opfsEntry!.previewUrl!)).toBe(true);
      expect(liveBlobUrls.has(idbEntry!.previewUrl!)).toBe(true);
      expect(revokedBlobUrls).toEqual([]);

      // 4. Removing the OPFS file and re-listing revokes ONLY the removed file's blob URL
      opfsFiles.delete(written.filename);
      const listed3 = await listStoredPngArtworks();
      expect(listed3).toHaveLength(1);
      expect(listed3[0].artwork.id).toBe(artIdb.id);
      expect(revokedBlobUrls).toEqual([written.previewUrl!]);
      expect(liveBlobUrls.has(idbEntry!.previewUrl!)).toBe(true);
    } finally {
      resetPngStoreCachesForTests();
      URL.createObjectURL = prevCreateObjectUrl;
      URL.revokeObjectURL = prevRevokeObjectUrl;
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: prevNav,
      });
      (globalThis as unknown as { FileSystemFileHandle?: unknown }).FileSystemFileHandle =
        prevFsHandle;
      (globalThis as unknown as { indexedDB: unknown }).indexedDB = prevIdb;
    }
  });

  it('sorts My Book drawings by Last Opened (default) or Last Modified', async () => {
    clearArtworkOpenedRecordsForTests();
    try {
      const olderModified = create(SavedArtworkSchema, {
        ...createNewArtwork({ sheetId: 'fox', sheetTitle: 'Fox' }),
        id: 'art-older-mod',
        createdAtMs: 1_000n,
        updatedAtMs: 2_000n,
        metadata: undefined,
      });
      const newerModified = create(SavedArtworkSchema, {
        ...createNewArtwork({ sheetId: 'owl', sheetTitle: 'Owl' }),
        id: 'art-newer-mod',
        createdAtMs: 1_000n,
        updatedAtMs: 5_000n,
        metadata: undefined,
      });
      const metaOpened = stampArtworkRead(
        create(SavedArtworkSchema, {
          ...createNewArtwork({ sheetId: 'cat', sheetTitle: 'Cat' }),
          id: 'art-meta-read',
          createdAtMs: 1_000n,
          updatedAtMs: 3_000n,
          metadata: undefined,
        }),
        { nowMs: 7_000 },
      );

      const items = [
        { artwork: olderModified, byteSize: 100 },
        { artwork: newerModified, byteSize: 100 },
        { artwork: metaOpened, byteSize: 100 },
      ];

      // Without local open records, Last Opened falls back to metadata.lastReadAtMs -> updatedAtMs
      expect(sortSavedArtworks(items).map((i) => i.artwork.id)).toEqual([
        'art-meta-read',
        'art-newer-mod',
        'art-older-mod',
      ]);

      // Opening the oldest drawing puts it first under Last Opened without changing Last Modified
      recordArtworkOpened('art-older-mod', 10_000);
      expect(sortSavedArtworks(items, 'opened').map((i) => i.artwork.id)).toEqual([
        'art-older-mod',
        'art-meta-read',
        'art-newer-mod',
      ]);
      expect(sortSavedArtworks(items, 'modified').map((i) => i.artwork.id)).toEqual([
        'art-newer-mod',
        'art-meta-read',
        'art-older-mod',
      ]);

      // Deleting an opened record falls back cleanly to its persisted timestamps
      deleteArtworkOpenedRecord('art-older-mod');
      expect(sortSavedArtworks(items, 'opened').map((i) => i.artwork.id)).toEqual([
        'art-meta-read',
        'art-newer-mod',
        'art-older-mod',
      ]);

      // Deleting the #1 item under Last Opened shifts the #2 item into #1 (not the most recently modified item)
      recordArtworkOpened('art-older-mod', 10_000);
      const afterDeletingFirst = items.filter((i) => i.artwork.id !== 'art-older-mod');
      expect(sortSavedArtworks(afterDeletingFirst, 'opened')[0]?.artwork.id).toBe('art-meta-read');
      expect(sortSavedArtworks(afterDeletingFirst, 'modified')[0]?.artwork.id).toBe('art-newer-mod');
      const fs = await import('node:fs');
      const path = await import('node:path');
      const appSource = fs.readFileSync(path.resolve(__dirname, '../../App.tsx'), 'utf8');
      expect(appSource).toContain('sortSavedArtworks(remaining, fallbackSort)');
      expect(appSource).toContain('applyRestoredSavedArtwork(fallback, { markOpened: !galleryOpenRef.current })');

      // Mixed shuffles saved artworks deterministically per seed and changes order on a new seed
      const manySaved = Array.from({ length: 12 }, (_, idx) => ({
        artwork: create(SavedArtworkSchema, {
          id: `art-mix-${idx}`,
          sheetId: 's',
          createdAtMs: BigInt(1000 + idx),
          updatedAtMs: BigInt(1000 + idx),
        }),
        byteSize: 100,
      }));
      const mixA = sortSavedArtworks(manySaved, 'mixed', 111).map((i) => i.artwork.id);
      const mixB = sortSavedArtworks(manySaved, 'mixed', 222).map((i) => i.artwork.id);
      expect(mixA).not.toEqual(manySaved.map((i) => i.artwork.id));
      expect(mixA).not.toEqual(mixB);
      expect([...mixA].sort()).toEqual([...manySaved.map((i) => i.artwork.id)].sort());
    } finally {
      clearArtworkOpenedRecordsForTests();
    }
  });

  it('routes /guide and /help to the visual guide, embeds credits in About, and links Guide in the overflow menu', async () => {
    expect(parseAppRoute('/guide')).toEqual({ view: 'guide' });
    expect(parseAppRoute('/guide/')).toEqual({ view: 'guide' });
    expect(parseAppRoute('/help')).toEqual({ view: 'guide' });
    expect(parseAppRoute('/help/')).toEqual({ view: 'guide' });
    expect(formatAppRouteUrl({ view: 'guide' })).toBe('/guide');

    const guideHtml = renderToStaticMarkup(
      React.createElement(GuideView, {
        onOpenAbout: () => {},
        onOpenBeta: () => {},
        onClose: () => {},
      }),
    );
    expect(guideHtml).toContain('id="guide-pages"');
    expect(guideHtml).toContain('id="guide-tools"');
    expect(guideHtml).toContain('id="guide-colors"');
    expect(guideHtml).toContain('id="guide-modes"');
    expect(guideHtml).toContain('id="guide-quickshape"');
    for (const shape of ['Line', 'Arc', 'Circle', 'Oval', 'Square', 'Rectangle', 'Triangle']) {
      expect(guideHtml).toContain(`<strong>${shape}</strong>`);
    }
    expect(guideHtml).toContain('id="guide-gestures"');
    expect(guideHtml).toContain('id="guide-replay"');
    expect(guideHtml).toContain('id="guide-import"');
    expect(guideHtml).toContain('Pause animation');

    // Verify every guide screenshot and animated WebP (plus static reduced-motion posters) exists on disk
    const fs = await import('node:fs');
    const path = await import('node:path');
    const guideDir = path.resolve(process.cwd(), 'public', 'guide');
    const referencedAssets = Array.from(guideHtml.matchAll(/src="\/guide\/([^"]+\.webp)"/g)).map(
      (m) => m[1],
    );
    expect(referencedAssets.length).toBeGreaterThanOrEqual(11);
    for (const file of referencedAssets) {
      expect(fs.existsSync(path.join(guideDir, file)), `missing public/guide/${file}`).toBe(true);
    }
    for (const animated of [
      'dock-move',
      'color-eyedropper',
      'modes-demo',
      'quickshape-demo',
      'gestures-undo',
      'replay-demo',
    ]) {
      expect(fs.existsSync(path.join(guideDir, `${animated}.webp`))).toBe(true);
      expect(fs.existsSync(path.join(guideDir, `${animated}-static.webp`))).toBe(true);
    }

    // Verify Sheet Credits & Licenses live inside AboutView alongside a link to the Visual Guide
    const aboutHtml = renderToStaticMarkup(
      React.createElement(AboutView, {
        initialSection: 'credits',
        onOpenGuide: () => {},
        onClose: () => {},
      }),
    );
    expect(aboutHtml).toContain('id="about-credits"');
    expect(aboutHtml).toContain('Sheet Credits &amp; Licenses');
    expect(aboutHtml).toContain('Color Me Something Originals');
    expect(aboutHtml).toContain('Pastelki Assets');
    expect(aboutHtml).toContain('Nintendo, Creatures Inc., and GAME FREAK inc.');
    expect(aboutHtml).toContain('not affiliated with or endorsed by them');
    expect(aboutHtml).toContain('Visual Guide');

    // Verify the overflow menu footer links Guide next to About instead of Credits
    const menuHtml = renderToStaticMarkup(
      React.createElement(AppOverflowMenu, {
        saveButtonBindProps: {},
        totalSteps: 4,
        isReplaying: false,
        savingTemplate: false,
        pencilOnly: false,
        soundEnabled: true,
        canDeletePage: false,
        onPrint: () => {},
        onImportImage: () => {},
        onNewBlankPage: () => {},
        onToggleReplay: () => {},
        onSaveAsTemplate: () => {},
        onTogglePencilOnly: () => {},
        onToggleSound: () => {},
        onOpenSettings: () => {},
        onOpenAbout: () => {},
        onOpenGuide: () => {},
        onClearPage: () => {},
        onDeletePage: () => {},
      }),
    );
    expect(menuHtml).toContain('>Settings<');
    expect(menuHtml).toContain('>Guide<');
    expect(menuHtml).toContain('>About<');
    expect(menuHtml).not.toContain('>Credits<');
  });

  it('sorts Pages by Recently Added (default), Mixed (shuffled), or Recently Used', async () => {
    const {
      normalizeSheetSortMode,
      recordSheetUsage,
      sortColoringSheets,
    } = await import('../sheetOrder');

    expect(normalizeSheetSortMode(undefined)).toBe('recent');
    expect(normalizeSheetSortMode('unknown')).toBe('recent');
    expect(normalizeSheetSortMode('mixed')).toBe('mixed');
    expect(normalizeSheetSortMode('used')).toBe('used');

    const makeSheet = (
      id: string,
      opts: { addedAt?: string; category?: string; sourceName?: string } = {},
    ): import('../../types/sheets').ColoringSheet => ({
      id,
      title: id,
      category: opts.category ?? 'animals',
      difficulty: 'easy',
      svgUrl: `/sheets/${id}.svg`,
      addedAt: opts.addedAt,
      sourceName: opts.sourceName ?? 'Color Me Something',
      author: 'Color Me Something',
      license: 'CC0-1.0',
      licenseUrl: '',
      sourceUrl: '',
      adapted: false,
    });

    const sample = [
      makeSheet('undated-1'),
      makeSheet('old-1', { addedAt: '2026-12-08', sourceName: 'Source A' }),
      makeSheet('new-a1', { addedAt: '2026-12-11', sourceName: 'Source A', category: 'animals' }),
      makeSheet('new-a2', { addedAt: '2026-12-11', sourceName: 'Source A', category: 'animals' }),
      makeSheet('new-b1', { addedAt: '2026-12-11', sourceName: 'Source B', category: 'nature' }),
      makeSheet('undated-2'),
    ];

    // Recently Added puts 2026-12-11 first (interleaving sources on the same day), then 2026-12-08, then undated
    const recentOrder = sortColoringSheets(sample, 'recent').map((s) => s.id);
    expect(recentOrder).toEqual(['new-a1', 'new-b1', 'new-a2', 'old-1', 'undated-1', 'undated-2']);

    // Mixed genuinely shuffles with the given seed and produces a new order with a different seed
    const bigger = Array.from({ length: 16 }, (_, i) => makeSheet(`s-${i}`));
    const mixed1 = sortColoringSheets(bigger, 'mixed', { shuffleSeed: 101 }).map((s) => s.id);
    const mixed2 = sortColoringSheets(bigger, 'mixed', { shuffleSeed: 202 }).map((s) => s.id);
    expect(mixed1).not.toEqual(bigger.map((s) => s.id));
    expect(mixed1).not.toEqual(mixed2);
    expect([...mixed1].sort()).toEqual([...bigger.map((s) => s.id)].sort());

    // Recently Used puts most recently used sheets first, preserving natural order for unused sheets
    let usage = recordSheetUsage({}, 'undated-2', 1000);
    usage = recordSheetUsage(usage, 'old-1', 2000);
    const usedOrder = sortColoringSheets(sample, 'used', { recentUsage: usage }).map((s) => s.id);
    expect(usedOrder.slice(0, 2)).toEqual(['old-1', 'undated-2']);
    expect(usedOrder.slice(2)).toEqual(['undated-1', 'new-a1', 'new-a2', 'new-b1']);
  });

  it('tunes line thickness, cleanup despeckle, dark-fill hollowing, SVG rotation, and renders ImportStudioModal', async () => {
    const {
      VECTORIZE_PRESETS,
      extractTunedLineArtMask,
      vectorizeRasterRgbaToLineArt,
    } = await import('../rasterLineArtCore');
    const { rotateSvgString } = await import('../lineArt');
    const { ImportStudioModal } = await import('../../components/ImportStudioModal');
    const React = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');

    // Synthetic 96x96 white image with a 36x36 solid black block + an isolated 2x2 noise speck
    const w = 96;
    const h = 96;
    const rgba = new Uint8ClampedArray(w * h * 4);
    rgba.fill(255);
    const paintBlack = (x0: number, y0: number, x1: number, y1: number) => {
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const i = (y * w + x) * 4;
          rgba[i] = 0;
          rgba[i + 1] = 0;
          rgba[i + 2] = 0;
          rgba[i + 3] = 255;
        }
      }
    };
    paintBlack(30, 30, 66, 66);
    paintBlack(8, 8, 10, 10); // tiny 4px speck

    const countInk = (mask: Uint8Array) => {
      let n = 0;
      for (let i = 0; i < mask.length; i++) if (mask[i]) n++;
      return n;
    };

    // Cleanup = 0 keeps the 2x2 speck; cleanup = 60 removes it while keeping the main square;
    // cleanup = 100 is aggressive enough to remove medium clutter blobs too
    const rawMask = extractTunedLineArtMask(rgba, w, h, {
      tuning: { ...VECTORIZE_PRESETS.lineart, cleanup: 0, hollowDarkFills: false },
    });
    const cleanMask = extractTunedLineArtMask(rgba, w, h, {
      tuning: { ...VECTORIZE_PRESETS.lineart, cleanup: 60, hollowDarkFills: false },
    });
    expect(rawMask[8 * w + 8]).toBe(1);
    expect(cleanMask[8 * w + 8]).toBe(0);
    expect(cleanMask[48 * w + 48]).toBe(1);

    // Add a medium 16x16 (256px) clutter island: kept at 25% cleanup, removed at 100% cleanup
    const withClutter = new Uint8ClampedArray(rgba);
    for (let y = 74; y < 90; y++) {
      for (let x = 4; x < 20; x++) {
        const i = (y * w + x) * 4;
        withClutter[i] = 0;
        withClutter[i + 1] = 0;
        withClutter[i + 2] = 0;
      }
    }
    const mildCleanup = extractTunedLineArtMask(withClutter, w, h, {
      tuning: { ...VECTORIZE_PRESETS.lineart, cleanup: 25, hollowDarkFills: false },
    });
    const maxCleanup = extractTunedLineArtMask(withClutter, w, h, {
      tuning: { ...VECTORIZE_PRESETS.lineart, cleanup: 100, hollowDarkFills: false },
    });
    expect(mildCleanup[80 * w + 10]).toBe(1);
    expect(maxCleanup[80 * w + 10]).toBe(0);
    expect(maxCleanup[48 * w + 48]).toBe(1);

    // Hollow dark fills empties the interior center of the 36x36 solid block while preserving its perimeter
    const hollowMask = extractTunedLineArtMask(rgba, w, h, {
      tuning: { ...VECTORIZE_PRESETS.lineart, cleanup: 40, hollowDarkFills: true },
    });
    expect(hollowMask[48 * w + 48]).toBe(0);
    expect(hollowMask[30 * w + 48]).toBe(1);

    // Positive thickness increases stroke weight monotonically
    const boldMask = extractTunedLineArtMask(rgba, w, h, {
      tuning: { ...VECTORIZE_PRESETS.lineart, cleanup: 40, hollowDarkFills: true, thickness: 2 },
    });
    expect(countInk(boldMask)).toBeGreaterThan(countInk(hollowMask));

    // Full vectorization with custom tuning produces valid SVG paths
    const vectorized = vectorizeRasterRgbaToLineArt(rgba, w, h, {
      tuning: { ...VECTORIZE_PRESETS.lineart, cleanup: 40, hollowDarkFills: true, thickness: 1 },
    });
    expect(vectorized.svg).toContain('<svg');
    expect(vectorized.svg).toContain('<path');

    // Rotating an SVG 90deg swaps width and height cleanly
    const rotated = rotateSvgString('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><path d="M0 0h10"/></svg>', 90);
    expect(rotated).toContain('viewBox="0 0 100 200"');
    expect(rotated).toContain('rotate(90)');

    // ImportStudioModal renders presets and knobs cleanly
    const mockFile = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'cute-cat.png', {
      type: 'image/png',
    });
    const studioHtml = renderToStaticMarkup(
      React.createElement(ImportStudioModal, {
        files: [mockFile],
        mode: 'gallery',
        customCategories: [],
        initialCategoryId: 'my-pages',
        onConfirm: () => {},
        onCancel: () => {},
      }),
    );
    expect(studioHtml).toContain('Import Coloring Page');
    expect(studioHtml).toContain('Auto');
    expect(studioHtml).toContain('Photo');
    expect(studioHtml).toContain('Sketch');
    expect(studioHtml).toContain('Line Art');
    expect(studioHtml).toContain('Detail');
    expect(studioHtml).toContain('Line Thickness');
    expect(studioHtml).toContain('Cleanup');
    expect(studioHtml).toContain('Hollow Dark Fills');
  });

  it('auto-classifies colored marker line art separately from solid white-backdrop renders and renders per-item queue controls', async () => {
    const { classifyRasterForAuto } = await import('../rasterLineArtCore');
    const { ImportStudioModal } = await import('../../components/ImportStudioModal');
    const React = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');

    const w = 180;
    const h = 180;

    // 1. Clean B&W scan (black lines on white paper)
    const bw = new Uint8ClampedArray(w * h * 4);
    bw.fill(255);
    for (let y = 30; y < 150; y += 20) {
      for (let x = 30; x < 150; x++) {
        for (let dy = 0; dy < 2; dy++) {
          const idx = ((y + dy) * w + x) * 4;
          bw[idx] = 10;
          bw[idx + 1] = 10;
          bw[idx + 2] = 10;
        }
      }
    }
    expect(classifyRasterForAuto(bw, w, h)).toBe('bw-scan');

    // 2. Colored marker doodle on bright paper with thin vivid strokes (like a notebook doodle page)
    const marker = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      marker[i * 4] = 242;
      marker[i * 4 + 1] = 240;
      marker[i * 4 + 2] = 236;
      marker[i * 4 + 3] = 255;
    }
    const strokeColors: Array<[number, number, number]> = [
      [210, 40, 50],
      [30, 90, 210],
      [35, 145, 70],
    ];
    for (let k = 0; k < 6; k++) {
      const [r, g, b] = strokeColors[k % strokeColors.length];
      const yBase = 32 + k * 20;
      for (let x = 28; x < 152; x++) {
        for (let dy = 0; dy < 2; dy++) {
          const idx = ((yBase + dy) * w + x) * 4;
          marker[idx] = r;
          marker[idx + 1] = g;
          marker[idx + 2] = b;
        }
      }
    }
    expect(classifyRasterForAuto(marker, w, h)).toBe('colored-lineart');

    // 3. Solid colored object on a bright white backdrop (like a 3D plush toy or Lego render)
    const solidObj = new Uint8ClampedArray(w * h * 4);
    solidObj.fill(255);
    for (let y = 55; y < 125; y++) {
      for (let x = 55; x < 125; x++) {
        const idx = (y * w + x) * 4;
        solidObj[idx] = 60;
        solidObj[idx + 1] = 155;
        solidObj[idx + 2] = 95;
      }
    }
    expect(classifyRasterForAuto(solidObj, w, h)).toBe('photo');

    // 4. Multi-file ImportStudioModal shows per-item queue controls (Page 1 / 2, Skip, Copy to all)
    const fileA = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'first-sheet.png', {
      type: 'image/png',
    });
    const fileB = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'second-sheet.png', {
      type: 'image/png',
    });
    const queueHtml = renderToStaticMarkup(
      React.createElement(ImportStudioModal, {
        files: [fileA, fileB],
        mode: 'gallery',
        customCategories: [],
        initialCategoryId: 'my-pages',
        onConfirm: () => {},
        onCancel: () => {},
      }),
    );
    expect(queueHtml).toContain('Page 1 / 2');
    expect(queueHtml).toContain('Skip');
    expect(queueHtml).toContain('Copy to all');
    expect(queueHtml).toContain('Import 2 Pages');
    expect(queueHtml).toContain('pointer-slider-track-fill');
    expect(queueHtml).toContain('pointer-slider-marks');

    // 5. Two-stage cached mask pipeline matches extractTunedLineArtMask bit-for-bit
    const {
      VECTORIZE_PRESETS,
      applyPostMaskTuning,
      extractBaseLineArtMask,
      extractTunedLineArtMask,
    } = await import('../rasterLineArtCore');
    const customTuning = { ...VECTORIZE_PRESETS.lineart, thickness: 2, cleanup: 45, hollowDarkFills: true };
    const directMask = extractTunedLineArtMask(marker, w, h, { tuning: customTuning });
    const stage1 = extractBaseLineArtMask(marker, w, h, { tuning: customTuning });
    const stagedMask = applyPostMaskTuning(stage1.baseMask, w, h, customTuning, stage1.autoKind);
    expect(Array.from(stagedMask)).toEqual(Array.from(directMask));

    // 6. In-app ConfirmDialog renders accessible alertdialog with optional "Don't ask again" checkbox
    const { ConfirmDialog } = await import('../../components/ConfirmDialog');
    const confirmHtml = renderToStaticMarkup(
      React.createElement(ConfirmDialog, {
        title: 'Remove Custom Page?',
        message: 'Remove "My Sheet" from your custom pages?',
        confirmLabel: 'Remove',
        dontAskAgainLabel: "Don't ask again for removing pages",
        onConfirm: () => {},
        onCancel: () => {},
      }),
    );
    expect(confirmHtml).toContain('role="alertdialog"');
    expect(confirmHtml).toContain('Remove Custom Page?');
    expect(confirmHtml).toContain('Don&#x27;t ask again for removing pages');
  });

  it('readBasePaintSnapshot validates prefix fingerprints, accepts tail growth, and rejects final-step or mutated snapshots', async () => {
    const prevIdb = (globalThis as unknown as { indexedDB?: unknown }).indexedDB;
    const storeMap = new Map<string, unknown>();

    const makeFakeDb = () => ({
      objectStoreNames: { contains: () => true },
      createObjectStore: () => ({ createIndex: () => {} }),
      close: () => {},
      transaction: () => {
        const tx: {
          oncomplete: (() => void) | null;
          onerror: (() => void) | null;
          onabort: (() => void) | null;
          objectStore: () => unknown;
        } = {
          oncomplete: null,
          onerror: null,
          onabort: null,
          objectStore: () => ({
            get: (key: string) => {
              const req: { result: unknown; onsuccess: (() => void) | null } = {
                result: undefined,
                onsuccess: null,
              };
              queueMicrotask(() => {
                req.result = storeMap.get(key);
                req.onsuccess?.();
              });
              return req;
            },
            put: (val: { artworkId: string }) => {
              storeMap.set(val.artworkId, val);
              queueMicrotask(() => tx.oncomplete?.());
            },
            delete: (key: string) => {
              storeMap.delete(key);
              queueMicrotask(() => tx.oncomplete?.());
            },
            count: () => {
              const req: { result: number; onsuccess: (() => void) | null } = {
                result: storeMap.size,
                onsuccess: null,
              };
              queueMicrotask(() => {
                req.onsuccess?.();
                tx.oncomplete?.();
              });
              return req;
            },
          }),
        };
        return tx;
      },
    });

    (globalThis as unknown as { indexedDB: unknown }).indexedDB = {
      open: () => {
        const req: { result: unknown; onsuccess: (() => void) | null } = {
          result: makeFakeDb(),
          onsuccess: null,
        };
        queueMicrotask(() => req.onsuccess?.());
        return req;
      },
    };

    try {
      resetRenderCacheDb();
      clearRenderCacheMemoryForTests();

      const ops123: DrawingOperation[] = Array.from({ length: 123 }, (_, idx) =>
        createFillOp({
          x: 0.25,
          y: 0.5,
          color: idx % 2 === 0 ? '#E11D48' : '#2563EB',
          opacity: 1,
        }),
      );
      const fp73 = computePaintSnapshotFingerprint({
        sheetKey: 'sheet:fox',
        width: 1000,
        height: 1000,
        operations: ops123,
        cursor: 73,
      });
      const pngBlob = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' });

      await writePaintSnapshot({
        artworkId: 'art-base-1',
        fingerprint: fp73,
        width: 1000,
        height: 1000,
        cursor: 73,
        pngBlob,
        updatedAtMs: Date.now(),
      });

      // 1. Memory hit at cursor 123 (snapshot is at 73 < 123)
      const memHit = await readBasePaintSnapshot({
        artworkId: 'art-base-1',
        sheetKey: 'sheet:fox',
        width: 1000,
        height: 1000,
        operations: ops123,
        cursor: 123,
      });
      expect(memHit?.cursor).toBe(73);
      expect(memHit?.fingerprint).toBe(fp73);

      // 2. Cold-start IDB hit still works even after 7 new operations are appended (cursor 130)
      clearRenderCacheMemoryForTests();
      const ops130 = [
        ...ops123,
        ...Array.from({ length: 7 }, () =>
          createFillOp({ x: 0.75, y: 0.5, color: '#10B981', opacity: 1 }),
        ),
      ];
      const idbHit = await readBasePaintSnapshot({
        artworkId: 'art-base-1',
        sheetKey: 'sheet:fox',
        width: 1000,
        height: 1000,
        operations: ops130,
        cursor: 130,
      });
      expect(idbHit?.cursor).toBe(73);

      // 3. Rejects when cursor <= snapshot step (e.g. legacy snapshot stored at cursor or undo past 73)
      expect(
        await readBasePaintSnapshot({
          artworkId: 'art-base-1',
          sheetKey: 'sheet:fox',
          width: 1000,
          height: 1000,
          operations: ops123,
          cursor: 73,
        }),
      ).toBeNull();
      expect(
        await readBasePaintSnapshot({
          artworkId: 'art-base-1',
          sheetKey: 'sheet:fox',
          width: 1000,
          height: 1000,
          operations: ops123,
          cursor: 60,
        }),
      ).toBeNull();

      // 4. Rejects when an operation inside the 0..72 prefix was replaced
      const mutatedOps = ops123.slice();
      mutatedOps[72] = createFillOp({ x: 0.25, y: 0.5, color: '#000000', opacity: 1 });
      expect(
        await readBasePaintSnapshot({
          artworkId: 'art-base-1',
          sheetKey: 'sheet:fox',
          width: 1000,
          height: 1000,
          operations: mutatedOps,
          cursor: 123,
        }),
      ).toBeNull();
    } finally {
      clearRenderCacheMemoryForTests();
      resetRenderCacheDb();
      (globalThis as unknown as { indexedDB: unknown }).indexedDB = prevIdb;
    }
  });
});
