import test from 'node:test';
import assert from 'node:assert/strict';
import type { EmailAccount } from '../src/types/desktop';
import { emailAccountStatus, normalizeEmailView, scopeInboxes, sortEmailAccounts, sortedEmailProviders } from '../src/utils/emailView';

const account = (id: string, email: string, changes: Partial<EmailAccount> = {}): EmailAccount => ({ id, email, provider: 'outlook', connected: true, hasLoginPassword: false, ...changes });
const sample = [account('z', 'Zoe10@example.test'), account('a', 'amy@example.test', { provider: 'gmail' }), account('z2', 'zoe2@example.test', { provider: 'custom' }), account('b', 'bob@example.test', { provider: 'icloud', connected: false })];
const ids = (accounts: readonly EmailAccount[]) => accounts.map(a => a.id);
const sort = (sortBy: 'email' | 'provider' | 'status' | 'refreshed', direction: 'asc' | 'desc' = 'asc', refreshedAt = {}) => sortEmailAccounts(sample, { sortBy, direction, refreshedAt }, emailAccountStatus);

test('alphabetical account sorting is case-insensitive, natural, reversible and does not mutate account data', () => {
  const before = structuredClone(sample);
  assert.deepEqual(ids(sort('email')), ['a', 'b', 'z2', 'z']);
  assert.deepEqual(ids(sort('email', 'desc')), ['z', 'z2', 'b', 'a']);
  assert.deepEqual(sample, before);
  const ties = [account('b', 'same@example.test'), account('a', 'same@example.test')];
  assert.deepEqual(ids(sortEmailAccounts(ties, { sortBy: 'email', direction: 'asc', refreshedAt: {} }, emailAccountStatus)), ['a', 'b']);
});
test('provider sorting uses displayed names for both grouped and flat lists', () => {
  assert.deepEqual(ids(sort('provider')), ['z2', 'a', 'b', 'z']);
  assert.deepEqual(ids(sort('provider', 'desc')), ['z', 'b', 'a', 'z2']);
  assert.deepEqual(sortedEmailProviders('provider', 'asc'), ['custom', 'gmail', 'icloud', 'outlook']);
  assert.deepEqual(sortedEmailProviders('provider', 'desc'), ['outlook', 'icloud', 'gmail', 'custom']);
  assert.deepEqual(sortedEmailProviders('email', 'asc'), ['outlook', 'gmail', 'icloud', 'custom']);
  assert.deepEqual(ids(sortEmailAccounts(sample, { sortBy: 'email', direction: 'asc', refreshedAt: {}, grouped: true }, emailAccountStatus)), ['z', 'a', 'b', 'z2']);
});
test('connection sorting places known states in a useful order and retains setup-needed distinctions', () => {
  const rows = [account('failed', 'f@example.test', { connected: false }), account('pending', 'p@example.test', { connected: false }), account('setup', 's@example.test', { outlookSetupComplete: false }), account('connected', 'c@example.test')];
  const status = (a: EmailAccount) => emailAccountStatus(a, a.id === 'failed');
  assert.deepEqual(ids(sortEmailAccounts(rows, { sortBy: 'status', direction: 'asc', refreshedAt: {} }, status)), ['connected', 'setup', 'pending', 'failed']);
  assert.deepEqual(ids(sortEmailAccounts(rows, { sortBy: 'status', direction: 'desc', refreshedAt: {} }, status)), ['failed', 'pending', 'setup', 'connected']);
});
test('last-refreshed sorting keeps never-refreshed accounts last in either direction and uses deterministic ties', () => {
  assert.deepEqual(ids(sort('refreshed', 'desc', { a: 100, b: 200 })), ['b', 'a', 'z2', 'z']);
  assert.deepEqual(ids(sort('refreshed', 'asc', { a: 100, b: 200 })), ['a', 'b', 'z2', 'z']);
  assert.deepEqual(ids(sort('refreshed', 'desc', { a: 100, b: 100 })), ['a', 'b', 'z2', 'z']);
});
test('saved view validation handles malformed preferences, rejects injected metadata and bounds remembered state', () => {
  for (const input of [null, 'invalid', [], 12]) assert.deepEqual(normalizeEmailView(input), normalizeEmailView(null));
  const normalized = normalizeEmailView({ sortBy: 'password', direction: 'sideways', statusFilter: 'Unknown', providerFilter: '__proto__', grouped: false,
    collapsedProviders: { outlook: true, gmail: 'yes', invented: true }, positions: { accounts: 456, invalid: -1, infinite: Infinity, overflow: 10000001 },
    refreshedAt: { real: 1234, invalid: -2, over: 8640000000000001 }, password: 'fixture-secret', messages: ['fixture-private'] });
  assert.equal(normalized.sortBy, 'email'); assert.equal(normalized.direction, 'asc'); assert.equal(normalized.providerFilter, 'all'); assert.equal(normalized.statusFilter, 'all');
  assert.equal(normalized.grouped, false); assert.deepEqual(normalized.collapsedProviders, { outlook: true });
  assert.deepEqual(normalized.positions, { accounts: 456 }); assert.deepEqual(normalized.refreshedAt, { real: 1234 });
  assert.ok(!JSON.stringify(normalized).includes('fixture-secret')); assert.ok(!JSON.stringify(normalized).includes('fixture-private'));
  const many = normalizeEmailView({ positions: Object.fromEntries(Array.from({ length: 100 }, (_, i) => ['inbox:' + i, i])) });
  assert.equal(Object.keys(many.positions).length, 52);
});

test('older email preferences seed the inbox picker independently of the account directory', () => {
  const migrated = normalizeEmailView({ selectedId: 'legacy-inbox', groupId: 'reference' });
  assert.equal(migrated.inboxAccountId, 'legacy-inbox');
  assert.equal(migrated.inboxGroupId, 'reference');
  assert.equal(migrated.inboxDomain, '');
  const cleared = normalizeEmailView({ ...migrated, inboxAccountId: '', inboxGroupId: '', inboxDomain: 'OUTLOOK.COM' });
  assert.equal(cleared.selectedId, 'legacy-inbox');
  assert.equal(cleared.inboxAccountId, '');
  assert.equal(cleared.inboxGroupId, '');
  assert.equal(cleared.inboxDomain, 'outlook.com');
});

test('inbox groups are scoped by address domain, including accounts with custom providers', () => {
  const rows = [account('a', 'Order@OUTLOOK.COM'), account('b', 'mail@brand.test', { provider: 'outlook' }),
    account('c', 'personal@gmail.com', { provider: 'gmail' }), account('d', 'team@brand.test', { provider: 'custom' })];
  const groups = [{ id: 'target', name: 'Target Only', accounts: ['a', 'd'] }, { id: 'personal', name: 'Personal', accounts: ['c'] }];
  assert.deepEqual(scopeInboxes(rows, groups, '', '').domains, ['brand.test', 'gmail.com', 'outlook.com']);
  const target = scopeInboxes(rows, groups, 'outlook.com', 'target');
  assert.deepEqual(target.groups.map(group => group.id), ['target']);
  assert.deepEqual(ids(target.accounts), ['a']);
  const changed = scopeInboxes(rows, groups, 'gmail.com', 'target');
  assert.deepEqual(changed.groups.map(group => group.id), ['personal']);
  assert.equal(changed.groupId, '');
  assert.deepEqual(ids(changed.accounts), ['c']);
  assert.deepEqual(ids(scopeInboxes(rows, groups, 'brand.test', '').accounts), ['b', 'd']);
});

const memory = new Map<string, string>(); let fail = false;
const localStorage = { getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => { if (fail) throw new Error('Fictional storage error'); memory.set(key, value); }, removeItem: (key: string) => memory.delete(key) };
Object.assign(globalThis, { localStorage });
const { useEmailView: store, flushEmailViewPreferences: flush, EMAIL_VIEW_KEY } = await import('../src/components/emails/emailViewPreferences');
const reset = () => { fail = false; store.setState({ preferences: normalizeEmailView(null), error: '' }); memory.clear(); };

test('sort, filters, selected inbox, provider collapse and independent scroll positions round-trip without account credentials', () => {
  reset(); const s = store.getState();
  s.setPreference('search', 'amy'); s.setPreference('statusFilter', 'Connected'); s.setPreference('providerFilter', 'gmail'); s.setPreference('groupId', 'g');
  s.setPreference('sortBy', 'refreshed'); s.setPreference('direction', 'desc'); s.setPreference('selectedId', 'a'); s.setPreference('collapsedProviders', previous => ({ ...previous, outlook: true }));
  s.rememberScroll('accounts', 500); s.rememberScroll('inbox:a', 700); s.rememberScroll('inbox:b', 1250); s.markRefreshed('a', 123456); flush();
  assert.deepEqual(normalizeEmailView(JSON.parse(memory.get(EMAIL_VIEW_KEY)!)), store.getState().preferences);
  assert.equal(memory.size, 1); assert.equal(store.getState().preferences.positions['inbox:a'], 700); assert.equal(store.getState().preferences.positions['inbox:b'], 1250);
});
test('changing sort or filters resets only the list position and never switches the selected inbox', () => {
  reset(); const s = store.getState(); s.setPreference('selectedId', 'chosen'); s.rememberScroll('accounts', 600); s.rememberScroll('inbox:chosen', 1400);
  s.setPreference('sortBy', 'provider');
  assert.equal(store.getState().preferences.positions.accounts, 0); assert.equal(store.getState().preferences.selectedId, 'chosen'); assert.equal(store.getState().preferences.positions['inbox:chosen'], 1400);
  s.rememberScroll('accounts', 900); s.setPreference('search', 'other'); assert.equal(store.getState().preferences.positions.accounts, 0);
});
test('refresh timestamps do not reset list or inbox positions and invalid timestamps are ignored', () => {
  reset(); const s = store.getState(); s.rememberScroll('accounts', 400); s.rememberScroll('inbox:a', 800); s.markRefreshed('a', 100); s.markRefreshed('b', NaN);
  assert.deepEqual(store.getState().preferences.refreshedAt, { a: 100 }); assert.equal(store.getState().preferences.positions.accounts, 400); assert.equal(store.getState().preferences.positions['inbox:a'], 800);
});
test('removed accounts and groups lose obsolete view references while remaining mailboxes keep their state', () => {
  reset(); const s = store.getState(); s.setPreference('groupId', 'removed'); s.setPreference('selectedId', 'removed'); s.markRefreshed('kept', 100); s.markRefreshed('removed', 200);
  s.rememberScroll('accounts', 500); s.rememberScroll('inbox:kept', 600); s.rememberScroll('inbox:removed', 900); s.reconcile(['kept'], ['other-group']);
  const view = store.getState().preferences;
  assert.equal(view.groupId, ''); assert.equal(view.selectedId, ''); assert.deepEqual(view.refreshedAt, { kept: 100 }); assert.deepEqual(view.positions, { accounts: 500, 'inbox:kept': 600 });
});
test('blocked preference storage retains the current view and shows feedback; retry saves it', () => {
  reset(); store.getState().setPreference('sortBy', 'status'); fail = true; flush();
  assert.equal(store.getState().preferences.sortBy, 'status'); assert.match(store.getState().error, /could not be saved/); assert.equal(memory.has(EMAIL_VIEW_KEY), false);
  fail = false; flush(); assert.equal(store.getState().error, ''); assert.equal(JSON.parse(memory.get(EMAIL_VIEW_KEY)!).sortBy, 'status');
});
