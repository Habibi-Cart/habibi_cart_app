const { createServer } = require('node:http');
const { randomBytes } = require('node:crypto');
const { mkdir, readFile, rename, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { validatePublicHttpsUrl, isRealSafeStorageAvailable } = require('./network-safety.cjs');

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_LOCAL_BODY_BYTES = 64 * 1024;
const TEXTVERIFIED_ORIGIN = 'https://www.textverified.com';
const ALLOWED_CANCEL_METHODS = new Set(['POST', 'DELETE', 'PUT', 'PATCH', 'GET']);

const SMS_PROVIDERS = [
  { id: '5sim', name: '5sim', requiresUsername: false, supportsCustomBaseUrl: false, docsHint: '5sim.net API Key' },
  { id: 'smspool', name: 'SMSPool', requiresUsername: false, supportsCustomBaseUrl: false, docsHint: 'SMSPool API Key' },
  { id: 'wealthsms', name: 'Wealth SMS', requiresUsername: false, supportsCustomBaseUrl: true, docsHint: 'Wealth SMS API Key' },
  { id: 'textverified', name: 'TextVerified', requiresUsername: true, supportsCustomBaseUrl: false, docsHint: 'TextVerified v2 API Key + Account Email' },
  { id: 'gearsms', name: 'GearSMS', requiresUsername: false, supportsCustomBaseUrl: false, docsHint: 'GearSMS API Key (Settings → API Access)' }
];

const VALID_PROVIDER_IDS = new Set(SMS_PROVIDERS.map(p => p.id));

class SmsProviderError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SmsProviderError';
  }
}

function normalizeUsPhone(raw) {
  const digits = String(raw || '').replace(/\D+/g, '');
  if (digits.length === 11 && digits.startsWith('1')) return digits.slice(1);
  if (digits.length >= 10) return digits.slice(-10);
  return digits;
}

function extractSixDigitCode(text) {
  const str = String(text || '');
  const six = str.match(/\b(\d{6})\b/);
  if (six) return six[1];
  const fourToEight = str.match(/\b(\d{4,8})\b/);
  return fourToEight ? fourToEight[1] : null;
}

function resolveTextVerifiedUrl(href) {
  if (!href || typeof href !== 'string') return '';
  try {
    const parsed = new URL(href.trim(), TEXTVERIFIED_ORIGIN);
    if (parsed.origin !== TEXTVERIFIED_ORIGIN || parsed.username || parsed.password) return '';
    return parsed.toString();
  } catch {
    return '';
  }
}

function validateSmsBaseUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return '';
  try {
    return validatePublicHttpsUrl(trimmed, {
      allowQuery: false,
      allowHash: false,
      label: 'SMS API Base URL'
    }).replace(/\/+$/, '');
  } catch (err) {
    throw new SmsProviderError(err.message);
  }
}

function sanitizeErrorUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl));
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return 'SMS provider endpoint';
  }
}

function scrubSecretText(text, secret) {
  let cleaned = String(text || '');
  if (secret) cleaned = cleaned.split(secret).join('[redacted]');
  cleaned = cleaned.replace(/([?&](?:api[_-]?key|key|token)=)[^&\s]+/gi, '$1[redacted]');
  return cleaned.slice(0, 200);
}

function maskSecret(secret) {
  const value = String(secret || '').trim();
  if (!value) return '';
  if (value.length <= 6) return '••••••';
  return `${value.slice(0, 3)}••••${value.slice(-4)}`;
}

function createSmsProviderService({ storePath, safeStorage, fetch: fetchImpl = globalThis.fetch }) {
  let stateCache = null;
  let writeLock = Promise.resolve();
  const tvTokenCache = new Map();
  const serviceListCache = new Map();

  const encryptSecret = value => {
    const clean = String(value || '').trim();
    if (!clean) return '';
    if (isRealSafeStorageAvailable(safeStorage)) {
      return `enc:${safeStorage.encryptString(clean).toString('base64')}`;
    }
    throw new SmsProviderError('Encrypted OS storage is unavailable for saving SMS API keys.');
  };

  const decryptSecret = stored => {
    const raw = String(stored || '');
    if (!raw) return '';
    if (raw.startsWith('enc:')) {
      if (!isRealSafeStorageAvailable(safeStorage)) {
        throw new SmsProviderError('Could not unlock saved SMS API key on this computer.');
      }
      return safeStorage.decryptString(Buffer.from(raw.slice(4), 'base64'));
    }
    throw new SmsProviderError('Saved SMS API key is not encrypted. Re-enter it in Settings → SMS Providers.');
  };

  const loadState = async () => {
    if (stateCache) return stateCache;
    try {
      const text = await readFile(storePath, 'utf8');
      const parsed = JSON.parse(text);
      stateCache = {
        defaultProvider: VALID_PROVIDER_IDS.has(parsed?.defaultProvider) ? parsed.defaultProvider : null,
        providers: parsed?.providers && typeof parsed.providers === 'object' ? parsed.providers : {}
      };
    } catch {
      stateCache = { defaultProvider: null, providers: {} };
    }
    return stateCache;
  };

  // Drop the in-memory cache so the next loadState() re-reads from disk. Used
  // when a persisted default may no longer be a valid selection (e.g. its API
  // key was removed), so the GearSMS-first preference chain can take over.
  const invalidateState = () => { stateCache = null; };

  const persistState = async state => {
    const dir = path.dirname(storePath);
    await mkdir(dir, { recursive: true });
    const tmp = `${storePath}.${randomBytes(6).toString('hex')}.tmp`;
    await writeFile(tmp, JSON.stringify(state, null, 2), { encoding: 'utf8', mode: 0o600 });
    await rename(tmp, storePath);
  };

  const withLock = fn => {
    const next = writeLock.then(fn, fn);
    writeLock = next.catch(() => {});
    return next;
  };

  const sanitizeProvider = (def, record, defaultProvider) => {
    let configured = false;
    let maskedKey = '';
    if (record?.apiKey) {
      try {
        const plain = decryptSecret(record.apiKey);
        configured = Boolean(plain) && (!def.requiresUsername || Boolean(String(record.username || '').trim()));
        maskedKey = maskSecret(plain);
      } catch {
        configured = false;
      }
    }
    return {
      id: def.id,
      name: def.name,
      requiresUsername: def.requiresUsername,
      supportsCustomBaseUrl: def.supportsCustomBaseUrl,
      docsHint: def.docsHint,
      configured,
      maskedKey,
      username: record?.username || '',
      baseUrl: record?.baseUrl || '',
      isDefault: defaultProvider === def.id,
      lastBalance: record?.lastBalance ?? null,
      lastCurrency: record?.lastCurrency || 'USD',
      lastCheckedAt: record?.lastCheckedAt || null
    };
  };

  const list = async () => {
    const state = await loadState();
    const effectiveDefault = resolveDefaultProviderId(state);
    return {
      defaultProvider: effectiveDefault,
      providers: SMS_PROVIDERS.map(def => sanitizeProvider(def, state.providers[def.id], effectiveDefault))
    };
  };

  const getCredentials = async providerId => {
    const state = await loadState();
    const resolvedId = (providerId && VALID_PROVIDER_IDS.has(providerId))
      ? providerId
      : resolveDefaultProviderId(state);
    if (!resolvedId) {
      throw new SmsProviderError('No SMS provider selected and no default SMS provider is configured in Settings → SMS Providers.');
    }
    const def = SMS_PROVIDERS.find(p => p.id === resolvedId);
    const rec = state.providers[resolvedId];
    if (!rec?.apiKey) {
      throw new SmsProviderError(`${def?.name || resolvedId} is not configured. Add its API key in Settings → SMS Providers.`);
    }
    const apiKey = decryptSecret(rec.apiKey);
    if (!apiKey) {
      throw new SmsProviderError(`${def?.name || resolvedId} API key is empty. Re-enter it in Settings → SMS Providers.`);
    }
    if (def.requiresUsername && !String(rec.username || '').trim()) {
      throw new SmsProviderError(`${def.name} requires your account email/username alongside the API key.`);
    }
    return {
      id: resolvedId,
      name: def.name,
      apiKey,
      username: String(rec.username || '').trim(),
      baseUrl: def.supportsCustomBaseUrl ? validateSmsBaseUrl(rec.baseUrl) : ''
    };
  };

  const readBoundedResponseText = async response => {
    const contentLength = Number(response.headers?.get?.('content-length'));
    if (Number.isFinite(contentLength) && contentLength > MAX_RESPONSE_BYTES) {
      await response.body?.cancel?.().catch(() => {});
      throw new SmsProviderError('SMS provider response exceeded the maximum allowed size.');
    }
    if (response.body && typeof response.body[Symbol.asyncIterator] === 'function') {
      const chunks = [];
      let total = 0;
      for await (const chunk of response.body) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += buf.length;
        if (total > MAX_RESPONSE_BYTES) {
          await response.body?.cancel?.().catch(() => {});
          throw new SmsProviderError('SMS provider response exceeded the maximum allowed size.');
        }
        chunks.push(buf);
      }
      return Buffer.concat(chunks).toString('utf8');
    }
    const text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > MAX_RESPONSE_BYTES) {
      throw new SmsProviderError('SMS provider response exceeded the maximum allowed size.');
    }
    return text;
  };

  const httpJson = async (url, options = {}) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs || 20000);
    try {
      const response = await fetchImpl(url, { ...options, redirect: 'error', signal: controller.signal });
      const text = await readBoundedResponseText(response);
      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = null;
      }
      return { ok: response.ok, status: response.status, headers: response.headers, text, data };
    } finally {
      clearTimeout(timer);
    }
  };

  // --- TextVerified v2 Bearer auth ---
  const getTextVerifiedToken = async creds => {
    const cacheKey = `${creds.username}:${creds.apiKey.slice(0, 8)}`;
    const cached = tvTokenCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now() + 30000) {
      return cached.token;
    }
    const res = await httpJson('https://www.textverified.com/api/pub/v2/auth', {
      method: 'POST',
      headers: {
        'X-API-KEY': creds.apiKey,
        'X-API-USERNAME': creds.username,
        'Accept': 'application/json'
      }
    });
    if (!res.ok) {
      throw new SmsProviderError(`TextVerified auth failed (HTTP ${res.status}). Check your API key and account email.`);
    }
    const token = res.data?.token || res.data?.bearer_token || res.data?.access_token;
    if (!token) {
      throw new SmsProviderError('TextVerified auth did not return a bearer token.');
    }
    const expiresAt = res.data?.expiresAt ? Date.parse(res.data.expiresAt) : Date.now() + 14 * 60 * 1000;
    tvTokenCache.set(cacheKey, { token, expiresAt: Number.isFinite(expiresAt) ? expiresAt : Date.now() + 14 * 60 * 1000 });
    return token;
  };

  const resolveSmsPoolServiceId = async (creds, serviceHint = 'pbandai') => {
    const cacheKey = `smspool:${serviceHint}`;
    if (serviceListCache.has(cacheKey)) return serviceListCache.get(cacheKey);
    try {
      const body = new URLSearchParams({ key: creds.apiKey });
      const res = await httpJson('https://api.smspool.net/service/retrieve_all', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Authorization': `Bearer ${creds.apiKey}` },
        body: body.toString()
      });
      if (res.ok && Array.isArray(res.data)) {
        const lowerHint = String(serviceHint || '').toLowerCase();
        const keywords = lowerHint.includes('bandai')
          ? ['premium bandai', 'p-bandai', 'pbandai', 'bandai']
          : [lowerHint];
        const exact = res.data.find(item => {
          const name = String(item?.name || '').toLowerCase();
          return keywords.some(k => name.includes(k));
        });
        if (exact?.ID != null) {
          const resolved = String(exact.ID);
          serviceListCache.set(cacheKey, resolved);
          return resolved;
        }
        const fallback = res.data.find(item => {
          const name = String(item?.name || '').toLowerCase();
          return name.includes('not listed') || name === 'other' || name === 'any';
        });
        if (fallback?.ID != null) {
          const resolved = String(fallback.ID);
          serviceListCache.set(cacheKey, resolved);
          return resolved;
        }
      }
    } catch {
      // fall through
    }
    return 'Not listed';
  };

  const resolveTextVerifiedServiceName = async (creds, token, serviceHint = 'pbandai') => {
    const cacheKey = `textverified:${serviceHint}`;
    if (serviceListCache.has(cacheKey)) return serviceListCache.get(cacheKey);
    try {
      const res = await httpJson(
        'https://www.textverified.com/api/pub/v2/services?numberType=mobile&reservationType=verification',
        {
          method: 'GET',
          headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }
        }
      );
      const listData = Array.isArray(res.data) ? res.data : Array.isArray(res.data?.data) ? res.data.data : [];
      if (res.ok && listData.length) {
        const lowerHint = String(serviceHint || '').toLowerCase();
        const keywords = lowerHint.includes('bandai')
          ? ['premium bandai', 'p-bandai', 'pbandai', 'bandai']
          : [lowerHint];
        const match = listData.find(item => {
          const name = String(item?.serviceName || item?.name || '').toLowerCase();
          return keywords.some(k => name.includes(k));
        });
        if (match) {
          const resolved = String(match.serviceName || match.name);
          serviceListCache.set(cacheKey, resolved);
          return resolved;
        }
        const fallback = listData.find(item => {
          const name = String(item?.serviceName || item?.name || '').toLowerCase();
          return name.includes('not listed') || name === 'other';
        });
        if (fallback) {
          const resolved = String(fallback.serviceName || fallback.name);
          serviceListCache.set(cacheKey, resolved);
          return resolved;
        }
      }
    } catch {
      // fall through
    }
    return 'Service Not Listed';
  };

  const GEARSMS_API_BASE = 'https://app.gearsms.com/api/v1';

  // Default provider preference when nothing has been explicitly persisted yet:
  // GearSMS is the recommended provider and is chosen automatically when its key
  // is saved, otherwise the first provider (in SMS_PROVIDERS order) that has a key.
  const DEFAULT_PROVIDER_PREFERENCE = ['gearsms', '5sim', 'smspool', 'wealthsms', 'textverified'];

  const resolveDefaultProviderId = state => {
    if (state?.defaultProvider && VALID_PROVIDER_IDS.has(state.defaultProvider)
        && state.providers?.[state.defaultProvider]?.apiKey) {
      // Only honor a persisted default when that provider still has a key;
      // otherwise fall through to the preference chain below.
      return state.defaultProvider;
    }
    for (const id of DEFAULT_PROVIDER_PREFERENCE) {
      const rec = state?.providers?.[id];
      if (rec?.apiKey) return id;
    }
    return null;
  };

  const extractGearSmsTierCandidates = item => {
    if (!item || typeof item !== 'object') return [];
    // Tier 2 is preferred FIRST (user requirement). A tier-2 entry flagged
    // alwaysCharged is deprioritized to the end of the candidate list so a
    // number that bills immediately on allocation is only used as a last resort.
    const tierSpecs = [
      { key: 'tier2', tier: 'tier-2', deprioritize: Boolean(item.alwaysCharged) },
      { key: 'tier1', tier: 'tier-1', deprioritize: false },
      { key: 'tier3', tier: 'tier-3', deprioritize: false },
      { key: 'tier4', tier: 'tier-4', deprioritize: false }
    ];
    const primary = [];
    const secondary = [];
    for (const spec of tierSpecs) {
      const info = item[spec.key];
      if (info && info.available !== false && info.code != null && String(info.code).trim()) {
        const entry = { tier: spec.tier, code: String(info.code).trim() };
        if (spec.deprioritize) secondary.push(entry);
        else primary.push(entry);
      }
    }
    return [...primary, ...secondary];
  };

  const resolveGearSmsCandidates = async (creds, serviceHint = 'pbandai') => {
    const cacheKey = `gearsms:${serviceHint}`;
    if (serviceListCache.has(cacheKey)) return serviceListCache.get(cacheKey);
    const candidates = [];
    const seen = new Set();
    const pushUnique = entry => {
      const key = `${entry.tier}:${entry.code}`;
      if (!seen.has(key)) {
        seen.add(key);
        candidates.push(entry);
      }
    };

    try {
      const res = await httpJson(`${GEARSMS_API_BASE}/temporary-numbers/services?country=US`, {
        method: 'GET',
        headers: { 'X-API-Key': creds.apiKey, Accept: 'application/json' }
      });
      if (res.status === 401 || res.status === 403) {
        throw new SmsProviderError(res.data?.message || `GearSMS rejected the API key (HTTP ${res.status}).`);
      }
      const catalog = Array.isArray(res.data?.data) ? res.data.data : Array.isArray(res.data) ? res.data : [];
      if (res.ok && catalog.length) {
        const lowerHint = String(serviceHint || '').toLowerCase();
        const keywords = lowerHint.includes('bandai')
          ? ['premium bandai', 'p-bandai', 'pbandai', 'bandai']
          : [lowerHint];

        const getFields = item => [
          item?.name,
          item?.slug,
          item?.subBrand,
          ...(Array.isArray(item?.aliases) ? item.aliases : [])
        ]
          .map(v => String(v || '').trim().toLowerCase())
          .filter(Boolean);

        const exactMatches = catalog.filter(item => {
          const fields = getFields(item);
          return keywords.some(term => term && fields.some(f => f === term));
        });
        for (const item of exactMatches) {
          for (const entry of extractGearSmsTierCandidates(item)) pushUnique(entry);
        }

        const partialMatches = catalog.filter(item => {
          const fields = getFields(item);
          return keywords.some(term => term && fields.some(f => f !== term && f.includes(term)));
        });
        for (const item of partialMatches) {
          for (const entry of extractGearSmsTierCandidates(item)) pushUnique(entry);
        }

        const fallbackMatches = catalog.filter(item => {
          const fields = getFields(item);
          return fields.some(
            f => f.includes('not listed') || f === 'other' || f === 'any' || f === 'any other'
          );
        });
        for (const item of fallbackMatches) {
          for (const entry of extractGearSmsTierCandidates(item)) pushUnique(entry);
        }
      }
    } catch (err) {
      if (err instanceof SmsProviderError) throw err;
    }

    if (candidates.length) {
      serviceListCache.set(cacheKey, candidates);
      return candidates;
    }
    return [
      { tier: 'tier-2', code: 'other' },
      { tier: 'tier-1', code: 'Other' },
      { tier: 'tier-3', code: 'other' }
    ];
  };

  // --- Provider Operations ---
  const fetchProviderBalance = async creds => {
    if (creds.id === '5sim') {
      const res = await httpJson('https://5sim.net/v1/user/profile', {
        method: 'GET',
        headers: { Authorization: `Bearer ${creds.apiKey}`, Accept: 'application/json' }
      });
      if (!res.ok) {
        throw new SmsProviderError(`5sim rejected the API key (HTTP ${res.status}).`);
      }
      const balance = Number(res.data?.balance);
      if (!Number.isFinite(balance)) {
        throw new SmsProviderError('5sim did not return a numeric balance.');
      }
      return { balance, currency: 'RUB', formatted: `${balance.toFixed(2)} RUB` };
    }

    if (creds.id === 'smspool') {
      const body = new URLSearchParams({ key: creds.apiKey });
      const res = await httpJson('https://api.smspool.net/request/balance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: `Bearer ${creds.apiKey}` },
        body: body.toString()
      });
      if (!res.ok || res.data?.success === 0) {
        throw new SmsProviderError(res.data?.message || `SMSPool balance check failed (HTTP ${res.status}).`);
      }
      const balance = Number(res.data?.balance);
      if (!Number.isFinite(balance)) {
        throw new SmsProviderError('SMSPool did not return a numeric balance.');
      }
      return { balance, currency: 'USD', formatted: `$${balance.toFixed(2)}` };
    }

    if (creds.id === 'textverified') {
      const token = await getTextVerifiedToken(creds);
      const res = await httpJson('https://www.textverified.com/api/pub/v2/account/me', {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }
      });
      if (!res.ok) {
        throw new SmsProviderError(`TextVerified balance check failed (HTTP ${res.status}).`);
      }
      const balance = Number(res.data?.currentBalance ?? res.data?.balance);
      if (!Number.isFinite(balance)) {
        throw new SmsProviderError('TextVerified did not return a numeric balance.');
      }
      return { balance, currency: 'USD', formatted: `$${balance.toFixed(2)}` };
    }

    if (creds.id === 'wealthsms') {
      const base = creds.baseUrl || 'https://api.wealthsms.com';
      const headers = {
        Authorization: `Bearer ${creds.apiKey}`,
        'X-API-Key': creds.apiKey,
        Accept: 'application/json'
      };
      const candidates = [
        `${base}/v1/balance`,
        `${base}/api/v1/balance`,
        `${base}/v1/account/balance`,
        `${base}/v1/user/balance`,
        `${base}/balance`,
        `${base}/stubs/handler_api.php?api_key=${encodeURIComponent(creds.apiKey)}&action=getBalance`
      ];
      let lastErr = 'Could not reach Wealth SMS balance endpoint.';
      for (const url of candidates) {
        try {
          const res = await httpJson(url, { method: 'GET', headers });
          if (res.ok) {
            if (typeof res.text === 'string' && res.text.startsWith('ACCESS_BALANCE:')) {
              const balance = Number(res.text.split(':')[1]);
              if (Number.isFinite(balance)) {
                return { balance, currency: 'USD', formatted: `$${balance.toFixed(2)}` };
              }
            }
            const rawBal = res.data?.balance ?? res.data?.credits ?? res.data?.data?.balance ?? res.data?.wallet?.balance;
            const balance = Number(rawBal);
            if (Number.isFinite(balance)) {
              const currency = String(res.data?.currency || 'USD').toUpperCase();
              const formatted = currency === 'USD' ? `$${balance.toFixed(2)}` : `${balance.toFixed(2)} ${currency}`;
              return { balance, currency, formatted };
            }
          } else if (res.status === 401 || res.status === 403) {
            throw new SmsProviderError(`Wealth SMS rejected the API key (HTTP ${res.status}).`);
          } else {
            lastErr = `HTTP ${res.status} from ${sanitizeErrorUrl(url)}`;
          }
        } catch (err) {
          if (err instanceof SmsProviderError) throw err;
          lastErr = scrubSecretText(err?.message || lastErr, creds.apiKey);
        }
      }
      throw new SmsProviderError(`Wealth SMS balance check failed (${lastErr}). Check the API Key or set your Wealth SMS API Base URL.`);
    }

    if (creds.id === 'gearsms') {
      const res = await httpJson(`${GEARSMS_API_BASE}/balance`, {
        method: 'GET',
        headers: { 'X-API-Key': creds.apiKey, Accept: 'application/json' }
      });
      if (!res.ok || res.data?.success === false) {
        throw new SmsProviderError(res.data?.message || `GearSMS rejected the API key (HTTP ${res.status}).`);
      }
      const balance = Number(res.data?.data?.balance ?? res.data?.balance);
      if (!Number.isFinite(balance)) {
        throw new SmsProviderError('GearSMS did not return a numeric balance.');
      }
      return { balance, currency: 'USD', formatted: `$${balance.toFixed(2)}` };
    }

    throw new SmsProviderError(`Unsupported SMS provider: ${creds.id}`);
  };

  const requestNumber = async (providerId, serviceHint = 'pbandai') => {
    const creds = await getCredentials(providerId);

    if (creds.id === '5sim') {
      const products = String(serviceHint || '').toLowerCase().includes('bandai')
        ? ['premiumbandai', 'other']
        : [String(serviceHint || 'other').toLowerCase(), 'other'];
      let lastErr = 'No US numbers available on 5sim.';
      for (const product of products) {
        const res = await httpJson(
          `https://5sim.net/v1/user/buy/activation/usa/any/${encodeURIComponent(product)}`,
          {
            method: 'GET',
            headers: { Authorization: `Bearer ${creds.apiKey}`, Accept: 'application/json' }
          }
        );
        if (res.ok && res.data?.id && res.data?.phone) {
          const phone = normalizeUsPhone(res.data.phone);
          return {
            provider: '5sim',
            orderId: String(res.data.id),
            phone,
            rawPhone: String(res.data.phone),
            meta: {}
          };
        }
        lastErr = scrubSecretText(res.text?.trim() || `5sim HTTP ${res.status}`, creds.apiKey);
      }
      throw new SmsProviderError(`5sim could not allocate a US number: ${lastErr}`);
    }

    if (creds.id === 'smspool') {
      const serviceId = await resolveSmsPoolServiceId(creds, serviceHint);
      const body = new URLSearchParams({
        key: creds.apiKey,
        country: '1',
        service: serviceId
      });
      const res = await httpJson('https://api.smspool.net/purchase/sms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: `Bearer ${creds.apiKey}` },
        body: body.toString()
      });
      if (!res.ok || res.data?.success === 0 || !res.data?.order_id) {
        throw new SmsProviderError(res.data?.message || `SMSPool number order failed (HTTP ${res.status}).`);
      }
      const rawPhone = String(res.data.phonenumber || res.data.number || '');
      const phone = normalizeUsPhone(rawPhone);
      if (phone.length < 10) {
        throw new SmsProviderError('SMSPool returned an invalid phone number.');
      }
      return {
        provider: 'smspool',
        orderId: String(res.data.order_id),
        phone,
        rawPhone,
        meta: {}
      };
    }

    if (creds.id === 'textverified') {
      const token = await getTextVerifiedToken(creds);
      const serviceName = await resolveTextVerifiedServiceName(creds, token, serviceHint);
      const res = await httpJson('https://www.textverified.com/api/pub/v2/verifications', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json'
        },
        body: JSON.stringify({ serviceName, capability: 'sms' })
      });
      if (!res.ok) {
        throw new SmsProviderError(res.data?.errorDescription || res.data?.message || `TextVerified verification request failed (HTTP ${res.status}).`);
      }
      const rawLocation = res.headers?.get?.('location') || res.data?.href || '';
      const locationUrl = resolveTextVerifiedUrl(rawLocation);
      if (rawLocation && !locationUrl) {
        throw new SmsProviderError('TextVerified returned an unexpected verification URL.');
      }
      let details = res.data;
      if (locationUrl) {
        const detailRes = await httpJson(locationUrl, {
          method: 'GET',
          headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }
        });
        if (detailRes.ok && detailRes.data) {
          details = detailRes.data;
        }
      }
      const rawPhone = String(details?.number || details?.phoneNumber || '');
      const phone = normalizeUsPhone(rawPhone);
      const orderId = String(details?.id || locationUrl || randomBytes(8).toString('hex'));
      if (phone.length < 10) {
        throw new SmsProviderError('TextVerified did not return a valid US phone number.');
      }
      const rawCancelMethod = String(details?.cancel?.method || 'POST').toUpperCase();
      return {
        provider: 'textverified',
        orderId,
        phone,
        rawPhone,
        meta: {
          href: locationUrl || resolveTextVerifiedUrl(details?.href || ''),
          smsHref: resolveTextVerifiedUrl(details?.sms?.href || ''),
          cancelHref: resolveTextVerifiedUrl(details?.cancel?.href || ''),
          cancelMethod: ALLOWED_CANCEL_METHODS.has(rawCancelMethod) ? rawCancelMethod : 'POST'
        }
      };
    }

    if (creds.id === 'wealthsms') {
      const base = creds.baseUrl || 'https://api.wealthsms.com';
      const headers = {
        Authorization: `Bearer ${creds.apiKey}`,
        'X-API-Key': creds.apiKey,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      };
      // Try standard REST allocation first, then SMS-Activate compatible endpoint
      const restCandidates = [
        `${base}/v1/orders`,
        `${base}/v1/activations`,
        `${base}/v1/numbers/order`,
        `${base}/api/v1/orders`
      ];
      for (const url of restCandidates) {
        try {
          const res = await httpJson(url, {
            method: 'POST',
            headers,
            body: JSON.stringify({ service: serviceHint, country: 'US' })
          });
          if (res.ok && (res.data?.phone || res.data?.number || res.data?.data?.phone)) {
            const rawPhone = String(res.data?.phone || res.data?.number || res.data?.data?.phone);
            const orderId = String(res.data?.id || res.data?.order_id || res.data?.orderId || res.data?.data?.id || '');
            return {
              provider: 'wealthsms',
              orderId,
              phone: normalizeUsPhone(rawPhone),
              rawPhone,
              meta: { mode: 'rest', baseUrl: url }
            };
          }
        } catch {
          // try next
        }
      }
      const stubRes = await httpJson(
        `${base}/stubs/handler_api.php?api_key=${encodeURIComponent(creds.apiKey)}&action=getNumber&service=ot&country=187`,
        { method: 'GET' }
      );
      if (stubRes.ok && typeof stubRes.text === 'string' && stubRes.text.startsWith('ACCESS_NUMBER:')) {
        const [, orderId, rawPhone] = stubRes.text.split(':');
        return {
          provider: 'wealthsms',
          orderId: String(orderId || ''),
          phone: normalizeUsPhone(rawPhone),
          rawPhone: String(rawPhone || ''),
          meta: { mode: 'stub' }
        };
      }
      throw new SmsProviderError('Wealth SMS could not allocate a US number. Verify your API key and Wealth SMS endpoint configuration.');
    }

    if (creds.id === 'gearsms') {
      const candidates = await resolveGearSmsCandidates(creds, serviceHint);
      let lastErr = 'No US numbers available on GearSMS.';
      for (const candidate of candidates) {
        const payload = candidate.tier === 'tier-4'
          ? { service: candidate.code, country: 'US' }
          : { service: candidate.code };
        const res = await httpJson(`${GEARSMS_API_BASE}/temporary-numbers/${candidate.tier}/order`, {
          method: 'POST',
          headers: {
            'X-API-Key': creds.apiKey,
            'Content-Type': 'application/json',
            Accept: 'application/json'
          },
          body: JSON.stringify(payload)
        });
        if (res.status === 401 || res.status === 403) {
          throw new SmsProviderError(res.data?.message || `GearSMS rejected the API key (HTTP ${res.status}).`);
        }
        if (res.ok && res.data?.success !== false) {
          const orderData = res.data?.data || res.data;
          const orderId = String(orderData?.id || orderData?.orderId || '');
          const rawPhone = String(orderData?.number || orderData?.phone || '');
          const phone = normalizeUsPhone(rawPhone);
          if (orderId && phone.length >= 10) {
            return {
              provider: 'gearsms',
              orderId,
              phone,
              rawPhone,
              meta: { tier: String(orderData?.tier || candidate.tier) }
            };
          }
        }
        const msg = scrubSecretText(res.data?.message || res.text?.trim() || `GearSMS HTTP ${res.status}`, creds.apiKey);
        if (/insufficient/i.test(msg)) {
          throw new SmsProviderError(`GearSMS: ${msg}`);
        }
        lastErr = msg;
      }
      throw new SmsProviderError(`GearSMS could not allocate a US number: ${lastErr}`);
    }

    throw new SmsProviderError(`Unsupported SMS provider: ${creds.id}`);
  };

  const checkSmsCode = async (providerId, orderId, meta = {}) => {
    const creds = await getCredentials(providerId);

    if (creds.id === '5sim') {
      const res = await httpJson(`https://5sim.net/v1/user/check/${encodeURIComponent(orderId)}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${creds.apiKey}`, Accept: 'application/json' }
      });
      if (!res.ok) return { code: null, status: `http_${res.status}`, terminal: false };
      const smsList = Array.isArray(res.data?.sms) ? res.data.sms : [];
      for (const item of smsList) {
        const code = extractSixDigitCode(item?.code || item?.text || '');
        if (code) return { code, status: String(res.data?.status || 'RECEIVED'), terminal: false };
      }
      const st = String(res.data?.status || 'PENDING').toUpperCase();
      return { code: null, status: st, terminal: ['CANCELED', 'BANNED', 'TIMEOUT'].includes(st) };
    }

    if (creds.id === 'smspool') {
      const body = new URLSearchParams({ key: creds.apiKey, orderid: String(orderId) });
      const res = await httpJson('https://api.smspool.net/sms/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: `Bearer ${creds.apiKey}` },
        body: body.toString()
      });
      if (!res.ok) return { code: null, status: `http_${res.status}`, terminal: false };
      const code = extractSixDigitCode(res.data?.sms || res.data?.full_sms || '');
      const st = String(res.data?.status ?? 'pending');
      return { code, status: st, terminal: !code && (st === '6' || st.toLowerCase() === 'refunded' || st.toLowerCase() === 'expired') };
    }

    if (creds.id === 'textverified') {
      const token = await getTextVerifiedToken(creds);
      const url = resolveTextVerifiedUrl(meta?.smsHref)
        || `https://www.textverified.com/api/pub/v2/sms?ReservationId=${encodeURIComponent(orderId)}`;
      const res = await httpJson(url, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }
      });
      if (!res.ok) return { code: null, status: `http_${res.status}`, terminal: false };
      const items = Array.isArray(res.data) ? res.data : Array.isArray(res.data?.data) ? res.data.data : [];
      for (const item of items) {
        const code = extractSixDigitCode(item?.parsedCode || item?.smsContent || item?.text || '');
        if (code) return { code, status: 'received', terminal: false };
      }
      return { code: null, status: 'pending', terminal: false };
    }

    if (creds.id === 'wealthsms') {
      const base = creds.baseUrl || 'https://api.wealthsms.com';
      if (meta?.mode === 'stub') {
        const res = await httpJson(
          `${base}/stubs/handler_api.php?api_key=${encodeURIComponent(creds.apiKey)}&action=getStatus&id=${encodeURIComponent(orderId)}`,
          { method: 'GET' }
        );
        if (res.ok && typeof res.text === 'string' && res.text.startsWith('STATUS_OK:')) {
          return { code: extractSixDigitCode(res.text.slice('STATUS_OK:'.length)), status: 'received', terminal: false };
        }
        const st = res.text?.trim() || 'pending';
        return { code: null, status: st, terminal: st === 'STATUS_CANCEL' };
      }
      const headers = { Authorization: `Bearer ${creds.apiKey}`, 'X-API-Key': creds.apiKey, Accept: 'application/json' };
      const metaBase = meta?.baseUrl ? validateSmsBaseUrl(meta.baseUrl) : '';
      const checkUrl = metaBase ? `${metaBase}/${encodeURIComponent(orderId)}` : `${base}/v1/orders/${encodeURIComponent(orderId)}`;
      const res = await httpJson(checkUrl, { method: 'GET', headers });
      if (res.ok && res.data) {
        const code = extractSixDigitCode(res.data?.code || res.data?.sms || res.data?.message || res.data?.data?.code || '');
        const st = String(res.data?.status || (code ? 'received' : 'pending'));
        return { code, status: st, terminal: !code && ['cancelled', 'canceled', 'expired', 'failed'].includes(st.toLowerCase()) };
      }
      return { code: null, status: 'pending', terminal: false };
    }

    if (creds.id === 'gearsms') {
      const tier = meta?.tier || 'tier-1';
      const res = await httpJson(
        `${GEARSMS_API_BASE}/temporary-numbers/${encodeURIComponent(tier)}/check-sms/${encodeURIComponent(orderId)}`,
        {
          method: 'GET',
          headers: { 'X-API-Key': creds.apiKey, Accept: 'application/json' }
        }
      );
      if (!res.ok) return { code: null, status: `http_${res.status}`, terminal: false };
      const data = res.data?.data || res.data || {};
      let code = extractSixDigitCode(data?.pin || data?.code || data?.sms || '');
      if (!code && Array.isArray(data?.allCodes)) {
        for (let i = data.allCodes.length - 1; i >= 0; i -= 1) {
          const entry = data.allCodes[i];
          code = extractSixDigitCode(
            typeof entry === 'string' ? entry : (entry?.pin || entry?.code || entry?.text || entry?.sms || '')
          );
          if (code) break;
        }
      }
      if (!code && Array.isArray(data?.messages)) {
        for (let i = data.messages.length - 1; i >= 0; i -= 1) {
          const entry = data.messages[i];
          code = extractSixDigitCode(
            typeof entry === 'string' ? entry : (entry?.pin || entry?.code || entry?.text || entry?.sms || '')
          );
          if (code) break;
        }
      }
      const st = String(data?.status || (code ? 'completed' : 'pending'));
      const lowerSt = st.toLowerCase();
      return {
        code,
        status: st,
        terminal: !code && ['cancelled', 'canceled', 'rejected', 'expired', 'timeout', 'failed', 'reported', 'refunded'].includes(lowerSt)
      };
    }

    return { code: null, status: 'unsupported', terminal: false };
  };

  const cancelOrder = async (providerId, orderId, meta = {}) => {
    try {
      const creds = await getCredentials(providerId);
      if (creds.id === '5sim') {
        await httpJson(`https://5sim.net/v1/user/cancel/${encodeURIComponent(orderId)}`, {
          method: 'GET',
          headers: { Authorization: `Bearer ${creds.apiKey}`, Accept: 'application/json' }
        });
        return true;
      }
      if (creds.id === 'smspool') {
        const body = new URLSearchParams({ key: creds.apiKey, orderid: String(orderId) });
        await httpJson('https://api.smspool.net/sms/cancel', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: `Bearer ${creds.apiKey}` },
          body: body.toString()
        });
        return true;
      }
      if (creds.id === 'textverified') {
        const token = await getTextVerifiedToken(creds);
        const url = resolveTextVerifiedUrl(meta?.cancelHref) || `https://www.textverified.com/api/pub/v2/verifications/${encodeURIComponent(orderId)}/cancel`;
        const method = ALLOWED_CANCEL_METHODS.has(String(meta?.cancelMethod || 'POST').toUpperCase())
          ? String(meta?.cancelMethod || 'POST').toUpperCase()
          : 'POST';
        await httpJson(url, {
          method,
          headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }
        });
        return true;
      }
      if (creds.id === 'wealthsms') {
        const base = creds.baseUrl || 'https://api.wealthsms.com';
        if (meta?.mode === 'stub') {
          await httpJson(
            `${base}/stubs/handler_api.php?api_key=${encodeURIComponent(creds.apiKey)}&action=setStatus&status=8&id=${encodeURIComponent(orderId)}`,
            { method: 'GET' }
          );
          return true;
        }
        const metaBase = meta?.baseUrl ? validateSmsBaseUrl(meta.baseUrl) : '';
        const cancelUrl = metaBase
          ? `${metaBase}/${encodeURIComponent(orderId)}/cancel`
          : `${base}/v1/orders/${encodeURIComponent(orderId)}/cancel`;
        await httpJson(cancelUrl, {
          method: 'POST',
          headers: { Authorization: `Bearer ${creds.apiKey}`, 'X-API-Key': creds.apiKey, Accept: 'application/json' }
        });
        return true;
      }
      if (creds.id === 'gearsms') {
        const tier = meta?.tier || 'tier-1';
        await httpJson(
          `${GEARSMS_API_BASE}/temporary-numbers/${encodeURIComponent(tier)}/cancel/${encodeURIComponent(orderId)}`,
          {
            method: 'POST',
            headers: { 'X-API-Key': creds.apiKey, Accept: 'application/json' }
          }
        );
        return true;
      }
    } catch {
      // best-effort cancel
    }
    return false;
  };

  const finishOrder = async (providerId, orderId, meta = {}) => {
    try {
      const creds = await getCredentials(providerId);
      if (creds.id === '5sim') {
        await httpJson(`https://5sim.net/v1/user/finish/${encodeURIComponent(orderId)}`, {
          method: 'GET',
          headers: { Authorization: `Bearer ${creds.apiKey}`, Accept: 'application/json' }
        });
        return true;
      }
      if (creds.id === 'wealthsms' && meta?.mode === 'stub') {
        const base = creds.baseUrl || 'https://api.wealthsms.com';
        await httpJson(
          `${base}/stubs/handler_api.php?api_key=${encodeURIComponent(creds.apiKey)}&action=setStatus&status=6&id=${encodeURIComponent(orderId)}`,
          { method: 'GET' }
        );
        return true;
      }
      if (creds.id === 'gearsms' && meta?.tier === 'tier-3') {
        await httpJson(
          `${GEARSMS_API_BASE}/temporary-numbers/tier-3/complete/${encodeURIComponent(orderId)}`,
          {
            method: 'POST',
            headers: { 'X-API-Key': creds.apiKey, Accept: 'application/json' }
          }
        );
        return true;
      }
    } catch {
      // ignore
    }
    return true;
  };

  // --- Management Actions for Settings UI ---
  const saveProvider = async input => withLock(async () => {
    const providerId = String(input?.providerId || '').trim();
    if (!VALID_PROVIDER_IDS.has(providerId)) {
      throw new SmsProviderError('Unknown SMS provider.');
    }
    const def = SMS_PROVIDERS.find(p => p.id === providerId);
    const state = await loadState();
    const existing = state.providers[providerId] || {};
    const apiKey = typeof input?.apiKey === 'string' ? input.apiKey.trim() : '';
    const username = typeof input?.username === 'string' ? input.username.trim() : (existing.username || '');
    const rawBaseUrl = typeof input?.baseUrl === 'string' ? input.baseUrl.trim() : (existing.baseUrl || '');
    const baseUrl = def.supportsCustomBaseUrl ? validateSmsBaseUrl(rawBaseUrl) : '';

    if (!apiKey && !existing.apiKey) {
      throw new SmsProviderError(`Enter an API key for ${def.name}.`);
    }
    if (def.requiresUsername && !username) {
      throw new SmsProviderError(`${def.name} requires your account email or username.`);
    }

    state.providers[providerId] = {
      ...existing,
      apiKey: apiKey ? encryptSecret(apiKey) : existing.apiKey,
      username,
      baseUrl
    };

    if (input?.setAsDefault || !state.defaultProvider) {
      state.defaultProvider = providerId;
    }
    tvTokenCache.clear();
    serviceListCache.clear();
    await persistState(state);
    return list();
  });

  const removeProvider = async input => withLock(async () => {
    const providerId = String(input?.providerId || input || '').trim();
    if (!VALID_PROVIDER_IDS.has(providerId)) {
      throw new SmsProviderError('Unknown SMS provider.');
    }
    const state = await loadState();
    delete state.providers[providerId];
    if (state.defaultProvider === providerId) {
      // The default's key is gone: persist null and drop the cache so the next
      // resolution re-reads from disk and the GearSMS-first preference chain
      // can pick a new default instead of a stale one.
      state.defaultProvider = null;
      invalidateState();
    }
    tvTokenCache.clear();
    serviceListCache.clear();
    await persistState(state);
    return list();
  });

  const setDefault = async input => withLock(async () => {
    const providerId = String(input?.providerId || input || '').trim();
    if (!VALID_PROVIDER_IDS.has(providerId)) {
      throw new SmsProviderError('Unknown SMS provider.');
    }
    const state = await loadState();
    if (!state.providers[providerId]?.apiKey) {
      throw new SmsProviderError('Connect this SMS provider with an API key before setting it as default.');
    }
    state.defaultProvider = providerId;
    await persistState(state);
    return list();
  });

  const checkBalance = async input => withLock(async () => {
    const providerId = String(input?.providerId || input || '').trim();
    if (!VALID_PROVIDER_IDS.has(providerId)) {
      throw new SmsProviderError('Unknown SMS provider.');
    }
    const creds = await getCredentials(providerId);
    const result = await fetchProviderBalance(creds);
    const state = await loadState();
    if (state.providers[providerId]) {
      state.providers[providerId].lastBalance = result.formatted;
      state.providers[providerId].lastCurrency = result.currency;
      state.providers[providerId].lastCheckedAt = new Date().toISOString();
      await persistState(state);
    }
    return {
      providerId,
      balance: result.balance,
      currency: result.currency,
      formatted: result.formatted,
      settings: await list()
    };
  });

  // --- Loopback HTTP bridge so Python workers never receive raw API keys ---
  const createLocalEndpoint = async ({ providerId, serviceHint = 'pbandai' } = {}) => {
    const creds = await getCredentials(providerId);
    const token = randomBytes(16).toString('hex');
    const orderMetaMap = new Map();

    const readJsonBody = req => new Promise((resolve, reject) => {
      const chunks = [];
      let total = 0;
      let rejected = false;
      req.on('data', chunk => {
        if (rejected) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += buf.length;
        if (total > MAX_LOCAL_BODY_BYTES) {
          rejected = true;
          req.pause();
          const err = new Error('Payload too large.');
          err.statusCode = 413;
          reject(err);
          return;
        }
        chunks.push(buf);
      });
      req.on('end', () => {
        if (rejected) return;
        const body = Buffer.concat(chunks).toString('utf8');
        try { resolve(body ? JSON.parse(body) : {}); }
        catch { resolve({}); }
      });
      req.on('error', err => {
        if (!rejected) reject(err);
      });
    });

    const server = createServer(async (req, res) => {
      const send = (status, payload) => {
        res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(payload));
      };
      try {
        const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
        if (reqUrl.searchParams.get('token') !== token) {
          send(403, { error: 'Forbidden' });
          return;
        }
        if (req.method === 'POST' && reqUrl.pathname === '/sms/request') {
          const body = await readJsonBody(req);
          const order = await requestNumber(creds.id, body.service || serviceHint);
          orderMetaMap.set(order.orderId, order.meta || {});
          send(200, { ok: true, provider: creds.name, providerId: creds.id, orderId: order.orderId, phone: order.phone });
          return;
        }
        if (req.method === 'GET' && reqUrl.pathname === '/sms/code') {
          const orderId = reqUrl.searchParams.get('orderId') || '';
          const meta = orderMetaMap.get(orderId) || {};
          const result = await checkSmsCode(creds.id, orderId, meta);
          send(200, { ok: true, code: result.code, status: result.status, terminal: Boolean(result.terminal) });
          return;
        }
        if (req.method === 'POST' && reqUrl.pathname === '/sms/cancel') {
          const body = await readJsonBody(req);
          const orderId = String(body.orderId || '');
          const meta = orderMetaMap.get(orderId) || {};
          const cancelled = await cancelOrder(creds.id, orderId, meta);
          orderMetaMap.delete(orderId);
          send(200, { ok: cancelled });
          return;
        }
        if (req.method === 'POST' && reqUrl.pathname === '/sms/finish') {
          const body = await readJsonBody(req);
          const orderId = String(body.orderId || '');
          const meta = orderMetaMap.get(orderId) || {};
          const finished = await finishOrder(creds.id, orderId, meta);
          orderMetaMap.delete(orderId);
          send(200, { ok: finished });
          return;
        }
        send(404, { error: 'Not found' });
      } catch (err) {
        if (!res.writableEnded) {
          const status = err && typeof err.statusCode === 'number' ? err.statusCode : 200;
          send(status, { ok: false, error: err instanceof Error ? err.message : 'SMS request failed.' });
          if (status === 413) req.destroy();
        }
      }
    });

    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });

    return {
      providerId: creds.id,
      providerName: creds.name,
      endpoint: {
        baseUrl: `http://127.0.0.1:${server.address().port}`,
        token,
        providerName: creds.name,
        providerId: creds.id
      },
      close: () => {
        // Best-effort auto-cancel any unfinished SMS orders so user gets refunded if task stops/crashes
        for (const [pendingOrderId, meta] of orderMetaMap.entries()) {
          void cancelOrder(creds.id, pendingOrderId, meta).catch(() => {});
        }
        orderMetaMap.clear();
        try {
          server.close();
          server.closeIdleConnections?.();
        } catch {
          // ignore
        }
      }
    };
  };

  return {
    list,
    saveProvider,
    removeProvider,
    setDefault,
    checkBalance,
    getCredentials,
    createLocalEndpoint
  };
}

module.exports = {
  SMS_PROVIDERS,
  SmsProviderError,
  createSmsProviderService,
  normalizeUsPhone,
  extractSixDigitCode
};
