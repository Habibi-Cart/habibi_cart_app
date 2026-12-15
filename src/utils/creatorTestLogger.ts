import type { CreatorTestLogStatus } from '../types/desktop';

type StatusListener = (status: CreatorTestLogStatus) => void;

const SENSITIVE_FIELD_RE = /(password|passwd|pwd|secret|token|apikey|api_key|proxy|cvv|card|ssn|pin|cookie)/i;
const MAX_TEXT_LEN = 110;

let currentStatus: CreatorTestLogStatus = { active: false };
const listeners = new Set<StatusListener>();
let captureInstalled = false;
let originalConsoleError: typeof console.error | null = null;

function notifyListeners() {
  for (const listener of listeners) {
    try {
      listener(currentStatus);
    } catch {
      // Never allow listener errors to disrupt app state.
    }
  }
}

function getApi() {
  return window.desktopApp?.testLogger;
}

function setStatus(next: CreatorTestLogStatus) {
  currentStatus = next;
  if (next.active) {
    installUiCaptureListeners();
  } else {
    uninstallUiCaptureListeners();
  }
  notifyListeners();
}

export function isTestLoggingActive(): boolean {
  return Boolean(currentStatus.active);
}

export function getCachedTestLogStatus(): CreatorTestLogStatus {
  return currentStatus;
}

export function subscribeTestLogStatus(listener: StatusListener): () => void {
  listeners.add(listener);
  listener(currentStatus);
  return () => {
    listeners.delete(listener);
  };
}

export async function syncTestLoggerStatus(): Promise<CreatorTestLogStatus> {
  const api = getApi();
  if (!api?.status) return currentStatus;
  try {
    const res = await api.status();
    if (res?.value) {
      setStatus(res.value);
    }
  } catch {
    // Keep last known status.
  }
  return currentStatus;
}

export async function startTestLogger(label?: string): Promise<{ status?: CreatorTestLogStatus; error?: string }> {
  const api = getApi();
  if (!api?.start) return { error: 'Test logger is only available in the desktop app.' };
  try {
    const res = await api.start(label ? { label } : undefined);
    if (res?.error) return { error: res.error };
    if (res?.value) {
      setStatus(res.value);
      return { status: res.value };
    }
    return { error: 'Could not start test logger.' };
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'Could not start test logger.' };
  }
}

export async function stopTestLogger(): Promise<{ status?: CreatorTestLogStatus; error?: string }> {
  const api = getApi();
  if (!api?.stop) return { error: 'Test logger is only available in the desktop app.' };
  try {
    const res = await api.stop();
    if (res?.error) return { error: res.error };
    if (res?.value) {
      setStatus(res.value);
      return { status: res.value };
    }
    setStatus({ active: false });
    return { status: currentStatus };
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'Could not stop test logger.' };
  }
}

export async function addTestLogNote(note: string): Promise<{ ok: boolean; error?: string }> {
  const api = getApi();
  if (!api?.addNote) return { ok: false, error: 'Test logger is unavailable.' };
  try {
    const res = await api.addNote({ text: note });
    if (res?.error) return { ok: false, error: res.error };
    if (res?.value?.status) {
      setStatus(res.value.status);
    }
    return { ok: Boolean(res?.value?.added) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Could not add note.' };
  }
}

export async function openTestLogFolder(): Promise<{ ok: boolean; error?: string }> {
  const api = getApi();
  if (!api?.openFolder) return { ok: false, error: 'Test logger is unavailable.' };
  try {
    const res = await api.openFolder();
    if (res?.error) return { ok: false, error: res.error };
    return { ok: Boolean(res?.value?.opened) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Could not open log folder.' };
  }
}

export interface CreatorLogEventMeta {
  source?: string;
  taskId?: string;
  slotIndex?: number;
  retailer?: string;
  email?: string;
  stage?: string;
}

export function logCreatorEvent(
  event: string,
  data?: Record<string, unknown>,
  meta?: CreatorLogEventMeta
): void {
  if (!currentStatus.active) return;
  const api = getApi();
  if (!api?.logEvent) return;
  try {
    api.logEvent({
      source: meta?.source || 'ui',
      event,
      ...(meta?.taskId ? { taskId: meta.taskId } : {}),
      ...(typeof meta?.slotIndex === 'number' ? { slotIndex: meta.slotIndex } : {}),
      ...(meta?.retailer ? { retailer: meta.retailer } : {}),
      ...(meta?.email ? { email: meta.email } : {}),
      ...(meta?.stage ? { stage: meta.stage } : {}),
      ...(data ? { data } : {})
    });
  } catch {
    // Logging must never break UI flows.
  }
}

function cleanText(raw?: string | null, maxLen = MAX_TEXT_LEN): string {
  const collapsed = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!collapsed) return '';
  return collapsed.length > maxLen ? `${collapsed.slice(0, maxLen - 1)}…` : collapsed;
}

function describeSection(el: Element): string | undefined {
  const container = el.closest('[role="dialog"], section[aria-label], nav[aria-label], [role="tabpanel"], main');
  if (!container) return undefined;
  const aria = container.getAttribute('aria-label');
  if (aria) return cleanText(aria, 80);
  const heading = container.querySelector('h1, h2, h3');
  if (heading) return cleanText(heading.textContent, 80);
  return container.id || undefined;
}

function describeControlLabel(el: Element): string | undefined {
  const aria = el.getAttribute('aria-label') || el.getAttribute('title');
  if (aria) return cleanText(aria, 90);
  if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) {
    if (el.name) return cleanText(el.name, 60);
    const parentLabel = el.closest('label');
    if (parentLabel) {
      // Grab label text without input values or select option lists.
      const clone = parentLabel.cloneNode(true) as HTMLElement;
      clone.querySelectorAll('input, select, textarea').forEach(node => node.remove());
      const labelText = cleanText(clone.textContent, 80);
      if (labelText) return labelText;
    }
    if ((el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && el.placeholder) {
      return cleanText(el.placeholder, 60);
    }
  }
  return undefined;
}

function extractSlotIndex(el: Element): number | undefined {
  const slotHost = el.closest('[data-slot-index]');
  if (!slotHost) return undefined;
  const parsed = Number(slotHost.getAttribute('data-slot-index'));
  return Number.isFinite(parsed) ? parsed : undefined;
}

function handleDocumentClick(event: MouseEvent) {
  if (!currentStatus.active) return;
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;
  if (target.closest('[data-test-logger-ignore="true"]')) return;

  const interactive = target.closest(
    'button, a, input, select, textarea, [role="button"], [role="tab"], [role="menuitem"], [role="option"], [role="checkbox"], [role="switch"], tr'
  );
  if (!interactive) return;

  const tag = interactive.tagName.toLowerCase();
  const role = interactive.getAttribute('role') || undefined;
  const label = describeControlLabel(interactive);
  const section = describeSection(interactive);
  const slotIndex = extractSlotIndex(interactive);
  const dataState = interactive.getAttribute('data-state') || interactive.closest('[data-state]')?.getAttribute('data-state') || undefined;

  // Never dump raw text of table rows or inputs/selects (which could expose sensitive columns or typed values).
  let text: string | undefined;
  if (tag !== 'tr' && tag !== 'input' && tag !== 'textarea' && tag !== 'select') {
    const candidate = cleanText(interactive.textContent);
    if (candidate && candidate !== label && !SENSITIVE_FIELD_RE.test(label || '')) {
      text = candidate;
    }
  }

  const data: Record<string, unknown> = {
    tag,
    ...(role ? { role } : {}),
    ...(label ? { label } : {}),
    ...(text ? { text } : {}),
    ...(section ? { section } : {}),
    ...(dataState ? { state: dataState } : {})
  };

  if (interactive instanceof HTMLInputElement) {
    data.inputType = interactive.type;
    if (interactive.type === 'checkbox' || interactive.type === 'radio') {
      data.checked = interactive.checked;
    }
  }
  if ((interactive as HTMLButtonElement).disabled) {
    data.disabled = true;
  }
  const ariaPressed = interactive.getAttribute('aria-pressed');
  if (ariaPressed !== null) data.ariaPressed = ariaPressed;
  const ariaSelected = interactive.getAttribute('aria-selected');
  if (ariaSelected !== null) data.ariaSelected = ariaSelected;
  const ariaExpanded = interactive.getAttribute('aria-expanded');
  if (ariaExpanded !== null) data.ariaExpanded = ariaExpanded;

  logCreatorEvent('ui.click', data, {
    source: 'ui',
    ...(typeof slotIndex === 'number' ? { slotIndex } : {})
  });
}

function handleDocumentChange(event: Event) {
  if (!currentStatus.active) return;
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;
  if (target.closest('[data-test-logger-ignore="true"]')) return;

  const label = describeControlLabel(target);
  const section = describeSection(target);
  const sensitive = SENSITIVE_FIELD_RE.test(label || '');

  if (target instanceof HTMLSelectElement) {
    const selectedText = cleanText(target.selectedOptions?.[0]?.textContent);
    logCreatorEvent('ui.change', {
      tag: 'select',
      ...(label ? { label } : {}),
      ...(section ? { section } : {}),
      ...(selectedText ? { selected: selectedText } : {}),
      ...(!sensitive ? { value: cleanText(target.value, 60) } : { value: '[REDACTED]' })
    });
    return;
  }

  if (target instanceof HTMLInputElement) {
    if (target.type === 'checkbox' || target.type === 'radio') {
      logCreatorEvent('ui.change', {
        tag: 'input',
        inputType: target.type,
        ...(label ? { label } : {}),
        ...(section ? { section } : {}),
        checked: target.checked
      });
      return;
    }
    // Never log free-text input values — only log field metadata & length.
    logCreatorEvent('ui.change', {
      tag: 'input',
      inputType: target.type,
      ...(label ? { label } : {}),
      ...(section ? { section } : {}),
      length: target.value.length
    });
    return;
  }

  if (target instanceof HTMLTextAreaElement) {
    logCreatorEvent('ui.change', {
      tag: 'textarea',
      ...(label ? { label } : {}),
      ...(section ? { section } : {}),
      length: target.value.length
    });
  }
}

function handleContextMenu(event: MouseEvent) {
  if (!currentStatus.active) return;
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;
  const section = describeSection(target);
  const host = target.closest('tr, li, button, [role="row"]') || target;
  logCreatorEvent('ui.context_menu', {
    tag: host.tagName.toLowerCase(),
    ...(section ? { section } : {})
  });
}

function handleWindowError(event: ErrorEvent) {
  if (!currentStatus.active) return;
  logCreatorEvent('ui.page_error', {
    message: cleanText(event.message, 300),
    filename: event.filename || undefined,
    lineno: event.lineno || undefined,
    colno: event.colno || undefined
  }, { source: 'renderer' });
}

function handleUnhandledRejection(event: PromiseRejectionEvent) {
  if (!currentStatus.active) return;
  const reason = event.reason instanceof Error
    ? `${event.reason.name}: ${event.reason.message}`
    : String(event.reason ?? 'Unknown rejection');
  logCreatorEvent('ui.unhandled_rejection', {
    reason: cleanText(reason, 300)
  }, { source: 'renderer' });
}

function installUiCaptureListeners() {
  if (captureInstalled || typeof document === 'undefined' || typeof window === 'undefined') return;
  captureInstalled = true;
  document.addEventListener('click', handleDocumentClick, true);
  document.addEventListener('change', handleDocumentChange, true);
  document.addEventListener('contextmenu', handleContextMenu, true);
  window.addEventListener('error', handleWindowError);
  window.addEventListener('unhandledrejection', handleUnhandledRejection);

  if (!originalConsoleError) {
    originalConsoleError = console.error.bind(console);
    console.error = (...args: unknown[]) => {
      try {
        if (currentStatus.active) {
          const text = args
            .map(arg => {
              if (arg instanceof Error) return `${arg.name}: ${arg.message}`;
              if (typeof arg === 'string') return arg;
              try {
                return JSON.stringify(arg);
              } catch {
                return String(arg);
              }
            })
            .join(' ');
          logCreatorEvent('ui.console_error', { message: cleanText(text, 400) }, { source: 'renderer' });
        }
      } catch {
        // ignore
      }
      originalConsoleError?.(...args);
    };
  }
}

function uninstallUiCaptureListeners() {
  if (!captureInstalled || typeof document === 'undefined' || typeof window === 'undefined') return;
  captureInstalled = false;
  document.removeEventListener('click', handleDocumentClick, true);
  document.removeEventListener('change', handleDocumentChange, true);
  document.removeEventListener('contextmenu', handleContextMenu, true);
  window.removeEventListener('error', handleWindowError);
  window.removeEventListener('unhandledrejection', handleUnhandledRejection);

  if (originalConsoleError) {
    console.error = originalConsoleError;
    originalConsoleError = null;
  }
}
