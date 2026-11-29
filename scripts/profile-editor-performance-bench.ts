import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import type { Profile } from '../src/types';
import { benchmarkProfiles } from './performance-fixture.mjs';
import { createProfilePeerWarnings } from '../src/utils/profilePeerWarnings';
import { assessPreview, draftCommitWarnings } from '../src/utils/profileWorkflow';

const median = (samples: number[]) => [...samples].sort((a, b) => a - b)[Math.floor(samples.length / 2)];
const results = [];
for (const quantity of [320, 1000]) {
  const profiles = benchmarkProfiles(quantity) as Profile[];
  const draft = { ...profiles[0], uniqueFields: ['address'] as Profile['uniqueFields'] };
  const old = () => [...(draftCommitWarnings([draft], profiles, draft.groupId)[draft.id] ?? []), ...assessPreview([draft], profiles, draft.groupId).exact.filter(m => m.field === 'address').map(m => `Shipping address already used in this group (${m.profileIds.filter(id => id !== draft.id).map(id => profiles.find(p => p.id === id)?.profileName ?? id).join(', ')}).`)];
  const buildStart = performance.now(), indexed = createProfilePeerWarnings(profiles, draft.groupId, draft.id), indexBuildMs = performance.now() - buildStart;
  assert.deepEqual(indexed(draft), old());
  const before: number[] = [], after: number[] = [];
  for (let i = 0; i < 20; i++) { const start = performance.now(); old(); before.push(performance.now() - start); }
  for (let i = 0; i < 20; i++) { const start = performance.now(); indexed({ ...draft, profileName: 'Draft ' + i }); after.push(performance.now() - start); }
  results.push({ quantity, indexBuildMs, beforeMedianMs: median(before), afterMedianMs: median(after), warningChecks: 20 });
}
console.log(JSON.stringify(results, null, 2));
