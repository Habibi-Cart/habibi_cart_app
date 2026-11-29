const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { resolveAppAsset } = require('../desktop/protocol.cjs');

const root = path.resolve('dist');

test('loads the dashboard and bundled assets from a stable local origin', () => {
  assert.equal(resolveAppAsset('habibi://dashboard/', root), path.join(root, 'index.html'));
  assert.equal(resolveAppAsset('habibi://dashboard/assets/index.js?v=1', root), path.join(root, 'assets', 'index.js'));
});

test('rejects foreign origins, private files, and encoded Windows traversal', () => {
  for (const url of [
    'https://dashboard/assets/index.js',
    'habibi://other/assets/index.js',
    'habibi://user@dashboard/assets/index.js',
    'habibi://dashboard:8000/assets/index.js',
    'habibi://dashboard/package.json',
    'habibi://dashboard/assets/..%2f..%2fpackage.json',
    'habibi://dashboard/assets/..%5c..%5cpackage.json',
    'habibi://dashboard/assets/C%3a/secret',
    'habibi://dashboard/assets/file%00.js',
    'habibi://dashboard/assets/%ZZ'
  ]) {
    assert.throws(() => resolveAppAsset(url, root), undefined, url);
  }
});
