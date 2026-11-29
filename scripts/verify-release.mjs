import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, stat, lstat } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { installerName, releaseProvider, releaseRepository } from './release-config.mjs';

const require = createRequire(import.meta.url);
const { load } = require('js-yaml');
const asar = require('@electron/asar');

export async function fileHash(file, algorithm = 'sha512', encoding = 'base64') {
  const hash = createHash(algorithm);
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest(encoding);
}

export async function verifyRelease(directory, version) {
  const name = installerName(version);
  const files = [name, `${name}.blockmap`, 'latest.yml'].map(file => path.resolve(directory, file));
  for (const file of files) {
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink() || info.size === 0) throw new Error(`Missing or invalid release file: ${path.basename(file)}`);
  }
  const metadata = load(await readFile(files[2], 'utf8'));
  const installer = metadata?.files?.find(file => file.url === name);
  if (metadata?.version !== version || metadata.path !== name || metadata.files.length !== 1 || !installer ||
      installer.size !== (await stat(files[0])).size || installer.sha512 !== await fileHash(files[0]) ||
      metadata.sha512 !== installer.sha512) {
    throw new Error('The installer and update information do not match. Build the installer again.');
  }
  const resources = path.join(directory, 'win-unpacked/resources');
  const feed = load(await readFile(path.join(resources, 'app-update.yml'), 'utf8'));
  if (feed.provider !== 'github' || feed.owner !== releaseProvider.owner || feed.repo !== releaseProvider.repo || feed.private) {
    throw new Error(`The installed updater must point at ${releaseRepository}.`);
  }
  await verifyPackagedApp(path.join(resources, 'app.asar'), version);
  return { version, repository: releaseRepository, files };
}

export async function verifyMacRelease(directory, version) {
  const prefix = `Habibi-Cart-${version}-mac-universal`;
  const artifacts = [`${prefix}.dmg`, `${prefix}.zip`];
  const files = [...artifacts, 'SHA256SUMS', 'BUILD-INFO.json', 'INSTALL-MAC.txt']
    .map(file => path.resolve(directory, file));
  for (const file of files) {
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink() || info.size === 0) {
      throw new Error(`Missing or invalid Mac release file: ${path.basename(file)}. Build the Mac package for ${version} first.`);
    }
  }
  const build = JSON.parse(await readFile(path.join(directory, 'BUILD-INFO.json'), 'utf8'));
  if (!build || typeof build !== 'object' || build.version !== version || build.arch !== 'universal' ||
      !['arm64', 'x86_64'].every(arch => build.architectures?.includes(arch)) ||
      typeof build.notarized !== 'boolean') {
    throw new Error('The Mac build information must describe this version and include both universal Mac architectures.');
  }
  const checksums = (await readFile(path.join(directory, 'SHA256SUMS'), 'utf8')).trim().split(/\r?\n/);
  const expected = await Promise.all(artifacts.map(async name =>
    `${await fileHash(path.join(directory, name), 'sha256', 'hex')}  ${name}`));
  if (JSON.stringify(checksums) !== JSON.stringify(expected)) {
    throw new Error('The Mac artifact checksums do not match. Build the Mac package again.');
  }
  const instructions = await readFile(path.join(directory, 'INSTALL-MAC.txt'), 'utf8');
  if (!instructions.startsWith(`Habibi Cart ${version} for Mac (universal)`)) {
    throw new Error('The Mac installation instructions do not match this release version.');
  }
  return { version, notarized: build.notarized, files };
}

export async function verifyPackagedApp(archive, version) {
  const entries = asar.listPackage(archive).map(entry => entry.replaceAll('\\', '/').replace(/^\//, ''));
  const allowedPaths = new Set([
    'package.json', 'desktop', 'desktop/main.cjs', 'desktop/preload.cjs', 'desktop/icon.ico',
    'desktop/icon.png', 'desktop/THIRD-PARTY-NOTICES.txt', 'dist', 'dist/index.html', 'dist/assets',
    'dist/assets/theme-init.js', 'dist/assets/dashboard-icon.png', 'dist/assets/dashboard-icon.ico',
    'dist/assets/dashboard', 'dist/assets/retailers', 'dist/third-party', 'dist/third-party/nicknames',
    'dist/assets/fonts', 'dist/assets/fonts/lexend-latin.woff2', 'dist/assets/fonts/Lexend-OFL.txt',
    'dist/third-party/zip-codes', 'dist/third-party/zip-codes/NOTICE.txt',
    'dist/third-party/nicknames/NOTICE.md', 'dist/third-party/nicknames/LICENSE.txt'
  ]);
  const compiledAsset = /^dist\/assets\/[\w-]+-[\w-]{8}\.(?:js|css|woff2)$/;
  const imageAsset = /^dist\/assets\/(?:dashboard|retailers)\/[\w-]+\.(?:png|jpg|ico|svg|webp)$/;
  const credential = /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----\s+[A-Za-z0-9+/=\s]{32,}-----END|\b(?:gh[pousr]_[a-zA-Z0-9]{30,}|github_pat_[a-zA-Z0-9_]{25,})\b|discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]{20,}/;
  for (const entry of entries) {
    if (!allowedPaths.has(entry) && !compiledAsset.test(entry) && !imageAsset.test(entry)) {
      throw new Error(`Unexpected development file in the release: ${entry}`);
    }
    if (/\.(?:[cm]?js|css|html|json)$/.test(entry)) {
      const content = asar.extractFile(archive, path.normalize(entry)).toString('utf8');
      if (/(?:\/\/|\/\*)[#@]\s*sourceMappingURL\s*=/.test(content)) throw new Error(`Source map reference in the release: ${entry}`);
      if (credential.test(content)) throw new Error(`Possible credential in the release: ${entry}`);
    }
  }
  const packaged = JSON.parse(asar.extractFile(archive, 'package.json').toString());
  if (packaged.version !== version || packaged.main !== 'desktop/main.cjs' || Object.keys(packaged.dependencies || {}).length || packaged.repository) {
    throw new Error('The packaged app metadata is invalid.');
  }
  return packaged;
}
