---
name: Color Me Something
description: Tactile studio chrome inspired by iPadOS PencilKit paired with six curated coloring-sheet art styles.
colors:
  desk-light: "#f4f3ef"
  desk-dark: "#161618"
  surface-light: "#ffffff"
  surface-dark: "#232327"
  surface-grouped-light: "#f2f2f7"
  surface-grouped-dark: "#121214"
  ink-light: "#1c1c1e"
  ink-dark: "#f5f5f7"
  ink-muted-light: "#5a5a5f"
  ink-muted-dark: "#a8a8b3"
  sheet-ink: "#18181b"
  notes-gold: "#d49000"
  notes-gold-dark: "#e5a100"
  accent-blue: "#007aff"
  trace-blue: "#2563eb"
  danger-red: "#ff3b30"
typography:
  display:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Rounded', 'Fredoka', sans-serif"
    fontWeight: 600
    lineHeight: 1.15
  body:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Nunito', 'Segoe UI', sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 500
    lineHeight: 1.45
  label:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Nunito', 'Segoe UI', sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 600
    lineHeight: 1.2
rounded:
  sm: "10px"
  md: "14px"
  lg: "22px"
  pill: "9999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "24px"
components:
  capsule-bar:
    backgroundColor: "{colors.surface-light}"
    textColor: "{colors.ink-light}"
    rounded: "{rounded.pill}"
    padding: "6px 10px"
  button-gold:
    backgroundColor: "{colors.notes-gold}"
    textColor: "{colors.ink-light}"
    rounded: "{rounded.pill}"
    padding: "8px 16px"
  sheet-card:
    backgroundColor: "{colors.surface-light}"
    textColor: "{colors.ink-light}"
    rounded: "{rounded.md}"
    padding: "10px"
---

# Design System: Color Me Something

## Overview

**Creative North Star: "The Quiet Drawing Desk"**

Color Me Something treats the screen like a warm studio desk holding a crisp sheet of white drawing paper. The app chrome borrows the calm restraint of Apple Notes and iPadOS PencilKit: translucent floating glass capsules, warm amber-gold accents, tactile illustrated drawing tools, and neutral surfaces that never compete with the user's chosen palette.

Both light mode (`#f4f3ef` warm desk paper) and dark mode (`#161618` studio slate) keep the artwork sheet pure bright white so colors stay optically faithful. Playfulness belongs inside the coloring sheets and tool illustrations, not in noisy gradients or flashy banners.

**Key Characteristics:**
- Neutral desk surfaces (`--desk-bg`) framing a pure white coloring sheet with soft ambient lift.
- Floating translucent pill capsules (`--glass-bg`, `--radius-pill`) for top navigation and the dockable PencilKit tool tray.
- Warm Notes amber-gold (`--notes-gold`) for primary studio actions and active highlights; animator blue (`--trace-blue`) reserved strictly for Trace mode.
- Crisp `#18181B` vector ink across every coloring sheet so tap-to-fill and zoomed-in shading behave consistently.

## Colors

Restrained studio neutrals let user palettes and coloring sheets supply all the color.

### Primary
- **Studio Gold** (`#d49000` light / `#e5a100` dark): Primary actions, active category highlights, featured badges, and warm focus accents.
- **Trace Blue** (`#2563eb` light / `#4f8bff` dark): Reserved exclusively for Trace mode controls, animator-blue guide ink, and trace badges.
- **System Blue** (`#007aff` light / `#3898ff` dark): Standard selection states and interactive links.

### Neutral
- **Warm Desk** (`#f4f3ef` light / `#161618` dark): Canvas surround and gallery backdrop.
- **Paper Surface** (`#ffffff` light / `#232327` dark): Cards, popovers, and modal containers. The drawing sheet itself always renders on `#ffffff`.
- **Studio Ink** (`#1c1c1e` light / `#f5f5f7` dark): Primary UI text and iconography.
- **Sheet Ink** (`#18181b`): Canonical vector outline ink for all coloring sheets.
- **Muted Ink** (`#5a5a5f` light / `#a8a8b3` dark): Secondary labels, counts, and metadata.

### Semantic
- **Alert Red** (`#ff3b30` light / `#ff554a` dark): Destructive actions (delete artwork, reset data).

### Named Rules
**The Neutral Chrome Rule.** Never put saturated rainbow gradients or loud colored fills on persistent canvas chrome. Color enters the viewport through the user's artwork, active color swatch, and illustrated tool tips.

## Typography

**Display Font:** `-apple-system, BlinkMacSystemFont, 'SF Pro Rounded', 'Fredoka', sans-serif` (friendly rounded warmth for titles, modals, and onboarding).
**Body & UI Font:** `-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Nunito', 'Segoe UI', sans-serif` (clean, legible controls across dense galleries and compact mobile toolbars).

### Hierarchy
- **Display** (600-700, `1.5rem-2rem`, line-height `1.15`): Page titles, About/Guide/Install headers.
- **Section Title** (600-700, `1.05rem-1.25rem`, line-height `1.25`): Modal headers, gallery category headings.
- **Body** (500, `0.9375rem`, line-height `1.45`): Guide copy, sheet descriptions, modal prose.
- **Label / Control** (600, `0.8125rem`, line-height `1.2`): Pills, sidebar categories, popover rows, tool badges.

## Layout

- **Canvas Viewport:** Full-bleed desk canvas (`100dvh`) with floating top-left/top-right pill groups and a dockable PencilKit tool bar (bottom, top, left, or right) respecting `--safe-top/bottom/left/right` insets.
- **Gallery (`/pages` & `/saved`):** Left category sidebar (`~220px` on desktop, horizontal scroll rail on compact screens) paired with a responsive multi-column card grid.
- **Spacing Rhythm:** `4px / 8px / 12px / 16px / 24px` increments with generous breathing room around the drawing sheet.

## Elevation & Depth

Three restrained elevation tiers distinguish paper, floating chrome, and active popovers:

- **Paper Lift (`--shadow-paper`):** Soft ambient elevation under the white drawing sheet (`0 10px 32px rgba(0, 0, 0, 0.09), 0 1px 4px rgba(0, 0, 0, 0.05)` in light mode).
- **Floating Capsule (`--shadow-capsule`):** Top bars and tool dock (`0 10px 32px rgba(0, 0, 0, 0.14), 0 2px 6px rgba(0, 0, 0, 0.06)`).
- **Popover / Modal (`--shadow-popover`):** Color picker, sheet mode selector, and info panels (`0 18px 46px rgba(0, 0, 0, 0.18), 0 2px 10px rgba(0, 0, 0, 0.08)`).

## Shapes

- **Cards & Panels:** `--radius-md` (`14px`) for gallery cards and grouped controls; `--radius-lg` (`22px`) for modals, popovers, and the color picker panel.
- **Pills & Tool Dock:** `--radius-pill` (`9999px`) for top action clusters, tabs, and primary buttons.
- **Borders:** Subtle translucent hairline borders (`--glass-border`, `--border`) paired with a faint top rim highlight (`--glass-rim`) on frosted surfaces.

## Components

- **PencilKit Tool Dock:** Frosted capsule holding illustrated SVG tools (Bucket, Pencil, Ink Pen, Marker, Crayon, Eraser) that slide forward when selected with crisp white accent indicators and quick size/opacity controls.
- **Color Picker Popover:** Tabbed Grid / Spectrum / Sliders panel with sliding pill tab highlight, recent colors anchored near the dock edge, bottom hex display, and eyedropper button.
- **Gallery Sheet Card:** Clean white `4:3` or natural-aspect card with crisp centered line-art preview, subtle top-right quick actions, and a concise title strip.
- **Sheet Mode Popover:** Compact selector for Color (Under / Inside / Over lines) and Trace modes with inline visual behavior previews.
- **Replay Bar & Speed/Export Popovers:** Floating bottom filmstrip timeline with incremental thumbnail loading, a vertical volume-style speed slider (`1x`, `2x`, `5x`, `10x`, `Max ∞`), MP4/WebM/GIF export menu, and non-destructive Restore Here branching.
- **Import Studio Modal:** Split preview and tuning workspace with crop/rotate controls, style presets (Auto, Photo, Sketch, Line Art), line thickness and cleanup sliders, hollow dark fills, hold-to-compare original, and per-item batch queue navigation.
- **Settings View (`/settings`):** Grouped iOS-style preference cards for Language, Appearance, Sounds, Pencil Only, Library & Backup, Render Cache, Storage Health & Diagnostics, and a tucked-away 2-step Erase Everything reset.

---

## Coloring Sheet Art Direction & Style System

Every original coloring sheet in `public/sheets/` (imported via `scripts/import-sheets.ts`) must belong to one of six well-defined illustration styles. All styles share non-negotiable technical constraints so scanline flood-fill and vectorization work cleanly at canonical `1200px` resolution.

### Universal Technical Rules for All Coloring Sheets
- **Pure black ink on pure white paper:** Solid `#000000` / `#18181B` linework on `#FFFFFF` background. Zero gray gradients, zero watercolor washes, zero stippling/halftone noise, zero drop shadows, zero text watermarks.
- **Closed flood-fill contours:** Every colorable region must be fully enclosed with clean line junctions so tap-to-fill never leaks into neighboring regions or the page margin.
- **Generous paper margin:** Leave `6%-10%` clean white breathing room around the outer silhouette (or frame border) so compositions never clip at edges.
- **Minimum colorable cell size:** Every enclosed shape meant to be colored must stay large enough to tap-fill comfortably on a tablet or phone (avoid microscopic filigree, tiny border dots/beads, razor-thin slivers, or hyper-dense mandalas that turn into gray static at 100% zoom).
- **Vectorization-friendly line quality:** Crisp, steady ink strokes with clean negative spaces (avoid ultra-tight parallel cross-hatching that collapses into solid black blobs at `1200px`).

### Style 1: Bold & Simple (`bold-simple`)
- **Audience & Difficulty:** Toddlers and early kids (ages 3 to 7) · `easy`.
- **Line Weight:** Thick, friendly monoline (`3.8-4.8px` equivalent on a `1000px` canvas), rounded joins and ends.
- **Region Density:** `8-22` large, unmistakable closed regions. No tiny fiddly corners.
- **Composition:** Single joyful hero subject (or pair) centered cleanly with minimal or zero background clutter, soft rounded silhouettes, warm expressive eyes.
- **Prompt Anchors:** "Bold and easy coloring book page for young children, very thick uniform black monoline outlines, large simple closed shapes, zero shading, zero hatching, generous white margins, centered single subject."

### Style 2: Cozy Cute (`cozy-cute`)
- **Audience & Difficulty:** Teens, adults, and older kids who love hyggelig / bold-kawaii coloring · `easy` to `medium`.
- **Line Weight:** Chunky, pillowy rounded ink (`3.0-3.8px` on `1000px`), consistent exterior contour with slightly softer interior details.
- **Region Density:** `20-45` clean, medium-large closed spaces made for marker palettes, cozy color schemes, and effortless shading.
- **Composition:** Charming miniature worlds and cozy vignettes: rainy window nooks, tiny bakeries, plant shelves, ramen stalls, camper vans, plush animals in sweaters, warm mugs, and softly rounded furniture inside a clean rounded-square or soft open vignette frame.
- **Prompt Anchors:** "Cozy cute hygge coloring book illustration, bold clean rounded black outlines, charming miniature scene with plush cute characters and cozy objects, uncluttered open spaces ready for markers, pure black and white line art, no shading, no grayscale."

### Style 3: Storybook Scene (`storybook`)
- **Audience & Difficulty:** Kids (ages 5 to 12) and families · `medium`.
- **Line Weight:** Lively illustrated pen weight (`2.2-3.0px` on `1000px`), expressive curves with clean closed contours.
- **Region Density:** `25-65` regions spanning foreground hero characters, midground props, and a readable background setting.
- **Composition:** Narrative adventure or everyday wonder (kids exploring, animals on a journey, vehicles in motion, magical creatures in their habitat) with clear depth and joyful storytelling.
- **Prompt Anchors:** "Classic children's picture-book coloring page, clean crisp black ink outlines, lively narrative scene with foreground characters and simple clear background, well-separated closed regions for coloring, pure black lines on pure white background, no shading or crosshatching."

### Style 4: Stained Glass / Mosaic (`stained-glass`)
- **Audience & Difficulty:** All ages, especially tap-to-fill fans · `medium` to `detailed`.
- **Line Weight:** Uniform bold lead lines (`3.0-4.0px` on `1000px`), zero wispy thin hairlines.
- **Region Density:** `35-95` crisp faceted geometric cells forming both the subject and its mosaic background, often framed inside an arch, medallion, circle, or rectangular window border.
- **Composition:** Bold, symmetrical or sweeping stained-glass divisions where every facet is large enough to tap cleanly with a finger or Apple Pencil.
- **Prompt Anchors:** "Stained glass window coloring page, uniform bold black lead lines dividing the entire subject and background into clean faceted mosaic cells, crisp closed geometric panes, balanced medallion or arched window composition, pure black and white line art, no gray fills or textures."

### Style 5: Fine-Line Detailed (`fine-line`)
- **Audience & Difficulty:** Older kids, teens, and adults seeking mindful long sessions · `detailed`.
- **Line Weight:** Crisp fine technical pen (`1.5-2.2px` on `1000px`), razor-clean edges without micro-speckles.
- **Region Density:** `55-110` well-defined closed regions rewarding zoom-in work, colored-pencil layering, and intricate palettes without collapsing into tiny uncolorable speckles.
- **Composition:** Botanical specimen plates, architectural facades and travel streets, celestial scenes, richly set culinary tables, and detailed wildlife habitats. Every shape stays genuinely tap-colorable (no solid black ink fill patches, no microscopic filigree, and no dense crosshatch shading).
- **Prompt Anchors:** "Detailed adult coloring book line art, crisp fine uniform black pen outlines on pure white background, intricate botanical or architectural details with clearly enclosed colorable spaces, zero gray shading, zero stippling, zero solid black filled areas."

### Style 6: Nordic Folk-Art & Graphic Poster (`nordic-folk`)
- **Audience & Difficulty:** All ages; signature house aesthetic nodding to Scandinavian design · `medium` to `detailed`.
- **Line Weight:** Confident clean graphic line (`2.4-3.2px` on `1000px`) with crisp geometric discipline.
- **Region Density:** `30-80` bold rhythmic shapes: symmetrical tulips, folk birds, Scandinavian cottages, coastal lighthouses, stylized waves, geometric sun/moon motifs, and decorative poster borders.
- **Composition:** Balanced flat graphic storytelling inspired by Scandinavian folk embroidery, mid-century travel posters, and clean woodblock prints (using open white shapes rather than heavy black fills).
- **Prompt Anchors:** "Scandinavian Nordic folk-art coloring page, clean confident black outlines on pure white background, stylized symmetrical florals, geometric waves, charming folk animals or Nordic architecture, crisp decorative poster composition, flat open white shapes ready for coloring, zero solid black fills, zero gray shading."

---

## Do's and Don'ts

### Do
- Keep every coloring sheet pure black linework on pure white with fully closed flood-fill regions.
- Match new sheets explicitly to one of the six documented styles above and balance difficulties across categories.
- Keep `PRODUCT.md` and `DESIGN.md` updated when adding new UI surfaces, tokens, or sheet styles.
- Pair every new local SVG sheet with a generated WebP thumbnail (`scripts/generate-sheet-thumbs.mjs`) and CC0 attribution in `CREDITS.md`.

### Don't
- Don't add grayscale shading, pencil grain, halftone dots, or tiny uncolorable cross-hatching to source coloring sheets.
- Don't introduce heavy saturated UI chrome around the canvas that distorts color perception.
- Don't add trademarked third-party characters to core local categories shipped in mobile store builds.
- Don't use em-dashes or generic hype copy in UI labels, marketing pages, or documentation.
