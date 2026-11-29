const assert = require('node:assert/strict');
const { safeStorage } = require('./email-message-move-fixture.cjs');
const { beforeTime } = require('../desktop/order-discord.cjs');
const accounts = [
  { id: 'a', email: 'alpha@outlook.com', provider: 'outlook', graphId: 'graph-a', refreshToken: 'fixture-a' },
  { id: 'b', email: 'beta@outlook.com', provider: 'outlook', graphId: 'graph-b', refreshToken: 'fixture-b' },
  { id: 'paulina-fixture', email: 'paulina-fixture@outlook.com', provider: 'outlook', graphId: 'graph-p', refreshToken: 'fixture-p' },
  { id: 'disconnected-fixture', email: 'disconnected-fixture@outlook.com', provider: 'outlook' }
];
function createOrdersFixture() {
  const requests = [], urls = [];
  const date = days => new Date(Date.now() - days * 86400_000).toISOString();
  const messages = [
    { id: 'ordered', subject: "Thanks for shopping with us! Here's your order #:123-456.", receivedDateTime: date(3), body: { contentType: 'text', content: 'Order #123-456\nOrder total\n$129.99\nDelivers to:\nJane Doe, 1 Test Street, Sample, NY 10001\n[Pokemon cards]\nPokemon cards<https://click.oe1.target.com/synthetic>\nQty: 1\n$120.00 / ea\nOrder Summary\nTotal\n$129.99' } },
    { id: 'ship', subject: 'Your order shipped', receivedDateTime: date(2), body: { contentType: 'text', content: 'Order number: 123-456\nUPS\nTracking number: 1Z999AA10123456784\nExpected delivery: Tomorrow' } },
    { id: 'partial', subject: 'Some items canceled', receivedDateTime: date(1), body: { contentType: 'text', content: 'Order number: 123-456\nSome items canceled\nReason: Out of stock\nCanceled amount: USD 20.00' } },
    { id: 'marketing', subject: 'Weekly deals', receivedDateTime: date(1), body: { contentType: 'text', content: 'Save on your next order!' } }
  ].map(m => ({ ...m, from: { emailAddress: { address: 'orders@oe1.target.com' } }, toRecipients: [{ emailAddress: { address: 'jane-alias@example.test' } }],
    internetMessageId: `<${m.id}@target.com>` }));
  const discordChannel = '100000000000000001', discordGuild = '100000000000000002', discordBot = '100000000000000003';
  const discordMessages = [
    ['Successful Checkout!', '123-456', 'jane-alias@example.test', 4],
    ['Successful Checkout (Review Hold)', '999-111', 'other@example.test', 2],
    ['Payment Declined', '999-222', 'third@example.test', 1]
  ].map(([title, number, recipient, days]) => ({ id: beforeTime(Date.now() - days * 86400_000), channel_id: discordChannel, timestamp: date(days),
    webhook_id: '100000000000000004', author: { bot: true, username: 'Synthetic checkout bot' },
    embeds: [{ title, description: '[Pokemon cards](https://www.target.com/test)', fields: [
      { name: 'Site', value: 'Target' }, { name: 'Order ID', value: number }, { name: 'Profile', value: recipient }, { name: 'Quantity', value: '||1||' },
      { name: 'Proxy', value: 'synthetic.invalid:1234:discard-user:discard-password' }
    ] }] }));
  for (const [site, n] of [['menards', 1], ['PokemonCenter', 2]]) discordMessages.push({
    id: (BigInt(beforeTime(Date.now() - 86400_000)) + BigInt(n)).toString(), channel_id: discordChannel, timestamp: date(1),
    webhook_id: '100000000000000004', author: { bot: true, username: 'Synthetic checkout bot' }, embeds: [{ title: '**Payment Declined!**', fields: [
      { name: 'Site', value: site }, { name: 'Profile', value: 'no-match@example.test' }, { name: 'Product', value: 'Pokemon cards' }, { name: 'Quantity', value: '1' }
    ] }]
  });
  const fixture = { requests, urls, messages, discordMessages, discordRequests: [], discordIntent: true };
  fixture.options = { safeStorage, openLoginTask: undefined, readTrackingPage: undefined,
    openExternal: async url => { assert.match(url, /^https:\/\/(?:www\.ups\.com\/track|discord\.com\/channels\/\d+\/\d+\/\d+$)/); urls.push(url); },
    async fetch(href, config) {
      const url = new URL(href);
      if (url.origin === 'https://discord.com') {
        assert.equal(config.method, 'GET'); assert.equal(config.headers.Authorization, 'Bot synthetic.bot.token.only-123456');
        fixture.discordRequests.push(url.pathname);
        if (url.pathname.endsWith('/users/@me')) return Response.json({ id: discordBot, bot: true, username: 'Order reader' });
        if (url.pathname.endsWith('/applications/@me')) return Response.json({ flags: fixture.discordIntent ? 1 << 19 : 0 });
        if (url.pathname.endsWith('/roles')) return Response.json([{ id: discordGuild, permissions: '66560' }]);
        if (url.pathname.includes('/members/')) return Response.json({ roles: [] });
        if (url.pathname.endsWith('/messages')) return Response.json(discordMessages.filter(m => BigInt(m.id) < BigInt(url.searchParams.get('before'))));
        if (url.pathname.includes('/channels/')) return Response.json({ id: discordChannel, name: 'checkouts', guild_id: discordGuild, type: 0, permission_overwrites: [] });
        throw new Error('Unexpected Discord request');
      }
      if (url.pathname.endsWith('/token')) {
        assert.equal(config.body.get('grant_type'), 'refresh_token');
        return Response.json({ access_token: config.body.get('refresh_token'), expires_in: 3600 });
      }
      assert.equal(config.method ?? 'GET', 'GET'); assert.equal(url.origin, 'https://graph.microsoft.com');
      assert.equal(url.pathname, '/v1.0/me/mailFolders/inbox/messages');
      requests.push({ token: config.headers.Authorization, filter: url.searchParams.get('$filter'),
        prefer: config.headers.Prefer, cursor: url.searchParams.get('$skiptoken') });
      assert.equal(config.headers.Authorization, 'Bearer fixture-a', 'Only the selected synthetic inbox may be scanned');
      return Response.json({ value: messages });
    }
  };
  return fixture;
}
module.exports = { accounts, createOrdersFixture };
