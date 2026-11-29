import { build } from 'vite';
import { writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
const label = process.argv[2] || 'baseline';
let analysis;
await build({ plugins: [{ name: 'phase-n-measure-only', generateBundle(_, bundle) {
  const chunks = Object.values(bundle).filter(item => item.type === 'chunk');
  const initial = new Set(); const add = file => { if (initial.has(file)) return; initial.add(file); const item = bundle[file]; if (item?.type === 'chunk') item.imports.forEach(add); };
  chunks.filter(c => c.isEntry).forEach(c => add(c.fileName));
  const libraries = new Map();
  for (const c of chunks) for (const [id, module] of Object.entries(c.modules)) { const key = id.match(/node_modules[\\/]((?:@[^\\/]+[\\/])?[^\\/]+)/)?.[1]?.replaceAll('\\', '/') || (id.includes('/src/') || id.includes('\\src\\') ? 'application' : 'other'); libraries.set(key, (libraries.get(key) || 0) + module.renderedLength); }
  analysis = { label, initialJavaScriptBytes: chunks.filter(c => initial.has(c.fileName)).reduce((sum, c) => sum + Buffer.byteLength(c.code), 0), initialGzipBytes: chunks.filter(c => initial.has(c.fileName)).reduce((sum, c) => sum + gzipSync(c.code).length, 0), chunks: chunks.map(c => ({ file: c.fileName, bytes: Buffer.byteLength(c.code), gzip: gzipSync(c.code).length, initial: initial.has(c.fileName), imports: c.imports, dynamicImports: c.dynamicImports })), moduleAttribution: [...libraries].sort((a,b) => b[1] - a[1]) };
} }] });
await writeFile(`PHASE_1N_BUNDLE_${label.toUpperCase()}.json`, JSON.stringify(analysis, null, 2)); console.log(JSON.stringify(analysis));
