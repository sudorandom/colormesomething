import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { create } from '@bufbuild/protobuf';
import {
  buildPagesQuickEntries,
  PagesQuickMenu,
} from '../../components/PagesQuickMenu';
import {
  SavedArtworkSchema,
  type SavedArtwork,
} from '../../gen/coloring/v1/artwork_pb';
import { CUSTOM_TEMPLATES_CATEGORY_ID, type CustomCategory } from '../customPacks';
import { I18nProvider } from '../i18n';
import type { SavedArtworkListItem } from '../storage';
import { SHEET_CATEGORIES } from '../../types/sheets';

function makeSavedItem(
  id: string,
  sheetId: string,
  updatedAtMs: number,
): SavedArtworkListItem {
  const artwork: SavedArtwork = create(SavedArtworkSchema, {
    id,
    sheetId,
    updatedAtMs: BigInt(updatedAtMs),
  });
  return {
    artwork,
    byteSize: 1024,
  };
}

describe('Pages button hold/drag quick-select menu', () => {
  it('places My Book, My Templates, and All first, followed by top recently used categories (including custom packs and artwork recency)', () => {
    const customCategories: CustomCategory[] = [
      {
        id: CUSTOM_TEMPLATES_CATEGORY_ID,
        label: 'My Templates',
        createdAtMs: 1000,
        updatedAtMs: 1000,
        sheets: [
          {
            id: 'custom-tpl-1',
            title: 'My Custom Cat',
            difficulty: 'medium',
            svgUrl: '',
          },
          {
            id: 'custom-tpl-2',
            title: 'My Custom Dog',
            difficulty: 'medium',
            svgUrl: '',
          },
        ],
      },
      {
        id: 'pack-gophers',
        label: 'Free Gophers Pack',
        sourceUrl: 'https://example.com/gophers',
        createdAtMs: 1500,
        updatedAtMs: 1500,
        sheets: [
          {
            id: 'gopher-1',
            title: 'Surfing Gopher',
            difficulty: 'medium',
            svgUrl: 'https://example.com/gopher.svg',
          },
        ],
      },
    ];

    const savedArtworks: SavedArtworkListItem[] = [
      makeSavedItem('art-1', 'gopher-1', 9000),
      makeSavedItem('art-2', 'daily-2026-12-14-nordic-jul-candle-crown', 7000),
    ];

    const entries = buildPagesQuickEntries({
      savedCount: 12,
      myTemplatesCount: 2,
      customCategories,
      savedArtworks,
      recentCategoryUsage: {
        space: 8000,
        food: 5000,
        [CUSTOM_TEMPLATES_CATEGORY_ID]: 99999,
        all: 99999,
      },
      activeTab: 'sheets',
      activeCategory: 'space',
      myBookLabel: 'My Book',
      myTemplatesLabel: 'My Templates',
      allPagesLabel: 'All',
      translateCategory: (_id, fallback) => fallback,
      maxRecentCategories: 4,
    });

    expect(entries.slice(0, 3).map((e) => e.id)).toEqual([
      'my-book',
      CUSTOM_TEMPLATES_CATEGORY_ID,
      'all',
    ]);
    expect(entries[0]).toMatchObject({
      kind: 'saved',
      label: 'My Book',
      count: 12,
      isCurrent: false,
    });
    expect(entries[1]).toMatchObject({
      kind: 'category',
      category: CUSTOM_TEMPLATES_CATEGORY_ID,
      label: 'My Templates',
      count: 2,
      isCurrent: false,
    });

    const recent = entries.slice(3);
    expect(recent).toHaveLength(4);
    // Ordered by merged recency: pack-gophers (9000) > space (8000) > holidays (7000) > food (5000)
    expect(recent.map((e) => e.id)).toEqual([
      'pack-gophers',
      'space',
      'holidays',
      'food',
    ]);
    expect(recent[0].isRemoteCustom).toBe(true);
    expect(recent[1].isCurrent).toBe(true);
    expect(recent.some((e) => e.id === 'all' || e.id === CUSTOM_TEMPLATES_CATEGORY_ID)).toBe(
      false,
    );
  });

  it('falls back to curated categories when no recency exists and renders menu markup cleanly', () => {
    const entries = buildPagesQuickEntries({
      savedCount: 0,
      myTemplatesCount: 0,
      customCategories: [],
      savedArtworks: [],
      recentCategoryUsage: {},
      activeTab: 'saved',
      activeCategory: 'all',
      myBookLabel: 'My Book',
      myTemplatesLabel: 'My Templates',
      allPagesLabel: 'All',
      translateCategory: (_id, fallback) => fallback,
      maxRecentCategories: 4,
    });

    expect(entries).toHaveLength(7);
    expect(entries[0].isCurrent).toBe(true);
    expect(entries[0].count).toBeUndefined();
    expect(entries.slice(3).map((e) => e.id)).toEqual(
      SHEET_CATEGORIES.slice(1, 5).map((c) => c.id),
    );

    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(PagesQuickMenu, {
          entries,
          highlightedIndex: 1,
          anchorLeft: 14,
          anchorBottom: 48,
          onHighlightChange: () => {},
          onSelect: () => {},
        }),
      ),
    );

    expect(html).toContain('role="menu"');
    expect(html).toContain('pages-quick-menu');
    expect(html).toContain('My Book');
    expect(html).toContain('My Templates');
    expect(html).toContain('data-pages-quick-idx="0"');
    expect(html).toContain('data-pages-quick-idx="6"');
    expect(html).toContain('is-highlighted');
    expect(html).toContain('is-current');
  });
});
