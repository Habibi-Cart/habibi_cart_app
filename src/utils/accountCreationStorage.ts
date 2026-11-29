import type { TaskBirthdate } from './batchProfileGenerator';

export type RetailerId = 'target' | 'topps' | 'riot';

export interface RetailerDefinition {
  id: RetailerId;
  name: string;
  enabled: boolean;
  description: string;
}

export const RETAILERS: readonly RetailerDefinition[] = [
  { id: 'target', name: 'Target', enabled: true, description: 'Target.com account + Target Circle' },
  { id: 'topps', name: 'Topps', enabled: true, description: 'Topps.com (Fanatics ONE) + Email Verify' },
  { id: 'riot', name: 'Riot Games', enabled: false, description: 'Coming soon' }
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
  firstName?: string;
  lastName?: string;
  birthdate?: TaskBirthdate;
  proxy?: string;
  proxyGroupId?: string;
  imapAccountId?: string;
  imapEmail?: string;
  sourceEmailTaskId?: string;
  warmupEnabled?: boolean;
  addedAt: number;
  status: AccountTaskStatus;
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
        groups: [createPlaceholderAccountGroup('target'), createPlaceholderAccountGroup('topps')],
        error: ''
      };
    }
    const groups: AccountCreationGroup[] = [...raw];
    if (!groups.some(g => g.retailer === 'topps')) {
      groups.push(createPlaceholderAccountGroup('topps'));
    }
    return { groups, error: '' };
  } catch {
    return { groups: [], error: 'Could not load the saved account creation queue.' };
  }
}

export function saveAccountCreationQueue(groups: AccountCreationGroup[]): boolean {
  try {
    localStorage.setItem(accountCreationStorageKey, JSON.stringify(groups));
    return true;
  } catch {
    return false;
  }
}
