const { isIP } = require('node:net');
const { domainToASCII } = require('node:url');

const PRESETS = {
  gmail: { host: 'imap.gmail.com', port: 993, security: 'tls' },
  icloud: { host: 'imap.mail.me.com', port: 993, security: 'tls' }
};
const PROVIDERS = new Set(['auto', 'outlook', 'gmail', 'icloud', 'custom']);
const EMAIL = /^[^\s@:<>]+@[^\s@:<>]+\.[^\s@:<>]+$/;
const isEmail = value => typeof value === 'string' && value.length <= 254 && EMAIL.test(value);
const emailKey = value => value.toLowerCase();

function detectProvider(email) {
  const domain = emailKey(email).split('@')[1];
  if (/^(outlook|hotmail|live)\.(com|[a-z]{2}|co\.[a-z]{2})$/.test(domain) || domain === 'msn.com') return 'outlook';
  if (domain === 'gmail.com' || domain === 'googlemail.com') return 'gmail';
  if (['icloud.com', 'me.com', 'mac.com'].includes(domain)) return 'icloud';
  return 'custom';
}

function customServer(value) {
  const input = typeof value?.host === 'string' ? value.host.trim() : '';
  const host = isIP(input) ? input : domainToASCII(input);
  const port = Number(value?.port);
  if ((!isIP(host) && (!/^[a-z0-9.-]{1,253}$/i.test(input) ||
      !host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)))) ||
      !Number.isInteger(port) || port < 1 || port > 65535 || !['tls', 'starttls'].includes(value?.security)) {
    return undefined;
  }
  return { host, port, security: value.security };
}

function parseImport(input, accounts) {
  const { text, single, provider, custom, useOutlookPasswords } = input ?? {};
  const isSingle = single !== undefined;
  if (!PROVIDERS.has(provider) || (isSingle
    ? provider === 'auto' || !single || typeof single.email !== 'string' || text !== undefined
    : typeof text !== 'string' || text.length > 256_000)) {
    throw new Error('Enter a valid account list under 256,000 characters.');
  }
  const lines = isSingle ? [''] : text.split(/\r\n|\n|\r/);
  if (lines.filter(line => line.trim()).length > 500) throw new Error('Import up to 500 accounts at a time.');
  const seen = new Set(accounts.map(account => emailKey(account.email)));
  return lines.flatMap((line, index) => {
    if (!isSingle && !line.trim()) return [];
    const first = line.indexOf(':');
    const last = line.lastIndexOf(':');
    const email = (isSingle ? single.email : first < 0 ? line : line.slice(0, first)).trim();
    const base = { line: index + 1 };
    if (!isEmail(email)) return [{ ...base, issue: 'Enter a valid email address.' }];
    const detected = detectProvider(email);
    const kind = provider === 'auto' ? detected : provider;
    const row = { ...base, email, provider: kind };
    if ((kind === 'gmail' || kind === 'icloud') && detected !== kind) {
      const domains = kind === 'gmail' ? 'gmail.com or googlemail.com' : 'icloud.com, me.com, or mac.com';
      return [{ ...row, issue: `Use an address ending in ${domains} for this provider.` }];
    }
    if (kind === 'outlook' && (detected === 'gmail' || detected === 'icloud')) {
      return [{ ...row, issue: 'Enter a Microsoft mailbox address for Outlook, or choose the matching provider.' }];
    }
    let backupEmail = '';
    let suppliedPassword = '';
    if (isSingle) {
      if (kind === 'outlook' && typeof single.backupEmail === 'string') backupEmail = single.backupEmail.trim();
      if (typeof single.password === 'string') suppliedPassword = single.password;
    } else if (first >= 0) {
      // Keep the old auto-detect paste contract for callers that still use it.
      const hasBackupColumn = (kind === 'outlook' || provider === 'auto') && last > first;
      if (hasBackupColumn) backupEmail = line.slice(last + 1).trim();
      suppliedPassword = line.slice(first + 1, hasBackupColumn ? last : undefined);
    }
    if (backupEmail && !isEmail(backupEmail)) return [{ ...row, issue: 'Enter a valid backup email.' }];
    if (seen.has(emailKey(email))) return [{ ...row, issue: 'This email is already in the account list or import.' }];
    if (kind === 'outlook' && input.requireOutlookCredentials === true) {
      if (!suppliedPassword) return [{ ...row, issue: 'An Outlook login password is required.' }];
      if (!backupEmail) return [{ ...row, issue: 'An Outlook backup email address is required.' }];
    }
    const server = kind === 'custom' ? customServer(custom) : PRESETS[kind];
    if (kind === 'custom' && !server) return [{ ...row, issue: 'Set a valid Custom IMAP server, port, and encryption.' }];
    let password;
    if (kind !== 'outlook') {
      password = kind === 'custom' ? suppliedPassword.trim() : suppliedPassword.replace(/\s/g, '');
      if (!password || password.length > 4096 || (kind !== 'custom' && password.includes(':'))) {
        const issue = kind === 'custom' ? 'Enter a valid IMAP password.'
          : isSingle ? 'Enter a valid app password.' : 'Enter an app password in email:app-password format.';
        return [{ ...row, issue }];
      }
    }
    const outlookPassword = kind === 'outlook' && useOutlookPasswords === true ? suppliedPassword : '';
    if (outlookPassword.length > 4096) return [{ ...row, issue: 'The Outlook password is too long.' }];
    seen.add(emailKey(email));
    return [{ ...row, backupEmail, server, password, outlookPassword: outlookPassword || undefined }];
  });
}

module.exports = { parseImport, emailKey, isEmail, customServer };
