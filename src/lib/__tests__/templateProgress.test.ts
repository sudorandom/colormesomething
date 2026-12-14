import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { create } from '@bufbuild/protobuf';
import { describe, expect, it } from 'vitest';
import { CategoryProgressBar } from '../../components/CategoryProgressBar';
import { computeCanvasPaperTargetRect } from '../../components/SheetOpenFlight';
import { TemplateChoiceDialog } from '../../components/TemplateChoiceDialog';
import { ThumbLoadScheduler } from '../sheetThumbCache';
import {
  CompletionStatus,
  SavedArtworkSchema,
  type SavedArtwork,
} from '../../gen/coloring/v1/artwork_pb';
import {
  BLANK_SHEET_ID,
  inferCategoryFromSheetId,
  type ColoringSheet,
} from '../../types/sheets';
import { resolveLineArtCacheSpec } from '../lineArt';
import {
  createFillOp,
  createNewArtwork,
  decodeArtwork,
  encodeArtwork,
  type SavedArtworkListItem,
} from '../storage';
import {
  AUTO_COMPLETE_COVERAGE_PCT,
  buildTemplateProgressIndex,
  computeNextToggleCompletionStatus,
  computePaintCoverageFromBuffers,
  decodePaintCoveragePct,
  encodePaintCoveragePct,
  isOrphanedTemplateArtwork,
  LEGACY_AUTO_COMPLETE_OPS,
  REAUTO_COMPLETE_COVERAGE_PCT,
  reconcileCompletionStatusOnCoverageChange,
  resolveArtworkCategory,
  resolveArtworkCompletionState,
} from '../templateProgress';

function makeSheet(id: string, category: ColoringSheet['category']): ColoringSheet {
  return {
    id,
    title: id,
    category,
    difficulty: 'easy',
    svgUrl: `/sheets/${id}.svg`,
    sourceName: 'Test',
    author: 'Test',
    license: 'CC0',
    licenseUrl: '',
    sourceUrl: '',
    adapted: false,
  };
}

function makeSavedItem(
  art: SavedArtwork,
  overrides?: Partial<SavedArtworkListItem>,
): SavedArtworkListItem {
  return {
    artwork: art,
    byteSize: 1024,
    thumbnailDataUrl: `data:image/jpeg;base64,${art.id}`,
    ...overrides,
  };
}

function withFillOps(base: SavedArtwork, count: number, updatedAtMs: bigint): SavedArtwork {
  const ops = Array.from({ length: count }, (_, idx) =>
    createFillOp({
      x: (idx + 1) / (count + 2),
      y: 0.5,
      color: '#E63946',
      opacity: 1,
    }),
  );
  return create(SavedArtworkSchema, {
    ...base,
    operations: ops,
    cursor: count,
    updatedAtMs,
  });
}

describe('Template progress, coverage, and orphan handling', () => {
  it('encodes and decodes paintCoveragePct distinguishing unset (0) from 0%', () => {
    expect(decodePaintCoveragePct(0)).toBeNull();
    expect(decodePaintCoveragePct(undefined)).toBeNull();
    expect(encodePaintCoveragePct(0)).toBe(1);
    expect(decodePaintCoveragePct(encodePaintCoveragePct(0))).toBe(0);
    expect(decodePaintCoveragePct(encodePaintCoveragePct(74.6))).toBe(75);
    expect(decodePaintCoveragePct(encodePaintCoveragePct(140))).toBe(100);
    expect(decodePaintCoveragePct(encodePaintCoveragePct(-5))).toBe(0);
  });

  it('computes interior subject coverage without penalizing unpainted white background margins', () => {
    // 10x10 grid with a closed square outline at x/y in [2..7] (enclosed 4x4 = 16px interior)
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

    // Paint all 16 interior pixels while leaving the 60 outer margin pixels unpainted
    const paint = new Uint8ClampedArray(w * h * 4);
    for (let y = 3; y <= 6; y++) {
      for (let x = 3; x <= 6; x++) {
        const o = (y * w + x) * 4;
        paint[o] = 230;
        paint[o + 1] = 57;
        paint[o + 2] = 70;
        paint[o + 3] = 255;
      }
    }
    expect(computePaintCoverageFromBuffers(paint, mask, w, h)).toBe(100);

    // Paint half of the interior (8 of 16 pixels)
    const halfPaint = new Uint8ClampedArray(w * h * 4);
    for (let y = 3; y <= 4; y++) {
      for (let x = 3; x <= 6; x++) {
        halfPaint[(y * w + x) * 4 + 3] = 255;
      }
    }
    expect(computePaintCoverageFromBuffers(halfPaint, mask, w, h)).toBe(50);

    // Over-paint layer fills the other half -> combined coverage = 100%
    const overPaint = new Uint8ClampedArray(w * h * 4);
    for (let y = 5; y <= 6; y++) {
      for (let x = 3; x <= 6; x++) {
        overPaint[(y * w + x) * 4 + 3] = 255;
      }
    }
    expect(computePaintCoverageFromBuffers(halfPaint, mask, w, h, overPaint)).toBe(100);
  });

  it('resolves auto completion from coverage, legacy ops, and manual overrides', () => {
    const empty = createNewArtwork({ sheetId: 'animals-cat', sheetTitle: 'Cat' });
    expect(resolveArtworkCompletionState(empty)).toBe('none');

    // Coverage below threshold -> in_progress
    const partialCov = create(SavedArtworkSchema, {
      ...withFillOps(empty, 3, 100n),
      paintCoveragePct: encodePaintCoveragePct(AUTO_COMPLETE_COVERAGE_PCT - 5),
    });
    expect(resolveArtworkCompletionState(partialCov)).toBe('in_progress');

    // Coverage at threshold -> auto completed
    const fullCov = create(SavedArtworkSchema, {
      ...withFillOps(empty, 3, 100n),
      paintCoveragePct: encodePaintCoveragePct(AUTO_COMPLETE_COVERAGE_PCT),
    });
    expect(resolveArtworkCompletionState(fullCov)).toBe('completed');

    // Manual IN_PROGRESS overrides high coverage
    const manualUnchecked = create(SavedArtworkSchema, {
      ...fullCov,
      completionStatus: CompletionStatus.IN_PROGRESS,
    });
    expect(resolveArtworkCompletionState(manualUnchecked)).toBe('in_progress');

    // Manual COMPLETED overrides low ops / zero coverage
    const manualChecked = create(SavedArtworkSchema, {
      ...withFillOps(empty, 1, 100n),
      completionStatus: CompletionStatus.COMPLETED,
    });
    expect(resolveArtworkCompletionState(manualChecked)).toBe('completed');

    // Legacy save without paintCoveragePct uses operation threshold
    expect(resolveArtworkCompletionState(withFillOps(empty, LEGACY_AUTO_COMPLETE_OPS - 1, 100n))).toBe(
      'in_progress',
    );
    expect(resolveArtworkCompletionState(withFillOps(empty, LEGACY_AUTO_COMPLETE_OPS, 100n))).toBe(
      'completed',
    );

    // Protobuf round-trip preserves new fields
    const persisted = create(SavedArtworkSchema, {
      ...fullCov,
      completionStatus: CompletionStatus.COMPLETED,
      sheetCategory: 'animals',
    });
    const decoded = decodeArtwork(encodeArtwork(persisted));
    expect(decoded.completionStatus).toBe(CompletionStatus.COMPLETED);
    expect(decoded.paintCoveragePct).toBe(encodePaintCoveragePct(AUTO_COMPLETE_COVERAGE_PCT));
    expect(decoded.sheetCategory).toBe('animals');
  });

  it('indexes template matches, computes category stats, and isolates orphaned drawings', () => {
    const sheets: ColoringSheet[] = [
      makeSheet('animals-fox', 'animals'),
      makeSheet('animals-owl', 'animals'),
      makeSheet('animals-bear', 'animals'),
      makeSheet('space-rocket', 'space'),
    ];

    const foxCompletedOlder = makeSavedItem(
      create(SavedArtworkSchema, {
        ...withFillOps(createNewArtwork({ sheetId: 'animals-fox', sheetTitle: 'Fox v1' }), 6, 1000n),
        completionStatus: CompletionStatus.COMPLETED,
      }),
    );
    const foxInProgressNewer = makeSavedItem(
      create(SavedArtworkSchema, {
        ...withFillOps(createNewArtwork({ sheetId: 'animals-fox', sheetTitle: 'Fox v2' }), 2, 2000n),
        paintCoveragePct: encodePaintCoveragePct(25),
      }),
    );
    const owlInProgress = makeSavedItem(
      create(SavedArtworkSchema, {
        ...withFillOps(createNewArtwork({ sheetId: 'animals-owl', sheetTitle: 'Owl' }), 3, 1500n),
        paintCoveragePct: encodePaintCoveragePct(30),
      }),
    );
    const retiredTemplate = makeSavedItem(
      create(SavedArtworkSchema, {
        ...withFillOps(
          createNewArtwork({
            sheetId: 'animals-deleted-legacy-cat',
            sheetTitle: 'Retired Cat',
            sheetCategory: 'animals',
            customSheetSvg: '<svg viewBox="0 0 100 100"/>',
          }),
          20,
          3000n,
        ),
        completionStatus: CompletionStatus.COMPLETED,
      }),
    );
    const blankSave = makeSavedItem(
      withFillOps(createNewArtwork({ sheetId: BLANK_SHEET_ID, sheetTitle: 'Doodle' }), 15, 4000n),
    );

    const index = buildTemplateProgressIndex(
      [foxCompletedOlder, foxInProgressNewer, owlInProgress, retiredTemplate, blankSave],
      sheets,
    );

    // Fox has 2 versions: latestItem is v2 (newest), bestCompletedItem is v1, status is completed
    const foxMatch = index.bySheetId.get('animals-fox');
    expect(foxMatch).toBeDefined();
    expect(foxMatch?.status).toBe('completed');
    expect(foxMatch?.count).toBe(2);
    expect(foxMatch?.completedCount).toBe(1);
    expect(foxMatch?.latestItem.artwork.id).toBe(foxInProgressNewer.artwork.id);
    expect(foxMatch?.bestCompletedItem?.artwork.id).toBe(foxCompletedOlder.artwork.id);

    // Owl is in progress
    const owlMatch = index.bySheetId.get('animals-owl');
    expect(owlMatch?.status).toBe('in_progress');
    expect(owlMatch?.bestCompletedItem).toBeNull();

    // Bear & Rocket are uncolored
    expect(index.bySheetId.has('animals-bear')).toBe(false);
    expect(index.bySheetId.has('space-rocket')).toBe(false);

    // Category stats exclude the retired orphan and blank page so completed <= total
    expect(index.categoryStats.get('animals')).toEqual({
      total: 3,
      completed: 1,
      inProgress: 1,
      uncolored: 1,
    });
    expect(index.categoryStats.get('space')).toEqual({
      total: 1,
      completed: 0,
      inProgress: 0,
      uncolored: 1,
    });
    expect(index.categoryStats.get('all')).toEqual({
      total: 4,
      completed: 1,
      inProgress: 1,
      uncolored: 2,
    });

    // Orphaned artwork is cleanly isolated and retains its category metadata
    expect(index.orphanedItems.map((i) => i.artwork.id)).toEqual([retiredTemplate.artwork.id]);
    expect(isOrphanedTemplateArtwork(retiredTemplate.artwork)).toBe(true);
    expect(isOrphanedTemplateArtwork(blankSave.artwork)).toBe(false);
    expect(resolveArtworkCategory(retiredTemplate.artwork)).toBe('animals');
    expect(inferCategoryFromSheetId('vehicles-old-train')).toBe('vehicles');
  });

  it('returns to auto mode when unmarking below threshold and re-enables auto-complete on further painting', () => {
    const base = createNewArtwork({ sheetId: 'animals-cat', sheetTitle: 'Cat' });

    // Below threshold (40%): toggling on -> COMPLETED, toggling off -> UNSPECIFIED (auto mode)
    const partial = create(SavedArtworkSchema, {
      ...withFillOps(base, 3, 100n),
      paintCoveragePct: encodePaintCoveragePct(40),
    });
    expect(computeNextToggleCompletionStatus(partial)).toBe(CompletionStatus.COMPLETED);
    const manuallyDone = create(SavedArtworkSchema, {
      ...partial,
      completionStatus: CompletionStatus.COMPLETED,
    });
    expect(computeNextToggleCompletionStatus(manuallyDone)).toBe(CompletionStatus.UNSPECIFIED);

    // Above threshold (80%): toggling off -> IN_PROGRESS, then painting to >= 95% clears back to auto
    const autoDone = create(SavedArtworkSchema, {
      ...withFillOps(base, 6, 200n),
      paintCoveragePct: encodePaintCoveragePct(80),
    });
    expect(computeNextToggleCompletionStatus(autoDone)).toBe(CompletionStatus.IN_PROGRESS);
    const unmarked = create(SavedArtworkSchema, {
      ...autoDone,
      completionStatus: CompletionStatus.IN_PROGRESS,
    });
    expect(reconcileCompletionStatusOnCoverageChange(unmarked, 86)).toBe(
      CompletionStatus.IN_PROGRESS,
    );
    expect(reconcileCompletionStatusOnCoverageChange(unmarked, REAUTO_COMPLETE_COVERAGE_PCT)).toBe(
      CompletionStatus.UNSPECIFIED,
    );
    // Undoing below threshold also clears the override back to auto mode
    expect(reconcileCompletionStatusOnCoverageChange(unmarked, 50)).toBe(
      CompletionStatus.UNSPECIFIED,
    );
  });

  it('falls back to a blank canvas for orphaned trace-mode artworks without embedded SVG', () => {
    const spec = resolveLineArtCacheSpec({
      sheetId: 'removed-template-xyz',
      customSheetSvg: '',
      sheetSvgUrl: undefined,
      traceMode: true,
    });
    expect(spec.source.blank).toBe(true);
    expect(spec.cacheKey).toBe('sheet:blank');
  });

  it('hides CategoryProgressBar when a category has zero completed and zero in-progress sheets', () => {
    const emptyMarkup = renderToStaticMarkup(
      React.createElement(CategoryProgressBar, {
        stats: { total: 42, completed: 0, inProgress: 0, uncolored: 42 },
        activeFilter: 'all',
        onSelectFilter: () => {},
      }),
    );
    expect(emptyMarkup).toBe('');

    const inProgressMarkup = renderToStaticMarkup(
      React.createElement(CategoryProgressBar, {
        stats: { total: 42, completed: 0, inProgress: 1, uncolored: 41 },
        activeFilter: 'all',
        onSelectFilter: () => {},
      }),
    );
    expect(inProgressMarkup).toContain('gallery-progress-bar-btn');

    const completedMarkup = renderToStaticMarkup(
      React.createElement(CategoryProgressBar, {
        stats: { total: 42, completed: 3, inProgress: 0, uncolored: 39 },
        activeFilter: 'all',
        onSelectFilter: () => {},
      }),
    );
    expect(completedMarkup).toContain('gallery-progress-bar-btn');
  });

  it('computes exact fit-to-stage target paper rect for SheetOpenFlight across orientations', () => {
    // Desktop 1200x900 stage: padX=36, padTop=74, padBottom=108 -> availW=1128, availH=718
    const square = computeCanvasPaperTargetRect({ left: 0, top: 0, width: 1200, height: 900 }, 1);
    expect(square).toEqual({ left: 241, top: 74, width: 718, height: 718 });

    // Compact 400x800 stage: padX=14, padTop=68, padBottom=136 -> availW=372, availH=596
    const landscape = computeCanvasPaperTargetRect({ left: 0, top: 0, width: 400, height: 800 }, 2);
    expect(landscape.width).toBeCloseTo(372, 2);
    expect(landscape.height).toBeCloseTo(186, 2);
    expect(landscape.left).toBeCloseTo(14, 2);
    expect(landscape.top).toBeCloseTo(68 + (596 - 186) * 0.5, 2);
  });

  it('renders a scrollable preview strip with Start Fresh Copy and every saved drawing preview', () => {
    const sheet: ColoringSheet = {
      ...makeSheet('shapes-4d-tesseract', 'shapes'),
      title: '4D Tesseract Hypercube',
      difficulty: 'detailed',
    };
    const items = Array.from({ length: 6 }, (_, i) =>
      makeSavedItem(
        create(SavedArtworkSchema, {
          ...withFillOps(
            createNewArtwork({ sheetId: sheet.id, sheetTitle: `Version ${i + 1}` }),
            i + 2,
            BigInt(1000 * (6 - i)),
          ),
          completionStatus: i % 2 === 0 ? CompletionStatus.COMPLETED : CompletionStatus.IN_PROGRESS,
        }),
      ),
    );
    const index = buildTemplateProgressIndex(items, [sheet]);
    const match = index.bySheetId.get(sheet.id)!;
    const scheduler = new ThumbLoadScheduler();

    const html = renderToStaticMarkup(
      React.createElement(TemplateChoiceDialog, {
        sheet,
        match,
        sheetLookup: new Map([[sheet.id, sheet]]),
        observeVisibility: () => () => {},
        scheduler,
        onCacheThumbnail: () => {},
        onContinue: () => {},
        onStartFresh: () => {},
        onCancel: () => {},
      }),
    );

    expect(html).toContain('template-choice-strip');
    expect(html).toContain('template-choice-option is-fresh');
    expect(html).toContain('Start Fresh Copy');
    expect(html).not.toContain('template-choice-version-chip');
    expect((html.match(/template-choice-option is-saved/g) ?? []).length).toBe(6);
    expect(html).toContain('Version 1');
    expect(html).toContain('Version 6');
  });
});
