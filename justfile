# Color Me Something task runner

set shell := ["bash", "-euo", "pipefail", "-c"]

# Show available targets
default:
    @just --list

# Run development server
dev:
    pnpm dev

# Run unit tests and TypeScript typecheck
test:
    pnpm test
    pnpm exec tsc -b

# Build production web bundle (Cloudflare Workers, dist/)
build-web:
    pnpm build

# Build standalone Go metadata extraction CLI binary (dist-cli/)
build-cli:
    go build -o dist-cli/color-me-something-extract ./cli/cmd/extract-metadata

# Compile source SVGs (assets/sheets/*.svg) into protobuf base sheets (public/sheets/*.pb)
compile-sheets *args:
    node scripts/compile-sheets.mjs {{args}}

# Build store-safe app bundle (zero analytics, excludes third-party catalogs, dist-app/)
build-app-web:
    ./node_modules/.bin/tsc -b
    ./node_modules/.bin/vite build --mode mobile

# Generate mobile app icons and splash screens from public/favicon.svg
icons:
    node scripts/generate-app-icons.mjs

# Capture live app screenshots for social OG images (public/), App Store / Google Play (store-assets/), README (docs/screenshots/), and visual guide (public/guide/)
screenshots: build-app-web
    node scripts/generate-store-assets.mjs
    node scripts/generate-guide-assets.mjs

# Capture only the visual guide screenshots and animated WebP clips (public/guide/)
guide-assets: build-app-web
    node scripts/generate-guide-assets.mjs

# Re-compose social and store images from cached live captures without re-running Chrome capture
screenshots-recompose:
    node scripts/generate-store-assets.mjs --skip-capture

# Sync Capacitor iOS/iPad and Android projects and generate native icons/splashes
sync-mobile: build-app-web icons
    pnpm exec capacitor-assets generate --ios --android
    pnpm exec cap sync

# Open iOS/iPad project in Xcode
open-ios: sync-mobile
    pnpm exec cap open ios

# Open Android project in Android Studio
open-android: sync-mobile
    pnpm exec cap open android

# Build unsigned iOS simulator archive (requires macOS with Xcode installed)
build-ios: sync-mobile
    xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Release -sdk iphonesimulator -derivedDataPath release/ios-sim build

# Build Android debug APK (requires Android SDK + JDK 17+)
build-android: sync-mobile
    cd android && ./gradlew assembleDebug

# Bump store build number (pass an explicit number or --version X.Y.Z to override)
bump-build *args:
    node scripts/bump-build.mjs {{args}}

# Trigger GitHub Actions store build for iOS TestFlight and Google Play Internal
publish-stores:
    gh workflow run publish-stores.yml -f ios_release=true -f android_internal=true
