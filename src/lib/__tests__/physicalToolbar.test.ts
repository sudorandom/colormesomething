import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { StrokeTool } from '../../gen/coloring/v1/artwork_pb';
import { PencilKitDock } from '../../components/PencilKitDock';
import {
  ensureFullColorNames,
  findColorByName,
  getColorName,
  getColorNameDatabaseSize,
  peekColorName,
} from '../colorNames';
import { DEFAULT_DOCK_ANCHOR } from '../dockLayout';
import {
  createStarterDockToolSlots,
  duplicateDockToolSlot,
  pickColorForNewDockTool,
  reorderDockToolSlots,
  resolveRestoredDockPalette,
  swapDockToolSlotKind,
  type DockToolSlotItem,
} from '../dockTools';
import {
  createInitialRulerState,
  findRulerEdgeSnap,
  projectPointToRulerEdge,
  snapRulerAngle,
} from '../rulerGeometry';
import {
  buildProtoToolState,
  DEFAULT_TOOL_OPACITIES,
  DEFAULT_TOOL_SIZES,
  isProtoToolStateEqual,
  parseProtoToolState,
  type StoredStudioToolState,
} from '../studioPrefs';

describe('perceptual color naming', () => {
  it('names exact and arbitrary hex colors from color-name-list/bestof', () => {
    expect(getColorName('#FFFFFF')).toBe('White');
    expect(getColorName('#000000')).toBe('Black');
    // Distinct colors should resolve to distinct, non-empty human-readable names
    const redName = getColorName('#E63946');
    const blueName = getColorName('#1FA2D6');
    expect(redName.length).toBeGreaterThan(2);
    expect(blueName.length).toBeGreaterThan(2);
    expect(redName).not.toBe(blueName);
    // Repeated lookups stay deterministic and cached
    expect(getColorName('#1fa2d6')).toBe(blueName);
    expect(peekColorName('#1FA2D6')).toBe(blueName);
  });

  it('supports O(1) peekColorName without forcing nearest-neighbor work for uncached colors', () => {
    const freshHex = '#7A4C91';
    expect(peekColorName(freshHex)).toBeNull();
    const resolved = getColorName(freshHex);
    expect(resolved.length).toBeGreaterThan(2);
    expect(peekColorName(freshHex)).toBe(resolved);
  });

  it('reverse-looks up colors by typed name (exact, prefix, and substring)', () => {
    expect(findColorByName('white')?.hex).toBe('#FFFFFF');
    expect(findColorByName('Black')?.hex).toBe('#000000');
    const flirt = findColorByName('flirt');
    expect(flirt).not.toBeNull();
    expect(flirt?.name.toLowerCase()).toContain('flirt');
    expect(findColorByName('#1FA2D6')).toBeNull();
    expect(findColorByName('a')).toBeNull();
  });

  it('lazily upgrades to the full ~32,000-entry color-name-list database', async () => {
    const loaded = await ensureFullColorNames();
    expect(loaded).toBe(true);
    expect(getColorNameDatabaseSize()).toBeGreaterThan(25000);
    expect(getColorName('#FFFFFF')).toBe('White');
    expect(getColorName('#000000')).toBe('Black');
  });
});

describe('per-drawing dock tool palette & protobuf roundtrip', () => {
  it('seeds a 4-tool starter palette (fill, brush pen, pencil, crayon)', () => {
    const slots = createStarterDockToolSlots(['#E63946', '#1FA2D6', '#F77F00', '#43AA8B']);
    expect(slots).toHaveLength(4);
    expect(slots[0].kind).toBe('fill');
    expect(slots[1].brush).toBe(StrokeTool.BRUSH_PEN);
    expect(slots[2].brush).toBe(StrokeTool.PENCIL);
    expect(slots[3].brush).toBe(StrokeTool.CRAYON);
    expect(slots[0].color).toBe('#E63946');
    expect(slots[1].color).toBe('#1FA2D6');
    expect(slots[2].color).toBe('#F77F00');
    expect(slots[3].color).toBe('#43AA8B');
  });

  it('picks an unused palette color when adding a new tool', () => {
    const existing: DockToolSlotItem[] = [
      { id: 's1', kind: 'brush', brush: StrokeTool.MARKER, color: '#E63946', size: 0.03, opacity: 0.8 },
      { id: 's2', kind: 'brush', brush: StrokeTool.PENCIL, color: '#1FA2D6', size: 0.016, opacity: 0.8 },
    ];
    expect(pickColorForNewDockTool(existing, ['#E63946', '#1FA2D6', '#F77F00'])).toBe('#F77F00');
  });

  it('roundtrips dockSlots and activeSlotId through protobuf ToolState', () => {
    const slots: DockToolSlotItem[] = [
      { id: 'slot-fill', kind: 'fill', color: '#E63946', size: 0.032, opacity: 1 },
      { id: 'slot-marker-a', kind: 'brush', brush: StrokeTool.MARKER, color: '#F77F00', size: 0.036, opacity: 0.85 },
      { id: 'slot-marker-b', kind: 'brush', brush: StrokeTool.MARKER, color: '#1FA2D6', size: 0.024, opacity: 0.9 },
    ];
    const state: StoredStudioToolState = {
      dockTool: 'marker',
      activeBrush: StrokeTool.MARKER,
      color: '#1FA2D6',
      toolSizes: { ...DEFAULT_TOOL_SIZES },
      toolOpacities: { ...DEFAULT_TOOL_OPACITIES },
      dockSlots: slots,
      activeSlotId: 'slot-marker-b',
    };

    const proto = buildProtoToolState(state);
    expect(proto.dockSlots).toHaveLength(3);
    expect(proto.activeSlotId).toBe('slot-marker-b');

    const parsed = parseProtoToolState(proto);
    expect(parsed).not.toBeNull();
    expect(parsed?.dockSlots).toHaveLength(3);
    expect(parsed?.dockSlots?.[1].color).toBe('#F77F00');
    expect(parsed?.dockSlots?.[2].color).toBe('#1FA2D6');
    expect(parsed?.activeSlotId).toBe('slot-marker-b');
    expect(isProtoToolStateEqual(proto, state)).toBe(true);
  });

  it('restores saved slots or falls back to starter slots for legacy drawings', () => {
    const legacy = resolveRestoredDockPalette({
      paletteColors: ['#E63946', '#1FA2D6'],
      dockTool: 'brush' as unknown as 'marker',
      activeBrush: StrokeTool.WATERCOLOR,
      color: '#1FA2D6',
    });
    expect(legacy.slots.some((s) => s.kind === 'brush' && s.brush === StrokeTool.WATERCOLOR)).toBe(true);
    expect(legacy.activeSlotId).not.toBeNull();
  });

  it('swaps an existing tool slot type in place while preserving its exact color', () => {
    const initial: DockToolSlotItem[] = [
      { id: 's-crayon', kind: 'brush', brush: StrokeTool.CRAYON, color: '#1FA2D6', size: 0.04, opacity: 0.85 },
      { id: 's-marker', kind: 'brush', brush: StrokeTool.MARKER, color: '#F77F00', size: 0.032, opacity: 0.9 },
    ];
    const { slots, updated } = swapDockToolSlotKind(initial, 's-crayon', {
      kind: 'brush',
      brush: StrokeTool.PEN,
    });
    expect(updated).not.toBeNull();
    expect(updated?.id).toBe('s-crayon');
    expect(updated?.brush).toBe(StrokeTool.PEN);
    expect(updated?.color).toBe('#1FA2D6');
    expect(slots[0].brush).toBe(StrokeTool.PEN);
    expect(slots[0].color).toBe('#1FA2D6');
    expect(slots[1]).toEqual(initial[1]);
  });

  it('reorders dock tool slots cleanly without mutating the original array', () => {
    const initial: DockToolSlotItem[] = [
      { id: 'a', kind: 'fill', color: '#E63946', size: 0.032, opacity: 1 },
      { id: 'b', kind: 'brush', brush: StrokeTool.PENCIL, color: '#1FA2D6', size: 0.016, opacity: 0.8 },
      { id: 'c', kind: 'brush', brush: StrokeTool.MARKER, color: '#F77F00', size: 0.032, opacity: 0.9 },
    ];
    const reordered = reorderDockToolSlots(initial, 'c', 0);
    expect(reordered.map((s) => s.id)).toEqual(['c', 'a', 'b']);
    expect(initial.map((s) => s.id)).toEqual(['a', 'b', 'c']);
  });

  it('duplicates a dock tool slot right beside the original with identical properties', () => {
    const initial: DockToolSlotItem[] = [
      { id: 'a', kind: 'brush', brush: StrokeTool.CRAYON, color: '#1FA2D6', size: 0.04, opacity: 0.85 },
      { id: 'b', kind: 'brush', brush: StrokeTool.MARKER, color: '#F77F00', size: 0.032, opacity: 0.9 },
    ];
    const { slots, duplicated } = duplicateDockToolSlot(initial, 'a');
    expect(duplicated).not.toBeNull();
    expect(slots).toHaveLength(3);
    expect(slots[1].id).toBe(duplicated?.id);
    expect(slots[1].id).not.toBe('a');
    expect(slots[1].brush).toBe(StrokeTool.CRAYON);
    expect(slots[1].color).toBe('#1FA2D6');
    expect(slots[2].id).toBe('b');
  });
});

describe('physical ruler geometry', () => {
  it('magnetically snaps near multiples of 45 degrees', () => {
    expect(snapRulerAngle(2.1)).toEqual({ angleDeg: 0, snapped: true });
    expect(snapRulerAngle(43.5)).toEqual({ angleDeg: 45, snapped: true });
    expect(snapRulerAngle(88.2)).toEqual({ angleDeg: 90, snapped: true });
    expect(snapRulerAngle(22)).toEqual({ angleDeg: 22, snapped: false });
  });

  it('snaps pointer-down near ruler edges and projects strokes straight along the locked edge', () => {
    const ruler = { ...createInitialRulerState(1000, 800), visible: true, x: 500, y: 400, angleDeg: 0, length: 400, thickness: 50 };
    // Top edge is at y = 375
    const snap = findRulerEdgeSnap(520, 368, ruler);
    expect(snap).not.toBeNull();
    expect(snap?.edgeSign).toBe(-1);
    expect(Math.round(snap!.projectedY)).toBe(374);

    // Away from ruler does not snap
    expect(findRulerEdgeSnap(520, 200, ruler)).toBeNull();

    // Projecting along locked edge keeps Y strictly constant for horizontal ruler
    const p = projectPointToRulerEdge(640, 340, ruler, -1);
    expect(Math.round(p.x)).toBe(640);
    expect(Math.round(p.y)).toBe(374);
  });
});

describe('PencilKitDock multi-slot physical rendering', () => {
  it('renders multi-slot tools with shared color, color wheel, 4 recent swatches, ruler toggle, and add button', () => {
    const slots: DockToolSlotItem[] = [
      { id: 's1', kind: 'brush', brush: StrokeTool.BRUSH_PEN, color: '#F77F00', size: 0.03, opacity: 0.9 },
      { id: 's2', kind: 'brush', brush: StrokeTool.MARKER, color: '#1FA2D6', size: 0.032, opacity: 0.9 },
    ];
    const html = renderToStaticMarkup(
      createElement(PencilKitDock, {
        activeTool: 'marker',
        activeBrush: StrokeTool.BRUSH_PEN,
        toolSlots: slots,
        activeSlotId: 's1',
        canAddTool: true,
        rulerVisible: true,
        color: '#F77F00',
        recentColors: ['#1FA2D6', '#E63946', '#43AA8B', '#7B2CBF'],
        opacity: 0.9,
        colorPickerOpen: false,
        brushPickerOpen: false,
        eyedropperActive: false,
        collapsed: false,
        dockAnchor: DEFAULT_DOCK_ANCHOR,
        canUndo: false,
        canRedo: false,
        onChangeDockAnchor: () => {},
        onSelectTool: () => {},
        onSelectSlot: () => {},
        onTapActiveSlot: () => {},
        onToggleRuler: () => {},
        onTapActiveTool: () => {},
        onOpenBrushPicker: () => {},
        onOpenColorMixer: () => {},
        onToggleCollapsed: () => {},
        onUndo: () => {},
        onRedo: () => {},
      }),
    );

    expect(html).toContain('viewBox="0 0 44 120"');
    // Color wheel & recent swatches include color names; tool slots do not
    expect(html).toContain(`title="Colors (${getColorName('#F77F00')})"`);
    expect(html).toContain(getColorName('#1FA2D6'));
    expect(html).not.toContain(`Brush Pen · ${getColorName('#F77F00')}`);
    expect(html).toContain('pk-wheel-btn');
    const recentSwatches = html.match(/class="pk-recent-swatch /g) ?? [];
    expect(recentSwatches).toHaveLength(4);
    expect(html).toContain('pk-tool-ruler selected');
    expect(html).toContain('pk-add-tool-btn');
  });
});
