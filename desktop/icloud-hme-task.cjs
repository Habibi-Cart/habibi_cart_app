const { spawn } = require('node:child_process');
const { mkdir, readFile, rm, writeFile } = require('node:fs/promises');
const { existsSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const { gunzipSync } = require('node:zlib');
const path = require('node:path');
const os = require('node:os');
const { ensureSignupPython } = require('./signup-task.cjs');

function sanitizeProfileKey(accountId) {
  const clean = String(accountId || '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return clean || 'default';
}

function getIcloudProfileDir(baseDir, accountId) {
  return path.join(baseDir, 'icloud-profiles', sanitizeProfileKey(accountId));
}

async function clearIcloudProfileCookies(baseDir, accountId) {
  const targetDir = getIcloudProfileDir(baseDir, accountId);
  await rm(targetDir, { recursive: true, force: true });
  return { cleared: true, profileDir: targetDir };
}

function runIcloudHmeTask({ task, runtimeDir, profileBaseDir, signal, onStatus, onRegisterControls }) {
  return new Promise(async (resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Task was cancelled.'));
      return;
    }

    const emitStatus = (stage, message, extra = {}) => {
      if (onStatus) {
        onStatus({
          stage,
          message,
          timestamp: new Date().toISOString(),
          ...extra
        });
      }
    };

    const configId = randomUUID();
    const configPath = path.join(os.tmpdir(), `habibi-icloud-config-${configId}.json`);
    const tempWorkerPath = path.join(os.tmpdir(), `habibi-icloud-worker-${configId}.py`);
    const showBrowserSignalPath = path.join(os.tmpdir(), `habibi-icloud-show-${configId}.flag`);
    const twoFaCodePath = path.join(os.tmpdir(), `habibi-icloud-2fa-${configId}.txt`);

    const profileDir = getIcloudProfileDir(profileBaseDir || runtimeDir, task.accountId || task.id || task.email);

    if (onRegisterControls) {
      onRegisterControls({
        showBrowser: async () => {
          try {
            await writeFile(showBrowserSignalPath, '1', { encoding: 'utf8', mode: 0o600 });
            return true;
          } catch {
            return false;
          }
        },
        submitCode: async code => {
          const digits = String(code || '').replace(/\D+/g, '');
          if (digits.length !== 6) return false;
          try {
            await writeFile(twoFaCodePath, digits, { encoding: 'utf8', mode: 0o600 });
            return true;
          } catch {
            return false;
          }
        }
      });
    }

    const packedHelper = typeof __PACKED_ICLOUD_HME_HELPER__ === 'string' ? __PACKED_ICLOUD_HME_HELPER__ : null;
    let scriptPath = path.join(__dirname, 'icloud-hme-task.py');
    if (!packedHelper && !existsSync(scriptPath)) {
      const scriptsPath = path.join(__dirname, '..', 'scripts', 'icloud-hme-task.py');
      if (existsSync(scriptsPath)) scriptPath = scriptsPath;
    }
    if (!packedHelper && !existsSync(scriptPath) && process.resourcesPath) {
      const resPath = path.join(process.resourcesPath, 'desktop/icloud-hme-task.py');
      if (existsSync(resPath)) scriptPath = resPath;
    }

    const config = {
      taskId: task.id,
      accountId: task.accountId || task.id,
      email: task.email,
      password: task.password,
      proxy: task.proxy || null,
      label: task.label || 'Habibi Cart',
      existingTimestamps: Array.isArray(task.existingTimestamps) ? task.existingTimestamps : [],
      profileDir,
      headless: task.headless !== undefined ? Boolean(task.headless) : true,
      showBrowserSignalPath,
      twoFaCodePath
    };

    let pythonExe;
    try {
      const resolved = await ensureSignupPython({ runtimeDir, signal, emitStatus });
      pythonExe = resolved.pythonExe;
    } catch (setupErr) {
      reject(setupErr);
      return;
    }

    try {
      await mkdir(profileDir, { recursive: true });
      const workerSource = packedHelper
        ? gunzipSync(Buffer.from(packedHelper, 'base64')).toString('utf8')
        : await readFile(scriptPath, 'utf8');
      await writeFile(tempWorkerPath, workerSource, { encoding: 'utf8', mode: 0o600 });
      await writeFile(configPath, JSON.stringify(config), { encoding: 'utf8', mode: 0o600 });
    } catch (writeErr) {
      reject(new Error(`Could not prepare iCloud Hide My Email task files: ${writeErr.message}`));
      return;
    }

    const cleanUp = async () => {
      try {
        await rm(configPath, { force: true });
        await rm(tempWorkerPath, { force: true });
        await rm(showBrowserSignalPath, { force: true });
        await rm(twoFaCodePath, { force: true });
      } catch {
        // ignore
      }
    };

    let child;
    try {
      emitStatus('starting', 'Starting Apple Hide My Email worker...');
      child = spawn(pythonExe, ['-u', tempWorkerPath, '--config', configPath], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      });
    } catch (spawnErr) {
      await cleanUp();
      reject(new Error(`Failed to launch Apple Hide My Email worker: ${spawnErr.message}`));
      return;
    }

    const abortHandler = () => {
      try {
        if (process.platform === 'win32' && child.pid) {
          spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
        } else {
          child.kill('SIGTERM');
        }
      } catch {
        // ignore
      }
    };
    if (signal) signal.addEventListener('abort', abortHandler, { once: true });

    let buffer = '';
    let stderrBuffer = '';
    let lastStage = 'starting';
    let lastFailureMessage = '';

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        if (trimmed.startsWith('HME_CREATED:')) {
          try {
            const created = JSON.parse(trimmed.slice(12).trim());
            if (created && typeof created.email === 'string') {
              emitStatus('hme_created_record', `Created ${created.email}`, {
                createdEmail: {
                  id: randomUUID(),
                  email: created.email,
                  label: created.label || 'Habibi Cart',
                  createdAt: Number(created.createdAt) || Date.now()
                }
              });
            }
          } catch {
            // ignore malformed JSON
          }
          continue;
        }
        if (trimmed.startsWith('STATUS:')) {
          const parts = trimmed.slice(7).trim().split(' ');
          const stage = parts[0] || 'info';
          const message = parts.slice(1).join(' ') || stage;
          lastStage = stage;
          if (stage === 'failed' || stage === 'error') {
            lastFailureMessage = message;
          }
          if (stage === 'failed') continue;
          emitStatus(stage, message);
        }
      }
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => {
      stderrBuffer += chunk;
      const lines = stderrBuffer.split('\n');
      stderrBuffer = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed) emitStatus('stderr', trimmed);
      }
    });

    child.on('error', async err => {
      if (signal) signal.removeEventListener('abort', abortHandler);
      await cleanUp();
      reject(new Error(`Process error: ${err.message}`));
    });

    child.on('close', async code => {
      if (signal) signal.removeEventListener('abort', abortHandler);
      if (stderrBuffer.trim()) emitStatus('stderr', stderrBuffer.trim());
      await cleanUp();
      if (signal?.aborted) {
        resolve({ stopped: true, stage: 'stopped' });
      } else if (code === 0) {
        resolve({ success: true, stage: lastStage });
      } else {
        reject(new Error(lastFailureMessage || `Apple Hide My Email task exited with code ${code} at stage ${lastStage}`));
      }
    });
  });
}

module.exports = {
  runIcloudHmeTask,
  clearIcloudProfileCookies,
  getIcloudProfileDir,
  sanitizeProfileKey
};
