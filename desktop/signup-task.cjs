const { spawn } = require('node:child_process');
const { mkdir, readdir, readFile, rm, writeFile } = require('node:fs/promises');
const { existsSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const { gunzipSync } = require('node:zlib');
const path = require('node:path');
const os = require('node:os');

function runProcess(command, args, { signal, windowsHide = true, onLine } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Task was cancelled.'));
      return;
    }
    let child;
    try {
      child = spawn(command, args, {
        windowsHide,
        stdio: ['ignore', 'pipe', 'pipe']
      });
    } catch (err) {
      reject(err);
      return;
    }

    const abortHandler = () => {
      try { child.kill(); } catch { /* ignore */ }
    };
    if (signal) signal.addEventListener('abort', abortHandler, { once: true });

    let stdout = '';
    let stderr = '';
    let outBuf = '';
    let errBuf = '';

    const flushLines = (buf, stream) => {
      const lines = buf.split('\n');
      const rem = lines.pop() || '';
      if (onLine) {
        for (const raw of lines) {
          const line = raw.trim();
          if (line) onLine(line, stream);
        }
      }
      return rem;
    };

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      stdout += chunk;
      outBuf = flushLines(outBuf + chunk, 'stdout');
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => {
      stderr += chunk;
      errBuf = flushLines(errBuf + chunk, 'stderr');
    });

    child.on('error', err => {
      if (signal) signal.removeEventListener('abort', abortHandler);
      reject(err);
    });

    child.on('close', code => {
      if (signal) signal.removeEventListener('abort', abortHandler);
      if (onLine) {
        if (outBuf.trim()) onLine(outBuf.trim(), 'stdout');
        if (errBuf.trim()) onLine(errBuf.trim(), 'stderr');
      }
      resolve({ code, stdout, stderr });
    });
  });
}

async function probePython(candidate, signal) {
  try {
    const res = await runProcess(candidate.cmd, [
      ...candidate.args,
      '-c',
      'import sys; print(sys.executable)'
    ], { signal });
    if (res.code === 0 && res.stdout.trim()) {
      return res.stdout.trim().split(/\r?\n/)[0].trim();
    }
  } catch {
    // candidate unavailable
  }
  return null;
}

async function hasPlaywrightBrowserBinary(pythonExe, browserName, signal) {
  try {
    const res = await runProcess(pythonExe, [
      '-c',
      `import os; from playwright.sync_api import sync_playwright
with sync_playwright() as p:
    exe = getattr(p, ${JSON.stringify(browserName)}).executable_path
    print("OK" if exe and os.path.exists(exe) else "MISSING")`
    ], { signal });
    return res.code === 0 && res.stdout.includes('OK');
  } catch {
    return false;
  }
}

async function hasSignupBrowserModule(pythonExe, signal) {
  // invisible-playwright only ships Windows & Linux binaries (macOS support was dropped upstream).
  if (process.platform !== 'darwin') {
    try {
      const res = await runProcess(pythonExe, [
        '-c',
        'import invisible_playwright; print("invisible_playwright")'
      ], { signal });
      if (res.code === 0 && res.stdout.includes('invisible_playwright')) {
        return 'invisible_playwright';
      }
    } catch {
      // try fallback check
    }
  }
  if (await hasPlaywrightBrowserBinary(pythonExe, 'firefox', signal)) {
    return 'playwright';
  }
  return null;
}

async function listPythonCandidates(runtimeDir) {
  const candidates = [];
  const isWin = process.platform === 'win32';
  const venvPython = runtimeDir
    ? path.join(runtimeDir, 'venv', isWin ? 'Scripts/python.exe' : 'bin/python')
    : null;

  if (venvPython && existsSync(venvPython)) {
    candidates.push({ cmd: venvPython, args: [], isVenv: true });
  }

  if (isWin) {
    candidates.push({ cmd: 'py', args: ['-3'] });
    candidates.push({ cmd: 'python', args: [] });
    candidates.push({ cmd: 'python3', args: [] });
    const localPyRoot = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData/Local'), 'Programs/Python');
    if (existsSync(localPyRoot)) {
      try {
        const dirs = (await readdir(localPyRoot)).filter(name => /^Python3\d+$/i.test(name)).sort().reverse();
        for (const dir of dirs) {
          const exe = path.join(localPyRoot, dir, 'python.exe');
          if (existsSync(exe)) candidates.push({ cmd: exe, args: [] });
        }
      } catch {
        // ignore
      }
    }
  } else {
    candidates.push({ cmd: 'python3', args: [] });
    candidates.push({ cmd: '/opt/homebrew/bin/python3', args: [] });
    candidates.push({ cmd: '/usr/local/bin/python3', args: [] });
    candidates.push({ cmd: '/Library/Frameworks/Python.framework/Versions/Current/bin/python3', args: [] });
    candidates.push({ cmd: '/usr/bin/python3', args: [] });
  }

  return candidates;
}

async function ensureSignupPython({ runtimeDir, signal, emitStatus }) {
  const isWin = process.platform === 'win32';
  const targetDir = runtimeDir || path.join(os.tmpdir(), 'habibi-signup-runtime');
  const venvDir = path.join(targetDir, 'venv');
  const venvPython = path.join(venvDir, isWin ? 'Scripts/python.exe' : 'bin/python');

  let basePython = null;
  const candidates = await listPythonCandidates(targetDir);

  for (const candidate of candidates) {
    if (signal?.aborted) throw new Error('Task was cancelled.');
    const resolvedExe = await probePython(candidate, signal);
    if (!resolvedExe) continue;
    if (!basePython) basePython = resolvedExe;
    const mod = await hasSignupBrowserModule(resolvedExe, signal);
    if (mod) {
      return { pythonExe: resolvedExe, moduleName: mod };
    }
  }

  // No Python 3 installed yet — attempt automatic installation
  if (!basePython) {
    if (isWin) {
      emitStatus('setup_runtime', 'First-time setup: preparing automation runtime (runs once)...');
      const installRes = await runProcess('winget', [
        'install',
        '--id', 'Python.Python.3.12',
        '--exact',
        '--silent',
        '--accept-package-agreements',
        '--accept-source-agreements'
      ], { signal }).catch(err => ({ code: -1, stderr: err.message, stdout: '' }));

      if (installRes.code !== 0) {
        throw new Error(
          `Could not automatically install Python 3 (${installRes.stderr?.trim() || `exit ${installRes.code}`}). ` +
          'Install Python 3 from python.org and retry.'
        );
      }

      const refreshed = await listPythonCandidates(targetDir);
      for (const candidate of refreshed) {
        const resolvedExe = await probePython(candidate, signal);
        if (resolvedExe) {
          basePython = resolvedExe;
          break;
        }
      }
    } else if (process.platform === 'darwin') {
      const brewPath = existsSync('/opt/homebrew/bin/brew') ? '/opt/homebrew/bin/brew'
        : existsSync('/usr/local/bin/brew') ? '/usr/local/bin/brew' : null;
      if (brewPath) {
        emitStatus('setup_runtime', 'First-time setup: preparing automation runtime (runs once)...');
        const brewRes = await runProcess(brewPath, ['install', 'python@3.12'], {
          signal
        }).catch(err => ({ code: -1, stderr: err.message, stdout: '' }));
        if (brewRes.code === 0) {
          for (const candidate of await listPythonCandidates(targetDir)) {
            const resolvedExe = await probePython(candidate, signal);
            if (resolvedExe) {
              basePython = resolvedExe;
              break;
            }
          }
        }
      }
    }

    if (!basePython) {
      throw new Error('Python 3 could not be found or installed automatically. Install Python 3 and retry.');
    }
  }

  // Create app-managed isolated environment & install browser runtime automatically
  await mkdir(targetDir, { recursive: true });
  emitStatus('setup_install', 'First-time setup: preparing browser runtime (runs once, may take 1–2 minutes)...');
  if (!existsSync(venvPython)) {
    const venvRes = await runProcess(basePython, ['-m', 'venv', venvDir], { signal });
    if (venvRes.code !== 0 || !existsSync(venvPython)) {
      throw new Error(`Could not prepare automation runtime: ${venvRes.stderr?.trim() || `exit ${venvRes.code}`}`);
    }
  }

  const isMac = process.platform === 'darwin';
  const packages = isMac ? ['playwright'] : ['invisible-playwright'];
  const pipRes = await runProcess(venvPython, [
    '-m', 'pip', 'install', '--upgrade', '--no-input', '--quiet', '--disable-pip-version-check', ...packages
  ], { signal });
  if (pipRes.code !== 0) {
    throw new Error(`Could not install browser runtime automatically: ${pipRes.stderr?.trim() || `exit ${pipRes.code}`}`);
  }

  if (isMac) {
    emitStatus('setup_install', 'First-time setup: downloading Firefox browser for macOS (runs once)...');
    const pwInstallRes = await runProcess(venvPython, ['-m', 'playwright', 'install', 'firefox'], { signal });
    if (pwInstallRes.code !== 0) {
      throw new Error(`Could not install Firefox browser runtime automatically: ${pwInstallRes.stderr?.trim() || `exit ${pwInstallRes.code}`}`);
    }
  }

  const installedMod = await hasSignupBrowserModule(venvPython, signal);
  if (!installedMod) {
    throw new Error('Browser runtime finished installing but could not be loaded. Please retry.');
  }

  emitStatus('setup_ready', 'First-time setup complete.');
  return { pythonExe: venvPython, moduleName: installedMod };
}

async function ensureLoginChromiumPython({ runtimeDir, signal, emitStatus } = {}) {
  const isWin = process.platform === 'win32';
  const targetDir = runtimeDir || path.join(os.tmpdir(), 'habibi-signup-runtime');
  const venvDir = path.join(targetDir, 'venv');
  const venvPython = path.join(venvDir, isWin ? 'Scripts/python.exe' : 'bin/python');

  let basePython = null;
  const candidates = await listPythonCandidates(targetDir);
  for (const candidate of candidates) {
    if (signal?.aborted) throw new Error('Task was cancelled.');
    const resolvedExe = await probePython(candidate, signal);
    if (!resolvedExe) continue;
    if (!basePython) basePython = resolvedExe;
    if (await hasPlaywrightBrowserBinary(resolvedExe, 'chromium', signal)) {
      return resolvedExe;
    }
  }

  if (!basePython) {
    // Delegate Python 3 installation/discovery to ensureSignupPython first
    const resolved = await ensureSignupPython({
      runtimeDir: targetDir,
      signal,
      emitStatus: emitStatus || (() => {})
    });
    basePython = resolved.pythonExe;
    if (await hasPlaywrightBrowserBinary(basePython, 'chromium', signal)) {
      return basePython;
    }
  }

  await mkdir(targetDir, { recursive: true });
  if (emitStatus) emitStatus('setup_install', 'First-time setup: preparing Chromium for Outlook sign-in (runs once)...');
  if (!existsSync(venvPython)) {
    const venvRes = await runProcess(basePython, ['-m', 'venv', venvDir], { signal });
    if (venvRes.code !== 0 || !existsSync(venvPython)) {
      throw new Error(`Could not prepare Outlook sign-in runtime: ${venvRes.stderr?.trim() || `exit ${venvRes.code}`}`);
    }
  }

  const pipRes = await runProcess(venvPython, [
    '-m', 'pip', 'install', '--upgrade', '--no-input', '--quiet', '--disable-pip-version-check', 'playwright'
  ], { signal });
  if (pipRes.code !== 0) {
    throw new Error(`Could not install Playwright for Outlook sign-in: ${pipRes.stderr?.trim() || `exit ${pipRes.code}`}`);
  }

  const browserRes = await runProcess(venvPython, ['-m', 'playwright', 'install', 'chromium'], { signal });
  if (browserRes.code !== 0) {
    throw new Error(`Could not install Chromium for Outlook sign-in: ${browserRes.stderr?.trim() || `exit ${browserRes.code}`}`);
  }

  return venvPython;
}

function runSignupTask({ task, imap, runtimeDir, signal, onStatus, onRegisterControls }) {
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
    const configPath = path.join(os.tmpdir(), `habibi-signup-config-${configId}.json`);
    const tempWorkerPath = path.join(os.tmpdir(), `habibi-signup-worker-${configId}.py`);
    const showBrowserSignalPath = path.join(os.tmpdir(), `habibi-signup-show-${configId}.flag`);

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

    const packedHelper = typeof __PACKED_SIGNUP_HELPER__ === 'string' ? __PACKED_SIGNUP_HELPER__ : null;
    let scriptPath = path.join(__dirname, 'signup-task.py');
    if (!packedHelper && !existsSync(scriptPath) && process.resourcesPath) {
      const resPath = path.join(process.resourcesPath, 'desktop/signup-task.py');
      if (existsSync(resPath)) scriptPath = resPath;
    }

    const config = {
      firstName: task.firstName,
      lastName: task.lastName,
      handle: task.handle,
      email: task.email,
      password: task.password,
      birthdate: task.birthdate,
      backupEmail: task.backupEmail,
      proxy: task.proxy,
      imap: imap ? {
        email: imap.email,
        password: imap.password,
        server: imap.server,
        port: imap.port
      } : null,
      autoPostCaptcha: true,
      headless: task.headless !== undefined ? Boolean(task.headless) : true,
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
      reject(new Error(`Could not prepare signup task files: ${writeErr.message}`));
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
      emitStatus('starting', 'Starting account creation worker...');
      child = spawn(pythonExe, ['-u', tempWorkerPath, '--config', configPath], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      });
    } catch (spawnErr) {
      await cleanUp();
      reject(new Error(`Failed to launch account creation worker: ${spawnErr.message}`));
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
          if (stage === 'failed' || stage === 'error' || stage === 'proxy_blocked') {
            lastFailureMessage = message;
          }
          if (stage === 'completed' || stage === 'account_created') {
            isCompleted = true;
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
        const errorMsg = lastFailureMessage || stderr.trim() || `Task exited with code ${code} at stage ${lastStage}`;
        const failure = new Error(errorMsg);
        if (lastFailureCode) failure.code = lastFailureCode;
        reject(failure);
      }
    });
  });
}

module.exports = { runSignupTask, ensureSignupPython, ensureLoginChromiumPython };
