# Hand-Colored Sheet Previews

Drop any finished colored artwork (`.png`, `.webp`, or `.jpg`) into this folder to replace the auto-colored bottom-right preview corner in the Pages gallery with your own coloring.

## How matching works
1. **Color Me Something PNGs**: Keep the downloaded filename as-is (for example `nature-narwhal-and-jellyfish-colored.png`). The thumbnail generator reads the embedded `sheet_id` directly from the PNG's `squirrel-coloring-v1` chunk.
2. **Any other image**: Name the file `<sheet-id>.png` (or `<svg-filename>.png`), matching `id` or `svgUrl` in `src/data/sheets.json`.

## Regenerating thumbnails
Run:

```bash
pnpm run generate:thumbs
```

Only sheets whose SVG or colored override changed will be regenerated.
