import { readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

// Moderate settings: meaningfully harder to read than the minified bundle,
// while staying safe for the React app and its web worker. Kept conservative
// (no selfDefending/debugProtection, bounded thresholds) so behavior does not
// change; the mac/windows smoke tests exercise the obfuscated output.
const OBFUSCATOR_OPTIONS = {
  target: 'browser',
  compact: true,
  // 4.1.1's call indirection drops optional-call guards (callback?.(...)).
  // This broke fresh-library hydration in the packaged renderer. Keep identifier/
  // string obfuscation, but never turn an optional callback into a required call.
  controlFlowFlattening: false,
  deadCodeInjection: false,
  identifierNamesGenerator: 'hexadecimal',
  numbersToExpressions: true,
  simplify: true,
  splitStrings: true,
  splitStringsChunkLength: 10,
  stringArray: true,
  stringArrayEncoding: ['base64'],
  stringArrayThreshold: 0.6,
  // Must stay off: it hoists the bundler's per-module `{exports:{}}` out of its lazy
  // initializer, so every CommonJS dependency shares one exports object. That broke
  // react-dom's createPortal in 2.0.3 and blanked the app when a Warning was opened.
  transformObjectKeys: false,
  unicodeEscapeSequence: false,
  selfDefending: false,
  debugProtection: false,
  disableConsoleOutput: false,
  renameGlobals: false,
  sourceMap: false
};

/** Obfuscate every renderer bundle under <dir>/assets in place. */
export async function obfuscateRenderer(distDir) {
  const { obfuscate } = require('javascript-obfuscator');
  const assets = path.join(distDir, 'assets');
  const entries = await readdir(assets, { withFileTypes: true });
  // Pure data chunks (e.g. the ZIP crosswalk) carry no logic worth hiding and are
  // huge; obfuscating them only slows the build and bloats the output.
  const scripts = entries.filter(entry => entry.isFile() && entry.name.endsWith('.js') && !/^zipLocations/.test(entry.name));
  for (const script of scripts) {
    const file = path.join(assets, script.name);
    const code = await readFile(file, 'utf8');
    const result = obfuscate(code, OBFUSCATOR_OPTIONS).getObfuscatedCode();
    await writeFile(file, result);
  }
  return scripts.map(script => script.name);
}
