# Color Me Something (`colormesomething.com`)

A calm, ad-free coloring and learn-to-draw studio built with Vite, React, TypeScript, and Protocol Buffers. Works on the web, iOS, iPad, Mac, Windows, Linux, and Android.

![Color Me Something studio in light mode](docs/screenshots/coloring-light.png)

## Screenshots

| Dark Mode & Vertical Dock | Trace Mode (Learn to Draw) |
| --- | --- |
| ![Dark mode with right-docked vertical palette](docs/screenshots/coloring-dark.png) | ![Trace mode with adjustable blue tracing guide](docs/screenshots/trace-mode.png) |

![Pages gallery with curated collections and Blank Page](docs/screenshots/pages-gallery.png)

## Features

- **No Ads, No Upsells, No Accounts**: Open a page and start coloring immediately.
- **Tap-to-Fill & Natural Freehand Tools**: Flood-fill stained-glass cells cleanly with zero white fringes, or color freely with **Pencil**, **Ink Pen** (calligraphic nib), **Marker**, **Crayon** (deterministic waxy texture), and **Eraser** while crisp black outlines stay on top.
- **Trace Mode (Learn to Draw)**: Turns any coloring page into an adjustable non-photo blue tracing guide underneath your strokes, with pressure- and tilt-sensitive Apple Pencil support and guide-free PNG export.
- **Replay Every Stroke**: Every fill and stroke is saved as compact event-sourced Protobuf history with a live visual filmstrip scrubber and non-destructive **Restore Here** branching.
- **Editable PNGs & Self-Contained Saves**: Exported PNGs embed the full Protobuf stroke history and base line art right inside the image file so you can drag them back in anytime, print in one click, or back up your entire book to a ZIP archive.
- **Offline-First & Dark Mode**: All bundled coloring pages and self-hosted fonts work completely offline with Auto, Light, and Dark appearance modes.
- **1,000+ Pages & Your Own Photos**: Browse curated collections across Holidays, Nature, Food, Space, People, Mythical, Vehicles, Shapes, Open Archive, and Pastelki, start from a Blank Page, or import your own photos, SVGs, or custom GitHub packs. See [`CREDITS.md`](CREDITS.md) for third-party attributions.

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
- `just icons`: Regenerate desktop and mobile app icons and splash screens from `public/favicon.svg`
- `just screenshots`: Capture live app screenshots via headless Chrome and generate social images (`public/og-image.png`, `public/twitter-image.png`, `public/og-image-square.png`) plus store screenshots under `store-assets/`
- `just build-mac`, `just build-windows`, `just build-linux`, `just build-desktop`: Package Electron desktop apps into `release/`
- `just sync-mobile`: Sync Capacitor iOS/iPad (`ios/`) and Android (`android/`) projects
- `macos/`: Native universal SwiftUI + `WKWebView` macOS App Store wrapper

## Deployment (Cloudflare Workers)

- **Build command**: `pnpm build`
- **Build output directory**: `dist`
- **Canonical domain**: `colormesomething.com` (`colourmesomething.com` supported as alternate)

## License

Source code is licensed under the [MIT License](LICENSE). Bundled coloring sheets retain their respective licenses (CC0-1.0, MIT, CC-BY-SA-4.0, or Public Domain) listed in [`CREDITS.md`](CREDITS.md) and [`src/data/sheets.json`](src/data/sheets.json). Self-hosted Fredoka and Nunito fonts are licensed under the SIL Open Font License 1.1.
