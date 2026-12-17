#!/usr/bin/env python3
"""
Premium Bandai US (https://p-bandai.com/us) account creation worker using invisible_playwright / playwright.
Follows the recorded flow:
  1. Navigate to https://p-bandai.com/us -> accept OneTrust cookies
  2. Click Sign In -> SIGN UP NOW -> OVER THE AGE OF 18
  3. Enter email (#input_mail0) -> SUBMIT
  4. Retrieve 6-digit email OTP (Graph -> IMAP -> Outlook Web) -> enter #certification_code -> SUBMIT
  5. Member registration page:
     - Fill First/Last name, US location, random US state, US dialing code, Birthdate, random Gender
     - Generate compliant random P-Bandai password
     - Uncheck all 4 marketing checkboxes (#1..#4) & check Terms (#inputCheckRequired0)
     - Request SMS number ONLY on this registration page (max 2 number attempts):
       * If 1st number rejected on Confirm -> cancel #1, request #2 & retry Confirm
       * If 2nd number rejected -> cancel #2 & fail (restarts task)
       * On /us/sms/auth -> poll for SMS code (with 1 resend); if not received on #1 -> cancel #1,
         return to registration page & retry with #2; if not received on #2 -> cancel #2 & fail (restarts task)
  6. On /us/register/confirm -> click SUBMIT -> /us/register/complete -> click RETURN TO HOME PAGE
  7. Emit CREDENTIALS JSON (final password + verified phone) so Habibi Cart saves them onto the task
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
import secrets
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

PBANDAI_ALLOWED_SYMBOLS = "`~!@#$%^&*()_-.'"
PBANDAI_SAFE_GEN_SYMBOLS = "!@#$%^&*_-"
PBANDAI_ALLOWED_CHARS = set(
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789" + PBANDAI_ALLOWED_SYMBOLS
)

US_STATES = [
    "Alabama", "Alaska", "Arizona", "Arkansas", "California", "Colorado", "Connecticut",
    "Delaware", "Florida", "Georgia", "Hawaii", "Idaho", "Illinois", "Indiana", "Iowa",
    "Kansas", "Kentucky", "Louisiana", "Maine", "Maryland", "Massachusetts", "Michigan",
    "Minnesota", "Mississippi", "Missouri", "Montana", "Nebraska", "Nevada", "New Hampshire",
    "New Jersey", "New Mexico", "New York", "North Carolina", "North Dakota", "Ohio",
    "Oklahoma", "Oregon", "Pennsylvania", "Rhode Island", "South Carolina", "South Dakota",
    "Tennessee", "Texas", "Utah", "Vermont", "Virginia", "Washington", "West Virginia",
    "Wisconsin", "Wyoming",
]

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
    # throttling stalls reCAPTCHA widgets and makes interactive steps hang.
    "widget.windows.window_occlusion_tracking.enabled": False,
    "widget.windows.window_occlusion_tracking.max_optimized_window_size": 0,
    "widget.windows.window_occlusion_tracking.min_optimized_window_size": 0,
    "dom.min_background_timeout_value": 4,
    "dom.timeout.enable_budget_timer_throttling": False,
    "dom.timeout.background_throttling_max_budget": -1,
}


def report_status(stage: str, message: str):
    print(f"STATUS: {stage} {message}", flush=True)


def report_credentials(password: str, phone: str):
    payload = json.dumps({"password": password, "phone": phone})
    print(f"CREDENTIALS: {payload}", flush=True)


def is_valid_pbandai_password(pw: str) -> bool:
    """
    Validate Premium Bandai password rules:
      - 8 to 20 characters long
      - Only uppercase, lowercase, digits 0-9, and allowed symbols (` ~ ! @ # $ % ^ & * ( ) _ - . ')
      - Includes at least one uppercase, one lowercase, one digit, and one allowed symbol
      - No same character 3+ times in a row (aaa, 111)
      - No 3+ consecutive ascending/descending characters (abc, CBA, 123, 321)
    """
    if not pw or not (8 <= len(pw) <= 20):
        return False
    if any(ch not in PBANDAI_ALLOWED_CHARS for ch in pw):
        return False
    has_upper = any("A" <= ch <= "Z" for ch in pw)
    has_lower = any("a" <= ch <= "z" for ch in pw)
    has_digit = any("0" <= ch <= "9" for ch in pw)
    has_symbol = any(ch in PBANDAI_ALLOWED_SYMBOLS for ch in pw)
    if not (has_upper and has_lower and has_digit and has_symbol):
        return False
    for i in range(len(pw) - 2):
        a, b, c = pw[i], pw[i + 1], pw[i + 2]
        if a == b == c:
            return False
        la, lb, lc = ord(a.lower()), ord(b.lower()), ord(c.lower())
        if (lb == la + 1 and lc == lb + 1) or (lb == la - 1 and lc == lb - 1):
            return False
        oa, ob, oc = ord(a), ord(b), ord(c)
        if (ob == oa + 1 and oc == ob + 1) or (ob == oa - 1 and oc == ob - 1):
            return False
    return True


def generate_pbandai_password(length: int = 13) -> str:
    """Generate a strong random password guaranteed to satisfy every Premium Bandai password rule."""
    upper = "ABCDEFGHJKLMNPQRSTUVWXYZ"
    lower = "abcdefghijkmnopqrstuvwxyz"
    digits = "23456789"
    symbols = PBANDAI_SAFE_GEN_SYMBOLS
    pool = upper + lower + digits + symbols
    target_len = max(10, min(16, length))

    for _ in range(200):
        chars = [
            secrets.choice(upper),
            secrets.choice(upper),
            secrets.choice(lower),
            secrets.choice(lower),
            secrets.choice(digits),
            secrets.choice(digits),
            secrets.choice(symbols),
            secrets.choice(symbols),
        ]
        while len(chars) < target_len:
            chars.append(secrets.choice(pool))
        # Fisher-Yates shuffle using secrets
        for idx in range(len(chars) - 1, 0, -1):
            swap = secrets.randbelow(idx + 1)
            chars[idx], chars[swap] = chars[swap], chars[idx]
        candidate = "".join(chars)
        if is_valid_pbandai_password(candidate):
            return candidate
    raise RuntimeError("Could not generate a compliant Premium Bandai password.")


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


def resolve_birthdate(raw_birthdate) -> tuple[str, str, str]:
    """P-Bandai select options use unpadded Month ('1'..'12'), Day ('1'..'31'), and 4-digit Year."""
    month = random.randint(1, 12)
    day = random.randint(1, 28)
    year = random.randint(1990, 2002)
    if isinstance(raw_birthdate, dict):
        try:
            m = int(raw_birthdate.get("month") or 0)
            d = int(raw_birthdate.get("day") or 0)
            y = int(raw_birthdate.get("year") or 0)
            if 1 <= m <= 12:
                month = m
            if 1 <= d <= 31:
                day = d
            if 1940 <= y <= 2005:
                year = y
        except Exception:
            pass
    return str(month), str(day), str(year)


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
        time.sleep(random.uniform(0.18, 0.42))
        jitter_x = x_center + random.uniform(-3, 3)
        jitter_y = y_center + random.uniform(-3, 3)
        page.mouse.move(jitter_x, jitter_y, steps=2)
        time.sleep(random.uniform(0.08, 0.18))
        page.mouse.move(x_center, y_center, steps=2)
        time.sleep(random.uniform(0.06, 0.15))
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
        delay = random.uniform(0.03, 0.1)
        if char in (" ", ".", "@", "-") or (i > 0 and random.random() < 0.08):
            delay += random.uniform(0.04, 0.1)
        if random.random() < 0.05:
            delay += random.uniform(0.22, 0.55)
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


def human_scroll(page, segments_range=(2, 3)):
    try:
        segments = random.randint(segments_range[0], segments_range[1])
        for _ in range(segments):
            scroll_amount = random.randint(140, 360)
            page.mouse.wheel(0, scroll_amount)
            time.sleep(random.uniform(0.6, 1.4))
            if random.random() < 0.3:
                page.mouse.wheel(0, -random.randint(40, 120))
                time.sleep(random.uniform(0.3, 0.7))
        time.sleep(random.uniform(0.5, 1.0))
    except Exception:
        pass


# --- Local SMS Bridge Helpers ---
def sms_api_request(sms_endpoint: dict, method: str, path: str, body: dict | None = None, query: dict | None = None) -> dict:
    if not sms_endpoint or not sms_endpoint.get("baseUrl") or not sms_endpoint.get("token"):
        raise RuntimeError("No SMS provider configured. Connect an SMS API provider in Settings → SMS Providers.")
    params = {"token": sms_endpoint["token"]}
    if query:
        params.update(query)
    url = f"{sms_endpoint['baseUrl']}{path}?{urllib.parse.urlencode(params)}"
    data = json.dumps(body).encode("utf-8") if body is not None else None
    headers = {"Accept": "application/json"}
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=25) as resp:
        raw = resp.read().decode("utf-8")
        return json.loads(raw) if raw else {}


def request_sms_number(sms_endpoint: dict) -> tuple[str, str]:
    res = sms_api_request(sms_endpoint, "POST", "/sms/request", body={"service": "pbandai"})
    if not res.get("ok") or not res.get("phone"):
        raise RuntimeError(res.get("error") or "SMS provider failed to allocate a US phone number.")
    return str(res["orderId"]), str(res["phone"])


def poll_sms_code(sms_endpoint: dict, order_id: str, page, timeout_sec: int = 90) -> str | None:
    deadline = time.monotonic() + timeout_sec
    resent = False
    started_at = time.monotonic()
    while time.monotonic() < deadline:
        if page.is_closed():
            raise RuntimeError("Browser window was closed while waiting for SMS verification code.")
        try:
            res = sms_api_request(sms_endpoint, "GET", "/sms/code", query={"orderId": order_id})
            code = res.get("code")
            if code and re.fullmatch(r"\d{4,8}", str(code).strip()):
                return str(code).strip()
            if res.get("terminal"):
                report_status("sms_terminal", f"SMS order ended early ({res.get('status')}) — moving to next step...")
                return None
        except Exception:
            pass
        # Click Resend code once around 42s if nothing arrived yet
        if not resent and (time.monotonic() - started_at) >= 42:
            resent = True
            try:
                resend_btn = page.locator('#reSend, a:has-text("Resend code"), button:has-text("Resend code")').filter(visible=True)
                if resend_btn.count() > 0:
                    report_status("sms_resend", "No SMS yet — clicking Resend code once...")
                    human_move_and_click(page, resend_btn.first)
            except Exception:
                pass
        page.wait_for_timeout(3500)
    return None


def cancel_sms_order(sms_endpoint: dict, order_id: str):
    if not order_id:
        return
    try:
        sms_api_request(sms_endpoint, "POST", "/sms/cancel", body={"orderId": order_id})
    except Exception:
        pass


def finish_sms_order(sms_endpoint: dict, order_id: str):
    if not order_id:
        return
    try:
        sms_api_request(sms_endpoint, "POST", "/sms/finish", body={"orderId": order_id})
    except Exception:
        pass


# --- Email OTP Retrieval (Graph -> IMAP -> Outlook Web) ---
def fetch_email_otp_from_graph(otp_endpoint: dict | None, since_ms: int) -> str | None:
    if not otp_endpoint or not otp_endpoint.get("url"):
        return None
    try:
        base_url = otp_endpoint["url"]
        sep = "&" if "?" in base_url else "?"
        url = (
            f"{base_url}{sep}token={urllib.parse.quote(str(otp_endpoint['token']))}"
            f"&since={int(since_ms)}&kind=code&retailer=pbandai"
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


def _is_pbandai_message(sender: str, subject: str, body_hint: str = "") -> bool:
    haystack = f"{sender} {subject} {body_hint}".lower()
    return any(k in haystack for k in ("bandai", "p-bandai", "premium bandai"))


def fetch_email_otp_from_imap(imap_config: dict | None, since_ms: int, target_recipient: str | None = None) -> str | None:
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
            if not _is_pbandai_message(sender, subject, text_body[:400]):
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


def fetch_email_otp_via_outlook_web(context, email: str, password: str, timeout_sec: int = 75) -> str | None:
    if not email or not password or not is_outlook_address(email):
        return None
    report_status("outlook_web_check", "Opening Outlook Web tab to check for Premium Bandai 6-digit email code...")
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
                row = mail_page.locator('[role="option"], [data-convid]').filter(
                    has_text=re.compile(r"bandai", re.I)
                ).filter(visible=True)
                if row.count() > 0:
                    try:
                        human_move_and_click(mail_page, row.first)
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


def retrieve_email_otp(browser_context, page, otp_endpoint, imap_config, email, email_password, since_ms) -> str | None:
    if otp_endpoint:
        report_status("code_graph", "Polling Connected Outlook mailbox for Premium Bandai 6-digit email code...")
        deadline = time.monotonic() + 75
        while time.monotonic() < deadline:
            if page.is_closed():
                raise RuntimeError("Browser window was closed.")
            value = fetch_email_otp_from_graph(otp_endpoint, since_ms)
            if value:
                report_status("code_found", "Retrieved Premium Bandai email code from Connected Outlook!")
                return value
            page.wait_for_timeout(3500)

    if imap_config:
        report_status("code_imap", f"Checking IMAP inbox ({imap_config.get('email')}) for Premium Bandai code...")
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            if page.is_closed():
                raise RuntimeError("Browser window was closed.")
            value = fetch_email_otp_from_imap(imap_config, since_ms, target_recipient=email)
            if value:
                report_status("code_found", "Retrieved Premium Bandai email code via IMAP!")
                return value
            page.wait_for_timeout(4000)

    if is_outlook_address(email) and email_password:
        value = fetch_email_otp_via_outlook_web(browser_context, email, email_password, timeout_sec=75)
        if value:
            report_status("code_found", "Retrieved Premium Bandai email code from Outlook Web!")
            return value

    return None


def ensure_checkbox_state(page, selector: str, desired_checked: bool):
    cb = page.locator(selector)
    if cb.count() == 0:
        return
    try:
        currently = cb.first.is_checked()
        if currently == desired_checked:
            return
        label = page.locator(f'label[for="{cb.first.get_attribute("id") or ""}"]')
        if label.count() > 0:
            human_move_and_click(page, label.first)
        else:
            human_move_and_click(page, cb.first)
        time.sleep(random.uniform(0.18, 0.38))
        if cb.first.is_checked() != desired_checked:
            if desired_checked:
                cb.first.check(force=True)
            else:
                cb.first.uncheck(force=True)
            time.sleep(random.uniform(0.12, 0.25))
    except Exception:
        try:
            if desired_checked:
                cb.first.check(force=True)
            else:
                cb.first.uncheck(force=True)
        except Exception:
            pass


def fill_registration_form(
    page,
    first_name: str,
    last_name: str,
    state_name: str,
    birth_month: str,
    birth_day: str,
    birth_year: str,
    gender_index: int,
    pbandai_password: str,
    phone_number: str,
    is_retry: bool = False,
):
    """Fill or refresh all fields on /us/register/memberregistration, always unchecking the 4 marketing boxes."""
    fn = page.locator("#First_name").filter(visible=True).first
    fn.wait_for(state="visible", timeout=25000)
    if not is_retry or (fn.input_value() or "").strip() != first_name:
        type_and_verify(page, fn, first_name, "First name", clear_first=bool(fn.input_value()))
        time.sleep(random.uniform(0.25, 0.5))

    ln = page.locator("#Last_name").filter(visible=True).first
    if not is_retry or (ln.input_value() or "").strip() != last_name:
        type_and_verify(page, ln, last_name, "Last name", clear_first=bool(ln.input_value()))
        time.sleep(random.uniform(0.25, 0.5))

    # Location = US
    loc_sel = page.locator("#Location").filter(visible=True).first
    if (loc_sel.input_value() or "") != "US":
        loc_sel.select_option("US")
        time.sleep(random.uniform(0.4, 0.8))

    # Random US State
    state_sel = page.locator("#State").filter(visible=True).first
    if (state_sel.input_value() or "") != state_name:
        try:
            state_sel.select_option(label=state_name)
        except Exception:
            state_sel.select_option(value=state_name)
        time.sleep(random.uniform(0.3, 0.6))

    # International Dialing Code = US (+1)
    country_sel = page.locator("#Country_Number").filter(visible=True).first
    if (country_sel.input_value() or "") != "US":
        country_sel.select_option("US")
        time.sleep(random.uniform(0.3, 0.6))

    # Phone Number (10 digits, no dashes)
    phone_input = page.locator("#Phone_Number").filter(visible=True).first
    type_and_verify(page, phone_input, phone_number, "Phone number", clear_first=True)
    time.sleep(random.uniform(0.25, 0.55))

    # Birthdate selects (unpadded month/day)
    month_sel = page.locator("#Month").filter(visible=True).first
    if (month_sel.input_value() or "") != birth_month:
        month_sel.select_option(value=birth_month)
        time.sleep(random.uniform(0.2, 0.4))

    day_sel = page.locator("#Day").filter(visible=True).first
    if (day_sel.input_value() or "") != birth_day:
        day_sel.select_option(value=birth_day)
        time.sleep(random.uniform(0.2, 0.4))

    year_sel = page.locator("#Year").filter(visible=True).first
    if (year_sel.input_value() or "") != birth_year:
        year_sel.select_option(value=birth_year)
        time.sleep(random.uniform(0.2, 0.4))

    # Gender radio (#gender0 = Male, #gender1 = Female)
    gender_id = f"#gender{gender_index}"
    if page.locator(gender_id).count() == 0:
        gender_id = "#gender0"
    ensure_checkbox_state(page, gender_id, True)
    time.sleep(random.uniform(0.2, 0.4))

    # Password (always ensure compliant random password is entered)
    pwd_input = page.locator("#Password").filter(visible=True).first
    if (pwd_input.input_value() or "") != pbandai_password:
        type_and_verify(page, pwd_input, pbandai_password, "Password", clear_first=bool(pwd_input.input_value()))
        time.sleep(random.uniform(0.3, 0.6))

    # Always uncheck all 4 optional marketing checkboxes (#1, #2, #3, #4)
    for box_id in ("1", "2", "3", "4"):
        ensure_checkbox_state(page, f'input[id="{box_id}"]', False)

    # Always check required Terms of Use checkbox
    ensure_checkbox_state(page, "#inputCheckRequired0", True)
    time.sleep(random.uniform(0.3, 0.6))


def is_pbandai_challenge_visible(page) -> bool:
    """True only when an interactive challenge is genuinely blocking the page.

    Premium Bandai renders the invisible-reCAPTCHA badge on every page, so matching any
    ``iframe[src*=recaptcha]`` would reveal the browser and stall for minutes on a normal run.
    """
    try:
        if page.is_closed():
            return False
        active = page.evaluate(
            """() => {
                const visible = (el) => {
                    const rect = el.getBoundingClientRect();
                    if (rect.width <= 0 || rect.height <= 0) return false;
                    const style = window.getComputedStyle(el);
                    return style.visibility !== 'hidden' && style.display !== 'none';
                };
                const badge = document.querySelector('.grecaptcha-badge');
                const challenge = Array.from(document.querySelectorAll(
                    'iframe[title*="challenge" i], iframe[src*="hcaptcha" i], iframe[src*="captcha" i][title*="captcha" i]'
                )).filter(visible).filter((el) => !badge || !badge.contains(el));
                if (challenge.length > 0) return true;
                const text = (document.body ? document.body.innerText : '').toLowerCase();
                return text.includes('verify you are human')
                    || text.includes('are you a robot')
                    || text.includes('complete the captcha')
                    || text.includes('confirm you are human');
            }"""
        )
        return bool(active)
    except Exception:
        return False


def handle_pbandai_challenge(page, window_ctrl=None, stage_label="Premium Bandai verification", timeout=240):
    """Reveal the parked browser and wait while an interactive challenge is on screen.

    Without this the flow simply times out on field lookups when a challenge appears, because
    the browser is hidden and nobody can solve it.
    """
    if not is_pbandai_challenge_visible(page):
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
        if not is_pbandai_challenge_visible(page):
            report_status("captcha_cleared", f"{stage_label}: CAPTCHA cleared. Resuming signup...")
            time.sleep(1.2)
            return True
        page.wait_for_timeout(500)
    raise RuntimeError(f"{stage_label}: CAPTCHA was not completed in time.")


DIAG_DIR = Path(
    os.environ.get("TEMP") or os.environ.get("TMP") or os.path.expanduser("~"),
    "habibi-diag",
)

PROXY_FAILURE_RE = re.compile(
    r"net::err_(?:proxy|tunnel|connection_(?:reset|refused|closed|aborted))|proxy|"
    r"soft block|access denied|too many (?:requests|attempts)",
    re.IGNORECASE,
)


def capture_failure_artifacts(browser_context, label="pbandai", task_id=None):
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
    if "sms" in lowered or "phone number" in lowered:
        return "sms"
    if "code" in lowered or "otp" in lowered:
        return "otp"
    if PROXY_FAILURE_RE.search(text):
        return "proxy"
    if "timeout" in lowered or "timed out" in lowered:
        return "timeout"
    return "unknown"


def run_pbandai_signup(config: dict):
    email = (config.get("email") or "").strip()
    email_password = config.get("password") or ""
    first_name = (config.get("firstName") or "Alex").strip() or "Alex"
    last_name = (config.get("lastName") or "Taylor").strip() or "Taylor"
    proxy_string = config.get("proxy")
    imap_config = config.get("imap")
    otp_endpoint = config.get("otpEndpoint")
    sms_endpoint = config.get("smsEndpoint")
    warmup_enabled = config.get("warmupEnabled", True)
    hide_browser = config.get("headless", True)
    show_signal_path = config.get("showBrowserSignalPath")
    slot_index = int(config.get("slotIndex") or 0)
    task_id = config.get("taskId")
    birth_month, birth_day, birth_year = resolve_birthdate(config.get("birthdate"))

    if not email:
        raise ValueError("Premium Bandai account creation requires an email address.")
    if not sms_endpoint or not sms_endpoint.get("baseUrl"):
        raise ValueError("No SMS provider configured. Connect an SMS API provider in Settings → SMS Providers.")

    # Generate a random password guaranteed to pass Premium Bandai's strict policy
    pbandai_password = generate_pbandai_password(13)
    chosen_state = random.choice(US_STATES)
    chosen_gender = random.choice([0, 1])

    use_win_park = sys.platform == "win32" and HAS_INVISIBLE
    use_darwin_park = sys.platform == "darwin"
    window_ctrl = (
        BrowserWindowController(hide_initially=hide_browser, show_signal_path=show_signal_path, slot_index=slot_index)
        if (use_win_park or use_darwin_park)
        else None
    )

    proxy_config = parse_proxy(proxy_string) if proxy_string else None
    proxy_label = proxy_config["server"] if proxy_config else "Direct (no proxy)"
    sms_label = sms_endpoint.get("providerName") or "Default SMS"
    report_status(
        "starting",
        f"Starting Premium Bandai signup for {email} | Proxy: {proxy_label} | SMS: {sms_label} | Hidden: {hide_browser}",
    )

    def execute_flow(browser_context):
        try:
            browser_context.set_extra_http_headers({"Accept-Language": "en-US,en;q=0.9"})
        except Exception:
            pass
        page = browser_context.new_page()

        # Step 1: Proxy check
        if proxy_config:
            report_status("proxy_check", f"Step 1/7: Testing proxy connection ({proxy_config['server']})...")
            try:
                page.goto("https://httpbin.org/ip", wait_until="domcontentloaded", timeout=20000)
                ip_text = (page.inner_text("body") or "").strip().replace("\n", " ")[:120]
                report_status("proxy_ok", f"Proxy check succeeded: {ip_text}")
            except Exception as proxy_err:
                report_status("proxy_warn", f"Proxy check timed out ({type(proxy_err).__name__}), continuing anyway...")

        # Step 2: Open Premium Bandai US & accept cookies
        report_status("landing", "Step 2/7: Navigating to https://p-bandai.com/us ...")
        try:
            page.goto("https://p-bandai.com/us", wait_until="domcontentloaded", timeout=45000)
        except Exception as nav_err:
            lowered = f"{type(nav_err).__name__}: {nav_err}".lower()
            if proxy_config is not None and "closed" not in lowered:
                raise RuntimeError(
                    f"Proxy initial site load failed ({proxy_label}): {type(nav_err).__name__}: {nav_err}"
                ) from nav_err
            raise
        time.sleep(random.uniform(1.8, 3.0))
        try:
            cookie_btn = page.locator("#onetrust-accept-btn-handler").filter(visible=True)
            if cookie_btn.count() > 0:
                human_move_and_click(page, cookie_btn.first)
                time.sleep(random.uniform(0.6, 1.2))
        except Exception:
            pass
        handle_pbandai_challenge(page, window_ctrl=window_ctrl, stage_label="Step 2/7 (Landing)")
        human_scroll(page, (1, 2))

        # Step 3: Sign In -> SIGN UP NOW -> OVER THE AGE OF 18
        report_status("account_nav", "Step 3/7: Navigating to Member Registration...")
        sign_in_link = page.locator('a:has-text("Sign In"), a[href*="/us/login"]').filter(visible=True)
        if sign_in_link.count() > 0:
            human_move_and_click(page, sign_in_link.first)
            page.wait_for_load_state("domcontentloaded", timeout=30000)
            time.sleep(random.uniform(1.2, 2.2))
        else:
            page.goto("https://p-bandai.com/us/login", wait_until="domcontentloaded", timeout=35000)
            time.sleep(random.uniform(1.2, 2.0))

        signup_link = page.locator('a:has-text("SIGN UP NOW"), a[href*="/us/register"]').filter(visible=True)
        if signup_link.count() > 0:
            human_move_and_click(page, signup_link.first)
            page.wait_for_load_state("domcontentloaded", timeout=30000)
            time.sleep(random.uniform(1.2, 2.0))
        else:
            page.goto("https://p-bandai.com/us/register", wait_until="domcontentloaded", timeout=35000)
            time.sleep(random.uniform(1.2, 2.0))

        age_btn = page.locator('button:has-text("OVER THE AGE OF 18")').filter(visible=True)
        if age_btn.count() > 0:
            human_move_and_click(page, age_btn.first)
            time.sleep(random.uniform(1.0, 1.8))

        # Step 4: Enter email -> 6-digit Email OTP
        report_status("email", f"Step 4/7: Entering email ({email})...")
        email_input = page.locator("#input_mail0").filter(visible=True).first
        email_input.wait_for(state="visible", timeout=25000)
        type_and_verify(page, email_input, email, "Email")
        time.sleep(random.uniform(0.4, 0.85))

        otp_since_ms = int(time.time() * 1000) - 5000
        submit_email_btn = page.locator('form button:has-text("SUBMIT"), button:has-text("SUBMIT")').filter(visible=True).first
        human_move_and_click(page, submit_email_btn)
        page.wait_for_load_state("domcontentloaded", timeout=30000)
        time.sleep(random.uniform(1.5, 2.5))

        report_status("otp_wait", "Step 4/7: Waiting for 6-digit Premium Bandai email authentication code...")
        cert_input = page.locator("#certification_code").filter(visible=True).first
        cert_input.wait_for(state="visible", timeout=25000)

        email_code = retrieve_email_otp(browser_context, page, otp_endpoint, imap_config, email, email_password, otp_since_ms)
        if not email_code:
            if window_ctrl is not None:
                window_ctrl.reveal(force=True)
            report_status("otp_manual", "Could not auto-fetch email code — enter the 6-digit code in Firefox...")
            manual_deadline = time.monotonic() + 180
            while time.monotonic() < manual_deadline:
                if page.is_closed():
                    raise RuntimeError("Browser window was closed while waiting for email code.")
                if "/register/memberregistration" in (page.url or "").lower():
                    break
                page.wait_for_timeout(500)
        else:
            report_status("otp_enter", "Step 4/7: Submitting 6-digit email code...")
            type_and_verify(page, cert_input, email_code, "Email verification code")
            time.sleep(random.uniform(0.4, 0.8))
            otp_submit = page.locator('form button:has-text("SUBMIT"), button:has-text("SUBMIT")').filter(visible=True).first
            human_move_and_click(page, otp_submit)
            page.wait_for_load_state("domcontentloaded", timeout=30000)
            time.sleep(random.uniform(1.5, 2.5))

        # Wait for member registration page BEFORE requesting any SMS number!
        handle_pbandai_challenge(page, window_ctrl=window_ctrl, stage_label="Step 4/7 (Registration form)")
        page.locator("#First_name").filter(visible=True).first.wait_for(state="visible", timeout=25000)

        # Step 5 & 6: Registration Page + SMS Verification (max 2 phone number attempts)
        verified_phone = ""
        verified_order_id = ""
        active_order_id = ""

        try:
            for phone_attempt in (1, 2):
                report_status(
                    "sms_request",
                    f"Step 5/7: Requesting US number from {sms_label} (number attempt {phone_attempt}/2)...",
                )
                order_id, phone_number = request_sms_number(sms_endpoint)
                active_order_id = order_id
                report_status("sms_number", f"Step 5/7: Got US number ***-***-{phone_number[-4:]} (attempt {phone_attempt}/2). Filling registration form...")

                fill_registration_form(
                    page=page,
                    first_name=first_name,
                    last_name=last_name,
                    state_name=chosen_state,
                    birth_month=birth_month,
                    birth_day=birth_day,
                    birth_year=birth_year,
                    gender_index=chosen_gender,
                    pbandai_password=pbandai_password,
                    phone_number=phone_number,
                    is_retry=(phone_attempt > 1),
                )

                confirm_btn = page.locator('form button:has-text("CONFIRM"), button:has-text("CONFIRM")').filter(visible=True).first
                human_move_and_click(page, confirm_btn)

                # Wait up to 14s to see if we advance to /us/sms/auth
                reached_sms_page = False
                confirm_deadline = time.monotonic() + 14.0
                while time.monotonic() < confirm_deadline:
                    if page.is_closed():
                        raise RuntimeError("Browser window was closed during registration submit.")
                    if "/sms/auth" in (page.url or "").lower():
                        reached_sms_page = True
                        break
                    page.wait_for_timeout(450)

                if not reached_sms_page:
                    err_hint = ""
                    try:
                        err_loc = page.locator('[role="alert"], .error, .is-error, [class*="error" i]').filter(visible=True)
                        if err_loc.count() > 0:
                            err_hint = (err_loc.first.inner_text() or "").strip().replace("\n", " ")[:140]
                    except Exception:
                        pass
                    cancel_sms_order(sms_endpoint, order_id)
                    active_order_id = ""
                    suffix = f" ({err_hint})" if err_hint else ""
                    if phone_attempt == 1:
                        report_status(
                            "sms_number_rejected",
                            f"Step 5/7: First phone number was rejected on registration{suffix} — cancelled & requesting a 2nd number...",
                        )
                        time.sleep(random.uniform(1.0, 2.0))
                        continue
                    raise RuntimeError(f"2nd phone number was also rejected on Premium Bandai registration{suffix} — restarting task.")

                # We are now on /us/sms/auth! Poll for the 6-digit SMS verification code
                report_status("sms_wait", f"Step 6/7: Waiting for SMS code on ***-***-{phone_number[-4:]} (attempt {phone_attempt}/2)...")
                sms_input = page.locator("#certification_code").filter(visible=True).first
                sms_input.wait_for(state="visible", timeout=20000)

                sms_code = poll_sms_code(sms_endpoint, order_id, page, timeout_sec=120)
                if not sms_code:
                    cancel_sms_order(sms_endpoint, order_id)
                    active_order_id = ""
                    if phone_attempt == 1:
                        report_status(
                            "sms_timeout_retry",
                            "Step 6/7: No SMS code received for 1st number — cancelling, returning to registration page & trying a 2nd number...",
                        )
                        return_btn = page.locator(
                            'button[aria-label*="RETURN TO REGISTRATION PAGE" i], button:has-text("RETURN TO REGISTRATION PAGE")'
                        ).filter(visible=True)
                        if return_btn.count() > 0:
                            human_move_and_click(page, return_btn.first)
                            time.sleep(random.uniform(0.8, 1.5))
                            modal_confirm = page.locator('a:has-text("CANCEL"), button:has-text("CANCEL")').filter(visible=True)
                            if modal_confirm.count() > 0:
                                human_move_and_click(page, modal_confirm.first)
                                time.sleep(random.uniform(1.2, 2.2))
                        # Verify we landed back on /register/memberregistration
                        back_deadline = time.monotonic() + 15.0
                        while time.monotonic() < back_deadline:
                            if "/register/memberregistration" in (page.url or "").lower() and page.locator("#Phone_Number").filter(visible=True).count() > 0:
                                break
                            page.wait_for_timeout(400)
                        if "/register/memberregistration" not in (page.url or "").lower():
                            raise RuntimeError("Could not return to registration page after SMS timeout.")
                        continue
                    raise RuntimeError("No SMS code received on 2nd phone number — stopping task to try again.")

                # Enter SMS code & submit
                report_status("sms_enter", "Step 6/7: Received SMS code! Submitting verification...")
                type_and_verify(page, sms_input, sms_code, "SMS verification code")
                time.sleep(random.uniform(0.35, 0.75))
                sms_submit = page.locator('form button:has-text("SUBMIT"), button:has-text("SUBMIT")').filter(visible=True).first
                human_move_and_click(page, sms_submit)

                # Wait for /us/register/confirm
                confirm_page_deadline = time.monotonic() + 20.0
                reached_confirm = False
                while time.monotonic() < confirm_page_deadline:
                    if page.is_closed():
                        raise RuntimeError("Browser window was closed during SMS submission.")
                    if "/register/confirm" in (page.url or "").lower() or "/register/complete" in (page.url or "").lower():
                        reached_confirm = True
                        break
                    page.wait_for_timeout(450)

                if not reached_confirm:
                    cancel_sms_order(sms_endpoint, order_id)
                    active_order_id = ""
                    raise RuntimeError("SMS code was not accepted by Premium Bandai.")

                verified_phone = phone_number
                verified_order_id = order_id
                active_order_id = ""
                finish_sms_order(sms_endpoint, verified_order_id)
                break
        finally:
            if active_order_id:
                cancel_sms_order(sms_endpoint, active_order_id)

        if not verified_phone:
            raise RuntimeError("Failed to complete SMS verification for Premium Bandai.")

        # Step 7: Final Confirmation (/us/register/confirm) -> Complete (/us/register/complete) -> Home
        if "/register/confirm" in (page.url or "").lower():
            report_status("confirm_final", "Step 7/7: Submitting final registration confirmation...")
            time.sleep(random.uniform(0.8, 1.5))
            final_submit = page.locator('a:has-text("SUBMIT"), button:has-text("SUBMIT")').filter(visible=True).first
            final_submit.wait_for(state="visible", timeout=20000)
            human_move_and_click(page, final_submit)
            page.wait_for_load_state("domcontentloaded", timeout=30000)
            time.sleep(random.uniform(1.5, 2.5))
            # The account now exists. Publish the generated password + phone immediately so a
            # slow/blocked redirect can never cost a successfully created account.
            report_credentials(password=pbandai_password, phone=verified_phone)

        complete_deadline = time.monotonic() + 20.0
        while time.monotonic() < complete_deadline:
            cur = (page.url or "").lower()
            if "/register/complete" in cur or cur.rstrip("/") == "https://p-bandai.com/us":
                break
            page.wait_for_timeout(400)

        return_home = page.locator('a:has-text("RETURN TO HOME PAGE")').filter(visible=True)
        if return_home.count() > 0:
            human_move_and_click(page, return_home.first)
            page.wait_for_load_state("domcontentloaded", timeout=25000)
            time.sleep(random.uniform(1.2, 2.0))

        # Emit final verified credentials so Habibi Cart saves the generated password + working phone!
        report_credentials(password=pbandai_password, phone=verified_phone)
        report_status("account_created", f"Premium Bandai account created for {email} (phone: ***-***-{verified_phone[-4:]})!")

        if warmup_enabled:
            report_status("warmup", "Running brief post-signup Premium Bandai warmup...")
            human_scroll(page, (1, 2))

        report_status("completed", f"Premium Bandai account setup completed for {email}!")
        time.sleep(2.0)
        return True

    def run_with_standard_playwright():
        if sync_playwright is None:
            raise RuntimeError("Neither invisible-playwright nor playwright is installed in this Python environment.")
        report_status("browser_launch", "Launching Firefox browser for Premium Bandai signup...")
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
                        capture_failure_artifacts(context, "pbandai", task_id=task_id)
                        raise
                finally:
                    browser.close()
        finally:
            if window_ctrl is not None and not use_win_park:
                window_ctrl.stop()

    if HAS_INVISIBLE:
        report_status("browser_launch", "Launching browser for Premium Bandai signup...")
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
                    capture_failure_artifacts(ctx, "pbandai", task_id=task_id)
                    raise
            finally:
                ctx_mgr.__exit__(None, None, None)
        finally:
            if window_ctrl is not None:
                window_ctrl.stop()
    else:
        run_with_standard_playwright()


def main():
    parser = argparse.ArgumentParser(description="Premium Bandai signup task worker")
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
        run_pbandai_signup(config)
    except Exception as exc:
        print(
            "RESULT: " + json.dumps({"ok": False, "code": classify_failure(exc), "message": f"{type(exc).__name__}: {exc}"}),
            flush=True,
        )
        report_status("failed", f"{type(exc).__name__}: {exc}")
        sys.exit(1)


if __name__ == "__main__":
    main()
