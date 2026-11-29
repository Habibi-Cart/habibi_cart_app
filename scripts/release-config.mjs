export const releaseRepository = 'Habibi-Cart/habibi_cart_app';
export const releaseProvider = {
  provider: 'github',
  owner: 'Habibi-Cart',
  repo: 'habibi_cart_app',
  private: false,
  releaseType: 'release'
};

/**
 * The only files a public release carries: the Windows installer, the Mac DMG, and latest.yml,
 * which installed Windows apps read to find updates. Everything else is verified locally only.
 */
export function publicReleaseFiles(files) {
  const keep = file => /\.(exe|dmg)$/i.test(file) || /(^|[\\/])latest\.yml$/.test(file);
  return files.filter(keep);
}

export function installerName(version) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Use a version such as 1.1.1.');
  return `Habibi-Cart-Setup-${version}.exe`;
}
