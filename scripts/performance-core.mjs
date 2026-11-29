import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { createHash } from 'node:crypto';
import os from 'node:os';
import { benchmarkProfiles, benchmarkGroup, benchmarkCard } from './performance-fixture.mjs';
const memory = new Map(); let writes = 0;
const storage = { getItem: key => memory.get(key) ?? null, setItem: (key, value) => { writes++; memory.set(key, value); }, removeItem: key => memory.delete(key) };
Object.assign(globalThis, { localStorage: storage, window: { localStorage: storage } });
const { useProfileStore: store } = await import('../src/store/useProfileStore.ts');
const label = process.argv[2] || 'baseline';
const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const rows = [];
function setup(profiles) { store.setState({ profiles: structuredClone(profiles), cards: [benchmarkCard], groups: [benchmarkGroup], savedAddresses: [], savedLists: [], history: [], preview: null, persistenceError: null, selectedProfileIds: [], toastMessage: null }); }
function instrument(operation) {
  const native = JSON.stringify; let count = 0, ms = 0, characters = 0; const oldWrites = writes;
  JSON.stringify = function(...args) { const start = performance.now(); const result = native.apply(this, args); ms += performance.now() - start; count++; characters += result?.length || 0; return result; };
  const start = performance.now(); try { operation(); } finally { JSON.stringify = native; }
  return { ms: performance.now() - start, serializationMs: ms, serializations: count, characters, writes: writes - oldWrites };
}
for (const quantity of [10, 100, 500, 1000]) {
  const profiles = benchmarkProfiles(quantity), ids = profiles.map(p => p.id); const samples = [];
  for (let iteration = 0; iteration < 4; iteration++) {
    setup(profiles);
    const ui = instrument(() => { store.getState().toggleSelectProfile(ids[0]); store.getState().setSearchQuery('fictional'); store.getState().setSearchQuery(''); });
    const preparation = instrument(() => store.getState().stagePreview(store.getState().profiles, benchmarkGroup.id, 'edit', false));
    const commit = instrument(() => assert.equal(store.getState().commitPreview(store.getState().preview.profiles, benchmarkGroup.id), undefined));
    const output = store.getState().profiles.map(({ updatedAt, ...p }) => p).sort((a, b) => a.id.localeCompare(b.id));
    const digest = createHash('sha256').update(JSON.stringify(output)).digest('hex');
    setup(profiles);
    const bulk = instrument(() => assert.equal(store.getState().bulkUpdateProfiles(ids, { shippingFirstName: 'Michael' }), undefined));
    if (iteration) samples.push({ ui, preparation, commit, bulk, digest });
  }
  global.gc?.();
  const measurement = { quantity, samples, medians: Object.fromEntries(['ui', 'preparation', 'commit', 'bulk'].map(key => [key, Object.fromEntries(['ms', 'serializationMs', 'serializations', 'characters', 'writes'].map(metric => [metric, median(samples.map(s => s[key][metric]))]))])), heapMiB: process.memoryUsage().heapUsed / 1048576, rssMiB: process.memoryUsage().rss / 1048576, serializedKiB: memory.get('profileforge_storage').length / 1024 };
  assert.ok(samples.every(s => s.digest === samples[0].digest)); rows.push(measurement);
  console.log(JSON.stringify({ quantity, ...measurement.medians, heapMiB: measurement.heapMiB }));
}
await writeFile(`${process.env.HABIBI_BENCHMARK_PREFIX || 'PHASE_1N'}_CORE_${label.toUpperCase()}.json`, JSON.stringify({ label, environment: { node: process.version, cpu: os.cpus()[0].model, logicalCPUs: os.cpus().length, totalMemoryGiB: os.totalmem() / 1073741824 }, repetitions: 'one warmup, median of three measured trials', rows }, null, 2));
