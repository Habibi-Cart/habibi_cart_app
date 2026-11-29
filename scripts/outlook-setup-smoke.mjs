import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';
import { build } from 'vite';
import setup from './outlook-setup-fixture.cjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const directory = await mkdtemp(path.join(tmpdir(), 'habibi-outlook-setup-ui-'));
const profile = path.join(directory, 'profile');
let desktop, page, main, pane;
const errors = [];
async function launch(automatic = false) {
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  env.HABIBI_TEST_SETUP_AUTOMATIC = automatic ? '1' : '0';
  desktop = await electron.launch({ executablePath: path.join(root, 'node_modules/electron/dist/electron.exe'),
    args: [directory, `--user-data-dir=${profile}`], env });
  assert.equal(await desktop.evaluate(({ app }) => app.getPath('userData')), profile);
  page = await desktop.firstWindow(); page.setDefaultTimeout(8000);
  page.on('pageerror', error => errors.push(error.message));
  main = page.getByRole('main'); pane = main.getByRole('region', { name: 'Email details', exact: true });
  await page.getByRole('navigation', { name: 'Inboxes' }).getByRole('button', { name: 'Accounts', exact: true }).click();
  await main.getByRole('button', { name: 'Account filters', exact: true }).click();
}
const row = email => main.getByRole('button', { name: new RegExp('^' + email.replaceAll('.', '\\.') + ' ') });
async function move(subject) {
  const message = main.getByRole('list', { name: 'Inbox messages', exact: true }).getByRole('listitem').filter({ has: page.getByText(subject, { exact: true }) });
  await message.getByRole('button').click();
  await main.getByRole('region', { name: 'Message reader', exact: true }).getByRole('button', { name: 'Delete message', exact: true }).click();
  const confirmation = page.getByRole('dialog', { name: 'Delete message', exact: true });
  await confirmation.getByText('Deletion access is enabled.', { exact: false }).waitFor();
  await confirmation.getByRole('button', { name: 'Move to Deleted Items', exact: true }).click();
  await message.waitFor({ state: 'hidden' });
}
try {
  await mkdir(profile);
  await writeFile(path.join(profile, 'outlook-accounts.enc'), JSON.stringify(setup.setupAccounts));
  await writeFile(path.join(directory, 'package.json'), JSON.stringify({ name: 'habibi-unified-setup-ui', main: 'bootstrap.cjs' }));
  await writeFile(path.join(directory, 'bootstrap.cjs'), `
    const outlook = require(${JSON.stringify(path.join(root, 'desktop/outlook.cjs'))});
    const { createSetupFixture } = require(${JSON.stringify(path.join(root, 'scripts/outlook-setup-fixture.cjs'))});
    const create = outlook.createOutlook;
    const fixture = globalThis.setupFixture = createSetupFixture();
    if (process.env.HABIBI_TEST_SETUP_AUTOMATIC !== '1') { fixture.holdApproval(); fixture.holdSend(); }
    outlook.createOutlook = options => create({ ...options, ...fixture.options });
    require(${JSON.stringify(path.join(root, 'desktop/main.cjs'))});
  `);
  await build({ root, build: { outDir: path.join(directory, 'dist'), emptyOutDir: true } });
  await launch();
  await row('alpha@outlook.com').waitFor();
  const statusFilter = main.getByRole('combobox', { name: 'Filter account status' });
  await statusFilter.selectOption('Setup needed');
  await row('beta@outlook.com').waitFor();
  assert.equal(await row('alpha@outlook.com').count(), 0);
  assert.equal(await row('fixture@icloud.com').count(), 0);
  await main.getByRole('checkbox', { name: 'Select beta@outlook.com', exact: true }).check();
  await statusFilter.selectOption('Connected');
  await row('fixture@icloud.com').waitFor();
  assert.equal(await row('beta@outlook.com').count(), 0);
  assert.equal(await main.getByLabel('Email accounts', { exact: true }).getByRole('checkbox', { checked: true }).count(), 0);
  await statusFilter.selectOption('all');
  await row('alpha@outlook.com').click();
  await pane.getByText(/Connecting requests reading, deletion, and test-email access together/).waitFor();
  await pane.getByText(/one email with subject.*Habibi Cart test email/).waitFor();
  await main.getByRole('button', { name: 'Run Task', exact: true }).click();
  await pane.getByText('Microsoft needs account verification. Complete it in the managed browser.', { exact: true }).waitFor();
  await row('beta@outlook.com').click();
  await pane.getByRole('button', { name: 'Refresh inbox', exact: true }).click();
  await desktop.evaluate(() => globalThis.setupFixture.approve());
  await row('alpha@outlook.com').click();
  await pane.getByText('Sending the first-connection test email…', { exact: true }).waitFor();
  await row('beta@outlook.com').click();
  await pane.getByRole('button', { name: 'Refresh inbox', exact: true }).click();
  await desktop.evaluate(() => globalThis.setupFixture.finishSend());
  await main.getByText('1 Outlook mailbox connected.', { exact: true }).waitFor();
  assert.equal(await row('beta@outlook.com').getAttribute('aria-current'), 'true');
  await row('alpha@outlook.com').click();
  await pane.getByText('Microsoft accepted the test email. Delivery is unconfirmed.', { exact: true }).waitFor();
  await statusFilter.selectOption('Setup needed');
  await row('beta@outlook.com').waitFor();
  assert.equal(await row('alpha@outlook.com').count(), 0);
  await statusFilter.selectOption('Connected');
  await row('alpha@outlook.com').waitFor();
  assert.equal(await row('beta@outlook.com').count(), 0);
  await statusFilter.selectOption('all');
  await row('alpha@outlook.com').click();
  await pane.getByRole('button', { name: 'Open inbox', exact: true }).click();
  await move('Synthetic first'); await move('Synthetic second');
  assert.deepEqual(await desktop.evaluate(() => ({ launches: globalThis.setupFixture.events.launches.length,
    posts: globalThis.setupFixture.events.posts.length, moves: globalThis.setupFixture.events.moves })),
    { launches: 1, posts: 1, moves: ['first', 'second'] });
  const saved = JSON.parse(await readFile(path.join(profile, 'outlook-accounts.enc'), 'utf8'));
  assert.equal(saved[0].deleteAuthorization.testSendApproved, true);
  assert.equal(saved[0].testEmail.state, 'accepted');
  await desktop.close(); desktop = undefined;
  saved[0].testEmail.state = 'failed';
  saved[0].testEmail.message = 'Synthetic test email failed; inbox remains ready.';
  await writeFile(path.join(profile, 'outlook-accounts.enc'), JSON.stringify(saved));
  await launch();
  await pane.getByText('Synthetic test email failed; inbox remains ready.', { exact: true }).waitFor();
  await main.getByRole('button', { name: 'alpha@outlook.com Connected', exact: true }).waitFor();
  assert.equal(await pane.getByRole('button', { name: 'Finish Outlook setup', exact: true }).count(), 0);
  const reopenedFilter = main.getByRole('combobox', { name: 'Filter account status' });
  await reopenedFilter.selectOption('Setup needed');
  await row('beta@outlook.com').waitFor();
  assert.equal(await row('alpha@outlook.com').count(), 0);
  await reopenedFilter.selectOption('Connected');
  await row('alpha@outlook.com').waitFor();
  assert.equal(await desktop.evaluate(() => globalThis.setupFixture.events.launches.length), 0);
  assert.equal(await desktop.evaluate(() => globalThis.setupFixture.events.posts.length), 0);
  await desktop.close(); desktop = undefined;
  await writeFile(path.join(profile, 'outlook-accounts.enc'), JSON.stringify(setup.setupAccounts));
  await launch(true);
  // The saved Connected filter survives restart; the reset fixture is Pending again.
  assert.equal(await main.getByRole('combobox', { name: 'Filter account status' }).inputValue(), 'Connected');
  await main.getByRole('combobox', { name: 'Filter account status' }).selectOption('all');
  await row('alpha@outlook.com').click();
  await pane.getByText(/approves its standard Microsoft permission request, and finishes setup automatically/).waitFor();
  await main.getByRole('button', { name: 'Run Task', exact: true }).click();
  await main.getByText('1 Outlook mailbox connected.', { exact: true }).waitFor();
  await main.getByRole('button', { name: 'alpha@outlook.com Connected', exact: true }).waitFor();
  await pane.getByRole('button', { name: 'Refresh inbox', exact: true }).waitFor();
  assert.equal(await main.getByRole('region', { name: 'Microsoft approval', exact: true }).count(), 0);
  assert.deepEqual(await desktop.evaluate(() => ({
    modes: globalThis.setupFixture.events.launches.map(launch => launch.automaticConsent),
    posts: globalThis.setupFixture.events.posts.length,
  })), { modes: ['setup'], posts: 1 });
  assert.deepEqual(errors, []);
  console.log('PASS: automatic setup reaches the inbox after one Run Task, account-verification handoff and independent refresh still work, deletion access survives relaunch, and the one-time test is not resent.');
} finally {
  await desktop?.close();
  const target = await realpath(directory);
  assert.equal(path.dirname(target), await realpath(tmpdir()));
  assert.ok(path.basename(target).startsWith('habibi-outlook-setup-ui-'));
  await rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
