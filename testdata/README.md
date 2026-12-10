# Manual Validation Test Data

Self-contained PNG artworks for benchmarking import speed, canvas replay latency, undo/redo checkpoints, and parser resilience. Drag and drop any file onto the app canvas or import it from **My Book**.

Regenerate all files deterministically with:

```bash
node scripts/generate-testdata.mjs
```

## Performance Stress Fixtures

All stress fixtures contain real 600x600 canvas-rendered PNG pixels matching their embedded operations.

| File | Size | Ops | What it stresses |
| --- | ---: | ---: | --- |
| `stress-obsessive-fills-500.png` | 61.6 KB | 500 | 500 flood fills cycling regions on `color-me-something-logo`. Triggers 499 full-canvas flood fills. |
| `stress-obsessive-dynamic-fills-1000.png` | 26.7 KB | 1,026 | 26 marker lines forming a 12x12 grid on `blank-page`, followed by 1,000 `dynamicBoundary` flood fills with 2-pass stroke-edge dilation. |
| `stress-obsessive-strokes-3000-mixed.png` | 1434.1 KB | 3,000 | 3,000 spirograph strokes (~150,000 points) across Marker, Pen, Pencil, Crayon, and Eraser on `shapes-octagon`. Tests scratch-layer compositing and checkpoint churn. |
| `stress-obsessive-crayon-pencil-800.png` | 1040.5 KB | 800 | 800 wide, tilted full-canvas Pencil and Crayon zigzags (~120,000 points). Targets graphite grain-bucket rendering and 8-rib pattern wax strokes. |
| `stress-obsessive-mega-strokes-300k-points.png` | 733.2 KB | 12 | 12 continuous Lissajous curves with 25,000 points each (300,000 points total). Isolates protobuf decoding, `unpackStrokePoints` allocation, and huge single-stroke rendering. |
| `stress-obsessive-kitchen-sink-2500.png` | 994.1 KB | 2,500 | ~715 fills interleaved with ~1,785 multi-tool strokes on a custom 16x16 stained-glass lattice SVG. Sets `cursor = 2300` so 200 redo operations sit ahead of the cursor. |
| `stress-legacy-text-chunk-1000-strokes.png` | 1206.9 KB | 1,000 | Legacy `tEXt` (`pbgzb64:`) chunk with 1,000 unpacked `StrokePoint` strokes (~50,000 points). Tests legacy detection, decode cost, and `zTXt` upgrade on import. |

## Nonsensical & Malformed Fixtures

All nonsensical fixtures have hazard-striped PNG thumbnails, a `nonsensical-` filename prefix, and `[NONSENSICAL]` in their embedded `sheetTitle` (where decodable).

| File | Size | Ops | Nonsensical content & expected behavior |
| --- | ---: | ---: | --- |
| `nonsensical-out-of-bounds-nan-extreme.png` | 8.8 KB | 405 | Valid PNG/protobuf (unpacked raw points) with `NaN`, `Infinity`, out-of-bounds coordinates (`-50..50`, `-9999..9999`), invalid color strings, extreme/negative brush sizes and opacities, empty strokes, unset `action` oneofs, unknown `StrokeTool`/`DockTool` enum values, `cursor = 999999`, and 10 valid strokes bookending the chaos. Should import and render the valid strokes without throwing. |
| `nonsensical-corrupt-packed-points-and-metadata.png` | 10.7 KB | 400 | Valid PNG/protobuf interleaving valid strokes with truncated `PackedStrokePoints` (`count = 50000`, only 2 deltas), `coordScale = 0` / `attrScale = 0`, exploding 2nd-order deltas, a 400-character emoji title, and `saveCount = 4294967295`. Should unpack safely and render the valid strokes without stalling or crashing. |
| `nonsensical-missing-sheet-and-broken-svg.png` | 4.4 KB | 2 | Valid PNG/protobuf referencing a nonexistent `sheetId` (`does-not-exist-in-any-catalog-404`) paired with malformed non-SVG markup in `customSheetSvg`. Tests sheet-load error handling and fallback behavior. |
| `nonsensical-corrupt-ztxt-garbage.png` | 8.1 KB | corrupt | Valid PNG with valid chunk CRCs, but the `squirrel-coloring-v1` `zTXt` payload is non-zlib random bytes. Should fail inflation cleanly and show an import error toast. |
| `nonsensical-corrupt-protobuf-in-ztxt.png` | 4.1 KB | corrupt | Valid PNG with valid zlib data starting with `pb2:`, followed by truncated/corrupt protobuf wire bytes. Should fail protobuf decoding cleanly and show an import error toast. |
| `nonsensical-legacy-json-unknown-fields.png` | 34.8 KB | 200 | Legacy `tEXt` (`json:`) chunk containing extra unknown nonsensical JSON properties alongside 200 fills. Should decode cleanly via `ignoreUnknownFields: true`. |

## Photo & Drawing Vectorization Suite (`testdata/vectorization/`)

18 real-world visual test cases for evaluating coloring-page edge extraction and SVG vectorization across photographs, human/pet portraits, macro nature shots, architecture, shadowed paper sketches, detailed illustrations, and soft 3D renders.

Open the interactive side-by-side review gallery directly in any browser:

```bash
open testdata/vectorization/index.html
```

Regenerate all vectorized SVGs, legacy baseline SVGs, 3-up comparison JPEGs, `manifest.json`, and `index.html` after algorithm changes:

```bash
pnpm run generate:vectorization-testdata
```

### Directory Layout

- `inputs/`: 18 source test images (drag any file directly onto the app canvas or import it on **Pages**).
- `outputs/`: Current pipeline SVG outputs (`extractPerceptualLineArtMask` + `vectorizeBinaryMaskToSvg`, or `vectorizeBwRgbaToSvg` for B&W scans and shadowed paper drawings).
- `outputs-legacy/`: Pre-upgrade RGB Sobel (`138/68`) baseline SVGs for direct A/B inspection.
- `comparisons/`: 3-panel JPEG strips (`Original | Legacy Baseline | Current Pipeline`) for quick Finder/QuickLook inspection.
- `index.html`: Self-contained gallery with category filters, 3-up / 2-up / Swipe Compare / SVG-only view modes, palette swatches, timings, and click-to-zoom lightbox.

### Included Cases

| Case | Category | Route | What it tests |
| --- | --- | --- | --- |
| `photo-golden-retriever` | Photo | Perceptual Lab | Sunlit fur texture, bokeh grass, dark eyes and nose |
| `photo-tabby-cat` | Photo | Perceptual Lab | Close-up whiskers, striped fur, eyes, nose, and mouth |
| `photo-portrait-artist` | Photo | Perceptual Lab | Human portrait with soft skin shading, glasses, hair, and knit sweater |
| `photo-sunflower-macro` | Photo | Perceptual Lab | Layered petals, textured dark seed head, and green leaves |
| `photo-lighthouse-coast` | Photo | Perceptual Lab | Striped coastal architecture, rocky cliffs, surf, and clouds |
| `photo-vintage-locomotive` | Photo | Perceptual Lab | Shadow lift on black iron boiler, spoked wheels, and connecting rods |
| `photo-cupcakes-table` | Photo | Perceptual Lab | Low-contrast pastel frosting folds, sprinkles, and wood grain |
| `photo-tropical-parrot` | Photo | Perceptual Lab | Isoluminant saturated red/yellow/blue feathers against jungle bokeh |
| `photo-monarch-butterfly` | Photo | Perceptual Lab | Thin dark wing veins, white wing spots, and flower petals |
| `photo-cozy-cottage` | Photo | Perceptual Lab | Dense architectural timbers, terracotta roof tiles, and garden foliage |
| `drawing-bw-clean-scan` | Sketch | Paper-Normalized B&W | Clean anti-aliased B&W raster scan regression check |
| `drawing-bw-shadowed-paper` | Sketch | Paper-Normalized B&W | B&W line drawing on warm paper with heavy diagonal shadow and grain |
| `drawing-pencil-sketch-shadowed` | Sketch | Perceptual Lab | Phone photo of graphite fox/mushroom sketch with dark diagonal shadow |
| `drawing-pen-sketch-notebook` | Sketch | Perceptual Lab | Phone photo of fineliner sailing ship in open sketchbook under dim light |
| `illustration-watercolor-treehouse` | Illustration | Perceptual Lab | Soft watercolor washes, ink lines, rope bridge, and canopy foliage |
| `illustration-anime-mecha` | Illustration | Perceptual Lab | Dark metallic armor, glowing visor, hair, and sci-fi cockpit pipes |
| `illustration-folk-mandala` | Illustration | Perceptual Lab | Dense symmetrical folk motifs on dark navy background |
| `render-plush-dinosaur` | 3D Render | Perceptual Lab | Ultra-low-contrast pastel sage plush toy on pale gray cyclorama |
