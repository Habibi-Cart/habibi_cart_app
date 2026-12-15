import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_CREATION_SLOTS,
  allocateFreeSlotIndex,
  buildSlotViewModels,
  collectActiveProxies,
  countActionRequiredSlots,
  countFreeSlots,
  countOccupiedSlots,
  slotIndexForTask,
  type ActiveSlotEntry,
  type RetryingSlotEntry
} from '../src/utils/creationSlotScheduler';
import {
  applySecretRecordToItem,
  creatorSecretKey,
  flushCreatorSecretWritesForTests,
  loadAllCreatorSecrets,
  persistCreatorSecretsForPrefix,
  resetCreatorSecretsCacheForTests,
  stripSecretFieldsForStorage,
  type CreatorSecretsBridge
} from '../src/utils/creatorSecrets';
import type { CreatorSecretRecord } from '../src/types/desktop';

test('2-slot scheduler allocates distinct slots, tracks retries in-place, and reuses freed slots', () => {
  const active: Record<string, ActiveSlotEntry> = {};
  const retrying: Record<string, RetryingSlotEntry> = {};

  assert.equal(MAX_CREATION_SLOTS, 2);
  assert.equal(countFreeSlots(active, retrying), 2);

  const slotA = allocateFreeSlotIndex(active, retrying);
  assert.equal(slotA, 0);
  active.t1 = { taskId: 't1', slotIndex: slotA!, startedAt: 1000, proxy: '198.51.100.1:8000:u:p' };

  const slotB = allocateFreeSlotIndex(active, retrying);
  assert.equal(slotB, 1);
  active.t2 = { taskId: 't2', slotIndex: slotB!, startedAt: 1001, proxy: '198.51.100.2:8000:u:p' };

  // Both slots full
  assert.equal(countOccupiedSlots(active, retrying), 2);
  assert.equal(countFreeSlots(active, retrying), 0);
  assert.equal(allocateFreeSlotIndex(active, retrying), null);

  // Moving t1 into retry keeps slot 0 reserved so a 3rd task cannot steal it
  delete active.t1;
  retrying.t1 = { taskId: 't1', slotIndex: 0, attempt: 2, retryAt: 5000, proxy: '198.51.100.3:8000:u:p' };
  assert.equal(countFreeSlots(active, retrying), 0);
  assert.equal(slotIndexForTask('t1', active, retrying), 0);
  assert.equal(slotIndexForTask('t2', active, retrying), 1);

  // Completing/stopping t1 frees slot 0 while slot 1 stays untouched
  delete retrying.t1;
  assert.equal(countFreeSlots(active, retrying), 1);
  assert.equal(allocateFreeSlotIndex(active, retrying), 0);
  assert.equal(allocateFreeSlotIndex(active, retrying, 1), 0, 'occupied preferred slot falls back to free slot');
});

test('collectActiveProxies excludes self and includes both live and retrying peer slots', () => {
  const active: Record<string, ActiveSlotEntry> = {
    t1: { taskId: 't1', slotIndex: 0, startedAt: 1, proxy: ' 198.51.100.10:8001:u:p ' }
  };
  const retrying: Record<string, RetryingSlotEntry> = {
    t2: { taskId: 't2', slotIndex: 1, attempt: 2, retryAt: 2, proxy: '198.51.100.11:8002:u:p' }
  };

  assert.deepEqual(
    [...collectActiveProxies(active, retrying)],
    ['198.51.100.10:8001:u:p', '198.51.100.11:8002:u:p']
  );
  assert.deepEqual(
    [...collectActiveProxies(active, retrying, 't1')],
    ['198.51.100.11:8002:u:p']
  );
});

test('buildSlotViewModels projects running, action_required, retrying, and idle states accurately', () => {
  const tasks = [
    { id: 't1', email: 'one@outlook.com' },
    { id: 't2', email: 'two@outlook.com' }
  ];
  const active: Record<string, ActiveSlotEntry> = {
    t1: { taskId: 't1', slotIndex: 0, startedAt: 1 },
    t2: { taskId: 't2', slotIndex: 1, startedAt: 2 }
  };
  const models = buildSlotViewModels({
    allTasks: tasks,
    activeSlots: active,
    retryingTasks: {},
    taskStatusStages: { t1: 'captcha_manual', t2: 'code_wait' },
    taskStatusMessages: { t1: 'Action needed · Solve CAPTCHA', t2: 'Waiting for code' }
  });

  assert.equal(models.length, 2);
  assert.equal(models[0].label, 'Slot 1');
  assert.equal(models[0].state, 'action_required');
  assert.equal(models[1].label, 'Slot 2');
  assert.equal(models[1].state, 'running');
  assert.equal(countActionRequiredSlots(models), 1);

  const idleModels = buildSlotViewModels({
    allTasks: tasks,
    activeSlots: { t2: active.t2 },
    retryingTasks: {},
    taskStatusStages: { t2: 'code_wait' },
    taskStatusMessages: { t2: 'Waiting for code' }
  });
  assert.equal(idleModels[0].state, 'idle');
  assert.equal(idleModels[0].task, null);
  assert.equal(idleModels[1].state, 'running');
  assert.equal(countActionRequiredSlots(idleModels), 0);
});

test('creatorSecrets strips plaintext secrets for storage, hydrates cleanly, and prunes deleted records after hydration', async () => {
  resetCreatorSecretsCacheForTests();
  const vault: Record<string, CreatorSecretRecord> = {
    'account:a1': { password: 'EncryptedPassword!1', phone: '5550001111', proxy: '10.0.0.1:8080:u:p' }
  };
  const bridge: CreatorSecretsBridge = {
    loadCreatorSecrets: async () => ({ value: { version: 1, entries: { ...vault } } }),
    saveCreatorSecrets: async input => {
      if (input.upsert) {
        for (const [k, v] of Object.entries(input.upsert)) {
          if (v) vault[k] = v;
        }
      }
      if (input.removeIds) {
        for (const id of input.removeIds) delete vault[id];
      }
      return { value: { count: Object.keys(vault).length } };
    }
  };

  // Stripping removes plaintext password, phone, and proxy from localStorage payloads
  const stripped = stripSecretFieldsForStorage(
    { id: 'a1', email: 'a@test.com', password: 'Secret', phone: '5551234', proxy: '1.2.3.4:80:u:p' },
    true
  );
  assert.equal(stripped.password, '');
  assert.equal(stripped.phone, undefined);
  assert.equal(stripped.proxy, undefined);

  // Saving BEFORE hydration must never delete existing encrypted secrets for stripped items
  persistCreatorSecretsForPrefix('account', [{ id: 'a1', password: '' }], bridge);
  await flushCreatorSecretWritesForTests();
  assert.equal(vault['account:a1']?.password, 'EncryptedPassword!1');

  // Hydration restores encrypted fields onto stripped task objects
  const secrets = await loadAllCreatorSecrets(bridge);
  const hydrated = applySecretRecordToItem(stripped, secrets[creatorSecretKey('account', 'a1')]);
  assert.equal(hydrated.password, 'EncryptedPassword!1');
  assert.equal(hydrated.phone, '5550001111');
  assert.equal(hydrated.proxy, '10.0.0.1:8080:u:p');

  // After hydration, adding a new item persists its secret and deleting a1 prunes a1 from vault
  persistCreatorSecretsForPrefix('account', [{ id: 'a2', password: 'SecondPassword!2' }], bridge);
  await flushCreatorSecretWritesForTests();
  assert.equal(vault['account:a1'], undefined);
  assert.equal(vault['account:a2']?.password, 'SecondPassword!2');
});
