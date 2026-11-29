# Habibi Cart for Mac

The Mac installer is a `.dmg` disk image. The default **universal** build runs natively on Apple Silicon and Intel Macs. Open the DMG, drag **Habibi Cart** into **Applications**, eject the disk image, and open the app from Applications.

The application includes its Electron runtime; users do not need Node or the source project. Mac builds use native window controls and the standard application/Edit/Window menus. Closing the last window leaves the app running in the Dock; choose Quit or press Command-Q to exit.

## Build on a Mac

With Node 22.12+ installed, in the source project:

```sh
npm ci
npm run desktop:mac
npm run test:mac:smoke
```

Outputs are in `release/mac`:

- `Habibi-Cart-<version>-mac-universal.dmg`: drag-to-Applications installer.
- `Habibi-Cart-<version>-mac-universal.zip`: the same app in a ZIP archive.
- `SHA256SUMS`, `BUILD-INFO.json`, and `INSTALL-MAC.txt`.

Use `npm run desktop:mac -- --arch=arm64` or `--arch=x64` for a single architecture. DMG creation and macOS signing run on macOS. `node scripts/build-mac.mjs --validate` checks the build plan on Windows too.

## Private GitHub builds

The **Package macOS** workflow builds a universal DMG and ZIP on an Apple Silicon macOS runner, then tests the same ZIP on an Intel Mac runner. It verifies the ASAR contents, both CPU slices, the ad-hoc or Developer ID signature, the DMG checksum, app startup, isolated rendering, window reopening, persistence, and Keychain encryption.

The workflow can be started manually once present on the default branch. Packaging branches named `codex/macos-packaging-*` build automatically. Download the **habibi-j1gs-macos-universal** workflow artifact for the installer. Builds stay in the private source repository; the workflow does not publish a public release or merge source changes.

## Signing and notarization

Without an Apple Developer ID certificate, the build is ad-hoc signed so its Apple Silicon executables have valid signatures. It is **not Apple-notarized**. macOS may block the first launch; after attempting to open the app, approve that build in **System Settings > Privacy & Security** if you trust its source.

For normal public distribution, configure an Apple Developer ID certificate and notarization credentials. The workflow recognizes these repository secrets:

- `MAC_CSC_LINK`: the signing certificate (electron-builder's supported path, URL, or base64 format).
- `MAC_CSC_KEY_PASSWORD`: its password.
- `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`: Apple notarization credentials.

For local builds, use `CSC_LINK` and `CSC_KEY_PASSWORD` (or an installed certificate selected by `HABIBI_MAC_IDENTITY`). Set `HABIBI_NOTARIZE=1` to notarize and `HABIBI_REQUIRE_SIGNING=1` to reject missing signing credentials. Keep credentials outside source control.

Only Developer ID signed and notarized builds receive the online update configuration. Ad-hoc builds update by installing a newer DMG; they never run the Windows updater. Keep a consistent signing identity across future releases, including for stable Keychain access.

## Data and moving from Windows

Mac profiles and settings live in `~/Library/Application Support/Build-A-Habibi`. Replacing the app in Applications preserves this data. Export a full JSON backup from Windows Settings and restore it in Mac Settings to transfer profiles.

Encrypted card numbers and CVVs are protected by the original operating system/account and cannot be decrypted on another computer. Enter them again in the Mac Card Vault; new entries use macOS Keychain-backed encryption.
