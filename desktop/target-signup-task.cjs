const { spawn } = require('node:child_process');
const { readFile, rm, writeFile } = require('node:fs/promises');
const { existsSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const { gunzipSync } = require('node:zlib');
const path = require('node:path');
const os = require('node:os');
const { ensureSignupPython } = require('./signup-task.cjs');

function runTargetSignupTask({ task, imap, otpEndpoint, runtimeDir, signal, onStatus, onRegisterControls }) {
  return new Promise(async (resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Task was cancelled.'));
      return;
    }

    const emitStatus = (stage, message) => {
      if (onStatus) {
        onStatus({ stage, message, timestamp: new Date().toISOString() });
      }
    };

    const configId = randomUUID();
    const configPath = path.join(os.tmpdir(), `habibi-target-config-${configId}.json`);
    const tempWorkerPath = path.join(os.tmpdir(), `habibi-target-worker-${configId}.py`);
    const showBrowserSignalPath = path.join(os.tmpdir(), `habibi-target-show-${configId}.flag`);

    if (onRegisterControls) {
      onRegisterControls({
        showBrowser: async () => {
          try {
            await writeFile(showBrowserSignalPath, '1', { encoding: 'utf8', mode: 0o600 });
            return true;
          } catch {
            return false;
          }
        }
      });
    }

    const packedHelper = typeof __PACKED_TARGET_SIGNUP_HELPER__ === 'string' ? __PACKED_TARGET_SIGNUP_HELPER__ : null;
    let scriptPath = path.join(__dirname, 'target-signup-task.py');
    if (!packedHelper && !existsSync(scriptPath) && process.resourcesPath) {
      const resPath = path.join(process.resourcesPath, 'desktop/target-signup-task.py');
      if (existsSync(resPath)) scriptPath = resPath;
    }

    const config = {
      retailer: task.retailer || 'target',
      firstName: task.firstName,
      lastName: task.lastName,
      email: task.email,
      password: task.password,
      birthdate: task.birthdate,
      proxy: task.proxy,
      imap: imap ? {
        email: imap.email,
        password: imap.password,
        server: imap.server,
        port: imap.port
      } : null,
      otpEndpoint: otpEndpoint || null,
      warmupEnabled: task.warmupEnabled !== false,
      headless: task.headless !== undefined ? Boolean(task.headless) : true,
      // Which try this is. The worker escalates its browser settings per try (see rung_for_attempt):
      // try 2 allows third-party cookies, try 3 also browses before signing in.
      attempt: Number.isFinite(Number(task.attempt)) ? Math.max(1, Number(task.attempt)) : 1,
      maxAttempts: Number.isFinite(Number(task.maxAttempts)) ? Math.max(1, Number(task.maxAttempts)) : 3,
      showBrowserSignalPath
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
      const workerSource = packedHelper
        ? gunzipSync(Buffer.from(packedHelper, 'base64')).toString('utf8')
        : await readFile(scriptPath, 'utf8');
      await writeFile(tempWorkerPath, workerSource, { encoding: 'utf8', mode: 0o600 });
      await writeFile(configPath, JSON.stringify(config), { encoding: 'utf8', mode: 0o600 });
    } catch (writeErr) {
      reject(new Error(`Could not prepare Target signup task files: ${writeErr.message}`));
      return;
    }

    const cleanUp = async () => {
      try {
        await rm(configPath, { force: true });
        await rm(tempWorkerPath, { force: true });
        await rm(showBrowserSignalPath, { force: true });
      } catch {
        // ignore
      }
    };

    let child;
    try {
      emitStatus('starting', 'Starting Target account worker...');
      child = spawn(pythonExe, ['-u', tempWorkerPath, '--config', configPath], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      });
    } catch (spawnErr) {
      await cleanUp();
      reject(new Error(`Failed to launch Target worker: ${spawnErr.message}`));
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

    if (signal) {
      signal.addEventListener('abort', abortHandler, { once: true });
    }

    let buffer = '';
    let stderrBuffer = '';
    let lastStage = 'starting';
    let lastFailureMessage = '';
    let lastFailureCode = null;
    let isCompleted = false;

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        if (trimmed.startsWith('RESULT:')) {
          try {
            const payload = JSON.parse(trimmed.slice(7).trim());
            if (payload && typeof payload === 'object' && typeof payload.code === 'string') {
              lastFailureCode = payload.code;
            }
          } catch {
            // ignore malformed failure payload
          }
        }
        if (trimmed.startsWith('STATUS:')) {
          const parts = trimmed.slice(7).trim().split(' ');
          const stage = parts[0] || 'info';
          const message = parts.slice(1).join(' ') || stage;
          lastStage = stage;
          if (stage === 'failed' || stage === 'error' || stage === 'proxy_blocked' || stage === 'auth_denied') {
            lastFailureMessage = message;
          }
          if (stage === 'completed' || stage === 'account_created') {
            isCompleted = true;
          }
          if (stage === 'failed') {
            // The promise rejection below reports this failure once with its error code; forwarding
            // the worker's own 'failed' line logged the identical message twice in the task log.
            continue;
          }
          emitStatus(stage, message);
        }
      }
    });

    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => {
      stderr += chunk;
      stderrBuffer += chunk;
      const lines = stderrBuffer.split('\n');
      stderrBuffer = lines.pop() || '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed) {
          emitStatus('stderr', trimmed);
        }
      }
    });

    child.on('error', async err => {
      if (signal) signal.removeEventListener('abort', abortHandler);
      await cleanUp();
      if (isCompleted) {
        resolve({ success: true, stage: 'completed' });
      } else {
        reject(new Error(`Process error: ${err.message}`));
      }
    });

    child.on('close', async code => {
      if (signal) signal.removeEventListener('abort', abortHandler);
      if (stderrBuffer.trim()) {
        emitStatus('stderr', stderrBuffer.trim());
      }
      await cleanUp();

      if (isCompleted || lastStage === 'completed' || lastStage === 'account_created') {
        resolve({ success: true, stage: 'completed' });
      } else if (signal?.aborted) {
        reject(new Error('Task was stopped by user.'));
      } else if (code === 0) {
        resolve({ success: true, stage: lastStage });
      } else {
        const errorMsg = lastFailureMessage || stderr.trim() || `Target task exited with code ${code} at stage ${lastStage}`;
        const failure = new Error(errorMsg);
        if (lastFailureCode) failure.code = lastFailureCode;
        reject(failure);
      }
    });
  });
}

module.exports = { runTargetSignupTask };
