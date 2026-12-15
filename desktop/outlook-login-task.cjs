const { spawn } = require('node:child_process');
const { readFile } = require('node:fs/promises');
const { existsSync } = require('node:fs');
const { gunzipSync } = require('node:zlib');
const path = require('node:path');
const { ensureLoginChromiumPython, killProcessTree } = require('./signup-task.cjs');
const { emitTestLog } = require('./creator-test-logger.cjs');

const messages = {
  browser: 'Opening Microsoft sign-in in minimized Chromium…',
  browser_visible: 'Opening Microsoft sign-in in a visible Chromium window…',
  browser_reused: 'Starting a fresh Microsoft authorization in this account’s browser session…',
  email_ready: 'Waiting for Microsoft’s sign-in address field and Next button…',
  email: 'Entering the Outlook address…',
  email_transition: 'Waiting for Microsoft to accept the Outlook address…',
  email_sent: 'Waiting for Microsoft…',
  password_ready: 'Waiting for Microsoft’s password field…',
  password: 'Entering the saved Outlook password…',
  password_transition: 'Waiting for Microsoft to accept the password…',
  password_filled: 'Waiting for Microsoft’s Next button…',
  password_sent: 'Waiting for Microsoft…',
  backup_choice: 'Waiting for the matching backup email option…',
  backup: 'Entering the configured backup address…',
  backup_transition: 'Waiting for Microsoft to confirm the backup email challenge…',
  method_sent: 'Waiting for Microsoft…',
  backup_filled: 'Waiting for Microsoft’s Send code button…',
  backup_sent: 'Waiting for Microsoft…',
  code_inbox_ready: 'Checking the backup inbox before requesting a new verification code…',
  code: 'Waiting for a matching code in the backup inbox…',
  code_before_request: 'Waiting for a new code email; the available code messages predate this request…',
  code_wrong_account: 'A code email names another Microsoft account. Waiting for this account’s code…',
  code_unidentified_account: 'A code email does not identify this account in the shared backup inbox. Waiting for a matching code…',
  code_unrecognized: 'A matching backup email arrived, but its verification code format was not recognized…',
  code_ambiguous: 'Multiple different codes match this request. Waiting without guessing which code to enter…',
  code_ready: 'Waiting for the verification-code controls…',
  code_auto: 'Waiting for Microsoft to verify the code automatically…',
  code_explicit: 'Waiting for Microsoft to verify the submitted code…',
  stay_ready: 'Waiting for Microsoft’s stay-signed-in controls…',
  stay_transition: 'Waiting for Microsoft after the stay-signed-in prompt…',
  reauth_ready: 'Waiting for Microsoft’s sign-in control…',
  reauth_transition: 'Waiting for Microsoft after the repeat sign-in prompt…',
  consent_ready: 'Approving Habibi Cart’s Outlook permissions…',
  consent_owner: 'Sign-in is complete. Review and approve the requested Outlook permissions in the managed browser, or cancel here.',
  consent_transition: 'Waiting for Microsoft to return after consent…',
  owner: 'Microsoft needs the account owner. Finish the prompts in the managed browser within five minutes, or cancel here.',
  submitted: 'Waiting for Microsoft…',
  stay_sent: 'Waiting for Microsoft…',
  reauth_sent: 'Waiting for Microsoft…',
  consent_sent: 'Waiting for Microsoft…',
  returned: 'Waiting for Habibi Cart to receive Microsoft’s callback…'
};

const pageLabels = {
  EMAIL: 'the Outlook email field',
  PASSWORD: 'the password field',
  EMAIL_METHOD_SELECTION: 'the backup email choice',
  EMAIL_VERIFICATION: 'the backup email confirmation',
  CODE: 'the verification-code page',
  KMSI: 'the stay-signed-in prompt',
  REAUTHENTICATION: 'a repeat sign-in prompt',
  MANUAL_CHALLENGE: 'an account-owner security check',
  PASSWORD_CHANGE_REQUIRED: 'a required password change',
  PASSWORD_RECOVERY: 'Microsoft account recovery',
  RECOVERY_METHOD_SELECTION: 'an account recovery method',
  LOOKUP_ERROR: 'an account lookup error',
  RATE_LIMIT: 'a Microsoft rate limit',
  SERVICE_ERROR: 'a Microsoft service error',
  UNKNOWN: 'an unrecognized Microsoft page',
  UNEXPECTED_DESTINATION: 'an unexpected browser destination'
};

const completedSteps = {
  email_sent: 'the Outlook address was submitted',
  password_filled: 'the password field was filled',
  password_sent: 'the password was submitted',
  backup_filled: 'the backup address was entered',
  method_sent: 'the matching backup email option was selected',
  backup_sent: 'the backup email option was submitted',
  submitted: 'the verification code was submitted',
  stay_sent: 'the stay-signed-in prompt was completed',
  reauth_sent: 'the repeat sign-in prompt was continued',
  consent_sent: 'Habibi Cart’s Outlook access was approved'
};

function defaultLoginPythonCommand() {
  if (process.platform === 'win32') {
    return { cmd: 'py', args: ['-3'] };
  }
  for (const candidate of [
    '/opt/homebrew/bin/python3',
    '/usr/local/bin/python3',
    '/Library/Frameworks/Python.framework/Versions/Current/bin/python3',
    '/usr/bin/python3'
  ]) {
    if (existsSync(candidate)) return { cmd: candidate, args: [] };
  }
  return { cmd: 'python3', args: [] };
}

function createSession(script, { aycdDirectory, login, pythonExe }) {
  const env = { ...process.env };
  delete env.DEBUG;
  delete env.PWDEBUG;
  // Python cannot open a packaged Electron asar path. Send the source over the private pipe
  // so the worker also fits within command-line length limits on every OS.
  const bootstrap = [
    'import json, os, sys',
    'def read_lines():',
    '    pending = b""',
    '    while chunk := os.read(sys.stdin.fileno(), 8192):',
    '        *lines, pending = (pending + chunk).split(b"\\n")',
    '        yield from lines',
    'pipe = read_lines()',
    'exec(compile(json.loads(next(pipe)), "outlook-login-task.py", "exec"))'
  ].join('\n');
  const pythonCmd = pythonExe ? { cmd: pythonExe, args: [] } : defaultLoginPythonCommand();
  const child = spawn(pythonCmd.cmd, [...pythonCmd.args, '-E', '-B', '-X', 'utf8', '-c', bootstrap], {
    env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, detached: process.platform !== 'win32'
  });
  emitTestLog({
    source: 'mail-connect',
    event: 'login_worker.spawn',
    pid: child.pid,
    data: { python: pythonCmd.cmd, script: 'outlook-login-task.py' }
  });
  const attempts = new Map();
  let sequence = 0;
  let showNext = false;
  let closed = false;
  let killTimer;
  let line = '';
  const send = command => {
    if (!closed && !child.stdin.destroyed) child.stdin.write(JSON.stringify(command) + '\n');
  };
  const finish = (id, code) => {
      const attempt = attempts.get(id);
      if (!attempt) return;
      attempts.delete(id);
      const { signal, stop, timer, resolve, reject, latestStage, lastPage, lastCompleted, proxyErrorCode } = attempt;
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      if (signal.aborted) { resolve(); return; }
      const failures = {
        1: 'The managed browser could not continue. Use Choose Microsoft account to sign in in your regular browser.',
        2: 'Could not load the AYCD Login Task. Check the AYCD desktop folder, Python, and Playwright.',
        3: 'Could not start Playwright Chromium. Check the Chromium installation used by AYCD.',
        4: 'The AYCD browser lost the Microsoft sign-in page. Use Choose Microsoft account to finish in your regular browser.',
        5: `The proxy picked for this task could not reach Microsoft${proxyErrorCode ? ` (${proxyErrorCode})` : ''}.`,
        6: `The unattended Login Task stopped at ${lastPage ?? 'a Microsoft prompt'}${lastCompleted ? ` after ${lastCompleted}` : ''}.`,
        7: 'Microsoft is asking the account owner to approve Habibi Cart’s access.',
        8: 'The task could not read the linked backup inbox or verify its message freshness. Try Open backup inbox to check the connection.',
        9: 'Microsoft rejected the saved Outlook password.',
        10: 'A matching verification code did not arrive in the linked inbox within five minutes.',
        11: 'Microsoft showed the password page, but the task could not find a single editable password field.',
        12: 'The task found Microsoft’s password field, but the page did not retain the entered password.',
        13: 'The task filled the password field, but Microsoft’s Next button could not be activated.',
        14: 'The task activated Next, but Microsoft stayed on the password page.',
        15: 'Microsoft requested a backup email. Save the full backup address and link the inbox that receives its codes on this Outlook row.',
        16: 'Microsoft’s email choices did not contain one clear match for the saved Backup email address.',
        18: 'Microsoft asked for an Outlook password. Save it under Edit account or use Choose Microsoft account.',
        19: 'Microsoft showed backup email confirmation, but the task could not find one editable backup email field.',
        20: 'Microsoft showed the backup email form, but the task could not submit the configured backup address.',
        21: 'Microsoft rejected the verification code or said it had expired.',
        22: 'Microsoft rate-limited sign-in. Wait for Microsoft to allow another attempt.',
        23: 'Microsoft could not complete sign-in because of a service error.',
        24: 'Microsoft could not find this account. Check its Outlook address.',
        25: 'The managed window could not continue this prompt. Use Choose Microsoft account in your regular browser.',
        26: 'Microsoft stayed on the verification-code screen. Retry or finish in your regular browser.',
        27: 'The managed approval window was closed. The request ended; you can try again.'
      };
      const afterCode = ['code_auto', 'code_explicit', 'submitted', 'returned'].includes(latestStage);
      const err = new Error(failures[code] ?? (afterCode
        ? 'The AYCD browser closed after code submission, before Habibi Cart received Microsoft’s callback.'
        : 'The AYCD sign-in window closed before Microsoft connected the mailbox.'));
      if (code === 5) {
        err.code = 'PROXY_CONNECTION_FAILED';
        if (proxyErrorCode) err.proxyErrorCode = proxyErrorCode;
      }
      reject(err);
  };
  const close = () => {
    if (closed) return;
    send({ command: 'close' });
    closed = true;
    child.stdin.end();
    killTimer = setTimeout(() => { void killProcessTree(child); }, 4000).unref();
  };
  child.stdin.on('error', () => {});
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    line += chunk;
    const entries = line.split('\n');
    line = entries.pop().slice(0, 256);
    for (const entry of entries) {
      const [, id, stage] = entry.trim().match(/^(\d+) ([\w:]+)$/) ?? [];
      const attempt = attempts.get(Number(id));
      if (!attempt) continue;
      if (stage.startsWith('done:')) {
        emitTestLog({
          source: 'mail-connect',
          event: 'login_worker.done',
          pid: child.pid,
          stage,
          data: { attemptSeq: Number(id), exitCode: Number(stage.slice(5)), lastStage: attempt.latestStage, lastPage: attempt.lastPage }
        });
        finish(Number(id), Number(stage.slice(5)));
      } else if (Object.hasOwn(messages, stage)) {
        attempt.latestStage = stage;
        if (Object.hasOwn(completedSteps, stage)) attempt.lastCompleted = completedSteps[stage];
        emitTestLog({
          source: 'mail-connect',
          event: 'login_worker.stage',
          pid: child.pid,
          stage,
          data: { attemptSeq: Number(id), message: messages[stage] }
        });
        if (!attempt.signal.aborted) attempt.onStatus({
          wait: messages[stage], lastCompleted: completedSteps[stage], manual: stage === 'owner' || stage === 'consent_owner'
        });
      } else if (stage.startsWith('proxy_error:')) {
        attempt.proxyErrorCode = stage.slice(12);
        emitTestLog({
          source: 'mail-connect',
          event: 'login_worker.proxy_error',
          pid: child.pid,
          data: { attemptSeq: Number(id), proxyErrorCode: attempt.proxyErrorCode }
        });
      } else if (stage.startsWith('page:')) {
        const page = stage.slice(5);
        attempt.lastPage = Object.hasOwn(pageLabels, page) ? pageLabels[page] : undefined;
      }
    }
  });
  child.once('error', () => {
    closed = true;
    for (const id of attempts.keys()) finish(id, 2);
  });
  child.once('close', code => {
    closed = true;
    clearTimeout(killTimer);
    for (const id of attempts.keys()) finish(id, code ?? 1);
  });
  send(script);
  send({ aycdDirectory, proxy: login.proxy, showWindow: login.showWindow });
  return {
    get closed() { return closed; },
    close,
    show() {
      if (attempts.has(sequence) && !attempts.get(sequence).signal.aborted) send({ command: 'show', id: sequence });
      else showNext = true;
    },
    run({ url, login: { proxy, ...details }, signal, onStatus }) {
      signal.throwIfAborted();
      const id = ++sequence;
      return new Promise((resolve, reject) => {
        const attempt = { signal, onStatus, resolve, reject, stop: () => {
          send({ command: 'stop', id });
          attempt.timer = setTimeout(close, 12_000).unref();
        } };
        attempts.set(id, attempt);
        signal.addEventListener('abort', attempt.stop, { once: true });
        send({ command: 'run', id, url, ...details, hasProxy: Boolean(proxy), showWindow: showNext || details.showWindow });
        showNext = false;
      });
    }
  };
}

async function openAycdLoginTask({ aycdDirectory, runtimeDir, url, login, signal, onStatus, session, onSession }) {
  signal.throwIfAborted();
  if (!session || session.closed) {
    const packedHelper = typeof __PACKED_OUTLOOK_HELPER__ === 'string' ? __PACKED_OUTLOOK_HELPER__ : null;
    const script = packedHelper
      ? gunzipSync(Buffer.from(packedHelper, 'base64')).toString('utf8')
      : await readFile(path.join(__dirname, 'outlook-login-task.py'), 'utf8');
    signal.throwIfAborted();
    let pythonExe;
    if (runtimeDir) {
      try {
        pythonExe = await ensureLoginChromiumPython({
          runtimeDir,
          signal,
          emitStatus: (_stage, message) => {
            if (onStatus && !signal.aborted) onStatus({ wait: message });
          }
        });
      } catch {
        // Fall back to default system Python command so standard error reporting handles missing runtimes.
      }
      signal.throwIfAborted();
    }
    session = createSession(script, { aycdDirectory, login, pythonExe });
  }
  onSession(session);
  await session.run({ url, login, signal, onStatus });
}

module.exports = { openAycdLoginTask };
