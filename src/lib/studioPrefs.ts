import { create } from '@bufbuild/protobuf';
import type { DockToolId } from '../components/PencilKitDock';
import {
  DockTool,
  ToolStateSchema,
  type ToolState,
} from '../gen/coloring/v1/artwork_pb';
import { isValidHex, normalizeHex } from './color';

export const STUDIO_TOOL_STORAGE_KEY = 'squirrel-coloring-studio-tool-v2';
const MAX_STORED_DRAWING_PREFS = 64;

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
export const DEFAULT_STAY_IN_LINES = false;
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
  return Number.isFinite(v) && v >= 0.004 && v <= 0.12 ? v : fallback;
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
  return create(ToolStateSchema, {
    activeTool: dockToolIdToProto(state.dockTool),
    color: normalizeHex(state.color),
    pencilSize: state.toolSizes.pencil,
    penSize: state.toolSizes.pen,
    markerSize: state.toolSizes.marker,
    crayonSize: state.toolSizes.crayon,
    eraserSize: state.toolSizes.eraser,
    fillOpacity: state.toolOpacities.fill,
    pencilOpacity: state.toolOpacities.pencil,
    penOpacity: state.toolOpacities.pen,
    markerOpacity: state.toolOpacities.marker,
    crayonOpacity: state.toolOpacities.crayon,
    eraserOpacity: state.toolOpacities.eraser,
    guideOpacity: validGuideOpacityOrDefault(state.guideOpacity),
    guideHidden: state.guideVisible === false,
    guideStrokeDelta: validGuideStrokeDeltaOrDefault(state.guideStrokeDelta),
    stayInLines: state.paintOverLines ? false : Boolean(state.stayInLines),
    paintOverLines: Boolean(state.paintOverLines),
  });
}

/**
 * Parses an embedded Protobuf `ToolState` from `SavedArtwork.toolState`, returning `null`
 * if unset or invalid (e.g. legacy drawings created before `tool_state` was added).
 */
export function parseProtoToolState(proto: ToolState | undefined): StoredStudioToolState | null {
  if (!proto) return null;
  const dockTool = protoToDockToolId(proto.activeTool);
  if (!dockTool || !proto.color || !isValidHex(proto.color)) return null;

  return {
    dockTool,
    color: normalizeHex(proto.color),
    toolSizes: {
      pencil: validSizeOrDefault(proto.pencilSize, DEFAULT_TOOL_SIZES.pencil),
      pen: validSizeOrDefault(proto.penSize, DEFAULT_TOOL_SIZES.pen),
      marker: validSizeOrDefault(proto.markerSize, DEFAULT_TOOL_SIZES.marker),
      crayon: validSizeOrDefault(proto.crayonSize, DEFAULT_TOOL_SIZES.crayon),
      eraser: validSizeOrDefault(proto.eraserSize, DEFAULT_TOOL_SIZES.eraser),
    },
    toolOpacities: {
      fill: validOpacityOrDefault(proto.fillOpacity, DEFAULT_TOOL_OPACITIES.fill),
      pencil: validOpacityOrDefault(proto.pencilOpacity, DEFAULT_TOOL_OPACITIES.pencil),
      pen: validOpacityOrDefault(proto.penOpacity, DEFAULT_TOOL_OPACITIES.pen),
      marker: validOpacityOrDefault(proto.markerOpacity, DEFAULT_TOOL_OPACITIES.marker),
      crayon: validOpacityOrDefault(proto.crayonOpacity, DEFAULT_TOOL_OPACITIES.crayon),
      eraser: validOpacityOrDefault(proto.eraserOpacity, DEFAULT_TOOL_OPACITIES.eraser),
    },
    guideOpacity: validGuideOpacityOrDefault(proto.guideOpacity),
    guideVisible: !proto.guideHidden,
    guideStrokeDelta: validGuideStrokeDeltaOrDefault(proto.guideStrokeDelta),
    stayInLines: proto.paintOverLines ? false : Boolean(proto.stayInLines),
    paintOverLines: Boolean(proto.paintOverLines),
  };
}

function approxEqual(a: number, b: number): boolean {
  return Math.abs(a - b) < 1e-4;
}

/**
 * Returns true when an existing Protobuf `ToolState` already matches `next`
 * so unchanged tool state does not trigger redundant persistence writes.
 */
export function isProtoToolStateEqual(
  proto: ToolState | undefined,
  next: StoredStudioToolState,
): boolean {
  const parsed = parseProtoToolState(proto);
  if (!parsed) return false;
  if (parsed.dockTool !== next.dockTool) return false;
  if (parsed.color !== normalizeHex(next.color)) return false;
  for (const tool of SIZED_TOOLS) {
    if (!approxEqual(parsed.toolSizes[tool], next.toolSizes[tool])) return false;
  }
  for (const tool of VALID_DOCK_TOOLS) {
    if (!approxEqual(parsed.toolOpacities[tool], next.toolOpacities[tool])) return false;
  }
  if (
    !approxEqual(
      validGuideOpacityOrDefault(parsed.guideOpacity),
      validGuideOpacityOrDefault(next.guideOpacity),
    )
  ) {
    return false;
  }
  if ((parsed.guideVisible ?? DEFAULT_GUIDE_VISIBLE) !== (next.guideVisible ?? DEFAULT_GUIDE_VISIBLE)) {
    return false;
  }
  if (
    !approxEqual(
      validGuideStrokeDeltaOrDefault(parsed.guideStrokeDelta),
      validGuideStrokeDeltaOrDefault(next.guideStrokeDelta),
    )
  ) {
    return false;
  }
  const nextPaintOver = next.paintOverLines ?? DEFAULT_PAINT_OVER_LINES;
  const nextStayInLines = nextPaintOver ? false : (next.stayInLines ?? DEFAULT_STAY_IN_LINES);
  if ((parsed.stayInLines ?? DEFAULT_STAY_IN_LINES) !== nextStayInLines) {
    return false;
  }
  if ((parsed.paintOverLines ?? DEFAULT_PAINT_OVER_LINES) !== nextPaintOver) {
    return false;
  }
  return true;
}

function parseEntry(raw: unknown): StoredStudioToolState | null {
  if (!raw || typeof raw !== 'object') return null;
  const parsed = raw as Partial<{
    dockTool: unknown;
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
  }>;
  if (!isDockToolId(parsed.dockTool)) return null;
  if (typeof parsed.color !== 'string' || !isValidHex(parsed.color)) return null;

  const toolSizes: Record<SizedDockToolId, number> = { ...DEFAULT_TOOL_SIZES };
  if (parsed.toolSizes && typeof parsed.toolSizes === 'object') {
    for (const tool of SIZED_TOOLS) {
      const v = parsed.toolSizes[tool];
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0.004 && v <= 0.12) {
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

  return {
    dockTool: parsed.dockTool,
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
