import { useEffect, useState, type FormEvent } from 'react';
import { FolderOpen, MessageSquarePlus, Radio, Square, X } from 'lucide-react';
import type { CreatorTestLogStatus } from '../../types/desktop';
import { useProfileStore } from '../../store/useProfileStore';
import {
  addTestLogNote,
  getCachedTestLogStatus,
  openTestLogFolder,
  startTestLogger,
  stopTestLogger,
  subscribeTestLogStatus,
  syncTestLoggerStatus
} from '../../utils/creatorTestLogger';

const QUICK_NOTES = [
  'Started 6 tasks',
  'Stopped 4 queued',
  '2 active finished',
  'Started remaining 4',
  'Issue observed'
] as const;

function formatElapsed(ms?: number): string {
  const totalSec = Math.max(0, Math.floor((ms ?? 0) / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function CreatorTestLoggerBar({ showIdleButton }: { showIdleButton: boolean }) {
  const showToast = useProfileStore(state => state.showToast);
  const [status, setStatus] = useState<CreatorTestLogStatus>(getCachedTestLogStatus);
  const [busy, setBusy] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');

  const available = Boolean(window.desktopApp?.testLogger);

  useEffect(() => {
    if (!available) return;
    const unsub = subscribeTestLogStatus(setStatus);
    void syncTestLoggerStatus();
    return unsub;
  }, [available]);

  useEffect(() => {
    if (!available || !status.active) return;
    const timer = window.setInterval(() => {
      void syncTestLoggerStatus();
    }, 2000);
    return () => window.clearInterval(timer);
  }, [available, status.active]);

  if (!available) return null;
  if (!status.active && (!showIdleButton || !status.uiEnabled)) return null;

  async function handleStart() {
    if (busy) return;
    setBusy(true);
    try {
      const res = await startTestLogger('creator-live-test');
      if (res.error) {
        showToast(res.error);
        return;
      }
      showToast(`Test Logger recording to ${res.status?.id || 'session folder'}.`);
    } finally {
      setBusy(false);
    }
  }

  async function handleStop() {
    if (busy) return;
    setBusy(true);
    try {
      setNoteOpen(false);
      const res = await stopTestLogger();
      if (res.error) {
        showToast(res.error);
        return;
      }
      const last = res.status?.lastSession;
      showToast(
        last
          ? `Test Logger stopped (${last.eventCount} events saved in ${last.id}).`
          : 'Test Logger stopped.'
      );
    } finally {
      setBusy(false);
    }
  }

  async function submitNote(text: string) {
    const clean = text.trim();
    if (!clean) return;
    const res = await addTestLogNote(clean);
    if (!res.ok) {
      showToast(res.error || 'Could not save note.');
      return;
    }
    setNoteDraft('');
    setNoteOpen(false);
    void syncTestLoggerStatus();
    showToast(`Logged note: "${clean}"`);
  }

  function handleNoteForm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void submitNote(noteDraft);
  }

  async function handleOpenFolder() {
    const res = await openTestLogFolder();
    if (!res.ok && res.error) {
      showToast(res.error);
    }
  }

  if (!status.active) {
    return (
      <div className="creator-test-logger-idle" data-test-logger-ignore="true">
        <button
          type="button"
          className="email-control creator-test-logger-btn"
          disabled={busy}
          title="Record every UI click, queue action, IPC call, proxy choice, and Python worker line for troubleshooting"
          onClick={() => void handleStart()}
        >
          <Radio size={14} aria-hidden="true" />
          <span>Test Logger</span>
        </button>
        {status.lastSession && (
          <button
            type="button"
            className="email-control email-icon-control"
            title={`Open last test log folder (${status.lastSession.id})`}
            aria-label="Open last test log folder"
            onClick={() => void handleOpenFolder()}
          >
            <FolderOpen size={14} aria-hidden="true" />
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="creator-test-logger-bar" data-test-logger-ignore="true" role="region" aria-label="Creator Test Logger">
      <span
        className="creator-test-logger-pill"
        title={status.sessionDir ? `Recording to ${status.sessionDir}` : 'Recording active'}
      >
        <i className="creator-test-logger-dot" aria-hidden="true" />
        <strong>REC</strong>
        <span className="tabular-nums">{formatElapsed(status.elapsedMs)}</span>
        <span className="creator-test-logger-count tabular-nums">
          {(status.eventCount ?? 0).toLocaleString()}
        </span>
      </span>

      <button
        type="button"
        className="email-control email-control-sm"
        title="Add a timestamped bookmark note to the test log"
        aria-expanded={noteOpen}
        onClick={() => setNoteOpen(prev => !prev)}
      >
        <MessageSquarePlus size={13} aria-hidden="true" />
        <span>Note</span>
      </button>

      <button
        type="button"
        className="email-control email-control-sm email-icon-control"
        title="Open test log session folder"
        aria-label="Open test log session folder"
        onClick={() => void handleOpenFolder()}
      >
        <FolderOpen size={13} aria-hidden="true" />
      </button>

      <button
        type="button"
        className="email-control email-control-sm creator-test-logger-stop"
        disabled={busy}
        title="Stop recording and finalize summary.json"
        onClick={() => void handleStop()}
      >
        <Square size={11} aria-hidden="true" />
        <span>Stop</span>
      </button>

      {noteOpen && (
        <div className="creator-test-logger-popover" role="dialog" aria-label="Add test log note">
          <div className="creator-test-logger-popover-head">
            <span>Add timestamped note</span>
            <button
              type="button"
              className="email-quiet"
              aria-label="Close note popover"
              onClick={() => setNoteOpen(false)}
            >
              <X size={13} aria-hidden="true" />
            </button>
          </div>
          <div className="creator-test-logger-chips">
            {QUICK_NOTES.map(preset => (
              <button
                key={preset}
                type="button"
                className="creator-test-logger-chip"
                onClick={() => void submitNote(preset)}
              >
                {preset}
              </button>
            ))}
          </div>
          <form className="creator-test-logger-note-form" onSubmit={handleNoteForm}>
            <input
              type="text"
              className="email-field"
              placeholder="Custom milestone or issue note…"
              value={noteDraft}
              onChange={event => setNoteDraft(event.target.value)}
              maxLength={240}
              autoFocus
            />
            <button type="submit" className="email-control email-primary email-control-sm" disabled={!noteDraft.trim()}>
              Save
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
