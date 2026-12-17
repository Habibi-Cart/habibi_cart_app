#!/usr/bin/env python3
"""
Automated Outlook account creation worker using invisible_playwright / playwright.
Dynamically takes task configuration (JSON) for identity, proxy, credentials, and IMAP verification.
"""

import argparse
from calendar import month_name
import ctypes
from contextlib import contextmanager
from datetime import date, datetime, timedelta, timezone
from email import message_from_bytes
from email.header import decode_header, make_header
from email.utils import getaddresses, parsedate_to_datetime
import hashlib
import imaplib
import json
import os
from pathlib import Path
import random
import re
import shutil
import subprocess
import sys
import threading
import time
import urllib.request
from urllib.parse import parse_qsl, quote, urlencode, urlsplit, urlunsplit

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
    from camoucat import Camoucat
    HAS_CAMOUCAT = True
except Exception:
    Camoucat = None
    HAS_CAMOUCAT = False

try:
    from patchright.sync_api import (
        Locator as PatchrightLocator,
        expect as patchright_expect,
        sync_playwright as patchright_sync_playwright,
    )
    HAS_PATCHRIGHT = True
except Exception:
    PatchrightLocator = None
    patchright_expect = None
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


def _load_engine_sync_types():
    """The engine's own ``Locator``/``expect``, or ``(None, None)`` when unavailable.

    ``invisible_playwright.sync_api`` re-exports only the launcher and its error classes, so the
    types needed to recognise and await the engine's locators live in the bundled ``_pw``
    package. That path is private - an upgrade may move it - so the import is one guarded
    function instead of module-level statements that would take the whole worker down with it.
    ``expect()`` below still works through ``playwright.sync_api`` if it ever moves.
    """
    try:
        from invisible_playwright._pw.sync_api import Locator as _Locator
        from invisible_playwright._pw.sync_api import expect as _expect

        return _Locator, _expect
    except Exception:
        return None, None


InvisibleLocator, invisible_expect = _load_engine_sync_types() if HAS_INVISIBLE else (None, None)

try:
    from playwright.sync_api import sync_playwright
    from playwright.sync_api import expect as playwright_expect
except Exception:
    sync_playwright = None
    playwright_expect = None

MONTH_NAMES = list(month_name)

SIGNUP_BLOCK_TEXT = re.compile(
    r"^\s*(?:Account\s+creation\s+(?:has\s+been|is)\s+blocked[.!]?|"
    r"We\s+(?:have\s+)?detected\s+some\s+unusual\s+activity\s+and\s+(?:have\s+)?"
    r"blocked\s+(?:the\s+creation\s+of\s+this\s+account|"
    r"this\s+account\s+creation\s+process)[.!]?)\s*$",
    re.IGNORECASE,
)

CAPTCHA_IFRAME_RE = re.compile(r"arkose|funcaptcha|captcha|challenge", re.IGNORECASE)
SIGNUP_DESTINATION_RE = re.compile(r"^https://signup\.live\.com/", re.IGNORECASE)
VERIFICATION_CODE_RE = re.compile(r"\b(\d{6,8})\b")

# Firefox preferences to suppress Windows taskbar pin prompt ("Would you like to pin Nightly to your taskbar?")
# and browser password manager / autofill popups ("Save password?").
BROWSER_EXTRA_PREFS = {
    # Suppress Nightly/Firefox Windows taskbar pin, default-browser, and onboarding prompts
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
    # Suppress browser "Save password?" and form autofill popups
    "signon.rememberSignons": False,
    "signon.autofillForms": False,
    "signon.generation.enabled": False,
    "signon.management.page.breach-alerts.enabled": False,
    "signon.firefoxRelay.feature": "disabled",
    "extensions.formautofill.creditCards.enabled": False,
    "extensions.formautofill.addresses.enabled": False,
    # `locale="en-US"` (see _enter_invisible) is the ONE source of the language identity:
    # invisible_core derives `navigator.languages`, the locale prefs and the q-valued
    # `Accept-Language` header from it. `extra_prefs` is applied last and overrides that, so
    # setting `intl.accept_languages` / `intl.locale.requested` here would be a second source
    # of truth that silently wins - and would make a future `locale="auto"` a no-op. Left out
    # on purpose. `javascript.use_us_english_locale` is a formatting-only pref the engine never
    # writes, so it cannot split the header from `navigator.languages`.
    "javascript.use_us_english_locale": True,
    # Keep the parked (moved off-screen) window rendering like a foreground window.
    # Firefox occlusion tracking + background timer throttling stall the CAPTCHA
    # "press & hold" progress animation, which makes holds look too short.
    "widget.windows.window_occlusion_tracking.enabled": False,
    "widget.windows.window_occlusion_tracking.max_optimized_window_size": 0,
    "widget.windows.window_occlusion_tracking.min_optimized_window_size": 0,
    "dom.min_background_timeout_value": 4,
    "dom.timeout.enable_budget_timer_throttling": False,
    "dom.timeout.background_throttling_max_budget": -1,
    # navigator.buildID: the patched Firefox reports a stale 2018 juggler default
    # ("20181001000000") while the UA claims Firefox 159.0 (~2026). That 7.5-yr gap is a
    # value-level tell the MSA/HUMAN risk gate can flag. Pin it to the binary's real BuildID
    # (invisible_core seal.json: 20261119174916) so buildID and UA agree.
    "general.buildID.override": "20261119174916",
}


# ---------------------------------------------------------------------------
# Stealth environment: one coherent 1080p desktop on every signup
# ---------------------------------------------------------------------------
# Pin the SCREEN, not a context viewport: invisible_core derives the matching maximized
# window from it (screen 1920x1080, availHeight 1032, content viewport 1920x947 at dpr 1).
# Handing the context a `viewport=` that contradicts screen.width is itself a fingerprint
# tell (invisible_playwright/launcher.py warns about exactly that), so the pin is the only
# geometry override used on the stealth path.
SIGNUP_SCREEN_PIN = {"screen.width": 1920, "screen.height": 1080, "screen.dpr": 1}

# A fixed 1080p desktop for every account is itself a cross-account cluster signal. invisible_core
# derives the matching maximized window / avail / viewport from the pin, so varying the pin keeps
# the geometry coherent while making each attempt a different machine. The single-pin value above is
# kept as the constant and fallback (see `_enter_invisible`).
SCREEN_PIN_OPTIONS = (
    {"screen.width": 1920, "screen.height": 1080, "screen.dpr": 1},
    {"screen.width": 1600, "screen.height": 900, "screen.dpr": 1},
    {"screen.width": 1536, "screen.height": 864, "screen.dpr": 1},
    {"screen.width": 1440, "screen.height": 900, "screen.dpr": 1},
    {"screen.width": 1680, "screen.height": 1050, "screen.dpr": 1},
    {"screen.width": 1366, "screen.height": 768, "screen.dpr": 1},
)


def _fresh_screen_pin():
    """A random screen pin for one attempt: each browser presents different geometry."""
    return dict(random.choice(SCREEN_PIN_OPTIONS))


# The standard-Playwright fallback cannot spoof `screen`, so it is given the same literal
# geometry instead of inheriting whatever panel the host happens to have.
SIGNUP_VIEWPORT = {"width": 1920, "height": 1080}

# The UA must be the one the stealth engine actually presents. invisible_core derives it
# from the patched Firefox build, so importing it keeps the UA and the fingerprint in sync.
try:
    from invisible_core.constants import USER_AGENT as ENGINE_FIREFOX_UA
except Exception:  # invisible_core missing (only possible if invisible_playwright failed to import)
    ENGINE_FIREFOX_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:159.0) Gecko/20100101 Firefox/159.0"

# The engine build this worker's evidence was gathered on. Releases <= 0.62.0 are MIT; anything
# newer is PolyForm Noncommercial, and `ensureSignupPython` installs invisible-playwright
# unpinned on every start - so the engine can change between two runs without either one saying
# so. The worker therefore reports what it actually loaded and warns when it is not this build,
# which is what makes "the results changed" attributable to an engine bump, not the proxy pool.
STEALTH_TESTED_WRAPPER = "0.57.1"
STEALTH_TESTED_CORE = "67.79.0"


def _module_version(name):
    try:
        module = __import__(name)
    except Exception:
        return ""
    return str(getattr(module, "__version__", "") or "").strip()


def stealth_runtime_label():
    """``wrapper 0.57.1 | core 67.79.0 | engine firefox-67 (Firefox 159.0)``, or engine text."""
    if HAS_CAMOUCAT:
        return f"camoucat {_module_version('camoucat') or 'unknown'} (current Firefox, fpgen fingerprint)"
    if not HAS_INVISIBLE:
        return "stock-playwright (invisible-playwright not installed)"
    engine = ""
    upstream = ""
    try:
        from invisible_core import constants as core_constants

        engine = str(getattr(core_constants, "BINARY_VERSION", "") or "").strip()
        upstream = str(getattr(core_constants, "FIREFOX_UPSTREAM_VERSION", "") or "").strip()
    except Exception:
        engine = ""
        upstream = ""
    parts = [
        f"wrapper {_module_version('invisible_playwright') or 'unknown'}",
        f"core {_module_version('invisible_core') or 'unknown'}",
    ]
    if engine:
        parts.append(f"engine {engine}" + (f" (Firefox {upstream})" if upstream else ""))
    return " | ".join(parts)


def stealth_runtime_drift():
    """A warning when the loaded engine is not the build this worker was validated on."""
    if not HAS_INVISIBLE:
        return None
    changed = []
    wrapper = _module_version("invisible_playwright")
    core = _module_version("invisible_core")
    if wrapper and wrapper != STEALTH_TESTED_WRAPPER:
        changed.append(f"invisible-playwright {wrapper} != pinned {STEALTH_TESTED_WRAPPER}")
    if core and core != STEALTH_TESTED_CORE:
        changed.append(f"invisible_core {core} != pinned {STEALTH_TESTED_CORE}")
    if not changed:
        return None
    return "; ".join(changed) + " - a fingerprint change may be the engine's, not the proxy's."


def report_stealth_runtime():
    """Emit the engine identity once per run, and a warning if it drifted from the pin."""
    report_status("stealth_runtime", stealth_runtime_label())
    drift = stealth_runtime_drift()
    if drift:
        report_status("stealth_drift", drift)


# Stock-Firefox fallback only. The stealth engine's patched build already reports
# `navigator.webdriver === false` natively, and a JS `get: () => false` replaces a native
# accessor with a script-defined one (`Object.getOwnPropertyDescriptor(Navigator.prototype,
# 'webdriver')` loses its native shape), which is itself a tell - so the engine path must
# never install this. It is applied only by `run_with_standard_playwright()`, i.e. when the
# stealth launcher could not start at all, so a degraded dev run can still complete.
STOCK_FALLBACK_INIT_SCRIPT = r"""
(() => {
  try {
    if (navigator.webdriver !== false) {
      Object.defineProperty(Navigator.prototype, "webdriver", {
        get: () => false,
        configurable: true,
      });
    }
  } catch (_) {}
})();
"""


# ---------------------------------------------------------------------------
# Machine identity: one persistent, pre-warmed Firefox profile per account
# ---------------------------------------------------------------------------
# Microsoft's account-creation risk engine scores the MACHINE that asks, not only the IP.
# invisible_playwright draws canvas/WebGL/audio/fonts/GPU/screen from an int31 seed, and a launch
# with neither `seed=` nor `profile_dir=` draws a FRESH seed every time
# (invisible_core.resolve_session_seed: "None = fresh random"). Outlook used to launch that way,
# so every attempt - and every retry 10s later - presented itself as a brand-new PC with an empty
# cookie jar, which is the highest-risk cohort a signup can arrive from. Walmart already launches
# this way (see walmart-signup-task.py: _enter_invisible / resolve_profile_dir / warm_shared_profile);
# this worker now does too.

PROFILE_SEED_FILE = "invisible-seed.json"

_RECORDINGS_ROOT = None


def _app_data_root():
    """Per-user application data directory, matching where the desktop app keeps its state."""
    if sys.platform == "win32":
        base = os.environ.get("APPDATA")
        return Path(base) if base else Path.home() / "AppData" / "Roaming"
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support"
    return Path(os.environ.get("XDG_DATA_HOME") or (Path.home() / ".local" / "share"))


def _get_recordings_dir(config=None):
    """Where the worker keeps persistent state (warm profiles, per-account copies).

    `runtimeDir` comes from the desktop app; without it (CLI warm-up runs) the directory falls
    back to the same place the app uses, never to the temp dir the worker body is extracted to.
    """
    global _RECORDINGS_ROOT
    if config and config.get("runtimeDir"):
        _RECORDINGS_ROOT = Path(config["runtimeDir"]).resolve() / "outlook-recordings"
    elif _RECORDINGS_ROOT is None:
        _RECORDINGS_ROOT = _app_data_root() / "Build-A-Habibi" / "outlook-recordings"
    _RECORDINGS_ROOT.mkdir(parents=True, exist_ok=True)
    return _RECORDINGS_ROOT


def _seed_for(key):
    """Stable int31 seed for a key (email, or email#attempt): same key -> same machine."""
    digest = hashlib.sha256((key or "outlook").strip().lower().encode("utf-8")).digest()
    seed = int.from_bytes(digest[:4], "big") & 0x7FFFFFFF
    return seed or 1


def _fresh_seed():
    """A fresh random int31 machine seed: every attempt is a brand-new fingerprint."""
    return random.randrange(1, 2**31)


def _profile_slug_for_email(email):
    normalized = (email or "").strip().lower()
    safe = re.sub(r"[^a-zA-Z0-9]+", "_", normalized).strip("_")[:28] or "acct"
    digest = hashlib.sha256(normalized.encode("utf-8")).hexdigest()[:10]
    return f"{safe}-{digest}"


def _profile_has_seed_record(profile_dir):
    try:
        return (Path(profile_dir) / PROFILE_SEED_FILE).is_file()
    except Exception:
        return False


def _profile_seed_copy(src, dst):
    """Seed a fresh per-account profile from the warm shared profile.

    Copies the state that makes a profile look aged (cookies, Local Storage, preferences,
    the consent/trust stores) while skipping regenerated caches and transient dirs. Any
    failure here is non-fatal: the caller still gets a usable (cold) profile directory.
    """
    if dst.exists():
        return True
    skip = shutil.ignore_patterns(
        "Cache", "Code Cache", "GPUCache", "DawnCache", "ShaderCache", "GrShaderCache",
        "Service Worker", "Crashpad", "component_crx_cache", "optimization_guide_*",
        "BrowserMetrics", "Segmentation Platform", "Safe Browsing Cookies",
        "SingletonLock", "SingletonSocket", "SingletonCookie", "DevToolsActivePort",
        "parent.lock", ".parentlock", "lock",
        # Never inherit the shared profile's machine: each account gets its own seed, or every
        # account in the batch would present the exact same hardware fingerprint.
        PROFILE_SEED_FILE,
    )
    try:
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copytree(str(src), str(dst), ignore=skip, dirs_exist_ok=True)
        return True
    except Exception:
        try:
            dst.mkdir(parents=True, exist_ok=True)
        except Exception:
            pass
        return False


def _clear_stale_profile_locks(profile_dir):
    """Remove Firefox/Chromium singleton files left behind by a crashed run.

    A stale `parent.lock` makes a persistent context fail with "profile is already in use",
    which would turn a good attempt into a fake infrastructure failure.
    """
    pdir = Path(profile_dir)
    if not pdir.exists():
        return
    for name in ("SingletonLock", "SingletonSocket", "SingletonCookie", "parent.lock", ".parentlock", "lock"):
        lock_file = pdir / name
        try:
            if lock_file.is_symlink() or lock_file.is_file():
                lock_file.unlink()
        except Exception:
            pass


def resolve_profile_dir(config, email, attempt=1):
    """Directory holding this attempt's persistent Firefox profile.

    ``profileMode`` (config):
      * ``per-account`` (default) - one directory per address, seeded from the warm shared
        profile on first use, so the state looks aged while each account keeps its own cookies.
      * ``shared`` - every account copies from one warm directory (never reuses it, or two
        accounts would share a cookie jar).
      * ``per-attempt`` - a fresh copy of the warm directory for every retry.

    Accounts scoped to one address stay stable across retries: the machine that returns 10
    seconds later is the SAME machine, which is what a real user's second look looks like.
    """
    explicit = config.get("profileDir")
    if explicit:
        return Path(explicit).resolve()

    mode = str(config.get("profileMode") or "per-account").strip().lower()
    root = Path(config.get("sharedProfileDir") or (_get_recordings_dir(config) / "profiles" / "msa-shared"))
    if mode not in {"shared", "per-account", "per-attempt"}:
        mode = "per-account"
    if not email:
        return root.resolve()

    slug = _profile_slug_for_email(email)
    if mode == "per-attempt":
        slug = f"{slug}-a{max(1, int(attempt or 1))}"
    acct_dir = root.parent / f"msa-{slug}"
    if not acct_dir.exists() and root.exists():
        _profile_seed_copy(root, acct_dir)
    acct_dir.mkdir(parents=True, exist_ok=True)
    return acct_dir.resolve()


def resolve_profile_identity(config, email, attempt=1):
    """(profile_dir, seed) for this attempt.

    The deterministic seed is only handed to a directory with no seed record yet, i.e. one
    this run creates. A directory that already carries invisible_core's record keeps it: an
    explicit *different* seed is REFUSED by `resolve_session_seed` (ValueError) and would kill
    the launch, and re-seeding would show the profile's cookies on "another machine".
    """
    profile_dir = resolve_profile_dir(config, email, attempt)
    if _profile_has_seed_record(profile_dir):
        return profile_dir, None
    mode = str(config.get("profileMode") or "per-account").strip().lower()
    key = f"{email}#{attempt}" if mode == "per-attempt" else email
    return profile_dir, _seed_for(key)


def session_isolation_mode(config):
    """``strict`` (default) or ``persistent`` - the one place that spelling is interpreted.

    The same normalisation is echoed in the worker's ``RESULT:`` payload so the queue can decide
    whether a retry still shares the failed attempt's session (see `shouldRotateProxyForFailure`
    in `src/utils/creationTaskSort.ts`). Two spellings of this decision drifting apart is how the
    old "keep the exit, the profile matches it" policy survived long after the profile was gone.
    """
    mode = str((config or {}).get("sessionIsolation") or "strict").strip().lower()
    return "persistent" if mode in {"persistent", "profile", "legacy"} else "strict"


def resolve_session_identity(config, email, attempt=1):
    """(profile_dir, seed) for a signup attempt.

    ``sessionIsolation`` (config):
      * ``strict`` (default) - NO on-disk profile: every attempt launches a brand-new browser
        context (empty cookie jar, cache and history) AND draws a fresh random fingerprint seed,
        so every attempt is a brand-new machine and a blocked fingerprint is never re-presented.
      * ``persistent`` - legacy behaviour: the warm per-account profile directory
        (see resolve_profile_identity).
    """
    if session_isolation_mode(config) == "persistent":
        return resolve_profile_identity(config, email, attempt)
    return None, _fresh_seed()



def report_status(stage: str, message: str):
    """Emit formatted status line to stdout for Node.js parent process."""
    print(f"STATUS: {stage} {message}", flush=True)


@contextmanager
def stage_timer(stage, label=""):
    """Log how long one signup step took, on success and on failure alike.

    On the blocked runs the gap between `birthday` and `name` is ~46-48s; on a passing run it is
    ~16s. Without a timer that dead time is invisible and gets blamed on "the network", so every
    interactive step that can stall gets wrapped and names itself in the log.
    """
    started = time.monotonic()
    failure = None
    try:
        yield
    except BaseException as exc:  # noqa: BLE001 - re-raised, only recorded for the log line
        failure = exc
        raise
    finally:
        elapsed = time.monotonic() - started
        suffix = f" ({type(failure).__name__})" if failure is not None else ""
        extra = f" {label}" if label else ""
        report_status("timing", f"stage={stage}{extra} elapsed={elapsed:.1f}s{suffix}")


class SignupBlockedError(Exception):
    """Microsoft explicitly rejected signup."""


class SignupRiskBlockedError(SignupBlockedError):
    """The MSA risk gate answered `risk/verify` with a block instead of a challenge.

    This is the same user-visible outcome as `SignupBlockedError` (the block page), but it carries
    the machine-readable verdict: HTTP status, the `AADSTS` code, `innerError.code` and the
    correlation id that ties it to the sensor session opened by `risk/initialize`.
    """

    def __init__(self, message, *, stage=None, status=None, aadsts=None, risk_code=None, correlation_id=None):
        super().__init__(message)
        self.stage = stage
        self.status = status
        self.aadsts = aadsts
        self.risk_code = risk_code
        self.correlation_id = correlation_id


# The call that decides the signup. `risk/initialize` (page load) only hands out the Human
# (PerimeterX) sensor URL and a continuation token; `risk/verify` (form submit) carries the
# sensor's token back and answers 200 or 403. The block page the worker used to scrape is
# just the client's rendering of that 403.
RISK_VERIFY_MARKER = "/api/v1.0/risk/verify"
RISK_BLOCK_MARKERS = ("AADSTS7005116", "riskBlock")


def _parse_risk_verdict(status, body, url=None, method=None):
    """Turn the `risk/verify` answer into the fields worth logging.

    ``url``/``method`` identify the call that was refused. `risk/initialize` (page load) hands out
    the sensor URL and a continuation token; `risk/verify` (form submit) is the one that answers
    403. Without the endpoint in the log a block "at after_name" cannot be attributed to a submit
    or to a background sensor call, which is exactly the question a blocked run has to answer.
    """
    payload = {}
    try:
        payload = json.loads(body) if body else {}
    except Exception:
        payload = {}
    error = payload.get("error") if isinstance(payload, dict) else None
    if not isinstance(error, dict):
        error = {}
    inner = error.get("innerError")
    if not isinstance(inner, dict):
        inner = {}
    text = body or ""
    aadsts_match = re.search(r"AADSTS\d+", text)
    code = inner.get("code")
    if not code:
        for marker in RISK_BLOCK_MARKERS:
            if marker.lower() in text.lower():
                code = marker
                break
    endpoint = None
    if url:
        try:
            endpoint = sanitize_recording_url(url)
        except Exception:
            endpoint = None
    return {
        "status": status,
        "aadsts": aadsts_match.group(0) if aadsts_match else None,
        "code": code,
        "correlationId": error.get("correlationId"),
        "message": str(error.get("message") or text[:200])[:300],
        "body": text[:2000],
        "endpoint": endpoint,
        "method": str(method or "").upper() or None,
    }


class RiskVerdictWatcher:
    """Follows `POST api/v1.0/risk/verify` for the life of the page.

    Reading the response directly is what turns "account creation has been blocked" into a verdict
    with a code (`AADSTS7005116`, `innerError.code = riskBlock`) and a correlation id. Only the
    response object is kept inside the event handler: reading a body there would run a second
    protocol call from a callback, so `poll()` does that from the waiting loop instead.
    """

    def __init__(self):
        self.responses = []
        self.verdict = None
        self.source = None

    def attach(self, target):
        # Scope matters: `open_signup_page` may return a *second tab* (`context.pages`), so a
        # page-scoped listener sits on the landing page and never sees the gate that decides the
        # signup. The context sees every page in the session, so attach there when we can.
        source = target
        try:
            context = getattr(target, "context", None)
        except Exception:
            context = None
        if context is not None and hasattr(context, "on"):
            source = context
        self.source = source

        def on_response(response):
            try:
                if RISK_VERIFY_MARKER in (response.url or ""):
                    self.responses.append(response)
            except Exception:
                pass

        try:
            source.on("response", on_response)
        except Exception:
            pass
        return target

    def poll(self):
        """Return the parsed verdict once a failing `risk/verify` answer can be read."""
        if self.verdict is not None:
            return self.verdict
        for response in list(self.responses):
            try:
                status = response.status
            except Exception:
                continue
            if status < 400:
                continue
            body = ""
            try:
                body = response.text() or ""
            except Exception:
                pass
            url = None
            method = None
            try:
                url = response.url
            except Exception:
                url = None
            request = getattr(response, "request", None)
            if request is not None:
                try:
                    url = request.url or url
                    method = request.method
                except Exception:
                    pass
            self.verdict = _parse_risk_verdict(status, body, url=url, method=method)
            # Microsoft stamps its own server/request ids on the answer; they are the only handle
            # an operator has when a block has to be discussed with anyone on the other side. Only
            # the `x-ms-*` family is kept - everything else is noise (and may be large).
            all_headers = getattr(response, "all_headers", None)
            if callable(all_headers):
                try:
                    headers = all_headers() or {}
                    self.verdict["headers"] = {
                        str(name): str(value)
                        for name, value in headers.items()
                        if str(name).lower().startswith("x-ms-")
                    }
                except Exception:
                    self.verdict["headers"] = {}
            return self.verdict
        return None


_RISK_WATCHER = None


def attach_risk_watcher(page):
    """Start watching the risk gate for this browser session (one session per worker process).

    Takes a page for convenience but registers on its context: the signup form can live in a tab
    of its own, and the request that decides the signup is the one we must not miss.
    """
    global _RISK_WATCHER
    _RISK_WATCHER = RiskVerdictWatcher()
    return _RISK_WATCHER.attach(page)


def check_risk_verdict(stage):
    """Raise as soon as the risk gate has refused this submission."""
    if _RISK_WATCHER is None:
        return
    verdict = _RISK_WATCHER.poll()
    if not verdict:
        return
    label = verdict.get("aadsts") or verdict.get("code") or "riskBlock"
    correlation = verdict.get("correlationId")
    # Name the call that was refused: `risk/verify` is the submit, `risk/initialize` is the page
    # load. A block "at after_name" on the *initialize* call means the gate refused the session
    # before any form content existed, which changes the diagnosis completely.
    call = ""
    try:
        endpoint_path = urlsplit(verdict.get("endpoint") or "").path
    except Exception:
        endpoint_path = ""
    if endpoint_path:
        call = f" ({verdict.get('method') or 'POST'} {endpoint_path})"
    # `x-ms-request-id` / `x-ms-ests-server` tie the refusal to one Microsoft-side node; they are
    # the only evidence outside the body when a block is reviewed later.
    ms_ids = " ".join(
        f"{name}={value}" for name, value in (verdict.get("headers") or {}).items() if value
    )
    report_status(
        "risk_block",
        f"MSA risk gate refused the submission at {stage}{call}: HTTP {verdict['status']} {label} "
        f"correlation={correlation or '-'} ({str(verdict.get('message'))[:120]})"
        + (f" [{ms_ids}]" if ms_ids else ""),
    )
    suffix = f", correlation {correlation}" if correlation else ""
    raise SignupRiskBlockedError(
        f"Account creation blocked at stage: {stage} ({label}{suffix})",
        stage=stage,
        status=verdict["status"],
        aadsts=verdict.get("aadsts"),
        risk_code=verdict.get("code"),
        correlation_id=correlation,
    )


def expect(locator):
    if HAS_PATCHRIGHT and PatchrightLocator is not None and isinstance(locator, PatchrightLocator):
        return patchright_expect(locator)
    if HAS_INVISIBLE and InvisibleLocator is not None and isinstance(locator, InvisibleLocator):
        return invisible_expect(locator)
    if playwright_expect is not None:
        return playwright_expect(locator)
    if invisible_expect is not None:
        return invisible_expect(locator)
    raise RuntimeError("No Playwright expect helper available.")


def sanitize_recording_url(raw_url):
    try:
        parts = urlsplit(raw_url)
    except Exception:
        return "<unparseable>"
    if parts.scheme in {"data", "blob"}:
        return f"{parts.scheme}:<redacted>"
    safe_query = urlencode(
        [(key, "<redacted>") for key, _ in parse_qsl(parts.query, keep_blank_values=True)]
    )
    return urlunsplit((parts.scheme, parts.netloc, parts.path, safe_query, ""))


def _on_screen_box(box, min_width=12, min_height=12) -> bool:
    """True when a bounding box looks like a real, on-screen, clickable target."""
    if not box:
        return False
    if box.get("width", 0) < min_width or box.get("height", 0) < min_height:
        return False
    return box.get("x", 0) > -5000 and box.get("y", 0) > -5000


def _visible_challenge_frame(page):
    """Return the frame element of the first attached *and* visibly sized challenge iframe."""
    try:
        frames = list(page.frames)
    except Exception:
        return None
    for frame in frames:
        try:
            if frame == page.main_frame:
                continue
            if not CAPTCHA_IFRAME_RE.search(frame.url or ""):
                continue
            if frame.is_detached():
                continue
            element = frame.frame_element()
            if not element:
                continue
            if _on_screen_box(element.bounding_box(), 40, 30):
                return element
        except Exception:
            continue
    return None


def has_challenge_frame(page) -> bool:
    """Return True only when an interactive challenge is actually rendered on screen.

    A solved PerimeterX/FunCaptcha widget is frequently left attached but hidden, so a
    plain frame-URL match reports "still blocked" after success and burns every retry.
    """
    if _visible_challenge_frame(page) is not None:
        return True
    try:
        frames_loc = page.locator(
            'iframe[src*="arkose" i], iframe[src*="funcaptcha" i], iframe[title*="challenge" i], '
            'iframe[title*="captcha" i], iframe[src*="px-captcha" i]'
        ).filter(visible=True)
        for index in range(min(frames_loc.count(), 4)):
            if _on_screen_box(frames_loc.nth(index).bounding_box(), 40, 30):
                return True
        prompt = page.get_by_text(re.compile(r"press\s*(?:&|and)\s*hold", re.I)).filter(visible=True)
        for index in range(min(prompt.count(), 3)):
            if _on_screen_box(prompt.nth(index).bounding_box(), 40, 20):
                return True
    except Exception:
        return False
    return False


CODE_REJECTED_RE = re.compile(
    r"code (?:is|was)?\s*(?:not valid|invalid|incorrect|expired|wrong)|"
    r"(?:that|this) code (?:didn'?t|doesn'?t|isn'?t) work|"
    r"try (?:a )?(?:different|another|new) code|"
    r"we (?:couldn'?t|could not|can'?t|cannot) verify",
    re.IGNORECASE,
)

EMAIL_REJECTED_RE = re.compile(
    r"already (?:in use|added|registered|exists|taken)|"
    r"can(?:'t|not) use (?:this|that) email|"
    r"(?:this|that) email (?:address )?is not available|"
    r"use (?:a )?(?:different|another) email",
    re.IGNORECASE,
)


def _visible_error_text(page, pattern):
    """Return the first visible alert/error text that matches ``pattern``."""
    for frame in page.frames:
        try:
            candidates = [
                frame.locator('[role="alert"], [aria-live="assertive"], [data-testid*="error" i], .error, .error-message'),
                frame.get_by_text(pattern).filter(visible=True),
            ]
            for loc in candidates:
                for index in range(min(loc.count(), 4)):
                    try:
                        text = (loc.nth(index).inner_text(timeout=600) or "").strip().replace("\n", " ")
                    except Exception:
                        continue
                    if text and pattern.search(text):
                        return text[:180]
        except Exception:
            continue
    return None


def _code_entry_visible(page) -> bool:
    for frame in page.frames:
        try:
            if frame.locator(
                'input[id^="codeEntry-"], input[autocomplete="one-time-code"]'
            ).filter(visible=True).count() > 0:
                return True
        except Exception:
            continue
    return False


# How long a painted block page may wait for the `risk/verify` response that caused it. The page
# repaints from the failed fetch; the response event (and with it the AADSTS code) lands a beat
# later. Without this grace the worker reports the block but loses the reason.
RISK_VERDICT_GRACE_SEC = 2.0


def check_signup_blocked(page, stage):
    blocked_visible = page.get_by_text(SIGNUP_BLOCK_TEXT).filter(visible=True).count()
    if blocked_visible:
        deadline = time.monotonic() + RISK_VERDICT_GRACE_SEC
        while time.monotonic() < deadline:
            if _RISK_WATCHER is not None and _RISK_WATCHER.poll():
                break
            time.sleep(0.2)
    # The risk gate answers with a code; prefer it over a sentence scraped off the DOM.
    check_risk_verdict(stage)
    if blocked_visible:
        report_status("blocked", f"Microsoft blocked account creation at stage: {stage}")
        raise SignupBlockedError(f"Account creation blocked at stage: {stage}")


def wait_with_block_detection(page, stage, min_sec=4, max_sec=9):
    seconds = random.uniform(min_sec, max_sec)
    started = time.monotonic()
    deadline = started + seconds
    while True:
        check_signup_blocked(page, stage)
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            break
        page.wait_for_timeout(min(250, remaining * 1000))
    report_status("timing", f"stage=settle_{stage} elapsed={time.monotonic() - started:.1f}s")


def human_move_and_click(page, locator, timeout=None):
    kwargs = {"timeout": timeout} if timeout is not None else {}
    locator.scroll_into_view_if_needed(**kwargs)
    if hasattr(page, "mouse") and hasattr(locator, "bounding_box"):
        try:
            box = locator.bounding_box(**kwargs)
        except Exception:
            box = None
        if box and box.get("width", 0) > 4 and box.get("height", 0) > 4:
            target_x = box["x"] + box["width"] * (0.5 + random.uniform(-0.2, 0.2))
            target_y = box["y"] + box["height"] * (0.5 + random.uniform(-0.2, 0.2))
            steps = random.randint(10, 22)
            try:
                if random.random() < 0.5:
                    mid_x = target_x + random.uniform(-32, 32)
                    mid_y = target_y + random.uniform(-18, 18)
                    page.mouse.move(mid_x, mid_y, steps=max(4, steps // 2))
                    time.sleep(random.uniform(0.04, 0.14))
                page.mouse.move(target_x, target_y, steps=steps)
                time.sleep(random.uniform(0.12, 0.34))
                if random.random() < 0.45:
                    jx = target_x + random.uniform(-3.5, 3.5)
                    jy = target_y + random.uniform(-2.5, 2.5)
                    page.mouse.move(jx, jy, steps=random.randint(2, 4))
                    time.sleep(random.uniform(0.04, 0.14))
                    page.mouse.move(target_x, target_y, steps=2)
                    time.sleep(random.uniform(0.03, 0.10))
                page.mouse.click(target_x, target_y, delay=random.randint(35, 105))
                return
            except Exception:
                pass
    locator.click(**kwargs)


def pause_between_fields(min_seconds=0.5, max_seconds=1.5, sleep_fn=time.sleep):
    """Randomized UI pause between form fields or before clicking Next."""
    low = max(0.0, float(min_seconds))
    high = max(low, float(max_seconds))
    duration = random.uniform(low, high)
    if duration > 0:
        sleep_fn(duration)
    return duration


def type_human_like(element, text, page=None, min_delay=0.05, max_delay=0.15, sleep_fn=time.sleep):
    """Type character-by-character with per-keystroke jitter (default 0.05s-0.15s)."""
    target_page = page or element.page
    human_move_and_click(target_page, element)
    sleep_fn(random.uniform(0.12, 0.3))
    try:
        has_focus = element.evaluate("node => node === node.ownerDocument.activeElement")
    except Exception:
        has_focus = False
    if not has_focus:
        element.focus()

    low = max(0.0, float(min_delay))
    high = max(low, float(max_delay))
    for i, char in enumerate(text):
        target_page.keyboard.type(char)
        delay = random.uniform(low, high)
        if char in (" ", ".", "@", "-") or (i > 0 and random.random() < 0.08):
            delay += random.uniform(0.06, 0.2)
        sleep_fn(delay)


def human_type(element, text, page=None):
    type_human_like(element, text, page=page)


def type_and_verify(page, locator, value, field_name, sleep_fn=time.sleep):
    type_human_like(locator, value, page=page, sleep_fn=sleep_fn)
    actual_value = locator.input_value()
    if actual_value != value:
        try:
            locator.fill("")
            sleep_fn(random.uniform(0.15, 0.3))
            type_human_like(locator, value, page=page, sleep_fn=sleep_fn)
            actual_value = locator.input_value()
        except Exception:
            actual_value = locator.input_value()
    if actual_value != value:
        locator.fill(value)
        actual_value = locator.input_value()
    if actual_value != value:
        raise RuntimeError(f"{field_name} verification failed: expected {len(value)} chars, got {len(actual_value)}")


MONTH_ALIASES = {
    1: ("january", "jan", "januari", "enero", "janvier", "januar"),
    2: ("february", "feb", "februari", "febrero", "février", "fevrier", "februar"),
    3: ("march", "mar", "maret", "marzo", "mars", "märz", "marz"),
    4: ("april", "apr", "abril", "avril"),
    5: ("may", "mei", "mayo", "mai"),
    6: ("june", "jun", "juni", "junio", "juin"),
    7: ("july", "jul", "juli", "julio", "juillet"),
    8: ("august", "aug", "agustus", "agosto", "août", "aout"),
    9: ("september", "sep", "sept", "septiembre", "septembre"),
    10: ("october", "oct", "oktober", "octubre", "octobre"),
    11: ("november", "nov", "noviembre", "novembre"),
    12: ("december", "dec", "desember", "diciembre", "décembre", "decembre", "dezember"),
}


def birthday_dropdown(page, field):
    name = re.compile(rf"^(?:Birth\s+)?{field}$", re.IGNORECASE)
    title = field.title()
    return page.get_by_role("combobox", name=name).or_(
        page.locator(
            f"button#Birth{title}Dropdown, select#Birth{title}, "
            f"[role='combobox'][id*='Birth{title}' i], [role='combobox'][data-testid*='Birth{title}' i], "
            f"select[name*='Birth{title}' i], button[id*='Birth{title}' i]"
        )
    ).filter(visible=True).first


BIRTHDAY_OPTION_SELECTOR = '[role="option"], fluent-option, .fui-Option'

# Reads the open popup in ONE call. The previous implementation asked the driver ~50 separate
# questions per dropdown (3 containers x 4 attribute selectors x N exact terms x N partial terms x
# N role queries, each `.count()` a protocol round-trip) and repeated the whole fan-out after a
# 600ms wait. On the patched driver that is the ~30s that separates a passing birthday step
# (~16s end-to-end) from a blocked one (~48s). One `evaluate` returns exactly the same facts.
_BIRTHDAY_OPTION_SNAPSHOT_JS = """
(el) => {
  const ids = (el.getAttribute('aria-controls') || el.getAttribute('aria-owns') || '')
    .split(/\\s+/).filter(Boolean);
  const roots = ids.map(id => document.getElementById(id)).filter(Boolean);
  const scope = roots.length ? roots[0] : document;
  const nodes = Array.from(scope.querySelectorAll('[role="option"], fluent-option, .fui-Option'));
  return {
    scope: roots.length ? 'popup' : 'document',
    options: nodes.map((node, index) => {
      const rect = node.getBoundingClientRect();
      return {
        index: index,
        text: (node.textContent || '').replace(/\\s+/g, ' ').trim(),
        value: (node.getAttribute('data-value') || node.getAttribute('value') || '').trim(),
        visible: rect.width > 0 && rect.height > 0
      };
    })
  };
}
"""


def birthday_popup_id(control):
    """The id of the listbox a birthday combobox points at, or None."""
    try:
        raw = control.get_attribute("aria-controls") or control.get_attribute("aria-owns") or ""
    except Exception:
        raw = ""
    for token in str(raw).split():
        if token:
            return token
    return None


def birthday_option_snapshot(control):
    """(scope, options) for the open birthday popup, read in one protocol call.

    ``scope`` is ``"popup"`` when the combobox named its listbox and ``"document"`` when the popup
    could not be identified; ``options`` is a list of ``{index, text, value, visible}`` dicts in
    document order, so ``index`` is directly usable against the same selector as a locator.
    """
    try:
        snapshot = control.evaluate(_BIRTHDAY_OPTION_SNAPSHOT_JS)
    except Exception:
        return "document", []
    if not isinstance(snapshot, dict):
        return "document", []
    options = []
    for position, item in enumerate(snapshot.get("options") or []):
        if not isinstance(item, dict):
            continue
        try:
            index = int(item.get("index", position))
        except Exception:
            index = position
        options.append(
            {
                "index": index,
                "text": str(item.get("text") or ""),
                "value": str(item.get("value") or ""),
                "visible": bool(item.get("visible", True)),
            }
        )
    return ("popup" if snapshot.get("scope") == "popup" else "document"), options


def birthday_option_locator(page, control, scope="popup"):
    """Locator matching the exact node list `birthday_option_snapshot` indexed."""
    popup_id = birthday_popup_id(control) if scope == "popup" else None
    if popup_id:
        return page.locator(f"[id={json.dumps(popup_id)}]").locator(BIRTHDAY_OPTION_SELECTOR)
    return page.locator(BIRTHDAY_OPTION_SELECTOR)


def match_birthday_option(options, label, numeric_value=None, aliases=()):
    """Pick one option dict out of a snapshot (pure, so it is unit-tested offline).

    The order mirrors what a person does and what the old cascade tried to approximate: the exact
    value/text first, then a word-boundary partial match ('3 - March', 'March (3)'), then the
    language-agnostic ordinal index (12/13 month rows, 28..32 day rows). Hidden rows only lose to
    visible ones, never to nothing - an open popup marks its rows visible anyway.
    """
    if not options:
        return None
    visible = [option for option in options if option.get("visible", True)] or list(options)

    terms = []
    for term in (label, *aliases):
        text = str(term or "").strip()
        if text and text.lower() not in {existing.lower() for existing in terms}:
            terms.append(text)

    if numeric_value is not None:
        num = int(numeric_value)
        wanted_values = {str(num), f"{num:02d}"}
        for option in visible:
            if option.get("value") in wanted_values:
                return option

    lowered = [(option, str(option.get("text") or "").strip().lower()) for option in visible]
    for term in terms:
        needle = term.lower()
        for option, text in lowered:
            if text == needle:
                return option
    for term in terms:
        if len(term) < 3:
            continue
        pattern = re.compile(rf"\b{re.escape(term)}\b", re.IGNORECASE)
        for option, text in lowered:
            if pattern.search(text):
                return option

    if numeric_value is not None:
        num = int(numeric_value)
        count = len(visible)
        if count in (12, 28, 29, 30, 31):
            idx = num - 1
        elif count in (13, 32):
            idx = num
        else:
            idx = num - 1
        if 0 <= idx < count:
            return visible[idx]
    return None


def _birthday_control_texts(control):
    """All distinct non-empty strings exposed by the combobox (value, aria-valuetext, visible text)."""
    texts = []
    for read in (
        lambda: control.input_value(),
        lambda: control.get_attribute("value"),
        lambda: control.get_attribute("aria-valuetext"),
        lambda: control.text_content(),
    ):
        try:
            value = read()
        except Exception:
            continue
        text = str(value or "").strip()
        if text and text not in texts:
            texts.append(text)
    return texts


def birthday_control_text(control):
    """Whatever the combobox currently displays, for a cheap "did the click land?" check."""
    texts = _birthday_control_texts(control)
    return texts[0] if texts else ""


def birthday_selection_landed(control, option, numeric_value=None, aliases=()):
    """True when the combobox now shows the option we picked (best effort, never raises)."""
    shown_values = [text.lower() for text in _birthday_control_texts(control)]
    if not shown_values:
        return False
    numeric_targets = set()
    if numeric_value is not None:
        try:
            num = int(numeric_value)
            numeric_targets.update({num, str(num), f"{num:02d}"})
        except Exception:
            pass
    for raw in (option.get("text"), option.get("value"), *aliases):
        candidate = str(raw or "").strip().lower()
        if not candidate:
            continue
        if candidate.isdigit():
            numeric_targets.update({int(candidate), candidate})
            continue
        if any(candidate in shown for shown in shown_values):
            return True
    if numeric_targets:
        for shown in shown_values:
            if shown in numeric_targets:
                return True
            if shown.isdigit() and int(shown) in numeric_targets:
                return True
    return False


def select_birthday_option(page, control, label, numeric_value=None, aliases=()):
    # A combobox that is on screen is on screen within a second of its step appearing; a 15s wait
    # only turns a missing control into 15s of dead time before the same failure.
    control.wait_for(state="visible", timeout=5000)
    tag_name = control.evaluate("element => element.tagName.toLowerCase()")
    if tag_name == "select":
        selected = False
        if numeric_value is not None:
            for val in (str(int(numeric_value)), f"{int(numeric_value):02d}"):
                try:
                    control.select_option(value=val, timeout=5000)
                    selected = True
                    break
                except Exception:
                    pass
        if not selected:
            for term in [label, *aliases]:
                try:
                    control.select_option(label=term, timeout=5000)
                    selected = True
                    break
                except Exception:
                    pass
        if not selected and numeric_value is not None:
            opt_count = control.locator("option").count()
            idx = int(numeric_value) if opt_count in (13, 32) else int(numeric_value) - 1
            control.select_option(index=idx, timeout=5000)
        return

    if control.get_attribute("aria-expanded") != "true":
        expect(control).to_be_enabled(timeout=5000)
        try:
            human_move_and_click(page, control, timeout=3500)
            page.wait_for_timeout(250)
        except Exception:
            pass
        if control.get_attribute("aria-expanded") != "true":
            control.press("Space" if tag_name == "button" else "ArrowDown", timeout=5000)
            page.wait_for_timeout(250)

    scope, options = birthday_option_snapshot(control)
    chosen = match_birthday_option(options, label, numeric_value=numeric_value, aliases=aliases)
    if chosen is None:
        # Fluent UI can mount the listbox a beat after `aria-expanded` flips; one re-read, not a
        # full re-scan.
        page.wait_for_timeout(600)
        scope, options = birthday_option_snapshot(control)
        chosen = match_birthday_option(options, label, numeric_value=numeric_value, aliases=aliases)

    matched_label = (chosen.get("text") or chosen.get("value") or "-") if chosen else "none"
    report_status(
        "birthday_scan",
        f"field={label} options={len(options)} scope={scope} match={matched_label}",
    )

    if chosen is not None:
        try:
            human_move_and_click(
                page,
                birthday_option_locator(page, control, scope).nth(chosen["index"]),
                timeout=3500,
            )
            page.wait_for_timeout(200)
        except Exception as click_err:
            report_status(
                "birthday_warn",
                f"Clicking '{matched_label}' failed ({type(click_err).__name__}); using the keyboard.",
            )
        else:
            if birthday_selection_landed(
                control, chosen, numeric_value=numeric_value, aliases=(label, *aliases)
            ):
                return
            report_status(
                "birthday_warn",
                f"The '{label}' dropdown still shows '{birthday_control_text(control)}' after clicking "
                f"'{matched_label}'; using the keyboard.",
            )

    # Language-agnostic keyboard path (Home -> ArrowDown x index -> Enter). The index comes from
    # the snapshot, and `Home` highlights the first row, so N presses land on row N - including a
    # leading "Select month" placeholder, which the old `num - 1` guess ignored (it silently picked
    # the previous month whenever a placeholder existed).
    presses = chosen["index"] if chosen is not None else None
    if presses is None and numeric_value is not None:
        visible_count = len([option for option in options if option.get("visible", True)]) or len(options)
        num = int(numeric_value)
        presses = num if visible_count in (13, 32) else max(0, num - 1)
    if presses is not None:
        # A failed click can leave the popup closed; ArrowDown reopens it and `Home` resets the
        # active row, so the press count stays exact either way.
        if control.get_attribute("aria-expanded") != "true":
            try:
                control.press("ArrowDown", timeout=5000)
                page.wait_for_timeout(200)
            except Exception:
                pass
        control.focus()
        page.keyboard.press("Home")
        time.sleep(0.1)
        for _ in range(max(0, int(presses))):
            page.keyboard.press("ArrowDown")
            time.sleep(0.04)
        page.keyboard.press("Enter")
        page.wait_for_timeout(200)
        # The keyboard path is the last resort, so say whether it landed instead of assuming: a
        # silent wrong month would only surface as a blocked signup two steps later.
        if chosen is not None and not birthday_selection_landed(
            control, chosen, numeric_value=numeric_value, aliases=(label, *aliases)
        ):
            report_status(
                "birthday_warn",
                f"Keyboard selection left '{label}' showing '{birthday_control_text(control)}'.",
            )
        return

    raise RuntimeError(f"Could not locate birthday option '{label}' in dropdown.")


def fill_birthday(page, month="June", day="15", year="1995", pause_seconds=0):
    if isinstance(month, int) or str(month).isdigit():
        month_num = int(month)
        month = MONTH_NAMES[month_num] if 1 <= month_num <= 12 else "June"
    else:
        month_lower = str(month).strip().lower()
        month_num = next((i for i, m in enumerate(MONTH_NAMES) if m and m.lower() == month_lower), 6)

    day_num = int(day)
    month_aliases = MONTH_ALIASES.get(month_num, ())

    with stage_timer("birthday_month", f"({month})"):
        select_birthday_option(
            page,
            birthday_dropdown(page, "month"),
            month,
            numeric_value=month_num,
            aliases=month_aliases,
        )
    if pause_seconds > 0:
        time.sleep(pause_seconds)

    with stage_timer("birthday_day", f"({day_num})"):
        select_birthday_option(
            page,
            birthday_dropdown(page, "day"),
            str(day_num),
            numeric_value=day_num,
        )
    if pause_seconds > 0:
        time.sleep(pause_seconds)

    year_input = page.get_by_role("spinbutton", name=re.compile(r"year", re.IGNORECASE)).or_(
        page.get_by_label(re.compile(r"^(?:Birth\s+)?year$", re.IGNORECASE))
    ).or_(
        page.locator('input#BirthYear, input#birthYearInput, input[name="BirthYear"], input[maxlength="4"], input[type="number"]')
    ).filter(visible=True).first

    with stage_timer("birthday_year", f"({year})"):
        type_and_verify(page, year_input, str(year), "Birth year")
        year_input.press("Tab")
        background = page.locator("#middle")
        if background.is_visible():
            human_move_and_click(page, background)
        expect(year_input).to_have_value(str(year))


def fill_name_fields(
    page,
    first_name,
    last_name,
    field_pause_range=(0.5, 1.5),
    settle_seconds=None,
    sleep_fn=time.sleep,
):
    first_name_input = page.get_by_role("textbox", name=re.compile(r"first\s*name", re.I)).or_(
        page.locator('#firstNameInput, input[name="FirstName"], input[autocomplete="given-name"], #FirstName')
    ).filter(visible=True).first
    first_name_input.wait_for(state="visible", timeout=15000)
    type_and_verify(page, first_name_input, first_name, "First name", sleep_fn=sleep_fn)

    if field_pause_range is not None:
        pause_between_fields(field_pause_range[0], field_pause_range[1], sleep_fn=sleep_fn)

    last_name_input = page.get_by_role("textbox", name=re.compile(r"last\s*name", re.I)).or_(
        page.locator('#lastNameInput, input[name="LastName"], input[autocomplete="family-name"], #LastName')
    ).filter(visible=True).first
    last_name_input.wait_for(state="visible", timeout=15000)
    type_and_verify(page, last_name_input, last_name, "Last name", sleep_fn=sleep_fn)

    expect(first_name_input).to_have_value(first_name)
    expect(last_name_input).to_have_value(last_name)

    # Dedicated after-name settling pause (~1.2s) so UI animations/validation finish before Next is clicked.
    settle = random.uniform(1.1, 1.4) if settle_seconds is None else max(0.0, float(settle_seconds))
    if settle > 0:
        sleep_fn(settle)


def parse_proxy(proxy_string: str):
    if not proxy_string:
        return None
    raw = str(proxy_string).strip()
    if not raw or raw.lower() in ("direct", "direct (no proxy)", "none", "null", "localhost", "no proxy"):
        return None
    scheme_match = re.match(r'^([a-z0-9]+)://', raw, flags=re.I)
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


def _enter_invisible(proxy_config, pw_headless, profile_dir=None, seed=None, pin=None):
    kwargs = {
        "proxy": proxy_config,
        "headless": pw_headless,
        "locale": "en-US",
        "extra_prefs": BROWSER_EXTRA_PREFS,
        "profile_dir": str(profile_dir) if profile_dir else None,
        "seed": seed,
        # Lock the machine's screen geometry instead of sampling whatever panel the host has.
        "pin": dict(pin) if pin else dict(SIGNUP_SCREEN_PIN),
        # No `about:newtab` preload process (~200 MB per session); keep native cursor overlay on
        # so visible / Show Browser sessions display natural mouse movement like Target.
        "preload_newtab": False,
    }
    if profile_dir:
        _clear_stale_profile_locks(profile_dir)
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
            if profile_dir:
                _clear_stale_profile_locks(profile_dir)
            ctx_mgr2 = InvisiblePlaywright(**kwargs)
            try:
                return ctx_mgr2, ctx_mgr2.__enter__()
            except Exception:
                raise first_err
        raise


def _resolve_fpchromium_geo(proxy_config):
    """Resolve (exit_ip, timezone) for Fingerprint-Chromium before launching the browser."""
    if not proxy_config:
        return None, _detect_local_iana_timezone()
    exit_ip = check_proxy_endpoint(proxy_config)
    if not exit_ip:
        raise RuntimeError(
            f"Proxy launch failed for {proxy_config['server']}: could not reach exit IP through proxy"
        )
    tz = None
    if _camoucore_get_geolocation is not None:
        try:
            geo = _camoucore_get_geolocation(exit_ip)
            tz = getattr(geo, "timezone", None)
        except Exception:
            tz = None
    return exit_ip, (str(tz).strip() if tz else "America/New_York")


def _enter_fpchromium(proxy_config, pw_headless, fp_exe_path=None):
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
        "fpchromium_seed",
        f"Fingerprint-Chromium PC seed {fp_seed} | exit {exit_ip or 'direct'} | timezone {resolved_tz}",
    )
    return pw, browser, resolved_tz, exit_ip


def _enter_camoucat(proxy_config, pw_headless, extra_prefs=None):
    """Launch Camoucat (a current Firefox with an fpgen device fingerprint) as the browser.

    Camoucat returns a standard Playwright ``Browser``, so the rest of the worker
    (fingerprint checks, risk watcher, flow) drives it exactly like invisible_playwright.
    Host OS + ``locale="en-US"`` + ``geoip`` keep the fingerprint coherent with a US
    exit; ``humanize=False`` leaves the existing per-keystroke / mouse pacing helpers in
    charge so Camoucat's own humanizer does not double-apply on top of them.
    """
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
        browser = ctx_mgr.__enter__()
        return ctx_mgr, browser
    except Exception as first_err:
        if proxy_config is None:
            kwargs["geoip"] = False
            ctx_mgr2 = Camoucat(**kwargs)
            try:
                return ctx_mgr2, ctx_mgr2.__enter__()
            except Exception:
                raise first_err
        raise


def firefox_user_agent(browser=None, *, prefer_engine=True):
    """A modern Firefox UA that matches the engine (or build) actually running.

    On the stealth path this is invisible_core's own constant, so the string cannot drift
    from the fingerprint the engine presents. On the standard-Playwright fallback it is
    derived from the real browser version (prefer_engine=False), so UA and build still agree.
    """
    if prefer_engine and HAS_INVISIBLE and ENGINE_FIREFOX_UA:
        return ENGINE_FIREFOX_UA
    version = ""
    try:
        version = str(getattr(browser, "version", "") or "").strip()
    except Exception:
        version = ""
    parts = [part for part in re.split(r"[.+-]", version) if part]
    if len(parts) >= 2 and parts[0].isdigit() and parts[1].isdigit():
        short = f"{parts[0]}.{parts[1]}"
    elif parts and parts[0].isdigit():
        short = parts[0]
    else:
        short = "159.0"
    return f"Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:{short}) Gecko/20100101 Firefox/{short}"


def open_isolated_context(
    browser_or_context,
    *,
    user_agent=None,
    viewport=None,
    locale=None,
    timezone_id=None,
    init_script=None,
):
    """Return a browser context for one attempt, with nothing inherited from the previous one.

    A ``Browser`` (the stealth launcher's non-persistent mode) gets a BRAND-NEW context, so no
    cookie jar, cache or history survives from an earlier signup - that isolation, not a script,
    is what `strict` means. A ``BrowserContext`` (the persistent opt-out) is used as-is.

    Nothing is installed by default: the engine's patched build already reports
    ``navigator.webdriver === false`` through the native accessor, and replacing it with a JS
    getter would be a downgrade (see ``STOCK_FALLBACK_INIT_SCRIPT``). ``init_script`` exists
    only for the explicit stock-Playwright fallback.
    """
    if hasattr(browser_or_context, "new_context"):
        kwargs = {}
        if user_agent:
            kwargs["user_agent"] = user_agent
        if viewport:
            kwargs["viewport"] = dict(viewport)
        if locale:
            kwargs["locale"] = locale
        if timezone_id:
            kwargs["timezone_id"] = timezone_id
        context = browser_or_context.new_context(**kwargs)
    else:
        context = browser_or_context
    if init_script:
        try:
            context.add_init_script(init_script)
        except Exception as init_err:
            report_status(
                "stealth_warn",
                f"Could not install the fallback webdriver mask ({type(init_err).__name__}: {init_err}).",
            )
    return context


STEALTH_PROBE_JS = """
() => {
  const info = {
    webdriver: navigator.webdriver,
    ua: navigator.userAgent,
    iw: window.innerWidth,
    ih: window.innerHeight,
    sw: screen.width,
    sh: screen.height,
    aw: screen.availWidth,
    ah: screen.availHeight,
    ow: window.outerWidth,
    oh: window.outerHeight,
    sx: window.screenX,
    sy: window.screenY,
    dpr: window.devicePixelRatio,
    platform: navigator.platform,
    cores: navigator.hardwareConcurrency,
    tz: null,
    langs: [],
    gl: null
  };
  try { info.tz = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch (e) {}
  try { info.langs = Array.from(navigator.languages || []); } catch (e) {}
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
    if (gl) {
      const debug = gl.getExtension('WEBGL_debug_renderer_info');
      info.gl = debug
        ? gl.getParameter(debug.UNMASKED_VENDOR_WEBGL) + ' / ' + gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)
        : String(gl.getParameter(gl.RENDERER) || '') || null;
    }
  } catch (e) {}
  return info;
}
"""


def locale_timezone_warning(langs, tz):
    """A warning when the browser claims a US locale but sits on a non-US clock.

    `en-US` + `Europe/Amsterdam` is the classic "US profile, EU exit" tell: `navigator.language`
    says one thing and `Intl.DateTimeFormat().resolvedOptions().timeZone` says another. The gate
    itself lives in `enforce_us_exit`; this is the log line for the cases it lets through.
    """
    if not tz:
        return None
    primary = ""
    for lang in langs or []:
        if isinstance(lang, str) and lang.strip():
            primary = lang.strip().lower()
            break
    if not primary.startswith("en-us"):
        return None
    if is_us_timezone(tz):
        return None
    return f"locale {primary} with timezone {tz}: the browser claims a US visitor on a non-US clock."


# US signups run under `locale="en-US"` and the engine derives the session clock from the egress
# IP, so a US zone is the only coherent answer. An allowlist, not a prefix test, on purpose:
# `America/Sao_Paulo`, `America/Mexico_City` and `America/Toronto` all start with `America/`,
# so the old `startswith("america/")` check accepted every non-US exit in the Americas - the
# exact case that has to be refused now.
US_TIMEZONES = frozenset(
    {
        "America/New_York",
        "America/Detroit",
        "America/Kentucky/Louisville",
        "America/Kentucky/Monticello",
        "America/Indiana/Indianapolis",
        "America/Indiana/Vincennes",
        "America/Indiana/Winamac",
        "America/Indiana/Marengo",
        "America/Indiana/Petersburg",
        "America/Indiana/Vevay",
        "America/Indiana/Knox",
        "America/Indiana/Tell_City",
        "America/Chicago",
        "America/Menominee",
        "America/North_Dakota/Center",
        "America/North_Dakota/New_Salem",
        "America/North_Dakota/Beulah",
        "America/Denver",
        "America/Boise",
        "America/Phoenix",
        "America/Los_Angeles",
        "America/Anchorage",
        "America/Juneau",
        "America/Sitka",
        "America/Metlakatla",
        "America/Yakutat",
        "America/Nome",
        "America/Adak",
        "Pacific/Honolulu",
    }
)

# Firefox and the GeoIP databases still emit the deprecated `US/*` aliases.
US_TIMEZONE_ALIASES = {
    "US/Eastern": "America/New_York",
    "US/Central": "America/Chicago",
    "US/Mountain": "America/Denver",
    "US/Pacific": "America/Los_Angeles",
    "US/Alaska": "America/Anchorage",
    "US/Aleutian": "America/Adak",
    "US/Arizona": "America/Phoenix",
    "US/Hawaii": "Pacific/Honolulu",
    "US/East-Indiana": "America/Indiana/Indianapolis",
    "US/Michigan": "America/Detroit",
}


def is_us_timezone(tz):
    """True only for a United States zone. Empty/unknown input is NOT US (fail closed)."""
    name = str(tz or "").strip()
    if not name:
        return False
    return US_TIMEZONE_ALIASES.get(name, name) in US_TIMEZONES


class ExitRegionError(RuntimeError):
    """The session's clock is not a US clock, so a US signup would be visibly incoherent.

    Raised before the first Microsoft navigation, so the refusal is free: no MSA request, no
    sensor session, no risk verdict to cool down. The queue maps it to `exit_region`, refunds
    the attempt and rotates the exit instead of presenting a US profile on a foreign clock.
    """


def enforce_us_exit(info, exit_ip=None, allow_non_us=False):
    """Refuse a non-US session clock; return True when the session is US or the clock is unknown.

    The clock is the country signal we already have: invisible_core resolves the session
    timezone from the egress IP, so a US zone means Microsoft will see a US visitor. A missing
    timezone (probe failure) is not a refusal - `verify_stealth_environment` already hard-fails
    on the tells it can read, and a transient `evaluate` error must not become a new failure
    mode. `allow_non_us` is the logged escape hatch for direct/local diagnostics.
    """
    tz = (info or {}).get("tz")
    if allow_non_us:
        if tz and not is_us_timezone(tz):
            report_status(
                "stealth_geo_override",
                f"tz={tz} is not a US clock; continuing because allowNonUsExit is set "
                f"(exit={exit_ip or 'unknown'}).",
            )
        return True
    if not tz or is_us_timezone(tz):
        return True
    raise ExitRegionError(
        f"Exit is not a US exit: tz={tz} (exit={exit_ip or 'unknown'}) under locale en-US. "
        "Rotate the proxy instead of presenting a US profile on a non-US clock."
    )


def report_stealth_geo(exit_ip, info=None):
    """One line that puts the exit IP next to the clock and language the page presents."""
    info = info or {}
    langs = info.get("langs")
    if isinstance(langs, (list, tuple)):
        langs_text = ",".join(str(lang) for lang in langs)
    else:
        langs_text = str(langs or "")
    report_status(
        "stealth_geo",
        f"exit={exit_ip or 'unknown'} | tz={info.get('tz') or 'unknown'} | "
        f"langs={langs_text or 'unknown'} | platform={info.get('platform') or 'unknown'}",
    )
    warning = locale_timezone_warning(langs if isinstance(langs, list) else [], info.get("tz"))
    if warning:
        report_status("stealth_geo_warn", warning)


def verify_stealth_environment(page):
    """Report the fingerprint the page actually presents and fail fast on a bot tell."""
    try:
        info = page.evaluate(STEALTH_PROBE_JS)
    except Exception as eval_err:
        report_status(
            "stealth_warn",
            f"Could not read the browser fingerprint ({type(eval_err).__name__}: {eval_err}).",
        )
        return None
    if not isinstance(info, dict):
        return None
    # One line, every fact the sensor can compare: language, clock and GPU included. `avail` and
    # `outer` next to `screen` is what turns "1920x1080" into "a maximized 1080p window", and the
    # WebGL renderer is where a transparently-headless browser leaks SwiftShader.
    parts = [
        f"webdriver={info.get('webdriver')}",
        f"ua={info.get('ua')}",
        f"viewport={info.get('iw')}x{info.get('ih')}",
        f"screen={info.get('sw')}x{info.get('sh')}",
        f"dpr={info.get('dpr')}",
    ]
    if info.get("aw") or info.get("ah"):
        parts.append(f"avail={info.get('aw')}x{info.get('ah')}")
    if info.get("ow") or info.get("oh"):
        parts.append(f"outer={info.get('ow')}x{info.get('oh')} at {info.get('sx')},{info.get('sy')}")
    if info.get("tz"):
        parts.append(f"tz={info.get('tz')}")
    langs = info.get("langs")
    if isinstance(langs, (list, tuple)) and langs:
        parts.append("langs=" + ",".join(str(lang) for lang in langs))
    if info.get("platform"):
        parts.append(f"platform={info.get('platform')}")
    if info.get("cores") is not None:
        parts.append(f"cores={info.get('cores')}")
    if info.get("gl"):
        parts.append(f"gl={info.get('gl')}")
    report_status("stealth", " | ".join(parts))
    if info.get("webdriver") is not False:
        raise RuntimeError(
            f"navigator.webdriver is {info.get('webdriver')!r}; the automation flag must be false."
        )
    return info


def check_exit_ip(context, timeout=15000):
    """Return the exit IP of this browser session, or None.

    The old check did ``page.goto("https://httpbin.org/ip")``. That made a third-party echo
    service the FIRST page load of the session and left it in the tab's history and in the
    referrer chain before Microsoft was ever contacted - something a real signup visitor does
    not produce. A request-context GET proves the same thing (the proxy works, this is the
    IP Microsoft will see) without a navigation, a history entry or a page boot.
    """
    try:
        request = getattr(context, "request", None)
        if request is None:
            return None
        response = request.get("https://api.ipify.org?format=json", timeout=timeout)
        if not getattr(response, "ok", False):
            return None
        payload = response.json()
        ip = str(payload.get("ip") or "").strip()
        return ip or None
    except Exception:
        return None


def proxy_url_with_credentials(proxy_config):
    """`scheme://user:pass@host:port` for a parsed proxy dict, or None."""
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
    return (
        f"{parts.scheme}://{quote(str(username), safe='')}:{quote(str(password), safe='')}@{parts.netloc}"
    )


def check_proxy_endpoint(proxy_config, timeout=12, opener_factory=None):
    """Exit IP as seen THROUGH the proxy, without involving the browser.

    `check_exit_ip` is the preferred check, but invisible_playwright refuses
    APIRequestContext on purpose ("HTTP outside the page carries none of the browser
    fingerprint"), so on the stealth path there is no in-browser request channel. A proxied
    urllib GET verifies the tunnel the same way the old httpbin page load did, while leaving
    the browser session untouched: no page boot, no history entry, no foreign origin in the
    referrer chain. The browser's own routing is proven by the first navigation - if the proxy
    is unusable, that navigation fails with a proxy error the app already retries on.
    """
    try:
        proxy_url = proxy_url_with_credentials(proxy_config)
        if not proxy_url:
            return None
        opener = (opener_factory or urllib.request.build_opener)(
            urllib.request.ProxyHandler({"http": proxy_url, "https": proxy_url})
        )
        with opener.open("https://api.ipify.org?format=json", timeout=timeout) as response:
            payload = json.loads(response.read(4096).decode("utf-8", "replace"))
        ip = str(payload.get("ip") or "").strip()
        return ip or None
    except Exception:
        return None


def signup_entry_url(link):
    """The en-US signup URL the entry link points at, or None when it cannot be trusted.

    Only a direct https://signup.live.com/... href is used: going through the click for
    anything else keeps redirector/consent handling intact.
    """
    try:
        href = (link.get_attribute("href") or "").strip()
    except Exception:
        return None
    if not href.lower().startswith("https://"):
        return None
    try:
        host = urlsplit(href).netloc.lower()
    except Exception:
        return None
    if host != "signup.live.com":
        return None
    return force_english_signup_url(href)


def human_scroll(page):
    try:
        total_height = int(page.evaluate("document.body.scrollHeight || 1200"))
        target_depth = int(total_height * random.uniform(0.3, 0.55))
        current_pos = 0
        while current_pos < target_depth:
            step = random.randint(35, 75)
            page.mouse.wheel(0, step)
            current_pos += step
            time.sleep(random.uniform(0.02, 0.08))
        time.sleep(random.uniform(0.4, 0.9))
        while current_pos > 0:
            step = random.randint(40, 80)
            page.mouse.wheel(0, -step)
            current_pos -= step
            time.sleep(random.uniform(0.02, 0.08))
    except Exception:
        pass


def find_entry_link(page):
    candidates = [
        page.get_by_role("link", name=re.compile(r"create\s+(a\s+)?(free\s+)?(microsoft\s+)?account", re.I)).filter(visible=True),
        page.get_by_role("link", name=re.compile(r"sign\s*in", re.I)).filter(visible=True),
        page.locator('a[aria-label="Create a free Microsoft account for Outlook"]:not([data-bi-compnm="Full Screen Banner"])').filter(visible=True),
        page.locator('a[aria-label="Create a free Microsoft account for Outlook"][data-bi-compnm="Full Screen Banner"]').filter(visible=True),
    ]
    for loc in candidates:
        for i in range(loc.count()):
            item = loc.nth(i)
            if item.is_visible():
                return item
    raise RuntimeError("No visible create/sign-in link found on Outlook landing page.")


def force_english_signup_url(raw_url: str) -> str:
    try:
        parts = urlsplit(raw_url)
        query = parse_qsl(parts.query, keep_blank_values=True)
        changed = False
        new_query = []
        for k, v in query:
            if k.lower() == "mkt" and v.lower() != "en-us":
                new_query.append((k, "en-US"))
                changed = True
            elif k.lower() == "lc" and v != "1033":
                new_query.append((k, "1033"))
                changed = True
            elif k.lower() == "sru":
                sru_parts = urlsplit(v)
                sru_q = parse_qsl(sru_parts.query, keep_blank_values=True)
                sru_changed = False
                new_sru_q = []
                for sk, sv in sru_q:
                    if sk.lower() == "mkt" and sv.lower() != "en-us":
                        new_sru_q.append((sk, "en-US"))
                        sru_changed = True
                    elif sk.lower() == "lc" and sv != "1033":
                        new_sru_q.append((sk, "1033"))
                        sru_changed = True
                    else:
                        new_sru_q.append((sk, sv))
                if sru_changed:
                    v = urlunsplit((sru_parts.scheme, sru_parts.netloc, sru_parts.path, urlencode(new_sru_q), sru_parts.fragment))
                    changed = True
                new_query.append((k, v))
            else:
                new_query.append((k, v))
        if not any(k.lower() == "mkt" for k, _ in new_query):
            new_query.append(("mkt", "en-US"))
            changed = True
        if not changed:
            return raw_url
        return urlunsplit((parts.scheme, parts.netloc, parts.path, urlencode(new_query), parts.fragment))
    except Exception:
        return raw_url


def open_signup_page(page, link, timeout=60000):
    """Open signup.live.com exactly ONCE, already in en-US.

    The previous shape clicked the entry link and then re-navigated the freshly loaded signup
    page to a locale-corrected URL whenever `mkt` was missing or different (force_english_signup_url
    appends `mkt=en-US` when absent, which is the common case). That is two boots of the signup
    page inside one session - the second one arriving with no referrer and an instant reload,
    which is a page a person never produces - and it was visible in the recorded navigation
    chain as signup -> login.srf -> signup?sru=...&lc=1033.

    Now the entry link's own href is read first; if it is a direct signup.live.com URL the
    corrected URL is opened directly, so the locale rewrite costs zero extra loads.
    """
    context = page.context
    direct_url = signup_entry_url(link)
    if direct_url:
        if hasattr(page, "mouse") and hasattr(link, "bounding_box"):
            try:
                link.scroll_into_view_if_needed(timeout=3000)
                box = link.bounding_box(timeout=2000)
                if box and box.get("width", 0) > 4 and box.get("height", 0) > 4:
                    tx = box["x"] + box["width"] * (0.5 + random.uniform(-0.18, 0.18))
                    ty = box["y"] + box["height"] * (0.5 + random.uniform(-0.18, 0.18))
                    page.mouse.move(tx, ty, steps=random.randint(12, 22))
                    time.sleep(random.uniform(0.15, 0.35))
            except Exception:
                pass
        report_status("signup_locale", "Opening the en-US signup URL directly (single page load, no reload).")
        try:
            page.goto(direct_url, wait_until="domcontentloaded", timeout=timeout)
        except Exception as enter_err:
            report_status("signup_locale_warn", f"Direct signup entry failed ({type(enter_err).__name__}); using the link.")
            direct_url = None
        if direct_url:
            if SIGNUP_DESTINATION_RE.search(page.url or ""):
                page.wait_for_load_state("domcontentloaded", timeout=15000)
                return page
            for candidate in reversed(context.pages):
                if not candidate.is_closed() and SIGNUP_DESTINATION_RE.search(candidate.url or ""):
                    candidate.wait_for_load_state("domcontentloaded", timeout=15000)
                    return candidate
            report_status("signup_locale_warn", "Direct signup entry did not land on signup.live.com; using the link.")

    human_move_and_click(page, link)
    deadline = time.monotonic() + timeout / 1000
    while time.monotonic() < deadline:
        for candidate in reversed(context.pages):
            if not candidate.is_closed() and SIGNUP_DESTINATION_RE.search(candidate.url):
                candidate.wait_for_load_state("domcontentloaded", timeout=15000)
                # Fallback only: the click landed on a URL that still needs the locale rewrite.
                en_url = force_english_signup_url(candidate.url)
                if en_url != candidate.url:
                    report_status("signup_locale", "Enforcing English (en-US) locale on signup page...")
                    try:
                        candidate.goto(en_url, wait_until="domcontentloaded", timeout=25000)
                    except Exception:
                        pass
                return candidate
        page.wait_for_timeout(250)
    raise RuntimeError("Signup page did not appear within timeout.")


def prime_signup_form(page, dwell_seconds=None):
    """Look at the signup form before typing into it.

    The risk sensor starts recording interaction from the first paint; a session whose very
    first input is a full email address typed into a field that appeared milliseconds earlier
    is the cheapest kind of automation to spot. Move the pointer around the form the way
    someone reading it would, and give the sensor something to record.
    """
    try:
        box = None
        for selector in ('input[name="email"]', "input#usernameInput", 'input[type="email"]'):
            try:
                candidate = page.locator(selector).first
                if candidate.count() and candidate.is_visible():
                    box = candidate.bounding_box()
                    if box:
                        break
            except Exception:
                continue
        if box:
            anchor_x = box["x"] + box["width"] / 2
            anchor_y = box["y"] + box["height"] / 2
        else:
            anchor_x, anchor_y = 480.0, 320.0
        for _ in range(random.randint(3, 5)):
            target_x = anchor_x + random.uniform(-160, 160)
            target_y = anchor_y + random.uniform(-110, 90)
            page.mouse.move(max(8.0, target_x), max(8.0, target_y), steps=random.randint(8, 18))
            time.sleep(random.uniform(0.12, 0.38))
        time.sleep(dwell_seconds if dwell_seconds is not None else random.uniform(0.8, 2.0))
    except Exception:
        pass


def find_signup_input(page, field, timeout=15000):
    if field == "email":
        accessible_name = re.compile(
            r"(?:new|create|choose|enter)?.*?(?:email|user\s*name)|(?:email|user\s*name).*?(?:address|account)?",
            re.IGNORECASE,
        )
        selectors = (
            'input[name="email"]', 'input[name="MemberName"]', 'input#usernameInput',
            'input[type="email"]', 'input[autocomplete="username"]',
            'input[aria-label*="email" i]', 'input[placeholder*="email" i]'
        )
    elif field == "password":
        accessible_name = re.compile(r"password", re.IGNORECASE)
        selectors = (
            'input[type="password"]', 'input[name="Password"]',
            'input[autocomplete="new-password"]', 'input#passwordInput'
        )
    else:
        raise ValueError(f"Unsupported field: {field}")

    deadline = time.monotonic() + timeout / 1000
    while time.monotonic() < deadline:
        for frame in page.frames:
            try:
                candidates = [frame.get_by_role("textbox", name=accessible_name)]
                candidates.extend(frame.locator(s) for s in selectors)
                for loc in candidates:
                    for i in range(loc.count()):
                        c = loc.nth(i)
                        if c.is_visible() and c.is_enabled():
                            return c
            except Exception:
                continue
        page.wait_for_timeout(250)
    raise RuntimeError(f"Visible {field} input not found within timeout.")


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


def fetch_verification_code_from_imap(
    imap_config,
    minutes_back=10,
    verbose=True,
    skip=(),
    target_recipient=None,
    since_ms=0,
):
    if not imap_config or not imap_config.get("email") or not imap_config.get("password"):
        report_status("imap_skip", "No IMAP credentials configured for auto verification code.")
        return None

    email_addr = imap_config.get("email")
    password = imap_config.get("password")
    server = imap_config.get("server") or "imap.mail.me.com"
    port = int(imap_config.get("port") or 993)

    if verbose:
        report_status("imap_connecting", f"Checking IMAP {server}:{port} ({email_addr}) for verification code...")
    mail = None
    try:
        mail = imaplib.IMAP4_SSL(server, port, timeout=20)
        mail.login(email_addr, password)
        mail.select("INBOX", readonly=True)
        since = (datetime.now(timezone.utc) - timedelta(days=1)).strftime("%d-%b-%Y")
        status, data = mail.search(None, f"(SINCE {since})")
        msg_ids = data[0].split() if (status == "OK" and data and data[0]) else []
        if not msg_ids:
            return None

        cutoff = datetime.now(timezone.utc) - timedelta(minutes=minutes_back)
        requested_cutoff = (
            datetime.fromtimestamp(max(0, since_ms) / 1000.0, tz=timezone.utc) - timedelta(seconds=30)
            if since_ms
            else None
        )
        code = None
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
            if "microsoft" not in sender and "microsoft" not in subject and "account" not in subject:
                continue
            body = _extract_text_from_message(msg)
            match = VERIFICATION_CODE_RE.search(body)
            if match and match.group(1) not in skip:
                code = match.group(1)
                report_status("code_found", f"Verification code retrieved from {email_addr}!")
                break
        return code
    except Exception as exc:
        report_status("imap_error", f"IMAP read error: {type(exc).__name__}: {exc}")
        return None
    finally:
        if mail:
            try:
                mail.logout()
            except Exception:
                pass


def find_challenge_iframe_handle(page):
    return _visible_challenge_frame(page)


def _hold_challenge_button(page, x, y, min_hold=12.0, max_hold=20.0):
    """Press and hold the challenge button while sampling state, then release.

    Returns ``(solved, held_seconds)``. The hold never ends before ``min_hold`` because a
    short press-and-hold is exactly what PerimeterX reports as a failed attempt.
    """
    page.mouse.move(x, y, steps=random.randint(6, 12))
    time.sleep(random.uniform(0.10, 0.22))
    page.mouse.down()
    started = time.monotonic()
    solved = False
    try:
        while True:
            held = time.monotonic() - started
            if held >= max_hold:
                break
            # Tiny pointer activity keeps the widget awake without leaving the target.
            if random.random() < 0.45:
                try:
                    page.mouse.move(x + random.uniform(-1.5, 1.5), y + random.uniform(-1.5, 1.5), steps=2)
                except Exception:
                    pass
            page.wait_for_timeout(400)
            if held >= min_hold and not has_challenge_frame(page):
                solved = True
                break
    finally:
        try:
            page.mouse.move(x, y, steps=2)
        except Exception:
            pass
        page.mouse.up()
    return solved, time.monotonic() - started


def solve_captcha_interactively(page, window_ctrl=None, max_wait_seconds=140):
    report_status("captcha_detected", "Step 7/10: CAPTCHA detected. Attempting automated press-and-hold...")
    deadline = time.monotonic() + max_wait_seconds
    press_attempts = 0
    max_auto_attempts = 4

    while time.monotonic() < deadline and press_attempts < max_auto_attempts:
        if not has_challenge_frame(page):
            report_status("captcha_cleared", "CAPTCHA challenge cleared.")
            return True

        box = find_challenge_button_box(page)
        if box is None:
            page.wait_for_timeout(700)
            box = find_challenge_button_box(page)
        if box is None:
            # Nothing clickable yet (widget still mounting). Keep watching, do not burn an attempt.
            page.wait_for_timeout(700)
            continue

        press_attempts += 1
        target_x = box["x"] + box["width"] * random.uniform(0.35, 0.65)
        target_y = box["y"] + box["height"] * random.uniform(0.35, 0.65)

        # Approach the button from outside instead of pre-clicking it: a quick press/release
        # registers as a failed hold and resets the progress ring.
        try:
            page.mouse.move(
                target_x + random.uniform(60, 150),
                target_y + random.uniform(40, 110),
                steps=random.randint(6, 12),
            )
            time.sleep(random.uniform(0.25, 0.60))
        except Exception:
            pass

        report_status(
            "captcha_hold",
            f"CAPTCHA attempt {press_attempts}/{max_auto_attempts}: pressing and holding the challenge button...",
        )
        solved, held = _hold_challenge_button(page, target_x, target_y)
        report_status(
            "captcha_wait",
            f"CAPTCHA attempt {press_attempts}/{max_auto_attempts} released after {held:.1f}s; checking result...",
        )
        time.sleep(random.uniform(2.0, 3.2))

        if solved or not has_challenge_frame(page):
            report_status("captcha_cleared", "CAPTCHA challenge cleared.")
            return True

    if not has_challenge_frame(page):
        report_status("captcha_cleared", "CAPTCHA challenge cleared.")
        return True

    # Hand off to the user only after automated attempts finish so the browser never pops up
    # while automated press-and-hold clicks are still running.
    if window_ctrl is not None and window_ctrl.is_hidden:
        try:
            window_ctrl.reveal()
        except Exception:
            pass
        report_status(
            "captcha_manual",
            "CAPTCHA still active — the browser is now visible; complete the challenge to continue...",
        )
        manual_deadline = time.monotonic() + 180
    else:
        report_status("captcha_manual", "CAPTCHA still active — please complete it in the browser to continue...")
        manual_deadline = time.monotonic() + 300

    while time.monotonic() < manual_deadline:
        if not has_challenge_frame(page):
            report_status("captcha_cleared", "CAPTCHA challenge cleared.")
            return True
        page.wait_for_timeout(500)

    raise RuntimeError("CAPTCHA verification timed out waiting for manual completion.")


def find_challenge_button_box(page, iframe_handle=None):
    """Locate the press-and-hold target, preferring the real button over the iframe box."""
    scopes = [page]
    try:
        scopes.extend(frame for frame in page.frames if frame != page.main_frame)
    except Exception:
        pass

    # 1) The actual "Press & Hold" control (on-page or inside the challenge frame).
    for scope in scopes:
        try:
            btn = scope.get_by_role("button", name=re.compile(r"press\s*(?:&|and)\s*hold", re.I)).filter(visible=True)
            if btn.count() > 0:
                box = btn.first.bounding_box()
                if _on_screen_box(box, 20, 15):
                    return box
        except Exception:
            pass

    # 2) Any hold/press-labelled or #px-captcha control.
    for scope in scopes:
        try:
            btn = scope.locator(
                '#px-captcha button, #px-captcha [role="button"], [role="button"][aria-label*="hold" i], '
                '[aria-label*="hold" i], [aria-label*="press" i], #px-captcha'
            ).filter(visible=True)
            for index in range(min(btn.count(), 3)):
                box = btn.nth(index).bounding_box()
                if _on_screen_box(box, 20, 15):
                    return box
        except Exception:
            pass

    # 3) Fall back to the visible challenge iframe; the caller samples its middle band.
    element = iframe_handle or _visible_challenge_frame(page)
    if element is not None:
        try:
            box = element.bounding_box()
            if _on_screen_box(box, 40, 30):
                return box
        except Exception:
            pass
    return None


def _find_visible_enabled(page, frame_fn):
    for frame in page.frames:
        try:
            loc = frame_fn(frame).filter(visible=True)
            for idx in range(loc.count()):
                item = loc.nth(idx)
                if item.is_visible() and item.is_enabled():
                    return item
        except Exception:
            continue
    return None


def handle_backup_email_screen(page, backup_email, timeout=120):
    report_status("backup_email", f"Entering backup email: {backup_email}...")
    deadline = time.monotonic() + timeout
    cta_clicked = False
    while time.monotonic() < deadline:
        # Microsoft sometimes skips this screen entirely (or already moved on to the code
        # entry); never sit here polling for two minutes when that happens.
        if _code_entry_visible(page) or is_post_signup_url(page.url):
            report_status("backup_email_skipped", "Backup email step was skipped by Microsoft; continuing...")
            return True
        try:
            rejected = _visible_error_text(page, EMAIL_REJECTED_RE)
            if rejected:
                report_status("backup_email_rejected", f"Backup email was rejected: {rejected}")
                return False
            email_field = _find_visible_enabled(
                page,
                lambda f: f.locator(
                    'input[type="email"], input[autocomplete="email"], '
                    'input[name*="email" i], input[id*="email" i], '
                    'input[aria-label*="email" i], input[placeholder*="email" i]'
                ),
            )
            if email_field is None:
                email_field = _find_visible_enabled(
                    page, lambda f: f.get_by_role("textbox", name=re.compile(r"email", re.I))
                )

            if email_field is None and not cta_clicked:
                cta = _find_visible_enabled(
                    page,
                    lambda f: f.get_by_role("button", name=re.compile(r"add\s*email|protect|get\s*started|next", re.I)),
                )
                if cta is None:
                    cta = _find_visible_enabled(
                        page, lambda f: f.locator('button[data-testid="primaryButton"], button[type="submit"]')
                    )
                if cta is not None:
                    human_move_and_click(page, cta)
                    cta_clicked = True
                    time.sleep(random.uniform(1.0, 2.0))
                    continue

            if email_field is not None:
                type_and_verify(page, email_field, backup_email, "Backup email")
                submit_btn = _find_visible_enabled(
                    page, lambda f: f.locator('button[data-testid="primaryButton"], button[type="submit"]')
                )
                if submit_btn is None:
                    submit_btn = _find_visible_enabled(
                        page, lambda f: f.get_by_role("button", name=re.compile(r"next|send\s*code|submit|continue", re.I))
                    )
                if submit_btn is not None:
                    human_move_and_click(page, submit_btn)
                else:
                    email_field.press("Enter")
                time.sleep(2.0)
                return True
        except Exception:
            pass
        page.wait_for_timeout(500)
    return False


def handle_kmsi(page, timeout=10):
    """Detect and click through 'Stay signed in?' (KMSI) screen if present."""
    context = getattr(page, "context", None)
    pages = context.pages if context else [page]
    for p in pages:
        try:
            # Check for Yes / Accept / Next button on KMSI
            btn = _find_visible_enabled(
                p,
                lambda f: f.locator('#acceptButton, input[type="submit"][value="Yes"], button:has-text("Yes"), input[value="Yes"]')
            )
            if btn is not None:
                human_move_and_click(p, btn)
                time.sleep(1.0)
                return True
        except Exception:
            continue
    return False


def is_post_signup_url(url: str) -> bool:
    clean = (url or "").lower()
    return any(domain in clean for domain in (
        "outlook.live.com",
        "account.microsoft.com",
        "myaccount.microsoft.com",
        "privacynotice.account.microsoft.com"
    ))


def _enter_verification_code(page, code) -> bool:
    """Type a verification code into the code screen (single input or split boxes) and submit."""
    fields = []
    for frame in page.frames:
        try:
            split = frame.locator('input[id^="codeEntry-"]').filter(visible=True)
            if split.count() >= 4:
                fields = [split.nth(index) for index in range(split.count())]
                break
            single = frame.locator(
                'input[autocomplete="one-time-code"], input[aria-label*="code" i]'
            ).filter(visible=True)
            if single.count() > 0:
                fields = [single.first]
                break
        except Exception:
            continue
    if not fields:
        report_status("code_error", "Verification code input disappeared before entry.")
        return False
    try:
        if len(fields) == 1:
            human_move_and_click(page, fields[0])
            time.sleep(0.2)
            page.keyboard.type(code)
        else:
            for index, digit in enumerate(code[:len(fields)]):
                human_move_and_click(page, fields[index])
                time.sleep(0.1)
                page.keyboard.type(digit)
                time.sleep(0.1)

        submit = _find_visible_enabled(
            page,
            lambda f: f.get_by_role("button", name=re.compile(r"Next|Verify|Continue|Submit", re.I)),
        )
        if submit is not None:
            human_move_and_click(page, submit)
        time.sleep(2.0)
        return True
    except Exception as exc:
        report_status("code_error", f"Failed entering code: {type(exc).__name__}")
        return False


def _wait_for_code_acceptance(page, timeout=40) -> str:
    """Return 'accepted', 'rejected' or 'unknown' for a submitted verification code."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        rejected = _visible_error_text(page, CODE_REJECTED_RE)
        if rejected:
            report_status("code_reject_text", f"Verification code rejected: {rejected}")
            return "rejected"

        context = getattr(page, "context", None)
        pages = context.pages if context else [page]
        for candidate in pages:
            try:
                if candidate.is_closed():
                    continue
                if is_post_signup_url(candidate.url):
                    return "accepted"
            except Exception:
                continue

        # The code fields disappearing (twice, with no error) means Microsoft accepted it.
        if not _code_entry_visible(page) and not has_challenge_frame(page):
            page.wait_for_timeout(900)
            if not _code_entry_visible(page):
                return "accepted"

        page.wait_for_timeout(500)
    return "unknown"


def _click_resend_code(page) -> bool:
    resend_btn = _find_visible_enabled(
        page,
        lambda f: f.get_by_role("button", name=re.compile(r"resend|send\s*(?:a\s*new\s*)?code|send\s*again", re.I)),
    )
    if resend_btn is None:
        resend_btn = _find_visible_enabled(
            page,
            lambda f: f.get_by_role("link", name=re.compile(r"resend|send\s*(?:a\s*new\s*)?code|send\s*again", re.I)),
        )
    if resend_btn is None:
        resend_btn = _find_visible_enabled(
            page,
            lambda f: f.locator('#iResendCode, [data-testid*="resend" i], button:has-text("Resend"), a:has-text("Resend")'),
        )
    if resend_btn is None:
        return False
    try:
        human_move_and_click(page, resend_btn)
        report_status("code_resend", "Clicked 'Resend code' to request a fresh verification code.")
        return True
    except Exception:
        return False


def _poll_imap_for_code(imap_config, max_seconds=150, skip=(), target_recipient=None, since_ms=0):
    if not imap_config or not imap_config.get("email"):
        return None
    deadline = time.monotonic() + max_seconds
    while time.monotonic() < deadline:
        code = fetch_verification_code_from_imap(
            imap_config, verbose=False, skip=skip, target_recipient=target_recipient, since_ms=since_ms
        )
        if code:
            return code
        time.sleep(6)
    return None


def handle_verification_code_screen(page, imap_config, timeout=180, target_recipient=None, since_ms=0):
    report_status("verification_code", "Waiting for verification code screen...")
    deadline = time.monotonic() + timeout
    code_fields = []
    while time.monotonic() < deadline:
        for frame in page.frames:
            try:
                split = frame.locator('input[id^="codeEntry-"]').filter(visible=True)
                if split.count() >= 4:
                    code_fields = [split.nth(i) for i in range(split.count())]
                    break
                single = frame.locator('input[autocomplete="one-time-code"], input[aria-label*="code" i]').filter(visible=True)
                if single.count() > 0:
                    code_fields = [single.first]
                    break
            except Exception:
                continue
        if code_fields:
            break

        # Check if already progressed past code entry
        context = getattr(page, "context", None)
        pages = context.pages if context else [page]
        for p in pages:
            if is_post_signup_url(p.url):
                return True

        page.wait_for_timeout(500)

    if not code_fields:
        return False

    report_status("verification_code", "Fetching verification code via IMAP...")
    code = None
    if imap_config and imap_config.get("email"):
        poll_start = time.monotonic()
        fetch_deadline = poll_start + 240
        last_resend_at = poll_start
        resend_clicks = 0
        poll_count = 0
        while time.monotonic() < fetch_deadline and not code:
            # Check if user already progressed past verification screen manually
            context = getattr(page, "context", None)
            pages = context.pages if context else [page]
            for p in pages:
                try:
                    if not p.is_closed() and is_post_signup_url(p.url):
                        report_status("code_manual_done", "Verification already completed in browser.")
                        return True
                except Exception:
                    continue

            poll_count += 1
            verbose = poll_count == 1 or poll_count % 5 == 0
            code = fetch_verification_code_from_imap(
                imap_config, verbose=verbose, target_recipient=target_recipient, since_ms=since_ms
            )
            if code:
                break

            # If code hasn't arrived after ~65s, try clicking 'Resend code' if available
            elapsed_since_resend = time.monotonic() - last_resend_at
            if resend_clicks < 2 and elapsed_since_resend >= 65:
                resend_btn = _find_visible_enabled(
                    page,
                    lambda f: f.get_by_role(
                        "button",
                        name=re.compile(r"resend|send\s*(?:a\s*new\s*)?code|send\s*again", re.I),
                    ),
                )
                if resend_btn is None:
                    resend_btn = _find_visible_enabled(
                        page,
                        lambda f: f.get_by_role(
                            "link",
                            name=re.compile(r"resend|send\s*(?:a\s*new\s*)?code|send\s*again", re.I),
                        ),
                    )
                if resend_btn is None:
                    resend_btn = _find_visible_enabled(
                        page,
                        lambda f: f.locator('#iResendCode, [data-testid*="resend" i], button:has-text("Resend"), a:has-text("Resend")'),
                    )
                if resend_btn is not None:
                    try:
                        human_move_and_click(page, resend_btn)
                        resend_clicks += 1
                        last_resend_at = time.monotonic()
                        report_status(
                            "code_resend",
                            f"No code after 65s — automatically clicked 'Resend code' (attempt {resend_clicks}/2)...",
                        )
                        time.sleep(5)
                        continue
                    except Exception as resend_err:
                        report_status("code_resend_warn", f"Could not click 'Resend code': {type(resend_err).__name__}")

            time.sleep(6)

    if not code:
        report_status("code_manual", "Verification code not found via IMAP. Enter manually in browser...")
        manual_deadline = time.monotonic() + 240
        while time.monotonic() < manual_deadline:
            handle_kmsi(page)
            context = getattr(page, "context", None)
            pages = context.pages if context else [page]
            for p in pages:
                if is_post_signup_url(p.url):
                    return True
            page.wait_for_timeout(1000)
        return False

    report_status("code_entering", f"Entering {len(code)}-digit code...")
    if not _enter_verification_code(page, code):
        return False

    state = _wait_for_code_acceptance(page)
    if state == "rejected":
        # A stale code is the most common cause. Ask for a new one and try exactly once more
        # instead of reporting the account as created on an unverified mailbox.
        report_status("code_rejected", "Microsoft rejected the code — requesting a fresh code and retrying once...")
        _click_resend_code(page)
        time.sleep(6)
        retry_code = _poll_imap_for_code(imap_config, max_seconds=150, skip={code})
        if not retry_code:
            report_status("code_retry_unavailable", "No fresh verification code arrived in the mailbox.")
            return False
        report_status("code_entering", f"Entering resent {len(retry_code)}-digit code...")
        if not _enter_verification_code(page, retry_code):
            return False
        state = _wait_for_code_acceptance(page)

    if state == "rejected":
        return False
    if state == "accepted":
        report_status("code_accepted", "Verification code accepted by Microsoft.")
    return True


def wait_for_inbox_opened(page, timeout=75):
    report_status("inbox_waiting", "Waiting for Outlook inbox or account landing...")
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        handle_kmsi(page)
        context = getattr(page, "context", None)
        pages = context.pages if context else [page]
        for p in pages:
            try:
                url = (p.url or "").lower()
                if "outlook.live.com/mail" in url:
                    report_status("inbox_ready", "Outlook inbox opened successfully.")
                    time.sleep(2.0)
                    return True
                elif is_post_signup_url(url):
                    report_status("inbox_ready", "Account dashboard reached.")
                    time.sleep(2.0)
                    return True
            except Exception:
                pass
        page.wait_for_timeout(500)
    return False


def _fill_compose_field(page, locator, value: str, field_name: str):
    """Safely type into either a standard <input>/<textarea> or an OWA contenteditable <div>."""
    tag_name = ""
    try:
        tag_name = (locator.evaluate("el => el.tagName.toLowerCase()") or "").strip()
    except Exception:
        tag_name = ""

    if tag_name in ("input", "textarea"):
        type_and_verify(page, locator, value, field_name)
        return

    # Contenteditable div (used by modern Outlook Web for To & Body fields)
    human_move_and_click(page, locator)
    time.sleep(random.uniform(0.18, 0.35))
    try:
        locator.focus()
    except Exception:
        pass
    page.keyboard.type(value, delay=random.randint(25, 65))
    time.sleep(0.25)
    try:
        current_text = (locator.inner_text() or "").strip()
        if value.lower() not in current_text.lower():
            locator.click()
            time.sleep(0.15)
            page.keyboard.insert_text(value)
    except Exception:
        pass


def send_test_email_to_backup(
    page,
    recipient_email: str,
    subject: str = "Welcome Habibi",
    body: str = "Catch them all",
    timeout: int = 45,
):
    """Compose and send a test email from Outlook Web to the backup address."""
    context = getattr(page, "context", None)
    target_page = page
    if context:
        for p in context.pages:
            try:
                if not p.is_closed() and "outlook.live.com" in (p.url or "").lower():
                    target_page = p
                    break
            except Exception:
                continue

    # If not on outlook.live.com, navigate to Outlook Mail
    if "outlook.live.com" not in (target_page.url or "").lower():
        report_status("test_email_nav", "Step 10/10: Opening Outlook Mail inbox to send test email...")
        try:
            target_page.goto("https://outlook.live.com/mail/0/", wait_until="domcontentloaded", timeout=25000)
        except Exception as nav_err:
            report_status("test_email_skipped", f"Could not open Outlook Mail: {type(nav_err).__name__}")
            return False

    report_status("test_email_compose", "Step 10/10: Waiting for 'New mail' button in Outlook inbox...")
    compose_deadline = time.monotonic() + 25
    compose_btn = None
    while time.monotonic() < compose_deadline and compose_btn is None:
        for dismiss_pat in (re.compile(r"^(?:no\s*thanks|skip|not\s*now|close|got\s*it|dismiss|accept)$", re.I),):
            dismiss_btn = _find_visible_enabled(target_page, lambda f, pat=dismiss_pat: f.get_by_role("button", name=pat))
            if dismiss_btn is not None:
                try:
                    human_move_and_click(target_page, dismiss_btn)
                    time.sleep(0.4)
                except Exception:
                    pass

        compose_btn = _find_visible_enabled(
            target_page,
            lambda f: f.get_by_role("button", name=re.compile(r"^new\s*mail$|^compose$", re.I))
        )
        if compose_btn is None:
            compose_btn = _find_visible_enabled(
                target_page,
                lambda f: f.locator('button[aria-label*="new mail" i], button[title*="new mail" i], button[data-testid="ComposeButton"]')
            )
        if compose_btn is None:
            target_page.wait_for_timeout(500)

    if compose_btn is None:
        report_status("test_email_skipped", "Could not find 'New mail' button in inbox.")
        return False

    report_status("test_email_compose", "Step 10/10: Clicking 'New mail' to open compose window...")
    human_move_and_click(target_page, compose_btn)
    time.sleep(1.5)

    # Locate To field — modern Outlook Web uses contenteditable DIVs OR inputs
    report_status("test_email_to", "Step 10/10: Waiting for compose 'To' recipient field...")
    to_deadline = time.monotonic() + 20
    to_field = None
    while time.monotonic() < to_deadline and to_field is None:
        to_field = _find_visible_enabled(
            target_page,
            lambda f: f.locator(
                'div[role="textbox"][aria-label="To"], '
                'div[contenteditable="true"][aria-label="To"], '
                'div[aria-label="To"][contenteditable="true"], '
                'div[role="textbox"][aria-label*="to" i][contenteditable="true"], '
                'input[aria-label="To"], '
                'input[placeholder*="to" i], '
                'div[aria-label="To"] input, '
                'div[data-testid="To"] input, '
                'div[data-testid="ComposeTo"] [contenteditable="true"]'
            )
        )
        if to_field is None:
            to_field = _find_visible_enabled(
                target_page,
                lambda f: f.get_by_role("textbox", name=re.compile(r"^to$", re.I))
            )
        if to_field is None:
            target_page.wait_for_timeout(400)

    if to_field is None:
        report_status("test_email_skipped", "Compose opened, but 'To' field was not found within timeout.")
        return False

    report_status("test_email_to", f"Step 10/10: Typing backup recipient ({recipient_email})...")
    _fill_compose_field(target_page, to_field, recipient_email, "Recipient email")
    time.sleep(0.5)
    target_page.keyboard.press("Enter")
    time.sleep(0.6)

    # Subject field
    report_status("test_email_subject", f"Step 10/10: Entering subject '{subject}'...")
    subject_field = _find_visible_enabled(
        target_page,
        lambda f: f.locator(
            'input[aria-label*="subject" i], '
            'input[placeholder*="add a subject" i], '
            'input[aria-label="Add a subject"]'
        )
    )
    if subject_field is None:
        subject_field = _find_visible_enabled(
            target_page,
            lambda f: f.get_by_role("textbox", name=re.compile(r"subject", re.I))
        )
    if subject_field is not None:
        _fill_compose_field(target_page, subject_field, subject, "Subject")
        time.sleep(0.4)
    else:
        report_status("test_email_warn", "Subject input not found; continuing to body...")

    # Body field
    report_status("test_email_body", f"Step 10/10: Entering message body '{body}'...")
    body_field = _find_visible_enabled(
        target_page,
        lambda f: f.locator(
            'div[aria-label*="message body" i][contenteditable="true"], '
            'div[role="textbox"][aria-label*="message body" i], '
            'div[role="textbox"][aria-label*="body" i], '
            'div[contenteditable="true"][data-testid="roaming-editor"]'
        )
    )
    if body_field is None:
        body_field = _find_visible_enabled(
            target_page,
            lambda f: f.locator('div[role="textbox"][contenteditable="true"]:not([aria-label="To"]):not([aria-label="Cc"]):not([aria-label="Bcc"])')
        )
    if body_field is not None:
        _fill_compose_field(target_page, body_field, body, "Message body")
        time.sleep(0.4)
    else:
        report_status("test_email_warn", "Message body editor not found; continuing to send...")

    # Send button
    report_status("test_email_send", "Step 10/10: Clicking 'Send' button...")
    send_btn = _find_visible_enabled(
        target_page,
        lambda f: f.locator(
            'button[aria-label="Send"], '
            'button[title*="Send (" i], '
            'button[title="Send"], '
            'button[data-testid="compose-send-button"]'
        )
    )
    if send_btn is None:
        send_btn = _find_visible_enabled(
            target_page,
            lambda f: f.get_by_role("button", name=re.compile(r"^send$", re.I))
        )
    if send_btn is not None:
        human_move_and_click(target_page, send_btn)
        time.sleep(3.5)
        report_status("test_email_sent", f"Test email ('{subject}') sent to {recipient_email}!")
        return True

    # Keyboard shortcut fallback in Outlook Web (Ctrl+Enter sends the email)
    report_status("test_email_send", "Send button not matched; trying Ctrl+Enter shortcut...")
    target_page.keyboard.press("Control+Enter")
    time.sleep(3.5)
    report_status("test_email_sent", f"Triggered send shortcut for '{subject}' to {recipient_email}.")
    return True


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
                w = rect.right - rect.left
                h = rect.bottom - rect.top
                if w >= 200 and h >= 150:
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


DIAG_DIR = Path(
    os.environ.get("TEMP") or os.environ.get("TMP") or os.path.expanduser("~"),
    "habibi-diag",
)

PROXY_FAILURE_RE = re.compile(
    r"net::err_(?:proxy|tunnel|connection_(?:reset|refused|closed|aborted|timed_out)|timed_out)|"
    r"ns_error_(?:proxy_|net_|connection_refused|unknown_(?:proxy_)?host)|proxy|"
    r"soft block|access denied|too many (?:requests|attempts)",
    re.IGNORECASE,
)

PROXY_LAUNCH_ERROR_RE = re.compile(
    r"geo\s?timezone\s?error|could not discover the egress ip|refused to open the tunnel|"
    r"http 407|407 proxy|proxy authentication|err_proxy|err_tunnel|ns_error_proxy|"
    r"connection refused|timed out|timeout",
    re.IGNORECASE,
)


def is_proxy_launch_error(exc) -> bool:
    """Return True when launching through a proxy failed due to tunnel/egress/network errors."""
    text = f"{type(exc).__name__}: {exc}"
    return bool(PROXY_LAUNCH_ERROR_RE.search(text))


def wrap_initial_navigation_error(exc, proxy_config, proxy_label: str):
    """Tag first-page navigation failures over a proxy so the queue refunds & rotates immediately."""
    if proxy_config is None:
        return exc
    lowered = f"{type(exc).__name__}: {exc}".lower()
    if "browser window was closed" in lowered or "browser was closed" in lowered or "has been closed" in lowered:
        return exc
    return RuntimeError(f"Proxy initial site load failed ({proxy_label}): {type(exc).__name__}: {exc}")


def _collect_open_pages(browser_or_context):
    """Collect open pages from either a Playwright BrowserContext (.pages) or Browser (.contexts)."""
    pages = []
    if browser_or_context is None:
        return pages
    direct_pages = getattr(browser_or_context, "pages", None)
    if direct_pages is not None:
        try:
            for p in direct_pages:
                if not p.is_closed():
                    pages.append(p)
        except Exception:
            pass
    if not pages:
        contexts = getattr(browser_or_context, "contexts", None)
        if contexts is not None:
            try:
                for ctx in contexts:
                    for p in getattr(ctx, "pages", ()):
                        if not p.is_closed():
                            pages.append(p)
            except Exception:
                pass
    return pages


def capture_failure_artifacts(browser_context, label="outlook", task_id=None):
    """Save a screenshot + page URL/text/window telemetry of whatever was on screen when a task failed."""
    pages = _collect_open_pages(browser_context)
    if not pages:
        return None
    # Prefer the signup.live.com page if multiple tabs exist, otherwise the latest tab.
    page = next((p for p in reversed(pages) if SIGNUP_DESTINATION_RE.search(p.url or "")), pages[-1])
    try:
        DIAG_DIR.mkdir(parents=True, exist_ok=True)
        token = sanitize_diag_token(task_id)
        path = DIAG_DIR / f"{label}-{datetime.now().strftime('%Y%m%d-%H%M%S')}-{token}.png"
        page.screenshot(path=str(path), full_page=False)
        extras = []
        try:
            title = " ".join((page.title() or "").split())[:90]
            if title:
                extras.append(f"title={title}")
        except Exception:
            pass
        try:
            win_info = page.evaluate(
                "() => ({ sx: window.screenX, sy: window.screenY, ow: window.outerWidth, oh: window.outerHeight, vis: document.visibilityState })"
            )
            if isinstance(win_info, dict):
                extras.append(
                    f"screen=({win_info.get('sx')},{win_info.get('sy')}) "
                    f"outer={win_info.get('ow')}x{win_info.get('oh')} vis={win_info.get('vis')}"
                )
        except Exception:
            pass
        try:
            body_snippet = " ".join((page.inner_text("body") or "").split())[:220]
            if body_snippet:
                extras.append(f"text={body_snippet}")
        except Exception:
            pass
        suffix = f" | {' | '.join(extras)}" if extras else ""
        report_status("diag", f"{path} | {sanitize_recording_url(page.url)}{suffix}")
        return str(path)
    except Exception:
        return None


def classify_failure(exc, stage="") -> str:
    """Map a worker exception to a stable failure code the desktop app can retry on."""
    text = f"{type(exc).__name__}: {exc} [{stage}]"
    lowered = text.lower()
    # Checked by type, not text: the message names the proxy and the exit IP, so the regexes
    # below would otherwise file a wrong-country exit as a `proxy` failure and pause the queue.
    if isinstance(exc, ExitRegionError):
        return "exit_region"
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


def run_signup_task(config: dict):
    first_name = config.get("firstName") or "User"
    last_name = config.get("lastName") or "Account"
    handle = config.get("handle") or config.get("email", "").split("@")[0] or "user.test12345"
    password = config.get("password") or "Password123!?"
    backup_email = config.get("backupEmail") or f"{handle}@example.com"
    birthdate = config.get("birthdate") or {"month": 6, "day": 15, "year": 1995}
    proxy_string = config.get("proxy")
    imap_config = config.get("imap")
    hide_browser = config.get("headless", True)
    show_signal_path = config.get("showBrowserSignalPath")
    task_id = config.get("taskId")
    slot_index = max(0, int(config.get("slotIndex") or 0))
    browser_type = normalize_browser_type(config.get("browserType"))
    fp_chromium_exe = config.get("fpChromiumExecutablePath")
    prechecked_exit_ip = {"ip": None}
    use_window_park = sys.platform in ("win32", "darwin") and (
        HAS_CAMOUCAT or HAS_PATCHRIGHT or HAS_INVISIBLE or sync_playwright is not None
    )
    window_ctrl = (
        BrowserWindowController(hide_initially=hide_browser, show_signal_path=show_signal_path, slot_index=slot_index)
        if use_window_park
        else None
    )

    month_val = birthdate.get("month", 6)
    month_name_str = MONTH_NAMES[month_val] if isinstance(month_val, int) and 1 <= month_val <= 12 else str(month_val)
    day_str = str(birthdate.get("day", 15))
    year_str = str(birthdate.get("year", 1995))

    proxy_config = parse_proxy(proxy_string) if proxy_string else None
    proxy_label = proxy_config["server"] if proxy_config else "Direct (no proxy)"
    imap_label = imap_config.get("email") if (imap_config and imap_config.get("email")) else "None (manual)"
    report_status(
        "starting",
        f"Starting signup for {handle}@outlook.com | Browser: {browser_type_display(browser_type)} | Proxy: {proxy_label} | IMAP: {imap_label} | Hidden: {hide_browser}",
    )

    # Session identity: strict isolation (default) gives every attempt a brand-new browser
    # context with an empty cookie jar / cache / history, while the deterministic per-account
    # seed keeps the fingerprint the same machine across retries. The legacy warm-profile
    # behaviour is still available with sessionIsolation: "persistent".
    account_email = (config.get("email") or f"{handle}@outlook.com").strip().lower()
    attempt_no = max(1, int(config.get("attempt") or 1))
    strict_isolation = session_isolation_mode(config) != "persistent"
    profile_dir = None
    profile_seed = None
    try:
        profile_dir, profile_seed = resolve_session_identity(config, account_email, attempt_no)
        if strict_isolation:
            report_status(
                "profile",
                f"Session isolation: strict | fresh machine seed {profile_seed} | fresh context per run "
                f"| attempt {attempt_no}",
            )
        else:
            report_status(
                "profile",
                f"Machine identity: profile {Path(profile_dir).name} | seed "
                f"{profile_seed if profile_seed is not None else 'from profile record'} | attempt {attempt_no}",
            )
    except Exception as profile_err:
        report_status(
            "profile_warn",
            f"Persistent profile unavailable ({type(profile_err).__name__}: {profile_err}); continuing without one.",
        )

    # Which wrapper/core/engine this run actually loaded, plus a warning when it is not the build
    # the worker was validated on: an engine bump between two runs must not look like a proxy
    # effect.
    report_stealth_runtime()

    def execute_flow(browser_context):
        # No `Accept-Language` override: `locale="en-US"` is the single source of the language
        # identity (`navigator.languages`, the intl prefs and the q-valued header all derive from
        # it). A hardcoded header or an `intl.*` pref could only disagree with one of them.
        page = browser_context.new_page()
        stealth_info = verify_stealth_environment(page)
        attach_risk_watcher(page)

        # Step 1: Proxy check if configured (no page load: the session's first page must be Microsoft's)
        exit_ip = None
        if proxy_config:
            report_status("proxy_check", f"Step 1/10: Testing proxy connection ({proxy_config['server']})...")
            if prechecked_exit_ip["ip"]:
                exit_ip = prechecked_exit_ip["ip"]
                route = "pre-launch proxy probe"
            else:
                exit_ip = check_exit_ip(browser_context)
                route = "browser request channel"
                if not exit_ip:
                    exit_ip = check_proxy_endpoint(proxy_config)
                    route = "proxied HTTP probe"
            if exit_ip:
                report_status("proxy_ok", f"Proxy check succeeded: exit IP {exit_ip} ({route})")
            else:
                report_status(
                    "proxy_warn",
                    "Proxy IP check unavailable; continuing (the first navigation proves the tunnel).",
                )
        # Exit IP next to the clock/language the page presents: the one comparison that says
        # whether this session looks like a visitor from where the proxy says it is.
        report_stealth_geo(exit_ip, stealth_info)

        # Hard precondition: a US signup on a non-US clock is the one incoherence the sensor can
        # read without any interaction, and this still runs BEFORE the first Microsoft request -
        # so refusing here costs a proxy rotation and nothing else (no MSA contact, no verdict).
        enforce_us_exit(stealth_info, exit_ip, allow_non_us=bool(config.get("allowNonUsExit")))

        # Step 2: Open Outlook landing
        report_status("landing", "Step 2/10: Navigating to Microsoft Outlook login page...")
        try:
            page.goto(
                "https://www.microsoft.com/en-us/microsoft-365/outlook/log-in",
                wait_until="domcontentloaded",
                timeout=45000
            )
        except Exception as nav_err:
            wrapped = wrap_initial_navigation_error(nav_err, proxy_config, proxy_label)
            if wrapped is nav_err:
                raise
            raise wrapped from nav_err
        time.sleep(random.uniform(0.8, 1.5))
        human_scroll(page)

        # Step 3: Click Create Account
        report_status("signup_page", "Step 3/10: Clicking 'Create free account' link...")
        entry_link = find_entry_link(page)
        signup_page = open_signup_page(page, entry_link)
        report_status("signup_loaded", f"Signup page loaded: {sanitize_recording_url(signup_page.url)}")
        check_signup_blocked(signup_page, "opening")

        # Let the sensor see someone reading the form before the first keystroke.
        report_status("form_dwell", "Step 3/10: Reading the signup form before typing...")
        prime_signup_form(signup_page)

        # Step 4: Email
        report_status("email", f"Step 4/10: Entering email handle ({handle}@outlook.com)...")
        email_input = find_signup_input(signup_page, "email")
        type_and_verify(signup_page, email_input, handle, "Email")
        pause_between_fields(0.5, 1.5)

        human_move_and_click(signup_page, signup_page.locator('button[data-testid="primaryButton"]'))
        wait_with_block_detection(signup_page, "after_email", 4, 8)

        taken = _visible_error_text(
            signup_page,
            re.compile(r"already (?:has|have|is|in use|registered|taken|exists)|someone already", re.I),
        )
        if taken:
            # The handle exists already. Retrying through three proxies cannot fix that.
            report_status("existing_account", f"Microsoft rejected the email handle: {taken}")
            raise RuntimeError(f"Outlook account already exists for {handle}@outlook.com.")

        # Step 5: Password
        pause_between_fields(0.5, 1.5)
        report_status("password", "Step 5/10: Entering account password...")
        password_input = find_signup_input(signup_page, "password")
        type_and_verify(signup_page, password_input, password, "Password")
        pause_between_fields(0.5, 1.5)

        human_move_and_click(signup_page, signup_page.locator('button[data-testid="primaryButton"]'))
        wait_with_block_detection(signup_page, "after_password", 4, 8)

        # Step 6: Birthday & Name
        pause_between_fields(0.5, 1.5)
        report_status("birthday", f"Step 6/10: Entering birth date ({month_name_str} {day_str}, {year_str})...")
        with stage_timer("birthday_fill", f"({month_name_str} {day_str} {year_str})"):
            fill_birthday(signup_page, month=month_name_str, day=day_str, year=year_str, pause_seconds=random.uniform(0.6, 1.2))
        pause_between_fields(0.5, 1.5)
        human_move_and_click(signup_page, signup_page.get_by_test_id("primaryButton"))
        wait_with_block_detection(signup_page, "after_birthday", 4, 8)

        pause_between_fields(0.5, 1.5)
        report_status("name", f"Step 6/10: Entering full name ({first_name} {last_name})...")
        with stage_timer("name_fill", f"({first_name} {last_name})"):
            fill_name_fields(signup_page, first_name, last_name)
        opt_in = signup_page.locator("#marketingOptIn").first
        if opt_in.is_visible() and opt_in.is_checked():
            human_move_and_click(signup_page, opt_in)
            pause_between_fields(0.35, 0.7)
        human_move_and_click(signup_page, signup_page.get_by_test_id("primaryButton"))
        # The risk gate answers ~6-8s after this click, and its 403 is the verdict. Wait long
        # enough for the answer instead of falling through to the CAPTCHA step on a dead page.
        wait_with_block_detection(signup_page, "after_name", 6, 10)

        # Step 7: Captcha
        time.sleep(2)
        if has_challenge_frame(signup_page):
            solve_captcha_interactively(signup_page, window_ctrl=window_ctrl)
        else:
            report_status("captcha_none", "Step 7/10: No CAPTCHA challenge detected; continuing...")

        # Step 8: Backup Email & Verification Code
        signup_page.wait_for_load_state("domcontentloaded")
        time.sleep(2)
        code_requested_ms = int(time.time() * 1000)
        report_status("backup_email", f"Step 8/10: Handling backup email ({backup_email})...")
        backup_email_ok = handle_backup_email_screen(signup_page, backup_email)
        if not backup_email_ok:
            # Not fatal on its own (Microsoft sometimes rejects/skips it), but the account is
            # unusable for recovery, so surface it instead of silently continuing.
            report_status(
                "backup_email_warning",
                "Backup email was not accepted. Use an unused backup address so the account can be recovered.",
            )

        signup_page.wait_for_load_state("domcontentloaded")
        report_status("verification_code", "Step 8/10: Waiting for verification code screen & IMAP code...")
        verified = handle_verification_code_screen(
            signup_page, imap_config, target_recipient=backup_email, since_ms=code_requested_ms
        )
        if not verified:
            # Do not report a created account we never verified: this used to emit
            # account_created even when the code was rejected, producing dead accounts
            # and false creation stats.
            raise RuntimeError(
                "Outlook verification code was not accepted, so the account was not confirmed. "
                "Check the mailbox or click Show Browser and enter the code manually, then retry."
            )

        # Handle KMSI ("Stay signed in?") prompt if it appears
        report_status("kmsi", "Step 9/10: Checking for 'Stay signed in?' prompt...")
        time.sleep(2)
        if handle_kmsi(signup_page):
            report_status("kmsi_clicked", "Dismissed 'Stay signed in?' prompt.")

        # Step 9: Wait for Inbox / Account landing
        landed = wait_for_inbox_opened(signup_page, timeout=75)
        if not landed:
            try:
                landed = is_post_signup_url(signup_page.url)
            except Exception:
                landed = False
        if not landed:
            report_status(
                "inbox_unconfirmed",
                "Account verification completed but the mailbox did not open in time; continuing.",
            )

        # Mark account created immediately so even if test email fails or browser closes,
        # the task is GUARANTEED to resolve as completed!
        report_status("account_created", f"Step 9/10: Account created & verified for {handle}@outlook.com!")

        # Step 10: Send test email ("Welcome Habibi" / "Catch them all") to backup address
        if backup_email and "@" in backup_email:
            report_status("test_email", f"Step 10/10: Sending test email to backup ({backup_email})...")
            try:
                sent = send_test_email_to_backup(
                    signup_page,
                    backup_email,
                    subject="Welcome Habibi",
                    body="Catch them all",
                    timeout=45,
                )
                if not sent:
                    report_status("test_email_skipped", "Test email could not be sent, but account is created.")
            except Exception as test_err:
                report_status("test_email_skipped", f"Test email error ({type(test_err).__name__}: {test_err}), account still completed.")

        # Final completion confirmation & brief inspection pause
        report_status("completed", f"Account setup completed for {handle}@outlook.com!")
        time.sleep(4)
        return True

    def run_with_standard_playwright():
        if sync_playwright is None:
            raise RuntimeError("Neither invisible-playwright nor playwright is installed in this Python environment.")
        report_status("browser_launch", "Launching Firefox browser...")
        if window_ctrl is not None:
            window_ctrl.start()
        try:
            with sync_playwright() as p:
                launch_args = {"firefox_user_prefs": BROWSER_EXTRA_PREFS}
                if proxy_config:
                    launch_args["proxy"] = proxy_config
                pw_headless = False if use_window_park else bool(hide_browser)
                if profile_dir:
                    # Legacy persistent opt-out: same profile as the stealth path, so a
                    # fallback launch still returns to the machine the account uses. The
                    # browser's native UA already matches its build, so it is left alone.
                    _clear_stale_profile_locks(profile_dir)
                    context = p.firefox.launch_persistent_context(
                        str(profile_dir),
                        headless=pw_headless,
                        locale="en-US",
                        viewport=dict(SIGNUP_VIEWPORT),
                        **launch_args,
                    )
                    context = open_isolated_context(context, init_script=STOCK_FALLBACK_INIT_SCRIPT)
                    try:
                        execute_flow(context)
                    except Exception:
                        capture_failure_artifacts(context, "outlook", task_id=task_id)
                        raise
                    finally:
                        context.close()
                else:
                    # Strict isolation: a fresh browser + context, empty cookie jar/cache/history.
                    browser = p.firefox.launch(headless=pw_headless, **launch_args)
                    try:
                        context = open_isolated_context(
                            browser,
                            user_agent=firefox_user_agent(browser, prefer_engine=False),
                            viewport=SIGNUP_VIEWPORT,
                            init_script=STOCK_FALLBACK_INIT_SCRIPT,
                        )
                        try:
                            execute_flow(context)
                        except Exception:
                            capture_failure_artifacts(context, "outlook", task_id=task_id)
                            raise
                        finally:
                            context.close()
                    finally:
                        browser.close()
        finally:
            if window_ctrl is not None:
                window_ctrl.stop()

    if browser_type == "fpchromium":
        report_status("browser_launch", "Launching Fingerprint-Chromium (Chrome) browser...")
        pw_headless = False if use_window_park else bool(hide_browser)
        if window_ctrl is not None:
            window_ctrl.start()
        try:
            pw_driver = None
            browser = None
            resolved_tz = None
            try:
                pw_driver, browser, resolved_tz, resolved_ip = _enter_fpchromium(
                    proxy_config, pw_headless, fp_chromium_exe
                )
                prechecked_exit_ip["ip"] = resolved_ip
            except Exception as launch_err:
                detail = f"{type(launch_err).__name__}: {launch_err}"
                if proxy_config is not None and (
                    "proxy launch failed" in str(launch_err).lower() or is_proxy_launch_error(launch_err)
                ):
                    raise RuntimeError(f"Proxy launch failed for {proxy_label}: {detail}") from launch_err
                raise RuntimeError(f"Fingerprint-Chromium launch failed: {detail}") from launch_err
            context = None
            try:
                context = open_isolated_context(
                    browser,
                    viewport=SIGNUP_VIEWPORT,
                    locale="en-US",
                    timezone_id=resolved_tz,
                )
                try:
                    execute_flow(context)
                except Exception:
                    capture_failure_artifacts(context, "outlook", task_id=task_id)
                    raise
            finally:
                if context is not None and context is not browser:
                    try:
                        context.close()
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

    # Use Camoucat (patched Firefox + fpgen fingerprint) by default, with off-screen parking + Show Browser.
    if HAS_CAMOUCAT:
        report_status("browser_launch", "Launching Camoucat (Firefox) browser...")
        pw_headless = False if use_window_park else bool(hide_browser)
        if window_ctrl is not None:
            window_ctrl.start()
        try:
            ctx_mgr = None
            browser = None
            try:
                ctx_mgr, browser = _enter_camoucat(proxy_config, pw_headless)
            except Exception as launch_err:
                detail = f"{type(launch_err).__name__}: {launch_err}"
                if proxy_config is not None and is_proxy_launch_error(launch_err):
                    raise RuntimeError(f"Proxy launch failed for {proxy_label}: {detail}") from launch_err
                raise RuntimeError(f"Camoucat launch failed: {detail}") from launch_err
            context = None
            try:
                context = open_isolated_context(browser, viewport=SIGNUP_VIEWPORT)
                try:
                    execute_flow(context)
                except Exception:
                    capture_failure_artifacts(context, "outlook", task_id=task_id)
                    raise
            finally:
                if context is not None and context is not browser:
                    try:
                        context.close()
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

    # Use InvisiblePlaywright if available, otherwise fall back to regular Playwright
    if HAS_INVISIBLE:
        report_status("browser_launch", "Launching browser...")
        pw_headless = False if use_window_park else bool(hide_browser)
        if window_ctrl is not None:
            window_ctrl.start()
        try:
            ctx_mgr = None
            browser = None
            try:
                ctx_mgr, browser = _enter_invisible(
                    proxy_config,
                    pw_headless,
                    profile_dir=profile_dir,
                    seed=profile_seed,
                    pin=_fresh_screen_pin(),
                )
            except Exception as launch_err:
                detail = f"{type(launch_err).__name__}: {launch_err}"
                if proxy_config is not None and is_proxy_launch_error(launch_err):
                    report_status(
                        "browser_launch_failed",
                        f"Proxy launch failed for {proxy_label} ({detail}).",
                    )
                    raise RuntimeError(f"Proxy launch failed for {proxy_label}: {detail}") from launch_err
                if sync_playwright is not None:
                    report_status(
                        "browser_fallback",
                        f"Direct/stealth launcher unavailable ({type(launch_err).__name__}); falling back to standard Firefox...",
                    )
                    run_with_standard_playwright()
                    return
                raise
            context = None
            try:
                context = open_isolated_context(
                    browser, user_agent=firefox_user_agent(browser)
                )
                try:
                    execute_flow(context)
                except Exception:
                    capture_failure_artifacts(context, "outlook", task_id=task_id)
                    raise
            finally:
                if context is not None and context is not browser:
                    try:
                        context.close()  # discard the jar/cache/history with this run
                    except Exception:
                        pass
                ctx_mgr.__exit__(None, None, None)
        finally:
            if window_ctrl is not None:
                window_ctrl.stop()
    else:
        run_with_standard_playwright()


def main():
    parser = argparse.ArgumentParser(description="Outlook signup task worker")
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
        run_signup_task(config)
    except SignupBlockedError as exc:
        # A risk block is Microsoft's verdict on the MACHINE/session, not on the exit IP.
        # Reporting it as "proxy" made the queue rotate the proxy and retry ~10s later on a
        # fresh IP with the same (new-looking) device signature, which is exactly the pattern
        # that keeps accounts blocked. "blocked_risk" cools the address down instead - and the
        # `isolation` field tells the queue which session shape the retry would present.
        print(
            "RESULT: "
            + json.dumps(
                {
                    "ok": False,
                    "code": "blocked_risk",
                    "message": str(exc),
                    "isolation": session_isolation_mode(config),
                }
            ),
            flush=True,
        )
        report_status("blocked", str(exc))
        sys.exit(2)
    except Exception as exc:
        print(
            "RESULT: "
            + json.dumps(
                {
                    "ok": False,
                    "code": classify_failure(exc),
                    "message": f"{type(exc).__name__}: {exc}",
                    "isolation": session_isolation_mode(config),
                }
            ),
            flush=True,
        )
        report_status("failed", f"{type(exc).__name__}: {exc}")
        sys.exit(1)


if __name__ == "__main__":
    main()
