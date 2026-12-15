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

function isSameProxyEntry(item, proxy, groupId) {
  return (item.groupId ?? '') === (groupId ?? '') &&
    item.server === proxy.server &&
    (item.username ?? '') === (proxy.username ?? '') &&
    (item.password ?? '') === (proxy.password ?? '');
}

function formatProxyEntryLine(entry) {
  const server = String(entry?.server ?? '');
  const username = entry?.username ?? '';
  const password = entry?.password ?? '';
  if (!server) return '';
  const lower = server.toLowerCase();
  if (lower.startsWith('http://')) {
    const bare = server.slice('http://'.length);
    return username && password ? `${bare}:${username}:${password}` : bare;
  }
  // Preserve https:// and socks5:// schemes so they never downgrade to http://
  const schemeEnd = server.indexOf('://');
  if (schemeEnd > 0) {
    const scheme = server.slice(0, schemeEnd + 3);
    const hostPort = server.slice(schemeEnd + 3);
    if (username && password) {
      return `${scheme}${encodeURIComponent(username)}:${encodeURIComponent(password)}@${hostPort}`;
    }
    return `${scheme}${hostPort}`;
  }
  return username && password ? `${server}:${username}:${password}` : server;
}

const proxyEntryKey = (item, groupId) =>
  `${groupId ?? item.groupId ?? ''}\0${item.server}\0${item.username ?? ''}\0${item.password ?? ''}`;

function importProxies(text, previous, groupId) {
  const entries = [...previous];
  const seen = new Set(entries.map(item => proxyEntryKey(item)));
  const issues = [];
  let added = 0;
  for (const [index, line] of text.split(/\r\n|\n|\r/).entries()) {
    if (!line.trim()) continue;
    const proxy = parseProxy(line.trim());
    if (!proxy) {
      issues.push({ line: index + 1, message: 'Invalid proxy or unsupported authentication.' });
    } else {
      const key = proxyEntryKey(proxy, groupId);
      if (seen.has(key)) {
        issues.push({ line: index + 1, message: 'This proxy is already saved.' });
      } else {
        seen.add(key);
        entries.push({ id: randomUUID(), ...proxy, ...(groupId && { groupId }) });
        added++;
      }
    }
  }
  return { entries, issues, added };
}

function publicProxySettings({ entries, groups = [], assignments = {}, revision }, accounts = [], runningProxyIds) {
  const runningSet = runningProxyIds instanceof Set
    ? runningProxyIds
    : new Set(runningProxyIds ? [runningProxyIds] : []);
  const groupIdSet = new Set(groups.map(group => group.id));
  const accountsByGroupId = new Map();
  const accountsByProxyId = new Map();
  const brokenAccounts = [];
  for (const account of accounts) {
    const conn = account.proxyConnection;
    if (conn?.mode === 'group' && !groupIdSet.has(conn.groupId)) {
      brokenAccounts.push({ id: account.id, email: account.email, missingGroupId: conn.groupId });
    }
    if (conn?.groupId) {
      let list = accountsByGroupId.get(conn.groupId);
      if (!list) { list = []; accountsByGroupId.set(conn.groupId, list); }
      list.push({ id: account.id, email: account.email });
    }
    const assignedProxyId = assignments[account.id];
    if (assignedProxyId) {
      let list = accountsByProxyId.get(assignedProxyId);
      if (!list) { list = []; accountsByProxyId.set(assignedProxyId, list); }
      list.push({ id: account.id, email: account.email });
    }
  }
  const countByGroupId = new Map();
  for (const entry of entries) {
    if (entry.groupId) countByGroupId.set(entry.groupId, (countByGroupId.get(entry.groupId) || 0) + 1);
  }
  return {
    revision,
    groupAccounts: Object.fromEntries(groups.map(group => [group.id, accountsByGroupId.get(group.id) || []])),
    brokenAccounts,
    groups: groups.map(group => ({ ...group, count: countByGroupId.get(group.id) || 0 })),
    proxies: entries.map(({ id, server, username, groupId }) => ({
      id, server, groupId, authenticated: !!username,
      running: runningSet.has(id),
      accounts: accountsByProxyId.get(id) || []
    }))
  };
}

function browserProxy({ server, username, password }) {
  return { server, ...(username ? { username, password } : {}), bypass: 'localhost,127.0.0.1,[::1]' };
}

module.exports = { parseProxy, importProxies, publicProxySettings, browserProxy, migrateProxyGroups, formatProxyEntryLine, isSameProxyEntry };
