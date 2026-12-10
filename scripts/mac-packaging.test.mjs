import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { runInNewContext } from 'node:vm';
import { macArtifactName, macBuildConfig, removeEmptySigningVariables } from './mac-build-config.mjs';
import { assertReleaseStatsIngestToken, prepareDesktopStage, removeDesktopStage, resolveStatsIngestToken } from './desktop-build.mjs';
import { prepareTrackingRuntime, verifyTrackingRuntime } from './prepare-tracking-runtime.mjs';

const require = createRequire(import.meta.url);
const {createUpdateService, checkMacDownload} = require('../desktop/update-service.cjs');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');

test('Mac artifacts cover both CPU families and unsigned builds do not advertise automatic updates', () => {
  const options = macBuildConfig({projectRoot:root,output:'out',version:'1.1.3',electronVersion:'44.7.0',env:{}});
  assert.deepEqual(options.config.mac.target.map(t=>t.arch),[['universal'],['universal']]);
  assert.equal(options.config.mac.identity,'-'); assert.equal(options.config.publish,null);
  assert.equal(options.signed,false); assert.equal(options.notarized,false);
  assert.ok(!('electronDist' in options.config),'Never reuse a Windows Electron runtime in a Mac build');
  assert.equal(macArtifactName('1.1.3'),'Habibi-Cart-1.1.3-mac-universal.dmg');
  assert.throws(()=>macArtifactName('1.1.3','win32'),/Invalid Mac/);
  assert.throws(()=>macArtifactName('../1.1.3'),/release version/);
  assert.throws(()=>macBuildConfig({projectRoot:root,version:'1.1.3',env:{HABIBI_REQUIRE_SIGNING:'1'}}),/Developer ID/);
});

test('universal merge preserves only the known tracking prebuilds and their runtime architecture choice', async () => {
  const { minimatch } = require('minimatch');
  const rule = macBuildConfig({ projectRoot: root, output: 'out', version: '2.9.12', electronVersion: '44.11.3', env: {} }).config.mac.x64ArchFiles;
  const prefix = 'Contents/Resources/tracking-runtime/node_modules/';
  for (const file of [
    'better-sqlite3/prebuilds/darwin-arm64.node',
    'better-sqlite3/prebuilds/darwin-x64.node',
    'impit-darwin-arm64/impit-node.darwin-arm64.node',
    'impit-darwin-x64/impit-node.darwin-x64.node'
  ]) assert.equal(minimatch(prefix + file, rule, { matchBase: true }), true, file);
  for (const file of [
    'Contents/MacOS/Habibi Cart',
    prefix + 'unexpected/addon.node',
    prefix + 'better-sqlite3/prebuilds/linux-x64.node',
    prefix + 'impit-darwin-arm64/impit-node.darwin-x64.node',
    'Contents/Resources/app.asar.unpacked/addon.node'
  ]) assert.equal(minimatch(file, rule, { matchBase: true }), false, file);

  await prepareTrackingRuntime(root);
  const binding = await readFile(path.join(root, 'desktop/tracking-runtime/node_modules/better-sqlite3/lib/binding.js'), 'utf8');
  for (const [arch, cpu] of [['arm64', 0x0100000c], ['x64', 0x01000007]]) {
    const exports = {};
    const fixtureRequire = id => id === 'fs' ? { existsSync: () => true } : id === 'path' ? path.posix : assert.fail(`Unexpected binding import: ${id}`);
    runInNewContext(binding, { exports, require: fixtureRequire, module: {}, __dirname: '/tracking-runtime/node_modules/better-sqlite3/lib', process: { platform: 'darwin', arch } });
    assert.equal(exports.getPrebuildPath(), `/tracking-runtime/node_modules/better-sqlite3/prebuilds/darwin-${arch}.node`);
    const bytes = await readFile(path.join(root, `desktop/tracking-runtime/node_modules/better-sqlite3/prebuilds/darwin-${arch}.node`));
    assert.equal(bytes.readUInt32LE(0), 0xfeedfacf, `${arch} is a Mach-O prebuild`);
    assert.equal(bytes.readUInt32LE(4), cpu, `${arch} retains its correct CPU slice`);
  }
});

test('notarization requires a real identity and only notarized builds receive the release feed', () => {
  const build = env=>macBuildConfig({projectRoot:root,output:'out',version:'1.1.3',electronVersion:'44.7.0',env});
  assert.throws(()=>build({HABIBI_NOTARIZE:'1'}),/Developer ID/);
  assert.equal(build({HABIBI_MAC_IDENTITY:'Developer ID Application: Example'}).config.publish,null);
  const signed = build({HABIBI_MAC_IDENTITY:'Developer ID Application: Example',HABIBI_NOTARIZE:'1'});
  assert.equal(signed.config.mac.hardenedRuntime,true); assert.equal(signed.config.mac.notarize,true);
  assert.equal(signed.config.publish[0].owner,'Habibi-Cart');
  assert.equal(signed.config.publish[0].repo,'habibi_cart_app');
});

test('missing CI secrets are removed instead of interpreted as an empty certificate path', () => {
  const env=removeEmptySigningVariables({CSC_LINK:'',CSC_KEY_PASSWORD:' ',APPLE_ID:'',PATH:'keep',MAC_CSC_LINK:'certificate.p12'});
  assert.deepEqual(env,{PATH:'keep',MAC_CSC_LINK:'certificate.p12'});
});

test('Mac manual updates cannot instantiate or run the Windows installer', async () => {
  let local=0, online=0;
  const options={createLocal:()=>{local++;return 'local';},createOnline:()=>{online++;return 'online';}};
  const mac = createUpdateService({...options,platform:'darwin',online:false});
  assert.match((await mac.check()).message,/Mac DMG/);
  await assert.rejects(mac.install(),/signed Mac release/);
  assert.equal(local,0); assert.equal(online,0);
  assert.equal(createUpdateService({...options,platform:'win32',online:false}),'local');
  assert.equal(createUpdateService({...options,platform:'darwin',online:true}),'online');
});

test('unsigned Mac builds offer the current DMG only when the release is newer', async () => {
  const data = { tag_name: 'v2.5.0', name: 'Habibi Cart v0.1 Beta',
    assets: [{ name: 'Habibi-Cart-2.5.0-mac-universal.dmg' }] };
  const fetchRelease = async url => {
    assert.match(url, /habibi_cart_app\/releases\/latest$/);
    return Response.json(data);
  };
  assert.equal((await checkMacDownload('2.5.0', fetchRelease)).status, 'current');
  const update = await checkMacDownload('2.4.0', fetchRelease);
  assert.equal(update.status, 'manual');
  assert.match(update.message, /v0\.1 Beta/);
  data.name = 'Habibi Cart v2.5 (Beta)';
  assert.match((await checkMacDownload('2.4.0', fetchRelease)).message, /v2\.5 \(Beta\)/);
  data.assets = [];
  assert.equal((await checkMacDownload('2.4.0', fetchRelease)).status, 'current');
});

test('Mac and Windows staging contain only bundled runtimes, dashboard assets and platform files', async () => {
  process.env.HABIBI_SKIP_OBFUSCATION='1'; // layout check only; obfuscation is covered by its own test
  for (const platform of ['darwin','win32']) {
    const {stage,manifest} = await prepareDesktopStage(root,platform);
    try {
      assert.deepEqual((await readdir(stage)).sort(),['desktop','dist','package.json','tracking-runtime']);
      const tracking = path.join(stage, 'tracking-runtime');
      assert.ok((await readFile(path.join(tracking, 'worker.cjs'), 'utf8')).includes('Camoufox'));
      assert.ok((await readFile(path.join(tracking, 'vendor/ORIGIN.json'), 'utf8')).includes('Apache-2.0'));
      assert.ok((await readdir(path.join(tracking, 'node_modules'))).includes('camoufox-js'));
      const { getFileMatchers, copyFiles } = require('app-builder-lib/out/fileMatcher');
      const destination = path.join(stage, 'resource-copy-check');
      const config = macBuildConfig({projectRoot:root,output:'out',version:manifest.version,electronVersion:'44.7.0',env:{}}).config;
      const matchers = getFileMatchers(config, 'extraResources', destination, {
        defaultSrc: stage, customBuildOptions: {}, globalOutDir: destination, macroExpander: value => value
      });
      await copyFiles(matchers);
      await verifyTrackingRuntime(path.join(destination, 'tracking-runtime'));
      const files = await readdir(path.join(stage,'desktop'));
      const expected = ['THIRD-PARTY-NOTICES.txt',platform==='darwin'?'icon.png':'icon.ico','main.cjs','preload.cjs'];
      if (platform === 'win32') expected.push('apply-update.ps1');
      assert.deepEqual(files.sort(), expected.sort());
      const metadata = JSON.parse(await readFile(path.join(stage,'package.json'),'utf8'));
      assert.equal(metadata.version,manifest.version); assert.deepEqual(metadata.dependencies,{});
      assert.equal(metadata.productName, 'Habibi Cart');
      const main = await readFile(path.join(stage,'desktop/main.cjs'),'utf8');
      assert.ok(main.includes('Mac DMG'));
      const helper = gzipSync(await readFile(path.join(root,'desktop/outlook-login-task.py')), { level: 9 }).toString('base64');
      assert.equal(main.includes(helper), true);
      const walmartHelper = gzipSync(await readFile(path.join(root,'desktop/walmart-signup-task.py')), { level: 9 }).toString('base64');
      assert.equal(main.includes(walmartHelper), true);
      const icloudHelper = gzipSync(await readFile(path.join(root,'desktop/icloud-hme-task.py')), { level: 9 }).toString('base64');
      assert.equal(main.includes(icloudHelper), true);
      assert.ok(!(await readdir(path.join(stage,'dist/assets'))).some(file=>file.endsWith('.map')));
    } finally { await removeDesktopStage(stage); }
  }
});

test('official Windows and Mac release packaging requires HABIBI_STATS_INGEST_TOKEN without blocking dev staging', async () => {
  assert.equal(resolveStatsIngestToken({ requireStatsToken: false, env: {} }), '');
  assert.throws(
    () => assertReleaseStatsIngestToken({}),
    /Missing HABIBI_STATS_INGEST_TOKEN for official release packaging/
  );
  assert.throws(
    () => assertReleaseStatsIngestToken({ HABIBI_STATS_INGEST_TOKEN: '   ' }),
    /Missing HABIBI_STATS_INGEST_TOKEN for official release packaging/
  );
  assert.equal(
    assertReleaseStatsIngestToken({ HABIBI_STATS_INGEST_TOKEN: '  example-ingest-token  ' }),
    'example-ingest-token'
  );
  await assert.rejects(
    prepareDesktopStage(root, 'win32', { requireStatsToken: true, env: {} }),
    /Missing HABIBI_STATS_INGEST_TOKEN for official release packaging/
  );
  const [winScript, macScript] = await Promise.all([
    readFile(path.join(root, 'scripts/build-installer.mjs'), 'utf8'),
    readFile(path.join(root, 'scripts/build-mac.mjs'), 'utf8')
  ]);
  assert.match(winScript, /assertReleaseStatsIngestToken\(/);
  assert.match(winScript, /requireStatsToken:\s*true/);
  assert.match(macScript, /assertReleaseStatsIngestToken\(/);
  assert.match(macScript, /requireStatsToken:\s*true/);
});
