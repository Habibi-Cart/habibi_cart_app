import test from 'node:test';
import assert from 'node:assert/strict';
import { addressLookup, isPoBoxAddress, type LookupAddress } from '../src/utils/addressLookup';
import { fixtureSource, classificationEvidence } from './zip-classification-fixtures';

const address: LookupAddress = { address1: '1455 Valley Road', address2: 'Apt 100', city: 'Wayne', state: 'NJ', zip: '', country: 'US' };
test('default has no invented classifications, configured street provider or automatic unknown ZIP', async () => {
  const restore = addressLookup.configure();
  try { const r = await addressLookup.locality(address); assert.deepEqual(r.candidates.map(c => [c.zip, c.kind]), [['07470', 'unknown'], ['07474', 'unknown']]); assert.equal(r.automaticZip, undefined); assert.equal((await addressLookup.street(address)).status, 'not_configured'); } finally { restore(); }
});
test('Wayne fixture separates standard and PO Box without a Wayne-only algorithm exception', async () => {
  const restore = addressLookup.configure({ classifications: fixtureSource });
  try { const r = await addressLookup.locality(address); assert.deepEqual(r.primary.map(c => c.zip), ['07470']); assert.deepEqual(r.other.map(c => [c.zip, c.kind]), [['07474', 'po_box']]); assert.equal(r.automaticZip, '07470'); } finally { restore(); }
});
test('PO Box intent retains PO Box ZIPs; street/unit text is never rewritten', async () => {
  const restore = addressLookup.configure({ classifications: fixtureSource });
  try { const input = { ...address, address1: 'PO Box 100' }, copy = structuredClone(input); const r = await addressLookup.locality(input); assert.ok(r.primary.some(c => c.zip === '07474' && c.kind === 'po_box')); assert.deepEqual(input, copy); assert.equal(isPoBoxAddress('123 Box Road'), false); } finally { restore(); }
});
test('multiple standard ZIPs and uncovered candidates cannot become a sole automatic match', async () => {
  const restore = addressLookup.configure({ classifications: fixtureSource });
  try { const r = await addressLookup.locality({ ...address, city: 'New York', state: 'NY' }); assert.equal(r.primary.filter(c => c.kind === 'standard').length, 2); assert.ok(r.primary.some(c => c.kind === 'unknown')); assert.equal(r.automaticZip, undefined); } finally { restore(); }
});
test('one documented standard ZIP keeps leading zero autofill functionality', async () => {
  const restore = addressLookup.configure({ classifications: fixtureSource });
  try { const r = await addressLookup.locality({ ...address, city: 'Hoboken' }); assert.equal(r.automaticZip, '07030'); } finally { restore(); }
});
test('filtering the PO Box fixture does not auto-select the remaining unknown ZIP', async () => {
  const restore = addressLookup.configure({ classifications: { ...fixtureSource, lookup: async () => classificationEvidence.filter(c => c.zip === '07474') } });
  try { const r = await addressLookup.locality(address); assert.equal(r.primary.length, 1); assert.equal(r.primary[0].kind, 'unknown'); assert.equal(r.automaticZip, undefined); } finally { restore(); }
});
test('specialized current ZIPs retain their classes without inventing an ordinary street match', async () => {
  const restore = addressLookup.configure({ classifications: fixtureSource });
  try { for (const [zip, kind] of [['00501', 'unique'], ['09012', 'military']]) { const r = await addressLookup.locality({ ...address, zip }); assert.equal(r.current?.kind, kind); } } finally { restore(); }
});
test('missing evidence, duplicates and malformed source data stay unknown', async () => {
  const restore = addressLookup.configure({ classifications: { label: 'Invalid test source', lookup: async () => [{ zip: '07470', kind: 'standard' }, ...classificationEvidence.filter(c => c.zip === '07474'), ...classificationEvidence.filter(c => c.zip === '07474')] } });
  try { const r = await addressLookup.locality(address); assert.ok(r.candidates.every(c => c.kind === 'unknown')); assert.equal(r.automaticZip, undefined); } finally { restore(); }
});
for (const mode of ['unavailable', 'timeout'] as const) test(`classification ${mode} preserves offline candidates as unknown`, async () => {
  const restore = addressLookup.configure({ timeoutMs: 10, classifications: { label: 'Failing fixture', lookup: mode === 'timeout' ? () => new Promise(() => {}) : async () => { throw Error('Private provider details'); } } });
  try { const r = await addressLookup.locality(address); assert.equal(r.sourceStatus, mode); assert.equal(r.candidates.length, 2); assert.ok(r.candidates.every(c => c.kind === 'unknown')); } finally { restore(); }
});
test('mock street match receives exact complete address and changes none of its fields', async () => {
  let received: LookupAddress | undefined;
  const input = { ...address, zip: '07474-0123' }, before = structuredClone(input);
  const restore = addressLookup.configure({ street: { label: 'Mock street provider - tests only', lookup: async value => { received = value; return { zip: '07470-0007', streetMatched: true, unitMatched: true }; } } });
  try { const r = await addressLookup.street(input); assert.deepEqual(received, before); assert.deepEqual(input, before); assert.deepEqual(r.match, { zip: '07470-0007' }); } finally { restore(); }
});
for (const match of [null, { zip: '07470', streetMatched: false, unitMatched: true }, { zip: '07470', streetMatched: true, unitMatched: false }, { zip: '7470', streetMatched: true, unitMatched: true }]) test(`unreliable mock street result is not marked matched (${JSON.stringify(match)})`, async () => {
  const restore = addressLookup.configure({ street: { label: 'Mock incomplete match', lookup: async () => match } });
  try { const r = await addressLookup.street(address); assert.equal(r.match, null); assert.equal(r.status, 'no_match'); } finally { restore(); }
});
for (const mode of ['unavailable', 'timeout'] as const) test(`mock street provider ${mode} is a safe status, not an address replacement`, async () => {
  const restore = addressLookup.configure({ timeoutMs: 10, street: { label: 'Failing mock', lookup: mode === 'timeout' ? () => new Promise(() => {}) : async () => { throw Error('Secret provider details'); } } });
  try { const r = await addressLookup.street(address); assert.equal(r.status, mode); assert.equal(r.match, null); } finally { restore(); }
});
test('non-US and incomplete inputs do not call a configured street provider', async () => {
  let calls = 0; const restore = addressLookup.configure({ street: { label: 'Mock', lookup: async () => { calls++; return null; } } });
  try { await addressLookup.street({ ...address, country: 'CA' }); await addressLookup.street({ ...address, address1: '' }); assert.equal(calls, 0); } finally { restore(); }
});
test('aborted street lookup cannot later produce an accepted match', async () => {
  const controller = new AbortController(); const restore = addressLookup.configure({ street: { label: 'Delayed mock', lookup: async (_, signal) => { controller.abort(); assert.ok(signal); return { zip: '07470', streetMatched: true, unitMatched: true }; } } });
  try { const r = await addressLookup.street(address, controller.signal); assert.equal(r.status, 'cancelled'); assert.equal(r.match, null); } finally { restore(); }
});

test('street adapters receive only address fields, never unrelated shipping/profile data', async () => {
  let received: LookupAddress | undefined;
  const restore = addressLookup.configure({ street: { label: 'Privacy mock', lookup: async value => { received = value; return null; } } });
  try { await addressLookup.street({ ...address, phone: 'fictional-private-field', billingName: 'Unrelated payer' } as LookupAddress); assert.deepEqual(Object.keys(received!).sort(), Object.keys(address).sort()); } finally { restore(); }
});

test('street-only match with unresolved secondary requirements is rejected even if input has no unit', async () => {
  const restore = addressLookup.configure({ street: { label: 'Mock missing secondary', lookup: async () => ({ zip: '07470', streetMatched: true, unitMatched: false }) } });
  try { const r = await addressLookup.street({ ...address, address2: '' }); assert.equal(r.match, null); assert.equal(r.status, 'no_match'); } finally { restore(); }
});
