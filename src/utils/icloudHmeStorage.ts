import type { SharedLogEntry } from '../components/emails/creationQueueShared';
import type { CreatorSecretRecord } from '../types/desktop';
import {
  applySecretRecordToItem,
  creatorSecretKey,
  isDesktopCreatorSecretsEnabled,
  persistCreatorSecretsForPrefix,
  stripSecretFieldsForStorage
} from './creatorSecrets';

export const ICLOUD_HME_STORAGE_KEY = 'habibi-icloud-hme-v1';
export const ICLOUD_HME_LABEL = 'Habibi Cart';
export const ICLOUD_HME_MAX_PER_HOUR = 5;
export const ICLOUD_HME_WINDOW_MS = 60 * 60 * 1000;
export const ICLOUD_HME_MIN_INTERVAL_MS = Math.floor(ICLOUD_HME_WINDOW_MS / ICLOUD_HME_MAX_PER_HOUR); // 12 min = 720_000 ms

export interface IcloudConnectedAccount {
  id: string;
  email: string;
  password: string;
  proxy?: string;
  proxyGroupId?: string;
  sessionConnected: boolean;
  addedAt: number;
  lastConnectedAt?: number;
  createdTimestamps: number[];
  lastStatusMessage?: string;
  lastLogs?: SharedLogEntry[];
}

export interface IcloudCreatedEmail {
  id: string;
  email: string;
  label: string;
  sourceAccountId: string;
  sourceAccountEmail: string;
  createdAt: number;
}

export interface IcloudHmeGroup {
  id: string;
  name: string;
  accounts: IcloudConnectedAccount[];
  completedEmails: IcloudCreatedEmail[];
}

export interface IcloudHmeQueueState {
  groups: IcloudHmeGroup[];
  error: string;
}

export function createPlaceholderIcloudGroup(): IcloudHmeGroup {
  return {
    id: 'default-icloud-hme-group',
    name: 'Default Group',
    accounts: [],
    completedEmails: []
  };
}

export function pruneHourlyTimestamps(timestamps: readonly number[] | undefined, now = Date.now()): number[] {
  if (!Array.isArray(timestamps) || timestamps.length === 0) return [];
  const cutoff = now - ICLOUD_HME_WINDOW_MS;
  return timestamps
    .filter(ts => typeof ts === 'number' && Number.isFinite(ts) && ts > cutoff && ts <= now + 60_000)
    .sort((a, b) => a - b);
}

/**
 * Enforces Apple's 5 Hide My Emails per rolling hour limit with even 12-minute spacing:
 * - If 0 aliases were created in the last 60 minutes, returns 0 (create immediately).
 * - Otherwise waits at least 12 minutes (720,000 ms) since the most recent creation.
 * - If 5 or more were already created in the last 60 minutes, also waits until the
 *   5th-most-recent timestamp ages out of the rolling 60-minute window.
 */
export function computeNextHmeDelayMs(timestamps: readonly number[] | undefined, now = Date.now()): number {
  const recent = pruneHourlyTimestamps(timestamps, now);
  if (recent.length === 0) return 0;

  const latest = recent[recent.length - 1];
  const intervalWait = Math.max(0, latest + ICLOUD_HME_MIN_INTERVAL_MS - now);

  let windowWait = 0;
  if (recent.length >= ICLOUD_HME_MAX_PER_HOUR) {
    const blockingTs = recent[recent.length - ICLOUD_HME_MAX_PER_HOUR];
    windowWait = Math.max(0, blockingTs + ICLOUD_HME_WINDOW_MS - now);
  }

  return Math.max(intervalWait, windowWait);
}

export function formatHmeCountdown(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  if (totalSec <= 0) return 'Ready now';
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins === 0) return `${secs}s`;
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
}

export function readIcloudHmeQueue(): IcloudHmeQueueState {
  try {
    const raw = localStorage.getItem(ICLOUD_HME_STORAGE_KEY);
    if (!raw) {
      return { groups: [createPlaceholderIcloudGroup()], error: '' };
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      throw new Error('Invalid iCloud Hide My Email storage.');
    }
    const groups: IcloudHmeGroup[] = parsed
      .filter((g): g is IcloudHmeGroup => Boolean(g && typeof g.id === 'string' && typeof g.name === 'string'))
      .map(g => ({
        id: g.id,
        name: g.name,
        accounts: Array.isArray(g.accounts)
          ? g.accounts
              .filter(a => a && typeof a.id === 'string' && typeof a.email === 'string')
              .map(a => ({
                id: a.id,
                email: a.email,
                password: typeof a.password === 'string' ? a.password : '',
                proxy: typeof a.proxy === 'string' ? a.proxy : undefined,
                proxyGroupId: typeof a.proxyGroupId === 'string' ? a.proxyGroupId : undefined,
                sessionConnected: Boolean(a.sessionConnected),
                addedAt: Number.isFinite(a.addedAt) ? a.addedAt : Date.now(),
                lastConnectedAt: Number.isFinite(a.lastConnectedAt) ? a.lastConnectedAt : undefined,
                createdTimestamps: Array.isArray(a.createdTimestamps)
                  ? a.createdTimestamps.filter(ts => typeof ts === 'number' && Number.isFinite(ts))
                  : [],
                lastStatusMessage: typeof a.lastStatusMessage === 'string' ? a.lastStatusMessage : undefined,
                lastLogs: Array.isArray(a.lastLogs) ? a.lastLogs : undefined
              }))
          : [],
        completedEmails: Array.isArray(g.completedEmails)
          ? g.completedEmails
              .filter(e => e && typeof e.id === 'string' && typeof e.email === 'string')
              .map(e => ({
                id: e.id,
                email: e.email,
                label: typeof e.label === 'string' && e.label ? e.label : ICLOUD_HME_LABEL,
                sourceAccountId: typeof e.sourceAccountId === 'string' ? e.sourceAccountId : '',
                sourceAccountEmail: typeof e.sourceAccountEmail === 'string' ? e.sourceAccountEmail : '',
                createdAt: Number.isFinite(e.createdAt) ? e.createdAt : Date.now()
              }))
          : []
      }));
    if (groups.length === 0) {
      return { groups: [createPlaceholderIcloudGroup()], error: '' };
    }
    return { groups, error: '' };
  } catch {
    return { groups: [createPlaceholderIcloudGroup()], error: 'Could not load saved Apple Hide My Email groups.' };
  }
}

export function hydrateIcloudHmeGroups(
  groups: IcloudHmeGroup[],
  secrets: Record<string, CreatorSecretRecord>
): { groups: IcloudHmeGroup[]; changed: boolean; migratedLegacy: boolean } {
  let changed = false;
  let migratedLegacy = false;
  const nextGroups = groups.map(group => {
    let groupChanged = false;
    const nextAccounts = group.accounts.map(account => {
      if (account.password || account.proxy) {
        migratedLegacy = true;
      }
      const hydrated = applySecretRecordToItem(account, secrets[creatorSecretKey('icloud', account.id)]);
      if (hydrated !== account) {
        groupChanged = true;
        changed = true;
      }
      return hydrated;
    });
    return groupChanged ? { ...group, accounts: nextAccounts } : group;
  });
  return { groups: changed ? nextGroups : groups, changed, migratedLegacy };
}

export function saveIcloudHmeQueue(groups: IcloudHmeGroup[]): boolean {
  try {
    const stripSecrets = isDesktopCreatorSecretsEnabled();
    if (stripSecrets) {
      persistCreatorSecretsForPrefix('icloud', groups.flatMap(g => g.accounts));
    }
    const payload = stripSecrets
      ? groups.map(group => ({
          ...group,
          accounts: group.accounts.map(account => stripSecretFieldsForStorage(account, true))
        }))
      : groups;
    localStorage.setItem(ICLOUD_HME_STORAGE_KEY, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}
