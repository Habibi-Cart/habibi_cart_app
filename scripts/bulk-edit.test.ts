import test from 'node:test';
import assert from 'node:assert/strict';
import { bulkEditChanges, bulkEditSummary, bulkEditUpdates, bulkRenameName, describeBulkPlan, emptyBulkEditForm, planBulkEdit } from '../src/utils/bulkEdit';
import { seededRandom } from '../src/utils/generationInputs';
import type { Profile } from '../src/types';

const base: Profile = {
  id: 'a', profileName: 'Home1', groupId: 'g', onlyOneCheckout: true, email: 'casey.tester@gmail.com',
  shippingFirstName: 'Daniel', shippingLastName: 'Tester', shippingName: 'Daniel Tester', shippingPhone: '(201) 555-0142',
  shippingAddress1: '24 Fisk Road', shippingAddress2: '', shippingCity: 'Albany', shippingState: 'NY', shippingZip: '12207', shippingCountry: 'US',
  billingSameAsShipping: true, billingFirstName: 'Daniel', billingLastName: 'Tester', billingName: 'Daniel Tester', billingPhone: '2015550142',
  // Wizard and imported profiles lock their address against automatic duplicate fixes.
  lockedFields: ['email', 'phone', 'address'], createdAt: '', updatedAt: ''
};
const p = (id: string, changes: Partial<Profile> = {}): Profile => ({ ...base, id, profileName: `Home-${id}`, ...changes });

test('an empty bulk edit form changes nothing', () => {
  assert.deepEqual(bulkEditChanges(emptyBulkEditForm()), {});
  assert.equal(bulkEditUpdates(emptyBulkEditForm()), null);
  assert.deepEqual(bulkEditSummary(emptyBulkEditForm()), []);
});

test('filled fields apply, blanks are kept, and states and countries are uppercased', () => {
  const form = { ...emptyBulkEditForm(), shippingCity: ' Albany ', shippingState: 'ny', shippingCountry: 'us', clearAddress2: true, shippingAddress2: 'ignored', onlyOneCheckout: 'no' as const };
  assert.deepEqual(bulkEditChanges(form), { shippingAddress2: '', shippingCity: 'Albany', shippingState: 'NY', shippingCountry: 'US', onlyOneCheckout: false });
  const billing = { ...emptyBulkEditForm(), billing: 'set' as const, billingValues: { billingCity: 'Troy', billingState: 'ny', billingZip: ' ' } };
  assert.deepEqual(bulkEditChanges(billing), { billingSameAsShipping: false, billingCity: 'Troy', billingState: 'NY' });
  assert.deepEqual(bulkEditChanges({ ...emptyBulkEditForm(), billing: 'shipping' }), { billingSameAsShipping: true });
});

test('numbered renaming uses the prefix, start and padding', () => {
  const rename = { mode: 'numbered' as const, prefix: 'Nike-', start: 9, padding: 3 };
  assert.equal(bulkRenameName(rename, 0), 'Nike-009');
  assert.equal(bulkRenameName({ ...rename, padding: 0 }, 2), 'Nike-11');
  const updates = bulkEditUpdates({ ...emptyBulkEditForm(), rename })!;
  assert.deepEqual(updates({} as Profile, 1), { profileName: 'Nike-010', matchProfileNameToEmail: false, matchProfileNameToFullName: false });
  assert.equal(bulkEditUpdates({ ...emptyBulkEditForm(), rename: { ...rename, prefix: '  ' } }), null);
  assert.deepEqual(bulkEditSummary({ ...emptyBulkEditForm(), rename, shippingZip: '12207' }), ['profile names', 'ZIP']);
});

test('naming after email or full name follows that value and numbers clashes in the group', () => {
  const targets = [p('a', { shippingFirstName: 'Ann', shippingLastName: 'Lee' }), p('b', { shippingFirstName: 'Ann', shippingLastName: 'Lee', email: 'b@example.com' })];
  const library = [...targets, p('x', { profileName: 'Ann Lee' })];
  const plan = planBulkEdit({ ...emptyBulkEditForm(), rename: { mode: 'fullName', prefix: '', start: 1, padding: 0 } }, [], targets, library);
  assert.deepEqual([...plan.updates.values()].map(x => [x.profileName, x.matchProfileNameToFullName]), [['Ann Lee 2', false], ['Ann Lee 3', false]]);
  const byEmail = planBulkEdit({ ...emptyBulkEditForm(), rename: { mode: 'email', prefix: '', start: 1, padding: 0 } }, [], targets, targets);
  assert.deepEqual([...byEmail.updates.values()].map(x => [x.profileName, x.matchProfileNameToEmail]), [['casey.tester@gmail.com', true], ['b@example.com', true]]);
  assert.equal(byEmail.renamedWithSuffix, 0);
});

test('jig tools change locked addresses, Gmail emails and phones, and report what they skipped', () => {
  const targets = [p('a'), p('b', { email: 'someone@yahoo.com', shippingPhone: '' })];
  const plan = planBulkEdit(emptyBulkEditForm(), ['address', 'email', 'phone', 'name'], targets, targets, 'family', seededRandom(3));
  const [a, b] = [plan.updates.get('a')!, plan.updates.get('b')!];
  assert.notEqual(`${a.shippingAddress1}|${a.shippingAddress2}`, `${base.shippingAddress1}|${base.shippingAddress2}`, 'locked address was jigged');
  assert.notEqual(`${a.shippingAddress1}|${a.shippingAddress2}`, `${b.shippingAddress1}|${b.shippingAddress2}`, 'each profile gets its own variation');
  assert.notEqual(a.email, base.email);
  assert.equal(a.email.replace(/\./g, '').split('+')[0].split('@')[0], 'caseytester');
  assert.equal(b.email, 'someone@yahoo.com');
  assert.match(a.shippingPhone, /^\(201\) \d{3}-\d{4}$/);
  assert.notEqual(a.shippingPhone, base.shippingPhone);
  assert.notEqual(a.shippingFirstName, 'Daniel');
  assert.deepEqual(a.lockedFields, base.lockedFields);
  const report = Object.fromEntries(plan.report.map(r => [r.jig, r]));
  assert.equal(report.email.changed, 1); assert.equal(report.email.reason, 'not a Gmail address');
  assert.equal(report.phone.changed, 1); assert.equal(report.phone.skipped, 1);
  assert.equal(report.address.changed, 1);
  assert.match(describeBulkPlan(plan, 2), /addresses jigged 1\/2.*/);
});
