import { randomBytes } from 'node:crypto';
import updater from '../desktop/updater.cjs';
import { packager } from '@electron/packager';
import { cp, mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareDesktopStage, removeDesktopStage } from './desktop-build.mjs';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const releaseRoot = path.join(projectRoot, 'release');
const buildId = randomBytes(16).toString('hex');
const { stage, manifest, electron } = await prepareDesktopStage(projectRoot, 'win32');

try {
  await writeFile(path.join(stage, 'build-info.json'), JSON.stringify({ version: manifest.version, buildId }));
  await mkdir(releaseRoot, { recursive: true });

  const outputs = await packager({
    dir: stage,
    out: releaseRoot,
    name: 'Habibi Cart',
    executableName: 'Habibi Cart',
    platform: 'win32',
    arch: 'x64',
    electronVersion: electron.version,
    appVersion: manifest.version,
    icon: path.join(projectRoot, 'desktop/icon.ico'),
    asar: true,
    ignore: [/^\/tracking-runtime(?:\/|$)/],
    prune: false,
    overwrite: true,
    win32metadata: {
      CompanyName: 'Habibi Cart',
      FileDescription: 'Habibi Cart Desktop Dashboard',
      ProductName: 'Habibi Cart',
      InternalName: 'Habibi Cart'
    }
  });
  for (const output of outputs) {
    await cp(path.join(stage, 'tracking-runtime'), path.join(output, 'resources/tracking-runtime'), { recursive: true });
    const [asarSha256, exeSha256] = await Promise.all([
      updater.hashFile(path.join(output, 'resources/app.asar')),
      updater.hashFile(path.join(output, 'Habibi Cart.exe'))
    ]);
    await writeFile(path.join(output, 'resources/build-info.json'), JSON.stringify({ version: manifest.version, buildId }));
    await writeFile(path.join(output, 'resources/update-config.json'), JSON.stringify({ releaseDirectory: releaseRoot }, null, 2));
    const pendingManifest = path.join(releaseRoot, 'latest.pending.json');
    await writeFile(pendingManifest, JSON.stringify({ schema: 1, version: manifest.version, buildId, asarSha256, exeSha256 }, null, 2));
    await rename(pendingManifest, path.join(releaseRoot, 'latest.json'));
    console.log(`Desktop app: ${path.join(output, 'Habibi Cart.exe')}`);
  }
} finally {
  await removeDesktopStage(stage);
}
