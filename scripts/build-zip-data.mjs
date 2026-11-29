import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Regenerates the bundled US ZIP -> "City|ST" crosswalk from the build-only
// `zipcodes` dependency (BSD). The emitted JSON is what ships; the package is
// not a runtime dependency. Run with: npm run gen:zip-data
const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mod = require('zipcodes/lib/codes.js');
const codes = mod.codes || mod;

const map = {};
for (const zip of Object.keys(codes)) {
  const entry = codes[zip];
  if (entry && entry.city && entry.state && /^\d{5}$/.test(zip)) map[zip] = `${entry.city}|${entry.state}`;
}
const sorted = Object.fromEntries(Object.keys(map).sort().map(zip => [zip, map[zip]]));
await writeFile(path.join(root, 'src/data/zipLocations.json'), JSON.stringify(sorted));

// Attribution ships with the app (public/ is bundled into dist), since the
// `zipcodes` package itself is a build-only dependency and is not distributed.
const license = await readFile(path.join(root, 'node_modules/zipcodes/LICENSE'), 'utf8');
const noticeDir = path.join(root, 'public/third-party/zip-codes');
await mkdir(noticeDir, { recursive: true });
await writeFile(path.join(noticeDir, 'NOTICE.txt'),
  `US ZIP code -> city/state crosswalk derived from the "zipcodes" package by Dav Glass.\nhttps://www.npmjs.com/package/zipcodes\n\n${license}`);

console.log(`Wrote ${Object.keys(sorted).length} ZIP codes to src/data/zipLocations.json and attribution to public/third-party/zip-codes/NOTICE.txt`);
