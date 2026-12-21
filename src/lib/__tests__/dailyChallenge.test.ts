import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { create } from '@bufbuild/protobuf';
import { GalleryModal } from '../../components/GalleryModal';
import { I18nProvider } from '../i18n';
import {
  CompletionStatus,
  SavedArtworkSchema,
} from '../../gen/coloring/v1/artwork_pb';
import type { ColoringSheet } from '../../types/sheets';
import type { SavedArtworkListItem } from '../storage';
import {
  addDaysToIsoDate,
  computeDailyCompletionStats,
  DAILY_CATEGORY_ID,
  filterAvailableSheets,
  getDailySheetForDate,
  getLocalDateIso,
  getReleasedDailySheets,
  isDailyBannerDismissedForDate,
  isSheetAvailableOnDate,
  isValidIsoDate,
  reconcileDailyCompletions,
  shouldShowDailyBanner,
} from '../dailyChallenge';

function makeDailySheet(id: string, dailyDate?: string, category: ColoringSheet['category'] = 'holidays'): ColoringSheet {
  return {
    id,
    title: id,
    category,
    difficulty: 'medium',
    svgUrl: `/sheets/${id}.svg`,
    dailyDate,
    addedAt: dailyDate,
    sourceName: 'colormesomething.com Original',
    author: 'Color Me Something',
    license: 'CC0-1.0',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    sourceUrl: `https://colormesomething.com/sheets/${id}.svg`,
    adapted: false,
  };
}

function makeSavedItem(params: {
  id: string;
  sheetId: string;
  updatedAtLocal: Date;
  completed?: boolean;
}): SavedArtworkListItem {
  const ts = BigInt(params.updatedAtLocal.getTime());
  const artwork = create(SavedArtworkSchema, {
    id: params.id,
    sheetId: params.sheetId,
    sheetTitle: params.sheetId,
    createdAtMs: ts,
    updatedAtMs: ts,
    completionStatus: params.completed ? CompletionStatus.COMPLETED : CompletionStatus.IN_PROGRESS,
    cursor: 1,
  });
  return { artwork, byteSize: 128 };
}

describe('dailyChallenge', () => {
  it('validates ISO calendar dates and computes day offsets cleanly across month and year boundaries', () => {
    expect(isValidIsoDate('2026-12-14')).toBe(true);
    expect(isValidIsoDate('2028-02-29')).toBe(true);
    expect(isValidIsoDate('2027-02-29')).toBe(false);
    expect(isValidIsoDate('2026-13-01')).toBe(false);
    expect(isValidIsoDate('2026-12-32')).toBe(false);
    expect(isValidIsoDate('12/14/2026')).toBe(false);
    expect(isValidIsoDate(undefined)).toBe(false);

    expect(addDaysToIsoDate('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDaysToIsoDate('2027-01-01', -1)).toBe('2026-12-31');
    expect(addDaysToIsoDate('2028-02-28', 1)).toBe('2028-02-29');

    const localSample = new Date(2026, 11, 14, 23, 30, 0);
    expect(getLocalDateIso(localSample)).toBe('2026-12-14');
  });

  it('gates future daily sheets until their local calendar date and orders unlocked daily sheets newest-first', () => {
    const regular = makeDailySheet('regular-cat', undefined, 'animals');
    const dec13 = makeDailySheet('daily-2026-12-13', '2026-12-13');
    const dec14 = makeDailySheet('daily-2026-12-14', '2026-12-14');
    const dec15 = makeDailySheet('daily-2026-12-15', '2026-12-15');
    const jan01 = makeDailySheet('daily-2027-01-01', '2027-01-01');
    const all = [regular, dec15, dec13, jan01, dec14];

    expect(isSheetAvailableOnDate(regular, '2026-12-14')).toBe(true);
    expect(isSheetAvailableOnDate(dec14, '2026-12-14')).toBe(true);
    expect(isSheetAvailableOnDate(dec15, '2026-12-14')).toBe(false);
    expect(isSheetAvailableOnDate(dec15, '2026-12-15')).toBe(true);

    const available = filterAvailableSheets(all, '2026-12-14');
    expect(available.map((s) => s.id)).toEqual(['regular-cat', 'daily-2026-12-13', 'daily-2026-12-14']);

    expect(getDailySheetForDate(all, '2026-12-14')?.id).toBe('daily-2026-12-14');
    expect(getDailySheetForDate(all, '2026-12-10')).toBeUndefined();

    const releasedDaily = getReleasedDailySheets(all, '2026-12-14');
    expect(releasedDaily.map((s) => s.id)).toEqual(['daily-2026-12-14', 'daily-2026-12-13']);

    // Evergreen offline MM-DD cycling in future years when no exact YYYY-MM-DD override exists
    expect(getDailySheetForDate(all, '2027-12-14')?.id).toBe('daily-2026-12-14');
    expect(getDailySheetForDate(all, '2028-01-01')?.id).toBe('daily-2027-01-01');
    // Unreleased future date (2027-01-01) must NOT match an earlier year (2026-01-01)
    expect(getDailySheetForDate(all, '2026-01-01')).toBeUndefined();
    // Exact YYYY-MM-DD override wins over previous year's MM-DD sheet
    const dec14_2027 = makeDailySheet('daily-2027-12-14', '2027-12-14');
    expect(getDailySheetForDate([...all, dec14_2027], '2027-12-14')?.id).toBe('daily-2027-12-14');
  });

  it('silently tracks daily completions, distinguishes on-day vs late completions, and computes streaks accurately', () => {
    const sheets = [
      makeDailySheet('daily-12', '2026-12-12'),
      makeDailySheet('daily-13', '2026-12-13'),
      makeDailySheet('daily-14', '2026-12-14'),
      makeDailySheet('daily-15', '2026-12-15'),
    ];

    const saved = [
      // Completed on its actual day (Dec 12)
      makeSavedItem({
        id: 'art-12',
        sheetId: 'daily-12',
        updatedAtLocal: new Date(2026, 11, 12, 18, 0, 0),
        completed: true,
      }),
      // Completed late (Dec 14 for Dec 13 sheet)
      makeSavedItem({
        id: 'art-13',
        sheetId: 'daily-13',
        updatedAtLocal: new Date(2026, 11, 14, 9, 0, 0),
        completed: true,
      }),
      // Still in progress (should not count as completed)
      makeSavedItem({
        id: 'art-14',
        sheetId: 'daily-14',
        updatedAtLocal: new Date(2026, 11, 14, 15, 0, 0),
        completed: false,
      }),
    ];

    const first = reconcileDailyCompletions({}, saved, sheets);
    expect(first.changed).toBe(true);
    expect(first.next['2026-12-12']?.completedOnDay).toBe(true);
    expect(first.next['2026-12-13']?.completedOnDay).toBe(false);
    expect(first.next['2026-12-14']).toBeUndefined();

    // Reopening Dec 12's completed artwork on Dec 14 must NOT erase completedOnDay=true
    const reopened = [
      makeSavedItem({
        id: 'art-12',
        sheetId: 'daily-12',
        updatedAtLocal: new Date(2026, 11, 14, 19, 0, 0),
        completed: true,
      }),
    ];
    const second = reconcileDailyCompletions(first.next, reopened, sheets);
    expect(second.changed).toBe(false);
    expect(second.next['2026-12-12']?.completedOnDay).toBe(true);

    // Streak calculation across multiple days
    const stats = computeDailyCompletionStats(
      {
        '2026-12-09': { sheetId: 'd9', completedAtMs: 1, completedOnDay: true },
        '2026-12-10': { sheetId: 'd10', completedAtMs: 2, completedOnDay: true },
        '2026-12-11': { sheetId: 'd11', completedAtMs: 3, completedOnDay: true },
        '2026-12-12': { sheetId: 'd12', completedAtMs: 4, completedOnDay: false },
        '2026-12-13': { sheetId: 'd13', completedAtMs: 5, completedOnDay: true },
        '2026-12-14': { sheetId: 'd14', completedAtMs: 6, completedOnDay: true },
      },
      '2026-12-14',
    );
    expect(stats.totalCompleted).toBe(6);
    expect(stats.completedOnDayCount).toBe(5);
    expect(stats.currentStreak).toBe(2);
    expect(stats.longestStreak).toBe(3);

    // Streak still active on Dec 15 before Dec 15 sheet is finished
    const nextMorningStats = computeDailyCompletionStats(
      {
        '2026-12-13': { sheetId: 'd13', completedAtMs: 5, completedOnDay: true },
        '2026-12-14': { sheetId: 'd14', completedAtMs: 6, completedOnDay: true },
      },
      '2026-12-15',
    );
    expect(nextMorningStats.currentStreak).toBe(2);
  });

  it('hides the daily banner when today is completed or dismissed for today only, and restores it next day', () => {
    expect(
      shouldShowDailyBanner({
        enabled: true,
        hasTodaySheet: true,
        todayCompleted: false,
        dismissedDate: null,
        todayIso: '2026-12-14',
      }),
    ).toBe(true);

    // Hidden when today's daily page is already completed
    expect(
      shouldShowDailyBanner({
        enabled: true,
        hasTodaySheet: true,
        todayCompleted: true,
        dismissedDate: null,
        todayIso: '2026-12-14',
      }),
    ).toBe(false);

    // Hidden when dismissed on today's date
    expect(isDailyBannerDismissedForDate('2026-12-14', '2026-12-14')).toBe(true);
    expect(
      shouldShowDailyBanner({
        enabled: true,
        hasTodaySheet: true,
        todayCompleted: false,
        dismissedDate: '2026-12-14',
        todayIso: '2026-12-14',
      }),
    ).toBe(false);

    // Automatically reappears the next day
    expect(isDailyBannerDismissedForDate('2026-12-14', '2026-12-15')).toBe(false);
    expect(
      shouldShowDailyBanner({
        enabled: true,
        hasTodaySheet: true,
        todayCompleted: false,
        dismissedDate: '2026-12-14',
        todayIso: '2026-12-15',
      }),
    ).toBe(true);
  });

  it('hides the sort selector on the Daily category and keeps sort visible on other categories', () => {
    const baseProps = {
      onChangeViewState: () => {},
      savedArtworks: [],
      savedArtworksLoaded: true,
      customCategories: [],
      customCategoriesLoaded: true,
      activeArtworkId: '',
      onSelectSheet: () => {},
      onDownloadSheet: async () => {},
      onStartBlankPage: () => {},
      onSelectSaved: () => {},
      onDownloadSaved: async () => {},
      onRenameSaved: async () => {},
      onToggleSavedCompleted: () => {},
      onDeleteSaved: () => {},
      onUploadCustomSheet: () => {},
      onSaveCustomCategory: async () => {},
      onDeleteCustomCategory: async () => {},
      onExportArchive: () => {},
      onImportArchive: () => {},
      onImportFiles: () => {},
      onCacheThumbnail: () => {},
      onClose: () => {},
    };

    const dailyHtml = renderToStaticMarkup(
      createElement(
        I18nProvider,
        null,
        createElement(GalleryModal, {
          ...baseProps,
          viewState: {
            tab: 'sheets',
            category: DAILY_CATEGORY_ID,
            searchQuery: '',
            scrollTop: 0,
            sheetSort: 'mixed',
          },
        }),
      ),
    );
    expect(dailyHtml).not.toContain('Sort coloring pages');
    expect(dailyHtml).not.toContain('gallery-reshuffle-btn');

    const allHtml = renderToStaticMarkup(
      createElement(
        I18nProvider,
        null,
        createElement(GalleryModal, {
          ...baseProps,
          viewState: {
            tab: 'sheets',
            category: 'all',
            searchQuery: '',
            scrollTop: 0,
            sheetSort: 'mixed',
          },
        }),
      ),
    );
    expect(allHtml).toContain('Sort coloring pages');
    expect(allHtml).toContain('gallery-reshuffle-btn');
  });
});
