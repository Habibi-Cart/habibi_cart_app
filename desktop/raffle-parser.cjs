const { createHash } = require('node:crypto');
const { compile } = require('html-to-text');
const { hosts: orderRetailerHosts, retailerName } = require('./order-retailers.cjs');
const { decodeHtmlEntities } = require('./order-parser.cjs');

const RAFFLE_PARSER_VERSION = 3;

const textFromHtml = compile({
  wordwrap: false,
  selectors: [
    { selector: 'a', options: { ignoreHref: true } },
    { selector: 'img', format: 'skip' }
  ]
});

const digest = value => createHash('sha256').update(value).digest('hex');
const extractEmail = value =>
  String(value ?? '').match(/[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0]?.toLowerCase();

const RAFFLE_RETAILERS = [
  ...orderRetailerHosts,
  ['em.pokemon.com', 'Pokémon Center'],
  ['topps.com', 'Topps'],
  ['fanatics.com', 'Fanatics'],
  ['fanaticscollect.com', 'Fanatics Collect'],
  ['eql.com', 'EQL'],
  ['runfair.com', 'EQL'],
  ['p-bandai.com', 'Premium Bandai'],
  ['bandainamcoent.com', 'Bandai Namco'],
  ['adidas.com', 'Adidas'],
  ['confirmed.adidas.com', 'Adidas Confirmed'],
  ['footlocker.com', 'Foot Locker'],
  ['champssports.com', 'Champs Sports'],
  ['kidsfootlocker.com', 'Kids Foot Locker'],
  ['jdsports.com', 'JD Sports'],
  ['finishline.com', 'Finish Line'],
  ['endclothing.com', 'END.'],
  ['kith.com', 'Kith'],
  ['amamaniere.com', 'A Ma Maniére'],
  ['socialstatuspgh.com', 'Social Status'],
  ['apbstore.com', 'APB'],
  ['cncpts.com', 'Concepts'],
  ['bdgastore.com', 'Bodega'],
  ['unionlosangeles.com', 'Union LA'],
  ['feature.com', 'Feature'],
  ['undefeated.com', 'Undefeated'],
  ['extrabutterny.com', 'Extra Butter'],
  ['hibbett.com', 'Hibbett'],
  ['dtlr.com', 'DTLR'],
  ['snipesusa.com', 'Snipes'],
  ['shiekh.com', 'Shiekh'],
  ['shoepalace.com', 'Shoe Palace'],
  ['dickssportinggoods.com', "Dick's Sporting Goods"],
  ['dcsg.com', "Dick's Sporting Goods"],
  ['newbalance.com', 'New Balance'],
  ['jordan.com', 'Jordan'],
  ['copdate.com', 'Copdate'],
  ['newegg.com', 'Newegg'],
  ['microcenter.com', 'Micro Center'],
  ['playstation.com', 'PlayStation Direct'],
  ['nintendo.com', 'Nintendo'],
  ['gamestop.com', 'GameStop'],
  ['samsclub.com', "Sam's Club"],
  ['funko.com', 'Funko'],
  ['mattel.com', 'Mattel Creations'],
  ['popmart.com', 'POP MART'],
  ['lego.com', 'LEGO'],
  ['wizards.com', 'Secret Lair'],
  ['barnesandnoble.com', 'Barnes & Noble'],
  ['hottopic.com', 'Hot Topic'],
  ['boxlunch.com', 'BoxLunch'],
  ['supremenewyork.com', 'Supreme'],
  ['palaceskateboards.com', 'Palace'],
  ['crocs.com', 'Crocs'],
  ['travisscott.com', 'Travis Scott'],
  ['a-ma-maniere.com', 'A Ma Maniére'],
  ['lapstoneandhammer.com', 'Lapstone & Hammer'],
  ['notre-shop.com', 'Notre'],
  ['saintalfred.com', 'Saint Alfred'],
  ['packer.com', 'Packer'],
  ['atmosusa.com', 'Atmos'],
  ['solebox.com', 'Solebox'],
  ['bstn.com', 'BSTN'],
  ['nakedcph.com', 'Naked'],
  ['footpatrol.com', 'Footpatrol'],
  ['size.co.uk', 'size?'],
  ['offspring.co.uk', 'Offspring'],
  ['sns.com', 'Sneakersnstuff'],
  ['sneakersnstuff.com', 'Sneakersnstuff'],
  ['stockx.com', 'StockX'],
  ['goat.com', 'GOAT']
];

const NON_RETAIL_DOMAINS = [
  'google.com', 'calendar-notification@google.com', 'linkedin.com', 'slack.com', 'zoom.us',
  'github.com', 'discord.com', 'meetup.com', 'eventbrite.com', 'facebookmail.com', 'facebook.com',
  'instagram.com', 'tiktok.com', 'twitter.com', 'x.com', 'docusign.net', 'docusign.com',
  'notion.so', 'figma.com', 'canva.com', 'uber.com', 'doordash.com', 'grubhub.com',
  'chase.com', 'americanexpress.com', 'amex.com', 'capitalone.com', 'discover.com',
  'bankofamerica.com', 'wellsfargo.com', 'citi.com', 'paypal.com', 'venmo.com', 'creditkarma.com',
  'indeed.com', 'glassdoor.com', 'microsoft.com', 'apple.com', 'icloud.com', 'dropbox.com',
  'calendly.com', 'teams.microsoft.com', 'webex.com', 'asana.com', 'jira.com', 'atlassian.com'
];

function cleanBody(body, html = false) {
  const source = String(body ?? '').slice(0, 150_000);
  return (html ? textFromHtml(source) : decodeHtmlEntities(source))
    .replace(/\r/g, '')
    .replace(/[\u00a0\u202f]/g, ' ')
    .replace(/[\u00ad\u034f\u200b-\u200d\ufeff]/g, '')
    .slice(0, 12_000);
}

function extractForwardedHeaders(text) {
  const head = text.slice(0, 5000);
  const markers = [...head.matchAll(/(?:^|\n)[ \t]*(?:-{2,}[ \t]*(?:forwarded|original) message[ \t]*-{0,}|begin forwarded message:?)/gi)];
  const sections = markers.length
    ? markers.map((match, idx) => head.slice(match.index + match[0].length, markers[idx + 1]?.index ?? head.length))
    : [head];
  let from, to, date;
  for (const section of [...sections].reverse()) {
    const rawWindow = section.slice(0, 1200);
    const window = markers.length
      ? rawWindow.replace(/^(\s*[^\n]{0,800})/, line => line.replace(/[ \t]+(?=(?:From|Date|Sent|To|Cc|Subject):[ \t]*)/gi, '\n'))
      : rawWindow;
    from ??= extractEmail(window.match(/(?:^|\n)[ \t]*From:[ \t]*([^\n]+)/i)?.[1]);
    to ??= extractEmail(window.match(/(?:^|\n)[ \t]*To:[ \t]*([^\n]+)/i)?.[1]);
    date ??= window.match(/(?:^|\n)[ \t]*(?:Date|Sent):[ \t]*([^\n]+)/i)?.[1]?.trim();
  }
  return { from, to, date };
}

function normalizeApostrophes(value) {
  return String(value ?? '').replace(/[’‘`]/g, "'");
}

function matchRetailerDomain(domain) {
  if (!domain) return null;
  const lower = domain.toLowerCase();
  const known = RAFFLE_RETAILERS.find(([host]) => lower === host || lower.endsWith(`.${host}`));
  if (known) return { retailer: known[1], known: true };
  const blocked = NON_RETAIL_DOMAINS.some(host => lower === host || lower.endsWith(`.${host}`));
  if (blocked) return { retailer: lower, known: false, blocked: true };
  // Format unknown retailer domain cleanly (e.g. mail.myshop.com -> Myshop)
  const parts = lower.split('.').filter(Boolean);
  const base = parts.length >= 2 ? parts[parts.length - 2] : parts[0] || '';
  const pretty = base ? base.charAt(0).toUpperCase() + base.slice(1) : 'Retailer';
  return { retailer: retailerName(pretty) || pretty, known: false, blocked: false };
}

// Loss / rejection phrases — must immediately disqualify an email
const REJECTION_PATTERNS = [
  /\b(?:you\s+)?(?:didn'?t|did not)\s+(?:win|get\s+'?em|score|make it)\b/i,
  /\b(?:you\s+)?(?:weren'?t|were not|wasn'?t|was not|have not been|haven'?t been|are not)\s+(?:selected|chosen|picked|drawn)\b/i,
  /\bnot\s+(?:selected|chosen|a winner)\b/i,
  /\bbetter luck next time\b/i,
  /\bsorry,?\s+(?:you\s+)?(?:didn'?t|were not|weren'?t|we couldn'?t|your entry)\b/i,
  /\byour\s+(?:entry|entries|request)\s+(?:was|were)\s+(?:not\s+(?:selected|chosen|picked)|unsuccessful)\b/i,
  /\byou\s+missed\s+out\b/i,
  /\bunable to fulfill your (?:entry|reservation|request)\b/i,
  /\bentry\s+(?:unsuccessful|not selected)\b/i,
  /\blost the (?:raffle|draw|drawing)\b/i
];

// Promotional sweepstakes / giveaway / non-raffle invite spam
const PROMO_SPAM_PATTERNS = [
  /\b(?:enter|sign up|play|spin|scratch|vote|apply)\s+(?:now\s+)?(?:for\s+(?:a|your)\s+chance\s+to|to)\s+win\b/i,
  /\b(?:for\s+(?:a|your)\s+)?chance\s+to\s+win\b/i,
  /\byou\s+(?:could|might|may)\s+(?:win|be\s+selected)\b/i,
  /\b(?:sweepstakes|giveaway|instant win|spin to win|scratch to win)\b/i,
  /\b(?:invited\s+you\s+to\s+(?:collaborate|edit|view|comment|join\s+(?:a\s+)?(?:workspace|team|board|doc|meeting|group|server)))\b/i,
  /\b(?:you(?:'ve| have|'re| are)\s+been\s+invited\s+to\s+(?:take\s+a\s+survey|complete\s+a\s+survey|review|rate|connect|follow|apply\s+for\s+a\s+(?:credit\s+card|loan)|open\s+a\s+credit\s+card))\b/i,
  /\bcalendar\s+invitation\b/i
];

// Entry-received / confirmation-only notices (not a win/selection/invitation)
const ENTRY_ONLY_PATTERNS = [
  /\b(?:thanks?|thank you)\s+for\s+entering\b/i,
  /\byou(?:'ve| have)?\s+entered\s+(?:the\s+|a\s+|into\s+(?:the\s+)?)?(?:raffle|draw|drawing|lottery|drop|launch)\b/i,
  /\byou(?:'re| are)\s+(?:in the draw(?:ing)?|entered\s+(?:in|into)\s+(?:the\s+)?(?:raffle|draw|drawing|lottery)?)\b/i,
  /\b(?:raffle|draw|drawing|lottery)\s+entry\s+(?:is\s+|has been\s+)?(?:received|confirmed|submitted|confirmation)\b/i,
  /\byour\s+(?:raffle|draw|drawing|lottery)?\s*entry\s+(?:is|has been)\s+(?:received|confirmed|submitted|in)\b/i,
  /\bentry\s+(?:received|confirmed|submitted|confirmation)\b/i,
  /\bwe(?:'ve| have)\s+received\s+your\s+(?:entry|entries|invitation\s+request|request\s+for\s+an?\s+invitation)\b/i,
  /\bthanks?\s+for\s+requesting\s+an?\s+invitation\b/i
];

// Conditional clauses like "If you are selected in the drawing, we will notify you"
// appear inside entry confirmation emails and must never count as an actual win.
const CONDITIONAL_CLAUSE_RE = /\b(?:if|when|once|should|whether|in\s+the\s+event(?:\s+that)?)\s+(?:you|your\s+(?:entry|account|request))[^.!?\n]{0,160}/gi;

// Ordered positive rules: strongest win/selection/invitation phrases first
const POSITIVE_RULES = [
  // WON
  { kind: 'won', re: /\b(?:congrat(?:ulation)?s[!,.]?\s+)?you(?:'ve| have)\s+won\b/i },
  { kind: 'won', re: /\b(?:congrat(?:ulation)?s[!,.]?\s+)?you\s+won\b/i },
  { kind: 'won', re: /\byou(?:'re| are)\s+a\s+(?:raffle\s+|draw(?:ing)?\s+|lottery\s+)?winner\b/i },
  { kind: 'won', re: /\b(?:raffle|draw(?:ing)?|lottery|shuffle)\s+winner\b/i },
  { kind: 'won', re: /\bwinning\s+entry\b/i },
  { kind: 'won', re: /\byour\s+entry\s+(?:has\s+)?won\b/i },
  { kind: 'won', re: /\b(?:you\s+)?got\s+'em\b/i },
  { kind: 'won', re: /\b(?:congrat(?:ulation)?s[!,.]?\s+)?you\s+scored\b/i },
  { kind: 'won', re: /\bwinner\s+notification\b/i },

  // SELECTED (e.g. Target "You were selected in the drawing!", EQL/Kith "You've been selected")
  { kind: 'selected', re: /\b(?:congrat(?:ulation)?s[!,.]?\s+)?you(?:'ve| have)\s+been\s+selected\b/i },
  { kind: 'selected', re: /\b(?:congrat(?:ulation)?s[!,.]?\s+)?you\s+were\s+selected(?:\s+in\s+the\s+(?:draw|drawing|raffle|lottery))?\b/i },
  { kind: 'selected', re: /\byour\s+(?:entry|account)\s+(?:was|has\s+been)\s+selected\b/i },
  { kind: 'selected', re: /\byou(?:'ve| have)\s+been\s+chosen(?:\s+to\s+(?:purchase|buy|order))?\b/i },
  { kind: 'selected', re: /\bsecured\s+your\s+(?:pair|spot|reservation|entry)\b/i },
  { kind: 'selected', re: /\byou(?:'ve| have)\s+got\s+a\s+(?:head\s+start\s+)?reservation\b/i },

  // INVITED / EXCLUSIVE ACCESS (e.g. Amazon "You've been invited to purchase", PKC "You're Invited:")
  { kind: 'invited', re: /\byou(?:'ve| have)\s+been\s+invited\s+to\s+(?:purchase|buy|order|shop|claim)\b/i },
  { kind: 'invited', re: /\byou(?:'re| are)\s+invited\s+to\s+(?:purchase|buy|order|shop|claim)\b/i },
  { kind: 'invited', re: /\byour\s+(?:amazon\s+)?invitation\s+to\s+(?:purchase|buy|order)\b/i },
  { kind: 'invited', re: /\binvitation\s+to\s+(?:purchase|buy|order)\s+(?:is\s+ready|has\s+arrived|now\s+open)\b/i },
  { kind: 'invited', re: /\byour\s+purchase\s+invitation\b/i },
  { kind: 'invited', re: /\b(?:you(?:'ve| have)\s+(?:been\s+given|received|unlocked)|welcome\s+to)\s+exclusive\s+access\b/i },
  { kind: 'invited', re: /\bexclusive\s+access\s+(?:to\s+(?:purchase|buy|shop)|is\s+(?:now\s+)?(?:live|open|available|ready)|invite|invitation)\b/i },
  { kind: 'invited', re: /\byou(?:'re| are)\s+invited\s*[:!]/i },
  { kind: 'invited', re: /\byou(?:'ve| have)\s+been\s+invited\b/i }
];

const SHOPPING_CONTEXT_RE = /\b(?:purchase|buy|order|checkout|claim|raffle|draw|drawing|lottery|drop|release|launch|exclusive access|sneaker|pair|box|bundle|pack|console|shuffle|entry|reservation|cart|stock|redeem)\b/i;

function stripConditionalClauses(text) {
  return String(text ?? '').replace(CONDITIONAL_CLAUSE_RE, ' ');
}

function findPositiveMatch(text, allowBroadInvited) {
  const cleaned = stripConditionalClauses(text);
  for (const rule of POSITIVE_RULES) {
    const isBroadInvited =
      rule.re.source === "\\byou(?:'ve| have)\\s+been\\s+invited\\b" ||
      rule.re.source === "\\byou(?:'re| are)\\s+invited\\s*[:!]";
    if (!allowBroadInvited && isBroadInvited) {
      continue;
    }
    const match = cleaned.match(rule.re);
    if (match) return { kind: rule.kind, phrase: match[0].trim() };
  }
  return null;
}

function extractClaimDeadline(text) {
  const head = text.slice(0, 3500);
  const patterns = [
    /\b(?:claim|purchase|buy|complete\s+your\s+order|link\s+expires?|invitation\s+expires?|valid|available|expires?)\s+(?:within|for|by|until|before)\s+([^\n.!?]{3,60})/i,
    /\b(?:within|for\s+the\s+next)\s+(\d{1,3}\s+(?:hours?|hrs?|minutes?|mins?|days?))\b/i,
    /\b(?:expires?\s+on|deadline[:\s]+)\s*([^\n.!?]{3,50})/i
  ];
  for (const re of patterns) {
    const match = head.match(re);
    if (match) {
      const value = match[1].replace(/\s+/g, ' ').trim().replace(/[,;:\s]+$/, '');
      if (value.length >= 3 && value.length <= 65) return value;
    }
  }
  return undefined;
}

function extractProductHint(subject, text) {
  const cleanSubj = subject.replace(/^(?:re|fwd?)\s*:\s*/gi, '').trim();
  const bodyLines = text.split('\n').map(l => l.trim()).filter(Boolean);
  for (const line of bodyLines.slice(0, 45)) {
    const labeled = line.match(/(?:^|[.!?]\s+)(?:item|product|release|drop|launch|prize|style)\s*:\s*([^.!?\n]{4,140})/i);
    if (labeled && !/^https?:\/\//i.test(labeled[1].trim())) {
      return labeled[1].trim();
    }
  }
  // Common subject patterns: "You won the Air Jordan 1...", "You've been invited to purchase Pokemon TCG...", "You're Invited: ...", "GOT 'EM: Dunk Low"
  const subjectPatterns = [
    /(?:invited\s+to\s+(?:purchase|buy|order)|you(?:'re| are)\s+invited|selected\s+(?:for|to\s+purchase|to\s+buy|in\s+the\s+(?:draw|drawing|raffle))|you(?:'ve| have)?\s+won|you\s+scored|got\s+'em)\s*[!?:,\-–—]*\s*(?:the\s+|an?\s+)?(.{4,120})/i
  ];
  for (const re of subjectPatterns) {
    const m = cleanSubj.match(re);
    if (m) {
      const candidate = m[1].replace(/^[!?:,\-–—\s]+|[!.\s]+$/g, '').trim();
      if (candidate.length >= 4 && !/^(?:your\s+order|this\s+item|now|today|here)$/i.test(candidate)) {
        return candidate;
      }
    }
  }
  return undefined;
}

function extractClaimUrl(rawBody, isHtml) {
  if (!isHtml || !rawBody) return undefined;
  const html = String(rawBody).slice(0, 150_000);
  const anchorRe = /<a\b[^>]*\bhref\s*=\s*["'](https:\/\/[^"'\s>]{8,1000})["'][^>]*>([\s\S]{0,400}?)<\/a>/gi;
  let match;
  while ((match = anchorRe.exec(html)) !== null) {
    const href = decodeHtmlEntities(match[1]).trim();
    const label = decodeHtmlEntities(match[2].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
    if (!/\b(?:claim|purchase|buy\s+now|shop\s+now|order\s+now|complete\s+(?:your\s+)?(?:order|purchase)|view\s+(?:invitation|offer|entry|win)|redeem|checkout|access\s+now|go\s+to\s+product)\b/i.test(label)) {
      continue;
    }
    if (/\b(?:unsubscribe|privacy|optout|preferences|help|support)\b/i.test(href)) continue;
    try {
      const parsed = new URL(href);
      if (parsed.protocol === 'https:') return parsed.href;
    } catch {
      // ignore invalid URL
    }
  }
  return undefined;
}

function makeSnippet(text) {
  const collapsed = text
    .split('\n')
    .map(l => l.trim())
    .filter(l => l.length > 2 && !/^[-_=]{4,}$/.test(l))
    .join(' · ')
    .replace(/\s+/g, ' ')
    .trim();
  return collapsed.slice(0, 260);
}

function parseRaffleMessage(message) {
  const rawText = cleanBody(message.body, message.html);
  const text = rawText.replace(/<?https?:\/\/[^\s>]+>?/gi, '');
  const subject = decodeHtmlEntities(String(message.subject ?? '')).slice(0, 500).trim();
  const normSubject = normalizeApostrophes(subject);
  const normHead = normalizeApostrophes(text.slice(0, 2500));

  const forwarded = /(?:^|\n)\s*(?:-{2,}\s*(?:forwarded|original) message|begin forwarded message|from:)/i.test(text);
  const forwardedHeaders = forwarded ? extractForwardedHeaders(text) : {};
  const sender = forwardedHeaders.from || extractEmail(message.from);
  const domain = sender?.split('@')[1] ?? '';
  const retailerInfo = matchRetailerDomain(domain);
  if (!retailerInfo || retailerInfo.blocked) return null;

  const combinedCheck = `${normSubject}\n${normHead.slice(0, 1400)}`;
  if (REJECTION_PATTERNS.some(re => re.test(combinedCheck))) return null;
  if (PROMO_SPAM_PATTERNS.some(re => re.test(combinedCheck))) return null;

  // Reject pure "you entered / thanks for entering / entry confirmed" notices
  if (ENTRY_ONLY_PATTERNS.some(re => re.test(normSubject))) return null;

  // Try matching subject first (highest signal), then body head (with conditional "if you are selected" clauses stripped)
  const hasShoppingContext = retailerInfo.known || SHOPPING_CONTEXT_RE.test(combinedCheck);
  const subjectHit = findPositiveMatch(normSubject, retailerInfo.known);
  if (!subjectHit && ENTRY_ONLY_PATTERNS.some(re => re.test(normHead.slice(0, 900)))) {
    return null;
  }
  let hit = subjectHit;
  if (!hit && hasShoppingContext) {
    hit = findPositiveMatch(normHead, retailerInfo.known && SHOPPING_CONTEXT_RE.test(combinedCheck));
  }
  if (!hit) return null;

  // Unknown senders require shopping/raffle context so random personal emails don't match
  if (!retailerInfo.known && !SHOPPING_CONTEXT_RE.test(combinedCheck)) return null;

  const headers = message.headers ?? [];
  const headerRecipient = ['x-original-to', 'delivered-to', 'envelope-to']
    .map(name => extractEmail(headers.find(h => String(h.name).toLowerCase() === name)?.value))
    .find(Boolean);
  const recipients = [...new Set((message.to ?? []).map(extractEmail).filter(Boolean))];
  const originalRecipient = forwardedHeaders.to || headerRecipient || (recipients.length === 1 ? recipients[0] : undefined);

  const receivedAt = Number.isFinite(Date.parse(message.receivedAt))
    ? new Date(message.receivedAt).toISOString()
    : undefined;
  const product = extractProductHint(normSubject, text);
  const claimDeadline = extractClaimDeadline(text);
  const claimUrl = extractClaimUrl(message.body, message.html);
  const snippet = makeSnippet(text);

  const id = digest(`raffle|${message.accountId}|${message.id}`);
  const dedupKey = message.internetMessageId
    ? `msg:${String(message.internetMessageId).trim().toLowerCase()}|${originalRecipient || message.accountId}`
    : id;

  return {
    id,
    key: dedupKey,
    parserVersion: RAFFLE_PARSER_VERSION,
    retailer: retailerInfo.retailer,
    knownRetailer: retailerInfo.known,
    kind: hit.kind,
    matchedPhrase: hit.phrase,
    subject: subject || '(No subject)',
    ...(product && { product }),
    ...(claimDeadline && { claimDeadline }),
    ...(claimUrl && { claimUrl }),
    from: sender || String(message.from ?? ''),
    accountId: message.accountId,
    accountEmail: message.accountEmail || '',
    messageId: message.id,
    ...(originalRecipient && { originalRecipient }),
    ...(receivedAt && { receivedAt }),
    snippet,
    text: text.slice(0, 8000)
  };
}

module.exports = { RAFFLE_PARSER_VERSION, parseRaffleMessage, RAFFLE_RETAILERS };
