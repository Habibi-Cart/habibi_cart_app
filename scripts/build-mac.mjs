import builder from 'electron-builder';
import { execFile } from 'node:child_process';
import { readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { assertReleaseStatsIngestToken, prepareDesktopStage, removeDesktopStage } from './desktop-build.mjs';
import { macArtifactName, macBuildConfig, removeEmptySigningVariables } from './mac-build-config.mjs';
import { fileHash, verifyPackagedApp } from './verify-release.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const arch = args.find(arg => arg.startsWith('--arch='))?.slice(7) || 'universal';
if (args.some(arg => arg !== '--validate' && !/^--arch=(universal|arm64|x64)$/.test(arg))) throw new Error('Usage: npm run desktop:mac -- [--arch=universal|arm64|x64]');
const manifest = JSON.parse(await readFile(path.join(root,'package.json'),'utf8'));
const electron = JSON.parse(await readFile(path.join(root,'node_modules/electron/package.json'),'utf8'));
const output = path.join(root,'release/mac');
removeEmptySigningVariables(process.env);
const options = macBuildConfig({ projectRoot:root, output, version:manifest.version, electronVersion:electron.version, arch });

if (args.includes('--validate')) {
  console.log(JSON.stringify({ arch, developerIdSigned:options.signed, notarized:options.notarized, files:['dmg','zip'].map(ext=>macArtifactName(manifest.version,arch,ext)) },null,2));
} else {
  if (process.platform !== 'darwin') throw new Error('DMG creation requires macOS. Run this command on a Mac, or use the macOS package workflow in the private GitHub source repository.');
  assertReleaseStatsIngestToken();
  const exec = promisify(execFile);
  const {stage} = await prepareDesktopStage(root,'darwin',{ requireStatsToken: true });
  try {
    await builder.build({ projectDir:stage, publish:'never', targets:builder.Platform.MAC.createTarget(['dmg','zip'],builder.Arch[arch]), config:options.config });
    const appFolder = arch === 'x64' ? 'mac' : `mac-${arch}`;
    const app = path.join(output,appFolder,'Habibi Cart.app');
    await verifyPackagedApp(path.join(app,'Contents/Resources/app.asar'),manifest.version);
    await exec('codesign',['--verify','--deep','--strict',app]);
    const slices = (await exec('lipo',['-archs',path.join(app,'Contents/MacOS/Habibi Cart')])).stdout.trim().split(/\s+/);
    if (arch === 'universal' ? !['arm64','x86_64'].every(v=>slices.includes(v)) : !slices.includes(arch === 'x64' ? 'x86_64' : arch)) throw new Error('The Mac app does not contain the requested CPU architectures.');
    const files = ['dmg','zip'].map(ext=>path.join(output,macArtifactName(manifest.version,arch,ext)));
    for (const file of files) if (!(await stat(file)).size) throw new Error(`Empty Mac artifact: ${file}`);
    await exec('hdiutil',['verify',files[0]]);
    await writeFile(path.join(output,'SHA256SUMS'),(await Promise.all(files.map(async file=>`${await fileHash(file,'sha256','hex')}  ${path.basename(file)}`))).join('\n')+'\n');
    await writeFile(path.join(output,'BUILD-INFO.json'),JSON.stringify({ version:manifest.version,arch,architectures:slices,developerIdSigned:options.signed,notarized:options.notarized,commit:process.env.GITHUB_SHA || null },null,2)+'\n');
    await writeFile(path.join(output,'INSTALL-MAC.txt'),`Habibi Cart ${manifest.version} for Mac (${arch})\n\nOpen the DMG and drag Habibi Cart into Applications, then eject the disk image.\n${options.notarized ? 'This build is signed and notarized.\n' : 'This build is not Apple-notarized. macOS may require approval in System Settings > Privacy & Security after the first attempt to open it.\n'}\nProfiles are stored in ~/Library/Application Support/Build-A-Habibi.\nTo move profiles from Windows, restore a JSON backup in Settings. Encrypted card values are tied to the original computer/account; enter those again in Card Vault.\n`);
    files.forEach(file=>console.log(`Mac download: ${file}`));
    console.log('Verified app contents, CPU architectures, code signature and disk image. Nothing was published.');
  } finally {
    await removeDesktopStage(stage);
  }
}
