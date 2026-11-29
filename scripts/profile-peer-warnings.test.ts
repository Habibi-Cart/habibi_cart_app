import test from 'node:test';
import assert from 'node:assert/strict';
import type { Profile } from '../src/types';
import { createProfilePeerWarnings } from '../src/utils/profilePeerWarnings';
import { assessPreview, draftCommitWarnings } from '../src/utils/profileWorkflow';
import { benchmarkProfiles } from './performance-fixture.mjs';

function previous(draft: Profile, profiles: Profile[], groupId: string) {
  return [...(draftCommitWarnings([draft], profiles, groupId)[draft.id] ?? []),
    ...(draft.uniqueFields?.includes('address') ? assessPreview([draft], profiles, groupId).exact.filter(m => m.field === 'address').map(m => `Shipping address already used in this group (${m.profileIds.filter(id => id !== draft.id).map(id => profiles.find(p => p.id === id)?.profileName ?? id).join(', ')}).`) : [])];
}
for (const count of [10, 320, 1000]) test(`indexed editor warnings match saved-library checks (${count} profiles)`, () => {
  const profiles = benchmarkProfiles(count) as Profile[], original = profiles[0];
  const modified = profiles.map((p, i) => ({ ...p, email: i % 3 ? original.email : p.email, shippingAddress1: i % 4 ? original.shippingAddress1 : p.shippingAddress1, ...(i % 7 === 0 && i ? { status: 'incomplete' as const } : {}), ...(i % 11 === 0 && i ? { groupId: 'other' } : {}) }));
  const snapshot = structuredClone(modified);
  const lookup = createProfilePeerWarnings(modified, original.groupId, original.id);
  for (const changes of [{}, { email: 'unused@example.invalid', shippingFirstName: 'Other' }, { email: '  ' + original.email.toUpperCase() + '  ' }, { shippingCity: '' }, { shippingAddress1: original.shippingAddress1.toUpperCase() }, { shippingName: 'Custom Display', shippingFirstName: '', shippingLastName: '' }, { status: 'incomplete' as const }]) {
    const draft: Profile = { ...original, uniqueFields: ['address'], ...changes };
    assert.deepEqual(lookup(draft), previous(draft, modified, original.groupId));
  }
  assert.deepEqual(modified, snapshot);
});
test('switching destination groups and replacing edited peers rebuilds only read-only warning data', () => {
  const profiles = benchmarkProfiles(4) as Profile[], draft = { ...profiles[0], uniqueFields: ['address'] as Profile['uniqueFields'] };
  const other = { ...profiles[1], groupId: 'other', email: draft.email, shippingAddress1: draft.shippingAddress1 };
  const lookup = createProfilePeerWarnings([...profiles, other], 'other', draft.id);
  assert.deepEqual(lookup(draft), previous(draft, [...profiles, other], 'other'));
  const changed = [...profiles, { ...other, email: 'changed@example.invalid', shippingFirstName: 'Other', shippingAddress1: '456 Other Street' }];
  assert.deepEqual(createProfilePeerWarnings(changed, 'other', draft.id)(draft), []);
  assert.ok(lookup(draft).length, 'The old index is an immutable snapshot until its library dependency changes.');
});
test('address repetition is reported only when requested and the draft is Complete', () => {
  const profiles = benchmarkProfiles(2) as Profile[];
  profiles[1] = { ...profiles[1], shippingAddress1: profiles[0].shippingAddress1 };
  const lookup = createProfilePeerWarnings(profiles, profiles[0].groupId, profiles[0].id);
  assert.ok(!lookup({ ...profiles[0], uniqueFields: [] }).some(message => message.startsWith('Shipping address')));
  assert.ok(lookup({ ...profiles[0], uniqueFields: ['address'] }).some(message => message.startsWith('Shipping address')));
  assert.ok(!lookup({ ...profiles[0], uniqueFields: ['address'], status: 'incomplete' }).some(message => message.startsWith('Shipping address')));
});
