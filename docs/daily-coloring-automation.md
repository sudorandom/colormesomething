# Daily Coloring Pages Automation Guide

Color Me Something publishes one new curated coloring page every calendar day. Upcoming daily sheets live in `src/data/sheets.json` with a `dailyDate` (`YYYY-MM-DD`) field that keeps them hidden from the public catalog, Pages gallery, and `sitemap.xml` until the user's local calendar reaches that date.

## Offline Evergreen Calendar & Release Flag

Because Color Me Something ships as an offline-first native app on iOS, iPadOS, and Android, daily sheets are designed to form a complete 365/366-day offline year:

- Every daily sheet stores its initial release date in `dailyDate` (`YYYY-MM-DD`). Before that date, it stays hidden from the public catalog, Pages gallery, and `sitemap.xml`.
- In future years when an offline device has no exact `YYYY-MM-DD` sheet for today, `getDailySheetForDate()` automatically cycles annually by matching `MM-DD` across already-released daily sheets. Adding a new exact `YYYY-MM-DD` sheet in a later app update overrides that day automatically.
- The public Daily Challenge UI (`DAILY_CHALLENGE_UI_ENABLED` in `src/lib/dailyChallenge.ts`) stays enabled in local dev (`import.meta.env.DEV`) and gated off in production builds until a full offline year is populated and audited.

## Monthly Schedule

Run the monthly generation workflow on the **15th of each month** to generate the entire **next calendar month**:

- Run on **December 15** -> generates **January 1 through January 31**.
- Run on **January 15** -> generates **February 1 through February 28** (or 29 in leap years).
- Run on **February 15** -> generates **March 1 through March 31**, and so on.

This creates a ~15-day staging window where every upcoming page can be inspected in local Dev Lab (`http://localhost:5173/dev/colored` -> **Scheduled** filter) before any user sees it.

To compute the next-month target window from any date:

```bash
node scripts/daily-sheets.mjs --next-month-window
```

## Editorial & Topic Rules

Every monthly batch must follow these rules:

1. **Age & skill floor (10 years old and up):**
   - Daily challenges are aimed primarily at older kids, teens, and adults.
   - Set `difficulty` to `"medium"` or `"detailed"` only. Do not use `"easy"` or the toddler `bold-simple` style.
   - Vary skill level across the week (roughly 50% `medium`, 50% `detailed`), rotating across all five mature styles documented in `DESIGN.md`:
     - `cozy-cute` (medium)
     - `storybook` (medium)
     - `stained-glass` (medium or detailed)
     - `nordic-folk` (medium or detailed)
     - `fine-line` (detailed)

2. **Zero words, letters, or numbers in artwork:**
   - Coloring sheets are shared across English, Danish, Spanish, German, and French.
   - Never include text, holiday greetings, year numbers, shop signs with letters, book titles, or banners with writing inside the illustration. Use pure visual storytelling instead.

3. **Fresh topics & category balance:**
   - Read existing titles and categories in `src/data/sheets.json` before planning the month.
   - Avoid duplicating existing subjects or compositions.
   - Spread non-holiday days across underrepresented categories and new niches across all 11 local categories (`animals`, `nature`, `vehicles`, `space`, `food`, `people`, `everyday`, `mythical`, `holidays`, `patterns`, `shapes`).
   - Avoid back-to-back days with the same category or art style.

4. **Holidays, seasons, and fun calendar days:**
   - Follow the **American holiday schedule for major holidays only** (New Year's Day, Valentine's Day, St. Patrick's Day, Earth Day, Independence Day, Halloween, Thanksgiving, etc.), plus seasonal mood (winter snow, spring blossoms, summer coast, autumn harvest).
   - **December** should focus heavily on winter and multicultural December holidays: Christmas, Hanukkah, Kwanzaa, Nordic Jul (Julenisse, Julehjerter, Santa Lucia, Yule Goat), Winter Solstice, and New Year's Eve. Both **December 24 (Christmas Eve / Juleaften)** and **December 25 (Christmas Day)** must be unmistakably, heavily Christmas-themed since both are celebrated as the main Christmas day across Denmark, Europe, and the US.
   - Sprinkle in **fun, lighthearted calendar holidays** throughout the year:
     - January: Science Fiction Day (Jan 2), National Bird Day (Jan 5), Houseplant Appreciation Day (Jan 10), Dress Up Your Pet Day (Jan 14), National Hat Day (Jan 15), Appreciate a Dragon Day (Jan 16), Penguin Awareness Day (Jan 20), Squirrel Appreciation Day (Jan 21), National Pie Day (Jan 23), Opposite Day (Jan 25), National Puzzle Day (Jan 29).
     - February: Groundhog Day (Feb 2), World Pizza Day (Feb 9), Valentine's Day (Feb 14), Random Acts of Kindness / Love Your Pet Day (Feb 20).
     - March: World Wildlife Day (Mar 3), Pi Day (Mar 14), St. Patrick's Day (Mar 17), Spring Equinox (Mar 20), World Frog Day (Mar 20).
     - April: International Children's Book Day (Apr 2), Earth Day (Apr 22), World Penguin Day (Apr 25), International Jazz Day (Apr 30).
     - May: Space Day / Star Wars Day (May 4), World Bee Day (May 20), World Turtle Day (May 23).
     - June: World Bicycle Day (Jun 3), World Oceans Day (Jun 8), Summer Solstice (Jun 21), International Asteroid Day (Jun 30).
     - July: Independence Day (Jul 4), World Chocolate Day (Jul 7), National Ice Cream Day (3rd Sunday), Moon Landing Anniversary (Jul 20).
     - August: International Cat Day (Aug 8), World Elephant Day (Aug 12), World Honey Bee Day (3rd Saturday), National Dog Day (Aug 26).
     - September: International Talk Like a Pirate Day (Sep 19), Autumn Equinox (Sep 22), World Rivers Day (last Sunday).
     - October: World Space Week (Oct 4-10), World Octopus Day (Oct 8), International Sloth Day (Oct 20), Halloween (Oct 31).
     - November: Dia de los Muertos (Nov 1-2), World Origami Day (Nov 11), Thanksgiving (4th Thursday).
     - December: Multicultural winter festivities (Hanukkah, Kwanzaa, Christmas, Nordic Jul, Winter Solstice, New Year's Eve).
   - **Strictly avoid tragedies, war memorials, disasters, and sad topics.** Keep every daily sheet warm, joyful, whimsical, or peacefully detailed.

5. **Technical line-art constraints (from `DESIGN.md`):**
   - Pure solid black ink (`#000000`) on pure white (`#FFFFFF`) background.
   - Fully enclosed flood-fill regions with clean line junctions.
   - Generous 6% to 10% white margins around the composition.
   - Zero grayscale shading, zero stippling/halftone, zero crosshatching, zero solid black filled regions, zero watermarks.
   - Keep foliage, pine needles, fur, and feathers open and distinct: draw large stylized leaves and shapes with clear white space inside every outline rather than densely packed strokes that collapse into black blobs.
   - **Hard ink-density rejection gate:** Both `scripts/import-sheets.ts` and `scripts/daily-sheets.mjs --check` measure local ink density on a 512px raster using 16x16px windows (32x32px at 1024px) and **reject** any daily sheet with `maxLocalDensity >= 86%`, `denseWindows >= 120`, or `inkPct >= 26%`. The generation workflow (`scripts/generate-daily-sheets-workflow.py`) runs this check automatically after each generated image and retries with explicit open-linework feedback on rejection.
   - Every colorable shape must remain large enough to tap-fill cleanly on a tablet.

## Automated Workflow Pipeline

The reusable Antigravity workflow script is located at `scripts/generate-daily-sheets-workflow.py`.

### Running Monthly on the 15th

Run via Antigravity `run_workflow` with `ScriptPath` set to `scripts/generate-daily-sheets-workflow.py`:

- **Default (next calendar month):** pass `{}` (or `{"wave_size": 6}`). On December 15, this automatically targets `2027-01-01` through `2027-01-31`.
- **Explicit month:** pass `{"month": "2027-02"}`.
- **Explicit date range:** pass `{"start_date": "2026-12-14", "end_date": "2027-01-31"}`.
- **Pre-approved schedule file:** pass `{"plan_path": "/abs/path/to/plan.json"}`.

### What the Workflow Does

1. **Plan:** Reads existing `src/data/sheets.json` and `docs/daily-coloring-automation.md` to generate a balanced daily schedule (skipped if `plan_path` is supplied).
2. **Generate line art:** Calls `image-generator` in parallel waves to render crisp black-and-white line art into `.cache/daily-staging/<tag>/lineart/<id>.png`. Already-generated files are reused on resume.
3. **Vectorize & compress:** Runs `pnpm run import:sheets -- <manifest.json> --overwrite`, which resizes within `1200px`, vectorizes into compact relative quadratic Bezier SVGs (`public/sheets/<id>.svg`), adds `dailyDate` and `addedAt` into `src/data/sheets.json`, updates `CREDITS.md`, and generates numbered region guides.
4. **Generate style-matched AI colored previews (`assets/colored-sheets/ai-rasters/<id>.webp`):**
   - Renders the exact vectorized SVG to a clean 1024px raster and passes it to `image-generator` to paint inside the existing black lines without altering any outlines, saving a compact 1024px JPEG (quality 86).
   - **Flat clean fill styles (`stained-glass`, `nordic-folk`, `cozy-cute`, and geometric `patterns`/`shapes`):** Uses clean, uniform flat marker / tap-to-fill prompts with pure white margins and zero missed pockets or stray tinted background artifacts.
   - **Artistic shaded styles (`storybook`, `fine-line`):** Uses rich colored-pencil, soft marker, and gouache shading while preserving every outline cleanly.
   - Does not silently fall back to flood-fill `region-plan` on quota; stops cleanly on rate limits so a scheduled continuation finishes remaining previews with the same quality.
5. **Build thumbnails & validate:** Runs `pnpm run generate:thumbs` and `pnpm run daily:check`.

## Quality Review Checklist (15-Day Staging Window)

After the workflow finishes on the 15th:

1. Run `pnpm run daily:check` and verify zero errors (no date gaps, no duplicate dates, every SVG and both B&W/colored WebP thumbnails present, healthy gzipped SVG size).
2. Start the dev server (`pnpm dev`) and open `http://localhost:5173/dev/colored`.
3. Click the **Scheduled** filter pill to inspect all upcoming daily sheets in chronological order.
4. Click any card to inspect the large side-by-side B&W vs Colored preview:
   - Check that no stray letters/words crept into the artwork.
   - Check that line junctions are closed and regions tap-fill cleanly (press `O` to test on the live canvas if anything looks suspicious).
   - Press `A` to accept good previews, or click **Save Colored Preview** after hand-tweaking on the canvas.
5. Run `pnpm test && pnpm exec tsc -b` before committing and deploying.
