import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { verifyRelease } from './verify-release.mjs';
import { fileSha256, inventoryDirectory } from './release-output.mjs';

const root = process.cwd(), baseline = JSON.parse(await readFile('PHASE_1O_BASELINE.json', 'utf8'));
const output = path.resolve(root, process.argv[2] || baseline.candidateRoot);
const candidateRoot = path.relative(root, output).replaceAll('\\', '/');
assert.ok(candidateRoot && !candidateRoot.startsWith('../') && !path.isAbsolute(candidateRoot), 'Candidate verification must remain inside the project');
const provenance = JSON.parse(await readFile(path.join(output, 'build-provenance.json'), 'utf8'));
assert.equal(provenance.version, baseline.version);
const verified = await verifyRelease(output, baseline.version);
const asar = createRequire(import.meta.url)('@electron/asar');
const archive = path.join(output, 'win-unpacked/resources/app.asar');
const manifest = JSON.parse(asar.extractFile(archive, 'package.json').toString());
assert.equal(manifest.version, baseline.version); assert.equal(manifest.main, 'desktop/main.cjs');
const currentRenderer = await inventoryDirectory(path.join(root, 'dist'));
assert.deepEqual(currentRenderer, provenance.sourceRenderer, 'renderer inputs must still be the exact current production build');
const packaged = [];
for (const expected of provenance.stagedFiles.filter(f => f.path.startsWith('dist/') || f.path.startsWith('desktop/'))) {
  const content = asar.extractFile(archive, path.normalize(expected.path));
  const hash = createHash('sha256').update(content).digest('hex');
  assert.equal(hash, expected.sha256, `Packaged content differs from its staged build: ${expected.path}`);
  assert.equal(content.length, expected.bytes); packaged.push({ path: expected.path, bytes: content.length, sha256: hash });
}
const packagedDist = asar.listPackage(archive).map(p => p.replaceAll('\\', '/').replace(/^\//, '')).filter(p => p.startsWith('dist/') && !asar.statFile(archive, path.normalize(p)).files);
assert.deepEqual(packagedDist.sort(), provenance.sourceRenderer.map(f => 'dist/' + f.path).sort(), 'all current split renderer assets, and no stale ones, must ship');
const protectedFiles = [];
for (const directory of ['src', 'desktop']) for (const entry of await inventoryDirectory(path.join(root, directory))) protectedFiles.push({ ...entry, path: directory + '/' + entry.path });
for (const file of ['package-lock.json', 'vite.config.ts', 'tsconfig.json', 'index.html']) protectedFiles.push({ path: file, sha256: await fileSha256(file) });
assert.deepEqual(protectedFiles, baseline.protectedFiles, 'Phase 1O must not change protected application/configuration files');
const existingRelease = [];
for (const old of baseline.existingRelease) {
  const file = path.join(root, 'release', old.path);
  if (old.type === 'link') { const { readlink } = await import('node:fs/promises'); assert.equal(await readlink(file), old.target); }
  else assert.equal(await fileSha256(file), old.sha256, `Existing release changed: ${old.path}`);
  existingRelease.push(old.path);
}
const result = { checkedAt: new Date().toISOString(), version: manifest.version, candidateRoot, obfuscation: provenance.obfuscation, sourceGitHead: baseline.gitHead, dirtyWorktree: baseline.dirtyWorktree,
  protectedDigest: baseline.protectedDigest, protectedFilesUnchanged: protectedFiles.length, existingReleaseFilesUnchanged: existingRelease.length,
  currentRendererFiles: currentRenderer.length, stagedPackagedFilesVerified: packaged.length, rendererInputs: provenance.sourceRenderer, packaged,
  artifacts: await Promise.all([...verified.files, archive, path.join(output, 'win-unpacked/Habibi Cart.exe')].map(async file => ({ path: path.relative(root, file).replaceAll('\\', '/'), sha256: await fileSha256(file) }))) };
await writeFile('PHASE_1O_VERIFICATION.json', JSON.stringify(result, null, 2));
await writeFile(path.join(output, 'RELEASE-CANDIDATE.json'), JSON.stringify(result, null, 2));
console.log(JSON.stringify({ version: result.version, currentRendererFiles: result.currentRendererFiles, stagedPackagedFilesVerified: result.stagedPackagedFilesVerified, protectedFilesUnchanged: result.protectedFilesUnchanged, existingReleaseFilesUnchanged: result.existingReleaseFilesUnchanged, obfuscation: result.obfuscation }));
