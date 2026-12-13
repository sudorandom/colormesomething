# Colored Sheet Previews

This folder holds the colored preview sources and metadata used by `scripts/generate-sheet-thumbs.mjs` to build `public/sheet-thumbs-colored/*.webp` for the **Colored / Outlines** gallery toggle and `/dev/colored` in Dev Lab.

## Priority order for each bundled sheet
1. **Hand-colored PNG/WebP override** (`assets/colored-sheets/<id>-colored.png`, matched by embedded `squirrel-coloring-v1` `sheet_id` chunk first, then filename stem)
2. **Already-colored source SVG** (such as `color-me-something-logo.svg` and external Pokemon artwork)
3. **Semantic AI region plan** (`assets/colored-sheets/region-plans.json`, compact `[x, y, "#RRGGBB"]` interior seed fills)
4. **Curated role-weighted palette fallback** (`assets/colored-sheets/palettes.json` + `src/data/coloringPalettes.json`)

## Pipeline when adding new coloring pages
1. **Import new pages**:
   ```bash
   pnpm run import:sheets -- <manifest.json>
   ```
   This vectorizes the new SVGs, updates `src/data/sheets.json` and `CREDITS.md`, prepares numbered region guides in `.cache/region-guides/` for the new sheets, and generates initial thumbnails.
   *(If you added SVGs manually or via `pnpm run sync-sheets`, run `pnpm run prepare:region-maps` to generate numbered region guides for any sheets missing from `region-plans.json`.)*
2. **Generate semantic AI region colors**:
   Run `scripts/color-sheets-workflow.py` via Antigravity `run_workflow`. It assigns missing curated palettes in `palettes.json` and runs `flash_lite` vision over each new sheet's numbered region guide, checkpointing `[x, y, "#RRGGBB"]` fills into `region-plans.json`.
3. **Rebuild colored thumbnails & coverage checklist**:
   ```bash
   pnpm run generate:thumbs
   ```
4. **Review, accept, or hand-edit in local Dev Lab**:
   Open `http://localhost:5173/dev/colored` (local dev only).
   - Click any card thumbnail to inspect the 720px preview (`←`/`→` to step, `B` for side-by-side B&W comparison).
   - Press `A` or click **Accept** to mark an AI-colored sheet as approved (stored in `assets/colored-sheets/accepted.json`, filterable independently under **Accepted** so you can revisit it anytime).
   - Press `O` or click **Open to Color** to open the sheet on the canvas prefilled with its AI baseline `Fill` operations, tweak any regions, and click **Save Colored Preview** to write the PNG, WebP thumbnail, and `PROGRESS.md` directly to the repo.
