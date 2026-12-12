# Product

<!-- impeccable:product-schema 1 -->

## Platform

web, iOS, iPadOS, Android (Capacitor)

## Users

- **Kids & families (ages 3 to 12):** Tap-to-fill and freehand coloring on iPad, tablets, phones, and desktop browsers, including simple shapes, friendly animals, vehicles, dinosaurs, and storybook scenes.
- **Teens & adults seeking calm creative sessions:** Cozy vignettes, stained-glass mosaics, Nordic folk-art graphics, botanicals, architecture, and intricate patterns built for zoomed-in Apple Pencil or stylus shading, QuickShape geometry, and stroke replay.
- **Parents & educators:** Safe, offline-ready creative studio with zero ads, zero paywalls, zero accounts, and custom sheet importing (photos, PDFs, SVGs, Procreate, Krita, PSD).

## Product Purpose

Color Me Something (`colormesomething.com`) is a calm, responsive digital coloring, tracing, and drawing studio for web, iOS/iPadOS, and Android. Users pick from a large built-in and curated sheet library (or import their own images), color under or over line art with realistic tools (Fill, Pencil, Ink Pen, Marker, Crayon, Eraser), trace over animator-blue guides, and save, organize, export, or replay every stroke in My Book.

## Positioning

A studio-grade, zero-dark-pattern coloring and drawing app that pairs tactile Apple PencilKit-inspired craft with an offline-first vector stroke engine, instant flood-fill, QuickShape snapping, and full stroke-by-stroke timelapse replay across web, iPadOS, iOS, and Android.

## Operating Context

- **Primary devices:** iPad with Apple Pencil or finger, iPhone, Android tablets/phones (Capacitor native shells), and desktop browsers (mouse, trackpad, keyboard shortcuts).
- **Sessions:** Everything from 2-minute toddler tap-to-fill sessions to hour-long multi-thousand-stroke shaded illustrations.
- **Storage & privacy:** Local-first persistence (IndexedDB + OPFS on web; native app documents or user-selected Files/iCloud Drive/Android SAF folder in native apps; binary Protobuf artwork embedded in PNGs) with no cloud accounts or tracking.
- **Localization:** Full UI localization in English (`en`), Danish (`da`), Spanish (`es`), German (`de`), and French (`fr`).

## Capabilities and Constraints

- **Core tools:** Flood Fill (inside lines / under lines / over lines), Pencil, Ink Pen, Marker, Crayon, Eraser, Eyedropper, QuickShape snapping (lines, arcs, circles, ovals, triangles, rectangles), double-tap undo, pan/zoom/rotate canvas.
- **Sheet modes:** Color (under lines, inside lines, over lines), Trace (animator-blue guide with proximity dimming), and Blank Page free-draw.
- **Store compliance:** Native mobile store builds (`--mode mobile`) omit third-party trademarked Pokémon sheets (`__INCLUDE_POKEMON__ = false`), while keeping all original, Pastelki, and Open Archive sheets.
- **Technical line-art constraints:** Every built-in coloring sheet is an SVG in `public/sheets/` with crisp `#18181B` ink outlines, transparent/white paper interior, and closed contours so scanline flood-fill at canonical `1200px` resolution never leaks across regions.

## Brand Commitments

- **Name:** Color Me Something (kept untranslated across all locales).
- **Voice:** Warm, direct, uncluttered, free of hype, zero ads or upsells. Never use em-dashes or generic AI marketing phrasing.
- **Attribution:** Clear credits in the About view and `CREDITS.md` (CC0 originals, Pastelki, Open Archive, and explicit Nintendo/Creatures/GAME FREAK trademark notice for unofficial web Pokémon sprites).
- **Visual guide:** Screenshots and visual guides avoid trademarked Pokémon artwork and showcase original illustrations.

## Evidence on Hand

- Local original & curated SVG library: `public/sheets/` (`src/data/sheets.json`), thumbnails in `public/sheet-thumbs/`.
- External catalogs fetched via `scripts/fetch-catalogs.mjs` (Pastelki, Open Archive, and web-only PokéAPI Dream World).
- Vectorization & sheet import pipeline: `scripts/import-sheets.ts`, `scripts/generate-sheet-thumbs.mjs`, `src/lib/vectorizeLineArt.ts`, `src/lib/svgLineArt.ts`.
- Interactive Guide assets: `public/guide/` (`scripts/generate-guide-assets.mjs`).

## Product Principles

1. **Paper first, chrome second:** The coloring sheet owns the viewport; floating glass controls stay compact, dockable, and out of the way.
2. **Inclusive across ages and skill levels:** Every major category balances toddler-friendly bold pages, cozy everyday scenes, and detailed adult linework.
3. **Predictable, leak-free line art:** Clean closed regions and consistent stroke weights make tap-to-fill and pencil shading feel effortless on the very first tap.
4. **Local-first permanence:** Every stroke is stored compactly, replayed deterministically, and never trapped behind accounts or subscriptions.
5. **Respectful craft:** Zero ads, zero nags, crisp localization, and honest attribution.

## Accessibility & Inclusion

- High-contrast light and dark studio themes, crisp focus states, keyboard shortcuts, touch-friendly target sizes, reduced-clutter layouts, and multi-language support (`en`, `da`, `es`, `de`, `fr`).
