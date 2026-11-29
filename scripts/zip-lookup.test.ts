import test from 'node:test';
import assert from 'node:assert/strict';
import * as zipLookup from '../src/data/zipLookup';
import { fiveDigitZip, lookupZipLocation } from '../src/data/zipLookup';

test('fiveDigitZip accepts 5-digit and ZIP+4, rejects everything else', () => {
  assert.equal(fiveDigitZip('07470'), '07470');
  assert.equal(fiveDigitZip(' 07470-1234 '), '07470');
  assert.equal(fiveDigitZip('7470'), null);
  assert.equal(fiveDigitZip('abcde'), null);
  assert.equal(fiveDigitZip('123456'), null);
});

test('lookupZipLocation resolves known US ZIPs to city and state', async () => {
  assert.deepEqual(await lookupZipLocation('07470'), { city: 'Wayne', state: 'NJ' });
  assert.deepEqual(await lookupZipLocation('10001'), { city: 'New York', state: 'NY' });
  assert.deepEqual(await lookupZipLocation('90210'), { city: 'Beverly Hills', state: 'CA' });
  // ZIP+4 input resolves on its 5-digit prefix.
  assert.deepEqual(await lookupZipLocation('60601-1234'), { city: 'Chicago', state: 'IL' });
});

test('lookupZipLocation returns null for unknown or malformed input', async () => {
  assert.equal(await lookupZipLocation('00000'), null);
  assert.equal(await lookupZipLocation('abcde'), null);
  assert.equal(await lookupZipLocation(''), null);
});


const reverse = (city: string, state: string): Promise<string[]> => {
  assert.equal(typeof zipLookup.lookupCityZips, 'function', 'offline city/state reverse lookup must be available');
  return zipLookup.lookupCityZips(city, state);
};

test('Wayne has two bundled primary-locality ZIPs; never collapse it to one', async () => {
  assert.deepEqual(await reverse('Wayne', 'NJ'), ['07470', '07474']);
  for (const zip of await reverse('Wayne', 'NJ')) assert.deepEqual(await lookupZipLocation(zip), { city: 'Wayne', state: 'NJ' });
});

test('single-match fixtures preserve leading zeros as strings', async () => {
  assert.deepEqual(await reverse('Hoboken', 'NJ'), ['07030']);
  assert.deepEqual(await reverse('Glen Rock', 'NJ'), ['07452']);
  assert.deepEqual(await reverse('Ho Ho Kus', 'NJ'), ['07423']);
});

test('multi-ZIP city results are deterministic, string-sorted and constrained to the requested primary locality', async () => {
  const zips = await reverse('New York', 'NY');
  assert.ok(zips.length > 1); assert.equal(zips[0], '10001');
  assert.deepEqual(zips, [...zips].sort()); assert.equal(new Set(zips).size, zips.length);
  for (const zip of zips) { assert.match(zip, /^\d{5}$/); assert.deepEqual(await lookupZipLocation(zip), { city: 'New York', state: 'NY' }); }
});

test('reverse matching normalizes case and whitespace without inventing postal aliases', async () => {
  assert.deepEqual(await reverse('  glen   ROCK ', ' nj '), ['07452']);
  assert.deepEqual(await reverse('NYC', 'NY'), []);
  assert.deepEqual(await reverse('Glen Rock', 'NY'), []);
});

test('unknown or unfinished localities return no invented ZIPs', async () => {
  for (const [city, state] of [['', 'NJ'], ['Wayne', ''], ['Fictional Unknown City', 'NJ'], ['Wayne', 'XX']]) assert.deepEqual(await reverse(city, state), []);
});

test('reverse lookup callers cannot mutate the cached index', async () => {
  const first = await reverse('Wayne', 'NJ'); first.pop(); first.push('00000');
  assert.deepEqual(await reverse('Wayne', 'NJ'), ['07470', '07474']);
});


// Phase 2B.2: neutral offline defaults with explicit automatic/manual ownership.
test('offline default uses the lowest five-digit string without losing leading zeros', async () => {
  const { defaultLocalityZip } = await import('../src/utils/shippingZipAutofill');
  assert.equal(defaultLocalityZip(['07474', '07470']), '07470');
  assert.equal(defaultLocalityZip(await reverse('Hoboken', 'NJ')), '07030');
  assert.equal(defaultLocalityZip(await reverse('New York', 'NY')), '10001');
  assert.equal(defaultLocalityZip([]), undefined);
});
for (const [name, zip, ownership, matches, expected] of [
  ['blank untouched', '', { kind: 'untouched' }, ['07470','07474'], '07470'],
  ['manual ZIP', '07474', { kind: 'manual' }, ['07030'], undefined],
  ['preexisting ZIP without ownership', '07474', { kind: 'untouched' }, ['07030'], undefined],
  ['automatic ZIP after locality change', '07470', { kind: 'automatic', zip: '07470' }, ['07030'], '07030'],
  ['manual edit equal to former default', '07470', { kind: 'manual' }, ['07030'], undefined],
  ['manual ZIP+4', '07470-0123', { kind: 'manual' }, ['07030'], undefined],
  ['cleared manual ZIP', '', { kind: 'manual' }, ['07030'], undefined],
  ['external edit to automatic ZIP', '07474', { kind: 'automatic', zip: '07470' }, ['07030'], undefined],
  ['unknown locality clears only automatic ZIP', '07470', { kind: 'automatic', zip: '07470' }, [], ''],
  ['unknown locality preserves manual ZIP', '07474', { kind: 'manual' }, [], undefined]
] as const) test(`ZIP suggestion ownership: ${name}`, async () => {
  const { nextSuggestedZip } = await import('../src/utils/shippingZipAutofill');
  const value = { city: 'Hoboken', state: 'NJ', country: 'US', zip };
  const before = structuredClone(value);
  assert.equal(nextSuggestedZip(value, ownership, matches), expected); assert.deepEqual(value, before);
});
test('non-US and unfinished locality do not receive a US default', async () => {
  const { nextSuggestedZip } = await import('../src/utils/shippingZipAutofill');
  for (const value of [{ city: 'Wayne', state: 'NJ', country: 'CA', zip: '' }, { city: '', state: 'NJ', country: 'US', zip: '' }]) assert.equal(nextSuggestedZip(value, { kind: 'untouched' }, ['07470']), undefined);
});
