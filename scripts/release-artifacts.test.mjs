import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileHash, verifyMacRelease, verifyRelease } from './verify-release.mjs';
import { installerName, releaseProvider } from './release-config.mjs';

const require = createRequire(import.meta.url);
const asar = require('@electron/asar');
const { dump } = require('js-yaml');

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'habibi-release-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const stage = path.join(root, 'stage');
  const resources = path.join(root, 'win-unpacked/resources');
  await mkdir(path.join(stage, 'desktop'), { recursive: true });
  await mkdir(path.join(stage, 'dist'), { recursive: true });
  await mkdir(path.join(stage, 'dist/assets'), { recursive: true });
  await mkdir(resources, { recursive: true });
  await writeFile(path.join(stage, 'desktop/main.cjs'), 'bundled runtime');
  await writeFile(path.join(stage, 'dist/index.html'), '<html></html>');
  await writeFile(path.join(stage, 'dist/assets/index-1234abcd.js'), 'main();');
  await writeFile(path.join(stage, 'package.json'), JSON.stringify({ version: '1.1.0', main: 'desktop/main.cjs' }));
  const pack = () => asar.createPackage(stage, path.join(resources, 'app.asar'));
  await pack();
  await writeFile(path.join(resources, 'app-update.yml'), dump(releaseProvider));
  const name = installerName('1.1.0');
  const installer = path.join(root, name);
  await writeFile(installer, 'test installer bytes');
  await writeFile(`${installer}.blockmap`, 'blockmap');
  const sha512 = await fileHash(installer);
  await writeFile(path.join(root, 'latest.yml'), dump({ version: '1.1.0', files: [{ url: name, sha512, size: (await readFile(installer)).length }], path: name, sha512 }));
  return { root, stage, resources, installer, pack };
}

test('release verification returns only the installer, blockmap, and manifest for upload', async t => {
  const { root } = await fixture(t);
  await writeFile(path.join(root, 'private-notes.txt'), 'not an upload');
  const release = await verifyRelease(root, '1.1.0');
  assert.deepEqual(release.files.map(file => path.basename(file)), ['Habibi-Cart-Setup-1.1.0.exe', 'Habibi-Cart-Setup-1.1.0.exe.blockmap', 'latest.yml']);
});

test('the dashboard font and its license ship while unrelated font-directory files stay excluded', async t => {
  for (const unexpected of [false, true]) await t.test(unexpected ? 'rejects unrelated files' : 'allows font and license', async subtest => {
    const { root, stage, pack } = await fixture(subtest);
    const fonts = path.join(stage, 'dist/assets/fonts');
    await mkdir(fonts);
    await writeFile(path.join(fonts, 'lexend-latin.woff2'), 'bundled dashboard font');
    await writeFile(path.join(fonts, 'Lexend-OFL.txt'), 'SIL Open Font License');
    if (unexpected) await writeFile(path.join(fonts, 'private-notes.txt'), 'not a release asset');
    await pack();
    if (unexpected) await assert.rejects(verifyRelease(root, '1.1.0'), /Unexpected development file/);
    else await verifyRelease(root, '1.1.0');
  });
});

test('the release rejects readable Python source, including the bundled Outlook helper source', async t => {
  for (const file of ['outlook-login-task.py', 'private-tool.py']) {
    await t.test(file, async subtest => {
      const { root, stage, pack } = await fixture(subtest);
      await writeFile(path.join(stage, 'desktop', file), '# Python helper');
      await pack();
      await assert.rejects(verifyRelease(root, '1.1.0'), /Unexpected development file/);
    });
  }
});

test('Mac verification includes only matching universal artifacts and their release metadata', async t => {
  const { root } = await fixture(t);
  const mac = path.join(root, 'mac');
  await mkdir(mac);
  const artifacts = ['Habibi-Cart-1.1.0-mac-universal.dmg', 'Habibi-Cart-1.1.0-mac-universal.zip'];
  for (const file of artifacts) await writeFile(path.join(mac, file), `${file} bytes`);
  await writeFile(path.join(mac, 'BUILD-INFO.json'), JSON.stringify({
    version: '1.1.0', arch: 'universal', architectures: ['arm64', 'x86_64'], notarized: false
  }));
  await writeFile(path.join(mac, 'INSTALL-MAC.txt'), 'Habibi Cart 1.1.0 for Mac (universal)');
  await writeFile(path.join(mac, 'SHA256SUMS'), (await Promise.all(artifacts.map(async name =>
    `${await fileHash(path.join(mac, name), 'sha256', 'hex')}  ${name}`))).join('\n') + '\n');
  const release = await verifyMacRelease(mac, '1.1.0');
  assert.equal(release.notarized, false);
  assert.deepEqual(release.files.map(file => path.basename(file)), [
    ...artifacts, 'SHA256SUMS', 'BUILD-INFO.json', 'INSTALL-MAC.txt'
  ]);
});

test('Mac verification rejects a damaged checksum or non-universal package', async t => {
  const { root } = await fixture(t);
  const mac = path.join(root, 'mac');
  await mkdir(mac);
  const artifacts = ['Habibi-Cart-1.1.0-mac-universal.dmg', 'Habibi-Cart-1.1.0-mac-universal.zip'];
  for (const file of artifacts) await writeFile(path.join(mac, file), `${file} bytes`);
  await writeFile(path.join(mac, 'BUILD-INFO.json'), JSON.stringify({
    version: '1.1.0', arch: 'universal', architectures: ['arm64', 'x86_64'], notarized: false
  }));
  await writeFile(path.join(mac, 'INSTALL-MAC.txt'), 'Habibi Cart 1.1.0 for Mac (universal)');
  await writeFile(path.join(mac, 'SHA256SUMS'), 'invalid checksum\n');
  await assert.rejects(verifyMacRelease(mac, '1.1.0'), /checksums do not match/);
  await writeFile(path.join(mac, 'SHA256SUMS'), (await Promise.all(artifacts.map(async name =>
    `${await fileHash(path.join(mac, name), 'sha256', 'hex')}  ${name}`))).join('\n') + '\n');
  await writeFile(path.join(mac, 'BUILD-INFO.json'), JSON.stringify({
    version: '1.1.0', arch: 'x64', architectures: ['x86_64'], notarized: false
  }));
  await assert.rejects(verifyMacRelease(mac, '1.1.0'), /both universal Mac architectures/);
});

test('damaged installers and mismatched versions cannot be published', async t => {
  const { root, installer } = await fixture(t);
  await assert.rejects(verifyRelease(root, '1.1.1'));
  await writeFile(installer, 'damaged');
  await assert.rejects(verifyRelease(root, '1.1.0'), /do not match/);
});

test('a private or different update destination cannot be published', async t => {
  const { root, resources } = await fixture(t);
  await writeFile(path.join(resources, 'app-update.yml'), dump({ ...releaseProvider, repo: 'habibi_j1gs' }));
  await assert.rejects(verifyRelease(root, '1.1.0'), /must point at/);
});

test('source folders and source maps inside the actual ASAR archive are rejected', async t => {
  for (const file of ['src/private.ts', 'dist/assets/app.js.map', 'dist/assets/private.ts', 'dist/assets/private-config.json', '.env', '.git/config']) {
    await t.test(file, async subtest => {
      const { root, stage, pack } = await fixture(subtest);
      await mkdir(path.dirname(path.join(stage, file)), { recursive: true });
      await writeFile(path.join(stage, file), 'development content');
      await pack();
      await assert.rejects(verifyRelease(root, '1.1.0'), /Unexpected development file/);
    });
  }
});

test('inline source maps and credential material in runtime bundles are rejected', async t => {
  const { root, stage, pack } = await fixture(t);
  const runtime = path.join(stage, 'desktop/main.cjs');
  await writeFile(runtime, 'main();\n//# sourceMappingURL=data:application/json;base64,e30=');
  await pack();
  await assert.rejects(verifyRelease(root, '1.1.0'), /Source map reference/);
  await writeFile(runtime, ['const token = "ghp', '_', 'A'.repeat(36), '";'].join(''));
  await pack();
  await assert.rejects(verifyRelease(root, '1.1.0'), /Possible credential/);
});

test('public releases carry only the installers and the Windows update manifest', async () => {
  const { publicReleaseFiles } = await import('./release-config.mjs');
  const files = ['/r/Habibi-Cart-Setup-2.1.0.exe', '/r/Habibi-Cart-Setup-2.1.0.exe.blockmap', '/r/latest.yml', '/m/Habibi-Cart-2.1.0-mac-universal.dmg',
    '/m/Habibi-Cart-2.1.0-mac-universal.zip', '/m/SHA256SUMS', '/m/BUILD-INFO.json', '/m/INSTALL-MAC.txt'];
  assert.deepEqual(publicReleaseFiles(files), ['/r/Habibi-Cart-Setup-2.1.0.exe', '/r/latest.yml', '/m/Habibi-Cart-2.1.0-mac-universal.dmg']);
  assert.deepEqual(publicReleaseFiles([String.raw`C:\release\latest.yml`, String.raw`C:\release\latest-mac.yml`]), [String.raw`C:\release\latest.yml`]);
});

test('the Windows installer always migrates legacy shortcuts to the current build', async () => {
  const [builder, include] = await Promise.all([
    readFile(new URL('./build-installer.mjs', import.meta.url), 'utf8'),
    readFile(new URL('../desktop/installer.nsh', import.meta.url), 'utf8')
  ]);
  assert.match(builder, /include:\s*path\.join\(projectRoot, 'desktop\/installer\.nsh'\)/);
  assert.match(builder, /createDesktopShortcut:\s*'always'/);
  assert.match(include, /!macro customInstall/);
  assert.match(include, /\$DESKTOP\\\$\{SHORTCUT_NAME\}\.lnk/);
  assert.match(include, /\$SMPROGRAMS\\\$\{SHORTCUT_NAME\}\.lnk/);
  assert.equal((include.match(/\$INSTDIR\\\$\{APP_EXECUTABLE_FILENAME\}/g) || []).length >= 4, true);
  assert.equal((include.match(/WinShell::SetLnkAUMI/g) || []).length, 2);
});
