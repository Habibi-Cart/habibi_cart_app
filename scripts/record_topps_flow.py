#!/usr/bin/env python3
"""
Interactive browser recorder for Topps (or any site) using InvisiblePlaywright.
Opens a visible stealth Firefox window, lets you perform the signup/flow manually,
and records navigations, clicks, typing, selects, toggles, scrolling, and mouse movements
into recordings/topps-recording-<timestamp>.json and .txt.

Usage:
  python scripts/record_topps_flow.py
  python scripts/record_topps_flow.py --url https://www.topps.com --proxy ip:port:user:pass
"""

import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import sys
import time

try:
    from invisible_playwright import InvisiblePlaywright
    HAS_INVISIBLE = True
except Exception:
    HAS_INVISIBLE = False
    InvisiblePlaywright = None

try:
    from playwright.sync_api import sync_playwright
except Exception:
    sync_playwright = None


RECORDER_INIT_JS = r"""
(() => {
  if (window.__habibiRecorderInstalled) return;
  window.__habibiRecorderInstalled = true;

  function cleanText(val, maxLen = 80) {
    if (!val) return '';
    return String(val).replace(/\s+/g, ' ').trim().slice(0, maxLen);
  }

  function cssEscapeIdent(s) {
    if (window.CSS && typeof window.CSS.escape === 'function') {
      return window.CSS.escape(s);
    }
    return String(s).replace(/([^\w-])/g, '\\$1');
  }

  function buildCssPath(el) {
    const parts = [];
    let cur = el;
    let depth = 0;
    while (cur && cur.nodeType === 1 && depth < 5) {
      let part = cur.tagName.toLowerCase();
      if (cur.id) {
        part += '#' + cssEscapeIdent(cur.id);
        parts.unshift(part);
        break;
      }
      const dt =
        cur.getAttribute('data-test') ||
        cur.getAttribute('data-testid') ||
        cur.getAttribute('data-qa') ||
        cur.getAttribute('data-cy');
      if (dt) {
        const attr = cur.hasAttribute('data-test')
          ? 'data-test'
          : cur.hasAttribute('data-testid')
            ? 'data-testid'
            : cur.hasAttribute('data-qa')
              ? 'data-qa'
              : 'data-cy';
        part += `[${attr}=${JSON.stringify(dt)}]`;
        parts.unshift(part);
        break;
      }
      const parent = cur.parentElement;
      if (parent) {
        const siblings = Array.from(parent.children).filter(c => c.tagName === cur.tagName);
        if (siblings.length > 1) {
          part += `:nth-of-type(${siblings.indexOf(cur) + 1})`;
        }
      }
      parts.unshift(part);
      cur = parent;
      depth++;
    }
    return parts.join(' > ');
  }

  function describeElement(el) {
    if (!el || el.nodeType !== 1) return null;
    const tag = el.tagName.toLowerCase();
    const id = el.id || '';
    const name = el.getAttribute('name') || '';
    const type = el.getAttribute('type') || '';
    const role = el.getAttribute('role') || '';
    const dataTest = el.getAttribute('data-test') || '';
    const dataTestId = el.getAttribute('data-testid') || '';
    const dataQa = el.getAttribute('data-qa') || '';
    const dataCy = el.getAttribute('data-cy') || '';
    const ariaLabel = el.getAttribute('aria-label') || '';
    const placeholder = el.getAttribute('placeholder') || '';
    const autocomplete = el.getAttribute('autocomplete') || '';
    const href = tag === 'a' ? (el.getAttribute('href') || '') : '';
    const text = cleanText(el.innerText || el.textContent || el.value || '');

    const selectors = [];
    if (dataTest) selectors.push(`[data-test=${JSON.stringify(dataTest)}]`);
    if (dataTestId) selectors.push(`[data-testid=${JSON.stringify(dataTestId)}]`);
    if (dataQa) selectors.push(`[data-qa=${JSON.stringify(dataQa)}]`);
    if (dataCy) selectors.push(`[data-cy=${JSON.stringify(dataCy)}]`);
    if (id) selectors.push(`#${cssEscapeIdent(id)}`);
    if (name) selectors.push(`${tag}[name=${JSON.stringify(name)}]`);
    if (ariaLabel) selectors.push(`${tag}[aria-label=${JSON.stringify(ariaLabel)}]`);
    if (autocomplete) selectors.push(`${tag}[autocomplete=${JSON.stringify(autocomplete)}]`);
    if (placeholder) selectors.push(`${tag}[placeholder=${JSON.stringify(placeholder)}]`);
    const path = buildCssPath(el);
    if (path && !selectors.includes(path)) selectors.push(path);

    let rect = null;
    try {
      const r = el.getBoundingClientRect();
      rect = {
        x: Math.round(r.left),
        y: Math.round(r.top),
        width: Math.round(r.width),
        height: Math.round(r.height)
      };
    } catch {}

    return {
      tag,
      id,
      name,
      type,
      role,
      dataTest,
      dataTestId,
      dataQa,
      dataCy,
      ariaLabel,
      placeholder,
      autocomplete,
      href,
      text,
      selectors,
      primarySelector: selectors[0] || tag,
      rect
    };
  }

  function emit(payload) {
    try {
      if (typeof window.__habibiRecordEvent === 'function') {
        window.__habibiRecordEvent({
          ...payload,
          url: window.location.href,
          isTopFrame: window.top === window.self,
          clientTs: Date.now()
        });
      }
    } catch {}
  }

  // Track active typing session per input so we emit clean TYPE entries
  const typingState = new WeakMap();

  function flushTyping(el, reason) {
    if (!el || !typingState.has(el)) return;
    const state = typingState.get(el);
    typingState.delete(el);
    if (!state || !state.dirty) return;
    const value = typeof el.value === 'string'
      ? el.value
      : cleanText(el.innerText || el.textContent || '', 500);
    emit({
      kind: 'type',
      reason,
      element: describeElement(el),
      value,
      durationMs: Math.max(0, Date.now() - state.startedAt),
      keystrokes: state.keystrokes
    });
  }

  function resolveInteractiveTarget(ev) {
    if (ev && typeof ev.composedPath === 'function') {
      const path = ev.composedPath();
      if (path && path.length > 0 && path[0] && path[0].nodeType === 1) {
        return path[0];
      }
    }
    return ev?.target || ev;
  }

  // Store timestamp of the last pointerdown per element for hold detection using a WeakMap
  const _downTimestamps = new WeakMap();

  // ----- Event handler functions (shared across frames) -----
  function handlePointerDown(ev) {
    const el = resolveInteractiveTarget(ev);
    _downTimestamps.set(el, Date.now());
    emit({
      kind: 'click',
      button: ev.button,
      x: Math.round(ev.clientX),
      y: Math.round(ev.clientY),
      element: describeElement(el)
    });
  }

  function handlePointerUp(ev) {
    const el = resolveInteractiveTarget(ev);
    const downTs = _downTimestamps.get(el);
    if (downTs) {
      const durationMs = Date.now() - downTs;
      emit({
        kind: 'hold',
        button: ev.button,
        durationMs,
        x: Math.round(ev.clientX),
        y: Math.round(ev.clientY),
        element: describeElement(el)
      });
      _downTimestamps.delete(el);
    }
  }

  // Attach listeners to the main document
  document.addEventListener('pointerdown', handlePointerDown, true);
  document.addEventListener('pointerup', handlePointerUp, true);

  // ----- Also attach to any existing same-origin iframes -----
  function attachToIframe(iframe) {
    try {
      const doc = iframe.contentDocument;
      if (doc) {
        doc.addEventListener('pointerdown', handlePointerDown, true);
        doc.addEventListener('pointerup', handlePointerUp, true);
      }
    } catch (e) { /* cross-origin iframe – init script handles it separately */ }
  }

  // Initial attachment for already-present iframes
  document.querySelectorAll('iframe').forEach(attachToIframe);

  // Observe future iframe insertions
  const observer = new MutationObserver((mutations) => {
    for (const m of mutations) {
      for (const node of m.addedNodes) {
        if (node.tagName === 'IFRAME') attachToIframe(node);
      }
    }
  });
  observer.observe(document, { childList: true, subtree: true });

  document.addEventListener('focusin', (ev) => {
    const el = ev.target;
    if (!el || el.nodeType !== 1) return;
    const tag = el.tagName.toLowerCase();
    if (tag === 'input' || tag === 'textarea' || el.isContentEditable) {
      if (!typingState.has(el)) {
        typingState.set(el, {
          startedAt: Date.now(),
          keystrokes: 0,
          dirty: false
        });
      }
    }
  }, true);

  document.addEventListener('input', (ev) => {
    const el = ev.target;
    if (!el || el.nodeType !== 1) return;
    let state = typingState.get(el);
    if (!state) {
      state = { startedAt: Date.now(), keystrokes: 0, dirty: false };
      typingState.set(el, state);
    }
    state.keystrokes += 1;
    state.dirty = true;
  }, true);

  document.addEventListener('change', (ev) => {
    const el = ev.target;
    if (!el || el.nodeType !== 1) return;
    const tag = el.tagName.toLowerCase();
    if (tag === 'select') {
      const selected = el.selectedOptions && el.selectedOptions[0];
      emit({
        kind: 'select',
        element: describeElement(el),
        value: el.value,
        label: selected ? cleanText(selected.textContent) : ''
      });
    } else if (tag === 'input' && (el.type === 'checkbox' || el.type === 'radio')) {
      emit({
        kind: 'toggle',
        element: describeElement(el),
        checked: Boolean(el.checked),
        value: el.value
      });
    } else {
      flushTyping(el, 'change');
    }
  }, true);

  document.addEventListener('focusout', (ev) => {
    flushTyping(ev.target, 'blur');
  }, true);

  document.addEventListener('keydown', (ev) => {
    if (['Enter', 'Tab', 'Escape', 'ArrowDown', 'ArrowUp'].includes(ev.key)) {
      if (ev.key === 'Enter' || ev.key === 'Tab') {
        flushTyping(ev.target, ev.key);
      }
      emit({
        kind: 'keydown',
        key: ev.key,
        element: describeElement(ev.target)
      });
    }
  }, true);

  let lastScrollEmit = 0;
  window.addEventListener('scroll', () => {
    const now = Date.now();
    if (now - lastScrollEmit < 450) return;
    lastScrollEmit = now;
    emit({
      kind: 'scroll',
      scrollX: Math.round(window.scrollX),
      scrollY: Math.round(window.scrollY)
    });
  }, true);

  let lastMouseEmit = 0;
  document.addEventListener('mousemove', (ev) => {
    const now = Date.now();
    if (now - lastMouseEmit < 250) return;
    lastMouseEmit = now;
    emit({
      kind: 'mousemove',
      x: Math.round(ev.clientX),
      y: Math.round(ev.clientY)
    });
  }, true);
})();
"""


def parse_proxy(proxy_string: str):
    if not proxy_string:
        return None
    clean = re.sub(r"^[a-z0-9]+://", "", proxy_string.strip(), flags=re.I)
    parts = clean.split(":")
    if len(parts) < 2:
        return None
    host, port = parts[0], parts[1]
    if len(parts) >= 4:
        return {
            "server": f"http://{host}:{port}",
            "username": parts[2],
            "password": parts[3],
        }
    return {"server": f"http://{host}:{port}"}


def format_readable_line(event: dict, start_mono: float) -> str | None:
    rel = event.get("elapsedSec", 0.0)
    kind = event.get("kind", "info").upper()
    if kind == "MOUSEMOVE":
        return None  # Keep mousemoves in JSON, omit noise from readable transcript

    el = event.get("element") or {}
    sel = el.get("primarySelector") or el.get("tag") or ""
    text = el.get("text") or ""

    if kind == "HOLD":
        duration_ms = event.get("durationMs", 0)
        if duration_ms < 300:
            return None  # Keep every hold in JSON, only print real holds in readable transcript
        return f"[{rel:6.2f}s] HOLD     -> {sel} ({duration_ms}ms) @ ({event.get('x')}, {event.get('y')})"
    if kind == "NAVIGATE":
        return f"[{rel:6.2f}s] NAVIGATE -> {event.get('url')}"
    if kind == "CLICK":
        extra = f' | text="{text}"' if text else ""
        return f"[{rel:6.2f}s] CLICK    -> {sel}{extra} @ ({event.get('x')}, {event.get('y')})"
    if kind == "TYPE":
        return f"[{rel:6.2f}s] TYPE     -> {sel} | value={json.dumps(event.get('value', ''))} ({event.get('durationMs', 0)}ms)"
    if kind == "SELECT":
        return f"[{rel:6.2f}s] SELECT   -> {sel} | label={json.dumps(event.get('label', ''))} value={json.dumps(event.get('value', ''))}"
    if kind == "TOGGLE":
        return f"[{rel:6.2f}s] TOGGLE   -> {sel} | checked={event.get('checked')}"
    if kind == "KEYDOWN":
        return f"[{rel:6.2f}s] KEYDOWN  -> {event.get('key')} on {sel}"
    if kind == "SCROLL":
        return f"[{rel:6.2f}s] SCROLL   -> ({event.get('scrollX')}, {event.get('scrollY')})"
    return f"[{rel:6.2f}s] {kind:<8} -> {json.dumps(event)}"


def main():
    parser = argparse.ArgumentParser(description="Record interactive Topps browser actions")
    parser.add_argument("--url", default="https://www.topps.com", help="Starting URL")
    parser.add_argument("--proxy", default="", help="Optional proxy (ip:port or ip:port:user:pass)")
    parser.add_argument("--name", default="topps", help="Recording filename prefix")
    args = parser.parse_args()

    raw_proxy = args.proxy.strip() or os.environ.get("HABIBI_PROXY", "").strip()
    if not raw_proxy and sys.stdin.isatty():
        try:
            raw_proxy = input("Proxy (ip:port:user:pass, or press Enter for Direct): ").strip()
        except EOFError:
            raw_proxy = ""

    out_dir = Path("recordings")
    out_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    json_path = out_dir / f"{args.name}-recording-{stamp}.json"
    txt_path = out_dir / f"{args.name}-recording-{stamp}.txt"

    proxy_config = parse_proxy(raw_proxy) if raw_proxy else None
    if raw_proxy and not proxy_config:
        print(f"ERROR: Could not parse proxy '{raw_proxy}'. Expected ip:port or ip:port:user:pass", file=sys.stderr)
        sys.exit(1)
    start_mono = time.monotonic()
    events: list[dict] = []
    last_nav_url = {"value": ""}

    def save_files():
        payload = {
            "recordedAt": datetime.now(timezone.utc).isoformat(),
            "startUrl": args.url,
            "engine": "InvisiblePlaywright" if HAS_INVISIBLE else "Playwright Firefox",
            "eventCount": len(events),
            "events": events,
        }
        json_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")
        lines = [
            f"=== Habibi Cart Flow Recording ({args.name}) ===",
            f"Recorded: {payload['recordedAt']}",
            f"Start URL: {args.url}",
            f"Engine: {payload['engine']}",
            "",
        ]
        for ev in events:
            line = format_readable_line(ev, start_mono)
            if line:
                lines.append(line)
        txt_path.write_text("\n".join(lines) + "\n", encoding="utf-8")

    def record_event(ev: dict):
        ev["elapsedSec"] = round(time.monotonic() - start_mono, 3)
        ev["timestamp"] = datetime.now(timezone.utc).isoformat()
        events.append(ev)
        line = format_readable_line(ev, start_mono)
        if line:
            print(line, flush=True)
        if len(events) % 5 == 0 or ev.get("kind") in ("click", "type", "select", "toggle", "navigate"):
            save_files()

    def attach_page_listeners(page):
        def on_frame_nav(frame):
            try:
                if frame == page.main_frame:
                    u = frame.url or ""
                    if u and u != last_nav_url["value"] and not u.startswith("about:"):
                        last_nav_url["value"] = u
                        record_event({"kind": "navigate", "url": u})
            except Exception:
                pass

        page.on("framenavigated", on_frame_nav)

    def run_with_context(context):
        context.expose_binding("__habibiRecordEvent", lambda _src, data: record_event(data))
        context.add_init_script(RECORDER_INIT_JS)
        context.on("page", attach_page_listeners)

        page = context.new_page()
        attach_page_listeners(page)
        print(f"\n[RECORDER] Opening {args.url} ...", flush=True)
        print(f"[RECORDER] Saving live to:\n  - {json_path}\n  - {txt_path}", flush=True)
        print("[RECORDER] Perform your full Topps account creation flow in the browser.", flush=True)
        print("[RECORDER] Close the browser window when finished.\n", flush=True)

        try:
            page.goto(args.url, wait_until="domcontentloaded", timeout=45000)
        except Exception as exc:
            print(f"[RECORDER] Initial navigation note: {exc}", flush=True)

        # Wait until all pages/windows in this browser context are closed by the user
        # Use wait_for_timeout so Playwright's sync event loop stays active for bindings & events!
        try:
            while True:
                open_pages = [p for p in context.pages if not p.is_closed()]
                if not open_pages:
                    break
                try:
                    open_pages[0].wait_for_timeout(300)
                except Exception:
                    time.sleep(0.25)
        except KeyboardInterrupt:
            pass
        finally:
            save_files()

    if HAS_INVISIBLE:
        proxy_msg = proxy_config["server"] if proxy_config else "Direct (no proxy)"
        print(f"[RECORDER] Launching InvisiblePlaywright Firefox | Proxy: {proxy_msg} ...", flush=True)
        with InvisiblePlaywright(
            proxy=proxy_config,
            headless=False,
            locale="en-US",
            show_cursor=False,
        ) as browser:
            ctx = browser.new_context() if hasattr(browser, "new_context") else browser
            run_with_context(ctx)
    elif sync_playwright is not None:
        with sync_playwright() as p:
            launch_args = {}
            if proxy_config:
                launch_args["proxy"] = proxy_config
            browser = p.firefox.launch(headless=False, **launch_args)
            try:
                ctx = browser.new_context(locale="en-US")
                run_with_context(ctx)
            finally:
                browser.close()
    else:
        print("ERROR: Neither invisible-playwright nor playwright is installed.", file=sys.stderr)
        sys.exit(1)

    print(f"\n[RECORDER] Finished! Recorded {len(events)} events.")
    print(f"[RECORDER] Readable log: {txt_path}")
    print(f"[RECORDER] Full JSON:    {json_path}")


if __name__ == "__main__":
    main()
