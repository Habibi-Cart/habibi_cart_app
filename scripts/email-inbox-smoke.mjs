import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';
import { build } from 'vite';
import { moveAccounts } from './email-message-move-fixture.cjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const directory = await mkdtemp(path.join(tmpdir(), 'habibi-email-inbox-ui-'));
const profile = path.join(directory, 'profile');
let desktop;

try {
  await mkdir(profile);
  await writeFile(path.join(profile, 'outlook-accounts.enc'), JSON.stringify(moveAccounts));
  await writeFile(path.join(directory, 'package.json'), JSON.stringify({ name: 'habibi-email-inbox-fixture', main: 'bootstrap.cjs' }));
  await writeFile(path.join(directory, 'bootstrap.cjs'), `
    const outlook = require(${JSON.stringify(path.join(root, 'desktop/outlook.cjs'))});
    const { createMessageMoveFixture, safeStorage } = require(${JSON.stringify(path.join(root, 'scripts/email-message-move-fixture.cjs'))});
    const createOutlook = outlook.createOutlook;
    const fixture = globalThis.inboxFixture = createMessageMoveFixture();
    fixture.settings.writeExpiresIn = 1;
    globalThis.completedMoveRequests = [];
    outlook.createOutlook = options => {
      // This fixture exercises existing mailbox deletion grants. The unified Outlook
      // setup flow has its own outlook-setup-smoke scenarios and fixture.
      const service = createOutlook({ ...options, completeOutlookSetup: false, safeStorage, ...fixture.options });
      return { ...service, async inboxPage(input) {
        if (globalThis.holdInboxBatch && ['a', 'b'].includes(input.id)) {
          globalThis.batchStarted.push(input.id);
          while (globalThis.holdInboxBatch) await new Promise(resolve => setTimeout(resolve, 25));
        }
        return service.inboxPage(input);
      }, async deleteMessage(input) {
        const result = await service.deleteMessage(input);
        globalThis.completedMoveRequests.push(input.requestId);
        return result;
      } };
    };
    require(${JSON.stringify(path.join(root, 'desktop/main.cjs'))});
  `);
  await build({ root, build: { outDir: path.join(directory, 'dist'), emptyOutDir: true } });
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  desktop = await electron.launch({
    executablePath: path.join(root, 'node_modules/electron/dist/electron.exe'),
    args: [directory, `--user-data-dir=${profile}`], env
  });
  assert.equal(await desktop.evaluate(({ app }) => app.getPath('userData')), profile);
  const page = await desktop.firstWindow();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const main = page.getByRole('main');
  const pane = main.getByRole('region', { name: 'Selected email account' });
  await page.getByRole('navigation', { name: 'Inboxes' }).getByRole('button', { name: 'Inboxes' }).click();
  const inbox = pane.getByRole('combobox', { name: 'Current inbox', exact: true });
  const switchInbox = id => inbox.selectOption(id);
  const reader = pane.getByRole('region', { name: 'Message reader', exact: true });
  const message = subject => pane.getByRole('listitem').filter({ has: page.getByText(subject, { exact: true }) });
  const modal = page.getByRole('dialog', { name: 'Delete message', exact: true });
  const refresh = pane.getByRole('button', { name: 'Refresh inbox', exact: true });
  async function open(subject) {
    const selected = message(subject);
    await selected.getByRole('button').click();
    await reader.locator('.email-message-text, .email-message-body [role="alert"]').waitFor();
    return reader;
  }
  async function confirm(selected, destination) {
    await selected.getByRole('button', { name: 'Delete message', exact: true }).click();
    await modal.getByRole('button', { name: 'Move to ' + destination, exact: true }).click();
    await modal.waitFor({ state: 'hidden' });
  }
  async function finishWhileViewingOtherAccount(count) {
    await desktop.evaluate(async count => {
      const deadline = Date.now() + 5000;
      while (globalThis.completedMoveRequests.length < count) {
        if (Date.now() >= deadline) throw new Error('Synthetic move did not finish');
        await new Promise(resolve => setTimeout(resolve, 20));
      }
    }, count);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await inbox.inputValue(), 'b');
    await message('Synthetic other mailbox message').waitFor();
    assert.equal(await pane.getByText(/moved the message/).count(), 0);
  }

  await switchInbox('a');
  await message('Synthetic selected message').waitFor();
  await desktop.evaluate(() => { globalThis.holdInboxBatch = true; globalThis.batchStarted = []; });
  await main.getByRole('button', { name: 'Refresh all', exact: true }).click();
  const batchDeadline = Date.now() + 5000;
  while (await desktop.evaluate(() => globalThis.batchStarted.length < 2)) {
    if (Date.now() > batchDeadline) throw new Error('Inbox refreshes did not overlap');
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.deepEqual((await desktop.evaluate(() => globalThis.batchStarted)).sort(), ['a', 'b']);
  await switchInbox('b');
  await desktop.evaluate(() => { globalThis.holdInboxBatch = false; });
  await main.getByRole('button', { name: 'Refresh all', exact: true }).waitFor();
  await message('Synthetic other mailbox message').waitFor();
  await switchInbox('a');
  console.log('PASS: bulk refresh runs separate inboxes concurrently and keeps account navigation available.');
  let selected = await open('Synthetic selected message');
  await selected.getByText('Synthetic full message text beyond the preview.', { exact: true }).waitFor();
  await desktop.evaluate(() => { for (let i = 0; i < 30; i++) globalThis.inboxFixture.messages.push({ id: `older-${i}`, account: 'a', parentFolderId: 'inbox-a', subject: `Older message ${i}` }); });
  await refresh.click();
  const older = pane.getByRole('button', { name: 'Load older messages', exact: true });
  await older.waitFor();
  await desktop.evaluate(() => { globalThis.inboxFixture.settings.refreshFails = true; });
  await refresh.click();
  await pane.getByRole('alert').filter({ hasText: 'Could not load this inbox page' }).waitFor();
  await desktop.evaluate(() => { globalThis.inboxFixture.settings.refreshFails = false; });
  await older.click();
  await message('Older message 29').waitFor();
  assert.equal(await older.count(), 0);
  assert.equal(await pane.getByRole('listitem').count(), 32);
  await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1024, 700));
  await page.waitForFunction(() => innerWidth <= 1030 && innerHeight <= 706);
  const workspace = main.getByRole('region', { name: 'Inboxes workspace' });
  const readerScroll = reader.locator('.email-reader-body');
  const messageScroll = pane.locator('.email-message-list-body');
  for (const theme of ['day', 'night']) {
    if (theme === 'night') await page.getByRole('button', { name: 'Toggle theme', exact: true }).click();
    await page.waitForFunction(dark => document.documentElement.classList.contains('dark') === dark, theme === 'night');
    assert.ok(await workspace.evaluate(element => element.scrollWidth <= element.clientWidth + 1 && element.scrollHeight <= element.clientHeight + 1),
      'The email workspace fits at minimum desktop size.');
    assert.ok(await messageScroll.evaluate(element => element.scrollWidth <= element.clientWidth + 1),
      'The inbox has no horizontal overflow.');
    const refreshPosition = await refresh.boundingBox();
    const readerScrollTop = await readerScroll.evaluate(element => element.scrollTop);
    assert.ok(await messageScroll.evaluate(element => {
      element.scrollTop = element.scrollHeight;
      return element.scrollTop > 0;
    }), 'The message list scrolls within the inbox.');
    assert.deepEqual(await refresh.boundingBox(), refreshPosition, 'Refresh stays visible while the inbox scrolls.');
    assert.equal(await readerScroll.evaluate(element => element.scrollTop), readerScrollTop);
    await messageScroll.evaluate(element => { element.scrollTop = 0; });
    if (process.env.HABIBI_EMAIL_SCREENSHOTS) {
      await page.screenshot({ path: path.join(process.env.HABIBI_EMAIL_SCREENSHOTS, 'habibi-emails-' + theme + '.png') });
    }
  }
  console.log('PASS: the inbox scrolls independently with a fixed header in both themes at minimum desktop size.');
  await selected.getByRole('button', { name: 'Delete message', exact: true }).click();
  await modal.getByText(moveAccounts[0].email, { exact: true }).waitFor();
  await modal.getByText('Synthetic selected message', { exact: true }).waitFor();
  await modal.getByText(/permission to read and change mail/).waitFor();
  await modal.getByRole('button', { name: 'Cancel' }).click();
  assert.equal(await desktop.evaluate(() => globalThis.inboxFixture.events.consentScopes.length), 0);
  await desktop.evaluate(() => { globalThis.moveGate = globalThis.inboxFixture.hold(); });
  await confirm(selected, 'Deleted Items');
  await desktop.evaluate(() => globalThis.moveGate.started);
  await switchInbox('b');
  await message('Synthetic other mailbox message').waitFor();
  await refresh.click();
  await message('Synthetic other mailbox message').waitFor();
  await desktop.evaluate(() => globalThis.moveGate.release());
  await finishWhileViewingOtherAccount(1);
  await switchInbox('a');
  await pane.getByText('Microsoft moved the message to Deleted Items.', { exact: true }).waitFor();
  assert.equal(await message('Synthetic selected message').count(), 0);
  await message('Synthetic unrelated message').waitFor();
  assert.equal(await desktop.evaluate(() => globalThis.inboxFixture.events.graphMoves.length), 1);
  console.log('PASS: Outlook confirmation names the mailbox and message, cancellation makes no request, and the move updates only its originating inbox.');

  selected = await open('Synthetic unrelated message');
  await confirm(selected, 'Deleted Items');
  await message('Synthetic unrelated message').waitFor({ state: 'hidden' });
  assert.equal(await desktop.evaluate(() => globalThis.inboxFixture.events.consentScopes.length), 1);
  console.log('PASS: the next deletion renews write access without opening a second consent flow.');

  await desktop.evaluate(() => {
    const fixture = globalThis.inboxFixture;
    fixture.messages.find(item => item.id.startsWith('stable/')).parentFolderId = 'inbox-a';
    fixture.messages.find(item => item.id === 'unrelated-a').parentFolderId = 'inbox-a';
    fixture.settings.writeRefresh = 'revoked';
  });
  await refresh.click();
  selected = await open('Synthetic selected message');
  await confirm(selected, 'Deleted Items');
  const permission = pane.getByRole('region', { name: 'Deletion access' });
  await permission.getByRole('button', { name: 'Reconnect deletion access', exact: true }).waitFor();
  assert.equal(await selected.getByRole('button', { name: 'Delete message', exact: true }).isEnabled(), false);
  assert.equal(await desktop.evaluate(() => globalThis.inboxFixture.events.consentScopes.length), 1);
  await message('Synthetic selected message').waitFor();
  await message('Synthetic unrelated message').waitFor();
  await desktop.evaluate(() => {
    globalThis.inboxFixture.onConsent = signal => new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
  });
  await permission.getByRole('button', { name: 'Reconnect deletion access', exact: true }).click();
  await permission.getByRole('button', { name: 'Cancel permission request', exact: true }).waitFor();
  await switchInbox('b');
  await message('Synthetic other mailbox message').waitFor();
  await refresh.click();
  const globalApproval = main.getByRole('region', { name: 'Microsoft approval' });
  await globalApproval.getByText(moveAccounts[0].email, { exact: true }).waitFor();
  await globalApproval.getByRole('button', { name: 'Cancel pending approval', exact: true }).click();
  await globalApproval.waitFor({ state: 'hidden' });
  await switchInbox('a');
  await permission.getByRole('alert').filter({ hasText: 'declined or cancelled' }).waitFor();
  await desktop.evaluate(() => {
    globalThis.inboxFixture.onConsent = undefined;
    globalThis.inboxFixture.settings.consent = 'decline';
  });
  await permission.getByRole('button', { name: 'Reconnect deletion access', exact: true }).click();
  await permission.getByRole('alert').filter({ hasText: 'declined or cancelled' }).waitFor();
  await message('Synthetic selected message').waitFor();
  await desktop.evaluate(() => {
    globalThis.inboxFixture.settings.consent = 'grant';
    globalThis.inboxFixture.settings.writeRefresh = 'success';
  });
  await permission.getByRole('button', { name: 'Reconnect deletion access', exact: true }).click();
  await permission.waitFor({ state: 'hidden' });
  await message('Synthetic selected message').waitFor();
  assert.equal(await desktop.evaluate(() => globalThis.inboxFixture.events.graphMoves.length), 2);
  selected = await open('Synthetic selected message');
  await confirm(selected, 'Deleted Items');
  await message('Synthetic selected message').waitFor({ state: 'hidden' });
  assert.equal(await desktop.evaluate(() => globalThis.inboxFixture.events.consentScopes.length), 4);
  console.log('PASS: revoked permission shows inline reconnect, cancellation and refusal keep reading available, and renewal never deletes until reconfirmed.');

  await switchInbox('imap');
  selected = await open('Synthetic IMAP selected');
  await desktop.evaluate(() => { globalThis.moveGate = globalThis.inboxFixture.hold(); });
  await confirm(selected, 'Trash');
  await desktop.evaluate(() => globalThis.moveGate.started);
  await switchInbox('b');
  await message('Synthetic other mailbox message').waitFor();
  await desktop.evaluate(() => globalThis.moveGate.release());
  await finishWhileViewingOtherAccount(5);
  await switchInbox('imap');
  await pane.getByText('The provider moved the message to Trash.', { exact: true }).waitFor();
  assert.equal(await message('Synthetic IMAP selected').count(), 0);
  await message('Synthetic IMAP unrelated').waitFor();
  console.log('PASS: IMAP moves only the selected UID to discovered Trash across an account switch.');

  await desktop.evaluate(() => {
    const fixture = globalThis.inboxFixture;
    fixture.imapMessages.set(11, 'Synthetic IMAP selected');
    fixture.settings.imapMove = 'unknown-present';
    fixture.settings.refreshFails = false;
  });
  await refresh.click();
  selected = await open('Synthetic IMAP selected');
  await desktop.evaluate(() => { globalThis.inboxFixture.settings.refreshFails = true; });
  await confirm(selected, 'Trash');
  await pane.getByRole('alert').filter({ hasText: 'Could not verify the move' }).waitFor();
  await message('Synthetic IMAP selected').waitFor();
  assert.equal(await selected.getByRole('button', { name: 'Delete message', exact: true }).isEnabled(), false);
  await desktop.evaluate(() => { globalThis.inboxFixture.settings.refreshFails = false; });
  await pane.getByRole('button', { name: 'Check move status' }).click();
  await pane.getByRole('alert').filter({ hasText: 'refreshed inbox still contains' }).waitFor();
  assert.equal(await selected.getByRole('button', { name: 'Delete message', exact: true }).isEnabled(), true);
  await desktop.evaluate(() => { globalThis.inboxFixture.settings.trash = false; });
  await confirm(selected, 'Trash');
  await pane.getByRole('alert').filter({ hasText: 'did not identify one selectable Trash' }).waitFor();
  await message('Synthetic IMAP selected').waitFor();
  await message('Synthetic IMAP unrelated').waitFor();
  await desktop.evaluate(() => { globalThis.inboxFixture.settings.imapAuthFails = true; });
  await confirm(selected, 'Trash');
  await pane.getByRole('button', { name: 'Update account connection', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Edit account', exact: true });
  await editor.waitFor();
  await editor.getByRole('button', { name: 'Close', exact: true }).click();
  await message('Synthetic IMAP selected').waitFor();
  assert.deepEqual(await desktop.evaluate(() => globalThis.inboxFixture.events.unsafe), []);
  assert.deepEqual(errors, []);
  console.log('PASS: uncertain moves retain the message and block retries until a fresh exact-ID check; missing Trash remains unavailable.');
} finally {
  await desktop?.close();
  const target = await realpath(directory);
  assert.equal(path.dirname(target), await realpath(tmpdir()));
  assert.ok(path.basename(target).startsWith('habibi-email-inbox-ui-'));
  await rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
