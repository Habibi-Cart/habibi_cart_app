const { appendFileSync, copyFileSync, existsSync, mkdirSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const SECRET_KEY_RE = /(?:pass(?:word)?|secret|token|api[-_]?key|refresh[-_]?token|access[-_]?token|authorization|cookie|cvv|card[-_]?number|app[-_]?password)/i;
const PROXY_AUTH_URL_RE = /\b((?:https?|socks5?):\/\/)([^:\s/@]+):([^@\s/]+)@/gi;
const PROXY_FOUR_PART_RE = /\b((?:\d{1,3}\.){3}\d{1,3}|[a-z0-9.-]+\.[a-z]{2,}):(\d{2,5}):([^:\s,"'{}]+):([^:\s,"'{}]+)\b/gi;
const QUERY_SECRET_RE = /([?&](?:token|api_key|apikey|key|password|secret|access_token)=)([^&\s"'<>]+)/gi;
const CREDENTIALS_LINE_RE = /^CREDENTIALS:\s*(\{.*\})\s*$/i;
const DIAG_LINE_RE = /^STATUS:\s*diag\s+(.+?)\s*\|\s*(.*)$/i;

function redactString(input) {
  if (typeof input !== 'string' || !input) return input;
  let out = input;

  // Mask CREDENTIALS: {"password":"...","phone":"..."} lines emitted by workers
  const credMatch = CREDENTIALS_LINE_RE.exec(out.trim());
  if (credMatch) {
    try {
      const parsed = JSON.parse(credMatch[1]);
      return `CREDENTIALS: ${JSON.stringify(sanitizeValue(parsed))}`;
    } catch {
      return 'CREDENTIALS: [REDACTED]';
    }
  }

  out = out.replace(PROXY_AUTH_URL_RE, '$1$2:[REDACTED]@');
  out = out.replace(PROXY_FOUR_PART_RE, '$1:$2:<redacted>');
  out = out.replace(QUERY_SECRET_RE, '$1[REDACTED]');
  return out;
}

function redactProxyLine(proxy) {
  if (!proxy || typeof proxy !== 'string') return '';
  const trimmed = proxy.trim();
  if (!trimmed) return '';
  if (trimmed.includes('://')) {
    return trimmed.replace(PROXY_AUTH_URL_RE, '$1$2:[REDACTED]@');
  }
  const parts = trimmed.split(':');
  if (parts.length >= 4) {
    return `${parts[0]}:${parts[1]}:<redacted>`;
  }
  return trimmed;
}

function sanitizeValue(value, keyHint = '', depth = 0) {
  if (value === null || value === undefined) return value;
  if (depth > 6) return '[MAX_DEPTH]';

  if (keyHint && SECRET_KEY_RE.test(keyHint)) {
    if (typeof value === 'string') return value.length ? `[REDACTED:${value.length}]` : '';
    if (typeof value === 'number' || typeof value === 'boolean') return '[REDACTED]';
    return '[REDACTED]';
  }
  if (keyHint && /^proxy$/i.test(keyHint) && typeof value === 'string') {
    return redactProxyLine(value);
  }

  if (typeof value === 'string') {
    const redacted = redactString(value);
    return redacted.length > 2000 ? `${redacted.slice(0, 1997)}...` : redacted;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Error) {
    return { name: value.name, message: redactString(value.message || '') };
  }
  if (Array.isArray(value)) {
    if (value.length > 60) {
      return [
        ...value.slice(0, 60).map(item => sanitizeValue(item, '', depth + 1)),
        `[+${value.length - 60} more items]`
      ];
    }
    return value.map(item => sanitizeValue(item, '', depth + 1));
  }
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined) continue;
      if (k === 'lastLogs' && Array.isArray(v)) {
        out[k] = `[${v.length} log entries]`;
        continue;
      }
      out[k] = sanitizeValue(v, k, depth + 1);
    }
    return out;
  }
  return String(value);
}

function formatElapsed(ms) {
  const safe = Math.max(0, Math.round(ms));
  const totalSec = Math.floor(safe / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  const millis = safe % 1000;
  return `+${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(millis).padStart(3, '0')}`;
}

function makeSessionId(now = new Date()) {
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  return [
    'session',
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`,
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  ].join('-');
}

function createCreatorTestLogger({ defaultBaseDir } = {}) {
  let activeSession = null;
  let heartbeatTimer = null;

  function resolveBaseDir(overrideDir) {
    if (overrideDir) return path.resolve(overrideDir);
    if (process.env.HABIBI_CREATOR_TEST_LOG_DIR) {
      return path.resolve(process.env.HABIBI_CREATOR_TEST_LOG_DIR);
    }
    if (defaultBaseDir) return path.resolve(defaultBaseDir);
    return path.join(os.homedir(), 'Habibi-Cart-Test-Logs');
  }

  function ensureTaskLedger(session, entry) {
    const taskId = entry.taskId;
    if (!taskId) return null;
    if (!session.summary.tasks[taskId]) {
      session.summary.tasks[taskId] = {
        taskId,
        email: entry.email || '',
        provider: entry.retailer || entry.provider || 'unknown',
        firstSeenAt: entry.ts,
        lastSeenAt: entry.ts,
        slotsUsed: [],
        proxiesUsed: [],
        scriptsRun: [],
        pids: [],
        attempts: 0,
        retries: 0,
        manualActionEvents: 0,
        showBrowserClicks: 0,
        otpPolls: 0,
        otpHits: 0,
        smsRequests: 0,
        diagArtifacts: [],
        finalStatus: 'running',
        finalStage: '',
        failureCode: '',
        failureMessage: '',
        exitCodes: []
      };
    }
    const rec = session.summary.tasks[taskId];
    rec.lastSeenAt = entry.ts;
    if (entry.email && !rec.email) rec.email = entry.email;
    if ((entry.retailer || entry.provider) && rec.provider === 'unknown') {
      rec.provider = entry.retailer || entry.provider;
    }
    if (typeof entry.slotIndex === 'number' && !rec.slotsUsed.includes(entry.slotIndex)) {
      rec.slotsUsed.push(entry.slotIndex);
    }
    if (typeof entry.pid === 'number' && !rec.pids.includes(entry.pid)) {
      rec.pids.push(entry.pid);
    }
    return rec;
  }

  function updateSummary(session, entry) {
    session.summary.eventCount = session.seq;
    session.summary.lastEventAt = entry.ts;
    session.summary.elapsedMs = entry.elapsedMs;

    const ev = entry.event || '';
    const data = entry.data || {};
    const rec = ensureTaskLedger(session, entry);

    if (ev === 'queue.stop_queue') session.summary.counters.stopQueueClicks += 1;
    if (ev === 'queue.stop_task' || ev === 'ipc.stopSignupTask') session.summary.counters.stopTaskCalls += 1;
    if (ev === 'queue.show_browser' || ev === 'ipc.showSignupBrowser') {
      session.summary.counters.showBrowserClicks += 1;
      if (rec) rec.showBrowserClicks += 1;
    }
    if (ev === 'proxy.collision_rotated' || ev === 'proxy.collision_blocked') {
      session.summary.counters.proxyCollisions += 1;
    }
    if (ev === 'ui.console_error' || ev === 'window.console_error') session.summary.counters.consoleErrors += 1;
    if (ev === 'ui.page_error' || ev === 'ui.unhandled_rejection' || ev === 'window.render_process_gone') {
      session.summary.counters.pageErrors += 1;
    }
    if (ev === 'mail.connect_start') session.summary.counters.mailConnectAttempts += 1;
    if (ev === 'mail.connect_done' && data.connected) session.summary.counters.mailConnectSuccesses += 1;
    if (ev === 'mail.connect_error') session.summary.counters.mailConnectFailures += 1;
    if (ev === 'note') {
      session.summary.notes.push({ seq: entry.seq, ts: entry.ts, text: String(data.text || '') });
    }

    if (rec) {
      if (data.proxy && typeof data.proxy === 'string') {
        const cleanProxy = redactProxyLine(data.proxy);
        if (cleanProxy && !rec.proxiesUsed.includes(cleanProxy)) rec.proxiesUsed.push(cleanProxy);
      }
      if (ev === 'worker.spawn') {
        rec.attempts += 1;
        if (data.script && !rec.scriptsRun.includes(data.script)) rec.scriptsRun.push(data.script);
      }
      if (ev === 'queue.retry_scheduled') rec.retries += 1;
      if (ev === 'otp.poll') rec.otpPolls += 1;
      if (ev === 'otp.hit') rec.otpHits += 1;
      if (ev === 'sms.request') rec.smsRequests += 1;
      if (ev === 'worker.exit' && typeof entry.exitCode === 'number') {
        rec.exitCodes.push({ code: entry.exitCode, signal: entry.signal || null, durationMs: entry.durationMs });
      }
      if (ev === 'worker.progress' || ev === 'worker.status') {
        if (entry.stage) rec.finalStage = entry.stage;
        if (/(?:captcha_manual|code_manual|challenge_manual|2fa_required)/i.test(String(entry.stage || ''))) {
          rec.manualActionEvents += 1;
        }
        if (data.status === 'completed' || data.status === 'failed' || data.status === 'stopped') {
          rec.finalStatus = data.status;
          if (data.status === 'failed') {
            rec.failureCode = String(data.code || rec.failureCode || '');
            rec.failureMessage = String(data.message || rec.failureMessage || '');
          }
        }
      }
      if (ev === 'queue.task_completed') rec.finalStatus = 'completed';
      if (ev === 'queue.task_stopped') rec.finalStatus = 'stopped';
      if (ev === 'queue.task_failed') {
        rec.finalStatus = 'failed';
        if (data.failureCode) rec.failureCode = String(data.failureCode);
        if (data.reason) rec.failureMessage = String(data.reason);
      }
      if (ev === 'diag.artifact' && data.copiedPath) {
        if (!rec.diagArtifacts.includes(data.copiedPath)) rec.diagArtifacts.push(data.copiedPath);
      }
    }
  }

  function flushSummary(session) {
    if (!session) return;
    // Build provider breakdown rollups before writing
    const byProvider = {};
    for (const t of Object.values(session.summary.tasks)) {
      const p = t.provider || 'unknown';
      if (!byProvider[p]) {
        byProvider[p] = { total: 0, completed: 0, failed: 0, stopped: 0, running: 0, manualActionEvents: 0 };
      }
      byProvider[p].total += 1;
      if (t.finalStatus === 'completed') byProvider[p].completed += 1;
      else if (t.finalStatus === 'failed') byProvider[p].failed += 1;
      else if (t.finalStatus === 'stopped') byProvider[p].stopped += 1;
      else byProvider[p].running += 1;
      byProvider[p].manualActionEvents += t.manualActionEvents;
    }
    session.summary.byProvider = byProvider;
    try {
      writeFileSync(session.summaryPath, JSON.stringify(session.summary, null, 2) + '\n', 'utf8');
    } catch {
      // non-fatal
    }
  }

  function formatTimelineLine(entry) {
    const parts = [`[${formatElapsed(entry.elapsedMs)}]`];
    const ctx = [];
    if (typeof entry.slotIndex === 'number') ctx.push(`S${entry.slotIndex + 1}`);
    if (entry.retailer) ctx.push(entry.retailer);
    if (entry.email) ctx.push(entry.email);
    if (entry.pid) ctx.push(`pid:${entry.pid}`);
    if (ctx.length) parts.push(`[${ctx.join(' | ')}]`);
    parts.push(`${entry.source}:${entry.event}`);
    if (entry.stage) parts.push(`stage=${entry.stage}`);

    const data = entry.data;
    if (data && typeof data === 'object') {
      if (typeof data.line === 'string') {
        parts.push(`| ${data.line}`);
      } else if (typeof data.message === 'string') {
        parts.push(`| ${data.message}`);
      } else if (typeof data.label === 'string') {
        parts.push(`| ${data.label}`);
      } else if (typeof data.text === 'string') {
        parts.push(`| ${data.text}`);
      } else {
        const compact = JSON.stringify(data);
        if (compact && compact !== '{}') {
          parts.push(`| ${compact.length > 320 ? `${compact.slice(0, 317)}...` : compact}`);
        }
      }
    }
    return parts.join(' ');
  }

  function maybeCopyDiagnosticArtifact(session, entry) {
    if (entry.event !== 'worker.stdout' || !entry.data || typeof entry.data.line !== 'string') return;
    const match = DIAG_LINE_RE.exec(entry.data.line.trim());
    if (!match) return;
    const srcPath = match[1].trim();
    const pageUrl = match[2].trim();
    if (!srcPath || !existsSync(srcPath)) return;
    try {
      mkdirSync(session.artifactsDir, { recursive: true });
      const base = path.basename(srcPath);
      const destName = `${String(session.seq).padStart(5, '0')}-${base}`;
      const destPath = path.join(session.artifactsDir, destName);
      copyFileSync(srcPath, destPath);
      log({
        source: 'runner',
        event: 'diag.artifact',
        taskId: entry.taskId,
        slotIndex: entry.slotIndex,
        retailer: entry.retailer,
        email: entry.email,
        data: { sourcePath: srcPath, copiedPath: destPath, url: pageUrl }
      });
    } catch {
      // ignore locked/vanished temp files
    }
  }

  function start(options = {}) {
    if (activeSession) {
      return status();
    }
    const startedAt = new Date();
    const baseDir = resolveBaseDir(options.baseDir);
    const sessionId = options.sessionId || makeSessionId(startedAt);
    const sessionDir = path.join(baseDir, sessionId);
    const artifactsDir = path.join(sessionDir, 'artifacts');
    mkdirSync(sessionDir, { recursive: true });

    activeSession = {
      id: sessionId,
      label: String(options.label || 'Account Creator Test Session'),
      startedAtMs: startedAt.getTime(),
      startedAtIso: startedAt.toISOString(),
      sessionDir,
      artifactsDir,
      jsonlPath: path.join(sessionDir, 'events.jsonl'),
      timelinePath: path.join(sessionDir, 'timeline.log'),
      summaryPath: path.join(sessionDir, 'summary.json'),
      seq: 0,
      summary: {
        sessionId,
        label: String(options.label || 'Account Creator Test Session'),
        startedAt: startedAt.toISOString(),
        stoppedAt: null,
        platform: process.platform,
        arch: process.arch,
        nodeVersion: process.version,
        electronVersion: process.versions?.electron || null,
        appVersion: options.appVersion || null,
        eventCount: 0,
        elapsedMs: 0,
        lastEventAt: startedAt.toISOString(),
        counters: {
          stopQueueClicks: 0,
          stopTaskCalls: 0,
          showBrowserClicks: 0,
          proxyCollisions: 0,
          consoleErrors: 0,
          pageErrors: 0,
          mailConnectAttempts: 0,
          mailConnectSuccesses: 0,
          mailConnectFailures: 0
        },
        byProvider: {},
        notes: [],
        tasks: {}
      }
    };

    log({
      source: 'process',
      event: 'session.start',
      data: {
        sessionId,
        label: activeSession.label,
        sessionDir,
        platform: process.platform,
        appVersion: options.appVersion || null
      }
    });
    flushSummary(activeSession);

    if (heartbeatTimer) clearInterval(heartbeatTimer);
    if (options.disableHeartbeat !== true) {
      heartbeatTimer = setInterval(() => {
        if (!activeSession) return;
        const mem = process.memoryUsage();
        log({
          source: 'process',
          event: 'heartbeat',
          data: {
            rssMb: Math.round(mem.rss / 1048576),
            heapUsedMb: Math.round(mem.heapUsed / 1048576),
            activeTasks: typeof options.getActiveTaskCount === 'function' ? options.getActiveTaskCount() : undefined
          }
        });
        flushSummary(activeSession);
      }, 15_000);
      if (typeof heartbeatTimer.unref === 'function') heartbeatTimer.unref();
    }

    return status();
  }

  function log(rawEvent) {
    if (!activeSession || !rawEvent) return null;
    const now = Date.now();
    activeSession.seq += 1;
    const entry = {
      seq: activeSession.seq,
      ts: new Date(now).toISOString(),
      elapsedMs: now - activeSession.startedAtMs,
      source: String(rawEvent.source || 'app'),
      event: String(rawEvent.event || 'info'),
      ...(rawEvent.taskId ? { taskId: String(rawEvent.taskId) } : {}),
      ...(typeof rawEvent.slotIndex === 'number' ? { slotIndex: rawEvent.slotIndex } : {}),
      ...(rawEvent.retailer ? { retailer: String(rawEvent.retailer) } : {}),
      ...(rawEvent.email ? { email: String(rawEvent.email) } : {}),
      ...(rawEvent.stage ? { stage: String(rawEvent.stage) } : {}),
      ...(typeof rawEvent.pid === 'number' ? { pid: rawEvent.pid } : {}),
      ...(typeof rawEvent.exitCode === 'number' ? { exitCode: rawEvent.exitCode } : {}),
      ...(rawEvent.signal ? { signal: String(rawEvent.signal) } : {}),
      ...(typeof rawEvent.durationMs === 'number' ? { durationMs: Math.round(rawEvent.durationMs) } : {}),
      ...(rawEvent.data !== undefined ? { data: sanitizeValue(rawEvent.data) } : {})
    };

    try {
      appendFileSync(activeSession.jsonlPath, JSON.stringify(entry) + '\n', 'utf8');
      appendFileSync(activeSession.timelinePath, formatTimelineLine(entry) + '\n', 'utf8');
    } catch {
      // non-fatal disk write error
    }

    updateSummary(activeSession, entry);
    if (
      activeSession.seq % 10 === 0 ||
      entry.event === 'worker.spawn' ||
      entry.event === 'worker.exit' ||
      entry.event === 'queue.stop_queue' ||
      entry.event === 'queue.stop_task' ||
      entry.event === 'note' ||
      entry.event === 'diag.artifact' ||
      entry.data?.status === 'completed' ||
      entry.data?.status === 'failed'
    ) {
      flushSummary(activeSession);
    }

    if (entry.event === 'worker.stdout') {
      maybeCopyDiagnosticArtifact(activeSession, entry);
    }

    return entry;
  }

  function addNote(text) {
    if (!activeSession) return null;
    const clean = String(text || '').trim();
    if (!clean) return null;
    return log({ source: 'note', event: 'note', data: { text: clean } });
  }

  function stop(reason = 'user') {
    if (!activeSession) {
      return { active: false };
    }
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    log({
      source: 'process',
      event: 'session.stop',
      data: { reason }
    });
    activeSession.summary.stoppedAt = new Date().toISOString();
    flushSummary(activeSession);
    const closed = {
      active: false,
      lastSession: {
        id: activeSession.id,
        sessionDir: activeSession.sessionDir,
        jsonlPath: activeSession.jsonlPath,
        timelinePath: activeSession.timelinePath,
        summaryPath: activeSession.summaryPath,
        eventCount: activeSession.seq,
        elapsedMs: Date.now() - activeSession.startedAtMs
      }
    };
    activeSession = null;
    return closed;
  }

  function status() {
    if (!activeSession) {
      return { active: false };
    }
    return {
      active: true,
      id: activeSession.id,
      label: activeSession.label,
      startedAt: activeSession.startedAtIso,
      elapsedMs: Date.now() - activeSession.startedAtMs,
      eventCount: activeSession.seq,
      sessionDir: activeSession.sessionDir,
      jsonlPath: activeSession.jsonlPath,
      timelinePath: activeSession.timelinePath,
      summaryPath: activeSession.summaryPath
    };
  }

  return {
    start,
    stop,
    status,
    log,
    addNote,
    isActive: () => Boolean(activeSession)
  };
}

let activeGlobalLogger = null;

function setGlobalTestLogger(logger) {
  activeGlobalLogger = logger || null;
}

function getGlobalTestLogger() {
  return activeGlobalLogger;
}

function emitTestLog(event) {
  if (!activeGlobalLogger || !activeGlobalLogger.isActive()) return null;
  return activeGlobalLogger.log(event);
}

module.exports = {
  createCreatorTestLogger,
  setGlobalTestLogger,
  getGlobalTestLogger,
  emitTestLog,
  redactString,
  redactProxyLine,
  sanitizeValue
};
