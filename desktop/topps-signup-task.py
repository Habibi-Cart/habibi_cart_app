#!/usr/bin/env python3
"""
Topps.com (Fanatics ONE) account creation worker using invisible_playwright / playwright.
Follows the recorded Topps signup + email verification link + MFA code + warmup flow, with
real-desktop hidden window parking, Show Browser support, and automatic Graph / IMAP / Outlook Web
verification link & 6-digit code retrieval.
"""

import argparse
import ctypes
from datetime import datetime, timedelta, timezone
from email import message_from_bytes
from email.header import decode_header, make_header
from email.utils import getaddresses, parsedate_to_datetime
import html as html_lib
import imaplib
import json
import os
from pathlib import Path
import random
import re
import subprocess
import sys
import threading
import time
import urllib.parse
import urllib.request

if sys.platform == "win32":
    from ctypes import wintypes
else:
    wintypes = None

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


VERIFICATION_CODE_RE = re.compile(r"\b(\d{6})\b")
HREF_RE = re.compile(r'<a\b[^>]*href=["\'](https?://[^"\']+)["\'][^>]*>(.*?)</a>', re.IGNORECASE | re.DOTALL)
PLAIN_URL_RE = re.compile(r'https?://[^\s<>"\'\)\]]+', re.IGNORECASE)
TAG_STRIP_RE = re.compile(r"<[^>]+>")

SKIP_URL_RE = re.compile(
    r"unsubscribe|privacy|terms|policy|help|support|facebook\.com|twitter\.com|x\.com|instagram\.com|"
    r"youtube\.com|tiktok\.com|linkedin\.com|apple\.com|play\.google\.com|mailto:|"
    r"\.(?:png|jpe?g|gif|svg|webp|ico|css|js)(?:\?|$)",
    re.IGNORECASE,
)

VERIFY_URL_HINT_RE = re.compile(
    r"verif|confirm|activat|validat|email|token|ticket|auth|fanatics|topps|click\.|links\.|email\.",
    re.IGNORECASE,
)

VERIFY_TEXT_HINT_RE = re.compile(
    r"verify|confirm|activate|validate|complete|email",
    re.IGNORECASE,
)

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
    # throttling stalls Cloudflare/Turnstile work and makes challenges look stuck.
    "widget.windows.window_occlusion_tracking.enabled": False,
    "widget.windows.window_occlusion_tracking.max_optimized_window_size": 0,
    "widget.windows.window_occlusion_tracking.min_optimized_window_size": 0,
    "dom.min_background_timeout_value": 4,
    "dom.timeout.enable_budget_timer_throttling": False,
    "dom.timeout.background_throttling_max_budget": -1,
}


def report_status(stage: str, message: str):
    print(f"STATUS: {stage} {message}", flush=True)


def message_matches_recipient(msg, target_recipient: str | None) -> bool:
    """Return True when the message is addressed to target_recipient (or no recipient filter/headers exist)."""
    target = (target_recipient or "").strip().lower()
    if not target:
        return True
    headers = ("To", "Cc", "Delivered-To", "X-Original-To", "Envelope-To")
    raw_values = [val for h in headers for val in msg.get_all(h, [])]
    recipients = {addr.strip().lower() for _, addr in getaddresses(raw_values) if addr and addr.strip()}
    if not recipients:
        return True
    return target in recipients


def reveal_position(slot_index: int = 0) -> tuple[int, int]:
    slot = max(0, int(slot_index or 0)) % 4
    return (100 + slot * 52, 80 + slot * 40)


def sanitize_diag_token(task_id: str | None = None) -> str:
    raw = str(task_id or os.getpid())
    cleaned = re.sub(r"[^a-zA-Z0-9_-]+", "", raw)[:16]
    return cleaned or str(os.getpid())


class _Win32WindowApi:
    """64-bit-safe private Win32 bindings so SetWindowPos / SetWindowLongPtrW never truncate HWNDs."""

    _instance = None

    @classmethod
    def get(cls):
        if cls._instance is None:
            cls._instance = cls()
        return cls._instance

    def __init__(self):
        long_ptr = ctypes.c_ssize_t

        class PROCESSENTRY32W(ctypes.Structure):
            _fields_ = [
                ("dwSize", wintypes.DWORD),
                ("cntUsage", wintypes.DWORD),
                ("th32ProcessID", wintypes.DWORD),
                ("th32DefaultHeapID", ctypes.c_void_p),
                ("th32ModuleID", wintypes.DWORD),
                ("cntThreads", wintypes.DWORD),
                ("th32ParentProcessID", wintypes.DWORD),
                ("pcPriClassBase", ctypes.c_long),
                ("dwFlags", wintypes.DWORD),
                ("szExeFile", wintypes.WCHAR * 260),
            ]

        self.PROCESSENTRY32W = PROCESSENTRY32W
        self.WNDENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

        k32 = ctypes.WinDLL("kernel32")
        k32.CreateToolhelp32Snapshot.argtypes = [wintypes.DWORD, wintypes.DWORD]
        k32.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
        k32.Process32FirstW.argtypes = [wintypes.HANDLE, ctypes.POINTER(PROCESSENTRY32W)]
        k32.Process32FirstW.restype = wintypes.BOOL
        k32.Process32NextW.argtypes = [wintypes.HANDLE, ctypes.POINTER(PROCESSENTRY32W)]
        k32.Process32NextW.restype = wintypes.BOOL
        k32.CloseHandle.argtypes = [wintypes.HANDLE]
        k32.CloseHandle.restype = wintypes.BOOL
        self.kernel32 = k32

        u32 = ctypes.WinDLL("user32")
        u32.EnumWindows.argtypes = [self.WNDENUMPROC, wintypes.LPARAM]
        u32.EnumWindows.restype = wintypes.BOOL
        u32.IsWindow.argtypes = [wintypes.HWND]
        u32.IsWindow.restype = wintypes.BOOL
        u32.IsWindowVisible.argtypes = [wintypes.HWND]
        u32.IsWindowVisible.restype = wintypes.BOOL
        u32.IsIconic.argtypes = [wintypes.HWND]
        u32.IsIconic.restype = wintypes.BOOL
        u32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
        u32.GetWindowThreadProcessId.restype = wintypes.DWORD
        u32.GetWindowRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
        u32.GetWindowRect.restype = wintypes.BOOL
        if ctypes.sizeof(ctypes.c_void_p) == 8:
            get_long = u32.GetWindowLongPtrW
            set_long = u32.SetWindowLongPtrW
        else:
            get_long = u32.GetWindowLongW
            set_long = u32.SetWindowLongW
        get_long.argtypes = [wintypes.HWND, ctypes.c_int]
        get_long.restype = long_ptr
        set_long.argtypes = [wintypes.HWND, ctypes.c_int, long_ptr]
        set_long.restype = long_ptr
        self.get_window_long = get_long
        self.set_window_long = set_long
        u32.SetLayeredWindowAttributes.argtypes = [
            wintypes.HWND, wintypes.COLORREF, wintypes.BYTE, wintypes.DWORD
        ]
        u32.SetLayeredWindowAttributes.restype = wintypes.BOOL
        u32.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
        u32.ShowWindow.restype = wintypes.BOOL
        u32.SetWindowPos.argtypes = [
            wintypes.HWND, wintypes.HWND,
            ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
            wintypes.UINT,
        ]
        u32.SetWindowPos.restype = wintypes.BOOL
        u32.BringWindowToTop.argtypes = [wintypes.HWND]
        u32.BringWindowToTop.restype = wintypes.BOOL
        u32.SetForegroundWindow.argtypes = [wintypes.HWND]
        u32.SetForegroundWindow.restype = wintypes.BOOL
        u32.SystemParametersInfoW.argtypes = [
            wintypes.UINT, wintypes.UINT, ctypes.c_void_p, wintypes.UINT
        ]
        u32.SystemParametersInfoW.restype = wintypes.BOOL
        self.user32 = u32


class BrowserWindowController:
    """Keeps hidden browsers invisible & click-through on the real monitor on Windows (hidden on macOS), with instant Show Browser reveal into the visible viewport."""

    def __init__(self, hide_initially: bool, show_signal_path: str | None = None, slot_index: int = 0):
        self.is_hidden = bool(hide_initially)
        self.show_signal_path = show_signal_path
        self.slot_index = max(0, int(slot_index or 0))
        self._stop_event = threading.Event()
        self._thread = None
        self._managed_hwnds: set[int] = set()
        self._alpha_zeroed: set[int] = set()
        self._reveal_pending = False
        self._lock = threading.Lock()
        self._root_pid = os.getpid()

    def start(self):
        if sys.platform not in ("win32", "darwin"):
            return
        self._thread = threading.Thread(target=self._watch_loop, daemon=True)
        self._thread.start()

    def stop(self):
        self._stop_event.set()
        if self._thread is not None:
            self._thread.join(timeout=1.5)

    def _consume_show_signal(self):
        if not self.show_signal_path:
            return
        try:
            Path(self.show_signal_path).unlink(missing_ok=True)
        except Exception:
            pass

    def _darwin_descendant_pids(self) -> list[int]:
        try:
            out = subprocess.check_output(["ps", "-eo", "pid=,ppid="], text=True, timeout=2)
            children: dict[int, list[int]] = {}
            for line in out.splitlines():
                parts = line.split()
                if len(parts) == 2 and parts[0].isdigit() and parts[1].isdigit():
                    children.setdefault(int(parts[1]), []).append(int(parts[0]))
            found: list[int] = []
            stack = [self._root_pid]
            seen = {self._root_pid}
            while stack:
                pid = stack.pop()
                for child in children.get(pid, ()):
                    if child not in seen:
                        seen.add(child)
                        found.append(child)
                        stack.append(child)
            return found
        except Exception:
            return []

    def _darwin_set_visibility(self, visible: bool):
        pids = self._darwin_descendant_pids()
        if not pids:
            return
        x, y = reveal_position(self.slot_index)
        pid_list = ",".join(str(p) for p in pids)
        script = (
            'tell application "System Events"\n'
            f'  repeat with p in (every application process whose unix id is in {{{pid_list}}})\n'
            + (
                '    set visible of p to true\n'
                '    set frontmost of p to true\n'
                f'    try\n      set position of front window of p to {{{x}, {y}}}\n    end try\n'
                if visible
                else '    set visible of p to false\n'
            )
            + '  end repeat\nend tell'
        )
        try:
            subprocess.run(["osascript", "-e", script], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=3)
        except Exception:
            pass

    def reveal(self, force: bool = False):
        with self._lock:
            was_hidden = self.is_hidden
            self.is_hidden = False
            hwnds = list(self._managed_hwnds)
        if sys.platform == "win32":
            found = self._find_child_windows()
            if found:
                hwnds = list(dict.fromkeys([*hwnds, *found]))
            with self._lock:
                self._managed_hwnds.update(hwnds)
                self._reveal_pending = not bool(hwnds)
            for hwnd in hwnds:
                self._show_hwnd(hwnd)
        elif sys.platform == "darwin":
            self._darwin_set_visibility(True)
        if was_hidden or force:
            report_status("browser_shown", "Browser window opened on screen.")

    def hide(self):
        with self._lock:
            if self.is_hidden:
                return
            self.is_hidden = True
            self._reveal_pending = False
            hwnds = list(self._managed_hwnds)
        if sys.platform == "win32":
            if not hwnds:
                hwnds = self._find_child_windows()
            with self._lock:
                self._managed_hwnds.update(hwnds)
            for hwnd in hwnds:
                self._hide_hwnd(hwnd)
        elif sys.platform == "darwin":
            self._darwin_set_visibility(False)
        report_status("browser_hidden", "Browser window hidden.")

    def _work_area(self) -> tuple[int, int, int, int]:
        api = _Win32WindowApi.get()
        rect = wintypes.RECT()
        if api.user32.SystemParametersInfoW(0x0030, 0, ctypes.byref(rect), 0):
            if rect.right > rect.left and rect.bottom > rect.top:
                return (int(rect.left), int(rect.top), int(rect.right), int(rect.bottom))
        return (0, 0, 1600, 900)

    def _descendant_pids(self) -> set[int]:
        api = _Win32WindowApi.get()
        snap = api.kernel32.CreateToolhelp32Snapshot(0x00000002, 0)
        invalid = ctypes.c_void_p(-1).value
        if not snap or snap == invalid:
            return set()
        children_by_parent: dict[int, list[int]] = {}
        try:
            entry = api.PROCESSENTRY32W()
            entry.dwSize = ctypes.sizeof(api.PROCESSENTRY32W)
            ok = api.kernel32.Process32FirstW(snap, ctypes.byref(entry))
            while ok:
                children_by_parent.setdefault(int(entry.th32ParentProcessID), []).append(int(entry.th32ProcessID))
                ok = api.kernel32.Process32NextW(snap, ctypes.byref(entry))
        finally:
            api.kernel32.CloseHandle(snap)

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
        api = _Win32WindowApi.get()
        u32 = api.user32
        pids = self._descendant_pids()
        if not pids:
            return []
        found: list[int] = []

        def enum_cb(hwnd, _lparam):
            if not u32.IsWindowVisible(hwnd):
                return True
            pid = wintypes.DWORD()
            u32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
            if int(pid.value) not in pids:
                return True
            if u32.IsIconic(hwnd):
                found.append(int(hwnd))
                return True
            rect = wintypes.RECT()
            if u32.GetWindowRect(hwnd, ctypes.byref(rect)):
                if (rect.right - rect.left) >= 200 and (rect.bottom - rect.top) >= 150:
                    found.append(int(hwnd))
            return True

        u32.EnumWindows(api.WNDENUMPROC(enum_cb), 0)
        return found

    def _hide_hwnd(self, hwnd: int):
        api = _Win32WindowApi.get()
        u32 = api.user32
        if not u32.IsWindow(hwnd):
            return
        GWL_EXSTYLE = -20
        WS_EX_LAYERED = 0x00080000
        WS_EX_TRANSPARENT = 0x00000020
        WS_EX_TOOLWINDOW = 0x00000080
        WS_EX_APPWINDOW = 0x00040000
        WS_EX_NOACTIVATE = 0x08000000
        LWA_ALPHA = 0x00000002
        SW_SHOWNOACTIVATE = 4
        SWP_NOSIZE = 0x0001
        SWP_NOMOVE = 0x0002
        SWP_NOACTIVATE = 0x0010
        SWP_FRAMECHANGED = 0x0020

        if u32.IsIconic(hwnd):
            u32.ShowWindow(hwnd, SW_SHOWNOACTIVATE)

        ex_style = api.get_window_long(hwnd, GWL_EXSTYLE)
        hidden_mask = WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE
        new_style = (ex_style | hidden_mask) & ~WS_EX_APPWINDOW
        style_changed = new_style != ex_style
        if style_changed:
            api.set_window_long(hwnd, GWL_EXSTYLE, new_style)
        if style_changed or hwnd not in self._alpha_zeroed:
            u32.SetLayeredWindowAttributes(hwnd, 0, 0, LWA_ALPHA)
            self._alpha_zeroed.add(hwnd)

        work_left, work_top, work_right, work_bottom = self._work_area()
        rect = wintypes.RECT()
        u32.GetWindowRect(hwnd, ctypes.byref(rect))
        slot = self.slot_index % 4
        target_x = work_left + 48 + slot * 36
        target_y = work_top + 40 + slot * 28
        out_of_work_area = (
            rect.left < work_left - 50
            or rect.top < work_top - 50
            or rect.left > work_right - 120
            or rect.top > work_bottom - 120
        )
        if out_of_work_area:
            u32.SetWindowPos(
                hwnd, wintypes.HWND(1), target_x, target_y, 0, 0,
                SWP_NOSIZE | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            )
        elif style_changed:
            u32.SetWindowPos(
                hwnd, wintypes.HWND(1), 0, 0, 0, 0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            )

    def _show_hwnd(self, hwnd: int):
        api = _Win32WindowApi.get()
        u32 = api.user32
        if not u32.IsWindow(hwnd):
            return
        GWL_EXSTYLE = -20
        WS_EX_LAYERED = 0x00080000
        WS_EX_TRANSPARENT = 0x00000020
        WS_EX_TOOLWINDOW = 0x00000080
        WS_EX_APPWINDOW = 0x00040000
        WS_EX_NOACTIVATE = 0x08000000
        LWA_ALPHA = 0x00000002
        SW_SHOW = 5
        SW_RESTORE = 9
        SWP_NOSIZE = 0x0001
        SWP_FRAMECHANGED = 0x0020
        SWP_SHOWWINDOW = 0x0040

        self._alpha_zeroed.discard(hwnd)
        ex_style = api.get_window_long(hwnd, GWL_EXSTYLE)
        if ex_style & WS_EX_LAYERED:
            u32.SetLayeredWindowAttributes(hwnd, 0, 255, LWA_ALPHA)
        clear_mask = WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_LAYERED
        new_style = (ex_style & ~clear_mask) | WS_EX_APPWINDOW
        if new_style != ex_style:
            api.set_window_long(hwnd, GWL_EXSTYLE, new_style)

        if u32.IsIconic(hwnd):
            u32.ShowWindow(hwnd, SW_RESTORE)
        else:
            u32.ShowWindow(hwnd, SW_SHOW)

        work_left, work_top, work_right, work_bottom = self._work_area()
        rect = wintypes.RECT()
        u32.GetWindowRect(hwnd, ctypes.byref(rect))
        cur_w = max(200, rect.right - rect.left)
        cur_h = max(150, rect.bottom - rect.top)

        raw_x, raw_y = reveal_position(self.slot_index)
        max_x = max(work_left + 16, work_right - cur_w - 16)
        max_y = max(work_top + 16, work_bottom - cur_h - 16)
        x = min(max(work_left + raw_x, work_left + 16), max_x)
        y = min(max(work_top + raw_y, work_top + 16), max_y)

        flags = SWP_NOSIZE | SWP_SHOWWINDOW | SWP_FRAMECHANGED
        u32.SetWindowPos(hwnd, wintypes.HWND(-1), x, y, 0, 0, flags)
        u32.SetWindowPos(hwnd, wintypes.HWND(-2), x, y, 0, 0, flags)
        u32.BringWindowToTop(hwnd)
        u32.SetForegroundWindow(hwnd)

    def _needs_reveal_repair(self, hwnd: int) -> bool:
        api = _Win32WindowApi.get()
        u32 = api.user32
        if not u32.IsWindow(hwnd):
            return False
        if hwnd in self._alpha_zeroed:
            return True
        ex_style = api.get_window_long(hwnd, -20)
        if ex_style & 0x00000020:
            return True
        if u32.IsIconic(hwnd):
            return False
        rect = wintypes.RECT()
        if u32.GetWindowRect(hwnd, ctypes.byref(rect)):
            if rect.left < -10000 or rect.top < -10000:
                return True
        return False

    def _watch_loop(self):
        while not self._stop_event.is_set():
            try:
                if self.show_signal_path and Path(self.show_signal_path).exists():
                    self._consume_show_signal()
                    self.reveal(force=True)
                if self.is_hidden:
                    if sys.platform == "win32":
                        hwnds = self._find_child_windows()
                        with self._lock:
                            for hwnd in hwnds:
                                self._managed_hwnds.add(hwnd)
                            should_hide = self.is_hidden
                        if should_hide:
                            for hwnd in hwnds:
                                self._hide_hwnd(hwnd)
                    elif sys.platform == "darwin":
                        self._darwin_set_visibility(False)
                elif sys.platform == "win32":
                    hwnds = self._find_child_windows()
                    with self._lock:
                        pending = self._reveal_pending and bool(hwnds)
                        if pending:
                            self._reveal_pending = False
                        self._managed_hwnds.update(hwnds)
                        still_visible = not self.is_hidden
                    if still_visible:
                        for hwnd in hwnds:
                            if pending or self._needs_reveal_repair(hwnd):
                                self._show_hwnd(hwnd)
            except Exception:
                pass
            self._stop_event.wait(0.08 if self.is_hidden and sys.platform == "win32" else 0.35)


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


def human_move_and_click(page, locator):
    locator.scroll_into_view_if_needed()
    try:
        box = locator.bounding_box()
    except Exception:
        box = None
    if box:
        x_center = box["x"] + box["width"] / 2
        y_center = box["y"] + box["height"] / 2
        page.mouse.move(x_center, y_center, steps=random.randint(10, 18))
        time.sleep(random.uniform(0.2, 0.55))
        jitter_x = x_center + random.uniform(-4, 4)
        jitter_y = y_center + random.uniform(-4, 4)
        page.mouse.move(jitter_x, jitter_y, steps=2)
        time.sleep(random.uniform(0.1, 0.25))
        page.mouse.move(x_center, y_center, steps=2)
        time.sleep(random.uniform(0.08, 0.2))
        page.mouse.click(x_center, y_center)
        return
    try:
        locator.click()
    except Exception as exc:
        if "mouseup landed on" not in str(exc) and "did not reach the element" not in str(exc):
            raise


def human_type(element, text, page=None):
    target_page = page or element.page
    human_move_and_click(target_page, element)
    time.sleep(random.uniform(0.12, 0.28))
    try:
        has_focus = element.evaluate("node => node === node.ownerDocument.activeElement")
    except Exception:
        has_focus = False
    if not has_focus:
        element.focus()

    for i, char in enumerate(text):
        target_page.keyboard.type(char)
        delay = random.uniform(0.03, 0.12)
        if char in (" ", ".", "@", "-") or (i > 0 and random.random() < 0.08):
            delay += random.uniform(0.04, 0.14)
        if random.random() < 0.06:
            delay += random.uniform(0.35, 0.9)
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


def human_scroll(page, segments_range=(2, 4)):
    try:
        segments = random.randint(segments_range[0], segments_range[1])
        for _ in range(segments):
            scroll_amount = random.randint(120, 360)
            page.mouse.wheel(0, scroll_amount)
            time.sleep(random.uniform(0.9, 2.2))
            if random.random() < 0.3:
                page.mouse.wheel(0, -random.randint(40, 120))
                time.sleep(random.uniform(0.4, 1.0))
        time.sleep(random.uniform(0.8, 1.6))
    except Exception:
        pass


def is_topps_challenge_active(page) -> bool:
    """Detect whether Topps / Cloudflare interstitial or anti-bot challenge is currently blocking the page."""
    try:
        if page.is_closed():
            return False
        url = (page.url or "").lower()
        if "__cf_chl_" in url:
            return True
        if page.locator('div#static-nav, a[href*="/customer/account/login"]').filter(visible=True).count() > 0:
            return False
        if page.locator("#captcha-container").filter(visible=True).count() > 0:
            return True
        title = (page.title() or "").lower()
        if "just a moment" in title or "attention required" in title:
            return True
        body_flag = page.evaluate("""() => {
            const text = (document.body?.innerText || '').toLowerCase();
            if (!text) return false;
            return (
                text.includes('not a robot') ||
                text.includes('verify you are human') ||
                text.includes('checking your browser')
            );
        }""")
        return bool(body_flag)
    except Exception:
        return False


# ============================================================================
# NEW: challenge target finder + auto-solver (replaces wait_for_topps_challenge_to_clear)
# ============================================================================

def find_topps_challenge_target(page):
    """
    Locate the clickable Topps / Cloudflare verification target.
    Returns (locator, description) or (None, None).
    """
    # A) Cloudflare Turnstile widget (checkbox lives inside a cross-origin iframe)
    turnstile_frames = page.locator(
        'iframe[src*="challenges.cloudflare.com"], '
        'iframe[title*="challenge" i], '
        'iframe[title*="turnstile" i], '
        'iframe[title*="widget" i]'
    ).filter(visible=True)

    if turnstile_frames.count() > 0:
        frame = turnstile_frames.first
        try:
            fh = frame.element_handle()
            if fh:
                cf = fh.content_frame()
                if cf:
                    cb = cf.locator(
                        'input[type="checkbox"], [role="checkbox"], label, body'
                    ).filter(visible=True)
                    if cb.count() > 0:
                        return cb.first, "turnstile-checkbox-in-frame"
        except Exception:
            pass
        return frame, "turnstile-iframe"

    # B) Direct "Verify" / "Click to verify" button on the page
    direct = page.locator(
        'button:has-text("Verify"), '
        'button:has-text("Click to verify"), '
        'button:has-text("I am human"), '
        'a:has-text("Verify"), '
        '[role="button"]:has-text("Verify"), '
        '[role="button"]:has-text("Click to verify"), '
        '#challenge-stage button, '
        '#cf-challenge-running button, '
        '#challenge-form button, '
        'input[type="submit"][value*="Verify" i], '
        'input[type="button"][value*="Verify" i]'
    ).filter(visible=True)
    if direct.count() > 0:
        return direct.first, "direct-verify-button"

    return None, None


def auto_solve_topps_challenge(page, stage_label="Challenge", max_seconds=150, window_ctrl=None):
    """
    Repeatedly attempt to auto-click the Topps verification target until the challenge clears.

    Escalates to the user (reveals the parked browser) when Turnstile refuses to clear on its
    own: an interactive "Verify you are human" challenge can never be solved headlessly, and
    failing here used to burn a proxy rotation for no reason.
    """
    if not is_topps_challenge_active(page):
        return

    report_status("challenge_wait", f"{stage_label}: Topps verification detected — auto-solving...")
    started = time.monotonic()
    deadline = started + max_seconds
    last_click_at = 0.0
    click_cooldown = 4.0        # don't spam-click; Turnstile resets on rapid clicks
    reveal_after = 40.0         # escalate instead of looping forever while hidden
    reload_after = 70.0         # a reload only helps once the user can see the page
    revealed = False
    reloaded = False

    while time.monotonic() < deadline:
        if page.is_closed():
            raise RuntimeError("Browser window was closed during verification check.")

        if not is_topps_challenge_active(page):
            report_status("challenge_cleared", f"{stage_label}: Topps verification cleared.")
            time.sleep(1.0)
            return

        now = time.monotonic()
        elapsed = now - started

        # 1) Escalate to the user before giving up.
        if not revealed and elapsed >= reveal_after and window_ctrl is not None and window_ctrl.is_hidden:
            revealed = True
            try:
                window_ctrl.reveal()
            except Exception:
                pass
            report_status(
                "challenge_manual",
                f"{stage_label}: Verification is not clearing automatically — browser shown; complete it to continue...",
            )

        # 2) Find + click the target (respecting cooldown)
        if now - last_click_at >= click_cooldown:
            target, kind = find_topps_challenge_target(page)
            if target is not None:
                report_status("challenge_click", f"{stage_label}: Clicking verification target ({kind})...")
                try:
                    # Move mouse first — Turnstile requires mouse activity to render the checkbox
                    try:
                        box = target.bounding_box()
                        if box:
                            page.mouse.move(
                                box["x"] + box["width"] / 2 + random.uniform(-3, 3),
                                box["y"] + box["height"] / 2 + random.uniform(-3, 3),
                                steps=random.randint(8, 16),
                            )
                            time.sleep(random.uniform(0.25, 0.6))
                    except Exception:
                        pass
                    human_move_and_click(page, target)
                    last_click_at = now
                except Exception as exc:
                    report_status("challenge_click_warn", f"{stage_label}: Click failed ({type(exc).__name__})")
                    last_click_at = now
            else:
                # Nothing clickable yet — nudge the page to render the widget
                try:
                    page.mouse.move(
                        random.randint(300, 700),
                        random.randint(200, 500),
                        steps=random.randint(10, 20),
                    )
                except Exception:
                    pass
                last_click_at = now

        # 3) Give Turnstile time to run its proof-of-work, then check again
        page.wait_for_timeout(900)

        # 4) If it still has not cleared after the escalation, try one reload.
        if (
            not reloaded
            and (revealed or window_ctrl is None)
            and (time.monotonic() - started) >= reload_after
            and is_topps_challenge_active(page)
        ):
            report_status("challenge_reload", f"{stage_label}: Reloading page to reset challenge...")
            try:
                page.reload(wait_until="domcontentloaded", timeout=30000)
                time.sleep(random.uniform(2.0, 3.5))
            except Exception:
                pass
            reloaded = True
            last_click_at = 0.0

    raise RuntimeError(f"{stage_label}: Topps verification did not clear after {max_seconds}s.")


def dismiss_maybe_later_popup(page, timeout_sec: float = 3.0) -> bool:
    """Click 'Maybe later' on the Topps 'Be first to know' notifications popup if it appears."""
    pattern = re.compile(r"^\s*maybe\s*later\s*$", re.I)
    deadline = time.monotonic() + max(0.0, timeout_sec)
    while True:
        try:
            scopes = [page] + [f for f in page.frames if f != page.main_frame]
            for scope in scopes:
                for loc in (
                    scope.get_by_role("button", name=pattern).filter(visible=True),
                    scope.get_by_role("link", name=pattern).filter(visible=True),
                    scope.get_by_text(pattern).filter(visible=True),
                ):
                    try:
                        if loc.count() > 0:
                            human_move_and_click(page, loc.first)
                            time.sleep(random.uniform(0.4, 0.8))
                            return True
                    except Exception:
                        pass
        except Exception:
            pass
        if time.monotonic() >= deadline:
            return False
        page.wait_for_timeout(300)


def dismiss_topps_overlays(page):
    """Accept cookies banner and close any welcome / notifications popup if visible."""
    try:
        accept_btn = page.get_by_role("button", name=re.compile(r"^accept\s*all$", re.I)).filter(visible=True)
        if accept_btn.count() > 0:
            human_move_and_click(page, accept_btn.first)
            time.sleep(random.uniform(0.6, 1.2))
    except Exception:
        pass

    dismiss_maybe_later_popup(page, timeout_sec=3.0)

    try:
        close_btns = page.locator(
            'button[aria-label*="close" i], button[title*="close" i], [role="dialog"] button:has(svg)'
        ).filter(visible=True)
        if close_btns.count() > 0:
            human_move_and_click(page, close_btns.first)
            time.sleep(random.uniform(0.4, 0.8))
    except Exception:
        pass


def score_verification_url(url: str, anchor_text: str = "") -> int:
    clean = html_lib.unescape(url or "").strip().rstrip(".,;)>]")
    if not clean.lower().startswith(("http://", "https://")):
        return -100
    if SKIP_URL_RE.search(clean):
        return -100
    score = 0
    low_url = clean.lower()
    low_text = (anchor_text or "").lower()
    if VERIFY_TEXT_HINT_RE.search(low_text):
        score += 50
    if "verify" in low_url or "confirm" in low_url or "activate" in low_url:
        score += 35
    if "fanatics" in low_url or "topps" in low_url:
        score += 20
    if "token=" in low_url or "ticket=" in low_url or "code=" in low_url or "/u/" in low_url or "/c/" in low_url:
        score += 15
    if VERIFY_URL_HINT_RE.search(low_url):
        score += 10
    if len(clean) > 40:
        score += 5
    return score


def extract_verification_link_from_content(html_body: str = "", text_body: str = "") -> str | None:
    candidates: list[tuple[int, str]] = []

    if html_body:
        for match in HREF_RE.finditer(html_body):
            raw_url = html_lib.unescape(match.group(1)).strip()
            anchor_text = TAG_STRIP_RE.sub(" ", match.group(2) or "").strip()
            sc = score_verification_url(raw_url, anchor_text)
            if sc > 0:
                candidates.append((sc, raw_url))

    for source in (text_body, html_body):
        if not source:
            continue
        for match in PLAIN_URL_RE.finditer(source):
            raw_url = html_lib.unescape(match.group(0)).strip().rstrip(".,;)>]")
            sc = score_verification_url(raw_url, "")
            if sc > 0:
                candidates.append((sc, raw_url))

    if not candidates:
        return None
    candidates.sort(key=lambda item: item[0], reverse=True)
    return candidates[0][1]


def fetch_from_graph_endpoint(otp_endpoint: dict | None, kind: str, since_ms: int) -> str | None:
    if not otp_endpoint or not otp_endpoint.get("url"):
        return None
    try:
        base_url = otp_endpoint["url"]
        sep = "&" if "?" in base_url else "?"
        url = (
            f"{base_url}{sep}token={urllib.parse.quote(str(otp_endpoint['token']))}"
            f"&since={int(since_ms)}&kind={urllib.parse.quote(kind)}&retailer=topps"
        )
        req = urllib.request.Request(url, method="GET")
        with urllib.request.urlopen(req, timeout=10) as resp:
            if resp.status == 200:
                data = json.loads(resp.read().decode("utf-8"))
                if kind == "link":
                    link = (data or {}).get("link")
                    if link and str(link).strip().lower().startswith(("http://", "https://")):
                        return str(link).strip()
                else:
                    code = (data or {}).get("code")
                    if code and re.fullmatch(r"\d{6}", str(code).strip()):
                        return str(code).strip()
    except Exception:
        pass
    return None


def _extract_bodies_from_message(msg) -> tuple[str, str]:
    html_parts: list[str] = []
    text_parts: list[str] = []
    if msg.is_multipart():
        for part in msg.walk():
            ctype = part.get_content_type()
            if ctype not in ("text/plain", "text/html"):
                continue
            try:
                payload = part.get_payload(decode=True)
                if payload:
                    decoded = payload.decode(part.get_content_charset() or "utf-8", errors="replace")
                    if ctype == "text/html":
                        html_parts.append(decoded)
                    else:
                        text_parts.append(decoded)
            except Exception:
                pass
    else:
        ctype = msg.get_content_type()
        try:
            payload = msg.get_payload(decode=True)
            if payload:
                decoded = payload.decode(msg.get_content_charset() or "utf-8", errors="replace")
                if ctype == "text/html":
                    html_parts.append(decoded)
                else:
                    text_parts.append(decoded)
        except Exception:
            pass
    return "\n".join(html_parts), "\n".join(text_parts)


def _is_topps_or_fanatics_message(sender: str, subject: str, body_hint: str = "") -> bool:
    haystack = f"{sender} {subject} {body_hint}".lower()
    return any(k in haystack for k in ("topps", "fanatics"))


def fetch_from_imap(imap_config: dict | None, kind: str, since_ms: int, target_recipient: str | None = None) -> str | None:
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
        mail.select("INBOX", readonly=True)
        since_date = (datetime.now(timezone.utc) - timedelta(days=1)).strftime("%d-%b-%Y")
        status, data = mail.search(None, f"(SINCE {since_date})")
        msg_ids = data[0].split() if (status == "OK" and data and data[0]) else []
        cutoff_dt = datetime.fromtimestamp(max(0, since_ms) / 1000.0, tz=timezone.utc) - timedelta(seconds=30)

        for msg_id in reversed(msg_ids[-25:]):
            status, msg_data = mail.fetch(msg_id, "(BODY.PEEK[])")
            if status != "OK" or not msg_data or not msg_data[0]:
                continue
            msg = message_from_bytes(msg_data[0][1])
            if not message_matches_recipient(msg, target_recipient):
                continue
            date_hdr = msg.get("Date")
            if date_hdr:
                try:
                    msg_dt = parsedate_to_datetime(date_hdr)
                    if msg_dt.tzinfo is None:
                        msg_dt = msg_dt.replace(tzinfo=timezone.utc)
                    if msg_dt < cutoff_dt:
                        continue
                except Exception:
                    pass
            sender = str(make_header(decode_header(msg.get("From", "")))) or ""
            subject = str(make_header(decode_header(msg.get("Subject", "")))) or ""
            html_body, text_body = _extract_bodies_from_message(msg)
            if not _is_topps_or_fanatics_message(sender, subject, text_body[:400]):
                continue

            if kind == "link":
                link = extract_verification_link_from_content(html_body, text_body)
                if link:
                    return link
            else:
                plain = f"{subject}\n{text_body}\n{TAG_STRIP_RE.sub(' ', html_body)}"
                match = VERIFICATION_CODE_RE.search(plain)
                if match:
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


def is_outlook_address(email: str) -> bool:
    domain = (email.split("@")[-1] if "@" in email else "").lower()
    return domain in ("outlook.com", "hotmail.com", "live.com", "msn.com")


def fetch_via_outlook_web_tab(context, email: str, password: str, kind: str, timeout_sec: int = 75) -> str | None:
    """Fallback when Outlook mailbox isn't Graph-connected: open outlook.live.com in a tab to read Topps link or OTP."""
    if not email or not password or not is_outlook_address(email):
        return None
    label = "verification link" if kind == "link" else "6-digit MFA code"
    report_status("outlook_web_check", f"Opening Outlook Web tab to check for Topps {label}...")
    mail_page = None
    try:
        mail_page = context.new_page()
        mail_page.goto("https://outlook.live.com/mail/0/", wait_until="domcontentloaded", timeout=35000)
        deadline = time.monotonic() + timeout_sec
        entered_email = False
        entered_password = False

        while time.monotonic() < deadline:
            url = (mail_page.url or "").lower()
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
                kmsi_btn = mail_page.locator('#acceptButton, input[value="Yes"], button:has-text("Yes")').filter(visible=True)
                if kmsi_btn.count() > 0:
                    human_move_and_click(mail_page, kmsi_btn.first)
                    time.sleep(1.5)
                    continue

            if "outlook.live.com/mail" in url:
                target_row = mail_page.locator('[role="option"], [data-convid]').filter(
                    has_text=re.compile(r"topps|fanatics", re.I)
                ).filter(visible=True)
                if target_row.count() > 0:
                    try:
                        human_move_and_click(mail_page, target_row.first)
                        time.sleep(1.5)
                    except Exception:
                        pass
                try:
                    pane = mail_page.locator('[role="main"], [aria-label*="Reading Pane" i]').filter(visible=True)
                    if kind == "link":
                        pane_html = pane.first.inner_html() if pane.count() > 0 else mail_page.content()
                        pane_text = pane.first.inner_text() if pane.count() > 0 else mail_page.inner_text("body")
                        link = extract_verification_link_from_content(pane_html, pane_text)
                        if link:
                            return link
                    else:
                        body_text = pane.first.inner_text() if pane.count() > 0 else mail_page.inner_text("body")
                        match = VERIFICATION_CODE_RE.search(body_text or "")
                        if match:
                            return match.group(1)
                except Exception:
                    pass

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


def retrieve_topps_verification_artifact(browser_context, page, otp_endpoint, imap_config, email, password, kind, since_ms):
    """Retrieve Topps verification link ('link') or 6-digit MFA OTP ('code') via Graph -> IMAP -> Outlook Web."""
    label = "verification link" if kind == "link" else "6-digit MFA code"

    if otp_endpoint:
        report_status(f"{kind}_graph", f"Polling Connected Outlook mailbox for Topps {label}...")
        graph_deadline = time.monotonic() + 75
        while time.monotonic() < graph_deadline:
            if page.is_closed():
                raise RuntimeError("Browser window was closed.")
            value = fetch_from_graph_endpoint(otp_endpoint, kind, since_ms)
            if value:
                report_status(f"{kind}_found", f"Retrieved Topps {label} from Connected Outlook!")
                return value
            page.wait_for_timeout(3500)

    if imap_config:
        report_status(f"{kind}_imap", f"Checking IMAP inbox ({imap_config.get('email')}) for Topps {label}...")
        imap_deadline = time.monotonic() + 60
        while time.monotonic() < imap_deadline:
            if page.is_closed():
                raise RuntimeError("Browser window was closed.")
            value = fetch_from_imap(imap_config, kind, since_ms, target_recipient=email)
            if value:
                report_status(f"{kind}_found", f"Retrieved Topps {label} via IMAP!")
                return value
            page.wait_for_timeout(4000)

    if is_outlook_address(email) and password:
        value = fetch_via_outlook_web_tab(browser_context, email, password, kind, timeout_sec=75)
        if value:
            report_status(f"{kind}_found", f"Retrieved Topps {label} from Outlook Web!")
            return value

    return None


def open_verification_link_in_new_tab(browser_context, topps_page, verify_url: str):
    """Open the Topps verification link in a new Firefox tab, wait for verification to finish, and return to Topps."""
    report_status("verify_link_open", "Opening Topps email verification link in a new Firefox tab...")
    verify_page = None
    try:
        verify_page = browser_context.new_page()
        verify_page.goto(verify_url, wait_until="domcontentloaded", timeout=45000)
        try:
            verify_page.wait_for_load_state("networkidle", timeout=10000)
        except Exception:
            pass
        report_status("verify_link_wait", "Waiting for Topps verification page to finish confirming email...")
        time.sleep(random.uniform(4.5, 6.5))
    finally:
        if verify_page and not verify_page.is_closed():
            try:
                verify_page.close()
            except Exception:
                pass
        try:
            topps_page.bring_to_front()
        except Exception:
            pass
        time.sleep(random.uniform(0.8, 1.5))


def enter_topps_otp_code(page, code: str):
    """Fill the 6 individual Fanatics ONE OTP digit boxes and click Confirm."""
    first_box = page.locator('input[aria-label="Please enter OTP character 1"]').filter(visible=True)
    if first_box.count() > 0:
        for idx, digit in enumerate(code[:6], start=1):
            box = page.locator(f'input[aria-label="Please enter OTP character {idx}"]').filter(visible=True).first
            box.wait_for(state="visible", timeout=10000)
            human_move_and_click(page, box)
            time.sleep(random.uniform(0.08, 0.2))
            box.fill(digit)
            time.sleep(random.uniform(0.15, 0.35))
    else:
        generic_otp = page.locator('input[autocomplete="one-time-code"], input[name*="code" i], input[name*="otp" i]').filter(visible=True).first
        generic_otp.wait_for(state="visible", timeout=10000)
        type_and_verify(page, generic_otp, code, "MFA code")

    time.sleep(random.uniform(0.4, 0.9))
    confirm_btn = page.locator('button[aria-label="Confirm"], button[type="submit"]:has-text("Confirm"), button:has-text("Confirm")').filter(visible=True)
    if confirm_btn.count() > 0:
        human_move_and_click(page, confirm_btn.first)
    else:
        page.keyboard.press("Enter")


def perform_post_signup_warmup(page):
    report_status("warmup", "Step 8/8: Running post-signup Topps warmup...")
    try:
        if "www.topps.com" not in (page.url or "").lower():
            page.goto("https://www.topps.com/", wait_until="domcontentloaded", timeout=35000)
            time.sleep(random.uniform(1.5, 2.5))

        human_scroll(page, (2, 4))

        all_products = page.locator('[data-testid="icon-up"], button:has-text("All Products"), a:has-text("All Products")').filter(visible=True)
        if all_products.count() > 0:
            human_move_and_click(page, all_products.first)
            time.sleep(random.uniform(1.8, 3.0))

        home_logo = page.locator('div#static-nav > a, a[href="/"]').filter(visible=True)
        if home_logo.count() > 0:
            human_move_and_click(page, home_logo.first)
            time.sleep(random.uniform(1.2, 2.2))

        report_status("warmup_done", "Post-signup Topps warmup completed.")
    except Exception as exc:
        report_status("warmup_skipped", f"Warmup note ({type(exc).__name__}), Topps account already created.")


DIAG_DIR = Path(
    os.environ.get("TEMP") or os.environ.get("TMP") or os.path.expanduser("~"),
    "habibi-diag",
)

PROXY_FAILURE_RE = re.compile(
    r"net::err_(?:proxy|tunnel|connection_(?:reset|refused|closed|aborted))|proxy|"
    r"soft block|access denied|too many (?:requests|attempts)",
    re.IGNORECASE,
)


def capture_failure_artifacts(browser_context, label="topps", task_id=None):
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
        token = sanitize_diag_token(task_id)
        path = DIAG_DIR / f"{label}-{datetime.now().strftime('%Y%m%d-%H%M%S')}-{token}.png"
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
    if "captcha" in lowered or "verification" in lowered and "did not clear" in lowered:
        return "captcha"
    if "sms" in lowered:
        return "sms"
    if "mfa" in lowered or "verification code" in lowered or ("code" in lowered and "otp" in lowered):
        return "otp"
    if PROXY_FAILURE_RE.search(text):
        return "proxy"
    if "timeout" in lowered or "timed out" in lowered:
        return "timeout"
    return "unknown"


def run_topps_signup(config: dict):
    email = (config.get("email") or "").strip()
    password = config.get("password") or ""
    first_name = config.get("firstName") or "User"
    last_name = config.get("lastName") or "Account"
    proxy_string = config.get("proxy")
    imap_config = config.get("imap")
    otp_endpoint = config.get("otpEndpoint")
    warmup_enabled = config.get("warmupEnabled", True)
    hide_browser = config.get("headless", True)
    show_signal_path = config.get("showBrowserSignalPath")
    slot_index = int(config.get("slotIndex") or 0)
    task_id = config.get("taskId")

    if not email or not password:
        raise ValueError("Topps account creation requires both email and password.")

    use_win_park = sys.platform == "win32" and HAS_INVISIBLE
    use_darwin_park = sys.platform == "darwin"
    window_ctrl = (
        BrowserWindowController(hide_initially=hide_browser, show_signal_path=show_signal_path, slot_index=slot_index)
        if (use_win_park or use_darwin_park)
        else None
    )

    proxy_config = parse_proxy(proxy_string) if proxy_string else None
    proxy_label = proxy_config["server"] if proxy_config else "Direct (no proxy)"
    report_status(
        "starting",
        f"Starting Topps signup for {email} | Proxy: {proxy_label} | Hidden: {hide_browser}",
    )

    def execute_flow(browser_context):
        try:
            browser_context.set_extra_http_headers({"Accept-Language": "en-US,en;q=0.9"})
        except Exception:
            pass
        page = browser_context.new_page()

        # Step 1: Proxy check
        if proxy_config:
            report_status("proxy_check", f"Step 1/8: Testing proxy connection ({proxy_config['server']})...")
            try:
                page.goto("https://httpbin.org/ip", wait_until="domcontentloaded", timeout=20000)
                ip_text = (page.inner_text("body") or "").strip().replace("\n", " ")[:120]
                report_status("proxy_ok", f"Proxy check succeeded: {ip_text}")
            except Exception as proxy_err:
                report_status("proxy_warn", f"Proxy check timed out ({type(proxy_err).__name__}), continuing anyway...")

        # Step 2: Open Topps homepage & auto-solve the challenge
        report_status("landing", "Step 2/8: Navigating to https://www.topps.com/...")
        try:
            page.goto("https://www.topps.com/", wait_until="domcontentloaded", timeout=45000)
        except Exception as nav_err:
            lowered = f"{type(nav_err).__name__}: {nav_err}".lower()
            if proxy_config is not None and "closed" not in lowered:
                raise RuntimeError(
                    f"Proxy initial site load failed ({proxy_label}): {type(nav_err).__name__}: {nav_err}"
                ) from nav_err
            raise
        page.wait_for_timeout(1500)  # give Turnstile iframe time to inject
        auto_solve_topps_challenge(page, stage_label="Step 2/8 (Landing)", window_ctrl=window_ctrl)
        dismiss_topps_overlays(page)
        human_scroll(page, (1, 2))

        # Step 3: Click Sign In -> Fanatics ONE OAuth
        dismiss_maybe_later_popup(page, timeout_sec=0.5)
        report_status("account_nav", "Step 3/8: Clicking Sign In on Topps...")
        sign_in_link = page.locator(
            'div#static-nav a:has-text("Sign In"), a[href*="/customer/account/login"], a:has-text("Sign In")'
        ).filter(visible=True)
        if sign_in_link.count() > 0:
            human_move_and_click(page, sign_in_link.first)
        else:
            page.goto("https://www.topps.com/customer/account/login?next=%2F", wait_until="domcontentloaded", timeout=35000)
        page.wait_for_load_state("domcontentloaded", timeout=30000)
        time.sleep(random.uniform(1.5, 2.5))
        auto_solve_topps_challenge(page, stage_label="Step 3/8 (Sign In)", window_ctrl=window_ctrl)

        # Step 4: Enter Email on id.fanatics.com
        report_status("email", f"Step 4/8: Entering email ({email})...")
        email_input = page.locator('input[autocomplete="username"], input[type="email"], input[name="email"]').filter(visible=True).first
        email_input.wait_for(state="visible", timeout=25000)
        time.sleep(random.uniform(0.8, 1.5))
        type_and_verify(page, email_input, email, "Email")
        time.sleep(random.uniform(0.5, 1.0))

        continue_btn = page.locator('button[aria-label="Continue"], button[type="submit"]:has-text("Continue"), button:has-text("Continue")').filter(visible=True).first
        human_move_and_click(page, continue_btn)
        time.sleep(random.uniform(2.0, 3.5))

        # Determine if this is a brand-new account creation or existing account login
        already_exists = False
        need_email_verify = False
        verify_sent_since_ms = int(time.time() * 1000) - 5000

        first_input = page.locator('#firstname, input[autocomplete="given-name"]').filter(visible=True)
        existing_pwd = page.locator('#password, input[autocomplete="current-password"]').filter(visible=True)

        wait_deadline = time.monotonic() + 20
        while time.monotonic() < wait_deadline:
            if page.is_closed():
                raise RuntimeError("Browser window was closed.")
            if first_input.count() > 0:
                break
            if existing_pwd.count() > 0 and "/account/create" not in (page.url or "").lower():
                already_exists = True
                break
            # Fanatics shows an inline "an account with this email already exists" error
            # instead of the password field; without this the run waits, times out and the
            # queue retries three times through three different proxies.
            email_err = page.locator('[role="alert"], .mage-error, [data-test*="error" i], [aria-live="assertive"]').filter(visible=True)
            if email_err.count() > 0:
                err_text = " ".join((email_err.first.inner_text(timeout=800) or "").split())[:160]
                if re.search(r"already\s+(?:exists|registered|in use)|account\s+already", err_text, re.I):
                    report_status("existing_account", f"Fanatics ONE / Topps reports an existing account: {err_text}")
                    already_exists = True
                    break
            page.wait_for_timeout(400)

        if already_exists:
            report_status("existing_account", f"Fanatics ONE / Topps account already exists for {email}; signing in...")
        else:
            # Step 5: Fill First Name, Last Name, New Password -> Create account
            report_status("details", f"Step 5/8: Entering name ({first_name} {last_name}) & password...")
            first_input.first.wait_for(state="visible", timeout=20000)
            type_and_verify(page, first_input.first, first_name, "First name")

            last_input = page.locator('#lastname, input[autocomplete="family-name"]').filter(visible=True).first
            type_and_verify(page, last_input, last_name, "Last name")

            pwd_input = page.locator('#new-password, input[autocomplete="new-password"], input[aria-label="Password"]').filter(visible=True).first
            pwd_input.wait_for(state="visible", timeout=15000)
            type_and_verify(page, pwd_input, password, "Password")
            time.sleep(random.uniform(0.5, 1.0))

            verify_sent_since_ms = int(time.time() * 1000) - 5000
            create_btn = page.locator('button[type="submit"]:has-text("Create account"), button:has-text("Create account")').filter(visible=True).first
            human_move_and_click(page, create_btn)
            time.sleep(random.uniform(2.5, 4.0))

            # Wait for the "I verified my email" page (or direct login)
            verify_btn_loc = page.locator('a:has-text("I verified my email"), button:has-text("I verified my email")').filter(visible=True)
            post_create_deadline = time.monotonic() + 25
            while time.monotonic() < post_create_deadline:
                if page.is_closed():
                    raise RuntimeError("Browser window was closed.")
                if verify_btn_loc.count() > 0:
                    need_email_verify = True
                    break
                cur_url = (page.url or "").lower()
                if "www.topps.com" in cur_url and "/login" not in cur_url:
                    break
                page.wait_for_timeout(500)

        # Step 6: Verify email link in a new Firefox tab -> return to Topps -> click "I verified my email"
        if need_email_verify:
            report_status("email_verify", "Step 6/8: Waiting for Topps email verification link in mailbox...")
            verify_url = retrieve_topps_verification_artifact(
                browser_context, page, otp_endpoint, imap_config, email, password, "link", verify_sent_since_ms
            )

            if verify_url:
                open_verification_link_in_new_tab(browser_context, page, verify_url)
                verify_btn = page.locator('a:has-text("I verified my email"), button:has-text("I verified my email")').filter(visible=True)
                if verify_btn.count() > 0:
                    report_status("verify_continue", "Clicking 'I verified my email' on Topps...")
                    human_move_and_click(page, verify_btn.first)
                    page.wait_for_load_state("domcontentloaded", timeout=25000)
                    time.sleep(random.uniform(1.5, 2.5))
            else:
                # REVEAL-ON-MAILBOX-FAIL — delete the next 2 lines if you never want the window to open
                if window_ctrl is not None and window_ctrl.is_hidden:
                    window_ctrl.reveal()
                report_status(
                    "verify_link_manual",
                    "Could not retrieve Topps verification link automatically — open the verification email link, then click 'I verified my email' in the browser...",
                )
                manual_deadline = time.monotonic() + 300
                while time.monotonic() < manual_deadline:
                    if page.is_closed():
                        raise RuntimeError("Browser window was closed while waiting for email verification.")
                    verify_btn = page.locator('a:has-text("I verified my email"), button:has-text("I verified my email")').filter(visible=True)
                    if verify_btn.count() == 0:
                        break
                    page.wait_for_timeout(800)
                time.sleep(1.5)

        # Step 7: Re-enter password (if prompted) & 6-digit MFA code
        report_status("mfa_login", "Step 7/8: Completing Topps sign-in & MFA verification...")
        otp_sent_since_ms = int(time.time() * 1000) - 5000

        # If Fanatics asks for email again
        re_email = page.locator('input[autocomplete="username"], input[type="email"]').filter(visible=True)
        if re_email.count() > 0 and "id.fanatics.com" in (page.url or "").lower():
            if not (re_email.first.input_value() or "").strip():
                type_and_verify(page, re_email.first, email, "Email")
            cont = page.locator('button[aria-label="Continue"], button[type="submit"]:has-text("Continue")').filter(visible=True)
            if cont.count() > 0:
                human_move_and_click(page, cont.first)
                time.sleep(random.uniform(1.5, 2.5))

        # Password prompt after clicking "I verified my email"
        login_pwd = page.locator('#password, input[autocomplete="current-password"]').filter(visible=True)
        try:
            login_pwd.first.wait_for(state="visible", timeout=15000)
            report_status("password_login", "Entering password to finish Topps sign-in...")
            type_and_verify(page, login_pwd.first, password, "Password")
            time.sleep(random.uniform(0.4, 0.9))
            otp_sent_since_ms = int(time.time() * 1000) - 5000
            submit_btn = page.locator('button[type="submit"], button[aria-label="Continue"], button:has-text("Sign in"), button:has-text("Continue")').filter(visible=True)
            if submit_btn.count() > 0:
                human_move_and_click(page, submit_btn.first)
            else:
                page.keyboard.press("Enter")
            time.sleep(random.uniform(2.0, 3.5))
        except Exception:
            pass

        # Wait for either MFA OTP screen OR direct redirect to www.topps.com
        otp_locator = page.locator(
            'input[aria-label="Please enter OTP character 1"], input[autocomplete="one-time-code"], input[name*="otp" i]'
        ).filter(visible=True)
        needs_mfa = False
        mfa_check_deadline = time.monotonic() + 20
        while time.monotonic() < mfa_check_deadline:
            if page.is_closed():
                raise RuntimeError("Browser window was closed.")
            if otp_locator.count() > 0:
                needs_mfa = True
                break
            cur_url = (page.url or "").lower()
            if "www.topps.com" in cur_url and "/login" not in cur_url:
                break
            page.wait_for_timeout(500)

        if needs_mfa:
            report_status("verification_code", "Step 7/8: Waiting for Topps 6-digit MFA code...")
            code = retrieve_topps_verification_artifact(
                browser_context, page, otp_endpoint, imap_config, email, password, "code", otp_sent_since_ms
            )
            if code:
                report_status("code_entering", "Entering 6-digit Topps MFA code...")
                enter_topps_otp_code(page, code)
                time.sleep(random.uniform(2.5, 4.0))
            else:
                # REVEAL-ON-MAILBOX-FAIL — delete the next 2 lines if you never want the window to open
                if window_ctrl is not None and window_ctrl.is_hidden:
                    window_ctrl.reveal()
                report_status("code_manual", "Could not retrieve Topps MFA code automatically — please enter it in the browser...")
                manual_deadline = time.monotonic() + 240
                while time.monotonic() < manual_deadline:
                    if page.is_closed():
                        raise RuntimeError("Browser window was closed while waiting for MFA code.")
                    cur_url = (page.url or "").lower()
                    if "www.topps.com" in cur_url and "/login" not in cur_url:
                        break
                    page.wait_for_timeout(800)

        # Wait until redirected back to topps.com
        finish_deadline = time.monotonic() + 25
        while time.monotonic() < finish_deadline:
            if page.is_closed():
                raise RuntimeError("Browser window was closed.")
            cur_url = (page.url or "").lower()
            if "www.topps.com" in cur_url and "/login" not in cur_url:
                break
            page.wait_for_timeout(500)

        cur_url = (page.url or "").lower()
        if "id.fanatics.com" in cur_url:
            raise RuntimeError("Topps sign-in did not complete back to topps.com.")

        report_status("account_created", f"Step 7/8: Topps account created & verified for {email}!")

        # Step 8: Post-signup warmup
        if warmup_enabled:
            perform_post_signup_warmup(page)

        report_status("completed", f"Topps account setup completed for {email}!")
        time.sleep(3)
        return True

    def run_with_standard_playwright():
        if sync_playwright is None:
            raise RuntimeError("Neither invisible-playwright nor playwright is installed in this Python environment.")
        report_status("browser_launch", "Launching Firefox browser for Topps signup...")
        if window_ctrl is not None and not use_win_park:
            window_ctrl.start()
        try:
            with sync_playwright() as p:
                launch_args = {"firefox_user_prefs": BROWSER_EXTRA_PREFS}
                if proxy_config:
                    launch_args["proxy"] = proxy_config
                browser = p.firefox.launch(headless=False if use_darwin_park else bool(hide_browser), **launch_args)
                try:
                    context = browser.new_context(
                        locale="en-US",
                        extra_http_headers={"Accept-Language": "en-US,en;q=0.9"},
                    )
                    try:
                        execute_flow(context)
                    except Exception:
                        capture_failure_artifacts(context, "topps", task_id=task_id)
                        raise
                finally:
                    browser.close()
        finally:
            if window_ctrl is not None and not use_win_park:
                window_ctrl.stop()

    if HAS_INVISIBLE:
        report_status("browser_launch", "Launching browser for Topps signup...")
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
                    capture_failure_artifacts(ctx, "topps", task_id=task_id)
                    raise
            finally:
                ctx_mgr.__exit__(None, None, None)
        finally:
            if window_ctrl is not None:
                window_ctrl.stop()
    else:
        run_with_standard_playwright()


def main():
    parser = argparse.ArgumentParser(description="Topps signup task worker")
    parser.add_argument("--config", help="Path to JSON task configuration file")
    args = parser.parse_args()

    config = {}
    if args.config and Path(args.config).exists():
        try:
            config = json.loads(Path(args.config).read_text(encoding="utf-8"))
        except Exception as exc:
            report_status("error", f"Could not read config file: {exc}")
            sys.exit(1)
    elif not sys.stdin.isatty():
        try:
            raw_stdin = sys.stdin.read().strip()
            if raw_stdin:
                config = json.loads(raw_stdin)
        except Exception as exc:
            report_status("error", f"Could not read stdin config: {exc}")
            sys.exit(1)
    if not config:
        report_status("error", "No task configuration provided.")
        sys.exit(1)

    try:
        run_topps_signup(config)
    except Exception as exc:
        print(
            "RESULT: " + json.dumps({"ok": False, "code": classify_failure(exc), "message": f"{type(exc).__name__}: {exc}"}),
            flush=True,
        )
        report_status("failed", f"{type(exc).__name__}: {exc}")
        sys.exit(1)


if __name__ == "__main__":
    main()