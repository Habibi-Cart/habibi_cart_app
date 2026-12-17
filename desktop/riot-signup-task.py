#!/usr/bin/env python3
"""
Riot Games (merch.riotgames.com) account creation worker using invisible_playwright / playwright.
Follows the recorded Riot Merch signup flow:
  1. Navigate to https://merch.riotgames.com & dismiss cookie banner
  2. Click SIGN IN -> CREATE ACCOUNT
  3. Enter email & submit
  4. Retrieve 6-digit email OTP (Graph -> IMAP -> Outlook Web, or manual fallback) & submit
  5. Enter birthdate (MM / DD / YYYY) & submit
  6. Enter alphanumeric-only username & submit (retries with numeric suffix if taken)
  7. Enter password + confirm password & submit
  8. Scroll Terms of Service to bottom, check #tos-checkbox, click Accept
  9. Reveal browser window for user to complete the CAPTCHA, then detect redirect back to merch.riotgames.com
"""

import argparse
import ctypes
from datetime import datetime, timedelta, timezone
from email import message_from_bytes
from email.header import decode_header, make_header
from email.utils import getaddresses, parsedate_to_datetime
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
TAG_STRIP_RE = re.compile(r"<[^>]+>")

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
    # throttling stalls hCaptcha widgets and makes interactive steps hang.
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


def derive_riot_username(email: str, suffix: str = "") -> str:
    """Riot usernames only allow letters and numbers (no periods, underscores, or hyphens)."""
    local = (email.split("@")[0] if "@" in email else email) or "player"
    cleaned = re.sub(r"[^A-Za-z0-9]", "", local)
    if not cleaned:
        cleaned = "player"
    if len(cleaned) < 6:
        cleaned = f"{cleaned}{random.randint(1000, 9999)}"
    max_base = max(4, 24 - len(suffix))
    return f"{cleaned[:max_base]}{suffix}"


def resolve_birthdate(raw_birthdate) -> tuple[str, str, str]:
    month = 6
    day = 15
    year = 1995
    if isinstance(raw_birthdate, dict):
        try:
            m = int(raw_birthdate.get("month") or 0)
            d = int(raw_birthdate.get("day") or 0)
            y = int(raw_birthdate.get("year") or 0)
            if 1 <= m <= 12:
                month = m
            if 1 <= d <= 31:
                day = d
            if 1940 <= y <= datetime.now().year - 18:
                year = y
        except Exception:
            pass
    else:
        month = random.randint(1, 12)
        day = random.randint(1, 28)
        year = random.randint(1990, 2002)
    return f"{month:02d}", f"{day:02d}", f"{year:04d}"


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
        time.sleep(random.uniform(0.18, 0.45))
        jitter_x = x_center + random.uniform(-3, 3)
        jitter_y = y_center + random.uniform(-3, 3)
        page.mouse.move(jitter_x, jitter_y, steps=2)
        time.sleep(random.uniform(0.08, 0.2))
        page.mouse.move(x_center, y_center, steps=2)
        time.sleep(random.uniform(0.06, 0.16))
        page.mouse.click(x_center, y_center)
        return
    try:
        locator.click()
    except Exception as exc:
        if "mouseup landed on" not in str(exc) and "did not reach the element" not in str(exc):
            raise


def human_type(element, text, page=None, clear_first: bool = False):
    target_page = page or element.page
    human_move_and_click(target_page, element)
    time.sleep(random.uniform(0.1, 0.24))
    try:
        has_focus = element.evaluate("node => node === node.ownerDocument.activeElement")
    except Exception:
        has_focus = False
    if not has_focus:
        element.focus()
    if clear_first:
        try:
            element.fill("")
        except Exception:
            target_page.keyboard.press("Control+A")
            target_page.keyboard.press("Backspace")
        time.sleep(random.uniform(0.08, 0.18))

    for i, char in enumerate(text):
        target_page.keyboard.type(char)
        delay = random.uniform(0.03, 0.11)
        if char in (" ", ".", "@", "-") or (i > 0 and random.random() < 0.08):
            delay += random.uniform(0.04, 0.12)
        if random.random() < 0.05:
            delay += random.uniform(0.25, 0.65)
        time.sleep(delay)


def type_and_verify(page, locator, value, field_name, clear_first: bool = False):
    human_type(locator, value, page=page, clear_first=clear_first)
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
            scroll_amount = random.randint(140, 380)
            page.mouse.wheel(0, scroll_amount)
            time.sleep(random.uniform(0.7, 1.6))
            if random.random() < 0.3:
                page.mouse.wheel(0, -random.randint(40, 120))
                time.sleep(random.uniform(0.3, 0.8))
        time.sleep(random.uniform(0.6, 1.2))
    except Exception:
        pass


def dismiss_cookie_banner(page):
    """Click the 'Accept' cookie banner button if visible on merch.riotgames.com or authenticate.riotgames.com."""
    try:
        accept_btn = page.get_by_role("button", name=re.compile(r"^\s*accept(\s*all)?\s*$", re.I)).filter(visible=True)
        if accept_btn.count() > 0:
            human_move_and_click(page, accept_btn.first)
            time.sleep(random.uniform(0.5, 1.0))
            return True
    except Exception:
        pass
    return False


def click_riot_forward(page):
    """Click the Riot signup forward/submit button."""
    candidates = [
        page.locator('[data-testid="btn-signup-submit"]').filter(visible=True),
        page.locator('button:has(svg[aria-label="forward"])').filter(visible=True),
        page.locator('svg[aria-label="forward"]').filter(visible=True),
        page.locator('button[type="submit"]').filter(visible=True),
    ]
    for loc in candidates:
        try:
            if loc.count() > 0:
                human_move_and_click(page, loc.first)
                return True
        except Exception:
            pass
    page.keyboard.press("Enter")
    return False


def fetch_from_graph_endpoint(otp_endpoint: dict | None, since_ms: int) -> str | None:
    if not otp_endpoint or not otp_endpoint.get("url"):
        return None
    try:
        base_url = otp_endpoint["url"]
        sep = "&" if "?" in base_url else "?"
        url = (
            f"{base_url}{sep}token={urllib.parse.quote(str(otp_endpoint['token']))}"
            f"&since={int(since_ms)}&kind=code&retailer=riot"
        )
        req = urllib.request.Request(url, method="GET")
        with urllib.request.urlopen(req, timeout=10) as resp:
            if resp.status == 200:
                data = json.loads(resp.read().decode("utf-8"))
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


def _is_riot_message(sender: str, subject: str, body_hint: str = "") -> bool:
    haystack = f"{sender} {subject} {body_hint}".lower()
    return any(k in haystack for k in ("riot", "riotgames", "riot games"))


def fetch_from_imap(imap_config: dict | None, since_ms: int, target_recipient: str | None = None) -> str | None:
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
            if not _is_riot_message(sender, subject, text_body[:400]):
                continue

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


def fetch_via_outlook_web_tab(context, email: str, password: str, timeout_sec: int = 75) -> str | None:
    """Fallback when Outlook mailbox isn't Graph-connected: open outlook.live.com in a tab to read Riot OTP."""
    if not email or not password or not is_outlook_address(email):
        return None
    report_status("outlook_web_check", "Opening Outlook Web tab to check for Riot 6-digit verification code...")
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
                riot_row = mail_page.locator('[role="option"], [data-convid]').filter(
                    has_text=re.compile(r"riot", re.I)
                ).filter(visible=True)
                if riot_row.count() > 0:
                    try:
                        human_move_and_click(mail_page, riot_row.first)
                        time.sleep(1.5)
                    except Exception:
                        pass
                try:
                    pane = mail_page.locator('[role="main"], [aria-label*="Reading Pane" i]').filter(visible=True)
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


def retrieve_riot_otp(browser_context, page, otp_endpoint, imap_config, email, password, since_ms) -> str | None:
    """Retrieve Riot 6-digit email verification code via Graph -> IMAP -> Outlook Web."""
    if otp_endpoint:
        report_status("code_graph", "Polling Connected Outlook mailbox for Riot 6-digit verification code...")
        graph_deadline = time.monotonic() + 75
        while time.monotonic() < graph_deadline:
            if page.is_closed():
                raise RuntimeError("Browser window was closed.")
            value = fetch_from_graph_endpoint(otp_endpoint, since_ms)
            if value:
                report_status("code_found", "Retrieved Riot 6-digit verification code from Connected Outlook!")
                return value
            page.wait_for_timeout(3500)

    if imap_config:
        report_status("code_imap", f"Checking IMAP inbox ({imap_config.get('email')}) for Riot 6-digit code...")
        imap_deadline = time.monotonic() + 60
        while time.monotonic() < imap_deadline:
            if page.is_closed():
                raise RuntimeError("Browser window was closed.")
            value = fetch_from_imap(imap_config, since_ms, target_recipient=email)
            if value:
                report_status("code_found", "Retrieved Riot 6-digit verification code via IMAP!")
                return value
            page.wait_for_timeout(4000)

    if is_outlook_address(email) and password:
        value = fetch_via_outlook_web_tab(browser_context, email, password, timeout_sec=75)
        if value:
            report_status("code_found", "Retrieved Riot 6-digit verification code from Outlook Web!")
            return value

    return None


def enter_riot_otp_code(page, code: str):
    """Fill the 6 individual Riot OTP input[autocomplete='off'] boxes and click btn-otp-submit."""
    otp_inputs = page.locator('input[autocomplete="off"]').filter(visible=True)
    count = otp_inputs.count()
    if count >= 6:
        for idx, digit in enumerate(code[:6]):
            box = otp_inputs.nth(idx)
            human_move_and_click(page, box)
            time.sleep(random.uniform(0.08, 0.2))
            box.fill(digit)
            time.sleep(random.uniform(0.15, 0.35))
    elif count > 0:
        type_and_verify(page, otp_inputs.first, code[:6], "Riot verification code")
    else:
        generic = page.locator('input[autocomplete="one-time-code"], input[type="text"], input[type="tel"]').filter(visible=True).first
        generic.wait_for(state="visible", timeout=10000)
        type_and_verify(page, generic, code[:6], "Riot verification code")

    time.sleep(random.uniform(0.4, 0.85))
    submit_btn = page.locator('[data-testid="btn-otp-submit"]').filter(visible=True)
    if submit_btn.count() > 0:
        human_move_and_click(page, submit_btn.first)
    else:
        click_riot_forward(page)


def scroll_tos_to_bottom(page):
    """Scroll Riot's #tos-scrollable-area container all the way to the bottom so Accept unlocks."""
    tos_area = page.locator("#tos-scrollable-area").filter(visible=True)
    if tos_area.count() == 0:
        return
    area = tos_area.first
    area.scroll_into_view_if_needed()
    try:
        box = area.bounding_box()
        if box:
            page.mouse.move(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2, steps=8)
            for _ in range(8):
                page.mouse.wheel(0, 600)
                time.sleep(random.uniform(0.12, 0.25))
    except Exception:
        pass
    try:
        area.evaluate("""el => {
            el.scrollTop = el.scrollHeight;
            el.dispatchEvent(new Event('scroll', { bubbles: true }));
        }""")
        time.sleep(random.uniform(0.4, 0.8))
    except Exception:
        pass


def is_on_riot_merch_signed_in(page) -> bool:
    try:
        url = (page.url or "").lower()
        return "merch.riotgames.com" in url and "authenticate.riotgames.com" not in url and "auth.riotgames.com" not in url
    except Exception:
        return False


_ELEMENT_ON_SCREEN_JS = """(el, bounds) => {
    if (!el || !el.isConnected) return false;
    const minW = bounds.minW;
    const minH = bounds.minH;
    const rect = el.getBoundingClientRect();
    if (!rect || rect.width < minW || rect.height < minH) return false;
    const vw = window.innerWidth || document.documentElement.clientWidth || 0;
    const vh = window.innerHeight || document.documentElement.clientHeight || 0;
    const interW = Math.min(rect.right, vw) - Math.max(rect.left, 0);
    const interH = Math.min(rect.bottom, vh) - Math.max(rect.top, 0);
    if (interW < minW || interH < minH) return false;
    let cur = el;
    while (cur && cur.nodeType === 1) {
        const cs = window.getComputedStyle(cur);
        if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') return false;
        const opacity = parseFloat(cs.opacity);
        if (Number.isFinite(opacity) && opacity <= 0.05) return false;
        const zi = parseInt(cs.zIndex, 10);
        if (Number.isFinite(zi) && zi < 0) return false;
        cur = cur.parentElement;
    }
    return true;
}"""


def _is_element_visibly_on_screen(element, min_w: int = 80, min_h: int = 65) -> bool:
    """Verify an iframe/canvas is connected, opaque, visible, non-negative z-index, and intersects the viewport.

    Playwright's ``filter(visible=True)`` treats ``opacity: 0``, off-screen (``top: -9999px``), and
    inner-frame elements inside hidden iframes as visible, which causes hCaptcha's pre-mounted hidden
    challenge iframe on Riot signup pages to trigger false positives.
    """
    if element is None:
        return False
    try:
        if hasattr(element, "evaluate"):
            return bool(element.evaluate(_ELEMENT_ON_SCREEN_JS, {"minW": min_w, "minH": min_h}))
    except Exception:
        return False
    try:
        box = element.bounding_box()
        if not box:
            return False
        return (
            box.get("x", -1) >= -min_w
            and box.get("y", -1) >= -min_h
            and box.get("width", 0) >= min_w
            and box.get("height", 0) >= min_h
        )
    except Exception:
        return False


def is_riot_captcha_visible(page) -> bool:
    """Return True only when an interactive CAPTCHA challenge (e.g. hCaptcha) is visibly on screen."""
    try:
        if page.is_closed():
            return False
        captcha_loc = page.locator(
            'iframe[src*="hcaptcha.com" i], '
            'iframe[title*="hcaptcha" i], '
            'iframe[title*="challenge" i], '
            'iframe[title*="captcha" i], '
            'canvas[aria-label*="captcha" i]'
        ).filter(visible=True)
        for idx in range(min(captcha_loc.count(), 6)):
            try:
                candidate = captcha_loc.nth(idx)
                src = ""
                try:
                    src = (candidate.get_attribute("src") or "").lower()
                except Exception:
                    pass
                if "checkbox-invisible" in src:
                    continue
                if _is_element_visibly_on_screen(candidate, min_w=80, min_h=65):
                    return True
            except Exception:
                pass
        for frame in page.frames:
            if frame == page.main_frame:
                continue
            try:
                if hasattr(frame, "is_detached") and frame.is_detached():
                    continue
            except Exception:
                pass
            f_url = (frame.url or "").lower()
            if "checkbox-invisible" in f_url:
                continue
            if "hcaptcha" in f_url or "captcha" in f_url:
                try:
                    host_el = frame.frame_element()
                except Exception:
                    host_el = None
                if host_el is None or not _is_element_visibly_on_screen(host_el, min_w=80, min_h=65):
                    continue
                try:
                    if frame.locator('canvas[aria-label*="captcha" i], div[aria-label*="Verify" i]').filter(visible=True).count() > 0:
                        return True
                except Exception:
                    pass
    except Exception:
        pass
    return False


def _is_on_riot_email_step(page) -> bool:
    try:
        return page.locator('[data-testid="riot-signup-email"], input[type="email"]').filter(visible=True).count() > 0
    except Exception:
        return False


def _is_on_riot_otp_step(page) -> bool:
    try:
        return (
            page.locator('[data-testid="btn-otp-submit"]').filter(visible=True).count() > 0
            or page.locator('input[autocomplete="off"]').filter(visible=True).count() >= 6
        )
    except Exception:
        return False


def _is_on_riot_birthdate_step(page) -> bool:
    try:
        return page.locator('[data-testid="riot-signup-birthdate-month"]').filter(visible=True).count() > 0
    except Exception:
        return False


def _riot_error_text(page) -> str:
    try:
        err = page.locator('[data-testid*="error" i], [role="alert"], .error').filter(visible=True)
        if err.count() > 0:
            return " ".join((err.first.inner_text(timeout=800) or "").split())[:140]
    except Exception:
        pass
    return ""


def handle_riot_challenge(page, window_ctrl=None, stage_label="Riot verification", timeout=300):
    """Reveal the parked browser and wait while an interactive Riot CAPTCHA is on screen.

    Riot/HCaptcha can appear well before the Terms step, and a hidden window can never be
    solved by a human, so each step calls this instead of waiting out a 25s timeout.
    """
    try:
        if not is_riot_captcha_visible(page):
            return False
    except Exception:
        return False

    if window_ctrl is not None:
        try:
            window_ctrl.reveal(force=True)
        except TypeError:
            try:
                window_ctrl.reveal()
            except Exception:
                pass
        except Exception:
            pass

    report_status(
        "captcha_manual",
        f"{stage_label}: CAPTCHA detected — complete it in the browser window to continue...",
    )
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if page.is_closed():
            raise RuntimeError("Browser window was closed during CAPTCHA verification.")
        if not is_riot_captcha_visible(page):
            report_status("captcha_cleared", f"{stage_label}: CAPTCHA cleared. Resuming signup...")
            time.sleep(1.2)
            return True
        page.wait_for_timeout(500)
    raise RuntimeError(f"{stage_label}: CAPTCHA was not completed in time.")


def open_riot_create_account(
    page,
    window_ctrl=None,
    max_attempts: int = 3,
    wait_after_click_sec: float = 7.0,
) -> bool:
    """Click Riot's CREATE ACCOUNT link and verify the signup email step actually mounts.

    On slow proxy connections Riot's Sign-in SPA can paint the CREATE ACCOUNT link before
    its click handler finishes hydrating, causing the first click to be dropped silently
    while the page stays on Sign in. Retry the click cleanly if the transition does not occur.
    """
    if _is_on_riot_email_step(page) or _is_on_riot_otp_step(page) or _is_on_riot_birthdate_step(page):
        return True

    selector = (
        'a:has-text("CREATE ACCOUNT"), button:has-text("CREATE ACCOUNT"), '
        'a:has-text("Create Account"), button:has-text("Create Account")'
    )
    attempts = max(1, int(max_attempts))
    for attempt in range(1, attempts + 1):
        create_link = page.locator(selector).filter(visible=True).first
        wait_ms = 25000 if attempt == 1 else 6000
        try:
            create_link.wait_for(state="visible", timeout=wait_ms)
        except Exception:
            if _is_on_riot_email_step(page) or _is_on_riot_otp_step(page) or _is_on_riot_birthdate_step(page):
                return True
            if attempt >= attempts:
                raise
            continue

        if attempt == 1:
            report_status("create_account_nav", "Step 3/9: Clicking CREATE ACCOUNT...")
        else:
            report_status(
                "create_account_retry",
                f"Step 3/9: Still on Riot Sign in — retrying CREATE ACCOUNT click ({attempt}/{attempts})...",
            )

        if attempt < attempts:
            human_move_and_click(page, create_link)
        else:
            try:
                create_link.scroll_into_view_if_needed()
                create_link.click(force=True, timeout=8000)
            except Exception:
                human_move_and_click(page, create_link)

        try:
            page.wait_for_load_state("domcontentloaded", timeout=10000)
        except Exception:
            pass

        deadline = time.monotonic() + max(1.0, float(wait_after_click_sec))
        while time.monotonic() < deadline:
            if _is_on_riot_email_step(page) or _is_on_riot_otp_step(page) or _is_on_riot_birthdate_step(page):
                return True
            dismiss_cookie_banner(page)
            if is_riot_captcha_visible(page):
                handle_riot_challenge(page, window_ctrl=window_ctrl, stage_label="Step 3/9 (Create account)")
                if _is_on_riot_email_step(page) or _is_on_riot_otp_step(page) or _is_on_riot_birthdate_step(page):
                    return True
            page.wait_for_timeout(350)

    handle_riot_challenge(page, window_ctrl=window_ctrl, stage_label="Step 3/9 (Create account)")
    return _is_on_riot_email_step(page) or _is_on_riot_otp_step(page) or _is_on_riot_birthdate_step(page)


DIAG_DIR = Path(
    os.environ.get("TEMP") or os.environ.get("TMP") or os.path.expanduser("~"),
    "habibi-diag",
)

PROXY_FAILURE_RE = re.compile(
    r"net::err_(?:proxy|tunnel|connection_(?:reset|refused|closed|aborted))|proxy|"
    r"soft block|access denied|too many (?:requests|attempts)",
    re.IGNORECASE,
)


def capture_failure_artifacts(browser_context, label="riot", task_id=None):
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
    if "captcha" in lowered:
        return "captcha"
    if "sms" in lowered:
        return "sms"
    if "code" in lowered or "otp" in lowered:
        return "otp"
    if PROXY_FAILURE_RE.search(text):
        return "proxy"
    if "timeout" in lowered or "timed out" in lowered:
        return "timeout"
    return "unknown"


def run_riot_signup(config: dict):
    email = (config.get("email") or "").strip()
    password = config.get("password") or ""
    proxy_string = config.get("proxy")
    imap_config = config.get("imap")
    otp_endpoint = config.get("otpEndpoint")
    warmup_enabled = config.get("warmupEnabled", True)
    hide_browser = config.get("headless", True)
    show_signal_path = config.get("showBrowserSignalPath")
    slot_index = int(config.get("slotIndex") or 0)
    task_id = config.get("taskId")
    birth_month, birth_day, birth_year = resolve_birthdate(config.get("birthdate"))

    if not email or not password:
        raise ValueError("Riot account creation requires both email and password.")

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
        f"Starting Riot signup for {email} | Proxy: {proxy_label} | Hidden: {hide_browser}",
    )

    def execute_flow(browser_context):
        try:
            browser_context.set_extra_http_headers({"Accept-Language": "en-US,en;q=0.9"})
        except Exception:
            pass
        page = browser_context.new_page()

        # Step 1: Proxy check
        if proxy_config:
            report_status("proxy_check", f"Step 1/9: Testing proxy connection ({proxy_config['server']})...")
            try:
                page.goto("https://httpbin.org/ip", wait_until="domcontentloaded", timeout=20000)
                ip_text = (page.inner_text("body") or "").strip().replace("\n", " ")[:120]
                report_status("proxy_ok", f"Proxy check succeeded: {ip_text}")
            except Exception as proxy_err:
                report_status("proxy_warn", f"Proxy check timed out ({type(proxy_err).__name__}), continuing anyway...")

        # Step 2: Open Riot Merch & dismiss cookie banner
        report_status("landing", "Step 2/9: Navigating to https://merch.riotgames.com ...")
        try:
            page.goto("https://merch.riotgames.com", wait_until="domcontentloaded", timeout=45000)
        except Exception as nav_err:
            lowered = f"{type(nav_err).__name__}: {nav_err}".lower()
            if proxy_config is not None and "closed" not in lowered:
                raise RuntimeError(
                    f"Proxy initial site load failed ({proxy_label}): {type(nav_err).__name__}: {nav_err}"
                ) from nav_err
            raise
        time.sleep(random.uniform(1.8, 3.0))
        dismiss_cookie_banner(page)
        human_scroll(page, (1, 2))

        # Step 3: Click SIGN IN -> CREATE ACCOUNT
        report_status("account_nav", "Step 3/9: Clicking SIGN IN on Riot Merch...")
        sign_in_btn = page.locator(
            '[data-testid="riotbar:account:button-link-signin"], a:has-text("SIGN IN"), button:has-text("SIGN IN")'
        ).filter(visible=True).first
        sign_in_btn.wait_for(state="visible", timeout=25000)
        human_move_and_click(page, sign_in_btn)
        page.wait_for_load_state("domcontentloaded", timeout=30000)
        time.sleep(random.uniform(1.8, 3.0))
        dismiss_cookie_banner(page)

        open_riot_create_account(page, window_ctrl=window_ctrl)
        dismiss_cookie_banner(page)
        handle_riot_challenge(page, window_ctrl=window_ctrl, stage_label="Step 3/9 (Create account)")

        # Step 4: Enter Email (skip cleanly if user already advanced past email while browser was shown)
        otp_since_ms = int(time.time() * 1000) - 60000
        if not _is_on_riot_otp_step(page) and not _is_on_riot_birthdate_step(page):
            report_status("email", f"Step 4/9: Entering email ({email})...")
            email_input = page.locator('[data-testid="riot-signup-email"], input[type="email"]').filter(visible=True).first
            email_input.wait_for(state="visible", timeout=25000)
            type_and_verify(page, email_input, email, "Riot email")
            time.sleep(random.uniform(0.5, 1.0))

            otp_since_ms = int(time.time() * 1000) - 5000
            click_riot_forward(page)
            time.sleep(random.uniform(1.8, 3.0))
            handle_riot_challenge(page, window_ctrl=window_ctrl, stage_label="Step 4/9 (Email)")

        # Step 5: 6-digit Email Verification Code (OTP)
        otp_stage_detected = False
        wait_deadline = time.monotonic() + 20
        while time.monotonic() < wait_deadline:
            if _is_on_riot_birthdate_step(page):
                break
            if _is_on_riot_otp_step(page):
                otp_stage_detected = True
                break
            err_loc = page.locator('[data-testid*="error" i], [role="alert"]').filter(visible=True)
            if err_loc.count() > 0 and page.locator('[data-testid="riot-signup-email"]').filter(visible=True).count() > 0:
                err_text = (err_loc.first.inner_text() or "").strip().replace("\n", " ")[:160]
                if err_text:
                    raise RuntimeError(f"Riot rejected email ({email}): {err_text}")
            page.wait_for_timeout(400)

        if otp_stage_detected:
            report_status("otp_wait", "Step 5/9: Retrieving Riot 6-digit email verification code...")
            code = retrieve_riot_otp(browser_context, page, otp_endpoint, imap_config, email, password, otp_since_ms)
            if code:
                report_status("otp_enter", "Step 5/9: Entering 6-digit verification code...")
                enter_riot_otp_code(page, code)
                time.sleep(random.uniform(1.8, 3.0))
                # A stale or rejected code leaves us on the OTP step; fetch a different one
                # instead of failing 25s later on the birthdate field.
                if page.locator('[data-testid="riot-signup-birthdate-month"]').filter(visible=True).count() == 0:
                    err_text = _riot_error_text(page)
                    report_status(
                        "otp_retry",
                        f"Step 5/9: Riot did not accept the code{f' ({err_text})' if err_text else ''} — fetching a fresh code...",
                    )
                    fresh = retrieve_riot_otp(
                        browser_context, page, otp_endpoint, imap_config, email, password,
                        int(time.time() * 1000) - 2000,
                    )
                    if fresh and fresh != code:
                        enter_riot_otp_code(page, fresh)
                        time.sleep(random.uniform(1.8, 3.0))

            if page.locator('[data-testid="riot-signup-birthdate-month"]').filter(visible=True).count() == 0:
                if window_ctrl is not None:
                    window_ctrl.reveal(force=True)
                report_status(
                    "otp_manual",
                    "Step 5/9: Riot verification is still pending — enter the 6-digit code in the browser window to continue...",
                )
                manual_deadline = time.monotonic() + 180
                while time.monotonic() < manual_deadline:
                    if page.is_closed():
                        raise RuntimeError("Browser window was closed while waiting for verification code.")
                    if page.locator('[data-testid="riot-signup-birthdate-month"]').filter(visible=True).count() > 0:
                        break
                    if is_riot_captcha_visible(page):
                        handle_riot_challenge(page, window_ctrl=window_ctrl, stage_label="Step 5/9 (Email code)")
                        continue
                    page.wait_for_timeout(500)

        # Step 6: Birthdate (MM / DD / YYYY)
        report_status("birthdate", f"Step 6/9: Entering birthdate ({birth_month}/{birth_day}/{birth_year})...")
        month_input = page.locator('[data-testid="riot-signup-birthdate-month"]').filter(visible=True).first
        month_input.wait_for(state="visible", timeout=25000)
        type_and_verify(page, month_input, birth_month, "Birth month")
        time.sleep(random.uniform(0.25, 0.5))

        day_input = page.locator('[data-testid="riot-signup-birthdate-day"]').filter(visible=True).first
        type_and_verify(page, day_input, birth_day, "Birth day")
        time.sleep(random.uniform(0.25, 0.5))

        year_input = page.locator('[data-testid="riot-signup-birthdate-year"]').filter(visible=True).first
        type_and_verify(page, year_input, birth_year, "Birth year")
        time.sleep(random.uniform(0.4, 0.8))

        click_riot_forward(page)
        time.sleep(random.uniform(1.5, 2.5))

        # Step 7: Username (alphanumeric only, retry with numeric suffix if taken)
        handle_riot_challenge(page, window_ctrl=window_ctrl, stage_label="Step 6/9 (Birthdate)")
        username_input = page.locator('[data-testid="riot-signup-username"]').filter(visible=True).first
        username_input.wait_for(state="visible", timeout=25000)

        chosen_username = ""
        for attempt in range(4):
            suffix = "" if attempt == 0 else str(random.randint(10, 999))
            candidate = derive_riot_username(email, suffix=suffix)
            report_status("username", f"Step 7/9: Entering Riot username ({candidate})...")
            type_and_verify(page, username_input, candidate, "Riot username", clear_first=(attempt > 0))
            time.sleep(random.uniform(0.4, 0.85))
            click_riot_forward(page)

            # Wait up to 8s to see if we advanced to password step
            advanced = False
            step_deadline = time.monotonic() + 8
            while time.monotonic() < step_deadline:
                if page.locator('[data-testid="input-password"]').filter(visible=True).count() > 0:
                    advanced = True
                    chosen_username = candidate
                    break
                page.wait_for_timeout(350)
            if advanced:
                break
            report_status("username_retry", f"Username '{candidate}' was not accepted, trying a variation...")

        if not chosen_username:
            raise RuntimeError("Could not advance past the Riot username step.")

        # Step 8: Password + Confirm Password
        report_status("password", "Step 8/9: Entering password and confirmation...")
        pwd_input = page.locator('[data-testid="input-password"]').filter(visible=True).first
        pwd_input.wait_for(state="visible", timeout=20000)
        type_and_verify(page, pwd_input, password, "Riot password")
        time.sleep(random.uniform(0.35, 0.7))

        confirm_input = page.locator('[data-testid="password-confirm"]').filter(visible=True).first
        confirm_input.wait_for(state="visible", timeout=15000)
        type_and_verify(page, confirm_input, password, "Riot password confirm")
        time.sleep(random.uniform(0.4, 0.85))

        click_riot_forward(page)
        time.sleep(random.uniform(1.5, 2.5))

        # Check early if Riot rejected the password before waiting 25s for ToS
        if page.locator('[data-testid="input-password"]').filter(visible=True).count() > 0:
            err_loc = page.locator('[data-testid*="error" i], [role="alert"]').filter(visible=True)
            if err_loc.count() > 0:
                err_text = (err_loc.first.inner_text() or "").strip().replace("\n", " ")[:160]
                if err_text:
                    raise RuntimeError(f"Riot rejected password: {err_text}")

        # Step 9: Terms of Service -> Accept -> User handles CAPTCHA
        report_status("tos", "Step 9/9: Scrolling Terms of Service and accepting...")
        tos_container = page.locator('#tos-scrollable-area, [data-testid="terms-of-service"]').filter(visible=True).first
        tos_container.wait_for(state="visible", timeout=25000)
        scroll_tos_to_bottom(page)

        tos_checkbox = page.locator("#tos-checkbox")
        try:
            if tos_checkbox.count() > 0 and not tos_checkbox.first.is_checked():
                tos_label = page.locator('div[data-testid="terms-of-service"] label').filter(visible=True)
                if tos_label.count() > 0:
                    human_move_and_click(page, tos_label.first)
                else:
                    tos_checkbox.first.check(force=True)
                time.sleep(random.uniform(0.3, 0.6))
        except Exception:
            pass

        accept_tos_btn = page.locator('[data-testid="btn-accept-tos"]').filter(visible=True).first
        accept_tos_btn.wait_for(state="visible", timeout=15000)
        human_move_and_click(page, accept_tos_btn)

        # Wait quietly for normal redirect back to merch.riotgames.com; only reveal browser if CAPTCHA appears
        grace_deadline = time.monotonic() + 12.0
        captcha_detected = False
        while time.monotonic() < grace_deadline:
            if page.is_closed():
                raise RuntimeError("Browser window was closed before Riot signup completed.")
            if is_on_riot_merch_signed_in(page):
                break
            if is_riot_captcha_visible(page):
                captcha_detected = True
                break
            page.wait_for_timeout(400)

        if not is_on_riot_merch_signed_in(page):
            if window_ctrl is not None:
                window_ctrl.reveal(force=True)
            report_status(
                "captcha_manual",
                "CAPTCHA detected — please complete the CAPTCHA in the Firefox window to finish creating the Riot account..."
                if captcha_detected
                else "Waiting for Riot verification in the Firefox window to finish creating the account...",
            )
            captcha_deadline = time.monotonic() + 300
            while time.monotonic() < captcha_deadline:
                if page.is_closed():
                    raise RuntimeError("Browser window was closed before Riot signup completed.")
                if is_on_riot_merch_signed_in(page):
                    break
                page.wait_for_timeout(500)

        if not is_on_riot_merch_signed_in(page):
            raise RuntimeError("Timed out waiting for Riot CAPTCHA / redirect back to merch.riotgames.com.")

        report_status("account_created", f"Riot account created for {email} (username: {chosen_username})!")
        print(f"CREDENTIALS: {json.dumps({'password': password, 'username': chosen_username})}", flush=True)

        if warmup_enabled:
            report_status("warmup", "Running brief post-signup Riot Merch warmup...")
            human_scroll(page, (1, 2))

        report_status("completed", f"Riot account setup completed for {email} (username: {chosen_username})!")
        time.sleep(2.5)
        return True

    def run_with_standard_playwright():
        if sync_playwright is None:
            raise RuntimeError("Neither invisible-playwright nor playwright is installed in this Python environment.")
        report_status("browser_launch", "Launching Firefox browser for Riot signup...")
        if window_ctrl is not None and not use_win_park:
            window_ctrl.start()
        try:
            with sync_playwright() as p:
                launch_args = {"firefox_user_prefs": BROWSER_EXTRA_PREFS}
                if proxy_config:
                    launch_args["proxy"] = proxy_config
                browser = p.firefox.launch(headless=False, **launch_args)
                try:
                    context = browser.new_context(
                        locale="en-US",
                        extra_http_headers={"Accept-Language": "en-US,en;q=0.9"},
                    )
                    try:
                        execute_flow(context)
                    except Exception:
                        capture_failure_artifacts(context, "riot", task_id=task_id)
                        raise
                finally:
                    browser.close()
        finally:
            if window_ctrl is not None and not use_win_park:
                window_ctrl.stop()

    if HAS_INVISIBLE:
        report_status("browser_launch", "Launching browser for Riot signup...")
        # Riot always requires visible browser for user-handled CAPTCHA; use Windows parking when hide_browser is enabled
        pw_headless = False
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
                    capture_failure_artifacts(ctx, "riot", task_id=task_id)
                    raise
            finally:
                ctx_mgr.__exit__(None, None, None)
        finally:
            if window_ctrl is not None:
                window_ctrl.stop()
    else:
        run_with_standard_playwright()


def main():
    parser = argparse.ArgumentParser(description="Riot signup task worker")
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
        run_riot_signup(config)
    except Exception as exc:
        print(
            "RESULT: " + json.dumps({"ok": False, "code": classify_failure(exc), "message": f"{type(exc).__name__}: {exc}"}),
            flush=True,
        )
        report_status("failed", f"{type(exc).__name__}: {exc}")
        sys.exit(1)


if __name__ == "__main__":
    main()
