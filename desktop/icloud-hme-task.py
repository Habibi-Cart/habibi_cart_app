#!/usr/bin/env python3
"""Apple iCloud+ Hide My Email worker (Habibi Cart).

Follows the recorded iCloud flow:
1. Opens https://www.icloud.com/mail/ with a per-account persistent Firefox profile
   so "Keep me signed in" + "Trust" cookies persist across app restarts.
2. If not already signed in, enters Apple ID email + password in the idmsa.apple.com
   auth iframe, checks "Keep me signed in", and when Apple requests a 6-digit 2FA
   verification code emits `STATUS: 2fa_required ...` and waits for the user to
   enter the code in the Habibi Cart popup (`twoFaCodePath`), then clicks "Trust".
3. Navigates to Hide My Email (`https://www.icloud.com/icloudplus/` / `applications/hidemyemail`),
   creates aliases under the label "Habibi Cart", copies each address, clicks Back,
   and emits `HME_CREATED: {"email": "...", "label": "Habibi Cart", "createdAt": ...}`.
4. Enforces Apple's 5 Hide My Emails per rolling hour rate limit with 12-minute
   spacing (720s between creations, max 5 in any rolling 3600s window), taking
   previously created timestamps into account so restarting never exceeds 5/hr.
"""

from __future__ import annotations

import argparse
import ctypes
from datetime import datetime
import hashlib
import json
import os
from pathlib import Path
import random
import re
import subprocess
import sys
import threading
import time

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

ICLOUD_EMAIL_RE = re.compile(r"\b([a-z0-9][a-z0-9._-]*@icloud\.com)\b", re.IGNORECASE)
MAX_PER_HOUR = 5
WINDOW_SECONDS = 3600.0
MIN_INTERVAL_SECONDS = 720.0  # 12 minutes = 5 per hour


def report_status(stage: str, message: str):
    print(f"STATUS: {stage} {message}", flush=True)


def report_hme_created(email: str, label: str, created_at_ms: int):
    payload = {"email": email, "label": label, "createdAt": created_at_ms}
    print("HME_CREATED: " + json.dumps(payload), flush=True)


def _sleep(lo: float, hi: float | None = None):
    if hi is None:
        hi = lo
    time.sleep(random.uniform(lo, hi))


def _safe_wait(page, ms: int):
    try:
        page.wait_for_timeout(ms)
    except Exception:
        try:
            closed = page.is_closed()
        except Exception:
            closed = True
        if closed:
            raise RuntimeError("Browser window was closed.")
        raise


def parse_proxy(proxy_string: str | None):
    if not proxy_string:
        return None
    raw = str(proxy_string).strip()
    if not raw:
        return None
    m = re.match(r"^([a-z0-9]+)://", raw, flags=re.I)
    scheme = m.group(1).lower() if m else "http"
    clean = raw[m.end():] if m else raw
    if "@" in clean:
        creds, host_port = clean.rsplit("@", 1)
        hp = host_port.split(":")
        cp = creds.split(":", 1)
        if len(hp) >= 2:
            out = {"server": f"{scheme}://{hp[0]}:{hp[1]}"}
            if cp[0]:
                out["username"] = cp[0]
                out["password"] = cp[1] if len(cp) > 1 else ""
            return out
    parts = clean.split(":")
    if len(parts) < 2:
        return None
    host, port = parts[0], parts[1]
    server = f"{scheme}://{host}:{port}"
    if len(parts) >= 4:
        return {"server": server, "username": parts[2], "password": ":".join(parts[3:])}
    return {"server": server}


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


def _seed_for(key: str) -> int:
    digest = hashlib.sha256((key or "icloud-hme").strip().lower().encode("utf-8")).digest()
    return int.from_bytes(digest[:4], "big")


def _firefox_prefs() -> dict:
    return {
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


def reveal_position(slot_index: int = 0) -> tuple[int, int]:
    slot = max(0, int(slot_index or 0)) % 4
    return (100 + slot * 52, 80 + slot * 40)


if sys.platform == "win32":
    from ctypes import wintypes

    class _PROCESSENTRY32W(ctypes.Structure):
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
        """Keeps hidden Firefox invisible & click-through on the real monitor on Windows, with instant Show Browser reveal into the visible viewport."""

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

        def reveal(self, force: bool = False):
            with self._lock:
                was_hidden = self.is_hidden
                self.is_hidden = False
                hwnds = list(self._managed_hwnds)
            found = self._find_child_windows()
            if found:
                hwnds = list(dict.fromkeys([*hwnds, *found]))
            with self._lock:
                self._managed_hwnds.update(hwnds)
                self._reveal_pending = not bool(hwnds)
            for hwnd in hwnds:
                self._show_hwnd(hwnd)
            if was_hidden or force:
                report_status("browser_shown", "Browser window opened on screen.")

        def hide(self):
            with self._lock:
                if self.is_hidden:
                    return
                self.is_hidden = True
                self._reveal_pending = False
                hwnds = list(self._managed_hwnds)
            if not hwnds:
                hwnds = self._find_child_windows()
            with self._lock:
                self._managed_hwnds.update(hwnds)
            for hwnd in hwnds:
                self._hide_hwnd(hwnd)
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
                        hwnds = self._find_child_windows()
                        with self._lock:
                            for hwnd in hwnds:
                                self._managed_hwnds.add(hwnd)
                            should_hide = self.is_hidden
                        if should_hide:
                            for hwnd in hwnds:
                                self._hide_hwnd(hwnd)
                    else:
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
                self._stop_event.wait(0.08 if self.is_hidden else 0.35)
else:
    class BrowserWindowController:
        def __init__(self, hide_initially: bool, show_signal_path: str | None = None, slot_index: int = 0):
            self.is_hidden = bool(hide_initially)
            self.show_signal_path = show_signal_path
            self.slot_index = max(0, int(slot_index or 0))
            self._stop_event = threading.Event()
            self._thread = None
            self._root_pid = os.getpid()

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

        def start(self):
            if sys.platform != "darwin":
                return
            self._thread = threading.Thread(target=self._watch_loop, daemon=True)
            self._thread.start()

        def stop(self):
            self._stop_event.set()
            if self._thread is not None:
                self._thread.join(timeout=1.5)

        def reveal(self, force: bool = False):
            was_hidden = self.is_hidden
            self.is_hidden = False
            if sys.platform == "darwin":
                self._darwin_set_visibility(True)
            if was_hidden or force:
                report_status("browser_shown", "Browser window opened on screen.")

        def _watch_loop(self):
            while not self._stop_event.is_set():
                try:
                    if self.show_signal_path and Path(self.show_signal_path).exists():
                        try:
                            Path(self.show_signal_path).unlink(missing_ok=True)
                        except Exception:
                            pass
                        self.reveal(force=True)
                    if self.is_hidden and sys.platform == "darwin":
                        self._darwin_set_visibility(False)
                except Exception:
                    pass
                self._stop_event.wait(0.15 if self.is_hidden else 0.4)
            self.is_hidden = False


def _first_visible(scope, selectors):
    for sel in selectors:
        try:
            loc = scope.locator(sel)
            cnt = loc.count()
            for i in range(min(cnt, 6)):
                node = loc.nth(i)
                try:
                    if node.is_visible():
                        return node
                except Exception:
                    continue
        except Exception:
            continue
    return None


def _find_in_frames(page, selectors, url_hint: str = ""):
    frames = list(page.frames)
    if url_hint:
        hinted = [f for f in frames if url_hint.lower() in (f.url or "").lower()]
        others = [f for f in frames if f not in hinted]
        frames = hinted + others
    for frame in frames:
        hit = _first_visible(frame, selectors)
        if hit is not None:
            return frame, hit
    return None, None


def _find_frame_by_url(page, substring: str):
    for frame in page.frames:
        if substring.lower() in (frame.url or "").lower():
            return frame
    return None


def _compute_next_delay_seconds(timestamps: list[float], now: float | None = None) -> tuple[float, int]:
    """Enforce 5 Hide My Emails per rolling 60m window, evenly spaced every 12 minutes."""
    now_s = time.time() if now is None else now
    cutoff = now_s - WINDOW_SECONDS
    recent = sorted(t for t in timestamps if t > cutoff and t <= now_s + 60.0)
    count = len(recent)
    if count == 0:
        return 0.0, 0
    interval_wait = max(0.0, (recent[-1] + MIN_INTERVAL_SECONDS) - now_s)
    window_wait = 0.0
    if count >= MAX_PER_HOUR:
        blocking_ts = recent[-MAX_PER_HOUR]
        window_wait = max(0.0, (blocking_ts + WINDOW_SECONDS) - now_s)
    return max(interval_wait, window_wait), count


def _format_wait(seconds: float) -> str:
    total = max(0, int(round(seconds)))
    mins, secs = divmod(total, 60)
    if mins == 0:
        return f"{secs}s"
    if secs == 0:
        return f"{mins}m"
    return f"{mins}m {secs:02d}s"


def _format_local_clock(epoch_seconds: float) -> str:
    dt = datetime.fromtimestamp(epoch_seconds)
    hour = dt.hour % 12 or 12
    ampm = "AM" if dt.hour < 12 else "PM"
    return f"{hour}:{dt.minute:02d} {ampm}"


def _consume_two_fa_code(code_path: Path) -> str | None:
    if not code_path.exists():
        return None
    try:
        raw = code_path.read_text(encoding="utf-8").strip()
        code_path.unlink(missing_ok=True)
        digits = re.sub(r"\D", "", raw)
        if len(digits) == 6:
            return digits
    except Exception:
        pass
    return None


def _wait_for_two_fa_code(page, code_path: Path, timeout_sec: float = 300.0) -> str:
    deadline = time.monotonic() + timeout_sec
    while time.monotonic() < deadline:
        code = _consume_two_fa_code(code_path)
        if code:
            return code
        _safe_wait(page, 300)
    raise RuntimeError("Timed out waiting for Apple 6-digit verification code.")


def _enter_verification_code(auth_frame, page, digits: str):
    # Focus Digit 1 input and enter each digit cleanly
    d1 = _first_visible(auth_frame, [
        'input[aria-label*="Verification Code Digit 1" i]',
        'input[data-index="0"]',
        'input.form-security-code-input',
    ])
    if d1 is not None:
        d1.click(timeout=5000)
        _sleep(0.15, 0.3)
        for idx, ch in enumerate(digits):
            target = _first_visible(auth_frame, [
                f'input[aria-label*="Digit {idx + 1}" i]',
                f'input[data-index="{idx}"]',
            ])
            if target is not None:
                try:
                    target.fill(ch)
                except Exception:
                    target.click(timeout=3000)
                    page.keyboard.type(ch)
            else:
                page.keyboard.type(ch)
            _sleep(0.08, 0.2)
    else:
        page.keyboard.type(digits)


SIGN_IN_SELECTORS = [
    'ui-button:has-text("Sign In")',
    'button:has-text("Sign In")',
    '[role="button"]:has-text("Sign In")',
    'a:has-text("Sign In")',
]


def _has_sign_in_prompt(page) -> bool:
    _, sign_in_btn = _find_in_frames(page, SIGN_IN_SELECTORS)
    if sign_in_btn is not None:
        return True
    _, auth_input = _find_in_frames(
        page,
        ['#account_name_text_field', '#password_text_field', 'input[aria-label*="Verification Code Digit 1" i]'],
        url_hint="idmsa.apple.com",
    )
    return auth_input is not None


def _is_signed_in_icloud(page) -> bool:
    """Strictly verify an authenticated iCloud session (never match logged-out promo text)."""
    if _has_sign_in_prompt(page):
        return False
    if _find_frame_by_url(page, "idmsa.apple.com") is not None:
        return False
    if _find_frame_by_url(page, "applications/hidemyemail") is not None:
        return True
    if _find_frame_by_url(page, "applications/mail2") is not None:
        return True
    # Authenticated iCloud dashboard header controls (only rendered once signed in)
    _, auth_header = _find_in_frames(page, [
        'header ui-button[aria-label*="Quick Actions" i]',
        'header ui-button[aria-label*="Account Settings" i]',
        'header ui-button[aria-label*="App Launcher" i]',
    ])
    return auth_header is not None


def _ensure_signed_in(page, email: str, password: str, two_fa_code_path: Path):
    report_status("opening", "Opening iCloud Mail...")
    page.goto("https://www.icloud.com/mail/", wait_until="domcontentloaded", timeout=60000)

    # Wait up to 15s for either the logged-out "Sign In" button / auth iframe OR
    # an authenticated mail2/hidemyemail iframe from saved session cookies.
    deadline = time.monotonic() + 15.0
    sign_in_btn = None
    auth_visible = False
    while time.monotonic() < deadline:
        _, sign_in_btn = _find_in_frames(page, SIGN_IN_SELECTORS)
        _, auth_email = _find_in_frames(page, ['#account_name_text_field'], url_hint="idmsa.apple.com")
        if sign_in_btn is not None or auth_email is not None:
            auth_visible = auth_email is not None
            break
        if _is_signed_in_icloud(page):
            report_status("session_connected", f"Restored saved iCloud session for {email}.")
            return
        _safe_wait(page, 400)

    # If /mail/ landed on an unexpected page without Sign In or an active session,
    # fall back to the main https://www.icloud.com/ home page to click Sign In.
    if sign_in_btn is None and not auth_visible and not _is_signed_in_icloud(page):
        report_status("opening", "Returning to main iCloud page to sign in...")
        page.goto("https://www.icloud.com/", wait_until="domcontentloaded", timeout=60000)
        fallback_deadline = time.monotonic() + 12.0
        while time.monotonic() < fallback_deadline:
            _, sign_in_btn = _find_in_frames(page, SIGN_IN_SELECTORS)
            _, auth_email = _find_in_frames(page, ['#account_name_text_field'], url_hint="idmsa.apple.com")
            if sign_in_btn is not None or auth_email is not None:
                auth_visible = auth_email is not None
                break
            if _is_signed_in_icloud(page):
                report_status("session_connected", f"Restored saved iCloud session for {email}.")
                return
            _safe_wait(page, 400)

    if sign_in_btn is None and not auth_visible and _is_signed_in_icloud(page):
        report_status("session_connected", f"Restored saved iCloud session for {email}.")
        return

    report_status("signing_in", f"Signing into Apple account {email}...")
    if sign_in_btn is not None and not auth_visible:
        try:
            sign_in_btn.scroll_into_view_if_needed(timeout=4000)
        except Exception:
            pass
        try:
            sign_in_btn.click(timeout=10000)
        except Exception:
            sign_in_btn.click(timeout=10000, force=True)
        _sleep(0.8, 1.5)

    # Wait for Apple auth iframe (#account_name_text_field)
    auth_frame = None
    email_input = None
    deadline = time.monotonic() + 30.0
    while time.monotonic() < deadline:
        auth_frame, email_input = _find_in_frames(page, ['#account_name_text_field'], url_hint="idmsa.apple.com")
        if email_input is not None:
            break
        if _is_signed_in_icloud(page):
            report_status("session_connected", f"Connected to iCloud as {email}.")
            return
        # If Sign In button is still sitting on screen, click it once more
        _, retry_btn = _find_in_frames(page, SIGN_IN_SELECTORS)
        if retry_btn is not None:
            try:
                retry_btn.click(timeout=5000, force=True)
                _sleep(0.8, 1.2)
            except Exception:
                pass
        _safe_wait(page, 400)

    if email_input is None or auth_frame is None:
        raise RuntimeError("Apple sign-in form did not load.")

    email_input.click(timeout=5000)
    _sleep(0.2, 0.4)
    email_input.fill("")
    email_input.press_sequentially(email, delay=random.randint(35, 85))
    _sleep(0.3, 0.6)

    cont_btn = _first_visible(auth_frame, ['#sign-in', 'button[id="sign-in"]'])
    if cont_btn is not None:
        cont_btn.click(timeout=5000)
    else:
        page.keyboard.press("Enter")

    # Wait for password field
    pw_input = None
    deadline = time.monotonic() + 25.0
    while time.monotonic() < deadline:
        auth_frame, pw_input = _find_in_frames(page, ['#password_text_field'], url_hint="idmsa.apple.com")
        if pw_input is not None:
            break
        # Some Apple accounts show a "Continue with Password" button first
        _, cont_pw = _find_in_frames(page, ['button:has-text("Continue with Password")', '#continue-password'], url_hint="idmsa.apple.com")
        if cont_pw is not None:
            cont_pw.click(timeout=5000)
            _sleep(0.4, 0.8)
        _safe_wait(page, 400)

    if pw_input is None or auth_frame is None:
        raise RuntimeError("Apple password input did not appear.")

    pw_input.click(timeout=5000)
    _sleep(0.2, 0.4)
    pw_input.fill("")
    pw_input.press_sequentially(password, delay=random.randint(35, 85))
    _sleep(0.3, 0.6)

    # Check "Keep me signed in" so persistent cookies keep the account connected
    try:
        rem_box = _first_visible(auth_frame, ['#remember-me'])
        if rem_box is not None and not rem_box.is_checked():
            rem_label = _first_visible(auth_frame, ['#remember-me-label'])
            if rem_label is not None:
                rem_label.click(timeout=3000)
            else:
                rem_box.check(timeout=3000)
            _sleep(0.2, 0.4)
    except Exception:
        pass

    sign_btn = _first_visible(auth_frame, ['#sign-in', 'button[id="sign-in"]'])
    if sign_btn is not None:
        sign_btn.click(timeout=5000)
    else:
        page.keyboard.press("Enter")

    # Wait for 2FA prompt, Trust prompt, signed-in state, or credentials error
    two_fa_attempts = 0
    deadline = time.monotonic() + 35.0
    while time.monotonic() < deadline:
        if _is_signed_in_icloud(page):
            report_status("session_connected", f"Connected to iCloud as {email}.")
            return

        # Check for invalid credentials banner
        _, err_node = _find_in_frames(page, ['#errMsg', '.form-message-wrapper .form-message', '[role="alert"]'], url_hint="idmsa.apple.com")
        if err_node is not None:
            try:
                err_txt = (err_node.inner_text() or "").strip()
            except Exception:
                err_txt = ""
            if err_txt and any(k in err_txt.lower() for k in ("incorrect", "locked", "disabled", "not valid", "cannot sign in")):
                raise RuntimeError(f"Apple sign-in rejected: {err_txt}")

        # Check for Trust This Browser button
        trust_frame, trust_btn = _find_in_frames(page, [
            'button:has-text("Trust")',
            'button[id*="trust" i]',
        ], url_hint="idmsa.apple.com")
        if trust_btn is not None:
            report_status("trusting", "Clicking Trust Browser to save iCloud session...")
            trust_btn.click(timeout=5000)
            _sleep(1.0, 2.0)
            deadline = time.monotonic() + 30.0
            continue

        # Check for 6-digit 2FA verification code inputs
        code_frame, code_input = _find_in_frames(page, [
            'input[aria-label*="Verification Code Digit 1" i]',
            'input.form-security-code-input',
            'input[data-index="0"]',
        ], url_hint="idmsa.apple.com")
        if code_input is not None and code_frame is not None:
            two_fa_attempts += 1
            if two_fa_attempts > 4:
                raise RuntimeError("Apple 2FA verification failed after multiple attempts.")
            try:
                two_fa_code_path.unlink(missing_ok=True)
            except Exception:
                pass
            prompt_msg = (
                "Enter the 6-digit Apple verification code sent to your device or phone."
                if two_fa_attempts == 1
                else "Code did not work — enter the 6-digit Apple verification code again."
            )
            report_status("2fa_required", prompt_msg)
            code = _wait_for_two_fa_code(page, two_fa_code_path, timeout_sec=300.0)
            report_status("2fa_submitting", "Submitting 6-digit Apple verification code...")
            _enter_verification_code(code_frame, page, code)
            _sleep(1.5, 2.5)
            # Extend deadline after submitting code so Trust button / redirect has plenty of time
            deadline = time.monotonic() + 30.0
            continue

        _safe_wait(page, 400)

    if _is_signed_in_icloud(page):
        report_status("session_connected", f"Connected to iCloud as {email}.")
        return
    raise RuntimeError("iCloud sign-in did not complete in time.")


def _open_hide_my_email_frame(page, email: str = "", password: str = "", two_fa_code_path: Path | None = None):
    """Ensure the Hide My Email app iframe (applications/hidemyemail) is open and return it."""
    hme_frame = _find_frame_by_url(page, "applications/hidemyemail")
    if hme_frame is not None:
        return hme_frame

    # If we ended up on a logged-out page, go back to /mail/ and sign in first
    if _has_sign_in_prompt(page) and email and password and two_fa_code_path is not None:
        _ensure_signed_in(page, email, password, two_fa_code_path)

    # First try opening via the header quick-actions '+' menu on mail2 (matches the recording)
    mail_frame = _find_frame_by_url(page, "applications/mail2")
    if mail_frame is not None:
        try:
            plus_btn = None
            wait_plus = time.monotonic() + 8.0
            while time.monotonic() < wait_plus:
                mail_frame = _find_frame_by_url(page, "applications/mail2") or mail_frame
                plus_btn = _first_visible(mail_frame, [
                    'ui-main-pane > header > div:nth-of-type(2) > ui-button:nth-of-type(2)',
                    'header ui-button[aria-label*="Quick Actions" i]',
                    'header ui-button[aria-label*="Apps" i]',
                ])
                if plus_btn is not None:
                    break
                _safe_wait(page, 400)
            if plus_btn is not None:
                report_status("navigating", "Opening Hide My Email from iCloud header menu...")
                plus_btn.click(timeout=5000)
                _sleep(0.5, 1.0)
                menu_item = _first_visible(page, [
                    'ui-menu ui-menu-item:has-text("Hide My Email")',
                    'text=Hide My Email',
                ])
                if menu_item is not None:
                    menu_item.click(timeout=5000)
                    wait_end = time.monotonic() + 12.0
                    while time.monotonic() < wait_end:
                        hme_frame = _find_frame_by_url(page, "applications/hidemyemail")
                        if hme_frame is not None:
                            return hme_frame
                        _safe_wait(page, 400)
        except Exception:
            pass

    hme_frame = _find_frame_by_url(page, "applications/hidemyemail")
    if hme_frame is not None:
        return hme_frame

    report_status("navigating", "Opening iCloud+ Hide My Email...")
    page.goto("https://www.icloud.com/icloudplus/", wait_until="domcontentloaded", timeout=60000)
    deadline = time.monotonic() + 25.0
    clicked_card = False
    while time.monotonic() < deadline:
        hme_frame = _find_frame_by_url(page, "applications/hidemyemail")
        if hme_frame is not None:
            return hme_frame
        if _has_sign_in_prompt(page):
            if email and password and two_fa_code_path is not None:
                _ensure_signed_in(page, email, password, two_fa_code_path)
                page.goto("https://www.icloud.com/icloudplus/", wait_until="domcontentloaded", timeout=60000)
                deadline = time.monotonic() + 25.0
                clicked_card = False
                continue
            raise RuntimeError("iCloud session is signed out. Sign in required.")
        if not clicked_card:
            _, card = _find_in_frames(page, [
                'button:has-text("Hide My Email")',
                '[aria-label*="Hide My Email" i]',
                'text=Hide My Email',
            ])
            if card is not None:
                try:
                    card.click(timeout=5000)
                    clicked_card = True
                    _sleep(1.0, 2.0)
                except Exception:
                    pass
        _safe_wait(page, 500)

    raise RuntimeError("Could not open iCloud+ Hide My Email. Confirm this Apple account has an active iCloud+ subscription.")


def _find_add_hme_button(hme_frame):
    # Exact button recorded in icloud-recording-20261210-084654 + accessible fallbacks
    btn = _first_visible(hme_frame, [
        'button[aria-label*="Add" i]',
        'button[aria-label*="Create" i]',
        'button[title*="Add" i]',
        'div > div:nth-of-type(1) > div > div:nth-of-type(2) > button',
    ])
    if btn is not None:
        return btn
    # Fallback: find the '+' SVG button beside the search button inside the HME header
    try:
        buttons = hme_frame.locator("button")
        cnt = buttons.count()
        for i in range(min(cnt, 20)):
            b = buttons.nth(i)
            try:
                if not b.is_visible():
                    continue
                aria = (b.get_attribute("aria-label") or "").lower()
                txt = (b.inner_text() or "").strip().lower()
                if "add" in aria or "create" in aria or "new" in aria or txt == "+":
                    return b
            except Exception:
                continue
    except Exception:
        pass
    return None


def _extract_email_from_json(obj) -> str | None:
    if isinstance(obj, dict):
        for key in ("hme", "email", "address"):
            val = obj.get(key)
            if isinstance(val, str):
                m = ICLOUD_EMAIL_RE.search(val)
                if m:
                    return m.group(1).lower()
        for val in obj.values():
            found = _extract_email_from_json(val)
            if found:
                return found
    elif isinstance(obj, list):
        for item in obj:
            found = _extract_email_from_json(item)
            if found:
                return found
    return None


def _create_single_hide_my_email(
    page,
    label: str,
    email: str = "",
    password: str = "",
    two_fa_code_path: Path | None = None,
) -> str:
    hme_frame = _open_hide_my_email_frame(page, email, password, two_fa_code_path)

    captured = {"generated": None, "reserved": None, "error": None}

    def on_response(resp):
        try:
            url = (resp.url or "").lower()
            if "/v1/hme/generate" in url or "/v1/hme/reserve" in url:
                status = resp.status
                body_text = ""
                try:
                    body_text = resp.text() or ""
                except Exception:
                    pass
                parsed = None
                try:
                    parsed = json.loads(body_text) if body_text else None
                except Exception:
                    parsed = None
                if status >= 400 or (isinstance(parsed, dict) and parsed.get("success") is False):
                    err = ""
                    if isinstance(parsed, dict):
                        err_obj = parsed.get("error") or {}
                        err = str(err_obj.get("errorMessage") or err_obj.get("reason") or parsed.get("reason") or f"HTTP {status}")
                    else:
                        err = f"HTTP {status}"
                    captured["error"] = err
                    return
                addr = _extract_email_from_json(parsed) if parsed else None
                if not addr and body_text:
                    m = ICLOUD_EMAIL_RE.search(body_text)
                    if m:
                        addr = m.group(1).lower()
                if addr:
                    if "/v1/hme/generate" in url:
                        captured["generated"] = addr
                    elif "/v1/hme/reserve" in url:
                        captured["reserved"] = addr
        except Exception:
            pass

    page.on("response", on_response)
    try:
        # Wait for '+' button to be visible inside Hide My Email modal
        add_btn = None
        deadline = time.monotonic() + 20.0
        while time.monotonic() < deadline:
            hme_frame = _find_frame_by_url(page, "applications/hidemyemail") or hme_frame
            add_btn = _find_add_hme_button(hme_frame)
            if add_btn is not None:
                break
            # If we are still on a confirmation screen, click Back first
            back_btn = _first_visible(hme_frame, ['button:has-text("Back")'])
            if back_btn is not None:
                try:
                    back_btn.click(timeout=3000)
                    _sleep(0.8, 1.4)
                except Exception:
                    pass
            _safe_wait(page, 400)

        if add_btn is None:
            raise RuntimeError("Could not locate the '+' button inside Hide My Email.")

        report_status("generating", "Generating a new Hide My Email address...")
        add_btn.click(timeout=10000)

        # Wait for the Create New Address modal & label input
        label_input = None
        deadline = time.monotonic() + 20.0
        while time.monotonic() < deadline:
            if captured["error"]:
                raise RuntimeError(f"Apple Hide My Email generate error: {captured['error']}")
            label_input = _first_visible(hme_frame, [
                'input[name="hme-label"]',
                'input[id^="form-textbox-"]',
                'input[placeholder*="Label" i]',
                'input[aria-label*="Label" i]',
                'input[type="text"]',
            ])
            if label_input is not None:
                break
            _safe_wait(page, 350)

        if label_input is None:
            raise RuntimeError("Hide My Email 'Create New Address' form did not appear.")

        _sleep(0.5, 1.0)
        # Fallback DOM read of generated email if response listener missed it
        if not captured["generated"]:
            try:
                body_txt = hme_frame.locator("body").inner_text(timeout=3000) or ""
                m = ICLOUD_EMAIL_RE.search(body_txt)
                if m:
                    captured["generated"] = m.group(1).lower()
            except Exception:
                pass

        label_input.click(timeout=5000)
        _sleep(0.2, 0.4)
        label_input.fill("")
        label_input.press_sequentially(label, delay=random.randint(35, 80))
        _sleep(0.4, 0.8)

        create_btn = _first_visible(hme_frame, [
            'button:has-text("Create email address")',
            'fieldset button:nth-of-type(2)',
        ])
        if create_btn is None:
            raise RuntimeError("Could not find 'Create email address' button.")

        report_status("creating", f"Creating Hide My Email under '{label}'...")
        create_btn.click(timeout=10000)

        # Wait for reserve API 200 or 'Copy email address' confirmation screen
        deadline = time.monotonic() + 25.0
        copy_btn = None
        while time.monotonic() < deadline:
            if captured["error"]:
                raise RuntimeError(f"Apple Hide My Email reserve error: {captured['error']}")
            copy_btn = _first_visible(hme_frame, ['button:has-text("Copy email address")'])
            if copy_btn is not None and (captured["reserved"] or captured["generated"]):
                break
            _safe_wait(page, 350)

        final_email = captured["reserved"] or captured["generated"]
        if not final_email:
            try:
                body_txt = hme_frame.locator("body").inner_text(timeout=3000) or ""
                m = ICLOUD_EMAIL_RE.search(body_txt)
                if m:
                    final_email = m.group(1).lower()
            except Exception:
                pass

        if not final_email:
            raise RuntimeError("Hide My Email creation did not return an @icloud.com address.")

        # Click "Copy email address" and then "Back" to match the recorded flow cleanly
        if copy_btn is not None:
            try:
                _sleep(0.3, 0.7)
                copy_btn.click(timeout=5000)
            except Exception:
                pass

        _sleep(0.4, 0.8)
        back_btn = _first_visible(hme_frame, ['button:has-text("Back")'])
        if back_btn is not None:
            try:
                back_btn.click(timeout=5000)
                _sleep(0.8, 1.5)
            except Exception:
                pass

        return final_email
    finally:
        try:
            page.remove_listener("response", on_response)
        except Exception:
            pass


def _enter_browser(proxy_config, profile_dir: Path, hide_browser: bool, seed: int):
    profile_dir.mkdir(parents=True, exist_ok=True)
    if HAS_INVISIBLE:
        use_win_park = (sys.platform == "win32" and hide_browser)
        pw_headless = False if use_win_park else hide_browser
        kwargs = {
            "seed": seed,
            "headless": bool(pw_headless),
            "proxy": proxy_config,
            "locale": "en-US",
            "timezone": "",
            "extra_prefs": _firefox_prefs(),
            "profile_dir": profile_dir,
        }
        ctx_mgr = InvisiblePlaywright(**kwargs)
        try:
            return ("invisible", ctx_mgr, ctx_mgr.__enter__())
        except Exception as first_err:
            if proxy_config is None:
                kwargs["timezone"] = _detect_local_iana_timezone()
                ctx_mgr2 = InvisiblePlaywright(**kwargs)
                try:
                    return ("invisible", ctx_mgr2, ctx_mgr2.__enter__())
                except Exception:
                    raise first_err
            raise

    if sync_playwright is None:
        raise RuntimeError("No browser engine available (invisible_playwright and playwright both missing).")

    pw_mgr = sync_playwright()
    pw = pw_mgr.__enter__()
    launch_kw = {
        "headless": False if (sys.platform == "win32" and hide_browser) else hide_browser,
        "firefox_user_prefs": _firefox_prefs(),
        "locale": "en-US",
        "timezone_id": _detect_local_iana_timezone(),
    }
    if proxy_config:
        launch_kw["proxy"] = proxy_config
    ctx = pw.firefox.launch_persistent_context(str(profile_dir), **launch_kw)
    return ("playwright", (pw_mgr, ctx), ctx)


def _exit_browser(kind, handle):
    try:
        if kind == "invisible":
            handle.__exit__(None, None, None)
        else:
            pw_mgr, ctx = handle
            try:
                ctx.close()
            except Exception:
                pass
            try:
                pw_mgr.__exit__(None, None, None)
            except Exception:
                pass
    except Exception:
        pass


def run_icloud_hme(config: dict):
    email = (config.get("email") or "").strip()
    password = (config.get("password") or "").strip()
    label = (config.get("label") or "Habibi Cart").strip() or "Habibi Cart"
    proxy_config = parse_proxy(config.get("proxy"))
    hide_browser = bool(config.get("headless", True))
    show_signal_path = config.get("showBrowserSignalPath")
    two_fa_code_path = Path(config["twoFaCodePath"])
    profile_dir = Path(config["profileDir"]).resolve()
    account_id = (config.get("accountId") or email or "icloud").strip()

    raw_ts = config.get("existingTimestamps") or []
    timestamps: list[float] = []
    for ts in raw_ts:
        try:
            val = float(ts)
            if val > 1e12:
                val = val / 1000.0
            timestamps.append(val)
        except Exception:
            pass

    if not email or not password:
        raise ValueError("Apple iCloud account requires both email and password.")

    slot_index = max(0, int(config.get("slotIndex") or 0))
    window_ctrl = BrowserWindowController(
        hide_initially=(sys.platform in ("win32", "darwin") and hide_browser),
        show_signal_path=show_signal_path,
        slot_index=slot_index,
    )
    window_ctrl.start()

    kind = None
    handle = None
    try:
        report_status("starting", f"Launching browser for {email}...")
        # On macOS launch headed and hide via System Events so Show Browser can reveal the window.
        pw_hide = False if sys.platform == "darwin" else hide_browser
        kind, handle, ctx = _enter_browser(proxy_config, profile_dir, pw_hide, seed=_seed_for(account_id))
        page = ctx.pages[0] if ctx.pages else ctx.new_page()

        _ensure_signed_in(page, email, password, two_fa_code_path)
        _open_hide_my_email_frame(page, email, password, two_fa_code_path)

        while True:
            wait_sec, hourly_count = _compute_next_delay_seconds(timestamps)
            if wait_sec > 0:
                next_at = _format_local_clock(time.time() + wait_sec)
                report_status(
                    "cooldown",
                    f"Cooldown for {_format_wait(wait_sec)} — next HME at {next_at} ({hourly_count}/{MAX_PER_HOUR} this hour).",
                )
                deadline = time.monotonic() + wait_sec
                last_heartbeat = time.monotonic()
                while True:
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        break
                    # Periodic 60s heartbeat keeps the desktop silence watchdog alive across 60m Apple cooldowns.
                    if time.monotonic() - last_heartbeat >= 60.0:
                        last_heartbeat = time.monotonic()
                        report_status(
                            "cooldown",
                            f"Cooldown active ({_format_wait(remaining)} left) — next HME at {next_at} ({hourly_count}/{MAX_PER_HOUR} this hour).",
                        )
                    _safe_wait(page, int(min(1000, max(200, remaining * 1000))))

            try:
                created_email = _create_single_hide_my_email(page, label, email, password, two_fa_code_path)
            except Exception as exc:
                msg = str(exc)
                low = msg.lower()
                if "closed" in low or "window was closed" in low:
                    raise
                if any(k in low for k in ("limit", "too many", "try again later", "429", "rate")):
                    # Back off 15 minutes on an Apple-side hourly limit response
                    backoff = 15 * 60.0
                    next_at = _format_local_clock(time.time() + backoff)
                    report_status(
                        "cooldown",
                        f"Apple rate limit reached — cooldown for {_format_wait(backoff)}, next HME at {next_at}.",
                    )
                    end_backoff = time.monotonic() + backoff
                    last_heartbeat = time.monotonic()
                    while time.monotonic() < end_backoff:
                        rem = end_backoff - time.monotonic()
                        if time.monotonic() - last_heartbeat >= 60.0:
                            last_heartbeat = time.monotonic()
                            report_status(
                                "cooldown",
                                f"Apple rate-limit cooldown ({_format_wait(rem)} left) — next HME at {next_at}.",
                            )
                        _safe_wait(page, int(min(1000, max(200, rem * 1000))))
                    continue
                raise

            now_s = time.time()
            timestamps.append(now_s)
            # Prune timestamps older than 1 hour
            timestamps = [t for t in timestamps if t > now_s - WINDOW_SECONDS]
            report_hme_created(created_email, label, int(now_s * 1000))
            report_status(
                "hme_created",
                f"Created {created_email} ({len(timestamps)}/{MAX_PER_HOUR} this hour).",
            )
    finally:
        if kind is not None:
            _exit_browser(kind, handle)
        window_ctrl.stop()


def main():
    parser = argparse.ArgumentParser(description="Apple iCloud+ Hide My Email worker")
    parser.add_argument("--config", help="Path to JSON task configuration file")
    args = parser.parse_args()

    config = {}
    if args.config and Path(args.config).exists():
        try:
            config = json.loads(Path(args.config).read_text(encoding="utf-8"))
        except Exception as exc:
            report_status("error", f"Could not read config: {exc}")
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
        report_status("error", "Missing iCloud Hide My Email task config.")
        sys.exit(1)

    try:
        run_icloud_hme(config)
    except Exception as exc:
        report_status("failed", f"{type(exc).__name__}: {exc}")
        sys.exit(1)


if __name__ == "__main__":
    main()
