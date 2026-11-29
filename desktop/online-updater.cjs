const { compareVersions } = require('./updater.cjs');

function updateError(error) {
  if (error?.code === 'ERR_UPDATER_LATEST_VERSION_NOT_FOUND' ||
      error?.code === 'ERR_UPDATER_NO_PUBLISHED_VERSIONS' ||
      /404|No published versions|Cannot find latest/i.test(error?.message || '')) {
    return 'No online release is available yet. Please try again after the first version is published.';
  }
  if (/sha512|checksum|signature|digest/i.test(error?.message || '')) {
    return 'The update could not be verified. Please try again. Your current version has not changed.';
  }
  return 'Could not reach or download the update. Check your internet connection and try again.';
}

// electron-updater handles HTTPS, checksum validation, and NSIS installation.
// Inject it so these state transitions can be tested without launching Electron.
class OnlineDesktopUpdater {
  constructor({ updater, version, onProgress = () => {} }) {
    this.updater = updater;
    this.version = version;
    this.pending = null;
    this.busy = false;
    this.downloaded = false;
    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = false;
    updater.allowDowngrade = false;
    updater.allowPrerelease = false;
    updater.disableWebInstaller = true;
    updater.on('error', error => console.error('Desktop update:', error.message));
    updater.on('download-progress', progress => onProgress(Math.max(0, Math.min(100, Math.round(progress.percent)))));
  }

  async check() {
    if (this.busy) return { status: 'error', message: 'An update is already being checked or installed.' };
    this.busy = true;
    this.pending = null;
    this.downloaded = false;
    try {
      const result = await this.updater.checkForUpdates();
      const version = result?.updateInfo?.version;
      if (!/^\d+\.\d+\.\d+$/.test(version || '')) throw new Error('Invalid update version');
      if (compareVersions(version, this.version) <= 0) {
        return { status: 'current', version: this.version, message: `You're up to date (v${this.version}).` };
      }
      this.pending = version;
      const beta = /^Habibi Cart (v\d+\.\d+(?:\.\d+)? (?:Beta|\(Beta\)))$/.exec(result.updateInfo.releaseName)?.[1];
      return { status: 'available', version, message: beta ? `Habibi Cart ${beta} is available.` : `Version ${version} is available.` };
    } catch (error) {
      return { status: 'error', message: updateError(error) };
    } finally {
      this.busy = false;
    }
  }

  async install() {
    if (this.busy) throw new Error('An update is already being checked or installed.');
    if (!this.pending) throw new Error('Check for updates before installing.');
    this.busy = true;
    try {
      const files = await this.updater.downloadUpdate();
      if (!files?.length) throw new Error('The update download did not finish');
      this.downloaded = true;
      return { status: 'installing', message: 'Update downloaded and verified. Restarting the app…' };
    } catch (error) {
      this.busy = false;
      this.downloaded = false;
      throw new Error(updateError(error));
    }
  }

  restart() {
    if (!this.downloaded) throw new Error('Download and verify the update before restarting.');
    this.updater.quitAndInstall(true, true);
  }
}

module.exports = { OnlineDesktopUpdater, updateError };
