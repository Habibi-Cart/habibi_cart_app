const { timingSafeEqual } = require('node:crypto');
const parse = require('imapflow/lib/handler/imap-parser.js').default;

const capabilities = 'IMAP4rev1 AUTH=PLAIN SASL-IR ID IDLE';
const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const quote = value => value == null ? 'NIL' : '"' + String(value).replace(/[\x00-\x1f\x7f]/g, ' ').replace(/["\\]/g, '\\$&') + '"';
const ascii = value => value && /[^\x20-\x7e]/.test(value) ? '=?UTF-8?B?' + Buffer.from(value).toString('base64') + '?=' : value;
const addrText = addresses => (addresses ?? []).map(item => item.address).join(' ');
const addrList = addresses => addresses?.length ? '(' + addresses.map(item => {
  const split = item.address?.lastIndexOf('@') ?? -1;
  if (split <= 0) return '';
  return '(' + [ascii(item.name), null, item.address.slice(0, split), item.address.slice(split + 1)].map(quote).join(' ') + ')';
}).filter(Boolean).join('') + ')' : 'NIL';
const asText = token => typeof token?.value === 'string' ? token.value : '';
const flags = row => row.seen ? '(\\Seen)' : '()';

function dateTime(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '01-Jan-1970 00:00:00 +0000';
  return String(date.getUTCDate()).padStart(2, '0') + '-' + months[date.getUTCMonth()] + '-' +
    date.getUTCFullYear() + ' ' + date.toISOString().slice(11, 19) + ' +0000';
}

function matchSequence(value, largest) {
  if (!/^(?:\d+|\*)(?::(?:\d+|\*))?(?:,(?:\d+|\*)(?::(?:\d+|\*))?)*$/.test(value)) throw new Error('Invalid message range');
  const number = part => part === '*' ? largest : Number(part);
  const ranges = value.split(',').map(piece => {
    const [left, right = left] = piece.split(':').map(number);
    return [Math.min(left, right), Math.max(left, right)];
  });
  return id => ranges.some(([first, last]) => id >= first && id <= last);
}

function searchFilter(attributes, rows) {
  const input = [...attributes];
  if (asText(input[0]).toUpperCase() === 'CHARSET') input.splice(0, 2);
  function one(token, rest) {
    if (Array.isArray(token)) return searchFilter(token, rows);
    const criterion = asText(token).toUpperCase();
    if (criterion === 'ALL' || criterion === 'OLD') return () => true;
    if (criterion === 'NEW' || criterion === 'RECENT' || criterion === 'DELETED' || criterion === 'FLAGGED' ||
        criterion === 'ANSWERED' || criterion === 'DRAFT') return () => false;
    if (criterion === 'SEEN' || criterion === 'UNSEEN') return row => Boolean(row.seen) === (criterion === 'SEEN');
    if (criterion === 'NOT') return negate(one(rest.shift(), rest));
    if (criterion === 'OR') {
      const left = one(rest.shift(), rest);
      const right = one(rest.shift(), rest);
      return (row, seq) => left(row, seq) || right(row, seq);
    }
    if (criterion === 'UID' || /^[0-9*:]/.test(criterion)) {
      const uid = criterion === 'UID';
      const match = matchSequence(uid ? asText(rest.shift()) : criterion, uid ? rows.at(-1)?.uid ?? 0 : rows.length);
      return (row, seq) => match(uid ? row.uid : seq);
    }
    if (['SINCE', 'BEFORE', 'ON', 'SENTSINCE', 'SENTBEFORE', 'SENTON'].includes(criterion)) {
      const day = Date.parse(asText(rest.shift()) + ' 00:00:00 GMT');
      if (!Number.isFinite(day)) throw new Error('Invalid search date');
      return row => criterion.endsWith('SINCE') ? Date.parse(row.date) >= day
        : criterion.endsWith('BEFORE') ? Date.parse(row.date) < day : Date.parse(row.date) >= day && Date.parse(row.date) < day + 86_400_000;
    }
    const field = criterion === 'HEADER' ? asText(rest.shift()).toUpperCase() : criterion;
    const needle = asText(rest.shift()).toLowerCase();
    const lookup = {
      FROM: row => addrText(row.from), TO: row => addrText(row.to), CC: row => addrText(row.cc),
      BCC: row => addrText(row.bcc), SUBJECT: row => row.subject ?? '', 'MESSAGE-ID': row => row.messageId ?? '',
      'X-HABIBI-ACCOUNT': row => row.accountEmail, 'DELIVERED-TO': row => row.accountEmail
    }[field];
    if (!lookup) throw new Error('Unsupported search key');
    return row => lookup(row).toLowerCase().includes(needle);
  }
  const predicates = [];
  while (input.length) predicates.push(one(input.shift(), input));
  return (row, seq) => predicates.every(predicate => predicate(row, seq));
}
const negate = predicate => (row, seq) => !predicate(row, seq);

function splitMime(source) {
  const end = source.indexOf('\r\n\r\n');
  return end < 0 ? { header: source, body: Buffer.alloc(0) } : {
    header: source.subarray(0, end + 4), body: source.subarray(end + 4)
  };
}

function sectionData(source, section) {
  const name = asText(section[0]).toUpperCase();
  if (!name) return source;
  const { header, body } = splitMime(source);
  if (name === 'TEXT') return body;
  if (name === 'HEADER') return header;
  if (name !== 'HEADER.FIELDS' && name !== 'HEADER.FIELDS.NOT') throw new Error('Unsupported message part');
  const names = (section[1] ?? []).map(token => asText(token).toUpperCase());
  if (names.some(item => !/^[A-Z0-9-]+$/.test(item))) throw new Error('Invalid header field');
  const fields = header.toString('latin1').trimEnd().split(/\r\n(?![ \t])/).filter(field =>
    names.includes(field.split(':', 1)[0].toUpperCase()) !== name.endsWith('.NOT'));
  return Buffer.from((fields.length ? fields.join('\r\n') + '\r\n' : '') + '\r\n', 'latin1');
}

async function fetchFields(attributes, row, useUid, read) {
  const fields = Array.isArray(attributes) ? attributes : [attributes];
  const output = useUid ? ['UID ' + row.uid] : [];
  let source;
  for (const field of fields) {
    const name = asText(field).toUpperCase();
    if (name === 'UID') {
      if (!useUid) output.push('UID ' + row.uid);
    } else if (name === 'FLAGS') output.push('FLAGS ' + flags(row));
    else if (name === 'INTERNALDATE') output.push('INTERNALDATE ' + quote(dateTime(row.date)));
    else if (name === 'ENVELOPE') {
      const from = addrList(row.from);
      output.push('ENVELOPE (' + [quote(new Date(row.date).toUTCString()), quote(ascii(row.subject)),
        from, from, from, addrList(row.to), addrList(row.cc), addrList(row.bcc), 'NIL', quote(row.messageId)].join(' ') + ')');
    } else if (name === 'RFC822.SIZE' || name === 'RFC822' || name === 'RFC822.HEADER' || name === 'RFC822.TEXT' ||
      ((name === 'BODY' || name === 'BODY.PEEK') && field.section)) {
      source ??= await read(row);
      if (!source) throw new Error('Message unavailable');
      if (name === 'RFC822.SIZE') {
        output.push('RFC822.SIZE ' + source.length);
        continue;
      }
      const section = field.section ?? (name.includes('.') ? [{ value: name.split('.')[1] }] : []);
      let data = sectionData(source, section);
      const sectionName = section.map(token => Array.isArray(token)
        ? '(' + token.map(asText).join(' ') + ')' : asText(token).toUpperCase()).join(' ');
      let key = name.startsWith('BODY') ? 'BODY[' + sectionName + ']' : name;
      if (field.partial?.length) {
        const [offset, length] = field.partial;
        data = data.subarray(offset, offset + length);
        key += '<' + offset + '>';
      }
      output.push(key + ' {' + data.length + '}\r\n', data);
    } else throw new Error('Unsupported fetch field');
  }
  return output;
}

function attachClient(socket, bridge) {
  let input = '';
  let running = false;
  let authenticated = false;
  let failures = 0;
  let selected;
  let idle;
  let plainTag;
  const send = line => { if (!socket.destroyed) socket.write(line + '\r\n'); };
  const end = () => { clearInterval(idle?.timer); socket.end(); };
  socket.setTimeout(30 * 60_000, end);
  socket.on('error', () => {});
  socket.on('close', () => clearInterval(idle?.timer));
  send('* OK [CAPABILITY ' + capabilities + '] Habibi Cart local IMAP');
  function authenticate(tag, user, password) {
    const wanted = Buffer.from(bridge.password);
    const supplied = Buffer.from(password);
    authenticated = user === bridge.username && supplied.length === wanted.length && timingSafeEqual(supplied, wanted);
    if (authenticated) send(tag + ' OK authenticated');
    else {
      send(tag + ' NO [AUTHENTICATIONFAILED] Invalid bridge login');
      if (++failures >= 3) end();
    }
  }
  function authenticatePlain(tag, encoded) {
    const [authorization, user = '', password = '', extra] = Buffer.from(encoded, 'base64').toString('utf8').split('\0');
    authenticate(tag, (!authorization || authorization === user) && extra === undefined ? user : '', password);
  }
  function updateSelection() {
    if (!selected) return;
    const snapshot = bridge.snapshot(), current = new Map(snapshot.map(row => [row.uid, row]));
    for (let index = selected.length - 1; index >= 0; index--) {
      if (!current.has(selected[index].uid)) { selected.splice(index, 1); send('* ' + (index + 1) + ' EXPUNGE'); }
      else selected[index] = current.get(selected[index].uid);
    }
    const known = new Set(selected.map(row => row.uid));
    const additions = snapshot.filter(row => !known.has(row.uid));
    if (additions.length) {
      selected.push(...additions);
      send('* ' + selected.length + ' EXISTS');
    }
  }
  async function command(line) {
    if (idle) {
      if (line.toUpperCase() !== 'DONE') return end();
      clearInterval(idle.timer);
      send(idle.tag + ' OK IDLE completed');
      idle = undefined;
      return;
    }
    if (plainTag) {
      const tag = plainTag;
      plainTag = undefined;
      if (line === '*') send(tag + ' BAD authentication cancelled');
      else authenticatePlain(tag, line);
      return;
    }
    const tag = line.match(/^[A-Za-z0-9._-]{1,64}(?= )/)?.[0];
    if (!tag) { send('* BAD Invalid command'); return; }
    let parsed;
    try { parsed = await parse(line); }
    catch { send(tag + ' BAD Invalid command'); return; }
    const name = parsed.command.toUpperCase();
    const args = parsed.attributes ?? [];
    const ok = () => send(tag + ' OK ' + name + ' completed');
    if (name === 'CAPABILITY') { send('* CAPABILITY ' + capabilities); return ok(); }
    if (name === 'ID') { send('* ID ("name" "Habibi Cart")'); return ok(); }
    if (name === 'LOGOUT') { send('* BYE Closing connection'); ok(); return end(); }
    if (name === 'NOOP') { updateSelection(); return ok(); }
    if (!authenticated) {
      if (name === 'LOGIN' && args.length === 2) return authenticate(tag, asText(args[0]), asText(args[1]));
      if (name === 'AUTHENTICATE PLAIN' || (name === 'AUTHENTICATE' && asText(args[0]).toUpperCase() === 'PLAIN')) {
        const initial = args[name === 'AUTHENTICATE PLAIN' ? 0 : 1];
        if (initial) authenticatePlain(tag, asText(initial));
        else { plainTag = tag; send('+ '); }
        return;
      }
      send(tag + ' NO Log in first');
      return;
    }
    if (name === 'LIST' || name === 'LSUB') {
      if (['', '*', '%', 'INBOX'].includes(asText(args[1]).toUpperCase())) {
        const root = asText(args[1]) === '';
        send('* ' + name + (root ? ' (\\Noselect) "/" ""' : ' (\\HasNoChildren) "/" "INBOX"'));
      }
      return ok();
    }
    if (name === 'SELECT' || name === 'EXAMINE' || name === 'STATUS') {
      if (asText(args[0]).toUpperCase() !== 'INBOX') { send(tag + ' NO Unknown mailbox'); return; }
      const rows = bridge.snapshot();
      if (name === 'STATUS') {
        const values = { MESSAGES: rows.length, RECENT: 0, UNSEEN: rows.filter(row => !row.seen).length,
          UIDNEXT: bridge.nextUid(), UIDVALIDITY: bridge.validity };
        const fields = (args[1] ?? []).map(token => asText(token).toUpperCase()).filter(key => Object.hasOwn(values, key));
        send('* STATUS "INBOX" (' + fields.map(key => key + ' ' + values[key]).join(' ') + ')');
        return ok();
      }
      selected = rows;
      send('* FLAGS (\\Seen)');
      send('* OK [PERMANENTFLAGS ()] Read-only flags');
      send('* ' + rows.length + ' EXISTS');
      send('* 0 RECENT');
      send('* OK [UIDVALIDITY ' + bridge.validity + '] Mailbox identifier');
      send('* OK [UIDNEXT ' + bridge.nextUid() + '] Next message identifier');
      return send(tag + ' OK [READ-ONLY] ' + name + ' completed');
    }
    if (name === 'CLOSE' || name === 'UNSELECT') { selected = undefined; return ok(); }
    if (!selected) { send(tag + ' NO Select INBOX first'); return; }
    if (name === 'IDLE') {
      idle = { tag, timer: setInterval(updateSelection, 4000) };
      send('+ idling');
      return;
    }
    updateSelection();
    const uid = name.startsWith('UID ');
    try {
      if (name === 'SEARCH' || name === 'UID SEARCH') {
        const match = searchFilter(args, selected);
        const results = selected.flatMap((row, index) => match(row, index + 1) ? [uid ? row.uid : index + 1] : []);
        send('* SEARCH' + (results.length ? ' ' + results.join(' ') : ''));
        return ok();
      }
      if (name === 'FETCH' || name === 'UID FETCH') {
        const match = matchSequence(asText(args[0]), uid ? selected.at(-1)?.uid ?? 0 : selected.length);
        for (const [index, row] of selected.entries()) {
          if (socket.destroyed) return;
          if (!match(uid ? row.uid : index + 1)) continue;
          const values = await fetchFields(args[1], row, uid, bridge.read);
          const parts = [Buffer.from('* ' + (index + 1) + ' FETCH (')];
          for (const [i, value] of values.entries()) {
            if (Buffer.isBuffer(value)) parts.push(value);
            else parts.push(Buffer.from((i ? ' ' : '') + value));
          }
          parts.push(Buffer.from(')\r\n'));
          await new Promise(resolve => {
            if (socket.destroyed) return resolve();
            socket.write(Buffer.concat(parts), resolve);
          });
        }
        return ok();
      }
    } catch {
      send(tag + ' NO Requested mail data is unavailable or unsupported');
      return;
    }
    send(tag + ' NO Habibi Cart provides read-only mail access');
  }

  async function drain() {
    if (running) return;
    running = true;
    try {
      let endLine;
      while (!socket.destroyed && (endLine = input.indexOf('\r\n')) >= 0) {
        const line = input.slice(0, endLine);
        input = input.slice(endLine + 2);
        await command(line);
      }
    } catch {
      end();
    } finally {
      running = false;
    }
  }

  socket.on('data', bytes => {
    input += bytes.toString('utf8');
    if (input.length > 16_384) socket.destroy();
    else void drain();
  });
}

module.exports = { attachClient };
