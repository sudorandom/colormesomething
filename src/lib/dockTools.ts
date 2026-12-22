import { create } from '@bufbuild/protobuf';
import {
  DockToolSlotSchema,
  StrokeTool,
  type DockToolSlot as ProtoDockToolSlot,
} from '../gen/coloring/v1/artwork_pb';
import {
  BRUSH_RUNTIME_SPECS,
  isKnownConcreteStrokeTool,
  resolveActiveStrokeTool,
  type ConcreteStrokeTool,
} from './brushes/runtimeRegistry';
import { isValidHex, normalizeHex } from './color';

export interface DockToolSlotItem {
  id: string;
  kind: 'fill' | 'brush';
  brush?: ConcreteStrokeTool;
  color: string;
  size: number;
  opacity: number;
}

export const MAX_DOCK_TOOL_SLOTS = 8;

const DEFAULT_FALLBACK_COLORS = [
  '#E63946', // Vermilion
  '#2B2D42', // Charcoal Ink
  '#F77F00', // Tangerine
  '#1FA2D6', // Caribbean Blue
  '#43AA8B', // Seafoam Green
  '#9333EA', // Amethyst
  '#FACC15', // Daffodil
  '#EC4899', // Bubblegum
] as const;

let slotCounter = 0;

export function createDockToolSlotId(prefix = 'slot'): string {
  slotCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${slotCounter.toString(36)}`;
}

function clampSize(size: number, fallback: number): number {
  return Number.isFinite(size) && size >= 0.004 && size <= 0.45 ? size : fallback;
}

function clampOpacity(opacity: number, fallback: number): number {
  return Number.isFinite(opacity) && opacity >= 0.05 && opacity <= 1 ? opacity : fallback;
}

/**
 * Picks a curated starter set of physical tools for a drawing, pre-colored from
 * the sheet's palette so every drawing opens with an inviting, distinct tool tray.
 */
export function createStarterDockToolSlots(
  paletteColors: readonly string[] = [],
  options?: {
    primaryColor?: string;
    primaryIsFill?: boolean;
    primaryBrush?: ConcreteStrokeTool;
  },
): DockToolSlotItem[] {
  const validPalette = paletteColors
    .filter((hex) => typeof hex === 'string' && isValidHex(hex))
    .map((hex) => normalizeHex(hex));

  const pickColor = (idx: number): string => {
    if (idx < validPalette.length) return validPalette[idx];
    return DEFAULT_FALLBACK_COLORS[idx % DEFAULT_FALLBACK_COLORS.length];
  };

  const markerSpec = BRUSH_RUNTIME_SPECS[StrokeTool.MARKER];
  const pencilSpec = BRUSH_RUNTIME_SPECS[StrokeTool.PENCIL];
  const brushPenSpec = BRUSH_RUNTIME_SPECS[StrokeTool.BRUSH_PEN];
  const crayonSpec = BRUSH_RUNTIME_SPECS[StrokeTool.CRAYON];

  const primaryColor = options?.primaryColor ? normalizeHex(options.primaryColor) : pickColor(0);

  const slots: DockToolSlotItem[] = [
    {
      id: 'slot-fill',
      kind: 'fill',
      color: options?.primaryIsFill ? primaryColor : pickColor(0),
      size: markerSpec.defaultSize,
      opacity: 1,
    },
    {
      id: 'slot-pencil',
      kind: 'brush',
      brush: StrokeTool.PENCIL,
      color:
        !options?.primaryIsFill && options?.primaryBrush === StrokeTool.PENCIL
          ? primaryColor
          : pickColor(1),
      size: pencilSpec.defaultSize,
      opacity: pencilSpec.defaultOpacity,
    },
    {
      id: 'slot-marker',
      kind: 'brush',
      brush: StrokeTool.MARKER,
      color:
        !options?.primaryIsFill && options?.primaryBrush === StrokeTool.MARKER
          ? primaryColor
          : pickColor(2),
      size: markerSpec.defaultSize,
      opacity: markerSpec.defaultOpacity,
    },
    {
      id: 'slot-brush-pen',
      kind: 'brush',
      brush: StrokeTool.BRUSH_PEN,
      color:
        !options?.primaryIsFill && options?.primaryBrush === StrokeTool.BRUSH_PEN
          ? primaryColor
          : pickColor(3),
      size: brushPenSpec.defaultSize,
      opacity: brushPenSpec.defaultOpacity,
    },
    {
      id: 'slot-crayon',
      kind: 'brush',
      brush: StrokeTool.CRAYON,
      color:
        !options?.primaryIsFill && options?.primaryBrush === StrokeTool.CRAYON
          ? primaryColor
          : pickColor(4),
      size: crayonSpec.defaultSize,
      opacity: crayonSpec.defaultOpacity,
    },
  ];

  // If a legacy drawing was using another brush (e.g. Watercolor, Pen, Charcoal), ensure it's in the tray
  const customBrush = options?.primaryBrush;
  if (
    !options?.primaryIsFill &&
    customBrush &&
    customBrush !== StrokeTool.ERASER &&
    !slots.some((s) => s.kind === 'brush' && s.brush === customBrush)
  ) {
    const spec = BRUSH_RUNTIME_SPECS[customBrush];
    slots.splice(1, 0, {
      id: `slot-brush-${customBrush}`,
      kind: 'brush',
      brush: customBrush,
      color: primaryColor,
      size: spec.defaultSize,
      opacity: spec.defaultOpacity,
    });
  }

  return slots.slice(0, MAX_DOCK_TOOL_SLOTS);
}

/**
 * Picks a fresh, distinct color for a newly added tool slot by preferring unused
 * colors from the active sheet palette before falling back to studio defaults.
 */
export function pickColorForNewDockTool(
  existingSlots: readonly DockToolSlotItem[],
  paletteColors: readonly string[],
): string {
  const used = new Set(existingSlots.map((s) => normalizeHex(s.color)));
  for (const hex of paletteColors) {
    if (isValidHex(hex)) {
      const norm = normalizeHex(hex);
      if (!used.has(norm)) return norm;
    }
  }
  for (const hex of DEFAULT_FALLBACK_COLORS) {
    if (!used.has(hex)) return hex;
  }
  return DEFAULT_FALLBACK_COLORS[existingSlots.length % DEFAULT_FALLBACK_COLORS.length];
}

export function sanitizeDockToolSlots(
  raw: readonly Partial<DockToolSlotItem>[] | undefined,
): DockToolSlotItem[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const seenIds = new Set<string>();
  const out: DockToolSlotItem[] = [];

  for (let i = 0; i < raw.length && out.length < MAX_DOCK_TOOL_SLOTS; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const kind = item.kind === 'fill' ? 'fill' : 'brush';
    const rawId = typeof item.id === 'string' && item.id.trim().length > 0 ? item.id.trim() : `slot-${i + 1}`;
    const id = seenIds.has(rawId) ? `${rawId}-${i + 1}` : rawId;
    seenIds.add(id);

    const color =
      typeof item.color === 'string' && isValidHex(item.color)
        ? normalizeHex(item.color)
        : DEFAULT_FALLBACK_COLORS[out.length % DEFAULT_FALLBACK_COLORS.length];

    if (kind === 'fill') {
      out.push({
        id,
        kind: 'fill',
        color,
        size: BRUSH_RUNTIME_SPECS[StrokeTool.MARKER].defaultSize,
        opacity: clampOpacity(item.opacity ?? 1, 1),
      });
    } else {
      const rawBrush =
        typeof item.brush === 'number' && isKnownConcreteStrokeTool(item.brush)
          ? resolveActiveStrokeTool(item.brush)
          : StrokeTool.MARKER;
      const brush: ConcreteStrokeTool = rawBrush === StrokeTool.ERASER ? StrokeTool.MARKER : rawBrush;
      const spec = BRUSH_RUNTIME_SPECS[brush];
      out.push({
        id,
        kind: 'brush',
        brush,
        color,
        size: clampSize(item.size ?? spec.defaultSize, spec.defaultSize),
        opacity: clampOpacity(item.opacity ?? spec.defaultOpacity, spec.defaultOpacity),
      });
    }
  }

  return out;
}

export function serializeDockToolSlotsToProto(
  slots: readonly DockToolSlotItem[],
): ProtoDockToolSlot[] {
  return slots.slice(0, MAX_DOCK_TOOL_SLOTS).map((slot) =>
    create(DockToolSlotSchema, {
      id: slot.id,
      isFill: slot.kind === 'fill',
      brush: slot.kind === 'fill' ? StrokeTool.UNSPECIFIED : (slot.brush ?? StrokeTool.MARKER),
      color: normalizeHex(slot.color),
      size: slot.size,
      opacity: slot.opacity,
    }),
  );
}

export function parseDockToolSlotsFromProto(
  protoSlots: readonly ProtoDockToolSlot[] | undefined,
): DockToolSlotItem[] {
  if (!Array.isArray(protoSlots) || protoSlots.length === 0) return [];
  return sanitizeDockToolSlots(
    protoSlots.map((slot) => ({
      id: slot.id,
      kind: slot.isFill ? 'fill' : 'brush',
      brush: slot.isFill ? undefined : (slot.brush as ConcreteStrokeTool),
      color: slot.color,
      size: slot.size,
      opacity: slot.opacity,
    })),
  );
}

/**
 * Resolves the per-drawing physical tool palette and active slot ID when opening or
 * restoring a drawing. Uses saved `dockSlots` if present; otherwise seeds a rich starter
 * palette colored from the drawing's palette and selects the slot matching the active tool.
 */
export function resolveRestoredDockPalette(params: {
  savedSlots?: readonly DockToolSlotItem[];
  savedActiveSlotId?: string;
  paletteColors: readonly string[];
  dockTool: 'fill' | 'pencil' | 'pen' | 'marker' | 'crayon' | 'eraser';
  activeBrush: ConcreteStrokeTool;
  color: string;
}): { slots: DockToolSlotItem[]; activeSlotId: string | null } {
  const cleaned = sanitizeDockToolSlots(params.savedSlots);
  const slots =
    cleaned.length > 0
      ? cleaned
      : createStarterDockToolSlots(params.paletteColors, {
          primaryColor: params.color,
          primaryIsFill: params.dockTool === 'fill',
          primaryBrush: params.activeBrush,
        });

  if (params.dockTool === 'eraser') {
    return { slots, activeSlotId: null };
  }

  if (params.savedActiveSlotId && slots.some((s) => s.id === params.savedActiveSlotId)) {
    return { slots, activeSlotId: params.savedActiveSlotId };
  }

  if (params.dockTool === 'fill') {
    const fillSlot = slots.find((s) => s.kind === 'fill');
    return { slots, activeSlotId: fillSlot?.id ?? slots[0]?.id ?? null };
  }

  const brushSlot = slots.find((s) => s.kind === 'brush' && s.brush === params.activeBrush);
  return { slots, activeSlotId: brushSlot?.id ?? slots[0]?.id ?? null };
}

/**
 * Replaces an existing dock slot's tool type (e.g. Crayon -> Pen or Fill) while
 * preserving the slot's ID and exact color, adopting sensible default size/opacity
 * for the new brush head.
 */
export function swapDockToolSlotKind(
  slots: readonly DockToolSlotItem[],
  slotId: string,
  choice: { kind: 'fill' } | { kind: 'brush'; brush: ConcreteStrokeTool },
): { slots: DockToolSlotItem[]; updated: DockToolSlotItem | null } {
  let updated: DockToolSlotItem | null = null;
  const next = slots.map((slot) => {
    if (slot.id !== slotId) return slot;
    if (choice.kind === 'fill') {
      updated = {
        id: slot.id,
        kind: 'fill',
        color: slot.color,
        size: BRUSH_RUNTIME_SPECS[StrokeTool.MARKER].defaultSize,
        opacity: 1,
      };
      return updated;
    }
    const spec = BRUSH_RUNTIME_SPECS[choice.brush];
    updated = {
      id: slot.id,
      kind: 'brush',
      brush: choice.brush,
      color: slot.color,
      size: spec.defaultSize,
      opacity: spec.defaultOpacity,
    };
    return updated;
  });
  return { slots: next, updated };
}

/**
 * Moves a dock tool slot to a new index, returning a new array without mutating input.
 */
export function reorderDockToolSlots(
  slots: readonly DockToolSlotItem[],
  slotId: string,
  targetIndex: number,
): DockToolSlotItem[] {
  const fromIdx = slots.findIndex((s) => s.id === slotId);
  if (fromIdx < 0) return [...slots];
  const clampedTo = Math.max(0, Math.min(slots.length - 1, targetIndex));
  if (fromIdx === clampedTo) return [...slots];
  const next = [...slots];
  const [moved] = next.splice(fromIdx, 1);
  next.splice(clampedTo, 0, moved);
  return next;
}

/**
 * Duplicates a dock tool slot right beside the original (preserving kind, brush,
 * color, size, and opacity) unless the dock is already at `MAX_DOCK_TOOL_SLOTS`.
 */
export function duplicateDockToolSlot(
  slots: readonly DockToolSlotItem[],
  slotId: string,
): { slots: DockToolSlotItem[]; duplicated: DockToolSlotItem | null } {
  if (slots.length >= MAX_DOCK_TOOL_SLOTS) {
    return { slots: [...slots], duplicated: null };
  }
  const idx = slots.findIndex((s) => s.id === slotId);
  if (idx < 0) return { slots: [...slots], duplicated: null };
  const source = slots[idx];
  const duplicated: DockToolSlotItem = {
    ...source,
    id: createDockToolSlotId(source.kind === 'fill' ? 'fill' : 'brush'),
  };
  const next = [...slots];
  next.splice(idx + 1, 0, duplicated);
  return { slots: next, duplicated };
}
