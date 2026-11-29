import { readdir } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const files = (await readdir(new URL('./', import.meta.url)))
  .filter(name => /\.test\.(?:ts|cjs|mjs)$/.test(name) || name === 'test-engine.ts')
  .sort()
  .map(name => `scripts/${name}`);
if (!files.length) throw new Error('No automated tests were found.');
console.log(`Running all ${files.length} test files, including desktop and reporting checks.`);
const child = spawn(process.execPath, ['--import', 'tsx', '--test', ...files], {
  cwd: root,
  env: process.env,
  stdio: 'inherit',
  windowsHide: true,
});
child.once('error', error => { console.error(error); process.exitCode = 1; });
child.once('exit', (code, signal) => { process.exitCode = signal ? 1 : code ?? 1; });
