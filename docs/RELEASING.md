# Publishing Habibi Cart

The source project is mirrored to the private **Dhatab/habibi_cart_app** repository.
Public source, installers, and update files go to **Habibi-Cart/habibi_cart_app**.
The release publisher uploads only verified installer assets; source pushes remain a separate reviewed step.

## One-time setup

1. Install GitHub CLI if needed: `winget install --id GitHub.cli --exact`.
2. Open a fresh PowerShell window and sign in:

   ```powershell
   npm.cmd run desktop:login
   ```

   Sign in as an account with permission to publish releases to
   `Habibi-Cart/habibi_cart_app`. Authentication stays on your PC. Never paste
   a token into the app or commit it to either repository.

## Publish a Windows and Mac release

Releases contain the Windows setup executable and update files, plus the
universal Mac DMG, ZIP, checksums, build information, and installation notes.
Mac packaging requires macOS; the publisher checks that matching Mac artifacts
are already present before it creates a release.

For a release such as 2.0.0, update the project version without creating a Git
tag:

```powershell
npm.cmd version 2.0.0 --no-git-tag-version --ignore-scripts
```

Build the Mac package from the same source revision and version on macOS:

```sh
npm ci
npm run desktop:mac
```

Download the workflow artifact to a clean staging folder, not `release/mac`
(which may contain artifacts from an older version):

```powershell
gh run download <RUN_ID> --repo Habibi-Cart/habibi_cart_app --name habibi-j1gs-macos-universal --dir build/macos-v2-artifact
```

Copy the five release files from that staging folder into `release/mac`,
allowing the matching metadata files to be replaced. Keep only files for the
current version when copying. The publisher verifies the Mac version, universal
Apple Silicon/Intel architectures, and both SHA-256 checksums.

Then, from the Windows project folder, run:

```powershell
npm.cmd run desktop:publish
```

This checks authentication and the destination, runs TypeScript and the test
suite, builds the Windows installer, and verifies both platform packages,
including the blockmap, Mac ZIP, checksums and build information. It then
creates a draft, uploads only these three public assets, checks the uploaded
file sizes and digests, and publishes only after every upload succeeds:

- `Habibi-Cart-Setup-<version>.exe`
- `Habibi-Cart-<version>-mac-universal.dmg`
- `latest.yml` (installed Windows apps read it to find updates; without it,
  Check for Updates cannot see the new version)

The public artifacts include bundled, minified desktop JavaScript and an
obfuscated renderer. The Windows Outlook helper is embedded in the bundle as a
compressed payload. The archive verifier rejects unexpected files, source maps
and recognizable credentials. Installed runtime code can still be reverse engineered.

For a draft you can review on GitHub before publishing:

```powershell
npm.cmd run desktop:publish -- --draft
```

If the Mac build cannot run (for example when the GitHub Actions budget or
artifact storage is used up), publish a Windows-only release:

```powershell
npm.cmd run desktop:publish -- --windows-only
```

It skips the Mac checks and uploads only the Windows installer and
`latest.yml`. The release notes point Mac users to the most recent release
that has a DMG. Note that `/releases/latest` then has no DMG until the next
release with a Mac build.

If uploading fails, the release remains a draft and users cannot receive it.
Review it on GitHub and delete that incomplete draft/tag before retrying, or
choose a newer version. The publisher does not overwrite existing releases.
Do not publish a draft until all three release assets have uploaded.

## Future changes

Make and save your changes, then choose a higher three-part version number
before building either platform:

```powershell
npm.cmd version 2.0.1 --no-git-tag-version --ignore-scripts
```

After updating the version, build the Mac package, copy its release files to
`release/mac`, then run `npm.cmd run desktop:publish`. The optional version
argument to `desktop:publish` only confirms the version already in
package.json/package-lock.json; it does not change it. Publishing does not
commit or push source. Use a new version for every public release. Rebuilding
the same version is supported by the old local updater, but not by the online
updater.

Users install the setup executable once. They then click **Check for Updates**
in the installed app to download, verify, install, and restart. The legacy
`%APPDATA%\Build-A-Habibi` data directory and `habibi://dashboard/` origin stay
the same, so profiles, settings, and encrypted card storage stay in place.
The older locally installed app needs this installer once to switch to online
updates. `npm run desktop:install` continues to create local-development builds.

Share this permanent download page:

https://habibicart.net/download

## Build without uploading

```powershell
npm.cmd run desktop:installer
npm.cmd run desktop:publish -- --dry-run
node scripts/desktop-smoke.mjs "release/installer/win-unpacked/Habibi Cart.exe"
npm.cmd run test:updates:online-smoke
```

Build Mac artifacts on macOS with `npm run desktop:mac` and copy them into
`release/mac`. The installer is in `release/installer`. The dry run verifies
both platform packages and prints the upload list without requiring GitHub
authentication or uploading.
The online smoke test uses temporary app data and a loopback download server;
it verifies real updater downloads, corruption rejection, progress, and installer
handoff without installing over your app or publishing anything.

## Windows signing

The initial build is unsigned unless you configure a Windows signing identity.
Windows may show an unknown-publisher/SmartScreen prompt for unsigned releases.
To sign, configure electron-builder's `CSC_LINK` and `CSC_KEY_PASSWORD` locally
(or its supported certificate-store signing options). Certificates and passwords
must stay outside Git and out of the published app. Set
`HABIBI_REQUIRE_SIGNING=1` in the publishing shell to make missing signing
credentials fail the build. Keep the same publisher identity for future signed
updates. Signing establishes publisher identity; it does not conceal app code.
