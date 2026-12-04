const { ImapFlow } = require('imapflow');
const { compile } = require('html-to-text');

const toText = compile({
  wordwrap: false,
  selectors: [
    { selector: 'a', options: { ignoreHref: true } },
    { selector: 'img', format: 'skip' }
  ]
});

async function withImap(account, operation, Client = ImapFlow) {
  const { host, port, security } = account.server;
  const client = new Client({
    host, port,
    secure: security === 'tls',
    doSTARTTLS: security === 'starttls',
    tls: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
    auth: { user: account.email, pass: account.password },
    logger: false,
    disableAutoIdle: true,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000
  });
  client.on('error', () => {});
  const deadline = setTimeout(() => client.close(), 30_000);
  try {
    await client.connect();
    return await operation(client);
  } finally {
    clearTimeout(deadline);
    client.close();
  }
}

function withInbox(account, operation, Client) {
  return withImap(account, async client => {
    await client.mailboxOpen('INBOX', { readOnly: true });
    return operation(client);
  }, Client);
}

function listImap(account, Client) {
  return listImapPage(account, null, Client).then(page => page.messages);
}
function listImapPage(account, cursor, Client) {
  return withInbox(account, async client => {
    const { exists, uidValidity } = client.mailbox;
    if (cursor && (String(uidValidity) !== cursor.validity || !Number.isInteger(cursor.before) || cursor.before < 1)) throw new Error('Inbox changed. Refresh before loading older messages.');
    if (!exists) return { messages: [], nextCursor: null };
    let range = `${Math.max(1, exists - 24)}:${exists}`, more = exists > 25;
    if (cursor) {
      const uids = cursor.before <= 1 ? [] : (await client.search({ uid: `1:${cursor.before - 1}` }, { uid: true }) || []).filter(uid => uid < cursor.before).sort((a, b) => b - a);
      more = uids.length > 25;
      range = uids.slice(0, 25);
      if (!range.length) return { messages: [], nextCursor: null };
    }
    const messages = await client.fetchAll(range, {
      uid: true, flags: true, envelope: true, internalDate: true
    }, cursor ? { uid: true } : undefined);
    const mapped = messages.sort((a, b) => b.uid - a.uid).map(message => ({
      id: `${uidValidity}:${message.uid}`,
      subject: message.envelope?.subject,
      from: message.envelope?.from?.[0]?.address,
      to: message.envelope?.to?.map(recipient => recipient.address).filter(Boolean),
      receivedAt: message.internalDate?.toISOString(),
      isRead: message.flags?.has('\\Seen') ?? false
    }));
    return { messages: mapped, nextCursor: more && messages.length ? { validity: String(uidValidity), before: Math.min(...messages.map(m => m.uid)) } : null };
  }, Client);
}

function textParts(part) {
  if (!part || part.disposition === 'attachment' || part.type === 'message/rfc822') return [];
  if (part.childNodes?.length) return part.childNodes.flatMap(textParts);
  return part.type === 'text/plain' || part.type === 'text/html' ? [part] : [];
}

function readImap(account, messageId, Client) {
  return withInbox(account, async client => {
    const [validity, uid] = messageId.split(':');
    if (String(client.mailbox.uidValidity) !== validity) return null;
    const message = await client.fetchOne(Number(uid), { bodyStructure: true }, { uid: true });
    if (!message) return null;
    const parts = textParts(message.bodyStructure);
    const part = parts.find(item => item.type === 'text/plain') ?? parts[0];
    if (!part) return '';
    const { content } = await client.download(Number(uid), part.part || '1', {
      uid: true, maxBytes: 64 * 1024, chunkSize: 16 * 1024
    });
    if (!content) return '';
    const chunks = [];
    for await (const chunk of content) chunks.push(chunk);
    const text = Buffer.concat(chunks).toString('utf8');
    return (part.type === 'text/html' ? toText(text) : text).trim().slice(0, 16_000);
  }, Client);
}

function readImapProductSource(account, messageId, signal, Client) {
  if (!/^\d+:\d+$/.test(messageId ?? '')) return Promise.resolve();
  return withInbox(account, async client => {
    const abort = () => client.close();
    signal.addEventListener('abort', abort, { once: true });
    try {
      signal.throwIfAborted();
      const [validity, uid] = messageId.split(':');
      if (String(client.mailbox.uidValidity) !== validity) return;
      const row = await client.fetchOne(Number(uid), { bodyStructure: true }, { uid: true });
      const part = textParts(row?.bodyStructure).find(p => p.type === 'text/html');
      if (!part) return;
      const { content } = await client.download(Number(uid), part.part || '1', { uid: true, maxBytes: 150_000, chunkSize: 16 * 1024 });
      const chunks = []; let size = 0;
      for await (const chunk of content ?? []) {
        signal.throwIfAborted(); size += chunk.length;
        if (size > 150_000) throw new Error('Product source exceeds lookup limit');
        chunks.push(chunk);
      }
      return { body: Buffer.concat(chunks).toString('utf8') };
    } finally { signal.removeEventListener('abort', abort); }
  }, Client);
}

function probeImapMessage(account, messageId, Client) {
  return withInbox(account, async client => {
    const [validity, uid] = messageId.split(':');
    if (String(client.mailbox.uidValidity) !== validity) return false;
    return !!await client.fetchOne(Number(uid), { uid: true }, { uid: true });
  }, Client);
}

async function moveImapToTrash(account, messageId, beforeMove, Client) {
  let submitted = false;
  let fallbackBlocked = false;
  try {
    return await withImap(account, async client => {
      if (!client.capabilities.has('MOVE')) {
        return { status: 'unavailable', message: 'This IMAP server does not advertise native MOVE support.' };
      }
      const folders = await client.list();
      const trash = folders.filter(folder => folder.specialUse === '\\Trash' &&
        folder.path.toUpperCase() !== 'INBOX' && !folder.flags?.has('\\Noselect'));
      if (trash.length !== 1) {
        return { status: 'unavailable', message: 'The IMAP server did not identify one selectable Trash folder.' };
      }
      await client.mailboxOpen('INBOX', { readOnly: false });
      if (client.mailbox.readOnly) {
        return { status: 'unavailable', message: 'This IMAP inbox is read-only.' };
      }
      const [validity, uid] = messageId.split(':');
      if (String(client.mailbox.uidValidity) !== validity ||
          !await client.fetchOne(Number(uid), { uid: true }, { uid: true })) {
        return { status: 'missing', message: 'This message is no longer identified in the inbox. Refresh the inbox.' };
      }
      // This dedicated client must never emulate MOVE with COPY, flags, or EXPUNGE.
      const refuseFallback = () => {
        fallbackBlocked = true;
        throw new Error('Native MOVE is unavailable.');
      };
      client.messageCopy = refuseFallback;
      client.messageDelete = refuseFallback;
      await beforeMove();
      if (!client.capabilities.has('MOVE')) {
        return { status: 'unavailable', message: 'Native IMAP MOVE became unavailable.' };
      }
      submitted = true;
      const moved = await client.messageMove(String(uid), trash[0].path, { uid: true });
      return moved ? { status: 'moved', message: 'The provider moved the message to Trash.' }
        : { status: 'unknown', message: 'The provider did not confirm the move. Refreshing the originating inbox is required.' };
    }, Client);
  } catch (error) {
    if (fallbackBlocked) return { status: 'unavailable', message: 'Native IMAP MOVE is unavailable.' };
    if (!submitted && error.authenticationFailed) return { status: 'unavailable', action: 'edit-account',
      message: 'The IMAP provider rejected the saved login. Update this account’s app password or server settings, then refresh the inbox.' };
    if (!submitted || error.responseStatus === 'NO' || error.responseStatus === 'BAD') {
      return { status: 'failed', message: 'The IMAP provider could not move this message. It is kept in the inbox.' };
    }
    return { status: 'unknown', message: 'The move outcome is uncertain. Refreshing the originating inbox is required.' };
  }
}

function listBridgeImap(account, Client) {
  return withImap(account, async client => {
    const folders = await client.list();
    const paths = new Set(['INBOX', ...folders.filter(folder => folder.specialUse === '\\Junk').map(folder => folder.path)]);
    const messages = [];
    for (const path of paths) {
      const { exists, uidValidity } = await client.mailboxOpen(path, { readOnly: true });
      if (!exists) continue;
      const rows = await client.fetchAll(`${Math.max(1, exists - 24)}:${exists}`, {
        uid: true, flags: true, envelope: true, internalDate: true, size: true
      });
      for (const row of rows) {
        messages.push({
          key: JSON.stringify([path, String(uidValidity), row.uid]), path, uidValidity: String(uidValidity), sourceId: row.uid,
          subject: row.envelope?.subject, date: row.internalDate?.toISOString(), size: row.size,
          from: row.envelope?.from ?? [], to: row.envelope?.to ?? [], cc: row.envelope?.cc ?? [], bcc: row.envelope?.bcc ?? [],
          messageId: row.envelope?.messageId, seen: row.flags?.has('\\Seen') ?? false
        });
      }
    }
    return messages;
  }, Client);
}

function readBridgeImap(account, message, maxBytes, Client) {
  return withImap(account, async client => {
    const folder = await client.mailboxOpen(message.path, { readOnly: true });
    if (String(folder.uidValidity) !== message.uidValidity) return null;
    const row = await client.fetchOne(message.sourceId, { source: { start: 0, maxLength: maxBytes + 1 }, size: true }, { uid: true });
    return row?.source && row.size <= maxBytes && row.source.length <= maxBytes ? row.source : null;
  }, Client);
}

function scanImapOrders(account, { since, until, cursor, watermark, signal }, Client) {
  return withInbox(account, async client => {
    const abort = () => client.close();
    signal.addEventListener('abort', abort, { once: true });
    try {
      signal.throwIfAborted();
      const validity = String(client.mailbox.uidValidity);
      if (cursor && cursor.validity !== validity) throw Object.assign(new Error('Inbox UIDVALIDITY changed. Start this scan again.'), { code: 'SCAN_UID_CHANGED' });
      const watermarkUid = !cursor && watermark && watermark.validity === validity && Number.isInteger(watermark.uid) && watermark.uid > 0
        ? watermark.uid
        : 0;
      const minUid = cursor?.uid ?? watermarkUid;
      // IMAP SEARCH SINCE is day-only in the server's timezone (e.g. PST on iCloud), while
      // imapflow formats dates in UTC; back up by 1 day so evening scans never miss same-day mail.
      const searchSince = new Date(Date.parse(since) - 86400_000);
      const uids = (await client.search({ since: searchSince, before: new Date(Date.parse(until) + 86400_000) }, { uid: true }) || [])
        .filter(uid => uid > minUid).sort((a, b) => a - b);
      const selected = uids.slice(0, 25);
      if (!selected.length) return { messages: [], nextCursor: null };
      const rows = await client.fetchAll(selected, { uid: true, envelope: true, internalDate: true, bodyStructure: true,
        headers: ['X-Original-To', 'Delivered-To', 'Envelope-To'] }, { uid: true });
      const messages = [];
      let highestUid = minUid;
      for (const row of rows) {
        signal.throwIfAborted();
        const date = row.internalDate?.toISOString();
        if (!date || date > until) continue;
        if (row.uid > highestUid) highestUid = row.uid;
        if (date < since) continue;
        const parts = textParts(row.bodyStructure), part = parts.find(p => p.type === 'text/html') ?? parts[0];
        let body = '';
        if (part) {
          const limit = part.type === 'text/html' ? 150_000 : 64 * 1024;
          const { content } = await client.download(row.uid, part.part || '1', { uid: true, maxBytes: limit, chunkSize: 16 * 1024 });
          const chunks = []; let size = 0;
          for await (const chunk of content ?? []) {
            if (size >= limit) break;
            const remaining = limit - size;
            const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
            chunks.push(slice);
            size += slice.length;
          }
          body = Buffer.concat(chunks).toString('utf8');
        }
        const headers = String(row.headers ?? '').replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/).map(line => {
          const colon = line.indexOf(':'); return { name: line.slice(0, colon), value: line.slice(colon + 1).trim() };
        });
        messages.push({ id: `${validity}:${row.uid}`, subject: row.envelope?.subject, from: row.envelope?.from?.[0]?.address,
          to: row.envelope?.to?.map(r => r.address), receivedAt: date, internetMessageId: row.envelope?.messageId, headers, body, html: part?.type === 'text/html' });
      }
      return {
        messages,
        nextCursor: uids.length > selected.length ? { validity, uid: selected.at(-1) } : null,
        ...(highestUid > 0 ? { highestUid: { validity, uid: highestUid } } : {})
      };
    } finally { signal.removeEventListener('abort', abort); }
  }, Client);
}

module.exports = { listImap, listImapPage, readImap, readImapProductSource, listBridgeImap, readBridgeImap, probeImapMessage, moveImapToTrash, scanImapOrders };
