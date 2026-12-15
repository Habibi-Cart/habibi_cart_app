import { existsSync } from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);

const args = process.argv.slice(2);
const forceBuild = args.includes('--build');
const labelArg = args.find(arg => arg.startsWith('--label='));
const dirArg = args.find(arg => arg.startsWith('--log-dir='));
const extraElectronArgs = args.filter(
  arg => arg !== '--build' && !arg.startsWith('--label=') && !arg.startsWith('--log-dir=')
);

const logDir = path.resolve(dirArg ? dirArg.slice('--log-dir='.length) : path.join(repoRoot, 'creator-test-logs'));
const label = labelArg ? labelArg.slice('--label='.length) : 'Creator Live Test Session';

const distIndex = path.join(repoRoot, 'dist', 'index.html');
if (forceBuild || !existsSync(distIndex)) {
  console.log('[Creator Test Logger] Building renderer bundle...');
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const built = spawnSync(npmCmd, ['run', 'build'], { cwd: repoRoot, stdio: 'inherit', shell: process.platform === 'win32' });
  if (built.status !== 0) {
    process.exit(built.status ?? 1);
  }
}

const electronBin = require('electron');
console.log('===================================================================');
console.log(' Habibi Cart — Ultimate Account Creator Test Logger');
console.log(` Session label : ${label}`);
console.log(` Log directory : ${logDir}`);
console.log(' Data source   : Live Habibi Cart profile (%APPDATA%\\Build-A-Habibi)');
console.log(' Tip           : Use "Note" in the Creator header to mark test steps.');
console.log('===================================================================');

const env = {
  ...process.env,
  HABIBI_CREATOR_TEST_LOG: '1',
  HABIBI_CREATOR_TEST_LOG_DIR: logDir,
  HABIBI_CREATOR_TEST_LOG_LABEL: label
};

const child = spawn(String(electronBin), ['.', ...extraElectronArgs], {
  cwd: repoRoot,
  env,
  stdio: 'inherit'
});

child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});
