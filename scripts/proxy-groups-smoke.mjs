import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, realpath, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';
import { build } from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));
const directory = await mkdtemp(path.join(tmpdir(), 'habibi-proxy-ui-'));
const profile = path.join(directory, 'profile');
const errors = [];
let desktop, page, main;
const modal = name => page.getByRole('dialog', { name, exact: true });
const button = name => main.getByRole('button', { name, exact: true });
const item = name => page.getByRole('menuitem', { name, exact: true });
const proxyNav = () => main.getByRole('navigation', { name: 'Proxy groups' });
const proxyGroup = (name, count) => proxyNav().getByRole('button', { name: new RegExp('^' + name + '\\s*' + count + '$') });
const proxyTable = () => main.getByRole('table', { name: 'Saved proxies', exact: true });
const row = email => main.getByLabel('Email accounts', { exact: true }).getByRole('button', { name: new RegExp('^' + email.replaceAll('.', '\\.') + ' ') });
async function launch() {
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  desktop = await electron.launch({ executablePath: path.join(root, 'node_modules/electron/dist/electron.exe'), args: [directory, `--user-data-dir=${profile}`], env });
  assert.equal(await desktop.evaluate(({ app }) => app.getPath('userData')), profile);
  page = await desktop.firstWindow(); page.setDefaultTimeout(10000);
  page.on('pageerror', error => errors.push(error.message)); main = page.getByRole('main');
}
async function proxies() { await page.getByRole('button', { name: 'Proxies', exact: true }).click(); await proxyNav().waitFor(); }
async function emails() { await page.getByRole('navigation', { name: 'Inboxes' }).getByRole('button', { name: 'Accounts', exact: true }).click(); }
async function api(action, input) {
  const result = await page.evaluate(({ action, input }) => window.desktopApp.outlook[action](input), { action, input });
  assert.equal(result.error, undefined); return result.value;
}
async function createGroup(name) {
  await proxyNav().getByRole('button', { name: 'New Group' }).click();
  const dialog = modal('New proxy group'); await dialog.getByLabel('Group name').fill(name);
  await dialog.getByRole('button', { name: 'Save group', exact: true }).click(); await dialog.waitFor({ state: 'hidden' });
}
async function importProxies(text, group) {
  await button('Import proxies').click();
  const dialog = modal('Import proxies');
  assert.equal(await dialog.getByLabel('Import into group').locator('option:checked').innerText(), group);
  await dialog.getByLabel('Add proxies, one per line').fill(text);
  await dialog.getByRole('button', { name: 'Add proxies', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
}
async function startImport(mode) {
  await button('Import accounts').click();
  const dialog = modal('Import accounts'); await dialog.getByLabel('Provider', { exact: true }).selectOption('outlook');
  await dialog.getByRole('radio', { name: mode, exact: true }).check();
  if (mode === 'Single Account') {
    await dialog.getByLabel('Outlook login password', { exact: true }).fill('fixture-password');
    await dialog.getByLabel('Backup email address', { exact: true }).fill('backup@example.test');
  }
  return dialog;
}
async function saveImport(dialog, label) { await dialog.getByRole('button', { name: label, exact: true }).click(); await dialog.waitFor({ state: 'hidden' }); }
async function menu(email) { await row(email).click(); await button('Account actions').click(); }

try {
  await mkdir(profile);
  await writeFile(path.join(directory, 'package.json'), JSON.stringify({ name: 'habibi-proxy-ui-fixture', main: 'bootstrap.cjs' }));
  await writeFile(path.join(directory, 'bootstrap.cjs'), `
    const outlook = require(${JSON.stringify(path.join(root, 'desktop/outlook.cjs'))});
    const create = outlook.createOutlook;
    globalThis.proxyFixture = { requests: [] };
    outlook.createOutlook = options => create({ ...options,
      async fetch() { throw new Error('External request forbidden in proxy UI fixture.'); },
      async openExternal() { throw new Error('External browser forbidden in proxy UI fixture.'); },
      async openLoginTask({ login, session, onSession, onStatus, signal }) {
        const browser = session || { closed: false, shows: 0, show() { this.shows++; }, close() { this.closed = true; } };
        globalThis.proxyFixture.requests.push({ email: login.email, proxy: login.proxy?.server, browser });
        onSession(browser); onStatus({ lastCompleted: 'Synthetic browser ready.', wait: 'Waiting for synthetic proxy callback.' });
        await new Promise((resolve, reject) => {
          const abort = () => reject(signal.reason);
          if (signal.aborted) abort(); else signal.addEventListener('abort', abort, { once: true });
        });
      }
    });
    require(${JSON.stringify(path.join(root, 'desktop/main.cjs'))});
  `);
  await build({ root, build: { outDir: path.join(directory, 'dist'), emptyOutDir: true } });
  await launch(); await proxies();
  await createGroup('Pilot'); await proxyGroup('Pilot', 0).click();
  await importProxies('one.example.test:8080:fixture:secret\ntwo.example.test:8080\ninvalid proxy\none.example.test:8080:fixture:other', 'Pilot');
  await proxyGroup('Pilot', 2).waitFor();
  await main.getByRole('status').getByText('2 proxies added to Pilot · 2 lines skipped.', { exact: true }).waitFor();
  assert.match(await main.getByRole('list', { name: 'Proxy import issues' }).innerText(), /Line 3.*Invalid/);
  assert.match(await main.getByRole('list', { name: 'Proxy import issues' }).innerText(), /Line 4.*already saved/);
  assert.doesNotMatch(await proxyTable().innerText(), /fixture|secret/);
  assert.equal(await main.getByLabel('Add proxies, one per line').count(), 0, 'The import form closes after saving');
  const filter = main.getByRole('searchbox', { name: 'Filter proxies' });
  const selectVisible = main.getByLabel('Select visible proxies', { exact: true });
  await main.getByLabel('Select proxy http://one.example.test:8080', { exact: true }).check();
  assert.equal(await selectVisible.evaluate(el => el.indeterminate), true);
  await filter.fill('  TWO.EXAMPLE.TEST  ');
  assert.equal(await proxyTable().locator('tbody tr').count(), 1);
  assert.equal(await selectVisible.isChecked(), false);
  await selectVisible.check();
  await main.getByText('1 selected', { exact: true }).waitFor();
  await filter.fill('missing.example.test');
  await main.getByRole('heading', { name: 'No matching proxies', exact: true }).waitFor();
  await button('Clear search').click();
  assert.equal(await proxyTable().locator('tbody tr').count(), 2);
  assert.equal(await button('Remove selected').count(), 0);
  await button('Dismiss result').click();
  await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1024, 700));
  await page.waitForFunction(() => innerWidth <= 1030 && innerHeight <= 706);
  for (const theme of ['day', 'night']) {
    if (theme === 'night') await page.getByRole('button', { name: 'Toggle theme', exact: true }).click();
    await page.waitForFunction(expected => document.documentElement.classList.contains('dark') === expected, theme === 'night');
    assert.ok(await main.getByRole('region', { name: 'Proxies workspace' }).evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    assert.ok(await proxyTable().evaluate(el => el.parentElement.scrollWidth <= el.parentElement.clientWidth + 1), 'The table fits the minimum desktop width');
    if (process.env.HABIBI_PROXY_SCREENSHOTS) {
      await page.waitForFunction(expected => getComputedStyle(document.querySelector('.proxy-search input')).backgroundColor === expected,
        theme === 'night' ? 'rgb(17, 21, 42)' : 'rgb(255, 255, 255)');
      await page.screenshot({ path: path.join(process.env.HABIBI_PROXY_SCREENSHOTS, 'habibi-proxies-' + theme + '.png') });
    }
  }
  await createGroup('Spare'); await proxyGroup('Spare', 0).click();
  await importProxies('three.example.test:8080', 'Spare'); await proxyGroup('Spare', 1).waitFor();
  let settings = await api('listProxies'); let pilot = settings.groups.find(group => group.name === 'Pilot').id; const spare = settings.groups.find(group => group.name === 'Spare').id;
  await proxyGroup('Pilot', 2).click(); await main.getByLabel('Select visible proxies', { exact: true }).check();
  await main.getByLabel('Move proxies to group').selectOption(spare); await button('Move selected').click(); await proxyGroup('Spare', 3).waitFor(); await proxyGroup('Pilot', 0).waitFor();
  await proxyGroup('Spare', 3).click(); await button('Rename group').click();
  let dialog = modal('Rename proxy group'); await dialog.getByLabel('Group name').fill('Candidates'); await dialog.getByRole('button', { name: 'Save group' }).click(); await dialog.waitFor({ state: 'hidden' });
  await button('Delete group').click(); dialog = modal('Delete proxy group');
  await dialog.getByLabel('Group removal action').selectOption(pilot); await dialog.getByRole('button', { name: 'Confirm removal' }).click(); await dialog.waitFor({ state: 'hidden' }); await proxyGroup('Pilot', 3).waitFor();
  await createGroup('Scratch'); await importProxies('scratch.example.test:8080', 'Scratch');
  const removeScratch = proxyTable().getByRole('button', { name: 'Remove http://scratch.example.test:8080', exact: true });
  await removeScratch.click(); dialog = modal('Remove proxies');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await removeScratch.click(); await dialog.getByRole('button', { name: 'Confirm removal', exact: true }).click();
  await proxyGroup('Scratch', 0).waitFor();
  await createGroup('Empty');
  console.log('PASS UI: both themes at minimum width, group management, import results, filtered and mixed selection, bulk moves, and reviewed removals.');

  await emails(); dialog = await startImport('Single Account');
  assert.equal(await dialog.getByLabel('Outlook browser connection', { exact: true }).inputValue(), '');
  await dialog.getByLabel('Email address', { exact: true }).fill('single@outlook.com');
  await dialog.getByLabel('Outlook browser connection', { exact: true }).selectOption(pilot); await saveImport(dialog, 'Add account');
  dialog = await startImport('Single Account'); await dialog.getByLabel('Email address', { exact: true }).fill('direct@outlook.com'); await saveImport(dialog, 'Add account');
  dialog = await startImport('Paste Multiple'); await dialog.getByLabel('Accounts to import').fill('bulk-one@outlook.com:fixture:backup@example.test\nbulk-two@outlook.com:fixture:backup@example.test\nbulk-three@outlook.com:fixture:backup@example.test');
  await dialog.getByRole('button', { name: 'Preview import', exact: true }).click();
  await dialog.getByLabel('Outlook browser connection for line 2', { exact: true }).selectOption('');
  await dialog.getByLabel('Shared Outlook browser connection', { exact: true }).selectOption(pilot);
  await dialog.getByRole('button', { name: 'Apply connection to selected rows' }).click();
  await saveImport(dialog, 'Add 3 accounts');
  await button('Import accounts').click();
  const imapImport = modal('Import accounts');
  await imapImport.getByLabel('Provider', { exact: true }).selectOption('gmail');
  await imapImport.getByRole('radio', { name: 'Single Account', exact: true }).check();
  await imapImport.getByLabel('Email address', { exact: true }).fill('mixed@gmail.com');
  await imapImport.getByLabel('App password', { exact: true }).fill('synthetic-app-password');
  await saveImport(imapImport, 'Add account');
  let accounts = await api('list'); const byEmail = email => accounts.find(account => account.email === email);
  assert.equal(byEmail('single@outlook.com').proxyConnection.groupId, pilot);
  assert.equal(byEmail('direct@outlook.com').proxyConnection.mode, 'direct');
  assert.equal(byEmail('bulk-one@outlook.com').proxyConnection.groupId, pilot);
  assert.equal(byEmail('bulk-two@outlook.com').proxyConnection.mode, 'direct');
  assert.equal(byEmail('mixed@gmail.com').proxyConnection, undefined);
  console.log('PASS UI: Outlook single setup, Direct default, selected-row bulk group choice and individual Direct override.');

  await proxies(); await createGroup('stella');
  await emails(); await menu('single@outlook.com'); await item('Change proxy group').click();
  dialog = modal('Change proxy group');
  await dialog.getByRole('option', { name: 'stella (0 proxies · empty)', exact: true }).waitFor({ state: 'attached' });
  settings = await api('listProxies'); const stella = settings.groups.find(group => group.name === 'stella').id;
  await dialog.getByLabel('Outlook browser connection', { exact: true }).selectOption(stella);
  await dialog.getByRole('button', { name: 'Save browser connection' }).click(); await dialog.waitFor({ state: 'hidden' });
  assert.equal((await api('list')).find(account => account.email === 'single@outlook.com').proxyConnection.groupId, stella);
  await proxies(); await proxyGroup('stella', 0).click(); await button('Rename group').click();
  dialog = modal('Rename proxy group'); await dialog.getByLabel('Group name').fill('Stella renamed');
  await dialog.getByRole('button', { name: 'Save group' }).click(); await dialog.waitFor({ state: 'hidden' });
  await importProxies('stella.example.test:8080', 'Stella renamed'); await proxyGroup('Stella renamed', 1).waitFor();
  await emails(); await menu('single@outlook.com'); await item('Change proxy group').click();
  dialog = modal('Change proxy group');
  await dialog.getByRole('option', { name: 'Stella renamed (1 proxies)', exact: true }).waitFor({ state: 'attached' });
  assert.equal(await dialog.getByRole('option', { name: 'stella (0 proxies · empty)', exact: true }).count(), 0);
  await dialog.getByLabel('Outlook browser connection', { exact: true }).selectOption(pilot);
  await dialog.getByRole('button', { name: 'Save browser connection' }).click(); await dialog.waitFor({ state: 'hidden' });
  console.log('PASS UI: returning to Emails refreshes new proxy groups, renamed groups and proxy counts without restarting.');

  await menu('single@outlook.com'); await item('Run Task').click();
  await main.getByText('Waiting for synthetic proxy callback.', { exact: true }).waitFor();
  await proxies(); await proxyGroup('Pilot', 3).click();
  const running = proxyTable().getByRole('row').filter({ hasText: 'In use' });
  await running.getByRole('checkbox').check();
  assert.equal(await running.getByRole('button', { name: /^Remove / }).isDisabled(), true);
  assert.equal(await button('Move selected').isDisabled(), true);
  assert.equal(await button('Remove selected').isDisabled(), true);
  await emails(); await row('single@outlook.com').click();
  await button('Account actions').click(); assert.equal(await item('Use direct connection').isDisabled(), true);
  await page.keyboard.press('Escape'); await button('Account actions').click(); await item('Stop Task').click();
  await main.getByRole('alert').filter({ hasText: 'sign-in was stopped' }).first().waitFor();
  await button('Account actions').click(); await item('Use next proxy in group').click();
  await main.getByRole('status').filter({ hasText: 'Browser connection updated' }).waitFor();
  settings = await api('listProxies'); const singleId = byEmail('single@outlook.com').id;
  const assigned = settings.proxies.find(proxy => proxy.accounts.some(account => account.id === singleId));
  const used = await desktop.evaluate(() => globalThis.proxyFixture.requests[0].proxy);
  assert.notEqual(assigned.server, used);
  await button('Account actions').click(); await item('Change proxy group').click(); dialog = modal('Change proxy group');
  const empty = settings.groups.find(group => group.name === 'Empty').id;
  await dialog.getByLabel('Outlook browser connection', { exact: true }).selectOption(empty); await dialog.getByRole('button', { name: 'Save browser connection' }).click(); await dialog.waitFor({ state: 'hidden' });
  await menu('single@outlook.com'); await item('Use direct connection').click();
  await main.getByRole('status').filter({ hasText: 'Browser connection updated' }).waitFor();
  await menu('single@outlook.com'); await item('Edit Account').click(); dialog = modal('Edit account');
  await dialog.getByLabel('Outlook browser connection', { exact: true }).selectOption(pilot); await dialog.getByRole('button', { name: 'Save browser connection' }).click();
  await dialog.getByRole('status').filter({ hasText: 'Outlook browser connection saved.' }).waitFor(); await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  for (const email of ['bulk-one@outlook.com', 'bulk-two@outlook.com', 'mixed@gmail.com']) await main.getByRole('checkbox', { name: 'Select ' + email, exact: true }).check();
  await button('Account actions').click(); await item('Use direct connection (2 Outlook)').click();
  await main.getByRole('status').filter({ hasText: 'Browser connection updated for 2' }).waitFor();
  accounts = await api('list'); assert.equal(byEmail('single@outlook.com').proxyConnection.groupId, pilot);
  assert.equal(byEmail('bulk-one@outlook.com').proxyConnection.mode, 'direct'); assert.equal(byEmail('bulk-two@outlook.com').proxyConnection.mode, 'direct');
  assert.equal(byEmail('mixed@gmail.com').proxyConnection, undefined);
  console.log('PASS UI: running-task guard, next proxy, change group, Direct, Edit Account and selected bulk actions preserve unrelated accounts.');

  const before = await api('listProxies'); const savedAccounts = await api('list');
  const encrypted = await readFile(path.join(profile, 'email-proxies.enc'));
  assert.equal(encrypted.includes(Buffer.from('one.example.test')), false);
  await desktop.close(); desktop = undefined;
  await launch(); await proxies();
  assert.deepEqual(await api('listProxies'), before); await emails(); assert.deepEqual(await api('list'), savedAccounts);
  await row('single@outlook.com').click();
  await main.getByRole('region', { name: 'Email details', exact: true }).getByText('Pilot', { exact: true }).waitFor();
  assert.deepEqual(errors, []);
  console.log('PASS UI: groups, encrypted proxies and per-account connection choices survive isolated-profile relaunch; no live provider requests.');
} finally {
  await desktop?.close();
  const target = await realpath(directory); assert.equal(path.dirname(target), await realpath(tmpdir())); assert.ok(path.basename(target).startsWith('habibi-proxy-ui-'));
  await rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
