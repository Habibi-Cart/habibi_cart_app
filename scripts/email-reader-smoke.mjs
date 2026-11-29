import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';

// The real reader is mounted against a synthetic API. No saved account, mailbox,
// production desktop service, compiled renderer or remote endpoint is accessed.
const root = fileURLToPath(new URL('../', import.meta.url));
const directory = await mkdtemp(path.join(tmpdir(), 'habibi-email-reader-'));
const fixtureOrder = '912000000000001';
const fixtureTracking = '1Z0000000000000000';
const rawOrder = `[Target Logo] <https://click.example.test/?qs=synthetic-logo>
Order #${fixtureOrder}<https://click.example.test/order?qs=synthetic-order>
Morgan, we're getting ready to ship your order
[Bullseye next to an open box]

Your shipping label has been created and we processed a payment of $63.96 for your item. You’ll find your tracking number below. Please allow 24 hours for tracking info to become available.

Shipping
[down arrow]

Delivers to: Sample Recipient, 12 Sample Lane Floor 2, Sample City, NJ, 07004

United Parcel Service Tracking # ${fixtureTracking}

(Please allow 24 hours for tracking info to become available.)`;
const rawOtp = 'Your verification code is [123456].\nProduct option: [Large]\nContact: help@example.test\nAlternate contact: support@www.example.test\n[Company Logo] <https://click.example.test/image>\nThis code expires in 10 minutes.';
const rawPromotional = `Fresh ideas and offers for the season. ${'\u200c\u200b'.repeat(40)}
[Target]

Deal of the Day

Discover a fresh collection of great gifts for the whole family.

Explore the deals

deal of
the day

DISCOVER A FRESH COLLECTION
OF GREAT GIFTS FOR
THE WHOLE FAMILY.

Explore the deals

Top offers you can’t miss
[Product recommendation number 1. Please tap or click for details.]
[Product recommendation number 2. Please tap or click for details.]
[]

Toy deal: Save $10 on a $50 purchase through 11/30.

Gift Ideas for Kids

Gift Ideas for Kids

0–24 Months

[] []

2–4 Years

Under $5

Under $25

We’ll match the price if it goes lower on items purchased between 11/1–12/24.

Some exclusions apply.

*See the full details of all deals. Some restrictions apply.
Offer Details
Clothing Shoes Home Electronics Toys Grocery Help Privacy

Promotions valid Sunday–Saturday unless otherwise stated. Pricing and availability may vary by location. This synthetic paragraph represents lengthy routine newsletter terms.

©2026 Synthetic Retailer, Inc.

Subscribe ›
Get more offers from the source.

Unsubscribe ›
If you no longer wish to receive our commercial email advertisements, simply unsubscribe.

Contact us ›
Synthetic Retailer Guest Relations, P.O. Box 0000, Example City, NJ 00000.`;
const messages = [
  { id: 'immutable/order+synthetic==', subject: 'Synthetic shipping confirmation', from: 'orders@example.test', receivedAt: '2026-11-16T15:00:00Z', preview: `[Target Logo] <https://click.example.test/logo> Order #${fixtureOrder} is preparing to ship.`, isRead: true },
  { id: 'immutable/verification+synthetic==', subject: 'Synthetic verification code', from: 'security@example.test', receivedAt: '2026-11-16T15:01:00Z', preview: '[Company Logo] <https://click.example.test/image> Your code is [123456].', isRead: true },
  { id: 'immutable/newsletter+synthetic==', subject: 'Synthetic weekly offers', from: 'deals@example.test', receivedAt: '2026-11-16T15:02:00Z', preview: 'Deal of the Day\n[Product recommendation number 1. Please tap or click for details.]\n[]', isRead: true }
];
let server, desktop, page;
const errors = [], unexpectedRequests = [];

try {
  const productImport = file => '/@fs/' + path.join(root, file).replaceAll('\\', '/');
  await writeFile(path.join(directory, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><title>Email reader fixture</title><style>*,*::before,*::after{box-sizing:border-box}body{margin:0}p{margin:0}ul,ol{list-style:none;margin:0;padding:0}button{cursor:pointer}#root{min-height:100vh;--font-sans:Arial,sans-serif}.email-messages{max-width:1000px;width:100%;margin:0 auto}</style></head><body><main id="root" class="email-workspace"></main><script type="module" src="/fixture.tsx"></script></body></html>');
  await writeFile(path.join(directory, 'fixture.tsx'), `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { EmailInbox } from ${JSON.stringify(productImport('src/components/emails/EmailInbox.tsx'))};
    import ${JSON.stringify(productImport('src/components/emails/emails.css'))};
    const messages = ${JSON.stringify(messages)};
    const raw = ${JSON.stringify(Object.fromEntries([[messages[0].id, rawOrder], [messages[1].id, rawOtp], [messages[2].id, rawPromotional]]))};
    const account = { id: 'synthetic-mailbox', email: 'reader@example.test', provider: 'outlook', connected: true, hasLoginPassword: false, deletionAccess: 'ready' };
    const events = { read: [], deleted: [] };
    window.readerFixture = { messages, raw, events };
    const api = { async readMessage(input) { events.read.push({ ...input }); return { value: raw[input.messageId] }; } };
    createRoot(document.getElementById('root')).render(<EmailInbox api={api as any} account={account as any} messages={messages} active deleteBusy={false}
      onDelete={async (selectedAccount, selectedMessage) => { events.deleted.push({ accountId: selectedAccount.id, messageId: selectedMessage.id, subject: selectedMessage.subject }); }} />);
  `);
  server = await createServer({
    configFile: false, root: directory, plugins: [react()],
    resolve: { alias: { react: path.join(root, 'node_modules/react'), 'react-dom': path.join(root, 'node_modules/react-dom') } },
    server: { host: '127.0.0.1', port: 0, strictPort: true, fs: { allow: [root, directory] }, watch: { ignored: ['**/profile/**'] } }
  });
  await server.listen();
  const address = server.httpServer.address();
  assert.ok(address && typeof address !== 'string');
  const origin = 'http://127.0.0.1:' + address.port;
  await writeFile(path.join(directory, 'package.json'), JSON.stringify({ name: 'habibi-email-reader-fixture', main: 'bootstrap.cjs' }));
  await writeFile(path.join(directory, 'bootstrap.cjs'), `
    const { app, BrowserWindow } = require('electron');
    app.whenReady().then(() => {
      const window = new BrowserWindow({ show: false, width: 1280, height: 900, webPreferences: { contextIsolation: true, nodeIntegration: false, offscreen: true, backgroundThrottling: false } });
      window.loadURL(${JSON.stringify(origin)});
    });
    app.on('window-all-closed', () => app.quit());
  `);
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  desktop = await electron.launch({ executablePath: path.join(root, 'node_modules/electron/dist/electron.exe'), args: [directory, '--user-data-dir=' + path.join(directory, 'profile')], env, timeout: 30000 });
  assert.equal(await desktop.evaluate(({ app }) => app.getPath('userData')), path.join(directory, 'profile'));
  page = await desktop.firstWindow();
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (new URL(request.url()).origin !== origin) unexpectedRequests.push(request.url()); });
  const message = subject => page.getByRole('listitem').filter({ has: page.getByText(subject, { exact: true }) });
  const shipping = message(messages[0].subject), verification = message(messages[1].subject), promotional = message(messages[2].subject);
  const reader = page.getByRole('region', { name: 'Message reader', exact: true });
  const body = () => reader.locator('.email-message-text');
  const showOriginal = () => reader.getByRole('button', { name: 'Show original text', exact: true });
  const showClean = () => reader.getByRole('button', { name: 'Show clean text', exact: true });
  const open = async selected => { await selected.getByRole('button').click(); await body().waitFor(); };

  await shipping.waitFor();
  const previews = await page.locator('.email-preview').allTextContents();
  assert.equal(previews.length, 3);
  assert.ok(previews[0].includes(fixtureOrder));
  assert.ok(previews[1].includes('[123456]'));
  assert.doesNotMatch(previews.join('\n'), /https?:|\[Target Logo\]|\[Company Logo\]/i, 'Collapsed previews use the clean view.');
  assert.doesNotMatch(previews[2], /product recommendation|\[\s*\]/i, 'Newsletter previews omit decorative recommendation labels and empty image placeholders.');

  await open(shipping);
  const cleaned = await body(shipping).textContent();
  for (const fact of [fixtureOrder, '$63.96', 'Sample Recipient', '12 Sample Lane Floor 2', '07004', 'United Parcel Service', fixtureTracking, 'shipping label has been created']) {
    assert.ok(cleaned.includes(fact), 'Shipping fact remains readable: ' + fact);
  }
  assert.doesNotMatch(cleaned, /https?:|\[Target Logo\]|\[Bullseye next to an open box\]|\[down arrow\]/i);
  await mkdir(path.join(root, 'build'), { recursive: true });
  for (const dark of [false, true]) {
    await page.evaluate(dark => document.documentElement.classList.toggle('dark', dark), dark);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.ok(await page.locator('body').evaluate(element => element.scrollWidth <= innerWidth), 'Reader fits without horizontal overflow in either theme.');
    await page.screenshot({ path: path.join(root, 'build', dark ? 'email-reader-clean-dark.png' : 'email-reader-clean.png'), fullPage: true });
  }
  await page.evaluate(() => document.documentElement.classList.remove('dark'));
  await showOriginal(shipping).click();
  assert.equal(await body(shipping).textContent(), rawOrder, 'Original view retains the exact API text.');
  await showClean(shipping).click();
  assert.equal(await body(shipping).textContent(), cleaned);

  await showOriginal(shipping).click();
  await open(verification);
  await showOriginal(verification).waitFor();
  assert.equal(await showClean(verification).count(), 0, 'A newly opened message starts in clean mode.');
  const otp = await body(verification).textContent();
  assert.ok(otp.includes('[123456]'));
  assert.ok(otp.includes('[Large]'));
  assert.ok(otp.includes('help@example.test'));
  assert.ok(otp.includes('support@www.example.test'), 'A valid www email domain survives URL cleanup.');
  assert.doesNotMatch(otp, /https?:|\[Company Logo\]/i);
  await open(shipping);
  await showOriginal(shipping).waitFor();
  assert.equal(await body(shipping).textContent(), cleaned, 'Returning to another message resets the original-text toggle.');

  await reader.getByRole('button', { name: 'Delete message', exact: true }).click();
  const confirmation = page.getByRole('dialog', { name: 'Delete message', exact: true });
  await confirmation.getByText('reader@example.test', { exact: true }).waitFor();
  await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click();
  assert.deepEqual(await page.evaluate(() => window.readerFixture.events.deleted), []);
  await reader.getByRole('button', { name: 'Delete message', exact: true }).click();
  await confirmation.getByRole('button', { name: 'Move to Deleted Items', exact: true }).click();
  assert.deepEqual(await page.evaluate(() => window.readerFixture.events.deleted), [{ accountId: 'synthetic-mailbox', messageId: messages[0].id, subject: messages[0].subject }]);
  assert.deepEqual(await page.evaluate(() => window.readerFixture.messages), messages, 'Display cleanup does not alter source message metadata.');
  assert.equal(await page.evaluate(id => window.readerFixture.raw[id], messages[0].id), rawOrder);
  assert.deepEqual(await page.evaluate(() => window.readerFixture.events.read), [messages[0], messages[1], messages[0]].map(message => ({ id: 'synthetic-mailbox', messageId: message.id })));

  await open(promotional);
  const promotion = await body(promotional).textContent();
  for (const fact of ['Toy deal: Save $10 on a $50 purchase through 11/30.', '0–24 Months', '2–4 Years', 'Under $5', 'Under $25', '11/1–12/24', 'Some exclusions apply.', 'Some restrictions apply.']) {
    assert.ok(promotion.includes(fact), 'Meaningful newsletter detail remains readable: ' + fact);
  }
  assert.equal((promotion.match(/deal of the day/gi) || []).length, 1, 'Responsive heading is shown only once.');
  assert.equal((promotion.match(/discover a fresh collection of great gifts for the whole family/gi) || []).length, 1, 'Wrap/case variations of repeated prose are shown only once.');
  assert.equal((promotion.match(/gift ideas for kids/gi) || []).length, 1, 'Repeated nearby section headings are compacted.');
  assert.doesNotMatch(promotion, /[\u200b-\u200d]|product recommendation|\[\s*\]|promotions valid|©2026|unsubscribe|guest relations|grocery help privacy/i, 'Newsletter filler, image-only labels and verified boilerplate footer are hidden.');
  for (const dark of [false, true]) {
    await page.evaluate(dark => document.documentElement.classList.toggle('dark', dark), dark);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.ok(await page.locator('body').evaluate(element => element.scrollWidth <= innerWidth), 'Clean newsletter fits without horizontal overflow.');
    await page.screenshot({ path: path.join(root, 'build', dark ? 'email-reader-promotional-dark.png' : 'email-reader-promotional.png'), fullPage: true });
  }
  await showOriginal(promotional).click();
  assert.equal(await body(promotional).textContent(), rawPromotional, 'Newsletter original view preserves exact responsive duplicates, zero-width filler and footer.');
  await showClean(promotional).click();
  assert.equal(await body(promotional).textContent(), promotion);
  assert.equal(await page.evaluate(id => window.readerFixture.raw[id], messages[2].id), rawPromotional, 'Newsletter cleanup never changes original source.');
  assert.deepEqual(await page.evaluate(() => window.readerFixture.events.read), [messages[0], messages[1], messages[0], messages[2]].map(message => ({ id: 'synthetic-mailbox', messageId: message.id })));
  assert.equal(await page.locator('img').count(), 0);
  assert.deepEqual(errors, []);
  assert.deepEqual(unexpectedRequests, [], 'Reader never fetches removed remote images or tracking links.');
  console.log('PASS: clean shipping facts and previews; compact newsletter duplicates/placeholders/footer with offers preserved; exact original toggles; clean mode resets; OTP, options and email preserved; original delete ID; no remote content or source mutation.');
} finally {
  await desktop?.close();
  await server?.close();
  const target = await realpath(directory);
  assert.equal(path.dirname(target), await realpath(tmpdir()));
  assert.ok(path.basename(target).startsWith('habibi-email-reader-'));
  await rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
