import type { SavedArtwork } from '../gen/coloring/v1/artwork_pb';
import {
  resolveCanonicalSheetId,
  type ColoringSheet,
} from '../types/sheets';
import {
  addDaysToIsoDate,
  filterAvailableSheets,
  getLocalDateIso,
  isSheetAvailableOnDate,
  isValidIsoDate,
} from './dailyDate';
import type { SavedArtworkListItem } from './storage';
import { resolveArtworkCompletionState } from './templateProgress';

export {
  addDaysToIsoDate,
  filterAvailableSheets,
  getLocalDateIso,
  isSheetAvailableOnDate,
  isValidIsoDate,
};

export const DAILY_CATEGORY_ID = 'daily';
export const DAILY_COMPLETIONS_STORAGE_KEY = 'colormesomething:daily-completions:v1';
export const DAILY_BANNER_DISMISSED_STORAGE_KEY = 'colormesomething:daily-banner-dismissed:v1';

/**
 * Feature flag gating the public Daily Challenge UI (spotlight card + Daily sidebar tab).
 * Enabled in local dev for review; keep false in production until a full offline year
 * of daily coloring sheets is populated and audited.
 */
export const DAILY_CHALLENGE_UI_ENABLED: boolean = Boolean(
  typeof import.meta !== 'undefined' &&
    (import.meta as { env?: { DEV?: boolean } }).env?.DEV,
);

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export interface DailyCompletionRecord {
  sheetId: string;
  /** Timestamp (ms since epoch) when the daily sheet was first recorded as completed */
  completedAtMs: number;
  /** True when completed on the local calendar date matching the sheet's `dailyDate` */
  completedOnDay: boolean;
}

export type DailyCompletionMap = Record<string, DailyCompletionRecord>;

export interface DailyCompletionStats {
  /** Total unique daily coloring sheets completed (on their day or later) */
  totalCompleted: number;
  /** Total daily coloring sheets completed on their actual calendar day */
  completedOnDayCount: number;
  /** Consecutive calendar days completed on their day ending today (or yesterday if today is not yet done) */
  currentStreak: number;
  /** Longest historical run of consecutive calendar days completed on their day */
  longestStreak: number;
  /** Sorted ISO dates (`YYYY-MM-DD`) of all completed daily sheets */
  completedDates: string[];
}

/**
 * Finds the daily coloring sheet for a specific local ISO date (`YYYY-MM-DD`).
 * Checks exact `YYYY-MM-DD` first (so year-specific releases & shifting holidays take
 * priority), then falls back to evergreen annual `MM-DD` cycling among already-released
 * daily sheets so offline devices always have a seasonal page in future years.
 */
export function getDailySheetForDate(
  sheets: readonly ColoringSheet[],
  dateIso: string = getLocalDateIso(),
): ColoringSheet | undefined {
  const exact = sheets.find((sheet) => sheet.dailyDate === dateIso);
  if (exact) return exact;
  if (!isValidIsoDate(dateIso)) return undefined;
  const targetMmDd = dateIso.slice(5);
  let fallback: ColoringSheet | undefined;
  for (const sheet of sheets) {
    if (!sheet.dailyDate || !isValidIsoDate(sheet.dailyDate)) continue;
    if (sheet.dailyDate > dateIso) continue;
    if (sheet.dailyDate.slice(5) === targetMmDd) {
      if (!fallback || sheet.dailyDate > (fallback.dailyDate ?? '')) {
        fallback = sheet;
      }
    }
  }
  return fallback;
}

/**
 * Returns all unlocked daily coloring sheets (`dailyDate <= todayIso`),
 * ordered newest date first so Today's Daily Page always leads.
 */
export function getReleasedDailySheets(
  sheets: readonly ColoringSheet[],
  todayIso: string = getLocalDateIso(),
): ColoringSheet[] {
  return sheets
    .filter(
      (sheet) =>
        Boolean(sheet.dailyDate) &&
        isValidIsoDate(sheet.dailyDate) &&
        sheet.dailyDate <= todayIso,
    )
    .sort((a, b) => (b.dailyDate ?? '').localeCompare(a.dailyDate ?? ''));
}

/**
 * Formats an ISO `YYYY-MM-DD` date for display in the active locale (e.g. "Dec 14" or "December 14, 2026").
 */
export function formatDailyDateLabel(
  isoDate: string,
  locale: string = 'en',
  style: 'short' | 'long' = 'short',
): string {
  const match = ISO_DATE_RE.exec(isoDate);
  if (!match) return isoDate;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  try {
    return new Intl.DateTimeFormat(
      locale,
      style === 'long'
        ? { month: 'long', day: 'numeric', year: 'numeric' }
        : { month: 'short', day: 'numeric' },
    ).format(date);
  } catch {
    return isoDate;
  }
}

export function readDailyCompletions(): DailyCompletionMap {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(DAILY_COMPLETIONS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: DailyCompletionMap = {};
    for (const [dateKey, entry] of Object.entries(parsed)) {
      if (!isValidIsoDate(dateKey) || !entry || typeof entry !== 'object') continue;
      const rec = entry as Partial<DailyCompletionRecord>;
      if (
        typeof rec.sheetId === 'string' &&
        rec.sheetId.length > 0 &&
        typeof rec.completedAtMs === 'number' &&
        Number.isFinite(rec.completedAtMs)
      ) {
        out[dateKey] = {
          sheetId: rec.sheetId,
          completedAtMs: rec.completedAtMs,
          completedOnDay: Boolean(rec.completedOnDay),
        };
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function writeDailyCompletions(map: DailyCompletionMap): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(DAILY_COMPLETIONS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

export function readDismissedDailyBannerDate(): string | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(DAILY_BANNER_DISMISSED_STORAGE_KEY);
    return raw && isValidIsoDate(raw) ? raw : null;
  } catch {
    return null;
  }
}

export function writeDismissedDailyBannerDate(dateIso: string): void {
  if (typeof localStorage === 'undefined' || !isValidIsoDate(dateIso)) return;
  try {
    localStorage.setItem(DAILY_BANNER_DISMISSED_STORAGE_KEY, dateIso);
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

export function isDailyBannerDismissedForDate(
  dismissedDate: string | null,
  todayIso: string = getLocalDateIso(),
): boolean {
  return Boolean(dismissedDate && isValidIsoDate(dismissedDate) && dismissedDate === todayIso);
}

export function shouldShowDailyBanner(params: {
  enabled: boolean;
  hasTodaySheet: boolean;
  todayCompleted: boolean;
  dismissedDate: string | null;
  todayIso: string;
}): boolean {
  return (
    params.enabled &&
    params.hasTodaySheet &&
    !params.todayCompleted &&
    !isDailyBannerDismissedForDate(params.dismissedDate, params.todayIso)
  );
}

function resolveArtworkTimestampMs(artwork: SavedArtwork, fallbackNowMs: number): number {
  const updated = Number(artwork.updatedAtMs || 0n);
  if (Number.isFinite(updated) && updated > 0) return updated;
  const created = Number(artwork.createdAtMs || 0n);
  if (Number.isFinite(created) && created > 0) return created;
  return fallbackNowMs;
}

/**
 * Pure reconciliation helper that updates stored daily-challenge completion records
 * from the user's saved artworks. Preserves `completedOnDay: true` once earned so
 * revisiting a finished daily page on a later date never erases the on-day record.
 */
export function reconcileDailyCompletions(
  prev: DailyCompletionMap,
  savedArtworks: readonly SavedArtworkListItem[],
  allSheets: readonly ColoringSheet[],
  nowMs: number = Date.now(),
): { next: DailyCompletionMap; changed: boolean } {
  const dailyDateBySheetId = new Map<string, string>();
  for (const sheet of allSheets) {
    if (sheet.dailyDate && isValidIsoDate(sheet.dailyDate)) {
      dailyDateBySheetId.set(sheet.id, sheet.dailyDate);
    }
  }
  if (dailyDateBySheetId.size === 0) {
    return { next: prev, changed: false };
  }

  let changed = false;
  const next: DailyCompletionMap = { ...prev };

  for (const item of savedArtworks) {
    const art = item.artwork;
    if (!art.sheetId) continue;
    const canonicalId = resolveCanonicalSheetId(art.sheetId);
    const dailyDate = dailyDateBySheetId.get(canonicalId);
    if (!dailyDate) continue;
    if (resolveArtworkCompletionState(art) !== 'completed') continue;

    const completedAtMs = resolveArtworkTimestampMs(art, nowMs);
    const completedLocalDate = getLocalDateIso(completedAtMs);
    const completedOnDay = completedLocalDate === dailyDate;

    const existing = next[dailyDate];
    if (!existing) {
      next[dailyDate] = {
        sheetId: canonicalId,
        completedAtMs,
        completedOnDay,
      };
      changed = true;
    } else if (!existing.completedOnDay && completedOnDay) {
      next[dailyDate] = {
        sheetId: canonicalId,
        completedAtMs: Math.min(existing.completedAtMs, completedAtMs),
        completedOnDay: true,
      };
      changed = true;
    }
  }

  return { next, changed };
}

/**
 * Silently persists daily-challenge completion history in localStorage whenever
 * artworks are saved or completed. Data is kept locally for future streak/stats UI.
 */
export function syncDailyCompletionsFromArtworks(
  savedArtworks: readonly SavedArtworkListItem[],
  allSheets: readonly ColoringSheet[],
  nowMs: number = Date.now(),
): DailyCompletionMap {
  const prev = readDailyCompletions();
  const { next, changed } = reconcileDailyCompletions(prev, savedArtworks, allSheets, nowMs);
  if (changed) {
    writeDailyCompletions(next);
  }
  return next;
}

/**
 * Computes total completed daily sheets and on-day streak metrics from persisted records.
 */
export function computeDailyCompletionStats(
  records: DailyCompletionMap,
  todayIso: string = getLocalDateIso(),
): DailyCompletionStats {
  const completedDates = Object.keys(records)
    .filter((d) => isValidIsoDate(d))
    .sort();
  const onDayDates = completedDates.filter((d) => records[d]?.completedOnDay);

  let longestStreak = 0;
  let run = 0;
  let prevDate: string | null = null;
  for (const dateIso of onDayDates) {
    if (prevDate && addDaysToIsoDate(prevDate, 1) === dateIso) {
      run += 1;
    } else {
      run = 1;
    }
    if (run > longestStreak) longestStreak = run;
    prevDate = dateIso;
  }

  const onDaySet = new Set(onDayDates);
  let currentStreak = 0;
  let cursor = onDaySet.has(todayIso)
    ? todayIso
    : addDaysToIsoDate(todayIso, -1);
  while (onDaySet.has(cursor)) {
    currentStreak += 1;
    cursor = addDaysToIsoDate(cursor, -1);
  }

  return {
    totalCompleted: completedDates.length,
    completedOnDayCount: onDayDates.length,
    currentStreak,
    longestStreak,
    completedDates,
  };
}
