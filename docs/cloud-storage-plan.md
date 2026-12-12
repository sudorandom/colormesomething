# Cloud & Folder Storage Plan (Native Apps)

> **Status (December 2026):** **Phase 1 (OS Folder Picker for iOS iCloud Drive / Files and Android SAF) is shipped** via the native storage bridge in `src/lib/pngStore.ts`. **Phases 2 and 3 (direct Dropbox and Google Drive OAuth adapters) remain planned.**

Plan for letting iOS, iPadOS, and Android users store, load, and sync finished and in-progress coloring pages across **iCloud Drive / Files**, **local & Syncthing folders**, **Dropbox**, and **Google Drive**.

## Goals & Scope

- **Native apps only** (iOS/iPadOS and Android). Web storage (OPFS + IndexedDB) stays unchanged.
- **Zero mandatory accounts**: Default behavior remains 100% local and offline with no sign-in required. Cloud providers are strictly opt-in.
- **Self-contained file format**: Every artwork already saves as a single `.png` with its compressed Protobuf stroke history and base SVG embedded inside a `zTXt` chunk (`squirrel-coloring-v1`). Syncing only moves `.png` files; no backend database or custom server is needed.
- **Providers in scope**:
  1. **OS Folder Picker**: iCloud Drive (including shared family folders) and local Files folders on iOS/iPadOS; visible `Documents`, SD card, and Syncthing/FolderSync folders on Android.
  2. **Dropbox** (iOS and Android, `App Folder` access).
  3. **Google Drive** (iOS and Android, `drive.file` scope).
- **Explicitly out of scope**:
  - Web File System Access API.
  - WebDAV / Nextcloud / NAS.
  - iCloud Drive on Android (Apple does not provide an official iCloud Drive file API for Android).

---

## Architecture Overview

Drawing must stay instant and offline-first regardless of network state or cloud latency. Keep local app storage and the IndexedDB stroke journal as the immediate write path, and treat external folders and cloud drives as a pluggable sync layer behind one TypeScript interface.

```mermaid
flowchart TD
  UI["My Book & Storage Settings (Native Only)"]
  Engine["Storage + Sync Coordinator (src/lib/cloudSync.ts)"]
  Local["Local App Storage (Documents / IndexedDB Journal)"]
  OS["OS Folder Adapter (iOS Files / Android SAF)"]
  DBX["Dropbox Adapter (HTTP API v2 + PKCE)"]
  GD["Google Drive Adapter (REST v3 + PKCE)"]

  UI --> Engine
  Engine --> Local
  Engine --> OS
  Engine --> DBX
  Engine --> GD
```

### Shared Adapter Interface (`src/lib/cloudSync.ts`)

Every storage provider implements the same small contract:

```ts
export type StorageProviderKind = 'local' | 'folder' | 'dropbox' | 'google-drive';

export interface RemoteArtworkMeta {
  remoteId: string;
  filename: string;
  artworkId?: string;
  byteSize: number;
  modifiedAtMs: number;
  /** Provider-specific revision or content hash for cheap change detection */
  etag?: string;
  /** True for evicted iCloud placeholders not yet downloaded locally */
  needsDownload?: boolean;
}

export interface CloudStorageAdapter {
  readonly kind: StorageProviderKind;
  getStatus(): Promise<{ connected: boolean; label: string; available: boolean; detail?: string }>;
  list(): Promise<RemoteArtworkMeta[]>;
  download(remoteId: string): Promise<Uint8Array>;
  upload(params: {
    filename: string;
    pngBytes: Uint8Array;
    existingRemoteId?: string;
    replaceFilename?: string;
  }): Promise<{ remoteId: string; etag?: string; modifiedAtMs: number }>;
  remove(remoteId: string): Promise<void>;
  disconnect(): Promise<void>;
}
```

### Sync & Conflict Strategy

Because each `.png` embeds `SavedArtwork` (`id`, `updatedAtMs`, `metadata.saveCount`, `cursor`, `operations.length`), reconciliation stays deterministic:

1. **Local sync index** (stored in IndexedDB `squirrel-coloring-sync-v1`):
   - Maps `artworkId -> { remoteId, filename, lastSyncedUpdatedAtMs, lastSyncedSaveCount, lastSyncedEtag }`.
   - Tracks pending local deletes (`tombstones`) so deleting a page offline also removes it remotely on the next sync, while never deleting a newly modified remote copy.
2. **Pull (remote -> local)**:
   - Compare remote file `etag` / `modifiedAtMs` against the sync index.
   - Only download `.png` files whose revision changed (or whose `artworkId` is unknown locally).
   - Extract `SavedArtwork` from the `zTXt` chunk; ignore non-Color-Me-Something `.png` files without failing.
   - Use `isJournalNewerThanPng` logic (`updatedAtMs`, then `saveCount`) to decide whether remote wins over local.
3. **Push (local -> remote)**:
   - Triggered lazily after canonical PNG flush (debounced ~2-3s after lifting the pen), on app background/suspend, and on manual "Sync Now".
   - If the device is offline, leave local changes queued in the sync index and retry on foreground resume or network reconnect.
4. **Conflict preservation (never lose a drawing)**:
   - If *both* local and remote changed since `lastSyncedUpdatedAtMs` (for example, two devices edited the same page offline), keep the newer version under the original `artworkId` and save the other as a separate copy (`"<Title> (Conflict copy)"` with a fresh `id`) so no strokes are ever silently overwritten.

---

## Platform Implementation Details

### Phase 1: Unified Sync Layer + OS Folder Picker (iOS iCloud Drive & Android SAF)

Delivers iCloud Drive support on iOS/iPadOS and visible local/Syncthing folder support on Android with zero OAuth setup.

#### iOS / iPadOS (`ios/App/App/CapacitorView.swift`)
- Add folder management actions to `NativeStorageMessageHandler` (`colorMeStorage`):
  - `getStorageLocation`: resolves saved security-scoped bookmark from `UserDefaults`, verifies reachability, returns `{ isCustom, label, available }`.
  - `pickStorageFolder`: presents `UIDocumentPickerViewController(forOpeningContentTypes: [.folder])`, calls `startAccessingSecurityScopedResource()`, stores bookmark `Data` (`url.bookmarkData()`) and display name in `UserDefaults`.
  - `resetStorageFolder`: clears bookmark and returns to app `Documents/`.
- Wrap all file reads, writes, deletes, and directory listings in `NativePngStorage` with:
  - `startAccessingSecurityScopedResource()` / `defer { stopAccessingSecurityScopedResource() }`.
  - Refreshing stale bookmarks when `bookmarkDataIsStale` returns `true`.
  - **`NSFileCoordinator`** (`coordinate(readingItemAt:)` / `coordinate(writingItemAt:)`) so iCloud Drive uploads atomic updates and avoids partial reads.
- **Handle iCloud Drive evicted stubs**:
  - Detect `.name.png.icloud` placeholders (or `URLUbiquitousItemDownloadingStatusKey == .notDownloaded`).
  - Trigger `FileManager.default.startDownloadingUbiquitousItem(at:)` and surface a non-blocking "Downloading from iCloud..." state until available.
- **Note**: No new Apple Developer Portal entitlements are required for `UIDocumentPickerViewController`. (`UIFileSharingEnabled` and `LSSupportsOpeningDocumentsInPlace` are already enabled in `ios/App/App/Info.plist`.)

#### Android (`android/app/src/main/java/com/colormesomething/app/ColorMeStoragePlugin.java`)
- Add `androidx.documentfile:documentfile:1.0.1` to `android/app/build.gradle`.
- Add `getStorageLocation`, `pickStorageFolder`, and `resetStorageFolder` `@PluginMethod`s:
  - Launch `Intent(Intent.ACTION_OPEN_DOCUMENT_TREE)` via Capacitor activity result launcher.
  - Call `contentResolver.takePersistableUriPermission(treeUri, FLAG_GRANT_READ_URI_PERMISSION | FLAG_GRANT_WRITE_URI_PERMISSION)` and save the URI string in `SharedPreferences`.
  - When a `treeUri` is active, list/read/write/delete via `DocumentFile.fromTreeUri(ctx, treeUri)` and `ContentResolver.openInputStream` / `openOutputStream`.
  - Add a streaming `extractEmbeddedText(InputStream)` overload that skips `IDAT` chunks by byte length so `content://` URIs scan as fast as `RandomAccessFile`.
- **Bonus default backup fix**: Add `android/app/src/main/res/xml/data_extraction_rules.xml` and `backup_rules.xml` wired in `AndroidManifest.xml` so the default `Pictures/ColorMeSomething` directory is included in Android Auto Backup (up to 25 MB) and unlimited device-to-device transfers.

#### Frontend Bridge & UI (`src/lib/nativeBridge.ts`, `src/lib/pngStore.ts`, `src/components/StorageSyncModal.tsx`)
- Hide Storage & Sync controls on web (`!Capacitor.isNativePlatform()`).
- Add a clean **Storage & Sync** entry point in My Book header (and main menu) showing active provider and sync status pill (`Synced`, `Syncing...`, `Offline`, `Folder unavailable`).
- Safe switch prompt whenever local artworks exist:
  - **Copy existing pages to new location** (default).
  - **Switch without copying** (keeps existing local files untouched).
- Trigger background sync on app launch, foreground resume (`appStateChange` / `visibilitychange`), and after PNG saves.

---

### Phase 2: Native OAuth PKCE Helper + Dropbox

Adds cross-platform iPad <-> Android sync with lightweight Dropbox setup.

#### Shared Native OAuth PKCE Bridge
Avoid third-party auth SDK bloat by adding two small native methods (`startOAuthSession` and `secureStorageGet/Set/Delete`) to the existing iOS and Android bridges:
- **iOS**: `ASWebAuthenticationSession` (system sheet, supports universal/custom callback URL scheme `colormesomething://oauth`, no embedded WebView login issues) + iOS Keychain for refresh/access tokens.
- **Android**: Chrome Custom Tabs (`androidx.browser:browser`) with `colormesomething://oauth` intent filter on `MainActivity` + Android Keystore (`EncryptedSharedPreferences`) for tokens.
- Both providers use **OAuth 2.0 Authorization Code Flow with PKCE** (no client secrets shipped in the app binary).

#### Dropbox Adapter (`src/lib/providers/dropboxAdapter.ts`)
- Register an app in the Dropbox Developer Console using **Scoped App Folder** permission (`files.content.read`, `files.content.write`, `files.metadata.read`).
  - Creates `/Apps/Color Me Something/` automatically in the user's Dropbox.
  - Users can view/drop `.png` files directly in Dropbox on desktop/mobile.
- Implement the 4 `CloudStorageAdapter` methods against Dropbox HTTP API v2 with `fetch`:
  - `list`: `POST https://api.dropboxapi.com/2/files/list_folder` (+ `list_folder/continue` pagination, using `rev` / `content_hash` as `etag`).
  - `download`: `POST https://content.dropboxapi.com/2/files/download`.
  - `upload`: `POST https://content.dropboxapi.com/2/files/upload` (`mode: 'overwrite'`).
  - `remove`: `POST https://api.dropboxapi.com/2/files/delete_v2`.
- Request offline refresh tokens (`token_access_type=offline`) and auto-refresh expired access tokens transparently.

---

### Phase 3: Google Drive Adapter

Adds direct Google Drive sync on both iOS and Android (bypassing mobile OS folder-picker restrictions).

#### Google Cloud Setup
- Create a Google Cloud project with OAuth 2.0 Client IDs for **iOS** and **Android** (matching bundle ID `com.colormesomething.app` and release signing SHA-1).
- Request only the narrow **`https://www.googleapis.com/auth/drive.file`** scope:
  - Avoids Google's restricted-scope annual security audit (CASA).
  - Can create and manage a dedicated `Color Me Something/` folder in the user's Drive and sync every `.png` created or opened by the app.
- Complete Google OAuth consent screen verification (privacy policy URL `https://colormesomething.com/privacy/`, app homepage, and a short screen-recording demo showing the `drive.file` flow).

#### Google Drive Adapter (`src/lib/providers/googleDriveAdapter.ts`)
- On connect, find or create a top-level folder named `Color Me Something` (tagged with `appProperties.colorMeSomethingRoot = '1'` and stored by folder ID locally so renaming the folder in Drive doesn't break sync).
- Implement `CloudStorageAdapter` against Drive REST API v3:
  - `list`: `GET /drive/v3/files?q='<folderId>' in parents and trashed = false` requesting `id,name,size,modifiedTime,md5Checksum,appProperties`.
  - `download`: `GET /drive/v3/files/{fileId}?alt=media`.
  - `upload`: multipart upload (`POST /upload/drive/v3/files?uploadType=multipart` for new files, `PATCH /upload/drive/v3/files/{fileId}?uploadType=multipart` for updates), storing `artworkId` in `appProperties` for fast lookup without downloading pixels.
  - `remove`: `PATCH /drive/v3/files/{fileId}` with `{ trashed: true }` (moves to Drive Trash rather than permanent hard-delete for kid safety).

---

## Keys, Credentials & CI Setup

Mobile apps cannot keep client secrets confidential inside an IPA or AAB. Both Dropbox and Google Drive use **OAuth 2.0 Authorization Code Flow with PKCE**, which only requires **public Client IDs / App Keys**. No client secrets are shipped in the app binary or stored in git.

### Summary Table

| Provider | Needed Credentials | Secret? | Where Configured |
| :--- | :--- | :--- | :--- |
| **OS Folder Picker** (iCloud Drive / Files / Android SAF) | None | N/A | No portal setup, no new entitlements, no CI vars |
| **Dropbox** | `VITE_DROPBOX_CLIENT_ID` (Dropbox App key) | Public (PKCE) | Dropbox App Console + `.env.local` + GitHub Actions |
| **Google Drive (iOS)** | `VITE_GOOGLE_IOS_CLIENT_ID` | Public (PKCE) | Google Cloud Console + `Info.plist` URL scheme + `.env.local` + GitHub Actions |
| **Google Drive (Android)** | `VITE_GOOGLE_ANDROID_CLIENT_ID` | Public (PKCE) | Google Cloud Console (requires Play App Signing SHA-1) + `AndroidManifest.xml` + `.env.local` + GitHub Actions |

---

### 1. Dropbox Developer Setup (Phase 2)

1. Go to the **Dropbox App Console** (`https://www.dropbox.com/developers/apps`) and click **Create app**:
   - API: **Scoped access**
   - Access type: **App folder** (creates `/Apps/Color Me Something/` automatically)
   - App name: `Color Me Something`
2. Under **Permissions**, enable only:
   - `files.metadata.read`
   - `files.content.read`
   - `files.content.write`
3. Under **Settings -> OAuth 2 -> Redirect URIs**, add:
   - `colormesomething://oauth/dropbox`
4. Copy the **App key** -> store as `VITE_DROPBOX_CLIENT_ID`. Ignore the App secret (never ship it in mobile builds).
5. **Production status**: Development mode allows up to 500 linked Dropbox users. Click **Apply for production** before wide release (lightweight approval for App Folder apps).
6. **Native URL scheme registration**:
   - iOS (`ios/App/App/Info.plist`): add `colormesomething` under `CFBundleURLTypes`.
   - Android (`android/app/src/main/AndroidManifest.xml`): add an `<intent-filter>` on `MainActivity` for `android:scheme="colormesomething"` and `android:host="oauth"`.

---

### 2. Google Cloud & Drive Setup (Phase 3)

1. Go to **Google Cloud Console** (`https://console.cloud.google.com`), create/select a project (e.g. `color-me-something`), and enable **Google Drive API**.
2. Configure **APIs & Services -> OAuth consent screen**:
   - User Type: **External**.
   - Scopes: add only `https://www.googleapis.com/auth/drive.file` (sensitive/non-restricted; avoids Google's annual paid CASA security audit).
   - App homepage: `https://colormesomething.com`
   - Privacy policy: `https://colormesomething.com/privacy/`
   - Add your own Google account under **Test users** so you can test immediately while verification is pending.
   - When ready to publish, submit for **OAuth Verification** with a short screen recording showing the user tapping "Connect Google Drive", granting `drive.file`, saving a coloring page, and seeing it appear in Drive (budget ~1-2 weeks for review).
3. Create **two native OAuth 2.0 Client IDs** under **APIs & Services -> Credentials**:
   - **iOS Client ID** (`VITE_GOOGLE_IOS_CLIENT_ID`):
     - Application type: **iOS**
     - Bundle ID: `com.colormesomething.app`
     - Copy the generated Client ID (`<PREFIX>.apps.googleusercontent.com`).
     - Add the reversed client ID (`com.googleusercontent.apps.<PREFIX>`) to `CFBundleURLTypes` in `ios/App/App/Info.plist`.
     - Redirect URI used by the app: `com.googleusercontent.apps.<PREFIX>:/oauth2redirect`.
   - **Android Client ID** (`VITE_GOOGLE_ANDROID_CLIENT_ID`):
     - Application type: **Android**
     - Package name: `com.colormesomething.app`
     - **SHA-1 signing fingerprints** (critical):
       - **Google Play App Signing SHA-1**: copy from Play Console -> **Setup -> App signing -> App signing key certificate**. This is what real Play Store installs verify against.
       - **Upload keystore SHA-1** (for local release APKs): run `keytool -list -v -keystore upload.jks` and register a matching Android client ID if testing unsigned/sideloaded release builds.
       - **Debug keystore SHA-1** (for local Android Studio dev): run `keytool -list -v -keystore ~/.android/debug.keystore -alias androiddebugkey -storepass android`.
     - Enable custom URI scheme redirects in the Android OAuth client settings and register the matching redirect scheme in `android/app/src/main/AndroidManifest.xml`.

---

### 3. Local Dev, CI Injection & Feature Gating

- **Local development**: Put the IDs in `.env.local` (already gitignored via `*.local` in `.gitignore`):
  ```bash
  VITE_DROPBOX_CLIENT_ID=...
  VITE_GOOGLE_IOS_CLIENT_ID=...
  VITE_GOOGLE_ANDROID_CLIENT_ID=...
  ```
- **GitHub Actions CI** (`.github/workflows/publish-stores.yml`):
  - Store the three IDs as GitHub Actions **Repository Variables** (or **Secrets** to mask them in build logs):
    - `VITE_DROPBOX_CLIENT_ID`
    - `VITE_GOOGLE_IOS_CLIENT_ID`
    - `VITE_GOOGLE_ANDROID_CLIENT_ID`
  - Pass them into the `pnpm run build:mobile` step in both the `ios` and `android` jobs.
  - Note: for iOS `Info.plist`, keep the reversed Google URL scheme synced (either checked into `Info.plist` since client IDs are public, or substituted via a build step / `INFOPLIST_KEY` variable).
- **Graceful gating**: If a provider's `VITE_*_CLIENT_ID` is empty at build time, hide that provider card in the Storage & Sync UI so unconfigured local builds or forks never show broken sign-in buttons.

---

### 4. On-Device Token Management & Revocation

- **Storage**:
  - **iOS**: Store OAuth access token, refresh token, and expiry JSON in the iOS **Keychain** (`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`, never backed up or synced via iCloud Keychain).
  - **Android**: Store in **EncryptedSharedPreferences** backed by Android Keystore.
  - Never store OAuth tokens in `localStorage` or IndexedDB.
- **Refresh**: Refresh expired access tokens silently before API calls; if a refresh token is revoked (`invalid_grant`), clear stored credentials, keep all local artworks intact, and show a non-destructive "Reconnect Dropbox / Google Drive" banner in My Book.
- **Disconnect**: Call the provider's revocation endpoint (`POST https://api.dropboxapi.com/2/auth/token/revoke` or `POST https://oauth2.googleapis.com/revoke`), delete tokens from Keychain/Keystore, and switch storage mode back to `local` without deleting local drawings.

---

## Store Submission & Privacy Checklist

Before shipping Phases 2 and 3 to the App Store and Google Play:

- Update [privacy policy](../public/privacy/index.html) to explain that optional Dropbox / Google Drive sign-in connects directly from the device to the user's own cloud storage, with no Color Me Something servers in between, and that tokens stay encrypted on-device.
- Update Apple App Store **App Privacy** and Google Play **Data Safety** questionnaires (optional user-initiated cloud storage; data not collected by developer).
- Keep the existing "no accounts required" UX clear during App Review (provide reviewer note explaining cloud sync is completely optional).

---

## Verification & Testing Plan

### Unit Tests (`src/lib/__tests__/coloring.test.ts`)
- Sync reconciliation state machine:
  - Pull new remote PNG into local storage.
  - Push new local PNG to remote.
  - Remote newer (`updatedAtMs` / `saveCount`) wins over stale local copy.
  - Local newer wins and uploads to remote.
  - Divergent concurrent offline edits create a conflict copy without data loss.
  - Local delete tombstone propagates to remote, unless remote was edited more recently.
  - Non-Color-Me-Something `.png` files in a shared folder are ignored cleanly.
- OAuth PKCE helper (`code_verifier` / `code_challenge` S256 generation, token expiry refresh guard).

### Device Test Matrix
- **iPadOS + iPhone (Phase 1)**: Pick a shared `iCloud Drive/Color Me Something` folder on two devices; draw on iPad, confirm it appears on iPhone; offload a file in Files (`.icloud` stub) and confirm auto-download works; rename/delete the picked folder and confirm graceful fallback banner.
- **Android (Phase 1)**: Pick `Documents/Color Me Something` via SAF; draw, uninstall and reinstall app, re-pick folder and confirm all drawings + Undo/Replay history reload intact.
- **iPadOS <-> Android (Phases 2 & 3)**: Connect Dropbox (Phase 2) and Google Drive (Phase 3) on both devices; verify bidirectional sync, airplane-mode queueing + reconnect flush, token refresh after expiry, and clean disconnect without deleting local drawings.
