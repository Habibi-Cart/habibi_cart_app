#!/usr/bin/env python3
"""
Target.com account creation worker using invisible_playwright / playwright.
Follows the recorded Target signup + Target Circle + warmup flow, with real-desktop
hidden window parking, Show Browser support, and automatic Outlook verification code retrieval.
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
from urllib.parse import quote, urlsplit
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

try:
    from camoucat import Camoucat
    HAS_CAMOUCAT = True
except Exception:
    Camoucat = None
    HAS_CAMOUCAT = False

try:
    from patchright.sync_api import sync_playwright as patchright_sync_playwright
    HAS_PATCHRIGHT = True
except Exception:
    patchright_sync_playwright = None
    HAS_PATCHRIGHT = False

try:
    from camoucore.geolocation import get_geolocation as _camoucore_get_geolocation
except Exception:
    _camoucore_get_geolocation = None


FP_CHROMIUM_PIN_VERSION = "148.0.7778.215"
FP_CHROMIUM_BASE_ARGS = (
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-timer-throttling",
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding",
    "--disable-non-proxied-udp",
    "--window-size=1920,1080",
    "--fingerprint-brand=Chrome",
    "--lang=en-US",
    "--accept-lang=en-US,en",
)
FP_CHROMIUM_PERMISSIVE_COOKIE_ARGS = (
    "--disable-features=TrackingProtection3pcd,ThirdPartyStoragePartitioning",
)


def normalize_browser_type(raw) -> str:
    return "fpchromium" if str(raw or "").strip().lower() == "fpchromium" else "camoucat"


def browser_type_display(browser_type: str) -> str:
    return (
        "Fingerprint-Chromium (Chrome)"
        if normalize_browser_type(browser_type) == "fpchromium"
        else "Camoucat (Firefox)"
    )


def host_os_for_camoucat() -> str:
    if sys.platform == "darwin":
        return "macos"
    if sys.platform.startswith("linux"):
        return "linux"
    return "windows"


def resolve_fpchromium_executable(explicit_path=None) -> str:
    if explicit_path and Path(str(explicit_path)).is_file():
        return str(Path(str(explicit_path)).resolve())
    home = Path.home()
    if sys.platform == "win32":
        local_app = Path(os.environ.get("LOCALAPPDATA") or (home / "AppData" / "Local"))
        root = local_app / "Build-A-Habibi" / "fingerprint-chromium" / FP_CHROMIUM_PIN_VERSION
        candidates = [
            root / f"ungoogled-chromium_{FP_CHROMIUM_PIN_VERSION}-1.1_windows_x64" / "chrome.exe",
            root / "chrome.exe",
        ]
        for cand in candidates:
            if cand.is_file():
                return str(cand)
        if root.is_dir():
            for found in root.rglob("chrome.exe"):
                return str(found)
    elif sys.platform == "darwin":
        root = home / "Library" / "Application Support" / "Build-A-Habibi" / "fingerprint-chromium" / FP_CHROMIUM_PIN_VERSION
        cand = root / "Chromium.app" / "Contents" / "MacOS" / "Chromium"
        if cand.is_file():
            return str(cand)
        if root.is_dir():
            for found in root.glob("*.app/Contents/MacOS/Chromium"):
                if found.is_file():
                    return str(found)
    else:
        root = home / ".local" / "share" / "Build-A-Habibi" / "fingerprint-chromium" / FP_CHROMIUM_PIN_VERSION
        cand = root / f"ungoogled-chromium-{FP_CHROMIUM_PIN_VERSION}-1-x86_64_linux" / "chrome"
        if cand.is_file():
            return str(cand)
    raise RuntimeError("Fingerprint-Chromium binary is not installed on this computer.")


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


# ── Per-try escalation ("the ladder") ───────────────────────────────────────────
# Every try is already a different person: a fresh exit IP, a fresh browser profile and a fresh
# fingerprint. What used to be identical between tries was the browser *configuration* — and that
# is exactly what a fraud gateway scores, which is why try 2 and 3 used to reproduce try 1.
# Each try now escalates one setting, so a retry is a different experiment rather than a repeat
# of the answer that already failed.
#
#   Try 1: today's profile, unchanged.
#   Try 2: + third-party cookies fully allowed. The stealth launcher forces
#          `network.cookie.cookieBehavior = 5` (Firefox Total Cookie Protection), which partitions
#          gsp.target.com's session cookies and the PerimeterX device cookie — both of which show
#          up as "_ERR_AUTH_DENIED" on the auth endpoints.
#   Try 3: + browse a search result and add it to the cart BEFORE signing in, so the scored auth
#          call is not the session's very first request.
#
# The window stays hidden on every rung; only the user's "Show Browser" reveals it.
PERMISSIVE_COOKIE_PREFS = {
    "network.cookie.cookieBehavior": 0,
    "network.cookie.lifetimePolicy": 0,
    "dom.storage.enabled": True,
    "privacy.trackingprotection.enabled": False,
    "privacy.trackingprotection.pbmode.enabled": False,
    "privacy.partition.network_state": False,
    "privacy.storagePrincipal.enabled": False,
}
RUNG_PREF_NOTE = "cookieBehavior=0, tracking protection off, no storage partitioning"


def rung_for_attempt(attempt) -> dict:
    """Map a 1-based try number onto the escalation rung it runs."""
    try:
        number = max(1, int(attempt))
    except (TypeError, ValueError):
        number = 1
    if number <= 1:
        return {"rung": 1, "label": "standard profile (unchanged)", "prefs": {}, "warm_browse": False, "note": ""}
    if number == 2:
        return {
            "rung": 2,
            "label": "cookies fully allowed",
            "prefs": dict(PERMISSIVE_COOKIE_PREFS),
            "warm_browse": False,
            "note": RUNG_PREF_NOTE,
        }
    return {
        "rung": 3,
        "label": "cookies fully allowed + browse before sign-in",
        "prefs": dict(PERMISSIVE_COOKIE_PREFS),
        "warm_browse": True,
        "note": RUNG_PREF_NOTE + ", warm-up browsing",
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
            f'tell application "System Events"\n'
            f'  repeat with p in (every application process whose unix id is in {{{pid_list}}})\n'
            + (
                f'    set visible of p to true\n'
                f'    set frontmost of p to true\n'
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


def _proxy_url_with_credentials(proxy_config):
    server = str((proxy_config or {}).get("server") or "").strip()
    if not server:
        return None
    parts = urlsplit(server if "://" in server else f"http://{server}")
    if not parts.netloc:
        return None
    username = (proxy_config or {}).get("username")
    if not username:
        return f"{parts.scheme}://{parts.netloc}"
    password = (proxy_config or {}).get("password") or ""
    return f"{parts.scheme}://{quote(str(username), safe='')}:{quote(str(password), safe='')}@{parts.netloc}"


def _check_proxy_endpoint(proxy_config, timeout=12):
    try:
        proxy_url = _proxy_url_with_credentials(proxy_config)
        if not proxy_url:
            return None
        opener = urllib.request.build_opener(
            urllib.request.ProxyHandler({"http": proxy_url, "https": proxy_url})
        )
        with opener.open("https://api.ipify.org?format=json", timeout=timeout) as response:
            payload = json.loads(response.read(4096).decode("utf-8", "replace"))
        ip = str(payload.get("ip") or "").strip()
        return ip or None
    except Exception:
        return None


def _resolve_fpchromium_geo(proxy_config):
    if not proxy_config:
        return None, _detect_local_iana_timezone()
    exit_ip = _check_proxy_endpoint(proxy_config)
    if not exit_ip:
        raise RuntimeError(
            f"Target proxy launch failed for {proxy_config['server']}: could not reach exit IP through proxy"
        )
    tz = None
    if _camoucore_get_geolocation is not None:
        try:
            geo = _camoucore_get_geolocation(exit_ip)
            tz = getattr(geo, "timezone", None)
        except Exception:
            tz = None
    return exit_ip, (str(tz).strip() if tz else "America/New_York")


def _enter_fpchromium(proxy_config, pw_headless, fp_exe_path=None, permissive_cookies=False):
    """Launch Fingerprint-Chromium (C++-patched Chrome 148) with a unique per-run hardware seed."""
    exe_path = resolve_fpchromium_executable(fp_exe_path)
    launcher_fn = patchright_sync_playwright if HAS_PATCHRIGHT else sync_playwright
    if launcher_fn is None:
        raise RuntimeError("Neither patchright nor playwright is installed in the Python runtime.")
    exit_ip, resolved_tz = _resolve_fpchromium_geo(proxy_config)
    fp_seed = random.randint(100_000, 2_147_483_647)
    args = list(FP_CHROMIUM_BASE_ARGS) + [
        f"--fingerprint={fp_seed}",
        f"--fingerprint-platform={host_os_for_camoucat()}",
        f"--timezone={resolved_tz}",
    ]
    if permissive_cookies:
        args.extend(FP_CHROMIUM_PERMISSIVE_COOKIE_ARGS)
    pw = launcher_fn().start()
    try:
        browser = pw.chromium.launch(
            executable_path=exe_path,
            headless=bool(pw_headless),
            proxy=proxy_config or None,
            args=args,
        )
    except Exception:
        try:
            pw.stop()
        except Exception:
            pass
        raise
    report_status(
        "session_geo",
        f"Fingerprint-Chromium PC seed {fp_seed} | resolved egress IP {exit_ip or 'direct'} | timezone {resolved_tz} | locale en-US",
    )
    return pw, browser, resolved_tz


def _enter_camoucat(proxy_config, pw_headless, extra_prefs=None):
    """Launch Camoucat (patched Firefox + fpgen fingerprint) with Target's per-try prefs."""
    prefs = dict(BROWSER_EXTRA_PREFS)
    if extra_prefs:
        prefs.update(extra_prefs)
    kwargs = {
        "os": host_os_for_camoucat(),
        "locale": "en-US",
        "geoip": True,
        "humanize": False,
        "window": (1920, 1080),
        "firefox_user_prefs": prefs,
        "proxy": proxy_config or None,
        "headless": bool(pw_headless),
    }
    ctx_mgr = Camoucat(**kwargs)
    try:
        return ctx_mgr, ctx_mgr.__enter__()
    except Exception as first_err:
        if proxy_config is None:
            kwargs["geoip"] = False
            ctx_mgr2 = Camoucat(**kwargs)
            try:
                return ctx_mgr2, ctx_mgr2.__enter__()
            except Exception:
                raise first_err
        raise


def _enter_invisible(proxy_config, pw_headless, extra_prefs=None):
    # The launcher applies an extra_prefs overlay last, so a rung's cookie/privacy overrides beat
    # the profile defaults it derived from the fingerprint seed.
    prefs = dict(BROWSER_EXTRA_PREFS)
    if extra_prefs:
        prefs.update(extra_prefs)
    kwargs = {
        "proxy": proxy_config,
        "headless": pw_headless,
        "locale": "en-US",
        "extra_prefs": prefs,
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


def report_session_egress(ctx_mgr):
    """
    Log the exit IP / timezone / locale the humanised launcher resolved for this attempt.

    Diagnostic only: it attributes a run to a real egress instead of guessing from the proxy
    string, so a pool that silently resolves to a non-US exit is visible in the log.
    """
    try:
        egress = getattr(ctx_mgr, "_webrtc_egress_ip", None)
        tz = getattr(ctx_mgr, "_timezone", None)
        loc = getattr(ctx_mgr, "_locale", None)
    except Exception:
        return
    if not any((egress, tz, loc)):
        return
    report_status(
        "session_geo",
        f"Resolved session egress IP {egress or 'unknown'} | timezone {tz or 'unknown'} | locale {loc or 'unknown'}",
    )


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
    r"429\s+too\s+many\s+requests|"
    r"too many (?:requests|attempts)|"
    r"sorry for the wait|"
    r"busier than we expected|"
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

        # Only treat generic auth banners as a soft block while an auth form is on screen:
        # promo, cart and toast alerts also say "something went wrong" and used to kill healthy runs.
        cur_url = (page.url or "").lower()
        auth_context = (
            "/login" in cur_url
            or "login.target.com" in cur_url
            or "gsp.target.com" in cur_url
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

        # 2. Visible page-level soft-block / rate-limit / waiting-room text
        inline_err = page.evaluate("""(authContext) => {
            const title = (document.title || '').trim();
            if (/access denied|too many requests|429/i.test(title)) return title;
            const alwaysRe = /access denied|429\\s+too\\s+many\\s+requests|too many (?:requests|attempts)|sorry for the wait|busier than we expected/i;
            const authRe = /something went wrong|unable to (?:process|create|complete|sign)|can(?:'t|not) create your account|having trouble (?:signing|creating|processing)|temporarily unavailable|try again later/i;
            const nodes = Array.from(document.querySelectorAll('h1, h2, h3, p, div, span'));
            for (const el of nodes) {
                if (el.offsetParent === null && !el.getClientRects().length) continue;
                if (el.children.length > 3) continue;
                const t = (el.innerText || '').trim();
                if (!t || t.length > 260) continue;
                if (alwaysRe.test(t) || (authContext && authRe.test(t))) return t.replace(/\\s+/g, ' ');
            }
            const bodyText = (document.body?.innerText || '').trim();
            if (bodyText && bodyText.length < 800 && alwaysRe.test(bodyText)) {
                return bodyText.replace(/\\s+/g, ' ');
            }
            return null;
        }""", auth_context)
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


AUTH_HOST_HINTS = ("gsp.target.com", "login.target.com")
AUTH_PATH_HINTS = (
    "/login",
    "auth_codes",
    "authentications",
    "auth-service",
    "user_session",
    "create_session",
    "/oauth",
)
# Statuses that are a hard block even with an empty body: the gsp 429/503 pages render as a
# browser error document, so there is nothing for the DOM soft-block scan to read.
AUTH_HARD_BLOCK_STATUSES = frozenset({429, 503})
# Statuses that only count as a block when the body carries an error message (401/404/409 are
# normal traffic on the auth hosts and must never fail an attempt on their own).
AUTH_BODY_ERROR_STATUSES = frozenset({400, 403, 500, 502, 504})
AUTH_BODY_ERROR_RE = re.compile(
    r'"(?:error|errorCode|error_code|message|detail|reason)"\s*:\s*"[^"]{0,160}', re.I
)
# Normal auth traffic that merely *looks* like an error: a brand-new email legitimately gets
# "Account not found" from the pre-auth check, and that must never fail a healthy step.
AUTH_BENIGN_ERROR_RE = re.compile(
    r"_ERR_USER_DOES_NOT_EXIST|account not found|does not exist|"
    r"_ERR_(?:NO_SUCH_USER|USER_NOT_FOUND|USERNAME_NOT_FOUND)",
    re.I,
)
# Target's fraud gateway refusing the session outright (not a rate limit, not a proxy fault).
AUTH_DENIED_RE = re.compile(r"_ERR_AUTH_DENIED|_ERR_ACCESS_DENIED|error code t\d{6,}", re.I)
# A deny on these endpoints is the real gate: the SPA shows "Something went wrong" and no retry
# will help. `passwordless_preauthentications` is deliberately absent — a run was observed where
# that call denied once and the SPA re-requested it successfully a few seconds later.
AUTH_WRITE_PATH_HINTS = ("v2/accounts", "v1/accounts", "username_validations")
# Denies on these paths are frequently transient (the SPA retries internally), so they only count
# as a block once the same step has been denied twice.
AUTH_RETRYABLE_PATH_HINTS = ("passwordless_preauthentications", "session_validations", "user_session")


class TargetAuthWatch:
    """
    Remembers auth-host HTTP outcomes so a 429/503, or a 2xx that still carries an error body,
    fails the step in about a second instead of burning a 30-35s transition timeout as
    "unknown". Firefox renders those responses as an internal error page with an empty
    innerText, so the DOM scan cannot see them; the response hook can.
    """

    def __init__(self, clock=time.monotonic, max_events: int = 40):
        self._clock = clock
        self._max_events = max(1, int(max_events))
        self._events = []
        self._consumed = 0

    @staticmethod
    def should_track(url: str) -> bool:
        low = (url or "").lower()
        if not low:
            return False
        if any(host in low for host in AUTH_HOST_HINTS):
            return True
        return any(hint in low for hint in AUTH_PATH_HINTS)

    @staticmethod
    def _has_error_body(body: str) -> bool:
        return bool(body) and bool(AUTH_BODY_ERROR_RE.search(body))

    def note(
        self,
        *,
        status,
        url: str,
        method: str = "",
        body: str = "",
        content_type: str = "",
        body_error: str = "",
    ):
        # Self-guarding: a stray analytics/promo response can never poison a real step.
        if not self.should_track(url):
            return None
        event = {
            "status": int(status or 0),
            "url": url or "",
            "method": method or "",
            "body": (body or "").strip()[:240],
            "content_type": content_type or "",
            "body_error": body_error or "",
            "at": self._clock(),
        }
        self._events.append(event)
        if len(self._events) > self._max_events:
            dropped = len(self._events) - self._max_events
            self._events = self._events[dropped:]
            self._consumed = max(0, self._consumed - dropped)
        return event

    @staticmethod
    def _describe(event: dict) -> str:
        path = (event["url"] or "").split("?")[0]
        if event["body"]:
            detail = event["body"]
        elif event["body_error"]:
            detail = f"<body unavailable: {event['body_error']}>"
        else:
            detail = "<empty body>"
        return f"HTTP {event['status']} {path}: {detail}"

    @staticmethod
    def _looks_like_json(body: str) -> bool:
        return body.lstrip()[:1] in ("{", "[")

    def _deny_strength(self, event: dict):
        """'write' when a gateway denial can never recover, 'retryable' when the SPA retries it."""
        if not AUTH_DENIED_RE.search(event["body"] or ""):
            return None
        path = (event["url"] or "").lower()
        if any(hint in path for hint in AUTH_WRITE_PATH_HINTS):
            return "write"
        if any(hint in path for hint in AUTH_RETRYABLE_PATH_HINTS):
            return "retryable"
        # An explicit denial on an unknown endpoint is treated as final.
        return "write"

    def _is_blocking(self, event: dict) -> bool:
        status = event["status"]
        if status in AUTH_HARD_BLOCK_STATUSES:
            return True
        body = event["body"] or ""
        # "Account not found" is the expected pre-auth answer for a brand-new email.
        if AUTH_BENIGN_ERROR_RE.search(body):
            return False
        # Explicit denials are judged by endpoint in blocking(), not here.
        if AUTH_DENIED_RE.search(body):
            return False
        has_error_body = self._has_error_body(body)
        if status in AUTH_BODY_ERROR_STATUSES:
            return has_error_body
        # A 2xx auth response that still carries {"error": ...} is how Target surfaces
        # "Something went wrong on our end" without failing the request itself. The JSON check
        # keeps an HTML login document (which can embed an "error" key in its state blob) out.
        return status < 400 and has_error_body and self._looks_like_json(event["body"])

    def blocking(self, since: float, grace_sec: float = 0.0):
        """Describe an unconsumed blocking response recorded after `since`, else None."""
        cutoff = float(since) + max(0.0, float(grace_sec))
        retryable_denials = 0
        for index in range(self._consumed, len(self._events)):
            event = self._events[index]
            if event["at"] < cutoff:
                continue
            strength = self._deny_strength(event)
            if strength == "write":
                return self._describe(event)
            if strength == "retryable":
                # The SPA re-requests these itself; only a repeat means it really is stuck.
                retryable_denials += 1
                if retryable_denials >= 2:
                    return self._describe(event)
                continue
            if self._is_blocking(event):
                return self._describe(event)
        return None

    def consume(self) -> None:
        """Mark every recorded response as handled so it can only fail one step."""
        self._consumed = len(self._events)

    def summary(self) -> str:
        """One-line description of the most recent auth response (for diagnostics)."""
        if not self._events:
            return "no auth responses recorded"
        return self._describe(self._events[-1])

    def counts(self) -> dict:
        """Status histogram, e.g. {'429': 2, '200': 5}, used in the failure metadata dump."""
        histogram = {}
        for event in self._events:
            key = str(event["status"])
            histogram[key] = histogram.get(key, 0) + 1
        return histogram


def is_target_login_surface(page) -> bool:
    """True only when the browser is actually on Target's sign-in form."""
    try:
        url = (page.url or "").lower()
    except Exception:
        url = ""
    if "/login" in url or "login.target.com" in url:
        return True
    # NOTE: gsp.target.com is deliberately absent. A 429/error document served from the auth
    # host is not a login form, and treating it as one is what made the worker wait 35s on a
    # dead page instead of re-opening Account -> Sign in.
    try:
        return page.locator("#username").filter(visible=True).count() > 0
    except Exception:
        return False


def is_bare_target_homepage(page) -> bool:
    """True for https://www.target.com/ (or the bare host) — the shape of a redirect bounce."""
    try:
        low = (page.url or "").lower()
    except Exception:
        return False
    if "target.com" not in low or "/login" in low:
        return False
    if "gsp.target.com" in low or "login.target.com" in low:
        return False
    path = low.split("target.com", 1)[1].split("?", 1)[0].strip()
    return path in ("", "/")


def target_signed_in_evidence(page, first_name: str = "") -> dict:
    """
    Look for positive proof that an account is really signed in.

    Returns {"signed_in": bool, "evidence": str}; the evidence string is always logged, so a
    wrong assumption shows up in the log instead of silently flipping successes to failures.
    """
    link_text = ""
    account_link_visible = 0
    sign_in_visible = 0
    try:
        account_link = page.locator('[data-test="@web/AccountLink"]').filter(visible=True)
        account_link_visible = account_link.count()
        if account_link_visible:
            try:
                link_text = (account_link.first.inner_text(timeout=800) or "").strip()
            except Exception:
                link_text = ""
    except Exception:
        account_link_visible = 0
    try:
        sign_in_visible = page.locator('[data-test="accountNav-signIn"]').filter(visible=True).count()
    except Exception:
        sign_in_visible = 0

    lowered = link_text.lower()
    name_hit = bool(first_name) and first_name.lower() in lowered
    greeting = bool(re.search(r"^\s*(?:hi|hello|hey)\b", lowered)) or "sign out" in lowered
    signed_in = bool(name_hit or greeting)
    evidence = (
        f"url={(getattr(page, 'url', '') or '').split('?')[0]} "
        f"accountLink={link_text!r} visible={account_link_visible} "
        f"signInButton={bool(sign_in_visible)}"
    )
    return {"signed_in": signed_in, "evidence": evidence}


def px_cookie_fingerprint(page) -> str:
    """
    Short, stable fingerprint of the PerimeterX token.

    Comparing this between page load and the failure tells you whether the sensor is actually
    minting fresh tokens (the value rotates) or whether the site is holding a stale one.
    """
    try:
        cookies = page.context.cookies()
    except Exception:
        return "_px3:unavailable"
    for cookie in cookies:
        if cookie.get("name") == "_px3":
            value = str(cookie.get("value") or "")
            return f"_px3:len{len(value)}:{value[:8]}"
    return "_px3:absent"


PX_SENSOR_HOSTS = ("px-cloud.net", "px-cdn.net")
COOKIE_NAME_PREFIXES = ("_px", "auth", "visitor", "tealeaf", "sapphire", "sap", "3ycz", "ciam")


def px_evidence(page, px_net=None) -> str:
    """
    One-line, comparable evidence for a fraud-gateway denial.

    A `_px3` value alone proves nothing: the login application's sensor can be blocked while a
    token minted by a different PerimeterX application (or by an earlier page load) still sits in
    the jar. What matters is whether the sensor actually loaded for THIS page, whether the auth
    cookies survived, and whether the browser looks automated or parked off-screen.
    """
    px_net = px_net or {}
    parts = []
    try:
        parts.append(px_cookie_fingerprint(page))
    except Exception:
        parts.append("_px3:unavailable")
    try:
        names = sorted({str(cookie.get("name")) for cookie in page.context.cookies() if cookie.get("name")})
        kept = [name for name in names if name.lower().startswith(COOKIE_NAME_PREFIXES)]
        parts.append("cookies=" + (",".join(kept) if kept else "none"))
    except Exception:
        parts.append("cookies=unavailable")
    requests = int(px_net.get("requests") or 0)
    last_status = px_net.get("last_status")
    parts.append(f"px_requests={requests}" + (f"(last {last_status})" if requests and last_status else "(none seen)"))
    try:
        state = page.evaluate(
            """() => {
                let storage = false;
                try {
                    localStorage.setItem('__hb_probe', '1');
                    localStorage.removeItem('__hb_probe');
                    storage = true;
                } catch (e) { storage = false; }
                return {
                    webdriver: navigator.webdriver === true,
                    screenX: window.screenX,
                    screenY: window.screenY,
                    focus: document.hasFocus() === true,
                    cookieEnabled: navigator.cookieEnabled === true,
                    storage
                };
            }"""
        ) or {}
        parts.append(
            f"webdriver={state.get('webdriver')} screen=({state.get('screenX')},{state.get('screenY')}) "
            f"focus={state.get('focus')} cookieEnabled={state.get('cookieEnabled')} storage={state.get('storage')}"
        )
    except Exception:
        pass
    return " | ".join(parts)


def is_useless_console_text(text: str) -> bool:
    """True for console entries that carry no information (Firefox renders some objects as 'object')."""
    lowered = (text or "").strip().lower()
    return not lowered or lowered in ("object", "[object object]", "undefined", "null")


def console_message_text(message) -> str:
    """Firefox reports 'object' for non-string console arguments; resolve the real values."""
    try:
        text = (message.text or "").strip()
    except Exception:
        return ""
    if text and text.lower() != "object":
        return text[:240]
    parts = []
    try:
        for arg in message.args or []:
            try:
                parts.append(str(arg.json_value()))
            except Exception:
                parts.append(str(arg))
    except Exception:
        parts = []
    joined = " ".join(part for part in parts if part).strip()
    return (joined or text)[:240]


def wait_for_target_transition(
    page,
    target_check,
    window_ctrl=None,
    stage_label="Target step",
    timeout_sec: float = 35.0,
    allow_overlays: bool = True,
    soft_block_grace_sec: float = 0.0,
    auth_watch=None,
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

        # The auth hosts answer 429/503 (and sometimes a 2xx with an error body) with a response
        # the DOM cannot show us, so fail on the recorded HTTP outcome instead of waiting out the
        # whole timeout. Checked after the CAPTCHA branch so a solvable challenge still wins.
        if auth_watch is not None and (time.monotonic() - start_time) >= soft_block_grace_sec:
            auth_block = auth_watch.blocking(start_time)
            if auth_block:
                # Name the stage after what actually happened: a gateway denial is not a proxy fault.
                block_stage = "auth_denied" if AUTH_DENIED_RE.search(auth_block) else "proxy_blocked"
                report_status(block_stage, f"{stage_label}: Target returned {auth_block}")
                auth_watch.consume()
                raise RuntimeError(f"Target soft block ({stage_label}): {auth_block}")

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
    if auth_watch is not None:
        auth_block = auth_watch.blocking(start_time)
        if auth_block:
            block_stage = "auth_denied" if AUTH_DENIED_RE.search(auth_block) else "proxy_blocked"
            report_status(block_stage, f"{stage_label}: Target returned {auth_block}")
            auth_watch.consume()
            raise RuntimeError(f"Target soft block ({stage_label}): {auth_block}")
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


def fetch_code_from_imap(
    imap_config,
    minutes_back=10,
    since_ms=0,
    skip=(),
    target_recipient=None,
) -> str | None:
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
        since = (datetime.now(timezone.utc) - timedelta(days=1)).strftime("%d-%b-%Y")
        status, data = mail.search(None, f"(SINCE {since})")
        msg_ids = data[0].split() if (status == "OK" and data and data[0]) else []
        cutoff = datetime.now(timezone.utc) - timedelta(minutes=minutes_back)
        # Never hand back a code that predates the current attempt: on retries that stale
        # code is always rejected and the run fails for no reason.
        requested_cutoff = (
            datetime.fromtimestamp(max(0, since_ms) / 1000.0, tz=timezone.utc) - timedelta(seconds=30)
            if since_ms
            else None
        )
        for msg_id in reversed(msg_ids[-40:]):
            status, msg_data = mail.fetch(msg_id, "(BODY.PEEK[])")
            if status != "OK" or not msg_data or not msg_data[0]:
                continue
            raw_bytes = msg_data[0][1] if isinstance(msg_data[0], tuple) else None
            if not raw_bytes:
                continue
            msg = message_from_bytes(raw_bytes)
            if not message_matches_recipient(msg, target_recipient):
                continue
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
            code = fetch_code_from_imap(imap_config, since_ms=since_ms, skip=skip, target_recipient=email)
            if code:
                return code
        page.wait_for_timeout(4000)
    code = fetch_code_via_outlook_web_tab(browser_context, email, password, timeout_sec=60)
    if code and code not in skip:
        return code
    return None


def sign_in_to_existing_target_account(
    page,
    email,
    password,
    *,
    window_ctrl=None,
    auth_watch=None,
    browser_context=None,
    otp_endpoint=None,
    imap_config=None,
) -> bool:
    """
    Target answered the email step with a password prompt, so an account already exists for this
    address — usually one an earlier attempt created while the create call looked like it failed.

    Signing in with the password this task generated turns that into a completed account instead of
    a failed task, and handles the new-device verification code through the same mailbox we use for
    signup. Returns True only on positive signed-in evidence.
    """
    report_status("existing_signin", f"Signing in to the existing Target account for {email}...")
    code_selector = 'input[placeholder="Enter your code"], input[name*="code" i]'

    def signed_in_now() -> bool:
        try:
            if "/login" in (page.url or "").lower():
                return False
        except Exception:
            return False
        return bool(target_signed_in_evidence(page, "").get("signed_in"))

    try:
        pwd_input = page.locator("#password").filter(visible=True).first
        pwd_input.wait_for(state="visible", timeout=15000)
        type_and_verify(page, pwd_input, password, "Existing account password")
        keep = page.locator("#keepMeSignedIn").filter(visible=True)
        if keep.count() > 0:
            try:
                if not keep.first.is_checked():
                    human_move_and_click(page, keep.first)
                    time.sleep(0.3)
            except Exception:
                pass
        time.sleep(random.uniform(0.4, 0.9))
        submit = page.locator(
            '#login, [data-test="form-submit-button"], button:has-text("Sign in")'
        ).filter(visible=True).first
        human_move_and_click(page, submit)

        state = wait_for_target_transition(
            page,
            lambda: (
                "signed_in" if signed_in_now()
                else "code" if page.locator(code_selector).filter(visible=True).count() > 0
                else "rejected" if page.locator(
                    '[role="alert"], [data-test="auth-alert-message"]'
                ).filter(visible=True).count() > 0
                else None
            ),
            window_ctrl=window_ctrl,
            stage_label="Existing account sign-in",
            timeout_sec=40.0,
            soft_block_grace_sec=1.5,
            auth_watch=auth_watch,
        )

        if state == "code" and browser_context is not None:
            report_status("existing_signin_code", "Target wants a verification code for this sign-in — fetching one...")
            code = retrieve_fresh_target_code(
                browser_context, page, otp_endpoint, imap_config, email, password,
                int(time.time() * 1000) - 5 * 60 * 1000,
            )
            if code:
                code_input = page.locator(code_selector).filter(visible=True).first
                type_and_verify(page, code_input, code, "Sign-in verification code")
                time.sleep(random.uniform(0.4, 0.8))
                human_move_and_click(page, page.locator("#verify").filter(visible=True).first)
                wait_for_target_transition(
                    page,
                    lambda: "signed_in" if signed_in_now() else None,
                    window_ctrl=window_ctrl,
                    stage_label="Existing account sign-in (after code)",
                    timeout_sec=35.0,
                    soft_block_grace_sec=1.5,
                    auth_watch=auth_watch,
                )

        if signed_in_now():
            report_status("existing_signed_in", f"Signed in to the existing Target account for {email}.")
            return True
        report_status(
            "existing_signin_failed",
            f"Target did not sign in with the stored password for {email} (state={state or 'no transition'}).",
        )
        return False
    except Exception as exc:
        report_status(
            "existing_signin_failed",
            f"Existing-account sign-in stopped ({type(exc).__name__}): {exc}",
        )
        return False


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


def warm_browse_before_signin(page, window_ctrl=None) -> None:
    """
    Rung 3: give the session some real history before the scored auth call.

    Best-effort by design — a slow proxy or a changed layout must never fail the try, so every step
    is optional and the flow is returned to the homepage afterwards. Safe while the window is
    hidden: the launch prefs disable occlusion/background-throttling so the page keeps painting.
    """
    started = time.monotonic()
    steps = []
    try:
        if is_target_captcha_present(page):
            handle_target_captcha_if_present(page, window_ctrl=window_ctrl, stage_label="Step 1/8 (Warm-up)")
        dismiss_target_overlays(page)
        human_scroll(page, 0.15, 0.35)

        search_term = random.choice(WARMUP_SEARCH_TERMS)
        search_input = page.locator('[data-test="@web/Search/SearchInput"], input[type="search"]').filter(visible=True).first
        search_input.wait_for(state="visible", timeout=15000)
        type_and_verify(page, search_input, search_term, "Target search")
        time.sleep(random.uniform(0.4, 0.9))
        page.keyboard.press("Enter")
        page.wait_for_load_state("domcontentloaded", timeout=25000)
        time.sleep(random.uniform(1.8, 3.2))
        human_scroll(page, 0.2, 0.45)
        steps.append(f"searched '{search_term}'")

        product_links = page.locator('a[href*="/p/"], a[href*="/-/A-"]').filter(visible=True)
        if product_links.count() > 0:
            pick = random.randint(0, min(product_links.count() - 1, 4))
            human_move_and_click(page, product_links.nth(pick))
            page.wait_for_load_state("domcontentloaded", timeout=25000)
            time.sleep(random.uniform(1.8, 3.0))
            human_scroll(page, 0.15, 0.4)
            steps.append("opened a product")

        add_btn = page.locator(
            '[data-test="shippingButton"], [data-test="addToCartButton"], '
            'button:has-text("Add to cart"), button:has-text("Add for shipping")'
        ).filter(visible=True)
        if add_btn.count() > 0:
            human_move_and_click(page, add_btn.first)
            time.sleep(random.uniform(1.6, 2.6))
            steps.append("added it to the cart")
        dismiss_target_overlays(page)

        # Back to the homepage so the signup flow starts from the same place on every rung.
        page.goto("https://www.target.com/", wait_until="domcontentloaded", timeout=35000)
        time.sleep(random.uniform(1.4, 2.6))
        dismiss_target_overlays(page)
        human_scroll(page, 0.1, 0.25, return_to_top=True)
        report_status(
            "warm_browse",
            f"Warm-up before sign-in: {', '.join(steps) or 'browsed the homepage'} "
            f"({time.monotonic() - started:.0f}s).",
        )
    except Exception as exc:
        report_status(
            "warm_browse_skipped",
            f"Warm-up before sign-in skipped ({type(exc).__name__}: {exc}); continuing to sign in.",
        )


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
    r"net::err_(?:proxy|tunnel|connection_(?:reset|refused|closed|aborted))|proxy|\b429\b|"
    r"soft block|access denied|too many (?:requests|attempts)|"
    r"sorry for the wait|busier than we expected",
    re.IGNORECASE,
)


def capture_failure_artifacts(
    browser_context,
    label="target",
    preferred_page=None,
    extra_note="",
    diagnostics=None,
    task_id=None,
):
    """
    Save a screenshot, page metadata and a DOM dump of the page that failed.

    `preferred_page` must be the flow's own tab: when the Outlook-Web OTP helper opens a second
    tab, `pages[-1]` is that tab and the screenshot showed the wrong window.
    """
    try:
        pages = [p for p in browser_context.pages if not p.is_closed()]
    except Exception:
        return None
    page = None
    if preferred_page is not None:
        try:
            if not preferred_page.is_closed():
                page = preferred_page
        except Exception:
            page = None
    if page is None:
        if not pages:
            return None
        page = pages[-1]
    try:
        DIAG_DIR.mkdir(parents=True, exist_ok=True)
        stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
        token = sanitize_diag_token(task_id)
        path = DIAG_DIR / f"{label}-{stamp}-{token}.png"
        page.screenshot(path=str(path), full_page=False)
        title = ""
        try:
            title = (page.title() or "").strip()
        except Exception:
            title = "<title unavailable>"
        collect_page_metadata(page, DIAG_DIR / f"{label}-{stamp}-{token}.txt", diagnostics)
        dump_page_html(page, DIAG_DIR / f"{label}-{stamp}-{token}.html")
        note = f" | {extra_note}" if extra_note else ""
        report_status("diag", f"{path} | {(page.url or '').split('?')[0]} | {title}{note}")
        return str(path)
    except Exception:
        return None


def collect_page_metadata(page, path, diagnostics=None):
    """Write the small set of browser facts that explains 'hidden mode looked wrong' runs."""
    lines = []
    try:
        lines.append(f"url={page.url}")
    except Exception as exc:
        lines.append(f"url=<{type(exc).__name__}>")
    for name, script in (
        ("title", "() => document.title || ''"),
        ("readyState", "() => document.readyState || ''"),
        ("visibilityState", "() => document.visibilityState || ''"),
        ("webdriver", "() => String(navigator.webdriver)"),
        ("screenXY", "() => `${window.screenX},${window.screenY}`"),
        ("hasFocus", "() => String(document.hasFocus())"),
    ):
        try:
            lines.append(f"{name}={page.evaluate(script)}")
        except Exception as exc:
            lines.append(f"{name}=<{type(exc).__name__}>")
    try:
        lines.append(f"username_visible={page.locator('#username').filter(visible=True).count()}")
        lines.append(f"firstname_visible={page.locator('#firstname').filter(visible=True).count()}")
    except Exception:
        pass
    try:
        cookie_names = sorted({c.get("name", "") for c in page.context.cookies() if c.get("name")})
        lines.append("cookies=" + ", ".join(cookie_names[:40]))
    except Exception as exc:
        lines.append(f"cookies=<{type(exc).__name__}>")
    try:
        px_dom = page.evaluate("""() => {
            const sensor = document.querySelector('#humanSensor');
            return {
                humanSensor: Boolean(sensor),
                humanSensorSrc: sensor ? (sensor.getAttribute('src') || '') : '',
                appId: window._pxAppId || '',
                captchaModal: Boolean(document.querySelector('#px-captcha-modal'))
            };
        }""")
        lines.append("px_dom=" + json.dumps(px_dom))
    except Exception as exc:
        lines.append(f"px_dom=<{type(exc).__name__}>")
    lines.append(f"px_cookie={px_cookie_fingerprint(page)}")
    if diagnostics:
        lines.append(f"login_csp={diagnostics.get('csp_header') or '<not captured>'}")
        blocked = diagnostics.get("csp_blocks") or []
        lines.append("csp_blocked=" + (", ".join(blocked) if blocked else "none"))
    try:
        Path(path).write_text("\n".join(lines) + "\n", encoding="utf-8")
    except Exception:
        pass


def dump_page_html(page, path, limit=512_000):
    """Keep the failing DOM so a soft block can be inspected offline."""
    try:
        html = page.content() or ""
    except Exception as exc:
        try:
            Path(path).write_text(f"<page content unavailable: {type(exc).__name__}>", encoding="utf-8")
        except Exception:
            pass
        return
    try:
        Path(path).write_text(html[:limit], encoding="utf-8")
    except Exception:
        pass


def classify_failure(exc, stage="") -> str:
    text = f"{type(exc).__name__}: {exc} [{stage}]"
    lowered = text.lower()
    if "browser window was closed" in lowered or "browser was closed" in lowered:
        return "closed"
    if re.search(r"already exists|already registered|already in use", lowered):
        return "exists"
    if AUTH_DENIED_RE.search(text):
        # Target's fraud gateway refused this session (_ERR_AUTH_DENIED / "Error Code T…").
        # Rotating the proxy does not help and burns a good IP, so the queue parks the task.
        return "auth_denied"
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
    task_id = config.get("taskId")
    slot_index = max(0, int(config.get("slotIndex") or 0))
    attempt = config.get("attempt", 1)
    max_attempts = config.get("maxAttempts", 3)
    rung = rung_for_attempt(attempt)

    if not email or not password:
        raise ValueError("Target account creation requires both email and password.")

    month_num = int(birthdate.get("month", 6))
    day_num = int(birthdate.get("day", 15))
    mm_dd = f"{month_num:02d}/{day_num:02d}"

    browser_type = normalize_browser_type(config.get("browserType"))
    fp_chromium_exe = config.get("fpChromiumExecutablePath")
    use_window_park = sys.platform in ("win32", "darwin") and (
        HAS_CAMOUCAT or HAS_PATCHRIGHT or HAS_INVISIBLE or sync_playwright is not None
    )
    window_ctrl = (
        BrowserWindowController(hide_initially=hide_browser, show_signal_path=show_signal_path, slot_index=slot_index)
        if use_window_park
        else None
    )

    proxy_config = parse_proxy(proxy_string) if proxy_string else None
    proxy_label = proxy_config["server"] if proxy_config else "Direct (no proxy)"
    report_status(
        "starting",
        f"Starting Target signup for {email} | Browser: {browser_type_display(browser_type)} | Proxy: {proxy_label} | Hidden: {hide_browser}",
    )
    report_status(
        "rung",
        f"Try {attempt}/{max_attempts} — {rung['label']}"
        + (f" | {rung['note']}" if rung["note"] else ""),
    )

    # Created outside execute_flow so the failure handlers can report what the auth host returned
    # and screenshot the flow's own tab even when the flow fails before/while opening it.
    auth_watch = TargetAuthWatch()
    diagnostics = {
        "csp_blocks": [],
        "csp_header": "",
        # PerimeterX sensor traffic for this run: how many requests and how the last one answered.
        # Zero requests means the sensor never ran, which makes any _px3 in the jar untrustworthy.
        "px_net": {"requests": 0, "last_status": 0},
    }
    active_page = {"page": None}

    def failure_note() -> str:
        note = f"last auth: {auth_watch.summary()} | auth statuses: {auth_watch.counts()}"
        if diagnostics["csp_blocks"]:
            note += f" | CSP blocked: {', '.join(diagnostics['csp_blocks'][:3])}"
        page = active_page.get("page")
        if page is not None:
            try:
                if not page.is_closed():
                    note += f" | px evidence: {px_evidence(page, diagnostics['px_net'])}"
            except Exception:
                pass
        return note

    def execute_flow(browser_context):
        page = browser_context.new_page()
        active_page["page"] = page

        logged_events = set()

        def log_once(key, stage, message, limit=12):
            """Log at most `limit` distinct diagnostics per run so a retry storm cannot flood the task log."""
            if key in logged_events or len(logged_events) >= limit:
                return
            logged_events.add(key)
            report_status(stage, message)

        def read_body_text(response):
            """Read a body without letting an unreadable body look like an empty one."""
            try:
                return (response.text() or "")[:240].strip().replace("\n", " ")
            except Exception as exc:
                return f"<body unavailable: {type(exc).__name__}>"

        def on_api_response(response):
            try:
                url = response.url or ""
                try:
                    status = response.status
                except Exception:
                    status = 0
                # The sensor's own traffic is the one signal that proves it ran on THIS page load.
                if any(host in url.lower() for host in PX_SENSOR_HOSTS):
                    diagnostics["px_net"]["requests"] += 1
                    diagnostics["px_net"]["last_status"] = status
                if not TargetAuthWatch.should_track(url):
                    return
                method = ""
                try:
                    method = response.request.method or ""
                except Exception:
                    method = ""
                content_type = ""
                try:
                    content_type = (response.headers or {}).get("content-type", "") or ""
                except Exception:
                    content_type = ""
                # Keep the login document's CSP so a blocked sensor can be traced to the policy
                # the page actually shipped (see the csp_block stage below).
                try:
                    if getattr(response.request, "resource_type", "") == "document":
                        csp = (response.headers or {}).get("content-security-policy", "") or ""
                        if csp:
                            diagnostics["csp_header"] = csp[:600]
                except Exception:
                    pass
                body = read_body_text(response)
                body_error = ""
                if body.startswith("<body unavailable: "):
                    body_error = body[len("<body unavailable: ") : -1]
                    body = ""
                auth_watch.note(
                    status=status,
                    url=url,
                    method=method,
                    body=body,
                    content_type=content_type,
                    body_error=body_error,
                )
                # A 2xx auth response can still carry {"error": ...}; that is how Target reports
                # "Something went wrong on our end" without ever failing the HTTP request.
                looks_like_error = bool(body) and bool(AUTH_BODY_ERROR_RE.search(body))
                if status >= 400 or looks_like_error:
                    path = url.split("?")[0]
                    detail = body or (f"<body unavailable: {body_error}>" if body_error else "<empty body>")
                    log_once(
                        f"{status}|{path}|{detail[:60]}",
                        "api_error",
                        f"Target API [{status}] {method} {path} ({content_type or 'no content-type'}): {detail}",
                    )
            except Exception:
                pass

        def on_request_failed(request):
            try:
                url = request.url or ""
                failure = getattr(request, "failure", "")
                if callable(failure):
                    failure = failure()
                failure = str(failure or "")
                tracks = TargetAuthWatch.should_track(url)
                # SPA route changes cancel in-flight requests; ERR_ABORTED on a content URL is
                # normal browsing, not a failure worth logging.
                if "err_aborted" in failure.lower() and not tracks:
                    return
                if not (tracks or ("target.com" in url.lower() and "net::err_" in failure.lower())):
                    return
                path = url.split("?")[0]
                log_once(
                    f"rf|{path}|{failure[:40]}",
                    "request_failed",
                    f"Request failed: {path} — {failure or 'unknown'}",
                    limit=8,
                )
            except Exception:
                pass

        def on_page_error(exc):
            try:
                log_once(f"pe|{str(exc)[:60]}", "page_error", f"Page error: {str(exc)[:200]}")
            except Exception:
                pass

        def on_console(message):
            try:
                if message.type != "error":
                    return
                text = console_message_text(message)
                if is_useless_console_text(text):
                    return
                if "content-security-policy" in text.lower():
                    match = re.search(r"(https?://[^\s\"')\\]+)", text)
                    blocked = match.group(1) if match else "unknown resource"
                    if blocked not in diagnostics["csp_blocks"]:
                        diagnostics["csp_blocks"].append(blocked)
                    log_once(
                        f"csp|{blocked}",
                        "csp_block",
                        f"CSP blocked {blocked} — the page's own script never ran "
                        f"(login_csp={'captured' if diagnostics['csp_header'] else 'not captured'})",
                        limit=6,
                    )
                    return
                log_once(f"ce|{text[:60]}", "console_error", f"Console error: {text}", limit=8)
            except Exception:
                pass

        page.on("response", on_api_response)
        page.on("requestfailed", on_request_failed)
        page.on("pageerror", on_page_error)
        page.on("console", on_console)

        # Step 1-2: Open Target landing directly (skip extra httpbin.org hop) & handle consent/privacy modals
        report_status("landing", "Step 1/8: Navigating to https://www.target.com/...")
        try:
            page.goto("https://www.target.com/", wait_until="domcontentloaded", timeout=45000)
        except Exception as nav_err:
            lowered = f"{type(nav_err).__name__}: {nav_err}".lower()
            if proxy_config is not None and "closed" not in lowered:
                raise RuntimeError(
                    f"Proxy initial site load failed ({proxy_label}): {type(nav_err).__name__}: {nav_err}"
                ) from nav_err
            raise
        time.sleep(random.uniform(1.4, 2.8) * _SESSION_PACE["speed"])
        handle_target_captcha_if_present(page, window_ctrl=window_ctrl, stage_label="Step 1/8 (Landing)")
        dismiss_target_overlays(page)
        human_scroll(page, 0.1, 0.25, return_to_top=True)
        dismiss_target_overlays(page)

        # Rung 3: a little real history before the scored auth call (best-effort; never fails a try).
        if rung["warm_browse"]:
            warm_browse_before_signin(page, window_ctrl=window_ctrl)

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

        def is_on_login_surface() -> bool:
            return is_target_login_surface(page)

        def open_login_from_homepage():
            acct_ready = wait_for_target_transition(
                page,
                lambda: is_on_login_surface()
                or page.locator('[data-test="@web/AccountLink"]').filter(visible=True).count() > 0,
                window_ctrl=window_ctrl,
                stage_label="Step 2/8 (Landing)",
                timeout_sec=35.0,
                auth_watch=auth_watch,
            )
            if not acct_ready:
                raise RuntimeError(
                    f"Target Account menu link did not appear on landing page (last auth: {auth_watch.summary()})."
                )

            for nav_attempt in range(3):
                if is_on_login_surface() or is_target_captcha_present(page):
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
                    # Wait for the navigation/login form before deciding to retry. A short 4s budget
                    # used to re-click Account -> Sign in on a slow proxy, which fired a second auth
                    # request and fed the very rate limiter we are trying to stay under.
                    for _ in range(25):
                        if is_on_login_surface() or is_target_captcha_present(page):
                            break
                        time.sleep(0.4)
                    if is_on_login_surface() or is_target_captcha_present(page):
                        break
                    # Still on homepage (e.g., an overlay appeared or popover closed mid-click); retry
                    dismiss_target_overlays(page)
                    continue
                if nav_attempt == 2:
                    raise RuntimeError("Could not open Target 'Sign in or create account' button after dismissing overlays.")

        open_login_from_homepage()

        time.sleep(random.uniform(0.5, 1.0))
        cleared_login_captcha = handle_target_captcha_if_present(
            page, window_ctrl=window_ctrl, stage_label="Step 3/8 (Login)"
        )
        dismiss_target_overlays(page)

        # Target sometimes bounces back to the target.com homepage right after verification clears
        # (and occasionally without any verification at all). Re-open Account -> Sign in instead of
        # waiting 35s for #username on a page that will never show it.
        for reopen_attempt in range(2):
            if is_on_login_surface():
                break
            if "gsp.target.com" in (page.url or "").lower():
                # An auth-host error document cannot be recovered by clicking; fail fast with the
                # recorded blocking status instead of waiting 35s for #username on an error page.
                report_status(
                    "account_nav",
                    f"Step 3/8: Target auth host returned an error page; last auth: {auth_watch.summary()}",
                )
                auth_block = auth_watch.blocking(0.0)
                if auth_block:
                    block_stage = "auth_denied" if AUTH_DENIED_RE.search(auth_block) else "proxy_blocked"
                    report_status(block_stage, f"Step 3/8 (Login screen): Target returned {auth_block}")
                    auth_watch.consume()
                    raise RuntimeError(f"Target soft block (Step 3/8 (Login screen)): {auth_block}")
                break
            reason = "verification redirect" if cleared_login_captcha else "homepage bounce"
            report_status(
                "account_nav",
                f"Step 3/8: Reopening Account menu after {reason} (attempt {reopen_attempt + 1}/2)...",
            )
            time.sleep(random.uniform(0.8, 1.5))
            open_login_from_homepage()
            handle_target_captcha_if_present(page, window_ctrl=window_ctrl, stage_label="Step 3/8 (Login retry)")
            dismiss_target_overlays(page)

        # Step 4: Email step (patiently wait on slow resi proxies while watching for late challenges / soft blocks)
        report_status("px_state", f"PerimeterX token at login: {px_cookie_fingerprint(page)}")
        report_status("px_evidence", px_evidence(page, diagnostics["px_net"]))
        report_status("email", f"Step 4/8: Waiting for Target email prompt ({email})...")
        username_ready = wait_for_target_transition(
            page,
            lambda: page.locator("#username").filter(visible=True).count() > 0,
            window_ctrl=window_ctrl,
            stage_label="Step 4/8 (Login screen)",
            timeout_sec=35.0,
            auth_watch=auth_watch,
        )
        if not username_ready:
            raise RuntimeError(
                f"Target email input (#username) did not appear (last auth: {auth_watch.summary()})."
            )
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
            auth_watch=auth_watch,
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
                    auth_watch=auth_watch,
                )
        if not email_step_result:
            report_status("proxy_blocked", "Target did not advance past email step (possible soft block).")
            raise RuntimeError(
                "Target soft block (Step 4/8): email step did not advance after clicking Continue."
            )
        if email_step_result == "existing":
            report_status("existing_account", f"Target account already exists for {email} — trying to sign in instead of failing...")
            if sign_in_to_existing_target_account(
                page,
                email,
                password,
                window_ctrl=window_ctrl,
                auth_watch=auth_watch,
                browser_context=browser_context,
                otp_endpoint=otp_endpoint,
                imap_config=imap_config,
            ):
                report_status("account_created", f"Step 7/8: Signed in to the existing Target account for {email}!")
                if warmup_enabled:
                    perform_post_signup_warmup(page)
                report_status("completed", f"Target account setup completed for {email} (existing account recovered)!")
                time.sleep(2)
                return True
            raise RuntimeError(f"Target account already exists for {email} and the stored password was rejected.")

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
        otp_verified = False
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
            auth_watch=auth_watch,
        )
        if not post_create:
            raise RuntimeError(
                f"Target verification code screen did not appear after clicking Create account (last auth: {auth_watch.summary()})."
            )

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
                    code = fetch_code_from_imap(imap_config, since_ms=code_sent_since_ms, target_recipient=email)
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
                    auth_watch=auth_watch,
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
                            auth_watch=auth_watch,
                        )
                if not verified_state:
                    raise RuntimeError(
                        f"Target did not confirm account verification after submitting code (last auth: {auth_watch.summary()})."
                    )
                otp_verified = True
            else:
                if window_ctrl is not None and window_ctrl.is_hidden:
                    window_ctrl.reveal()
                # A hidden run is unattended: nobody is going to type the code, so sitting on the
                # manual window for four minutes just stalls the queue (one attempt cost 503s).
                manual_wait = 90.0 if hide_browser else 240.0
                report_status(
                    "code_manual",
                    f"Could not retrieve Target code automatically — unattended run, waiting {int(manual_wait)}s for the page to advance..."
                    if hide_browser
                    else "Could not retrieve Target code automatically — please enter it in the browser...",
                )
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
                    timeout_sec=manual_wait,
                    soft_block_grace_sec=3.0,
                    auth_watch=auth_watch,
                )
                if not manual_ok:
                    raise RuntimeError("Timed out waiting for manual Target verification code entry.")
                otp_verified = True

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

        # Guard against a false-positive completion: the "done" branch of the create-account
        # transition only proves we left /login, and a redirect bounce to the bare homepage looks
        # exactly like that. Requiring either a completed code step or positive signed-in evidence
        # keeps a bounced run from being recorded as a created account.
        signin = target_signed_in_evidence(page, first_name)
        report_status("signed_in_probe", f"Signed-in evidence: {signin['evidence']}")
        if not otp_verified and not signin["signed_in"] and is_bare_target_homepage(page):
            raise RuntimeError(
                f"Target did not confirm sign-in after Create account ({signin['evidence']}; "
                f"last auth: {auth_watch.summary()})."
            )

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
        if window_ctrl is not None:
            window_ctrl.start()
        try:
            with sync_playwright() as p:
                launch_args = {"firefox_user_prefs": {**BROWSER_EXTRA_PREFS, **(rung["prefs"] or {})}}
                if proxy_config:
                    launch_args["proxy"] = proxy_config
                pw_headless = False if use_window_park else bool(hide_browser)
                browser = p.firefox.launch(headless=pw_headless, **launch_args)
                try:
                    context = browser.new_context(locale="en-US")
                    try:
                        execute_flow(context)
                    except Exception:
                        capture_failure_artifacts(
                            context,
                            "target",
                            preferred_page=active_page["page"],
                            extra_note=failure_note(),
                            diagnostics=diagnostics,
                            task_id=task_id,
                        )
                        raise
                finally:
                    browser.close()
        finally:
            if window_ctrl is not None:
                window_ctrl.stop()

    if browser_type == "fpchromium":
        report_status("browser_launch", "Launching Fingerprint-Chromium (Chrome) for Target signup...")
        pw_headless = False if use_window_park else bool(hide_browser)
        if window_ctrl is not None:
            window_ctrl.start()
        try:
            pw_driver = None
            browser = None
            resolved_tz = None
            try:
                pw_driver, browser, resolved_tz = _enter_fpchromium(
                    proxy_config,
                    pw_headless,
                    fp_exe_path=fp_chromium_exe,
                    permissive_cookies=bool(rung["rung"] >= 2),
                )
            except Exception as launch_err:
                detail = f"{type(launch_err).__name__}: {launch_err}"
                if proxy_config is not None:
                    report_status(
                        "browser_launch_failed",
                        f"Fingerprint-Chromium could not start with {proxy_label} ({detail}). "
                        "No fallback browser was used for this proxy, so the attempt was not wasted.",
                    )
                    raise RuntimeError(f"Target proxy launch failed for {proxy_label}: {detail}") from launch_err
                raise RuntimeError(f"Fingerprint-Chromium launch failed: {detail}") from launch_err
            ctx = None
            try:
                ctx = (
                    browser.new_context(
                        locale="en-US",
                        timezone_id=resolved_tz,
                        viewport={"width": 1920, "height": 1080},
                    )
                    if hasattr(browser, "new_context")
                    else browser
                )
                try:
                    execute_flow(ctx)
                except Exception:
                    capture_failure_artifacts(
                        ctx,
                        "target",
                        preferred_page=active_page["page"],
                        extra_note=failure_note(),
                        diagnostics=diagnostics,
                        task_id=task_id,
                    )
                    raise
            finally:
                if ctx is not None and ctx is not browser:
                    try:
                        ctx.close()
                    except Exception:
                        pass
                try:
                    browser.close()
                except Exception:
                    pass
                try:
                    pw_driver.stop()
                except Exception:
                    pass
        finally:
            if window_ctrl is not None:
                window_ctrl.stop()
        return

    if HAS_CAMOUCAT:
        report_status("browser_launch", "Launching Camoucat (Firefox) for Target signup...")
        pw_headless = False if use_window_park else bool(hide_browser)
        if window_ctrl is not None:
            window_ctrl.start()
        try:
            ctx_mgr = None
            browser = None
            try:
                ctx_mgr, browser = _enter_camoucat(proxy_config, pw_headless, rung["prefs"])
            except Exception as launch_err:
                detail = f"{type(launch_err).__name__}: {launch_err}"
                if proxy_config is not None:
                    report_status(
                        "browser_launch_failed",
                        f"Camoucat could not start with {proxy_label} ({detail}). "
                        "No fallback browser was used for this proxy, so the attempt was not wasted.",
                    )
                    raise RuntimeError(f"Target proxy launch failed for {proxy_label}: {detail}") from launch_err
                raise RuntimeError(f"Camoucat launch failed: {detail}") from launch_err
            ctx = None
            try:
                ctx = browser.new_context(viewport={"width": 1920, "height": 1080}) if hasattr(browser, "new_context") else browser
                try:
                    execute_flow(ctx)
                except Exception:
                    capture_failure_artifacts(
                        ctx,
                        "target",
                        preferred_page=active_page["page"],
                        extra_note=failure_note(),
                        diagnostics=diagnostics,
                        task_id=task_id,
                    )
                    raise
            finally:
                if ctx is not None and ctx is not browser:
                    try:
                        ctx.close()
                    except Exception:
                        pass
                try:
                    ctx_mgr.__exit__(None, None, None)
                except Exception:
                    pass
        finally:
            if window_ctrl is not None:
                window_ctrl.stop()
        return

    if HAS_INVISIBLE:
        report_status("browser_launch", "Launching browser for Target signup...")
        pw_headless = False if use_window_park else bool(hide_browser)
        if window_ctrl is not None:
            window_ctrl.start()
        try:
            ctx_mgr = None
            browser = None
            try:
                ctx_mgr, browser = _enter_invisible(proxy_config, pw_headless, rung["prefs"])
                report_session_egress(ctx_mgr)
            except Exception as launch_err:
                detail = f"{type(launch_err).__name__}: {launch_err}"
                if proxy_config is not None:
                    # Never fall back to a plain (non-humanised) Firefox on a proxy: those runs are
                    # blocked almost immediately and used to be logged as ordinary proxy soft
                    # blocks, which hid the real problem. Fail loudly as a proxy failure instead.
                    report_status(
                        "browser_launch_failed",
                        f"Humanised launcher could not start with {proxy_label} ({detail}). "
                        "No fallback browser was used for this proxy, so the attempt was not wasted.",
                    )
                    raise RuntimeError(f"Target proxy launch failed for {proxy_label}: {detail}") from launch_err
                if sync_playwright is not None:
                    report_status(
                        "browser_fallback",
                        f"Humanised launcher unavailable on the direct connection ({detail}); "
                        "falling back to standard Firefox on this computer's network...",
                    )
                    run_with_standard_playwright()
                    return
                raise
            try:
                ctx = browser.new_context() if hasattr(browser, "new_context") else browser
                try:
                    execute_flow(ctx)
                except Exception:
                    capture_failure_artifacts(
                        ctx,
                        "target",
                        preferred_page=active_page["page"],
                        extra_note=failure_note(),
                        diagnostics=diagnostics,
                        task_id=task_id,
                    )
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
    elif not sys.stdin.isatty():
        try:
            data = sys.stdin.read().strip()
            if data:
                config = json.loads(data)
        except Exception as exc:
            report_status("error", f"Could not parse stdin JSON: {exc}")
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
