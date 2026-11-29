import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { obfuscateRenderer } from './obfuscate-renderer.mjs';

test('obfuscateRenderer rewrites renderer bundles while preserving behavior', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'habibi-obf-test-'));
  try {
    await mkdir(path.join(dir, 'assets'), { recursive: true });
    const original = 'globalThis.habibiSecretTotal = (function(){ const base = 41; return base + 1; })();';
    await writeFile(path.join(dir, 'assets', 'index-abc.js'), original);
    // A non-.js asset must be left untouched.
    await writeFile(path.join(dir, 'assets', 'index-abc.css'), '.x{color:red}');

    const names = await obfuscateRenderer(dir);
    assert.deepEqual(names, ['index-abc.js']);

    const output = await readFile(path.join(dir, 'assets', 'index-abc.js'), 'utf8');
    assert.notEqual(output, original);
    // The readable identifier and literal should no longer appear verbatim.
    assert.ok(!output.includes('habibiSecretTotal'));
    assert.ok(!/const base = 41/.test(output));

    // The obfuscated code must still evaluate to the same result.
    const context = { globalThis: {} };
    context.globalThis = context;
    vm.createContext(context);
    new vm.Script(output).runInContext(context);
    assert.equal(context.habibiSecretTotal, 42);

    assert.equal(await readFile(path.join(dir, 'assets', 'index-abc.css'), 'utf8'), '.x{color:red}');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('obfuscated bundles keep a separate exports object for each bundled CommonJS module', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'habibi-obf-test-'));
  try {
    await mkdir(path.join(dir, 'assets'), { recursive: true });
    // The lazy CommonJS wrapper the bundler emits for dependencies such as react-dom.
    const bundle = "var o=(e,t)=>()=>(t||(e((t={exports:{}}).exports,t),e=null),t.exports);" +
      "var dom=o((e=>{e.createPortal=function(){return 'portal'}})),client=o((e=>{e.createRoot=function(){}}))," +
      "index=o(((e,t)=>{t.exports=dom()}));var portal=index(),root=client();" +
      "globalThis.habibiModules=[typeof portal.createPortal,typeof root.createRoot,typeof root.createPortal].join();";
    await writeFile(path.join(dir, 'assets', 'index-abc.js'), bundle);
    await obfuscateRenderer(dir);
    const context = {};
    context.globalThis = context;
    vm.createContext(context);
    new vm.Script(await readFile(path.join(dir, 'assets', 'index-abc.js'), 'utf8')).runInContext(context);
    assert.equal(context.habibiModules, 'function,function,undefined');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('obfuscated hydration callbacks remain optional when no callback was configured', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'habibi-obf-test-'));
  try {
    await mkdir(path.join(dir, 'assets'), { recursive: true });
    // Match the compiled optional-callback shape used by durablePersist's hydration wrapper.
    const factories = Array.from({ length: 20 }, (_, i) => `function hydrate${i}(options){return state=>{let callback=options.onRehydrateStorage?.(state);return(loaded,error)=>{callback?.(loaded,error)}}}`).join(';');
    const calls = Array.from({ length: 20 }, (_, i) => `hydrate${i}({})({})(undefined,undefined);hydrate${i}({onRehydrateStorage:()=>()=>{globalThis.completed++}})({})({},undefined);`).join('');
    await writeFile(path.join(dir, 'assets', 'index-optional.js'), `${factories};globalThis.completed=0;${calls}`);
    await obfuscateRenderer(dir);
    const context = {}; context.globalThis = context; vm.createContext(context);
    new vm.Script(await readFile(path.join(dir, 'assets', 'index-optional.js'), 'utf8')).runInContext(context);
    assert.equal(context.completed, 20);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
