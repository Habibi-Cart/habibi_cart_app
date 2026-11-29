// Maintainer-only: regenerate the Apache-licensed USPS parser from the reviewed source checkout.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile, copyFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.resolve(process.argv[2] || path.join(root, 'build/review-universal-parcel-scraper'));
const commit = '5f1f9a2a6093c197d3b6aa4789c852c52bb08afc';
if (execFileSync('git', ['rev-parse', 'HEAD'], { cwd: source, encoding: 'utf8' }).trim() !== commit ||
    execFileSync('git', ['status', '--porcelain'], { cwd: source, encoding: 'utf8' }).trim()) throw new Error('Use the unchanged reviewed source revision.');
const output = path.join(root, 'desktop/tracking-runtime/vendor');
await mkdir(output, { recursive: true });
await build({ stdin: { contents: `export { parseUSPSTrackingHtml } from './carriers/usps/adapter.ts';
export { parseUPSTrackingResponse, parseUPSTrackingHtml } from './carriers/ups/adapter.ts';
export { parseFedExTrackingResponse } from './carriers/fedex/adapter.ts';`, resolveDir: source },
  bundle: true, packages: 'external', platform: 'node', target: 'node24', format: 'esm', minify: true,
  outfile: path.join(output, 'usps.mjs'), sourcemap: false, legalComments: 'inline',
  banner: { js: '// Generated from universal-parcel-scraper, Apache-2.0. See LICENSE, NOTICE and ORIGIN.json.' } });
await Promise.all(['LICENSE', 'NOTICE'].map(name => copyFile(path.join(source, name), path.join(output, name))));
await Promise.all(['places.tsv.br', 'pincodes.json', 'zipcodes.json'].map(name => copyFile(path.join(source, 'places', name), path.join(output, name))));
await writeFile(path.join(output, 'ORIGIN.json'), JSON.stringify({ name: 'universal-parcel-scraper',
  version: JSON.parse(await readFile(path.join(source, 'package.json'), 'utf8')).version, commit,
  source: `https://github.com/plhery/universal-parcel-scraper/tree/${commit}`, license: 'Apache-2.0',
  note: 'USPS, UPS and FedEx parsers and their core helpers only. The optional AGPL TRAWL service is not included.' }, null, 2) + '\n');
