# Store Submission Quick Reference (`com.colormesomething.app`)

## Shared URLs
- Homepage: `https://colormesomething.com`
- Privacy Policy: `https://colormesomething.com/privacy/`
- Support: `https://colormesomething.com/support/`

## Release Checklist (`just` & GitHub Actions)
1. Bump the build number (and optionally marketing version) and commit/push:
   ```bash
   just bump-build
   # or: just bump-build --version 1.0.2
   ```
2. Trigger the automated store workflow (both `ios_release` and `android_internal` default to `true` in `.github/workflows/publish-stores.yml`):
   ```bash
   just publish-stores
   # or target a single platform:
   gh workflow run publish-stores.yml -f ios_release=true -f android_internal=false
   ```
3. Localized screenshots and metadata for all five locales (`en`, `da`, `de`, `es`, `fr`) are generated via `just screenshots` (`scripts/generate-store-assets.mjs`) and staged automatically by Fastlane (`stage_ios_screenshots` and `stage_android_images`).

## 1. Apple App Store (iOS & iPadOS)
1. Bundle ID `com.colormesomething.app` is registered in Apple Developer Identifiers and linked to App Store Connect (SKU `colormesomething-ios`).
2. Required GitHub Actions secrets (App Store Connect API Key with Admin role):
   ```bash
   gh secret set APP_STORE_CONNECT_API_KEY_ID
   gh secret set APP_STORE_CONNECT_ISSUER_ID
   gh secret set APPLE_TEAM_ID
   base64 -i AuthKey_XXXXXX.p8 | tr -d '\n' | gh secret set APP_STORE_CONNECT_API_KEY_B64
   ```
3. Run `gh workflow run publish-stores.yml -f ios_release=true -f android_internal=false` (or `just publish-stores`).
4. In App Store Connect, verify **App Privacy** (Data Not Collected), **Age Rating** (4+), and all five localizations (`en-US`, `da`, `de-DE`, `es-ES`, `fr-FR`), then submit for review.

## 2. Google Play (Android)
1. Package `com.colormesomething.app` is initialized in Google Play Console with a linked Google Cloud Service Account (Users and permissions).
2. Upload keystore (stored in 1Password) and GitHub Actions secrets:
   ```bash
   base64 -i colormesomething-upload.jks | tr -d '\n' | gh secret set ANDROID_KEYSTORE_B64
   gh secret set ANDROID_STORE_PASSWORD
   gh secret set ANDROID_KEY_ALIAS
   gh secret set ANDROID_KEY_PASSWORD
   gh secret set GOOGLE_PLAY_SERVICE_ACCOUNT_JSON < play-service-account.json
   ```
3. Run `gh workflow run publish-stores.yml -f ios_release=false -f android_internal=true` (or `just publish-stores`) to upload the signed `.aab` and sync localized metadata/screenshots.
4. In Play Console, confirm Data Safety (No data collected or shared) and IARC Content Rating.
