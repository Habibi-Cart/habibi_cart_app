import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, writeFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
const execute = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export async function prepareTrackingRuntime(projectRoot = root) {
  const runtime = path.join(projectRoot, 'desktop/tracking-runtime');
  const lockBytes = await readFile(path.join(runtime, 'package-lock.json'));
  const digest = createHash('sha256').update(lockBytes).digest('hex');
  const marker = path.join(runtime, 'node_modules/.habibi-runtime-lock');
  const ready = await readFile(marker, 'utf8').catch(() => '');
  if (ready !== digest || !await stat(path.join(runtime, 'node_modules/camoufox-js/dist/index.js')).catch(() => null)) {
    if (process.platform === 'win32') {
      await execute('powershell.exe', ['-NoProfile', '-Command', '& npm.cmd ci --ignore-scripts --omit=dev --no-audit --no-fund'], { cwd: runtime, windowsHide: true, maxBuffer: 2_000_000 });
    } else await execute('npm', ['ci', '--ignore-scripts', '--omit=dev', '--no-audit', '--no-fund'], { cwd: runtime, maxBuffer: 2_000_000 });
    await writeFile(marker, digest);
  }
  // A universal Mac app needs both N-API slices even when its build host uses only one.
  if (process.platform === 'darwin') {
    const lock = JSON.parse(lockBytes);
    for (const name of ['impit-darwin-x64', 'impit-darwin-arm64']) {
      const info = lock.packages['node_modules/' + name];
      const destination = path.join(runtime, 'node_modules', name);
      if (await stat(path.join(destination, 'package.json')).catch(() => null)) continue;
      if (!info?.resolved?.startsWith('https://registry.npmjs.org/') || !info.integrity?.startsWith('sha512-')) throw new Error('The tracking native dependency is not pinned.');
      const response = await fetch(info.resolved, { signal: AbortSignal.timeout(30000), redirect: 'error' });
      if (!response.ok || Number(response.headers.get('content-length')) > 100_000_000) throw new Error('Could not prepare both Mac tracking runtimes.');
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length > 100_000_000 || 'sha512-' + createHash('sha512').update(bytes).digest('base64') !== info.integrity) throw new Error('The tracking dependency checksum did not match.');
      const archive = path.join(projectRoot, 'build', name + '.tgz');
      await mkdir(path.dirname(archive), { recursive: true }); await writeFile(archive, bytes);
      await mkdir(destination, { recursive: true });
      await execute('tar', ['-xzf', archive, '-C', destination, '--strip-components=1']);
    }
  }
  return runtime;
}
export async function copyTrackingRuntime(projectRoot, destination) {
  const runtime = await prepareTrackingRuntime(projectRoot);
  await cp(runtime, destination, { recursive: true, filter: source => {
    const relative = path.relative(runtime, source).replaceAll('\\', '/');
    return !relative.endsWith('.map') && !relative.endsWith('.ts') && !relative.includes('/.bin') &&
      !/(?:^|\/)(?:test|tests|__tests__|benchmark|docs|\.github)(?:\/|$)/.test(relative) &&
      !relative.endsWith('.habibi-runtime-lock') && !relative.endsWith('package-lock.json');
  } });
}
export async function verifyTrackingRuntime(directory) {
  for (const file of ['worker.cjs', 'vendor/usps.mjs', 'vendor/LICENSE',
    'node_modules/camoufox-js/dist/index.js', 'node_modules/playwright-core/package.json',
    'node_modules/cheerio/package.json', 'node_modules/luxon/package.json',
    'node_modules/impit/package.json', 'node_modules/fetch-cookie/package.json', 'node_modules/tough-cookie/package.json']) {
    if (!(await stat(path.join(directory, file))).isFile()) throw new Error('Missing packaged tracking component: ' + file);
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await prepareTrackingRuntime(); console.log('Tracking runtime dependencies are ready. The browser is downloaded on first use.');
}
