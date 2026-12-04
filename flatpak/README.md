# Flathub Packaging (`com.colormesomething.app`)

Files in this directory prepare **Color Me Something** for submission to [Flathub](https://docs.flathub.org/docs/for-app-authors/submission/):

- `com.colormesomething.app.metainfo.xml`: AppStream metadata (description, OARS content rating, desktop screenshots, release notes)
- `com.colormesomething.app.desktop`: Freedesktop desktop launcher entry
- `com.colormesomething.app.yml`: Flatpak builder manifest using `org.electronjs.Electron2.BaseApp`

## Submitting to Flathub

1. Make sure `https://github.com/sudorandom/colormesomething` (or its release `.deb` asset) is publicly accessible.
2. Compute the SHA-256 checksum of the release `.deb` asset and replace `REPLACE_WITH_RELEASE_DEB_SHA256` in `com.colormesomething.app.yml`:
   ```bash
   curl -sL https://github.com/sudorandom/colormesomething/releases/download/v1.0.1/color-me-something_1.0.1_amd64.deb | shasum -a 256
   ```
3. Validate locally on Linux with `flatpak-builder` and `flatpak run org.flathub.flatpak-external-data-checker` / `appstreamcli validate flatpak/com.colormesomething.app.metainfo.xml`.
4. Fork `github.com/flathub/flathub`, create a branch off `new-pr`, copy these files into the root of that branch (plus `public/icon-512.png`), and open a Pull Request to `flathub/flathub:new-pr`.
