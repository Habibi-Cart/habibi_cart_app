import test from 'node:test';
import assert from 'node:assert/strict';
import { APP_SIZE_KEY, APP_SIZES, applyAppSize, isAppSize, readAppSize } from '../src/utils/appSize';
import { appLayoutBasis, isAppViewport } from '../src/utils/appLayout';

const memory = new Map<string, string>();
const writes: string[] = [], requests: string[] = [];
let blockedRead = false, blockedWrite = false;
let response: (size: string) => Promise<{ value?: number; error?: string }> = async size => ({ value: APP_SIZES.find(option => option.value === size)!.factor });
const storage = {
  getItem(key: string) { if (blockedRead) throw new Error('Fictional read failure'); return memory.get(key) ?? null; },
  setItem(key: string, value: string) { if (blockedWrite) throw new Error('Fictional write failure'); memory.set(key, value); writes.push(key); },
};
const desktopApp = { setAppSize: async (size: string) => { requests.push(size); return response(size); } };
Object.assign(globalThis, { localStorage: storage, window: { desktopApp } });
const { useAppAppearance: store, initializeAppSize } = await import('../src/store/useAppAppearance');
function reset() {
  blockedRead = false; blockedWrite = false; memory.clear(); writes.length = 0; requests.length = 0;
  Object.assign(globalThis, { window: { desktopApp } });
  response = async size => ({ value: APP_SIZES.find(option => option.value === size)!.factor });
  store.setState({ size: 'default', retrySize: 'default', changing: false, error: '' });
  memory.set('profile-library', 'synthetic library remains unchanged');
}

test('legacy profile density follows the physical window at all three app sizes', () => {
  for (const { factor } of APP_SIZES) {
    for (const [width, height, expectedWidth, short] of [[1400, 900, 'medium', 'false'], [1024, 700, 'narrow', 'true'], [1800, 1000, 'wide', 'false'], [1120, 810, 'narrow', 'true'], [1401, 811, 'wide', 'false']] as const) {
      assert.deepEqual(appLayoutBasis(Math.round(width / factor), Math.round(height / factor), factor), { width: expectedWidth, short });
    }
  }
});

test('native dimensions prevent zoom rounding from switching layout at a breakpoint', () => {
  for (const [cssWidth, factor] of [[1556, 0.9], [1401, 1], [1218, 1.15]]) {
    assert.deepEqual(appLayoutBasis(cssWidth, 900 / factor, factor, { width: 1400, height: 900 }), { width: 'medium', short: 'false' });
    assert.deepEqual(appLayoutBasis(cssWidth, 810 / factor, factor, { width: 1401, height: 810 }), { width: 'wide', short: 'true' });
  }
  for (const value of [null, {}, { width: Infinity, height: 900 }, { width: 0, height: 900 }, { width: 1400, height: '900' }]) assert.equal(isAppViewport(value), false);
  assert.equal(isAppViewport({ width: 1400, height: 900 }), true);
});

test('only the three named sizes are accepted; corrupt or missing preferences default safely', () => {
  reset();
  for (const value of [null, {}, '__proto__', '100%', 'small', 1, ['compact']]) assert.equal(isAppSize(value), false);
  for (const size of APP_SIZES) { assert.equal(isAppSize(size.value), true); memory.set(APP_SIZE_KEY, size.value); assert.equal(readAppSize(), size.value); }
  for (const value of ['', 'COMPACT', '2', '"comfortable"']) { memory.set(APP_SIZE_KEY, value); assert.equal(readAppSize(), 'default'); }
  memory.delete(APP_SIZE_KEY); assert.equal(readAppSize(), 'default'); blockedRead = true; assert.equal(readAppSize(), 'default');
});

test('changing size applies and remembers the preset without writing profile data', async () => {
  reset();
  for (const { value } of APP_SIZES) {
    await store.getState().setSize(value);
    assert.equal(store.getState().size, value); assert.equal(memory.get(APP_SIZE_KEY), value);
    assert.equal(store.getState().changing, false); assert.equal(store.getState().error, '');
  }
  assert.deepEqual(requests, ['compact', 'default', 'comfortable']);
  assert.deepEqual(writes, [APP_SIZE_KEY, APP_SIZE_KEY, APP_SIZE_KEY]);
  assert.equal(memory.get('profile-library'), 'synthetic library remains unchanged');
});

test('native failure retains the last working size and preference; retry targets the requested size', async () => {
  reset(); await store.getState().setSize('compact');
  response = async () => ({ error: 'Could not change the app size. Try again.' });
  await store.getState().setSize('comfortable');
  assert.equal(store.getState().size, 'compact'); assert.equal(memory.get(APP_SIZE_KEY), 'compact');
  assert.equal(store.getState().retrySize, 'comfortable'); assert.match(store.getState().error, /Could not change/);
  response = async () => ({ value: 1.15 });
  await store.getState().setSize(store.getState().retrySize);
  assert.equal(store.getState().size, 'comfortable'); assert.equal(store.getState().error, '');
});

test('save failure keeps the applied session size, reports it and can be retried', async () => {
  reset(); blockedWrite = true;
  await store.getState().setSize('comfortable');
  assert.equal(store.getState().size, 'comfortable'); assert.equal(memory.has(APP_SIZE_KEY), false);
  assert.match(store.getState().error, /changed for this session.*could not be saved/);
  blockedWrite = false; await store.getState().setSize(store.getState().retrySize);
  assert.equal(memory.get(APP_SIZE_KEY), 'comfortable'); assert.equal(store.getState().error, '');
});

test('initial sizing is awaited and does not rewrite the saved preference', async () => {
  reset(); store.setState({ size: 'comfortable', retrySize: 'comfortable' }); memory.set(APP_SIZE_KEY, 'comfortable');
  await initializeAppSize();
  assert.deepEqual(requests, ['comfortable']); assert.deepEqual(writes, []); assert.equal(store.getState().size, 'comfortable');
});

test('failed startup sizing recovers to Default and retains the saved choice for retry', async () => {
  reset(); store.setState({ size: 'comfortable', retrySize: 'comfortable' }); memory.set(APP_SIZE_KEY, 'comfortable');
  response = async size => size === 'comfortable' ? { error: 'Synthetic size failure' } : { value: 1 };
  await initializeAppSize();
  assert.equal(store.getState().size, 'default'); assert.equal(store.getState().retrySize, 'comfortable');
  assert.equal(memory.get(APP_SIZE_KEY), 'comfortable'); assert.deepEqual(requests, ['comfortable', 'default']);
  assert.match(store.getState().error, /restore your saved app size/);
});

test('browser preview remains usable at Default without the desktop sizing API', async () => {
  reset(); Object.assign(globalThis, { window: {} }); store.setState({ size: 'comfortable' });
  await initializeAppSize(); assert.equal(store.getState().size, 'default');
  await assert.rejects(applyAppSize('comfortable'), /available in the desktop app/);
  assert.deepEqual(writes, []);
});

test('incorrect native acknowledgments cannot persist a size that was not applied', async () => {
  reset(); response = async () => ({ value: 9 });
  await store.getState().setSize('comfortable');
  assert.equal(store.getState().size, 'default'); assert.equal(memory.has(APP_SIZE_KEY), false);
  assert.match(store.getState().error, /Could not change/);
});

test('a pending size change cannot overlap another apply or save', async () => {
  reset(); let finish!: (value: { value: number }) => void;
  response = () => new Promise(resolve => { finish = resolve; });
  const first = store.getState().setSize('compact');
  assert.equal(store.getState().changing, true);
  await store.getState().setSize('comfortable'); assert.deepEqual(requests, ['compact']);
  finish({ value: 0.9 }); await first;
  assert.equal(store.getState().size, 'compact'); assert.equal(memory.get(APP_SIZE_KEY), 'compact');
  assert.equal(store.getState().changing, false);
});
