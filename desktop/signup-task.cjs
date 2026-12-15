const { spawn } = require('node:child_process');
const { mkdir, readdir, readFile, rm, stat, writeFile } = require('node:fs/promises');
const { existsSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const { gunzipSync } = require('node:zlib');
const path = require('node:path');
const os = require('node:os');
const { emitTestLog, getGlobalTestLogger, redactProxyLine } = require('./creator-test-logger.cjs');

// Per-runtime-directory mutexes so concurrent browser slots (or login + signup)
// never race on venv creation, pip install, winget/brew, or playwright install.
const setupDirQueues = new Map();
const activeSetupRuns = new Map();

function killProcessTree(child) {
  return new Promise(resolve => {
    if (!child || !child.pid || child.exitCode !== null || child.signalCode !== null) {
      resolve();
      return;
    }
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(fallbackTimer);
      clearTimeout(escalateTimer);
      resolve();
    };
    const pid = child.pid;
    const killStartedAt = Date.now();
    emitTestLog({
      source: 'runner',
      event: 'worker.kill_tree_start',
      pid,
      data: { platform: process.platform }
    });
    let escalateTimer;
    const fallbackTimer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      done();
    }, 4500);
    if (typeof fallbackTimer.unref === 'function') fallbackTimer.unref();

    const finishWithLog = () => {
      emitTestLog({
        source: 'runner',
        event: 'worker.kill_tree_done',
        pid,
        durationMs: Date.now() - killStartedAt
      });
      done();
    };
    child.once('close', finishWithLog);
    child.once('exit', finishWithLog);

    if (process.platform === 'win32') {
      try {
        const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore'
        });
        killer.once('error', () => {
          try { child.kill(); } catch { /* ignore */ }
        });
        killer.once('close', () => {
          // Give child 'close' a brief tick to flush after taskkill returns
          setTimeout(done, 150).unref?.();
        });
      } catch {
        try { child.kill(); } catch { /* ignore */ }
        done();
      }
      return;
    }

    // POSIX (macOS/Linux): kill the entire process group (-pid) created via detached: true
    try {
      process.kill(-pid, 'SIGTERM');
    } catch {
      try { child.kill('SIGTERM'); } catch { /* ignore */ }
    }
    escalateTimer = setTimeout(() => {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
      }
    }, 2500);
    if (typeof escalateTimer.unref === 'function') escalateTimer.unref();
  });
}

function spawnPipedWorker(pythonExe, scriptPath, config) {
  const spawnStartedAt = Date.now();
  const child = spawn(pythonExe, ['-u', scriptPath], {
    windowsHide: true,
    detached: process.platform !== 'win32',
    stdio: ['pipe', 'pipe', 'pipe']
  });

  const logger = getGlobalTestLogger();
  if (logger && logger.isActive()) {
    const scriptName = path.basename(String(scriptPath || ''));
    const retailer =
      config?.retailer ||
      (scriptName.startsWith('target') ? 'target'
        : scriptName.startsWith('walmart') ? 'walmart'
          : scriptName.startsWith('topps') ? 'topps'
            : scriptName.startsWith('pbandai') ? 'pbandai'
              : scriptName.startsWith('riot') ? 'riot'
                : scriptName.startsWith('pokemoncenter') ? 'pokemoncenter'
                  : scriptName.startsWith('icloud') ? 'icloud-hme'
                    : 'outlook');
    const meta = {
      taskId: config?.taskId || config?.accountId,
      slotIndex: typeof config?.slotIndex === 'number' ? config.slotIndex : undefined,
      retailer,
      email: config?.email,
      pid: child.pid
    };
    logger.log({
      source: 'runner',
      event: 'worker.spawn',
      ...meta,
      data: {
        pythonExe,
        script: scriptName,
        headless: config?.headless,
        proxy: redactProxyLine(config?.proxy || ''),
        hasImap: Boolean(config?.imap?.email),
        imapServer: config?.imap?.server || undefined,
        hasOtpEndpoint: Boolean(config?.otpEndpoint?.url),
        hasSmsEndpoint: Boolean(config?.smsEndpoint?.baseUrl),
        smsProvider: config?.smsEndpoint?.providerName || undefined,
        attempt: config?.attempt,
        maxAttempts: config?.maxAttempts,
        warmupEnabled: config?.warmupEnabled
      }
    });

    const attachLineLogger = (stream, eventName) => {
      if (!stream) return;
      let buf = '';
      stream.on('data', chunk => {
        if (!logger.isActive()) return;
        buf += chunk.toString('utf8');
        const lines = buf.split(/\r?\n/);
        buf = lines.pop() || '';
        for (const raw of lines) {
          const trimmed = raw.trim();
          if (!trimmed) continue;
          const stageMatch = trimmed.match(/^STATUS:\s*(\S+)\s*(.*)$/);
          logger.log({
            source: eventName === 'worker.stderr' ? 'worker-stderr' : 'worker-stdout',
            event: eventName,
            ...meta,
            ...(stageMatch ? { stage: stageMatch[1] } : {}),
            data: { line: trimmed }
          });
        }
      });
      stream.once('end', () => {
        const trimmed = buf.trim();
        if (trimmed && logger.isActive()) {
          logger.log({
            source: eventName === 'worker.stderr' ? 'worker-stderr' : 'worker-stdout',
            event: eventName,
            ...meta,
            data: { line: trimmed }
          });
        }
        buf = '';
      });
    };

    attachLineLogger(child.stdout, 'worker.stdout');
    attachLineLogger(child.stderr, 'worker.stderr');
    child.once('error', err => {
      logger.log({
        source: 'runner',
        event: 'worker.error',
        ...meta,
        data: { message: err?.message || String(err) }
      });
    });
    child.once('close', (code, signal) => {
      logger.log({
        source: 'runner',
        event: 'worker.exit',
        ...meta,
        exitCode: typeof code === 'number' ? code : undefined,
        signal: signal || undefined,
        durationMs: Date.now() - spawnStartedAt
      });
    });
  }

  if (child.stdin) {
    child.stdin.on('error', () => {});
    try {
      child.stdin.end(JSON.stringify(config) + '\n', 'utf8');
    } catch {
      // ignore EPIPE if process exits immediately
    }
  }
  return child;
}

async function pruneDirectoryFiles(dirPath, { pattern, maxFiles = 60, maxAgeMs = 7 * 86400_000, now = Date.now() } = {}) {
  if (!dirPath || !existsSync(dirPath)) return 0;
  let removed = 0;
  try {
    const names = await readdir(dirPath);
    const matching = [];
    for (const name of names) {
      if (pattern && !pattern.test(name)) continue;
      const fullPath = path.join(dirPath, name);
      try {
        const info = await stat(fullPath);
        if (!info.isFile()) continue;
        matching.push({ fullPath, mtimeMs: info.mtimeMs });
      } catch {
        // ignore races
      }
    }
    matching.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (let i = 0; i < matching.length; i++) {
      const item = matching[i];
      if (i >= maxFiles || (now - item.mtimeMs) > maxAgeMs) {
        try {
          await rm(item.fullPath, { force: true });
          removed++;
        } catch {
          // ignore locked files
        }
      }
    }
  } catch {
    // ignore missing/unreadable dirs
  }
  return removed;
}

async function pruneStaleDiagnostics({ runtimeDir, maxFiles = 60, maxAgeMs = 7 * 86400_000, now = Date.now() } = {}) {
  const tempRoot = process.env.TEMP || process.env.TMP || os.tmpdir();
  const diagDir = path.join(tempRoot, 'habibi-diag');
  const recordingsDir = runtimeDir ? path.join(runtimeDir, 'walmart-recordings') : null;
  let removed = 0;
  removed += await pruneDirectoryFiles(diagDir, {
    pattern: /\.(png|txt|html|log)$/i,
    maxFiles,
    maxAgeMs,
    now
  });
  if (recordingsDir) {
    removed += await pruneDirectoryFiles(recordingsDir, {
      pattern: /^walmart-(signup|diag)-.*\.(log|html|png)$/i,
      maxFiles,
      maxAgeMs,
      now
    });
  }
  // Clean up any legacy temp config JSONs older than 1 hour left by earlier versions/crashes
  removed += await pruneDirectoryFiles(os.tmpdir(), {
    pattern: /^habibi-[a-z0-9-]+-config-[0-9a-f-]+\.json$/i,
    maxFiles: 0,
    maxAgeMs: 60 * 60_000,
    now
  });
  return removed;
}

function runWithSetupMutex(targetDir, kind, { signal, emitStatus }, executor) {
  if (signal?.aborted) {
    return Promise.reject(new Error('Task was cancelled.'));
  }
  const normalizedDir = path.resolve(targetDir);
  const dedupKey = `${normalizedDir}::${kind}`;
  let shared = activeSetupRuns.get(dedupKey);
  if (!shared) {
    const internalController = new AbortController();
    const subscribers = new Set();
    const broadcastStatus = (stage, message) => {
      for (const sub of subscribers) {
        if (sub.emitStatus) {
          try { sub.emitStatus(stage, message); } catch { /* ignore */ }
        }
      }
    };
    // Serialize distinct setup kinds on the same runtimeDir so signup & chromium
    // never concurrently mutate the same venv directory.
    const previous = setupDirQueues.get(normalizedDir) || Promise.resolve();
    const runPromise = previous
      .catch(() => {})
      .then(() => executor({ signal: internalController.signal, emitStatus: broadcastStatus }));
    const settled = runPromise.finally(() => {
      if (activeSetupRuns.get(dedupKey) === shared) activeSetupRuns.delete(dedupKey);
      if (setupDirQueues.get(normalizedDir) === settled) setupDirQueues.delete(normalizedDir);
    });
    setupDirQueues.set(normalizedDir, settled);
    shared = { promise: runPromise, controller: internalController, subscribers };
    activeSetupRuns.set(dedupKey, shared);
  }

  return new Promise((resolve, reject) => {
    const sub = { emitStatus };
    shared.subscribers.add(sub);
    let finished = false;
    const onAbort = () => {
      if (finished) return;
      finished = true;
      shared.subscribers.delete(sub);
      // Only abort the underlying setup if NO other active slots are waiting on it.
      if (shared.subscribers.size === 0) {
        try { shared.controller.abort(); } catch { /* ignore */ }
      }
      reject(new Error('Task was cancelled.'));
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    shared.promise.then(
      value => {
        if (finished) return;
        finished = true;
        shared.subscribers.delete(sub);
        if (signal) signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      err => {
        if (finished) return;
        finished = true;
        shared.subscribers.delete(sub);
        if (signal) signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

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
      'import sys; sys.exit(1) if sys.version_info < (3, 10) else print(sys.executable)'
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

async function ensureSignupPython({ runtimeDir, signal, emitStatus } = {}) {
  const targetDir = runtimeDir || path.join(os.tmpdir(), 'habibi-signup-runtime');
  return runWithSetupMutex(targetDir, 'signup', { signal, emitStatus }, ({ signal: sharedSignal, emitStatus: sharedEmit }) =>
    ensureSignupPythonUnlocked({ runtimeDir: targetDir, signal: sharedSignal, emitStatus: sharedEmit })
  );
}

async function ensureSignupPythonUnlocked({ runtimeDir, signal, emitStatus }) {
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
  const targetDir = runtimeDir || path.join(os.tmpdir(), 'habibi-signup-runtime');
  return runWithSetupMutex(targetDir, 'chromium', { signal, emitStatus }, ({ signal: sharedSignal, emitStatus: sharedEmit }) =>
    ensureLoginChromiumPythonUnlocked({ runtimeDir: targetDir, signal: sharedSignal, emitStatus: sharedEmit })
  );
}

async function ensureLoginChromiumPythonUnlocked({ runtimeDir, signal, emitStatus } = {}) {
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
    // Delegate Python 3 installation/discovery inside the same lock (avoid re-entrant deadlock)
    const resolved = await ensureSignupPythonUnlocked({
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
      taskId: task.id,
      slotIndex: Number.isInteger(task.slotIndex) ? Math.max(0, task.slotIndex) : 0,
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
      // Machine identity: the worker keeps a persistent, pre-warmed Firefox profile per account
      // under <runtimeDir>/outlook-recordings, so retries look like the same PC coming back
      // instead of a brand-new device on a new IP every ten seconds.
      runtimeDir: runtimeDir || null,
      // Strict session isolation (default): every attempt launches a brand-new browser context
      // with an empty cookie jar / cache / history. Set task.sessionIsolation = 'persistent' to
      // opt back into the warm on-disk profile above.
      sessionIsolation: task.sessionIsolation || 'strict',
      profileMode: task.profileMode || 'per-account',
      // A US signup presents `locale: en-US` and invisible_core derives the session clock from
      // the egress IP, so the worker refuses to start on a non-US clock (failure code
      // `exit_region`, refunded and rotated by the queue) BEFORE it contacts Microsoft. This flag
      // is the logged escape hatch for direct/local diagnostics on a non-US machine; it must not
      // be set for pooled production tasks.
      allowNonUsExit: Boolean(task.allowNonUsExit),
      profileDir: task.profileDir || null,
      sharedProfileDir: task.sharedProfileDir || null,
      attempt: Number.isFinite(Number(task.attempt)) ? Math.max(1, Number(task.attempt)) : 1,
      maxAttempts: Number.isFinite(Number(task.maxAttempts)) ? Math.max(1, Number(task.maxAttempts)) : 3,
      showBrowserSignalPath
    };

    void pruneStaleDiagnostics({ runtimeDir }).catch(() => {});

    let pythonExe;
    try {
      const resolved = await ensureSignupPython({ runtimeDir, signal, emitStatus });
      pythonExe = resolved.pythonExe;
    } catch (setupErr) {
      reject(setupErr);
      return;
    }

    const cleanUp = async () => {
      try {
        await rm(tempWorkerPath, { force: true });
        await rm(showBrowserSignalPath, { force: true });
      } catch {
        // ignore
      }
    };

    try {
      const workerSource = packedHelper
        ? gunzipSync(Buffer.from(packedHelper, 'base64')).toString('utf8')
        : await readFile(scriptPath, 'utf8');
      await writeFile(tempWorkerPath, workerSource, { encoding: 'utf8', mode: 0o600 });
    } catch (writeErr) {
      await cleanUp();
      reject(new Error(`Could not prepare signup task files: ${writeErr.message}`));
      return;
    }

    let child;
    try {
      emitStatus('starting', 'Starting account creation worker...');
      child = spawnPipedWorker(pythonExe, tempWorkerPath, config);
    } catch (spawnErr) {
      await cleanUp();
      reject(new Error(`Failed to launch account creation worker: ${spawnErr.message}`));
      return;
    }

    const abortHandler = () => {
      void killProcessTree(child);
    };

    if (signal) {
      signal.addEventListener('abort', abortHandler, { once: true });
    }

    let buffer = '';
    let stderrBuffer = '';
    let lastStage = 'starting';
    let lastFailureMessage = '';
    let lastFailureCode = null;
    let lastFailureIsolation = null;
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
            // Which session shape the failed attempt presented. `strict` means the retry will NOT
            // share it (fresh cookie jar), which is what decides whether keeping the exit IP is
            // still a sensible retry, so it has to survive to the queue.
            if (payload && typeof payload.isolation === 'string') {
              lastFailureIsolation = payload.isolation;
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
          if (stage === 'failed' || stage === 'error' || stage === 'proxy_blocked' || stage === 'blocked' || stage === 'risk_block') {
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
        // Exit 2 is the worker's "MSA refused this session" code (`SignupBlockedError`/risk gate).
        // If the RESULT line was lost - truncated stdout, a crash mid-flush - the queue used to get
        // `undefined` and normalise it to `unknown`, then decide the retry policy on a guess.
        const fallbackCode = code === 2 ? 'blocked_risk' : null;
        if (lastFailureCode) failure.code = lastFailureCode;
        else if (fallbackCode) failure.code = fallbackCode;
        failure.isolation = lastFailureIsolation || config.sessionIsolation;
        reject(failure);
      }
    });
  });
}

module.exports = {
  runSignupTask,
  ensureSignupPython,
  ensureLoginChromiumPython,
  runWithSetupMutex,
  killProcessTree,
  spawnPipedWorker,
  pruneDirectoryFiles,
  pruneStaleDiagnostics
};
