const { compareVersions } = require('./updater.cjs');

const DOWNLOAD_PAGE = 'https://habibicart.net/download';
const RELEASE_API = 'https://api.github.com/repos/Habibi-Cart/habibi_cart_app/releases/latest';

async function checkMacDownload(version, fetchRelease = fetch) {
  try {
    const response = await fetchRelease(RELEASE_API, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Habibi-Cart' },
      signal: AbortSignal.timeout(8000),
      redirect: 'error'
    });
    if (!response.ok) throw new Error('Release lookup failed');
    const release = await response.json();
    const latest = /^v(\d+\.\d+\.\d+)$/.exec(release.tag_name)?.[1];
    if (!latest || release.draft || release.prerelease) throw new Error('Invalid release');
    if (compareVersions(latest, version) <= 0) {
      return { status: 'current', version, message: 'You’re using the latest Habibi Cart Mac build.' };
    }
    if (!release.assets?.some(asset => ['Habibi-Cart', 'Habibi-J1Gs'].some(
      product => asset?.name === `${product}-${latest}-mac-universal.dmg`))) {
      return { status: 'current', version, message: 'There’s no newer Mac DMG available.' };
    }
    const label = /^Habibi Cart (v\d+\.\d+(?:\.\d+)? (?:Beta|\(Beta\)))$/.exec(release.name)?.[1] || `v${latest}`;
    return { status: 'manual', version: latest, message: `Habibi Cart ${label} is available. Download the Mac DMG from habibicart.net.` };
  } catch {
    return { status: 'error', message: 'Could not check for a newer Mac DMG. Try again or visit habibicart.net.' };
  }
}

/** A Mac build must never invoke the Windows local installer/PowerShell helper. */
function createUpdateService({ platform, online, createOnline, createLocal, checkManual }) {
  if (online) return createOnline();
  if (platform === 'win32') return createLocal();
  const message = platform === 'darwin'
    ? 'Install a newer Mac DMG to update this build. Automatic updates require a signed Mac release.'
    : 'Install a newer desktop package to update this build.';
  return {
    check: checkManual || (async () => ({ status: 'error', message })),
    install: async () => { throw new Error(message); }
  };
}
module.exports = { createUpdateService, checkMacDownload, DOWNLOAD_PAGE };
