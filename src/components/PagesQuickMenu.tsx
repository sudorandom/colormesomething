import React from 'react';
import { BookMarked, Check } from 'lucide-react';
import {
  sortCategoriesByRecency,
  type CategoryRecencyMap,
} from '../lib/categoryOrder';
import { CUSTOM_TEMPLATES_CATEGORY_ID, type CustomCategory } from '../lib/customPacks';
import { formatLocalizedNumber, useI18n } from '../lib/i18n';
import type { SavedArtworkListItem } from '../lib/storage';
import {
  getSheetById,
  SHEET_CATEGORIES,
  type SheetCategory,
} from '../types/sheets';
import { CategoryIcon } from './GalleryIcons';
import type { GalleryTab } from './GalleryModal';

export interface PagesQuickEntry {
  id: string;
  section: 'primary' | 'recent';
  kind: 'saved' | 'category';
  category?: SheetCategory;
  label: string;
  count?: number;
  isRemoteCustom?: boolean;
  isCurrent: boolean;
}

export interface BuildPagesQuickEntriesParams {
  savedCount: number;
  myTemplatesCount: number;
  customCategories: readonly CustomCategory[];
  savedArtworks: readonly SavedArtworkListItem[];
  recentCategoryUsage: CategoryRecencyMap;
  activeTab: GalleryTab;
  activeCategory: SheetCategory;
  myBookLabel: string;
  myTemplatesLabel: string;
  allPagesLabel: string;
  translateCategory: (id: string, fallback: string) => string;
  maxRecentCategories?: number;
}

export function buildPagesQuickEntries({
  savedCount,
  myTemplatesCount,
  customCategories,
  savedArtworks,
  recentCategoryUsage,
  activeTab,
  activeCategory,
  myBookLabel,
  myTemplatesLabel,
  allPagesLabel,
  translateCategory,
  maxRecentCategories = 4,
}: BuildPagesQuickEntriesParams): PagesQuickEntry[] {
  const primary: PagesQuickEntry[] = [
    {
      id: 'my-book',
      section: 'primary',
      kind: 'saved',
      label: myBookLabel,
      count: savedCount > 0 ? savedCount : undefined,
      isCurrent: activeTab === 'saved',
    },
    {
      id: CUSTOM_TEMPLATES_CATEGORY_ID,
      section: 'primary',
      kind: 'category',
      category: CUSTOM_TEMPLATES_CATEGORY_ID,
      label: myTemplatesLabel,
      count: myTemplatesCount > 0 ? myTemplatesCount : undefined,
      isCurrent: activeTab === 'sheets' && activeCategory === CUSTOM_TEMPLATES_CATEGORY_ID,
    },
    {
      id: 'all',
      section: 'primary',
      kind: 'category',
      category: 'all',
      label: allPagesLabel,
      isCurrent: activeTab === 'sheets' && activeCategory === 'all',
    },
  ];

  const customSheetCategoryById = new Map<string, string>();
  for (const cat of customCategories) {
    if (cat.id === CUSTOM_TEMPLATES_CATEGORY_ID) continue;
    for (const sheet of cat.sheets) {
      customSheetCategoryById.set(sheet.id, cat.id);
    }
  }

  const mergedRecency: CategoryRecencyMap = { ...recentCategoryUsage };
  for (const item of savedArtworks) {
    const sheetId = item.artwork.sheetId;
    if (!sheetId) continue;
    const catId =
      getSheetById(sheetId)?.category ?? customSheetCategoryById.get(sheetId) ?? null;
    if (!catId || catId === 'all' || catId === CUSTOM_TEMPLATES_CATEGORY_ID) continue;
    const updatedMs = Number(item.artwork.updatedAtMs);
    if (Number.isFinite(updatedMs) && updatedMs > (mergedRecency[catId] ?? 0)) {
      mergedRecency[catId] = updatedMs;
    }
  }

  const candidates: Array<{
    id: SheetCategory;
    label: string;
    isRemoteCustom?: boolean;
  }> = [
    ...SHEET_CATEGORIES.slice(1).map((cat) => ({
      id: cat.id as SheetCategory,
      label: translateCategory(cat.id, cat.label),
    })),
    ...customCategories
      .filter((cat) => cat.id !== CUSTOM_TEMPLATES_CATEGORY_ID)
      .map((cat) => ({
        id: cat.id as SheetCategory,
        label: cat.label,
        isRemoteCustom: Boolean(cat.sourceUrl),
      })),
  ];

  const recent = sortCategoriesByRecency(candidates, mergedRecency)
    .slice(0, Math.max(0, maxRecentCategories))
    .map<PagesQuickEntry>((cat) => ({
      id: cat.id,
      section: 'recent',
      kind: 'category',
      category: cat.id,
      label: cat.label,
      isRemoteCustom: cat.isRemoteCustom,
      isCurrent: activeTab === 'sheets' && activeCategory === cat.id,
    }));

  return [...primary, ...recent];
}

export interface PagesQuickMenuProps {
  entries: readonly PagesQuickEntry[];
  highlightedIndex: number | null;
  anchorLeft?: number | null;
  anchorBottom?: number | null;
  menuRef?: React.RefObject<HTMLDivElement>;
  onHighlightChange: (index: number | null) => void;
  onSelect: (entry: PagesQuickEntry) => void;
}

export const PagesQuickMenu: React.FC<PagesQuickMenuProps> = ({
  entries,
  highlightedIndex,
  anchorLeft,
  anchorBottom,
  menuRef,
  onHighlightChange,
  onSelect,
}) => {
  const { t, locale } = useI18n();
  const primaryEntries = entries.filter((e) => e.section === 'primary');
  const recentEntries = entries.filter((e) => e.section === 'recent');

  const style: React.CSSProperties | undefined =
    typeof anchorLeft === 'number' && typeof anchorBottom === 'number'
      ? {
          left: `${Math.max(10, Math.round(anchorLeft))}px`,
          top: `${Math.round(anchorBottom + 8)}px`,
        }
      : undefined;

  const renderItem = (entry: PagesQuickEntry, flatIndex: number) => {
    const isHighlighted = highlightedIndex === flatIndex;
    return (
      <button
        key={entry.id}
        type="button"
        role="menuitem"
        data-pages-quick-idx={flatIndex}
        className={`menu-item pages-quick-item ${isHighlighted ? 'is-highlighted' : ''} ${
          entry.isCurrent ? 'is-current' : ''
        }`}
        onPointerEnter={() => onHighlightChange(flatIndex)}
        onPointerLeave={() => {
          if (highlightedIndex === flatIndex) {
            onHighlightChange(null);
          }
        }}
        onClick={(e) => {
          e.stopPropagation();
          onSelect(entry);
        }}
      >
        <span className="pages-quick-item-icon" aria-hidden="true">
          {entry.kind === 'saved' ? (
            <BookMarked size={15} />
          ) : (
            <CategoryIcon
              id={entry.category ?? 'all'}
              isRemoteCustom={entry.isRemoteCustom}
            />
          )}
        </span>
        <span className="menu-item-label pages-quick-item-label">{entry.label}</span>
        {typeof entry.count === 'number' && entry.count > 0 && (
          <span className="menu-item-badge">{formatLocalizedNumber(entry.count, locale)}</span>
        )}
        {entry.isCurrent && (
          <Check size={14} className="pages-quick-item-check" aria-hidden="true" />
        )}
      </button>
    );
  };

  return (
    <div
      ref={menuRef}
      className="ios-popover pages-quick-menu"
      role="menu"
      aria-label={t('nav.pagesQuickMenu')}
      style={style}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {primaryEntries.map((entry, idx) => renderItem(entry, idx))}
      {recentEntries.length > 0 && <div className="menu-divider" />}
      {recentEntries.map((entry, idx) => renderItem(entry, primaryEntries.length + idx))}
    </div>
  );
};
