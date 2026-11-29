import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { claimReleaseOutput, inventoryDirectory } from './release-output.mjs';

async function fixture(operation) {
  const directory = await mkdtemp(path.join(tmpdir(), 'habibi-candidate-test-'));
  try { const root = path.join(directory, 'project'); await mkdir(root); await operation(root, directory); }
  finally { const resolved = await realpath(directory); assert.equal(path.dirname(resolved), await realpath(tmpdir())); assert.ok(path.basename(resolved).startsWith('habibi-candidate-test-')); await rm(resolved, { recursive: true, force: true }); }
}

test('candidate claims a fresh path and cannot overwrite it or the old installer', async () => fixture(async root => {
  await mkdir(path.join(root, 'release/installer'), { recursive: true });
  const old = path.join(root, 'release/installer/old.exe'); await writeFile(old, 'fictional protected artifact');
  const before = await inventoryDirectory(path.join(root, 'release/installer'));
  const candidate = await claimReleaseOutput(root, ['--out', 'release/candidates/fictional']); assert.equal(candidate.isolated, true);
  await assert.rejects(claimReleaseOutput(root, ['--out', 'release/candidates/fictional']), { code: 'EEXIST' });
  await assert.rejects(claimReleaseOutput(root, ['--out', 'release/installer']), { code: 'EEXIST' });
  assert.deepEqual(await inventoryDirectory(path.join(root, 'release/installer')), before); assert.equal(await readFile(old, 'utf8'), 'fictional protected artifact');
}));

test('default packaging destination remains unchanged', async () => fixture(async root => {
  assert.deepEqual(await claimReleaseOutput(root, []), { output: path.join(root, 'release/installer'), isolated: false });
}));

test('candidate rejects project root, parent paths and malformed output arguments', async () => fixture(async root => {
  for (const args of [['--out', '.'], ['--out', '../outside'], ['--out'], ['unknown', 'release/candidate']]) await assert.rejects(claimReleaseOutput(root, args));
}));

test('candidate rejects a junction escape without writing into its target', async () => fixture(async (root, directory) => {
  const outside = path.join(directory, 'outside'); await mkdir(outside); await writeFile(path.join(outside, 'sentinel'), 'fictional');
  await symlink(outside, path.join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  const before = await inventoryDirectory(outside); await assert.rejects(claimReleaseOutput(root, ['--out', 'linked/new-parent/candidate']), /outside/);
  assert.deepEqual(await inventoryDirectory(outside), before);
}));
