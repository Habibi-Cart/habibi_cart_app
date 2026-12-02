import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBatchAccountEntries,
  cleanDomainName,
  formatProxyLine,
  generateBirthdate,
  generateHandle,
  generateStandardPassword,
  generateBatchProfiles,
  parseBatchAccountEmailLines
} from '../src/utils/batchProfileGenerator';

test('cleanDomainName cleans leading @, spaces, and path suffixes', () => {
  assert.equal(cleanDomainName('  @example.com  '), 'example.com');
  assert.equal(cleanDomainName('TEST.ORG/path'), 'test.org');
  assert.equal(cleanDomainName('catchall.io'), 'catchall.io');
});

test('generateHandle formats handle as firstname.lastname<5-7 random digits>', () => {
  for (let i = 0; i < 50; i++) {
    const handle = generateHandle('John', 'Smith');
    const match = handle.match(/^john\.smith(\d{5,7})$/);
    assert.ok(match, `Handle "${handle}" did not match expected format`);
    const digits = match[1];
    assert.ok(digits.length >= 5 && digits.length <= 7, `Digits length was ${digits.length}`);
  }
});

test('generateStandardPassword produces 12-16 char passwords with mixed character types', () => {
  for (let i = 0; i < 50; i++) {
    const pass = generateStandardPassword(12, 16);
    assert.ok(pass.length >= 12 && pass.length <= 16, `Length was ${pass.length}`);
    assert.ok(/[a-z]/.test(pass), 'Missing lowercase');
    assert.ok(/[A-Z]/.test(pass), 'Missing uppercase');
    assert.ok(/\d/.test(pass), 'Missing digit');
    assert.ok(/[!@#$%&*]/.test(pass), 'Missing special character');
  }
});

test('generateBirthdate generates valid month, day, and adult year', () => {
  const currentYear = new Date().getFullYear();
  for (let i = 0; i < 50; i++) {
    const b = generateBirthdate();
    assert.ok(b.month >= 1 && b.month <= 12, `Invalid month: ${b.month}`);
    assert.ok(b.day >= 1 && b.day <= 31, `Invalid day: ${b.day}`);
    if ([2, 4, 6, 9, 11].includes(b.month)) {
      assert.ok(b.day <= (b.month === 2 ? 28 : 30), `Day too high for month ${b.month}: ${b.day}`);
    }
    assert.ok(b.year <= currentYear - 18, `Year too recent: ${b.year}`);
    assert.ok(b.year >= currentYear - 50, `Year too old: ${b.year}`);
  }
});

test('formatProxyLine formats as host:port:user:pass or host:port', () => {
  const authed = formatProxyLine({
    server: 'http://192.168.1.1:8080',
    username: 'myuser',
    password: 'mypassword'
  });
  assert.equal(authed, '192.168.1.1:8080:myuser:mypassword');

  const unauthed = formatProxyLine({
    server: 'socks5://proxy.example.com:1080'
  });
  assert.equal(unauthed, 'proxy.example.com:1080');
});

test('generateBatchProfiles produces expected batch with round-robin proxies and shared password', () => {
  const proxies = [
    { id: 'p1', server: 'http://1.1.1.1:8000', username: 'u1', password: 'pw1', groupId: 'g1' },
    { id: 'p2', server: 'http://2.2.2.2:8000', username: 'u2', password: 'pw2', groupId: 'g1' }
  ];

  const batch = generateBatchProfiles({
    count: 5,
    domain: 'catchall.com',
    passwordMode: 'shared',
    sharedPassword: 'SharedPassword123!',
    proxyGroupId: 'g1',
    availableProxies: proxies
  });

  assert.equal(batch.length, 5);
  for (const [index, profile] of batch.entries()) {
    assert.ok(profile.id, 'Missing id');
    assert.ok(profile.firstName, 'Missing firstName');
    assert.ok(profile.lastName, 'Missing lastName');
    assert.ok(profile.handle, 'Missing handle');
    assert.equal(profile.email, `${profile.handle}@outlook.com`);
    assert.equal(profile.backupEmail, `${profile.handle}@catchall.com`);
    assert.equal(profile.password, 'SharedPassword123!');
    assert.equal(profile.status, 'pending');
    assert.equal(profile.proxyGroupId, 'g1');
    assert.ok(profile.birthdate && profile.birthdate.month && profile.birthdate.day && profile.birthdate.year);

    // Verify round-robin proxies
    const expectedProxy = index % 2 === 0
      ? '1.1.1.1:8000:u1:pw1'
      : '2.2.2.2:8000:u2:pw2';
    assert.equal(profile.proxy, expectedProxy);
  }
});

test('generateBatchProfiles with random passwords generates unique random passwords', () => {
  const batch = generateBatchProfiles({
    count: 10,
    domain: 'mydomain.test',
    passwordMode: 'random'
  });

  assert.equal(batch.length, 10);
  const passwords = new Set(batch.map(p => p.password));
  assert.ok(passwords.size >= 8, 'Expected random passwords to be mostly distinct');
  for (const profile of batch) {
    assert.ok(profile.password.length >= 12 && profile.password.length <= 16);
    assert.equal(profile.proxy, undefined);
  }
});

test('generateBatchProfiles attaches imapAccountId and imapEmail when provided', () => {
  const batch = generateBatchProfiles({
    count: 2,
    domain: 'catchall.com',
    passwordMode: 'shared',
    sharedPassword: 'Password123!',
    imapAccountId: 'acc-imap-123',
    imapEmail: 'verifier@icloud.com'
  });

  assert.equal(batch.length, 2);
  for (const item of batch) {
    assert.equal(item.imapAccountId, 'acc-imap-123');
    assert.equal(item.imapEmail, 'verifier@icloud.com');
  }
});

test('parseBatchAccountEmailLines parses email:password and bare emails while skipping duplicates and invalid rows', () => {
  const raw = [
    '  Alice@Example.com:Pass:WithColon1!  ',
    'bob@example.com',
    'alice@example.com:DuplicateIgnored!',
    'existing@example.com:KeepOut!',
    'not-an-email',
    '',
    'carol@example.com:Secret99!'
  ].join('\n');

  const parsed = parseBatchAccountEmailLines(raw, new Set(['existing@example.com']));
  assert.equal(parsed.entries.length, 3);
  assert.deepEqual(parsed.entries[0], { email: 'alice@example.com', password: 'Pass:WithColon1!' });
  assert.deepEqual(parsed.entries[1], { email: 'bob@example.com', password: '' });
  assert.deepEqual(parsed.entries[2], { email: 'carol@example.com', password: 'Secret99!' });
  assert.equal(parsed.withoutPasswordCount, 1);
  assert.equal(parsed.duplicateCount, 2);
  assert.deepEqual(parsed.invalidLines, ['not-an-email']);
});

test('buildBatchAccountEntries randomizes names & birthdates, preserves pasted passwords, applies shared/random fallback, and rotates proxies', () => {
  const entries = [
    { email: 'one@example.com', password: 'PastedPassword1!' },
    { email: 'two@example.com', password: '' },
    { email: 'three@example.com', password: '' }
  ];
  const proxyLines = ['192.0.2.10:8000:u1:p1', '192.0.2.11:8000:u2:p2'];

  const withShared = buildBatchAccountEntries({
    entries,
    passwordMode: 'shared',
    sharedPassword: 'SharedFallback99!',
    needsPassword: true,
    proxyGroupId: 'grp-1',
    proxyLines
  });
  assert.equal(withShared.length, 3);
  assert.equal(withShared[0].password, 'PastedPassword1!');
  assert.equal(withShared[1].password, 'SharedFallback99!');
  assert.equal(withShared[2].password, 'SharedFallback99!');
  assert.equal(withShared[0].proxy, proxyLines[0]);
  assert.equal(withShared[1].proxy, proxyLines[1]);
  assert.equal(withShared[2].proxy, proxyLines[0]);
  for (const item of withShared) {
    assert.ok(item.firstName.length > 0);
    assert.ok(item.lastName.length > 0);
    assert.ok(item.birthdate.month >= 1 && item.birthdate.month <= 12);
    assert.ok(item.birthdate.day >= 1 && item.birthdate.day <= 31);
    assert.equal(item.proxyGroupId, 'grp-1');
  }

  const withRandom = buildBatchAccountEntries({
    entries,
    passwordMode: 'random',
    needsPassword: true
  });
  assert.equal(withRandom[0].password, 'PastedPassword1!');
  assert.ok(withRandom[1].password && withRandom[1].password.length >= 12);
  assert.ok(withRandom[2].password && withRandom[2].password.length >= 12);

  const withoutPasswordRequired = buildBatchAccountEntries({
    entries,
    passwordMode: 'random',
    needsPassword: false
  });
  assert.equal(withoutPasswordRequired[0].password, 'PastedPassword1!');
  assert.equal(withoutPasswordRequired[1].password, undefined);
});
