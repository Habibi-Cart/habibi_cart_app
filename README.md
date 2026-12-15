# Habibi Cart

A Windows and macOS desktop profile builder with light and dark themes, profile groups, batch generation, address tools, an encrypted card vault, CSV templates, import/export, and saved-information libraries.

The Profiles workspace supports Compact and Detailed views, customizable columns, double-click quick editing, reviewed shipping-name variations, profile notes, and reviewed billing-warning corrections.

## Windows and Mac 2.9.12

The redesigned dashboard brings confirmed orders, cancellations, retention, order progress, most-ordered products and upcoming deliveries into one view. Compact date controls, readable product titles and smaller delivery addresses keep it usable across window sizes. Settings includes remembered Compact, Default and Comfortable sizing for the whole desktop app.

Checkout recaps use the original Habibi Cart logo and matching light/dark warehouse banners. Products sort by quantity, with one full-width card, two or three equal cards, or a featured top item beside a ranked list for four to six products. Larger selections have six products per page. Retailer logos, centered ranks and Items totals stay consistent. Preview, Save Image and Copy Image use the same PNG, including the selected page, date range, display name and privacy choice.

Orders combines retailer email and Discord evidence, keeps Status and actions pinned beside resizable columns and details, and scans emails and shipments together. Recipient emails can be copied or opened in the matching inbox, and saved cards can be assigned independently of profiles. Manual item prices take priority over receipt prices and order totals; shipping-status changes and older Pokémon Center identity repairs preserve those edits.

Email reading hides image/link clutter while retaining original text on request. Email sorting, filters and independent scroll positions are remembered. IMAP bridge settings have a tabbed layout with Start/Stop always accessible, and newly connected inboxes join automatically without restarting the bridge. Scan preferences and delivery refresh timing live in Settings & Backup. Assisted Outlook sign-in tasks remain a Windows-specific feature.

Profiles support multiple saved cards per address, deferred card assignment, shift-click selection and reviewed completion. Filtered bulk actions affect matching selected rows, with tested Undo and storage-failure recovery. Shared report calculations, quieter polling, cached profile checks and fewer redundant writes improve responsiveness. This release also removes unused code and updates the desktop runtime.

## Development

Use Node.js 22.12 or newer.

```powershell
git clone https://github.com/Habibi-Cart/habibi_cart_app.git
cd habibi_j1gs
npm install
npm run dev
```

The browser preview runs at http://localhost:3000. Use `npm.cmd` and `npx.cmd` in PowerShell if the local execution policy blocks the `.ps1` wrappers.

## Windows desktop app

Download the Windows setup from the [Habibi Cart downloads page](https://habibicart.net/download).

```powershell
npm run desktop:install
```

Packaging creates `release/Habibi Cart-win32-x64/Habibi Cart.exe` and installing creates desktop and Start-menu shortcuts. See [DESKTOP.md](docs/DESKTOP.md) for setup and [DESKTOP-UPDATES.md](docs/DESKTOP-UPDATES.md) for updates. To build the downloadable setup executable and publish online updates, see [RELEASING.md](docs/RELEASING.md).

Existing profiles, settings, and encrypted cards continue using `%APPDATA%/Build-A-Habibi`. Habibi Cart accepts backups from Habibi J1Gs and Build-A-Habibi.

## Mac desktop app

Download a Mac universal DMG from the [Habibi Cart downloads page](https://habibicart.net/download). The universal build supports Apple Silicon and Intel. Open the DMG and drag the app into Applications. Download and install a newer DMG when a release is available. Unsigned builds may require approval on first launch.

On a Mac, run `npm run desktop:mac` to build a universal `.dmg`. Private GitHub macOS builds are also supported. See [MACOS.md](docs/MACOS.md) for installation, build artifacts, signing, and transferring Windows profiles.

## Profile generation

Groups opens your group cards, with your profile groups listed directly underneath it in the sidebar. Open a group and select **+ New Profile**, select a generation method, then press **Continue**. Selecting a method stays on the opening screen, which has no quantity field.

**Random Generate** asks for a quantity from 1-50 on the next screen. Generate opens a confirmation that all personal and address details will be random synthetic test data. Proceed creates and immediately adds the entire batch to the chosen group; Back returns to the quantity. Random generation has no Settings Review or draft-preview screen and never uses saved personal or payment information.

**Smart Jig / Customized Generation** keeps emails, names, shipping, payment and billing in one configuration. Review Settings uses a compact two-column summary with Edit links to every section; Generate Profiles opens editable drafts. Draft details start collapsed. Expanding a draft highlights its border and opens contacts, shipping, payment references and billing for editing. You can discard drafts, select/deselect all, keep results and regenerate individual synthetic fields before Save Selected or Save All. Saved profile names continue as `{GroupName}{Number}` without overwriting existing names.

Pasted emails determine quantity and are checked for syntax, duplicates and existing library conflicts. Random emails use the reserved `example.invalid` domain and generated phone numbers use the fictional 555-0100 through 555-0199 range. Generated addresses are synthetic test data and have not been verified for delivery.

Smart names match in both directions: Danny finds Daniel, and Patricia finds Patty. Curated priorities and spellings supplement an Apache-licensed dataset with 2,827 relationships across 2,252 names from [carltonnorthern/nicknames](https://github.com/carltonnorthern/nicknames). Same-initial expansion is optional; gender preferences and distinct batch surnames remain enforced. Insufficient options produce a capacity error. Source attribution, revision and license are in `src/data/nicknames` and distributed under `third-party/nicknames`.

Custom shipping detects houses and existing units on either address line. Standard houses have 12 choices: Unit/Room A-C and Floor/Level 1-3, mixed with Street/St or other full/abbreviated suffixes. A saved secondary choice stays used across groups and suffix changes. Apartments retain their actual identifier and building context; Apartment 932 on Main Street has 12 standard notation/layout formats. These are unverified address variations.

When standard choices run out, the wizard shows requested, available and remaining counts. Review the available standard drafts, go back, or explicitly confirm advanced jigging. Advanced house bands progress through D-F/4-6, G-I/7-9 and onward; generated hash identifiers, compact streets and XYZ prefixes are advanced only. The warning explains possible rejection or failed delivery. Advanced drafts are marked **Advanced · Unverified** and can be removed individually or with **Remove all advanced**. Nothing is saved until Save Selected or Save All. Duplicate edits are rejected at commit and CSV/JSON export; raw address choices and export schemas are preserved. See [ADDRESS-GENERATION.md](ADDRESS-GENERATION.md) for the precise ranges and limits. US states use two-letter choices, and US/Canadian phones format as `(973) 234-5678`.

The wizard's saved-payment dropdown lists Card Vault entries and says **No cards saved** when empty. Add Payment toggles off when clicked again or when another choice is selected. Saving a reference selects it automatically; real cards prefill the cardholder name on the actual billing form. The payment-use selector and authorization checkbox have been removed from the wizard.

The Card Vault retains existing encrypted card numbers and supports safe last-four references. CVVs are no longer collected, encrypted, imported into profiles, saved in backups or exported. Existing export columns and order remain intact, with blank CVV values. The wizard adds safe metadata references; provider-hosted card tokenization requires a payment-provider/backend connection, which this project does not currently configure. Real methods require accurate cardholder/billing details.

Storage version 2 keeps the existing storage key and group/profile IDs, repairs missing group references, enforces at least one group and removes legacy authentication codes from active records and recovery snapshots. Renaming groups preserves existing profile names.

## Validation

```powershell
npm run lint
npm run build
npm run test:all
npm run test:workflow
npm run test:cards
node scripts/profile-refinements-smoke.mjs
node scripts/profile-refinements-smoke.mjs --desktop
node scripts/phase-3a1-regression.mjs browser
node scripts/phase-3a1-regression.mjs desktop
```

The current UI suites use local Vite and Chrome or the production renderer in Electron. They cover the Profiles views, notes, quick edits, warning review, and earlier address, billing, card, generation, ZIP, duplicate, persistence and large-group workflows. The refined Profiles suite accepts `HABIBI_TEST_EXE` with `--desktop` to exercise a packaged Windows executable in isolated temporary data. Generated `PHASE_*` evidence and logs are excluded from Git and may be deleted after review.

The desktop workflow command runs the built renderer using the local Electron runtime, an isolated temporary library and a full application restart. It does not replace the installed application or use your live library. Generated builds, dependencies, logs, environment files and local database files remain excluded from Git. `.env.example` contains placeholders only.

