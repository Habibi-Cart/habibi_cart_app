import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';
import { build } from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));
const directory = await mkdtemp(path.join(tmpdir(), 'habibi-email-view-'));
const profile = path.join(directory, 'profile');
const archive = process.env.HABIBI_TEST_ASAR;
const accounts = [
  ...Array.from({ length: 100 }, (_, index) => ({
    id: 'mail-' + index, email: 'person' + String(99 - index).padStart(3, '0') + '@outlook.com', provider: 'outlook',
    refreshToken: 'fixture-read', deleteAuthorization: { refreshToken: 'fixture-delete' },
    ...(index === 99 && { outlookPassword: 'fixture-password', backupEmail: 'backup@example.test' })
  })),
  { id: 'gmail-pending', email: 'alpha@gmail.com', provider: 'gmail' },
  { id: 'gmail-connected', email: 'bravo@gmail.com', provider: 'gmail', imapReady: true, password: 'fixture-app-password' },
  { id: 'icloud-pending', email: 'delta@icloud.com', provider: 'icloud' },
  { id: 'custom-pending', email: 'echo@example.test', provider: 'custom' },
  { id: 'outlook-setup', email: 'setup@outlook.com', provider: 'outlook', refreshToken: 'fixture-read' },
  { id: 'outlook-pending', email: 'pending@outlook.com', provider: 'outlook' }
];
const groups = [
  { id: 'target', name: 'Target Only', accounts: Array.from({ length: 20 }, (_, index) => 'mail-' + (index + 80)) },
  { id: 'receipts', name: 'Receipts', accounts: ['gmail-connected'] }
];
const preferenceKey = 'habibi-email-view-v1';
let desktop, page;
const errors = [];
const list = () => page.getByLabel('Email accounts', { exact: true });
const row = id => list().locator('[data-account-id="' + id + '"]');
const ids = () => list().locator('[data-account-id]:visible').evaluateAll(rows => rows.map(item => item.getAttribute('data-account-id')));
const currentInbox = () => page.getByLabel('Current inbox', { exact: true });
const domain = () => page.getByLabel('Domain', { exact: true });
const group = () => page.getByLabel('Group', { exact: true });
const callCount = () => desktop.evaluate(() => globalThis.emailViewFixture.calls.length);
const reader = () => page.getByRole('region', { name: 'Message reader' });
const messageList = () => page.locator('.email-message-list-body');
const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const go = label => page.locator('aside').getByRole('button', { name: label, exact: true }).click();
const prefs = () => page.evaluate(key => JSON.parse(localStorage.getItem(key) || '{}'), preferenceKey);
const dialog = name => page.getByRole('dialog', { name, exact: true });
const createTab = () => page.getByRole('tab', { name: 'Create Emails' });
const createAccountsTab = () => page.getByRole('tab', { name: 'Create Accounts' });
const connectedTab = () => page.getByRole('tab', { name: 'Connected Accounts' });

async function launch() {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  desktop = await electron.launch({ executablePath: path.join(root, 'node_modules/electron/dist/electron.exe'),
    args: [directory, '--user-data-dir=' + profile], env, timeout: 30000 });
  assert.equal(await desktop.evaluate(({ app }) => app.getPath('userData')), profile);
  page = await desktop.firstWindow();
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(groups => {
    if (!localStorage.getItem('habibi-email-groups')) localStorage.setItem('habibi-email-groups', JSON.stringify(groups));
  }, groups);
}

async function scroll(element, top) {
  await element.evaluate((node, position) => {
    node.scrollTop = position;
    node.dispatchEvent(new Event('scroll', { bubbles: true }));
  }, top);
  await settle();
}

async function addTask(email) {
  const form = dialog('Add email task');
  await page.locator('.email-header').getByRole('button', { name: 'Add Task', exact: true }).click();
  await form.getByRole('button', { name: 'Single task', exact: true }).click();
  await form.getByLabel('Requested Outlook Email', { exact: true }).fill(email);
  await form.getByRole('button', { name: 'Add task', exact: true }).click();
}

async function addCreationGroup(name) {
  await page.getByRole('region', { name: 'Groups', exact: true }).getByRole('button', { name: 'Add group', exact: true }).click();
  const form = dialog('New creation group');
  await form.getByLabel('Group name').fill(name);
  await form.getByRole('button', { name: 'Create group', exact: true }).click();
}

try {
  await mkdir(profile);
  await writeFile(path.join(profile, 'outlook-accounts.enc'), JSON.stringify(accounts));
  await writeFile(path.join(directory, 'package.json'), JSON.stringify({ name: 'habibi-email-view-fixture', main: 'bootstrap.cjs' }));
  await writeFile(path.join(directory, 'bootstrap.cjs'), [
    "const electron = require('electron');",
    archive ? 'electron.app.getAppPath = () => ' + JSON.stringify(archive) + ';' : '',
    'const outlook = require(' + JSON.stringify(path.join(root, 'desktop/outlook.cjs')) + ');',
    "const create = outlook.createOutlook;",
    "const fixture = globalThis.emailViewFixture = { calls: [], failId: null, passwordDialog: null };",
    "electron.dialog.showMessageBox = async (window, options) => { fixture.passwordDialog = { title: options.title, size: options.detail.length }; return { response: 0 }; };",
    "const safeStorage = { isAsyncEncryptionAvailable: async () => true, getSelectedStorageBackend: () => 'test', encryptStringAsync: async value => Buffer.from(value), decryptStringAsync: async value => ({ result: value.toString() }) };",
    "outlook.createOutlook = options => {",
    "  const service = create({ ...options, safeStorage, fetch() { throw Error('Unexpected network request in email view fixture'); } });",
    "  return { ...service, async inboxPage({ id }) {",
    "    fixture.calls.push(id);",
    "    await new Promise(resolve => setTimeout(resolve, 35));",
    "    if (fixture.failId === id) throw Error('Synthetic refresh failure');",
    "    return { messages: Array.from({ length: 60 }, (_, index) => ({ id: id + '-message-' + index, subject: index ? 'Order update ' + index : 'Your Target order is out for delivery', from: 'Target <orders@example.test>', receivedAt: '2026-11-21T12:00:00Z', preview: index ? 'Your order status changed.' : 'Your package is expected to arrive today.', isRead: index > 1 })), nextCursor: null };",
    "  }, async readMessage({ id }) {",
    "    return '[Target Logo] <https://orders.example.test/logo>\\nYour package is expected to arrive today.\\n\\nOrder #912000000000001\\nTracking # 1Z0000000000000000\\n\\nMailbox ' + id;",
    "  } };",
    "};",
    'require(' + JSON.stringify(path.join(root, 'desktop/main.cjs')) + ');'
  ].join('\n'));
  if (!archive) await build({ root, build: { outDir: path.join(directory, 'dist'), emptyOutDir: true }, logLevel: 'error' });

  await launch();
  await go('Emails');
  await domain().selectOption('outlook.com');
  await group().selectOption('target');
  assert.equal(await currentInbox().locator('option').count(), 20);
  assert.equal(await page.getByRole('tablist', { name: 'Email accounts' }).count(), 0);
  await currentInbox().selectOption('mail-99');
  await reader().locator('.email-message-text').waitFor();
  assert.match(await reader().textContent(), /912000000000001/);
  assert.doesNotMatch(await reader().locator('.email-message-text').textContent(), /Target Logo|https:/);
  await page.getByRole('button', { name: 'Show original text' }).click();
  assert.match(await reader().locator('.email-original-text').textContent(), /Target Logo/);
  await page.getByRole('button', { name: 'Show clean text' }).click();
  await scroll(messageList(), 710);

  await domain().selectOption('gmail.com');
  assert.deepEqual(await group().locator('option').allTextContents(), ['All groups', 'Receipts']);
  assert.equal(await group().inputValue(), '');
  assert.equal(await currentInbox().inputValue(), 'gmail-connected');
  await reader().locator('.email-message-text').waitFor();
  await domain().selectOption('outlook.com');
  await group().selectOption('target');
  await currentInbox().selectOption('mail-99');
  await reader().locator('.email-message-text').waitFor();
  await settle();
  assert.ok(Math.abs(await messageList().evaluate(node => node.scrollTop) - 710) < 3);
  const beforeDirectory = await callCount();

  await go('Emails');
  await connectedTab().click();
  await connectedTab().waitFor();
  assert.equal((await ids())[0], 'gmail-pending');
  await page.getByRole('button', { name: 'Next page' }).click();
  assert.match(await page.locator('.email-directory-footer').textContent(), /26–50/);
  await page.getByRole('button', { name: 'Previous page' }).click();
  await page.getByRole('button', { name: 'Account filters', exact: true }).click();
  await page.getByLabel('Filter account domain', { exact: true }).selectOption('outlook.com');
  await page.getByLabel('Search accounts', { exact: true }).fill('person000');
  await row('mail-99').getByRole('button').click();
  const details = page.getByRole('region', { name: 'Email details' });
  assert.match(await details.textContent(), /backup@example\.test/);
  assert.match(await details.textContent(), /Target Only/);
  assert.doesNotMatch(await details.textContent(), /fixture-password/);
  await details.getByRole('button', { name: 'Show saved password' }).click();
  await details.locator('.email-password-value').waitFor();
  assert.equal(await details.locator('.email-password-value').textContent(), 'fixture-password');
  assert.equal(await details.getByRole('button', { name: 'Hide saved password' }).count(), 1);
  await page.getByLabel('Sort accounts by', { exact: true }).selectOption('refreshed');
  assert.equal(await callCount(), beforeDirectory, 'Directory sorting does not refresh mail.');
  await details.getByRole('button', { name: 'Open inbox' }).click();
  assert.equal(await domain().inputValue(), 'outlook.com');
  assert.equal(await group().inputValue(), 'target');
  assert.equal(await currentInbox().inputValue(), 'mail-99');
  await reader().locator('.email-message-text').waitFor();

  await page.waitForFunction(key => JSON.parse(localStorage.getItem(key) || '{}').refreshedAt?.['mail-99'] > 0, preferenceKey);
  const refreshed = (await prefs()).refreshedAt['mail-99'];
  await desktop.evaluate(() => globalThis.emailViewFixture.failId = 'mail-99');
  await page.getByRole('button', { name: 'Refresh inbox', exact: true }).click();
  await page.getByText('Could not complete the email account request. Try again shortly.', { exact: true }).waitFor();
  assert.equal((await prefs()).refreshedAt['mail-99'], refreshed);
  await desktop.evaluate(() => globalThis.emailViewFixture.failId = null);
  await page.getByRole('button', { name: 'Refresh inbox', exact: true }).click();
  await page.getByText('Could not complete the email account request. Try again shortly.', { exact: true }).waitFor({ state: 'hidden' });

  await go('Emails');
  await connectedTab().click();
  assert.equal(await page.getByLabel('Search accounts', { exact: true }).inputValue(), 'person000');
  await page.getByLabel('Search accounts', { exact: true }).fill('');
  await page.getByLabel('Filter account domain', { exact: true }).selectOption('gmail.com');
  await page.getByRole('checkbox', { name: 'Group by provider', exact: true }).check();
  await page.getByRole('button', { name: 'Collapse Gmail (2)', exact: true }).click();
  assert.equal(await row('gmail-pending').isVisible(), false);
  await page.getByRole('button', { name: 'Expand Gmail (2)', exact: true }).click();
  await row('gmail-connected').getByRole('button').click();
  assert.match(await details.textContent(), /Saved app password/);
  assert.doesNotMatch(await details.textContent(), /Backup email|fixture-app-password/);
  await page.getByLabel('Filter account domain', { exact: true }).selectOption('outlook.com');
  await page.getByLabel('Search accounts', { exact: true }).fill('person000');
  await row('mail-99').getByRole('button').click();

  await go('Creator');
  await createTab().click();
  const groupPanel = () => page.getByRole('region', { name: 'Groups', exact: true });
  const addTaskButton = page.locator('.email-header').getByRole('button', { name: 'Add Task', exact: true });
  assert.equal(await addTaskButton.isEnabled(), true);
  await addCreationGroup('Outlook 11/27');
  assert.equal(await addTaskButton.isEnabled(), true);
  assert.equal(await page.getByRole('region', { name: 'Email creation tasks', exact: true })
    .getByRole('button', { name: 'Add task', exact: false }).count(), 0);
  for (const name of ['done', 'person000', 'failed', 'waiting', 'next']) await addTask(name + '@outlook.com');
  for (const name of ['done', 'person000', 'failed']) {
    await page.getByRole('button', { name: 'Actions for ' + name + '@outlook.com', exact: true }).click();
    await page.getByRole('menuitem', { name: name === 'failed' ? 'Mark as Failed' : 'Mark as Completed', exact: true }).click();
  }
  const taskPanel = () => page.getByRole('region', { name: 'Email creation tasks', exact: true });
  await taskPanel().getByText('2 pending tasks', { exact: true }).waitFor();
  await page.getByRole('button', { name: '2 completed tasks in Outlook 11/27', exact: true }).click();
  await taskPanel().getByText('done@outlook.com', { exact: true }).waitFor();
  const disconnectedTask = taskPanel().getByText('done@outlook.com', { exact: true }).locator('xpath=ancestor::tr');
  const connectedTask = taskPanel().getByText('person000@outlook.com', { exact: true }).locator('xpath=ancestor::tr');
  assert.match(await disconnectedTask.textContent(), /Email not connected/);
  assert.equal(await disconnectedTask.getByRole('button', { name: 'Add and connect to Connected Emails for done@outlook.com', exact: true }).count(), 1);
  assert.match(await connectedTask.textContent(), /Email connected/);
  assert.equal(await connectedTask.getByRole('button', { name: 'Open inbox for person000@outlook.com', exact: true }).count(), 1);
  await page.getByRole('button', { name: '1 failed task in Outlook 11/27', exact: true }).click();
  await taskPanel().getByText('failed@outlook.com', { exact: true }).waitFor();
  await page.getByRole('button', { name: '2 pending tasks in Outlook 11/27', exact: true }).click();
  assert.equal(await taskPanel().getByText('done@outlook.com', { exact: true }).count(), 0);

  await page.evaluate(() => localStorage.setItem('habibi-retailer-creation-v1', JSON.stringify([
    { id: 'target-links', retailer: 'target', name: 'Target connected', tasks: [
      { id: 'target-done-link', retailer: 'target', email: 'done@outlook.com', addedAt: Date.now(), status: 'completed' }
    ] },
    { id: 'topps-links', retailer: 'topps', name: 'Topps connected', tasks: [
      { id: 'topps-done-link', retailer: 'topps', email: 'done@outlook.com', addedAt: Date.now(), status: 'completed' }
    ] }
  ])));
  await page.reload();
  await go('Creator');
  await createTab().click();
  await page.getByRole('button', { name: '2 completed tasks in Outlook 11/27', exact: true }).click();
  const multiConnectionTask = taskPanel().getByText('done@outlook.com', { exact: true }).locator('xpath=ancestor::tr');
  await multiConnectionTask.getByRole('button', { name: '2 accounts connected', exact: true }).click();
  const connections = dialog('Connections — done@outlook.com');
  await connections.waitFor();
  assert.equal(await connections.getByText('Target', { exact: true }).count(), 1);
  assert.equal(await connections.getByText('Topps', { exact: true }).count(), 1);
  assert.equal(await connections.getByText('Connected', { exact: true }).count(), 2);
  await page.screenshot({ path: path.join(root, 'build', 'email-creation-connections-light.png') });
  await connections.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: '2 pending tasks in Outlook 11/27', exact: true }).click();

  await addCreationGroup('Test batch fixture');
  const savedCreationQueue = () => page.evaluate(() => localStorage.getItem('habibi-email-creation-v1'));
  const beforePreview = await savedCreationQueue();
  const beforeBatchInboxCalls = await callCount();
  const batchForm = dialog('Add email task');
  await addTaskButton.click();
  await batchForm.getByRole('button', { name: 'Batch generator', exact: true }).click();
  const count = batchForm.getByLabel(/Count/);
  await count.fill('10');
  await batchForm.getByLabel('Backup Domain (Catch-all / test)', { exact: true }).fill('inbox.test');
  await batchForm.getByRole('button', { name: 'Next: Review Accounts', exact: true }).click();
  const batchPreview = batchForm.getByRole('region', { name: 'Generated accounts review', exact: true });
  await batchPreview.waitFor();
  const sampleEmails = await batchPreview.locator('tbody td:nth-child(2)').allTextContents();
  assert.equal(sampleEmails.length, 10);
  assert.equal(new Set(sampleEmails).size, 10);
  assert.ok(sampleEmails.every(email => email.endsWith('@outlook.com')));
  assert.equal(await savedCreationQueue(), beforePreview, 'The preview leaves the saved queue untouched.');
  await batchForm.getByRole('button', { name: 'Save Accounts to Queue', exact: true }).click();
  await taskPanel().getByText('10 pending tasks', { exact: true }).waitFor();
  assert.deepEqual(await taskPanel().locator('tbody .email-col-account > div:first-child > span:first-child').allTextContents(), sampleEmails);
  assert.equal(await groupPanel().getByRole('button', { name: '10 pending tasks in Test batch fixture', exact: true }).count(), 1);
  assert.equal(await groupPanel().getByRole('button', { name: '2 pending tasks in Outlook 11/27', exact: true }).count(), 1);
  assert.equal(await callCount(), beforeBatchInboxCalls, 'Batch generation does not refresh connected inboxes.');
  const savedGroups = JSON.parse(await savedCreationQueue());
  const testTasks = savedGroups.find(group => group.name === 'Test batch fixture').tasks;
  assert.ok(testTasks.every(task => task.status === 'pending' && Number.isFinite(task.addedAt) && task.backupEmail.endsWith('@inbox.test')));

  await desktop.close();
  desktop = undefined;
  await launch();
  await go('Emails');
  await reader().locator('.email-message-text').waitFor();
  assert.equal(await domain().inputValue(), 'outlook.com');
  assert.equal(await group().inputValue(), 'target');
  assert.equal(await currentInbox().inputValue(), 'mail-99');
  assert.ok(Math.abs(await messageList().evaluate(node => node.scrollTop) - 710) < 3);
  await go('Emails');
  await connectedTab().click();
  await page.getByRole('button', { name: 'Account filters', exact: true }).click();
  assert.equal(await page.getByLabel('Filter account domain', { exact: true }).inputValue(), 'outlook.com');
  assert.equal(await page.getByLabel('Search accounts', { exact: true }).inputValue(), 'person000');
  await go('Creator');
  await createTab().click();
  await groupPanel().getByRole('button', { name: '10 pending tasks in Test batch fixture', exact: true }).click();
  await taskPanel().getByText('10 pending tasks', { exact: true }).waitFor();
  assert.deepEqual(await taskPanel().locator('tbody .email-col-account > div:first-child > span:first-child').allTextContents(), sampleEmails);
  await groupPanel().getByRole('button', { name: '2 pending tasks in Outlook 11/27', exact: true }).click();
  await taskPanel().getByText('2 pending tasks', { exact: true }).waitFor();
  await taskPanel().getByText('waiting@outlook.com', { exact: true }).waitFor();

  for (const theme of ['light', 'dark']) {
    const isDark = await page.locator('html').evaluate(node => node.classList.contains('dark'));
    if (isDark !== (theme === 'dark')) await page.getByRole('button', { name: 'Toggle theme', exact: true }).click();
    for (const width of [1440, 1024]) {
      await page.setViewportSize({ width, height: 800 });
      for (const view of ['inboxes', 'accounts', 'creation', 'account-creation']) {
        if (view === 'inboxes') await go('Emails');
        else if (view === 'accounts') {
          await go('Emails');
          await connectedTab().click();
        } else {
          await go('Creator');
          if (view === 'creation') await createTab().click();
          else await createAccountsTab().click();
        }
        await settle();
        assert.ok(await page.locator('.email-workspace').evaluate(element => element.scrollWidth <= element.clientWidth + 1), view + ' fits at ' + width);
        if (width === 1440) await page.screenshot({ path: path.join(root, 'build', 'email-' + view + '-' + theme + '.png') });
      }
    }
  }
  assert.deepEqual(errors, []);
  console.log('PASS: domain and group scope, mailbox reading, inline password reveal, directory filters and grouping, test batch preview and save, creation queue transitions, restart persistence, and both screen themes.');
} catch (error) {
  if (page) await page.screenshot({ path: path.join(root, 'build', 'email-view-failure.png') }).catch(() => {});
  throw error;
} finally {
  await desktop?.close();
  const target = await realpath(directory);
  assert.equal(path.dirname(target), await realpath(tmpdir()));
  assert.ok(path.basename(target).startsWith('habibi-email-view-'));
  await rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
