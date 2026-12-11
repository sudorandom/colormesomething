/**
 * Fetcher for Open Doodles (CC0 1.0 Public Domain, Pablo Stanley / opendoodles.com).
 *
 * Downloads the family-friendly hand-drawn editorial SVGs, strips the pink/coral
 * accent fill (#FF5678) into pure white colorable regions while preserving all crisp
 * black ink outlines, and writes staged SVGs + manifest for visual audit and import.
 */
import fs from 'node:fs';
import path from 'node:path';

const OPENDODLES_BASE = 'https://opendoodles.s3-us-west-1.amazonaws.com';

const OPENDODLES_CURATED = [
  { file: 'Doggie.svg', id: 'opendoodles-doggie', title: 'Best Friend Pup', category: 'animals', difficulty: 'medium' },
  { file: 'dog-jump.svg', id: 'opendoodles-dog-jump', title: 'Playful Dog Jump', category: 'animals', difficulty: 'medium' },
  { file: 'petting.svg', id: 'opendoodles-petting', title: 'Petting the Dog', category: 'animals', difficulty: 'medium' },
  { file: 'plant.svg', id: 'opendoodles-plant', title: 'Potted Plant Care', category: 'nature', difficulty: 'easy' },
  { file: 'ice-cream.svg', id: 'opendoodles-ice-cream', title: 'Giant Ice Cream Cone', category: 'food', difficulty: 'easy' },
  { file: 'coffee.svg', id: 'opendoodles-coffee', title: 'Morning Coffee Break', category: 'food', difficulty: 'easy' },
  { file: 'ballet.svg', id: 'opendoodles-ballet', title: 'Ballet Leap', category: 'people', difficulty: 'medium' },
  { file: 'chilling.svg', id: 'opendoodles-chilling', title: 'Chilling on the Floor', category: 'people', difficulty: 'medium' },
  { file: 'clumsy.svg', id: 'opendoodles-clumsy', title: 'Clumsy Tumble', category: 'people', difficulty: 'medium' },
  { file: 'dancing.svg', id: 'opendoodles-dancing', title: 'Joyful Dance', category: 'people', difficulty: 'medium' },
  { file: 'float.svg', id: 'opendoodles-float', title: 'Floating Dreamer', category: 'people', difficulty: 'medium' },
  { file: 'groovy.svg', id: 'opendoodles-groovy', title: 'Groovy Moves', category: 'people', difficulty: 'medium' },
  { file: 'jumping.svg', id: 'opendoodles-jumping', title: 'Jumping for Joy', category: 'people', difficulty: 'easy' },
  { file: 'laying.svg', id: 'opendoodles-laying', title: 'Lounging & Reading', category: 'people', difficulty: 'easy' },
  { file: 'levitate.svg', id: 'opendoodles-levitate', title: 'Levitating Trick', category: 'mythical', difficulty: 'medium' },
  { file: 'loving.svg', id: 'opendoodles-loving', title: 'Big Heart Hug', category: 'holidays', difficulty: 'easy' },
  { file: 'meditating.svg', id: 'opendoodles-meditating', title: 'Peaceful Meditation', category: 'people', difficulty: 'easy' },
  { file: 'moshing.svg', id: 'opendoodles-moshing', title: 'Rock Concert Dance', category: 'people', difficulty: 'medium' },
  { file: 'reading-side.svg', id: 'opendoodles-reading-side', title: 'Cozy Reading Nook', category: 'everyday', difficulty: 'medium' },
  { file: 'reading.svg', id: 'opendoodles-reading', title: 'Lost in a Good Book', category: 'everyday', difficulty: 'medium' },
  { file: 'roller-skating.svg', id: 'opendoodles-roller-skating', title: 'Roller Skating Fun', category: 'people', difficulty: 'medium' },
  { file: 'rolling.svg', id: 'opendoodles-rolling', title: 'Wheelchair Roll', category: 'people', difficulty: 'medium' },
  { file: 'running.svg', id: 'opendoodles-running', title: 'Morning Jog', category: 'people', difficulty: 'easy' },
  { file: 'selfie.svg', id: 'opendoodles-selfie', title: 'Taking a Selfie', category: 'everyday', difficulty: 'easy' },
  { file: 'sitting-reading.svg', id: 'opendoodles-sitting-reading', title: 'Storytime Reader', category: 'everyday', difficulty: 'medium' },
  { file: 'sitting.svg', id: 'opendoodles-sitting', title: 'Relaxed Sit', category: 'people', difficulty: 'easy' },
  { file: 'sleek.svg', id: 'opendoodles-sleek', title: 'Stride Forward', category: 'people', difficulty: 'medium' },
  { file: 'sprinting.svg', id: 'opendoodles-sprinting', title: 'Fast Sprinter', category: 'people', difficulty: 'medium' },
  { file: 'strolling.svg', id: 'opendoodles-strolling', title: 'Sunny Day Stroll', category: 'people', difficulty: 'easy' },
  { file: 'swinging.svg', id: 'opendoodles-swinging', title: 'Swinging High', category: 'everyday', difficulty: 'easy' },
  { file: 'unboxing.svg', id: 'opendoodles-unboxing', title: 'Opening a Surprise Box', category: 'everyday', difficulty: 'medium' },
  { file: 'zombieing.svg', id: 'opendoodles-zombieing', title: 'Silly Zombie Walk', category: 'holidays', difficulty: 'medium' },
];

const CATEGORY_PALETTES = {
  animals: ['#F59E0B', '#38BDF8', '#22C55E', '#EC4899', '#A855F7', '#EF4444'],
  nature: ['#22C55E', '#16A34A', '#F59E0B', '#38BDF8', '#EC4899', '#A855F7'],
  food: ['#EF4444', '#F59E0B', '#EC4899', '#38BDF8', '#22C55E', '#A855F7'],
  people: ['#38BDF8', '#EC4899', '#F59E0B', '#22C55E', '#A855F7', '#EF4444'],
  everyday: ['#3B82F6', '#F59E0B', '#10B981', '#EC4899', '#8B5CF6', '#EF4444'],
  mythical: ['#8B5CF6', '#EC4899', '#38BDF8', '#FACC15', '#22C55E', '#F97316'],
  holidays: ['#EF4444', '#22C55E', '#F59E0B', '#EC4899', '#8B5CF6', '#38BDF8'],
};

/**
 * Strips the coral accent fill (#FF5678 / non-black colored fills) into white so
 * every region inside the crisp black outlines is ready for coloring.
 */
function cleanOpenDoodlesSvg(rawSvg) {
  let svg = rawSvg
    .replace(/<\?xml[^>]*\?>\s*/i, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    // Replace colored accent fills (e.g. #FF5678) with white while keeping #000000 and none
    .replace(/fill="(#[0-9a-fA-F]{3,6})"/g, (_match, hex) => {
      const lower = hex.toLowerCase();
      if (lower === '#000' || lower === '#000000' || lower === '#111' || lower === '#111111') {
        return 'fill="#111111"';
      }
      return 'fill="#FFFFFF"';
    });

  // Add subtle 6% margin padding around the 1024x768 artwork and white backdrop
  const vbMatch = svg.match(/viewBox="([\d.\s-]+)"/);
  if (vbMatch) {
    const [x, y, w, h] = vbMatch[1].trim().split(/\s+/).map(Number);
    const padX = Math.round(w * 0.06);
    const padY = Math.round(h * 0.06);
    const nw = w + padX * 2;
    const nh = h + padY * 2;
    svg = svg.replace(/<svg\b[^>]*>/, `<svg xmlns="http://www.w3.org/2000/svg" width="${nw}" height="${nh}" viewBox="${x - padX} ${y - padY} ${nw} ${nh}">\n  <rect x="${x - padX}" y="${y - padY}" width="${nw}" height="${nh}" fill="#FFFFFF"/>`);
  }
  return svg;
}

export async function fetchOpenDoodles(outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  const manifest = [];

  for (const item of OPENDODLES_CURATED) {
    const url = `${OPENDODLES_BASE}/${item.file}`;
    const res = await fetch(url, {
      signal: AbortSignal.timeout(12000),
      headers: { 'User-Agent': 'ColorMeSomething-Fetcher/1.0' },
    });
    if (!res.ok) {
      console.warn(`[opendoodles] Skipping ${item.file}: HTTP ${res.status}`);
      continue;
    }
    const rawSvg = await res.text();
    const cleaned = cleanOpenDoodlesSvg(rawSvg);
    const outPath = path.join(outDir, `${item.id}.svg`);
    fs.writeFileSync(outPath, cleaned, 'utf8');

    manifest.push({
      id: item.id,
      title: item.title,
      category: item.category,
      difficulty: item.difficulty,
      suggestedColors: CATEGORY_PALETTES[item.category] || CATEGORY_PALETTES.people,
      svgFile: outPath,
      sourceName: 'Open Doodles (Pablo Stanley)',
      author: 'Pablo Stanley (Open Doodles)',
      license: 'CC0-1.0',
      licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
      sourceUrl: 'https://www.opendoodles.com/',
      adapted: true,
    });
  }

  return manifest;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const outDir = process.argv[2] || '/tmp/opendoodles-staged';
  const manifest = await fetchOpenDoodles(outDir);
  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  console.log(`Fetched ${manifest.length} Open Doodles SVGs into ${outDir}`);
}
