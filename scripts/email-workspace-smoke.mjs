import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';
import { build } from 'vite';
import { proxies } from './email-sign-in-fixture.cjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const directory = await mkdtemp(path.join(tmpdir(), 'habibi-email-workspace-ui-'));
const profile = path.join(directory, 'profile');
const store = path.join(profile, 'outlook-accounts.enc');
const address = id => `${id}@example.test`;
const gmail = id => ({
  id, email: address(id), provider: 'gmail', imapReady: true, password: 'fixture-imap',
  server: { host: 'imap.gmail.com', port: 993, security: 'tls' }
});
const accounts = [
  { id: 'a', email: address('a'), provider: 'outlook', refreshToken: 'fixture-connected',
    outlookPassword: 'fixture-outlook-a', backupAccountId: 'backup', backupEmail: 'recovery@example.test' },
  ...['b', 'c', 'd', 'e', 'free', 'hidden'].map(id => ({
    id, email: address(id), provider: 'outlook', ...(id === 'b' && { backupAccountId: 'protected', outlookPassword: 'fixture:password-b' })
  })),
  gmail('protected'), gmail('backup')
];
const errors = [];
let desktop;
let page;
let main;
let nav;
let list;

async function launch() {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  desktop = await electron.launch({
    executablePath: path.join(root, 'node_modules/electron/dist/electron.exe'),
    args: [directory, `--user-data-dir=${profile}`], env
  });
  assert.equal(await desktop.evaluate(({ app }) => app.getPath('userData')), profile);
  page = await desktop.firstWindow();
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => errors.push(error.message));
  main = page.getByRole('main');
  nav = page.getByRole('navigation', { name: 'Inboxes' });
  list = main.getByLabel('Email accounts', { exact: true });
}

const row = id => list.getByRole('button', { name: new RegExp('^' + address(id).replaceAll('.', '\\.') + ' ') });
const check = id => list.getByRole('checkbox', { name: `Select ${address(id)}`, exact: true }).check();
const group = name => main.getByLabel('Filter account group', { exact: true }).selectOption({ label: name === 'All Accounts' ? 'All groups' : name });
const action = name => main.getByRole('button', { name, exact: true });
const menuItem = name => page.getByRole('menuitem', { name, exact: true });
const dialog = name => page.getByRole('dialog', { name, exact: true });
const selectAll = () => list.getByRole('checkbox', { name: 'Select all accounts in this view', exact: true }).check();
const checkedCount = async () => {
  const count = main.locator('.email-selection-count');
  return await count.count() ? Number.parseInt(await count.textContent(), 10) : 0;
};
const providerCheck = name => list.getByRole('checkbox', { name: `Select all ${name} accounts in this view`, exact: true });
const taskLog = () => desktop.evaluate(() => globalThis.workspaceTasks);

async function createGroup(name) {
  await action('Account actions').click();
  await menuItem('New Group').click();
  const modal = dialog('New account group');
  await modal.getByLabel('Group name').fill(name);
  await modal.getByRole('button', { name: 'Create group' }).click();
  await modal.waitFor({ state: 'hidden' });
}

async function assign(name) {
  await action('Account actions').click();
  await menuItem('Assign to group').click();
  const modal = dialog('Assign to group');
  await modal.getByLabel('Group', { exact: true }).selectOption({ label: name });
  await modal.getByRole('button', { name: 'Save group' }).click();
  await modal.waitFor({ state: 'hidden' });
}

async function reviewRemoval() {
  await action('Account actions').click();
  await menuItem('Remove Accounts').click();
  return dialog('Remove Accounts');
}

try {
  await mkdir(profile);
  await writeFile(store, JSON.stringify(accounts));
  await writeFile(path.join(profile, 'email-proxies.enc'), JSON.stringify(proxies));
  await writeFile(path.join(directory, 'package.json'), JSON.stringify({ name: 'habibi-email-workspace-fixture', main: 'bootstrap.cjs' }));
  await writeFile(path.join(directory, 'bootstrap.cjs'), `
    const assert = require('node:assert/strict');
    const outlook = require(${JSON.stringify(path.join(root, 'desktop/outlook.cjs'))});
    const createOutlook = outlook.createOutlook;
    const events = globalThis.workspaceTasks = { starts: [], stops: [], requests: [], exports: [], cancelExport: false };
    require('electron').dialog.showSaveDialog = async (window, options) => {
      assert.ok(window);
      assert.equal(options.title, 'Export email accounts');
      assert.deepEqual(options.filters, [{ name: 'Account text file', extensions: ['txt'] }]);
      if (events.cancelExport) return { canceled: true };
      const filePath = require('node:path').join(${JSON.stringify(directory)}, 'export-' + events.exports.length + '.txt');
      events.exports.push(filePath);
      return { canceled: false, filePath };
    };
    class MockImap {
      mailbox = { exists: 0 };
      on() {}
      async connect() {}
      async mailboxOpen() {}
      close() {}
    }
    outlook.createOutlook = options => createOutlook({
      ...options,
      safeStorage: {
        isAsyncEncryptionAvailable: async () => true,
        getSelectedStorageBackend: () => 'test',
        encryptStringAsync: async value => Buffer.from(value),
        decryptStringAsync: async value => ({ result: value.toString() })
      },
      ImapClient: MockImap,
      async openExternal() { throw new Error('Unexpected external browser'); },
      async openLoginTask({ login, signal, onStatus }) {
        events.starts.push(login.email);
        onStatus({ wait: 'Waiting for a synthetic sign-in callback…' });
        await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
        events.stops.push(login.email);
      },
      async fetch(url, options) {
        const endpoint = new URL(url).pathname;
        events.requests.push([options.method ?? 'GET', endpoint]);
        if (endpoint.endsWith('/token')) {
          assert.equal(options.body.get('grant_type'), 'refresh_token');
          return Response.json({ access_token: 'fixture-mail-read', expires_in: 3600 });
        }
        assert.equal(endpoint, '/v1.0/me/mailFolders/inbox/messages');
        return Response.json({ value: [] });
      }
    });
    require(${JSON.stringify(path.join(root, 'desktop/main.cjs'))});
  `);
  await build({ root, build: { outDir: path.join(directory, 'dist'), emptyOutDir: true } });
  await launch();

  await nav.getByRole('button', { name: 'Inboxes', exact: true }).waitFor();
  assert.equal(await nav.locator('details, summary, [aria-expanded]').count(), 0);
  assert.equal(await nav.getByRole('button', { name: 'Inboxes' }).locator('svg').count(), 1);
  for (const name of ['Scan & Rules', 'Scan History']) {
    assert.equal(await nav.getByRole('button', { name, exact: true }).count(), 0);
  }
  await nav.getByRole('button', { name: 'Accounts', exact: true }).click();
  await action('Account filters').click();
  await main.getByRole('checkbox', { name: 'Group by provider', exact: true }).check();
  await row('a').waitFor();
  assert.equal(await main.getByRole('checkbox', { name: 'Select all accounts in this view', exact: true }).count(), 1);
  assert.equal(await main.getByText(/shown ·/).count(), 0);
  await check('b');
  await check('backup');
  assert.equal(await providerCheck('Outlook').evaluate(input => input.indeterminate), true);
  assert.equal(await providerCheck('Gmail').evaluate(input => input.indeterminate), true);
  await action('Collapse Outlook (7)').click();
  assert.equal(await row('a').isVisible(), false);
  assert.equal(await row('b').isVisible(), false);
  assert.equal(await action('Expand Outlook (7)').getAttribute('aria-expanded'), 'false');
  await row('backup').waitFor();
  assert.equal(await providerCheck('Outlook').evaluate(input => input.indeterminate), true);
  assert.equal(await list.getByRole('checkbox', { name: `Select ${address('backup')}` }).isChecked(), true);
  await providerCheck('Outlook').check();
  assert.equal(await checkedCount(), 8);
  assert.equal(await providerCheck('Outlook').evaluate(input => input.indeterminate), false);
  assert.equal(await row('a').isVisible(), false);
  assert.equal(await list.getByRole('checkbox', { name: `Select ${address('protected')}` }).isChecked(), false);
  await providerCheck('Outlook').uncheck();
  assert.equal(await checkedCount(), 1);
  await action('Account actions').click();
  assert.equal(await menuItem('Remove Account').count(), 1);
  assert.equal(await menuItem('Remove Accounts').count(), 0);
  await page.keyboard.press('Escape');
  const selectedPane = main.getByRole('region', { name: 'Email details', exact: true });
  await selectedPane.getByText(address('backup'), { exact: true }).waitFor();
  await action('Collapse Gmail (2)').focus();
  await page.keyboard.press('Enter');
  assert.equal(await row('backup').isVisible(), false);
  await selectedPane.getByText(address('backup'), { exact: true }).waitFor();
  await providerCheck('Gmail').check();
  assert.equal(await checkedCount(), 2);
  await action('Account actions').click();
  await menuItem('Remove Accounts').click();
  assert.deepEqual((await dialog('Remove Accounts').getByRole('heading', { name: 'Accounts to remove' })
    .locator('..').getByRole('listitem').allTextContents()).sort(), [address('backup'), address('protected')]);
  assert.equal(await dialog('Remove Accounts').getByRole('button', { name: 'Remove 2 accounts', exact: true }).isEnabled(), true);
  await dialog('Remove Accounts').getByRole('button', { name: 'Cancel' }).click();
  await providerCheck('Gmail').uncheck();
  await action('Expand Gmail (2)').click();
  await action('Expand Outlook (7)').click();
  assert.equal(await checkedCount(), 0);
  assert.equal(await action('Collapse Outlook (7)').getAttribute('aria-expanded'), 'true');
  console.log('PASS: collapsed provider checkboxes select only their filtered accounts, partial selection is shown, bulk review is scoped, and the selected inbox stays open.');
  await row('b').click();
  await action('Account actions').click();
  for (const name of ['Run Task', 'Edit Account', 'Choose Backup Inbox', 'Run with browser visible', 'Reset Login Task', 'Use next proxy in group', 'Remove Account']) {
    assert.equal(await menuItem(name).isVisible(), true, name);
  }
  await page.keyboard.press('Escape');
  await row('a').click();
  await action('Refresh inbox').waitFor();
  await action('Account actions').click();
  assert.equal(await action('Refresh inbox').count(), 1);
  assert.equal(await menuItem('Refresh inbox').count(), 0);
  assert.equal(await menuItem('Run Task').count(), 0);
  await page.keyboard.press('Escape');
  console.log('PASS: Inboxes is one navigation item and the current inbox has one Refresh action.');

  await action('Collapse Outlook (7)').click();
  await providerCheck('Outlook').check();
  await action('Export accounts').click();
  let exportDialog = dialog('Export accounts');
  assert.equal(await exportDialog.getByRole('radio', { name: 'Selected accounts (7)', exact: true }).isChecked(), true);
  await exportDialog.getByText(/includes saved passwords in plain text/).waitFor();
  await exportDialog.getByRole('button', { name: 'Save text file' }).click();
  await exportDialog.waitFor({ state: 'hidden' });
  let exported = await readFile((await taskLog()).exports[0], 'utf8');
  assert.equal(exported.trim().split('\r\n').length, 7);
  assert.ok(exported.includes('a@example.test:fixture-outlook-a:recovery@example.test\r\n'));
  assert.ok(exported.includes('b@example.test:fixture:password-b:\r\n'));
  assert.ok(exported.includes('c@example.test::\r\n'));
  assert.doesNotMatch(exported, /fixture-connected|fixture-imap/);
  await action('Expand Outlook (7)').click();
  await main.getByRole('searchbox', { name: 'Search accounts' }).fill(address('b'));
  await action('Export accounts').click();
  exportDialog = dialog('Export accounts');
  assert.equal(await exportDialog.getByRole('radio', { name: 'Selected accounts (0)', exact: true }).isEnabled(), false);
  assert.equal(await exportDialog.getByRole('radio', { name: 'All saved accounts (9)', exact: true }).isChecked(), true);
  await desktop.evaluate(() => { globalThis.workspaceTasks.cancelExport = true; });
  await exportDialog.getByRole('button', { name: 'Save text file' }).click();
  await exportDialog.getByRole('button', { name: 'Save text file' }).waitFor({ state: 'visible' });
  assert.equal((await taskLog()).exports.length, 1);
  await desktop.evaluate(() => { globalThis.workspaceTasks.cancelExport = false; });
  await exportDialog.getByRole('button', { name: 'Save text file' }).click();
  await exportDialog.waitFor({ state: 'hidden' });
  exported = await readFile((await taskLog()).exports[1], 'utf8');
  assert.equal(exported.trim().split('\r\n').length, 9);
  assert.ok(exported.includes('backup@example.test:fixture-imap\r\n'));
  assert.ok(exported.includes('protected@example.test:fixture-imap\r\n'));
  assert.equal(await readFile(store, 'utf8'), JSON.stringify(accounts));
  await main.getByRole('searchbox', { name: 'Search accounts' }).clear();
  console.log('PASS: native export writes selected collapsed rows or all saved accounts, cancellation is harmless, and passwords stay out of renderer responses.');

  await createGroup('Operations');
  await group('All Accounts');
  await row('a').click();
  await assign('Operations');
  await createGroup('Queue');
  await group('All Accounts');
  for (const id of ['b', 'c', 'd', 'e', 'protected']) await check(id);
  await assign('Queue');
  await group('Queue');
  for (const id of ['b', 'c', 'd', 'e', 'protected']) await row(id).waitFor();
  assert.equal(await row('a').count(), 0);
  assert.equal(await row('hidden').count(), 0);
  await selectAll();
  assert.equal(await checkedCount(), 5);
  await group('Operations');
  await row('a').waitFor();
  assert.equal(await checkedCount(), 0);
  assert.equal(await row('b').count(), 0);
  await desktop.close();
  desktop = undefined;
  await launch();
  await nav.getByRole('button', { name: 'Accounts', exact: true }).click();
  await action('Account filters').click();
  await main.getByRole('checkbox', { name: 'Group by provider', exact: true }).check();
  await group('Operations');
  await row('a').waitFor();
  assert.equal(await row('b').count(), 0);
  await group('Queue');
  await row('protected').waitFor();
  assert.equal(await row('a').count(), 0);
  await selectAll();
  const search = main.getByRole('searchbox', { name: 'Search accounts' });
  await search.fill(address('b'));
  await row('b').waitFor();
  assert.equal(await checkedCount(), 0);
  assert.equal(await row('c').count(), 0);
  await selectAll();
  await action('Account actions').click();
  await menuItem('Remove Account').click();
  assert.deepEqual(await dialog('Remove Account').getByRole('listitem').allTextContents(), [address('b')]);
  await dialog('Remove Account').getByRole('button', { name: 'Cancel' }).click();
  await search.clear();
  await selectAll();
  const statusFilter = main.getByLabel('Filter account status');
  await statusFilter.selectOption('Connected');
  await row('protected').waitFor();
  assert.equal(await checkedCount(), 0);
  assert.equal(await row('b').count(), 0);
  await statusFilter.selectOption('all');
  console.log('PASS: single and mixed group assignments survive relaunch, and group, search and status changes clear checked rows.');

  await selectAll();
  await action('Run Task (4 of 5)').click();
  await list.getByRole('button', { name: `${address('b')} Signing in`, exact: true }).waitFor();
  await list.getByRole('button', { name: `${address('e')} Queued`, exact: true }).waitFor();
  await row('c').click();
  await action('Stop Task').click();
  await list.getByRole('button', { name: `${address('c')} Pending`, exact: true }).waitFor();
  assert.deepEqual((await taskLog()).stops, []);
  await check('b');
  await check('d');
  await check('protected');
  let review = await reviewRemoval();
  await review.getByText(`${address('b')} · Microsoft sign-in is running.`, { exact: true }).waitFor();
  await review.getByText(`${address('d')} · Microsoft sign-in is queued.`, { exact: true }).waitFor();
  await review.getByText(`${address('protected')} · This inbox is linked to a running or queued sign-in.`, { exact: true }).waitFor();
  assert.equal(await review.getByRole('button', { name: 'Remove 0 accounts' }).isEnabled(), false);
  await review.getByRole('button', { name: 'Cancel' }).click();
  await action('Stop Tasks (2 of 3)').click();
  await list.getByRole('button', { name: `${address('e')} Signing in`, exact: true }).waitFor();
  assert.deepEqual((await taskLog()).starts, [address('b'), address('e')]);
  assert.deepEqual((await taskLog()).stops, [address('b')]);

  await group('All Accounts');
  for (const id of ['e', 'free', 'backup']) await check(id);
  review = await reviewRemoval();
  await review.getByText(`${address('e')} · Microsoft sign-in is running.`, { exact: true }).waitFor();
  await review.getByText(`${address('a')} · linked to ${address('backup')}`, { exact: true }).waitFor();
  await review.getByText(/provider keeps the mailbox and its messages/).waitFor();
  assert.equal(await review.getByText(address('hidden'), { exact: true }).count(), 0);
  await review.getByRole('button', { name: 'Remove 2 accounts' }).click();
  await review.waitFor({ state: 'hidden' });
  assert.equal(await row('free').count(), 0);
  assert.equal(await row('backup').count(), 0);
  await row('hidden').waitFor();
  assert.deepEqual((await taskLog()).stops, [address('b')]);
  const saved = JSON.parse(await readFile(store, 'utf8'));
  assert.equal(saved.find(item => item.id === 'a').backupAccountId, undefined);
  assert.equal(saved.find(item => item.id === 'a').backupEmail, 'recovery@example.test');
  assert.equal(saved.find(item => item.id === 'b').backupAccountId, 'protected');
  assert.ok((await taskLog()).requests.every(([method, endpoint]) => method === 'GET' || endpoint.endsWith('/token')));
  await row('e').click();
  await action('Stop Task').click();
  await list.getByRole('button', { name: `${address('e')} Pending`, exact: true }).waitFor();
  console.log('PASS: scoped Stop preserves unrelated tasks and reviewed removal clears only the listed local accounts and links.');

  await group('Queue');
  for (const id of ['b', 'c', 'd']) await check(id);
  await action('Run Task (3 of 3)').click();
  await list.getByRole('button', { name: `${address('b')} Signing in`, exact: true }).waitFor();
  await action('Skip this account').click();
  await list.getByRole('button', { name: `${address('c')} Signing in`, exact: true }).waitFor();
  await action('Pause queue').click();
  await main.getByText('Queue paused. 0 connected in this run.', { exact: true }).waitFor();
  assert.deepEqual((await taskLog()).starts, ['b', 'e', 'b', 'c'].map(address));
  assert.deepEqual((await taskLog()).stops, ['b', 'e', 'b', 'c'].map(address));
  assert.deepEqual(errors, []);
  console.log('PASS: Skip advances sequentially and Pause stops the rest of the queue.');
} finally {
  await desktop?.close();
  const target = await realpath(directory);
  assert.equal(path.dirname(target), await realpath(tmpdir()));
  assert.ok(path.basename(target).startsWith('habibi-email-workspace-ui-'));
  await rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
