const assert = require('node:assert/strict');
const { mkdtemp, readdir, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { createOutlook } = require('../desktop/outlook.cjs');
const { runWithSetupMutex, spawnPipedWorker } = require('../desktop/signup-task.cjs');

function createTestSafeStorage() {
  return {
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => 'test',
    encryptStringAsync: async value => Buffer.from(Buffer.from(value, 'utf8').toString('base64'), 'utf8'),
    decryptStringAsync: async value => ({ result: Buffer.from(value.toString('utf8'), 'base64').toString('utf8') })
  };
}

test('runWithSetupMutex deduplicates identical concurrent setup calls and serializes distinct kinds', async () => {
  const events = [];
  let signupRuns = 0;
  let chromiumRuns = 0;
  const dir = join(tmpdir(), 'habibi-mutex-unit-test');

  const p1 = runWithSetupMutex(dir, 'signup', {}, async () => {
    signupRuns += 1;
    events.push('signup-start');
    await new Promise(resolve => setTimeout(resolve, 40));
    events.push('signup-end');
    return { python: '/venv/python' };
  });
  const p2 = runWithSetupMutex(dir, 'signup', {}, async () => {
    signupRuns += 1;
    return { python: '/should-not-run' };
  });
  const p3 = runWithSetupMutex(dir, 'chromium', {}, async () => {
    chromiumRuns += 1;
    events.push('chromium-start');
    await new Promise(resolve => setTimeout(resolve, 15));
    events.push('chromium-end');
    return { python: '/venv/chromium-python' };
  });

  const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
  assert.equal(signupRuns, 1, 'identical concurrent setup calls share one execution');
  assert.equal(chromiumRuns, 1);
  assert.deepEqual(r1, { python: '/venv/python' });
  assert.deepEqual(r2, { python: '/venv/python' });
  assert.deepEqual(r3, { python: '/venv/chromium-python' });
  assert.deepEqual(events, ['signup-start', 'signup-end', 'chromium-start', 'chromium-end']);
});

test('spawnPipedWorker pipes JSON config via stdin without creating temp config files', async () => {
  const { writeFile } = require('node:fs/promises');
  const scriptDir = await mkdtemp(join(tmpdir(), 'habibi-stdin-worker-'));
  const scriptPath = join(scriptDir, 'echo-config.py');
  await writeFile(
    scriptPath,
    'import json, sys\nd = json.loads(sys.stdin.read())\nprint("ECHO:" + d["secret"] + ":" + str(d["slotIndex"]), flush=True)\n',
    'utf8'
  );
  const before = new Set((await readdir(tmpdir())).filter(name => /^habibi-.*-config-.*\.json$/.test(name)));
  const pythonCmd = process.platform === 'win32' ? 'python' : 'python3';
  try {
    const child = spawnPipedWorker(pythonCmd, scriptPath, { secret: 'TopSecret#123', slotIndex: 1 });
    const output = await new Promise((resolve, reject) => {
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', chunk => { stdout += chunk.toString('utf8'); });
      child.stderr.on('data', chunk => { stderr += chunk.toString('utf8'); });
      child.on('error', reject);
      child.on('close', code => {
        if (code === 0) resolve(stdout.trim());
        else reject(new Error(`Worker exited with code ${code}: ${stderr}`));
      });
    });
    assert.equal(output, 'ECHO:TopSecret#123:1');
    const after = (await readdir(tmpdir())).filter(name => /^habibi-.*-config-.*\.json$/.test(name) && !before.has(name));
    assert.deepEqual(after, [], 'no plaintext config JSON files may be written to os.tmpdir()');
  } finally {
    await rm(scriptDir, { recursive: true, force: true });
  }
});

test('2-slot concurrency allocates distinct slots, enforces distinct exit proxies, avoids serialize deadlock, and isolates per-slot stop', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'habibi-concurrency-test-'));
  const storePath = join(directory, 'accounts.enc');
  const runners = new Map();
  const progressEvents = [];

  const service = createOutlook({
    storePath,
    safeStorage: createTestSafeStorage(),
    maxConcurrentSignupTasks: 2,
    onSignupProgress: ev => progressEvents.push(ev),
    signupTaskRunner: ({ task, slotIndex, signal, onStatus }) => new Promise((resolve, reject) => {
      runners.set(task.id, { task, slotIndex, resolve, reject, aborted: false });
      onStatus?.({ stage: 'starting', message: `Started in slot ${slotIndex}`, timestamp: new Date().toISOString() });
      signal.addEventListener('abort', () => {
        const rec = runners.get(task.id);
        if (rec) rec.aborted = true;
        setTimeout(() => reject(new Error('Task stopped by user')), 20);
      });
    })
  });

  try {
    const { groups } = await service.createProxyGroup('Pool');
    const poolGroup = groups.find(g => g.name === 'Pool');
    assert.ok(poolGroup);
    await service.importProxies({
      groupId: poolGroup.id,
      text: '198.51.100.10:8001:user1:pass1\n198.51.100.11:8002:user2:pass2'
    });
    const allLines = await service.getGroupProxyLines(poolGroup.id);
    assert.equal(allLines.length, 2);

    // Slot 1 starts with proxy #1 (also verifies no re-entrant serialize() deadlock!)
    const r1 = await service.startSignupTask({
      task: {
        id: 't1',
        retailer: 'target',
        email: 'slot1@example.com',
        password: 'Password1!',
        proxy: allLines[0],
        proxyGroupId: poolGroup.id
      }
    });
    assert.equal(r1.started, true);
    assert.equal(r1.slotIndex, 0);
    assert.equal(r1.proxy, allLines[0]);

    // excludeActive filters out Slot 1's in-use exit proxy
    const availableLines = await service.getGroupProxyLines({ groupId: poolGroup.id, excludeActive: true });
    assert.deepEqual(availableLines, [allLines[1]]);

    // Slot 2 requests the SAME proxy #1 but has poolGroup -> automatically rotates to unused proxy #2!
    const r2 = await service.startSignupTask({
      task: {
        id: 't2',
        retailer: 'target',
        email: 'slot2@example.com',
        password: 'Password2!',
        proxy: allLines[0],
        proxyGroupId: poolGroup.id
      }
    });
    assert.equal(r2.started, true);
    assert.equal(r2.slotIndex, 1);
    assert.equal(r2.proxy, allLines[1], 'Slot 2 must not share Slot 1 exit proxy');
    assert.notEqual(runners.get('t1').task.proxy, runners.get('t2').task.proxy);

    // 3rd concurrent task is rejected while both slots are busy
    await assert.rejects(
      () => service.startSignupTask({
        task: { id: 't3', retailer: 'target', email: 'slot3@example.com', password: 'Password3!' }
      }),
      /All 2 browser slots are currently running/
    );

    // Stop Slot 1 ONLY: awaits exitPromise and leaves Slot 2 completely running
    const stopRes = await service.stopSignupTask({ taskId: 't1' });
    assert.equal(stopRes.stopped, true);
    assert.equal(runners.get('t1').aborted, true);
    assert.equal(runners.get('t2').aborted, false);
    assert.deepEqual(service.signupTaskStatus({ taskId: 't1' }), { running: false });
    assert.equal(service.signupTaskStatus({ taskId: 't2' }).running, true);
    assert.equal(service.signupTaskStatus({ taskId: 't2' }).slotIndex, 1);

    // Pinned proxy collision without a proxyGroup fails cleanly instead of sharing Slot 2's exit IP
    await assert.rejects(
      () => service.startSignupTask({
        task: { id: 't-collide', retailer: 'target', email: 'collide@example.com', password: 'Password4!', proxy: allLines[1] }
      }),
      /currently in use by another running browser slot/
    );

    // Slot 1 is now free and immediately accepts t3 with slotIndex 0 and unused proxy #1
    const r3 = await service.startSignupTask({
      task: {
        id: 't3',
        retailer: 'target',
        email: 'slot3@example.com',
        password: 'Password3!',
        proxyGroupId: poolGroup.id,
        proxy: allLines[1]
      }
    });
    assert.equal(r3.started, true);
    assert.equal(r3.slotIndex, 0);
    assert.equal(r3.proxy, allLines[0]);

    // Finish both remaining tasks cleanly
    runners.get('t2').resolve({ ok: true });
    runners.get('t3').resolve({ ok: true });
    await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(service.signupTaskStatus({ taskId: 't2' }).running, false);
    assert.equal(service.signupTaskStatus({ taskId: 't3' }).running, false);
  } finally {
    await service.stopAllSignupTasks();
    service.closeOrders();
    service.closeLoginTasks();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('Walmart missing SMS provider error reports Walmart (not Premium Bandai) and Graph OTP reads full HTML body', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'habibi-provider-reliability-'));
  const storePath = join(directory, 'accounts.enc');
  const { writeFile } = require('node:fs/promises');
  const accountsJson = JSON.stringify([
    { id: 'mb-1', email: 'buyer@outlook.com', provider: 'outlook', refreshToken: 'tok-1' }
  ]);
  await writeFile(storePath, Buffer.from(accountsJson, 'utf8').toString('base64'), 'utf8');

  const longPadding = 'Welcome to Walmart! '.repeat(20); // > 350 chars so code is strictly past 255-char bodyPreview
  const graphCalls = [];
  let capturedOtpEndpoint = null;

  const service = createOutlook({
    storePath,
    safeStorage: createTestSafeStorage(),
    smsService: {
      createLocalEndpoint: async () => { throw new Error(''); }
    },
    fetch: async url => {
      const href = String(url);
      if (href.endsWith('/token')) return Response.json({ access_token: 'access-1', expires_in: 3600 });
      graphCalls.push(href);
      return Response.json({
        value: [{
          subject: 'Walmart verification code',
          from: { emailAddress: { address: 'help@walmart.com' } },
          bodyPreview: longPadding.slice(0, 250),
          body: { contentType: 'html', content: `<p>${longPadding}</p><p>Your code is <strong>748291</strong></p>` },
          receivedDateTime: new Date().toISOString()
        }]
      });
    },
    signupTaskRunner: async ({ otpEndpoint }) => {
      capturedOtpEndpoint = otpEndpoint;
      return { ok: true };
    }
  });

  try {
    // Missing SMS provider on Walmart must mention Walmart, never Premium Bandai
    await assert.rejects(
      () => service.startSignupTask({
        task: { id: 'wmt-nosms', retailer: 'walmart', email: 'buyer@outlook.com', password: 'Password1!' }
      }),
      err => {
        assert.match(err.message, /Walmart/i);
        assert.doesNotMatch(err.message, /Premium Bandai/i);
        return true;
      }
    );

    // Start a Target task using connected Outlook mailbox and query its local OTP bridge directly
    let releaseRunner;
    const targetService = createOutlook({
      storePath,
      safeStorage: createTestSafeStorage(),
      fetch: async url => {
        const href = String(url);
        if (href.endsWith('/token')) return Response.json({ access_token: 'access-1', expires_in: 3600 });
        graphCalls.push(href);
        return Response.json({
          value: [{
            subject: 'Your Target verification code',
            from: { emailAddress: { address: 'no-reply@target.com' } },
            bodyPreview: longPadding.slice(0, 250),
            body: { contentType: 'html', content: `<div>${longPadding}<span>Code: 936412</span></div>` },
            receivedDateTime: new Date().toISOString()
          }]
        });
      },
      signupTaskRunner: ({ otpEndpoint, signal }) => new Promise((resolve, reject) => {
        capturedOtpEndpoint = otpEndpoint;
        releaseRunner = resolve;
        signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      })
    });
    try {
      await targetService.startSignupTask({
        task: { id: 'tgt-otp', retailer: 'target', email: 'buyer@outlook.com', password: 'Password1!' }
      });
      assert.ok(capturedOtpEndpoint?.url);
      const otpRes = await fetch(`${capturedOtpEndpoint.url}?token=${encodeURIComponent(capturedOtpEndpoint.token)}&since=${Date.now() - 60000}`);
      const otpJson = await otpRes.json();
      assert.equal(otpJson.code, '936412', 'Graph OTP endpoint must extract codes from full HTML body past 255-char preview');
      assert.ok(graphCalls.some(u => u.includes('body')), 'Graph $select must include full body field');
      releaseRunner({ ok: true });
      await new Promise(resolve => setTimeout(resolve, 20));
    } finally {
      await targetService.stopAllSignupTasks();
      targetService.closeOrders();
      targetService.closeLoginTasks();
    }
  } finally {
    await service.stopAllSignupTasks();
    service.closeOrders();
    service.closeLoginTasks();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('loadCreatorSecrets and saveCreatorSecrets persist encrypted credentials via safeStorage', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'habibi-creator-secrets-'));
  const storePath = join(directory, 'accounts.enc');
  const { readFile } = require('node:fs/promises');
  const service = createOutlook({ storePath, safeStorage: createTestSafeStorage() });

  try {
    const empty = await service.loadCreatorSecrets();
    assert.deepEqual(empty, { version: 1, entries: {} });

    const saved = await service.saveCreatorSecrets({
      upsert: {
        'account:a1': { password: 'VaultPassword!9', phone: '5551234567', proxy: '10.0.0.1:8080:u:p' },
        'email:e1': { password: 'OutlookPassword!2' }
      }
    });
    assert.equal(saved.count, 2);

    const rawOnDisk = await readFile(join(directory, 'creator-secrets.enc'), 'utf8');
    assert.doesNotMatch(rawOnDisk, /VaultPassword!9|OutlookPassword!2/, 'raw file on disk must be encrypted');

    const loaded = await service.loadCreatorSecrets();
    assert.equal(loaded.entries['account:a1'].password, 'VaultPassword!9');
    assert.equal(loaded.entries['account:a1'].phone, '5551234567');
    assert.equal(loaded.entries['email:e1'].password, 'OutlookPassword!2');

    const afterRemove = await service.saveCreatorSecrets({ removeIds: ['email:e1'] });
    assert.equal(afterRemove.count, 1);
    const reloaded = await service.loadCreatorSecrets();
    assert.equal(reloaded.entries['email:e1'], undefined);
    assert.equal(reloaded.entries['account:a1'].password, 'VaultPassword!9');
  } finally {
    service.closeOrders();
    service.closeLoginTasks();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
