import palettesRaw from '../data/coloringPalettes.json';

export interface CuratedColoringPalette {
  id: string;
  name: string;
  mood: string;
  colors: readonly string[];
}

export const CURATED_COLORING_PALETTES: readonly CuratedColoringPalette[] = palettesRaw;

const PALETTE_BY_ID = new Map<string, CuratedColoringPalette>(
  CURATED_COLORING_PALETTES.map((p) => [p.id, p]),
);

const CATEGORY_DEFAULT_PALETTES: Record<string, readonly string[]> = {
  animals: ['woodland-earth', 'golden-savannah', 'deep-reef', 'jungle-canopy', 'storybook-pastel', 'tropical-lagoon'],
  nature: ['vintage-botanical', 'spring-sakura', 'sunny-meadow', 'autumn-harvest', 'woodland-earth', 'desert-terracotta'],
  vehicles: ['retro-diner', 'maritime-harbor', 'primary-playroom', 'citrus-mediterranean', 'nordic-winter'],
  space: ['cosmic-nebula', 'enchanted-twilight', 'primary-playroom'],
  food: ['cozy-bakery', 'citrus-mediterranean', 'candy-pop', 'autumn-harvest', 'retro-diner'],
  people: ['storybook-pastel', 'royal-storybook', 'folk-craft', 'cozy-library', 'soft-ink-monochrome'],
  everyday: ['cozy-library', 'citrus-mediterranean', 'retro-diner', 'stone-heritage', 'folk-craft'],
  mythical: ['enchanted-twilight', 'royal-storybook', 'candy-pop', 'stained-glass-jewel'],
  holidays: ['festive-holiday', 'spooky-halloween', 'nordic-winter', 'spring-sakura', 'autumn-harvest'],
  patterns: ['stained-glass-jewel', 'folk-craft', 'citrus-mediterranean', 'nordic-winter', 'vintage-botanical', 'soft-ink-monochrome'],
  shapes: ['primary-playroom', 'storybook-pastel', 'candy-pop', 'folk-craft', 'retro-diner'],
};

function hashSeed(input: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

export function getCuratedPaletteById(id: string | null | undefined): CuratedColoringPalette | null {
  if (!id) return null;
  return PALETTE_BY_ID.get(id) ?? null;
}

/**
 * Fallback deterministic palette picker for sheets without an AI-assigned palette
 * (for example external catalog sheets or newly imported pages).
 */
export function resolveFallbackCuratedPalette(
  seedKey: string,
  category?: string,
): CuratedColoringPalette {
  const poolIds =
    (category && CATEGORY_DEFAULT_PALETTES[category.toLowerCase()]) ||
    CURATED_COLORING_PALETTES.map((p) => p.id);
  const pickedId = poolIds[hashSeed(seedKey || 'default') % poolIds.length];
  return PALETTE_BY_ID.get(pickedId) ?? CURATED_COLORING_PALETTES[0];
}
