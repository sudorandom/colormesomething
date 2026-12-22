import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { create } from '@bufbuild/protobuf';
import { describe, expect, it } from 'vitest';
import {
  DockTool,
  StrokeTool,
  ToolStateSchema,
} from '../../gen/coloring/v1/artwork_pb';
import { BrushPickerPopover } from '../../components/BrushPickerPopover';
import {
  CanvasEdgeSliders,
  computeVerticalSliderValue,
} from '../../components/CanvasEdgeSliders';
import { PencilKitDock } from '../../components/PencilKitDock';
import { buildQuickEraserActions } from '../../components/QuickEraserArc';
import {
  mapArcTToOpacity,
  mapArcTToSize,
  mapOpacityToArcT,
  mapSizeToArcT,
} from '../../components/QuickValueArc';
import {
  computeQuickColorArcLayout,
  getQuickShadeBasePosition,
  resolveQuickColorArcT,
  sampleQuickShadeColor,
} from '../../components/QuickColorArc';
import {
  buildQuickRecentToolSlots,
  computeQuickToolArcLayout,
  resolveQuickToolArcIndex,
} from '../../components/QuickToolArc';
import { TOOL_SELECT_SOUND_PROFILES } from '../soundEffects';
import {
  computePersistedSnapshotTargetStep,
  estimateOperationRenderCost,
  shouldPersistExactCursorSnapshot,
} from '../artworkEngine';
import { hexToRgb } from '../color';
import { BRUSH_UI_META, getPickableBrushMetas } from '../../components/brushes/uiRegistry';
import { packWorkerOperations, unpackWorkerStrokePoints, WORKER_POINT_STRIDE } from '../artworkRenderWorkerProtocol';
import {
  extractGlitterSparkles,
  renderGlitterShimmerFrame,
} from '../brushes/glitterShimmer';
import { buildShadeRamp, mixPigmentRgb } from '../brushes/pigmentMix';
import { brushPreviewNeedsDarkBackdrop } from '../brushes/previewRenderer';
import {
  ALL_CONCRETE_STROKE_TOOLS,
  BRUSH_RUNTIME_SPECS,
  getBrushRuntimeSpec,
  isDirectBlendStrokeTool,
  PICKABLE_BRUSH_TOOLS,
  renderCustomBrushStroke,
  resolveActiveStrokeTool,
} from '../brushes/runtimeRegistry';
import { createFillOp, createNewArtwork, createStrokeOp, decodeArtwork, encodeArtwork } from '../storage';
import { computeStrokeAcousticTargets } from '../soundEffects';
import {
  buildDefaultBrushSettings,
  buildProtoToolState,
  DEFAULT_TOOL_OPACITIES,
  DEFAULT_TOOL_SIZES,
  isProtoToolStateEqual,
  parseProtoToolState,
  readStoredBrushPickerTab,
  readStoredRecentBrushes,
  type StoredStudioToolState,
} from '../studioPrefs';

function createMock2DContext(width = 120, height = 120) {
  const ops: string[] = [];
  const gradient = { addColorStop: () => {} };
  const ctx = {
    canvas: { width, height },
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    save: () => ops.push('save'),
    restore: () => ops.push('restore'),
    beginPath: () => ops.push('beginPath'),
    closePath: () => ops.push('closePath'),
    moveTo: (x: number, y: number) => ops.push(`M:${x.toFixed(1)},${y.toFixed(1)}`),
    lineTo: (x: number, y: number) => ops.push(`L:${x.toFixed(1)},${y.toFixed(1)}`),
    quadraticCurveTo: (cx: number, cy: number, x: number, y: number) =>
      ops.push(`Q:${cx.toFixed(1)},${cy.toFixed(1)},${x.toFixed(1)},${y.toFixed(1)}`),
    arc: (x: number, y: number, r: number) => ops.push(`A:${x.toFixed(1)},${y.toFixed(1)},${r.toFixed(1)}`),
    ellipse: (x: number, y: number, rx: number, ry: number) =>
      ops.push(`E:${x.toFixed(1)},${y.toFixed(1)},${rx.toFixed(1)},${ry.toFixed(1)}`),
    fill: () => ops.push(`fill:${String(ctx.fillStyle)}`),
    stroke: () => ops.push(`stroke:${String(ctx.strokeStyle)}`),
    fillRect: (x: number, y: number, w: number, h: number) =>
      ops.push(`R:${x.toFixed(1)},${y.toFixed(1)},${w.toFixed(1)},${h.toFixed(1)}`),
    rect: (x: number, y: number, w: number, h: number) =>
      ops.push(`rect:${x.toFixed(1)},${y.toFixed(1)},${w.toFixed(1)},${h.toFixed(1)}`),
    clearRect: () => ops.push('clearRect'),
    translate: () => {},
    rotate: () => {},
    drawImage: () => ops.push('drawImage'),
    createRadialGradient: () => gradient,
    getImageData: (_x: number, _y: number, w: number, h: number) => {
      const data = new Uint8ClampedArray(Math.max(1, w * h) * 4);
      for (let i = 0; i < data.length; i += 4) {
        data[i] = 240;
        data[i + 1] = 200;
        data[i + 2] = 40;
        data[i + 3] = 255;
      }
      return { data, width: w, height: h };
    },
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, ops };
}

describe('Extensible enum-versioned brush engine, direct blending, and studio controls', () => {
  it('registers every concrete StrokeTool in both runtime and UI registries with safe unknown fallback', () => {
    expect(ALL_CONCRETE_STROKE_TOOLS.length).toBe(16);
    expect(PICKABLE_BRUSH_TOOLS.length).toBe(15);
    expect(PICKABLE_BRUSH_TOOLS).not.toContain(StrokeTool.ERASER);

    for (const tool of ALL_CONCRETE_STROKE_TOOLS) {
      const spec = BRUSH_RUNTIME_SPECS[tool];
      const ui = BRUSH_UI_META[tool];
      expect(spec.tool).toBe(tool);
      expect(ui.tool).toBe(tool);
      expect(spec.defaultSize).toBeGreaterThanOrEqual(spec.minSize);
      expect(spec.defaultSize).toBeLessThanOrEqual(spec.maxSize);
      expect(spec.defaultOpacity).toBeGreaterThan(0);
      expect(spec.defaultOpacity).toBeLessThanOrEqual(1);
    }

    // Future unknown enum value resolves safely to Marker fallback without throwing
    expect(getBrushRuntimeSpec(999 as StrokeTool).tool).toBe(StrokeTool.MARKER);
    expect(resolveActiveStrokeTool(999 as StrokeTool)).toBe(StrokeTool.MARKER);

    // Blending tools are declared with direct-blend pipeline
    expect(isDirectBlendStrokeTool(StrokeTool.SMUDGE)).toBe(true);
    expect(isDirectBlendStrokeTool(StrokeTool.OIL_PASTEL)).toBe(true);
    expect(isDirectBlendStrokeTool(StrokeTool.WATERCOLOR)).toBe(true);
    expect(isDirectBlendStrokeTool(StrokeTool.MARKER)).toBe(false);
    expect(isDirectBlendStrokeTool(StrokeTool.GLITTER)).toBe(false);
  });

  it('renders every new brush deterministically for a fixed seed and produces natural pigment mixing', () => {
    // Subtractive pigment mix: blue + yellow -> green (G dominates R and B)
    const green = mixPigmentRgb({ r: 30, g: 80, b: 225 }, { r: 248, g: 215, b: 35 }, 0.5);
    expect(green.g).toBeGreaterThan(green.r);
    expect(green.g).toBeGreaterThan(green.b);

    // 5-step shade ramp stays centered on the normalized input hex and clamps endpoints cleanly
    const ramp = buildShadeRamp('#38bdf8');
    expect(ramp).toHaveLength(5);
    expect(ramp[2]).toBe('#38BDF8');
    expect(buildShadeRamp('#000000')[1]).toBe('#000000');
    expect(buildShadeRamp('#000000')[3]).not.toBe('#000000');
    expect(buildShadeRamp('#FFFFFF')[3]).toBe('#FFFFFF');
    expect(buildShadeRamp('#FFFFFF')[1]).not.toBe('#FFFFFF');

    // Brush preview contrast switches to dark backdrop for white, off-white, pale pastels, and Neon
    expect(brushPreviewNeedsDarkBackdrop(StrokeTool.MARKER, '#FFFFFF')).toBe(true);
    expect(brushPreviewNeedsDarkBackdrop(StrokeTool.PENCIL, '#E5E7EB')).toBe(true);
    expect(brushPreviewNeedsDarkBackdrop(StrokeTool.WATERCOLOR, '#FEF08A')).toBe(true);
    expect(brushPreviewNeedsDarkBackdrop(StrokeTool.SMUDGE, '#FFFFFF')).toBe(true);
    expect(brushPreviewNeedsDarkBackdrop(StrokeTool.NEON, '#2563EB')).toBe(true);
    expect(brushPreviewNeedsDarkBackdrop(StrokeTool.MARKER, '#2563EB')).toBe(false);
    expect(brushPreviewNeedsDarkBackdrop(StrokeTool.PENCIL, '#111827')).toBe(false);

    const newTools = ALL_CONCRETE_STROKE_TOOLS.filter((tool) => Boolean(BRUSH_RUNTIME_SPECS[tool].renderSegment));
    expect(newTools.length).toBe(11);

    const samplePoints = [
      { x: 0.15, y: 0.45, pressure: 0.4, tilt: 0.3, dtMs: 0, twist: 0, azimuth: 0.5 },
      { x: 0.45, y: 0.35, pressure: 0.8, tilt: 0.55, dtMs: 16, twist: 0, azimuth: 0.6 },
      { x: 0.82, y: 0.6, pressure: 0.5, tilt: 0.25, dtMs: 18, twist: 0, azimuth: 0.4 },
    ];

    for (const tool of newTools) {
      const a = createMock2DContext(160, 160);
      const b = createMock2DContext(160, 160);
      const rectA = renderCustomBrushStroke(
        a.ctx,
        a.ctx.canvas as unknown as HTMLCanvasElement,
        { tool, color: '#2563EB', opacity: 0.8, size: 0.04, seed: 777, points: samplePoints },
        160,
        160,
      );
      const rectB = renderCustomBrushStroke(
        b.ctx,
        b.ctx.canvas as unknown as HTMLCanvasElement,
        { tool, color: '#2563EB', opacity: 0.8, size: 0.04, seed: 777, points: samplePoints },
        160,
        160,
      );
      expect(rectA).not.toBeNull();
      expect(rectA).toEqual(rectB);
      expect(a.ops).toEqual(b.ops);
      if (tool !== StrokeTool.SMUDGE) {
        expect(a.ops.length).toBeGreaterThan(0);
      }
      if (tool === StrokeTool.NEON) {
        // Neon renders all 4 layered glow passes as continuous curves (zero per-segment joint overlap)
        expect(a.ops.filter((op) => op.startsWith('stroke:')).length).toBe(4);

        // QuickShape closed square preserves sharp 90-degree corners instead of curving into a teardrop
        const sqMock = createMock2DContext(200, 200);
        const sqPts = [
          { x: 0.2, y: 0.2, pressure: 0.7, tilt: 0, dtMs: 0, twist: 0, azimuth: 0 },
          { x: 0.8, y: 0.2, pressure: 0.7, tilt: 0, dtMs: 12, twist: 0, azimuth: 0 },
          { x: 0.8, y: 0.8, pressure: 0.7, tilt: 0, dtMs: 12, twist: 0, azimuth: 0 },
          { x: 0.2, y: 0.8, pressure: 0.7, tilt: 0, dtMs: 12, twist: 0, azimuth: 0 },
          { x: 0.2, y: 0.2, pressure: 0.7, tilt: 0, dtMs: 12, twist: 0, azimuth: 0 },
        ];
        renderCustomBrushStroke(
          sqMock.ctx,
          sqMock.ctx.canvas as unknown as HTMLCanvasElement,
          { tool: StrokeTool.NEON, color: '#6366F1', opacity: 1, size: 0.05, seed: 42, points: sqPts },
          200,
          200,
        );
        expect(sqMock.ops.filter((op) => op.startsWith('Q:')).length).toBe(0);
        expect(sqMock.ops.filter((op) => op === 'closePath').length).toBe(4);
        expect(sqMock.ops.filter((op) => op.startsWith('L:')).length).toBe(12);
      }
    }
  });

  it('round-trips azimuth in Protobuf storage compression and worker packing (stride 7)', () => {
    expect(WORKER_POINT_STRIDE).toBe(7);

    const artwork = createNewArtwork({ sheetId: 'squirrel', sheetTitle: 'Test' });
    const stroke = createStrokeOp({
      tool: StrokeTool.CHARCOAL,
      color: '#1F2937',
      opacity: 0.85,
      size: 0.036,
      seed: 12345,
      points: [
        { x: 0.2, y: 0.3, pressure: 0.5, tilt: 0.6, azimuth: Math.PI / 4 },
        { x: 0.5, y: 0.4, pressure: 0.8, tilt: 0.75, azimuth: Math.PI / 2 },
        { x: 0.8, y: 0.5, pressure: 0.4, tilt: 0.5, azimuth: Math.PI },
      ],
    });
    artwork.operations.push(stroke);
    artwork.cursor = 1;

    const decoded = decodeArtwork(encodeArtwork(artwork));
    expect(decoded.operations).toHaveLength(1);
    const op = decoded.operations[0];
    expect(op.action.case).toBe('stroke');
    if (op.action.case === 'stroke') {
      expect(op.action.value.tool).toBe(StrokeTool.CHARCOAL);
      expect(op.action.value.points).toHaveLength(3);
      expect(op.action.value.points[0].azimuth).toBeCloseTo(Math.PI / 4, 1);
      expect(op.action.value.points[1].azimuth).toBeCloseTo(Math.PI / 2, 1);
      expect(op.action.value.points[2].azimuth).toBeCloseTo(Math.PI, 1);
    }

    const packed = packWorkerOperations(decoded.operations, 0, 1);
    expect(packed.ops[0].kind).toBe('stroke');
    if (packed.ops[0].kind === 'stroke') {
      const unpacked = unpackWorkerStrokePoints(
        packed.pointsBuffer,
        packed.ops[0].pointOffset,
        packed.ops[0].pointCount,
      );
      expect(unpacked[0].azimuth).toBeCloseTo(Math.PI / 4, 1);
      expect(unpacked[2].azimuth).toBeCloseTo(Math.PI, 1);
    }
  });

  it('round-trips extensible ToolState brush settings while remaining compatible with legacy saves', () => {
    const brushSettings = buildDefaultBrushSettings();
    brushSettings[StrokeTool.WATERCOLOR] = { size: 0.24, opacity: 0.52 };
    brushSettings[StrokeTool.GLITTER] = { size: 0.18, opacity: 0.96 };

    const state: StoredStudioToolState = {
      dockTool: 'marker',
      activeBrush: StrokeTool.WATERCOLOR,
      brushSettings,
      color: '#10B981',
      toolSizes: { ...DEFAULT_TOOL_SIZES },
      toolOpacities: { ...DEFAULT_TOOL_OPACITIES },
    };

    const proto = buildProtoToolState(state);
    expect(proto.activeBrush).toBe(StrokeTool.WATERCOLOR);
    expect(proto.fillActive).toBe(false);
    expect(proto.eraserActive).toBe(false);
    expect(proto.settings.length).toBe(ALL_CONCRETE_STROKE_TOOLS.length);

    const parsed = parseProtoToolState(proto);
    expect(parsed).not.toBeNull();
    expect(parsed?.activeBrush).toBe(StrokeTool.WATERCOLOR);
    expect(parsed?.brushSettings?.[StrokeTool.WATERCOLOR]?.size).toBeCloseTo(0.24, 3);
    expect(parsed?.brushSettings?.[StrokeTool.WATERCOLOR]?.opacity).toBeCloseTo(0.52, 2);
    expect(parsed?.brushSettings?.[StrokeTool.GLITTER]?.size).toBeCloseTo(0.18, 3);
    expect(isProtoToolStateEqual(proto, state)).toBe(true);

    // Legacy ToolState with only fields 1..18 still parses cleanly
    const legacyProto = create(ToolStateSchema, {
      activeTool: DockTool.CRAYON,
      color: '#F59E0B',
      crayonSize: 0.052,
      crayonOpacity: 0.8,
    });
    const parsedLegacy = parseProtoToolState(legacyProto);
    expect(parsedLegacy?.dockTool).toBe('crayon');
    expect(parsedLegacy?.activeBrush).toBe(StrokeTool.CRAYON);
    expect(parsedLegacy?.toolSizes.crayon).toBeCloseTo(0.052, 3);

    // Golden invariant: isProtoToolStateEqual(buildProtoToolState(s), s) is ALWAYS true
    // even if a caller passes mismatched legacy toolSizes or dockTool alongside brushSettings/activeBrush
    const mismatchedStates: StoredStudioToolState[] = [
      {
        dockTool: 'marker',
        activeBrush: StrokeTool.WATERCOLOR,
        brushSettings,
        color: '#2563EB',
        toolSizes: { ...DEFAULT_TOOL_SIZES, marker: 0.072 },
        toolOpacities: { ...DEFAULT_TOOL_OPACITIES, marker: 0.44 },
      },
      {
        dockTool: 'pencil',
        activeBrush: StrokeTool.GLITTER,
        brushSettings,
        color: '#EC4899',
        toolSizes: { ...DEFAULT_TOOL_SIZES },
        toolOpacities: { ...DEFAULT_TOOL_OPACITIES },
      },
      {
        dockTool: 'fill',
        activeBrush: StrokeTool.BRUSH_PEN,
        color: '#111827',
        toolSizes: { ...DEFAULT_TOOL_SIZES, pencil: 0.03 },
        toolOpacities: { ...DEFAULT_TOOL_OPACITIES, fill: 0.9 },
      },
      {
        dockTool: 'eraser',
        activeBrush: StrokeTool.CHARCOAL,
        brushSettings,
        color: '#FFFFFF',
        toolSizes: { ...DEFAULT_TOOL_SIZES },
        toolOpacities: { ...DEFAULT_TOOL_OPACITIES },
      },
    ];
    for (const candidate of mismatchedStates) {
      const built = buildProtoToolState(candidate);
      expect(isProtoToolStateEqual(built, candidate)).toBe(true);
    }
  });

  it('maps vertical edge slider coordinates with detents and renders BrushPickerPopover & CanvasEdgeSliders cleanly', () => {
    // Top of track = max, bottom = min, detents snap smoothly
    expect(
      computeVerticalSliderValue({
        clientY: 112,
        rectTop: 100,
        rectHeight: 124,
        min: 0.08,
        max: 1,
        step: 0.01,
      }),
    ).toBe(1);
    expect(
      computeVerticalSliderValue({
        clientY: 212,
        rectTop: 100,
        rectHeight: 124,
        min: 0.08,
        max: 1,
        step: 0.01,
      }),
    ).toBe(0.08);
    expect(
      computeVerticalSliderValue({
        clientY: 166,
        rectTop: 100,
        rectHeight: 124,
        min: 0.08,
        max: 1,
        step: 0.01,
        detents: [0.25, 0.5, 0.75, 1],
        detentTolerance: 0.04,
      }),
    ).toBe(0.5);

    const pickerHtml = renderToStaticMarkup(
      React.createElement(BrushPickerPopover, {
        activeBrush: StrokeTool.WATERCOLOR,
        activeToolIsFill: false,
        recentBrushes: [StrokeTool.WATERCOLOR, StrokeTool.GLITTER],
        color: '#2563EB',
        opacity: 0.8,
        onSelectBrush: () => {},
        onSelectFill: () => {},
        onClose: () => {},
      }),
    );
    expect(pickerHtml).toContain('Watercolor');
    expect(pickerHtml).toContain('Glitter');
    expect(pickerHtml).toContain('Fill Bucket');
    expect(pickerHtml).toContain('role="option"');
    // All 16 tools (Fill Bucket + 15 brushes) appear on one shelf with zero category tabs
    expect((pickerHtml.match(/role="option"/g) ?? []).length).toBe(16);
    expect(pickerHtml).not.toContain('role="tab"');
    expect(readStoredBrushPickerTab()).toBe('recent');
    const seededRecents = readStoredRecentBrushes(StrokeTool.MARKER);
    expect(seededRecents).toEqual([
      StrokeTool.MARKER,
      StrokeTool.PENCIL,
      StrokeTool.PEN,
      StrokeTool.CRAYON,
    ]);
    expect(seededRecents).not.toContain(StrokeTool.WATERCOLOR);
    expect(getPickableBrushMetas().length).toBe(15);

    // Continuous half-circle gradient shade sampler: dark -> exact base color -> light
    const baseT = getQuickShadeBasePosition('#2563EB');
    expect(baseT).toBeGreaterThan(0.35);
    expect(baseT).toBeLessThan(0.65);
    expect(sampleQuickShadeColor('#2563EB', baseT)).toBe('#2563EB');

    const lumOf = (hex: string) => {
      const { r, g, b } = hexToRgb(hex);
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    expect(lumOf(sampleQuickShadeColor('#2563EB', 0))).toBeLessThan(lumOf('#2563EB'));
    expect(lumOf(sampleQuickShadeColor('#2563EB', 1))).toBeGreaterThan(lumOf('#2563EB'));
    expect(sampleQuickShadeColor('#000000', 0)).toBe('#000000');
    expect(sampleQuickShadeColor('#000000', 1)).toBe('#FFFFFF');

    const bottomArc = computeQuickColorArcLayout({
      anchorX: 350,
      anchorY: 740,
      edge: 'bottom',
      viewportWidth: 375,
      viewportHeight: 812,
    });
    // Center deadzone returns null; left end -> 0, top center -> 0.5, right end -> 1
    expect(resolveQuickColorArcT(bottomArc.cx, bottomArc.cy, bottomArc)).toBeNull();
    expect(resolveQuickColorArcT(bottomArc.cx - bottomArc.radius, bottomArc.cy - 12, bottomArc)).toBeCloseTo(0, 1);
    expect(resolveQuickColorArcT(bottomArc.cx, bottomArc.cy - bottomArc.radius, bottomArc)).toBeCloseTo(0.5, 2);
    expect(resolveQuickColorArcT(bottomArc.cx + bottomArc.radius, bottomArc.cy - 12, bottomArc)).toBeCloseTo(1, 1);

    // Quick 4-tool recent-tools wheel builds 4 distinct swap slots, excluding active tool unless Eraser
    const slotsForMarker = buildQuickRecentToolSlots(
      [
        { kind: 'brush', tool: StrokeTool.MARKER },
        { kind: 'fill' },
        { kind: 'brush', tool: StrokeTool.GLITTER },
        { kind: 'brush', tool: StrokeTool.SMUDGE },
        { kind: 'brush', tool: StrokeTool.WATERCOLOR },
      ],
      { kind: 'brush', tool: StrokeTool.MARKER },
      4,
    );
    expect(slotsForMarker).toHaveLength(4);
    expect(slotsForMarker[0]).toEqual({ kind: 'fill' });
    expect(slotsForMarker[1]).toEqual({ kind: 'brush', tool: StrokeTool.GLITTER });
    expect(slotsForMarker.some((s) => s.kind === 'brush' && s.tool === StrokeTool.MARKER)).toBe(false);

    const slotsForEraser = buildQuickRecentToolSlots(
      [
        { kind: 'brush', tool: StrokeTool.GLITTER },
        { kind: 'fill' },
      ],
      { kind: 'eraser' },
      4,
    );
    expect(slotsForEraser).toHaveLength(4);
    expect(slotsForEraser[0]).toEqual({ kind: 'brush', tool: StrokeTool.GLITTER });
    expect(slotsForEraser[1]).toEqual({ kind: 'fill' });

    const toolArc = computeQuickToolArcLayout({
      anchorX: 160,
      anchorY: 740,
      edge: 'bottom',
      viewportWidth: 375,
      viewportHeight: 812,
    });
    expect(resolveQuickToolArcIndex(toolArc.cx, toolArc.cy, toolArc, 4)).toBeNull();
    expect(resolveQuickToolArcIndex(toolArc.cx - toolArc.radius, toolArc.cy - 20, toolArc, 4)).toBe(0);
    expect(resolveQuickToolArcIndex(toolArc.cx - 28, toolArc.cy - toolArc.radius, toolArc, 4)).toBe(1);
    expect(resolveQuickToolArcIndex(toolArc.cx + 28, toolArc.cy - toolArc.radius, toolArc, 4)).toBe(2);
    expect(resolveQuickToolArcIndex(toolArc.cx + toolArc.radius, toolArc.cy - 20, toolArc, 4)).toBe(3);

    // Expanded tool-switch sound profiles cover all brush families distinctly
    expect(Object.keys(TOOL_SELECT_SOUND_PROFILES)).toEqual(
      expect.arrayContaining([
        'fill',
        'pencil',
        'pen',
        'marker',
        'crayon',
        'eraser',
        'charcoal',
        'watercolor',
        'airbrush',
        'smudge',
        'glitter',
        'neon',
        'splatter',
      ]),
    );

    // Brush Pen varies stroke width from drawing speed even with constant desktop mouse pressure
    const slowBrushPen = createMock2DContext(200, 200);
    const fastBrushPen = createMock2DContext(200, 200);
    renderCustomBrushStroke(
      slowBrushPen.ctx,
      null,
      {
        tool: StrokeTool.BRUSH_PEN,
        color: '#111827',
        opacity: 1,
        size: 0.05,
        seed: 101,
        points: [
          { x: 0.15, y: 0.5, pressure: 0.55, tilt: 0, dtMs: 0, twist: 0, azimuth: 0 },
          { x: 0.25, y: 0.5, pressure: 0.55, tilt: 0, dtMs: 60, twist: 0, azimuth: 0 },
          { x: 0.35, y: 0.5, pressure: 0.55, tilt: 0, dtMs: 60, twist: 0, azimuth: 0 },
        ],
      },
      200,
      200,
    );
    renderCustomBrushStroke(
      fastBrushPen.ctx,
      null,
      {
        tool: StrokeTool.BRUSH_PEN,
        color: '#111827',
        opacity: 1,
        size: 0.05,
        seed: 101,
        points: [
          { x: 0.15, y: 0.5, pressure: 0.55, tilt: 0, dtMs: 0, twist: 0, azimuth: 0 },
          { x: 0.5, y: 0.5, pressure: 0.55, tilt: 0, dtMs: 8, twist: 0, azimuth: 0 },
          { x: 0.85, y: 0.5, pressure: 0.55, tilt: 0, dtMs: 8, twist: 0, azimuth: 0 },
        ],
      },
      200,
      200,
    );
    const maxArcRadius = (ops: string[]) =>
      Math.max(
        0,
        ...ops
          .filter((op) => op.startsWith('A:'))
          .map((op) => Number(op.split(',')[2]) || 0),
      );
    expect(maxArcRadius(slowBrushPen.ops)).toBeGreaterThan(maxArcRadius(fastBrushPen.ops) * 1.4);

    // Live glitter shimmer: zero sparkles without glitter, deterministic bounded stars with glitter
    const nonGlitterArt = createNewArtwork({ sheetId: 'squirrel', sheetTitle: 'No Glitter' });
    expect(extractGlitterSparkles(nonGlitterArt.operations, 0, 200, 200)).toHaveLength(0);

    const glitterStroke = createStrokeOp({
      tool: StrokeTool.GLITTER,
      color: '#EC4899',
      opacity: 0.95,
      size: 0.05,
      seed: 4242,
      points: [
        { x: 0.1, y: 0.5, pressure: 0.7, tilt: 0 },
        { x: 0.5, y: 0.4, pressure: 0.8, tilt: 0 },
        { x: 0.9, y: 0.5, pressure: 0.7, tilt: 0 },
      ],
    });
    const sparkles = extractGlitterSparkles([glitterStroke], 1, 200, 200);
    expect(sparkles.length).toBeGreaterThan(2);
    expect(sparkles.length).toBeLessThanOrEqual(220);

    // Smudging across the right half suppresses sparkles there while keeping the left half shimmering
    const smudgeHalf = createStrokeOp({
      tool: StrokeTool.SMUDGE,
      color: '#000000',
      opacity: 0.75,
      size: 0.14,
      seed: 11,
      points: [
        { x: 0.5, y: 0.45, pressure: 0.7, tilt: 0 },
        { x: 0.95, y: 0.5, pressure: 0.7, tilt: 0 },
      ],
    });
    const afterSmudge = extractGlitterSparkles([glitterStroke, smudgeHalf], 2, 200, 200);
    expect(afterSmudge.length).toBeGreaterThan(0);
    expect(afterSmudge.length).toBeLessThan(sparkles.length);
    expect(afterSmudge.every((sp) => sp.x < 120)).toBe(true);

    // Covering the whole glitter stroke with an opaque Marker suppresses all shimmer
    const coverMarker = createStrokeOp({
      tool: StrokeTool.MARKER,
      color: '#1D4ED8',
      opacity: 1,
      size: 0.16,
      seed: 12,
      points: [
        { x: 0.05, y: 0.5, pressure: 0.8, tilt: 0 },
        { x: 0.5, y: 0.4, pressure: 0.8, tilt: 0 },
        { x: 0.95, y: 0.5, pressure: 0.8, tilt: 0 },
      ],
    });
    expect(extractGlitterSparkles([glitterStroke, coverMarker], 2, 200, 200)).toHaveLength(0);

    // A later solid Fill flooding over glitter suppresses shimmer on matching flat fill pixels
    const laterFill = createFillOp({ x: 0.5, y: 0.4, color: '#F0C828', opacity: 1 });
    const mockSolidFillCtx = createMock2DContext(200, 200).ctx; // getImageData returns uniform #F0C828 (240, 200, 40)
    expect(
      extractGlitterSparkles([glitterStroke, laterFill], 2, 200, 200, {
        paintCtx: mockSolidFillCtx,
      }),
    ).toHaveLength(0);

    const mockShimmer = createMock2DContext(200, 200);
    renderGlitterShimmerFrame(mockShimmer.ctx, sparkles, 1.25, 200, 200);
    expect(mockShimmer.ops[0]).toBe('clearRect');
    expect(mockShimmer.ops.length).toBeGreaterThan(2);

    const slidersHtml = renderToStaticMarkup(
      React.createElement(CanvasEdgeSliders, {
        side: 'right',
        isFillTool: false,
        activeTool: StrokeTool.WATERCOLOR,
        color: '#2563EB',
        size: 0.048,
        opacity: 0.68,
        canvasWidth: 1200,
        canvasScale: 0.6,
        onChangeSize: () => {},
        onChangeOpacity: () => {},
      }),
    );
    expect(slidersHtml).toContain('edge-right');
    expect(slidersHtml).toContain('role="slider"');
    expect(slidersHtml).toContain('aria-label="Opacity"');

    const smudgeSlidersHtml = renderToStaticMarkup(
      React.createElement(CanvasEdgeSliders, {
        side: 'right',
        isFillTool: false,
        activeTool: StrokeTool.SMUDGE,
        color: '#2563EB',
        size: 0.048,
        opacity: 0.75,
        canvasWidth: 1200,
        canvasScale: 0.6,
        onChangeSize: () => {},
        onChangeOpacity: () => {},
      }),
    );
    expect(smudgeSlidersHtml).toContain('aria-label="Intensity"');

    // Every Wave 1 brush has a distinct acoustic target profile instead of falling through to generic default
    const fallbackAcoustic = computeStrokeAcousticTargets(StrokeTool.UNSPECIFIED, 600, 0.65, 0.04);
    const wave1Tools = [
      StrokeTool.CHARCOAL,
      StrokeTool.OIL_PASTEL,
      StrokeTool.BRUSH_PEN,
      StrokeTool.MONOLINE,
      StrokeTool.WATERCOLOR,
      StrokeTool.AIRBRUSH,
      StrokeTool.SMUDGE,
      StrokeTool.GLITTER,
      StrokeTool.NEON,
      StrokeTool.RAINBOW,
      StrokeTool.SPLATTER,
    ];
    for (const tool of wave1Tools) {
      const target = computeStrokeAcousticTargets(tool, 600, 0.65, 0.04);
      expect(target).not.toEqual(fallbackAcoustic);
      expect(target.primaryGain).toBeGreaterThan(0);
    }
    expect(computeStrokeAcousticTargets(StrokeTool.AIRBRUSH, 600, 0.65, 0.04).primaryFreq).toBeGreaterThan(3000);
    expect(computeStrokeAcousticTargets(StrokeTool.GLITTER, 600, 0.65, 0.04).secondaryFreq).toBeGreaterThan(5000);
    expect(computeStrokeAcousticTargets(StrokeTool.CHARCOAL, 600, 0.65, 0.04).primaryFreq).toBeLessThan(
      computeStrokeAcousticTargets(StrokeTool.PENCIL, 600, 0.65, 0.04).primaryFreq,
    );

    // Action bar exposes darker & lighter shade step buttons alongside the active color wheel
    const dockHtml = renderToStaticMarkup(
      React.createElement(PencilKitDock, {
        activeTool: 'marker',
        activeBrush: StrokeTool.WATERCOLOR,
        color: '#38BDF8',
        opacity: 0.8,
        colorPickerOpen: false,
        brushPickerOpen: false,
        eyedropperActive: false,
        collapsed: false,
        dockAnchor: { rx: 0.5, ry: 0.95, edge: 'bottom', orientation: 'horizontal' },
        canUndo: true,
        canRedo: false,
        onChangeDockAnchor: () => {},
        onSelectTool: () => {},
        onTapActiveTool: () => {},
        onOpenBrushPicker: () => {},
        onOpenColorMixer: () => {},
        onQuickSelectColor: () => {},
        onToggleCollapsed: () => {},
        onUndo: () => {},
        onRedo: () => {},
      }),
    );
    expect(dockHtml).toContain('pk-tool-primary');
    expect(dockHtml).not.toContain('pk-size-btn');
    expect(dockHtml).not.toContain('pk-opacity-btn');
    expect(dockHtml).not.toContain('pk-tools-menu-btn');
    expect(dockHtml).not.toContain('pk-shade-dot-darker');
    expect(dockHtml).not.toContain('pk-shade-dot-lighter');
    expect(dockHtml).not.toContain('pk-brush-drawer-chevron');

    // QuickValueArc size & opacity arc mappings stay monotonic and respect opacity detents
    expect(mapArcTToSize(0, 0.005, 0.12, 0.001)).toBe(0.005);
    expect(mapArcTToSize(1, 0.005, 0.12, 0.001)).toBe(0.12);
    const midSize = mapArcTToSize(0.5, 0.005, 0.12, 0.001);
    expect(midSize).toBeGreaterThan(0.005);
    expect(midSize).toBeLessThan(0.06);
    expect(mapSizeToArcT(midSize, 0.005, 0.12)).toBeCloseTo(0.5, 1);
    expect(mapArcTToOpacity(0)).toBe(0.08);
    expect(mapArcTToOpacity(1)).toBe(1);
    expect(mapArcTToOpacity(mapOpacityToArcT(0.51))).toBe(0.5);
    expect(mapArcTToOpacity(mapOpacityToArcT(0.74))).toBe(0.75);

    // QuickEraserArc exposes strictly increasing Fine/Medium/Wide presets + Clear Page
    const eraserActions = buildQuickEraserActions();
    expect(eraserActions).toHaveLength(4);
    expect(eraserActions[0].kind).toBe('size');
    expect(eraserActions[1].kind).toBe('size');
    expect(eraserActions[2].kind).toBe('size');
    expect(eraserActions[3].kind).toBe('clear');
    if (
      eraserActions[0].kind === 'size' &&
      eraserActions[1].kind === 'size' &&
      eraserActions[2].kind === 'size'
    ) {
      expect(eraserActions[0].size).toBeLessThan(eraserActions[1].size);
      expect(eraserActions[1].size).toBeLessThan(eraserActions[2].size);
    }
  });

  it('smudge interacts cleanly across all 14 drawing tools on Dark-on-Light and Light-on-Dark canvases', () => {
    const createPixelSurface = (w: number, h: number) => {
      const buf = new Uint8ClampedArray(w * h * 4);
      const canvas = { width: w, height: h } as unknown as HTMLCanvasElement;
      const fillRectRgba = (
        x0: number,
        y0: number,
        x1: number,
        y1: number,
        r: number,
        g: number,
        b: number,
        a: number,
      ) => {
        const ax = Math.max(0, Math.floor(x0));
        const ay = Math.max(0, Math.floor(y0));
        const bx = Math.min(w, Math.ceil(x1));
        const by = Math.min(h, Math.ceil(y1));
        for (let y = ay; y < by; y++) {
          for (let x = ax; x < bx; x++) {
            const o = (y * w + x) * 4;
            buf[o] = r;
            buf[o + 1] = g;
            buf[o + 2] = b;
            buf[o + 3] = a;
          }
        }
      };
      const compositeOverRgba = (
        x0: number,
        y0: number,
        x1: number,
        y1: number,
        sr: number,
        sg: number,
        sb: number,
        saByte: number,
      ) => {
        const sa = saByte / 255;
        const ax = Math.max(0, Math.floor(x0));
        const ay = Math.max(0, Math.floor(y0));
        const bx = Math.min(w, Math.ceil(x1));
        const by = Math.min(h, Math.ceil(y1));
        for (let y = ay; y < by; y++) {
          for (let x = ax; x < bx; x++) {
            const o = (y * w + x) * 4;
            const da = buf[o + 3] / 255;
            const outA = sa + da * (1 - sa);
            if (outA <= 1e-6) continue;
            buf[o] = Math.round((sr * sa + buf[o] * da * (1 - sa)) / outA);
            buf[o + 1] = Math.round((sg * sa + buf[o + 1] * da * (1 - sa)) / outA);
            buf[o + 2] = Math.round((sb * sa + buf[o + 2] * da * (1 - sa)) / outA);
            buf[o + 3] = Math.round(outA * 255);
          }
        }
      };
      const ctx = {
        canvas,
        getImageData(sx: number, sy: number, sw: number, sh: number) {
          const out = new Uint8ClampedArray(sw * sh * 4);
          for (let y = 0; y < sh; y++) {
            const py = sy + y;
            if (py < 0 || py >= h) continue;
            for (let x = 0; x < sw; x++) {
              const px = sx + x;
              if (px < 0 || px >= w) continue;
              const srcO = (py * w + px) * 4;
              const dstO = (y * sw + x) * 4;
              out[dstO] = buf[srcO];
              out[dstO + 1] = buf[srcO + 1];
              out[dstO + 2] = buf[srcO + 2];
              out[dstO + 3] = buf[srcO + 3];
            }
          }
          return { width: sw, height: sh, data: out };
        },
        putImageData(img: { width: number; height: number; data: Uint8ClampedArray }, dx: number, dy: number) {
          for (let y = 0; y < img.height; y++) {
            const py = dy + y;
            if (py < 0 || py >= h) continue;
            for (let x = 0; x < img.width; x++) {
              const px = dx + x;
              if (px < 0 || px >= w) continue;
              const srcO = (y * img.width + x) * 4;
              const dstO = (py * w + px) * 4;
              buf[dstO] = img.data[srcO];
              buf[dstO + 1] = img.data[srcO + 1];
              buf[dstO + 2] = img.data[srcO + 2];
              buf[dstO + 3] = img.data[srcO + 3];
            }
          }
        },
      } as unknown as CanvasRenderingContext2D;
      return { buf, canvas, ctx, fillRectRgba, compositeOverRgba };
    };

    const makeLinePts = (x0: number, y0: number, x1: number, y1: number, n = 18) =>
      Array.from({ length: n }, (_, i) => {
        const t = i / (n - 1);
        return {
          x: x0 + (x1 - x0) * t,
          y: y0 + (y1 - y0) * t,
          pressure: 0.72,
          tilt: 0.2,
          dtMs: i === 0 ? 0 : 12,
        };
      });

    // 1. Verify every concrete non-eraser/non-smudge tool (all 14 drawing tools) on both backdrops
    const drawableTools = ALL_CONCRETE_STROKE_TOOLS.filter(
      (t) => t !== StrokeTool.ERASER && t !== StrokeTool.SMUDGE,
    );
    expect(drawableTools).toHaveLength(14);

    for (const tool of drawableTools) {
      const spec = getBrushRuntimeSpec(tool);
      const strokeAlphaByte = Math.round(
        (tool === StrokeTool.WATERCOLOR
          ? 0.25
          : tool === StrokeTool.AIRBRUSH
            ? 0.55
            : spec.defaultOpacity) * 255,
      );

      // Dark on Light paper (transparent canvas)
      const lightSurf = createPixelSurface(160, 100);
      lightSurf.fillRectRgba(12, 38, 148, 60, 30, 58, 138, strokeAlphaByte);
      renderCustomBrushStroke(
        lightSurf.ctx,
        lightSurf.canvas,
        {
          tool: StrokeTool.SMUDGE,
          color: '#000000',
          opacity: 0.85,
          size: 0.14,
          seed: 700 + tool,
          points: makeLinePts(0.5, 0.15, 0.5, 0.85),
        },
        160,
        100,
      );
      // Core along the smudge path must never darken past original alpha or get erased below it
      const coreAlpha = lightSurf.buf[(49 * 160 + 80) * 4 + 3];
      expect(coreAlpha).toBeGreaterThanOrEqual(strokeAlphaByte - 2);
      expect(coreAlpha).toBeLessThanOrEqual(strokeAlphaByte + 2);
      // Exit side below the stroke (y = 70) must receive dragged pigment
      const exitAlpha = lightSurf.buf[(70 * 160 + 80) * 4 + 3];
      expect(exitAlpha).toBeGreaterThan(Math.min(18, Math.floor(strokeAlphaByte * 0.25)));

      // Light on Dark fill (opaque #18181B canvas + #38BDF8 stroke)
      const darkSurf = createPixelSurface(160, 100);
      darkSurf.fillRectRgba(0, 0, 160, 100, 24, 24, 27, 255);
      darkSurf.compositeOverRgba(12, 38, 148, 60, 56, 189, 248, strokeAlphaByte);
      renderCustomBrushStroke(
        darkSurf.ctx,
        darkSurf.canvas,
        {
          tool: StrokeTool.SMUDGE,
          color: '#000000',
          opacity: 0.75,
          size: 0.14,
          seed: 800 + tool,
          points: makeLinePts(0.5, 0.48, 0.5, 0.88),
        },
        160,
        100,
      );
      // Pull-out below the light stroke must carry bright blue channel onto dark #18181B
      const darkExitBlue = darkSurf.buf[(70 * 160 + 80) * 4 + 2];
      expect(darkExitBlue).toBeGreaterThan(42);
    }

    // 2. Regression: scrubbing translucent black Watercolor (alpha 64/255) 4x back-and-forth never darkens
    const wcSurf = createPixelSurface(160, 100);
    wcSurf.fillRectRgba(16, 20, 144, 80, 0, 0, 0, 64);
    const scrubPts = [
      ...makeLinePts(0.25, 0.5, 0.75, 0.5, 14),
      ...makeLinePts(0.75, 0.5, 0.25, 0.5, 14),
      ...makeLinePts(0.25, 0.5, 0.75, 0.5, 14),
      ...makeLinePts(0.75, 0.5, 0.25, 0.5, 14),
    ];
    renderCustomBrushStroke(
      wcSurf.ctx,
      wcSurf.canvas,
      {
        tool: StrokeTool.SMUDGE,
        color: '#000000',
        opacity: 0.65,
        size: 0.16,
        seed: 901,
        points: scrubPts,
      },
      160,
      100,
    );
    let maxWcAlpha = 0;
    for (let y = 20; y < 80; y++) {
      for (let x = 16; x < 144; x++) {
        maxWcAlpha = Math.max(maxWcAlpha, wcSurf.buf[(y * 160 + x) * 4 + 3]);
      }
    }
    expect(maxWcAlpha).toBeLessThanOrEqual(66);

    // 3. Regression: crossing Neon (14% halo -> 52% mid -> 96% white core) from empty paper at 95% intensity
    //    must NOT erase a white hole through Neon and MUST drag glowing pigment out onto paper
    const neonSurf = createPixelSurface(160, 100);
    neonSurf.compositeOverRgba(12, 26, 148, 74, 48, 110, 245, 36); // 14% outer halo
    neonSurf.compositeOverRgba(12, 36, 148, 64, 48, 110, 245, 133); // 52% mid glow
    neonSurf.compositeOverRgba(12, 44, 148, 56, 245, 248, 255, 245); // 96% white filament core
    renderCustomBrushStroke(
      neonSurf.ctx,
      neonSurf.canvas,
      {
        tool: StrokeTool.SMUDGE,
        color: '#000000',
        opacity: 0.95,
        size: 0.14,
        seed: 902,
        points: makeLinePts(0.5, 0.10, 0.5, 0.92, 24),
      },
      160,
      100,
    );
    const neonCoreAlpha = neonSurf.buf[(50 * 160 + 80) * 4 + 3];
    const neonExitAlpha = neonSurf.buf[(82 * 160 + 80) * 4 + 3];
    expect(neonCoreAlpha).toBeGreaterThanOrEqual(240);
    expect(neonExitAlpha).toBeGreaterThan(25);
  });

  it('batches Glitter/Splatter fills, bounds shimmer getImageData readbacks, and caches heavy glitter artworks', () => {
    const densePts = Array.from({ length: 400 }, (_, i) => ({
      x: 0.1 + (i / 399) * 0.8,
      y: 0.25 + Math.sin(i * 0.08) * 0.2,
      pressure: 0.75,
      tilt: 0,
      dtMs: 8,
      twist: 0,
      azimuth: 0,
    }));

    // 1. Batched Glitter & Splatter: 400-point large strokes emit < 300 fill() calls (vs ~10,000 unbatched)
    const glitterMock = createMock2DContext(1600, 1600);
    renderCustomBrushStroke(
      glitterMock.ctx,
      null,
      {
        tool: StrokeTool.GLITTER,
        color: '#8B5CF6',
        opacity: 0.95,
        size: 0.12,
        seed: 515,
        points: densePts,
      },
      1600,
      1600,
    );
    const glitterFills = glitterMock.ops.filter((op) => op.startsWith('fill:')).length;
    expect(glitterFills).toBeGreaterThan(0);
    expect(glitterFills).toBeLessThan(120);

    const splatterMock = createMock2DContext(1600, 1600);
    renderCustomBrushStroke(
      splatterMock.ctx,
      null,
      {
        tool: StrokeTool.SPLATTER,
        color: '#3B82F6',
        opacity: 0.9,
        size: 0.12,
        seed: 516,
        points: densePts,
      },
      1600,
      1600,
    );
    const splatterFills = splatterMock.ops.filter((op) => op.startsWith('fill:')).length;
    expect(splatterFills).toBeGreaterThan(0);
    expect(splatterFills).toBeLessThan(80);

    // 2. extractGlitterSparkles performs at most ONE getImageData GPU readback per canvas
    const heavyGlitterOps = Array.from({ length: 16 }, (_, idx) =>
      createStrokeOp({
        tool: StrokeTool.GLITTER,
        color: '#8B5CF6',
        opacity: 0.95,
        size: 0.12,
        seed: 100 + idx,
        points: densePts,
      }),
    );
    let paintReadbacks = 0;
    const countingCtx = {
      getImageData: (_x: number, _y: number, w: number, h: number) => {
        paintReadbacks++;
        const data = new Uint8ClampedArray(w * h * 4);
        for (let p = 0; p < data.length; p += 4) {
          data[p] = 140;
          data[p + 1] = 110;
          data[p + 2] = 245;
          data[p + 3] = 220;
        }
        return { data, width: w, height: h };
      },
    } as unknown as CanvasRenderingContext2D;
    const sparkles = extractGlitterSparkles(heavyGlitterOps, heavyGlitterOps.length, 1600, 1600, {
      paintCtx: countingCtx,
    });
    expect(sparkles.length).toBeGreaterThan(0);
    expect(paintReadbacks).toBe(1);

    // 3. Heavy Glitter/Splatter artworks trigger persisted base + exact-cursor snapshots
    expect(estimateOperationRenderCost(heavyGlitterOps[0])).toBeGreaterThan(10);
    expect(computePersistedSnapshotTargetStep(heavyGlitterOps.length, heavyGlitterOps)).toBeGreaterThan(0);
    expect(shouldPersistExactCursorSnapshot(1, [heavyGlitterOps[0]])).toBe(true);
    const simpleMarkerOp = createStrokeOp({
      tool: StrokeTool.MARKER,
      color: '#2563EB',
      opacity: 0.8,
      size: 0.032,
      seed: 1,
      points: [
        { x: 0.1, y: 0.2, pressure: 0.5, tilt: 0 },
        { x: 0.4, y: 0.5, pressure: 0.5, tilt: 0 },
      ],
    });
    expect(shouldPersistExactCursorSnapshot(1, [simpleMarkerOp])).toBe(false);

    // 4. Smudge batch replay performs 1 getImageData + 1 putImageData per stroke (not 1 per point)
    let smudgeReads = 0;
    let smudgeWrites = 0;
    const smudgeMockCtx = {
      canvas: { width: 1200, height: 1200 },
      getImageData: (_x: number, _y: number, w: number, h: number) => {
        smudgeReads++;
        const data = new Uint8ClampedArray(w * h * 4);
        data.fill(180);
        return { data, width: w, height: h };
      },
      putImageData: () => {
        smudgeWrites++;
      },
    } as unknown as CanvasRenderingContext2D;
    renderCustomBrushStroke(
      smudgeMockCtx,
      smudgeMockCtx.canvas,
      {
        tool: StrokeTool.SMUDGE,
        color: '#000000',
        opacity: 0.75,
        size: 0.28,
        seed: 707,
        points: densePts,
      },
      1200,
      1200,
    );
    expect(smudgeReads).toBe(1);
    expect(smudgeWrites).toBe(1);
  });
});
