import type { TaskBirthdate } from './batchProfileGenerator';
import type { CreatorBrowserType } from './creationTaskSort';
import type { SmsProviderId } from '../types/desktop';
import {
  applySecretRecordToItem,
  creatorSecretKey,
  isDesktopCreatorSecretsEnabled,
  persistCreatorSecretsForPrefix,
  stripSecretFieldsForStorage
} from './creatorSecrets';
import type { CreatorSecretRecord } from '../types/desktop';

export type RetailerId = 'target' | 'topps' | 'riot' | 'pbandai' | 'pokemoncenter' | 'walmart';

export interface RetailerDefinition {
  id: RetailerId;
  name: string;
  enabled: boolean;
  description: string;
}

export const RETAILERS: readonly RetailerDefinition[] = [
  { id: 'target', name: 'Target', enabled: true, description: 'Target.com account + Target Circle' },
  { id: 'topps', name: 'Topps', enabled: true, description: 'Topps.com (Fanatics ONE) + Email Verify' },
  { id: 'riot', name: 'Riot Games', enabled: true, description: 'Riot Merch + Email OTP' },
  { id: 'pbandai', name: 'Premium Bandai', enabled: true, description: 'P-Bandai US + Email & SMS OTP' },
  { id: 'pokemoncenter', name: 'Pokémon Center', enabled: true, description: 'PokemonCenter.com Email Updates' },
  { id: 'walmart', name: 'Walmart', enabled: true, description: 'Walmart.com account + SMS OTP' }
] as const;

export type AccountTaskStatus = 'pending' | 'completed' | 'failed';

export interface AccountTaskLogEntry {
  timestamp: string;
  stage: string;
  message: string;
}

export interface AccountTask {
  id: string;
  retailer: RetailerId;
  email: string;
  password?: string;
  username?: string;
  phone?: string;
  smsProvider?: SmsProviderId;
  firstName?: string;
  lastName?: string;
  birthdate?: TaskBirthdate;
  proxy?: string;
  proxyGroupId?: string;
  imapAccountId?: string;
  imapEmail?: string;
  sourceEmailTaskId?: string;
  warmupEnabled?: boolean;
  browserType?: CreatorBrowserType;
  addedAt: number;
  completedAt?: number;
  status: AccountTaskStatus;
  lastErrorCode?: string;
  lastStatusMessage?: string;
  lastLogs?: AccountTaskLogEntry[];
}

export interface AccountCreationGroup {
  id: string;
  retailer: RetailerId;
  name: string;
  tasks: AccountTask[];
}

export interface AccountCreationQueueState {
  groups: AccountCreationGroup[];
  error: string;
}

export const accountCreationStorageKey = 'habibi-retailer-creation-v1';

const validStatuses = new Set<AccountTaskStatus>(['pending', 'completed', 'failed']);

export function createPlaceholderAccountGroup(retailer: RetailerId = 'target'): AccountCreationGroup {
  return { id: `default-${retailer}-group`, retailer, name: 'Default Group', tasks: [] };
}

export function readAccountCreationQueue(): AccountCreationQueueState {
  try {
    const raw = JSON.parse(localStorage.getItem(accountCreationStorageKey) ?? '[]');
    if (
      !Array.isArray(raw) ||
      raw.some(
        group =>
          !group ||
          typeof group.id !== 'string' ||
          typeof group.name !== 'string' ||
          typeof group.retailer !== 'string' ||
          !Array.isArray(group.tasks) ||
          group.tasks.some(
            (task: AccountTask | null) =>
              !task ||
              typeof task.id !== 'string' ||
              typeof task.email !== 'string' ||
              !Number.isFinite(task.addedAt) ||
              !validStatuses.has(task.status)
          )
      )
    ) {
      throw new Error('Invalid account creation queue.');
    }
    if (raw.length === 0) {
      return {
        groups: [
          createPlaceholderAccountGroup('target'),
          createPlaceholderAccountGroup('topps'),
          createPlaceholderAccountGroup('riot'),
          createPlaceholderAccountGroup('pbandai'),
          createPlaceholderAccountGroup('pokemoncenter'),
          createPlaceholderAccountGroup('walmart')
        ],
        error: ''
      };
    }
    const groups: AccountCreationGroup[] = [...raw];
    if (!groups.some(g => g.retailer === 'topps')) {
      groups.push(createPlaceholderAccountGroup('topps'));
    }
    if (!groups.some(g => g.retailer === 'riot')) {
      groups.push(createPlaceholderAccountGroup('riot'));
    }
    if (!groups.some(g => g.retailer === 'pbandai')) {
      groups.push(createPlaceholderAccountGroup('pbandai'));
    }
    if (!groups.some(g => g.retailer === 'pokemoncenter')) {
      groups.push(createPlaceholderAccountGroup('pokemoncenter'));
    }
    if (!groups.some(g => g.retailer === 'walmart')) {
      groups.push(createPlaceholderAccountGroup('walmart'));
    }
    return { groups, error: '' };
  } catch {
    return { groups: [], error: 'Could not load the saved account creation queue.' };
  }
}

export function hydrateAccountCreationGroups(
  groups: AccountCreationGroup[],
  secrets: Record<string, CreatorSecretRecord>
): { groups: AccountCreationGroup[]; changed: boolean; migratedLegacy: boolean } {
  let changed = false;
  let migratedLegacy = false;
  const nextGroups = groups.map(group => {
    let groupChanged = false;
    const nextTasks = group.tasks.map(task => {
      if (task.password || task.phone || task.proxy) {
        migratedLegacy = true;
      }
      const hydrated = applySecretRecordToItem(task, secrets[creatorSecretKey('account', task.id)]);
      if (hydrated !== task) {
        groupChanged = true;
        changed = true;
      }
      return hydrated;
    });
    return groupChanged ? { ...group, tasks: nextTasks } : group;
  });
  return { groups: changed ? nextGroups : groups, changed, migratedLegacy };
}

export function saveAccountCreationQueue(groups: AccountCreationGroup[]): boolean {
  try {
    const stripSecrets = isDesktopCreatorSecretsEnabled();
    if (stripSecrets) {
      persistCreatorSecretsForPrefix('account', groups.flatMap(g => g.tasks));
    }
    const payload = stripSecrets
      ? groups.map(group => ({
          ...group,
          tasks: group.tasks.map(task => stripSecretFieldsForStorage(task, true))
        }))
      : groups;
    localStorage.setItem(accountCreationStorageKey, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}
