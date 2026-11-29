import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';
import { build } from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));
const directory = await mkdtemp(path.join(tmpdir(), 'habibi-email-import-ui-'));
const profile = path.join(directory, 'profile');
const errors = [];
let desktop;
let page;
let main;
let dialog;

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
  dialog = page.getByRole('dialog', { name: 'Import accounts' });
  const accounts = page.getByRole('navigation', { name: 'Inboxes' }).getByRole('button', { name: 'Accounts', exact: true });
  await accounts.click();
}

const row = email => main.getByRole('button', { name: `${email} Pending`, exact: true })
  .or(main.getByRole('button', { name: `${email} Connected`, exact: true }))
  .or(main.getByRole('button', { name: `${email} Needs attention`, exact: true }));
const field = label => dialog.getByLabel(label, { exact: true });
const button = name => dialog.getByRole('button', { name, exact: true });
const list = async () => {
  const result = await page.evaluate(() => window.desktopApp.outlook.list());
  assert.equal(result.error, undefined);
  return new Map(result.value.map(account => [account.email, account]));
};

async function start(provider, mode) {
  await main.getByRole('button', { name: 'Import accounts', exact: true }).click();
  assert.equal(await dialog.getByRole('radio').count(), 0);
  await field('Provider').selectOption({ label: provider });
  await dialog.getByRole('radio', { name: mode, exact: true }).check();
}

async function finish(name, email) {
  await button(name).click();
  await dialog.waitFor({ state: 'hidden' });
  await row(email).waitFor();
}

async function verifyImap(email) {
  await row(email).click();
  await main.getByRole('button', { name: 'Test connection', exact: true }).click();
  await main.getByRole('button', { name: `${email} Connected`, exact: true }).waitFor();
}

try {
  await mkdir(profile);
  await writeFile(path.join(directory, 'package.json'), JSON.stringify({ name: 'habibi-email-import-fixture', main: 'bootstrap.cjs' }));
  await writeFile(path.join(directory, 'bootstrap.cjs'), `
    const { createOutlook, OutlookError } = require(${JSON.stringify(path.join(root, 'desktop/outlook.cjs'))});
    class MockImap {
      mailbox = { exists: 0 };
      on() {}
      async connect() {}
      async mailboxOpen() {}
      close() {}
    }
    require(${JSON.stringify(path.join(root, 'desktop/outlook.cjs'))}).createOutlook = options => createOutlook({
      ...options,
      ImapClient: MockImap,
      async fetch() { throw new Error('Unexpected external request in import smoke test.'); },
      async openExternal() { throw new Error('Unexpected external browser in import smoke test.'); },
      async openLoginTask({ login }) {
        globalThis.importedLogin = { address: login.email, backupAddress: login.backupEmail, inbox: login.backup?.email };
        throw new OutlookError('Synthetic sign-in stopped after receiving the imported backup inbox.');
      }
    });
    require(${JSON.stringify(path.join(root, 'desktop/main.cjs'))});
  `);
  await build({ root, build: { outDir: path.join(directory, 'dist'), emptyOutDir: true } });
  await launch();

  await start('Gmail', 'Single Account');
  await field('Email address').fill('incompatible@icloud.com');
  await button('Add account').click();
  await dialog.getByRole('alert').filter({ hasText: 'gmail.com or googlemail.com' }).waitFor();
  await field('Email address').fill('single@gmail.com');
  await field('App password').fill('fixture gmail password');
  await finish('Add account', 'single@gmail.com');
  await verifyImap('single@gmail.com');
  await start('Gmail', 'Paste Multiple');
  assert.match(await field('Accounts to import').getAttribute('placeholder'), /gmail\.com:example-app-password/);
  await field('Accounts to import').fill('bulk@gmail.com:fixture-gmail\nSINGLE@gmail.com:fixture-duplicate\ninvalid:fixture-invalid\nmissing@gmail.com');
  await button('Preview import').click();
  const preview = dialog.getByRole('list', { name: 'Import preview' });
  await preview.getByText('This email is already in the account list or import.').waitFor();
  await preview.getByText('Enter a valid email address.').waitFor();
  await preview.getByText('Enter an app password in email:app-password format.').waitFor();
  assert.doesNotMatch(await preview.innerText(), /fixture-gmail|fixture-duplicate|fixture-invalid/);
  await finish('Add 1 account', 'bulk@gmail.com');

  await start('iCloud', 'Single Account');
  await field('Email address').fill('single@icloud.com');
  await field('App password').fill('fixture-icloud');
  await finish('Add account', 'single@icloud.com');
  await verifyImap('single@icloud.com');
  await start('iCloud', 'Paste Multiple');
  await dialog.getByText(/iCloud, me\.com, or mac\.com address/).waitFor();
  await field('Accounts to import').fill('bulk@me.com:fixture-icloud-bulk');
  await button('Preview import').click();
  await finish('Add 1 account', 'bulk@me.com');

  await start('Custom IMAP', 'Single Account');
  await field('IMAP server').fill('imap.example.test');
  await field('Email address').fill('single@example.test');
  await field('IMAP password').fill('fixture:custom:single');
  await finish('Add account', 'single@example.test');
  await verifyImap('single@example.test');
  await start('Custom IMAP', 'Paste Multiple');
  await field('IMAP server').fill('imap.bulk.example.test');
  await field('Encryption').selectOption('starttls');
  assert.equal(await field('Port').inputValue(), '143');
  await field('Accounts to import').fill('bulk@example.test:fixture:custom:bulk');
  await button('Preview import').click();
  await finish('Add 1 account', 'bulk@example.test');
  console.log('PASS: single and bulk Gmail, iCloud and Custom IMAP, with invalid and duplicate preview rows.');

  const before = await list();
  const gmail = before.get('single@gmail.com').id;
  const icloud = before.get('single@icloud.com').id;
  const custom = before.get('single@example.test');
  await start('Outlook', 'Single Account');
  await field('Email address').fill('single@outlook.com');
  await field('Backup email address').fill('single-alias@example.test');
  await field('Outlook login password').fill('fixture:single-outlook');
  await field('Backup inbox').selectOption(custom.id);
  const edited = await page.evaluate(({ id, server }) =>
    window.desktopApp.outlook.updateImap({ id, server, password: 'changed-fixture' }), custom);
  assert.equal(edited.value.connected, false);
  await button('Add account').click();
  await dialog.getByRole('alert').filter({ hasText: 'This backup inbox is unavailable.' }).waitFor();
  await field('Backup inbox').selectOption(gmail);
  assert.deepEqual(await field('Backup inbox').locator('option').evaluateAll(options => options.map(option => option.value)), ['', gmail, icloud]);
  await finish('Add account', 'single@outlook.com');

  await start('Outlook', 'Paste Multiple');
  const example = await field('Accounts to import').getAttribute('placeholder');
  assert.equal(example.split('\n').length, 3);
  await field('Accounts to import').fill([
    'shared@outlook.com:fixture-outlook:alias@example.test',
    'override@hotmail.com:fixture-override:other-alias@example.test',
    'unlinked@outlook.com:fixture-unlinked:unlinked-alias@example.test',
    'shared-two@outlook.com:fixture-shared:shared-alias@example.test',
    'excluded@outlook.com:fixture-excluded:excluded-alias@example.test',
    'bad@outlook.com::invalid-backup'
  ].join('\n'));
  await button('Preview import').click();
  await preview.getByText('Enter a valid backup email.').waitFor();
  assert.doesNotMatch(await preview.innerText(), /fixture-outlook|invalid-backup/);
  await field('Backup inbox for line 2').selectOption(icloud);
  await field('Backup inbox for line 3').selectOption('');
  await field('Select line 5 for shared inbox').uncheck();
  await field('Shared backup inbox').selectOption(gmail);
  await button('Apply to selected rows').click();
  assert.equal(await field('Backup inbox for line 2').inputValue(), icloud);
  assert.equal(await field('Backup inbox for line 3').inputValue(), '');
  await field('Backup inbox for line 2').selectOption('shared');
  assert.match(await field('Backup inbox for line 2').locator('option:checked').innerText(), /single@gmail\.com/);
  await field('Backup inbox for line 2').selectOption(icloud);
  await finish('Add 5 accounts', 'shared@outlook.com');
  console.log('PASS: Outlook single and bulk credentials, shared links for selected rows, and per-row overrides including Unlinked.');

  await desktop.close();
  desktop = undefined;
  await launch();
  const reopened = await list();
  assert.equal(reopened.get('single@outlook.com').backupAccountId, gmail);
  assert.equal(reopened.get('single@outlook.com').backupEmail, 'single-alias@example.test');
  assert.equal(reopened.get('single@outlook.com').hasLoginPassword, true);
  assert.equal(reopened.get('shared@outlook.com').backupAccountId, gmail);
  assert.equal(reopened.get('shared-two@outlook.com').backupAccountId, gmail);
  assert.equal(reopened.get('override@hotmail.com').backupAccountId, icloud);
  assert.equal(reopened.get('unlinked@outlook.com').backupAccountId, undefined);
  assert.equal(reopened.get('excluded@outlook.com').backupAccountId, undefined);
  assert.deepEqual(reopened.get('bulk@example.test').server, { host: 'imap.bulk.example.test', port: 143, security: 'starttls' });
  const proxy = await page.evaluate(() => window.desktopApp.outlook.importProxies('synthetic.example.test:8080'));
  assert.equal(proxy.value.added, 1);
  await row('shared@outlook.com').click();
  await main.getByRole('button', { name: 'Run Task', exact: true }).click();
  await main.getByRole('alert').filter({ hasText: 'Synthetic sign-in stopped' }).waitFor();
  assert.deepEqual(await desktop.evaluate(() => globalThis.importedLogin), {
    address: 'shared@outlook.com', backupAddress: 'alias@example.test', inbox: 'single@gmail.com'
  });

  await row('unlinked@outlook.com').click();
  const pane = main.getByRole('region', { name: 'Email details', exact: true });
  await pane.getByText('Not linked', { exact: true }).waitFor();
  await pane.getByRole('button', { name: 'Edit account' }).click();
  const editor = page.getByRole('dialog', { name: 'Edit account' });
  await editor.getByLabel('Backup inbox', { exact: true }).selectOption(icloud);
  await editor.getByRole('button', { name: 'Save backup settings' }).click();
  await editor.getByRole('status').filter({ hasText: 'Backup inbox settings saved.' }).waitFor();
  assert.equal((await list()).get('unlinked@outlook.com').backupAccountId, icloud);
  assert.deepEqual(errors, []);
  console.log('PASS: links survived relaunch, managed sign-in received the saved address and linked inbox, and Edit account linked an unlinked row later.');
} finally {
  await desktop?.close();
  const target = await realpath(directory);
  assert.equal(path.dirname(target), await realpath(tmpdir()));
  assert.ok(path.basename(target).startsWith('habibi-email-import-ui-'));
  await rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
