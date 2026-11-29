import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanEmailText, extractVerificationLinks, splitTextWithUrls } from '../src/utils/emailText';

test('shipping email keeps useful facts while removing image labels and tracking links', () => {
  const raw = `[Target Logo] <https://click.example.test/?qs=long-token>
Order #123456789<https://click.example.test/order>
Alex, we're getting ready to ship your order
[Bullseye next to an open box]

Your shipping label has been created and we processed a payment of $63.96 for your item.
Shipping
[down arrow]

Delivers to: Alex Example, 123 Test Lane, Example, NJ, 07004
United Parcel Service Tracking # 1ZTEST000000000001
(Please allow 24 hours for tracking info to become available.)`;
  const cleaned = cleanEmailText(raw);
  for (const fact of ['Order #123456789', "we're getting ready to ship your order", 'shipping label has been created', '$63.96', 'Delivers to: Alex Example, 123 Test Lane', 'United Parcel Service Tracking # 1ZTEST000000000001', 'Please allow 24 hours']) assert.ok(cleaned.includes(fact), fact);
  assert.doesNotMatch(cleaned, /https:|click\.example|Target Logo|Bullseye|down arrow|\n{3}/i);
  assert.ok(raw.includes('https://click.example.test/'));
});

test('numeric codes, product variants and contact details survive bracket cleanup', () => {
  const raw = 'Your code is [123456].\nProduct [Large] [Blue] [SKU 456].\n[Order #123] [Tracking 456]\n[Security info]\nEmail alex@example.test or <backup@example.test>.\nCall (555) 010-1234.';
  assert.equal(cleanEmailText(raw), raw);
  assert.equal(cleanEmailText('[Target Logo] [Size logo print] [Item 42 icon] [USD $45] [you@example.test]'), '[Size logo print] [Item 42 icon] [USD $45] [you@example.test]');
});

test('markdown links retain their useful labels and markdown images disappear', () => {
  assert.equal(cleanEmailText('![Store logo](https://example.test/logo.png)\n[Order #123](https://example.test/order)\n[Track package](https://example.test/tracking)'), 'Order #123\nTrack package');
});

test('standalone, inline and wrapped web links are removed without losing surrounding facts', () => {
  assert.equal(cleanEmailText('Order #123 <https://example.test/\n?long=token>\nTracking 123 https://example.test/status\nwww.example.test/footer\nTotal $63.96'), 'Order #123\nTracking 123\n\nTotal $63.96');
});

test('URL-only messages return no invented details; the reader can expose the original', () => {
  assert.equal(cleanEmailText('<https://example.test/login?token=123>'), '');
  assert.equal(cleanEmailText('[Sign in](https://example.test/login?token=123)'), 'Sign in');
  assert.equal(cleanEmailText(''), '');
});

test('contact email addresses with www domains are not mistaken for web links', () => {
  assert.equal(cleanEmailText('Contact support@www.example.test or backup@example.test for help.\nVisit www.example.test'), 'Contact support@www.example.test or backup@example.test for help.\nVisit');
});

test('whitespace is compact while paragraphs, prices and punctuation remain readable', () => {
  assert.equal(cleanEmailText('  Order #123\r\n\r\n\r\n\tTotal\u00a0 $63.96  \r\n  2 × $24.99 each '), 'Order #123\n\nTotal $63.96\n2 × $24.99 each');
  assert.equal(cleanEmailText('2 items\n$24.99 each\nSubtotal $49.98\nTax $3.31'), '2 items\n$24.99 each\nSubtotal $49.98\nTax $3.31');
});

test('cleanup remains stable on repeated application', () => {
  const once = cleanEmailText('[Logo] <https://example.test>\n\nOrder #123\n[Medium]\n$25.00');
  assert.equal(cleanEmailText(once), once);
});

test('invisible preheader padding disappears while joined names and emoji remain intact', () => {
  const name = 'نام\u200cخانوادگی';
  const family = '👨‍👩‍👧‍👦';
  assert.equal(cleanEmailText(`Today’s deals ${'\u200c\u200b'.repeat(100)}\n${name} ${family}`), `Today’s deals\n${name} ${family}`);
});

test('empty images and exact numbered recommendation placeholders disappear without losing real products', () => {
  const raw = '[Target]\n[] [ ]\n[Product recommendation number 1. Please tap or click for details.]\n[Product recommendation number 2. Please tap or click for details.]\nProduct recommendation: Blue Binder $39.99\n[Product recommendation number 3: Blue Binder $39.99]\n[Item 4 icon]';
  assert.equal(cleanEmailText(raw), 'Product recommendation: Blue Binder $39.99\n[Product recommendation number 3: Blue Binder $39.99]\n[Item 4 icon]');
  assert.equal(cleanEmailText('[ ] Review order #123\n[x] Check payment\nRetailer [Target]\n[] []'), '[ ] Review order #123\n[x] Check payment\nRetailer [Target]');
});

test('nearby responsive newsletter duplicates collapse despite wrapping and case changes', () => {
  const raw = 'Deal of the Day\n\nGet today’s deal before it’s gone &\npreview upcoming deals.\n\nExplore the deals\n\ndeal of\nthe day\n\nGet today’s deal before it’s\ngone & preview upcoming deals.\n\nExplore the deals\n\nGift Ideas for Kids\n\nGift Ideas for Kids\n\nUnder $5\n\nUnder $10\n\n2–4 Years';
  const cleaned = cleanEmailText(raw);
  assert.equal(cleaned, 'Deal of the Day\n\nGet today’s deal before it’s gone &\npreview upcoming deals.\n\nGift Ideas for Kids\n\nUnder $5\n\nUnder $10\n\n2–4 Years');
  assert.equal(cleanEmailText(cleaned), cleaned);
});

test('verified promotional footer is hidden after the offer restrictions; actual offer terms survive', () => {
  const raw = 'Top deals\n\nUnder $5\n\nUnder $100\n\n0–24 Months\n\n14 & Older\n\nWe’ll match the price if it goes lower on items purchased between 11/1–12/24.\n\nSome exclusions apply.\n\n*See the full details of all deals. Some restrictions apply.\nOffer Details\nShop Help Privacy\n\nLifetime rewards program terms.\n\nPromotions valid Sunday–Saturday.\n\n©2026 Example Store\n\nUnsubscribe ›\n\nCommercial email advertisements. Contact our guest relations team.';
  const cleaned = cleanEmailText(raw);
  for (const fact of ['Under $5', 'Under $100', '0–24 Months', '14 & Older', '11/1–12/24', 'Some exclusions apply.', '*See the full details']) assert.ok(cleaned.includes(fact), fact);
  assert.doesNotMatch(cleaned, /Offer Details|Lifetime rewards|Promotions valid|©2026|Unsubscribe|Commercial email/i);
});

test('a lone footer-like heading never hides a message or its conditions', () => {
  for (const raw of ['Unsubscribe\n\nYour unsubscribe request is confirmed.', 'Offer Details\n\nShipping costs $5. Terms apply.', 'Top offers\n\nPromotions valid today only.\n\nUnder $25\n\n©2026 Example Store']) assert.equal(cleanEmailText(raw), raw);
});

test('transactional details following legal headings stay visible, including money and security codes', () => {
  const suffixes = ['Order ID: #123\nTotal: $49.98', 'Tracking Number: 1ZTEST000000000001\nDelivers to: Sample Recipient', 'Your order has shipped.', 'Your verification code is [123456].', 'Return by November 20.'];
  for (const suffix of suffixes) {
    const raw = `Top offers\n\nOffer details\n\nSome restrictions apply.\n\n©2026 Example Store\n\nUnsubscribe\n\n${suffix}`;
    assert.equal(cleanEmailText(raw), raw);
  }
});

test('matching amounts and separate transaction or product rows are never deduplicated', () => {
  const raw = 'Top offers\n\nBlue Binder $24.99\n\nRed Binder $24.99\n\n$24.99\n\n$24.99\n\nOrder #123\n\nBlue Binder\n\n2 items\n\nOrder #456\n\nBlue Binder\n\n2 items';
  assert.equal(cleanEmailText(raw), raw);
  const promo = 'Top offers\n\n$24.99\n\n$24.99\n\n2 items\n\n2 items';
  assert.equal(cleanEmailText(promo), promo);
});

test('extractVerificationLinks surfaces Topps/Fanatics verification URLs while skipping unsubscribe/social links', () => {
  const raw = `Welcome to Fanatics ONE!
Please verify your email address to finish setting up your Topps account.
Verify Email <https://id.fanatics.com/verify-email?token=abc123def456>
Unsubscribe <https://www.topps.com/unsubscribe>
Privacy Policy <https://www.topps.com/privacy>`;
  const links = extractVerificationLinks(raw, { subject: 'Verify your Topps email', from: 'noreply@topps.com' });
  assert.equal(links.length, 1);
  assert.equal(links[0].label, 'Verify Email');
  assert.equal(links[0].url, 'https://id.fanatics.com/verify-email?token=abc123def456');

  // Non-verification promotional email should not surface verification links
  assert.deepEqual(
    extractVerificationLinks('Shop today <https://www.example.test/sale>', { subject: 'Weekend deals', from: 'promo@example.test' }),
    []
  );
});

test('splitTextWithUrls preserves text and separates clickable https links', () => {
  const parts = splitTextWithUrls('Click https://id.fanatics.com/verify?t=123. Thanks!');
  assert.deepEqual(parts, [
    { text: 'Click ' },
    { text: 'https://id.fanatics.com/verify?t=123', url: 'https://id.fanatics.com/verify?t=123' },
    { text: '.' },
    { text: ' Thanks!' }
  ]);
});
