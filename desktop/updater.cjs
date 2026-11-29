const { createHash, randomUUID } = require('node:crypto');
// Electron treats ASAR archives as folders; use original-fs for package bytes and copies.
const rawFs = process.versions.electron ? require('original-fs') : require('node:fs');
const { createReadStream } = rawFs;
const { readFile, writeFile, cp, mkdir, access } = rawFs.promises;
const readBundledFile = require('node:fs/promises').readFile;
const path = require('node:path');
const { spawn } = require('node:child_process');

async function hashFile(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

function validateManifest(manifest) {
  if (manifest.schema !== 1 || !/^\d+\.\d+\.\d+$/.test(manifest.version) ||
      !/^[a-f0-9]{32}$/.test(manifest.buildId) ||
      !/^[a-f0-9]{64}$/.test(manifest.asarSha256) || !/^[a-f0-9]{64}$/.test(manifest.exeSha256)) {
    throw new Error('The update information is invalid. Please rebuild the desktop package.');
  }
  return manifest;
}

function compareVersions(left, right) {
  const a = left.split('.').map(Number), b = right.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
  return 0;
}

class DesktopUpdater {
  constructor({ resourcesPath, installRoot, version, shortcuts, restartArgs = [], parentPid = process.pid, helperPath = path.join(resourcesPath, 'app.asar', 'desktop', 'apply-update.ps1') }) {
    Object.assign(this, { resourcesPath, installRoot, version, shortcuts, restartArgs, parentPid, helperPath });
    this.pending = null;
    this.busy = false;
  }

  async check() {
    if (this.busy) return { status: 'error', message: 'An update is already being installed.' };
    this.pending = null;
    try {
      const config = JSON.parse(await readFile(path.join(this.resourcesPath, 'update-config.json'), 'utf8'));
      if (!config.releaseDirectory || !path.isAbsolute(config.releaseDirectory)) throw new Error('The update source is not configured. Install the latest desktop package first.');
      const manifest = validateManifest(JSON.parse(await readFile(path.join(config.releaseDirectory, 'latest.json'), 'utf8')));
      const current = JSON.parse(await readFile(path.join(this.resourcesPath, 'build-info.json'), 'utf8'));
      const comparison = compareVersions(manifest.version, this.version);
      if (comparison < 0 || (comparison === 0 && manifest.buildId === current.buildId)) {
        return { status: 'current', version: this.version, message: `You're up to date (v${this.version}).` };
      }
      const source = path.join(config.releaseDirectory, 'Habibi Cart-win32-x64');
      await this.verify(source, manifest);
      this.pending = { source, manifest };
      return { status: 'available', version: manifest.version, message: `A new build of v${manifest.version} is available.` };
    } catch (error) {
      return { status: 'error', message: error.code === 'ENOENT'
        ? 'Update files were not found. Package a new build in the original project folder, then try again.' : error.message };
    }
  }

  async verify(directory, manifest) {
    const [asar, exe] = await Promise.all([
      hashFile(path.join(directory, 'resources', 'app.asar')),
      hashFile(path.join(directory, 'Habibi Cart.exe'))
    ]);
    if (asar !== manifest.asarSha256 || exe !== manifest.exeSha256) {
      throw new Error('The update files are incomplete or have changed. Rebuild the desktop package and try again.');
    }
  }

  async stage() {
    if (this.busy) throw new Error('An update is already being installed.');
    if (!this.pending) throw new Error('Check for updates before installing.');
    this.busy = true;
    try {
      const { source, manifest } = this.pending;
      await this.verify(source, manifest);
      // Install alongside the running build. User data is outside these folders.
      const destination = path.join(this.installRoot, `app-${manifest.version}-${randomUUID().slice(0, 8)}`);
      await mkdir(destination, { recursive: true });
      await cp(source, destination, { recursive: true });
      await this.verify(destination, manifest);
      await cp(path.join(this.resourcesPath, 'update-config.json'), path.join(destination, 'resources', 'update-config.json'));
      const planFile = path.join(destination, 'update-plan.json');
      await writeFile(planFile, JSON.stringify({
        parentPid: this.parentPid,
        executable: path.join(destination, 'Habibi Cart.exe'),
        workingDirectory: destination,
        shortcuts: this.shortcuts,
        restartArgs: this.restartArgs,
        previousExecutable: process.execPath
      }));
      const helperPath = this.helperPath;
      const helper = path.join(destination, 'apply-update.ps1');
      await writeFile(helper, await readBundledFile(helperPath));
      return { planFile, helper };
    } catch (error) { this.busy = false; throw error; }
  }

  async install() {
    const { planFile, helper } = await this.stage();
    const logFile = rawFs.openSync(path.join(path.dirname(planFile), 'update-installer.log'), 'a');
    const quotePowerShell = value => "'" + value.replaceAll("'", "''") + "'";
    const inner = Buffer.from(`& ${quotePowerShell(helper)} -PlanFile ${quotePowerShell(planFile)}`, 'utf16le').toString('base64');
    // Start-Process creates a separate, hidden PowerShell session that survives app exit.
    const bootstrap = Buffer.from(`Start-Process -FilePath 'powershell.exe' -WindowStyle Hidden -ArgumentList @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', '${inner}')`, 'utf16le').toString('base64');
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', bootstrap], {
      windowsHide: true, stdio: ['ignore', logFile, logFile]
    });
    try {
      await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
    } catch (error) { this.busy = false; throw error; }
    finally { rawFs.closeSync(logFile); }
    child.unref();
    try {
      let ready = false;
      for (let attempt = 0; attempt < 100; attempt++) {
        try { await access(path.join(path.dirname(planFile), 'update-helper-ready')); ready = true; break; } catch {}
        if (child.exitCode !== null && child.exitCode !== 0) throw new Error('The update installer could not start. Please try again.');
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      if (!ready) throw new Error('The update installer did not respond. Please try again.');
    } catch (error) { child.kill(); this.busy = false; throw error; }
    return { status: 'installing', message: 'Update installed. Restarting the app…' };
  }
}

module.exports = { DesktopUpdater, hashFile, validateManifest, compareVersions };
