#!/usr/bin/env python3
"""
Target.com account creation worker using invisible_playwright / playwright.
Follows the recorded Target signup + Target Circle + warmup flow, with real-desktop
hidden window parking, Show Browser support, and automatic Outlook verification code retrieval.
"""

import argparse
import ctypes
from ctypes import wintypes
from datetime import datetime, timedelta, timezone
from email import message_from_bytes
from email.header import decode_header, make_header
from email.utils import parsedate_to_datetime
import imaplib
import json
import os
from pathlib import Path
import random
import re
import sys
import threading
import time
import urllib.request

try:
    if sys.platform != "darwin":
        from invisible_playwright import InvisiblePlaywright
        HAS_INVISIBLE = True
    else:
        HAS_INVISIBLE = False
        InvisiblePlaywright = None
except Exception:
    HAS_INVISIBLE = False
    InvisiblePlaywright = None

try:
    from playwright.sync_api import sync_playwright
except Exception:
    sync_playwright = None


WARMUP_SEARCH_TERMS = (
    "paper towels",
    "dish soap",
    "laundry detergent",
    "coffee maker",
    "trash bags",
    "storage bins",
    "microfiber cloths",
    "bath towels",
    "hand soap",
    "sponges",
    "floor mop",
    "water bottle",
)

CAPTCHA_IFRAME_RE = re.compile(
    r"arkose|funcaptcha|captcha|challenge|px-captcha|perimeterx|datadome", re.IGNORECASE
)
VERIFICATION_CODE_RE = re.compile(r"\b(\d{6})\b")

BROWSER_EXTRA_PREFS = {
    "browser.shell.checkDefaultBrowser": False,
    "browser.shell.didSkipDefaultBrowserCheckOnFirstRun": True,
    "browser.shell.defaultBrowserCheckCount": 1,
    "browser.shell.setDefaultBrowserUserChoice": False,
    "browser.shell.shortcutFavicons": False,
    "browser.aboutwelcome.enabled": False,
    "trailhead.firstrun.didSeeAboutWelcome": True,
    "browser.taskbarTabs.enabled": False,
    "browser.taskbar.lists.enabled": False,
    "browser.taskbar.previews.enable": False,
    "browser.uitour.enabled": False,
    "browser.laterrun.enabled": False,
    "browser.startup.homepage_override.mstone": "ignore",
    "startup.homepage_welcome_url": "",
    "startup.homepage_override_url": "",
    "browser.messaging-system.whatsNewPanel.enabled": False,
    "messaging-system.rsexperimentloader.enabled": False,
    "browser.newtabpage.activity-stream.feeds.asrouterfeed": False,
    "browser.newtabpage.activity-stream.asrouter.userprefs.cfr.addons": False,
    "browser.newtabpage.activity-stream.asrouter.userprefs.cfr.features": False,
    "browser.newtabpage.activity-stream.asrouter.providers.cfr": "{}",
    "browser.newtabpage.activity-stream.asrouter.providers.message-groups": "{}",
    "browser.newtabpage.activity-stream.asrouter.providers.messaging-experiments": "{}",
    "browser.newtabpage.activity-stream.asrouter.providers.onboarding": "{}",
    "browser.profiles.enabled": False,
    "alerts.useSystemBackend": False,
    "signon.rememberSignons": False,
    "signon.autofillForms": False,
    "signon.generation.enabled": False,
    "signon.management.page.breach-alerts.enabled": False,
    "signon.firefoxRelay.feature": "disabled",
    "extensions.formautofill.creditCards.enabled": False,
    "extensions.formautofill.addresses.enabled": False,
    "intl.accept_languages": "en-US, en",
    "intl.locale.requested": "en-US",
    "javascript.use_us_english_locale": True,
    # Keep parked (off-screen) windows active: Firefox occlusion/background-timer
    # throttling stalls CAPTCHA animations and makes press-and-hold attempts fail.
    "widget.windows.window_occlusion_tracking.enabled": False,
    "widget.windows.window_occlusion_tracking.max_optimized_window_size": 0,
    "widget.windows.window_occlusion_tracking.min_optimized_window_size": 0,
    "dom.min_background_timeout_value": 4,
    "dom.timeout.enable_budget_timer_throttling": False,
    "dom.timeout.background_throttling_max_budget": -1,
}


def report_status(stage: str, message: str):
    print(f"STATUS: {stage} {message}", flush=True)


class BrowserWindowController:
    """Parks headed Firefox off-screen & off-taskbar on Windows while hidden, with instant Show Browser reveal."""

    def __init__(self, hide_initially: bool, show_signal_path: str | None = None):
        self.is_hidden = bool(hide_initially)
        self.show_signal_path = show_signal_path
        self._stop_event = threading.Event()
        self._thread = None
        self._managed_hwnds: set[int] = set()
        self._lock = threading.Lock()
        self._root_pid = os.getpid()

    def start(self):
        if sys.platform != "win32":
            return
        self._thread = threading.Thread(target=self._watch_loop, daemon=True)
        self._thread.start()

    def stop(self):
        self._stop_event.set()
        if self._thread is not None:
            self._thread.join(timeout=1.5)

    def reveal(self):
        with self._lock:
            was_hidden = self.is_hidden
            self.is_hidden = False
            hwnds = list(self._managed_hwnds)
        if sys.platform == "win32":
            if not hwnds:
                hwnds = self._find_child_windows()
            for hwnd in hwnds:
                self._show_hwnd(hwnd)
        if was_hidden:
            report_status("browser_shown", "Browser window opened on screen.")

    def _descendant_pids(self) -> set[int]:
        class PROCESSENTRY32W(ctypes.Structure):
            _fields_ = [
                ("dwSize", wintypes.DWORD),
                ("cntUsage", wintypes.DWORD),
                ("th32ProcessID", wintypes.DWORD),
                ("th32DefaultHeapID", ctypes.POINTER(ctypes.c_ulong)),
                ("th32ModuleID", wintypes.DWORD),
                ("cntThreads", wintypes.DWORD),
                ("th32ParentProcessID", wintypes.DWORD),
                ("pcPriClassBase", ctypes.c_long),
                ("dwFlags", wintypes.DWORD),
                ("szExeFile", wintypes.WCHAR * 260),
            ]

        kernel32 = ctypes.windll.kernel32
        snap = kernel32.CreateToolhelp32Snapshot(0x00000002, 0)
        if snap == -1:
            return set()
        children_by_parent: dict[int, list[int]] = {}
        try:
            entry = PROCESSENTRY32W()
            entry.dwSize = ctypes.sizeof(PROCESSENTRY32W)
            ok = kernel32.Process32FirstW(snap, ctypes.byref(entry))
            while ok:
                children_by_parent.setdefault(entry.th32ParentProcessID, []).append(entry.th32ProcessID)
                ok = kernel32.Process32NextW(snap, ctypes.byref(entry))
        finally:
            kernel32.CloseHandle(snap)

        result: set[int] = set()
        stack = [self._root_pid]
        while stack:
            pid = stack.pop()
            for child in children_by_parent.get(pid, ()):
                if child not in result:
                    result.add(child)
                    stack.append(child)
        return result

    def _find_child_windows(self) -> list[int]:
        user32 = ctypes.windll.user32
        pids = self._descendant_pids()
        if not pids:
            return []
        found: list[int] = []
        WNDENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

        def enum_cb(hwnd, _lparam):
            if not user32.IsWindowVisible(hwnd):
                return True
            pid = wintypes.DWORD()
            user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
            if pid.value not in pids:
                return True
            rect = wintypes.RECT()
            if user32.GetWindowRect(hwnd, ctypes.byref(rect)):
                if (rect.right - rect.left) >= 200 and (rect.bottom - rect.top) >= 150:
                    found.append(hwnd)
            return True

        user32.EnumWindows(WNDENUMPROC(enum_cb), 0)
        return found

    def _hide_hwnd(self, hwnd: int):
        user32 = ctypes.windll.user32
        GWL_EXSTYLE = -20
        WS_EX_TOOLWINDOW = 0x00000080
        WS_EX_APPWINDOW = 0x00040000
        SWP_NOSIZE = 0x0001
        SWP_NOZORDER = 0x0004
        SWP_NOACTIVATE = 0x0010
        SWP_FRAMECHANGED = 0x0020

        ex_style = user32.GetWindowLongW(hwnd, GWL_EXSTYLE)
        new_style = (ex_style | WS_EX_TOOLWINDOW) & ~WS_EX_APPWINDOW
        if new_style != ex_style:
            user32.SetWindowLongW(hwnd, GWL_EXSTYLE, new_style)
        rect = wintypes.RECT()
        user32.GetWindowRect(hwnd, ctypes.byref(rect))
        if rect.left > -10000 or rect.top > -10000:
            user32.SetWindowPos(
                hwnd, 0, -16000, -16000, 0, 0,
                SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            )

    def _show_hwnd(self, hwnd: int):
        user32 = ctypes.windll.user32
        GWL_EXSTYLE = -20
        WS_EX_TOOLWINDOW = 0x00000080
        WS_EX_APPWINDOW = 0x00040000
        SW_RESTORE = 9
        SWP_NOSIZE = 0x0001
        SWP_SHOWWINDOW = 0x0040
        SWP_FRAMECHANGED = 0x0020

        ex_style = user32.GetWindowLongW(hwnd, GWL_EXSTYLE)
        new_style = (ex_style & ~WS_EX_TOOLWINDOW) | WS_EX_APPWINDOW
        if new_style != ex_style:
            user32.SetWindowLongW(hwnd, GWL_EXSTYLE, new_style)
        user32.ShowWindow(hwnd, SW_RESTORE)
        user32.SetWindowPos(
            hwnd, 0, 100, 80, 0, 0,
            SWP_NOSIZE | SWP_SHOWWINDOW | SWP_FRAMECHANGED,
        )
        user32.SetForegroundWindow(hwnd)

    def _watch_loop(self):
        while not self._stop_event.is_set():
            try:
                if self.is_hidden and self.show_signal_path and Path(self.show_signal_path).exists():
                    self.reveal()
                if self.is_hidden:
                    hwnds = self._find_child_windows()
                    with self._lock:
                        for hwnd in hwnds:
                            self._managed_hwnds.add(hwnd)
                        should_hide = self.is_hidden
                    if should_hide:
                        for hwnd in hwnds:
                            self._hide_hwnd(hwnd)
            except Exception:
                pass
            self._stop_event.wait(0.08 if self.is_hidden else 0.35)


def parse_proxy(proxy_string: str):
    if not proxy_string:
        return None
    raw = str(proxy_string).strip()
    if not raw or raw.lower() in ("direct", "direct (no proxy)", "none", "null", "localhost", "no proxy"):
        return None
    scheme_match = re.match(r"^([a-z0-9]+)://", raw, flags=re.I)
    scheme = scheme_match.group(1).lower() if scheme_match else "http"
    clean = raw[scheme_match.end():] if scheme_match else raw
    parts = clean.split(":")
    if len(parts) < 2:
        return None
    host, port = parts[0].strip(), parts[1].strip()
    if not host or not port or not port.isdigit():
        return None
    if len(parts) >= 4:
        return {
            "server": f"{scheme}://{host}:{port}",
            "username": parts[2],
            "password": ":".join(parts[3:]),
        }
    return {"server": f"{scheme}://{host}:{port}"}


def _detect_local_iana_timezone() -> str:
    try:
        tz_env = os.environ.get("TZ", "").strip()
        if tz_env and "/" in tz_env:
            return tz_env
        offset_sec = -time.altzone if (time.daylight and time.localtime().tm_isdst > 0) else -time.timezone
        offset_hr = round(offset_sec / 3600)
        return {
            -5: "America/New_York",
            -4: "America/New_York",
            -6: "America/Chicago",
            -7: "America/Denver",
            -8: "America/Los_Angeles",
            -9: "America/Anchorage",
            -10: "Pacific/Honolulu",
            0: "UTC",
        }.get(offset_hr, "America/New_York")
    except Exception:
        return "America/New_York"


def _enter_invisible(proxy_config, pw_headless):
    kwargs = {
        "proxy": proxy_config,
        "headless": pw_headless,
        "locale": "en-US",
        "extra_prefs": BROWSER_EXTRA_PREFS,
    }
    ctx_mgr = InvisiblePlaywright(**kwargs)
    try:
        return ctx_mgr, ctx_mgr.__enter__()
    except Exception as first_err:
        if proxy_config is None:
            report_status(
                "browser_retry",
                f"Direct geo lookup failed ({type(first_err).__name__}); retrying with local timezone...",
            )
            kwargs["timezone"] = _detect_local_iana_timezone()
            ctx_mgr2 = InvisiblePlaywright(**kwargs)
            try:
                return ctx_mgr2, ctx_mgr2.__enter__()
            except Exception:
                raise first_err
        raise


# Per-run randomized pacing profile so every run has slightly different click, typing, and scroll rhythm
_SESSION_PACE = {
    "speed": random.uniform(0.75, 1.35),
    "move_steps_min": random.randint(6, 13),
    "move_steps_max": random.randint(15, 28),
    "jitter_chance": random.uniform(0.35, 0.75),
    "type_base_min": random.uniform(0.025, 0.055),
    "type_base_max": random.uniform(0.095, 0.165),
}


def human_move_and_click(page, locator):
    """Move to an inner point of the element with per-run varied pacing and click."""
    locator.scroll_into_view_if_needed()
    try:
        box = locator.bounding_box()
    except Exception:
        box = None
    if box:
        pace = _SESSION_PACE["speed"]
        # Pick a natural point within the middle ~40% of the control instead of exact center every time
        offset_x = random.uniform(-0.2, 0.2) * box["width"]
        offset_y = random.uniform(-0.2, 0.2) * box["height"]
        target_x = box["x"] + box["width"] / 2 + offset_x
        target_y = box["y"] + box["height"] / 2 + offset_y

        # Occasionally move via an intermediate waypoint so cursor paths vary
        steps = random.randint(_SESSION_PACE["move_steps_min"], _SESSION_PACE["move_steps_max"])
        if random.random() < 0.55:
            mid_x = target_x + random.uniform(-35, 35)
            mid_y = target_y + random.uniform(-20, 20)
            page.mouse.move(mid_x, mid_y, steps=max(4, steps // 2))
            time.sleep(random.uniform(0.04, 0.16) * pace)

        page.mouse.move(target_x, target_y, steps=steps)
        time.sleep(random.uniform(0.14, 0.52) * pace)

        if random.random() < _SESSION_PACE["jitter_chance"]:
            jitter_x = target_x + random.uniform(-4, 4)
            jitter_y = target_y + random.uniform(-3, 3)
            page.mouse.move(jitter_x, jitter_y, steps=random.randint(2, 4))
            time.sleep(random.uniform(0.06, 0.22) * pace)
            page.mouse.move(target_x, target_y, steps=2)
            time.sleep(random.uniform(0.04, 0.15) * pace)

        page.mouse.click(target_x, target_y, delay=random.randint(35, 110))
        return
    try:
        locator.click()
    except Exception as exc:
        if "mouseup landed on" not in str(exc) and "did not reach the element" not in str(exc):
            raise


def human_type(element, text, page=None):
    target_page = page or element.page
    pace = _SESSION_PACE["speed"]
    human_move_and_click(target_page, element)
    time.sleep(random.uniform(0.10, 0.30) * pace)
    try:
        has_focus = element.evaluate("node => node === node.ownerDocument.activeElement")
    except Exception:
        has_focus = False
    if not has_focus:
        element.focus()

    for i, char in enumerate(text):
        target_page.keyboard.type(char)
        delay = random.uniform(_SESSION_PACE["type_base_min"], _SESSION_PACE["type_base_max"]) * pace
        if char in (" ", ".", "@", "-") or (i > 0 and random.random() < 0.09):
            delay += random.uniform(0.04, 0.18) * pace
        if random.random() < 0.05:
            delay += random.uniform(0.25, 0.75) * pace
        time.sleep(delay)


def type_and_verify(page, locator, value, field_name):
    human_type(locator, value, page=page)
    try:
        actual_value = locator.input_value()
        if actual_value != value:
            locator.fill(value)
            actual_value = locator.input_value()
        if actual_value != value:
            raise RuntimeError(f"{field_name} verification failed: expected {len(value)} chars, got {len(actual_value)}")
    except Exception:
        locator.fill(value)


def human_scroll(page, min_depth=0.1, max_depth=0.35, return_to_top=False):
    """Brief, varied scroll with optional clean return to top so sticky headers remain attached."""
    try:
        pace = _SESSION_PACE["speed"]
        segments = random.randint(1, 2)
        for _ in range(segments):
            scroll_amount = random.randint(90, 260)
            page.mouse.wheel(0, scroll_amount)
            time.sleep(random.uniform(0.6, 1.8) * pace)
            if random.random() < 0.35:
                page.mouse.wheel(0, -random.randint(30, 90))
                time.sleep(random.uniform(0.3, 0.9) * pace)
        if return_to_top:
            page.evaluate("window.scrollTo({ top: 0, behavior: 'smooth' })")
            time.sleep(random.uniform(0.4, 0.9) * pace)
        else:
            time.sleep(random.uniform(0.5, 1.4) * pace)
    except Exception:
        pass


def is_target_captcha_present(page) -> bool:
    """
    Return True if the Target 'Quick verification' or 'Press & hold' CAPTCHA challenge is currently active.
    Strictly checks for the actual challenge button or visible modal heading/text to prevent false positives
    from background PerimeterX tracking pixels or hidden wrappers.
    """
    try:
        if page.is_closed():
            return False

        # 1. Direct check: can we find the "Press & hold" button?
        if find_target_captcha_target(page) is not None:
            return True

        # 2. Check visible challenge modal text: "Quick verification" or "Press & hold to confirm"
        modal = page.locator('text=Quick verification, text="Press & hold to confirm", text="confirm you\'re a human"').filter(visible=True)
        if modal.count() > 0:
            box = modal.first.bounding_box()
            if box and box["width"] > 50 and box["height"] > 15:
                return True

        # 3. Check JS evaluate for visible challenge modal or active #px-captcha with visible content
        active = page.evaluate("""() => {
            // Check if #px-captcha has visible button or text inside it
            const px = document.querySelector('#px-captcha');
            if (px && px.offsetParent !== null) {
                const text = (px.innerText || '').toLowerCase();
                if (text.includes('press & hold') || text.includes('quick verification')) {
                    const r = px.getBoundingClientRect();
                    if (r.width > 50 && r.height > 30) return true;
                }
            }
            // Check if any visible heading or modal says "Quick verification"
            const headings = Array.from(document.querySelectorAll('h1, h2, h3, h4, div, p, span'));
            for (const h of headings) {
                if (h.offsetParent === null) continue;
                const t = (h.innerText || '').trim();
                if (t === 'Quick verification' || t.includes("confirm you're a human") || t.includes("confirm you are a human")) {
                    const r = h.getBoundingClientRect();
                    if (r.width > 50 && r.height > 15) return true;
                }
            }
            return false;
        }""")
        if active:
            return True

    except Exception:
        pass
    return False


def find_target_captcha_target(page) -> dict | None:
    """
    Locates the exact screen coordinates of the 'Press & hold' button.
    Searches directly for the button element first using Playwright role search,
    text match, recursive shadow root inspection, and frame search.
    """
    try:
        if page.is_closed():
            return None

        # 1. Playwright role locator: targets the button element specifically (pierces open shadow roots)
        role_btn = page.get_by_role("button", name=re.compile(r"press\s*(?:&|and)\s*hold", re.I)).filter(visible=True)
        if role_btn.count() > 0:
            box = role_btn.first.bounding_box()
            if box and box["width"] > 20 and box["height"] > 15 and box["width"] < 600:
                return {
                    "x": box["x"] + box["width"] / 2,
                    "y": box["y"] + box["height"] / 2,
                    "width": box["width"],
                    "height": box["height"],
                    "target_type": "playwright_role_button",
                }

        # 2. General locator matching button or role=button with text "Press & hold"
        btn_loc = page.locator('button, [role="button"], a').filter(
            has_text=re.compile(r"^\s*press\s*(?:&|and)\s*hold\s*$", re.I)
        ).filter(visible=True)
        if btn_loc.count() > 0:
            box = btn_loc.first.bounding_box()
            if box and box["width"] > 20 and box["height"] > 15 and box["width"] < 600:
                return {
                    "x": box["x"] + box["width"] / 2,
                    "y": box["y"] + box["height"] / 2,
                    "width": box["width"],
                    "height": box["height"],
                    "target_type": "playwright_text_button",
                }

        # 3. Partial text match on button/role="button" (excluding the instruction paragraph)
        btn_partial = page.locator('button, [role="button"]').filter(
            has_text=re.compile(r"press\s*(?:&|and)\s*hold", re.I)
        ).filter(visible=True)
        if btn_partial.count() > 0:
            box = btn_partial.first.bounding_box()
            if box and box["width"] > 20 and box["height"] > 15 and box["width"] < 600:
                return {
                    "x": box["x"] + box["width"] / 2,
                    "y": box["y"] + box["height"] / 2,
                    "width": box["width"],
                    "height": box["height"],
                    "target_type": "playwright_partial_button",
                }

        # 4. In-page JavaScript evaluate: recursively traverses all shadow roots to find the exact button
        res = page.evaluate("""() => {
            function findButton(root) {
                if (!root) return null;

                const candidates = Array.from(root.querySelectorAll(
                    'button, [role="button"], [aria-label*="hold" i], [aria-label*="press" i], div, a, span'
                ));

                // First pass: element is a semantic button or role=button containing "press & hold"
                for (const el of candidates) {
                    if (el.offsetParent === null && !el.getClientRects().length) continue;
                    const isBtn = el.tagName === 'BUTTON' || el.getAttribute('role') === 'button' || (el.className && typeof el.className === 'string' && el.className.includes('btn'));
                    const txt = ((el.innerText || '') + ' ' + (el.getAttribute('aria-label') || '')).trim().toLowerCase();
                    if (isBtn && (txt.includes('press & hold') || txt.includes('press and hold'))) {
                        const r = el.getBoundingClientRect();
                        if (r.width > 20 && r.height > 15 && r.width < 500) {
                            return {
                                x: r.left + r.width / 2,
                                y: r.top + r.height / 2,
                                width: r.width,
                                height: r.height,
                                target_type: 'js_button_exact'
                            };
                        }
                    }
                }

                // Second pass: any element whose text is strictly "press & hold" or "press and hold"
                for (const el of candidates) {
                    if (el.offsetParent === null && !el.getClientRects().length) continue;
                    const direct = (el.innerText || '').trim().toLowerCase();
                    if (direct === 'press & hold' || direct === 'press and hold') {
                        const r = el.getBoundingClientRect();
                        if (r.width > 20 && r.height > 15 && r.width < 500) {
                            return {
                                x: r.left + r.width / 2,
                                y: r.top + r.height / 2,
                                width: r.width,
                                height: r.height,
                                target_type: 'js_text_exact'
                            };
                        }
                    }
                }

                // Recurse into all shadow roots
                const all = Array.from(root.querySelectorAll('*'));
                for (const node of all) {
                    if (node.shadowRoot) {
                        const sub = findButton(node.shadowRoot);
                        if (sub) return sub;
                    }
                }
                return null;
            }

            return findButton(document);
        }""")
        if res and res.get("x") is not None and res.get("y") is not None:
            return res

        # 5. Check frames (if challenge is inside an iframe)
        for frame in page.frames:
            try:
                fb = frame.get_by_role("button", name=re.compile(r"press\s*(?:&|and)\s*hold", re.I)).filter(visible=True)
                if fb.count() > 0:
                    box = fb.first.bounding_box()
                    if box and box["width"] > 20 and box["height"] > 15 and box["width"] < 600:
                        return {
                            "x": box["x"] + box["width"] / 2,
                            "y": box["y"] + box["height"] / 2,
                            "width": box["width"],
                            "height": box["height"],
                            "target_type": "frame_button",
                        }
                f_res = frame.evaluate("""() => {
                    const btn = Array.from(document.querySelectorAll('button, [role="button"], a')).find(b => {
                        const t = (b.innerText || '').trim().toLowerCase();
                        return t.includes('press & hold') || t.includes('press and hold');
                    });
                    if (btn) {
                        const r = btn.getBoundingClientRect();
                        return { x: r.left + r.width / 2, y: r.top + r.height / 2, width: r.width, height: r.height };
                    }
                    return null;
                }""")
                if f_res:
                    frame_el = frame.frame_element()
                    if frame_el:
                        fb_box = frame_el.bounding_box()
                        if fb_box:
                            return {
                                "x": fb_box["x"] + f_res["x"],
                                "y": fb_box["y"] + f_res["y"],
                                "width": f_res["width"],
                                "height": f_res["height"],
                                "target_type": "frame_js_button",
                            }
            except Exception:
                pass

        # 6. Fallback inside #px-captcha container (find any button inside it)
        px_locator = page.locator('#px-captcha').filter(visible=True)
        if px_locator.count() > 0:
            box = px_locator.first.bounding_box()
            if box and box["width"] > 20 and box["height"] > 20:
                inner_btn = px_locator.first.locator('button, [role="button"]').filter(visible=True)
                if inner_btn.count() > 0:
                    ib = inner_btn.first.bounding_box()
                    if ib and ib["width"] > 15:
                        return {
                            "x": ib["x"] + ib["width"] / 2,
                            "y": ib["y"] + ib["height"] / 2,
                            "width": ib["width"],
                            "height": ib["height"],
                            "target_type": "px_inner_btn",
                        }
                return {
                    "x": box["x"] + box["width"] / 2,
                    "y": box["y"] + box["height"] / 2,
                    "width": box["width"],
                    "height": box["height"],
                    "target_type": "px_center",
                }

    except Exception:
        pass
    return None


def find_target_captcha_box(page):
    """Backwards-compatible helper returning bounding box info."""
    target = find_target_captcha_target(page)
    if target:
        return {
            "x": target["x"] - target.get("width", 50) / 2,
            "y": target["y"] - target.get("height", 50) / 2,
            "width": target.get("width", 50),
            "height": target.get("height", 50),
            "target_x": target["x"],
            "target_y": target["y"],
        }
    return None


TARGET_SOFT_BLOCK_RE = re.compile(
    r"something went wrong|"
    r"unable to (?:process|create|complete|sign)|"
    r"can(?:'t|not) create your account|"
    r"having trouble (?:signing|creating|processing)|"
    r"access denied|"
    r"too many (?:requests|attempts)|"
    r"temporarily unavailable|"
    r"we(?:'re| are) sorry[^.\n]{0,80}(?:try again|trouble|error)|"
    r"try again later",
    re.I,
)


def detect_target_soft_block(page) -> str | None:
    """Return the visible soft-block / auth error message if Target blocked the request."""
    try:
        if page.is_closed():
            return None

        # Only treat banners as a soft block while an auth form is on screen: promo, cart
        # and toast alerts also say "something went wrong" and used to kill healthy runs.
        auth_context = (
            "/login" in (page.url or "").lower()
            or "login.target.com" in (page.url or "").lower()
            or page.locator("#username, #firstname, #password").filter(visible=True).count() > 0
        )

        # 1. Explicit Target auth/alert error banners
        alert_selectors = (
            '[data-test="auth-alert-message"]',
            '[role="alert"]',
            '[data-test*="error-message" i]',
            '[data-test*="alert" i]',
        )
        for sel in alert_selectors:
            loc = page.locator(sel).filter(visible=True)
            for idx in range(min(loc.count(), 4)):
                try:
                    txt = (loc.nth(idx).inner_text(timeout=800) or "").strip()
                except Exception:
                    continue
                if not txt or not TARGET_SOFT_BLOCK_RE.search(txt):
                    continue
                if not auth_context and not (loc.nth(idx).get_attribute("data-test") or "").startswith("auth"):
                    continue
                return " ".join(txt.split())[:180]

        # 2. Visible page-level soft-block text (e.g., Access Denied or inline error without role=alert)
        inline_err = page.evaluate("""() => {
            const title = (document.title || '').trim();
            if (/access denied/i.test(title)) return title;
            const nodes = Array.from(document.querySelectorAll('h1, h2, h3, p, div, span'));
            const re = /something went wrong|unable to (?:process|create|complete|sign)|can(?:'t|not) create your account|having trouble (?:signing|creating|processing)|access denied|too many (?:requests|attempts)|temporarily unavailable|try again later/i;
            for (const el of nodes) {
                if (el.offsetParent === null && !el.getClientRects().length) continue;
                if (el.children.length > 3) continue;
                const t = (el.innerText || '').trim();
                if (!t || t.length > 260) continue;
                if (re.test(t)) return t.replace(/\\s+/g, ' ');
            }
            return null;
        }""")
        if inline_err:
            return str(inline_err)[:180]
    except Exception:
        pass
    return None


def _target_press_and_hold(page, stage_label="CAPTCHA", attempts=2):
    """Try the automated PerimeterX press-and-hold before asking the user for help."""
    for attempt in range(1, attempts + 1):
        target = find_target_captcha_target(page)
        if not target:
            return False
        x, y = target["x"], target["y"]
        report_status(
            "captcha_hold",
            f"{stage_label}: CAPTCHA attempt {attempt}/{attempts}: pressing and holding the challenge button...",
        )
        page.mouse.move(x, y, steps=random.randint(6, 12))
        time.sleep(random.uniform(0.10, 0.25))
        page.mouse.down()
        started = time.monotonic()
        solved = False
        try:
            while time.monotonic() - started < 18.0:
                if random.random() < 0.45:
                    try:
                        page.mouse.move(x + random.uniform(-1.5, 1.5), y + random.uniform(-1.5, 1.5), steps=2)
                    except Exception:
                        pass
                page.wait_for_timeout(400)
                # Never release before ~12s: PerimeterX counts a short hold as a failure.
                if time.monotonic() - started >= 12.0 and not is_target_captcha_present(page):
                    solved = True
                    break
        finally:
            try:
                page.mouse.up()
            except Exception:
                pass
        held = time.monotonic() - started
        report_status(
            "captcha_wait",
            f"{stage_label}: CAPTCHA attempt {attempt}/{attempts} released after {held:.1f}s.",
        )
        time.sleep(random.uniform(2.0, 3.2))
        if solved or not is_target_captcha_present(page):
            report_status("captcha_cleared", f"{stage_label}: Verification cleared. Resuming signup...")
            time.sleep(1.0)
            return True
    return False


def handle_target_captcha_if_present(page, window_ctrl=None, stage_label="CAPTCHA"):
    """Detect a Target human verification challenge, pause automation, and reveal the browser for manual completion."""
    if page.is_closed():
        raise RuntimeError("Browser window was closed.")

    if not is_target_captcha_present(page):
        return False

    if _target_press_and_hold(page, stage_label=stage_label):
        return True

    if window_ctrl is not None and window_ctrl.is_hidden:
        window_ctrl.reveal()

    report_status(
        "captcha_manual",
        f"{stage_label}: Human verification challenge detected — browser shown; please complete it manually to continue...",
    )
    manual_deadline = time.monotonic() + 300
    while time.monotonic() < manual_deadline:
        if page.is_closed():
            raise RuntimeError("Browser window was closed during verification.")
        if not is_target_captcha_present(page):
            if page.is_closed():
                raise RuntimeError("Browser window was closed during verification.")
            report_status("captcha_cleared", f"{stage_label}: Verification cleared. Resuming signup...")
            time.sleep(1.5)
            return True
        page.wait_for_timeout(500)
    raise RuntimeError("Target verification timed out waiting for manual completion.")


def wait_for_target_transition(
    page,
    target_check,
    window_ctrl=None,
    stage_label="Target step",
    timeout_sec: float = 35.0,
    allow_overlays: bool = True,
    soft_block_grace_sec: float = 0.0,
):
    """
    Poll patiently (accommodating slow residential proxies) until `target_check()` succeeds,
    while continuously watching for late-loading verification challenges, consent overlays,
    and Target soft blocks.
    """
    start_time = time.monotonic()
    deadline = start_time + timeout_sec
    while time.monotonic() < deadline:
        if page.is_closed():
            raise RuntimeError("Browser window was closed.")

        try:
            result = target_check()
            if result:
                return result
        except Exception:
            pass

        if is_target_captcha_present(page):
            handle_target_captcha_if_present(page, window_ctrl=window_ctrl, stage_label=stage_label)
            # Give the slow proxy fresh time to finish loading after manual verification
            deadline = time.monotonic() + timeout_sec
            continue

        if allow_overlays and dismiss_target_overlays(page):
            deadline = max(deadline, time.monotonic() + 12.0)
            continue

        if (time.monotonic() - start_time) >= soft_block_grace_sec:
            soft_block = detect_target_soft_block(page)
            if soft_block:
                report_status("proxy_blocked", f"{stage_label}: Target soft block detected — '{soft_block}'")
                raise RuntimeError(f"Target soft block ({stage_label}): {soft_block}")

        page.wait_for_timeout(500)

    # Final check before timing out
    if is_target_captcha_present(page):
        handle_target_captcha_if_present(page, window_ctrl=window_ctrl, stage_label=stage_label)
        res = target_check()
        if res:
            return res
    soft_block = detect_target_soft_block(page)
    if soft_block:
        report_status("proxy_blocked", f"{stage_label}: Target soft block detected — '{soft_block}'")
        raise RuntimeError(f"Target soft block ({stage_label}): {soft_block}")
    return None


def fetch_code_from_graph_endpoint(otp_endpoint: dict | None, since_ms: int) -> str | None:
    if not otp_endpoint or not otp_endpoint.get("url"):
        return None
    try:
        url = f"{otp_endpoint['url']}?token={otp_endpoint['token']}&since={since_ms}"
        req = urllib.request.Request(url, method="GET")
        with urllib.request.urlopen(req, timeout=8) as resp:
            if resp.status == 200:
                data = json.loads(resp.read().decode("utf-8"))
                code = (data or {}).get("code")
                if code and re.fullmatch(r"\d{6}", str(code).strip()):
                    return str(code).strip()
    except Exception:
        pass
    return None


def _extract_text_from_message(msg):
    parts = []
    if msg.is_multipart():
        for part in msg.walk():
            if part.get_content_type() in ("text/plain", "text/html"):
                try:
                    payload = part.get_payload(decode=True)
                    if payload:
                        parts.append(payload.decode(part.get_content_charset() or "utf-8", errors="replace"))
                except Exception:
                    pass
    else:
        try:
            payload = msg.get_payload(decode=True)
            if payload:
                parts.append(payload.decode(msg.get_content_charset() or "utf-8", errors="replace"))
        except Exception:
            pass
    return "\n".join(parts)


def fetch_code_from_imap(imap_config, minutes_back=10, since_ms=0, skip=()) -> str | None:
    if not imap_config or not imap_config.get("email") or not imap_config.get("password"):
        return None
    mail = None
    try:
        mail = imaplib.IMAP4_SSL(
            imap_config.get("server") or "imap.mail.me.com",
            int(imap_config.get("port") or 993),
            timeout=20,
        )
        mail.login(imap_config["email"], imap_config["password"])
        mail.select("INBOX")
        since = (datetime.now(timezone.utc) - timedelta(days=1)).strftime("%d-%b-%Y")
        status, data = mail.search(None, f"(UNSEEN SINCE {since})")
        msg_ids = data[0].split() if (status == "OK" and data and data[0]) else []
        cutoff = datetime.now(timezone.utc) - timedelta(minutes=minutes_back)
        # Never hand back a code that predates the current attempt: on retries that stale
        # code is always rejected and the run fails for no reason.
        requested_cutoff = (
            datetime.fromtimestamp(max(0, since_ms) / 1000.0, tz=timezone.utc) - timedelta(seconds=30)
            if since_ms
            else None
        )
        for msg_id in reversed(msg_ids):
            status, msg_data = mail.fetch(msg_id, "(RFC822)")
            if status != "OK" or not msg_data or not msg_data[0]:
                continue
            msg = message_from_bytes(msg_data[0][1])
            date_hdr = msg.get("Date")
            if date_hdr:
                try:
                    msg_dt = parsedate_to_datetime(date_hdr)
                    if msg_dt.tzinfo is None:
                        msg_dt = msg_dt.replace(tzinfo=timezone.utc)
                    if msg_dt < cutoff:
                        continue
                    if requested_cutoff is not None and msg_dt < requested_cutoff:
                        continue
                except Exception:
                    pass
            sender = (str(make_header(decode_header(msg.get("From", "")))) or "").lower()
            subject = (str(make_header(decode_header(msg.get("Subject", "")))) or "").lower()
            if "target" not in sender and "target" not in subject:
                continue
            body = _extract_text_from_message(msg)
            match = VERIFICATION_CODE_RE.search(body)
            if match and match.group(1) not in skip:
                mail.store(msg_id, "+FLAGS", "\\Seen")
                return match.group(1)
    except Exception:
        pass
    finally:
        if mail:
            try:
                mail.logout()
            except Exception:
                pass
    return None


def fetch_code_via_outlook_web_tab(context, email: str, password: str, timeout_sec: int = 75) -> str | None:
    """Fallback when Outlook mailbox isn't Graph-connected: open outlook.live.com in a 2nd tab and read Target's code."""
    if not email or not password:
        return None
    report_status("code_outlook_web", "Opening Outlook Web tab to check for Target verification code...")
    mail_page = None
    try:
        mail_page = context.new_page()
        mail_page.goto("https://outlook.live.com/mail/0/", wait_until="domcontentloaded", timeout=35000)
        deadline = time.monotonic() + timeout_sec
        entered_email = False
        entered_password = False

        while time.monotonic() < deadline:
            url = (mail_page.url or "").lower()
            # Handle login prompt if not already signed in
            if "login.live.com" in url or "login.microsoftonline.com" in url:
                if not entered_email:
                    email_box = mail_page.locator('input[type="email"], input[name="loginfmt"]').filter(visible=True)
                    if email_box.count() > 0:
                        type_and_verify(mail_page, email_box.first, email, "Outlook email")
                        next_btn = mail_page.locator('#idSIButton9, button[type="submit"]').filter(visible=True)
                        if next_btn.count() > 0:
                            human_move_and_click(mail_page, next_btn.first)
                        entered_email = True
                        time.sleep(1.5)
                        continue
                if not entered_password:
                    pwd_box = mail_page.locator('input[type="password"], input[name="passwd"]').filter(visible=True)
                    if pwd_box.count() > 0:
                        type_and_verify(mail_page, pwd_box.first, password, "Outlook password")
                        sign_btn = mail_page.locator('#idSIButton9, button[type="submit"]').filter(visible=True)
                        if sign_btn.count() > 0:
                            human_move_and_click(mail_page, sign_btn.first)
                        entered_password = True
                        time.sleep(2.0)
                        continue
                # KMSI Yes button
                kmsi_btn = mail_page.locator('#acceptButton, input[value="Yes"], button:has-text("Yes")').filter(visible=True)
                if kmsi_btn.count() > 0:
                    human_move_and_click(mail_page, kmsi_btn.first)
                    time.sleep(1.5)
                    continue

            if "outlook.live.com/mail" in url:
                # Look for Target verification message row
                target_row = mail_page.locator('[role="option"], [data-convid]').filter(
                    has_text=re.compile(r"target", re.I)
                ).filter(visible=True)
                if target_row.count() > 0:
                    try:
                        human_move_and_click(mail_page, target_row.first)
                        time.sleep(1.5)
                    except Exception:
                        pass
                body_text = ""
                try:
                    pane = mail_page.locator('[role="main"], [aria-label*="Reading Pane" i]').filter(visible=True)
                    body_text = pane.first.inner_text() if pane.count() > 0 else mail_page.inner_text("body")
                except Exception:
                    pass
                match = VERIFICATION_CODE_RE.search(body_text or "")
                if match:
                    return match.group(1)

            mail_page.wait_for_timeout(3000)
    except Exception:
        pass
    finally:
        if mail_page and not mail_page.is_closed():
            try:
                mail_page.close()
            except Exception:
                pass
    return None


def retrieve_fresh_target_code(
    browser_context, page, otp_endpoint, imap_config, email, password, since_ms, skip=()
):
    """Fetch another Target code, ignoring any code that was already rejected."""
    deadline = time.monotonic() + 75
    while time.monotonic() < deadline:
        if otp_endpoint:
            code = fetch_code_from_graph_endpoint(otp_endpoint, since_ms)
            if code and code not in skip:
                return code
        if imap_config:
            code = fetch_code_from_imap(imap_config, since_ms=since_ms, skip=skip)
            if code:
                return code
        page.wait_for_timeout(4000)
    code = fetch_code_via_outlook_web_tab(browser_context, email, password, timeout_sec=60)
    if code and code not in skip:
        return code
    return None


def dismiss_target_overlays(page) -> bool:
    """Dismiss Target homepage/privacy overlays such as the Health Data Consent modal ('Continue shopping')."""
    dismissed = False
    try:
        if page.is_closed():
            return False

        # Up to 3 passes in case multiple overlays stack (e.g. Health Data Consent + promo/cookie banner)
        for _ in range(3):
            clicked_this_pass = False

            # 1. Explicit "Continue shopping" button (Health Data Consent / state privacy modal)
            continue_shopping = page.get_by_role(
                "button", name=re.compile(r"^\s*continue\s+shopping\s*$", re.I)
            ).filter(visible=True)
            if continue_shopping.count() > 0:
                try:
                    report_status("overlay", "Dismissing Target consent modal (clicking 'Continue shopping')...")
                    human_move_and_click(page, continue_shopping.first)
                    time.sleep(random.uniform(0.6, 1.1))
                    dismissed = True
                    clicked_this_pass = True
                    continue
                except Exception:
                    pass

            # 2. Any visible consent / privacy / health-data dialog button (Continue, Accept, Agree, Got it, Dismiss)
            dialogs = page.locator('[role="dialog"], [aria-modal="true"], [data-test*="modal" i], [data-test*="consent" i]').filter(visible=True)
            for idx in range(min(dialogs.count(), 4)):
                dlg = dialogs.nth(idx)
                try:
                    dlg_text = (dlg.inner_text(timeout=1000) or "").lower()
                except Exception:
                    dlg_text = ""
                if any(k in dlg_text for k in ("health data", "consent", "privacy", "cookie", "terms")):
                    consent_btn = dlg.locator('button, [role="button"], a').filter(
                        has_text=re.compile(
                            r"^\s*(?:continue(?:\s+shopping)?|accept(?:\s+all)?|i\s+agree|agree|got\s+it|ok|dismiss)\s*$",
                            re.I,
                        )
                    ).filter(visible=True)
                    if consent_btn.count() > 0:
                        try:
                            report_status("overlay", "Dismissing Target privacy/consent dialog...")
                            human_move_and_click(page, consent_btn.first)
                            time.sleep(random.uniform(0.6, 1.1))
                            dismissed = True
                            clicked_this_pass = True
                            break
                        except Exception:
                            pass
            if clicked_this_pass:
                continue

            # 3. Standard Dismiss button
            dismiss_btn = page.get_by_role("button", name=re.compile(r"^\s*dismiss\s*$", re.I)).filter(visible=True)
            if dismiss_btn.count() > 0:
                try:
                    human_move_and_click(page, dismiss_btn.first)
                    time.sleep(random.uniform(0.4, 0.8))
                    dismissed = True
                    clicked_this_pass = True
                    continue
                except Exception:
                    pass

            if not clicked_this_pass:
                break
    except Exception:
        pass
    return dismissed


def perform_post_signup_warmup(page):
    search_term = random.choice(WARMUP_SEARCH_TERMS)
    report_status("warmup", f"Step 8/8: Running post-signup warmup (searching '{search_term}')...")
    try:
        if "target.com" not in (page.url or "").lower() or "/login" in (page.url or "").lower():
            page.goto("https://www.target.com/", wait_until="domcontentloaded", timeout=35000)
            time.sleep(random.uniform(1.5, 2.5))

        dismiss_target_overlays(page)
        human_scroll(page, 0.25, 0.5)

        search_input = page.locator('[data-test="@web/Search/SearchInput"], input[type="search"]').filter(visible=True).first
        search_input.wait_for(state="visible", timeout=15000)
        type_and_verify(page, search_input, search_term, "Target search")
        time.sleep(random.uniform(0.4, 0.9))
        page.keyboard.press("Enter")

        page.wait_for_load_state("domcontentloaded", timeout=25000)
        time.sleep(random.uniform(2.0, 3.5))
        human_scroll(page, 0.2, 0.45)

        product_links = page.locator('a[href*="/p/"][data-test*="product" i], a[href*="/-/A-"]').filter(visible=True)
        count = product_links.count()
        if count > 0:
            pick_idx = random.randint(0, min(count - 1, 4))
            human_move_and_click(page, product_links.nth(pick_idx))
            page.wait_for_load_state("domcontentloaded", timeout=25000)
            time.sleep(random.uniform(2.0, 3.5))
            human_scroll(page, 0.15, 0.35)

        home_link = page.locator('a[aria-label="Target home"]').filter(visible=True)
        if home_link.count() > 0:
            human_move_and_click(page, home_link.first)
            time.sleep(random.uniform(1.5, 2.5))
        report_status("warmup_done", "Post-signup Target warmup completed.")
    except Exception as exc:
        report_status("warmup_skipped", f"Warmup note ({type(exc).__name__}), Target account already created.")


DIAG_DIR = Path(
    os.environ.get("TEMP") or os.environ.get("TMP") or os.path.expanduser("~"),
    "habibi-diag",
)

PROXY_FAILURE_RE = re.compile(
    r"net::err_(?:proxy|tunnel|connection_(?:reset|refused|closed|aborted))|proxy|"
    r"soft block|access denied|too many (?:requests|attempts)",
    re.IGNORECASE,
)


def capture_failure_artifacts(browser_context, label="target"):
    """Save a screenshot + page URL of whatever was on screen when a task failed."""
    try:
        pages = [p for p in browser_context.pages if not p.is_closed()]
    except Exception:
        return None
    if not pages:
        return None
    page = pages[-1]
    try:
        DIAG_DIR.mkdir(parents=True, exist_ok=True)
        path = DIAG_DIR / f"{label}-{datetime.now().strftime('%Y%m%d-%H%M%S')}.png"
        page.screenshot(path=str(path), full_page=False)
        report_status("diag", f"{path} | {(page.url or '').split('?')[0]}")
        return str(path)
    except Exception:
        return None


def classify_failure(exc, stage="") -> str:
    text = f"{type(exc).__name__}: {exc} [{stage}]"
    lowered = text.lower()
    if "browser window was closed" in lowered or "browser was closed" in lowered:
        return "closed"
    if re.search(r"already exists|already registered|already in use", lowered):
        return "exists"
    if "captcha" in lowered or "verification timed out" in lowered:
        return "captcha"
    if "sms" in lowered:
        return "sms"
    if "verification code" in lowered or ("code" in lowered and "otp" in lowered):
        return "otp"
    if PROXY_FAILURE_RE.search(text):
        return "proxy"
    if "timeout" in lowered or "timed out" in lowered:
        return "timeout"
    return "unknown"


def run_target_signup(config: dict):
    email = (config.get("email") or "").strip()
    password = config.get("password") or ""
    first_name = config.get("firstName") or "User"
    last_name = config.get("lastName") or "Account"
    birthdate = config.get("birthdate") or {"month": 6, "day": 15, "year": 1995}
    proxy_string = config.get("proxy")
    imap_config = config.get("imap")
    otp_endpoint = config.get("otpEndpoint")
    warmup_enabled = config.get("warmupEnabled", True)
    hide_browser = config.get("headless", True)
    show_signal_path = config.get("showBrowserSignalPath")

    if not email or not password:
        raise ValueError("Target account creation requires both email and password.")

    month_num = int(birthdate.get("month", 6))
    day_num = int(birthdate.get("day", 15))
    mm_dd = f"{month_num:02d}/{day_num:02d}"

    use_win_park = sys.platform == "win32" and HAS_INVISIBLE
    window_ctrl = BrowserWindowController(hide_initially=hide_browser, show_signal_path=show_signal_path) if use_win_park else None

    proxy_config = parse_proxy(proxy_string) if proxy_string else None
    proxy_label = proxy_config["server"] if proxy_config else "Direct (no proxy)"
    report_status(
        "starting",
        f"Starting Target signup for {email} | Proxy: {proxy_label} | Hidden: {hide_browser}",
    )

    def execute_flow(browser_context):
        try:
            browser_context.set_extra_http_headers({"Accept-Language": "en-US,en;q=0.9"})
        except Exception:
            pass
        page = browser_context.new_page()

        def on_api_response(response):
            try:
                url = response.url.lower()
                if any(k in url for k in ("auth-service", "user_session", "session", "oauth", "create_session")):
                    status = response.status
                    if status >= 400:
                        body = ""
                        try:
                            body = (response.text() or "")[:200].strip().replace("\n", " ")
                        except Exception:
                            pass
                        report_status("api_error", f"Target API [{status}] {response.url.split('?')[0]}: {body}")
            except Exception:
                pass

        page.on("response", on_api_response)

        # Step 1-2: Open Target landing directly (skip extra httpbin.org hop) & handle consent/privacy modals
        report_status("landing", "Step 1/8: Navigating to https://www.target.com/...")
        page.goto("https://www.target.com/", wait_until="domcontentloaded", timeout=45000)
        time.sleep(random.uniform(1.4, 2.8) * _SESSION_PACE["speed"])
        handle_target_captcha_if_present(page, window_ctrl=window_ctrl, stage_label="Step 1/8 (Landing)")
        dismiss_target_overlays(page)
        human_scroll(page, 0.1, 0.25, return_to_top=True)
        dismiss_target_overlays(page)

        # Step 3: Navigate to Sign in / Create account
        report_status("account_nav", "Step 3/8: Opening Account menu -> Sign in or create account...")
        sign_in_selectors = (
            '[data-test="accountNav-signIn"]',
            'button:has-text("Sign in or create account")',
            'a:has-text("Sign in or create account")',
        )

        def find_visible_sign_in():
            for sel in sign_in_selectors:
                loc = page.locator(sel).filter(visible=True)
                if loc.count() > 0:
                    return loc.first
            return None

        acct_ready = wait_for_target_transition(
            page,
            lambda: page.locator('[data-test="@web/AccountLink"]').filter(visible=True).count() > 0,
            window_ctrl=window_ctrl,
            stage_label="Step 2/8 (Landing)",
            timeout_sec=35.0,
        )
        if not acct_ready:
            raise RuntimeError("Target Account menu link did not appear on landing page.")
        acct_link = page.locator('[data-test="@web/AccountLink"]').filter(visible=True).first

        sign_in_btn = None
        for nav_attempt in range(3):
            cur_url = (page.url or "").lower()
            if (
                "/login" in cur_url
                or "login.target.com" in cur_url
                or page.locator("#username").filter(visible=True).count() > 0
                or is_target_captcha_present(page)
            ):
                break
            dismiss_target_overlays(page)
            # If the hover/account popover is already open with the Sign in button, use it directly
            sign_in_btn = find_visible_sign_in()
            if sign_in_btn is None:
                # Scroll back to top if the homepage header collapsed while scrolling
                if page.locator('[data-test="@web/AccountLink"]').filter(visible=True).count() == 0:
                    try:
                        page.evaluate("window.scrollTo(0, 0)")
                        time.sleep(0.5)
                    except Exception:
                        pass
                acct_loc = page.locator('[data-test="@web/AccountLink"]').filter(visible=True)
                if acct_loc.count() == 0:
                    # Page may already be transitioning away from homepage toward login
                    time.sleep(1.5)
                    continue
                human_move_and_click(page, acct_loc.first)
                time.sleep(random.uniform(0.7, 1.3))
                if dismiss_target_overlays(page):
                    # An overlay intercepted the Account click; retry once cleared
                    continue
                for _ in range(10):
                    sign_in_btn = find_visible_sign_in()
                    if sign_in_btn is not None:
                        break
                    if dismiss_target_overlays(page):
                        break
                    time.sleep(0.35)
            if sign_in_btn is not None:
                dismiss_target_overlays(page)
                human_move_and_click(page, sign_in_btn)
                try:
                    page.wait_for_load_state("domcontentloaded", timeout=15000)
                except Exception:
                    pass
                # Wait briefly for navigation or login form to appear before deciding to retry
                for _ in range(10):
                    after_url = (page.url or "").lower()
                    if (
                        "/login" in after_url
                        or "login.target.com" in after_url
                        or page.locator("#username").filter(visible=True).count() > 0
                        or is_target_captcha_present(page)
                    ):
                        break
                    time.sleep(0.4)
                after_url = (page.url or "").lower()
                if (
                    "/login" in after_url
                    or "login.target.com" in after_url
                    or page.locator("#username").filter(visible=True).count() > 0
                    or is_target_captcha_present(page)
                ):
                    break
                # Still on homepage (e.g., an overlay appeared or popover closed mid-click); retry
                dismiss_target_overlays(page)
                continue
            if nav_attempt == 2:
                raise RuntimeError("Could not open Target 'Sign in or create account' button after dismissing overlays.")

        time.sleep(random.uniform(0.5, 1.0))
        handle_target_captcha_if_present(page, window_ctrl=window_ctrl, stage_label="Step 3/8 (Login)")
        dismiss_target_overlays(page)

        # Step 4: Email step (patiently wait on slow resi proxies while watching for late challenges / soft blocks)
        report_status("email", f"Step 4/8: Waiting for Target email prompt ({email})...")
        username_ready = wait_for_target_transition(
            page,
            lambda: page.locator("#username").filter(visible=True).count() > 0,
            window_ctrl=window_ctrl,
            stage_label="Step 4/8 (Login screen)",
            timeout_sec=35.0,
        )
        if not username_ready:
            raise RuntimeError("Target email input (#username) did not appear.")
        username_input = page.locator("#username").filter(visible=True).first
        time.sleep(random.uniform(1.0, 2.0))
        type_and_verify(page, username_input, email, "Email")
        time.sleep(random.uniform(0.8, 1.4))

        continue_btn = page.locator("#login").filter(visible=True).first
        human_move_and_click(page, continue_btn)

        # Wait for progression out of email step: watch for #firstname, existing-account #password,
        # late-loading verification challenge (pause for manual solve), or Target soft block (fail fast!)
        email_step_result = wait_for_target_transition(
            page,
            lambda: (
                "create" if page.locator("#firstname").filter(visible=True).count() > 0
                else "existing" if (page.locator("#password").filter(visible=True).count() > 0 and page.locator("#firstname").count() == 0)
                else None
            ),
            window_ctrl=window_ctrl,
            stage_label="Step 4/8 (After Email Continue)",
            timeout_sec=30.0,
            soft_block_grace_sec=1.5,
        )
        if not email_step_result:
            # One clean retry if still sitting on #username without an error banner (e.g. slow click)
            if page.locator("#username").filter(visible=True).count() > 0:
                report_status("email_retry", "Still on email screen; clicking Continue once more...")
                try:
                    human_move_and_click(page, page.locator("#login").filter(visible=True).first)
                except Exception:
                    pass
                email_step_result = wait_for_target_transition(
                    page,
                    lambda: (
                        "create" if page.locator("#firstname").filter(visible=True).count() > 0
                        else "existing" if (page.locator("#password").filter(visible=True).count() > 0 and page.locator("#firstname").count() == 0)
                        else None
                    ),
                    window_ctrl=window_ctrl,
                    stage_label="Step 4/8 (After Email Retry)",
                    timeout_sec=25.0,
                    soft_block_grace_sec=1.0,
                )
        if not email_step_result:
            report_status("proxy_blocked", "Target did not advance past email step (possible soft block).")
            raise RuntimeError("Target did not advance past email step.")
        if email_step_result == "existing":
            report_status("existing_account", f"Target account already exists for {email}.")
            raise RuntimeError(f"Target account already exists for {email}.")

        # Step 5: Name, password option, password & Create account
        report_status("details", f"Step 5/8: Entering name ({first_name} {last_name}) & password...")
        first_input = page.locator("#firstname").filter(visible=True).first
        first_input.wait_for(state="visible", timeout=20000)
        type_and_verify(page, first_input, first_name, "First name")

        last_input = page.locator("#lastname").filter(visible=True).first
        type_and_verify(page, last_input, last_name, "Last name")

        # Select password option to reveal password input
        time.sleep(random.uniform(0.4, 0.8))
        pwd_input_loc = page.locator("#password, input[name*='password' i], input[autocomplete='new-password']").filter(visible=True)
        if pwd_input_loc.count() == 0:
            revealed = False
            # 1. Real click on #password-checkbox or auth-factor radio (NOT .check() which skips React events)
            pwd_radio = page.locator('#password-checkbox, input[name="auth-factor"]').filter(visible=True)
            if pwd_radio.count() > 0:
                try:
                    human_move_and_click(page, pwd_radio.first)
                    time.sleep(0.8)
                    if pwd_input_loc.count() > 0:
                        revealed = True
                except Exception:
                    pass

                if not revealed:
                    try:
                        pwd_radio.first.click(force=True)
                        time.sleep(0.8)
                        if pwd_input_loc.count() > 0:
                            revealed = True
                    except Exception:
                        pass

            # 2. Click label or wrapper
            if not revealed:
                pwd_label = page.locator('label[for="password-checkbox"], label:has(#password-checkbox)').filter(visible=True)
                if pwd_label.count() > 0:
                    try:
                        human_move_and_click(page, pwd_label.first)
                        time.sleep(0.8)
                        if pwd_input_loc.count() > 0:
                            revealed = True
                    except Exception:
                        pass

            # 3. Fallback text click
            if not revealed:
                pw_text = page.locator('label, span, div, p').filter(has_text=re.compile(r"create\s*a\s*password|password", re.I)).filter(visible=True)
                for idx in range(min(pw_text.count(), 3)):
                    try:
                        human_move_and_click(page, pw_text.nth(idx))
                        time.sleep(0.8)
                        if pwd_input_loc.count() > 0:
                            revealed = True
                            break
                    except Exception:
                        continue

        pwd_input = page.locator("#password, input[name*='password' i], input[autocomplete='new-password']").filter(visible=True).first
        pwd_input.wait_for(state="visible", timeout=15000)
        type_and_verify(page, pwd_input, password, "Password")

        keep_signed_in = page.locator("#keepMeSignedIn").filter(visible=True)
        if keep_signed_in.count() > 0:
            try:
                if not keep_signed_in.first.is_checked():
                    human_move_and_click(page, keep_signed_in.first)
                    time.sleep(0.3)
            except Exception:
                pass

        code_sent_since_ms = int(time.time() * 1000) - 5000
        create_btn = page.locator('[data-test="form-submit-button"], #createAccount, button:has-text("Create account")').filter(visible=True).first
        human_move_and_click(page, create_btn)

        # Step 6: Verification code (continuously watch for late challenges & soft blocks on slow proxies)
        report_status("verification_code", "Step 6/8: Waiting for Target verification code screen...")
        code_selector = 'input[placeholder="Enter your code"], input[name*="code" i]'
        post_create = wait_for_target_transition(
            page,
            lambda: (
                "code" if page.locator(code_selector).filter(visible=True).count() > 0
                else "birthday" if page.locator('[data-test="birthday-field"], #birthdayField').filter(visible=True).count() > 0
                else "done" if ("target.com" in (page.url or "").lower() and "/login" not in (page.url or "").lower() and page.locator("#firstname").count() == 0)
                else None
            ),
            window_ctrl=window_ctrl,
            stage_label="Step 5/8 (After Create Account)",
            timeout_sec=35.0,
            soft_block_grace_sec=1.5,
        )
        if not post_create:
            raise RuntimeError("Target verification code screen did not appear after clicking Create account.")

        if post_create == "code":
            code_input = page.locator(code_selector).filter(visible=True).first
            code = None
            if otp_endpoint:
                report_status("code_graph", "Polling Connected Outlook mailbox via Graph API for Target code...")
                graph_deadline = time.monotonic() + 75
                while time.monotonic() < graph_deadline and not code:
                    code = fetch_code_from_graph_endpoint(otp_endpoint, code_sent_since_ms)
                    if code:
                        report_status("code_found", "Retrieved 6-digit Target code from Connected Outlook!")
                        break
                    page.wait_for_timeout(4000)

            if not code and imap_config:
                report_status("code_imap", "Checking IMAP inbox for Target code...")
                imap_deadline = time.monotonic() + 30
                while time.monotonic() < imap_deadline and not code:
                    code = fetch_code_from_imap(imap_config, since_ms=code_sent_since_ms)
                    if code:
                        report_status("code_found", "Retrieved 6-digit Target code via IMAP!")
                        break
                    page.wait_for_timeout(4000)

            if not code:
                code = fetch_code_via_outlook_web_tab(browser_context, email, password, timeout_sec=75)
                if code:
                    report_status("code_found", "Retrieved 6-digit Target code from Outlook Web!")

            if code:
                report_status("code_entering", "Entering Target verification code...")
                type_and_verify(page, code_input, code, "Verification code")
                time.sleep(random.uniform(0.4, 0.8))
                verify_btn = page.locator("#verify").filter(visible=True).first
                human_move_and_click(page, verify_btn)
                verified_state = wait_for_target_transition(
                    page,
                    lambda: (
                        "birthday" if page.locator('[data-test="birthday-field"], #birthdayField').filter(visible=True).count() > 0
                        else "skip" if page.locator('[data-test="@web/auth-components/preference-capture/skip"]').filter(visible=True).count() > 0
                        else "done" if ("target.com" in (page.url or "").lower() and "/login" not in (page.url or "").lower())
                        else None
                    ),
                    window_ctrl=window_ctrl,
                    stage_label="Step 6/8 (After Code Verify)",
                    timeout_sec=35.0,
                    soft_block_grace_sec=1.5,
                )
                if not verified_state:
                    # A stale or mistyped code is the usual cause; fetch a different one and
                    # try once more before failing the whole task.
                    rejected = page.locator('[role="alert"], [data-test="auth-alert-message"], .error').filter(visible=True)
                    hint = ""
                    try:
                        if rejected.count() > 0:
                            hint = " ".join((rejected.first.inner_text(timeout=800) or "").split())[:140]
                    except Exception:
                        hint = ""
                    report_status(
                        "code_rejected",
                        f"Target did not accept the code{f' ({hint})' if hint else ''} — fetching a fresh code...",
                    )
                    retry_code = retrieve_fresh_target_code(
                        browser_context, page, otp_endpoint, imap_config, email, password,
                        int(time.time() * 1000) - 5000, skip={code},
                    )
                    if retry_code:
                        report_status("code_entering", "Entering a fresh Target verification code...")
                        try:
                            code_input.fill("")
                        except Exception:
                            pass
                        type_and_verify(page, code_input, retry_code, "Verification code")
                        time.sleep(random.uniform(0.4, 0.8))
                        human_move_and_click(page, page.locator("#verify").filter(visible=True).first)
                        verified_state = wait_for_target_transition(
                            page,
                            lambda: (
                                "birthday" if page.locator('[data-test="birthday-field"], #birthdayField').filter(visible=True).count() > 0
                                else "skip" if page.locator('[data-test="@web/auth-components/preference-capture/skip"]').filter(visible=True).count() > 0
                                else "done" if ("target.com" in (page.url or "").lower() and "/login" not in (page.url or "").lower())
                                else None
                            ),
                            window_ctrl=window_ctrl,
                            stage_label="Step 6/8 (After Code Retry)",
                            timeout_sec=35.0,
                            soft_block_grace_sec=1.5,
                        )
                if not verified_state:
                    raise RuntimeError("Target did not confirm account verification after submitting code.")
            else:
                if window_ctrl is not None and window_ctrl.is_hidden:
                    window_ctrl.reveal()
                report_status("code_manual", "Could not retrieve Target code automatically — please enter it in the browser...")
                manual_ok = wait_for_target_transition(
                    page,
                    lambda: (
                        "birthday" if page.locator('[data-test="birthday-field"], #birthdayField').filter(visible=True).count() > 0
                        else "skip" if page.locator('[data-test="@web/auth-components/preference-capture/skip"]').filter(visible=True).count() > 0
                        else "done" if ("target.com" in (page.url or "").lower() and "/login" not in (page.url or "").lower())
                        else None
                    ),
                    window_ctrl=window_ctrl,
                    stage_label="Step 6/8 (Manual Code Entry)",
                    timeout_sec=240.0,
                    soft_block_grace_sec=3.0,
                )
                if not manual_ok:
                    raise RuntimeError("Timed out waiting for manual Target verification code entry.")

        # Step 7: Target Circle birthday (MM/DD) & skip preferences
        report_status("target_circle", f"Step 7/8: Entering Target Circle birthday ({mm_dd})...")
        bday_field = page.locator('[data-test="birthday-field"], #birthdayField').filter(visible=True)
        try:
            bday_field.first.wait_for(state="visible", timeout=15000)
            type_and_verify(page, bday_field.first, mm_dd, "Birthday")
            time.sleep(random.uniform(0.4, 0.8))
            join_btn = page.locator('[data-test="EnrollmentJoinForFreeButton"]').filter(visible=True).first
            human_move_and_click(page, join_btn)
            time.sleep(random.uniform(1.5, 2.5))
        except Exception:
            report_status("target_circle_skip", "Target Circle birthday prompt not shown; continuing...")

        skip_pref = page.locator('[data-test="@web/auth-components/preference-capture/skip"]').filter(visible=True)
        try:
            skip_pref.first.wait_for(state="visible", timeout=12000)
            human_move_and_click(page, skip_pref.first)
            time.sleep(random.uniform(1.5, 2.5))
        except Exception:
            pass

        report_status("account_created", f"Step 7/8: Target account created & verified for {email}!")

        # Step 8: Post-signup warmup
        if warmup_enabled:
            perform_post_signup_warmup(page)

        report_status("completed", f"Target account setup completed for {email}!")
        time.sleep(3)
        return True

    def run_with_standard_playwright():
        if sync_playwright is None:
            raise RuntimeError("Neither invisible-playwright nor playwright is installed in this Python environment.")
        report_status("browser_launch", "Launching Firefox browser for Target signup...")
        with sync_playwright() as p:
            launch_args = {"firefox_user_prefs": BROWSER_EXTRA_PREFS}
            if proxy_config:
                launch_args["proxy"] = proxy_config
            browser = p.firefox.launch(headless=bool(hide_browser), **launch_args)
            try:
                context = browser.new_context(
                    locale="en-US",
                    extra_http_headers={"Accept-Language": "en-US,en;q=0.9"},
                )
                try:
                    execute_flow(context)
                except Exception:
                    capture_failure_artifacts(context, "target")
                    raise
            finally:
                browser.close()

    if HAS_INVISIBLE:
        report_status("browser_launch", "Launching browser for Target signup...")
        pw_headless = False if use_win_park else bool(hide_browser)
        if window_ctrl is not None:
            window_ctrl.start()
        try:
            ctx_mgr = None
            browser = None
            try:
                ctx_mgr, browser = _enter_invisible(proxy_config, pw_headless)
            except Exception as launch_err:
                if sync_playwright is not None:
                    report_status(
                        "browser_fallback",
                        f"Direct/stealth launcher unavailable ({type(launch_err).__name__}); falling back to standard Firefox...",
                    )
                    run_with_standard_playwright()
                    return
                raise
            try:
                ctx = browser.new_context() if hasattr(browser, "new_context") else browser
                try:
                    execute_flow(ctx)
                except Exception:
                    capture_failure_artifacts(ctx, "target")
                    raise
            finally:
                ctx_mgr.__exit__(None, None, None)
        finally:
            if window_ctrl is not None:
                window_ctrl.stop()
    else:
        run_with_standard_playwright()


def main():
    parser = argparse.ArgumentParser(description="Target signup task worker")
    parser.add_argument("--config", help="Path to JSON task configuration file")
    args = parser.parse_args()

    config = {}
    if args.config and Path(args.config).exists():
        try:
            config = json.loads(Path(args.config).read_text(encoding="utf-8"))
        except Exception as exc:
            report_status("error", f"Could not read config file: {exc}")
            sys.exit(1)
    if not config:
        report_status("error", "No task configuration provided.")
        sys.exit(1)

    try:
        run_target_signup(config)
    except Exception as exc:
        print(
            "RESULT: " + json.dumps({"ok": False, "code": classify_failure(exc), "message": f"{type(exc).__name__}: {exc}"}),
            flush=True,
        )
        report_status("failed", f"{type(exc).__name__}: {exc}")
        sys.exit(1)


if __name__ == "__main__":
    main()
