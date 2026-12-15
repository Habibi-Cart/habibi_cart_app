const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, readFile, writeFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { parseRaffleMessage } = require('../desktop/raffle-parser.cjs');
const { createOrders } = require('../desktop/orders.cjs');

test('parseRaffleMessage detects Amazon purchase invitations, deadlines, and claim URLs', () => {
  const result = parseRaffleMessage({
    id: 'msg-amz-1',
    accountId: 'acc-1',
    accountEmail: 'main@gmail.com',
    from: 'store-news@amazon.com',
    to: ['alias123@icloud.com'],
    receivedAt: '2026-12-10T15:00:00Z',
    subject: "You've been invited to purchase Pokémon TCG Prismatic Evolutions ETB",
    html: true,
    body: '<p>Good news! Your invitation to purchase is ready. Please complete your order within 72 hours.</p><a href="https://www.amazon.com/dp/B0EXAMPLE123">Buy Now</a>'
  });

  assert.ok(result, 'Amazon invitation should match');
  assert.equal(result.retailer, 'Amazon');
  assert.equal(result.kind, 'invited');
  assert.equal(result.originalRecipient, 'alias123@icloud.com');
  assert.match(result.product, /Prismatic Evolutions ETB/i);
  assert.match(result.claimDeadline, /72 hours/i);
  assert.equal(result.claimUrl, 'https://www.amazon.com/dp/B0EXAMPLE123');
});

test('parseRaffleMessage detects EQL, Nike SNKRS, Topps, and Kith wins & selections', () => {
  const eql = parseRaffleMessage({
    id: 'msg-eql-1',
    accountId: 'acc-1',
    accountEmail: 'user@outlook.com',
    from: 'no-reply@eql.com',
    to: ['user@outlook.com'],
    receivedAt: '2026-12-10T14:00:00Z',
    subject: 'Congratulations, you won! Topps Chrome Hobby Box',
    body: 'You won the draw! Item: 2026 Topps Chrome Hobby Box. Your order is confirmed.'
  });
  assert.ok(eql);
  assert.equal(eql.retailer, 'EQL');
  assert.equal(eql.kind, 'won');
  assert.equal(eql.product, '2026 Topps Chrome Hobby Box');

  const snkrs = parseRaffleMessage({
    id: 'msg-nike-1',
    accountId: 'acc-1',
    accountEmail: 'user@outlook.com',
    from: 'notifications@nike.com',
    to: ['user@outlook.com'],
    receivedAt: '2026-12-10T13:00:00Z',
    subject: "GOT 'EM: Air Jordan 1 High OG",
    body: "You got 'em! Your pair is secured."
  });
  assert.ok(snkrs);
  assert.equal(snkrs.retailer, 'Nike');
  assert.equal(snkrs.kind, 'won');

  const kith = parseRaffleMessage({
    id: 'msg-kith-1',
    accountId: 'acc-2',
    accountEmail: 'user2@icloud.com',
    from: 'drawings@kith.com',
    to: ['user2@icloud.com'],
    receivedAt: '2026-12-10T12:00:00Z',
    subject: "You've been selected in the Kith Drawing",
    body: "Congratulations! You've been selected to purchase the New Balance 991v2."
  });
  assert.ok(kith);
  assert.equal(kith.retailer, 'Kith');
  assert.equal(kith.kind, 'selected');

  const targetSelected = parseRaffleMessage({
    id: 'msg-target-sel-1',
    accountId: 'acc-1',
    accountEmail: 'user@outlook.com',
    from: 'orders@target.com',
    to: ['user@outlook.com'],
    receivedAt: '2026-12-10T14:30:00Z',
    subject: 'You were selected in the drawing!',
    body: 'Congrats! You were selected in the drawing to purchase Pokémon TCG Booster Bundle.'
  });
  assert.ok(targetSelected);
  assert.equal(targetSelected.retailer, 'Target');
  assert.equal(targetSelected.kind, 'selected');

  const pkcInvited = parseRaffleMessage({
    id: 'msg-pkc-inv-1',
    accountId: 'acc-1',
    accountEmail: 'user@outlook.com',
    from: 'pokemoncenter@em.pokemon.com',
    to: ['user@outlook.com'],
    receivedAt: '2026-12-10T15:10:00Z',
    subject: 'You’re Invited: Pokémon Center Exclusive Drop',
    body: 'You’re invited to shop this limited release before it sells out.'
  });
  assert.ok(pkcInvited);
  assert.equal(pkcInvited.retailer, 'Pokémon Center');
  assert.equal(pkcInvited.kind, 'invited');
  assert.match(pkcInvited.product, /Pokémon Center Exclusive Drop/i);
});

test('parseRaffleMessage rejects losses, entry confirmations, sweepstakes spam, and non-retail invites', () => {
  const rejectedSamples = [
    {
      id: 'loss-1',
      from: 'no-reply@eql.com',
      subject: 'Update on your entry',
      body: "Unfortunately, your entry was not selected this time. Better luck next time!"
    },
    {
      id: 'loss-2',
      from: 'notifications@nike.com',
      subject: "Sorry, you didn't win the draw",
      body: "You didn't get 'em this time."
    },
    {
      id: 'entry-only',
      from: 'store-news@amazon.com',
      subject: "We've received your invitation request",
      body: "Thanks for requesting an invitation. If you're selected, we'll email you."
    },
    {
      id: 'target-entered-drawing',
      from: 'orders@target.com',
      subject: 'You entered the drawing!',
      body: "You're entered in the Target drawing. If you are selected in the drawing, we will email you with a link to purchase."
    },
    {
      id: 'conditional-selected-body',
      from: 'no-reply@eql.com',
      subject: 'Drawing Entry Confirmed',
      body: "Your entry is confirmed. If you've been selected to purchase, your card will be charged automatically."
    },
    {
      id: 'promo-1',
      from: 'deals@target.com',
      subject: 'Enter for a chance to win a $500 gift card!',
      body: 'Join our holiday sweepstakes today for your chance to win!'
    },
    {
      id: 'cal-invite',
      from: 'calendar-notification@google.com',
      subject: "You've been invited: Team Sync",
      body: 'Calendar invitation for weekly standup.'
    },
    {
      id: 'survey-invite',
      from: 'feedback@walmart.com',
      subject: "You've been invited to take a survey",
      body: 'Tell us about your recent store visit.'
    }
  ];

  for (const sample of rejectedSamples) {
    const parsed = parseRaffleMessage({
      ...sample,
      accountId: 'acc-1',
      accountEmail: 'user@outlook.com',
      to: ['user@outlook.com'],
      receivedAt: '2026-12-10T10:00:00Z'
    });
    assert.equal(parsed, null, `Sample "${sample.id}" should not match as a raffle win/invite`);
  }
});

test('createOrders scans raffles alongside orders, supports dedicated connected-inbox raffle scan, claim toggle, and persistent dismiss', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'habibi-raffle-test-'));
  const storePath = path.join(dir, 'email-orders.enc');
  const readEncrypted = async (file, fallback) => {
    try { return JSON.parse(await readFile(file, 'utf8')); }
    catch { return fallback; }
  };
  const writeEncrypted = async (file, value) => {
    await writeFile(file, JSON.stringify(value), 'utf8');
  };

  try {
    const accounts = [
      { id: 'acc-1', email: 'inbox1@gmail.com', connected: true },
      { id: 'acc-2', email: 'inbox2@icloud.com', connected: true }
    ];
    const messagesByAccount = {
      'acc-1': [
        {
          id: 'm1',
          from: 'store-news@amazon.com',
          to: ['inbox1@gmail.com'],
          receivedAt: '2026-12-10T15:00:00Z',
          subject: "You've been invited to purchase Switch 2 Bundle",
          body: 'Your invitation to purchase is ready within 72 hours.'
        }
      ],
      'acc-2': [
        {
          id: 'm2',
          from: 'no-reply@eql.com',
          to: ['inbox2@icloud.com'],
          receivedAt: '2026-12-10T16:00:00Z',
          subject: 'You won! Pokémon Center Exclusive Box',
          body: 'Congratulations, you won! Item: Pokémon Center Exclusive Box.'
        }
      ]
    };

    const orders = createOrders({
      path: storePath,
      readEncrypted,
      writeEncrypted,
      listAccounts: async () => accounts,
      scanPage: async ({ id }) => ({ messages: messagesByAccount[id] ?? [], nextCursor: null }),
      now: () => Date.parse('2026-12-10T18:00:00Z')
    });

    // Dedicated raffle scan checks all connected inboxes even before order settings are configured
    const started = orders.ordersScanRaffles({ days: 30 });
    assert.equal(started.running, true);
    while (orders.ordersRafflesStatus().running) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }

    let workspace = await orders.ordersList();
    assert.equal(workspace.raffles.length, 2);
    // Sorted newest first
    assert.equal(workspace.raffles[0].retailer, 'EQL');
    assert.equal(workspace.raffles[0].kind, 'won');
    assert.equal(workspace.raffles[1].retailer, 'Amazon');
    assert.equal(workspace.raffles[1].kind, 'invited');

    // Mark first raffle as claimed
    workspace = await orders.ordersUpdateRaffle({ id: workspace.raffles[0].id, claimed: true });
    assert.equal(workspace.raffles[0].claimed, true);

    // Dismiss second raffle and verify rescan does not re-add it
    const dismissedId = workspace.raffles[1].id;
    workspace = await orders.ordersDeleteRaffle({ ids: [dismissedId] });
    assert.equal(workspace.raffles.length, 1);

    orders.ordersScanRaffles({ days: 30 });
    while (orders.ordersRafflesStatus().running) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    workspace = await orders.ordersList();
    assert.equal(workspace.raffles.length, 1, 'Dismissed raffle stays dismissed on rescan');
    assert.equal(workspace.raffles[0].claimed, true, 'Claimed status survives rescan');

    orders.closeOrders();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('ordersScanRaffles scans incrementally from lastScan and reuses IMAP watermark instead of rescanning 30 days', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'habibi-raffle-inc-'));
  const storePath = path.join(dir, 'email-orders.enc');
  const readEncrypted = async (file, fallback) => {
    try { return JSON.parse(await readFile(file, 'utf8')); }
    catch { return fallback; }
  };
  const writeEncrypted = async (file, value) => {
    await writeFile(file, JSON.stringify(value), 'utf8');
  };

  try {
    let clock = Date.parse('2026-12-10T18:00:00Z');
    const calls = [];
    const orders = createOrders({
      path: storePath,
      readEncrypted,
      writeEncrypted,
      listAccounts: async () => [{ id: 'acc-1', email: 'inbox1@icloud.com', connected: true }],
      scanPage: async input => {
        calls.push({ since: input.since, until: input.until, watermark: input.watermark });
        return {
          messages: [],
          nextCursor: null,
          highestUid: { validity: '42', uid: calls.length === 1 ? 500 : 512 }
        };
      },
      now: () => clock
    });

    // Day 1: initial 30-day scan
    orders.ordersScanRaffles({ days: 30 });
    while (orders.ordersRafflesStatus().running) await new Promise(r => setTimeout(r, 15));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].since, new Date(clock - 30 * 86400_000).toISOString());
    assert.equal(calls[0].watermark, undefined);

    // Day 2 (24 hours later): scanning again with 30 days should ONLY scan from Day 1's lastScan (-5m overlap) + reuse UID watermark
    const day1Until = clock;
    clock += 24 * 60 * 60 * 1000;
    orders.ordersScanRaffles({ days: 30 });
    while (orders.ordersRafflesStatus().running) await new Promise(r => setTimeout(r, 15));
    assert.equal(calls.length, 2);
    assert.equal(calls[1].since, new Date(day1Until - 300_000).toISOString());
    assert.deepEqual(calls[1].watermark, { validity: '42', uid: 500 });

    // Expanding to 90 days reaches back 90 days as requested
    orders.ordersScanRaffles({ days: 90 });
    while (orders.ordersRafflesStatus().running) await new Promise(r => setTimeout(r, 15));
    assert.equal(calls.length, 3);
    assert.equal(calls[2].since, new Date(clock - 90 * 86400_000).toISOString());
    assert.equal(calls[2].watermark, undefined);

    orders.closeOrders();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('parseRaffleMessage decodes HTML entities in subjects and product titles (e.g. Pok&#233;mon and You&#39;ve)', () => {
  const parsed = parseRaffleMessage({
    id: 'msg-entity-1',
    accountId: 'acc-1',
    accountEmail: 'user@outlook.com',
    from: 'store-news@amazon.com',
    to: ['buyer@icloud.com'],
    receivedAt: '2026-12-10T15:00:00Z',
    subject: 'You&#39;ve been invited to purchase Pok&#233;mon Trading Card Game &amp; ETB',
    html: true,
    body: '<p>Your invitation expires within 24 hours.</p><a href="https://www.amazon.com/dp/B0POKE123?a=1&amp;b=2">Buy Now</a>'
  });
  assert.ok(parsed);
  assert.equal(parsed.kind, 'invited');
  assert.equal(parsed.subject, "You've been invited to purchase Pokémon Trading Card Game & ETB");
  assert.equal(parsed.product, 'Pokémon Trading Card Game & ETB');
  assert.equal(parsed.claimUrl, 'https://www.amazon.com/dp/B0POKE123?a=1&b=2');
});

test('unified lookback supports Today/7/14/30/90 days max and clamps legacy 365-day settings cleanly', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'habibi-raffle-lookback-'));
  const storePath = path.join(dir, 'email-orders.enc');
  let stored = {
    version: 1, parserVersion: 10, raffleParserVersion: 2,
    settings: { accountIds: ['acc-1'], days: 365, automatic: false },
    checkpoints: {}, raffleCheckpoints: {}, orders: [],
    raffles: [{
      id: 'r-legacy', key: 'r-legacy', parserVersion: 2, retailer: 'Amazon', knownRetailer: true,
      kind: 'invited', matchedPhrase: "You've been invited",
      subject: 'You&#39;ve been invited to purchase Pok&#233;mon TCG',
      product: 'Pok&#233;mon TCG', from: 'store-news@amazon.com', accountId: 'acc-1',
      accountEmail: 'inbox1@gmail.com', messageId: 'm-leg', originalRecipient: 'buyer@icloud.com',
      receivedAt: '2026-12-10T15:00:00Z', snippet: 'Your invitation expires within 24 hours.',
      text: 'Your invitation expires within 24 hours.'
    }]
  };
  const orders = createOrders({
    path: storePath,
    readEncrypted: async () => structuredClone(stored),
    writeEncrypted: async (_f, val) => { stored = structuredClone(val); },
    listAccounts: async () => [{ id: 'acc-1', email: 'inbox1@gmail.com', connected: true }],
    scanPage: async () => ({ messages: [], nextCursor: null }),
    now: () => Date.parse('2026-12-10T18:00:00Z')
  });
  try {
    const view = await orders.ordersList();
    assert.equal(view.settings.days, 90, 'Legacy 365-day setting clamps to 90 days max');
    assert.equal(view.raffles[0].product, 'Pokémon TCG', 'Legacy mangled raffle title repairs on load');
    await orders.ordersConfigure({ accountIds: ['acc-1'], days: 1, automatic: false });
    await orders.ordersConfigure({ accountIds: ['acc-1'], days: 14, automatic: false });
    await assert.rejects(
      orders.ordersConfigure({ accountIds: ['acc-1'], days: 365, automatic: false }),
      /scan period/i
    );
    orders.closeOrders();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
