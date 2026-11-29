// Presentation only: scanners and mailbox actions must keep the original message.
const importantDetails = /\b(?:order|invoice|confirmation)\s*(?:#|(?:number|no\.?|id)\s*[:#]*)\s*[a-z\d]|\btracking\s*(?:number|#|:)|\b(?:verification|security|one[- ]time|sign[- ]in)\s+(?:code|pin)\b|\b(?:your (?:code|order|package|shipment|refund)|delivers to|ship to|shipping address|billing address|amount paid|amount charged|refund amount|return by|delivered on|processed a payment)\b|\b(?:total|subtotal|balance due)\s*[:$€£¥]|\b(?:code|pin)\s*(?:is|:|#)\s*\S{3}|\b1Z[A-Z\d]{16}\b/i;

function trimPromotionalFooter(text: string): string {
  // A footer needs both markers. A lone “terms” or “unsubscribe” can be the message itself.
  if (!/(?:©|copyright)\s*\d{4}\b/i.test(text) || !/^unsubscribe\s*[›»]?\s*$/im.test(text)) return text;
  const lines = text.split('\n');
  for (let index = 1; index < lines.length; index++) {
    const line = lines[index];
    const offerBoundary = /^offer details\s*[›»]?$/i.test(line)
      && /(?:full details of (?:all )?deals|some restrictions apply)/i.test(lines.slice(Math.max(0, index - 3), index).join(' '));
    if (!offerBoundary && !/^(?:promotions valid\b|(?:©|copyright)\s*\d{4}\b|unsubscribe\s*[›»]?\s*$)/i.test(line)) continue;
    const footer = lines.slice(index).join('\n');
    if (/(?:©|copyright)\s*\d{4}\b/i.test(footer) && /^unsubscribe\s*[›»]?\s*$/im.test(footer) && !importantDetails.test(footer)) {
      return lines.slice(0, index).join('\n').trim();
    }
  }
  return text;
}

function compactPromotionalText(text: string): string {
  if (!/\b(?:deal of the day|top deals|top offers|gift ideas|special offers|shop now)\b/i.test(text) || importantDetails.test(text)) return text;
  const blocks = text.split(/\n\s*\n/);
  const recent = new Map<string, number>();
  return blocks.filter((block, index) => {
    const normalized = block.replace(/\s+/g, ' ').toLowerCase();
    if (/^(?:explore the deals|explore this week[’']s top deals|learn more|shop now|click here|tap here)$/.test(normalized)) return false;
    // Responsive email layouts repeat headings/prose with different wrapping.
    // Never deduplicate amounts, quantities, codes or transactional paragraphs.
    if (normalized.length < 12 || /[\d$€£¥@]/.test(normalized)) return true;
    const previous = recent.get(normalized);
    recent.set(normalized, index);
    return previous === undefined || index - previous > 12;
  }).join('\n\n');
}

export function cleanEmailText(raw: string): string {
  const cleaned = raw
    .replace(/\r\n?/g, '\n')
    .replace(/[\u200b-\u200d\u2060\ufeff\u00ad]{4,}/g, '')
    .replace(/[\u200b\u2060\ufeff\u00ad]/g, '')
    .replace(/!\[[^\]\n]*\]\((?:https?:\/\/|cid:|data:image\/)[^\n]*?\)/gi, '')
    .replace(/\[([^\]\n]+)\]\((?:https?:\/\/|www\.)[^\s]*?\)/gi, '$1')
    .replace(/<(?:https?:\/\/|www\.)[^>]*>/gi, '')
    .replace(/(?<![\w@])(?:https?:\/\/|www\.)[^\s<>\[\]]+/gi, '')
    .replace(/\[([^\]\n]*)\]/g, (label, description: string) => {
      if (/^product recommendation number \d+\. please tap or click for details\.?$/i.test(description.trim())) return '';
      // Brackets also contain verification codes, variants and order details.
      if (/[\d$€£¥@]|\b(?:order|tracking|item|sku|qty|quantity|code|size|color)\b/i.test(description)) return label;
      return /\b(?:logo|icon|spacer|pixel|banner|bullseye|arrow|decorative)\b|^(?:image|photo|picture)$/i.test(description.trim()) ? '' : label;
    })
    .replace(/^[\t ]*\[(?:target|walmart|amazon|menards|pok[eé]mon center)\.?\][\t ]*$/gim, '')
    .replace(/^(?:[\t ]*\[[\t ]*\])+[\t ]*$/gm, '')
    .replace(/\(\s*\)|<\s*>/g, '')
    .replace(/[\t\u00a0 ]+/g, ' ')
    .replace(/^ +| +$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return compactPromotionalText(trimPromotionalFooter(cleaned));
}

export interface EmailActionLink {
  label: string;
  url: string;
}

const verificationContextPattern = /\b(?:verify|verification|confirm(?:ation)?|activate|activation|validate|complete your (?:account|registration|signup|sign-up)|email address|topps|fanatics)\b/i;
const skipActionLinkPattern = /unsubscribe|privacy|terms|policy|help|support|facebook\.com|twitter\.com|x\.com|instagram\.com|youtube\.com|tiktok\.com|linkedin\.com|apple\.com|play\.google\.com|mailto:|\.(?:png|jpe?g|gif|svg|webp|ico|css|js)(?:\?|$)/i;
const verifyLinkTextPattern = /\b(?:verify|confirm|activate|validate|complete|continue|email)\b/i;
const verifyLinkUrlPattern = /verif|confirm|activat|validat|token=|ticket=|auth|fanatics|topps|click\.|links\.|email\./i;

function normalizeExtractedUrl(rawUrl: string): string {
  return rawUrl.trim().replace(/[.,;)>\]"']+$/, '');
}

function scoreActionLink(url: string, label: string): number {
  if (!/^https?:\/\//i.test(url) || skipActionLinkPattern.test(url)) return -100;
  let score = 0;
  if (verifyLinkTextPattern.test(label)) score += 50;
  if (/verify|confirm|activate/i.test(url)) score += 35;
  if (/fanatics|topps/i.test(url)) score += 20;
  if (/token=|ticket=|code=|\/u\/|\/c\//i.test(url)) score += 15;
  if (verifyLinkUrlPattern.test(url)) score += 10;
  if (url.length > 40) score += 5;
  return score;
}

function defaultLinkLabel(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.hostname.replace(/^www\./i, '');
  } catch {
    return 'Open verification link';
  }
}

export function extractVerificationLinks(
  raw: string,
  meta?: { subject?: string; from?: string }
): EmailActionLink[] {
  if (!raw) return [];
  const context = `${meta?.from ?? ''} ${meta?.subject ?? ''} ${raw.slice(0, 1200)}`;
  if (!verificationContextPattern.test(context)) return [];

  const found = new Map<string, { label: string; url: string; score: number }>();

  const register = (rawUrl: string, rawLabel?: string) => {
    const url = normalizeExtractedUrl(rawUrl);
    const label = (rawLabel ?? '').replace(/\s+/g, ' ').trim();
    const score = scoreActionLink(url, label);
    if (score <= 0) return;
    const existing = found.get(url);
    if (!existing || score > existing.score || (!existing.label && label)) {
      found.set(url, { label: label || existing?.label || '', url, score });
    }
  };

  for (const match of raw.matchAll(/\[([^\]\n]{1,80})\]\((https?:\/\/[^\s)]+)\)/gi)) {
    register(match[2], match[1]);
  }
  for (const match of raw.matchAll(/([^\n<>]{1,60})?\s*<(https?:\/\/[^>]+)>/gi)) {
    const label = (match[1] ?? '').trim().replace(/[:\-–—]+$/, '').trim();
    register(match[2], label.length <= 45 ? label : '');
  }
  for (const match of raw.matchAll(/(?<![\w@])(https?:\/\/[^\s<>"'\[\])]+)/gi)) {
    register(match[1], '');
  }

  return [...found.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map(item => ({
      label: item.label || defaultLinkLabel(item.url),
      url: item.url
    }));
}

export function splitTextWithUrls(raw: string): Array<{ text: string; url?: string }> {
  const parts: Array<{ text: string; url?: string }> = [];
  const urlRe = /https?:\/\/[^\s<>"'\[\])]+/gi;
  let lastIndex = 0;
  for (const match of raw.matchAll(urlRe)) {
    const index = match.index ?? 0;
    if (index > lastIndex) {
      parts.push({ text: raw.slice(lastIndex, index) });
    }
    const rawMatch = match[0];
    const cleanUrl = normalizeExtractedUrl(rawMatch);
    const trailing = rawMatch.slice(cleanUrl.length);
    parts.push({ text: cleanUrl, url: cleanUrl });
    if (trailing) parts.push({ text: trailing });
    lastIndex = index + rawMatch.length;
  }
  if (lastIndex < raw.length) {
    parts.push({ text: raw.slice(lastIndex) });
  }
  return parts;
}
