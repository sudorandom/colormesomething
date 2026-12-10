const RECENT_CATEGORIES_STORAGE_KEY = 'squirrel-coloring-recent-categories-v1';

export type CategoryRecencyMap = Record<string, number>;

export function readRecentCategoryUsage(): CategoryRecencyMap {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(RECENT_CATEGORIES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: CategoryRecencyMap = {};
    for (const [key, val] of Object.entries(parsed)) {
      if (key && typeof val === 'number' && Number.isFinite(val) && val > 0) {
        out[key] = val;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function writeRecentCategoryUsage(map: CategoryRecencyMap): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(RECENT_CATEGORIES_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors
  }
}

export function recordCategoryUsage(
  prev: CategoryRecencyMap,
  categoryId: string,
  nowMs: number = Date.now(),
): CategoryRecencyMap {
  if (!categoryId || categoryId === 'all') return prev;
  const maxExisting = Object.values(prev).reduce((acc, v) => (v > acc ? v : acc), 0);
  const stamp = Math.max(nowMs, maxExisting + 1);
  const next: CategoryRecencyMap = { ...prev, [categoryId]: stamp };
  writeRecentCategoryUsage(next);
  return next;
}

/**
 * Orders categories with most-recently-used first while preserving the default
 * curated order for categories that have not been used yet.
 */
export function sortCategoriesByRecency<T extends { id: string }>(
  categories: readonly T[],
  recency: CategoryRecencyMap,
): T[] {
  return categories
    .map((item, index) => ({
      item,
      index,
      lastUsed: recency[item.id] ?? 0,
    }))
    .sort((a, b) => {
      if (a.lastUsed !== b.lastUsed) return b.lastUsed - a.lastUsed;
      return a.index - b.index;
    })
    .map((entry) => entry.item);
}
