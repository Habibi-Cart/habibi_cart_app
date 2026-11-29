import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, readdir, readlink, realpath } from 'node:fs/promises';
import path from 'node:path';

const inside = (root, target) => { const relative = path.relative(root, target); return relative !== '' && !relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative); };

/** Existing default builds retain their path. Explicit candidates must claim a fresh workspace directory. */
export async function claimReleaseOutput(projectRoot, args) {
  if (!args.length) return { output: path.join(projectRoot, 'release/installer'), isolated: false };
  if (args.length !== 2 || args[0] !== '--out' || !args[1]) throw new Error('Usage: build-installer.mjs [--out <new workspace directory>]');
  const root = await realpath(projectRoot), output = path.resolve(projectRoot, args[1]);
  if (!inside(path.resolve(projectRoot), output)) throw new Error('Candidate output must be inside the existing project.');
  let ancestor = path.dirname(output);
  while (true) {
    try { await lstat(ancestor); break; }
    catch (error) { if (error.code !== 'ENOENT') throw error; ancestor = path.dirname(ancestor); }
  }
  const resolvedAncestor = await realpath(ancestor);
  if (resolvedAncestor !== root && !inside(root, resolvedAncestor)) throw new Error('Candidate output traverses a link outside the project.');
  await mkdir(path.dirname(output), { recursive: true });
  const parent = await realpath(path.dirname(output));
  if (parent !== root && !inside(root, parent)) throw new Error('Candidate parent is outside the project.');
  // Exclusive directory creation: never clear, reuse or overwrite an existing release.
  await mkdir(output);
  return { output, isolated: true };
}

export async function fileSha256(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

/** Read-only inventory; directory links are recorded without following them into other data. */
export async function inventoryDirectory(root) {
  const entries = [];
  async function visit(directory) {
    for (const item of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const file = path.join(directory, item.name), relative = path.relative(root, file).replaceAll('\\', '/');
      if (item.isSymbolicLink()) entries.push({ path: relative, type: 'link', target: await readlink(file) });
      else if (item.isDirectory()) await visit(file);
      else if (item.isFile()) { const info = await lstat(file); entries.push({ path: relative, bytes: info.size, sha256: await fileSha256(file) }); }
    }
  }
  await visit(root); return entries;
}
