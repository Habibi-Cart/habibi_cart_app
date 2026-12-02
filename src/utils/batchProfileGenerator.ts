import { generateRandomFirstName, generateRandomLastName } from '../data/sampleData';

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

export function generateHandle(firstName: string, lastName: string, random = Math.random): string {
  const cleanFirst = firstName.toLowerCase().replace(/[^a-z]/g, '') || 'user';
  const cleanLast = lastName.toLowerCase().replace(/[^a-z]/g, '') || 'name';
  const digitCount = Math.floor(random() * 3) + 5; // 5, 6, or 7 digits
  const min = Math.pow(10, digitCount - 1);
  const max = Math.pow(10, digitCount) - 1;
  const digits = Math.floor(min + random() * (max - min + 1));
  return `${cleanFirst}.${cleanLast}${digits}`;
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
  const addedAt = Date.now();

  for (let i = 0; i < safeCount; i++) {
    const firstName = generateRandomFirstName('mixed', random);
    const lastName = generateRandomLastName(random);
    const handle = generateHandle(firstName, lastName, random);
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
    const firstName = generateRandomFirstName('mixed', random);
    const lastName = generateRandomLastName(random);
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
