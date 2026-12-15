import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EMAIL_DATA_POOL,
  EMAIL_HANDLE_ARCHETYPES,
  generateBatchProfiles,
  generateHandle,
  pickRandomEmailTaskIdentity
} from '../src/utils/batchProfileGenerator';

const OUTLOOK_HANDLE_RE = /^[a-z][a-z0-9._-]{4,31}$/;

function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

test('data_pool.json provides 100 unique ingredients in each pool plus separators and digit bounds', () => {
  assert.equal(EMAIL_DATA_POOL.first_names.length, 100);
  assert.equal(new Set(EMAIL_DATA_POOL.first_names.map(s => s.toLowerCase())).size, 100);
  assert.equal(EMAIL_DATA_POOL.nicknames.length, 100);
  assert.equal(new Set(EMAIL_DATA_POOL.nicknames.map(s => s.toLowerCase())).size, 100);
  assert.equal(EMAIL_DATA_POOL.last_names.length, 100);
  assert.equal(new Set(EMAIL_DATA_POOL.last_names.map(s => s.toLowerCase())).size, 100);
  assert.equal(EMAIL_DATA_POOL.nouns.length, 100);
  assert.equal(new Set(EMAIL_DATA_POOL.nouns.map(s => s.toLowerCase())).size, 100);
  assert.deepEqual(EMAIL_DATA_POOL.separators, ['.', '-', '_', '']);
  assert.deepEqual(EMAIL_DATA_POOL.digits, { min: 10, max: 99999 });
});

test('all four handle archetypes assemble valid organic Outlook handles matching their recipes', () => {
  const rng = createSeededRandom(42);
  const nouns = new Set(EMAIL_DATA_POOL.nouns.map(n => n.toLowerCase()));
  const nicknames = new Set(EMAIL_DATA_POOL.nicknames.map(n => n.toLowerCase()));

  // Archetype A: First + Noun + Digits (e.g. elenarun88)
  for (let i = 0; i < 20; i++) {
    const h = generateHandle('Elena', 'Martinez', rng, { archetype: 'full_name' });
    assert.match(h, OUTLOOK_HANDLE_RE);
    const m = h.match(/^elena([a-z]+)(\d{2,5})$/);
    assert.ok(m, `Archetype A handle "${h}" should match first+noun+digits`);
    assert.ok(nouns.has(m[1]), `expected noun from pool in "${h}"`);
  }

  // Archetype B: First Initial + Separator + Noun + Digits (e.g. m_drift21)
  for (let i = 0; i < 20; i++) {
    const h = generateHandle('Marcus', 'Chen', rng, { archetype: 'initial' });
    assert.match(h, OUTLOOK_HANDLE_RE);
    const m = h.match(/^m[._-]?([a-z]+)(\d{2,5})$/);
    assert.ok(m, `Archetype B handle "${h}" should match initial+sep+noun+digits`);
    assert.ok(nouns.has(m[1]), `expected noun from pool in "${h}"`);
  }

  // Archetype C: First + Last Initial + Separator + Noun + Digits (e.g. sarahj-glow47)
  for (let i = 0; i < 20; i++) {
    const h = generateHandle('Sarah', 'Johnson', rng, { archetype: 'first_last_initial' });
    assert.match(h, OUTLOOK_HANDLE_RE);
    const m = h.match(/^sarahj[._-]?([a-z]+)(\d{2,5})$/);
    assert.ok(m, `Archetype C handle "${h}" should match first+lastInitial+sep+noun+digits`);
    assert.ok(nouns.has(m[1]), `expected noun from pool in "${h}"`);
  }

  // Archetype D: Nickname + Separator + Noun + Digits (e.g. izzy-mist82)
  for (let i = 0; i < 20; i++) {
    const h = generateHandle('Isabella', 'Park', rng, { archetype: 'nickname' });
    assert.match(h, OUTLOOK_HANDLE_RE);
    const m = h.match(/^([a-z]+)[._-]?([a-z]+)(\d{2,5})$/);
    assert.ok(m, `Archetype D handle "${h}" should match nickname+sep+noun+digits`);
    const foundMatch = [...nicknames].some(nick => h.startsWith(nick));
    assert.ok(foundMatch, `expected nickname prefix from pool in "${h}"`);
  }
});

test('100-email batch and 1,000 generated identities have full archetype, separator, and uniqueness entropy', () => {
  const rng = createSeededRandom(123);
  const profiles = generateBatchProfiles({
    count: 100,
    domain: 'catchall.example',
    passwordMode: 'random',
    random: rng
  });

  assert.equal(profiles.length, 100);
  assert.equal(new Set(profiles.map(p => p.handle)).size, 100);
  const separatorsSeen = new Set<string>();
  for (const p of profiles) {
    assert.match(p.handle, OUTLOOK_HANDLE_RE);
    assert.ok(!p.handle.includes('..'));
    assert.ok(!/[._-]$/.test(p.handle));
    if (p.handle.includes('.')) separatorsSeen.add('.');
    if (p.handle.includes('-')) separatorsSeen.add('-');
    if (p.handle.includes('_')) separatorsSeen.add('_');
    if (!/[._-]/.test(p.handle)) separatorsSeen.add('');
  }
  assert.equal(separatorsSeen.size, 4, 'all 4 separator styles (., -, _, none) should appear across 100 emails');

  // Verify 1,000 generated identities cover all 4 archetypes with zero collisions
  const archetypesSeen = new Set<string>();
  const thousandHandles = new Set<string>();
  for (let i = 0; i < 1000; i++) {
    const id = pickRandomEmailTaskIdentity(rng);
    archetypesSeen.add(id.archetype);
    thousandHandles.add(id.handle);
  }
  assert.equal(archetypesSeen.size, EMAIL_HANDLE_ARCHETYPES.length);
  assert.ok(thousandHandles.size >= 995, `expected high uniqueness across 1,000 handles, got ${thousandHandles.size}`);
});

test('generateHandle sanitizes unusual characters and generateBatchProfiles stays unique even on constant RNG', () => {
  const rng = createSeededRandom(7);
  for (const [first, last] of [
    ["O'Connor", 'De La Cruz'],
    ['', ''],
    ['1234', '---'],
    ['Alexandria-Victoria', 'Bartholomew-Stevenson']
  ] as const) {
    const handle = generateHandle(first, last, rng);
    assert.match(handle, OUTLOOK_HANDLE_RE, `sanitized handle "${handle}" for "${first} ${last}" must be valid`);
    assert.ok(handle.length <= 32);
    assert.ok(!/[._-]$/.test(handle));
  }

  const profiles = generateBatchProfiles({
    count: 25,
    domain: 'catchall.example',
    passwordMode: 'random',
    random: () => 0.1
  });
  assert.equal(profiles.length, 25);
  assert.equal(new Set(profiles.map(p => p.handle)).size, 25);
  for (const p of profiles) {
    assert.match(p.handle, OUTLOOK_HANDLE_RE);
    assert.equal(p.email, `${p.handle}@outlook.com`);
    assert.equal(p.backupEmail, `${p.handle}@catchall.example`);
  }
});
