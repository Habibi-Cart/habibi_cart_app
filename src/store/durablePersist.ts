import type { StateCreator } from 'zustand';
import { persist, type PersistOptions, type PersistStorage, type StorageValue } from 'zustand/middleware';

export interface PersistenceFeedback {
  persistenceError: string | null;
  storageNeedsReload: boolean;
  toastMessage: string | null;
}

const SAVE_ERROR = 'Unable to save changes. Your previous saved data is intact. Check storage access or free space, then retry your action.';
const LOAD_ERROR = 'Unable to read your saved library. No library changes can be saved until it is loaded. Restore storage access, then reload saved data.';
const LOCAL_STORAGE_MIRROR_LIMIT = 2 * 1024 * 1024;
const desktopHydrators: Array<() => Promise<void>> = [];

/** Hydrate any disk-backed Electron profile library before the UI mounts. */
export async function hydrateDesktopLibraryStorage(): Promise<void> {
  await Promise.all(desktopHydrators.map(fn => fn()));
}
class PersistenceFailure extends Error {
  constructor(message = SAVE_ERROR) { super(message); this.name = 'PersistenceFailure'; }
}

// Preserve the store's existing return contracts. Other mutators throw, preventing callers
// from continuing to success/close actions; the shared banner remains visible in either case.
const errorResults = new Set(['updateProfile', 'bulkUpdateProfiles', 'bulkAddProfiles', 'commitPreview', 'moveProfilesToGroup', 'copyProfilesToGroup', 'moveToCompleted']);

/** Zustand actions replace immutable values. Only plain projections can take this fast path. */
function sameProjection(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Object.getPrototypeOf(a) !== Object.prototype || Object.getPrototypeOf(b) !== Object.prototype) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && Object.is((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}

function storageEnvelope<U>(value: StorageValue<U>, stateJson: string | undefined): string {
  const fields: string[] = [];
  if (stateJson !== undefined) fields.push(`"state":${stateJson}`);
  if (value.version !== undefined) fields.push(`"version":${JSON.stringify(value.version)}`);
  return `{${fields.join(',')}}`;
}

/**
 * Keep Zustand's schema, hydration, migrations and persist API. Stage synchronous store actions
 * (including nested history/UI changes), write one final localStorage value, then publish.
 * The existing backend is synchronous localStorage; this is acceptance by its API, not fsync.
 */
export function durablePersist<T extends PersistenceFeedback, U>(
  initializer: StateCreator<T, [['zustand/persist', unknown]], []>,
  options: PersistOptions<T, U>,
  sanitize: (value: U) => U = value => value
): StateCreator<T, [], [['zustand/persist', U]]> {
  return (set, get, api) => {
    let active = false;
    let draft: T | undefined;
    let pending: { key: string; value: StorageValue<U> } | undefined;
    let initializing = true;
    let needsReload = true;
    let initialError: string | null = null;
    let desktopEnvelope: string | null | undefined = undefined;
    let lastConfirmedState: T | undefined;
    let diskWriteQueue = Promise.resolve();
    const project = options.partialize ?? ((state: T) => state as unknown as U);
    const backend = () => typeof window === 'undefined' ? globalThis.localStorage : window.localStorage;
    const desktopDisk = () => typeof window !== 'undefined' ? window.desktopApp?.libraryStorage : undefined;
    const sourceKey = `${options.name}_source`;

    const feedback = (message: string | null) => {
      initialError = message;
      if (!initializing) set({ persistenceError: message, storageNeedsReload: needsReload, ...(message ? { toastMessage: null } : {}) } as Partial<T>);
    };
    const read = () => active ? draft! : get();
    const stage: typeof set = (partial, replace) => {
      if (!active) {
        // Native hydration loads the last accepted snapshot, rather than an uncommitted edit.
        if (replace) set(partial as T, true);
        else set(partial as T | Partial<T> | ((state: T) => T | Partial<T>));
        return;
      }
      const next = typeof partial === 'function' ? (partial as (state: T) => T | Partial<T>)(draft!) : partial;
      if (!Object.is(next, draft)) draft = (replace ?? (typeof next !== 'object' || next === null)) ? next as T : { ...draft, ...next } as T;
    };
    const transaction = <R,>(operation: () => R, name?: string): R => {
      if (active) return operation();
      const before = get();
      draft = before; pending = undefined; active = true;
      let result: R;
      let accepted: T;
      try {
        // Do not advertise an unloaded default library as a complete database backup.
        if (needsReload && name === 'exportAllDataJson') throw new PersistenceFailure(LOAD_ERROR);
        result = operation();
        if ((name === 'importAllDataJson' && result === false) || (name && errorResults.has(name) && typeof result === 'string')) {
          draft = undefined; pending = undefined; active = false;
          return result;
        }
        accepted = draft!;
        // Feedback, history, selection and Preview must remain usable when writes fail.
        // Suppress their unchanged payload, and combine history+data into one accepted write.
        const previous = project(before), next = project(accepted);
        let nextJson: string | undefined;
        let changed = false;
        if (!sameProjection(previous, next)) {
          const previousJson = JSON.stringify(sanitize(previous));
          nextJson = JSON.stringify(sanitize(next));
          changed = previousJson !== nextJson;
        }
        if (changed) {
          if (needsReload) throw new PersistenceFailure(LOAD_ERROR);
          const commit = pending as { key: string; value: StorageValue<U> } | undefined;
          if (!commit) throw new PersistenceFailure();
          const stateJson = sameProjection(next, commit.value.state) ? nextJson : JSON.stringify(sanitize(commit.value.state));
          const envelope = storageEnvelope(commit.value, stateJson);
          const disk = desktopDisk();
          if (disk && envelope.length > LOCAL_STORAGE_MIRROR_LIMIT) {
            // Large desktop libraries bypass localStorage's ~5 MB quota and persist atomically to disk.
            desktopEnvelope = envelope;
            try {
              backend().removeItem(commit.key);
              backend().setItem(sourceKey, 'disk');
            } catch { /* Non-fatal if localStorage is unavailable while disk IPC is active. */ }
            const rollbackTarget = lastConfirmedState ?? before;
            const committedState = { ...accepted, persistenceError: null, storageNeedsReload: false };
            diskWriteQueue = diskWriteQueue.then(async () => {
              const res = await disk.write(envelope);
              if (res?.error) {
                desktopEnvelope = undefined;
                set({ ...rollbackTarget, persistenceError: res.error || SAVE_ERROR, storageNeedsReload: false } as T, true);
              } else {
                lastConfirmedState = committedState;
              }
            }).catch(() => {
              set({ ...rollbackTarget, persistenceError: SAVE_ERROR, storageNeedsReload: false } as T, true);
            });
            accepted = committedState;
          } else {
            try { backend().setItem(commit.key, envelope); }
            catch { throw new PersistenceFailure(); }
            if (disk) {
              desktopEnvelope = undefined;
              try { backend().removeItem(sourceKey); } catch { /* ignore */ }
              diskWriteQueue = diskWriteQueue.then(() => disk.write(envelope).then(() => {})).catch(() => {});
            }
            accepted = { ...accepted, persistenceError: null, storageNeedsReload: false };
            lastConfirmedState = accepted;
          }
        }
      } catch (error) {
        draft = undefined; pending = undefined; active = false;
        if (error instanceof PersistenceFailure) {
          feedback(error.message);
          if (name === 'importAllDataJson') return false as R;
          if (name && errorResults.has(name)) return error.message as R;
        }
        throw error;
      }
      draft = undefined; pending = undefined; active = false;
      set(accepted, true);
      return result;
    };

    const storage: PersistStorage<U> = {
      getItem: key => {
        const value = desktopEnvelope !== undefined ? desktopEnvelope : backend().getItem(key);
        if (value === null) return null;
        const envelope = JSON.parse(value) as StorageValue<U> | null;
        if (!envelope || typeof envelope !== 'object' || envelope.state == null ||
            (envelope.version !== undefined && (!Number.isSafeInteger(envelope.version) ||
              envelope.version < 0 || envelope.version > (options.version ?? 0)))) {
          throw new Error('Invalid or unsupported saved library format.');
        }
        return envelope;
      },
      setItem: (key, value) => {
        if (active) { pending = { key, value }; return; }
        // Only native version migration reaches this path; retain existing migration behavior.
        const serialized = JSON.stringify({ ...value, state: sanitize(value.state) });
        const disk = desktopDisk();
        if (disk && serialized.length > LOCAL_STORAGE_MIRROR_LIMIT) {
          desktopEnvelope = serialized;
          try { backend().removeItem(key); backend().setItem(sourceKey, 'disk'); } catch { /* ignore */ }
          diskWriteQueue = diskWriteQueue.then(() => disk.write(serialized).then(() => {})).catch(() => {});
          return;
        }
        try { backend().setItem(key, serialized); }
        catch { throw new PersistenceFailure(); }
      },
      removeItem: key => {
        desktopEnvelope = undefined;
        const disk = desktopDisk();
        if (disk) {
          try { backend().removeItem(sourceKey); } catch { /* ignore */ }
          diskWriteQueue = diskWriteQueue.then(() => disk.remove().then(() => {})).catch(() => {});
        }
        backend().removeItem(key);
      }
    };

    // Native persist captures this setter for its public setState override.
    api.setState = stage;
    const initialized = persist<T, [], [], U>((persistSet, persistGet, persistApi) => {
      const transactionalSet: typeof persistSet = (partial, replace) => transaction(() => {
        if (replace) persistSet(partial as T, true);
        else persistSet(partial as T | Partial<T> | ((state: T) => T | Partial<T>));
      });
      const state = initializer(transactionalSet, persistGet, persistApi);
      return Object.fromEntries(Object.entries(state).map(([key, value]) => [key,
        typeof value === 'function' && key !== 'retryStorage'
          ? (...args: unknown[]) => transaction(() => value(...args), key)
          : value
      ])) as T;
    }, {
      ...options, storage,
      onRehydrateStorage: state => {
        const existing = options.onRehydrateStorage?.(state);
        return (loaded, error) => {
          needsReload = !!error;
          feedback(error ? LOAD_ERROR : null);
          existing?.(loaded, error);
        };
      }
    })(stage, read, api);
    const persistedSet = api.setState;
    api.setState = ((partial, replace) => transaction(() => {
      if (replace) return persistedSet(partial as T, true);
      return persistedSet(partial as T | Partial<T> | ((state: T) => T | Partial<T>));
    })) as typeof api.setState;
    initializing = false;
    desktopHydrators.push(async () => {
      const disk = desktopDisk();
      if (!disk) return;
      let localRaw: string | null = null;
      let sourceFlag: string | null = null;
      try {
        localRaw = backend().getItem(options.name);
        sourceFlag = backend().getItem(sourceKey);
      } catch { /* ignore */ }
      try {
        const res = await disk.read();
        if (res?.error) return;
        const diskRaw = res?.value ?? null;
        if (diskRaw && (sourceFlag === 'disk' || localRaw === null)) {
          desktopEnvelope = diskRaw;
          const persistApi = (api as unknown as { persist?: { rehydrate: () => unknown } }).persist;
          await persistApi?.rehydrate();
        } else if (!diskRaw && localRaw) {
          diskWriteQueue = diskWriteQueue.then(() => disk.write(localRaw!).then(() => {})).catch(() => {});
        }
      } catch { /* Keep localStorage state if disk read fails. */ }
    });
    return { ...initialized, persistenceError: initialError, storageNeedsReload: needsReload };
  };
}
