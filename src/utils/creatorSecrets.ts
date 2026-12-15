import type { CreatorSecretRecord, EmailResult } from '../types/desktop';

export type CreatorSecretPrefix = 'email' | 'account' | 'icloud';

export interface CreatorSecretsBridge {
  loadCreatorSecrets?: () => Promise<EmailResult<{ version: number; entries: Record<string, CreatorSecretRecord> }>>;
  saveCreatorSecrets?: (input: {
    upsert?: Record<string, CreatorSecretRecord | null>;
    removeIds?: string[];
    replaceAll?: Record<string, CreatorSecretRecord>;
  }) => Promise<EmailResult<{ count: number }>>;
}

export interface SecretBearingRecord {
  id: string;
  password?: string;
  phone?: string;
  proxy?: string;
}

const secretsCache: Record<string, CreatorSecretRecord> = {};
let hydratedFromDesktop = false;
let writeQueue: Promise<void> = Promise.resolve();

function getDefaultBridge(): CreatorSecretsBridge | null {
  if (typeof window === 'undefined') return null;
  const outlook = window.desktopApp?.outlook;
  if (!outlook?.loadCreatorSecrets || !outlook?.saveCreatorSecrets) return null;
  return outlook;
}

export function isDesktopCreatorSecretsEnabled(bridge?: CreatorSecretsBridge | null): boolean {
  const target = bridge === undefined ? getDefaultBridge() : bridge;
  return Boolean(target?.loadCreatorSecrets && target?.saveCreatorSecrets);
}

export function creatorSecretKey(prefix: CreatorSecretPrefix, id: string): string {
  return `${prefix}:${id}`;
}

function extractSecretFields(record: SecretBearingRecord): CreatorSecretRecord {
  const next: CreatorSecretRecord = {};
  if (typeof record.password === 'string' && record.password.length > 0) next.password = record.password;
  if (typeof record.phone === 'string' && record.phone.length > 0) next.phone = record.phone;
  if (typeof record.proxy === 'string' && record.proxy.length > 0) next.proxy = record.proxy;
  return next;
}

function hasAnySecret(record: CreatorSecretRecord): boolean {
  return Boolean(record.password || record.phone || record.proxy);
}

export function stripSecretFieldsForStorage<T extends SecretBearingRecord>(
  record: T,
  strip: boolean
): T {
  if (!strip) return record;
  const copy = { ...record };
  if ('password' in copy) {
    // Keep required string fields (like IcloudConnectedAccount.password) as empty string when stripped.
    copy.password = '' as T['password'];
  }
  if ('phone' in copy) {
    delete copy.phone;
  }
  if ('proxy' in copy) {
    delete copy.proxy;
  }
  return copy;
}

export function applySecretRecordToItem<T extends SecretBearingRecord>(
  item: T,
  secret: CreatorSecretRecord | undefined
): T {
  if (!secret) return item;
  let changed = false;
  const next = { ...item };
  if ((!next.password || !next.password.length) && secret.password) {
    next.password = secret.password as T['password'];
    changed = true;
  }
  if ((!next.phone || !next.phone.length) && secret.phone) {
    next.phone = secret.phone as T['phone'];
    changed = true;
  }
  if ((!next.proxy || !next.proxy.length) && secret.proxy) {
    next.proxy = secret.proxy as T['proxy'];
    changed = true;
  }
  return changed ? next : item;
}

export function persistCreatorSecretsForPrefix(
  prefix: CreatorSecretPrefix,
  items: readonly SecretBearingRecord[],
  bridge?: CreatorSecretsBridge | null
): void {
  const target = bridge === undefined ? getDefaultBridge() : bridge;
  if (!target?.saveCreatorSecrets) return;

  const upsert: Record<string, CreatorSecretRecord> = {};
  const liveKeys = new Set<string>();
  const removeIds: string[] = [];
  const keyPrefix = `${prefix}:`;

  for (const item of items) {
    const key = creatorSecretKey(prefix, item.id);
    liveKeys.add(key);
    const extracted = extractSecretFields(item);
    if (hasAnySecret(extracted)) {
      const merged: CreatorSecretRecord = { ...(secretsCache[key] || {}), ...extracted };
      secretsCache[key] = merged;
      upsert[key] = merged;
    } else if (hydratedFromDesktop && secretsCache[key]) {
      // Only clear a previously stored secret after desktop hydration has completed.
      delete secretsCache[key];
      removeIds.push(key);
    }
  }

  if (hydratedFromDesktop) {
    for (const existingKey of Object.keys(secretsCache)) {
      if (existingKey.startsWith(keyPrefix) && !liveKeys.has(existingKey)) {
        delete secretsCache[existingKey];
        removeIds.push(existingKey);
      }
    }
  }

  if (Object.keys(upsert).length === 0 && removeIds.length === 0) return;

  const saveFn = target.saveCreatorSecrets;
  writeQueue = writeQueue
    .then(async () => {
      await saveFn({
        ...(Object.keys(upsert).length ? { upsert } : {}),
        ...(removeIds.length ? { removeIds } : {})
      });
    })
    .catch(() => {
      // Non-fatal: keep in-memory queue usable even if safeStorage write fails transiently.
    });
}

export async function loadAllCreatorSecrets(
  bridge?: CreatorSecretsBridge | null
): Promise<Record<string, CreatorSecretRecord>> {
  const target = bridge === undefined ? getDefaultBridge() : bridge;
  if (!target?.loadCreatorSecrets) return {};
  try {
    const res = await target.loadCreatorSecrets();
    const loaded = res?.value?.entries && typeof res.value.entries === 'object' ? res.value.entries : {};
    for (const [key, value] of Object.entries(loaded)) {
      if (value && typeof value === 'object') {
        secretsCache[key] = { ...(secretsCache[key] || {}), ...value };
      }
    }
    hydratedFromDesktop = true;
    return { ...secretsCache };
  } catch {
    return { ...secretsCache };
  }
}

export function resetCreatorSecretsCacheForTests(): void {
  for (const key of Object.keys(secretsCache)) delete secretsCache[key];
  hydratedFromDesktop = false;
  writeQueue = Promise.resolve();
}

export function flushCreatorSecretWritesForTests(): Promise<void> {
  return writeQueue;
}
