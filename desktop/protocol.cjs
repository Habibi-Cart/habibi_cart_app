const path = require('node:path');

const APP_URL = 'habibi://dashboard/';

// Serve only dashboard assets, never arbitrary files from the computer.
function resolveAppAsset(requestUrl, distRoot) {
  const url = new URL(requestUrl);
  if (url.protocol !== 'habibi:' || url.hostname !== 'dashboard' ||
      url.port || url.username || url.password) {
    throw new Error('Invalid app origin');
  }

  const pathname = decodeURIComponent(url.pathname);
  if (/[\\\0:]/.test(pathname) || pathname.split('/').includes('..')) {
    throw new Error('Invalid asset path');
  }

  const asset = pathname === '/' ? 'index.html' : pathname.slice(1);
  if (asset !== 'index.html' && !asset.startsWith('assets/')) {
    throw new Error('Unknown asset');
  }

  const root = path.resolve(distRoot);
  const file = path.resolve(root, asset);
  const relative = path.relative(root, file);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('Asset is outside dashboard');
  }
  return file;
}

module.exports = { APP_URL, resolveAppAsset };
