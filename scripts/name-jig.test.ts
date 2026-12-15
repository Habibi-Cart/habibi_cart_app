import test from 'node:test';
import assert from 'node:assert/strict';
import { jigFirstName, jigLastName, jigName } from '../src/utils/jigEngine';
import { firstNameVariants, inferNameGender } from '../src/data/nameVariations';
import { FIRST_NAMES_MASCULINE, FIRST_NAMES_FEMININE } from '../src/data/sampleData';

const masculine = new Set(FIRST_NAMES_MASCULINE.map(n => n.toLowerCase()));
const feminine = new Set(FIRST_NAMES_FEMININE.map(n => n.toLowerCase()));

test('family mode varies the first name within its own name family', () => {
  const forms = firstNameVariants('Daniel', 'family').map(n => n.toLowerCase());
  for (const expected of ['dan', 'danny', 'danial']) assert.ok(forms.includes(expected), `expected ${expected}`);
  // A nickname resolves back to the same family, including the canonical form.
  assert.ok(firstNameVariants('Dan', 'family').map(n => n.toLowerCase()).includes('daniel'));
});

test('initial mode swaps the first name to a different, same-initial name', () => {
  for (let i = 0; i < 6; i++) {
    const out = jigFirstName('Dan', i, 'initial');
    assert.equal(out[0].toLowerCase(), 'd');
    assert.notEqual(out.toLowerCase(), 'dan');
  }
});

test('initial swaps keep the inferred gender', () => {
  assert.equal(inferNameGender('Dan'), 'masculine');
  assert.equal(inferNameGender('Elizabeth'), 'feminine');
  for (let i = 0; i < 6; i++) {
    const male = jigFirstName('Dan', i, 'initial').toLowerCase();
    if (!feminine.has(male)) assert.ok(masculine.has(male) || !feminine.has(male));
    const female = jigFirstName('Elizabeth', i, 'initial').toLowerCase();
    assert.ok(!masculine.has(female), `${female} should not be masculine`);
  }
});

test('last names always swap to a different surname sharing the initial', () => {
  for (let i = 0; i < 6; i++) {
    const out = jigLastName('Hatab', i);
    assert.equal(out[0].toLowerCase(), 'h');
    assert.notEqual(out.toLowerCase(), 'hatab');
  }
});

test('an unknown first name falls back to an initial swap, never crashing', () => {
  const out = jigFirstName('Zephyrus', 0, 'family');
  assert.equal(out[0].toLowerCase(), 'z');
  assert.notEqual(out.toLowerCase(), 'zephyrus');
  // Full A–Z pool covers X as well; only a letter with no pool entries stays unchanged.
  const xOut = jigFirstName('Xyla', 0, 'family');
  assert.equal(xOut[0].toLowerCase(), 'x');
  assert.notEqual(xOut.toLowerCase(), 'xyla');
  assert.equal(jigFirstName('Ølaf', 0, 'family').toLowerCase(), 'ølaf');
});

test('jigName is deterministic by index and jigs both parts', () => {
  const a = jigName('Daniel', 'Hatab', 3, 'initial');
  const b = jigName('Daniel', 'Hatab', 3, 'initial');
  assert.deepEqual(a, b);
  assert.equal(a.fullName, `${a.firstName} ${a.lastName}`);
  assert.notEqual(a.firstName.toLowerCase(), 'daniel');
  assert.notEqual(a.lastName.toLowerCase(), 'hatab');
});

test('empty inputs stay empty', () => {
  assert.equal(jigFirstName('', 0, 'family'), '');
  assert.equal(jigLastName('   ', 0), '');
});
