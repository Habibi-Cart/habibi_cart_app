import { execFile, spawn } from 'node:child_process';
import { readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { releaseRepository, installerName, publicReleaseFiles } from './release-config.mjs';
import { fileHash, verifyMacRelease, verifyRelease } from './verify-release.mjs';
import { githubCli } from './github-cli.mjs';
import releaseNotes from '../src/data/releaseNotes.json' with { type: 'json' };

const exec = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = path.join(root, 'release/installer');
const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const draftOnly = args.includes('--draft');
// For a release without a new Mac build (for example when the Mac workflow cannot run):
// only the Windows installer and latest.yml are published, and Mac users keep the last DMG.
const windowsOnly = args.includes('--windows-only');
const requested = args.find(arg => !arg.startsWith('--'));
if (args.some(arg => arg.startsWith('--') && !['--dry-run', '--draft', '--windows-only'].includes(arg)) ||
    args.filter(arg => !arg.startsWith('--')).length > 1) {
  throw new Error('Usage: npm run desktop:publish -- [1.1.1] [--draft | --dry-run] [--windows-only]');
}
const manifest = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const version = manifest.version;
if (requested && requested !== version) {
  throw new Error(`Set the project version to ${requested} and build both platform packages before publishing. Use npm version ${requested} --no-git-tag-version --ignore-scripts.`);
}
installerName(version); // Validate before using a version in paths or CLI arguments.
const tag = `v${version}`;
const currentNotes = releaseNotes.version === version ? releaseNotes : null;
const title = `Habibi Cart ${currentNotes?.label || tag}`;

function runNode(script, ...values) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...values], { cwd: root, stdio: 'inherit', windowsHide: true });
    child.once('error', reject);
    child.once('exit', code => code === 0 ? resolve() : reject(new Error(`Build/check failed (${code}). Nothing was published.`)));
  });
}

if (dryRun) {
  const windows = await verifyRelease(output, version);
  const mac = windowsOnly ? null : await verifyMacRelease(path.join(root, 'release/mac'), version);
  const release = { files: publicReleaseFiles([...windows.files, ...(mac?.files ?? [])]) };
  console.log(`Preview only: ${tag} → https://github.com/${releaseRepository}/releases`);
  for (const file of release.files) console.log(`  ${path.basename(file)}`);
  console.log(`Verified the Windows installer${mac ? ', universal Mac package' : ' (no Mac build in this release)'}, checksums, and update destination. Nothing was uploaded.`);
} else {
  const gh = githubCli();
  const github = (...values) => exec(gh, values, { cwd: root, windowsHide: true });
  try { await github('auth', 'status', '--hostname', 'github.com'); }
  catch {
    throw new Error('Sign in on this PC first: npm run desktop:login\nIf GitHub CLI is missing, install it with: winget install --id GitHub.cli --exact');
  }
  const repo = JSON.parse((await github('api', `repos/${releaseRepository}`)).stdout);
  if (repo.full_name !== releaseRepository || !repo.private || !repo.default_branch) {
    throw new Error('The release repository must remain private and have an initial branch commit.');
  }
  let tagExists = false;
  try {
    await github('api', `repos/${releaseRepository}/releases/tags/${tag}`);
    tagExists = true;
  } catch (error) {
    const details = `${error?.stderr || ''}\n${error?.stdout || ''}\n${error?.message || ''}`;
    if (!/\b404\b|Not Found/i.test(details)) {
      throw new Error('Could not check the release via GitHub CLI. Try again later.');
    }
  }
  if (tagExists) throw new Error(`${tag} already exists. Use a new version number; published versions are never overwritten.`);

  let latestRelease = null;
  try {
    latestRelease = JSON.parse((await github('api', `repos/${releaseRepository}/releases/latest`)).stdout);
  } catch (error) {
    const details = `${error?.stderr || ''}\n${error?.stdout || ''}\n${error?.message || ''}`;
    if (!/\b404\b|Not Found/i.test(details)) {
      throw new Error('Could not check the latest release via GitHub CLI.');
    }
  }
  if (latestRelease) {
    const previous = String(latestRelease.tag_name || '').replace(/^v/, '');
    const a = version.split('.').map(Number), b = previous.split('.').map(Number);
    const difference = a.reduce((result, value, index) => result || Math.sign(value - b[index]), 0);
    if (!/^\d+\.\d+\.\d+$/.test(previous) || difference <= 0) throw new Error(`Choose a version newer than the current public release (${previous}).`);
  }

  const mac = windowsOnly ? null : await verifyMacRelease(path.join(root, 'release/mac'), version);
  const npm = process.env.npm_execpath;
  if (!npm) throw new Error('Run this through npm run desktop:publish.');
  await runNode(npm, 'run', 'check:unused');
  await runNode(npm, 'test');
  await runNode(npm, 'run', 'test:desktop');
  await runNode(npm, 'run', 'desktop:installer');
  const windows = await verifyRelease(output, version);
  // Every file was verified above; only the installers and the update manifest are published.
  const release = { files: publicReleaseFiles([...windows.files, ...(mac?.files ?? [])]) };
  const notes = path.join(output, 'release-notes.md');
  const macNotes = mac
    ? `**Mac:** Download **Habibi-Cart-${version}-mac-universal.dmg** for Apple Silicon or Intel. Open it and drag Habibi Cart into Applications. Mac releases are installed manually; download a newer DMG to update.${mac.notarized ? '' : ' This build is not Apple-notarized, so macOS may require approval in System Settings > Privacy & Security on first launch.'}`
    : `**Mac:** This release has no new Mac build. Download the DMG from the most recent release that includes one: https://github.com/${releaseRepository}/releases`;
  const changes = currentNotes
    ? `${currentNotes.intro}\n\n${currentNotes.highlights.map(([area, details]) => `- **${area}** — ${details}`).join('\n')}\n\n`
    : '';
  await writeFile(notes, `# ${title}\n\n${changes}**[Download from habibicart.net](https://habibicart.net/download)**\n\n**Windows:** Download **${installerName(version)}** for Windows 10/11 (64-bit). Already installed? Click **Check for Updates** inside the app. Your saved data stays on your PC.\n\n${macNotes}\n`);
  // Create a draft before uploading. A failed upload cannot become a live update.
  await github('release', 'create', tag, '--repo', releaseRepository, '--target', repo.default_branch,
    '--draft', '--title', title, '--notes-file', notes);
  try {
    await github('release', 'upload', tag, '--repo', releaseRepository, ...release.files);
    // A draft has no published Git tag yet. Resolve its database ID through
    // GitHub CLI, then verify the assets using the release-by-ID endpoint.
    const draft = JSON.parse((await github('release', 'view', tag, '--repo', releaseRepository, '--json', 'databaseId')).stdout);
    const remote = JSON.parse((await github('api', `repos/${releaseRepository}/releases/${draft.databaseId}`)).stdout);
    const expected = release.files.map(file => path.basename(file)).sort();
    if (!remote.draft || JSON.stringify(remote.assets.map(asset => asset.name).sort()) !== JSON.stringify(expected)) {
      throw new Error('The release asset list is incomplete.');
    }
    for (const file of release.files) {
      const asset = remote.assets.find(item => item.name === path.basename(file));
      if (asset.size !== (await stat(file)).size ||
          (asset.digest && asset.digest !== `sha256:${await fileHash(file, 'sha256', 'hex')}`)) {
        throw new Error(`The uploaded ${asset.name} does not match the local release file.`);
      }
    }
    if (!draftOnly) await github('release', 'edit', tag, '--repo', releaseRepository, '--draft=false', '--latest');
  } catch (error) {
    throw new Error(`Release upload/publish did not complete. Review the draft ${tag} in the downloads repository before retrying.\n${error.message}`);
  }
  console.log(`${draftOnly ? 'Draft ready for review' : 'Published'}: https://github.com/${releaseRepository}/releases/tag/${tag}`);
}
