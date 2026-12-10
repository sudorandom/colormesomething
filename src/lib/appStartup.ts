import { StrokeTool, type SavedArtwork } from '../gen/coloring/v1/artwork_pb';
import type { DockToolId } from '../components/PencilKitDock';
import { parseAppRoute } from './appRoutes';
import { createNewArtwork } from './storage';
import {
  readStoredStudioToolState,
  resolveRestoredToolAndColor,
  type StoredStudioToolState,
} from './studioPrefs';
import {
  BLANK_SHEET,
  BLANK_SHEET_ID,
  COLORING_SHEETS,
  getDefaultPaletteForSheet,
  getSheetById,
  isBlankSheetId,
  type ColoringSheet,
} from '../types/sheets';

export const DEFAULT_SHEET = COLORING_SHEETS[0];
export const DEFAULT_SHEET_PALETTE = getDefaultPaletteForSheet(DEFAULT_SHEET.id);
export const TRACE_DEFAULT_COLOR = '#1C1C1E';

export type LastOpenedState =
  | { kind: 'saved'; artworkId: string }
  | { kind: 'sheet'; sheetId: string; traceMode?: boolean };

const LAST_OPENED_STORAGE_KEY = 'squirrel-coloring-last-opened-v1';
const SAVED_COUNT_HINT_KEY = 'squirrel-coloring-saved-count-v1';

export function readSavedCountHint(): number | undefined {
  try {
    const raw = localStorage.getItem(SAVED_COUNT_HINT_KEY);
    if (raw === null) return undefined;
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export function writeSavedCountHint(count: number): void {
  try {
    localStorage.setItem(SAVED_COUNT_HINT_KEY, String(Math.max(0, Math.floor(count))));
  } catch {
    // Ignore storage quota errors
  }
}

export function readLastOpened(): LastOpenedState | null {
  try {
    const raw = localStorage.getItem(LAST_OPENED_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LastOpenedState>;
    if (parsed.kind === 'saved' && typeof parsed.artworkId === 'string' && parsed.artworkId) {
      return { kind: 'saved', artworkId: parsed.artworkId };
    }
    if (parsed.kind === 'sheet' && typeof parsed.sheetId === 'string' && parsed.sheetId) {
      return { kind: 'sheet', sheetId: parsed.sheetId, traceMode: Boolean(parsed.traceMode) };
    }
  } catch {
    // Ignore storage read errors
  }
  return null;
}

export function writeLastOpened(next: LastOpenedState): void {
  try {
    localStorage.setItem(LAST_OPENED_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
}

export function dockToolToStrokeTool(tool: Exclude<DockToolId, 'fill'>): StrokeTool {
  if (tool === 'pencil') return StrokeTool.PENCIL;
  if (tool === 'pen') return StrokeTool.PEN;
  if (tool === 'crayon') return StrokeTool.CRAYON;
  if (tool === 'eraser') return StrokeTool.ERASER;
  return StrokeTool.MARKER;
}

export interface InitialStartupState {
  artwork: SavedArtwork;
  traceMode: boolean;
  dockTool: DockToolId;
  color: string;
  selectedSwatchIndex: number | null;
  storedToolState: StoredStudioToolState | null;
  ready: boolean;
}

export function resolveInitialStartupState(): InitialStartupState {
  const buildLocalSheetState = (sheet: ColoringSheet, wantsTrace: boolean): InitialStartupState => {
    const sheetPalette =
      sheet.suggestedColors && sheet.suggestedColors.length > 0
        ? sheet.suggestedColors.slice(0, 6)
        : getDefaultPaletteForSheet(sheet.id);
    const isBlank = isBlankSheetId(sheet.id);
    const effectiveTrace = isBlank ? false : wantsTrace;
    const storedToolState = readStoredStudioToolState(`sheet:${sheet.id}`);
    const restored = resolveRestoredToolAndColor({
      palette: sheetPalette,
      fallbackTool: isBlank || effectiveTrace ? 'pencil' : 'fill',
      fallbackColor: effectiveTrace
        ? TRACE_DEFAULT_COLOR
        : (sheetPalette[0] ?? DEFAULT_SHEET_PALETTE[0]),
      fallbackSwatchIndex: effectiveTrace ? null : 0,
      stored: storedToolState,
    });
    return {
      artwork: createNewArtwork({
        sheetId: sheet.id,
        sheetTitle: sheet.title,
        traceMode: effectiveTrace,
        paletteColors: sheetPalette,
      }),
      traceMode: effectiveTrace,
      dockTool: restored.dockTool,
      color: restored.color,
      selectedSwatchIndex: restored.selectedSwatchIndex,
      storedToolState,
      ready: true,
    };
  };

  const buildCachedSavedShellState = (artworkId: string): InitialStartupState | null => {
    const cached = readStoredStudioToolState(`art:${artworkId}`);
    if (!cached) return null;
    const isBlank = Boolean(cached.isBlankPage);
    const effectiveTrace = isBlank ? false : Boolean(cached.traceMode);
    const palette =
      cached.paletteColors && cached.paletteColors.length > 0
        ? cached.paletteColors
        : DEFAULT_SHEET_PALETTE;
    const restored = resolveRestoredToolAndColor({
      palette,
      fallbackTool: isBlank || effectiveTrace ? 'pencil' : 'fill',
      fallbackColor: effectiveTrace
        ? TRACE_DEFAULT_COLOR
        : (palette[0] ?? DEFAULT_SHEET_PALETTE[0]),
      fallbackSwatchIndex: effectiveTrace ? null : 0,
      stored: cached,
    });
    return {
      artwork: createNewArtwork({
        sheetId: isBlank ? BLANK_SHEET_ID : DEFAULT_SHEET.id,
        sheetTitle: isBlank ? BLANK_SHEET.title : DEFAULT_SHEET.title,
        traceMode: effectiveTrace,
        paletteColors: palette,
      }),
      traceMode: effectiveTrace,
      dockTool: restored.dockTool,
      color: restored.color,
      selectedSwatchIndex: restored.selectedSwatchIndex,
      storedToolState: cached,
      ready: false,
    };
  };

  if (typeof window !== 'undefined') {
    const route = parseAppRoute(window.location.pathname, window.location.search);
    if (route.view === 'drawing') {
      const cached = buildCachedSavedShellState(route.artworkId);
      if (cached) return cached;
    } else if (route.view === 'sheet') {
      if (isBlankSheetId(route.sheetId)) {
        return buildLocalSheetState(BLANK_SHEET, false);
      }
      const builtIn = getSheetById(route.sheetId);
      if (builtIn && !/^https?:\/\//i.test(builtIn.svgUrl)) {
        return buildLocalSheetState(builtIn, Boolean(route.traceMode));
      }
    } else if (route.view === 'home') {
      const lastOpened = readLastOpened();
      if (lastOpened?.kind === 'saved') {
        const cached = buildCachedSavedShellState(lastOpened.artworkId);
        if (cached) return cached;
      } else if (lastOpened?.kind === 'sheet') {
        if (isBlankSheetId(lastOpened.sheetId)) {
          return buildLocalSheetState(BLANK_SHEET, false);
        }
        const builtIn = getSheetById(lastOpened.sheetId);
        if (builtIn && !/^https?:\/\//i.test(builtIn.svgUrl)) {
          return buildLocalSheetState(builtIn, Boolean(lastOpened.traceMode));
        }
      }
    }
  }

  return {
    artwork: createNewArtwork({
      sheetId: DEFAULT_SHEET.id,
      sheetTitle: DEFAULT_SHEET.title,
      paletteColors: DEFAULT_SHEET_PALETTE,
    }),
    traceMode: false,
    dockTool: 'fill',
    color: DEFAULT_SHEET_PALETTE[0],
    selectedSwatchIndex: 0,
    storedToolState: null,
    ready: false,
  };
}
