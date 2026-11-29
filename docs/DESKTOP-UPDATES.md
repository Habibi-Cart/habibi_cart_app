# Desktop updates

## Online distribution

Downloadable installer builds use GitHub Releases at
`Habibi-Cart/habibi_cart_app`. The sidebar button checks for a higher version,
downloads and verifies the installer, then installs and restarts. Saved data
stays under `%APPDATA%\Build-A-Habibi`. See [RELEASING.md](RELEASING.md) for
the one-time setup and publishing command. Online updates require a higher
version number for each release. Install the setup executable once to move from
the older local build to the online updater.

## Local development builds

The **Check for Updates** button at the bottom of the sidebar checks for new packaged builds in this project's `release` folder. If a new build is available, it installs the build and restarts the app automatically. Profiles, cards, settings, and other saved data stay in the same user data folder.

To publish a future local update after changing the code, run:

```powershell
npm run desktop:package
```

Then click **Check for Updates** in the installed desktop app. Packaging creates `release/latest.json` with the version, build identifier, and package checksums. Repackaging at the same version also creates a new build identifier, so the button detects it. Lower version numbers are not installed.

The first installation of this feature requires `npm run desktop:install`. That command installs the app and updates the Desktop and Start Menu shortcuts. Future updates can use the in-app button.

The installed app stores the absolute path of this project's release folder in its `resources/update-config.json`. Keep the project in its current location. If it is moved, run `npm run desktop:install` from the new location to reconnect the update source. This updater uses local builds; it does not check an online service.

Updates are verified before and after copying and installed in a separate directory so the running version is not overwritten. If the source is missing or the package is incomplete, the app displays an error and remains open. The Windows restart helper waits for the current app to exit before updating shortcuts and opening the new version.

Checks:

```powershell
npm run lint
npm run test:updates
npm run test:desktop
npm run desktop:package
npm run test:updates:smoke
```

The update smoke test uses temporary app data, installation folders, and shortcuts. It tests the packaged updater, the sidebar button, installation, automatic restart, preserved storage, and the up-to-date result. Failed runs retain their temporary folder for diagnosis.
