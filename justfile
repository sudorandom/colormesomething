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

# Build store-safe app bundle (zero analytics, excludes third-party catalogs, dist-app/)
build-app-web:
    pnpm exec tsc -b
    VITE_MOBILE_BUILD=true VITE_OUT_DIR=dist-app pnpm exec vite build

# Generate desktop and mobile app icons and splash screens from public/favicon.svg
icons:
    node scripts/generate-app-icons.mjs

# Capture live app screenshots and compose social OG image + App Store / Google Play / Desktop store images
screenshots: build-app-web
    node scripts/generate-store-assets.mjs

# Re-compose social and store images from cached live captures without re-running Chrome capture
screenshots-recompose:
    node scripts/generate-store-assets.mjs --skip-capture

# Build macOS desktop app (.dmg + .zip)
build-mac: build-app-web
    pnpm exec electron-builder --mac --publish never

# Build Windows desktop app (portable .zip / installer)
build-windows: build-app-web
    pnpm exec electron-builder --win --publish never

# Build Linux desktop app (.AppImage + .deb)
build-linux: build-app-web
    pnpm exec electron-builder --linux --publish never

# Build all desktop apps (Mac, Windows, Linux)
build-desktop: build-app-web
    pnpm exec electron-builder --mac --win --linux --publish never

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
