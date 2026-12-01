# Coloring (`coloring.kmcd.dev`)

A touch- and Apple Pencil-optimized coloring and learn-to-draw web application built with Vite, React, TypeScript, and Protocol Buffers.

## Features

- **Fill Mode**: Tap any section bounded by black line art to flood-fill with zero white halo fringes.
- **Freehand Mode**: Color freely with **Marker**, **Crayon** (deterministic waxy texture), and **Eraser** tools, allowing natural coloring even outside the lines while crisp black outlines stay on top.
- **Trace Mode (Learn to Draw)**: Turns any sheet into an adjustable non-photo blue tracing guide underneath your strokes, with a fine pressure- and tilt-responsive **Pencil** tool, a one-tap Show/Hide Guide toggle (`G`), and guide-free PNG export.
- **Touch, Mobile & Apple Pencil Optimization**:
  - Coalesced high-frequency pointer events (`getCoalescedEvents`) with real pressure and tilt support.
  - Multi-touch pinch-to-zoom, two-finger pan, palm rejection, and an optional **Pencil** palm-guard mode (finger pans, pencil draws).
  - Quick two-finger tap to Undo and three-finger tap to Redo.
  - Responsive layouts tuned for desktop, iPad portrait/landscape, and mobile phones with safe-area support.
- **Undo, Redo, Color Picking & Transparency**:
  - Full non-compounding opacity slider (`10%` to `100%`) working across Fill, Freehand, and Trace modes.
  - Curated 19-color palette, custom HSV color mixer, and live-loupe canvas Eyedropper.
- **Event-Sourced Protobuf Persistence**:
  - Save data is modeled in [`proto/coloring/v1/artwork.proto`](proto/coloring/v1/artwork.proto) and stored locally in IndexedDB as compact binary Protobuf logs of ordered strokes and fills (never flattened raster images).
  - Includes live **Replay** playback and `.pb` backup/restore archives.
- **238 Curated Child-Friendly Coloring Sheets**:
  - Sourced across Animals (23), Pokémon (78 Dream World vectors including Eevee, Pikachu, Glaceon, all Eeveelutions, starters, and legendaries), Pokémon Cards (74 visually verified pure-artwork TCG card scenes including 5 Glaceon, 4 Eevee, 5 Pikachu, every Eeveelution, and Gen 1 to Gen 9 favorites), Dinosaurs (10), Ocean (10), Food & Fun (10), Vehicles (9), Nature (9), Space (8), and Magic (7), plus custom SVG/PNG/JPG sheet import and instant gallery search. See [`CREDITS.md`](CREDITS.md) for full attribution.

## Development

Bootstrap Node and pnpm with `mise`, install dependencies, and run the dev server:

```bash
mise install
pnpm install
pnpm dev
```

### Useful Commands

- `pnpm run proto:gen`: Regenerate TypeScript Protobuf types from `proto/coloring/v1/artwork.proto`
- `pnpm run sync-sheets`: Refresh curated SVG coloring sheets, per-sheet palettes, and `CREDITS.md`
- `pnpm run vectorize-cards`: Vectorize all curated Pokémon TCG card artworks in `scripts/card-sheets.json` (uses `uv` + OpenCV + VTracer) and rebuild the manifest
- `uv run scripts/vectorize-cards.py --card <cardId> --title "Name"`: Vectorize any individual Pokémon TCG card artwork by ID (crops strictly inside the art window with zero card text)
- `pnpm test`: Run Vitest unit tests
- `pnpm build`: Type-check and build the production bundle (`dist/`)

## Deployment (Cloudflare Pages)

- **Build command**: `pnpm build`
- **Build output directory**: `dist`
- **Environment variable**: `NODE_VERSION=22`
- **Custom domain**: `coloring.kmcd.dev`
