const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const {
  createCreatorTestLogger,
  setGlobalTestLogger,
  redactString,
  redactProxyLine,
  sanitizeValue
} = require('../desktop/creator-test-logger.cjs');
const { spawnPipedWorker } = require('../desktop/signup-task.cjs');

function findPythonExe() {
  const candidates = process.platform === 'win32' ? ['python', 'python3'] : ['python3', 'python'];
  for (const cmd of candidates) {
    const check = spawnSync(cmd, ['--version'], { stdio: 'ignore' });
    if (check.status === 0) return cmd;
  }
  return null;
}

test('secret redaction scrubs passwords, proxy auth, query tokens, and CREDENTIALS lines', () => {
  assert.equal(
    redactProxyLine('203.0.113.5:8080:alice:TopSecret99'),
    '203.0.113.5:8080:<redacted>'
  );
  assert.equal(
    redactProxyLine('http://alice:TopSecret99@203.0.113.5:8080'),
    'http://alice:[REDACTED]@203.0.113.5:8080'
  );
  assert.equal(
    redactProxyLine('socks5://bob:SocksSecret!@isp.example.com:1080'),
    'socks5://bob:[REDACTED]@isp.example.com:1080'
  );

  const queryRedacted = redactString('GET http://127.0.0.1:9999/otp?token=LiveOtpTok123&api_key=SmsKey999');
  assert.ok(!queryRedacted.includes('LiveOtpTok123'));
  assert.ok(!queryRedacted.includes('SmsKey999'));
  assert.ok(queryRedacted.includes('token=[REDACTED]'));
  assert.ok(queryRedacted.includes('api_key=[REDACTED]'));

  const credLine = redactString('CREDENTIALS: {"password":"MyPassword123!","username":"user_abc","phone":"5550199"}');
  assert.ok(!credLine.includes('MyPassword123!'));
  assert.ok(credLine.includes('"username":"user_abc"'));
  assert.ok(credLine.includes('[REDACTED:'));

  const sanitized = sanitizeValue({
    email: 'test@outlook.com',
    password: 'PlainPassword!',
    appPassword: 'AppSecretPassword',
    proxy: '198.51.100.2:9000:u1:ProxyPass1',
    nested: {
      refreshToken: 'rt_secret_xyz',
      apiKey: 'ak_secret_xyz',
      cookie: 'session=secret_cookie',
      cvv: '999',
      safe: 'visible'
    },
    lastLogs: [{ stage: 'a' }, { stage: 'b' }]
  });
  const dump = JSON.stringify(sanitized);
  assert.ok(!dump.includes('PlainPassword!'));
  assert.ok(!dump.includes('AppSecretPassword'));
  assert.ok(!dump.includes('ProxyPass1'));
  assert.ok(!dump.includes('rt_secret_xyz'));
  assert.ok(!dump.includes('ak_secret_xyz'));
  assert.ok(!dump.includes('secret_cookie'));
  assert.ok(!dump.includes('999'));
  assert.equal(sanitized.email, 'test@outlook.com');
  assert.equal(sanitized.proxy, '198.51.100.2:9000:<redacted>');
  assert.equal(sanitized.nested.safe, 'visible');
  assert.equal(sanitized.lastLogs, '[2 log entries]');
});

test('session lifecycle writes JSONL, timeline, summary counters, provider rollups, and notes', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'habibi-test-logger-'));
  try {
    const logger = createCreatorTestLogger({ defaultBaseDir: tmpDir });
    assert.equal(logger.isActive(), false);
    assert.equal(logger.log({ source: 'ui', event: 'ignored_before_start' }), null);

    const started = logger.start({
      label: 'Concurrency Audit',
      sessionId: 'session-test-001',
      appVersion: '2.9.54',
      disableHeartbeat: true
    });
    assert.equal(started.active, true);
    assert.equal(started.id, 'session-test-001');

    logger.log({
      source: 'queue',
      event: 'queue.start_batch',
      retailer: 'outlook',
      data: { runnableCount: 6, staggerSeconds: 5 }
    });
    logger.log({
      source: 'ipc',
      event: 'slot.allocated',
      taskId: 't-1',
      slotIndex: 0,
      retailer: 'outlook',
      email: 'one@outlook.com'
    });
    logger.log({
      source: 'ipc',
      event: 'slot.allocated',
      taskId: 't-2',
      slotIndex: 1,
      retailer: 'outlook',
      email: 'two@outlook.com'
    });
    logger.log({
      source: 'ipc',
      event: 'proxy.collision_rotated',
      taskId: 't-2',
      slotIndex: 1,
      retailer: 'outlook',
      email: 'two@outlook.com'
    });
    logger.log({
      source: 'queue',
      event: 'queue.stop_queue',
      retailer: 'outlook',
      data: { activeCount: 2, clearedQueuedCount: 4 }
    });
    logger.log({
      source: 'queue',
      event: 'queue.show_browser',
      taskId: 't-1',
      retailer: 'outlook'
    });
    logger.log({
      source: 'runner',
      event: 'worker.progress',
      taskId: 't-1',
      slotIndex: 0,
      retailer: 'outlook',
      email: 'one@outlook.com',
      stage: 'completed',
      data: { status: 'completed', message: 'Created outlook mailbox' }
    });
    logger.log({
      source: 'runner',
      event: 'worker.progress',
      taskId: 't-3',
      slotIndex: 1,
      retailer: 'target',
      email: 'three@outlook.com',
      stage: 'failed',
      data: { status: 'failed', code: 'captcha', message: 'Captcha required' }
    });
    logger.log({
      source: 'mail',
      event: 'mail.connect_start',
      email: 'one@outlook.com'
    });
    logger.log({
      source: 'mail',
      event: 'mail.connect_done',
      email: 'one@outlook.com',
      data: { connected: true }
    });

    const noteEntry = logger.addNote('Stopped 4 queued tasks after 25s');
    assert.ok(noteEntry);

    const stopped = logger.stop('test_complete');
    assert.equal(stopped.active, false);
    assert.ok(stopped.lastSession);

    const jsonlRaw = fs.readFileSync(started.jsonlPath, 'utf8').trim();
    const lines = jsonlRaw.split(/\r?\n/).map(line => JSON.parse(line));
    assert.ok(lines.length >= 12);
    for (let i = 1; i < lines.length; i++) {
      assert.equal(lines[i].seq, lines[i - 1].seq + 1);
    }

    const timeline = fs.readFileSync(started.timelinePath, 'utf8');
    assert.ok(timeline.includes('session.start'));
    assert.ok(timeline.includes('Stopped 4 queued tasks after 25s'));
    assert.ok(timeline.includes('session.stop'));

    const summary = JSON.parse(fs.readFileSync(started.summaryPath, 'utf8'));
    assert.equal(summary.sessionId, 'session-test-001');
    assert.ok(summary.stoppedAt);
    assert.equal(summary.counters.stopQueueClicks, 1);
    assert.equal(summary.counters.showBrowserClicks, 1);
    assert.equal(summary.counters.proxyCollisions, 1);
    assert.equal(summary.counters.mailConnectAttempts, 1);
    assert.equal(summary.counters.mailConnectSuccesses, 1);
    assert.equal(summary.byProvider.outlook.completed, 1);
    assert.equal(summary.byProvider.target.failed, 1);
    assert.equal(summary.notes.length, 1);
    assert.equal(summary.notes[0].text, 'Stopped 4 queued tasks after 25s');
    assert.equal(summary.tasks['t-1'].finalStatus, 'completed');
    assert.equal(summary.tasks['t-3'].finalStatus, 'failed');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('spawnPipedWorker captures stdout, stderr, exit code, diagnostic artifacts, and redacts secrets', async t => {
  const pythonExe = findPythonExe();
  if (!pythonExe) {
    t.skip('No Python runtime found on PATH');
    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'habibi-worker-log-'));
  const scriptPath = path.join(tmpDir, 'riot-mock-worker.py');
  const diagPngPath = path.join(tmpDir, 'mock-failure.png');
  const fakePngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02, 0x03]);
  fs.writeFileSync(diagPngPath, fakePngBytes);

  const pyScript = [
    'import json, sys',
    'raw = sys.stdin.read()',
    'cfg = json.loads(raw)',
    'print("STATUS: starting Launching mock Riot browser", flush=True)',
    'print("STATUS: proxy_ok Connected via 198.51.100.10:8080:proxyUser:proxyPass99", flush=True)',
    `print("STATUS: diag ${diagPngPath.replace(/\\/g, '\\\\')} | https://merch.riotgames.com/signup", flush=True)`,
    'print(\'CREDENTIALS: {"password":"SuperSecretPassword!99","username":"riot_demo"}\', flush=True)',
    'print("Warning: proxy failed at http://u1:SecretProxyPass@198.51.100.10:8080", file=sys.stderr, flush=True)',
    'print("STATUS: completed Account ready", flush=True)'
  ].join('\n');
  fs.writeFileSync(scriptPath, pyScript, 'utf8');

  const logger = createCreatorTestLogger({ defaultBaseDir: tmpDir });
  setGlobalTestLogger(logger);

  try {
    const started = logger.start({
      label: 'Worker Capture Test',
      sessionId: 'session-worker-001',
      disableHeartbeat: true
    });

    const child = spawnPipedWorker(pythonExe, scriptPath, {
      taskId: 'riot-task-42',
      slotIndex: 1,
      retailer: 'riot',
      email: 'demo@outlook.com',
      password: 'TopSecretConfigPass!',
      proxy: '198.51.100.10:8080:proxyUser:proxyPass99',
      headless: true,
      attempt: 1,
      maxAttempts: 3
    });

    await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', code => {
        try {
          assert.equal(code, 0);
          resolve();
        } catch (err) {
          reject(err);
        }
      });
    });

    // Allow stream end listeners to flush before stopping.
    await new Promise(resolve => setTimeout(resolve, 100));
    logger.stop('worker_test_done');

    const jsonlText = fs.readFileSync(started.jsonlPath, 'utf8');
    const timelineText = fs.readFileSync(started.timelinePath, 'utf8');
    const summaryText = fs.readFileSync(started.summaryPath, 'utf8');
    const allOutput = `${jsonlText}\n${timelineText}\n${summaryText}`;

    // Zero plaintext secret leakage anywhere on disk.
    for (const secret of ['SuperSecretPassword!99', 'proxyPass99', 'SecretProxyPass', 'TopSecretConfigPass!']) {
      assert.ok(!allOutput.includes(secret), `Secret leaked in logs: ${secret}`);
    }

    const events = jsonlText.trim().split(/\r?\n/).map(line => JSON.parse(line));
    const names = new Set(events.map(e => e.event));
    assert.ok(names.has('worker.spawn'));
    assert.ok(names.has('worker.stdout'));
    assert.ok(names.has('worker.stderr'));
    assert.ok(names.has('diag.artifact'));
    assert.ok(names.has('worker.exit'));

    const spawnEvent = events.find(e => e.event === 'worker.spawn');
    assert.equal(spawnEvent.retailer, 'riot');
    assert.equal(spawnEvent.slotIndex, 1);
    assert.equal(spawnEvent.data.script, 'riot-mock-worker.py');
    assert.equal(spawnEvent.data.proxy, '198.51.100.10:8080:<redacted>');

    const exitEvent = events.find(e => e.event === 'worker.exit');
    assert.equal(exitEvent.exitCode, 0);
    assert.equal(typeof exitEvent.durationMs, 'number');

    const diagEvent = events.find(e => e.event === 'diag.artifact');
    assert.ok(diagEvent?.data?.copiedPath);
    assert.ok(fs.existsSync(diagEvent.data.copiedPath));
    assert.deepEqual(fs.readFileSync(diagEvent.data.copiedPath), fakePngBytes);
  } finally {
    setGlobalTestLogger(null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
