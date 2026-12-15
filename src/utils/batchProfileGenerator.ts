import dataPool from '../data/data_pool.json';

export const EMAIL_HANDLE_ARCHETYPES = [
  'full_name',
  'initial',
  'first_last_initial',
  'nickname'
] as const;
export type EmailHandleArchetype = (typeof EMAIL_HANDLE_ARCHETYPES)[number];
export const EMAIL_DATA_POOL = dataPool;

export interface TaskBirthdate {
  month: number;
  day: number;
  year: number;
}

export interface GeneratedBatchProfile {
  id: string;
  firstName: string;
  lastName: string;
  handle: string;
  email: string;
  backupEmail: string;
  password: string;
  birthdate: TaskBirthdate;
  proxy?: string;
  proxyGroupId?: string;
  imapAccountId?: string;
  imapEmail?: string;
  addedAt: number;
  status: 'pending';
}

export interface BatchGeneratorOptions {
  count: number;
  domain: string;
  passwordMode: 'shared' | 'random';
  sharedPassword?: string;
  proxyGroupId?: string;
  proxyLines?: string[];
  availableProxies?: Array<{
    id: string;
    server: string;
    username?: string;
    password?: string;
    groupId: string;
  }>;
  imapAccountId?: string;
  imapEmail?: string;
  random?: () => number;
}

function pickIndex(length: number, random: () => number): number {
  const value = random();
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (value >= 1) return length - 1;
  return Math.floor(value * length);
}

function pickFrom<T>(items: readonly T[], random: () => number): T {
  return items[pickIndex(items.length, random)];
}

/** Pick random digits within data_pool.digits (10–99999), balanced across 2–5 digit lengths for organic handles. */
function pickPoolDigits(random: () => number): string {
  const minBound = Math.max(10, Math.floor(dataPool.digits?.min ?? 10));
  const maxBound = Math.max(minBound, Math.floor(dataPool.digits?.max ?? 99999));
  const minLen = String(minBound).length;
  const maxLen = String(maxBound).length;
  const length = minLen + pickIndex(maxLen - minLen + 1, random);
  const low = Math.max(minBound, Math.pow(10, length - 1));
  const high = Math.min(maxBound, Math.pow(10, length) - 1);
  const r = random();
  const clamped = Math.min(0.999999999, Math.max(0, Number.isFinite(r) ? r : 0));
  return String(Math.floor(low + clamped * (high - low + 1)));
}

function sanitizeOutlookHandle(raw: string, fallbackPrefix = 'a'): string {
  let cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '')
    .replace(/[._-]{2,}/g, '.')
    .replace(/^[._-]+|[._-]+$/g, '');
  if (!cleaned || !/^[a-z]/.test(cleaned)) {
    cleaned = `${fallbackPrefix}${cleaned}`;
  }
  if (cleaned.length > 32) {
    cleaned = cleaned.slice(0, 32).replace(/[._-]+$/g, '');
  }
  return cleaned;
}

export interface HandleGenerationOptions {
  archetype?: EmailHandleArchetype;
}

/**
 * Recipe System (4 Archetypes) backed by `src/data/data_pool.json`:
 * - Archetype A (`full_name`):          First + Noun + Digits                      (e.g. `elenarun88`)
 * - Archetype B (`initial`):            First Initial + Separator + Noun + Digits  (e.g. `m_drift21`)
 * - Archetype C (`first_last_initial`): First + Last Initial + Sep + Noun + Digits (e.g. `sarahj-glow47`)
 * - Archetype D (`nickname`):           Nickname + Separator + Noun + Digits       (e.g. `izzy-mist82`)
 */
export function generateHandle(
  firstName: string,
  lastName: string,
  random = Math.random,
  options?: HandleGenerationOptions
): string {
  const cleanFirst = firstName.toLowerCase().replace(/[^a-z]/g, '') || pickFrom(dataPool.first_names, random).toLowerCase();
  const cleanLast = lastName.toLowerCase().replace(/[^a-z]/g, '') || pickFrom(dataPool.last_names, random).toLowerCase();
  const firstInitial = cleanFirst[0] || 'a';
  const lastInitial = cleanLast[0] || 's';

  const archetype = options?.archetype ?? pickFrom(EMAIL_HANDLE_ARCHETYPES, random);
  const noun = pickFrom(dataPool.nouns, random).toLowerCase().replace(/[^a-z]/g, '') || 'pulse';
  const separator = pickFrom(dataPool.separators, random);
  const digits = pickPoolDigits(random);

  let candidate: string;
  switch (archetype) {
    case 'full_name':
      // Archetype A: First + Noun + Digits (e.g. elenarun88)
      candidate = `${cleanFirst}${noun}${digits}`;
      break;
    case 'initial':
      // Archetype B: First Initial + Separator + Noun + Digits (e.g. m_drift21)
      candidate = `${firstInitial}${separator}${noun}${digits}`;
      break;
    case 'first_last_initial':
      // Archetype C: First + Last Initial + Separator + Noun + Digits (e.g. sarahj-glow47)
      candidate = `${cleanFirst}${lastInitial}${separator}${noun}${digits}`;
      break;
    case 'nickname': {
      // Archetype D: Nickname + Separator + Noun + Digits (e.g. izzy-mist82)
      const nickname = pickFrom(dataPool.nicknames, random).toLowerCase().replace(/[^a-z]/g, '') || cleanFirst;
      candidate = `${nickname}${separator}${noun}${digits}`;
      break;
    }
  }

  return sanitizeOutlookHandle(candidate, firstInitial);
}

/** Pick random first name, last name, and recipe-built Outlook handle from `data_pool.json`. */
export function pickRandomEmailTaskIdentity(random = Math.random): {
  firstName: string;
  lastName: string;
  handle: string;
  archetype: EmailHandleArchetype;
} {
  const firstName = pickFrom(dataPool.first_names, random);
  const lastName = pickFrom(dataPool.last_names, random);
  const archetype = pickFrom(EMAIL_HANDLE_ARCHETYPES, random);
  const handle = generateHandle(firstName, lastName, random, { archetype });
  return { firstName, lastName, handle, archetype };
}

export function generateStandardPassword(minLength = 12, maxLength = 16, random = Math.random): string {
  const length = Math.floor(random() * (maxLength - minLength + 1)) + minLength;
  const lower = 'abcdefghjkmnpqrstuvwxyz';
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const digits = '23456789';
  const symbols = '!@#$%&*';
  const all = lower + upper + digits + symbols;

  const required = [
    lower[Math.floor(random() * lower.length)],
    upper[Math.floor(random() * upper.length)],
    digits[Math.floor(random() * digits.length)],
    symbols[Math.floor(random() * symbols.length)]
  ];

  const remaining = Array.from({ length: length - required.length }, () => all[Math.floor(random() * all.length)]);
  const passwordArray = [...required, ...remaining];

  // Fisher-Yates shuffle
  for (let i = passwordArray.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    const temp = passwordArray[i];
    passwordArray[i] = passwordArray[j];
    passwordArray[j] = temp;
  }

  return passwordArray.join('');
}

export function generateBirthdate(random = Math.random): TaskBirthdate {
  const month = Math.floor(random() * 12) + 1;
  const maxDays = [2, 4, 6, 9, 11].includes(month) ? (month === 2 ? 28 : 30) : 31;
  const day = Math.floor(random() * maxDays) + 1;
  const currentYear = new Date().getFullYear();
  const minYear = currentYear - 45;
  const maxYear = currentYear - 19;
  const year = Math.floor(random() * (maxYear - minYear + 1)) + minYear;
  return { month, day, year };
}

export function formatProxyLine(proxy: { server: string; username?: string; password?: string }): string {
  const cleanServer = proxy.server.replace(/^[a-z0-9]+:\/\//i, '');
  if (proxy.username && proxy.password) {
    return `${cleanServer}:${proxy.username}:${proxy.password}`;
  }
  return cleanServer;
}

export function cleanDomainName(domain: string): string {
  return domain.trim().toLowerCase().replace(/^@+/, '').replace(/\/.*$/, '');
}

export function generateBatchProfiles({
  count,
  domain,
  passwordMode,
  sharedPassword = '',
  proxyGroupId,
  proxyLines,
  availableProxies = [],
  imapAccountId,
  imapEmail,
  random = Math.random
}: BatchGeneratorOptions): GeneratedBatchProfile[] {
  const safeCount = Math.max(1, Math.min(500, Math.floor(count)));
  const cleanDomain = cleanDomainName(domain);
  const resolvedProxyLines = proxyLines && proxyLines.length > 0
    ? proxyLines
    : (proxyGroupId && availableProxies.length > 0
        ? availableProxies.filter(item => item.groupId === proxyGroupId).map(formatProxyLine)
        : []);

  const profiles: GeneratedBatchProfile[] = [];
  const usedHandles = new Set<string>();
  const addedAt = Date.now();

  for (let i = 0; i < safeCount; i++) {
    let { firstName, lastName, handle } = pickRandomEmailTaskIdentity(random);
    for (let attempt = 0; attempt < 16 && usedHandles.has(handle); attempt++) {
      ({ firstName, lastName, handle } = pickRandomEmailTaskIdentity(random));
    }
    if (usedHandles.has(handle)) {
      const suffix = String(i + 1);
      handle = sanitizeOutlookHandle(`${handle.slice(0, Math.max(1, 32 - suffix.length))}${suffix}`, 'a');
    }
    usedHandles.add(handle);
    const email = `${handle}@outlook.com`;
    const backupEmail = `${handle}@${cleanDomain}`;
    const password = passwordMode === 'shared' && sharedPassword.trim()
      ? sharedPassword.trim()
      : generateStandardPassword(12, 16, random);
    const birthdate = generateBirthdate(random);

    const assignedProxy = resolvedProxyLines.length > 0
      ? resolvedProxyLines[i % resolvedProxyLines.length]
      : undefined;

    profiles.push({
      id: crypto.randomUUID(),
      firstName,
      lastName,
      handle,
      email,
      backupEmail,
      password,
      birthdate,
      proxy: assignedProxy,
      proxyGroupId: proxyGroupId || undefined,
      imapAccountId: imapAccountId || undefined,
      imapEmail: imapEmail || undefined,
      addedAt,
      status: 'pending'
    });
  }

  return profiles;
}

export interface ParsedBatchAccountEmail {
  email: string;
  password: string;
}

export interface BatchAccountEmailParseResult {
  entries: ParsedBatchAccountEmail[];
  withoutPasswordCount: number;
  duplicateCount: number;
  invalidLines: string[];
}

const SIMPLE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function parseBatchAccountEmailLines(
  rawText: string,
  existingEmails?: ReadonlySet<string>
): BatchAccountEmailParseResult {
  const entries: ParsedBatchAccountEmail[] = [];
  const invalidLines: string[] = [];
  const seen = new Set<string>(existingEmails ? Array.from(existingEmails, e => e.toLowerCase()) : []);
  let duplicateCount = 0;
  let withoutPasswordCount = 0;

  for (const rawLine of rawText.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    const colonIdx = trimmed.indexOf(':');
    const email = (colonIdx >= 0 ? trimmed.slice(0, colonIdx) : trimmed).trim().toLowerCase();
    const password = colonIdx >= 0 ? trimmed.slice(colonIdx + 1).trim() : '';

    if (!SIMPLE_EMAIL_RE.test(email)) {
      invalidLines.push(trimmed);
      continue;
    }
    if (seen.has(email)) {
      duplicateCount += 1;
      continue;
    }
    seen.add(email);
    if (!password) withoutPasswordCount += 1;
    entries.push({ email, password });
  }

  return { entries, withoutPasswordCount, duplicateCount, invalidLines };
}

export interface GeneratedBatchAccountEntry {
  email: string;
  password?: string;
  firstName: string;
  lastName: string;
  birthdate: TaskBirthdate;
  proxy?: string;
  proxyGroupId?: string;
}

export function buildBatchAccountEntries({
  entries,
  passwordMode,
  sharedPassword = '',
  needsPassword = true,
  proxyGroupId,
  proxyLines = [],
  random = Math.random
}: {
  entries: ParsedBatchAccountEmail[];
  passwordMode: 'shared' | 'random';
  sharedPassword?: string;
  needsPassword?: boolean;
  proxyGroupId?: string;
  proxyLines?: string[];
  random?: () => number;
}): GeneratedBatchAccountEntry[] {
  const cleanShared = sharedPassword.trim();
  return entries.map((entry, idx) => {
    const firstName = pickFrom(dataPool.first_names, random);
    const lastName = pickFrom(dataPool.last_names, random);
    const birthdate = generateBirthdate(random);

    let password: string | undefined;
    if (entry.password) {
      password = entry.password;
    } else if (needsPassword) {
      password = passwordMode === 'shared' && cleanShared
        ? cleanShared
        : generateStandardPassword(12, 16, random);
    }

    const proxy = proxyLines.length > 0 ? proxyLines[idx % proxyLines.length] : undefined;
    return {
      email: entry.email,
      password,
      firstName,
      lastName,
      birthdate,
      proxy,
      proxyGroupId: proxyGroupId || undefined
    };
  });
}
