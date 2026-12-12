# Color Me Something (`colormesomething.com`)

A calm, ad-free coloring and learn-to-draw studio built with Vite, React, TypeScript, and Protocol Buffers. Works on the web, iOS, iPad, and Android.

![Color Me Something studio in light mode](docs/screenshots/coloring-light.png)

## Screenshots

| Expressive Brushes & Brush Picker | Dark Mode & Vertical Dock |
| --- | --- |
| ![Brush Picker popover with Watercolor, Neon, Glitter, and Oil Pastel strokes](docs/screenshots/brushes-picker.png) | ![Dark mode with right-docked vertical palette](docs/screenshots/coloring-dark.png) |

| Trace Mode (Learn to Draw) | Pages Gallery |
| --- | --- |
| ![Trace mode with adjustable blue tracing guide](docs/screenshots/trace-mode.png) | ![Pages gallery with curated collections and Blank Page](docs/screenshots/pages-gallery.png) |

## Features

- **No Ads, No Upsells, No Accounts**: Open a page and start coloring immediately.
- **Tap-to-Fill & 15+ Expressive Brushes**: Flood-fill regions cleanly with zero white fringes, or paint freely with **Pencil**, **Charcoal**, **Crayon**, **Oil Pastel**, **Ink Pen**, **Brush Pen**, **Monoline**, **Marker**, **Watercolor**, **Airbrush**, **Smudge**, **Glitter** (with live shimmer), **Neon**, **Rainbow**, **Splatter**, and **Eraser**. Browse brushes with live current-color stroke previews, tune size and opacity (or smudge intensity) on vertical edge sliders, step shades darker or lighter directly from the dock, press-and-hold on the canvas to pick colors, switch between **Inside** (default, clipped to the starting shape), **Under**, and **Over** line modes, snap rough strokes into crisp geometry with **QuickShape**, and enjoy per-brush procedural sound cues.
- **Trace Mode (Learn to Draw)**: Turns any coloring page into an adjustable non-photo blue tracing guide underneath your strokes, with pressure- and tilt-sensitive Apple Pencil support and guide-free PNG export.
- **Replay Every Stroke & Timelapse Export**: Every fill and stroke is saved as compact event-sourced Protobuf history with a live filmstrip scrubber, a vertical speed slider (`1x`, `2x`, `5x`, `10x`, and `Max ∞`), non-destructive **Restore Here** branching, and MP4/WebM video or animated GIF export.
- **Editable PNGs, Custom Folders & Backups**: Exported PNGs embed the full Protobuf stroke history and base line art right inside the image file so you can drag them back in anytime, print in one click, point the native iOS/Android app at a custom Files/iCloud Drive folder, or back up all drawings and custom templates into one `.zip` archive.
- **Settings, Recovery & Five Languages**: Localized in English, Danish, German, Spanish, and French, with System/Light/Dark appearance modes, a dedicated **Settings** screen (`/settings`) for Render Cache management, Storage Health & Diagnostics, and a guarded Erase Everything reset.
- **Import Studio & 1,400+ Pages**: Browse curated collections across Animals, Nature, Vehicles, Space, Food, People, Everyday, Mythical, Holidays, Patterns, and Shapes (679 local SVGs, 1,460+ pages in store builds, and 2,600+ on web), start from a Blank Page, trace photos/PDFs/PSDs/Procreate/Krita/HEIC files in the on-device Import Studio, or load public GitHub image repos and JSON manifests. See [`CREDITS.md`](CREDITS.md) for third-party attributions.

## Custom GitHub Packs & Datasources

Color Me Something loads public GitHub repositories, folder links (`tree/...`), and JSON manifests (`blob/...json`) straight into the gallery. Open **Pages**, click **+**, switch to **From Link**, and paste any URL below.

Colored SVGs and PNGs convert to black-and-white line art automatically. Dominant colors from the original art are extracted into the quick-color palette, and Pokémon TCG card JSONs crop straight to the card's illustration window. Flat-colored SVGs and bold-outlined cartoons produce the cleanest coloring pages; heavily shaded artwork or 3D renders tend to yield busier outlines.

### Fun Community & Fandom Repos

These third-party repositories are not bundled in store builds and remain subject to their respective owners' copyrights and terms.

| Pack | Format | Link to paste |
| --- | --- | --- |
| Pokémon Dream World | SVG | https://github.com/PokeAPI/sprites/tree/master/sprites/pokemon/other/dream-world |
| Pokémon Minimalist Icons | SVG | https://github.com/TheArtificial/pokemon-icons/tree/master/_icons/SVG |
| Pokémon Official Artwork | PNG | https://github.com/PokeAPI/sprites/tree/master/sprites/pokemon/other/official-artwork |
| Pokémon TCG: 151 | JSON (auto-cropped) | https://github.com/PokemonTCG/pokemon-tcg-data/blob/master/cards/en/sv3pt5.json |
| Pokémon TCG: Base Set | JSON (auto-cropped) | https://github.com/PokemonTCG/pokemon-tcg-data/blob/master/cards/en/base1.json |
| Pokémon TCG: Celebrations | JSON (auto-cropped) | https://github.com/PokemonTCG/pokemon-tcg-data/blob/master/cards/en/cel25.json |

Any other set file under `https://github.com/PokemonTCG/pokemon-tcg-data/tree/master/cards/en` works the same way. Painted TCG cards yield lighter, sketchier outlines than clean SVGs like Dream World.

### Open-Licensed Coloring & Vector Resources

| Collection | License | Format | Link to paste |
| --- | --- | --- | --- |
| Open Coloring Pages | CC-BY-SA-4.0 | SVG | https://github.com/pavelkukov/coloring-pages/tree/master/images |
| Pastelki Assets | MIT | SVG | https://github.com/tobob/pastelki-assets |
| Coloring Book Gallery (Mandalas & FreeSVG) | Public Domain / CC0 | PNG | https://github.com/niccokunzmann/coloring-book-gallery/tree/master/images |
| Mega Doodles Pack (151 hand-drawn doodles) | CC-BY-SA-4.0 | SVG | https://github.com/MariaLetta/mega-doodles-pack/tree/master/doodles/svg |
| Free Gophers Pack (Characters) | CC0-1.0 | SVG | https://github.com/MariaLetta/free-gophers-pack/tree/master/characters/svg |
| Free Gophers Pack (Illustrations) | CC0-1.0 | SVG | https://github.com/MariaLetta/free-gophers-pack/tree/master/illustrations/svg |
| Blobmoji (Classic Blob Emojis) | Apache-2.0 | SVG | https://github.com/C1710/blobmoji/tree/main/svg |
| OpenMoji (Black Outlines) | CC-BY-SA-4.0 | SVG | https://github.com/hfg-gmuend/openmoji/tree/master/black/svg |
| OpenMoji (Color) | CC-BY-SA-4.0 | SVG | https://github.com/hfg-gmuend/openmoji/tree/master/color/svg |
| Google Noto Emoji | Apache-2.0 / OFL-1.1 | SVG | https://github.com/googlefonts/noto-emoji/tree/main/2D/svg |
| Twemoji | CC-BY-4.0 / MIT | SVG | https://github.com/jdecked/twemoji/tree/main/assets/svg |
| World Country Flags | Public Domain | SVG | https://github.com/hampusborgos/country-flags/tree/main/svg |
| unDraw SVG Collection | MIT | SVG | https://github.com/balazser/undraw-svg-collection/tree/main/svgs |

Note: GitHub's directory API caps single-folder listings at 1,000 files and rate-limits unauthenticated requests to 60 per hour. Direct raw JSON manifests bypass the GitHub API rate limit.

## Development

Bootstrap Node and pnpm with `mise`, install dependencies, and run the dev server:

```bash
mise install
pnpm install
pnpm dev
```

### Useful Commands (`just`)

- `just dev`: Start the Vite dev server
- `just test`: Run Vitest unit tests and TypeScript checks
- `just build-web`: Build the web bundle (`dist/`)
- `just build-app-web`: Build the store-safe native app web bundle (`dist-app/`)
- `just icons`: Regenerate mobile app icons and splash screens from `public/favicon.svg`
- `just screenshots`: Capture live app screenshots via headless Chrome and generate social images (`public/og-image.png`, `public/twitter-image.png`, `public/og-image-square.png`), README screenshots (`docs/screenshots/`), localized store screenshots (`store-assets/`), and Visual Guide clips (`public/guide/`)
- `just guide-assets`: Regenerate only the Visual Guide screenshots and animated WebP clips (`public/guide/`)
- `just sync-mobile`: Sync Capacitor iOS/iPad (`ios/`) and Android (`android/`) projects
- `just open-ios` / `just open-android`: Sync and open the native project in Xcode or Android Studio
- `just bump-build`: Bump the shared iOS/Android build number (optionally pass `--version X.Y.Z`)
- `just publish-stores`: Trigger the GitHub Actions store release workflow for iOS TestFlight and Google Play Internal

## Deployment (Cloudflare Workers)

- **Build command**: `pnpm build`
- **Build output directory**: `dist`
- **Canonical domain**: `colormesomething.com` (`colourmesomething.com` supported as alternate)

## License

Source code is licensed under the [MIT License](LICENSE). Bundled coloring sheets retain their respective licenses (CC0-1.0, MIT, CC-BY-SA-4.0, or Public Domain) listed in [`CREDITS.md`](CREDITS.md) and [`src/data/sheets.json`](src/data/sheets.json). Self-hosted Fredoka and Nunito fonts are licensed under the SIL Open Font License 1.1.
