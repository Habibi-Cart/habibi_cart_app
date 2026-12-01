import builder from 'electron-builder';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { installerName, releaseProvider } from './release-config.mjs';
import { verifyRelease } from './verify-release.mjs';
import { assertReleaseStatsIngestToken, prepareDesktopStage, removeDesktopStage } from './desktop-build.mjs';
import { claimReleaseOutput, fileSha256, inventoryDirectory } from './release-output.mjs';
import { writeFile } from 'node:fs/promises';
import { verifyTrackingRuntime } from './prepare-tracking-runtime.mjs';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
assertReleaseStatsIngestToken();
const { output, isolated } = await claimReleaseOutput(projectRoot, process.argv.slice(2));
const { stage, manifest, electron } = await prepareDesktopStage(projectRoot, 'win32', { requireStatsToken: true });
try {
  if (isolated) await writeFile(path.join(output, 'build-provenance.json'), JSON.stringify({
    version: manifest.version, electronVersion: electron.version, createdAt: new Date().toISOString(),
    obfuscation: process.env.HABIBI_SKIP_OBFUSCATION !== '1',
    packagingScripts: await Promise.all(['build-installer.mjs', 'desktop-build.mjs', 'obfuscate-renderer.mjs', 'release-output.mjs'].map(async name => ({ path: `scripts/${name}`, sha256: await fileSha256(path.join(projectRoot, 'scripts', name)) }))),
    sourceRenderer: await inventoryDirectory(path.join(projectRoot, 'dist')),
    stagedFiles: await inventoryDirectory(stage)
  }, null, 2));
  await builder.build({
    projectDir: stage,
    targets: builder.Platform.WINDOWS.createTarget('nsis', builder.Arch.x64),
    publish: 'never',
    config: {
      appId: 'com.habibij1gs.desktop',
      productName: 'Habibi Cart',
      executableName: 'Habibi Cart',
      electronVersion: electron.version,
      electronDist: path.join(projectRoot, 'node_modules/electron/dist'),
      directories: { output, buildResources: path.join(projectRoot, 'desktop') },
      files: ['dist/**/*', 'desktop/main.cjs', 'desktop/preload.cjs', 'desktop/icon.ico', 'desktop/THIRD-PARTY-NOTICES.txt', 'package.json', '!**/node_modules/**'],
      asar: true,
      extraResources: [
        { from: 'tracking-runtime', to: 'tracking-runtime', filter: ['**/*'] },
        // electron-builder skips a node_modules directory at a copy root.
        { from: 'tracking-runtime/node_modules', to: 'tracking-runtime/node_modules', filter: ['**/*'] }
      ],
      npmRebuild: false,
      forceCodeSigning: process.env.HABIBI_REQUIRE_SIGNING === '1',
      artifactName: installerName(manifest.version),
      publish: [releaseProvider],
      win: { target: ['nsis'], icon: path.join(projectRoot, 'desktop/icon.ico') },
      nsis: {
        guid: '49a6d1dd-8059-4a19-8379-e8a28b13aa42',
        include: path.join(projectRoot, 'desktop/installer.nsh'),
        oneClick: true,
        perMachine: false,
        allowElevation: false,
        createDesktopShortcut: 'always',
        createStartMenuShortcut: true,
        shortcutName: 'Habibi Cart',
        deleteAppDataOnUninstall: false,
        packElevateHelper: true
      }
    }
  });
  await verifyTrackingRuntime(path.join(output, 'win-unpacked/resources/tracking-runtime'));
  const release = await verifyRelease(output, manifest.version);
  console.log(`Installer ready: ${release.files[0]}`);
  console.log('Nothing has been uploaded. Use npm run desktop:publish to publish this version.');
} finally {
  await removeDesktopStage(stage);
}
