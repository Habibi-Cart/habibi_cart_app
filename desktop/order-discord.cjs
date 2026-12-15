const { createHash } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { sourceProductLink, approvedUrl } = require('./product-photos.cjs');
const { retailerName } = require('./order-retailers.cjs');
const DISCORD_EVIDENCE_VERSION = 11;
const uncertainRecipient = 'Discord recipient is uncertain; link requires review';
const hash = value => createHash('sha256').update(value).digest('hex');
const snowflake = value => typeof value === 'string' && /^[0-9]{17,20}$/.test(value);
class DiscordOrdersError extends Error {}
// Save extracted order fields only, never raw payloads, proxy fields or arbitrary URLs.
const clean = value => String(value ?? '').replace(/\|\||\*\*|__/g, '').replace(/\[([^\]]+)\]\(https?:\/\/[^\s)]+\)/g, '$1')
  .replace(/https?:\/\/\S+/gi, '[link omitted]').replace(/\b[^\s:]+:\d{2,5}:[^\s:]+:[^\s]+/g, '[credentials omitted]')
  .replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 500);
const email = value => clean(value).replace(/^<([^<>]+)>$/, '$1').match(/^[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i)?.[0]?.toLowerCase();
function profileRecipient(value) {
  const profile = clean(value);
  // Shikari includes the account label after the address, e.g. buyer@example.test (Joseph).
  const labeled = profile.match(/^<?(\S+?)>?\s+\([^@]+\)$/);
  return email(labeled?.[1] ?? profile);
}

const numberedOrderKey = (retailer, orderNumber, recipient) => [retailer.toLowerCase(), orderNumber.toUpperCase(), recipient].join('|');

function repairSavedDiscordEvent(event) {
  if (event.source.type !== 'discord' || event.originalRecipient || !event.issues.includes(uncertainRecipient)) return event;
  const originalRecipient = profileRecipient(event.profileHint);
  if (!originalRecipient) return event;
  return {
    ...event, originalRecipient,
    key: event.attempt ? event.key : numberedOrderKey(event.retailer, event.orderNumber, originalRecipient),
    issues: event.issues.filter(issue => issue !== uncertainRecipient),
    source: { ...event.source, originalRecipient, accountEmail: originalRecipient }
  };
}

function parseDiscordMessages(message, channel) {
  if (!snowflake(message?.id) || message.channel_id !== channel.id) return [];
  if (!message.webhook_id && !message.author?.bot) return [];
  const embeds = Array.isArray(message.embeds) ? message.embeds.slice(0, 10) : [];
  // Plain bot messages may use the same labelled layout as embeds.
  const plain = String(message.content ?? '').slice(0, 24000).replace(/\*\*|\|\|/g, '');
  if (!embeds.length && plain) {
    const lines = plain.split(/\r?\n/), fields = [];
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].trim().match(/^(Site|Profile|Email|Account|Order ID|Order (?:Number|#)|(?:Quantity|Qty)(?: \(\d+\))?|Product(?: \(\d+\))?|Price(?: \(\d+\))?|Order Total|Reason)\s*:\s*(.*)$/i);
      if (m) fields.push({ name: m[1], value: m[2] || lines[++i] });
      else if (/^(Site|Profile|Email|Account|Order ID|Order (?:Number|#)|(?:Quantity|Qty)(?: \(\d+\))?|Product(?: \(\d+\))?|Price(?: \(\d+\))?|Order Total|Reason)$/i.test(lines[i].trim())) fields.push({ name: lines[i].trim(), value: lines[++i] });
    }
    embeds.push({ title: lines.find(line => line.trim()) || '', fields });
  }
  return embeds.map((embed, index) => {
    const title = clean(embed.title), fields = new Map();
    for (const field of (Array.isArray(embed.fields) ? embed.fields : []).slice(0, 100)) {
      const rawName = clean(field.name).toLowerCase();
      const name = rawName
        .replace(/^order (?:number|#)$/, 'order id')
        .replace(/^qty((?: \(\d+\))?)$/, 'quantity$1')
        .replace(/^(?:account|checkout|customer|buyer) email$|^mail$/, 'email');
      if (/^(site|status|profile|email|order id|order total|reason|quantity(?: \(\d+\))?|product(?: \(\d+\))?|price(?: \(\d+\))?)$/.test(name)) {
        if (name !== 'email' || !fields.has('email')) fields.set(name, clean(field.value));
      } else if (rawName === 'account' && !fields.has('email') && email(field.value)) {
        fields.set('email', clean(field.value));
      }
    }
    const site = fields.get('site') || '', rawNumber = fields.get('order id')?.replace(/^#+\s*/, '');
    const orderNumber = rawNumber && /^[A-Z0-9][A-Z0-9-]{3,59}$/i.test(rawNumber) && /\d/.test(rawNumber) ? rawNumber : '';
    const statusText = [title, clean(message.content), clean(fields.get('status'))].join('\n');
    const kind = /cancel(?:ed|led)/i.test(statusText) ? 'canceled' : /declin(?:ed|e)|payment failed|card rejected/i.test(statusText) ? 'declined'
      : /review (?:hold|pending)|pending review/i.test(statusText) ? 'pending_review' : /successful checkout|order confirmed|order confirmation/i.test(statusText) ? 'ordered' : null;
    if (!kind) return null;
    // Declines often occur before a retailer creates an order ID. Keep each attempt
    // separately by Discord message identity; never invent an order number or merge by email alone.
    if (!site || (!orderNumber && kind !== 'declined')) return null;
    const attempt = !orderNumber;
    const retailer = retailerName(site);
    const profileHint = fields.get('profile'), explicitEmail = email(fields.get('email')), profileEmail = profileRecipient(profileHint);
    const originalRecipient = explicitEmail || profileEmail;
    const issues = [];
    if (attempt) issues.push('Declined checkout attempt — no retailer order ID was issued');
    if (explicitEmail && profileEmail && explicitEmail !== profileEmail) issues.push('Discord email and profile email disagree');
    if (!originalRecipient) issues.push(uncertainRecipient);
    const dollarCurrency = / us$/i.test(site) || retailer === 'Target' ? 'USD' : undefined;
    const price = value => {
      const m = String(value ?? '').match(/^(?:(USD|CAD|GBP|EUR|AUD|\$)\s*)?(\d{1,8}(?:\.\d{1,2})?)(?:\s*(USD|CAD|GBP|EUR|AUD))?$/i);
      return m ? { cents: Math.round(Number(m[2]) * 100), currency: (m[3] || (m[1] !== '$' ? m[1] : '') || dollarCurrency)?.toUpperCase() } : undefined;
    };
    const products = [...fields].filter(([key]) => /^product(?: \(\d+\))?$/.test(key)).map(([key, name]) => {
      const suffix = key.slice(7), qty = fields.get('quantity' + suffix), unitPrice = price(fields.get('price' + suffix));
      return { name, quantity: /^[1-9]\d{0,4}$/.test(qty ?? '') ? Number(qty) : undefined, unitPrice };
    });
    // Multi-item bot embeds often list lines under a plural "Products" field (e.g. "2x Item Name - 59.99").
    if (!products.length) {
      const multiField = (Array.isArray(embed.fields) ? embed.fields : []).find(f => clean(f.name).toLowerCase() === 'products');
      if (multiField && typeof multiField.value === 'string') {
        for (const rawLine of multiField.value.slice(0, 6000).split(/\r?\n/).slice(0, 30)) {
          const line = clean(rawLine);
          if (!line) continue;
          const m = line.match(/^(?:([1-9]\d{0,3})\s*x\s+)?(.+?)(?:\s+-\s+((?:USD|CAD|GBP|EUR|AUD|\$)?\s*\d{1,8}(?:\.\d{1,2})?))?$/i);
          const itemName = m?.[2]?.trim();
          if (itemName && /[a-z]/i.test(itemName)) {
            products.push({
              name: itemName,
              quantity: m?.[1] ? Number(m[1]) : undefined,
              unitPrice: m?.[3] ? price(m[3].trim()) : undefined
            });
          }
        }
      }
    }
    // Shikari puts the product link in the description, outside the labelled fields.
    if (!products.length) {
      const product = String(embed.description ?? '').match(/\[([^\]]{2,300})\]\(https?:\/\//)?.[1];
      if (product) products.push({ name: clean(product), quantity: /^[1-9]\d{0,4}$/.test(fields.get('quantity') ?? '') ? Number(fields.get('quantity')) : undefined });
    }
    for (const product of products) {
      const field = (embed.fields ?? []).find(f => /^product(?: \(\d+\))?$/i.test(f.name ?? '') && clean(f.value) === product.name);
      const link = sourceProductLink(field?.value || (products.length === 1 ? `${embed.description ?? ''}\n${embed.url ?? ''}` : ''), retailer);
      if (link) Object.assign(product, link);
      const mediaUrl = embed.image?.url || embed.thumbnail?.url;
      if (products.length === 1 && mediaUrl) {
        try { product.imageUrl = approvedUrl(mediaUrl, true).href; } catch { /* Only public retailer images are retained. */ }
      }
    }
    const currencies = new Set(products.map(p => p.unitPrice?.currency));
    const itemSubtotal = products.length && products.every(p => p.quantity && p.unitPrice?.currency) && currencies.size === 1
      ? { cents: products.reduce((sum, p) => sum + p.quantity * p.unitPrice.cents, 0), currency: products[0].unitPrice.currency } : undefined;
    const occurredAt = Number.isFinite(Date.parse(message.timestamp)) ? new Date(message.timestamp).toISOString() : undefined;
    if (!occurredAt) issues.push('Discord message date is unavailable');
    const key = attempt ? `${retailer.toLowerCase()}|attempt:${channel.id}:${message.id}:${index}`
      : numberedOrderKey(retailer, orderNumber, originalRecipient || `discord:${channel.id}:${message.id}:${index}`);
    const source = { type: 'discord', channelId: channel.id, channelName: channel.name, guildId: channel.guildId,
      accountId: `discord:${channel.id}`, accountEmail: originalRecipient || '', messageId: message.id, subject: title,
      from: clean(message.author?.username || 'Discord bot'), receivedAt: occurredAt, originalRecipient,
      text: [title, ...[...fields].map(([k, v]) => `${k}: ${v}`)].join('\n') };
    const event = { id: hash(`discord|${channel.id}|${message.id}|${index}`), parserVersion: DISCORD_EVIDENCE_VERSION, key, retailer, orderNumber,
      kind, attempt, partial: false, originalRecipient, profileHint, products, packages: [], issues, occurredAt,
      itemSubtotal, reportedTotal: price(fields.get('order total')), cancellationReason: ['canceled', 'declined'].includes(kind)
        ? fields.get('reason') || title.match(/:\s*(.+)$/)?.[1] : undefined, source };
    event.revision = hash(JSON.stringify(event));
    return event;
  }).filter(Boolean);
}

function createDiscordReader({ fetch = globalThis.fetch, now = () => Date.now(), wait = (ms, signal) => delay(ms, undefined, { signal }) } = {}) {
  let notBefore = 0;
  async function request(token, path, signal) {
    if (!/^\/(?:users\/@me|applications\/@me|channels\/\d{17,20}(?:\/messages(?:\/\d{17,20}|\?limit=100&before=\d{17,20})?)?|guilds\/\d{17,20}\/(?:roles|members\/\d{17,20}))$/.test(path)) throw new DiscordOrdersError('Invalid Discord request.');
    for (let attempt = 0; attempt < 3; attempt++) {
      if (notBefore - now() > 60_000) throw new DiscordOrdersError('Discord is rate limiting requests. Scanning will wait before trying again.');
      if (notBefore > now()) await wait(notBefore - now(), signal);
      signal?.throwIfAborted();
      let response;
      try { response = await fetch('https://discord.com/api/v10' + path, { method: 'GET', redirect: 'error', headers: { Authorization: `Bot ${token}` }, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000) }); }
      catch { signal?.throwIfAborted(); throw new DiscordOrdersError('Discord could not be reached. Check the connection and try again.'); }
      const value = await response.json().catch(() => null);
      const reset = Number(response.headers.get('x-ratelimit-reset-after'));
      if (response.headers.get('x-ratelimit-remaining') === '0' && reset > 0) notBefore = Math.max(notBefore, now() + reset * 1000);
      if (response.status === 429) {
        const seconds = Math.max(Number(value?.retry_after) || 0, Number(response.headers.get('retry-after')) || 0, 1);
        notBefore = Math.max(notBefore, now() + seconds * 1000);
        if (seconds > 60 || attempt === 2) throw new DiscordOrdersError('Discord is rate limiting requests. Scanning will wait before trying again.');
        continue;
      }
      if (response.status === 401) throw new DiscordOrdersError('Discord bot token was rejected. Replace it in Discord sources.');
      if (response.status === 403 || response.status === 404) throw new DiscordOrdersError('The bot cannot read this channel. Check its server membership, View Channel and Read Message History permissions.');
      if (!response.ok || !value) throw new DiscordOrdersError('Discord returned an error. Saved orders were kept.');
      return value;
    }
  }
  async function identity(token, signal) {
    const bot = await request(token, '/users/@me', signal);
    if (bot.bot !== true || !snowflake(bot.id)) throw new DiscordOrdersError('Use a Discord bot token, not a personal account token or webhook URL.');
    const app = await request(token, '/applications/@me', signal);
    if (!(Number(app.flags) & ((1 << 18) | (1 << 19)))) throw new DiscordOrdersError('Enable Message Content Intent for this bot in the Discord Developer Portal.');
    return { id: bot.id, name: clean(bot.username) };
  }
  async function channel(token, id, botId, signal) {
    const value = await request(token, `/channels/${id}`, signal);
    if (value.id !== id || !snowflake(value.guild_id) || ![0, 5, 10, 11, 12].includes(value.type)) throw new DiscordOrdersError('Choose a server text channel or a specific thread. Forum categories and direct messages are not supported.');
    const parent = [10, 11, 12].includes(value.type) ? await request(token, `/channels/${value.parent_id}`, signal) : value;
    const member = await request(token, `/guilds/${value.guild_id}/members/${botId}`, signal);
    const roles = await request(token, `/guilds/${value.guild_id}/roles`, signal);
    const roleIds = new Set([value.guild_id, ...member.roles]);
    let permissions = roles.filter(r => roleIds.has(r.id)).reduce((mask, r) => mask | BigInt(r.permissions), 0n);
    if (!(permissions & 8n)) {
      const overwrites = parent.permission_overwrites ?? [];
      const apply = rows => { let allow = 0n, deny = 0n; for (const r of rows) { allow |= BigInt(r.allow); deny |= BigInt(r.deny); } permissions = (permissions & ~deny) | allow; };
      apply(overwrites.filter(r => r.id === value.guild_id));
      apply(overwrites.filter(r => r.type === 0 && r.id !== value.guild_id && roleIds.has(r.id)));
      apply(overwrites.filter(r => r.type === 1 && r.id === botId));
      if ((permissions & 66560n) !== 66560n) throw new DiscordOrdersError('Grant the bot View Channel and Read Message History for this channel.');
    }
    return { id, name: clean(value.name) || id, guildId: value.guild_id };
  }
  async function page({ token, channel, before, signal }) {
    if (!snowflake(before)) throw new DiscordOrdersError('Invalid Discord history position.');
    const messages = await request(token, `/channels/${channel.id}/messages?limit=100&before=${before}`, signal);
    if (!Array.isArray(messages) || messages.length > 100 || messages.some(m => !snowflake(m.id) || m.channel_id !== channel.id || BigInt(m.id) >= BigInt(before))) throw new DiscordOrdersError('Discord history response was invalid. No scan position was advanced.');
    if (messages.some(m => !Number.isFinite(Date.parse(m.timestamp)))) throw new DiscordOrdersError('A Discord message has no usable date. History was kept for retry.');
    if (messages.some(m => !m.content && !m.embeds?.length && (m.author?.bot || m.webhook_id) && !m.attachments?.length && !m.components?.length && (m.type ?? 0) === 0)) throw new DiscordOrdersError('Discord returned a bot message without readable content. Check Message Content Intent; history was kept for retry.');
    return messages;
  }
  async function message({ token, channelId, messageId, signal }) {
    if (!snowflake(channelId) || !snowflake(messageId)) throw new DiscordOrdersError('Choose a saved Discord message.');
    const value = await request(token, `/channels/${channelId}/messages/${messageId}`, signal);
    if (value.id !== messageId || value.channel_id !== channelId) throw new DiscordOrdersError('Discord returned a different message.');
    return value;
  }
  return { identity, channel, page, message };
}
const beforeTime = ms => ((BigInt(Math.max(0, Math.floor(ms) - 1420070400000)) << 22n)).toString();
module.exports = { DISCORD_EVIDENCE_VERSION, parseDiscordMessages, repairSavedDiscordEvent, createDiscordReader, DiscordOrdersError, snowflake, beforeTime };
