#!/usr/bin/env python3
"""
Pokemon Center Email Updates signup worker using invisible_playwright / playwright.
Follows the recorded Pokemon Center email updates flow (cookie banner -> footer
GET EMAIL UPDATES -> email + MM-DD-YYYY birthday + marketing consent -> SIGN UP
-> confirmation modal), with hidden window parking, Show Browser support, and
visible manual handoff if any verification challenge appears.
"""

import argparse
import ctypes
from datetime import datetime
import json
import os
from pathlib import Path
import random
import re
import sys
import tempfile
import threading
import time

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


CHALLENGE_IFRAME_RE = re.compile(
    r"incapsula|imperva|reese84|captcha|recaptcha|hcaptcha|arkose|funcaptcha|px-captcha|perimeterx|datadome|turnstile|challenge",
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
    "widget.windows.window_occlusion_tracking.enabled": False,
    "widget.windows.window_occlusion_tracking.max_optimized_window_size": 0,
    "widget.windows.window_occlusion_tracking.min_optimized_window_size": 0,
    "dom.min_background_timeout_value": 4,
    "dom.timeout.enable_budget_timer_throttling": False,
    "dom.timeout.background_throttling_max_budget": -1,
}

DIAG_DIR = Path(tempfile.gettempdir()) / "habibi-diag"


def reveal_position(slot_index: int = 0) -> tuple[int, int]:
    slot = max(0, int(slot_index or 0)) % 4
    return (100 + slot * 52, 80 + slot * 40)


def sanitize_diag_token(task_id: str | None = None) -> str:
    raw = str(task_id or os.getpid())
    cleaned = re.sub(r"[^a-zA-Z0-9_-]+", "", raw)[:16]
    return cleaned or str(os.getpid())


def capture_failure_artifacts(browser_context, label="pokemoncenter", task_id=None):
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
    if "browser window was closed" in lowered or "browser closed" in lowered:
        return "closed"
    if re.search(r"already exists|already registered|already in use|already signed up|already subscribed", lowered):
        return "exists"
    if re.search(r"proxy|access denied|err_proxy|ns_error_proxy|incapsula|soft block|blocked this proxy|tunnel", lowered):
        return "proxy"
    if re.search(r"captcha|verification|challenge", lowered):
        return "captcha"
    if re.search(r"timeout|timed out", lowered):
        return "timeout"
    return "unknown"


def report_status(stage: str, message: str):
    print(f"STATUS: {stage} {message}", flush=True)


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

    def _darwin_set_visibility(self, visible: bool):
        import subprocess
        try:
            out = subprocess.check_output(["ps", "-eo", "pid=,ppid="], text=True, timeout=2)
            children: dict[int, list[int]] = {}
            for line in out.splitlines():
                parts = line.split()
                if len(parts) == 2 and parts[0].isdigit() and parts[1].isdigit():
                    children.setdefault(int(parts[1]), []).append(int(parts[0]))
            pids: list[int] = []
            stack = [self._root_pid]
            seen = {self._root_pid}
            while stack:
                pid = stack.pop()
                for child in children.get(pid, ()):
                    if child not in seen:
                        seen.add(child)
                        pids.append(child)
                        stack.append(child)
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
        offset_x = random.uniform(-0.2, 0.2) * box["width"]
        offset_y = random.uniform(-0.2, 0.2) * box["height"]
        target_x = box["x"] + box["width"] / 2 + offset_x
        target_y = box["y"] + box["height"] / 2 + offset_y

        steps = random.randint(_SESSION_PACE["move_steps_min"], _SESSION_PACE["move_steps_max"])
        if random.random() < 0.55:
            mid_x = target_x + random.uniform(-35, 35)
            mid_y = target_y + random.uniform(-20, 20)
            page.mouse.move(mid_x, mid_y, steps=max(4, steps // 2))
            time.sleep(random.uniform(0.04, 0.16) * pace)

        page.mouse.move(target_x, target_y, steps=steps)
        time.sleep(random.uniform(0.14, 0.45) * pace)

        if random.random() < _SESSION_PACE["jitter_chance"]:
            jitter_x = target_x + random.uniform(-4, 4)
            jitter_y = target_y + random.uniform(-3, 3)
            page.mouse.move(jitter_x, jitter_y, steps=random.randint(2, 4))
            time.sleep(random.uniform(0.05, 0.18) * pace)
            page.mouse.move(target_x, target_y, steps=2)
            time.sleep(random.uniform(0.04, 0.12) * pace)

        page.mouse.click(target_x, target_y, delay=random.randint(35, 110))
        return
    locator.click()


def human_type(element, text, page=None):
    target_page = page or element.page
    pace = _SESSION_PACE["speed"]
    human_move_and_click(target_page, element)
    time.sleep(random.uniform(0.10, 0.28) * pace)
    try:
        has_focus = element.evaluate("node => node === node.ownerDocument.activeElement")
    except Exception:
        has_focus = False
    if not has_focus:
        element.focus()

    try:
        existing = element.input_value()
        if existing:
            element.fill("")
    except Exception:
        pass

    for i, char in enumerate(text):
        target_page.keyboard.type(char)
        delay = random.uniform(_SESSION_PACE["type_base_min"], _SESSION_PACE["type_base_max"]) * pace
        if char in (" ", ".", "@", "-") or (i > 0 and random.random() < 0.09):
            delay += random.uniform(0.04, 0.18) * pace
        if random.random() < 0.05:
            delay += random.uniform(0.22, 0.65) * pace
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


def detect_block_or_challenge(page) -> tuple[str | None, str]:
    """
    Detect either a visible interactive verification challenge (for manual user handoff)
    or a hard proxy block / Access Denied page. Never attempts to solve or bypass challenges.
    Returns ('challenge' | 'blocked' | None, detail).
    """
    try:
        if page.is_closed():
            return None, ""
        title = (page.title() or "").strip()
        body_text = ""
        try:
            body_text = (page.locator("body").inner_text(timeout=1500) or "").strip()
        except Exception:
            pass
        hay = f"{title}\n{body_text}".lower()

        if any(phrase in hay for phrase in (
            "pardon our interruption",
            "verify you are human",
            "confirm you are human",
            "confirm you're a human",
            "i am not a robot",
            "complete the security check",
            "checking your browser",
            "please verify you are a human",
        )):
            return "challenge", title or "Verification challenge detected"

        if any(phrase in hay for phrase in (
            "access denied",
            "request unsuccessful. incapsula incident",
            "you don't have permission to access",
            "your access to this site has been limited",
            "error 1005",
            "error 1020",
        )):
            snippet = (title or body_text.splitlines()[0] if body_text else "Access Denied")[:140]
            return "blocked", snippet

        # If the real Pokemon Center storefront or email-signup modal is already rendered,
        # ignore passive background security/reCAPTCHA anchor iframes unless a large visible
        # interactive challenge frame (like bframe) is actively blocking the viewport.
        storefront_loaded = False
        try:
            storefront_loaded = (
                page.locator(
                    '#onetrust-accept-btn-handler, button:has-text("GET EMAIL UPDATES"), '
                    '[data-testid="email-signup-form"], #email-signup-modal, main#main'
                ).count() > 0
            )
        except Exception:
            storefront_loaded = False

        for frame in page.frames:
            if frame == page.main_frame or frame.is_detached():
                continue
            f_url = frame.url or ""
            f_low = f_url.lower()
            if not CHALLENGE_IFRAME_RE.search(f_url):
                continue
            # Ignore always-present invisible reCAPTCHA badge/anchor frames
            if "recaptcha" in f_low and ("anchor" in f_low or "size=invisible" in f_low):
                continue
            # When the storefront itself is loaded, only trigger on actual interactive challenge frames
            if storefront_loaded and not any(k in f_low for k in ("bframe", "hcaptcha", "arkose", "funcaptcha", "turnstile", "px-captcha")):
                continue
            try:
                el = frame.frame_element()
                if not el.is_visible():
                    continue
                box = el.bounding_box()
                if (
                    box
                    and box["width"] >= 120
                    and box["height"] >= 80
                    and (box["x"] + box["width"]) > 0
                    and (box["y"] + box["height"]) > 0
                ):
                    return "challenge", "Interactive verification frame visible"
            except Exception:
                pass
    except Exception:
        pass
    return None, ""


def wait_for_manual_challenge(page, window_ctrl, stage_label: str, timeout_sec: float = 240.0):
    """Reveal browser for user to manually complete any visible challenge and wait for it to clear."""
    kind, detail = detect_block_or_challenge(page)
    if kind == "blocked":
        report_status("proxy_blocked", f"{stage_label}: Pokemon Center blocked this proxy ({detail})")
        raise RuntimeError(f"Pokemon Center proxy block ({stage_label}): {detail}")
    if kind != "challenge":
        return

    if window_ctrl is not None and window_ctrl.is_hidden:
        window_ctrl.reveal()
    report_status(
        "captcha_manual",
        f"{stage_label}: Verification challenge detected ({detail}) — please complete it in the browser window...",
    )
    deadline = time.monotonic() + timeout_sec
    while time.monotonic() < deadline:
        if page.is_closed():
            raise RuntimeError("Browser closed during verification check.")
        kind, detail = detect_block_or_challenge(page)
        if kind == "blocked":
            report_status("proxy_blocked", f"{stage_label}: Pokemon Center blocked this proxy ({detail})")
            raise RuntimeError(f"Pokemon Center proxy block ({stage_label}): {detail}")
        if kind is None:
            report_status("captcha_cleared", f"{stage_label}: Verification cleared. Resuming signup...")
            time.sleep(random.uniform(0.8, 1.6))
            return
        page.wait_for_timeout(1000)
    raise RuntimeError(f"Timed out waiting for manual verification ({stage_label}).")


def dismiss_cookie_banner(page):
    """Dismiss OneTrust cookie banner if visible."""
    selectors = [
        "#onetrust-accept-btn-handler",
        'button:has-text("Accept All")',
        'button:has-text("Accept Cookies")',
    ]
    for sel in selectors:
        try:
            btn = page.locator(sel).filter(visible=True)
            if btn.count() > 0:
                report_status("overlay", "Step 2/5: Accepting Pokemon Center cookie banner...")
                time.sleep(random.uniform(0.35, 0.9) * _SESSION_PACE["speed"])
                human_move_and_click(page, btn.first)
                time.sleep(random.uniform(0.5, 1.1) * _SESSION_PACE["speed"])
                return True
        except Exception:
            continue
    return False


def format_birthdate_mm_dd_yyyy(birthdate: dict | None) -> str:
    if isinstance(birthdate, dict):
        try:
            m = max(1, min(12, int(birthdate.get("month", 6))))
            d = max(1, min(28, int(birthdate.get("day", 15))))
            y = max(1950, min(2005, int(birthdate.get("year", 1995))))
            return f"{m:02d}-{d:02d}-{y:04d}"
        except Exception:
            pass
    m = random.randint(1, 12)
    d = random.randint(1, 28)
    y = random.randint(1985, 2003)
    return f"{m:02d}-{d:02d}-{y:04d}"


def scroll_to_email_updates_button(page, window_ctrl):
    """Scroll naturally down the homepage until GET EMAIL UPDATES is visible."""
    btn_locator = page.get_by_role("button", name=re.compile(r"get\s+email\s+updates", re.I))
    fallback_locator = page.locator('button:has-text("GET EMAIL UPDATES")')
    pace = _SESSION_PACE["speed"]

    for step in range(24):
        wait_for_manual_challenge(page, window_ctrl, "Step 3/5 (Scrolling to footer)")
        for loc in (btn_locator, fallback_locator):
            try:
                visible = loc.filter(visible=True)
                if visible.count() > 0:
                    box = visible.first.bounding_box()
                    if box and box["width"] > 20 and box["height"] > 15:
                        return visible.first
            except Exception:
                pass
        wheel_y = random.randint(420, 780)
        try:
            page.mouse.wheel(0, wheel_y)
        except Exception:
            page.evaluate(f"window.scrollBy(0, {wheel_y})")
        time.sleep(random.uniform(0.28, 0.65) * pace)

        # If we reached near the bottom, try scrolling directly to the button
        try:
            at_bottom = page.evaluate(
                "() => (window.innerHeight + window.scrollY) >= (document.body.scrollHeight - 120)"
            )
            if at_bottom and step >= 3:
                break
        except Exception:
            pass

    for loc in (btn_locator, fallback_locator):
        try:
            if loc.count() > 0:
                loc.first.scroll_into_view_if_needed(timeout=8000)
                if loc.first.is_visible():
                    return loc.first
        except Exception:
            pass

    raise RuntimeError("Could not locate 'GET EMAIL UPDATES' button on Pokemon Center.")


def detect_modal_outcome(page) -> tuple[str | None, str]:
    """
    Inspect the #email-signup-modal for success, already-registered, or error messages.
    Returns ('success' | 'already_registered' | 'error' | None, message).
    """
    try:
        modal = page.locator("#email-signup-modal")
        text = ""
        if modal.count() > 0:
            text = (modal.first.inner_text(timeout=1000) or "").strip()
        else:
            form = page.locator('[data-testid="email-signup-form"]')
            if form.count() > 0:
                text = (form.first.inner_text(timeout=1000) or "").strip()

        low = text.lower()
        if "successfully signed up" in low or "thank you for signing up" in low:
            heading = ""
            try:
                h1 = page.locator("#email-signup-modal h1").filter(visible=True)
                if h1.count() > 0:
                    heading = (h1.first.inner_text(timeout=800) or "").strip()
            except Exception:
                pass
            return "success", heading or "You have successfully signed up for Pokémon Center emails!"

        if any(phrase in low for phrase in (
            "already signed up",
            "already subscribed",
            "already registered",
            "email address is already",
        )):
            return "already_registered", "Email is already signed up for Pokemon Center emails."

        for phrase in (
            "something went wrong",
            "unable to process",
            "please try again later",
            "invalid email",
            "valid email",
            "must be at least",
            "cannot be empty",
            "error occurred",
        ):
            if phrase in low:
                snippet = " ".join(text.split())[:180]
                return "error", snippet
    except Exception:
        pass
    return None, ""


def run_pokemoncenter_signup(config: dict):
    email = config["email"]
    birthdate_str = format_birthdate_mm_dd_yyyy(config.get("birthdate"))
    proxy_raw = config.get("proxy") or ""
    headless = bool(config.get("headless", True))
    warmup_enabled = config.get("warmupEnabled", True) is not False
    show_signal_path = config.get("showBrowserSignalPath")
    task_id = config.get("taskId")
    slot_index = max(0, int(config.get("slotIndex") or 0))

    proxy_config = parse_proxy(proxy_raw) if proxy_raw else None
    report_status(
        "starting",
        f"Starting Pokemon Center email updates signup for {email}"
        f" | Proxy: {proxy_config['server'] if proxy_config else 'Direct'}"
        f" | Hidden: {headless}",
    )

    window_ctrl = BrowserWindowController(hide_initially=headless, show_signal_path=show_signal_path, slot_index=slot_index)

    def execute_in_context(browser_context):
        page = browser_context.new_page()
        page.set_default_timeout(30000)

        # Step 1: Load Pokemon Center homepage
        report_status("landing", "Step 1/5: Navigating to https://www.pokemoncenter.com/ ...")
        try:
            page.goto("https://www.pokemoncenter.com/", wait_until="domcontentloaded", timeout=60000)
        except Exception as nav_err:
            lowered = f"{type(nav_err).__name__}: {nav_err}".lower()
            if proxy_config is not None and "closed" not in lowered:
                raise RuntimeError(
                    f"Proxy initial site load failed ({proxy_config['server']}): {type(nav_err).__name__}: {nav_err}"
                ) from nav_err
            raise
        time.sleep(random.uniform(1.4, 2.8) * _SESSION_PACE["speed"])
        wait_for_manual_challenge(page, window_ctrl, "Step 1/5 (Landing)")

        # Step 2: Cookie banner
        dismiss_cookie_banner(page)
        wait_for_manual_challenge(page, window_ctrl, "Step 2/5 (After Cookie Banner)")

        # Step 3: Scroll to footer & click GET EMAIL UPDATES
        report_status("open_modal", "Step 3/5: Scrolling to footer and opening 'GET EMAIL UPDATES'...")
        updates_btn = scroll_to_email_updates_button(page, window_ctrl)
        time.sleep(random.uniform(0.4, 1.0) * _SESSION_PACE["speed"])
        human_move_and_click(page, updates_btn)

        email_input = page.locator('#emailSignupModal, form[data-testid="email-signup-form"] input[name="email"]').filter(visible=True)
        modal_opened = False
        for attempt in range(2):
            try:
                email_input.first.wait_for(state="visible", timeout=12000)
                modal_opened = True
                break
            except Exception:
                wait_for_manual_challenge(page, window_ctrl, "Step 3/5 (Opening Modal)")
                if attempt == 0:
                    try:
                        human_move_and_click(page, updates_btn)
                    except Exception:
                        pass
        if not modal_opened:
            raise RuntimeError("Pokemon Center email signup modal did not open after clicking 'GET EMAIL UPDATES'.")

        # Step 4: Fill Email, Birthday (MM-DD-YYYY), and consent checkbox
        report_status("fill_form", f"Step 4/5: Entering email ({email}), birthday ({birthdate_str}) & consent...")
        time.sleep(random.uniform(0.4, 0.9) * _SESSION_PACE["speed"])
        type_and_verify(page, email_input.first, email, "Email Address")

        time.sleep(random.uniform(0.35, 0.85) * _SESSION_PACE["speed"])
        bday_input = page.locator('#emailSignupBirthdate, form[data-testid="email-signup-form"] input[name="age"]').filter(visible=True).first
        type_and_verify(page, bday_input, birthdate_str, "Birthday")

        time.sleep(random.uniform(0.35, 0.8) * _SESSION_PACE["speed"])
        checkbox = page.locator('#termsOfAgreement, input[name="termsOfAgreement"]').first
        label = page.locator('label[data-testid="term-Of-agreement"], [data-testid="term-Of-agreement"]').filter(visible=True)
        if not checkbox.is_checked():
            if label.count() > 0:
                human_move_and_click(page, label.first)
                time.sleep(random.uniform(0.25, 0.55) * _SESSION_PACE["speed"])
            if not checkbox.is_checked():
                try:
                    human_move_and_click(page, checkbox)
                except Exception:
                    checkbox.check(force=True)
        if not checkbox.is_checked():
            raise RuntimeError("Could not check Pokemon Center marketing agreement checkbox.")

        time.sleep(random.uniform(0.45, 1.1) * _SESSION_PACE["speed"])
        signup_btn = page.locator(
            'div[data-testid="email-signup-footer-links"] button[type="submit"], '
            'form[data-testid="email-signup-form"] button[type="submit"], '
            '#email-signup-modal button:has-text("SIGN UP")'
        ).filter(visible=True).first
        report_status("submit", "Step 5/5: Clicking SIGN UP and waiting for confirmation...")
        human_move_and_click(page, signup_btn)

        # Step 5: Wait for confirmation modal
        deadline = time.monotonic() + 35.0
        confirmed_msg = ""
        while time.monotonic() < deadline:
            kind, detail = detect_block_or_challenge(page)
            if kind == "blocked":
                report_status("proxy_blocked", f"Step 5/5 (After SIGN UP): Pokemon Center blocked this proxy ({detail})")
                raise RuntimeError(f"Pokemon Center proxy block (Step 5/5): {detail}")
            if kind == "challenge":
                wait_for_manual_challenge(page, window_ctrl, "Step 5/5 (After SIGN UP)")
                deadline = time.monotonic() + 35.0
                continue

            outcome, msg = detect_modal_outcome(page)
            if outcome == "success":
                confirmed_msg = msg
                break
            if outcome == "already_registered":
                report_status("existing_account", f"Pokemon Center email already registered for {email}.")
                raise RuntimeError(f"Pokemon Center email already registered for {email}.")
            if outcome == "error":
                report_status("failed", f"Pokemon Center signup error: {msg}")
                raise RuntimeError(f"Pokemon Center signup error: {msg}")

            page.wait_for_timeout(450)

        if not confirmed_msg:
            raise RuntimeError("Timed out waiting for Pokemon Center email signup confirmation screen.")

        report_status("account_created", f"Step 5/5: {confirmed_msg}")
        if warmup_enabled:
            time.sleep(random.uniform(1.0, 2.2) * _SESSION_PACE["speed"])
        report_status("completed", f"Pokemon Center email updates signup completed for {email}!")

    def run_with_standard_playwright():
        if sync_playwright is None:
            raise RuntimeError("Neither invisible_playwright nor playwright is installed in the signup runtime.")
        report_status("browser_launch", "Launching Firefox browser for Pokemon Center signup...")
        with sync_playwright() as p:
            launch_args = {"headless": False if sys.platform in ("win32", "darwin") else bool(headless), "firefox_user_prefs": BROWSER_EXTRA_PREFS}
            if proxy_config:
                launch_args["proxy"] = proxy_config
            browser = p.firefox.launch(**launch_args)
            try:
                ctx = browser.new_context(
                    locale="en-US",
                    extra_http_headers={"Accept-Language": "en-US,en;q=0.9"},
                )
                try:
                    execute_in_context(ctx)
                except Exception:
                    capture_failure_artifacts(ctx, "pokemoncenter", task_id=task_id)
                    raise
            finally:
                browser.close()

    window_ctrl.start()
    try:
        if HAS_INVISIBLE:
            report_status("browser_launch", "Launching browser for Pokemon Center signup...")
            ctx_mgr = None
            browser = None
            try:
                ctx_mgr, browser = _enter_invisible(proxy_config, False)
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
                    execute_in_context(ctx)
                except Exception:
                    capture_failure_artifacts(ctx, "pokemoncenter", task_id=task_id)
                    raise
            finally:
                ctx_mgr.__exit__(None, None, None)
        else:
            run_with_standard_playwright()
    finally:
        window_ctrl.stop()


def main():
    parser = argparse.ArgumentParser(description="Pokemon Center Email Updates signup worker")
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

    if not config or not config.get("email"):
        report_status("error", "No task configuration provided.")
        sys.exit(1)

    try:
        run_pokemoncenter_signup(config)
    except Exception as exc:
        print(
            "RESULT: " + json.dumps({"ok": False, "code": classify_failure(exc), "message": f"{type(exc).__name__}: {exc}"}),
            flush=True,
        )
        report_status("failed", f"{type(exc).__name__}: {exc}")
        sys.exit(1)


if __name__ == "__main__":
    main()
