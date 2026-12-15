const net = require('node:net');

const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;

function isPrivateOrReservedIpv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8 unspecified
  if (a === 10) return true; // 10.0.0.0/8 RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 0 && parts[2] === 0) return true; // 192.0.0.0/24 IETF protocol
  if (a === 192 && b === 0 && parts[2] === 2) return true; // TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmark
  if (a >= 224) return true; // multicast & reserved
  return false;
}

function isPrivateOrReservedIpv6(rawIp) {
  const ip = rawIp.toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  if (!ip) return true;
  if (ip === '::' || ip === '::1') return true;
  // IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
  if (ip.startsWith('::ffff:')) {
    const tail = ip.slice(7);
    if (net.isIPv4(tail)) return isPrivateOrReservedIpv4(tail);
    const hexMatch = tail.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hexMatch) {
      const hi = parseInt(hexMatch[1], 16);
      const lo = parseInt(hexMatch[2], 16);
      const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      return isPrivateOrReservedIpv4(ipv4);
    }
    return true;
  }
  const firstHextet = parseInt(ip.split(':')[0] || '0', 16);
  if (!Number.isFinite(firstHextet)) return true;
  // fc00::/7 ULA
  if ((firstHextet & 0xfe00) === 0xfc00) return true;
  // fe80::/10 link-local
  if ((firstHextet & 0xffc0) === 0xfe80) return true;
  // ff00::/8 multicast
  if ((firstHextet & 0xff00) === 0xff00) return true;
  return false;
}

function isDisallowedHostname(hostname) {
  const host = String(hostname || '').trim().toLowerCase().replace(/\.+$/, '');
  if (!host) return true;
  const bare = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  if (net.isIPv4(bare)) return isPrivateOrReservedIpv4(bare);
  if (net.isIPv6(bare)) return isPrivateOrReservedIpv6(bare);
  // Numeric/octal/hex single-token IP obfuscation (e.g. 2130706433, 0x7f000001)
  if (/^(?:0x[0-9a-f]+|0[0-7]+|\d+)$/i.test(bare)) return true;
  if (
    bare === 'localhost' ||
    bare.endsWith('.localhost') ||
    bare.endsWith('.local') ||
    bare.endsWith('.internal') ||
    bare.endsWith('.lan') ||
    bare.endsWith('.home.arpa') ||
    !bare.includes('.')
  ) {
    return true;
  }
  return false;
}

/**
 * Validate an external public HTTPS URL (no http:, userinfo, control chars, loopback, RFC1918, or local hostnames).
 * Returns the normalized URL string or throws an Error with a user-safe message.
 */
function validatePublicHttpsUrl(rawUrl, options = {}) {
  const {
    maxLength = 4096,
    allowQuery = true,
    allowHash = true,
    label = 'URL'
  } = options;
  if (typeof rawUrl !== 'string') throw new Error(`Invalid ${label}.`);
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > maxLength || CONTROL_CHARS_RE.test(trimmed)) {
    throw new Error(`Invalid ${label}.`);
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid ${label}.`);
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`${label} must use https://.`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`${label} must not contain credentials.`);
  }
  if (!allowQuery && parsed.search) {
    throw new Error(`${label} must not contain a query string.`);
  }
  if (!allowHash && parsed.hash) {
    throw new Error(`${label} must not contain a URL fragment.`);
  }
  if (isDisallowedHostname(parsed.hostname)) {
    throw new Error(`${label} cannot target a local or private network address.`);
  }
  return parsed.toString();
}

/**
 * Allowlist check for non-main-frame subresources/subframes inside tracking browser windows.
 */
function isSafeTrackingSubresourceUrl(rawUrl, resourceType = '') {
  if (typeof rawUrl !== 'string' || !rawUrl.trim() || CONTROL_CHARS_RE.test(rawUrl)) return false;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  const type = String(resourceType || '').toLowerCase();
  if ((parsed.protocol === 'data:' || parsed.protocol === 'blob:') && type !== 'subframe' && type !== 'mainframe') {
    return true;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'wss:') return false;
  if (parsed.username || parsed.password) return false;
  if (isDisallowedHostname(parsed.hostname)) return false;
  return true;
}

/**
 * Check whether Electron safeStorage is genuinely backed by an OS keystore (rejecting Linux basic_text / unknown).
 */
function isRealSafeStorageAvailable(safeStorage, platform = process.platform) {
  if (!safeStorage || typeof safeStorage.isEncryptionAvailable !== 'function') return false;
  if (!safeStorage.isEncryptionAvailable()) return false;
  if (platform === 'linux' && typeof safeStorage.getSelectedStorageBackend === 'function') {
    const backend = String(safeStorage.getSelectedStorageBackend() || '').toLowerCase();
    if (backend === 'basic_text' || backend === 'unknown') return false;
  }
  return true;
}

module.exports = {
  isPrivateOrReservedIpv4,
  isPrivateOrReservedIpv6,
  isDisallowedHostname,
  validatePublicHttpsUrl,
  isSafeTrackingSubresourceUrl,
  isRealSafeStorageAvailable
};
