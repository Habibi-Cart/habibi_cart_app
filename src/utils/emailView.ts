import type { EmailAccount, EmailProvider } from '../types/desktop';

export const emailProviderNames: Record<EmailProvider, string> = { outlook: 'Outlook', gmail: 'Gmail', icloud: 'iCloud', custom: 'Custom IMAP' };
export const emailAccountStatuses = ['Connected', 'Setup needed', 'Pending', 'Needs attention'] as const;
export type EmailAccountStatus = typeof emailAccountStatuses[number];
export type EmailSort = 'email' | 'provider' | 'status' | 'refreshed';
export interface EmailGroup { id: string; name: string; accounts: string[] }
export interface EmailViewPreferences {
  search: string;
  statusFilter: 'all' | EmailAccountStatus;
  providerFilter: 'all' | EmailProvider;
  groupId: string;
  selectedId: string;
  directoryDomain: string;
  inboxDomain: string;
  inboxGroupId: string;
  inboxAccountId: string;
  sortBy: EmailSort;
  direction: 'asc' | 'desc';
  grouped: boolean;
  collapsedProviders: Partial<Record<EmailProvider, boolean>>;
  refreshedAt: Record<string, number>;
  positions: Record<string, number>;
}

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown, max = 256) => typeof v === 'string' ? v.slice(0, max) : '';
const safeKey = (key: string) => key.length > 0 && key.length <= 300 && !['__proto__', 'constructor', 'prototype'].includes(key);
export function limitedEmailNumbers(value: unknown, limit: number, max: number): Record<string, number> {
  if (!object(value)) return {};
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, number] => safeKey(entry[0]) && typeof entry[1] === 'number' && Number.isFinite(entry[1]) && entry[1] >= 0 && entry[1] <= max).slice(-limit));
}
export function normalizeEmailView(value: unknown): EmailViewPreferences {
  const v = object(value) ? value : {};
  return {
    search: text(v.search, 512), groupId: text(v.groupId), selectedId: text(v.selectedId),
    directoryDomain: text(v.directoryDomain).toLowerCase(), inboxDomain: text(v.inboxDomain).toLowerCase(),
    inboxGroupId: text(v.inboxGroupId ?? v.groupId), inboxAccountId: text(v.inboxAccountId ?? v.selectedId),
    statusFilter: emailAccountStatuses.includes(v.statusFilter as EmailAccountStatus) ? v.statusFilter as EmailAccountStatus : 'all',
    providerFilter: Object.hasOwn(emailProviderNames, String(v.providerFilter)) ? v.providerFilter as EmailProvider : 'all',
    sortBy: ['email', 'provider', 'status', 'refreshed'].includes(String(v.sortBy)) ? v.sortBy as EmailSort : 'email',
    direction: v.direction === 'desc' ? 'desc' : 'asc', grouped: v.grouped === true,
    collapsedProviders: Object.fromEntries(Object.keys(emailProviderNames).filter(key => object(v.collapsedProviders) && typeof v.collapsedProviders[key] === 'boolean').map(key => [key, (v.collapsedProviders as Record<string, boolean>)[key]])),
    refreshedAt: limitedEmailNumbers(v.refreshedAt, 5000, 8640000000000000), positions: limitedEmailNumbers(v.positions, 52, 10000000)
  };
}

export function emailDomain(email: string) {
  const separator = email.lastIndexOf('@');
  return separator < 0 ? '' : email.slice(separator + 1).trim().toLowerCase();
}

export function scopeInboxes(accounts: readonly EmailAccount[], groups: readonly EmailGroup[], savedDomain: string, savedGroupId: string) {
  const domains = [...new Set(accounts.map(account => emailDomain(account.email)).filter(Boolean))].sort();
  const domain = domains.includes(savedDomain) ? savedDomain : '';
  const domainAccounts = domain ? accounts.filter(account => emailDomain(account.email) === domain) : accounts;
  const ids = new Set(domainAccounts.map(account => account.id));
  const availableGroups = domain ? groups.filter(group => group.accounts.some(id => ids.has(id))) : groups;
  const group = availableGroups.find(item => item.id === savedGroupId);
  const members = group && new Set(group.accounts);
  const matches = members ? domainAccounts.filter(account => members.has(account.id)) : domainAccounts;
  return { domains, domain, groups: availableGroups, groupId: group?.id ?? '', accounts: matches };
}

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
const byEmail = (a: EmailAccount, b: EmailAccount) => collator.compare(a.email, b.email) || a.email.localeCompare(b.email) || a.id.localeCompare(b.id);
export function emailAccountStatus(account: EmailAccount, needsAttention = false): EmailAccountStatus {
  return account.connected ? account.outlookSetupComplete === false ? 'Setup needed' : 'Connected' : needsAttention ? 'Needs attention' : 'Pending';
}
/** Unknown refresh times stay at the bottom in either direction; ties never depend on API order. */
export function sortEmailAccounts(accounts: readonly EmailAccount[], preferences: Pick<EmailViewPreferences, 'sortBy' | 'direction' | 'refreshedAt'> & { grouped?: boolean }, status: (account: EmailAccount) => EmailAccountStatus): EmailAccount[] {
  const { sortBy, direction, refreshedAt } = preferences, sign = direction === 'desc' ? -1 : 1;
  const sorted = [...accounts].sort((a, b) => {
    if (sortBy === 'email') return byEmail(a, b) * sign;
    let comparison = 0;
    if (sortBy === 'provider') comparison = collator.compare(emailProviderNames[a.provider], emailProviderNames[b.provider]);
    if (sortBy === 'status') comparison = emailAccountStatuses.indexOf(status(a)) - emailAccountStatuses.indexOf(status(b));
    if (sortBy === 'refreshed') {
      const left = refreshedAt[a.id] || 0, right = refreshedAt[b.id] || 0;
      if (!left || !right) return left ? -1 : right ? 1 : byEmail(a, b);
      comparison = left - right;
    }
    return comparison * sign || byEmail(a, b);
  });
  return preferences.grouped ? sortedEmailProviders(sortBy, direction).flatMap(provider => sorted.filter(account => account.provider === provider)) : sorted;
}
export function sortedEmailProviders(sortBy: EmailSort, direction: 'asc' | 'desc'): EmailProvider[] {
  const providers = Object.keys(emailProviderNames) as EmailProvider[];
  return sortBy === 'provider' ? providers.sort((a, b) => collator.compare(emailProviderNames[a], emailProviderNames[b]) * (direction === 'desc' ? -1 : 1)) : providers;
}
