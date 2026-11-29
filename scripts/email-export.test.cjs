const assert = require('node:assert/strict');
const { test } = require('node:test');
const { mkdtemp, readFile, rm, realpath, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { formatEmailAccounts } = require('../desktop/email-export.cjs');
const { parseImport } = require('../desktop/email-import.cjs');
const { createOutlook } = require('../desktop/outlook.cjs');

const accounts = [
  { id: 'a', provider: 'outlook', email: 'alpha@outlook.com', outlookPassword: 'outlook:password',
    backupEmail: 'backup@example.test', refreshToken: 'never-export-refresh-token' },
  { id: 'b', email: 'legacy@outlook.com', refreshToken: 'legacy-refresh-token' },
  { id: 'g', provider: 'gmail', email: 'backup@gmail.com', password: 'gmail-app-password' },
  { id: 'i', provider: 'icloud', email: 'backup@icloud.com', password: 'icloud-app-password' },
  { id: 'c', provider: 'custom', email: 'custom@example.test', password: 'custom:password',
    server: { host: 'imap.example.test', port: 993, security: 'tls' } }
];

test('export text round-trips provider imports and excludes authorization data', () => {
  const result = formatEmailAccounts(accounts);
  assert.equal(result.text, [
    'alpha@outlook.com:outlook:password:backup@example.test', 'legacy@outlook.com::',
    'backup@gmail.com:gmail-app-password', 'backup@icloud.com:icloud-app-password',
    'custom@example.test:custom:password', ''
  ].join('\r\n'));
  assert.equal(result.count, 5);
  assert.equal(result.missingPasswords, 1);
  assert.doesNotMatch(result.text, /refresh-token|imap\.example/);
  for (const account of accounts) {
    const [row] = parseImport({ provider: account.provider || 'outlook',
      text: formatEmailAccounts([account]).text, useOutlookPasswords: true, custom: account.server }, []);
    assert.equal(row.issue, undefined);
    assert.equal(row.email, account.email);
    assert.equal(row.outlookPassword || row.password || '', account.outlookPassword || account.password || '');
    assert.equal(row.backupEmail, account.backupEmail || '');
  }
  assert.throws(() => formatEmailAccounts([{ ...accounts[0], outlookPassword: 'cannot\nrepresent' }]), /line break/);
});

test('selected and all exports are local, cancellable, and leave saved account records unchanged', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'habibi-email-export-'));
  const storePath = path.join(directory, 'accounts.enc');
  const saved = JSON.stringify(accounts);
  await writeFile(storePath, saved);
  const exports = [];
  const revealed = [];
  let nextSave = async text => { exports.push(text); return true; };
  const service = createOutlook({ storePath,
    safeStorage: {
      isAsyncEncryptionAvailable: async () => true,
      getSelectedStorageBackend: () => 'test',
      encryptStringAsync: async value => Buffer.from(value),
      decryptStringAsync: async value => ({ result: value.toString() })
    },
    saveAccountExport: text => nextSave(text),
    displayAccountPassword: async entry => { revealed.push(entry); },
    fetch: () => { throw new Error('An export must not contact a provider.'); }
  });
  try {
    assert.deepEqual(await service.exportAccounts({ scope: 'selected', ids: ['b', 'a', 'a'] }),
      { cancelled: false, count: 2, missingPasswords: 1 });
    assert.equal(exports[0], formatEmailAccounts(accounts.slice(0, 2)).text);
    assert.deepEqual(await service.exportAccounts({ scope: 'all' }), { cancelled: false, count: 5, missingPasswords: 1 });
    assert.equal(exports[1], formatEmailAccounts(accounts).text);
    for (const input of [undefined, { scope: 'selected', ids: [] }, { scope: 'selected', ids: ['removed'] },
      { scope: 'selected', ids: [null] }, { scope: 'unexpected' }]) {
      await assert.rejects(service.exportAccounts(input));
    }
    assert.equal(exports.length, 2);
    nextSave = async () => false;
    assert.deepEqual(await service.exportAccounts({ scope: 'all' }), { cancelled: true, count: 0, missingPasswords: 0 });
    nextSave = async () => { throw new Error('Fixture disk error'); };
    await assert.rejects(service.exportAccounts({ scope: 'all' }), /Fixture disk error/);
    let finishSave;
    let saveStarted;
    const started = new Promise(resolve => { saveStarted = resolve; });
    nextSave = () => { saveStarted(); return new Promise(resolve => { finishSave = resolve; }); };
    const pending = service.exportAccounts({ scope: 'all' });
    await started;
    await assert.rejects(service.exportAccounts({ scope: 'all' }), /current account export/);
    const listed = await service.list();
    assert.equal(listed.length, 5);
    assert.doesNotMatch(JSON.stringify(listed), /outlook:password|gmail-app-password|refresh-token/);
    assert.equal(listed.find(item => item.id === 'a').hasLoginPassword, true);
    assert.equal(listed.find(item => item.id === 'g').hasAppPassword, true);
    assert.equal(await service.showSavedPassword({ id: 'a' }), true);
    assert.equal(await service.showSavedPassword({ id: 'g' }), true);
    assert.deepEqual(revealed, [
      { email: accounts[0].email, password: accounts[0].outlookPassword, outlook: true },
      { email: accounts[2].email, password: accounts[2].password, outlook: false }
    ]);
    assert.equal(await service.getSavedPassword({ id: 'a' }), accounts[0].outlookPassword);
    assert.equal(await service.getSavedPassword({ id: 'g' }), accounts[2].password);
    assert.deepEqual(await service.getSavedPasswords({ ids: ['a', 'b', 'g'] }), {
      a: accounts[0].outlookPassword,
      g: accounts[2].password
    });
    await assert.rejects(service.showSavedPassword({ id: 'b' }), /no saved password/);
    await assert.rejects(service.getSavedPassword({ id: 'b' }), /no saved password/);
    finishSave(true);
    await pending;
    assert.equal(await readFile(storePath, 'utf8'), saved);
  } finally {
    const target = await realpath(directory);
    assert.equal(path.dirname(target), await realpath(tmpdir()));
    assert.ok(path.basename(target).startsWith('habibi-email-export-'));
    await rm(target, { recursive: true, force: true });
  }
});
