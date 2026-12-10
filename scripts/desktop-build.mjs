import { build as bundle } from 'esbuild';
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { gzipSync } from 'node:zlib';
import path from 'node:path';
import { obfuscateRenderer } from './obfuscate-renderer.mjs';
import { copyTrackingRuntime } from './prepare-tracking-runtime.mjs';

export async function removeDesktopStage(stage) {
  const resolved = await realpath(stage), temp = await realpath(tmpdir());
  if (path.dirname(resolved) !== temp || !path.basename(resolved).startsWith('habibi-installer-build-')) throw new Error('Refusing to remove an unexpected build directory.');
  await rm(resolved, { recursive:true, force:true });
}

export function resolveStatsIngestToken({ requireStatsToken = false, env = process.env } = {}) {
  const token = typeof env?.HABIBI_STATS_INGEST_TOKEN === 'string'
    ? env.HABIBI_STATS_INGEST_TOKEN.trim()
    : '';
  if (requireStatsToken && !token) {
    throw new Error(
      'Missing HABIBI_STATS_INGEST_TOKEN for official release packaging. Set HABIBI_STATS_INGEST_TOKEN in the environment before running Windows or Mac release builds.'
    );
  }
  return token;
}

export function assertReleaseStatsIngestToken(env = process.env) {
  return resolveStatsIngestToken({ requireStatsToken: true, env });
}

/** Package only the compiled dashboard and bundled desktop runtime on either OS. */
export async function prepareDesktopStage(projectRoot, platform, { requireStatsToken = false, env = process.env } = {}) {
  const statsIngestToken = resolveStatsIngestToken({ requireStatsToken, env });
  const manifest = JSON.parse(await readFile(path.join(projectRoot, 'package.json'), 'utf8'));
  const electron = JSON.parse(await readFile(path.join(projectRoot, 'node_modules/electron/package.json'), 'utf8'));
  const stage = await mkdtemp(path.join(tmpdir(), 'habibi-installer-build-'));
  try {
    await mkdir(path.join(stage, 'desktop'), { recursive: true });
    await copyTrackingRuntime(projectRoot, path.join(stage, 'tracking-runtime'));
    await cp(path.join(projectRoot, 'dist'), path.join(stage, 'dist'), {
      recursive: true,
      filter: source => !source.endsWith('.map')
    });
    // Obfuscate the staged renderer bundles so the packaged app does not ship
    // readable logic. The source dist/ and dev builds are left untouched.
    if (process.env.HABIBI_SKIP_OBFUSCATION !== '1') {
      await obfuscateRenderer(path.join(stage, 'dist'));
    }
    // Bundle runtime dependencies too. Only runtime files enter the staged app.
    const outlookHelper = gzipSync(await readFile(path.join(projectRoot, 'desktop/outlook-login-task.py')), { level: 9 }).toString('base64');
    const signupHelper = gzipSync(await readFile(path.join(projectRoot, 'desktop/signup-task.py')), { level: 9 }).toString('base64');
    const targetSignupHelper = gzipSync(await readFile(path.join(projectRoot, 'desktop/target-signup-task.py')), { level: 9 }).toString('base64');
    const toppsSignupHelper = gzipSync(await readFile(path.join(projectRoot, 'desktop/topps-signup-task.py')), { level: 9 }).toString('base64');
    const riotSignupHelper = gzipSync(await readFile(path.join(projectRoot, 'desktop/riot-signup-task.py')), { level: 9 }).toString('base64');
    const pbandaiSignupHelper = gzipSync(await readFile(path.join(projectRoot, 'desktop/pbandai-signup-task.py')), { level: 9 }).toString('base64');
    const pokemonCenterSignupHelper = gzipSync(await readFile(path.join(projectRoot, 'desktop/pokemoncenter-signup-task.py')), { level: 9 }).toString('base64');
    const walmartSignupHelper = gzipSync(await readFile(path.join(projectRoot, 'desktop/walmart-signup-task.py')), { level: 9 }).toString('base64');
    const icloudHmeHelper = gzipSync(await readFile(path.join(projectRoot, 'desktop/icloud-hme-task.py')), { level: 9 }).toString('base64');
    const bundled = await bundle({
      absWorkingDir: projectRoot,
      entryPoints: ['desktop/main.cjs', 'desktop/preload.cjs'],
      outdir: path.join(stage, 'desktop'),
      outExtension: { '.js': '.cjs' },
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target: 'node22',
      external: ['electron', 'original-fs'],
      minify: true,
      sourcemap: false,
      metafile: true,
      legalComments: 'inline',
      define: {
        __PACKED_OUTLOOK_HELPER__: JSON.stringify(outlookHelper),
        __PACKED_SIGNUP_HELPER__: JSON.stringify(signupHelper),
        __PACKED_TARGET_SIGNUP_HELPER__: JSON.stringify(targetSignupHelper),
        __PACKED_TOPPS_SIGNUP_HELPER__: JSON.stringify(toppsSignupHelper),
        __PACKED_RIOT_SIGNUP_HELPER__: JSON.stringify(riotSignupHelper),
        __PACKED_PBANDAI_SIGNUP_HELPER__: JSON.stringify(pbandaiSignupHelper),
        __PACKED_POKEMONCENTER_SIGNUP_HELPER__: JSON.stringify(pokemonCenterSignupHelper),
        __PACKED_WALMART_SIGNUP_HELPER__: JSON.stringify(walmartSignupHelper),
        __PACKED_ICLOUD_HME_HELPER__: JSON.stringify(icloudHmeHelper),
        __HABIBI_STATS_INGEST_TOKEN__: JSON.stringify(statsIngestToken)
      }
    });
    const packageRoots = new Set();
    for (const input of Object.keys(bundled.metafile.inputs)) {
      const normalized = input.replaceAll('\\', '/');
      const position = normalized.lastIndexOf('node_modules/');
      if (position < 0) continue;
      const parts = normalized.slice(position + 'node_modules/'.length).split('/');
      const count = parts[0].startsWith('@') ? 2 : 1;
      packageRoots.add(path.resolve(projectRoot, normalized.slice(0, position), 'node_modules', ...parts.slice(0, count)));
    }
    const notices = ['Third-party notices for bundled runtime dependencies\n'];
    for (const packageRoot of [...packageRoots].sort()) {
      const info = JSON.parse(await readFile(path.join(packageRoot, 'package.json'), 'utf8'));
      notices.push(`\n=== ${info.name} ${info.version} (${info.license || 'see license below'}) ===\n`);
      for (const entry of await readdir(packageRoot, { withFileTypes: true })) {
        if (entry.isFile() && /^(licen[cs]e|copying|notice)($|[.-])/i.test(entry.name)) {
          notices.push(await readFile(path.join(packageRoot, entry.name), 'utf8'));
        }
      }
    }
    await writeFile(path.join(stage, 'desktop/THIRD-PARTY-NOTICES.txt'), notices.join('\n'));
    if (platform === 'win32') {
      await cp(path.join(projectRoot, 'desktop/apply-update.ps1'), path.join(stage, 'desktop/apply-update.ps1'));
    }
    const icon = platform === 'darwin' ? 'public/assets/dashboard-icon.png' : 'desktop/icon.ico';
    await cp(path.join(projectRoot, icon), path.join(stage, platform === 'darwin' ? 'desktop/icon.png' : 'desktop/icon.ico'));
    await writeFile(path.join(stage, 'package.json'), JSON.stringify({
      name: manifest.name,
      productName: manifest.productName,
      version: manifest.version,
      description: manifest.description,
      author: 'Habibi Cart',
      main: manifest.main,
      dependencies: {},
      private: true
    }, null, 2));
    return { stage, manifest, electron };
  } catch (error) {
    await removeDesktopStage(stage);
    throw error;
  }
}
