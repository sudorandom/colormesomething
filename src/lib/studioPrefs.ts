import { create } from '@bufbuild/protobuf';
import type { DockToolId } from '../components/PencilKitDock';
import type { QuickToolItem } from '../components/QuickToolArc';
import {
  DockTool,
  StrokeTool,
  ToolBrushSettingsSchema,
  ToolStateSchema,
  type ToolState,
} from '../gen/coloring/v1/artwork_pb';
import {
  ALL_CONCRETE_STROKE_TOOLS,
  BRUSH_RUNTIME_SPECS,
  isKnownConcreteStrokeTool,
  resolveActiveStrokeTool,
  type ConcreteStrokeTool,
} from './brushes/runtimeRegistry';
import { isValidHex, normalizeHex } from './color';
import {
  parseDockToolSlotsFromProto,
  sanitizeDockToolSlots,
  serializeDockToolSlotsToProto,
  type DockToolSlotItem,
} from './dockTools';

export const STUDIO_TOOL_STORAGE_KEY = 'squirrel-coloring-studio-tool-v2';
export const EDGE_SLIDER_SIDE_STORAGE_KEY = 'cms.edgeSliderSide.v1';
export const BRUSH_PICKER_TAB_STORAGE_KEY = 'cms.brushPickerTab.v1';
export const RECENT_BRUSHES_STORAGE_KEY = 'cms.recentBrushes.v1';
export const RECENT_TOOLS_STORAGE_KEY = 'cms.recentTools.v1';
const MAX_STORED_DRAWING_PREFS = 64;

export type EdgeSliderSide = 'left' | 'right';
export type HotbarMode = 'fill' | 'brush' | 'eraser';
export type BrushPickerTab = 'recent' | 'sketch' | 'ink' | 'paint' | 'fun';

const VALID_BRUSH_PICKER_TABS: readonly BrushPickerTab[] = [
  'recent',
  'sketch',
  'ink',
  'paint',
  'fun',
];

export function readStoredBrushPickerTab(): BrushPickerTab {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return 'recent';
    const raw = window.localStorage.getItem(BRUSH_PICKER_TAB_STORAGE_KEY);
    if (raw && (VALID_BRUSH_PICKER_TABS as readonly string[]).includes(raw)) {
      return raw as BrushPickerTab;
    }
    return 'recent';
  } catch {
    return 'recent';
  }
}

export function writeStoredBrushPickerTab(tab: BrushPickerTab): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(BRUSH_PICKER_TAB_STORAGE_KEY, tab);
  } catch {
    // Ignore storage quota/privacy failures
  }
}

const STARTER_RECENT_BRUSHES: readonly ConcreteStrokeTool[] = [
  StrokeTool.PENCIL,
  StrokeTool.PEN,
  StrokeTool.MARKER,
  StrokeTool.CRAYON,
];

export function readStoredRecentBrushes(
  fallbackFirst: ConcreteStrokeTool = StrokeTool.MARKER,
): ConcreteStrokeTool[] {
  const seed = (list: ConcreteStrokeTool[], includeStarters: boolean): ConcreteStrokeTool[] => {
    const out: ConcreteStrokeTool[] = [];
    const pushUnique = (tool: ConcreteStrokeTool) => {
      if (tool === StrokeTool.ERASER) return;
      const resolved = resolveActiveStrokeTool(tool);
      if (resolved !== StrokeTool.ERASER && !out.includes(resolved)) {
        out.push(resolved);
      }
    };
    for (const t of list) pushUnique(t);
    pushUnique(fallbackFirst);
    if (includeStarters) {
      for (const starter of STARTER_RECENT_BRUSHES) {
        pushUnique(starter);
      }
    }
    return out.slice(0, 8);
  };

  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return seed([fallbackFirst], true);
    }
    const raw = window.localStorage.getItem(RECENT_BRUSHES_STORAGE_KEY);
    if (!raw) return seed([fallbackFirst], true);
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return seed([fallbackFirst], true);
    const valid = parsed
      .filter((v): v is number => typeof v === 'number' && isKnownConcreteStrokeTool(v))
      .map((v) => resolveActiveStrokeTool(v))
      .filter((v) => v !== StrokeTool.ERASER);
    return valid.length > 0 ? seed(valid, false) : seed([fallbackFirst], true);
  } catch {
    return seed([fallbackFirst], true);
  }
}

export function writeStoredRecentBrushes(brushes: readonly ConcreteStrokeTool[]): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const filtered = brushes.filter((b) => b !== StrokeTool.ERASER).slice(0, 8);
    window.localStorage.setItem(RECENT_BRUSHES_STORAGE_KEY, JSON.stringify(filtered));
  } catch {
    // Ignore storage quota/privacy failures
  }
}

export function readStoredRecentTools(
  fallbackBrushes: readonly ConcreteStrokeTool[],
  initialIsFill = false,
): QuickToolItem[] {
  const buildSeed = (items: readonly QuickToolItem[]): QuickToolItem[] => {
    const out: QuickToolItem[] = [];
    const pushUnique = (item: QuickToolItem) => {
      if (item.kind === 'brush' && item.tool === StrokeTool.ERASER) return;
      const resolved: QuickToolItem =
        item.kind === 'fill' ? item : { kind: 'brush', tool: resolveActiveStrokeTool(item.tool) };
      if (resolved.kind === 'brush' && resolved.tool === StrokeTool.ERASER) return;
      if (
        !out.some((e) =>
          e.kind === 'fill'
            ? resolved.kind === 'fill'
            : resolved.kind === 'brush' && e.tool === resolved.tool,
        )
      ) {
        out.push(resolved);
      }
    };
    for (const item of items) pushUnique(item);
    if (initialIsFill) pushUnique({ kind: 'fill' });
    for (const b of fallbackBrushes) pushUnique({ kind: 'brush', tool: b });
    pushUnique({ kind: 'fill' });
    for (const starter of STARTER_RECENT_BRUSHES) pushUnique({ kind: 'brush', tool: starter });
    return out.slice(0, 8);
  };

  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return buildSeed(
        initialIsFill
          ? [{ kind: 'fill' }, ...fallbackBrushes.map((tool): QuickToolItem => ({ kind: 'brush', tool }))]
          : [
              ...(fallbackBrushes.slice(0, 1).map((tool): QuickToolItem => ({ kind: 'brush', tool }))),
              { kind: 'fill' },
              ...fallbackBrushes.slice(1).map((tool): QuickToolItem => ({ kind: 'brush', tool })),
            ],
      );
    }
    const raw = window.localStorage.getItem(RECENT_TOOLS_STORAGE_KEY);
    if (!raw) {
      return buildSeed(
        initialIsFill
          ? [{ kind: 'fill' }, ...fallbackBrushes.map((tool): QuickToolItem => ({ kind: 'brush', tool }))]
          : [
              ...(fallbackBrushes.slice(0, 1).map((tool): QuickToolItem => ({ kind: 'brush', tool }))),
              { kind: 'fill' },
              ...fallbackBrushes.slice(1).map((tool): QuickToolItem => ({ kind: 'brush', tool })),
            ],
      );
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return buildSeed([]);
    const valid: QuickToolItem[] = [];
    for (const entry of parsed) {
      if (entry === 'fill') {
        valid.push({ kind: 'fill' });
      } else if (typeof entry === 'number' && isKnownConcreteStrokeTool(entry)) {
        const resolved = resolveActiveStrokeTool(entry);
        if (resolved !== StrokeTool.ERASER) {
          valid.push({ kind: 'brush', tool: resolved });
        }
      }
    }
    return buildSeed(valid);
  } catch {
    return buildSeed([]);
  }
}

export function writeStoredRecentTools(tools: readonly QuickToolItem[]): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const encoded = tools
      .filter((item) => item.kind === 'fill' || item.tool !== StrokeTool.ERASER)
      .slice(0, 8)
      .map((item) => (item.kind === 'fill' ? 'fill' : item.tool));
    window.localStorage.setItem(RECENT_TOOLS_STORAGE_KEY, JSON.stringify(encoded));
  } catch {
    // Ignore storage quota/privacy failures
  }
}

export interface BrushSizeOpacity {
  size: number;
  opacity: number;
}

export function buildDefaultBrushSettings(): Record<ConcreteStrokeTool, BrushSizeOpacity> {
  const out = {} as Record<ConcreteStrokeTool, BrushSizeOpacity>;
  for (const tool of ALL_CONCRETE_STROKE_TOOLS) {
    const spec = BRUSH_RUNTIME_SPECS[tool];
    out[tool] = { size: spec.defaultSize, opacity: spec.defaultOpacity };
  }
  return out;
}

/**
 * Hydrates a complete 16-brush settings map from any stored studio state (including pre-update
 * localStorage entries that only recorded legacy `toolSizes` / `toolOpacities`).
 */
export function resolveFullBrushSettings(
  stored: StoredStudioToolState | null | undefined,
): Record<ConcreteStrokeTool, BrushSizeOpacity> {
  const out = buildDefaultBrushSettings();
  if (!stored) return out;

  out[StrokeTool.PENCIL] = {
    size: validSizeOrDefault(stored.toolSizes.pencil, DEFAULT_TOOL_SIZES.pencil),
    opacity: validOpacityOrDefault(stored.toolOpacities.pencil, DEFAULT_TOOL_OPACITIES.pencil),
  };
  out[StrokeTool.PEN] = {
    size: validSizeOrDefault(stored.toolSizes.pen, DEFAULT_TOOL_SIZES.pen),
    opacity: validOpacityOrDefault(stored.toolOpacities.pen, DEFAULT_TOOL_OPACITIES.pen),
  };
  out[StrokeTool.MARKER] = {
    size: validSizeOrDefault(stored.toolSizes.marker, DEFAULT_TOOL_SIZES.marker),
    opacity: validOpacityOrDefault(stored.toolOpacities.marker, DEFAULT_TOOL_OPACITIES.marker),
  };
  out[StrokeTool.CRAYON] = {
    size: validSizeOrDefault(stored.toolSizes.crayon, DEFAULT_TOOL_SIZES.crayon),
    opacity: validOpacityOrDefault(stored.toolOpacities.crayon, DEFAULT_TOOL_OPACITIES.crayon),
  };
  out[StrokeTool.ERASER] = {
    size: validSizeOrDefault(stored.toolSizes.eraser, DEFAULT_TOOL_SIZES.eraser),
    opacity: validOpacityOrDefault(stored.toolOpacities.eraser, DEFAULT_TOOL_OPACITIES.eraser),
  };

  if (stored.brushSettings) {
    for (const tool of ALL_CONCRETE_STROKE_TOOLS) {
      const entry = stored.brushSettings[tool];
      if (!entry) continue;
      const spec = BRUSH_RUNTIME_SPECS[tool];
      out[tool] = {
        size: validSizeOrDefault(entry.size, spec.defaultSize),
        opacity: validOpacityOrDefault(entry.opacity, spec.defaultOpacity),
      };
    }
  }

  return out;
}

/**
 * Resolves the active non-eraser brush from stored state and resolved dock tool so
 * `activeDockTool` and `activeBrush` always stay strictly consistent.
 */
export function resolveRestoredActiveBrush(
  stored: StoredStudioToolState | null | undefined,
  dockTool: DockToolId,
  fallbackBrush: ConcreteStrokeTool = StrokeTool.MARKER,
): ConcreteStrokeTool {
  if (stored?.activeBrush && isKnownConcreteStrokeTool(stored.activeBrush)) {
    const resolved = resolveActiveStrokeTool(stored.activeBrush);
    if (resolved !== StrokeTool.ERASER) {
      return resolved;
    }
  }
  if (dockTool !== 'fill' && dockTool !== 'eraser') {
    return dockToolIdToStrokeTool(dockTool);
  }
  return fallbackBrush === StrokeTool.ERASER ? StrokeTool.MARKER : resolveActiveStrokeTool(fallbackBrush);
}

export function readStoredEdgeSliderSide(): EdgeSliderSide {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return 'left';
    const raw = window.localStorage.getItem(EDGE_SLIDER_SIDE_STORAGE_KEY);
    return raw === 'right' ? 'right' : 'left';
  } catch {
    return 'left';
  }
}

export function writeStoredEdgeSliderSide(side: EdgeSliderSide): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(EDGE_SLIDER_SIDE_STORAGE_KEY, side);
  } catch {
    // Ignore storage quota/privacy failures
  }
}

export function dockToolIdToStrokeTool(tool: DockToolId): ConcreteStrokeTool {
  switch (tool) {
    case 'pencil':
      return StrokeTool.PENCIL;
    case 'pen':
      return StrokeTool.PEN;
    case 'crayon':
      return StrokeTool.CRAYON;
    case 'eraser':
      return StrokeTool.ERASER;
    case 'marker':
    case 'fill':
    default:
      return StrokeTool.MARKER;
  }
}

export function strokeToolToLegacyDockTool(tool: ConcreteStrokeTool): DockToolId {
  switch (tool) {
    case StrokeTool.PENCIL:
      return 'pencil';
    case StrokeTool.PEN:
      return 'pen';
    case StrokeTool.CRAYON:
      return 'crayon';
    case StrokeTool.ERASER:
      return 'eraser';
    default:
      return 'marker';
  }
}

export type SizedDockToolId = Exclude<DockToolId, 'fill'>;

export const DEFAULT_TOOL_SIZES: Record<SizedDockToolId, number> = {
  pencil: 0.016,
  pen: 0.014,
  marker: 0.032,
  crayon: 0.04,
  eraser: 0.044,
};

export const DEFAULT_TOOL_OPACITIES: Record<DockToolId, number> = {
  fill: 1,
  pencil: 0.75,
  pen: 0.75,
  marker: 0.75,
  crayon: 0.75,
  eraser: 1,
};

export const DEFAULT_GUIDE_OPACITY = 0.28;
export const DEFAULT_GUIDE_VISIBLE = true;
export const DEFAULT_GUIDE_STROKE_DELTA = 0;
export const DEFAULT_STAY_IN_LINES = true;
export const DEFAULT_PAINT_OVER_LINES = false;

/** Mutually exclusive line coloring behavior in Color mode. */
export type ColorLineMode = 'inside' | 'under' | 'over';

/**
 * Resolves the mutually exclusive Color-mode line behavior from persisted flags.
 * `paintOverLines` takes precedence if both were somehow set in legacy state.
 */
export function resolveColorLineMode(
  stayInLines?: boolean,
  paintOverLines?: boolean,
): ColorLineMode {
  if (paintOverLines) return 'over';
  if (stayInLines) return 'inside';
  return 'under';
}

/** Converts a `ColorLineMode` into mutually exclusive `stayInLines` / `paintOverLines` flags. */
export function colorLineModeToFlags(mode: ColorLineMode): {
  stayInLines: boolean;
  paintOverLines: boolean;
} {
  return {
    stayInLines: mode === 'inside',
    paintOverLines: mode === 'over',
  };
}

const VALID_DOCK_TOOLS: readonly DockToolId[] = [
  'fill',
  'pencil',
  'pen',
  'marker',
  'crayon',
  'eraser',
];

const SIZED_TOOLS: readonly SizedDockToolId[] = ['pencil', 'pen', 'marker', 'crayon', 'eraser'];

export interface StoredStudioToolState {
  dockTool: DockToolId;
  /** Extensible active non-eraser brush (persisted via ToolState.active_brush). */
  activeBrush?: ConcreteStrokeTool;
  /** Per-StrokeTool size & opacity settings for all brushes including Wave 1+ tools. */
  brushSettings?: Partial<Record<ConcreteStrokeTool, BrushSizeOpacity>>;
  color: string;
  toolSizes: Record<SizedDockToolId, number>;
  toolOpacities: Record<DockToolId, number>;
  /** Local wall-clock ms when written to localStorage (used to survive instant refresh before async PNG flush). */
  savedAtMs?: number;
  /** Cached sheet palette so startup renders the exact drawing palette without flashing defaults. */
  paletteColors?: string[];
  /** Cached Color/Trace mode so toggling Trace and immediately refreshing preserves mode. */
  traceMode?: boolean;
  /** Cached blank-page flag so startup knows whether the Color | Trace toggle applies. */
  isBlankPage?: boolean;
  /** Persisted Trace mode guide opacity in [0.08, 0.8]. */
  guideOpacity?: number;
  /** Persisted Trace mode blue guide visibility (defaults to true). */
  guideVisible?: boolean;
  /** Persisted Trace mode guide stroke thickness delta in [-5, 6]. */
  guideStrokeDelta?: number;
  /** Persisted Color mode Stay Inside Lines toggle (clips freehand strokes to starting shape). */
  stayInLines?: boolean;
  /** Persisted Color mode Color Over Lines toggle (draws paint on top of black outlines). */
  paintOverLines?: boolean;
  /** Per-drawing physical tool tray slots (each tool holds its own color, size, and opacity). */
  dockSlots?: DockToolSlotItem[];
  /** Active slot ID from `dockSlots` (empty when Eraser is active). */
  activeSlotId?: string;
}

interface StoredDrawingPrefsMap {
  byKey: Record<string, StoredStudioToolState>;
  order: string[];
}

function isDockToolId(value: unknown): value is DockToolId {
  return typeof value === 'string' && (VALID_DOCK_TOOLS as readonly string[]).includes(value);
}

function dockToolIdToProto(tool: DockToolId): DockTool {
  switch (tool) {
    case 'fill':
      return DockTool.FILL;
    case 'pencil':
      return DockTool.PENCIL;
    case 'pen':
      return DockTool.PEN;
    case 'marker':
      return DockTool.MARKER;
    case 'crayon':
      return DockTool.CRAYON;
    case 'eraser':
      return DockTool.ERASER;
  }
}

function protoToDockToolId(tool: DockTool): DockToolId | null {
  switch (tool) {
    case DockTool.FILL:
      return 'fill';
    case DockTool.PENCIL:
      return 'pencil';
    case DockTool.PEN:
      return 'pen';
    case DockTool.MARKER:
      return 'marker';
    case DockTool.CRAYON:
      return 'crayon';
    case DockTool.ERASER:
      return 'eraser';
    default:
      return null;
  }
}

function validSizeOrDefault(v: number, fallback: number): number {
  return Number.isFinite(v) && v >= 0.004 && v <= 0.45 ? v : fallback;
}

function validOpacityOrDefault(v: number, fallback: number): number {
  return Number.isFinite(v) && v >= 0.05 && v <= 1 ? v : fallback;
}

function validGuideOpacityOrDefault(v: number | undefined): number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0.08 && v <= 0.8
    ? v
    : DEFAULT_GUIDE_OPACITY;
}

function validGuideStrokeDeltaOrDefault(v: number | undefined): number {
  return typeof v === 'number' && Number.isFinite(v) && v >= -5 && v <= 6
    ? v
    : DEFAULT_GUIDE_STROKE_DELTA;
}

/**
 * Serializes runtime tool, color, size, opacity, and trace guide state into a Protobuf `ToolState`
 * message embedded directly inside `SavedArtwork` (so it travels across devices inside PNGs and backups).
 */
export function buildProtoToolState(state: StoredStudioToolState): ToolState {
  const activeBrush =
    state.activeBrush && state.activeBrush !== StrokeTool.ERASER
      ? resolveActiveStrokeTool(state.activeBrush)
      : state.dockTool === 'fill' || state.dockTool === 'eraser'
        ? StrokeTool.MARKER
        : dockToolIdToStrokeTool(state.dockTool);
  const fillActive = state.dockTool === 'fill';
  const eraserActive = state.dockTool === 'eraser';
  const canonicalDockTool: DockToolId = fillActive
    ? 'fill'
    : eraserActive
      ? 'eraser'
      : strokeToolToLegacyDockTool(activeBrush);

  const mergedSettings = resolveFullBrushSettings(state);

  const settings = ALL_CONCRETE_STROKE_TOOLS.map((tool) =>
    create(ToolBrushSettingsSchema, {
      tool,
      size: mergedSettings[tool].size,
      opacity: mergedSettings[tool].opacity,
    }),
  );

  const sanitizedDockSlots = sanitizeDockToolSlots(state.dockSlots);
  const protoDockSlots = serializeDockToolSlotsToProto(sanitizedDockSlots);
  const activeSlotId =
    !eraserActive &&
    typeof state.activeSlotId === 'string' &&
    sanitizedDockSlots.some((s) => s.id === state.activeSlotId)
      ? state.activeSlotId
      : '';

  return create(ToolStateSchema, {
    activeTool: dockToolIdToProto(canonicalDockTool),
    color: normalizeHex(state.color),
    pencilSize: mergedSettings[StrokeTool.PENCIL].size,
    penSize: mergedSettings[StrokeTool.PEN].size,
    markerSize: mergedSettings[StrokeTool.MARKER].size,
    crayonSize: mergedSettings[StrokeTool.CRAYON].size,
    eraserSize: mergedSettings[StrokeTool.ERASER].size,
    fillOpacity: validOpacityOrDefault(state.toolOpacities.fill, DEFAULT_TOOL_OPACITIES.fill),
    pencilOpacity: mergedSettings[StrokeTool.PENCIL].opacity,
    penOpacity: mergedSettings[StrokeTool.PEN].opacity,
    markerOpacity: mergedSettings[StrokeTool.MARKER].opacity,
    crayonOpacity: mergedSettings[StrokeTool.CRAYON].opacity,
    eraserOpacity: mergedSettings[StrokeTool.ERASER].opacity,
    guideOpacity: validGuideOpacityOrDefault(state.guideOpacity),
    guideHidden: state.guideVisible === false,
    guideStrokeDelta: validGuideStrokeDeltaOrDefault(state.guideStrokeDelta),
    stayInLines: state.paintOverLines ? false : Boolean(state.stayInLines),
    paintOverLines: Boolean(state.paintOverLines),
    activeBrush,
    fillActive,
    eraserActive,
    settings,
    dockSlots: protoDockSlots,
    activeSlotId,
  });
}

/**
 * Parses an embedded Protobuf `ToolState` from `SavedArtwork.toolState`, returning `null`
 * if unset or invalid (e.g. legacy drawings created before `tool_state` was added).
 */
export function parseProtoToolState(proto: ToolState | undefined): StoredStudioToolState | null {
  if (!proto) return null;
  const legacyDockTool = protoToDockToolId(proto.activeTool);
  if (!proto.color || !isValidHex(proto.color)) return null;

  const hasExtensibleActive =
    proto.fillActive ||
    proto.eraserActive ||
    isKnownConcreteStrokeTool(proto.activeBrush);
  if (!legacyDockTool && !hasExtensibleActive) return null;

  const resolvedBrush: ConcreteStrokeTool = isKnownConcreteStrokeTool(proto.activeBrush)
    ? resolveActiveStrokeTool(proto.activeBrush)
    : legacyDockTool && legacyDockTool !== 'fill' && legacyDockTool !== 'eraser'
      ? dockToolIdToStrokeTool(legacyDockTool)
      : StrokeTool.MARKER;
  const activeBrush: ConcreteStrokeTool =
    resolvedBrush === StrokeTool.ERASER ? StrokeTool.MARKER : resolvedBrush;

  const dockTool: DockToolId = proto.fillActive
    ? 'fill'
    : proto.eraserActive
      ? 'eraser'
      : isKnownConcreteStrokeTool(proto.activeBrush)
        ? strokeToolToLegacyDockTool(activeBrush)
        : (legacyDockTool ?? 'fill');

  const brushSettings = buildDefaultBrushSettings();
  brushSettings[StrokeTool.PENCIL] = {
    size: validSizeOrDefault(proto.pencilSize, DEFAULT_TOOL_SIZES.pencil),
    opacity: validOpacityOrDefault(proto.pencilOpacity, DEFAULT_TOOL_OPACITIES.pencil),
  };
  brushSettings[StrokeTool.PEN] = {
    size: validSizeOrDefault(proto.penSize, DEFAULT_TOOL_SIZES.pen),
    opacity: validOpacityOrDefault(proto.penOpacity, DEFAULT_TOOL_OPACITIES.pen),
  };
  brushSettings[StrokeTool.MARKER] = {
    size: validSizeOrDefault(proto.markerSize, DEFAULT_TOOL_SIZES.marker),
    opacity: validOpacityOrDefault(proto.markerOpacity, DEFAULT_TOOL_OPACITIES.marker),
  };
  brushSettings[StrokeTool.CRAYON] = {
    size: validSizeOrDefault(proto.crayonSize, DEFAULT_TOOL_SIZES.crayon),
    opacity: validOpacityOrDefault(proto.crayonOpacity, DEFAULT_TOOL_OPACITIES.crayon),
  };
  brushSettings[StrokeTool.ERASER] = {
    size: validSizeOrDefault(proto.eraserSize, DEFAULT_TOOL_SIZES.eraser),
    opacity: validOpacityOrDefault(proto.eraserOpacity, DEFAULT_TOOL_OPACITIES.eraser),
  };

  if (Array.isArray(proto.settings)) {
    for (const item of proto.settings) {
      if (!isKnownConcreteStrokeTool(item.tool)) continue;
      const canonical = resolveActiveStrokeTool(item.tool);
      const spec = BRUSH_RUNTIME_SPECS[canonical];
      brushSettings[canonical] = {
        size: validSizeOrDefault(item.size, spec.defaultSize),
        opacity: validOpacityOrDefault(item.opacity, spec.defaultOpacity),
      };
    }
  }

  const dockSlots = parseDockToolSlotsFromProto(proto.dockSlots);
  const activeSlotId =
    !proto.eraserActive &&
    typeof proto.activeSlotId === 'string' &&
    dockSlots.some((s) => s.id === proto.activeSlotId)
      ? proto.activeSlotId
      : undefined;

  return {
    dockTool,
    activeBrush,
    brushSettings,
    color: normalizeHex(proto.color),
    toolSizes: {
      pencil: brushSettings[StrokeTool.PENCIL].size,
      pen: brushSettings[StrokeTool.PEN].size,
      marker: brushSettings[StrokeTool.MARKER].size,
      crayon: brushSettings[StrokeTool.CRAYON].size,
      eraser: brushSettings[StrokeTool.ERASER].size,
    },
    toolOpacities: {
      fill: validOpacityOrDefault(proto.fillOpacity, DEFAULT_TOOL_OPACITIES.fill),
      pencil: brushSettings[StrokeTool.PENCIL].opacity,
      pen: brushSettings[StrokeTool.PEN].opacity,
      marker: brushSettings[StrokeTool.MARKER].opacity,
      crayon: brushSettings[StrokeTool.CRAYON].opacity,
      eraser: brushSettings[StrokeTool.ERASER].opacity,
    },
    guideOpacity: validGuideOpacityOrDefault(proto.guideOpacity),
    guideVisible: !proto.guideHidden,
    guideStrokeDelta: validGuideStrokeDeltaOrDefault(proto.guideStrokeDelta),
    stayInLines: proto.paintOverLines ? false : Boolean(proto.stayInLines),
    paintOverLines: Boolean(proto.paintOverLines),
    ...(dockSlots.length > 0 ? { dockSlots } : {}),
    ...(activeSlotId ? { activeSlotId } : {}),
  };
}

function approxEqual(a: number, b: number): boolean {
  return Math.abs(a - b) < 1e-4;
}

/**
 * Returns true when an existing Protobuf `ToolState` already matches `next`
 * so unchanged tool state does not trigger redundant persistence writes.
 * Canonicalizes `next` through the exact same serializer rules as `buildProtoToolState`
 * so `isProtoToolStateEqual(buildProtoToolState(s), s)` is strictly guaranteed true.
 */
export function isProtoToolStateEqual(
  proto: ToolState | undefined,
  next: StoredStudioToolState,
): boolean {
  const parsed = parseProtoToolState(proto);
  if (!parsed) return false;
  const canonicalNext = parseProtoToolState(buildProtoToolState(next));
  if (!canonicalNext) return false;
  if (parsed.dockTool !== canonicalNext.dockTool) return false;
  if (parsed.activeBrush !== canonicalNext.activeBrush) return false;
  if (parsed.color !== canonicalNext.color) return false;
  for (const tool of SIZED_TOOLS) {
    if (!approxEqual(parsed.toolSizes[tool], canonicalNext.toolSizes[tool])) return false;
  }
  for (const tool of VALID_DOCK_TOOLS) {
    if (!approxEqual(parsed.toolOpacities[tool], canonicalNext.toolOpacities[tool])) return false;
  }
  if (canonicalNext.brushSettings && parsed.brushSettings) {
    for (const tool of ALL_CONCRETE_STROKE_TOOLS) {
      const nextEntry = canonicalNext.brushSettings[tool];
      const parsedEntry = parsed.brushSettings[tool];
      if (!nextEntry || !parsedEntry) continue;
      if (!approxEqual(parsedEntry.size, nextEntry.size)) return false;
      if (!approxEqual(parsedEntry.opacity, nextEntry.opacity)) return false;
    }
  }
  if (
    !approxEqual(
      validGuideOpacityOrDefault(parsed.guideOpacity),
      validGuideOpacityOrDefault(canonicalNext.guideOpacity),
    )
  ) {
    return false;
  }
  if ((parsed.guideVisible ?? DEFAULT_GUIDE_VISIBLE) !== (canonicalNext.guideVisible ?? DEFAULT_GUIDE_VISIBLE)) {
    return false;
  }
  if (
    !approxEqual(
      validGuideStrokeDeltaOrDefault(parsed.guideStrokeDelta),
      validGuideStrokeDeltaOrDefault(canonicalNext.guideStrokeDelta),
    )
  ) {
    return false;
  }
  if ((parsed.stayInLines ?? DEFAULT_STAY_IN_LINES) !== (canonicalNext.stayInLines ?? DEFAULT_STAY_IN_LINES)) {
    return false;
  }
  if ((parsed.paintOverLines ?? DEFAULT_PAINT_OVER_LINES) !== (canonicalNext.paintOverLines ?? DEFAULT_PAINT_OVER_LINES)) {
    return false;
  }
  const parsedSlots = parsed.dockSlots ?? [];
  const nextSlots = canonicalNext.dockSlots ?? [];
  if (parsedSlots.length !== nextSlots.length) return false;
  if ((parsed.activeSlotId ?? '') !== (canonicalNext.activeSlotId ?? '')) return false;
  for (let i = 0; i < parsedSlots.length; i++) {
    const a = parsedSlots[i];
    const b = nextSlots[i];
    if (a.id !== b.id || a.kind !== b.kind || a.brush !== b.brush || a.color !== b.color) {
      return false;
    }
    if (!approxEqual(a.size, b.size) || !approxEqual(a.opacity, b.opacity)) {
      return false;
    }
  }
  return true;
}

function parseEntry(raw: unknown): StoredStudioToolState | null {
  if (!raw || typeof raw !== 'object') return null;
  const parsed = raw as Partial<{
    dockTool: unknown;
    activeBrush: unknown;
    brushSettings: Record<string, unknown>;
    color: unknown;
    toolSizes: Record<string, unknown>;
    toolOpacities: Record<string, unknown>;
    savedAtMs: unknown;
    paletteColors: unknown;
    traceMode: unknown;
    isBlankPage: unknown;
    guideOpacity: unknown;
    guideVisible: unknown;
    guideStrokeDelta: unknown;
    stayInLines: unknown;
    paintOverLines: unknown;
    dockSlots: unknown;
    activeSlotId: unknown;
  }>;
  if (!isDockToolId(parsed.dockTool)) return null;
  if (typeof parsed.color !== 'string' || !isValidHex(parsed.color)) return null;

  const toolSizes: Record<SizedDockToolId, number> = { ...DEFAULT_TOOL_SIZES };
  if (parsed.toolSizes && typeof parsed.toolSizes === 'object') {
    for (const tool of SIZED_TOOLS) {
      const v = parsed.toolSizes[tool];
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0.004 && v <= 0.45) {
        toolSizes[tool] = v;
      }
    }
  }

  const toolOpacities: Record<DockToolId, number> = { ...DEFAULT_TOOL_OPACITIES };
  if (parsed.toolOpacities && typeof parsed.toolOpacities === 'object') {
    for (const tool of VALID_DOCK_TOOLS) {
      const v = parsed.toolOpacities[tool];
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0.05 && v <= 1) {
        toolOpacities[tool] = v;
      }
    }
  }

  const activeBrush: ConcreteStrokeTool | undefined =
    typeof parsed.activeBrush === 'number' &&
    isKnownConcreteStrokeTool(parsed.activeBrush) &&
    parsed.activeBrush !== StrokeTool.ERASER
      ? resolveActiveStrokeTool(parsed.activeBrush)
      : undefined;

  let brushSettings: Partial<Record<ConcreteStrokeTool, BrushSizeOpacity>> | undefined;
  if (parsed.brushSettings && typeof parsed.brushSettings === 'object') {
    const out: Partial<Record<ConcreteStrokeTool, BrushSizeOpacity>> = {};
    for (const [key, val] of Object.entries(parsed.brushSettings)) {
      const num = Number(key);
      if (!isKnownConcreteStrokeTool(num) || !val || typeof val !== 'object') continue;
      const rec = val as Partial<{ size: unknown; opacity: unknown }>;
      const canonical = resolveActiveStrokeTool(num);
      const spec = BRUSH_RUNTIME_SPECS[canonical];
      out[canonical] = {
        size: typeof rec.size === 'number' ? validSizeOrDefault(rec.size, spec.defaultSize) : spec.defaultSize,
        opacity:
          typeof rec.opacity === 'number'
            ? validOpacityOrDefault(rec.opacity, spec.defaultOpacity)
            : spec.defaultOpacity,
      };
    }
    if (Object.keys(out).length > 0) {
      brushSettings = out;
      // Keep legacy 5-tool mirrors aligned with brushSettings so older/polluted entries self-heal
      if (out[StrokeTool.PENCIL]) {
        toolSizes.pencil = out[StrokeTool.PENCIL].size;
        toolOpacities.pencil = out[StrokeTool.PENCIL].opacity;
      }
      if (out[StrokeTool.PEN]) {
        toolSizes.pen = out[StrokeTool.PEN].size;
        toolOpacities.pen = out[StrokeTool.PEN].opacity;
      }
      if (out[StrokeTool.MARKER]) {
        toolSizes.marker = out[StrokeTool.MARKER].size;
        toolOpacities.marker = out[StrokeTool.MARKER].opacity;
      }
      if (out[StrokeTool.CRAYON]) {
        toolSizes.crayon = out[StrokeTool.CRAYON].size;
        toolOpacities.crayon = out[StrokeTool.CRAYON].opacity;
      }
      if (out[StrokeTool.ERASER]) {
        toolSizes.eraser = out[StrokeTool.ERASER].size;
        toolOpacities.eraser = out[StrokeTool.ERASER].opacity;
      }
    }
  }

  const paletteColors = Array.isArray(parsed.paletteColors)
    ? parsed.paletteColors
        .filter((hex): hex is string => typeof hex === 'string' && isValidHex(hex))
        .map((hex) => normalizeHex(hex))
    : undefined;

  const guideOpacity =
    typeof parsed.guideOpacity === 'number' &&
    Number.isFinite(parsed.guideOpacity) &&
    parsed.guideOpacity >= 0.08 &&
    parsed.guideOpacity <= 0.8
      ? parsed.guideOpacity
      : undefined;
  const guideStrokeDelta =
    typeof parsed.guideStrokeDelta === 'number' &&
    Number.isFinite(parsed.guideStrokeDelta) &&
    parsed.guideStrokeDelta >= -5 &&
    parsed.guideStrokeDelta <= 6
      ? parsed.guideStrokeDelta
      : undefined;

  const dockSlots = Array.isArray(parsed.dockSlots)
    ? sanitizeDockToolSlots(parsed.dockSlots as Partial<DockToolSlotItem>[])
    : [];
  const activeSlotId =
    typeof parsed.activeSlotId === 'string' && dockSlots.some((s) => s.id === parsed.activeSlotId)
      ? parsed.activeSlotId
      : undefined;

  return {
    dockTool: parsed.dockTool,
    ...(activeBrush !== undefined ? { activeBrush } : {}),
    ...(brushSettings ? { brushSettings } : {}),
    color: normalizeHex(parsed.color),
    toolSizes,
    toolOpacities,
    savedAtMs:
      typeof parsed.savedAtMs === 'number' && Number.isFinite(parsed.savedAtMs)
        ? parsed.savedAtMs
        : 0,
    ...(paletteColors && paletteColors.length > 0 ? { paletteColors } : {}),
    ...(typeof parsed.traceMode === 'boolean' ? { traceMode: parsed.traceMode } : {}),
    ...(typeof parsed.isBlankPage === 'boolean' ? { isBlankPage: parsed.isBlankPage } : {}),
    ...(guideOpacity !== undefined ? { guideOpacity } : {}),
    ...(typeof parsed.guideVisible === 'boolean' ? { guideVisible: parsed.guideVisible } : {}),
    ...(guideStrokeDelta !== undefined ? { guideStrokeDelta } : {}),
    ...(typeof parsed.stayInLines === 'boolean'
      ? { stayInLines: parsed.paintOverLines === true ? false : parsed.stayInLines }
      : {}),
    ...(typeof parsed.paintOverLines === 'boolean' ? { paintOverLines: parsed.paintOverLines } : {}),
    ...(dockSlots.length > 0 ? { dockSlots } : {}),
    ...(activeSlotId ? { activeSlotId } : {}),
  };
}

function readPrefsMap(
  storage: Pick<Storage, 'getItem'> | null,
): StoredDrawingPrefsMap {
  if (!storage) return { byKey: {}, order: [] };
  try {
    const raw = storage.getItem(STUDIO_TOOL_STORAGE_KEY);
    if (!raw) return { byKey: {}, order: [] };
    const parsed = JSON.parse(raw) as Partial<StoredDrawingPrefsMap>;
    const byKey: Record<string, StoredStudioToolState> = {};
    const rawMap = parsed.byKey && typeof parsed.byKey === 'object' ? parsed.byKey : {};
    for (const [k, v] of Object.entries(rawMap)) {
      const valid = parseEntry(v);
      if (valid) byKey[k] = valid;
    }
    const order = Array.isArray(parsed.order)
      ? parsed.order.filter((k): k is string => typeof k === 'string' && k in byKey)
      : Object.keys(byKey);
    for (const k of Object.keys(byKey)) {
      if (!order.includes(k)) order.push(k);
    }
    return { byKey, order };
  } catch {
    return { byKey: {}, order: [] };
  }
}

export function getStudioPrefsKey(params: {
  id: string;
  sheetId: string;
  hasEdits: boolean;
}): string {
  return params.hasEdits ? `art:${params.id}` : `sheet:${params.sheetId}`;
}

export function readStoredStudioToolState(
  key: string,
  storage: Pick<Storage, 'getItem'> | null = typeof localStorage !== 'undefined'
    ? localStorage
    : null,
): StoredStudioToolState | null {
  if (!key) return null;
  const map = readPrefsMap(storage);
  return map.byKey[key] ?? null;
}

export function writeStoredStudioToolState(
  key: string,
  state: StoredStudioToolState,
  storage: Pick<Storage, 'getItem' | 'setItem'> | null = typeof localStorage !== 'undefined'
    ? localStorage
    : null,
): void {
  if (!storage || !key) return;
  try {
    const map = readPrefsMap(storage);
    const paletteColors =
      state.paletteColors && state.paletteColors.length > 0
        ? state.paletteColors
            .filter((hex) => isValidHex(hex))
            .map((hex) => normalizeHex(hex))
        : undefined;
    map.byKey[key] = {
      dockTool: state.dockTool,
      ...(state.activeBrush !== undefined ? { activeBrush: state.activeBrush } : {}),
      ...(state.brushSettings ? { brushSettings: { ...state.brushSettings } } : {}),
      color: normalizeHex(state.color),
      toolSizes: { ...state.toolSizes },
      toolOpacities: { ...state.toolOpacities },
      savedAtMs: state.savedAtMs ?? Date.now(),
      ...(paletteColors && paletteColors.length > 0 ? { paletteColors } : {}),
      ...(typeof state.traceMode === 'boolean' ? { traceMode: state.traceMode } : {}),
      ...(typeof state.isBlankPage === 'boolean' ? { isBlankPage: state.isBlankPage } : {}),
      ...(typeof state.guideOpacity === 'number'
        ? { guideOpacity: validGuideOpacityOrDefault(state.guideOpacity) }
        : {}),
      ...(typeof state.guideVisible === 'boolean' ? { guideVisible: state.guideVisible } : {}),
      ...(typeof state.guideStrokeDelta === 'number'
        ? { guideStrokeDelta: validGuideStrokeDeltaOrDefault(state.guideStrokeDelta) }
        : {}),
      ...(typeof state.stayInLines === 'boolean'
        ? { stayInLines: state.paintOverLines === true ? false : state.stayInLines }
        : {}),
      ...(typeof state.paintOverLines === 'boolean' ? { paintOverLines: state.paintOverLines } : {}),
    };
    const nextOrder = map.order.filter((k) => k !== key);
    nextOrder.push(key);
    while (nextOrder.length > MAX_STORED_DRAWING_PREFS) {
      const evicted = nextOrder.shift();
      if (evicted) delete map.byKey[evicted];
    }
    storage.setItem(STUDIO_TOOL_STORAGE_KEY, JSON.stringify({ byKey: map.byKey, order: nextOrder }));
  } catch {
    // Ignore private-browsing / storage quota errors
  }
}

export function deleteStoredStudioToolState(
  artworkId: string,
  storage: Pick<Storage, 'getItem' | 'setItem'> | null = typeof localStorage !== 'undefined'
    ? localStorage
    : null,
): void {
  if (!storage || !artworkId) return;
  const key = `art:${artworkId}`;
  try {
    const map = readPrefsMap(storage);
    if (!(key in map.byKey)) return;
    delete map.byKey[key];
    const nextOrder = map.order.filter((k) => k !== key);
    storage.setItem(STUDIO_TOOL_STORAGE_KEY, JSON.stringify({ byKey: map.byKey, order: nextOrder }));
  } catch {
    // Ignore storage errors
  }
}

/**
 * Picks the freshest tool state between an artwork's embedded Protobuf `toolState`
 * and this device's synchronous `localStorage` entry:
 * - If the user changed tool/color locally right before a refresh (before async PNG flush finished),
 *   `local.savedAtMs >= artworkUpdatedAtMs` so the instant local selection wins.
 * - If the drawing was imported or updated on another device with a newer `updatedAtMs` (or no
 *   local entry exists), the embedded Protobuf `toolState` wins.
 */
export function pickFreshestToolState(
  proto: ToolState | undefined,
  artworkUpdatedAtMs: bigint | number,
  local: StoredStudioToolState | null,
): StoredStudioToolState | null {
  const fromProto = parseProtoToolState(proto);
  if (!fromProto) return local;
  if (!local) return fromProto;
  const artMs = Number(artworkUpdatedAtMs) || 0;
  const localMs = local.savedAtMs ?? 0;
  return localMs > artMs ? local : fromProto;
}

/**
 * Picks the freshest Color/Trace mode between an artwork's persisted `traceMode`
 * and this device's synchronous `localStorage` entry so toggling Trace right before
 * a refresh survives while newer cross-device PNG edits still win.
 */
export function pickFreshestTraceMode(
  artworkTraceMode: boolean,
  artworkUpdatedAtMs: bigint | number,
  local: StoredStudioToolState | null,
): boolean {
  if (!local || typeof local.traceMode !== 'boolean') return artworkTraceMode;
  const artMs = Number(artworkUpdatedAtMs) || 0;
  const localMs = local.savedAtMs ?? 0;
  return localMs > artMs ? local.traceMode : artworkTraceMode;
}

/**
 * Resolves the active tool, hex color, and highlighted palette swatch index when restoring
 * a drawing, preferring its embedded Protobuf `toolState` (or local fallback) over sheet defaults.
 */
export function resolveRestoredToolAndColor(params: {
  palette: readonly string[];
  fallbackTool: DockToolId;
  fallbackColor: string;
  fallbackSwatchIndex: number | null;
  stored: StoredStudioToolState | null;
}): {
  dockTool: DockToolId;
  color: string;
  selectedSwatchIndex: number | null;
} {
  const { palette, fallbackTool, fallbackColor, fallbackSwatchIndex, stored } = params;
  if (!stored) {
    return {
      dockTool: fallbackTool,
      color: fallbackColor,
      selectedSwatchIndex: fallbackSwatchIndex,
    };
  }

  const normalized = normalizeHex(stored.color);
  const matchIdx = palette.findIndex(
    (hex) => isValidHex(hex) && normalizeHex(hex) === normalized,
  );
  return {
    dockTool: stored.dockTool,
    color: normalized,
    selectedSwatchIndex: matchIdx >= 0 ? matchIdx : null,
  };
}
