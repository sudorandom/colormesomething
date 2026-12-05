# Store Submission Quick Reference (`com.colormesomething.app`)

## Shared URLs
- Homepage: `https://colormesomething.com`
- Privacy Policy: `https://colormesomething.com/privacy`
- Support: `https://colormesomething.com/support`

## 1. Apple App Store (iOS & iPadOS)
Once your Apple Developer membership changes from Pending to Active:
1. Register Bundle ID `com.colormesomething.app` in Apple Developer Identifiers.
2. Create the iOS app in App Store Connect (`com.colormesomething.app`, SKU `colormesomething-ios`).
3. Create an App Store Connect API Key (Users & Access > Integrations > App Store Connect API, role: Admin).
4. Set GitHub Actions secrets:
   ```bash
   gh secret set APP_STORE_CONNECT_API_KEY_ID
   gh secret set APP_STORE_CONNECT_ISSUER_ID
   gh secret set APPLE_TEAM_ID
   base64 -i AuthKey_XXXXXX.p8 | tr -d '\n' | gh secret set APP_STORE_CONNECT_API_KEY_B64
   ```
5. Trigger the automated upload:
   ```bash
   gh workflow run publish-stores.yml -f ios_release=true
   ```
6. In App Store Connect, complete **App Privacy** (Data Not Collected) and **Age Rating** (4+), then click **Submit for Review**.

## 2. Google Play (Android)
1. Create the app in Google Play Console (`com.colormesomething.app`), upload the first signed `.aab` manually once to initialize the package name, and create a Google Cloud Service Account linked in Play Console > Users and permissions.
2. Generate an upload keystore (save it in 1Password):
   ```bash
   keytool -genkeypair -v -storetype PKCS12 \
     -keystore colormesomething-upload.jks \
     -alias upload -keyalg RSA -keysize 2048 -validity 10000
   ```
3. Set GitHub Actions secrets:
   ```bash
   base64 -i colormesomething-upload.jks | tr -d '\n' | gh secret set ANDROID_KEYSTORE_B64
   gh secret set ANDROID_STORE_PASSWORD
   gh secret set ANDROID_KEY_ALIAS
   gh secret set ANDROID_KEY_PASSWORD
   gh secret set GOOGLE_PLAY_SERVICE_ACCOUNT_JSON < play-service-account.json
   ```
4. Trigger automated Internal Testing upload + metadata/screenshots sync:
   ```bash
   gh workflow run publish-stores.yml -f android_internal=true
   ```
5. In Play Console, finish Data Safety (No data collected or shared) and IARC Content Rating.
