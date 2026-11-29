import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';
import { build } from 'vite';
import { accounts, proxies } from './email-sign-in-fixture.cjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const directory = await mkdtemp(path.join(tmpdir(), 'habibi-email-ui-'));
const profile = path.join(directory, 'profile');
const store = path.join(profile, 'outlook-accounts.enc');
const backupAddress = 'recovery+test@example.test';
let desktop;

try {
  await mkdir(profile);
  await writeFile(store, JSON.stringify([{ ...accounts[1], backupEmail: backupAddress, backupAccountId: 'backup-inbox' },
    accounts[0], {
      id: 'backup-inbox', provider: 'gmail', email: 'linked-inbox@gmail.com', imapReady: true, password: 'fixture-imap',
      server: { host: 'imap.gmail.com', port: 993, security: 'tls' }
    }, ...Array.from({ length: 67 }, (_, index) => ({
    id: `extra-${index}`, email: `extra-${index}@example.test`, provider: 'outlook'
  }))]));
  await writeFile(path.join(profile, 'email-proxies.enc'), JSON.stringify(proxies));
  await writeFile(path.join(directory, 'package.json'), JSON.stringify({ name: 'habibi-email-ui-fixture', main: 'bootstrap.cjs' }));
  await writeFile(path.join(directory, 'bootstrap.cjs'), `
    const outlook = require(${JSON.stringify(path.join(root, 'desktop/outlook.cjs'))});
    const { createSignInFixture } = require(${JSON.stringify(path.join(root, 'scripts/email-sign-in-fixture.cjs'))});
    const createOutlook = outlook.createOutlook;
    const fixture = createSignInFixture();
    let heldPoll;
    globalThis.emailFixture = {
      begin() { this.previous = this.attempt; this.attempt = fixture.begin(); },
      beginTestConsent() { this.testConsent = fixture.beginTestConsent(); },
      testRequests: fixture.testRequests,
      holdNextPoll() {
        heldPoll = { captured: Promise.withResolvers(), release: Promise.withResolvers() };
        this.heldPoll = heldPoll;
      }
    };
    outlook.createOutlook = options => {
      const service = createOutlook({ ...options, ...fixture.options, safeStorage: {
        isAsyncEncryptionAvailable: async () => true,
        getSelectedStorageBackend: () => 'test',
        encryptStringAsync: async value => Buffer.from(value),
        decryptStringAsync: async value => ({ result: value.toString() })
      } });
      return { ...service, async loginTaskStatus(id) {
        const value = service.loginTaskStatus(id);
        if (!heldPoll || value?.state !== 'running') return value;
        const current = heldPoll;
        heldPoll = undefined;
        current.captured.resolve();
        await current.release.promise;
        return { ...value, wait: 'Stale progress from an earlier attempt' };
      } };
    };
    require(${JSON.stringify(path.join(root, 'desktop/main.cjs'))});
  `);
  await build({ root, build: { outDir: path.join(directory, 'dist'), emptyOutDir: true } });
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const launch = () => electron.launch({
    executablePath: path.join(root, 'node_modules/electron/dist/electron.exe'),
    args: [directory, `--user-data-dir=${profile}`], env
  });
  desktop = await launch();
  assert.equal(await desktop.evaluate(({ app }) => app.getPath('userData')), profile);
  const page = await desktop.firstWindow();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const main = page.getByRole('main');
  const pane = main.getByRole('region', { name: 'Email details', exact: true });
  const inbox = main.getByLabel('Current inbox', { exact: true });
  const messageList = main.getByRole('list', { name: 'Inbox messages', exact: true });
  const goAccounts = () => page.getByRole('navigation', { name: 'Inboxes' }).getByRole('button', { name: 'Accounts', exact: true }).click();
  async function openMailbox(row) {
    await goAccounts();
    await row.click();
    await pane.getByRole('button', { name: 'Open inbox', exact: true }).click();
  }
  const rowA = main.getByRole('button', { name: /^alpha@example\.test/ });
  const rowB = main.getByRole('button', { name: /^beta@example\.test/ });
  const taskWait = pane.getByText('Waiting for the synthetic Microsoft callback…', { exact: true });
  const lastBackup = pane.getByText('Last completed step · Backup email request sent.', { exact: true });
  const inboxMessage = count => messageList.getByText(`Synthetic inbox A · ${count}`, { exact: true });
  const refresh = main.getByRole('button', { name: 'Refresh inbox', exact: true });
  const begin = () => desktop.evaluate(() => globalThis.emailFixture.begin());

  await goAccounts();
  await rowB.click();
  await begin();
  await main.getByRole('button', { name: 'Run Task', exact: true }).click();
  await taskWait.waitFor();
  await lastBackup.waitFor();

  const list = main.getByRole('region', { name: 'Manage email accounts', exact: true }).getByLabel('Email accounts', { exact: true });
  const beforeScroll = await pane.boundingBox();
  assert.ok(await list.evaluate(element => {
    element.scrollTop = element.scrollHeight;
    return element.scrollTop > 0;
  }), 'the account list scrolls');
  assert.equal((await pane.boundingBox()).y, beforeScroll.y, 'the selected pane stays put');
  assert.equal(await main.getByText('View progress', { exact: true }).count(), 0);

  await desktop.evaluate(() => globalThis.emailFixture.holdNextPoll());
  await desktop.evaluate(() => globalThis.emailFixture.heldPoll.captured.promise);
  await openMailbox(rowA);
  await inboxMessage(1).waitFor();
  assert.equal(await taskWait.count(), 0);
  await refresh.click();
  await inboxMessage(2).waitFor();
  console.log('PASS: A auto-loads and refreshes during B’s browser callback wait.');
  await main.getByRole('button', { name: 'Run with browser visible', exact: true }).click();
  assert.equal(await desktop.evaluate(() => globalThis.emailFixture.attempt.session.shows), 1);
  assert.equal(await inbox.inputValue(), 'a');
  console.log('PASS: showing B’s running browser uses the same attempt while A stays selected.');

  await main.getByRole('button', { name: 'Cancel sign-in', exact: true }).click();
  await goAccounts();
  await rowB.click();
  await pane.getByRole('alert').filter({ hasText: 'Microsoft sign-in was stopped.' }).waitFor();
  await lastBackup.waitFor();
  console.log('PASS: switching accounts keeps progress in the correct pane and cancel keeps the last step and error.');

  await begin();
  await main.getByRole('button', { name: 'Run Task', exact: true }).click();
  await taskWait.waitFor();
  assert.equal(await desktop.evaluate(() => {
    const { attempt, previous } = globalThis.emailFixture;
    return attempt.session === previous.session && attempt.proxy === previous.proxy;
  }), true);
  await main.evaluate(element => {
    window.staleProgressShown = false;
    new MutationObserver(() => {
      if (element.textContent.includes('Stale progress from an earlier attempt')) window.staleProgressShown = true;
    }).observe(element, { childList: true, subtree: true, characterData: true });
  });
  await desktop.evaluate(() => globalThis.emailFixture.heldPoll.release.resolve());
  await desktop.evaluate(() => globalThis.emailFixture.attempt.handoff());
  await pane.getByText('Finish the synthetic owner prompt in the managed browser.', { exact: true }).waitFor();
  await pane.getByRole('button', { name: 'Cancel sign-in', exact: true }).waitFor();
  console.log('PASS: retry reuses B’s session and proxy, and owner handoff is visible with Cancel.');
  await desktop.evaluate(() => globalThis.emailFixture.attempt.callback());
  await pane.getByText('Exchanging the authorization code…', { exact: true }).waitFor();
  await openMailbox(rowA);
  await refresh.click();
  await inboxMessage(3).waitFor();
  console.log('PASS: A refreshes during B’s held token exchange.');

  await desktop.evaluate(() => globalThis.emailFixture.attempt.releaseToken());
  await goAccounts();
  await rowB.click();
  await pane.getByText('Checking the Outlook mailbox identity…', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.staleProgressShown), false);
  await openMailbox(rowA);
  await refresh.click();
  await inboxMessage(4).waitFor();
  console.log('PASS: A refreshes during B’s held mailbox identity request.');

  await desktop.evaluate(() => globalThis.emailFixture.attempt.releaseIdentity());
  await page.waitForFunction(() => window.desktopApp.outlook.list().then(list => list.value?.some(account => account.id === 'b' && account.connected)));
  assert.equal(await inbox.inputValue(), 'a');
  await inboxMessage(4).waitFor();
  const saved = JSON.parse(await readFile(store, 'utf8'));
  assert.equal(saved.find(account => account.id === 'a').refreshToken, 'fixture-refresh-a-rotated');
  assert.equal(saved.find(account => account.id === 'b').refreshToken, 'fixture-refresh-b');
  assert.equal(saved.find(account => account.id === 'b').graphId, 'fixture-graph-b');
  await openMailbox(rowB);
  await messageList.getByText('Synthetic inbox B · 1', { exact: true }).waitFor();
  await goAccounts();
  console.log('PASS: B connects, A stays selected, both saved connections are correct, and late progress is ignored.');

  const testPanel = pane.getByRole('region', { name: 'Outlook test email' });
  await testPanel.getByText(backupAddress, { exact: true }).waitFor();
  await testPanel.getByText('Habibi Cart test email', { exact: true }).waitFor();
  await testPanel.getByText('This is a test message from Habibi Cart.', { exact: true }).waitFor();
  await testPanel.getByText(/Send mail permission/).waitFor();
  await testPanel.getByRole('button', { name: 'Skip test email' }).waitFor();
  assert.deepEqual(await desktop.evaluate(() => [
    globalThis.emailFixture.testRequests.authorizations.length, globalThis.emailFixture.testRequests.posts.length
  ]), [0, 0]);
  await desktop.evaluate(() => globalThis.emailFixture.beginTestConsent());
  await testPanel.getByRole('button', { name: 'Allow test email' }).click();
  await desktop.evaluate(async () => { await globalThis.emailFixture.testConsent.opened; });
  await openMailbox(rowB);
  await refresh.click();
  await messageList.getByText('Synthetic inbox B · 2', { exact: true }).waitFor();
  await openMailbox(rowA);
  await desktop.evaluate(() => globalThis.emailFixture.testConsent.callback());
  await desktop.evaluate(async () => { await globalThis.emailFixture.testConsent.submitted; });
  await refresh.click();
  await inboxMessage(5).waitFor();
  await desktop.evaluate(() => globalThis.emailFixture.testConsent.finishSend(202));
  await page.waitForFunction(() => window.desktopApp.outlook.list().then(result =>
    result.value.some(account => account.id === 'b' && account.testEmail?.state === 'accepted')));
  assert.equal(await inbox.inputValue(), 'a');
  await goAccounts();
  await rowB.click();
  await testPanel.getByText('Microsoft accepted the test email. Delivery is unconfirmed.', { exact: true }).waitFor();
  const recipients = await desktop.evaluate(() =>
    globalThis.emailFixture.testRequests.posts.map(post => post.message.toRecipients.map(item => item.emailAddress.address)));
  assert.deepEqual(recipients, [[backupAddress]]);
  assert.deepEqual(errors, []);
  console.log('PASS: the test email is disclosed before consent, inboxes refresh during consent and submission, and mock acceptance stays on B.');

  await desktop.close();
  desktop = await launch();
  const reopened = await desktop.firstWindow();
  reopened.setDefaultTimeout(8000);
  const emailsNav = reopened.getByRole('navigation', { name: 'Inboxes' });
  const accountButton = emailsNav.getByRole('button', { name: 'Accounts', exact: true });
  await accountButton.click();
  await reopened.getByRole('button', { name: /^beta@example\.test/ }).click();
  await reopened.getByText('Microsoft accepted the test email. Delivery is unconfirmed.', { exact: true }).waitFor();
  await reopened.getByRole('button', { name: 'Open inbox', exact: true }).click();
  await reopened.getByRole('list', { name: 'Inbox messages', exact: true }).getByText('Synthetic inbox B · 1', { exact: true }).waitFor();
  assert.deepEqual(await desktop.evaluate(() => [
    globalThis.emailFixture.testRequests.authorizations.length, globalThis.emailFixture.testRequests.posts.length
  ]), [0, 0]);
  console.log('PASS: reopening shows the saved outcome and refreshes the inbox without requesting consent or sending again.');
} finally {
  await desktop?.close();
  const target = await realpath(directory);
  assert.equal(path.dirname(target), await realpath(tmpdir()));
  assert.ok(path.basename(target).startsWith('habibi-email-ui-'));
  await rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
