import test from 'node:test';
import assert from 'node:assert/strict';
import { pageWindow } from '../src/utils/pagination';
import { createStore } from 'zustand/vanilla';
import { durablePersist, type PersistenceFeedback } from '../src/store/durablePersist';

for (const quantity of [10, 100, 500, 1000]) test(`display windows keep every record once and retain its order (${quantity})`, () => {
  const rows = Array.from({ length: quantity }, (_, i) => `fictional-${i}`);
  const seen: string[] = [];
  for (let page = 0; page < pageWindow(quantity, 0).pages; page++) {
    const range = pageWindow(quantity, page);
    assert.ok(range.end - range.start <= 50);
    seen.push(...rows.slice(range.start, range.end));
  }
  assert.deepEqual(seen, rows);
  assert.equal(new Set(seen).size, quantity);
});

test('empty, filtered and shrinking collections clamp safely without changing the collection', () => {
  assert.deepEqual(pageWindow(0, 20), { page: 0, pages: 1, start: 0, end: 0, total: 0 });
  assert.equal(pageWindow(1000, -1).page, 0);
  assert.deepEqual(pageWindow(51, 19), { page: 1, pages: 2, start: 50, end: 51, total: 51 });
  assert.equal(pageWindow(10, 19).page, 0);
});

type Model = PersistenceFeedback & { rows: number[]; ui: number; history: number[]; change: () => void; nested: () => void };
function fixture() {
  const memory = new Map<string, string>(); let blocked = false, writes = 0;
  const storage = { getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => { if (blocked) throw new DOMException('Fictional failure', 'QuotaExceededError'); writes++; memory.set(key, value); }, removeItem: (key: string) => memory.delete(key) };
  Object.assign(globalThis, { localStorage: storage, window: { localStorage: storage } });
  const store = createStore<Model>()(durablePersist((set, get) => ({ rows: [0], ui: 0, history: [], persistenceError: null, storageNeedsReload: false, toastMessage: null,
    change: () => set({ rows: [get().rows[0] + 1] }),
    nested: () => { set({ history: [...get().history, get().rows[0]] }); get().change(); get().change(); set({ ui: 7 }); }
  }), { name: 'fictional-performance', version: 2, partialize: state => ({ rows: state.rows }) }));
  return { store, memory, block: (value: boolean) => { blocked = value; }, writes: () => writes };
}

function payloadSerializations(operation: () => void) {
  const native = JSON.stringify; let count = 0;
  JSON.stringify = ((value: unknown, ...args: unknown[]) => {
    if (value && typeof value === 'object' && Object.hasOwn(value, 'rows')) count++;
    return (native as Function)(value, ...args);
  }) as typeof JSON.stringify;
  try { operation(); } finally { JSON.stringify = native; }
  return count;
}

test('transient state and history changes do not serialize or write the library', () => {
  const f = fixture(); f.store.getState().change(); const writes = f.writes();
  assert.equal(payloadSerializations(() => f.store.setState({ ui: 9, history: [1, 2, 3], toastMessage: 'Fictional feedback' })), 0);
  assert.equal(f.writes(), writes);
});

test('nested mutations compare the previous payload with the final payload once and write one unchanged-schema envelope', () => {
  const f = fixture(); f.store.getState().change(); const writes = f.writes();
  assert.equal(payloadSerializations(() => f.store.getState().nested()), 2);
  assert.equal(f.writes() - writes, 1);
  assert.deepEqual(f.store.getState().rows, [3]);
  assert.equal(f.memory.get('fictional-performance'), JSON.stringify({ state: { rows: [3] }, version: 2 }));
});

test('deferred serialization never publishes failed data or phantom history; retry succeeds', () => {
  const f = fixture(); f.store.getState().change(); const before = f.store.getState(), disk = f.memory.get('fictional-performance'); f.block(true);
  assert.throws(() => f.store.getState().nested(), /Unable to save/);
  assert.deepEqual(f.store.getState().rows, before.rows); assert.deepEqual(f.store.getState().history, before.history); assert.equal(f.memory.get('fictional-performance'), disk);
  f.block(false); f.store.getState().nested(); assert.deepEqual(f.store.getState().rows, [3]); assert.deepEqual(f.store.getState().history, [1]);
});

test('JSON-equivalent immutable replacements remain no-ops; rehydration uses the newly loaded data', async () => {
  const f = fixture(); f.store.getState().change(); const writes = f.writes();
  f.store.setState({ rows: [1] }); assert.equal(f.writes(), writes);
  f.memory.set('fictional-performance', JSON.stringify({ state: { rows: [10] }, version: 2 })); await f.store.persist.rehydrate();
  f.store.getState().change(); assert.deepEqual(JSON.parse(f.memory.get('fictional-performance')!).state.rows, [11]);
});
