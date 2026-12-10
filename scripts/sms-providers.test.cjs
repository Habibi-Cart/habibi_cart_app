const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const { mkdtemp, readFile, rm } = require('node:fs/promises');
const { createSmsProviderService, normalizeUsPhone, extractSixDigitCode } = require('../desktop/sms-providers.cjs');

const mockSafeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: str => Buffer.from(`MOCKENC:${str}`, 'utf8'),
  decryptString: buf => {
    const raw = buf.toString('utf8');
    if (!raw.startsWith('MOCKENC:')) throw new Error('Bad mock ciphertext');
    return raw.slice('MOCKENC:'.length);
  }
};

function jsonResponse(payload, status = 200, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: name => headers[name.toLowerCase()] || null },
    text: async () => (typeof payload === 'string' ? payload : JSON.stringify(payload))
  };
}

test('normalizeUsPhone and extractSixDigitCode handle common SMS formats', () => {
  assert.equal(normalizeUsPhone('+1 (555) 010-1234'), '5550101234');
  assert.equal(normalizeUsPhone('15550105678'), '5550105678');
  assert.equal(normalizeUsPhone('555-010-9012'), '5550109012');
  assert.equal(extractSixDigitCode('Your Premium Bandai code is 123456.'), '123456');
  assert.equal(extractSixDigitCode('no digits here'), null);
});

test('SMS provider service encrypts keys on disk, sets defaults, and checks balances for all 5 providers', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'habibi-sms-test-'));
  const storePath = path.join(dir, 'sms-providers.json');

  try {
    const fetchMock = async (url, opts) => {
      if (url.includes('5sim.net/v1/user/profile')) {
        assert.equal(opts.headers.Authorization, 'Bearer key-5sim-secret');
        return jsonResponse({ balance: 142.5 });
      }
      if (url.includes('api.smspool.net/request/balance')) {
        return jsonResponse({ balance: '18.75' });
      }
      if (url.includes('textverified.com/api/pub/v2/auth')) {
        assert.equal(opts.headers['X-API-KEY'], 'key-tv-secret');
        assert.equal(opts.headers['X-API-USERNAME'], 'user@example.com');
        return jsonResponse({ token: 'tv-bearer-123' });
      }
      if (url.includes('textverified.com/api/pub/v2/account/me')) {
        assert.equal(opts.headers.Authorization, 'Bearer tv-bearer-123');
        return jsonResponse({ currentBalance: 24.5 });
      }
      if (url.includes('api.wealthsms.com/v1/balance')) {
        return jsonResponse({ balance: 9.25, currency: 'USD' });
      }
      if (url === 'https://app.gearsms.com/api/v1/balance') {
        assert.equal(opts.headers['X-API-Key'], 'gs_live_secret_key');
        return jsonResponse({ success: true, statusCode: 200, data: { user: 'dev@example.com', balance: 125.5 } });
      }
      return jsonResponse({ error: 'unexpected' }, 404);
    };

    const svc = createSmsProviderService({ storePath, safeStorage: mockSafeStorage, fetch: fetchMock });

    await svc.saveProvider({ providerId: '5sim', apiKey: 'key-5sim-secret' });
    await svc.saveProvider({ providerId: 'smspool', apiKey: 'key-smspool-secret' });
    await svc.saveProvider({ providerId: 'wealthsms', apiKey: 'key-wealth-secret' });
    await svc.saveProvider({ providerId: 'gearsms', apiKey: 'gs_live_secret_key' });
    await svc.saveProvider({ providerId: 'textverified', apiKey: 'key-tv-secret', username: 'user@example.com', setAsDefault: true });

    // Confirm raw API keys are never written in plaintext on disk
    const rawFile = await readFile(storePath, 'utf8');
    assert.ok(!rawFile.includes('key-5sim-secret'));
    assert.ok(!rawFile.includes('key-smspool-secret'));
    assert.ok(!rawFile.includes('key-wealth-secret'));
    assert.ok(!rawFile.includes('gs_live_secret_key'));
    assert.ok(!rawFile.includes('key-tv-secret'));

    const listed = await svc.list();
    assert.equal(listed.defaultProvider, 'textverified');
    assert.equal(listed.providers.filter(p => p.configured).length, 5);

    const b5 = await svc.checkBalance({ providerId: '5sim' });
    assert.equal(b5.formatted, '142.50 RUB');

    const bPool = await svc.checkBalance({ providerId: 'smspool' });
    assert.equal(bPool.formatted, '$18.75');

    const bWealth = await svc.checkBalance({ providerId: 'wealthsms' });
    assert.equal(bWealth.formatted, '$9.25');

    const bTv = await svc.checkBalance({ providerId: 'textverified' });
    assert.equal(bTv.formatted, '$24.50');

    const bGear = await svc.checkBalance({ providerId: 'gearsms' });
    assert.equal(bGear.formatted, '$125.50');

    await svc.setDefault({ providerId: 'smspool' });
    const afterDefault = await svc.list();
    assert.equal(afterDefault.defaultProvider, 'smspool');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Local SMS loopback bridge requests, polls, and cancels orders using default provider without exposing API keys', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'habibi-sms-bridge-'));
  const storePath = path.join(dir, 'sms-providers.json');
  let cancelledId = '';

  try {
    const fetchMock = async url => {
      if (url.includes('5sim.net/v1/user/buy/activation/usa/any/premiumbandai')) {
        return jsonResponse({ id: 9001, phone: '+15550105678' });
      }
      if (url.includes('5sim.net/v1/user/check/9001')) {
        return jsonResponse({ id: 9001, status: 'RECEIVED', sms: [{ code: '123456', text: 'Code: 123456' }] });
      }
      if (url.includes('5sim.net/v1/user/cancel/9001')) {
        cancelledId = '9001';
        return jsonResponse({ status: 'CANCELED' });
      }
      return jsonResponse({}, 404);
    };

    const svc = createSmsProviderService({ storePath, safeStorage: mockSafeStorage, fetch: fetchMock });
    await svc.saveProvider({ providerId: '5sim', apiKey: 'top-secret-5sim', setAsDefault: true });

    const bridge = await svc.createLocalEndpoint({ serviceHint: 'pbandai' });
    try {
      assert.equal(bridge.providerId, '5sim');
      const reqRes = await fetch(`${bridge.endpoint.baseUrl}/sms/request?token=${bridge.endpoint.token}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ service: 'pbandai' })
      });
      const reqJson = await reqRes.json();
      assert.equal(reqJson.ok, true);
      assert.equal(reqJson.orderId, '9001');
      assert.equal(reqJson.phone, '5550105678');

      const codeRes = await fetch(`${bridge.endpoint.baseUrl}/sms/code?token=${bridge.endpoint.token}&orderId=9001`);
      const codeJson = await codeRes.json();
      assert.equal(codeJson.code, '123456');

      const cancelRes = await fetch(`${bridge.endpoint.baseUrl}/sms/cancel?token=${bridge.endpoint.token}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderId: '9001' })
      });
      const cancelJson = await cancelRes.json();
      assert.equal(cancelJson.ok, true);
      assert.equal(cancelledId, '9001');
    } finally {
      bridge.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Closing SMS bridge auto-cancels unfinished orders and resolves relative TextVerified Location URLs', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'habibi-sms-cleanup-'));
  const storePath = path.join(dir, 'sms-providers.json');
  let autoCancelled = false;

  try {
    const fetchMock = async (url, opts) => {
      if (url === 'https://www.textverified.com/api/pub/v2/auth') {
        return jsonResponse({ token: 'tv-tok' });
      }
      if (url.startsWith('https://www.textverified.com/api/pub/v2/services')) {
        return jsonResponse([{ serviceName: 'Premium Bandai' }]);
      }
      if (url === 'https://www.textverified.com/api/pub/v2/verifications' && opts.method === 'POST') {
        return jsonResponse({}, 201, { location: '/api/pub/v2/verifications/ver-42' });
      }
      if (url === 'https://www.textverified.com/api/pub/v2/verifications/ver-42') {
        return jsonResponse({
          id: 'ver-42',
          number: '+15550103456',
          sms: { href: '/api/pub/v2/sms?ReservationId=ver-42' },
          cancel: { href: '/api/pub/v2/verifications/ver-42/cancel', method: 'POST' }
        });
      }
      if (url === 'https://www.textverified.com/api/pub/v2/verifications/ver-42/cancel') {
        autoCancelled = true;
        return jsonResponse({ cancelled: true });
      }
      return jsonResponse({}, 404);
    };

    const svc = createSmsProviderService({ storePath, safeStorage: mockSafeStorage, fetch: fetchMock });
    await svc.saveProvider({ providerId: 'textverified', apiKey: 'tv-key', username: 'user@example.com', setAsDefault: true });

    const bridge = await svc.createLocalEndpoint({ serviceHint: 'pbandai' });
    const reqRes = await fetch(`${bridge.endpoint.baseUrl}/sms/request?token=${bridge.endpoint.token}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ service: 'pbandai' })
    });
    const reqJson = await reqRes.json();
    assert.equal(reqJson.ok, true);
    assert.equal(reqJson.phone, '5550103456');

    // Simulate user clicking Stop Task before calling /sms/cancel or /sms/finish
    bridge.close();
    await new Promise(r => setTimeout(r, 40));
    assert.equal(autoCancelled, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('GearSMS loopback bridge resolves catalog, falls back across tiers, polls OTP, completes Tier 3, and cancels orders', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'habibi-sms-gearsms-'));
  const storePath = path.join(dir, 'sms-providers.json');
  let tier1Attempted = false;
  let completedOrderId = '';
  let cancelledOrderId = '';
  let pollCount = 0;

  try {
    const fetchMock = async (url, opts) => {
      assert.equal(opts.headers['X-API-Key'], 'gs_live_test_key');

      if (url === 'https://app.gearsms.com/api/v1/temporary-numbers/services?country=US') {
        return jsonResponse({
          success: true,
          statusCode: 200,
          data: [
            {
              name: 'Premium Bandai',
              slug: 'premium-bandai',
              aliases: ['pbandai'],
              alwaysCharged: false,
              tier1: { available: true, code: 'PremiumBandai', price: 0.85 },
              tier3: { available: true, code: 'pbandai', price: 0.80, multipleSms: true }
            }
          ]
        });
      }
      if (url === 'https://app.gearsms.com/api/v1/temporary-numbers/tier-1/order' && opts.method === 'POST') {
        tier1Attempted = true;
        return jsonResponse({ success: false, statusCode: 400, message: 'Out of stock on Tier 1' }, 400);
      }
      if (url === 'https://app.gearsms.com/api/v1/temporary-numbers/tier-3/order' && opts.method === 'POST') {
        const body = JSON.parse(opts.body);
        assert.equal(body.service, 'pbandai');
        return jsonResponse({
          success: true,
          statusCode: 200,
          data: {
            id: '662fb1002c3d4e5f6a7b8f01',
            number: '13055550188',
            service: 'Premium Bandai',
            tier: 'tier-3',
            status: 'pending'
          }
        });
      }
      if (url === 'https://app.gearsms.com/api/v1/temporary-numbers/tier-3/check-sms/662fb1002c3d4e5f6a7b8f01') {
        pollCount += 1;
        if (pollCount === 1) {
          return jsonResponse({
            success: true,
            statusCode: 200,
            data: { id: '662fb1002c3d4e5f6a7b8f01', status: 'pending', pin: null, sms: null, allCodes: [] }
          });
        }
        return jsonResponse({
          success: true,
          statusCode: 200,
          data: {
            id: '662fb1002c3d4e5f6a7b8f01',
            status: 'completed',
            pin: '551902',
            sms: '551902 is your verification code.'
          }
        });
      }
      if (url === 'https://app.gearsms.com/api/v1/temporary-numbers/tier-3/complete/662fb1002c3d4e5f6a7b8f01' && opts.method === 'POST') {
        completedOrderId = '662fb1002c3d4e5f6a7b8f01';
        return jsonResponse({ success: true, statusCode: 200, data: { id: completedOrderId, status: 'completed' } });
      }
      if (url === 'https://app.gearsms.com/api/v1/temporary-numbers/tier-3/cancel/662fb1002c3d4e5f6a7b8f01' && opts.method === 'POST') {
        cancelledOrderId = '662fb1002c3d4e5f6a7b8f01';
        return jsonResponse({ success: true, statusCode: 200, data: { id: cancelledOrderId, status: 'cancelled', refunded: true } });
      }
      return jsonResponse({ error: 'unexpected' }, 404);
    };

    const svc = createSmsProviderService({ storePath, safeStorage: mockSafeStorage, fetch: fetchMock });
    await svc.saveProvider({ providerId: 'gearsms', apiKey: 'gs_live_test_key', setAsDefault: true });

    const bridge = await svc.createLocalEndpoint({ serviceHint: 'pbandai' });
    try {
      assert.equal(bridge.providerId, 'gearsms');

      const reqRes = await fetch(`${bridge.endpoint.baseUrl}/sms/request?token=${bridge.endpoint.token}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ service: 'pbandai' })
      });
      const reqJson = await reqRes.json();
      assert.equal(reqJson.ok, true);
      assert.equal(tier1Attempted, true);
      assert.equal(reqJson.orderId, '662fb1002c3d4e5f6a7b8f01');
      assert.equal(reqJson.phone, '3055550188');

      const firstPoll = await (await fetch(`${bridge.endpoint.baseUrl}/sms/code?token=${bridge.endpoint.token}&orderId=662fb1002c3d4e5f6a7b8f01`)).json();
      assert.equal(firstPoll.code, null);
      assert.equal(firstPoll.terminal, false);

      const secondPoll = await (await fetch(`${bridge.endpoint.baseUrl}/sms/code?token=${bridge.endpoint.token}&orderId=662fb1002c3d4e5f6a7b8f01`)).json();
      assert.equal(secondPoll.code, '551902');

      const finishRes = await fetch(`${bridge.endpoint.baseUrl}/sms/finish?token=${bridge.endpoint.token}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderId: '662fb1002c3d4e5f6a7b8f01' })
      });
      assert.equal((await finishRes.json()).ok, true);
      assert.equal(completedOrderId, '662fb1002c3d4e5f6a7b8f01');

      // Request a second order and verify cancel works
      const req2 = await (await fetch(`${bridge.endpoint.baseUrl}/sms/request?token=${bridge.endpoint.token}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ service: 'pbandai' })
      })).json();
      assert.equal(req2.ok, true);

      const cancelRes = await fetch(`${bridge.endpoint.baseUrl}/sms/cancel?token=${bridge.endpoint.token}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderId: req2.orderId })
      });
      assert.equal((await cancelRes.json()).ok, true);
      assert.equal(cancelledOrderId, '662fb1002c3d4e5f6a7b8f01');
    } finally {
      bridge.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('GearSMS catalog prefers exact service matches over partial matches and avoids false substring fallbacks', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'habibi-sms-gearsms-rank-'));
  const storePath = path.join(dir, 'sms-providers.json');
  const orderedCodes = [];

  try {
    const fetchMock = async (url, opts) => {
      if (url === 'https://app.gearsms.com/api/v1/temporary-numbers/services?country=US') {
        return jsonResponse({
          success: true,
          statusCode: 200,
          data: [
            {
              name: 'Tiffany & Co',
              slug: 'tiffany',
              tier1: { available: true, code: 'Tiffany' }
            },
            {
              name: 'Walmart MoneyCard',
              slug: 'walmart-moneycard',
              tier1: { available: true, code: 'WalmartMoneyCard' }
            },
            {
              name: 'Walmart',
              slug: 'walmart',
              tier1: { available: true, code: 'Walmart' }
            },
            {
              name: 'Service Not Listed',
              slug: 'other',
              tier1: { available: true, code: 'Other' }
            }
          ]
        });
      }
      if (url === 'https://app.gearsms.com/api/v1/temporary-numbers/tier-1/order' && opts.method === 'POST') {
        const body = JSON.parse(opts.body);
        orderedCodes.push(body.service);
        return jsonResponse({
          success: true,
          statusCode: 200,
          data: {
            id: `ord-${orderedCodes.length}`,
            number: '13055550199',
            tier: 'tier-1',
            status: 'pending'
          }
        });
      }
      if (url.startsWith('https://app.gearsms.com/api/v1/temporary-numbers/tier-1/cancel/')) {
        return jsonResponse({ success: true, statusCode: 200 });
      }
      return jsonResponse({ error: 'unexpected' }, 404);
    };

    const svc = createSmsProviderService({ storePath, safeStorage: mockSafeStorage, fetch: fetchMock });
    await svc.saveProvider({ providerId: 'gearsms', apiKey: 'gs_live_rank_key', setAsDefault: true });

    const bridge = await svc.createLocalEndpoint({ serviceHint: 'walmart' });
    try {
      const walmartOrder = await (await fetch(`${bridge.endpoint.baseUrl}/sms/request?token=${bridge.endpoint.token}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ service: 'walmart' })
      })).json();
      assert.equal(walmartOrder.ok, true);
      assert.equal(orderedCodes[0], 'Walmart');

      // Unknown service should fall back to 'Other' ('Service Not Listed'), NOT 'Tiffany' (which contains 'any')
      const unlistedOrder = await (await fetch(`${bridge.endpoint.baseUrl}/sms/request?token=${bridge.endpoint.token}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ service: 'unlistedbrand' })
      })).json();
      assert.equal(unlistedOrder.ok, true);
      assert.equal(orderedCodes[1], 'Other');
    } finally {
      bridge.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
