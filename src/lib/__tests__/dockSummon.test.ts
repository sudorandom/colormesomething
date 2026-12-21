import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { StrokeTool } from '../../gen/coloring/v1/artwork_pb';
import { PencilKitDock } from '../../components/PencilKitDock';
import { sampleQuickShadeColor } from '../../components/QuickColorArc';
import {
  areSimilarColorShades,
  buildAutoPaletteSwatches,
  buildDockRecentColors,
} from '../color';
import { I18nProvider } from '../i18n';
import {
  computeClampedDockRect,
  computeDockFlickVelocity,
  computeFlickEdgeAnchor,
  computeSummonedDockAnchor,
  createTripleTapState,
  DEFAULT_DOCK_ANCHOR,
  handleTripleTapDown,
  handleTripleTapUp,
  recordTripleTapOp,
  shouldKeepSummonedDockOnDrop,
  type DockAnchor,
  type ViewportRect,
} from '../dockLayout';

describe('Triple-click dock summon layout & gesture detection', () => {
  const vp: ViewportRect = {
    width: 1024,
    height: 768,
    safeTop: 0,
    safeBottom: 0,
    safeLeft: 0,
    safeRight: 0,
  };

  it('positions a summoned horizontal dock beside the tap point and stays inside safe bounds', () => {
    const mid = computeSummonedDockAnchor({ x: 500, y: 360 }, 360, 66, DEFAULT_DOCK_ANCHOR, vp);
    expect(mid.orientation).toBe('horizontal');
    expect(mid.edge).toBe('bottom');
    const midRect = computeClampedDockRect(mid, 360, 66, vp);
    expect(midRect.top).toBeGreaterThanOrEqual(360);
    expect(midRect.left).toBeGreaterThanOrEqual(12);
    expect(midRect.left + midRect.width).toBeLessThanOrEqual(vp.width - 12);

    // Near bottom of screen: flips above tap point with edge='top'
    const nearBottom = computeSummonedDockAnchor(
      { x: 50, y: 740 },
      360,
      66,
      DEFAULT_DOCK_ANCHOR,
      vp,
    );
    expect(nearBottom.orientation).toBe('horizontal');
    expect(nearBottom.edge).toBe('top');
    const bottomRect = computeClampedDockRect(nearBottom, 360, 66, vp);
    expect(bottomRect.top + bottomRect.height).toBeLessThanOrEqual(740);
    expect(bottomRect.left).toBeGreaterThanOrEqual(12);
  });

  it('preserves vertical orientation when summoning a vertical dock near screen edges', () => {
    const vertAnchor: DockAnchor = { rx: 0, ry: 0.5, edge: 'left', orientation: 'vertical' };
    const rightSide = computeSummonedDockAnchor({ x: 960, y: 400 }, 66, 360, vertAnchor, vp);
    expect(rightSide.orientation).toBe('vertical');
    expect(rightSide.edge).toBe('left');
    const rect = computeClampedDockRect(rightSide, 66, 360, vp);
    expect(rect.left + rect.width).toBeLessThanOrEqual(960);
    expect(rect.top).toBeGreaterThanOrEqual(56);
    expect(rect.top + rect.height).toBeLessThanOrEqual(vp.height - 12);
  });

  it('triggers on 3 rapid taps in place, returns rollbackOpIds from taps 1 & 2, and resets', () => {
    const state = createTripleTapState();

    // Tap 1
    expect(
      handleTripleTapDown(state, { pointerId: 1, pointerType: 'mouse', x: 300, y: 240, now: 100 }),
    ).toEqual({ triggered: false });
    recordTripleTapOp(state, 1, 'op-tap-1');
    handleTripleTapUp(state, { pointerId: 1, x: 302, y: 241, now: 140, cancelled: false });

    // Tap 2
    expect(
      handleTripleTapDown(state, { pointerId: 1, pointerType: 'mouse', x: 305, y: 244, now: 260 }),
    ).toEqual({ triggered: false });
    recordTripleTapOp(state, 1, 'op-tap-2');
    handleTripleTapUp(state, { pointerId: 1, x: 306, y: 244, now: 300, cancelled: false });

    // Tap 3 -> triggers immediately on pointerdown with both accidental ops to roll back
    const res = handleTripleTapDown(state, {
      pointerId: 1,
      pointerType: 'mouse',
      x: 308,
      y: 246,
      now: 440,
    });
    expect(res).toEqual({
      triggered: true,
      x: 308,
      y: 246,
      rollbackOpIds: ['op-tap-1', 'op-tap-2'],
    });
    expect(state.completedTaps).toBe(0);
    expect(state.rollbackOpIds).toEqual([]);
  });

  it('rejects slow gaps, dragged strokes, holds, or far-apart taps', () => {
    const state = createTripleTapState();

    // Tap 1 + Tap 2, then slow gap -> does NOT trigger
    handleTripleTapDown(state, { pointerId: 1, pointerType: 'touch', x: 200, y: 200, now: 100 });
    handleTripleTapUp(state, { pointerId: 1, x: 200, y: 200, now: 130, cancelled: false });
    handleTripleTapDown(state, { pointerId: 2, pointerType: 'touch', x: 204, y: 202, now: 260 });
    handleTripleTapUp(state, { pointerId: 2, x: 204, y: 202, now: 290, cancelled: false });
    expect(
      handleTripleTapDown(state, { pointerId: 3, pointerType: 'touch', x: 204, y: 202, now: 900 }),
    ).toEqual({ triggered: false });

    // Dragged move on tap 2 resets sequence
    handleTripleTapUp(state, { pointerId: 3, x: 204, y: 202, now: 940, cancelled: false });
    handleTripleTapDown(state, { pointerId: 4, pointerType: 'touch', x: 204, y: 202, now: 1050 });
    handleTripleTapUp(state, { pointerId: 4, x: 250, y: 202, now: 1090, cancelled: false });
    expect(state.completedTaps).toBe(0);

    // Far-apart 3rd tap resets instead of triggering
    handleTripleTapDown(state, { pointerId: 5, pointerType: 'pen', x: 100, y: 100, now: 2000 });
    handleTripleTapUp(state, { pointerId: 5, x: 100, y: 100, now: 2030, cancelled: false });
    handleTripleTapDown(state, { pointerId: 5, pointerType: 'pen', x: 104, y: 102, now: 2150 });
    handleTripleTapUp(state, { pointerId: 5, x: 104, y: 102, now: 2180, cancelled: false });
    expect(
      handleTripleTapDown(state, { pointerId: 5, pointerType: 'pen', x: 240, y: 240, now: 2300 }),
    ).toEqual({ triggered: false });
  });

  it('applies is-summoned visual state on PencilKitDock when temporarily summoned', () => {
    const baseProps = {
      activeTool: 'fill' as const,
      activeBrush: StrokeTool.MARKER as const,
      color: '#FF3B30',
      opacity: 1,
      colorPickerOpen: false,
      brushPickerOpen: false,
      eyedropperActive: false,
      collapsed: false,
      dockAnchor: DEFAULT_DOCK_ANCHOR,
      canUndo: true,
      canRedo: false,
      onChangeDockAnchor: () => {},
      onSelectTool: () => {},
      onTapActiveTool: () => {},
      onOpenBrushPicker: () => {},
      onOpenColorMixer: () => {},
      onToggleCollapsed: () => {},
      onUndo: () => {},
      onRedo: () => {},
    };

    const summonedHtml = renderToStaticMarkup(
      createElement(
        I18nProvider,
        null,
        createElement(PencilKitDock, { ...baseProps, isSummoned: true }),
      ),
    );
    expect(summonedHtml).toContain('is-summoned');

    const normalHtml = renderToStaticMarkup(
      createElement(
        I18nProvider,
        null,
        createElement(PencilKitDock, { ...baseProps, isSummoned: false }),
      ),
    );
    expect(normalHtml).not.toContain('is-summoned');
  });

  it('dismisses a summoned dock on a true release flick and keeps it when settled before letting go', () => {
    // True flick: still moving fast right up to release -> returns to previous home
    expect(
      shouldKeepSummonedDockOnDrop({
        trail: [
          { x: 400, y: 400, t: 1000 },
          { x: 425, y: 410, t: 1030 },
          { x: 460, y: 425, t: 1060 },
        ],
        releaseX: 468,
        releaseY: 428,
        releaseAt: 1068,
      }),
    ).toBe(false);

    // Moved fast across the screen, then settled for 80ms before letting go -> stays where placed
    expect(
      shouldKeepSummonedDockOnDrop({
        trail: [
          { x: 400, y: 400, t: 1000 },
          { x: 520, y: 300, t: 1040 },
          { x: 640, y: 200, t: 1080 },
        ],
        releaseX: 640,
        releaseY: 200,
        releaseAt: 1160,
      }),
    ).toBe(true);

    // Decelerated to a gentle stop before release (only 6px in final 85ms) -> stays where placed
    expect(
      shouldKeepSummonedDockOnDrop({
        trail: [
          { x: 300, y: 400, t: 1000 },
          { x: 500, y: 400, t: 1060 },
          { x: 504, y: 400, t: 1120 },
          { x: 506, y: 400, t: 1150 },
        ],
        releaseX: 506,
        releaseY: 400,
        releaseAt: 1158,
      }),
    ).toBe(true);

    // Slow deliberate drag -> stays where placed
    expect(
      shouldKeepSummonedDockOnDrop({
        trail: [
          { x: 300, y: 400, t: 1000 },
          { x: 315, y: 405, t: 1100 },
          { x: 325, y: 408, t: 1180 },
        ],
        releaseX: 326,
        releaseY: 408,
        releaseAt: 1190,
      }),
    ).toBe(true);
  });

  it('projects flick velocity along the flick path to the first intersected viewport edge', () => {
    const horiz = { width: 430, height: 66 };
    const vert = { width: 66, height: 420 };

    // Release flick velocity vector matches motion direction
    const vel = computeDockFlickVelocity({
      trail: [
        { x: 400, y: 400, t: 1000 },
        { x: 440, y: 380, t: 1040 },
        { x: 480, y: 360, t: 1080 },
      ],
      releaseX: 490,
      releaseY: 355,
      releaseAt: 1090,
    });
    expect(vel).not.toBeNull();
    expect(vel!.vx).toBeGreaterThan(0.8);
    expect(vel!.vy).toBeLessThan(-0.4);

    // Horizontal flick right -> anchors vertically to right edge at matching Y
    const rightAnchor = computeFlickEdgeAnchor({
      centerX: 500,
      centerY: 400,
      vx: 1.5,
      vy: 0,
      vp,
      horizontalSize: horiz,
      verticalSize: vert,
    });
    expect(rightAnchor.edge).toBe('right');
    expect(rightAnchor.orientation).toBe('vertical');
    expect(rightAnchor.rx).toBe(1);
    expect(rightAnchor.ry).toBeCloseTo((400 - 56) / (756 - 56), 3);

    // Horizontal flick left -> anchors vertically to left edge
    const leftAnchor = computeFlickEdgeAnchor({
      centerX: 500,
      centerY: 320,
      vx: -1.4,
      vy: 0,
      vp,
      horizontalSize: horiz,
      verticalSize: vert,
    });
    expect(leftAnchor.edge).toBe('left');
    expect(leftAnchor.orientation).toBe('vertical');
    expect(leftAnchor.rx).toBe(0);
    expect(leftAnchor.ry).toBeCloseTo((320 - 56) / (756 - 56), 3);

    // Vertical flick up -> anchors horizontally to top edge at matching X
    const topAnchor = computeFlickEdgeAnchor({
      centerX: 620,
      centerY: 420,
      vx: 0,
      vy: -1.6,
      vp,
      horizontalSize: horiz,
      verticalSize: vert,
    });
    expect(topAnchor.edge).toBe('top');
    expect(topAnchor.orientation).toBe('horizontal');
    expect(topAnchor.ry).toBe(0);
    expect(topAnchor.rx).toBeCloseTo((620 - 12) / (1012 - 12), 3);

    // Diagonal down-right flick hitting bottom before right wall -> anchors to bottom at projected X
    const diagBottom = computeFlickEdgeAnchor({
      centerX: 500,
      centerY: 380,
      vx: 1.0,
      vy: 0.8,
      vp,
      horizontalSize: horiz,
      verticalSize: vert,
    });
    expect(diagBottom.edge).toBe('bottom');
    expect(diagBottom.orientation).toBe('horizontal');
    expect(diagBottom.ry).toBe(1);
    // bottomWall = 756 - 33 = 723, t = (723 - 380) / 0.8 = 428.75, hitX = 928.75
    expect(diagBottom.rx).toBeCloseTo((928.75 - 12) / 1000, 3);

    // Shallower diagonal down-right flick hitting right wall first -> anchors to right at projected Y
    const diagRight = computeFlickEdgeAnchor({
      centerX: 500,
      centerY: 380,
      vx: 1.0,
      vy: 0.5,
      vp,
      horizontalSize: horiz,
      verticalSize: vert,
    });
    expect(diagRight.edge).toBe('right');
    expect(diagRight.orientation).toBe('vertical');
    expect(diagRight.rx).toBe(1);
    // rightWall = 1012 - 33 = 979, t = (979 - 500) / 1.0 = 479, hitY = 380 + 239.5 = 619.5
    expect(diagRight.ry).toBeCloseTo((619.5 - 56) / 700, 3);

    // Already docked at bottom edge and flicked straight right -> flies to right edge
    const bottomToRight = computeFlickEdgeAnchor({
      centerX: 512,
      centerY: 723,
      vx: 1.5,
      vy: 0.05,
      vp,
      horizontalSize: horiz,
      verticalSize: vert,
    });
    expect(bottomToRight.edge).toBe('right');
    expect(bottomToRight.orientation).toBe('vertical');
    expect(bottomToRight.rx).toBe(1);

    // Already docked at bottom edge and flicked steeply downward -> stays anchored on bottom edge
    const bottomIntoWall = computeFlickEdgeAnchor({
      centerX: 512,
      centerY: 723,
      vx: 0.15,
      vy: 1.5,
      vp,
      horizontalSize: horiz,
      verticalSize: vert,
    });
    expect(bottomIntoWall.edge).toBe('bottom');
    expect(bottomIntoWall.orientation).toBe('horizontal');
    expect(bottomIntoWall.ry).toBe(1);
  });

  it('builds 4 deduplicated recent dock colors excluding active color and renders them in PencilKitDock', () => {
    const swatches = buildDockRecentColors(
      '#ff3b30',
      ['#FF3B30', '#007AFF', '#34C759'],
      ['#34c759', '#AF52DE'],
      ['#FF9500', '#FFCC00'],
      4,
    );
    expect(swatches).toEqual(['#007AFF', '#34C759', '#AF52DE', '#FF9500']);

    const html = renderToStaticMarkup(
      createElement(
        I18nProvider,
        null,
        createElement(PencilKitDock, {
          activeTool: 'fill',
          activeBrush: StrokeTool.MARKER,
          color: '#FF3B30',
          recentColors: swatches,
          opacity: 1,
          colorPickerOpen: false,
          brushPickerOpen: false,
          eyedropperActive: false,
          collapsed: false,
          dockAnchor: DEFAULT_DOCK_ANCHOR,
          canUndo: true,
          canRedo: false,
          onChangeDockAnchor: () => {},
          onSelectTool: () => {},
          onTapActiveTool: () => {},
          onOpenBrushPicker: () => {},
          onOpenColorMixer: () => {},
          onToggleCollapsed: () => {},
          onUndo: () => {},
          onRedo: () => {},
        }),
      ),
    );
    const swatchMatches = html.match(/class="pk-recent-swatch /g) ?? [];
    expect(swatchMatches).toHaveLength(4);
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('#007AFF');
    expect(html).toContain('#34C759');
    expect(html).toContain('#AF52DE');
    expect(html).toContain('#FF9500');
  });

  it('caps similar shades at 1 on the quick dock and 3 in the full color picker while keeping distinct colors', () => {
    // Brightness shades generated along the radial arc count as similar shades
    const baseBlue = '#007AFF';
    const darkBlue = sampleQuickShadeColor(baseBlue, 0.15);
    const midDarkBlue = sampleQuickShadeColor(baseBlue, 0.32);
    const lightBlue = sampleQuickShadeColor(baseBlue, 0.72);
    const paleBlue = sampleQuickShadeColor(baseBlue, 0.88);
    expect(areSimilarColorShades(baseBlue, darkBlue)).toBe(true);
    expect(areSimilarColorShades(baseBlue, lightBlue)).toBe(true);
    expect(areSimilarColorShades(darkBlue, paleBlue)).toBe(true);

    // Distinct hues (beyond 20 deg), muted vs vivid (beyond 32 sat), and black vs white do NOT collide
    expect(areSimilarColorShades('#FF3B30', '#FF9500')).toBe(false); // Red vs Orange
    expect(areSimilarColorShades('#FF9500', '#FFCC00')).toBe(false); // Orange vs Yellow
    expect(areSimilarColorShades('#007AFF', '#00D4FF')).toBe(false); // Blue vs Cyan
    expect(areSimilarColorShades('#007AFF', '#6E7F91')).toBe(false); // Vivid Blue vs Muted Slate
    expect(areSimilarColorShades('#000000', '#FFFFFF')).toBe(false); // Black vs White
    expect(areSimilarColorShades('#181818', '#2C2C2C')).toBe(true); // Similar dark grays

    const messyRecent = [
      darkBlue,
      midDarkBlue,
      lightBlue,
      paleBlue,
      baseBlue,
      '#34C759',
      sampleQuickShadeColor('#34C759', 0.25),
      '#FF3B30',
      '#FF9500',
      '#AF52DE',
    ];

    // Quick dock caps similar shades at 1 (including the active color in the Color Wheel)
    const dockWithBlueActive = buildDockRecentColors(darkBlue, messyRecent, [], [], 4);
    expect(dockWithBlueActive).toEqual(['#34C759', '#FF3B30', '#FF9500', '#AF52DE']);

    // Switching away from Blue keeps only the 1 most recent Blue in slot 1
    const dockWithRedActive = buildDockRecentColors('#FF3B30', messyRecent, [], [], 4);
    expect(dockWithRedActive).toEqual([darkBlue, '#34C759', '#FF9500', '#AF52DE']);

    // Full color picker recent tray caps similar shades at 3 (keeping the 3 most recent Blues)
    const pickerTray = buildAutoPaletteSwatches(messyRecent, [], [], 16);
    const blueCount = pickerTray.filter((c) => areSimilarColorShades(c, baseBlue)).length;
    expect(blueCount).toBe(3);
    expect(pickerTray.slice(0, 3)).toEqual([darkBlue, midDarkBlue, lightBlue]);
    expect(pickerTray).toContain('#34C759');
    expect(pickerTray).toContain('#FF3B30');
    expect(pickerTray).toContain('#FF9500');
    expect(pickerTray).toContain('#AF52DE');
  });
});
