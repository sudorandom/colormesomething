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
| `stress-legacy-text-chunk-1000-strokes.png` | 1232.8 KB | 1,000 | Legacy `tEXt` (`pbgzb64:`) chunk with 1,000 unpacked `StrokePoint` strokes (~50,000 points). Tests legacy detection, decode cost, and `zTXt` upgrade on import. |
| `stress-obsessive-over-lines-4000.png` | 953.6 KB | 4,000 | 300 fills + 3,700 multi-tool strokes (~88,800 points) on `shapes-art-deco-fan`, including 1,512 `paintOverLines` strokes and ~370 `clipToRegion` strokes. Stresses 2-layer under/over compositing and 2-layer base snapshots. |
| `stress-obsessive-10k-strokes-mixed-layers.png` | 1613.4 KB | 10,000 | 10,000 strokes (~200,000 points) across all 5 tools on `shapes-3d-tesseract`, mixing 3,450 `paintOverLines` strokes, `clipToRegion` strokes, and erasers on both layers. |
| `stress-obsessive-10k-fills-and-over-lines.png` | 1340.6 KB | 10,000 | 3,500 fills + 6,500 strokes (2,000 `paintOverLines`, ~104,000 points) on a custom 24x24 stained-glass lattice SVG with `cursor = 9600` (400 redo ops ahead of cursor). |
| `stress-obsessive-10k-under-lines-worker.png` | 1135.3 KB | 10,000 | 2,000 fills + 8,000 strokes (~144,000 points, zero `paintOverLines`) on `shapes-octagon`. Exercises the 10,000-op Web Worker `OffscreenCanvas` render, filmstrip, and scrubbing pipeline. |
| `stress-new-brushes-showcase-all-16.png` | 716.3 KB | 73 | 6 base fills + 67 strokes covering all 16 concrete `StrokeTool` values (including all 11 Wave 1 brushes), large & fine sizes, stylus azimuth/tilt/timing/twist, `clipToRegion`, `paintOverLines`, Glitter shimmer occlusion by Smudge/Marker, and full extensible 16-brush `ToolState` on `shapes-art-deco-fan`. |
| `stress-obsessive-new-brushes-and-blending-1200.png` | 1024.4 KB | 1,200 | 40 fills + 1,160 Wave 1 brush strokes (Oil Pastel, Watercolor, Smudge, Charcoal, Glitter, Brush Pen, Monoline, Airbrush, Neon, Rainbow, Splatter; ~26,200 points) with large brush sizes, `clipToRegion`, and 61 thin `paintOverLines` accent strokes on `shapes-3d-tesseract`. |
| `stress-smudge-matrix-all-tools.png` | 621.6 KB | 126 | 14-tool x 2-column Smudge interaction matrix (Dark on Light Paper & Light on Dark `#18181B` Fill) testing 60% cross-smudge, 95% cross-smudge, and 80% pull-out smudge across Pencil, Charcoal, Crayon, Oil Pastel, Ink Pen, Brush Pen, Monoline, Marker, Watercolor, Airbrush, Glitter, Neon, Rainbow, and Splatter. |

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

36 real-world visual test cases for evaluating coloring-page edge extraction and SVG vectorization across photographs, human/pet portraits, dark-on-dark and white-on-white lighting, macro nature shots, architecture, shadowed paper sketches, kids' crayon/marker drawings, detailed illustrations, and 3D renders.

Open the interactive side-by-side review gallery directly in any browser:

```bash
open testdata/vectorization/index.html
```

Regenerate all vectorized SVGs, legacy baseline SVGs, 3-up comparison JPEGs, `manifest.json`, and `index.html` after algorithm changes:

```bash
pnpm run generate:vectorization-testdata
```

### Directory Layout

- `inputs/`: 36 source test images (drag any file directly onto the **Pages** tab to create a reusable template, or onto the canvas to open it).
- `outputs/`: Current pipeline SVG outputs (`extractPerceptualLineArtMask` + `vectorizeBinaryMaskToSvg`, or `vectorizeBwRgbaToSvg` for B&W scans and shadowed paper drawings).
- `outputs-legacy/`: Pre-upgrade RGB Sobel (`138/68`) baseline SVGs for direct A/B inspection.
- `comparisons/`: 3-panel JPEG strips (`Original | Legacy Baseline | Current Pipeline`) for quick Finder/QuickLook inspection.
- `index.html`: Self-contained gallery with category filters, 3-up / 2-up / draggable Swipe Compare / SVG-only view modes, palette swatches, timings, and click-to-zoom lightbox.

### Included Cases

| Case | Category | Route | What it tests |
| --- | --- | --- | --- |
| `photo-golden-retriever` | Photo | Perceptual Lab | Sunlit fur texture, bokeh grass, dark eyes and nose |
| `photo-tabby-cat` | Photo | Perceptual Lab | Close-up whiskers, striped fur, eyes, nose, and mouth |
| `photo-black-cat-sofa` | Photo | Perceptual Lab | Dark-on-dark shadow lift: black cat on dark charcoal velvet sofa |
| `photo-white-samoyed-snow` | Photo | Perceptual Lab | White-on-white stress test: fluffy white dog in bright snow with dark pines |
| `photo-portrait-artist` | Photo | Perceptual Lab | Adult portrait with soft skin shading, glasses, hair, and knit sweater |
| `photo-child-blowing-bubbles` | Photo | Perceptual Lab | Candid kid portrait outdoors with curly hair and translucent soap bubbles |
| `photo-sunflower-macro` | Photo | Perceptual Lab | Layered petals, textured dark seed head, and green leaves |
| `photo-lighthouse-coast` | Photo | Perceptual Lab | Striped coastal architecture, rocky cliffs, surf, and clouds |
| `photo-vintage-locomotive` | Photo | Perceptual Lab | Shadow lift on black iron boiler, spoked wheels, and connecting rods |
| `photo-vintage-beetle-street` | Photo | Perceptual Lab | Glossy mint VW Beetle paint reflections vs crisp car body contours |
| `photo-coral-reef-clownfish` | Photo | Perceptual Lab | Underwater haze, swaying sea anemone tentacles, and vivid orange stripes |
| `photo-mountain-lake-reflection` | Photo | Perceptual Lab | Wide alpine peaks, wooden rowboat planks, and calm lake reflections |
| `photo-autumn-owl-branch` | Photo | Perceptual Lab | Extreme natural camouflage: brown barred owl against oak bark |
| `photo-family-bicycle-park` | Photo | Perceptual Lab | Thin bicycle wheel spokes and flower basket against textured red brick |
| `photo-fresh-fruit-bowl` | Photo | Perceptual Lab | Smooth curved fruit shading (apples, bananas, grapes, orange) on linen |
| `photo-stained-glass-window` | Photo | Perceptual Lab | Backlit cathedral rose window with thick dark lead lines and stone arches |
| `photo-cupcakes-table` | Photo | Perceptual Lab | Low-contrast pastel frosting folds, sprinkles, and wood grain |
| `photo-tropical-parrot` | Photo | Perceptual Lab | Isoluminant saturated red/yellow/blue feathers against jungle bokeh |
| `photo-monarch-butterfly` | Photo | Perceptual Lab | Thin dark wing veins, white wing spots, and flower petals |
| `photo-cozy-cottage` | Photo | Perceptual Lab | Dense architectural timbers, terracotta roof tiles, and garden foliage |
| `drawing-bw-clean-scan` | Sketch | Paper-Normalized B&W | Clean anti-aliased B&W raster scan regression check |
| `drawing-bw-shadowed-paper` | Sketch | Paper-Normalized B&W | B&W line drawing on warm paper with heavy diagonal shadow and grain |
| `drawing-pencil-sketch-shadowed` | Sketch | Perceptual Lab | Phone photo of graphite fox/mushroom sketch with dark diagonal shadow |
| `drawing-pen-sketch-notebook` | Sketch | Perceptual Lab | Phone photo of fineliner sailing ship in open sketchbook under dim light |
| `drawing-crayon-kid-house` | Sketch | Perceptual Lab | Overhead photo of child's wax crayon drawing on white paper |
| `drawing-colored-pencil-dragon` | Sketch | Perceptual Lab | Layered colored-pencil green dragon without black ink outlines |
| `drawing-faint-pencil-portrait` | Sketch | Perceptual Lab | Very faint HB graphite horse sketch on rumpled paper in cool light |
| `drawing-marker-doodle-page` | Sketch | Perceptual Lab | Colorful felt-tip marker doodles over pale-blue ruled notebook lines |
| `illustration-watercolor-treehouse` | Illustration | Perceptual Lab | Soft watercolor washes, ink lines, rope bridge, and canopy foliage |
| `illustration-anime-mecha` | Illustration | Perceptual Lab | Dark metallic armor, glowing visor, hair, and sci-fi cockpit pipes |
| `illustration-folk-mandala` | Illustration | Perceptual Lab | Dense symmetrical folk motifs on dark navy background |
| `illustration-pixel-art-castle` | Illustration | Perceptual Lab | Crisp 16-bit retro pixel art castle, knight, clouds, and hills |
| `illustration-oil-painting-sailboat` | Illustration | Perceptual Lab | Thick impasto oil painting harbor with heavy brushstroke texture |
| `illustration-botanical-poster` | Illustration | Perceptual Lab | Vintage natural history plate with mushrooms, ferns, beetles, and labels |
| `render-plush-dinosaur` | 3D Render | Perceptual Lab | Ultra-low-contrast pastel sage plush toy on pale gray cyclorama |
| `render-lego-spaceship` | 3D Render | Perceptual Lab | Glossy interlocking plastic brick spaceship with repeating studs |

## Import Format Corpus (`testdata/import-formats/`)

12 real, spec-compliant fixtures covering every non-backup format accepted by **Pages -> Import**, **New Category -> From Files**, drag-and-drop, and clipboard/file import. Drag any file directly onto the **Pages** tab to create reusable templates, or onto the canvas / **My Book** to open it.

Regenerate all fixtures deterministically with:

```bash
pnpm run generate:import-testdata
```

| File | Format | Size | What it tests |
| --- | --- | ---: | --- |
| `sample-single-page.pdf` | PDF 1.4 (1 page) | 2.3 KB | Single-page vector coloring sheet (house, sun, cloud, tree) via lazy `pdfjs-dist` |
| `sample-coloring-book-3pages.pdf` | PDF 1.4 (3 pages) | 5.7 KB | Multi-page coloring book (Rocket, Sailboat, Butterfly) expanding into `(Page 1)`, `(Page 2)`, `(Page 3)` |
| `sample-illustrator-compatible.ai` | Adobe Illustrator (PDF-compatible) | 2.3 KB | `.ai` file routing through the PDF pipeline (night owl vector illustration) |
| `sample-photoshop-composite.psd` | Photoshop PSD (composite) | 291.3 KB | Flattened composite PSD fast path onto white paper backing (`452x640`) |
| `sample-photoshop-layers-only.psd` | Photoshop PSD (layers only) | 114.4 KB | No-composite PSD fallback compositing visible `Sky Wash` + `Mountain Ink` layers while skipping the `hidden: true` red X guide layer |
| `sample-procreate-sketch.procreate` | Procreate archive | 448.5 KB | ZIP-backed `.procreate` archive (`QuickLook/Thumbnail.png`) verifying backup-ZIP guard and preview extraction |
| `sample-krita-painting.kra` | Krita archive | 734.8 KB | ZIP-backed `.kra` archive verifying preference for full-res `mergedimage.png` over smaller `preview.png` |
| `sample-openraster-layers.ora` | OpenRaster archive | 948.2 KB | ZIP-backed `.ora` archive with `mimetype`, `stack.xml`, `mergedimage.png`, and `Thumbnails/thumbnail.png` |
| `sample-photo.heic` | HEIC (HEVC) | 78.0 KB | Apple HEIC photo testing native decode on Safari/iOS/iPadOS and lazy `heic-to` fallback on Chrome/Firefox |
| `sample-photo.heif` | HEIF (HEVC) | 60.0 KB | `.heif` extension + ISO BMFF `ftyp` magic-byte detection |
| `sample-colored-vector.svg` | Colored SVG | 0.8 KB | Colored SVG vector house converted directly to outlines + suggested palette |
| `sample-photo.webp` | WebP | 66.8 KB | Standard WebP raster photo import |
