const { randomUUID } = require('node:crypto');

function parseProxy(line) {
  if (line.length > 8192 || /[\u0000-\u001f\u007f]/.test(line)) return;
  try {
    if (!line.includes('://')) {
      const parts = line.match(/^(\[[\da-f:.]+\]|[a-z\d.-]+):(\d{1,5})(?::([^:]+):(.+))?$/i);
      if (!parts) return;
      const [, host, port, username, password] = parts;
      const authority = username ? `${encodeURIComponent(username)}:${encodeURIComponent(password)}@${host}` : host;
      line = `http://${authority}:${port}`;
    }
    const url = new URL(line);
    if (!['http:', 'https:', 'socks5:'].includes(url.protocol) || !url.hostname ||
        !['', '/'].includes(url.pathname) || url.search || url.hash) return;
    const username = decodeURIComponent(url.username);
    const password = decodeURIComponent(url.password);
    if ((!!username !== !!password) || (url.protocol === 'socks5:' && username) ||
        /[\u0000-\u001f\u007f]/.test(username + password)) return;
    const port = Number(url.port || { 'http:': 80, 'https:': 443, 'socks5:': 1080 }[url.protocol]);
    if (!port) return;
    return { server: `${url.protocol}//${url.hostname.toLowerCase()}:${port}`, username, password };
  } catch {
    return undefined;
  }
}

// One encrypted-file commit preserves IDs, secrets and assignments. A completed
// migration stays untouched unless a legacy writer adds new ungrouped records.
function migrateProxyGroups(settings) {
  const ungrouped = settings.entries.some(entry => !entry.groupId);
  if (settings.groupVersion === 1 && !ungrouped) return { settings, changed: false };
  const groups = [...(settings.groups || [])];
  let group = groups.find(item => item.name === 'TB Deleted');
  if (ungrouped && !group) { group = { id: randomUUID(), name: 'TB Deleted' }; groups.push(group); }
  return { changed: true, settings: { ...settings, groupVersion: 1, groups,
    entries: settings.entries.map(entry => entry.groupId ? entry : { ...entry, groupId: group.id }) } };
}

function importProxies(text, previous, groupId) {
  const entries = [...previous];
  const issues = [];
  let added = 0;
  for (const [index, line] of text.split(/\r\n|\n|\r/).entries()) {
    if (!line.trim()) continue;
    const proxy = parseProxy(line.trim());
    if (!proxy) {
      issues.push({ line: index + 1, message: 'Invalid proxy or unsupported authentication.' });
    } else if (entries.some(item => (item.groupId ?? '') === (groupId ?? '') && item.server === proxy.server && item.username === proxy.username)) {
      issues.push({ line: index + 1, message: 'This proxy is already saved.' });
    } else {
      entries.push({ id: randomUUID(), ...proxy, ...(groupId && { groupId }) });
      added++;
    }
  }
  return { entries, issues, added };
}

function publicProxySettings({ entries, groups = [], assignments = {}, revision }, accounts = [], runningProxyId) {
  return {
    revision,
    groupAccounts: Object.fromEntries(groups.map(group => [group.id, accounts.filter(account =>
      account.proxyConnection?.groupId === group.id).map(({ id, email }) => ({ id, email }))])),
    groups: groups.map(group => ({ ...group, count: entries.filter(entry => entry.groupId === group.id).length })),
    proxies: entries.map(({ id, server, username, groupId }) => ({ id, server, groupId, authenticated: !!username,
      running: id === runningProxyId,
      accounts: accounts.filter(account => assignments[account.id] === id).map(({ id, email }) => ({ id, email })) }))
  };
}

function browserProxy({ server, username, password }) {
  return { server, ...(username ? { username, password } : {}), bypass: 'localhost,127.0.0.1,[::1]' };
}

module.exports = { parseProxy, importProxies, publicProxySettings, browserProxy, migrateProxyGroups };
